import type { RoomFact } from '../calendar/possible-times';
import type { RoomNeeds } from '../optimization/room-eligibility';
import { cpuMillis, timeBound } from '../../test/utils/stryker-bound';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import type { PossibleWorld } from '../calendar/possible-times';
import { planCards, roomsFor, type CardOptions, type FillCard } from './fill-cards';
import type { FillBrick, FillCandidate, FillWorld } from './fill-plan';

/*
 * PARALLEL BLOCKS (E7c), the pure half: a block's lesson is a card, a lesson for each post at one time, and a block is laid whole or not at all. Small worlds laid
 * by hand: three classes (c1, c2, c3, three pupils each) and a window of a Monday morning, so that what decides is what the case says.
 */

const base = makeWorld({ seed: 5, classes: 3, perClass: 0 });
const NEEDS: RoomNeeds = { studentGroupSize: 3, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: null };
const WINDOW = { days: [1], fromMinutes: 480, toMinutes: 660 };
const ROOM = (id: string): RoomFact => ({ id, name: id.toUpperCase(), capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null });
const ROOMS = [ROOM('r1'), ROOM('r2'), ROOM('r3')];

const brickOf = (key: string, classId: string, teacherId: string, over: Partial<SwapLesson> = {}, minutes = 60): FillBrick => ({
  key,
  lesson: {
    id: `fill:${key}`,
    subjectId: 's1',
    subjectName: 'Matematik',
    studentGroupId: classId,
    groupName: classId.toUpperCase(),
    teacherId,
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 1,
    startMinutes: 0,
    endMinutes: minutes,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isLocked: false,
    isGenerated: false,
    extraGroupIds: [],
    studentIds: [],
    ...over,
  },
});

/** Block X's first and second lesson: c1 with t1 and c2 with t2. */
const blockX = (sessions: number): FillCard[] =>
  Array.from({ length: sessions }, (_, at) => ({ blockId: 'x', bricks: [brickOf(`x1.${at + 1}`, 'c1', 't1'), brickOf(`x2.${at + 1}`, 'c2', 't2')] }));

const closed = (resource: 'STUDENT_GROUP' | 'TEACHER' | 'ROOM', id: string, day: number, start: number, end: number): SwapData['constraints'][number] => ({
  resourceType: resource,
  userId: resource === 'TEACHER' ? id : null,
  roomId: resource === 'ROOM' ? id : null,
  studentGroupId: resource === 'STUDENT_GROUP' ? id : null,
  minGradeLevel: null,
  maxGradeLevel: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: end,
});

function worldWith(data: Partial<SwapData> = {}, over: Partial<FillWorld> = {}): FillWorld {
  return { data: { ...base.data, lessons: [], posts: [], ...data }, rooms: ROOMS, wishes: [], needsOf: () => NEEDS, closedWeeks: null, sharedRooms: new Set(), ...over };
}

const options = (over: Partial<CardOptions> = {}): CardOptions => ({ stepMinutes: 60, ...over });
const keys = (list: ReadonlyArray<{ brick: FillBrick }>): string[] => list.map((entry) => entry.brick.key);
const at = (list: ReadonlyArray<{ brick: FillBrick; startMinutes: number }>): Array<[string, number]> => list.map((entry) => [entry.brick.key, entry.startMinutes]);

describe('a card is a lesson for each post at one time', () => {
  it('lays both posts at the same time, each in a room of its own, locked', async () => {
    const plan = await planCards(worldWith(), blockX(1), WINDOW, options());
    expect(plan.left).toEqual([]);
    expect(at(plan.placed)).toEqual([
      ['x1.1', 480],
      ['x2.1', 480],
    ]);
    expect(new Set(plan.placed.map((entry) => entry.roomId)).size).toBe(2);
    expect(plan.standing.map((lesson) => [lesson.isLocked, lesson.isGenerated, lesson.startMinutes])).toEqual([
      [true, false, 480],
      [true, false, 480],
    ]);
  });

  it('takes the time every post is free at: one teacher closed until 10:00 moves the whole card there', async () => {
    const plan = await planCards(worldWith({ constraints: [closed('TEACHER', 't2', 1, 480, 600)] }), blockX(1), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['x1.1', 600],
      ['x2.1', 600],
    ]);
  });

  it('lays a block\'s second card beside its first, on another time', async () => {
    const plan = await planCards(worldWith(), blockX(2), WINDOW, options());
    expect(plan.left).toEqual([]);
    const starts = plan.placed.map((entry) => entry.startMinutes);
    expect([starts[0], starts[2]]).toEqual([starts[1], starts[3]]);
    expect(starts[0]).not.toBe(starts[2]);
  });

  it('gives the member with the fewest rooms its room first', async () => {
    // r1 is the only room of c2's lesson (its subject is locked to it); c1 may have any, and would otherwise take r1 first.
    const locked = worldWith({}, { lockedRoomsOf: (lesson) => (lesson.studentGroupId === 'c2' ? new Set(['r1']) : null) });
    const plan = await planCards(locked, blockX(1), WINDOW, options());
    expect(plan.left).toEqual([]);
    expect(plan.placed.map((entry) => entry.roomId)).toEqual([expect.not.stringMatching(/^r1$/), 'r1']);
  });

  it('lets two posts into one shared room, and only into a shared one', async () => {
    const one = worldWith({}, { rooms: [ROOM('hall')] });
    expect((await planCards(one, blockX(1), WINDOW, options())).left.map((entry) => entry.reason)).toEqual(['NO_ROOM', 'NO_ROOM']);
    const shared = worldWith({}, { rooms: [ROOM('hall')], sharedRooms: new Set(['hall']) });
    const plan = await planCards(shared, blockX(1), WINDOW, options());
    expect(plan.placed.map((entry) => entry.roomId)).toEqual(['hall', 'hall']);
  });
});

