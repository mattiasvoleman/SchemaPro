import { byScore, costOf, lockLeavesNoRoom, prepare, probeAt, roomsByFit, type CostedStart, type PossibleSubject, type PossibleWorld, type RoomFact, type WishRow } from '../calendar/possible-times';
import type { ClosedWeeks } from '../calendar/school-weeks';
import { createBreather, type Breathe } from '../common/breather';
import { SLOT_MINUTES } from '../common/solver-grid';
import type { RoomNeeds } from '../optimization/room-eligibility';
import { minutesOfTime } from '../swaps/board-rules';
import { widestCorridor } from '../swaps/changeover';
import { SwapContext } from '../swaps/swap-context';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SoftCost, SwapLesson, SwapUnit } from '../swaps/swap-types';

/*
 * LÄGG DET SOM GÅR (E7a), THE PURE HALF: bricks laid one at a time, the hardest first, each on the best free time it has, with a room.
 *
 * It holds no database and no clock of its own, only what the possible-times question holds (possible-times.ts): the school as the swap
 * search reads it (SwapContext, one snapshot of the year), the rooms, the wishes. The service (board-fill.service.ts) reads those, lets the
 * judge have the last word on every time this chooses, and says the result. The provet on the corpus's weeks (scripts/bench/fill-corpus.ts)
 * runs this very function over a witness week with lessons taken out, so the figures it gives are the function's and not a model of it.
 *
 * WHAT IT NEVER DOES. It moves no lesson that stands (a brick is laid in the free; "får flytta" is E5a's search and a later PR), it gives no
 * exemption (a time the prune closes for FRAME or LUNCH is closed; there is no `exempt` here), and it says nothing of what it cannot lay
 * except that it did not: `left` is "not laid by this", never "cannot be laid".
 *
 * ONE GREEDY STEP: the prune says which starts are free (probeAt: the clash rule's plain overlaps, the board's rules); for each a room is found
 * that the generator's rule allows (roomAllowed and the school's LOCK rules: calendar/room-locks.ts) and nothing holds (roomsByFit, inTheWay); the free starts are costed as the board costs them
 * (costOf: the pupils' and teachers' idle minutes, the subject's distribution, the teacher's day, the school's wishes); the judge is asked
 * about them in the order of the cost until one is let through. The brick is then a lesson, locked, and the world is read again with it in.
 */

/** A lesson that is still to be laid: the lesson it would be, standing nowhere (dayOfWeek and the clock are a placeholder nothing reads). */
export interface FillBrick {
  /** The brick's own name, the same in the answer: the tray's postId|teacherId|minutes|nth. */
  key: string;
  lesson: SwapLesson;
}

/** What the world is read with besides the snapshot: the facts E3's question reads for the same purpose. */
export interface FillWorld {
  data: SwapData;
  rooms: readonly RoomFact[];
  wishes: readonly WishRow[];
  needsOf: (lesson: SwapLesson) => RoomNeeds | null;
  /** The rooms the school's LOCK rules leave a lesson (calendar/room-locks.ts; PossibleWorld.lockedRoomsOf), or null when none reaches it. Absent: no LOCK rule. */
  lockedRoomsOf?: PossibleWorld['lockedRoomsOf'];
  closedWeeks: ClosedWeeks | null;
  sharedRooms: ReadonlySet<string>;
}

/**
 * In what order the bricks are taken.
 *   LONGEST        the tray's own order: the longest first, then in a fixed order. Static.
 *   FEWEST_ONCE    the brick with the fewest free starts first, counted once on the world as it is before anything is laid. Static.
 *   FEWEST_EXACT   the brick with the fewest free starts first, every brick counted again, rooms included, before every brick laid. The reference:
 *                  its cost grows with the square of the bricks, and the provet measures what the cheaper FEWEST gives up of it.
 *   FEWEST         the same, counted again only for the bricks a laid lesson can have taken a start from (the same teacher, a group that shares a pupil
 *                  with its class, a scarce room), and without rooms in the count except for those. The order the service uses.
 */
export type FillOrder = 'LONGEST' | 'FEWEST_ONCE' | 'FEWEST_EXACT' | 'FEWEST';

/**
 * Which of the free starts a brick is laid on.
 *   COST      the lowest written cost (costOf), a tie to the earlier time: the order the board ranks by.
 *   EARLIEST  the earliest free start of the week, with no cost counted: the price of the cost, for the provet.
 *   KEEP_OPEN of the few lowest-cost starts, the one that takes the fewest last starts from the other bricks (the same teacher or a group that shares a
 *             pupil, overlapping), the lowest cost among those. It needs the counts of the order FEWEST and is COST under any other.
 */
export type FillChoice = 'COST' | 'EARLIEST' | 'KEEP_OPEN';

/** How many of the lowest-cost starts KEEP_OPEN weighs. */
const KEEP_OPEN_WIDTH = 12;

