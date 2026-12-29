import { prepare, probeAt, type PossibleSubject, type PossibleWorld } from '../calendar/possible-times';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import { SwapContext } from '../swaps/swap-context';
import { searchMakeRoom } from '../swaps/swap-make-room';
import { makeRoomWorldOf } from '../swaps/swap-rooms';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson, SwapMove } from '../swaps/swap-types';
import { whatStandsInTheWay } from './fill-blockers';
import { fillByMoving, type FillMoveOptions } from './fill-move';
import type { FillBrick, FillLeft, FillWorld } from './fill-plan';

/*
 * DAGSTAKET OVER THE WHOLE MOVE (g805 F1): a day that is full now can hold the brick once a lesson of that day has left it. A search that moves lessons out of the way asks "Max lektioner
 * per dag" of the set, never of one landing, and a sentence about what stands in the way leaves out a day that stays full whatever leaves it.
 *
 * The school: class c1 has A at 08:00 (free to move) and B at 09:00 (locked) on Monday, at most two a day, days Monday and Tuesday, 08:00 to 11:00. The brick is c1's and its teacher is
 * closed on Tuesday, so its only times are on Monday, which is full: 10:00 is free for the class and the teacher, and still no time, since a third lesson passes the maximum.
 */

const base = makeWorld({ seed: 5, classes: 4, perClass: 0 });
const WINDOW = { days: [1, 2], fromMinutes: 480, toMinutes: 660 };

