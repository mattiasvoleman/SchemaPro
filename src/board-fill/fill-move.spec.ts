import { makeWorld } from '../swaps/__fixtures__/swap-world';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import type { MakeRoomProposal, Placement } from '../swaps/swap-make-room';
import type { SwapUnit } from '../swaps/swap-types';
import { fillByMoving, writeOrder, type FillMoveOptions } from './fill-move';
import type { FillBrick, FillLeft, FillPlaced, FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR, "FÅR FLYTTA": the move round held against small schools laid by hand, where what stands in the way of a brick, and what may move, is plain.
 * The search is Gör plats's (swaps/swap-make-room.ts, held against a brute force in its own spec); what is held here is what the fill adds: which bricks it moves for, which
 * lessons it never moves, the cap, the world the next brick is asked in, and the time.
 */

const base = makeWorld({ seed: 5, classes: 4, perClass: 0 });
// Monday and Tuesday, 08:00 to 10:00: four starts of an hour on the hour a lesson may use.
const WINDOW = { days: [1, 2], fromMinutes: 480, toMinutes: 600 };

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

const brickOf = (key: string, classId: string, teacherId: string, over: Partial<SwapLesson> = {}): FillBrick => ({
  key,
  lesson: lessonOf(`fill:${key}`, classId, 1, 0, { teacherId, isGenerated: false, ...over }),
});

const worldWith = (lessons: SwapLesson[], over: Partial<SwapData> = {}): FillWorld => ({
  data: { ...base.data, lessons, posts: [], ...over },
  rooms: [],
  wishes: [],
  needsOf: () => null,
  closedWeeks: null,
  sharedRooms: new Set(),
});

/** What the plan left of a brick for want of a time. */
const leftOf = (brick: FillBrick, reason: FillLeft['reason'] = 'NO_FREE_START'): FillLeft => ({ brick, reason, freeStarts: 0 });

const acceptAll = async (sets: ReadonlyArray<unknown>): Promise<boolean[]> => sets.map(() => true);
const options = (over: Partial<FillMoveOptions> = {}): FillMoveOptions => ({
  maxMoved: 5,
  deadline: Number.POSITIVE_INFINITY,
  stepMinutes: 60,
  judge: acceptAll,
  ...over,
});

/**
 * Class c1 has a lesson in each of its four starts on Monday and none on Tuesday, but c1's own lessons are the only thing in the way of a brick of c1: the brick has no free start on
 * Monday, and Tuesday is free for it, so the plan would have laid it there. These worlds are made so that the plan could not: the brick's teacher is closed on Tuesday, and so
 * the only ways to a start are on Monday, over a lesson of class c1.
 */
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

describe('a brick with no free start: the lesson in the way is moved, to a free place', () => {
  // c1 has A at 08:00 and B at 09:00 on Monday. The brick is c1's and its teacher is closed on Tuesday and, by A's and B's being c1's, Monday has no start free for the class.
  const world = (over: Partial<SwapLesson> = {}, extra: SwapLesson[] = []): FillWorld =>
    worldWith([lessonOf('A', 'c1', 1, 480, over), lessonOf('B', 'c1', 1, 540, { isLocked: true }), ...extra], { constraints: [closedTuesday('T')] });
  const brick = brickOf('k1', 'c1', 'T');

  it('moves the one lesson that stands in the way, and lays the brick where it stood', async () => {
    const result = await fillByMoving(world(), WINDOW, [], [leftOf(brick)], options());
    expect(result.placed.map((entry) => [entry.brick.key, entry.dayOfWeek, entry.startMinutes, entry.moves])).toEqual([['k1', 1, 480, 1]]);
    expect(result.moved).toEqual([
      expect.objectContaining({ lessonId: 'A', forBrick: 'k1', from: expect.objectContaining({ dayOfWeek: 1, startMinutes: 480 }), to: expect.objectContaining({ dayOfWeek: 2 }) }),
    ]);
    expect(result.left).toEqual([]);
  });

  it('never moves a lesson the generation keeps: the brick is left as the plan left it when the only lesson in its way is locked', async () => {
    const result = await fillByMoving(world({ isLocked: true }), WINDOW, [], [leftOf(brick, 'JUDGE')], options());
    expect(result.placed).toEqual([]);
    expect(result.moved).toEqual([]);
    expect(result.left).toEqual([expect.objectContaining({ reason: 'JUDGE' })]);
    // Nor is Gör plats asked about it: no time of the brick is held by one lesson that may move, so there is no target to ask about.
    expect(result.stats.targetsTried).toBe(0);
  });

  it('moves no lesson with a cap of none, and leaves every brick as it was', async () => {
    const result = await fillByMoving(world(), WINDOW, [], [leftOf(brick)], options({ maxMoved: 0 }));
    expect(result.placed).toEqual([]);
    expect(result.left).toEqual([leftOf(brick)]);
  });

  it('counts the writes as well as the moves: a brick and the lesson moved for it are two writes, and with room for one write the brick is left (Ta in is given time for so many writes)', async () => {
    const one = await fillByMoving(world(), WINDOW, [], [leftOf(brick)], options({ maxWrites: 1 }));
    expect(one.placed).toEqual([]);
    expect(one.moved).toEqual([]);
    expect(one.left).toEqual([leftOf(brick)]);
    const two = await fillByMoving(world(), WINDOW, [], [leftOf(brick)], options({ maxWrites: 2 }));
    expect(two.placed).toHaveLength(1);
    expect(two.moved).toHaveLength(1);
    // The bricks the plan laid are writes too: with one of them laid, two writes leave room for the brick and no move.
    const laid = [{ brick: brickOf('laid', 'c2', 'U'), dayOfWeek: 2, startMinutes: 480, endMinutes: 540, roomId: null, score: 0, costs: {}, freeStarts: 1, rank: 1 }] as unknown as FillPlaced[];
    const afterOne = await fillByMoving(world(), WINDOW, laid, [leftOf(brick)], options({ maxWrites: 2 }));
    expect(afterOne.placed).toEqual([]);
    expect(afterOne.moved).toEqual([]);
  });

  it('moves a lesson only for a brick the plan left for want of a time, a room or a time the judge let through, and not for a rule that leaves no room or a time that ran out (a block and a lesson with no teacher never reach it: the service keeps them)', async () => {
    const others: FillLeft['reason'][] = ['LOCK_NO_ROOM', 'TIME'];
    for (const reason of others) {
      const result = await fillByMoving(world(), WINDOW, [], [leftOf(brick, reason)], options());
      expect(result.placed).toEqual([]);
      expect(result.left.map((entry) => entry.reason)).toEqual([reason]);
    }
    for (const reason of ['NO_FREE_START', 'NO_ROOM', 'JUDGE'] as const) {
      const result = await fillByMoving(world(), WINDOW, [], [leftOf(brick, reason)], options());
      expect(result.placed).toHaveLength(1);
    }
  });

  it('asks the judge the brick and the moves as one set, and lays nothing it refuses', async () => {
    const asked: string[][] = [];
    const refused = await fillByMoving(
      world(),
      WINDOW,
      [],
      [leftOf(brick)],
      options({
        judge: async (sets) => {
          asked.push(...sets.map((set) => set.map((move) => move.lessonId)));
          return sets.map(() => false);
        },
      }),
    );
    expect(refused.placed).toEqual([]);
    expect(refused.moved).toEqual([]);
    expect(asked.length).toBeGreaterThan(0);
    for (const set of asked) expect(new Set(set)).toEqual(new Set(['fill:k1', 'A']));
  });

  it('is told of the brick with the lessons that were moved for it, before the next is asked about', async () => {
    const told: Array<[string, string[]]> = [];
    await fillByMoving(world(), WINDOW, [], [leftOf(brick)], options({ onPlaced: (placed, movedNow) => told.push([placed.brick.key, movedNow.map((entry) => `${entry.before.id}:${entry.before.dayOfWeek}>${entry.after.dayOfWeek}`)]) }));
    expect(told).toEqual([['k1', ['A:1>2']]]);
  });

  it('counts the cap over the whole proposal, and a brick that would take it over is left', async () => {
    // Two bricks of c1, A and B (both unlocked here) in the way of one each. The cap is one lesson: the first brick takes it, the second is left.
    const open = worldWith([lessonOf('A', 'c1', 1, 480), lessonOf('B', 'c1', 1, 540), lessonOf('C', 'c1', 1, 540, { studentGroupId: 'c2', groupName: 'C2' })], { constraints: [closedTuesday('T'), closedTuesday('U')] });
    const result = await fillByMoving(open, WINDOW, [], [leftOf(brickOf('k1', 'c1', 'T')), leftOf(brickOf('k2', 'c1', 'U'))], options({ maxMoved: 1 }));
    expect(result.moved).toHaveLength(1);
    expect(result.placed).toHaveLength(1);
    expect(result.left).toHaveLength(1);
  });

  it('asks the second brick in the school as the first left it: the lesson moved for the first stands where it was moved to', async () => {
    const standingAt: Array<[string, string]> = [];
    const open = worldWith([lessonOf('A', 'c1', 1, 480), lessonOf('B', 'c1', 1, 540, { isLocked: true }), lessonOf('C', 'c2', 1, 480), lessonOf('D', 'c2', 1, 540, { isLocked: true })], {
      constraints: [closedTuesday('T'), closedTuesday('U')],
    });
    await fillByMoving(
      open,
      WINDOW,
      [],
      [leftOf(brickOf('k1', 'c1', 'T')), leftOf(brickOf('k2', 'c2', 'U'))],
      options({
        judge: async (sets, context) => {
          standingAt.push(['A', `${context.lessonById.get('A')!.dayOfWeek}${context.lessonById.get('A')!.isLocked ? 'L' : ''}`], ['fill:k1', `${context.lessonById.get('fill:k1')?.dayOfWeek ?? '-'}`]);
          return sets.map(() => true);
        },
      }),
    );
    // The first brick is asked with A on Monday (it stands there); the second with A on Tuesday, where the first moved it, and the first brick laid on Monday.
    // A is the school's now: it is locked where it was moved, so the second brick cannot move it again. And the first brick stands, laid, where A stood.
    expect(standingAt[0]).toEqual(['A', '1']);
    expect(standingAt.filter(([name]) => name === 'A').at(-1)).toEqual(['A', '2L']);
    expect(standingAt.filter(([name]) => name === 'fill:k1').at(-1)).toEqual(['fill:k1', '1']);
  });

  it('is cut by the time: the bricks it did not reach are TIME, and what it had laid stays', async () => {
    let clock = 0;
    const open = worldWith([lessonOf('A', 'c1', 1, 480), lessonOf('B', 'c1', 1, 540, { isLocked: true }), lessonOf('C', 'c2', 1, 480), lessonOf('D', 'c2', 1, 540, { isLocked: true })], {
      constraints: [closedTuesday('T'), closedTuesday('U')],
    });
    const result = await fillByMoving(
      open,
      WINDOW,
      [],
      [leftOf(brickOf('k1', 'c1', 'T')), leftOf(brickOf('k2', 'c2', 'U'))],
      options({ deadline: 150, now: () => clock, judge: async (sets) => ((clock += 200), sets.map(() => true)) }),
    );
    expect(result.placed.map((entry) => entry.brick.key)).toEqual(['k1']);
    expect(result.left).toEqual([expect.objectContaining({ reason: 'TIME', freeStarts: -1 })]);
    expect(result.cut).toBe(true);
  });
});

describe('a brick the time ran out before (g546)', () => {
  it('keeps what the plan knew of a brick the judge refused: it was tried and costed, and is TIME with its starts counted; a brick the plan never asked the judge about is as it was, never begun (-1)', async () => {
    const brick = brickOf('k1', 'c1', 'T');
    const world = worldWith([lessonOf('A', 'c1', 1, 480)], { constraints: [closedTuesday('T')] });
    const judged: FillLeft = { brick, reason: 'JUDGE', freeStarts: 7 };
    const result = await fillByMoving(world, WINDOW, [], [judged, leftOf(brickOf('k2', 'c1', 'U'))], options({ deadline: 0, now: () => 1 }));
    expect(result.left.map((entry) => [entry.brick.key, entry.reason, entry.freeStarts])).toEqual([
      ['k1', 'TIME', 7],
      ['k2', 'TIME', -1],
    ]);
    expect(result.cut).toBe(true);
  });
});

describe('a chain of two moves (E15)', () => {
  it('lays a brick over a chain: the lesson in its way goes where a second one stood, which goes to a free place and is moved first', async () => {
    // A (c1, Monday 08:00) is in the brick's way. A's teacher is closed on Wednesday and the class has D (unlocked) on Tuesday 08:00 and a locked lesson on Tuesday 09:00 and
    // Monday 09:00: A goes to Tuesday 08:00 and D to Wednesday. The brick's teacher is closed on Tuesday and Wednesday.
    const lessons = [
      lessonOf('A', 'c1', 1, 480, { teacherId: 'tA' }),
      lessonOf('B', 'c1', 1, 540, { isLocked: true }),
      lessonOf('D', 'c1', 2, 480),
      lessonOf('E', 'c1', 2, 540, { isLocked: true }),
    ];
    const world = worldWith(lessons, { constraints: [closedTuesday('T'), { ...closedTuesday('T'), dayOfWeek: 3 }, { ...closedTuesday('tA'), dayOfWeek: 3 }] });
    const result = await fillByMoving(world, { ...WINDOW, days: [1, 2, 3] }, [], [leftOf(brickOf('k1', 'c1', 'T', {}))], options());
    expect(result.moved.map((entry) => [entry.lessonId, entry.from.dayOfWeek, entry.to.dayOfWeek])).toEqual([
      ['D', 2, 3],
      ['A', 1, 2],
    ]);
    expect(result.moved[1]!.to.startMinutes).toBe(480);
    expect(result.placed.map((entry) => [entry.dayOfWeek, entry.startMinutes, entry.moves])).toEqual([[1, 480, 2]]);
  });

  it('asks the judge the brick and both lessons of a chain as one set, and lays nothing it refuses (a judge that waved a chain through was no test failure before)', async () => {
    const lessons = [
      lessonOf('A', 'c1', 1, 480, { teacherId: 'tA' }),
      lessonOf('B', 'c1', 1, 540, { isLocked: true }),
      lessonOf('D', 'c1', 2, 480),
      lessonOf('E', 'c1', 2, 540, { isLocked: true }),
    ];
    const world = worldWith(lessons, { constraints: [closedTuesday('T'), { ...closedTuesday('T'), dayOfWeek: 3 }, { ...closedTuesday('tA'), dayOfWeek: 3 }] });
    const asked: string[][] = [];
    const refused = await fillByMoving(
      world,
      { ...WINDOW, days: [1, 2, 3] },
      [],
      [leftOf(brickOf('k1', 'c1', 'T', {}))],
      options({
        judge: async (sets) => {
          asked.push(...sets.map((set) => set.map((move) => move.lessonId).sort()));
          return sets.map(() => false);
        },
      }),
    );
    expect(refused.placed).toEqual([]);
    expect(refused.moved).toEqual([]);
    expect(asked).toContainEqual(['A', 'D', 'fill:k1']);
  });

  it('takes a time that a lesson moved for an earlier brick left free, with nothing moved', async () => {
    // A (teacher x) stands where c1's brick can go; c2's brick, of teacher x, has only that time, and has it once A is gone.
    const lessons = [
      lessonOf('A', 'c1', 1, 480, { teacherId: 'x' }),
      lessonOf('B', 'c1', 1, 540, { isLocked: true }),
      ...[[1, 540], [2, 480], [2, 540]].map(([day, start]) => lessonOf(`C${day}${start}`, 'c2', day!, start!, { isLocked: true })),
    ];
    const world = worldWith(lessons, { constraints: [closedTuesday('T')] });
    const result = await fillByMoving(world, WINDOW, [], [leftOf(brickOf('k1', 'c1', 'T')), leftOf(brickOf('k2', 'c2', 'x'))], options());
    expect(result.placed.map((entry) => [entry.brick.key, entry.dayOfWeek, entry.startMinutes, entry.moves])).toEqual([
      ['k1', 1, 480, 1],
      ['k2', 1, 480, undefined],
    ]);
    expect(result.moved.map((entry) => entry.forBrick)).toEqual(['k1']);
  });

  describe('writeOrder: the order in which the moves of a set are written one lesson at a time', () => {
    const unit = (id: string, day: number, start: number): SwapUnit => ({ id, members: [{ id } as never], links: [], slot: { dayOfWeek: day, startMinutes: start, endMinutes: start + 60 }, locked: false });
    const proposalOf = (moving: Array<{ unit: SwapUnit; to: { dayOfWeek: number; startMinutes: number } }>): MakeRoomProposal => ({
      moves: [{ lessonId: 'brick', from: { dayOfWeek: 1, startMinutes: 0, endMinutes: 60 }, to: { dayOfWeek: 1, startMinutes: 480, endMinutes: 540 } }, ...moving.map((entry) => ({ lessonId: entry.unit.id, from: entry.unit.slot, to: { ...entry.to, endMinutes: entry.to.startMinutes + 60 } }))],
      levels: {},
      depth: 1,
      soft: [],
      score: 0,
      units: [{ id: 'brick', members: [{ id: 'brick' } as never], links: [], slot: { dayOfWeek: 1, startMinutes: 0, endMinutes: 60 }, locked: false }, ...moving.map((entry) => entry.unit)],
    });
    // Two placements clash when they stand at the same start: all this needs of the world's clash rule.
    const clash = (a: Placement, b: Placement): boolean => a.to.dayOfWeek === b.to.dayOfWeek && a.to.startMinutes === b.to.startMinutes;

    const ids = (order: ReturnType<typeof writeOrder>) => order?.map((move) => move.lessonId) ?? null;

    it('is the moves of the lessons that are not the brick, as they stand, when they go to places nobody leaves', () => {
      const a = unit('A', 1, 480);
      const d = unit('D', 1, 540);
      expect(ids(writeOrder(proposalOf([{ unit: a, to: { dayOfWeek: 2, startMinutes: 480 } }]), 'brick', clash))).toEqual(['A']);
      expect(ids(writeOrder(proposalOf([{ unit: a, to: { dayOfWeek: 2, startMinutes: 480 } }, { unit: d, to: { dayOfWeek: 2, startMinutes: 540 } }]), 'brick', clash))).toEqual(['A', 'D']);
    });

    it('writes the lesson that leaves a place before the one that takes it, whichever stands first in the set', () => {
      const a = unit('A', 1, 480);
      const d = unit('D', 2, 480);
      const e = unit('E', 3, 480);
      expect(ids(writeOrder(proposalOf([{ unit: a, to: { dayOfWeek: 2, startMinutes: 480 } }, { unit: d, to: { dayOfWeek: 3, startMinutes: 480 } }]), 'brick', clash))).toEqual(['D', 'A']);
      expect(ids(writeOrder(proposalOf([{ unit: a, to: { dayOfWeek: 2, startMinutes: 480 } }, { unit: d, to: { dayOfWeek: 3, startMinutes: 480 } }, { unit: e, to: { dayOfWeek: 4, startMinutes: 480 } }]), 'brick', clash))).toEqual(['E', 'D', 'A']);
    });

    it('is null when the lessons stand in a ring, two that trade places or three that go round', () => {
      const a = unit('A', 1, 480);
      const d = unit('D', 2, 480);
      const e = unit('E', 3, 480);
      expect(writeOrder(proposalOf([{ unit: a, to: { dayOfWeek: 2, startMinutes: 480 } }, { unit: d, to: { dayOfWeek: 1, startMinutes: 480 } }]), 'brick', clash)).toBeNull();
      expect(writeOrder(proposalOf([{ unit: a, to: { dayOfWeek: 2, startMinutes: 480 } }, { unit: d, to: { dayOfWeek: 3, startMinutes: 480 } }, { unit: e, to: { dayOfWeek: 1, startMinutes: 480 } }]), 'brick', clash)).toBeNull();
    });

    it('is null for a moving lesson that has no move in the set', () => {
      const a = unit('A', 1, 480);
      const set = proposalOf([{ unit: a, to: { dayOfWeek: 2, startMinutes: 480 } }]);
      expect(writeOrder({ ...set, moves: set.moves.filter((move) => move.lessonId !== 'A') }, 'brick', clash)).toBeNull();
    });
  });
});

describe('the room', () => {
  const NEEDS = { studentGroupSize: 3, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: null };
  const room = { id: 'r1', name: 'Sal 1', capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null };

  it('is the room the generator would give the brick: the best the rule allows, held by nothing at the time, and none when the school has no room for it', async () => {
    const lessons = [lessonOf('A', 'c1', 1, 480), lessonOf('B', 'c1', 1, 540, { isLocked: true })];
    const rooms = { ...worldWith(lessons, { constraints: [closedTuesday('T')] }), rooms: [room], needsOf: () => NEEDS };
    const result = await fillByMoving(rooms, WINDOW, [], [leftOf(brickOf('k1', 'c1', 'T'))], options());
    expect(result.placed.map((entry) => [entry.dayOfWeek, entry.startMinutes, entry.roomId])).toEqual([[1, 480, 'r1']]);
    const none = await fillByMoving(worldWith(lessons, { constraints: [closedTuesday('T')] }), WINDOW, [], [leftOf(brickOf('k1', 'c1', 'T'))], options());
    expect(none.placed.map((entry) => entry.roomId)).toEqual([null]);
  });
});

describe('what it does not move', () => {
  const brick = brickOf('k1', 'c1', 'T');

  it('leaves a lesson laid beside others (a block) where it is, and the brick as the plan left it', async () => {
    const lessons = [lessonOf('A', 'c1', 1, 480, { subjectId: 's1' }), lessonOf('A2', 'c2', 1, 480, { subjectId: 's2' }), lessonOf('B', 'c1', 1, 540, { isLocked: true })];
    const posts = [
      { studentGroupId: 'c1', subjectId: 's1', blockId: 'blk', minutesBefore: 0, minutesAfter: 0, distribution: base.data.posts[0]?.distribution ?? ('ANY' as never) },
      { studentGroupId: 'c2', subjectId: 's2', blockId: 'blk', minutesBefore: 0, minutesAfter: 0, distribution: base.data.posts[0]?.distribution ?? ('ANY' as never) },
    ];
    const world = worldWith(lessons, { constraints: [closedTuesday('T')], posts, blocks: [{ id: 'blk', sameTimesAsBlockId: null }] });
    const result = await fillByMoving(world, WINDOW, [], [leftOf(brick)], options());
    expect(result.moved).toEqual([]);
    expect(result.placed).toEqual([]);
  });

  it('leaves a brick whose class has nothing in the way: a brick with free starts is the plan\'s, and a closed teacher is no lesson to move', async () => {
    const allWeek = [1, 2].map((day) => ({ ...closedTuesday('T'), dayOfWeek: day }));
    const world = worldWith([lessonOf('A', 'c2', 1, 480)], { constraints: allWeek });
    const result = await fillByMoving(world, WINDOW, [], [leftOf(brick)], options());
    expect(result.placed).toEqual([]);
    expect(result.left).toEqual([leftOf(brick)]);
  });
});

describe('which times it asks Gör plats about, and in which order (g546)', () => {
  const brick = brickOf('k1', 'c1', 'T');
  // The brick's teacher wishes to be free at 08:00 on Monday, so that laying the brick over A (08:00) costs more than over B (09:00).
  const wish = { resourceType: 'TEACHER' as const, userId: 'T', roomId: null, studentGroupId: null, dayOfWeek: 1, startMinutes: 480, endMinutes: 540, type: 'PREFERRED_FREE' as const };
  const wished = (): FillWorld => ({ ...worldWith([lessonOf('A', 'c1', 1, 480), lessonOf('B', 'c1', 1, 540)], { constraints: [closedTuesday('T')] }), wishes: [wish] });

  it('lays the brick over the lesson that costs it least, whichever lesson stands first', async () => {
    const result = await fillByMoving(wished(), WINDOW, [], [leftOf(brick)], options());
    expect(result.placed.map((entry) => [entry.dayOfWeek, entry.startMinutes])).toEqual([[1, 540]]);
    expect(result.moved.map((entry) => entry.lessonId)).toEqual(['B']);
  });

  it('asks about the cheapest time first: with room for one question, it is the time that costs the brick least', async () => {
    const result = await fillByMoving(wished(), WINDOW, [], [leftOf(brick)], options({ targets: 1 }));
    expect(result.stats.targetsTried).toBe(1);
    expect(result.placed.map((entry) => [entry.dayOfWeek, entry.startMinutes])).toEqual([[1, 540]]);
  });

  it('asks about each time once until one has a way, at most as many as it is told', async () => {
    // Class c1 has a lesson at each of the ten starts of the week (08:00 and 09:00, five days), so each is a time where exactly one lesson holds it. No lesson has a free place to go to.
    const week = [1, 2, 3, 4, 5].flatMap((day) => [480, 540].map((start) => lessonOf(`L${day}${start}`, 'c1', day, start)));
    const world = worldWith(week, { constraints: [] });
    const run = (over: Partial<FillMoveOptions>) => fillByMoving(world, { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 600 }, [], [leftOf(brick)], options(over));
    const all = await run({});
    expect(all.stats.targetsTried).toBe(10);
    expect(all.placed).toEqual([]);
    expect((await run({ searchTargets: 7 })).stats.targetsTried).toBe(7);
  });

  it('compares six times once one has a way, or as many as it is told', async () => {
    // Eight times of c1, Monday to Thursday, each held by one lesson that may go to Friday; the brick's teacher is closed on Friday.
    const week = [1, 2, 3, 4].flatMap((day) => [480, 540].map((start) => lessonOf(`L${day}${start}`, 'c1', day, start)));
    const world = worldWith(week, { constraints: [{ ...closedTuesday('T'), dayOfWeek: 5 }] });
    const run = (over: Partial<FillMoveOptions>) => fillByMoving(world, { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 600 }, [], [leftOf(brick)], options(over));
    const six = await run({});
    expect(six.stats.targetsTried).toBe(6);
    expect(six.placed).toHaveLength(1);
    expect((await run({ targets: 3 })).stats.targetsTried).toBe(3);
  });

  it('stops asking about the times of a brick when the proposal\'s time runs out in the middle of them, and keeps what the first time found', async () => {
    let clock = 0;
    const result = await fillByMoving(wished(), WINDOW, [], [leftOf(brick)], options({ deadline: 150, now: () => clock, judge: async (sets) => ((clock += 200), sets.map(() => true)) }));
    expect(result.stats.targetsTried).toBe(1);
    expect(result.cut).toBe(true);
    expect(result.placed).toHaveLength(1);
  });
});
