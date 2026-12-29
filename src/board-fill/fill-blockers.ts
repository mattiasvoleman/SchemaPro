import { costOf, roomsByFit, type PossibleSubject, type PossibleWorld } from '../calendar/possible-times';
import { createBreather, type Breathe } from '../common/breather';
import { SwapContext } from '../swaps/swap-context';
import { makeRoomWorldOf } from '../swaps/swap-rooms';
import type { HardCode, SwapLesson } from '../swaps/swap-types';
import { pointsOf, startTimesOf, type FillBrick, type FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR, "VAD SOM STÅR I VÄGEN" (E15): for each brick that was left, the times of the week that the fewest lessons hold, and what each of those lessons holds: the
 * brick's teacher, the room it would take, or its class. It is said of the school as the proposal leaves it (what stands, what the proposal laid and what it moved), so that the
 * schemaläggare can see what to unlock, move or take out. It asks no judge and writes nothing: a time a rule shuts (the ramtid, the class's meal, a teacher's closed hours,
 * another school) holds no lesson and is not listed, and a time nobody holds is not "in the way" of anything.
 */

/** The times said for one brick. */
export const FILL_BLOCKED_TIMES = 2;

export type FillBlockerWhat = 'TEACHER' | 'ROOM' | 'CLASS';

export interface FillBlocker {
  /** The lesson that stands; null for a brick of this proposal, which stands nowhere yet. */
  lessonId: string | null;
  subjectId: string;
  studentGroupId: string;
  what: FillBlockerWhat;
  locked: boolean;
}

export interface FillBlockedTime {
  dayOfWeek: number;
  startMinutes: number;
  by: FillBlocker[];
}

/**
 * The time the sentences under the left bricks may take after the proposal's own time is spent (milliseconds). It is all CPU, with no wait for the database: it gives the event loop back as it
 * goes (common/breather.ts), but the proposal waits for it, 33 to 37 ms a brick on the 724-lesson week of docs/DEPLOYMENT.md §35.14, which is 6 s for the 160 bricks a proposal may have left.
 * 3 s is some one and a half times what the 724-lesson week needs on a loaded Mac: a bound, not a measurement of the host. A brick the time ran out before has no `inTheWay`, as a brick no lesson holds has none.
 */
export const FILL_BLOCKED_BUDGET_MS = 3_000;

export interface FillBlockedOptions {
  stepMinutes: number;
  starts?: 'STEP' | 'POINTS';
  /** After this time (on `now`) no brick is begun on. */
  deadline?: number;
  now?: () => number;
  /** As FillOptions.breathe: the proposal's own. */
  breathe?: Breathe;
}

const whatOf = (brick: SwapLesson, blocker: SwapLesson, roomId: string | null): FillBlockerWhat => {
  const teachers = [brick.teacherId, brick.coTeacherId].filter((id): id is string => id !== null);
  if ([blocker.teacherId, blocker.coTeacherId].some((id) => id !== null && teachers.includes(id))) return 'TEACHER';
  if (roomId !== null && blocker.roomId === roomId) return 'ROOM';
  return 'CLASS';
};

/** A board rule that can shut a time nothing else holds. */
export type FillStoppingRule = Exclude<HardCode, 'CLASH'>;

/**
 * VILKEN REGEL SOM STOPPADE: for each brick that found no free time, the board rules that shut the times its teacher and its classes are free at (the ramtid, the meal, the rast, the day cap,
 * the årskurs rule, another school), the one that shuts most first. A brick with none has no such time: lessons or closed hours hold them all. Asked of the week as the proposal leaves it, as
 * `whatStandsInTheWay` is, and of no room: the room has a reason of its own (NO_ROOM).
 */
export async function rulesThatShut(
  world: FillWorld,
  window: { days: readonly number[]; fromMinutes: number; toMinutes: number },
  bricks: readonly FillBrick[],
  options: FillBlockedOptions,
): Promise<Map<string, FillStoppingRule[]>> {
  const breathe = options.breathe ?? createBreather();
  const awayBefore = breathe.away?.() ?? 0;
  const out = new Map<string, FillStoppingRule[]>();
  if (bricks.length === 0) return out;
  const lessons = bricks.map((brick) => ({ key: brick.key, lesson: { ...brick.lesson, roomId: null } }));
  const context = new SwapContext(world.data, { unplaced: lessons.map((entry) => entry.lesson), closedWeeks: world.closedWeeks, sharedRooms: world.sharedRooms });
  await breathe();
  const points = options.starts === 'POINTS' ? pointsOf(world.data, window) : null;
  const now = options.now ?? Date.now;
  for (const { key, lesson } of lessons) {
    await breathe();
    if (options.deadline !== undefined && now() - Math.min((breathe.away?.() ?? 0) - awayBefore, FILL_BLOCKED_WAIT_MS) >= options.deadline) break;
    const length = lesson.endMinutes - lesson.startMinutes;
    const shut = new Map<FillStoppingRule, number>();
    for (const dayOfWeek of window.days) {
      for (const startMinutes of startTimesOf(points, window, options.stepMinutes, length)) {
        await breathe();
        const landing = { lesson, to: { dayOfWeek, startMinutes, endMinutes: startMinutes + length } };
        const way = context.inTheWay(landing, new Set(), true);
        if (way.lessons.length > 0 || way.closures.length > 0) continue;
        const rule = context.boardRefusal(landing);
        if (rule !== null) shut.set(rule, (shut.get(rule) ?? 0) + 1);
      }
    }
    if (shut.size > 0) out.set(key, [...shut].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([rule]) => rule));
  }
  return out;
}