export interface FillOptions {
  order: FillOrder;
  choice: FillChoice;
  /** The start times asked about, in minutes apart. */
  stepMinutes: number;
  /**
   * Which starts are asked. STEP: every `stepMinutes` of the frame. POINTS: only where something begins or ends in the school (a lesson, a meal, a
   * closed stretch, the frame) and where a lesson of the brick's length would end at such a point: a school whose lessons begin at five past is asked at
   * five past, and no start is asked that no one can tell from its neighbour. Absent: STEP.
   */
  starts?: 'STEP' | 'POINTS';
  /**
   * With POINTS: a lesson this call lays is a point like the lessons that stood before it (its start, its end and the end's corridor), so a brick begun after it is asked about a start
   * right after it or right before it. Without it the starts are the ones the school had when the call began: on a week with nothing laid that is the frame's two ends and what the
   * constraints and meals name, and a class gets a lesson at the start of its day and one that ends at its end, and no lesson beside them. Absent: no (the call as it was).
   */
  growStarts?: boolean;
  /** Gives the event loop back between units of work (common/breather.ts): one for the whole proposal. Absent: the planner's own. */
  breathe?: Breathe;
  /** After this long no new brick is begun: the rest are `left` with the reason TIME. Absent: no limit. */
  budgetMs?: number;
  /**
   * How many of the best starts the judge is asked about for each brick in the FIRST round, whatever the time. The first round is the planner as it was before the
   * second existed: every brick is begun in its order and asked this many (a brick begun just before the time is out gets all of them), so what it lays does not depend on
   * the second round. Absent: 6.
   */
  judgeTries?: number;
  /**
   * The most starts the judge is asked about for one brick, over both rounds. When every brick has been tried, the bricks the judge refused all of get a SECOND ROUND
   * with the time that is left (`budgetMs`), in the order they were tried: the starts that are free for the brick in the schedule as it now stands (what the first round laid
   * is standing), ranked by their written cost, that the judge has not been asked about, up to this many questions in all, and only while the time given to the proposal is
   * not spent (g517 L-3: three bricks of 458 were left after six refusals though the seventh start would have gone). They are counted again and not taken from the first
   * round's ranking: those were ranked in a week with less in it, and in a measurement the judge refused most of them, for the lessons laid since stood on them (g536 M-1).
   * A brick the time runs out on in the middle of its starts is left as TIME, and the plan is then truncated; one the second round is not begun for stays JUDGE, as it was
   * after the first round. Nothing the first round laid is moved, so the second can add to the plan and never take from it (g536 M-1: asked of every brick in the first round,
   * the extra starts took the time from bricks that would have been laid: 44 laid where it had been 63). A caller that gives no `budgetMs` has no second round:
   * `judgeTries` is the most it asks (g536 L-5). Absent: 24.
   */
  judgeTriesMax?: number;
  /**
   * The second round gives up when this many bricks in a row have been asked about all they could be (up to `judgeTriesMax` questions each) and the judge let none of them through:
   * the bricks left are then as the first round left them, JUDGE, and the proposal is not cut by the time. A school with bricks the judge never lets through would otherwise
   * spend all the time there is on them, in every proposal, and always end `truncated` (g536 L-9). A brick that is laid starts the count again. Absent: 8.
   */
  secondRoundPatience?: number;
  /**
   * The same patience for ONE TEACHER, with the co-teacher a brick has (g546 L-3, g567): after this many bricks in a row of the same two people (or of one, without a co-teacher) that
   * were asked all they could be and none let through, their other bricks
   * are not begun (JUDGE, as the first round left them), and a brick of that teacher that is laid starts the teacher's count again. A school's refusals are often a teacher's: a closed
   * day, a post the judge holds back. Eight hopeless bricks in a row are then all of one or two teachers', and the bricks of the others that stand behind them in the order (fewest
   * starts first) are never asked: measured on the high school (scripts/bench/fill-patience.ts, nine mixes of hopeless teachers, posts or classes each), a patience of eight laid 456, 417
   * and 426 bricks where no patience laid 551, 555 and 546, and a patience of two per teacher laid 486, 473 and 495 on 6 % fewer, 7 % more and 16 % more questions to the judge than the eight
   * (no patience: 55 % to 99 % more). Those are schools where everything a teacher has is hopeless. In g567's 800 random schools (seven kinds of judge, co-teachers among them) a patience
   * of two per teacher laid fewer bricks than the eight in 184 schools, two per teacher and co-teacher in 108 and THREE in 31 (78 bricks in all, 2.5 % more laid in all on 1.5 % more
   * questions). A brick with no teacher has none to give up on. Absent: 3.
   */
  secondRoundTeacherPatience?: number;
  /** The judge's word on a start: true lets it through. Absent: the prune's word stands (the provet; the service always gives one). */
  judge?: (candidate: FillCandidate) => Promise<boolean>;
  /** Told of every brick as it is laid, before the next is asked about: the service gives the judge the lessons laid so far through it. */
  onPlaced?: (placed: FillPlaced) => void;
  /** The clock, for the budget and the figures; a test gives its own. */
  now?: () => number;
}

