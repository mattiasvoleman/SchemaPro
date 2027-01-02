import type { Prisma, PrismaClient } from '@prisma/client';
import { publishSkips, toDateString, type PublishDaysContext } from '../calendar/publish-days';
import { schoolTimezone } from '../cover/cover-context';
import { landingContextOf } from '../publication/landing-context';
import type { ChangeKind } from './class-teacher.types';

/*
 * A DAY THE PUBLISHED CALENDAR DOES NOT HOLD YET (M25). A klasslärare may move one date's lesson to another week, and a day that is not published has no dated lessons: the clash rule
 * finds nothing there, and the publication of that day later lays the template's lessons beside the moved one, so that the class can have two at once. Such a move is refused
 * (NOT_PUBLISHED) wherever the draft is judged or written.
 *
 * A day is published when it holds a dated lesson of the year that came from the template and was not moved there. A cancelled one counts: a day where everything is cancelled is
 * published, and a schedule-breaking activity (a theme day) cancels a day's lessons and takes none of them away. A lov and a closed class have no rows for a reason of their own, so they
 * are asked about too, and are answered as the clash they are (BREAK, dated-conflicts.ts). The day the lesson stands on, and the one it was moved from, are never refused.
 *
 * A weekday on which the grundschema has no lesson for any class has no rows either, and is refused the same way although there is nothing to publish. The rule is not widened to
 * "a published day before and after": a school that has published some weeks and left a gap would then be let into the gap, which is what the rule is there to stop.
 */

/** One lesson's move to another day, as much of it as the question needs. */
export interface DayMoveAsked {
  schoolId: string;
  academicYearId: string;
  studentGroupId: string;
  /** Where the lesson stands, and the day it was moved from, if it was. */
  date: Date;
  movedFromDate: Date | null;
  targetDate: Date;
  targetStart: Date;
  targetEnd: Date;
}

/** Where the question takes its facts from: the database for one draft, or what was read for a list of them (evaluate-scope.ts). */
export interface PublishedDayReads {
  dayIsPublished(schoolId: string, academicYearId: string, day: string): Promise<boolean>;
  landing(academicYearId: string, day: string): Promise<PublishDaysContext>;
}

/** The rows that make a day published, for the days asked. */
export const publishedRowsWhere = (schoolId: string, academicYearId: string, days: readonly string[]): Prisma.CalendarLessonWhereInput => ({
  schoolId,
  masterLessonId: { not: null },
  studentGroup: { academicYearId },
  // A row belongs to the day it was published on: where it stands while it has not been moved, and where it was moved from once it has (another hour of the same day too).
  OR: [
    { movedFromDate: null, date: { in: days.map((day) => new Date(`${day}T00:00:00.000Z`)) } },
    { movedFromDate: { in: days.map((day) => new Date(`${day}T00:00:00.000Z`)) } },
  ],
});

export const directDayReads = (tx: PrismaClient, timezone: string): PublishedDayReads => ({
  dayIsPublished: async (schoolId, academicYearId, day) =>
    Boolean(await tx.calendarLesson.findFirst({ where: publishedRowsWhere(schoolId, academicYearId, [day]), select: { id: true } })),
  landing: (academicYearId, day) => landingContextOf(tx, academicYearId, day, day, timezone),
});

/** A class's time on a day, asked about before a lesson is put there. */
export interface DayAsked {
  schoolId: string;
  academicYearId: string;
  studentGroupId: string;
  /** YYYY-MM-DD. */
  day: string;
  targetStart: Date;
  targetEnd: Date;
}

/** Whether the day has no published schedule. A published day costs one statement; only an unpublished one asks for the lov. */
export async function dayIsUnpublished(asked: DayAsked, reads: PublishedDayReads): Promise<boolean> {
  if (await reads.dayIsPublished(asked.schoolId, asked.academicYearId, asked.day)) return false;
  const skipped = publishSkips(
    { studentGroupId: asked.studentGroupId, startTime: asked.targetStart, endTime: asked.targetEnd },
    asked.day,
    await reads.landing(asked.academicYearId, asked.day),
  );
  return skipped === null;
}

/** Whether the move goes to a day with no published schedule. */
export async function movesToUnpublishedDay(move: DayMoveAsked, reads: PublishedDayReads): Promise<boolean> {
  const day = toDateString(move.targetDate);
  if (day === toDateString(move.date) || (move.movedFromDate && day === toDateString(move.movedFromDate))) return false;
  return dayIsUnpublished(
    { schoolId: move.schoolId, academicYearId: move.academicYearId, studentGroupId: move.studentGroupId, day, targetStart: move.targetStart, targetEnd: move.targetEnd },
    reads,
  );
}

/** The same question of a draft that is about to be written, which reads its lesson. */
export async function draftMovesToUnpublishedDay(
  tx: PrismaClient,
  schoolId: string,
  draft: { kind: ChangeKind; calendarLessonId: string | null; targetDate: Date | null; targetStart: Date | null; targetEnd: Date | null },
): Promise<boolean> {
  const { kind, calendarLessonId, targetDate, targetStart, targetEnd } = draft;
  if (kind !== 'OCCASION_MOVE' || !calendarLessonId || !targetDate || !targetStart || !targetEnd) return false;
  const lesson = await tx.calendarLesson.findUnique({
    where: { id: calendarLessonId },
    select: { date: true, movedFromDate: true, studentGroupId: true, studentGroup: { select: { academicYearId: true } } },
  });
  if (!lesson) return false;
  return movesToUnpublishedDay(
    {
      schoolId,
      academicYearId: lesson.studentGroup.academicYearId,
      studentGroupId: lesson.studentGroupId,
      date: lesson.date,
      movedFromDate: lesson.movedFromDate,
      targetDate,
      targetStart,
      targetEnd,
    },
    directDayReads(tx, await schoolTimezone(tx, schoolId)),
  );
}
