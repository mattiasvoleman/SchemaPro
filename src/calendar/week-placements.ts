import type { LessonRecurrence, PrismaClient } from '@prisma/client';
import { readLunchYear } from '../common/lunch-year-reads';
import { teachingLessonOfRow, unwrittenPlacements, type PlacementLock } from '../common/placement-locks';
import type { TeachingLesson } from '../common/teacher-day';

/*
 * THE FÖRLÄGGNINGAR A WEEK HOLDS THOUGH NO LESSON STANDS FOR THEM, AS THE WARNINGS OF A WRITE COUNT THEM (L2d).
 *
 * The engine is sent every förläggning with a room as a lock (common/placement-locks.ts), and the board counts in a post's ämnesfördelning and a teacher's day those that no lesson on it was
 * written from (swaps/swap-context.ts). A warning of an edit that left them out said nothing of a day the next Generera finds full. They are read in the statement the lunch rule reads them in,
 * once a transaction: a Ta in and Flera på en gång write many lessons, and nothing that writes lessons writes a förläggning.
 */

/** A lesson of the week the warning reads: enough to tell whether it stands for a förläggning. Its classes and pupils come as counts, or as the rows a Ta in's batch keeps. */
export interface WeekRow {
  dayOfWeek: number;
  studentGroupId: string;
  subjectId: string;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  fromPlacement?: boolean;
  isGenerated?: boolean;
  _count?: { extraGroups: number; participants: number };
  extraGroups?: readonly unknown[];
  participants?: readonly unknown[];
}

const PLACEMENTS = new WeakMap<object, Map<string, Promise<PlacementLock[]>>>();

function placementsOfYear(tx: PrismaClient, academicYearId: string, schoolId: string): Promise<PlacementLock[]> {
  let years = PLACEMENTS.get(tx);
  if (!years) PLACEMENTS.set(tx, (years = new Map()));
  let answer = years.get(academicYearId);
  if (!answer) {
    answer = readLunchYear(tx, { academicYearId, schoolId }).then((reads) => reads.placements);
    years.set(academicYearId, answer);
    answer.catch(() => years.delete(academicYearId));
  }
  return answer;
}

const minutes = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const day = (date: Date | null): string | null => (date === null ? null : date.toISOString().slice(0, 10));
const linked = (row: WeekRow): number => (row._count ? row._count.extraGroups + row._count.participants : (row.extraGroups?.length ?? 0) + (row.participants?.length ?? 0));

/**
 * The förläggningar of `wanted` that none of the week's lessons stands for, each as a lesson of the week and with whose it is. `week` holds every lesson that could stand for one: a post's
 * week, or a teacher's.
 */
export async function unwrittenInWeek(
  tx: PrismaClient,
  of: { academicYearId: string; schoolId: string },
  week: readonly WeekRow[],
  wanted: (row: PlacementLock) => boolean,
): Promise<Array<TeachingLesson & { teacherId: string | null; coTeacherId: string | null }>> {
  const rows = (await placementsOfYear(tx, of.academicYearId, of.schoolId)).filter(wanted);
  if (rows.length === 0) return [];
  const stands = week
    .filter((lesson) => lesson.fromPlacement === true && lesson.isGenerated === true && linked(lesson) === 0)
    .map((lesson) => ({
      dayOfWeek: lesson.dayOfWeek,
      studentGroupId: lesson.studentGroupId,
      subjectId: lesson.subjectId,
      startMinutes: minutes(lesson.startTime),
      endMinutes: minutes(lesson.endTime),
      recurrence: lesson.recurrence,
      startDate: day(lesson.startDate),
      endDate: day(lesson.endDate),
    }));
  return unwrittenPlacements(rows, stands).map((row) => ({ ...teachingLessonOfRow(row), teacherId: row.teacherId ?? null, coTeacherId: row.coTeacherId ?? null }));
}