export interface FillCandidate {
  brick: FillBrick;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  roomId: string | null;
}

export interface FillPlaced extends FillCandidate {
  /** The written cost of the time it was laid on, and its parts. */
  score: number;
  costs: SoftCost[];
  /**
   * How many starts were free for it when it was taken, and which of them (1 = the best) it was laid on after the judge's refusals. For a brick laid in the second round
   * (`fill-plan.ts`, g536 L-8) the starts are those free in the schedule as it then stood, ranked afresh: the first six it was refused are in the count only if they are free still.
   */
  freeStarts: number;
  rank: number;
  /** How many lessons that stood were moved to lay it (fill-move.ts, "får flytta"): absent for a brick laid in the free. */
  moves?: number;
}

export type FillLeftReason =
  /** No start is free for it, whatever the room: the teacher, the class or the board holds every one. Nothing that stands can be moved by this, so it says that and no more. */
  | 'NO_FREE_START'
  /**
   * A start is free for it (the teacher, the class and the board let it through) but at every one of them the rooms the generator's rule allows are taken or held:
   * the room has run out and the time has not. The page can say so ("sal" and not "tid"), and a school that frees a room is the one that gets it laid.
   */
  | 'NO_ROOM'
  /** Every start it tried the judge refused. */
  | 'JUDGE'
  /** The time was out before it was begun. */
  | 'TIME'
  /**
   * The school's LOCK rules for the subject and the years name no room the brick may have: rooms that are gone, a room type the school has none of, or rooms too small or of
   * another kind. It is not laid "Utan sal", as a brick is when no room has the seats at all: the generator refuses the whole run for a lesson whose set of rooms is empty,
   * so the school has a rule to mend, and the brick is left until it has (g528 L-4).
   */
  | 'LOCK_NO_ROOM';

export interface FillLeft {
  brick: FillBrick;
  reason: FillLeftReason;
  freeStarts: number;
}

export interface FillPlan {
  /** In the order they were laid: each was judged with the ones before it standing. */
  placed: FillPlaced[];
  left: FillLeft[];
  stats: {
    bricks: number;
    /** Worlds built (SwapContext): one at the start and one after every brick laid. */
    worlds: number;
    elapsedMs: number;
    worldMs: number;
    probeMs: number;
    costMs: number;
    judgeMs: number;
    /** The free starts counted to choose the order, in all. */
    orderingProbes: number;
  };
}

/** The days and the clock the school has a frame for: the starts asked about. Days without a frame are closed whatever the clock. */
export function windowOfFrames(data: SwapData): { days: number[]; fromMinutes: number; toMinutes: number } {
  const days = new Set<number>();
  let from = Number.POSITIVE_INFINITY;
  let to = 0;
  for (const frame of data.frames) {
    if (frame.day === null) for (const day of [1, 2, 3, 4, 5]) days.add(day);
    else days.add(frame.day);
    from = Math.min(from, frame.start);
    to = Math.max(to, frame.end);
  }
  if (days.size === 0 || !Number.isFinite(from)) return { days: [1, 2, 3, 4, 5], fromMinutes: 7 * 60, toMinutes: 18 * 60 };
  return { days: [...days].sort((a, b) => a - b), fromMinutes: from, toMinutes: to };
}

interface Start {
  dayOfWeek: number;
  startMinutes: number;
  roomId: string | null;
}

/** The world the planner reads: the placed lessons, and the bricks not yet laid as lessons that stand nowhere. */
function worldOf(world: FillWorld, placed: readonly SwapLesson[], remaining: readonly FillBrick[]): PossibleWorld {
  const data: SwapData = placed.length === 0 ? world.data : { ...world.data, lessons: [...world.data.lessons, ...placed] };
  const context = new SwapContext(data, { unplaced: remaining.map((brick) => brick.lesson), closedWeeks: world.closedWeeks, sharedRooms: world.sharedRooms });
  return { context, rooms: world.rooms, wishes: world.wishes, needsOf: world.needsOf, ...(world.lockedRoomsOf ? { lockedRoomsOf: world.lockedRoomsOf } : {}) };
}

/** The room a brick is laid in at a start: the best the generator's rule allows that nothing holds, or null when the school has none that may. */
function roomAt(possible: PossibleWorld, allowed: readonly RoomFact[], lesson: SwapLesson, to: { dayOfWeek: number; startMinutes: number; endMinutes: number }): { roomId: string | null } | undefined {
  if (allowed.length === 0) return { roomId: null };
  const { context } = possible;
  for (const room of allowed) {
    const landing = { lesson: { ...lesson, roomId: room.id }, to };
    const way = context.inTheWay(landing, new Set(), true);
    if (way.lessons.length === 0 && way.closures.length === 0 && context.boardRefusal(landing) === null) return { roomId: room.id };
  }
  return undefined;
}

