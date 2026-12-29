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
 * again from the row, so the engine never reads it. The row is counted for it, so it is not counted beside its row: countedByRowOf says which row each of them is counted by. A lesson whose row
 * is gone counts as the lesson on the board it is. Where a lesson no longer says what its row says (the förläggning was moved, the post changed teacher or length, the lesson was parked) the rules
 * of a week and a day are held in two weeks, the one on the board and the one the next Generera lays (ruledWeeksOf); the class's lunch rule counts the rows, as locks, and no written lesson.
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
  /** Sent as a pinned lesson (no room, or a block's): the engine pads it with its class's corridor, as it does a lesson it places. */
  pinned?: boolean;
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
  pinned?: boolean;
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
  endMinutes: number;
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
  a.endMinutes - b.endMinutes ||
  compare(a.recurrence, b.recurrence) ||
  compare(a.startDate ?? '', b.startDate ?? '') ||
  compare(a.endDate ?? '', b.endDate ?? '') ||
  compare(a.teacherId ?? '', b.teacherId ?? '') ||
  compare(a.coTeacherId ?? '', b.coTeacherId ?? '');

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const heldOfRow = (row: PlacementLock): Held & { id: string } => ({
  id: row.id,
  dayOfWeek: row.dayOfWeek,
  startMinutes: row.startMinutes,
  endMinutes: row.endMinutes,
  recurrence: row.window?.recurrence ?? 'ALL_WEEKS',
  startDate: row.window?.startDate ?? null,
  endDate: row.window?.endDate ?? null,
  teacherId: row.teacherId ?? null,
  coTeacherId: row.coTeacherId ?? null,
});

const sameLength = (a: Held, b: Held): boolean => a.endMinutes - a.startMinutes === b.endMinutes - b.startMinutes;
const atTheSameTime = (a: Held, b: Held): boolean => a.dayOfWeek === b.dayOfWeek && a.startMinutes === b.startMinutes && sameTeachersAndWeeks(a, b);

/** The order a row is chosen in: each agreement, and within it the row of the lesson's length first. */
const AGREEMENTS: ReadonlyArray<(lesson: Held, row: Held) => boolean> = [atTheSameTime, sameTeachersAndWeeks, () => true].flatMap((agrees) => [
  (lesson: Held, row: Held) => agrees(lesson, row) && sameLength(lesson, row),
  agrees,
]);

/**
 * WHICH ROW EACH WRITTEN LESSON IS COUNTED BY (written lesson's id -> row's id): the row the next Generera writes in the lesson's place. A lesson and a row go together when they have the class and
 * the subject. Which of several is chosen by what they hold, in this order: a row that says the lesson's day, time, teachers and weeks (the förläggning stands where it did), a row of the lesson's
 * teachers and weeks (it was moved in time), any other; within each of the three the row of the lesson's length first. The teachers are no more than the order: a lesson left with a teacher who has
 * handed the post over is still the post's. Lessons on the board are served before those on the tray.
 */
export function countedByRowOf(rows: readonly PlacementLock[], written: readonly WrittenLesson[]): Map<string, string> {
  const counted = new Map<string, string>();
  if (rows.length === 0 || written.length === 0) return counted;
  const keyOf = (groupId: string, subjectId: string | undefined): string => `${groupId}|${subjectId ?? ''}`;
  const open = new Map<string, Array<Held & { id: string }>>();
  for (const row of rows) {
    const held = heldOfRow(row);
    for (const groupId of row.groupIds) {
      const key = keyOf(groupId, row.subjectId);
      const list = open.get(key);
      if (list) list.push(held);
      else open.set(key, [held]);
    }
  }
  for (const list of open.values()) list.sort(byContent);
  const ordered = [...written].sort(byContent);
  for (const parked of [false, true]) {
    for (const agrees of AGREEMENTS) {
      for (const lesson of ordered) {
        if (lesson.parked !== parked || counted.has(lesson.id)) continue;
        const list = open.get(keyOf(lesson.groupId, lesson.subjectId));
        const at = list?.findIndex((row) => agrees(lesson, row)) ?? -1;
        if (at >= 0) counted.set(lesson.id, list!.splice(at, 1)[0]!.id);
      }
    }
  }
  return counted;
}