/**
 * The most the sentences wait for other requests before they give up all the same. The longest a proposal can then take, on the wall: the planners stop at their budget of 20 s,
 * waiting included (FILL_BUDGET_MS), and the sentences after them at their own 3 s (FILL_BLOCKED_BUDGET_MS) and these 10 s, each plus the brick in hand. That is 33 s besides the
 * reads before the planners, in a transaction of 50 s (the budget and 30 s more). The web's fetch sets no limit of its own, and Railway closes a request after 5 minutes with
 * nothing sent.
 */
const FILL_BLOCKED_WAIT_MS = 10_000;

/**
 * `world` is the school as the proposal leaves it; `proposed` the ids of the lessons in it that are bricks of the proposal. The answer has a row for each brick by its key,
 * with no times when a rule shuts every one of them.
 */
export async function whatStandsInTheWay(
  world: FillWorld,
  window: { days: readonly number[]; fromMinutes: number; toMinutes: number },
  bricks: readonly FillBrick[],
  proposed: ReadonlySet<string>,
  options: FillBlockedOptions,
): Promise<Map<string, FillBlockedTime[]>> {
  const breathe = options.breathe ?? createBreather();
  // The budget is this sentence's own counting, not the other requests' that ran while it waited; capped, so that the proposal's transaction still ends.
  const awayBefore = breathe.away?.() ?? 0;
  const out = new Map<string, FillBlockedTime[]>();
  if (bricks.length === 0) return out;
  const roomOf = (lesson: SwapLesson): string | null => {
    const needs = world.needsOf(lesson);
    return needs === null ? null : (roomsByFit(world.rooms, needs, undefined, world.lockedRoomsOf?.(lesson, needs) ?? null)[0]?.id ?? null);
  };
  const lessons = bricks.map((brick) => ({ key: brick.key, lesson: { ...brick.lesson, roomId: roomOf(brick.lesson) } }));
  // One world for all the bricks: none of them stands, so each is asked beside the same lessons.
  const context = new SwapContext(world.data, { unplaced: lessons.map((entry) => entry.lesson), closedWeeks: world.closedWeeks, sharedRooms: world.sharedRooms });
  const possible: PossibleWorld = { context, rooms: world.rooms, wishes: world.wishes, needsOf: world.needsOf, ...(world.lockedRoomsOf ? { lockedRoomsOf: world.lockedRoomsOf } : {}) };
  const roomWorld = makeRoomWorldOf(possible, { otherRooms: true });
  await breathe();
  const points = options.starts === 'POINTS' ? pointsOf(world.data, window) : null;

  const now = options.now ?? Date.now;
  for (const { key, lesson } of lessons) {
    await breathe();
    if (options.deadline !== undefined && now() - Math.min((breathe.away?.() ?? 0) - awayBefore, FILL_BLOCKED_WAIT_MS) >= options.deadline) break;
    const unit = context.unitOf.get(lesson.id);
    if (!unit) continue;
    const subject: PossibleSubject = { unit, lesson, unplaced: true };
    const length = lesson.endMinutes - lesson.startMinutes;
    const times: Array<FillBlockedTime & { locked: number; score: number }> = [];
    for (const dayOfWeek of window.days) {
      for (const startMinutes of startTimesOf(points, window, options.stepMinutes, length)) {
        await breathe();
        const to = { dayOfWeek, startMinutes, endMinutes: startMinutes + length };
        const own = roomWorld.inTheWay(unit, to);
        const other = roomWorld.otherRoom?.(unit, to);
        const way = other && !other.closed && (own.closed || other.lessons.length < own.lessons.length) ? other : own;
        if (way.closed || way.lessons.length === 0) continue;
        // "Max lektioner per dag": a time on a day that stays full with what stands there gone is not opened by moving it (rulesThatShut says the cap).
        if (context.countedRefusal(context.landingsOf(unit, to), new Set([lesson.id, ...way.lessons.map((blocker) => blocker.id)]), false) !== null) continue;
        const roomId = way.rooms?.get(lesson.id) ?? lesson.roomId;
        const by = way.lessons.map((blocker) => ({
          lessonId: proposed.has(blocker.id) ? null : blocker.id,
          subjectId: blocker.subjectId,
          studentGroupId: blocker.studentGroupId,
          what: whatOf(lesson, blocker, roomId),
          locked: blocker.isLocked,
        }));
        const score = costOf(possible, subject, { dayOfWeek, startMinutes, rooms: new Map([[lesson.id, roomId]]), roomChanged: false }).score;
        times.push({ dayOfWeek, startMinutes, by, locked: by.filter((blocker) => blocker.locked).length, score });
      }
    }
    // Fewest in the way, then fewest of them locked, then the cheapest for the brick.
    times.sort((a, b) => a.by.length - b.by.length || a.locked - b.locked || a.score - b.score || a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes);
    out.set(key, times.slice(0, FILL_BLOCKED_TIMES).map(({ dayOfWeek, startMinutes, by }) => ({ dayOfWeek, startMinutes, by })));
  }
  return out;
}