const minutesOfClock = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/**
 * The times of the day at which something in the school begins or ends: the starts a brick can be told apart on. `brickGroups` are the classes of the bricks to be laid.
 *
 * The corridor (changeover.ts) is the EARLIER lesson's own: a brick may start a standing lesson's own minutes after it ends, and must end its own minutes before one starts. Each is
 * read as the board reads it (SwapContext.corridorOfGroup, by the group's years), so that a school whose stages write different minutes has the earliest start after each lesson and
 * the latest end before it, and not those the widest minutes give.
 */
export function pointsOf(data: SwapData, window: { fromMinutes: number; toMinutes: number }, brickGroups: readonly string[] = []): number[] {
  const points = new Set<number>([window.fromMinutes, window.toMinutes]);
  const context = widestCorridor(data.frames) > 0 ? new SwapContext(data) : null;
  // The minutes a brick of one of these classes needs after it; with no class named, every standing class's own.
  const before = context === null ? [] : [...new Set((brickGroups.length > 0 ? brickGroups : data.lessons.map((lesson) => lesson.studentGroupId)).map((group) => context.corridorOfGroup(group)))];
  for (const lesson of data.lessons) {
    points.add(lesson.startMinutes);
    points.add(lesson.endMinutes);
    if (context !== null) {
      points.add(lesson.endMinutes + context.corridorOfGroup(lesson.studentGroupId));
      for (const corridor of before) points.add(lesson.startMinutes - corridor);
    }
  }
  for (const sitting of data.sittings) {
    points.add(sitting.startMinutes);
    points.add(sitting.endMinutes);
  }
  // A rast shuts a stretch: the first start after it and the last lesson that ends before it (rounded outward to the grid, as the board and the engine read it: calendar/board-rasts.ts).
  for (const rast of data.rasts ?? []) {
    points.add(Math.floor(minutesOfTime(rast.startTime) / SLOT_MINUTES) * SLOT_MINUTES);
    points.add(Math.ceil(minutesOfTime(rast.endTime) / SLOT_MINUTES) * SLOT_MINUTES);
  }
  for (const row of data.constraints) {
    points.add(row.startMinutes);
    points.add(row.endMinutes);
  }
  for (const frame of data.frames) {
    points.add(frame.start);
    points.add(frame.end);
  }
  // Another school's hold on a room or a teacher (Delade lokaler) shuts a stretch as a closed hour does: the first start after it and the last that ends before it
  // are starts like any other, and no lesson of this school has to begin or end there.
  for (const hold of data.holds) {
    points.add(minutesOfClock(hold.startTime));
    points.add(minutesOfClock(hold.endTime));
  }
  return [...points].filter((point) => point >= window.fromMinutes && point <= window.toMinutes).sort((a, b) => a - b);
}

/**
 * A lesson laid is a point like those that stood: its start, its end and the end's corridor, and the starts a corridor before it for the classes still to be laid (`pointsOf` reads the same).
 * True when the set grew.
 */
export function addLessonPoints(points: Set<number>, lesson: { startMinutes: number; endMinutes: number }, window: { fromMinutes: number; toMinutes: number }, ownCorridor: number, corridorsBefore: readonly number[]): boolean {
  let grew = false;
  for (const point of [lesson.startMinutes, lesson.endMinutes, lesson.endMinutes + ownCorridor, ...corridorsBefore.map((corridor) => lesson.startMinutes - corridor)]) {
    if (point >= window.fromMinutes && point <= window.toMinutes && !points.has(point)) {
      points.add(point);
      grew = true;
    }
  }
  return grew;
}

