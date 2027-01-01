import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type AttendanceStatus, type PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ACADEMIC_YEAR_NOT_FOUND } from '../common/problems';
import { requireSchoolId } from '../common/utils/request-context';
import { asDay, schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { schoolClock } from '../family/family-schedule.service';
import { attendanceMonths, type AttendanceMonthView, type AttendanceRow } from '../guardian-attendance/attendance-view';
import { databaseToday, yearToShow } from '../guardian-attendance/guardian-attendance.service';

/** A row of app.pupil_own_attendance: a mark, with its lesson. */
interface OwnMark {
  status: AttendanceStatus;
  day: Date;
  startsAt: Date;
  endsAt: Date;
  subject: string;
}

export interface OwnAttendanceRecord {
  status: AttendanceStatus;
  /** HH:MM on the school's clock. Every mark comes with its lesson; the web reads the field as one that may be null. */
  lesson: { date: string; start: string; end: string; subject: string } | null;
}

export interface OwnAttendance {
  /** How far the school has purged its attendance: marks from before this day are gone. Null when none has been. */
  purgedBefore: string | null;
  records: OwnAttendanceRecord[];
}

interface BegunYear {
  id: string;
  name: string;
  startDate: Date;
  endDate: Date;
}

/** A pupil's own läsår, for /student/attendance. */
export interface OwnAttendanceYear {
  /** The läsår shown and how much of it: to its last day, or to today while it runs. Null when the school has had none yet. */
  year: { id: string; name: string; from: string; to: string } | null;
  /** The läsår the pupil has been in a class in or has a mark in, and today's (or the latest that has ended), newest first. */
  years: Array<{ id: string; name: string }>;
  /** How far the school has purged its attendance: marks from before this day are gone. Null when none has been. */
  purgedBefore: string | null;
  /** Lessons somebody has marked the pupil on, and how many of them they were at, on time or late. */
  marked: number;
  attended: number;
  /** As the guardian's (attendance-view.ts). Every lesson here is a marked one, so `unreported` is 0 and says nothing of those nobody marked. */
  months: AttendanceMonthView[];
}

/**
 * A pupil's own attendance, for /student/attendance: the lesson's day and
 * time (on the school's clock, as the pupil's week says it), its subject and
 * the mark, and nothing else of the row.
 *
 * The database decides whose marks (app.pupil_own_attendance_between,
 * 20270505090000): it takes a period and no person, and answers an active
 * pupil their own marks in it, each with its lesson, also one of a class or a
 * teaching group they have left.
 */
@Injectable()
export class StudentAttendanceService {
  constructor(private readonly prisma: PrismaService) {}

  /** One läsår of it, every mark: the one asked for, or today's (the latest that has ended, between two). */
  async year(user: AuthenticatedUser, yearId?: string): Promise<OwnAttendanceYear> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const today = await databaseToday(tx);
      const own = await this.yearsOf(tx, schoolId, user.userId!, today);
      const current = await yearToShow(tx, today);
      const choices = current && !own.some((year) => year.id === current.id) ? [current, ...own] : own;
      const shown = yearId === undefined ? current : choices.find((year) => year.id === yearId);
      // A läsår of another school, one that has not begun and an earlier one the pupil had neither a class nor a mark in are one answer.
      if (shown === undefined) throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
      await recordRead(tx, 'ATTENDANCE', [user.userId], user.channel);
      const purgedBefore = await this.purgedBefore(tx);
      const years = choices
        .sort((a, b) => b.startDate.getTime() - a.startDate.getTime() || a.id.localeCompare(b.id))
        .map(({ id, name }) => ({ id, name }));
      if (shown === null) return { year: null, years, purgedBefore, marked: 0, attended: 0, months: [] };

      const from = asDay(shown.startDate);
      const end = asDay(shown.endDate);
      const to = end < today ? end : today;
      const rows = await tx.$queryRaw<Array<Omit<AttendanceRow, 'cover'>>>`
        SELECT status, day, starts_at AS "startsAt", ends_at AS "endsAt", subject FROM app.pupil_own_attendance_between(${from}::date, ${to}::date)`;
      return {
        year: { id: shown.id, name: shown.name, from, to },
        years,
        purgedBefore,
        marked: rows.length,
        attended: rows.filter((row) => row.status === 'PRESENT' || row.status === 'LATE').length,
        months: attendanceMonths(
          rows.map((row) => ({ ...row, cover: null })),
          today,
          await schoolTimezone(tx, schoolId),
        ),
      };
    });
  }

  /**
   * The läsår that have begun and that the pupil has been in a class in (their own rows of the class history, by the database's rule)
   * or has a mark in: the class history begins with the class a pupil had when it was introduced, and a pupil may be marked in a
   * teaching group while in no class.
   */
  private async yearsOf(tx: PrismaClient, schoolId: string, pupilId: string, today: string): Promise<BegunYear[]> {
    const begun = { schoolId, startDate: { lte: new Date(`${today}T00:00:00.000Z`) } };
    const select = { id: true, name: true, startDate: true, endDate: true };
    const withClass = await tx.academicYear.findMany({ where: { ...begun, studentEnrollments: { some: { studentId: pupilId } } }, select });
    const withMark = await tx.$queryRaw<BegunYear[]>`
      SELECT y."id", y."name", y."startDate", y."endDate" FROM "AcademicYears" y
       WHERE y."schoolId" = ${schoolId}::uuid AND y."startDate" <= ${today}::date AND y."id" <> ALL (${withClass.map((year) => year.id)}::uuid[])
         AND EXISTS (SELECT 1 FROM app.pupil_own_attendance_between(y."startDate", least(y."endDate", ${today}::date)))`;
    return [...withClass, ...withMark];
  }

  private async purgedBefore(tx: PrismaClient): Promise<string | null> {
    const purged = await tx.$queryRaw<Array<{ purged_before: Date }>>(
      Prisma.sql`SELECT purged_before FROM app.retention_purged_before() WHERE data_type = 'ATTENDANCE'`,
    );
    return purged[0] ? asDay(purged[0].purged_before) : null;
  }

  /** The latest 200, as the page asked before it showed a läsår: for a page that was open then. */
  async own(user: AuthenticatedUser): Promise<OwnAttendance> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const marks = await tx.$queryRaw<OwnMark[]>`
        SELECT status, day, starts_at AS "startsAt", ends_at AS "endsAt", subject FROM app.pupil_own_attendance()`;
      const timezone = await schoolTimezone(tx, schoolId);
      const purgedBefore = await this.purgedBefore(tx);
      // As the pupil's own week does: the function leaves the reader out, so a pupil's read of their own writes no row.
      await recordRead(tx, 'ATTENDANCE', [user.userId], user.channel);
      return {
        purgedBefore,
        records: marks.map((mark) => ({
          status: mark.status,
          lesson: {
            date: asDay(mark.day),
            start: schoolClock(mark.startsAt, timezone),
            end: schoolClock(mark.endsAt, timezone),
            subject: mark.subject,
          },
        })),
      };
    });
  }
}
