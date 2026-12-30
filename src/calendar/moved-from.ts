import { Prisma, type PrismaClient } from '@prisma/client';
import { todayInZone, zonedTimeToUtc } from '../common/utils/time';
import { runsOn, type RecurrenceWindow } from './lesson-recurrence';
import { isoWeekday } from './publish-days';

/**
 * WHERE A LESSON MOVED FOR ITS DAY STOOD (V1a, CalendarLessons.movedFrom*, 20270416090000). The first move writes the day, the clock and the room it found; a later move leaves
 * them; a move back to that clock takes them off, whatever the room is then. A change of the room alone is no move (Byt sal keeps no trace either).
 */
export interface StandingLesson {
  date: Date;
  startsAt: Date;
  endsAt: Date;
  roomId: string | null;
  movedFromDate: Date | null;
  movedFromStartsAt: Date | null;
  movedFromEndsAt: Date | null;
  movedFromRoomId: string | null;
}

export interface MovedFrom {
  movedFromDate: Date | null;
  movedFromStartsAt: Date | null;
  movedFromEndsAt: Date | null;
  movedFromRoomId: string | null;
}

/** A lesson that is not marked as moved. */
export const NOT_MOVED: MovedFrom = { movedFromDate: null, movedFromStartsAt: null, movedFromEndsAt: null, movedFromRoomId: null };

/** The lesson of the grundschema a moved row hangs on, as it is after what is being done to it. */
export interface LessonPlace extends RecurrenceWindow {
  dayOfWeek: number;
  /** `HH:MM` on the school's clock. */
  startTime: string;
  endTime: string;
  /** Read only with `roomLeft`. */
  roomId?: string | null;
}

/** A row as the rule below reads it. The rooms are read only where the answer says which room the row stands in. */
export interface MarkedRow {
  /** The day the row stands on. */
  date: Date;
  movedFromDate: Date | null;
  movedFromStartsAt: Date | null;
  movedFromEndsAt: Date | null;
  movedFromRoomId?: string | null;
  roomId?: string | null;
}

export type MovedVerdict =
  /** The lesson has no day in the week the row was moved from, on its weekday: its weeks, its first or last date, a lov. The row is taken like any other such row (once that day has passed, not for that alone). */
  | { kind: 'GONE' }
  /** The move stands: the day, the clock and the mark are kept. */
  | { kind: 'STAYS'; roomId: string | null; movedFromRoomId: string | null }
  /** The row goes to the lesson's place in the week it was moved FROM and is not moved any more. `roomBefore` is the room it had before the move. */
  | { kind: 'RETURNS'; date: string; startsAt: Date; endsAt: Date; roomBefore: string | null };

/**
 * WHAT BECOMES OF A LESSON MOVED FOR ITS DATE WHEN ITS LESSON OF THE GRUNDSCHEMA IS WRITTEN. One rule, for the edit in Direkt, the publication, a restore of a version and a cancellation that is taken
 * back. A row that is not marked as moved answers null: the writer's own rule for a row applies to it.
 *
 * The move is a decision for one date, and it stands as long as the lesson of the grundschema stands where the row was moved from (its weekday, start and end). A change of anything else
 * (the room, the teacher, the weeks) leaves the row on the day it was moved to. When the lesson has left that place, the move answers to nothing any more and the row goes to the lesson's new
 * place in the week it was moved from, unless that has already begun or lies outside what the writer may write (`outside`), in which case the week has not had its lesson and the row stays.
 *
 * ONCE THE DAY IT WAS MOVED FROM HAS PASSED the lesson that has not been held is governed from where the row stands (partDayOf): a half of a cut that begins after that week is then its
 * lesson. So a week the lesson does not go (another half's weeks, a week of the other parity, a lov) no longer takes the row. It stays, unless the lesson begins only after the day the row
 * stands on, or had ended before the week it was moved from.
 */
export function movedRowUnder(
  row: MarkedRow,
  lesson: LessonPlace,
  options: {
    timezone: string;
    now: Date;
    /** The lesson's room before the change: a row, or an origin, in that room follows the lesson to its new one. Left out, no room follows. */
    roomLeft?: string | null;
    /** A publication's: the class has no lesson on this date (a lov, a closure of the class). */
    noDay?: (date: string) => boolean;
    /** A publication's: the date is outside what it may write. */
    outside?: (date: string) => boolean;
    /** The school's day (`schoolDayOf`), by which the day the row was moved from has passed. Left out, the one at `now` in `timezone`. */
    today?: string;
    /** A publication's, of a row moved from a day that has passed: the room of that day's part, which the row may still be in (F9). It follows the lesson as `roomLeft` does. */
    originRoomLeft?: string | null;
  },
): MovedVerdict | null {
  if (!row.movedFromDate || !row.movedFromStartsAt || !row.movedFromEndsAt) return null;
  const from = row.movedFromDate.toISOString().slice(0, 10);
  const day = new Date(row.movedFromDate);
  day.setUTCDate(day.getUTCDate() + lesson.dayOfWeek - isoWeekday(from));
  const date = day.toISOString().slice(0, 10);
  const thatWeek = runsOn(lesson, day) && !options.noDay?.(date);
  const passed = from < (options.today ?? todayInZone(options.timezone, options.now).toISOString().slice(0, 10));
  const leftBehind = (lesson.startDate != null && row.date < lesson.startDate) || (lesson.endDate != null && day > lesson.endDate);
  if (!thatWeek && (!passed || leftBehind)) return { kind: 'GONE' };
  const startsAt = zonedTimeToUtc(date, lesson.startTime, options.timezone);
  const endsAt = zonedTimeToUtc(date, lesson.endTime, options.timezone);
  const whereItWas = date === from && startsAt.getTime() === row.movedFromStartsAt.getTime() && endsAt.getTime() === row.movedFromEndsAt.getTime();
  if (!thatWeek || whereItWas || startsAt.getTime() <= options.now.getTime() || options.outside?.(date)) {
    const left = [options.roomLeft, options.originRoomLeft].filter((room) => room !== undefined);
    const follow = (room: string | null) => (left.includes(room) ? (lesson.roomId ?? null) : room);
    return { kind: 'STAYS', roomId: follow(row.roomId ?? null), movedFromRoomId: follow(row.movedFromRoomId ?? null) };
  }
  return { kind: 'RETURNS', date, startsAt, endsAt, roomBefore: row.movedFromRoomId ?? null };
}