/** The written lessons that do not say what their row says: another day, time, length, teacher or weeks, or on the tray. */
export function apartOf(rows: readonly PlacementLock[], written: readonly WrittenLesson[], countedByRow: ReadonlyMap<string, string>): Set<string> {
  const apart = new Set<string>();
  if (countedByRow.size === 0) return apart;
  const rowById = new Map(rows.map((row) => [row.id, heldOfRow(row)]));
  for (const lesson of written) {
    const row = rowById.get(countedByRow.get(lesson.id) ?? '');
    if (row && (lesson.parked || !(atTheSameTime(lesson, row) && sameLength(lesson, row)))) apart.add(lesson.id);
  }
  return apart;
}

/** A written lesson and the förläggning counted for it, and whether the two say different things. */
export interface Pair {
  lessonId: string;
  rowId: string;
  apart: boolean;
}

export const pairsOf = (countedByRow: ReadonlyMap<string, string> | undefined, apart: ReadonlySet<string> | undefined): Pair[] =>
  [...(countedByRow ?? [])].map(([lessonId, rowId]) => ({ lessonId, rowId, apart: apart?.has(lessonId) === true }));

/** A week a rule is held in: which lessons and förläggningar it does not count (by id; a row's is `row:…`). Two weeks with one `key` count the same, so a caller may keep what it has put together. */
export interface RuledWeek {
  key: string;
  skips(id: string): boolean;
}

/**
 * THE TWO WEEKS A RULE IS HELD IN. NEXT is the week the next Generera lays: every förläggning where its row says, and the lessons no row is counted for. NOW is the week on the board: every lesson
 * where it stands, with its own teacher and length, and the förläggningar no lesson is written from. A proposal of the computer's is refused, and a person's own change told, when it breaks a rule
 * more than before in either.
 *
 * A pair that says the same is its förläggning in both weeks. The board lays a changeover after a lesson and none after a förläggning with a room, as the engine does; counted by the lesson on the
 * board, a teacher's lunch would be answered differently once another pair, anywhere in the läsår, had come apart. NOW counts the lesson where the pair does not say the same (`apart`) or the
 * change itself moves it (`changed`). Where there is neither, NOW is NEXT and is not asked.
 */
export function ruledWeeksOf(pairs: readonly Pair[]): (changed?: Iterable<string | null>) => readonly RuledWeek[] {
  const lessons = new Set(pairs.map((pair) => pair.lessonId));
  const same = new Set(pairs.filter((pair) => !pair.apart).map((pair) => pair.lessonId));
  const apart = same.size < lessons.size;
  const next: RuledWeek = { key: 'NEXT', skips: (id) => lessons.has(id) };
  const made = new Map<string, RuledWeek>();
  /** NOW for a change that moves these lessons, all of pairs that say the same. */
  const now = (moved: readonly string[]): RuledWeek => {
    const key = `NOW:${moved.join()}`;
    let week = made.get(key);
    if (!week) {
      const skipped = new Set(pairs.map((pair) => (pair.apart || moved.includes(pair.lessonId) ? pair.rowId : pair.lessonId)));
      made.set(key, (week = { key, skips: (id) => skipped.has(id) }));
    }
    return week;
  };
  return (changed = []) => {
    const moved = [...new Set([...changed].filter((id): id is string => id !== null && same.has(id)))].sort();
    return apart || moved.length > 0 ? [next, now(moved)] : [next];
  };
}

/** A row as the lock the lunch rule reads. */
export function placementLockOfRow(row: PlacementRow): PlacementLock {
  const start = minutesOf(row.startTime);
  return {
    // A prefix, so that a row is never taken for a lesson that leaves.
    id: `row:${row.id}`,
    ...(row.pinned ? { pinned: true } : {}),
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
