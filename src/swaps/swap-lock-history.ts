import type { SwapSlot } from './swap-types';

/**
 * WHAT THE CHANGE LOG SAYS OF A LESSON'S LOCK (g505 L-1, L-2). Ångra is the same moves reversed, and a swap locked the lessons it moved (E4): the request that takes the last move of a lesson back
 * is let move it and takes the lock off again. Whether a request is that, is read from the lesson's log, newest first.
 *
 * A row that changes neither the lock nor the place is stepped over (a room or a teacher edit of the partner after the swap: before and after are both locked, at the same hours), so that
 * it does not hide the row of the swap behind it (L-2). The walk is a few rows deep: a lesson edited more often than that since is not taken for the undo of anything.
 */

/** A lesson as the change log holds it: what a row's before and after say of where it stood and whether it was locked. */
export interface LoggedSlot {
  isLocked?: boolean;
  dayOfWeek?: number;
  startTime?: string;
  endTime?: string;
}

/** A row of the change log of a lesson, as the walk reads it. */
export interface LoggedRow {
  action: string;
  before: unknown;
  after: unknown;
}

/** How many rows of a lesson's log the walk may read before it gives up. */
export const LOG_WALK_ROWS = 12;

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const isLoggedAt = (logged: LoggedSlot, slot: SwapSlot): boolean =>
  logged.dayOfWeek === slot.dayOfWeek && logged.startTime === clock(slot.startMinutes) && logged.endTime === clock(slot.endMinutes);

const samePlace = (a: LoggedSlot, b: LoggedSlot): boolean => a.dayOfWeek === b.dayOfWeek && a.startTime === b.startTime && a.endTime === b.endTime;

/** An UPDATE row whose before and after can be read; null for any other row (a create, a delete, a row without its lesson). */
function updateOf(row: LoggedRow): { before: LoggedSlot; after: LoggedSlot } | null {
  if (row.action !== 'UPDATE' || !row.before || !row.after || typeof row.before !== 'object' || typeof row.after !== 'object') return null;
  return { before: row.before as LoggedSlot, after: row.after as LoggedSlot };
}

/**
 * The rows that say something of the lock or the place, newest first, from the first the walk is asked for: a row that is no readable update ends the walk (nothing is said of what it
 * did), and an update that keeps both the lock and the place is stepped over.
 */
function* informative(rows: readonly LoggedRow[]): Generator<{ before: LoggedSlot; after: LoggedSlot } | null> {
  for (const row of rows.slice(0, LOG_WALK_ROWS)) {
    const update = updateOf(row);
    if (update === null) {
      yield null;
      return;
    }
    // Both sides having no lock status at all is a row that says nothing (a change of the room alone); one side having it is a row that must be read.
    if (update.before.isLocked === update.after.isLocked && samePlace(update.before, update.after)) continue;
    yield update;
  }
}

/** Whether a row is the swap's own lock: unlocked before, locked after, put at `move.from` and found at `move.to`. */
const isSwapLock = (update: { before: LoggedSlot; after: LoggedSlot }, move: { from: SwapSlot; to: SwapSlot }): boolean =>
  update.before.isLocked === false && update.after.isLocked === true && isLoggedAt(update.after, move.from) && isLoggedAt(update.before, move.to);

/**
 * Whether a request that moves a LOCKED lesson from `move.from` to `move.to` takes back the lock a swap put on it: the last row that changed the lock or the place is that swap's, which
 * unlocked the lesson where the request finds it going to and locked it where the request finds it now. A lock by hand, or a move since, is not taken back.
 */
export function lockOfSwapTakenBack(rows: readonly LoggedRow[], move: { from: SwapSlot; to: SwapSlot }): boolean {
  const [last] = informative(rows);
  return last !== undefined && last !== null && isSwapLock(last, move);
}

/**
 * Whether a move takes back the last change of PLACE the lesson's log holds: that change put it at `move.from` and found it at `move.to`. A change since that keeps the place (the lock, the room,
 * the teacher) is stepped over; a move since, a row that cannot be read and no such row within the walk are not taken back.
 */
function lastMoveTakenBack(rows: readonly LoggedRow[], move: { from: SwapSlot; to: SwapSlot }): boolean {
  for (const row of rows.slice(0, LOG_WALK_ROWS)) {
    const update = updateOf(row);
    if (update === null) return false;
    if (samePlace(update.before, update.after)) continue;
    return isLoggedAt(update.after, move.from) && isLoggedAt(update.before, move.to);
  }
  return false;
}

/**
 * Whether a request only takes moves back: EVERY move of it that changes the time reverses the last move of its lesson, whether the lesson was locked before or not. Such a request is the
 * person's own change and no proposal of the system's (L1, g784: Ångra of a proposed swap was refused where the week had lacked a lunch break before the swap). One lesson taken back beside
 * another moved anywhere else is a proposal. A move that keeps the time changes the room alone.
 */
export function takesOnlyMovesBack(moves: ReadonlyArray<{ lessonId: string; from: SwapSlot; to: SwapSlot }>, logs: ReadonlyMap<string, readonly LoggedRow[]>): boolean {
  const keepsTheTime = ({ from, to }: { from: SwapSlot; to: SwapSlot }) => from.dayOfWeek === to.dayOfWeek && from.startMinutes === to.startMinutes && from.endMinutes === to.endMinutes;
  return moves.every((move) => keepsTheTime(move) || lastMoveTakenBack(logs.get(move.lessonId) ?? [], move));
}

/**
 * Whether an UNLOCKED lesson that a request moves from `move.from` to `move.to` is one whose swap lock was lifted by hand since: the last row that changed the lock or the place unlocked
 * it where it stands (and did not move it), and the one before that is the swap's lock. The request takes the swap back, and the lesson is to stay as the hand left it: unlocked.
 * Without this, an undo locks again a lesson somebody has unlocked on purpose (g505 L-1).
 */
export function unlockOfSwapStays(rows: readonly LoggedRow[], move: { from: SwapSlot; to: SwapSlot }): boolean {
  const walk = informative(rows);
  const byHand = walk.next().value;
  if (!byHand || !(byHand.before.isLocked === true && byHand.after.isLocked === false) || !samePlace(byHand.before, byHand.after) || !isLoggedAt(byHand.after, move.from)) return false;
  const swap = walk.next().value;
  return swap !== undefined && swap !== null && isSwapLock(swap, move);
}
