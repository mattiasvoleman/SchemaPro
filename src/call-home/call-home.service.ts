import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { calendarLessonRosters } from '../calendar/lesson-roster';
import { schoolDayOf } from '../calendar/moved-from';
import { parseUtcDate } from '../calendar/publish-days';
import { CALL_HOME_NOT_YOURS } from '../common/problems';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';

export interface CallHomeGuardian {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
}

export interface CallHomeView {
  /** The pupil is of age: no guardian is to be called. */
  ofAge: boolean;
  /** The pupil's own number, given for a pupil of age alone; null when there is none. */
  pupilPhone: string | null;
  guardians: CallHomeGuardian[];
}

export interface MenteeView {
  id: string;
  firstName: string;
  lastName: string;
  className: string | null;
}

interface ContactRow {
  personId: string;
  isPupil: boolean;
  firstName: string;
  lastName: string;
  phone: string | null;
}

/**
 * Ring hem (D3): the numbers a teacher is given to call about a pupil.
 *
 * WHO may ask is decided here: the pupil's mentor today, or a teacher who
 * stands on a lesson of today's, not cancelled, that the pupil is listed on
 * today. WHAT is answered is the database's (app.call_home_contacts,
 * 20270513090000): nothing for a pupil with a protected identity, never a
 * protected guardian, and for a pupil of age no guardian at all.
 *
 * One pupil at a time, on a press, never a class's numbers at once, so that the
 * read log says whose family was looked up.
 */
@Injectable()
export class CallHomeService {
  constructor(private readonly prisma: PrismaService) {}

  async contacts(studentId: string, user: AuthenticatedUser): Promise<CallHomeView> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      if (!(await this.mayCall(tx, schoolId, studentId, user))) {
        // The same answer for any id that is not theirs, known or not.
        throw new ForbiddenException({
          message: 'Du når numren för elever i din mentorsklass och för elever på dina lektioner i dag.',
          code: CALL_HOME_NOT_YOURS,
        });
      }
      const rows = await tx.$queryRaw<ContactRow[]>(Prisma.sql`
        SELECT "personId"::text AS "personId", "isPupil", "firstName", "lastName", "phone"
          FROM app.call_home_contacts(${studentId}::uuid)`);
      const own = rows.find((row) => row.isPupil);
      const guardians = rows.flatMap((row) =>
        row.isPupil || row.phone === null ? [] : [{ id: row.personId, firstName: row.firstName, lastName: row.lastName, phone: row.phone }],
      );
      const pupilPhone = own?.phone ?? null;

      // Logged where a number is given out: nothing was shown otherwise.
      const named = guardians.map((guardian) => guardian.id);
      if (named.length > 0) await recordRead(tx, 'GUARDIANS', [studentId, ...named], user.channel);
      const called = pupilPhone === null ? named : [studentId];
      if (called.length > 0) await recordRead(tx, 'PEOPLE', called, user.channel);

      return { ofAge: own !== undefined, pupilPhone, guardians };
    });
  }

  /** The caller's mentees today, by name and class. No numbers: those are asked pupil by pupil. */
  async mentees(user: AuthenticatedUser): Promise<{ pupils: MenteeView[] }> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ ids: string[] | null }>>(Prisma.sql`SELECT app.ack_mentee_ids()::text[] AS "ids"`);
      const ids = row?.ids ?? [];
      if (ids.length === 0) return { pupils: [] };
      const pupils = await tx.user.findMany({
        where: { id: { in: ids }, schoolId, role: 'STUDENT', isActive: true },
        select: { id: true, firstName: true, lastName: true, studentGroup: { select: { name: true } } },
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
      });
      await recordRead(tx, 'ROSTER', pupils.map((pupil) => pupil.id), user.channel);
      return {
        pupils: pupils.map((pupil) => ({
          id: pupil.id,
          firstName: pupil.firstName,
          lastName: pupil.lastName,
          className: pupil.studentGroup?.name ?? null,
        })),
      };
    });
  }

  private async mayCall(tx: PrismaClient, schoolId: string, studentId: string, user: AuthenticatedUser): Promise<boolean> {
    if (!user.userId) return false;
    const [mentor] = await tx.$queryRaw<Array<{ ok: boolean | null }>>(
      Prisma.sql`SELECT ${studentId}::uuid = ANY (app.ack_mentee_ids()) AS "ok"`,
    );
    if (mentor?.ok) return true;
    const today = await schoolDayOf(tx);
    const lessons = await tx.calendarLesson.findMany({
      where: { schoolId, date: parseUtcDate(today), status: { not: 'CANCELLED' }, teachers: { some: { teacherId: user.userId } } },
      select: { id: true, subjectId: true, studentGroupId: true, extraGroups: { select: { studentGroupId: true } } },
    });
    // The register's own list, so that a pupil moved to another lesson for the day counts where they were moved.
    const rosters = await calendarLessonRosters(tx, lessons, { pupils: 'ACTIVE', among: [studentId] });
    return [...rosters.values()].some((pupils) => pupils.has(studentId));
  }
}
