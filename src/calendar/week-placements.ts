import type { LessonRecurrence, PrismaClient } from '@prisma/client';
import { readLunchYear, type LunchYearReads } from '../common/lunch-year-reads';
import { pairsOf, ruledWeeksOf, teachingLessonOfRow, type PlacementLock } from '../common/placement-locks';
import type { TeachingLesson } from '../common/teacher-day';

/*
 * THE FÖRLÄGGNINGAR A WEEK HOLDS, AS THE WARNINGS OF A WRITE COUNT THEM (L2d, L2e).
 *
 * The engine holds every förläggning where its row says (common/placement-locks.ts), and the board counts each in a post's ämnesfördelning and a teacher's day (swaps/swap-context.ts). A warning of an
 * edit that left them out said nothing of a day the next Generera finds full. They are read in the statement the lunch rule reads them in, once a transaction: a Ta in and Flera på en gång write many
 * lessons, and nothing that writes lessons writes a förläggning.
 */

/** A lesson of the week the warning reads. */
export interface WeekRow {
  id: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
}

const YEARS = new WeakMap<object, Map<string, Promise<LunchYearReads>>>();

function yearOf(tx: PrismaClient, academicYearId: string, schoolId: string): Promise<LunchYearReads> {
  let years = YEARS.get(tx);
  if (!years) YEARS.set(tx, (years = new Map()));
  let answer = years.get(academicYearId);
  if (!answer) {
    answer = readLunchYear(tx, { academicYearId, schoolId });
    years.set(academicYearId, answer);
    answer.catch(() => years.delete(academicYearId));
  }
  return answer;
}

const minutes = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const day = (date: Date | null): string | null => (date === null ? null : date.toISOString().slice(0, 10));

/** Whether the row stands where the lesson written from it does, in the same weeks: then it is that lesson to whoever asks about it. Whose day it counts in is the row's say. */
const says = (row: PlacementLock, lesson: WeekRow): boolean =>
  row.dayOfWeek === lesson.dayOfWeek &&
  row.startMinutes === minutes(lesson.startTime) &&
  row.endMinutes === minutes(lesson.endTime) &&
  (row.window?.recurrence ?? 'ALL_WEEKS') === lesson.recurrence &&
  (row.window?.startDate ?? null) === day(lesson.startDate) &&
  (row.window?.endDate ?? null) === day(lesson.endDate);

/** A week's lessons and the förläggningar in it, as lessons of the week. */
export interface WeekWithRows<Lesson> {
  week: Lesson[];
  placed: Array<TeachingLesson & { teacherId: string | null; coTeacherId: string | null }>;
}

/**
 * A week's lessons and the förläggningar of `wanted`, each lesson counted once, in each of the weeks a rule is held in (placement-locks.ts ruledWeeksOf) for a write of the lessons `changed`: one
 * week where every written lesson says what its row says. A row that stands where its written lesson does goes under the lesson's id, so that an edit of that lesson is told of what the row is part
 * of.
 */
export async function weeksWithRows<Lesson extends WeekRow>(
  tx: PrismaClient,
  of: { academicYearId: string; schoolId: string },
  week: readonly Lesson[],
  wanted: (row: PlacementLock) => boolean,
  changed: readonly string[],
): Promise<Array<WeekWithRows<Lesson>>> {
  const { placements, countedByRow, apart } = await yearOf(tx, of.academicYearId, of.schoolId);
  const rows = placements.filter(wanted);
  const written = new Map(week.flatMap((lesson) => (countedByRow.has(lesson.id) ? [[countedByRow.get(lesson.id)!, lesson] as const] : [])));
  return ruledWeeksOf(pairsOf(countedByRow, apart))(changed).map((ruled) => ({
    week: week.filter((lesson) => !ruled.skips(lesson.id)),
    placed: rows
      .filter((row) => !ruled.skips(row.id))
      .map((row) => {
        const lesson = written.get(row.id);
        return { ...teachingLessonOfRow(row), ...(lesson && says(row, lesson) ? { id: lesson.id } : {}), teacherId: row.teacherId ?? null, coTeacherId: row.coTeacherId ?? null };
      }),
  }));
}