/** The start times of a brick of this length: the grid, or the points where it begins at one or ends at one. */
export function startTimesOf(points: readonly number[] | null, window: { fromMinutes: number; toMinutes: number }, stepMinutes: number, length: number): number[] {
  const out = new Set<number>();
  if (points === null) {
    for (let start = window.fromMinutes; start + length <= window.toMinutes; start += stepMinutes) out.add(start);
  } else {
    for (const point of points) {
      if (point + length <= window.toMinutes) out.add(point);
      if (point - length >= window.fromMinutes) out.add(point - length);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The free starts of a brick in the world as it is: the prune's CANDIDATE and, unless `withRooms` is false, with a room that holds.
 * Without rooms the count is the teacher's, the classes' and the board's alone, which is what most bricks' difficulty is made of and a good deal
 * cheaper to ask; a brick's own start is always asked with its room.
 */
function freeStartsOf(
  possible: PossibleWorld,
  brick: FillBrick,
  window: { days: readonly number[]; fromMinutes: number; toMinutes: number },
  stepMinutes: number,
  points: readonly number[] | null,
  withRooms: boolean,
): { subject: PossibleSubject; starts: Start[]; withoutRoom: number } {
  const unit = possible.context.unitOf.get(brick.lesson.id) as SwapUnit;
  const subject: PossibleSubject = { unit, lesson: brick.lesson, unplaced: true };
  const prepared = prepare(possible, subject);
  const needs = possible.needsOf(brick.lesson);
  const allowed = needs === null ? [] : roomsByFit(possible.rooms, needs, undefined, possible.lockedRoomsOf?.(brick.lesson, needs) ?? null);
  const length = brick.lesson.endMinutes - brick.lesson.startMinutes;
  const times = startTimesOf(points, window, stepMinutes, length);
  const starts: Start[] = [];
  // The starts the prune lets through that no room holds: with none left over, it is the room that has run out and not the time.
  let withoutRoom = 0;
  for (const dayOfWeek of window.days) {
    for (const startMinutes of times) {
      const probe = probeAt(possible, subject, prepared, dayOfWeek, startMinutes);
      if (probe.kind !== 'CANDIDATE') continue;
      if (!withRooms) {
        starts.push({ dayOfWeek, startMinutes, roomId: null });
        continue;
      }
      const room = roomAt(possible, allowed, brick.lesson, { dayOfWeek, startMinutes, endMinutes: startMinutes + length });
      if (room === undefined) {
        withoutRoom += 1;
        continue;
      }
      starts.push({ dayOfWeek, startMinutes, roomId: room.roomId });
    }
  }
  return { subject, starts, withoutRoom };
}

/** group -> the groups that hold a pupil of it: what a lesson of one takes from the others (the clash rule's own reading of the rosters). */
function relatedGroupsOf(data: SwapData): Map<string, Set<string>> {
  const related = new Map<string, Set<string>>();
  for (const groups of data.rosters.groupsByStudent.values()) {
    for (const a of groups) {
      let set = related.get(a);
      if (!set) related.set(a, (set = new Set([a])));
      for (const b of groups) set.add(b);
    }
  }
  return related;
}

const lengthOf = (brick: FillBrick): number => brick.lesson.endMinutes - brick.lesson.startMinutes;
const byLongest = (a: FillBrick, b: FillBrick): number => lengthOf(b) - lengthOf(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** What a brick takes from the world and what the world takes from it, for the incremental count: who it needs and which rooms it can only get. */
interface Needs {
  teachers: string[];
  groups: string[];
  /** Its allowed rooms when they are few enough that a lesson laid in one can take its last start; null when the room is no question of its order. */
  scarceRooms: ReadonlySet<string> | null;
}

/** A room kind with this few rooms that may take a brick is a question of its order: a classroom among twenty is not. */
const SCARCE_ROOMS = 3;

/**
 * Lays the bricks, one at a time. The world is built again after every brick laid (SwapContext is read-only by design and owned by the swap
 * search), which is the planner's own cost and is counted in `stats.worldMs`.
 */
export async function planFill(world: FillWorld, bricks: readonly FillBrick[], window: { days: readonly number[]; fromMinutes: number; toMinutes: number }, options: FillOptions): Promise<FillPlan> {
  const now = options.now ?? Date.now;
  const breathe = options.breathe ?? createBreather();
  const began = now();
  const stats: FillPlan['stats'] = { bricks: bricks.length, worlds: 0, elapsedMs: 0, worldMs: 0, probeMs: 0, costMs: 0, judgeMs: 0, orderingProbes: 0 };
  const placed: FillPlaced[] = [];
  const left: FillLeft[] = [];
  const standing: SwapLesson[] = [];
  // A brick whose subject the school has locked to rooms that cannot take it is not asked about a time: no start would give it a room (g528 L-4).
  const ruleLeavesNoRoom = (brick: FillBrick): boolean => {
    const asked = world.needsOf(brick.lesson);
    return asked !== null && world.lockedRoomsOf !== undefined && lockLeavesNoRoom(world.rooms, asked, world.lockedRoomsOf(brick.lesson, asked));
  };
  const lockedOutOfEveryRoom = new Set(bricks.filter(ruleLeavesNoRoom));
  for (const brick of [...lockedOutOfEveryRoom].sort(byLongest)) left.push({ brick, reason: 'LOCK_NO_ROOM', freeStarts: 0 });
  let remaining = bricks.filter((brick) => !lockedOutOfEveryRoom.has(brick)).sort(byLongest);
  const judgeTries = options.judgeTries ?? 6;
  const judgeTriesMax = Math.max(judgeTries, options.judgeTriesMax ?? 24);
  let points = options.starts === 'POINTS' ? pointsOf(world.data, window, [...new Set(remaining.map((brick) => brick.lesson.studentGroupId))]) : null;
  const pointSet = points !== null && options.growStarts ? new Set(points) : null;
  /** The minutes a brick's class needs before the lesson laid (changeover.ts): as `pointsOf` reads them, for the classes of the bricks to be laid. */
  let corridorsBefore: number[] | null = null;
  /** The bricks the first round left as JUDGE with starts it did not ask about, in the order they were tried, and the starts it asked about: the second round's. */
  const refused: Array<{ entry: FillLeft; asked: Set<string> }> = [];

  /** The judge's word on a start of a brick (true when there is no judge: the prune's word stands). */
  const accepts = async (brick: FillBrick, start: Start): Promise<boolean> => {
    await breathe();
    return options.judge
      ? await options.judge({ brick, dayOfWeek: start.dayOfWeek, startMinutes: start.startMinutes, endMinutes: start.startMinutes + lengthOf(brick), roomId: start.roomId })
      : true;
  };

  /** The starts of a brick, best first: the written cost in the world given, or the order they come in when the choice is the earliest. */
  const rankStarts = async (world: PossibleWorld, subject: PossibleSubject, brick: FillBrick, starts: readonly Start[]): Promise<Array<{ start: Start; costed: CostedStart | null }>> => {
    if (options.choice === 'EARLIEST') return starts.map((start) => ({ start, costed: null }));
    const ranked: Array<{ start: Start; costed: CostedStart | null }> = [];
    for (const start of starts) {
      await breathe();
      ranked.push({ start, costed: costOf(world, subject, { dayOfWeek: start.dayOfWeek, startMinutes: start.startMinutes, rooms: new Map([[brick.lesson.id, start.roomId]]), roomChanged: false }) });
    }
    return ranked.sort((a, b) => byScore(a.costed!, b.costed!));
  };
  const startKey = (start: Start): string => `${start.dayOfWeek}|${start.startMinutes}|${start.roomId ?? ''}`;

  /** A brick laid on a start the judge let through: it stands from now on, and the callback is told before the next is asked about. */
  const lay = (brick: FillBrick, chosen: { start: Start; costed: CostedStart | null; rank: number }, freeStarts: number): SwapLesson => {
    const lesson: SwapLesson = {
      ...brick.lesson,
      dayOfWeek: chosen.start.dayOfWeek,
      startMinutes: chosen.start.startMinutes,
      endMinutes: chosen.start.startMinutes + lengthOf(brick),
      roomId: chosen.start.roomId,
      isLocked: true,
      isGenerated: false,
    };
    standing.push(lesson);
    if (pointSet !== null) {
      const context = possible.context;
      corridorsBefore ??= [...new Set(bricks.map((other) => context.corridorOfGroup(other.lesson.studentGroupId)))];
      if (addLessonPoints(pointSet, lesson, window, context.corridorOfGroup(lesson.studentGroupId), corridorsBefore)) points = [...pointSet].sort((a, b) => a - b);
    }
    const result: FillPlaced = {
      brick,
      dayOfWeek: lesson.dayOfWeek,
      startMinutes: lesson.startMinutes,
      endMinutes: lesson.endMinutes,
      roomId: lesson.roomId,
      score: chosen.costed?.score ?? 0,
      costs: chosen.costed?.costs ?? [],
      freeStarts,
      rank: chosen.rank,
    };
    placed.push(result);
    options.onPlaced?.(result);
    return lesson;
  };

  const build = (): PossibleWorld => {
    const started = now();
    const built = worldOf(world, standing, remaining);
    stats.worlds += 1;
    stats.worldMs += now() - started;
    return built;
  };
  await breathe();
  let possible = build();

  /** The free starts each brick had when it was last counted (the incremental order and KEEP_OPEN read them). */
  const startsOfBrick = new Map<string, Start[]>();
  const count = (brick: FillBrick, withRooms: boolean): number => {
    const started = now();
    const { starts } = freeStartsOf(possible, brick, window, options.stepMinutes, points, withRooms);
    startsOfBrick.set(brick.key, starts);
    stats.probeMs += now() - started;
    stats.orderingProbes += 1;
    return starts.length;
  };
  const counts = new Map<string, number>();
  const byCount = (a: FillBrick, b: FillBrick): number => (counts.get(a.key) ?? 0) - (counts.get(b.key) ?? 0) || byLongest(a, b);

  // The static orders are settled before anything is laid; the incremental one counts once here and again for the bricks a laid lesson touches.
  if (options.order === 'FEWEST_ONCE') {
    for (const brick of remaining) {
      await breathe();
      counts.set(brick.key, count(brick, true));
    }
    remaining.sort(byCount);
  }
  const needs = new Map<string, Needs>();
  const related = options.order === 'FEWEST' ? relatedGroupsOf(world.data) : null;
  // A school with a replacing group has no plain relation between groups (SwapContext keeps to the groups themselves): every brick is then touched.
  const everyBrickTouched = options.order === 'FEWEST' && world.data.groups.some((group) => group.replacesSubjectId !== null);
  if (options.order === 'FEWEST') {
    for (const brick of remaining) {
      await breathe();
      const own = possible.needsOf(brick.lesson);
      const allowed = own === null ? [] : roomsByFit(possible.rooms, own, undefined, possible.lockedRoomsOf?.(brick.lesson, own) ?? null);
      needs.set(brick.key, {
        teachers: [brick.lesson.teacherId, brick.lesson.coTeacherId].filter((id): id is string => id !== null),
        groups: [brick.lesson.studentGroupId, ...brick.lesson.extraGroupIds],
        scarceRooms: allowed.length > 0 && allowed.length <= SCARCE_ROOMS ? new Set(allowed.map((room) => room.id)) : null,
      });
      counts.set(brick.key, count(brick, needs.get(brick.key)!.scarceRooms !== null));
    }
  }
  /** After a lesson is laid: the bricks it can have taken a start from are counted again. */
  const recountAfter = async (lesson: SwapLesson): Promise<void> => {
    const teachers = new Set([lesson.teacherId, lesson.coTeacherId].filter((id): id is string => id !== null));
    const reach = new Set<string>();
    for (const groupId of [lesson.studentGroupId, ...lesson.extraGroupIds]) for (const other of related!.get(groupId) ?? [groupId]) reach.add(other);
    for (const brick of remaining) {
      await breathe();
      const own = needs.get(brick.key)!;
      const touched =
        everyBrickTouched ||
        own.teachers.some((id) => teachers.has(id)) ||
        own.groups.some((id) => reach.has(id)) ||
        (own.scarceRooms !== null && lesson.roomId !== null && own.scarceRooms.has(lesson.roomId));
      if (touched) counts.set(brick.key, count(brick, own.scarceRooms !== null));
    }
  };

  while (remaining.length > 0) {
    await breathe();
    if (options.budgetMs !== undefined && now() - began > options.budgetMs) {
      for (const brick of remaining) left.push({ brick, reason: 'TIME', freeStarts: -1 });
      remaining = [];
      break;
    }
    let next: FillBrick;
    if (options.order === 'FEWEST_EXACT') {
      for (const brick of remaining) {
        await breathe();
        counts.set(brick.key, count(brick, true));
      }
      next = [...remaining].sort(byCount)[0]!;
    } else if (options.order === 'FEWEST') {
      next = [...remaining].sort(byCount)[0]!;
    } else {
      next = remaining[0]!;
    }

    let probeStart = now();
    const { subject, starts, withoutRoom } = freeStartsOf(possible, next, window, options.stepMinutes, points, true);
    stats.probeMs += now() - probeStart;
    remaining = remaining.filter((brick) => brick !== next);

    if (starts.length === 0) {
      // Nothing was laid, so the world is the one that was read: it already has this brick as a lesson that stands nowhere. A time that was free and had no room
      // is the room's doing, which the school can mend by freeing a room; a time that was not free for the teacher or the class is not.
      left.push({ brick: next, reason: withoutRoom > 0 ? 'NO_ROOM' : 'NO_FREE_START', freeStarts: 0 });
      continue;
    }

    probeStart = now();
    let ordered = await rankStarts(possible, subject, next, starts);
    if (options.choice === 'KEEP_OPEN' && options.order === 'FEWEST') {
      const reach = new Set<string>();
      for (const groupId of [next.lesson.studentGroupId, ...next.lesson.extraGroupIds]) for (const other of related!.get(groupId) ?? [groupId]) reach.add(other);
      const mine = needs.get(next.key)!;
      const neighbours = remaining.filter((brick) => {
        const own = needs.get(brick.key)!;
        return own.teachers.some((id) => mine.teachers.includes(id)) || own.groups.some((id) => reach.has(id));
      });
      const weighed = ordered.slice(0, KEEP_OPEN_WIDTH).map((entry, index) => {
        let killed = 0;
        let lost = 0;
        for (const brick of neighbours) {
          const theirs = startsOfBrick.get(brick.key) ?? [];
          if (theirs.length === 0) continue;
          const theirLength = lengthOf(brick);
          const taken = theirs.filter((other) => other.dayOfWeek === entry.start.dayOfWeek && entry.start.startMinutes < other.startMinutes + theirLength && other.startMinutes < entry.start.startMinutes + lengthOf(next));
          if (taken.length === theirs.length) killed += 1;
          lost += taken.length / theirs.length;
        }
        return { entry, index, killed, lost };
      });
      weighed.sort((a, b) => a.killed - b.killed || a.lost - b.lost || a.index - b.index);
      ordered = [...weighed.map((item) => item.entry), ...ordered.slice(KEEP_OPEN_WIDTH)];
    }
    stats.costMs += now() - probeStart;

    let chosen: { start: Start; costed: CostedStart | null; rank: number } | null = null;
    const judgeStart = now();
    // The first round: the best starts, whatever the time. A brick begun is asked this many, as it always was; what is asked beyond them is the second round's.
    for (let index = 0; index < Math.min(ordered.length, judgeTries); index += 1) {
      const entry = ordered[index]!;
      if (await accepts(next, entry.start)) {
        chosen = { ...entry, rank: index + 1 };
        break;
      }
    }
    stats.judgeMs += now() - judgeStart;

    if (chosen === null) {
      const entry: FillLeft = { brick: next, reason: 'JUDGE', freeStarts: starts.length };
      left.push(entry);
      if (ordered.length > judgeTries) refused.push({ entry, asked: new Set(ordered.slice(0, judgeTries).map((tried) => startKey(tried.start))) });
      continue;
    }
    const lesson = lay(next, chosen, starts.length);
    if (remaining.length > 0) {
      possible = build();
      await breathe();
      if (options.order === 'FEWEST') await recountAfter(lesson);
    }
  }

  // The second round (g517 L-3, g536 M-1): every brick has been tried, and the time that is left is spent on the bricks the judge refused the best starts of, in the order they
  // were tried. For each, the starts that are free in the schedule as it stands now, which the judge has not been asked about, best first, up to `judgeTriesMax` questions in all,
  // and only while the proposal's time is not spent (looked at before each question). They are counted again: the first round ranked them in a week with less in it, and the
  // lessons laid since stand on many of them. Nothing the first round laid is moved, so this can add to the plan and never take from it. A brick it is cut off in is TIME (the
  // page says to take in what was laid and ask again, which asks the rest with a schedule that has what was laid); one it is not begun for stays JUDGE, which is what the
  // first round said of it.
  if (options.budgetMs !== undefined && judgeTriesMax > judgeTries && refused.length > 0) {
    const roundStart = now();
    const worldMsAtStart = stats.worldMs;
    let roundProbeMs = 0;
    const timeIsOut = (): boolean => now() - began >= options.budgetMs!;
    remaining = refused.map((item) => item.entry.brick);
    await breathe();
    possible = build();
    const patience = Math.max(1, options.secondRoundPatience ?? 8);
    const teacherPatience = Math.max(1, options.secondRoundTeacherPatience ?? 3);
    /** A teacher's bricks in a row that were asked about all they could be, and none let through. */
    const teacherFruitless = new Map<string, number>();
    /** Bricks in a row that were asked about all they could be, and none let through. */
    let fruitless = 0;
    for (const item of refused) {
      await breathe();
      if (timeIsOut()) break;
      const brick = item.entry.brick;
      // A refusal is held against the people the brick has, not against its teacher alone: a brick of a teacher with a co-teacher is asked of the judge with both, and what the judge
      // refuses may be the co-teacher's (a closed day, a post the judge holds back), which says nothing of the same teacher's bricks that have no co-teacher or another.
      const teacher = brick.lesson.teacherId === null ? null : `${brick.lesson.teacherId}|${brick.lesson.coTeacherId ?? '-'}`;
      // Not begun: left as the first round left it, JUDGE, and no question is spent on it.
      if (teacher !== null && (teacherFruitless.get(teacher) ?? 0) >= teacherPatience) continue;
      const probedAt = now();
      const { subject, starts } = freeStartsOf(possible, brick, window, options.stepMinutes, points, true);
      const ordered = await rankStarts(possible, subject, brick, starts);
      roundProbeMs += now() - probedAt;
      let found: { start: Start; costed: CostedStart | null; rank: number } | null = null;
      let questions = 0;
      let timeOut = false;
      for (let index = 0; index < ordered.length && judgeTries + questions < judgeTriesMax; index += 1) {
        const entry = ordered[index]!;
        if (item.asked.has(startKey(entry.start))) continue;
        if (timeIsOut()) {
          timeOut = true;
          break;
        }
        questions += 1;
        if (await accepts(brick, entry.start)) {
          found = { ...entry, rank: index + 1 };
          break;
        }
      }
      remaining = remaining.filter((other) => other !== brick);
      if (found !== null) {
        left.splice(left.indexOf(item.entry), 1);
        lay(brick, found, starts.length);
        await breathe();
        possible = build();
        fruitless = 0;
        if (teacher !== null) teacherFruitless.set(teacher, 0);
      } else if (timeOut) {
        if (questions > 0) item.entry.reason = 'TIME';
        break;
      } else if (questions > 0) {
        // Asked all it could be and refused: when this goes on, what is left is the kind the judge never lets through, and the time is better kept (g536 L-9).
        fruitless += 1;
        if (teacher !== null) teacherFruitless.set(teacher, (teacherFruitless.get(teacher) ?? 0) + 1);
        if (fruitless >= patience) break;
      }
    }
    // The time the round took, less what it spent on counting starts and building worlds, which has its own figures.
    stats.probeMs += roundProbeMs;
    stats.judgeMs += Math.max(0, now() - roundStart - roundProbeMs - (stats.worldMs - worldMsAtStart));
  }

  stats.elapsedMs = now() - began;
  return { placed, left, stats };
}
