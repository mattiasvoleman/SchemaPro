import type { LessonRecurrence } from '@prisma/client';
import type { TeachingLesson } from './teacher-day';

/*
 * FÖRLÄGGNINGAR SOM LÅS, LÄSTA SOM MOTORN FÅR DEM (g557 L-1 och L-7, g568 M-5, L2e).
 *
 * Generera holds every förläggning where its row says, whether or not a lesson has been written from it: a row with a room is sent as a fixed lesson, one without a room as a pinned lesson (the
 * engine chooses the room and holds the lesson to the school's rules), and a block's förläggning (TeachingBlockPlacements) as a pinned lesson of every member (placed-lessons.ts). So each row is
 * read as a lesson standing at its day, start and length, in its weeks and its post's dates, with its class, subject and teachers.
 *
 * The lesson Generera writes from a row stands in the grundschema, locked and marked `fromPlacement`, and is not one of the lessons it keeps (preserved-lessons.ts): the next Generera writes it
 * again from the row, so the engine never reads it. The row is counted for it, so it is not counted beside its row: countedByRowOf says which row each of them is counted by. A row that has not
 * been written in, or whose lesson is parked, counts where it stands; a lesson whose row is gone counts as the lesson on the board it is (the lunch rule, as before, counts no written lesson).
 *
 * THE ROWS AND THE WRITTEN LESSONS ARE READ IN ONE STATEMENT FOR THE WHOLE YEAR, by readLunchYear (lunch-year-reads.ts), with the school's other lunch reads: the judge asks in every school with
 * a lunch rule, and a change of many lessons has a budget of statements (mass-edit.dto.ts). This file holds the shape of a row, how it becomes a lock (placementLockOfRow) and the pairing.
 *
 * ONLY AN ADMINISTRATOR READS THE ROWS (g618 L-4). The tables' select policies are the school's SCHOOL_ADMIN alone (teaching_requirement_placements_admin_select, migration
 * 20270207090000_forlagda_poster, and teaching_block_placements_admin_select, 20270218090000), and a caller of another role reads NO rows and no error: the judge and the world would then miss
 * these locks and let a lesson take a class's only break that the engine then refuses the week for. Every route that reaches them is SCHOOL_ADMIN today (master-lessons, calendar, mass-edit,
 * lesson-split, swaps, board-fill), so a route opened to another role must read them as the administrator, or not reach them.
 */

/** A förläggning as a lock of its weekday: the shape the lunch rule's locks have (swaps/lunch-break.ts, WindowedLock). */
export interface PlacementLock {
  id: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  groupIds: string[];
  /** The post's subject: a post is a class (or group) and a subject. */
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

/** A förläggning as the breach functions of a week read it. */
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

/** A lesson Generera wrote from a förläggning that nothing else keeps: locked from it, generated, with no second class and no named pupils. */
export interface WrittenLesson {
  id: string;
  dayOfWeek: number;
  groupId: string;
  subjectId: string;
  startMinutes: number;
  endMinutes: number;
  recurrence: LessonRecurrence;
  startDate: string | null;
  endDate: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
  /** On the tray: a row is given to the lessons on the board first. */
  parked: boolean;
}

/** The weeks and the teachers of a row or a written lesson, and when in the week it stands. */
interface Held {
  dayOfWeek: number;
  startMinutes: number;
  recurrence: LessonRecurrence;
  startDate: string | null;
  endDate: string | null;
  teacherId: string | null;
  coTeacherId: string | null;
}

const sameTeachersAndWeeks = (a: Held, b: Held): boolean =>
  a.teacherId === b.teacherId && a.coTeacherId === b.coTeacherId && a.recurrence === b.recurrence && a.startDate === b.startDate && a.endDate === b.endDate;

/** The order the two sides are taken in: what they hold, never their ids, so that a school gets the same answer at every reading. */
const byContent = (a: Held, b: Held): number =>
  a.dayOfWeek - b.dayOfWeek ||
  a.startMinutes - b.startMinutes ||
  compare(a.recurrence, b.recurrence) ||
  compare(a.startDate ?? '', b.startDate ?? '') ||
  compare(a.endDate ?? '', b.endDate ?? '') ||
  compare(a.teacherId ?? '', b.teacherId ?? '') ||
  compare(a.coTeacherId ?? '', b.coTeacherId ?? '');

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * WHICH ROW EACH WRITTEN LESSON IS COUNTED BY (written lesson's id -> row's id). A lesson and a row go together only when they have the class, the subject and the length; then, in this order: a
 * row that says just what the lesson does, a row of the lesson's teachers and weeks (the förläggning was moved in time), any other. The teachers are no more than the order: a lesson left with a
 * teacher who has handed the post over is still the post's, and would otherwise be counted beside its row. Lessons on the board are served before those on the tray.
 */
export function countedByRowOf(rows: readonly PlacementLock[], written: readonly WrittenLesson[]): Map<string, string> {
  const counted = new Map<string, string>();
  if (rows.length === 0 || written.length === 0) return counted;
  const keyOf = (groupId: string, subjectId: string | undefined, minutes: number): string => `${groupId}|${subjectId ?? ''}|${minutes}`;
  const open = new Map<string, Array<Held & { id: string }>>();
  for (const row of rows) {
    const held: Held & { id: string } = {
      id: row.id,
      dayOfWeek: row.dayOfWeek,
      startMinutes: row.startMinutes,
      recurrence: row.window?.recurrence ?? 'ALL_WEEKS',
      startDate: row.window?.startDate ?? null,
      endDate: row.window?.endDate ?? null,
      teacherId: row.teacherId ?? null,
      coTeacherId: row.coTeacherId ?? null,
    };
    for (const groupId of row.groupIds) {
      const key = keyOf(groupId, row.subjectId, row.endMinutes - row.startMinutes);
      const list = open.get(key);
      if (list) list.push(held);
      else open.set(key, [held]);
    }
  }
  for (const list of open.values()) list.sort(byContent);
  const agreements: ReadonlyArray<(lesson: WrittenLesson, row: Held) => boolean> = [
    (lesson, row) => lesson.dayOfWeek === row.dayOfWeek && lesson.startMinutes === row.startMinutes && sameTeachersAndWeeks(lesson, row),
    sameTeachersAndWeeks,
    () => true,
  ];
  const ordered = [...written].sort(byContent);
  for (const parked of [false, true]) {
    for (const agrees of agreements) {
      for (const lesson of ordered) {
        if (lesson.parked !== parked || counted.has(lesson.id)) continue;
        const list = open.get(keyOf(lesson.groupId, lesson.subjectId, lesson.endMinutes - lesson.startMinutes));
        const at = list?.findIndex((row) => agrees(lesson, row)) ?? -1;
        if (at >= 0) counted.set(lesson.id, list!.splice(at, 1)[0]!.id);
      }
    }
  }
  return counted;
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
