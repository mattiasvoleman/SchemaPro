import type { LessonRecurrence } from '@prisma/client';
import type { TeachingLesson } from './teacher-day';

/*
 * FÖRLÄGGNINGAR SOM LÅS, LÄSTA SOM MOTORN FÅR DEM (g557 L-1 och L-7, g568 M-5).
 *
 * A förläggning (a row of TeachingRequirementPlacements) is a lock to the engine when it names a room: Generera sends the ROW as a fixed lesson, whether or not a lesson has been written from it, and
 * with the post's class and dates and the row's own day, start, length and weeks. Without a room it is a pinned lesson, which the engine places itself, and a block's förläggning is a table of its own
 * and always a pin (placed-lessons.ts, lockedRowsOf). The lesson Generera writes from a row stands in the grundschema, locked and marked `fromPlacement`, and is not one of the lessons it keeps
 * (preserved-lessons.ts): the next Generera writes it again from the row, so the engine never reads it.
 *
 * The two readers of the lunch rule that the engine's request must agree with, the judge's database read (calendar/lunch-break-reads.ts) and the world in memory (swaps/swap-snapshot.ts), read
 * what the engine is sent: the lessons Generera keeps, and these rows. A lesson written from a förläggning and kept by nothing else is no lock of its own to either. So a row that is not written in
 * yet, was moved after its lesson was written, or whose lesson was parked, is a lock where the row stands; a lesson whose row is gone or has no room is none.
 *
 * THE ROWS ARE READ IN ONE STATEMENT FOR THE WHOLE YEAR, by readLunchYear (lunch-year-reads.ts), with the school's other lunch reads: the judge asks in every school with a lunch rule, and a change of many
 * lessons has a budget of statements (mass-edit.dto.ts). This file holds the shape of a row and how it becomes a lock (placementLockOfRow), which that statement's reader applies.
 *
 * ONLY AN ADMINISTRATOR READS THE ROWS (g618 L-4). The table's select policy is the school's SCHOOL_ADMIN alone (teaching_requirement_placements_admin_select, migration
 * 20270207090000_forlagda_poster), and a caller of another role reads NO rows and no error: the judge and the world would then miss these locks and let a lesson take a class's only break
 * that the engine then refuses the week for. Every route that reaches them is SCHOOL_ADMIN today (master-lessons, calendar, mass-edit, lesson-split, swaps, board-fill), so a route opened to
 * another role must read them as the administrator, or not reach them.
 */

/** A förläggning with a room as a lock of its weekday: the shape the lunch rule's locks have (swaps/lunch-break.ts, WindowedLock). */
export interface PlacementLock {
  id: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  groupIds: string[];
  /** The post's subject, which with the weeks tells a lesson written from the row from a lesson of another one at the same time (the day maximum). */
  subjectId?: string;
  /** Whose lesson it is (the row's own teacher on a post that shares its lessons, else the post's), and the post's medlärare: a teacher's day counts the row. */
  teacherId?: string;
  coTeacherId?: string;
  /** The weeks it runs in, absent for every week: the post's dates, and the row's odd or even weeks. */
  window?: { startDate: string | null; endDate: string | null; recurrence: LessonRecurrence };
}

export interface PlacementRow {
  id: string;
  dayOfWeek: number;
  startTime: Date;
  minutes: number;
  recurrence: LessonRecurrence;
  studentGroupId: string;
  subjectId?: string;
  teacherId?: string | null;
  coTeacherId?: string | null;
  startDate: Date | null;
  endDate: Date | null;
}

const minutesOf = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const dayOf = (date: Date | null): string | null => (date == null ? null : date.toISOString().slice(0, 10));

/** A förläggning with a room that no lesson stands for, as the breach functions of a week read it. */
export function teachingLessonOfRow(row: PlacementLock): TeachingLesson {
  return {
    id: row.id,
    dayOfWeek: row.dayOfWeek,
    startMinutes: row.startMinutes,
    endMinutes: row.endMinutes,
    recurrence: row.window?.recurrence ?? 'ALL_WEEKS',
    startDate: row.window?.startDate ?? null,
    endDate: row.window?.endDate ?? null,
  };
}

/** What a row and the lesson written from it share: the day, the class, the subject, the hours and the weeks. */
export interface WrittenFromRow {
  dayOfWeek: number;
  studentGroupId: string;
  subjectId: string;
  startMinutes: number;
  endMinutes: number;
  recurrence: LessonRecurrence;
  startDate: string | null;
  endDate: string | null;
}

/**
 * The rows that no lesson on the board stands for, each with the classes it is still a lesson of its own for: `written` are the lessons that are their rows' and nothing else's (locked
 * from a förläggning, generated, with no second class and no named pupils). The board's world (swap-context.ts) and the warnings of a write (calendar/week-placements.ts) read them here.
 */
export function unwrittenPlacements(rows: readonly PlacementLock[], written: Iterable<WrittenFromRow>): PlacementLock[] {
  const stands = new Set<string>();
  for (const lesson of written) {
    stands.add(`${lesson.dayOfWeek}|${placementKey(lesson.studentGroupId, lesson.subjectId, lesson.startMinutes, lesson.endMinutes, lesson.recurrence, lesson.startDate, lesson.endDate)}`);
  }
  return rows.flatMap((row) => {
    const groupIds = row.groupIds.filter(
      (groupId) => !stands.has(`${row.dayOfWeek}|${placementKey(groupId, row.subjectId, row.startMinutes, row.endMinutes, row.window?.recurrence ?? 'ALL_WEEKS', row.window?.startDate, row.window?.endDate)}`),
    );
    return groupIds.length === 0 ? [] : [{ ...row, groupIds }];
  });
}

/** A row as the lock the lunch rule reads. */
export function placementLockOfRow(row: PlacementRow): PlacementLock {
  const start = minutesOf(row.startTime);
  return {
    // A prefix, so that a row is never taken for a lesson that leaves.
    id: `row:${row.id}`,
    dayOfWeek: row.dayOfWeek,
    startMinutes: start,
    endMinutes: start + row.minutes,
    groupIds: [row.studentGroupId],
    ...(row.subjectId ? { subjectId: row.subjectId } : {}),
    ...(row.teacherId ? { teacherId: row.teacherId } : {}),
    ...(row.coTeacherId ? { coTeacherId: row.coTeacherId } : {}),
    ...(row.startDate != null || row.endDate != null || row.recurrence !== 'ALL_WEEKS'
      ? { window: { startDate: dayOf(row.startDate), endDate: dayOf(row.endDate), recurrence: row.recurrence } }
      : {}),
  };
}

/**
 * A lesson of a class by when it is held: its subject, hours, weeks (odd or even) and dates. A lesson written from a förläggning and the row it was written from have the same, so the two are
 * one lesson of the day; a row of another post at the same time has not.
 */
export const placementKey = (groupId: string, subjectId: string | undefined, start: number, end: number, recurrence: string | null | undefined, from: string | null | undefined, to: string | null | undefined): string =>
  `${groupId}|${subjectId ?? ''}|${start}|${end}|${recurrence ?? 'ALL_WEEKS'}|${from ?? ''}|${to ?? ''}`;