describe('a block is laid whole or not at all', () => {
  it('lays neither card when the second has no time, and says why for every lesson of the block', async () => {
    // The teacher of c2 has one free hour: the first card takes it, and the second has none.
    const world = worldWith({ constraints: [closed('TEACHER', 't2', 1, 540, 660)] });
    const plan = await planCards(world, blockX(2), WINDOW, options());
    expect(plan.placed).toEqual([]);
    expect(plan.standing).toEqual([]);
    expect(plan.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([
      ['x1.1', 'NO_FREE_START'],
      ['x2.1', 'NO_FREE_START'],
      ['x1.2', 'NO_FREE_START'],
      ['x2.2', 'NO_FREE_START'],
    ]);
  });

  it('lays nothing of a block whose posts share a teacher, or a pupil: no time can hold them', async () => {
    const sameTeacher: FillCard[] = [{ blockId: 'y', bricks: [brickOf('a', 'c1', 't1'), brickOf('b', 'c2', 't1')] }];
    expect((await planCards(worldWith(), sameTeacher, WINDOW, options())).left.map((entry) => entry.reason)).toEqual(['NO_FREE_START', 'NO_FREE_START']);
    const samePupils: FillCard[] = [{ blockId: 'z', bricks: [brickOf('a', 'c1', 't1'), brickOf('b', 'c1', 't2')] }];
    expect((await planCards(worldWith(), samePupils, WINDOW, options())).left.map((entry) => entry.reason)).toEqual(['NO_FREE_START', 'NO_FREE_START']);
  });

  it('says LOCK_NO_ROOM when the school\'s rule leaves a post no room', async () => {
    const plan = await planCards(worldWith({}, { lockedRoomsOf: (lesson) => (lesson.studentGroupId === 'c2' ? new Set(['gone']) : null) }), blockX(1), WINDOW, options());
    expect(plan.left.map((entry) => entry.reason)).toEqual(['LOCK_NO_ROOM', 'LOCK_NO_ROOM']);
  });

  it('leaves a block TIME when the time is out before it is begun, and lays the ones before it', async () => {
    let clock = 0;
    const cards: FillCard[] = [...blockX(1), { blockId: 'w', bricks: [brickOf('w1', 'c3', 't3')] }];
    const plan = await planCards(worldWith(), cards, WINDOW, options({ budgetMs: 5, now: () => (clock += 4) }));
    expect(keys(plan.placed)).toEqual(['x1.1', 'x2.1']);
    expect(plan.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([['w1', 'TIME']]);
  });
});

describe('the judge is asked about a whole card', () => {
  it('asks the next best time when it refuses one, and tells it of the block\'s cards laid before', async () => {
    const asked: Array<{ card: FillCandidate[]; before: string[] }> = [];
    const plan = await planCards(
      worldWith(),
      blockX(2),
      WINDOW,
      options({
        judge: async (card, blockSoFar) => {
          asked.push({ card, before: keys(blockSoFar) });
          return card[0]!.startMinutes !== 480;
        },
      }),
    );
    expect(plan.left).toEqual([]);
    expect(asked[0]!.card.map((entry) => [entry.brick.key, entry.startMinutes])).toEqual([
      ['x1.1', 480],
      ['x2.1', 480],
    ]);
    expect(plan.placed[0]!.rank).toBeGreaterThan(1);
    expect(asked.at(-1)!.before).toEqual(['x1.1', 'x2.1']);
    expect(plan.placed.every((entry) => entry.startMinutes !== 480)).toBe(true);
  });

  it('leaves the block JUDGE when no time it asks about is let through, with nothing laid and nothing told', async () => {
    const told: string[][] = [];
    const plan = await planCards(worldWith(), blockX(1), WINDOW, options({ judge: async () => false, onPlaced: (placed) => told.push(keys(placed)) }));
    expect(plan.left.map((entry) => entry.reason)).toEqual(['JUDGE', 'JUDGE']);
    expect(plan.placed).toEqual([]);
    expect(told).toEqual([]);
  });

  it('tells of a block once, when all its cards are laid', async () => {
    const told: string[][] = [];
    await planCards(worldWith(), blockX(2), WINDOW, options({ onPlaced: (placed) => told.push(keys(placed)) }));
    expect(told).toEqual([['x1.1', 'x2.1', 'x1.2', 'x2.2']]);
  });
});

describe('a room for each member (g727)', () => {
  const alone = { context: { isSharedRoom: () => false } } as unknown as PossibleWorld;
  const rooms = (count: number): string[] => Array.from({ length: count }, (_, index) => `r${index}`);

  it('gives each member a room of its own, the members with the fewest rooms first', () => {
    expect(roomsFor(alone, [['r1', 'r2'], ['r1'], ['r1', 'r2', 'r3']])).toEqual(['r2', 'r1', 'r3']);
  });

  it('gives a member that has no room, or a shared one among its rooms, a room without taking one from the others', () => {
    const shared = { context: { isSharedRoom: (id: string) => id === 's' } } as unknown as PossibleWorld;
    expect(roomsFor(shared, [['r1'], ['r1', 's'], [null]])).toEqual(['r1', 's', null]);
  });

  it('says there is none at once when the members are more than the rooms they can have: eleven members for ten rooms took 1.7 s, twelve for eleven some twenty, and each one more ten times as long', () => {
    const { result, ms } = cpuMillis(timeBound(500), () => roomsFor(alone, Array.from({ length: 11 }, () => rooms(10))));
    expect(result).toBeNull();
    expect(ms).toBeLessThan(timeBound(500));
  });

  it('says there is none when a few members can have only the same few rooms, though the rest can have any', () => {
    expect(roomsFor(alone, [['r0', 'r1'], ['r0', 'r1'], ['r0', 'r1'], rooms(10)])).toBeNull();
    expect(roomsFor(alone, [['r0'], ['r0'], rooms(10)])).toBeNull();
  });
});

/*
 * WHICH TIME A CARD TAKES, AND IN WHICH ROOMS (g698 M-3): mutants of these survived every spec of the fill.
 */
describe('the best time for a card, and the rooms it may have', () => {
  const standingAt = (id: string, classId: string, teacherId: string, startMinutes: number): SwapLesson => ({ ...brickOf(id, classId, teacherId).lesson, id, startMinutes, endMinutes: startMinutes + 60, isLocked: true });
  const two = [ROOM('r1'), ROOM('r2')];

  it('takes the time that costs the card least as a whole, not the earliest, and not the one its first lesson costs least at', async () => {
    // c2 has a lesson at 10:00: at 09:00 the card stands beside it, at 08:00 it leaves c2 an hour free between. c1 has nothing that day, so its lesson costs the same at both.
    const plan = await planCards(worldWith({ lessons: [standingAt('s1', 'c2', 't9', 600)] }), blockX(1), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['x1.1', 540],
      ['x2.1', 540],
    ]);
  });

  it('takes the earlier day of two that cost the card the same', async () => {
    const plan = await planCards(worldWith(), blockX(1), { ...WINDOW, days: [1, 2] }, options());
    expect(plan.placed.map((entry) => [entry.dayOfWeek, entry.startMinutes])).toEqual([
      [1, 480],
      [1, 480],
    ]);
  });

  it('lays the next block around the ones already laid: two blocks with a teacher in common are never at one time', async () => {
    const plan = await planCards(worldWith(), [...blockX(1), { blockId: 'w', bricks: [brickOf('w1', 'c3', 't1')] }], WINDOW, options());
    expect(plan.left).toEqual([]);
    const startOf = (key: string): number => plan.placed.find((entry) => entry.brick.key === key)!.startMinutes;
    expect(startOf('w1')).not.toBe(startOf('x1.1'));
  });

  it('gives no lesson of a card a room that is closed at the time, and waits for one that is open', async () => {
    const plan = await planCards(worldWith({ constraints: [closed('ROOM', 'r1', 1, 480, 600)] }, { rooms: two }), blockX(1), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['x1.1', 600],
      ['x2.1', 600],
    ]);
  });

  it('gives no lesson of a card a room another school of the huvudman holds at the time', async () => {
    const hold = { holdId: 'h1', kind: 'ROOM_LENT' as const, resourceKind: 'ROOM' as const, resourceId: 'r1', dayOfWeek: 1, startTime: '08:00:00', endTime: '10:00:00', schools: ['Grannskolan'] };
    const plan = await planCards(worldWith({ holds: [hold] }, { rooms: two }), blockX(1), WINDOW, options());
    expect(at(plan.placed)).toEqual([
      ['x1.1', 600],
      ['x2.1', 600],
    ]);
  });
});

describe('a shared room is asked as any other is whether it is open (g698 M-3, fc21)', () => {
  it('gives no lesson of a card a shared room that is closed at the time, and waits for the hour it opens', async () => {
    const hall = { ...ROOM('hall'), capacity: 60 };
    const plan = await planCards(worldWith({ constraints: [closed('ROOM', 'hall', 1, 480, 600)] }, { rooms: [hall], sharedRooms: new Set(['hall']) }), [{ blockId: 'x', bricks: [brickOf('x1.1', 'c1', 't1')] }], WINDOW, options());
    expect(at(plan.placed)).toEqual([['x1.1', 600]]);
  });
});