/**
 * A LESSON MOVED FOR ITS DATE IS STILL THAT DATE’S LESSON. Two questions are asked of the day it was moved from; where a row is held, clashes or is shown is asked of the day it stands on.
 *
 * WHOSE LESSON IT IS (`ownDayOf`): the day it takes for NO TWIN and the week of a tray note. A lesson of another week does not take this week’s day, however long ago that week was.
 *
 * WHICH PART OF THE YEAR GOVERNS IT (`partDayOf`): the published part, or the half of a cut, whose changes reach it. That of the day it was moved from, as long as that day has not passed. Once
 * it has, nothing is published for that day any more, and the lesson, still to be held, follows the day it stands on: a teacher or a room changed from a day on must reach it.
 *
 * PASSED is asked of the school's day, the one a publication may begin on (`schoolDayOf`).
 */
export const ownDayOf = (row: { date: Date; movedFromDate?: Date | null }): Date => row.movedFromDate ?? row.date;

export const partDayOf = (row: { date: Date; movedFromDate?: Date | null }, today: string): Date =>
  row.movedFromDate && row.movedFromDate.toISOString().slice(0, 10) >= today ? row.movedFromDate : row.date;

/** `ownDayOf` and `partDayOf` in SQL, of a `"CalendarLessons"` row aliased `c`. */
export const OWN_DAY = Prisma.sql`COALESCE(c."movedFromDate", c."date")`;
export const PART_DAY = Prisma.sql`(CASE WHEN c."movedFromDate" >= (SELECT app.school_today()) THEN c."movedFromDate" ELSE c."date" END)`;

/**
 * The school's day in this transaction, the value PART_DAY reads: app.school_today() is the database's `now()`, which stands still for a transaction, on the school's clock. One value, in
 * SQL and beside it, however long the transaction runs.
 */
export async function schoolDayOf(tx: PrismaClient): Promise<string> {
  const rows = await tx.$queryRaw<Array<{ today: string }>>(Prisma.sql`SELECT app.school_today()::text AS "today"`);
  return rows?.[0]?.today ?? todayInZone('Europe/Stockholm').toISOString().slice(0, 10);
}

/** `schoolDayOf`, asked only where one of these rows was moved: any other row has one day, whatever today is, and the answer ('') is then read by nothing. */
export const schoolDayFor = async (tx: PrismaClient, rows: ReadonlyArray<{ movedFromDate?: Date | string | null }>): Promise<string> =>
  rows.some((row) => row.movedFromDate) ? schoolDayOf(tx) : '';

/** A row that stays, as NO TWIN reads it. */
export interface StayingRow {
  date: Date;
  movedFromDate?: Date | null;
  startsAt?: Date;
  status?: string;
}

/**
 * WHAT A ROW THAT STAYS TAKES, so that no row is carried there beside it: its own day (ownDayOf, `YYYY-MM-DD`) and, where it was moved to another day and is held there, the very time it
 * stands at (ISO). A lesson of another week does not take this week's day; two rows of one lesson at one time there would still be a double lesson.
 */
export function takesOf(row: StayingRow): string[] {
  const own = ownDayOf(row).toISOString().slice(0, 10);
  const visits = own !== row.date.toISOString().slice(0, 10) && row.status !== 'CANCELLED' && row.startsAt !== undefined;
  return visits ? [own, row.startsAt!.toISOString()] : [own];
}

/** For the SET list of a raw UPDATE of `"CalendarLessons"` that writes a row on its lesson's place: it is not moved any more. */
export const CLEAR_MOVED_FROM = Prisma.sql`"movedFromDate" = NULL, "movedFromStartsAt" = NULL, "movedFromEndsAt" = NULL, "movedFromRoomId" = NULL`;

/** The four columns of `lesson` once it stands from `startsAt` to `endsAt`. */
export function movedFromAfter(lesson: StandingLesson, to: { startsAt: Date; endsAt: Date }): MovedFrom {
  const origin =
    lesson.movedFromDate && lesson.movedFromStartsAt && lesson.movedFromEndsAt
      ? { date: lesson.movedFromDate, startsAt: lesson.movedFromStartsAt, endsAt: lesson.movedFromEndsAt, roomId: lesson.movedFromRoomId }
      : { date: lesson.date, startsAt: lesson.startsAt, endsAt: lesson.endsAt, roomId: lesson.roomId };
  if (to.startsAt.getTime() === origin.startsAt.getTime() && to.endsAt.getTime() === origin.endsAt.getTime()) {
    return NOT_MOVED;
  }
  return { movedFromDate: origin.date, movedFromStartsAt: origin.startsAt, movedFromEndsAt: origin.endsAt, movedFromRoomId: origin.roomId };
}
