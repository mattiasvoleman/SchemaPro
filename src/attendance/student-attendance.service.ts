import { Injectable } from '@nestjs/common';
import { Prisma, type AttendanceStatus } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { asDay, schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { schoolClock } from '../family/family-schedule.service';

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

/**
 * A pupil's own attendance, for /student/attendance: the lesson's day and
 * time (on the school's clock, as the pupil's week says it), its subject and
 * the mark, and nothing else of the row.
 *
 * The database decides whose marks and which (app.pupil_own_attendance,
 * 20270427090000): it takes no argument and answers an active pupil their own
 * latest 200, the latest saved first, each with its lesson, also one of a
 * class or a teaching group they have left.
 */
@Injectable()
export class StudentAttendanceService {
  constructor(private readonly prisma: PrismaService) {}

  async own(user: AuthenticatedUser): Promise<OwnAttendance> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const marks = await tx.$queryRaw<OwnMark[]>`
        SELECT status, day, starts_at AS "startsAt", ends_at AS "endsAt", subject FROM app.pupil_own_attendance()`;
      const timezone = await schoolTimezone(tx, schoolId);
      const purged = await tx.$queryRaw<Array<{ purged_before: Date }>>(
        Prisma.sql`SELECT purged_before FROM app.retention_purged_before() WHERE data_type = 'ATTENDANCE'`,
      );
      // As the pupil's own week does: the function leaves the reader out, so a pupil's read of their own writes no row.
      await recordRead(tx, 'ATTENDANCE', [user.userId], user.channel);
      return {
        purgedBefore: purged[0] ? asDay(purged[0].purged_before) : null,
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
