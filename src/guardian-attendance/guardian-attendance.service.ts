import { Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { studentNotFound } from '../family/family-schedule.service';
import { requireSchoolId } from '../common/utils/request-context';
import { schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { pupilIsOfAge } from '../family/family-access';
import { attendanceMonths, type AttendanceMonthView, type AttendanceRow } from './attendance-view';

/*
 * Vårdnadshavaren ser barnets frånvaro (N1, migration 20270424090000).
 *
 * The school turns it on; while it is on, a guardian reads a linked child's
 * lessons of the läsår with what was marked. The database decides who may
 * read and which lessons are the child's (app.guardian_child_attendance); the
 * gateway says why there is nothing to show, picks the läsår and records the
 * read.
 */

/** NOT_SHARED: the school has not turned it on. OF_AGE: the child has come of age. */
export type ChildAttendance =
  | { state: 'NOT_SHARED' | 'OF_AGE' }
  | {
      state: 'SHARED';
      /** The school's today, YYYY-MM-DD. */
      today: string;
      /** The läsår shown, or the part of it whose marks are kept; null when the school has had no läsår yet. */
      from: string | null;
      to: string | null;
      yearName: string | null;
      /** The läsår began before the first day whose marks are kept. */
      cutByRetention: boolean;
      months: AttendanceMonthView[];
    };

export interface GuardianAttendanceSettingsView {
  shares: boolean;
  updatedAt: string | null;
  /** The last seven days before today, and how many of their ended lessons have no register at all. */
  lastWeek: { from: string; to: string; unreportedLessons: number };
}

const asDay = (value: Date): string => value.toISOString().slice(0, 10);

const dayDate = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

const shiftDay = (value: string, days: number): string => {
  const date = dayDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return asDay(date);
};

/** The school's today, as the database has it. */
export async function databaseToday(tx: PrismaClient): Promise<string> {
  const [row] = await tx.$queryRaw<Array<{ today: string }>>`SELECT app.school_today()::text AS today`;
  return row!.today;
}

/** The läsår today is in; between two, the latest that has ended (the next one has no lessons to show yet). */
export async function yearToShow(tx: PrismaClient, today: string): Promise<{ id: string; name: string; startDate: Date; endDate: Date } | null> {
  const select = { id: true, name: true, startDate: true, endDate: true } as const;
  const current = await tx.academicYear.findFirst({
    where: { startDate: { lte: dayDate(today) }, endDate: { gte: dayDate(today) } },
    select,
    orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
  });
  if (current) return current;
  return tx.academicYear.findFirst({
    where: { endDate: { lt: dayDate(today) } },
    select,
    orderBy: [{ endDate: 'desc' }, { id: 'asc' }],
  });
}

@Injectable()
export class GuardianAttendanceService {
  constructor(private readonly prisma: PrismaService) {}

  async child(studentId: string, user: AuthenticatedUser): Promise<ChildAttendance> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      // users_guardian_children_select answers linked children only, so a stranger, a pupil who left and a linked adult are one 404.
      const child = await tx.user.findFirst({
        where: { id: studentId, role: 'STUDENT', isActive: true },
        select: { id: true },
      });
      if (!child) throw studentNotFound();

      const [window] = await tx.$queryRaw<Array<{ shares: boolean; keptFrom: string | null }>>`
        SELECT shares, kept_from::text AS "keptFrom" FROM app.guardian_attendance_window()`;
      if (!window?.shares) return { state: 'NOT_SHARED' as const };
      if (await pupilIsOfAge(tx, child.id)) return { state: 'OF_AGE' as const };

      const today = await databaseToday(tx);
      const year = await yearToShow(tx, today);
      // Asked and answered, whatever it holds: the read is of the child's attendance.
      await recordRead(tx, 'ATTENDANCE', [child.id], user.channel);
      if (!year) {
        return { state: 'SHARED' as const, today, from: null, to: null, yearName: null, cutByRetention: false, months: [] };
      }

      const start = asDay(year.startDate);
      const end = asDay(year.endDate);
      const cutByRetention = window.keptFrom !== null && window.keptFrom > start;
      const from = cutByRetention ? window.keptFrom! : start;
      const to = end < today ? end : today;
      const rows = await tx.$queryRaw<AttendanceRow[]>`
        SELECT day, starts_at AS "startsAt", ends_at AS "endsAt", subject, status, cover
          FROM app.guardian_child_attendance(${child.id}::uuid, ${from}::date, ${to}::date)`;
      const timezone = await schoolTimezone(tx, schoolId);
      return {
        state: 'SHARED' as const,
        today,
        from,
        to,
        yearName: year.name,
        cutByRetention,
        months: attendanceMonths(rows, today, timezone),
      };
    });
  }

  async settings(user: AuthenticatedUser): Promise<GuardianAttendanceSettingsView> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => this.settingsIn(tx, schoolId));
  }

  async saveSettings(shares: boolean, user: AuthenticatedUser): Promise<GuardianAttendanceSettingsView> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      // The database stamps who turned it and when, and asks itself whether this administrator decides.
      await tx.guardianAttendanceSettings.upsert({
        where: { schoolId },
        create: { schoolId, shares },
        update: { shares },
      });
      return this.settingsIn(tx, schoolId);
    });
  }

  private async settingsIn(tx: PrismaClient, schoolId: string): Promise<GuardianAttendanceSettingsView> {
    const row = await tx.guardianAttendanceSettings.findUnique({
      where: { schoolId },
      select: { shares: true, updatedAt: true },
    });
    const today = await databaseToday(tx);
    const from = shiftDay(today, -7);
    const to = shiftDay(today, -1);
    const [counted] = await tx.$queryRaw<Array<{ lessons: number }>>`
      SELECT count(*)::int AS lessons
        FROM generate_series(${from}::date, ${to}::date, interval '1 day') AS d
       CROSS JOIN LATERAL app.lessons_without_attendance(d::date)`;
    return {
      shares: row?.shares ?? false,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      lastWeek: { from, to, unreportedLessons: counted?.lessons ?? 0 },
    };
  }
}
