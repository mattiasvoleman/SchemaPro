import { costOf, lockLeavesNoRoom, prepare, probeAt, roomsByFit, type PossibleSubject, type PossibleWorld, type RoomFact } from '../calendar/possible-times';
import { createBreather, type Breathe } from '../common/breather';
import { SwapContext } from '../swaps/swap-context';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SoftCost, SwapLesson, SwapUnit } from '../swaps/swap-types';
import { pointsOf, startTimesOf, type FillBrick, type FillCandidate, type FillLeft, type FillLeftReason, type FillPlaced, type FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR, PARALLEL BLOCKS (E7c): a block's lesson is a card, a lesson for each of its posts at the same time, and a block is laid whole or not at all.
 * Whole, because the generation refuses a block with some lessons locked while the rest are still to place (BLOCK_PARTLY_LOCKED), and what the fill lays is locked.
 * Pure, as fill-plan.ts: no database and no clock of its own. Run before the single bricks, which then see the cards' lessons as standing.
 *
 * A time is a card's when every member passes the prune (probeAt) at it, every member gets a room of its own that holds (a shared room may take several), and the
 * members do not clash with each other by the clash rule (a teacher or a pupil in two of them). The free times are costed as the board costs a single lesson, summed
 * over the members, and the judge is asked about them best first, a whole card at a time.
 */

/** One lesson of a parallel block: a lesson for each member, all of one length. */
export interface FillCard {
  /** The block: all its cards are laid, or none. */
  blockId: string;
  bricks: readonly FillBrick[];
}

export interface CardOptions {
  stepMinutes: number;
  /** As FillOptions.starts. */
  starts?: 'STEP' | 'POINTS';
  /** After this long no new block is begun: its bricks are left TIME. Absent: no limit. */
  budgetMs?: number;
  /** How many of the best times the judge is asked about for one card. Absent: 6. */
  judgeTries?: number;
  /** The judge's word on a whole card, with the block's cards laid before it standing (the blocks laid before are told of through `onPlaced`). */
  judge?: (card: FillCandidate[], blockSoFar: readonly FillPlaced[]) => Promise<boolean>;
  /** Told of a block when all its cards are laid, before the next block is asked about. */
  onPlaced?: (placed: readonly FillPlaced[]) => void;
  now?: () => number;
  /** As FillOptions.breathe: the proposal's own, so that its stretches are measured from one clock. */
  breathe?: Breathe;
}

export interface CardPlan {
  /** The members' lessons, in the order the cards were laid. */
  placed: FillPlaced[];
  /** Every brick of a block that was not laid, with the reason of the card that stopped it. */
  left: FillLeft[];
  /** The lessons laid, locked, for the world the single bricks are laid in. */
  standing: SwapLesson[];
}

interface Window {
  days: readonly number[];
  fromMinutes: number;
  toMinutes: number;
}

const lengthOf = (brick: FillBrick): number => brick.lesson.endMinutes - brick.lesson.startMinutes;
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The helpers below are the unit step's too (fill-units.ts, E14): a card laid by some of its members. */
export function worldWith(world: FillWorld, standing: readonly SwapLesson[], unplaced: readonly SwapLesson[]): PossibleWorld {
  const data: SwapData = standing.length === 0 ? world.data : { ...world.data, lessons: [...world.data.lessons, ...standing] };
  const context = new SwapContext(data, { unplaced: [...unplaced], closedWeeks: world.closedWeeks, sharedRooms: world.sharedRooms });
  return { context, rooms: world.rooms, wishes: world.wishes, needsOf: world.needsOf, ...(world.lockedRoomsOf ? { lockedRoomsOf: world.lockedRoomsOf } : {}) };
}

/**
 * Whether every member can have a room of its own at once, by augmenting paths (Kuhn's matching). A member that has no room (null) or a shared one among its options needs none of its own.
 * The search below walks the members in turn and takes back one room at a time, and when there are more members than the rooms hold it tries every order of the rooms before it says so:
 * eleven members for ten rooms took 1.7 s, twelve for eleven some twenty, and each member more ten times as long (g727). This says the same, null or not, in a few steps.
 */
function canHaveARoomEach(possible: PossibleWorld, options: ReadonlyArray<ReadonlyArray<string | null>>): boolean {
  const wanting = options.filter((list) => !list.some((room) => room === null || possible.context.isSharedRoom(room)));
  const holder = new Map<string, number>();
  const find = (member: number, seen: Set<string>): boolean => {
    for (const room of wanting[member]!) {
      if (room === null || seen.has(room)) continue;
      seen.add(room);
      const other = holder.get(room);
      if (other === undefined || find(other, seen)) {
        holder.set(room, member);
        return true;
      }
    }
    return false;
  };
  return wanting.every((_, member) => find(member, new Set()));
}

/** A room for each member, none twice unless it is shared: the members with the fewest rooms first, and back when one is left without. */
export function roomsFor(possible: PossibleWorld, options: ReadonlyArray<ReadonlyArray<string | null>>): Array<string | null> | null {
  // No assignment exists if the members cannot have a room each at all: said at once, before the search tries every order of the rooms (it finds the same assignment as before when one exists).
  if (!canHaveARoomEach(possible, options)) return null;
  const turn = options.map((_, index) => index).sort((a, b) => options[a]!.length - options[b]!.length || a - b);
  const chosen: Array<string | null> = options.map(() => null);
  const taken = new Set<string>();
  const place = (at: number): boolean => {
    if (at === turn.length) return true;
    const member = turn[at]!;
    for (const room of options[member]!) {
      const alone = room !== null && !possible.context.isSharedRoom(room);
      if (alone && taken.has(room)) continue;
      chosen[member] = room;
      if (alone) taken.add(room);
      if (place(at + 1)) return true;
      if (alone) taken.delete(room);
    }
    return false;
  };
  return place(0) ? chosen : null;
}

export const laid = (brick: FillBrick, dayOfWeek: number, startMinutes: number, roomId: string | null): SwapLesson => ({
  ...brick.lesson,
  dayOfWeek,
  startMinutes,
  endMinutes: startMinutes + lengthOf(brick),
  roomId,
  isLocked: true,
  isGenerated: false,
});

/** Whether the members can stand beside each other at all: with all of them standing, none is in another's way. */
export function beside(world: FillWorld, standing: readonly SwapLesson[], lessons: readonly SwapLesson[]): boolean {
  const possible = worldWith(world, [...standing, ...lessons], []);
  const members = new Set(lessons.map((lesson) => lesson.id));
  return lessons.every((lesson) => {
    const to = { dayOfWeek: lesson.dayOfWeek, startMinutes: lesson.startMinutes, endMinutes: lesson.endMinutes };
    // Every lesson in the way is asked for: the first one need not be a member.
    return possible.context.inTheWay({ lesson, to }, new Set([lesson.id])).lessons.every((other) => !members.has(other.id));
  });
}

interface CardTime {
  dayOfWeek: number;
  startMinutes: number;
  rooms: Array<string | null>;
  score: number;
  costs: SoftCost[][];
  scores: number[];
}

type CardOutcome = { placed: FillPlaced[]; lessons: SwapLesson[] } | { reason: FillLeftReason };

async function layCard(world: FillWorld, card: FillCard, standing: readonly SwapLesson[], blockSoFar: readonly FillPlaced[], window: Window, points: readonly number[] | null, options: CardOptions, breathe: Breathe): Promise<CardOutcome> {
  const members = card.bricks;
  const possible = worldWith(world, standing, members.map((brick) => brick.lesson));
  const asked = members.map((brick) => {
    const subject: PossibleSubject = { unit: possible.context.unitOf.get(brick.lesson.id) as SwapUnit, lesson: brick.lesson, unplaced: true };
    const needs = possible.needsOf(brick.lesson);
    const allowed: readonly RoomFact[] = needs === null ? [] : roomsByFit(possible.rooms, needs, undefined, possible.lockedRoomsOf?.(brick.lesson, needs) ?? null);
    return { brick, subject, prepared: prepare(possible, subject), allowed };
  });
  const length = lengthOf(members[0]!);
  const times: CardTime[] = [];
  // Times every member passes the prune at, that no set of rooms holds: with no time left over, it is the rooms that have run out and not the time.
  let withoutRooms = 0;
  for (const dayOfWeek of window.days) {
    for (const startMinutes of startTimesOf(points, window, options.stepMinutes, length)) {
      await breathe();
      if (!asked.every((member) => probeAt(possible, member.subject, member.prepared, dayOfWeek, startMinutes).kind === 'CANDIDATE')) continue;
      const to = { dayOfWeek, startMinutes, endMinutes: startMinutes + length };
      const free = asked.map((member) =>
        member.allowed.length === 0
          ? [null]
          : member.allowed
              .filter((room) => {
                const landing = { lesson: { ...member.brick.lesson, roomId: room.id }, to };
                const way = possible.context.inTheWay(landing, new Set(), true);
                return way.lessons.length === 0 && way.closures.length === 0 && possible.context.boardRefusal(landing) === null;
              })
              .map((room) => room.id),
      );
      const rooms = free.some((list) => list.length === 0) ? null : roomsFor(possible, free);
      if (rooms === null) {
        withoutRooms += 1;
        continue;
      }
      const costed = asked.map((member, index) => costOf(possible, member.subject, { dayOfWeek, startMinutes, rooms: new Map([[member.brick.lesson.id, rooms[index]!]]), roomChanged: false }));
      times.push({ dayOfWeek, startMinutes, rooms, score: costed.reduce((sum, entry) => sum + entry.score, 0), costs: costed.map((entry) => entry.costs), scores: costed.map((entry) => entry.score) });
    }
  }
  if (times.length === 0) return { reason: withoutRooms > 0 ? 'NO_ROOM' : 'NO_FREE_START' };
  // As the board ranks a single lesson: the lowest cost, then the earliest.
  times.sort((a, b) => a.score - b.score || a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes);

  for (let index = 0; index < Math.min(times.length, options.judgeTries ?? 6); index += 1) {
    await breathe();
    const time = times[index]!;
    const lessons = members.map((brick, at) => laid(brick, time.dayOfWeek, time.startMinutes, time.rooms[at]!));
    // What stands between members is the same at every time (a teacher, a pupil in two of them): when the first time shows it, no time will do.
    if (!beside(world, standing, lessons)) return { reason: 'NO_FREE_START' };
    const placed: FillPlaced[] = members.map((brick, at) => ({
      brick,
      dayOfWeek: time.dayOfWeek,
      startMinutes: time.startMinutes,
      endMinutes: time.startMinutes + length,
      roomId: time.rooms[at]!,
      score: time.scores[at]!,
      costs: time.costs[at]!,
      freeStarts: times.length,
      rank: index + 1,
    }));
    if (options.judge && !(await options.judge(placed.map(({ brick, dayOfWeek, startMinutes, endMinutes, roomId }) => ({ brick, dayOfWeek, startMinutes, endMinutes, roomId })), blockSoFar))) continue;
    return { placed, lessons };
  }
  return { reason: 'JUDGE' };
}

/** Lays the blocks one at a time, the ones with the most posts and the most minutes first, each whole or not at all. */
export async function planCards(world: FillWorld, cards: readonly FillCard[], window: Window, options: CardOptions): Promise<CardPlan> {
  const now = options.now ?? Date.now;
  const breathe = options.breathe ?? createBreather();
  const began = now();
  const points = options.starts === 'POINTS' ? pointsOf(world.data, window) : null;
  await breathe();
  const blocks = new Map<string, FillCard[]>();
  for (const card of cards) blocks.set(card.blockId, [...(blocks.get(card.blockId) ?? []), card]);
  const posts = (of: readonly FillCard[]): number => Math.max(...of.map((card) => card.bricks.length));
  const minutes = (of: readonly FillCard[]): number => of.reduce((sum, card) => sum + card.bricks.reduce((all, brick) => all + lengthOf(brick), 0), 0);
  const turn = [...blocks].sort(([a, first], [b, second]) => posts(second) - posts(first) || minutes(second) - minutes(first) || order(a, b));

  const result: CardPlan = { placed: [], left: [], standing: [] };
  const leave = (of: readonly FillCard[], reason: FillLeftReason): void => {
    for (const card of of) for (const brick of card.bricks) result.left.push({ brick, reason, freeStarts: 0 });
  };
  for (const [, own] of turn) {
    if (options.budgetMs !== undefined && now() - began > options.budgetMs) {
      leave(own, 'TIME');
      continue;
    }
    const lockedOut = own.some((card) =>
      card.bricks.some((brick) => {
        const needs = world.needsOf(brick.lesson);
        return needs !== null && world.lockedRoomsOf !== undefined && lockLeavesNoRoom(world.rooms, needs, world.lockedRoomsOf(brick.lesson, needs));
      }),
    );
    if (lockedOut) {
      leave(own, 'LOCK_NO_ROOM');
      continue;
    }
    // The longest card first: it has the fewest times.
    const inTurn = [...own].sort((a, b) => lengthOf(b.bricks[0]!) - lengthOf(a.bricks[0]!) || order(a.bricks[0]!.key, b.bricks[0]!.key));
    const placed: FillPlaced[] = [];
    const lessons: SwapLesson[] = [];
    let stopped: FillLeftReason | null = null;
    for (const card of inTurn) {
      await breathe();
      const outcome = await layCard(world, card, [...result.standing, ...lessons], placed, window, points, options, breathe);
      if ('reason' in outcome) {
        stopped = outcome.reason;
        break;
      }
      placed.push(...outcome.placed);
      lessons.push(...outcome.lessons);
    }
    if (stopped !== null) {
      leave(own, stopped);
      continue;
    }
    result.placed.push(...placed);
    result.standing.push(...lessons);
    options.onPlaced?.(placed);
  }
  return result;
}
