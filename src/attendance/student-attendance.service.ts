import { Injectable } from '@nestjs/common';
import { Prisma, type AttendanceStatus } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { asDay, schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { schoolClock } from '../family/family-schedule.service';

/** The pupil's page lists this many marks, the latest saved first. */
export const OWN_ATTENDANCE_LIMIT = 200;

export interface OwnAttendanceRecord {
  status: AttendanceStatus;
  /** HH:MM on the school's clock. Null where the pupil no longer reads the lesson: one of a class or a teaching group they have left. */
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
 * Read under the pupil's own row security: their own marks
 * (attendance_student_select) and the lessons they read today.
 */
@Injectable()
export class StudentAttendanceService {
  constructor(private readonly prisma: PrismaService) {}

  async own(user: AuthenticatedUser): Promise<OwnAttendance> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const marks = await tx.attendanceRecord.findMany({
        where: { schoolId, studentId: user.userId },
        select: { calendarLessonId: true, status: true },
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        take: OWN_ATTENDANCE_LIMIT,
      });
      // The lessons apart from the marks: the relation is required, and row security may hide the lesson.
      const lessons =
        marks.length === 0
          ? []
          : await tx.calendarLesson.findMany({
              where: { schoolId, id: { in: marks.map((mark) => mark.calendarLessonId) } },
              select: { id: true, date: true, startsAt: true, endsAt: true, subject: { select: { name: true } } },
            });
      const lessonById = new Map(lessons.map((lesson) => [lesson.id, lesson]));
      const timezone = await schoolTimezone(tx, schoolId);
      const purged = await tx.$queryRaw<Array<{ purged_before: Date }>>(
        Prisma.sql`SELECT purged_before FROM app.retention_purged_before() WHERE data_type = 'ATTENDANCE'`,
      );
      // As the pupil's own week does: the function leaves the reader out, so a pupil's read of their own writes no row.
      await recordRead(tx, 'ATTENDANCE', [user.userId], user.channel);
      return {
        purgedBefore: purged[0] ? asDay(purged[0].purged_before) : null,
        records: marks.map((mark) => {
          const lesson = lessonById.get(mark.calendarLessonId);
          return {
            status: mark.status,
            lesson: lesson
              ? {
                  date: asDay(lesson.date),
                  start: schoolClock(lesson.startsAt, timezone),
                  end: schoolClock(lesson.endsAt, timezone),
                  subject: lesson.subject.name,
                }
              : null,
          };
        }),
      };
    });
  }
}
