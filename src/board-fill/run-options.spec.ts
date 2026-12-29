import { makeWorld } from '../swaps/__fixtures__/swap-world';
import { SwapContext } from '../swaps/swap-context';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import { fillByMoving } from './fill-move';
import type { FillBrick, FillWorld } from './fill-plan';
import { frozenFor, type RunSearch } from './run-options';

/*
 * WHAT A RUN MAY NOT MOVE (F1). The lessons that stood when the run began are marked frozen in the world its searches read: their units are locked to them, and the lessons themselves
 * are not (`isLocked` as it was, so the lunch rule counts them as before). Held here through the move round, with the lunch rule the search itself asks: a frozen lesson that is the one way
 * to a lunch break for its class stays where it is, and the brick is left.
 */

const base = makeWorld({ seed: 5, classes: 0, perClass: 0 });
const WINDOW = { days: [1], fromMinutes: 480, toMinutes: 960 };

const lesson = (id: string, group: string, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: 'Matematik',
  studentGroupId: group,
  groupName: group,
  teacherId: `t-${id}`,
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startMinutes: start,
  endMinutes: start + 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: true,
  isGenerated: false,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

/**
 * 7A and 7B eat 30 minutes in 11:00-12:30. 7A has one lesson, x, 11:00-12:00, that nobody has locked. The brick is 7A's, and its teacher is at school 11:00-13:00 only: at 12:00 it would
 * take the class's last free half hour (the break is 12:00-12:30), so the one way to lay it is at 11:00, with x moved away. 7B's two locked lessons give the school other start times to move x to.
 */
function lunchWorld(lunch: SwapData['lunch'] = { start: 660, end: 750, minutes: 30 }): FillWorld {
  const group = (id: string) => ({ id, name: id, kind: 'CLASS' as const, halfOfId: null, replacesSubjectId: null, gradeLevel: 7 });
  const shut = [480, 540, 600, 780, 840, 900].map((start) => ({ resourceType: 'TEACHER' as const, userId: 't-k', roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: start, endMinutes: start + 60 }));
  const data: SwapData = {
    ...base.data,
    lessons: [lesson('x', '7A', 660, { isLocked: false, isGenerated: true }), lesson('b', '7B', 480), lesson('c', '7B', 840)],
    posts: [],
    blocks: [],
    frames: [{ min: 7, max: 9, day: null, start: 480, end: 960 }],
    sittings: [],
    constraints: shut,
    holds: [],
    groups: [group('7A'), group('7B')],
    rosters: {
      membersByGroup: new Map([
        ['7A', new Set(['p1'])],
        ['7B', new Set(['p2'])],
      ]),
      groupsByStudent: new Map([
        ['p1', new Set(['7A'])],
        ['p2', new Set(['7B'])],
      ]),
      homeMembers: [
        { id: 'p1', studentGroupId: '7A' },
        { id: 'p2', studentGroupId: '7B' },
      ],
      homeClassOf: new Map([
        ['p1', '7A'],
        ['p2', '7B'],
      ]),
      gradeOfGroup: new Map([
        ['7A', 7],
        ['7B', 7],
      ]),
      halfPairs: [],
      unplacedShare: new Map(),
    },
    lunch,
  };
  return { data, rooms: [], wishes: [], needsOf: () => null, closedWeeks: null, sharedRooms: new Set() };
}

const brick: FillBrick = { key: 'k', lesson: lesson('fill:k', '7A', 480, { teacherId: 't-k', isLocked: false }) };

/** The move round over the one brick, as the plan left it, with a judge that says yes to everything the search proposes: what is refused here is refused by the search's own rules. */
const move = (world: FillWorld, run?: RunSearch) =>
  fillByMoving({ ...world, data: frozenFor(world.data, run) }, WINDOW, [], [{ brick, reason: 'NO_FREE_START', freeStarts: 0 }], {
    maxMoved: 5,
    deadline: Number.POSITIVE_INFINITY,
    stepMinutes: 60,
    judge: async (sets) => sets.map(() => true),
  });

describe('a lesson frozen for a run, and the class that would have no lunch break', () => {
  it('with no run, moves the lesson and lays the brick where it stood, so that the class keeps its break at 12:00', async () => {
    const result = await move(lunchWorld());
    expect(result.moved.map((entry) => entry.lessonId)).toEqual(['x']);
    expect(result.placed.map((entry) => entry.startMinutes)).toEqual([660]);
    expect(result.left).toEqual([]);
  });

  it('with the lesson frozen, moves nothing and leaves the brick: the other time would take the class\'s break', async () => {
    const result = await move(lunchWorld(), { frozen: new Set(['x']) });
    expect(result.moved).toEqual([]);
    expect(result.placed).toEqual([]);
    expect(result.left.map((entry) => entry.brick.key)).toEqual(['k']);
  });

  it('is the lunch that closes the other time: at a school with no lunch rule the frozen lesson stays and the brick is laid at 12:00', async () => {
    const result = await move(lunchWorld(null), { frozen: new Set(['x']) });
    expect(result.moved).toEqual([]);
    expect(result.placed.map((entry) => entry.startMinutes)).toEqual([720]);
  });

  it('leaves the lesson unlocked to every rule that reads the flag: the frozen world says the same of the lunch as the world it is made from', () => {
    const world = lunchWorld();
    const frozen = frozenFor(world.data, { frozen: new Set(['x']) });
    const [x] = frozen.lessons;
    expect(x).toMatchObject({ id: 'x', frozen: true, isLocked: false, isGenerated: true });
    const slot = { dayOfWeek: 1, startMinutes: 720, endMinutes: 780 };
    const verdict = (data: SwapData) => new SwapContext(data, { unplaced: [brick.lesson] }).boardRefusal({ lesson: brick.lesson, to: slot });
    expect(verdict(frozen)).toBe('LUNCH');
    expect(verdict(world.data)).toBe('LUNCH');
  });

  it('marks the unit of a frozen lesson as locked, and no other', () => {
    const units = (data: SwapData) => new SwapContext(data).unitOf;
    const world = lunchWorld();
    expect(units(world.data).get('x')!.locked).toBe(false);
    const frozen = units(frozenFor(world.data, { frozen: new Set(['x']) }));
    expect(frozen.get('x')!.locked).toBe(true);
    // The others are locked as they were: by the school's own lock.
    expect(frozen.get('b')!.locked).toBe(true);
  });

  it('copies nothing when there is no run or nothing to freeze', () => {
    const world = lunchWorld();
    expect(frozenFor(world.data, undefined)).toBe(world.data);
    expect(frozenFor(world.data, { frozen: new Set() })).toBe(world.data);
  });
});