const lessonOf = (id: string, classId: string, day: number, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: 'Matematik',
  studentGroupId: classId,
  groupName: classId.toUpperCase(),
  teacherId: `t-${id}`,
  coTeacherId: null,
  roomId: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: start + 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: false,
  isGenerated: true,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

const closedTuesday = (teacher: string): SwapData['constraints'][number] => ({
  resourceType: 'TEACHER',
  userId: teacher,
  roomId: null,
  studentGroupId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  dayOfWeek: 2,
  startMinutes: 0,
  endMinutes: 1440,
});

const worldWith = (lessons: SwapLesson[], over: Partial<SwapData> = {}): FillWorld => ({
  data: { ...base.data, lessons, posts: [], constraints: [closedTuesday('T')], maxLessonsPerDay: 2, ...over },
  rooms: [],
  wishes: [],
  needsOf: () => null,
  closedWeeks: null,
  sharedRooms: new Set(),
});

const school = (over: Partial<SwapData> = {}, a: Partial<SwapLesson> = {}): FillWorld => worldWith([lessonOf('A', 'c1', 1, 480, a), lessonOf('B', 'c1', 1, 540, { isLocked: true })], over);
const brick: FillBrick = { key: 'k1', lesson: lessonOf('fill:k1', 'c1', 1, 0, { teacherId: 'T', isGenerated: false }) };
const left: FillLeft = { brick, reason: 'NO_FREE_START', freeStarts: 0 };

const move = async (world: FillWorld, over: Partial<FillMoveOptions> = {}) => {
  const asked: SwapMove[][] = [];
  const result = await fillByMoving(world, WINDOW, [], [left], {
    maxMoved: 5,
    deadline: Number.POSITIVE_INFINITY,
    stepMinutes: 60,
    judge: async (sets) => {
      asked.push(...sets.map((set) => [...set]));
      return sets.map(() => true);
    },
    ...over,
  });
  return { ...result, asked };
};

/** The school with the brick unplaced, as the prune asks it. */
const possibleOf = (world: FillWorld): { possible: PossibleWorld; subject: PossibleSubject } => {
  const context = new SwapContext(world.data, { unplaced: [brick.lesson], closedWeeks: null, sharedRooms: new Set() });
  const possible: PossibleWorld = { context, rooms: [], wishes: [], needsOf: () => null };
  return { possible, subject: { unit: context.unitOf.get(brick.lesson.id)!, lesson: brick.lesson, unplaced: true } };
};

const at = (world: FillWorld, day: number, start: number) => {
  const { possible, subject } = possibleOf(world);
  return probeAt(possible, subject, prepare(possible, subject), day, start);
};

describe('"får flytta" on a full day', () => {
  it('moves the lesson off the day and lays the brick where it stood: the day holds two before and after', async () => {
    const result = await move(school());
    expect(result.placed.map((entry) => [entry.brick.key, entry.dayOfWeek, entry.startMinutes])).toEqual([['k1', 1, 480]]);
    // Not to Monday's free 10:00, which would leave the day with three.
    expect(result.moved.map((entry) => [entry.lessonId, entry.to.dayOfWeek])).toEqual([['A', 2]]);
    expect(result.asked.length).toBeGreaterThan(0);
  });

  it('lays the brick in the free time without moving anything when the school has no maximum', async () => {
    const result = await move(school({ maxLessonsPerDay: null }));
    expect(result.placed.map((entry) => [entry.dayOfWeek, entry.startMinutes])).toEqual([[1, 600]]);
    expect(result.moved).toEqual([]);
  });

  it('asks the judge about no set that passes the maximum, and leaves the brick when the lesson can leave the day for no other', async () => {
    // A's teacher is closed on Tuesday too: the only places for A are on Monday, where it keeps the day full. c2's lesson makes 10:00 a start the school uses.
    const world = worldWith([lessonOf('A', 'c1', 1, 480), lessonOf('B', 'c1', 1, 540, { isLocked: true }), lessonOf('C', 'c2', 2, 600)], { constraints: [closedTuesday('T'), closedTuesday('t-A')] });
    const result = await move(world);
    expect(result.placed).toEqual([]);
    expect(result.asked).toEqual([]);
    expect(result.stats.judged).toBe(0);
    expect(result.left).toEqual([left]);
  });

  it('searches no time that stays full whatever leaves it: the free 10:00 is no target, the two held times are A\'s alone', async () => {
    const result = await move(school());
    // 08:00 (A, movable) is searched; 09:00 is B's, which is locked; 10:00 holds nobody and stays full.
    expect(result.stats.targetsTried).toBe(1);
  });
});

describe('Gör plats on a full day', () => {
  it('holds the brick\'s time open for the search, and the set it finds takes a lesson off the day', async () => {
    const { possible, subject } = possibleOf(school());
    const roomWorld = makeRoomWorldOf(possible, { otherRooms: true });
    expect(roomWorld.inTheWay(subject.unit, { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 }).closed).toBe(false);
    const result = await searchMakeRoom({
      picked: subject.unit,
      placed: false,
      target: { dayOfWeek: 1, startMinutes: 480 },
      unitOf: possible.context.unitOf,
      starts: [480, 540, 600],
      days: [1, 2],
      world: roomWorld,
      soft: (moves) => possible.context.soft.evaluate(moves),
      judge: async (sets) => sets.map((set) => possible.context.wholeMoveHolds(set)),
      limit: 5,
      budgetMs: 5_000,
      depth: 1,
      maxUnits: 3,
      perUnit: 8,
      maxCandidates: 100,
    });
    expect(result.proposals.length).toBeGreaterThan(0);
    for (const proposal of result.proposals) expect(proposal.moves.find((entry) => entry.lessonId === 'A')!.to.dayOfWeek).toBe(2);
  });

  it('still finds the other day when the full day has more free starts than the search keeps of each lesson', async () => {
    const { possible, subject } = possibleOf(school());
    const roomWorld = makeRoomWorldOf(possible, { otherRooms: true });
    expect(roomWorld.inTheWay(subject.unit, { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 }).closed).toBe(false);
    const result = await searchMakeRoom({
      picked: subject.unit,
      placed: false,
      target: { dayOfWeek: 1, startMinutes: 480 },
      unitOf: possible.context.unitOf,
      starts: [480, 540, 600, 610, 620, 630, 640, 650, 660, 670],
      days: [1, 2],
      world: roomWorld,
      soft: (moves) => possible.context.soft.evaluate(moves),
      judge: async (sets) => sets.map((set) => possible.context.wholeMoveHolds(set)),
      limit: 5,
      budgetMs: 5_000,
      depth: 1,
      maxUnits: 3,
      perUnit: 8,
      maxCandidates: 100,
    });
    expect(result.proposals.length).toBeGreaterThan(0);
    for (const proposal of result.proposals) expect(proposal.moves.find((entry) => entry.lessonId === 'A')!.to.dayOfWeek).toBe(2);
  });
});

describe('wholeMoveHolds: the moves as one', () => {
  const context = () => possibleOf(school()).possible.context;
  const to = (dayOfWeek: number, startMinutes: number) => ({ dayOfWeek, startMinutes, endMinutes: startMinutes + 60 });
  const moveOf = (lessonId: string, day: number, start: number): SwapMove => ({ lessonId, from: to(1, 480), to: to(day, start) });

  it('holds a set whose day ends with no more than it may hold', () => {
    expect(context().wholeMoveHolds([moveOf('A', 2, 480), moveOf('fill:k1', 1, 480)])).toBe(true);
  });

  it('refuses a set that leaves the day with three, and a lay on the full day alone', () => {
    expect(context().wholeMoveHolds([moveOf('A', 1, 600), moveOf('fill:k1', 1, 480)])).toBe(false);
    expect(context().wholeMoveHolds([moveOf('fill:k1', 1, 600)])).toBe(false);
  });

  it('counts the weeks a dated lesson leaves behind: one that takes its one week\'s place every week brings the day past the maximum', () => {
    // At most one a day: B holds Monday every week, and A only the week of 7 September. The brick takes A's time in every week.
    const world = worldWith([lessonOf('A', 'c1', 1, 480, { startDate: '2026-09-07', endDate: '2026-09-11' }), lessonOf('B', 'c1', 1, 540)], {
      maxLessonsPerDay: 1,
      year: { startDate: '2026-08-17', endDate: '2027-06-11' },
    });
    expect(possibleOf(world).possible.context.wholeMoveHolds([moveOf('A', 2, 480), moveOf('fill:k1', 1, 480)])).toBe(false);
  });
});

describe('a swap or a rotation on a full day is pruned by no single landing', () => {
  it('mayStand says yes where only the day count is against it: the whole move is asked after (boardVerdict)', () => {
    const { possible, subject } = possibleOf(school());
    const slot = { dayOfWeek: 1, startMinutes: 600, endMinutes: 660 };
    expect(possible.context.mayStand(subject.unit, slot, new Set([brick.lesson.id]))).toBe(true);
    expect(possible.context.boardVerdict([{ lessonId: brick.lesson.id, from: slot, to: slot }])).toBe('DAY_CAP');
  });
});

describe('Möjliga tider on a full day', () => {
  it('names the lesson in the way where moving it off the day would open the time', () => {
    expect(at(school(), 1, 480)).toMatchObject({ kind: 'IN_THE_WAY', blocker: { id: 'A' } });
  });

  it('shuts a time nobody holds as the day maximum, with the class and how many the day may hold', () => {
    expect(at(school(), 1, 600)).toMatchObject({ kind: 'CLOSED', code: 'DAY_CAP', params: { className: expect.any(String), cap: 2 } });
  });

  it('shuts a time held by another class\'s lesson as the day maximum: moving it frees nothing of the class\'s day', () => {
    // The brick's teacher holds c2 at 10:00; the class's day stays full without it.
    const world = worldWith([lessonOf('A', 'c1', 1, 480), lessonOf('B', 'c1', 1, 540), lessonOf('C', 'c2', 1, 600, { teacherId: 'T' })]);
    expect(at(world, 1, 600)).toMatchObject({ kind: 'CLOSED', code: 'DAY_CAP' });
  });
});

describe('what stands in the way of a brick', () => {
  const inTheWay = async (world: FillWorld) =>
    (await whatStandsInTheWay(world, WINDOW, [brick], new Set(), { stepMinutes: 60 })).get('k1')!.map((time) => [time.dayOfWeek, time.startMinutes, time.by.map((blocker) => blocker.lessonId)]);

  it('names a time of a full day when what stands there is the class\'s own, and none that stays full without it', async () => {
    const world = worldWith([lessonOf('A', 'c1', 1, 480), lessonOf('B', 'c1', 1, 540, { isLocked: true }), lessonOf('C', 'c2', 1, 600, { teacherId: 'T' })]);
    const found = await inTheWay(world);
    expect(found.map(([day, start]) => [day, start])).toEqual(expect.arrayContaining([[1, 480], [1, 540]]));
    // 10:00 is c2's lesson with the brick's teacher: the day holds two of c1's with or without it.
    expect(found.map(([day, start]) => [day, start])).not.toContainEqual([1, 600]);
  });
});
