import { costOf, roomsByFit, type PossibleSubject, type PossibleWorld } from '../calendar/possible-times';
import { createBreather, type Breathe } from '../common/breather';
import { searchMakeRoom, type MakeRoomProposal, type Placement } from '../swaps/swap-make-room';
import { makeRoomWorldOf } from '../swaps/swap-rooms';
import { SwapContext } from '../swaps/swap-context';
import type { SwapLesson, SwapMove, SwapSlot } from '../swaps/swap-types';
import { pointsOf, startTimesOf, type FillLeft, type FillPlaced, type FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR, "FÅR FLYTTA" (E7a PR 2, E15): the bricks the fill could not lay, laid by moving the lessons that stand in the way.
 *
 * The choice is the schemaläggare's and it is off by default. When it is on, the fill has laid what it can (fill-plan.ts) and this takes the bricks it left for want of a time
 * (NO_FREE_START), of a room (NO_ROOM) or of a time the judge let through (JUDGE), one at a time in the order they were left, and asks E5a's Gör plats (swaps/swap-make-room.ts)
 * what has to move for the brick to stand at a time where only lessons that may be moved stand in the way. What it adds to the plan is a brick laid and the lessons that were
 * moved out of its way, and the world it asks the next brick in is the school as it will stand with them.
 *
 * WHAT IT NEVER DOES, and why each is a line and not a limit:
 *   - It never moves a lesson the generation keeps (a locked lesson, one Generera wrote from a förläggning, one with an exemption): Gör plats's search holds them as walls, and
 *     Ta in refuses a move of one (board-fill.service.ts), so a client cannot name one.
 *   - It never moves more lessons than the cap the schemaläggare gave (`maxMoved`), counted over the whole proposal. A set of moves that would take the cap over is not offered.
 *   - It moves TWO LESSONS AT MOST for a brick (E15): each in the brick's way goes to a free place, or to the place of the other, which goes to a free place. Measured on the
 *     school's week, two lay two to three times what one does and a third adds nothing (docs/DEPLOYMENT.md §35.14). A person has Gör plats's three.
 *   - It never proposes a set of moves that cannot be written one lesson at a time, because Ta in writes them one at a time through the hand edit's own write, which judges each.
 *     The moves are given in an order in which no lesson lands where another still stands (`writeOrder`); a ring, two lessons that trade places, has no such order and is left out.
 *   - It moves only lessons that stand alone: a lesson laid beside others (a block, halves of a class, a replacing group) goes with them in Gör plats, and a hand edit of one
 *     of them is a break of the block. Such a set is left out.
 *
 * WHICH TIMES IT ASKS ABOUT. The times of the week where no rule shuts the stretch and at most two lessons, both ones that may be moved, stand in the way, those with the
 * fewest first and then the cheapest for the brick. Six are compared once one of them has a way (the fewest moves, then the cheapest), and until one has, up to thirty are
 * asked. A time nobody stands in, opened by a lesson moved for an earlier brick, is taken with nothing moved.
 *
 * NO PATIENCE HERE, AND WHY (g546 L-5). A brick the search finds no way for cost 30 to 190 ms when a chain was one move, and about 0.3 s a brick on the school's week since it is two (E15), and when most bricks have none the round spends the proposal's time on them. The second
 * round of the plan (fill-plan.ts) gives up on bricks in a row and on a teacher's; measured on the move round (`docs/schedule-editing.md`, Lägg det som går), a patience of eight or four
 * in a row left 5 or 6 of the 6 bricks that HAVE a way unreached when 100 had none, for the bricks with a way stand among the others and not first; and a patience per teacher reached
 * them all but saved only 14 % of the time in the median (6 % where the teachers are open a little) against a load that moved the figures by more. It is not built. What bounds the round is
 * the proposal's own time, as before: the bricks it does not reach are TIME.
 *
 * The judge has the last word: every set of moves is asked of it as ONE move, with the brick, by the same rules a hand edit is (judgeLessons), in the world of the lessons the fill
 * has laid and moved so far. A brick this lays is `placed` like any other, and a brick it finds no way for stays as the plan left it, "not laid by this".
 */

/** The reasons for which a brick is worth moving something for: the time or the room is what is missing, and a lesson that stands may be what holds it. */
export const MOVABLE_REASONS: ReadonlySet<FillLeft['reason']> = new Set<FillLeft['reason']>(['NO_FREE_START', 'NO_ROOM', 'JUDGE']);

/** The levels of a chain (E15): a lesson in the brick's way, and the lesson in that one's way. */
export const FILL_CHAIN_DEPTH = 2;
/**
 * The most lessons a chain moves for one brick. Measured on the school's week (docs/DEPLOYMENT.md §35.14): two lay two to three times what one does, a third adds nothing and
 * takes ten times as long. Ta in itself takes three a brick (FILL_MAX_MOVED_PER_BRICK), as the proposals of the move round before this one could ask.
 */
export const FILL_CHAIN_MOVES = 2;

export interface FillMoved {
  lessonId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  /** The key of the brick the lesson was moved for. */
  forBrick: string;
  from: SwapSlot & { roomId: string | null };
  to: SwapSlot & { roomId: string | null };
}

export interface FillMoveOptions {
  /** The most lessons moved in all. */
  maxMoved: number;
  /** The most writes in all, the bricks the plan laid and this round's, and the lessons moved: a brick laid by moving is one write and each lesson moved for it another (Ta in's time is sized to the writes). */
  maxWrites?: number;
  /** After this time (on `now`) no search is begun: the bricks not tried are TIME. */
  deadline: number;
  stepMinutes: number;
  starts?: 'STEP' | 'POINTS';
  /** The judge's verdict on sets of moves, each asked as ONE move, in the context the moves are read in (`unplacedIds`: the brick, which stands nowhere). */
  judge: (sets: ReadonlyArray<readonly SwapMove[]>, context: SwapContext, unplacedIds: ReadonlySet<string>) => Promise<boolean[]>;
  /** Told of each brick as it is laid, with the lessons that were moved for it (as they stood and as they stand), before the next is asked about. */
  onPlaced?: (placed: FillPlaced, moved: ReadonlyArray<{ before: SwapLesson; after: SwapLesson }>) => void;
  /** The times compared for one brick once one of them has a way. */
  targets?: number;
  /** The times asked about for one brick until one has a way. */
  searchTargets?: number;
  /** The sets Gör plats is asked for at each target. */
  limit?: number;
  /** The time Gör plats is given at each target. */
  searchMs?: number;
  now?: () => number;
  /** As FillOptions.breathe: the proposal's own. */
  breathe?: Breathe;
}

export interface FillMoveResult {
  /** The bricks this laid, in the order they were laid. */
  placed: FillPlaced[];
  moved: FillMoved[];
  /** What was left, in the order it was left: the bricks this laid are out, and the bricks the time ran out for are TIME. */
  left: FillLeft[];
  /** The time ran out before every brick that could be tried was. */
  cut: boolean;
  stats: {
    bricksTried: number;
    targetsTried: number;
    judged: number;
    elapsedMs: number;
    /** The sets of moves the search gave and the round threw away, by the guard that threw them (g567 L-10): nothing else says why a brick that had sets to try was left. */
    thrown: { size: number; notAlone: number; notOrderable: number };
  };
}

const lengthOf = (lesson: SwapLesson): number => lesson.endMinutes - lesson.startMinutes;

/** A brick laid, as the lesson it stands as. */
const standingOf = (placed: FillPlaced): SwapLesson => ({
  ...placed.brick.lesson,
  dayOfWeek: placed.dayOfWeek,
  startMinutes: placed.startMinutes,
  endMinutes: placed.endMinutes,
  roomId: placed.roomId,
  isLocked: true,
  isGenerated: false,
});

/**
 * The moves of the lessons that are not the brick, in an order in which they can be written one at a time: a lesson whose landing stands where another moving lesson stands now
 * is written after that one. Null when there is no such order (two lessons that trade places) or a moving lesson has no move in the set.
 */
export function writeOrder(proposal: MakeRoomProposal, brickId: string, clash: (a: Placement, b: Placement) => boolean): SwapMove[] | null {
  const moving = proposal.units.filter((unit) => !unit.members.some((member) => member.id === brickId));
  const landing = new Map(proposal.moves.map((move) => [move.lessonId, move]));
  const waiting: Array<{ move: SwapMove; unit: (typeof moving)[number]; after: Set<number> }> = [];
  for (const unit of moving) {
    const move = landing.get(unit.members[0]!.id);
    if (!move) return null;
    waiting.push({ move, unit, after: new Set() });
  }
  for (const [at, entry] of waiting.entries()) {
    const rooms = entry.move.room ? new Map([[entry.unit.members[0]!.id, entry.move.room.to]]) : undefined;
    for (const [other, stays] of waiting.entries()) {
      // `entry` at its landing against `stays` where it stands now.
      if (other !== at && clash({ unit: entry.unit, to: entry.move.to, ...(rooms ? { rooms } : {}) }, { unit: stays.unit, to: stays.unit.slot })) entry.after.add(other);
    }
  }
  const order: SwapMove[] = [];
  const written = new Set<number>();
  while (order.length < waiting.length) {
    const next = waiting.findIndex((entry, at) => !written.has(at) && [...entry.after].every((other) => written.has(other)));
    if (next < 0) return null;
    written.add(next);
    order.push(waiting[next]!.move);
  }
  return order;
}

/**
 * Lays the bricks the plan left by moving the lessons that stand in the way, at most `maxMoved` lessons in all. `laid` are the bricks the plan laid (they stand, locked, in the world
 * this reads); `left` is the plan's, and the answer's `left` is what remains of it.
 */
export async function fillByMoving(
  world: FillWorld,
  window: { days: readonly number[]; fromMinutes: number; toMinutes: number },
  laid: readonly FillPlaced[],
  left: readonly FillLeft[],
  options: FillMoveOptions,
): Promise<FillMoveResult> {
  const now = options.now ?? Date.now;
  const breathe = options.breathe ?? createBreather();
  const began = now();
  const standing: SwapLesson[] = laid.map(standingOf);
  /** The lessons moved so far, as they stand now. */
  const relocated = new Map<string, SwapLesson>();
  const placed: FillPlaced[] = [];
  const moved: FillMoved[] = [];
  const remains: FillLeft[] = [];
  const stats = { bricksTried: 0, targetsTried: 0, judged: 0, elapsedMs: 0, thrown: { size: 0, notAlone: 0, notOrderable: 0 } };
  let cut = false;
  const points = options.starts === 'POINTS' ? pointsOf(world.data, window) : null;
  await breathe();
  const targetsMax = options.targets ?? 6;
  const searchMax = Math.max(targetsMax, options.searchTargets ?? 30);

  for (const entry of left) {
    await breathe();
    // The lessons that may still be moved: what the cap leaves, and what the writes leave once the brick itself is one.
    const room = Math.min(options.maxMoved - moved.length, options.maxWrites === undefined ? Number.POSITIVE_INFINITY : options.maxWrites - laid.length - placed.length - moved.length - 1);
    if (!MOVABLE_REASONS.has(entry.reason) || room <= 0) {
      remains.push(entry);
      continue;
    }
    if (now() >= options.deadline) {
      cut = true;
      // A brick the judge refused was tried and costed in the plan's rounds, and stays so: `tried` and the read of the teacher's post (EMPLOYMENT) go by `freeStarts`.
      remains.push({ ...entry, reason: 'TIME', freeStarts: entry.reason === 'JUDGE' ? entry.freeStarts : -1 });
      continue;
    }
    stats.bricksTried += 1;

    const brick = entry.brick;
    const needs = world.needsOf(brick.lesson);
    const allowed = needs === null ? [] : roomsByFit(world.rooms, needs, undefined, world.lockedRoomsOf?.(brick.lesson, needs) ?? null);
    // The brick's room for the search is the best the generator's rule allows: Gör plats gives it another that fits when this one is held (annan ledig sal), and none when the school has none.
    const lesson: SwapLesson = { ...brick.lesson, roomId: allowed[0]?.id ?? null };
    const data = { ...world.data, lessons: [...world.data.lessons.map((other) => relocated.get(other.id) ?? other), ...standing] };
    const context = new SwapContext(data, { unplaced: [lesson], closedWeeks: world.closedWeeks, sharedRooms: world.sharedRooms });
    await breathe();
    const possible: PossibleWorld = { context, rooms: world.rooms, wishes: world.wishes, needsOf: world.needsOf, ...(world.lockedRoomsOf ? { lockedRoomsOf: world.lockedRoomsOf } : {}) };
    const unit = context.unitOf.get(lesson.id);
    if (!unit || unit.members.length !== 1) {
      remains.push(entry);
      continue;
    }
    const subject: PossibleSubject = { unit, lesson, unplaced: true };
    const length = lengthOf(lesson);

    const roomWorld = makeRoomWorldOf(possible, { otherRooms: true });

    // The times where only lessons that may be moved hold the stretch, those with the fewest of them first and then the cheapest for the brick.
    const movable = Math.min(room, FILL_CHAIN_MOVES);
    const targets: Array<{ dayOfWeek: number; startMinutes: number; inTheWay: number; score: number }> = [];
    for (const dayOfWeek of window.days) {
      for (const startMinutes of startTimesOf(points, window, options.stepMinutes, length)) {
        await breathe();
        const to = { dayOfWeek, startMinutes, endMinutes: startMinutes + length };
        const own = roomWorld.inTheWay(unit, to);
        const other = roomWorld.otherRoom?.(unit, to);
        const way = other && !other.closed && (own.closed || other.lessons.length < own.lessons.length) ? other : own;
        if (way.closed || way.lessons.length > movable || way.lessons.some((blocker) => context.unitOf.get(blocker.id)?.locked !== false)) continue;
        // A day that stays full with what stands there gone is no time to search ("Max lektioner per dag"): it would take the place of one that can be opened.
        if (context.countedRefusal(context.landingsOf(unit, to), new Set([lesson.id, ...way.lessons.map((blocker) => blocker.id)]), way.lessons.length === 0) !== null) continue;
        const costed = costOf(possible, subject, { dayOfWeek, startMinutes, rooms: new Map([[lesson.id, lesson.roomId]]), roomChanged: false });
        targets.push({ dayOfWeek, startMinutes, inTheWay: way.lessons.length, score: costed.score });
      }
    }
    targets.sort((a, b) => a.inTheWay - b.inTheWay || a.score - b.score || a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes);

    const unplacedIds: ReadonlySet<string> = new Set([lesson.id]);
    const startsOfSchool = [...new Set(data.lessons.map((other) => other.startMinutes))].sort((a, b) => a - b);
    let best: { proposal: MakeRoomProposal; order: SwapMove[] } | null = null;
    for (const [at, target] of targets.slice(0, searchMax).entries()) {
      // Once a way is found, only the first few times are compared with it, and none that has more lessons in the way than the way moves.
      if (best !== null && (at >= targetsMax || target.inTheWay > best.order.length)) break;
      if (now() >= options.deadline) {
        cut = true;
        break;
      }
      stats.targetsTried += 1;
      await breathe();
      const result = await searchMakeRoom({
        picked: unit,
        placed: false,
        target: { dayOfWeek: target.dayOfWeek, startMinutes: target.startMinutes },
        unitOf: context.unitOf,
        starts: startsOfSchool,
        days: window.days,
        world: roomWorld,
        soft: (moves) => context.soft.evaluate(moves),
        judge: async (sets) => {
          // "Max lektioner per dag" is the whole move's, counted by the board against the week as the proposal leaves it; only the sets it lets through are asked of the judge.
          const within = sets.map((moves) => context.wholeMoveHolds(moves));
          const asked = sets.filter((_, index) => within[index]);
          stats.judged += asked.length;
          const verdicts = asked.length === 0 ? [] : await options.judge(asked, context, unplacedIds);
          let next = 0;
          return sets.map((_, index) => within[index] === true && verdicts[next++] === true);
        },
        limit: options.limit ?? 2,
        budgetMs: options.searchMs ?? 400,
        // Two levels, and no more lessons than the cap leaves, the brick not counted.
        depth: FILL_CHAIN_DEPTH,
        maxUnits: movable + 1,
        perUnit: 8,
        maxCandidates: 300,
        now,
        breathe,
      });
      for (const proposal of result.proposals) {
        const count = proposal.moves.filter((move) => move.lessonId !== lesson.id).length;
        // A set that moves nothing but the brick is a way only at a time nobody stands in: elsewhere it is no set of moves (and nothing was thrown for its size).
        if (count === 0 && target.inTheWay > 0) continue;
        if (count > movable) {
          stats.thrown.size += 1;
          continue;
        }
        if (!proposal.units.every((moving) => moving.members.length === 1 && moving.links.length === 0)) {
          stats.thrown.notAlone += 1;
          continue;
        }
        const order = writeOrder(proposal, lesson.id, roomWorld.landingsClash);
        if (order === null) {
          stats.thrown.notOrderable += 1;
          continue;
        }
        if (best === null || order.length < best.order.length || (order.length === best.order.length && proposal.score < best.proposal.score)) best = { proposal, order };
      }
    }

    if (best === null) {
      remains.push(entry);
      continue;
    }

    // The brick is laid and the lessons are moved: the world the next brick is asked in has both.
    const { proposal } = best;
    const own = proposal.moves.find((move) => move.lessonId === lesson.id)!;
    const roomId = own.room?.to ?? lesson.roomId;
    const movedNow: Array<{ before: SwapLesson; after: SwapLesson }> = [];
    // In the order they can be written one at a time: Ta in writes them in the order they are given.
    for (const move of best.order) {
      const before = context.lessonById.get(move.lessonId)!;
      const after: SwapLesson = {
        ...before,
        dayOfWeek: move.to.dayOfWeek,
        startMinutes: move.to.startMinutes,
        endMinutes: move.to.endMinutes,
        roomId: move.room?.to ?? before.roomId,
        // A lesson that is moved is the school's now: locked, and no longer the generation's own (the hand edit's own write does the same).
        isLocked: true,
        isGenerated: false,
      };
      relocated.set(before.id, after);
      movedNow.push({ before, after });
      moved.push({
        lessonId: before.id,
        subjectId: before.subjectId,
        studentGroupId: before.studentGroupId,
        teacherId: before.teacherId,
        forBrick: brick.key,
        from: { dayOfWeek: before.dayOfWeek, startMinutes: before.startMinutes, endMinutes: before.endMinutes, roomId: before.roomId },
        to: { dayOfWeek: after.dayOfWeek, startMinutes: after.startMinutes, endMinutes: after.endMinutes, roomId: after.roomId },
      });
    }
    const result: FillPlaced = {
      brick,
      dayOfWeek: own.to.dayOfWeek,
      startMinutes: own.to.startMinutes,
      endMinutes: own.to.endMinutes,
      roomId,
      score: proposal.score,
      costs: proposal.soft,
      freeStarts: 0,
      rank: 1,
      ...(best.order.length > 0 ? { moves: best.order.length } : {}),
    };
    standing.push(standingOf(result));
    placed.push(result);
    options.onPlaced?.(result, movedNow);
  }

  stats.elapsedMs = now() - began;
  return { placed, moved, left: remains, cut, stats };
}
