import { costOf, prepare, probeAt, roomsByFit, type PossibleSubject, type PossibleWorld } from '../calendar/possible-times';
import { searchMakeRoom, type MakeRoomProposal, type Placement } from '../swaps/swap-make-room';
import { makeRoomWorldOf } from '../swaps/swap-rooms';
import { SwapContext } from '../swaps/swap-context';
import type { SwapLesson, SwapMove, SwapSlot } from '../swaps/swap-types';
import { FILL_MAX_MOVED_PER_BRICK } from './dto/fill.dto';
import { pointsOf, startTimesOf, type FillLeft, type FillPlaced, type FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR, "FÅR FLYTTA" (E7a PR 2): the bricks the fill could not lay, laid by moving the lesson that stands in the way.
 *
 * The choice is the schemaläggare's and it is off by default. When it is on, the fill has laid what it can (fill-plan.ts) and this takes the bricks it left for want of a time
 * (NO_FREE_START), of a room (NO_ROOM) or of a time the judge let through (JUDGE), one at a time in the order they were left, and asks E5a's Gör plats (swaps/swap-make-room.ts)
 * what has to move for the brick to stand at a time where exactly one lesson that may be moved stands in the way (E3's IN_THE_WAY: probeAt). What it adds to the plan is a
 * brick laid and the lessons that were moved out of its way, and the world it asks the next brick in is the school as it will stand with them.
 *
 * WHAT IT NEVER DOES, and why each is a line and not a limit:
 *   - It never moves a lesson the generation keeps (a locked lesson, one Generera wrote from a förläggning, one with an exemption): Gör plats's search holds them as walls, and
 *     Ta in refuses a move of one (board-fill.service.ts), so a client cannot name one.
 *   - It never moves more lessons than the cap the schemaläggare gave (`maxMoved`), counted over the whole proposal. A set of moves that would take the cap over is not offered.
 *   - It moves a lesson ONE LEVEL: a lesson that stands in the way of the brick goes to a free place, never to a place another lesson that moves holds. Gör plats goes three
 *     levels deep and a person can use it so (by hand, on the brick); the fill does not, because a set of moves with a lesson that lands where another leaves can be written in
 *     no order (a cycle) one lesson at a time, and Ta in writes them one lesson at a time through the hand edit's own write, which judges each. A set whose landings stand where
 *     another moving lesson stands is left out (`orderable`).
 *   - It moves only lessons that stand alone: a lesson laid beside others (a block, halves of a class, a replacing group) goes with them in Gör plats, and a hand edit of one
 *     of them is a break of the block. Such a set is left out.
 *
 * WHAT HOLDS TODAY AND WHAT IS ONLY GUARDED (g546 L-6). E3's IN_THE_WAY is exactly one lesson and the search goes one level, so Gör plats gives this ONE lesson to move for a brick: in
 * every proposal made so far `moved` is as long as `placed`. The three lines above (at most three lessons for a brick and the cap as the most units the search may use; one lesson
 * and not a unit; `orderable`) cannot bite on what the search answers today. They are kept as lines that hold, not as limits that are reached: what Ta in writes is one lesson at a
 * time, each judged by the hand edit's own write, so a set that breaks one of them is not safe in ANY order, and the day the question is two lessons or the search a second level
 * nothing else has to be right for the fill to stay so. `fill-move.guards.spec.ts` gives the move round the answers the real search does not, and each line is held there by a mutant.
 *
 * NO PATIENCE HERE, AND WHY (g546 L-5). A brick the search finds no way for costs 30 to 190 ms, and when most bricks have none the round spends the proposal's time on them. The second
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
  /** The targets tried for one brick (the times where one lesson stands in the way, the cheapest first). */
  targets?: number;
  /** The sets Gör plats is asked for at each target. */
  limit?: number;
  /** The time Gör plats is given at each target. */
  searchMs?: number;
  now?: () => number;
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

/** Whether a set of moves can be written one lesson at a time, in any order: no landing stands where another moving lesson stood. */
export function orderable(proposal: MakeRoomProposal, brickId: string, clash: (a: Placement, b: Placement) => boolean): boolean {
  const moving = proposal.units.filter((unit) => !unit.members.some((member) => member.id === brickId));
  const landing = new Map(proposal.moves.map((move) => [move.lessonId, move]));
  for (const unit of moving) {
    const move = landing.get(unit.members[0]!.id);
    if (!move) return false;
    const rooms = move.room ? new Map([[unit.members[0]!.id, move.room.to]]) : undefined;
    for (const other of moving) {
      if (other === unit) continue;
      // `unit` at its landing against `other` where it stood.
      if (clash({ unit, to: move.to, ...(rooms ? { rooms } : {}) }, { unit: other, to: other.slot })) return false;
    }
  }
  return true;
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
  const targetsMax = options.targets ?? 6;

  for (const entry of left) {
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
    const possible: PossibleWorld = { context, rooms: world.rooms, wishes: world.wishes, needsOf: world.needsOf, ...(world.lockedRoomsOf ? { lockedRoomsOf: world.lockedRoomsOf } : {}) };
    const unit = context.unitOf.get(lesson.id);
    if (!unit || unit.members.length !== 1) {
      remains.push(entry);
      continue;
    }
    const subject: PossibleSubject = { unit, lesson, unplaced: true };
    const prepared = prepare(possible, subject);
    const length = lengthOf(lesson);

    // The times where exactly one lesson that may be moved holds the stretch, the cheapest for the brick first.
    const targets: Array<{ dayOfWeek: number; startMinutes: number; score: number }> = [];
    for (const dayOfWeek of window.days) {
      for (const startMinutes of startTimesOf(points, window, options.stepMinutes, length)) {
        if (probeAt(possible, subject, prepared, dayOfWeek, startMinutes).kind !== 'IN_THE_WAY') continue;
        const costed = costOf(possible, subject, { dayOfWeek, startMinutes, rooms: new Map([[lesson.id, lesson.roomId]]), roomChanged: false });
        targets.push({ dayOfWeek, startMinutes, score: costed.score });
      }
    }
    targets.sort((a, b) => a.score - b.score || a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes);

    const roomWorld = makeRoomWorldOf(possible, { otherRooms: true });
    const unplacedIds: ReadonlySet<string> = new Set([lesson.id]);
    const startsOfSchool = [...new Set(data.lessons.map((other) => other.startMinutes))].sort((a, b) => a - b);
    let best: { proposal: MakeRoomProposal; count: number } | null = null;
    for (const target of targets.slice(0, targetsMax)) {
      if (now() >= options.deadline) {
        cut = true;
        break;
      }
      stats.targetsTried += 1;
      const result = await searchMakeRoom({
        picked: unit,
        placed: false,
        target: { dayOfWeek: target.dayOfWeek, startMinutes: target.startMinutes },
        unitOf: context.unitOf,
        starts: startsOfSchool,
        days: window.days,
        world: roomWorld,
        soft: (moves) => context.soft.evaluate(moves),
        judge: (sets) => {
          stats.judged += sets.length;
          return options.judge(sets, context, unplacedIds);
        },
        limit: options.limit ?? 2,
        budgetMs: options.searchMs ?? 400,
        // One level, and no more lessons than the cap leaves, the brick not counted.
        depth: 1,
        maxUnits: Math.min(room, FILL_MAX_MOVED_PER_BRICK) + 1,
        perUnit: 8,
        maxCandidates: 300,
        now,
      });
      for (const proposal of result.proposals) {
        const count = proposal.moves.filter((move) => move.lessonId !== lesson.id).length;
        // A set that moves nothing but the brick is no set of moves (the brick's own start was free after all): nothing was thrown for its size.
        if (count === 0) continue;
        if (count > room || count > FILL_MAX_MOVED_PER_BRICK) {
          stats.thrown.size += 1;
          continue;
        }
        if (!proposal.units.every((moving) => moving.members.length === 1 && moving.links.length === 0)) {
          stats.thrown.notAlone += 1;
          continue;
        }
        if (!orderable(proposal, lesson.id, roomWorld.landingsClash)) {
          stats.thrown.notOrderable += 1;
          continue;
        }
        if (best === null || count < best.count || (count === best.count && proposal.score < best.proposal.score)) best = { proposal, count };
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
    for (const move of proposal.moves) {
      if (move.lessonId === lesson.id) continue;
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
      moves: best.count,
    };
    standing.push(standingOf(result));
    placed.push(result);
    options.onPlaced?.(result, movedNow);
  }

  stats.elapsedMs = now() - began;
  return { placed, moved, left: remains, cut, stats };
}
