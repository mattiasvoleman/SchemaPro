import { makeWorld } from '../swaps/__fixtures__/swap-world';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import { planFill, type FillBrick, type FillOptions, type FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR OCH KLASSENS LUNCHRAST (class-lunch.ts).
 *
 * The fill lays a brick of a nivågrupp where the judge's own rules leave it, and the nivågrupp has no meal of its own: it took the one break two classes had to eat in, and Ta
 * in locked the lesson, so the next Generera was refused (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK, 138 of 140 fills on the corpus). The fill now holds a brick to what the engine
 * holds the locked lessons to: no class that eats is left without a break of the school's length inside the lunch window by a lesson it lays, and a lesson it has laid is
 * a lock for the next brick. A class that has no break before the fill is not the fill's doing, and its bricks are not held off it.
 */

const base = makeWorld({ seed: 5, classes: 0, perClass: 0 });
const WINDOW = { days: [1], fromMinutes: 480, toMinutes: 960 };

const lesson = (id: string, group: string, start: number, end: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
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
  endMinutes: end,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: true,
  isGenerated: false,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

const brick = (key: string, group: string, minutes = 60): FillBrick => ({
  key,
  lesson: lesson(`fill:${key}`, group, 480, 480 + minutes, { teacherId: `t-${key}`, isLocked: false }),
});

/** 7A and 7B eat 30 minutes in 11:00-12:30; N is a nivågrupp of a pupil of each. Locked lessons of the classes are given. */
function world(locks: SwapLesson[]): FillWorld {
  const group = (id: string, kind: 'CLASS' | 'TEACHING_GROUP') => ({ id, name: id, kind, halfOfId: null, replacesSubjectId: null, gradeLevel: 7 });
  const data: SwapData = {
    ...base.data,
    lessons: locks,
    posts: [],
    blocks: [],
    frames: [{ min: 7, max: 9, day: null, start: 480, end: 960 }],
    sittings: [],
    constraints: [],
    holds: [],
    groups: [group('7A', 'CLASS'), group('7B', 'CLASS'), group('N', 'TEACHING_GROUP')],
    rosters: {
      membersByGroup: new Map([
        ['7A', new Set(['p1'])],
        ['7B', new Set(['p2'])],
        ['N', new Set(['p1', 'p2'])],
      ]),
      groupsByStudent: new Map([
        ['p1', new Set(['7A', 'N'])],
        ['p2', new Set(['7B', 'N'])],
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
        ['N', null],
      ]),
      halfPairs: [],
      unplacedShare: new Map(),
    },
    lunch: { start: 660, end: 750, minutes: 30 },
  };
  return { data, rooms: [], wishes: [], needsOf: () => null, closedWeeks: null, sharedRooms: new Set() };
}

const options = (over: Partial<FillOptions> = {}): FillOptions => ({ order: 'FEWEST', choice: 'EARLIEST', stepMinutes: 60, ...over });
const classLocks = (): SwapLesson[] => [lesson('a', '7A', 660, 720), lesson('b', '7B', 660, 720)];
const takesTheBreak = (start: number, length = 60): boolean => start < 750 && start + length > 720;

describe('the fill and the class that would have no lunch break', () => {
  it('lays the nivågrupp brick where both classes keep their break, though the earliest free start the judge\'s own rules leave is the one that takes it', async () => {
    // Every hour of Monday but 12:00 is shut to the nivågrupp's teacher, so on a world with no break rule the one start is 12:00, on top of both classes' only break.
    const shut = [480, 540, 600, 660, 780, 840, 900].map((start) => ({ resourceType: 'TEACHER', userId: 't-n', roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: start, endMinutes: start + 60 }));
    const open = world(classLocks());
    open.data.constraints = shut;
    const brickN: FillBrick = { key: 'n', lesson: lesson('fill:n', 'N', 480, 540, { teacherId: 't-n', isLocked: false }) };
    const plan = await planFill(open, [brickN], WINDOW, options({ stepMinutes: 60 }));
    expect(plan.placed).toEqual([]);
    expect(plan.left.map((entry) => entry.reason)).toEqual(['NO_FREE_START']);

    // With the other hours open the brick is laid, and not on the break.
    const free = world(classLocks());
    const laid = await planFill(free, [brickN], WINDOW, options({ stepMinutes: 60, choice: 'EARLIEST' }));
    expect(laid.placed).toHaveLength(1);
    expect(takesTheBreak(laid.placed[0]!.startMinutes)).toBe(false);
  });

  it('takes the lessons it has laid for locks: two bricks of a nivågrupp do not take, between them, the break either would have left', async () => {
    // 7A has a lock 11:00-11:30; the break is 11:30-12:00 or 12:00-12:30. Two bricks of N of 30 minutes, the only free starts of which are 11:30 and 12:00: each leaves the
    // other a start alone, and both together none. The second is left, and the class keeps its break.
    const locks = [lesson('o', '7A', 660, 690)];
    const shut = Array.from({ length: 16 }, (_, index) => 480 + 30 * index)
      .filter((start) => start !== 690 && start !== 720)
      .map((start) => ({ resourceType: 'TEACHER', userId: 't-n', roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: start, endMinutes: start + 30 }));
    const w = world(locks);
    w.data.constraints = shut;
    const bricks: FillBrick[] = [0, 1].map((index) => ({ key: `n${index}`, lesson: lesson(`fill:n${index}`, 'N', 480, 510, { teacherId: 't-n', isLocked: false, studentIds: [] }) }));
    // Two bricks of one teacher cannot stand at one time, so each takes one of 11:30 and 12:00; the second would leave 7A with no start.
    const plan = await planFill(w, bricks, { days: [1], fromMinutes: 480, toMinutes: 960 }, options({ stepMinutes: 30 }));
    const laidAt = plan.placed.map((entry) => entry.startMinutes);
    expect(laidAt).toEqual([690]);
    expect(plan.left.map((entry) => entry.reason)).toEqual(['NO_FREE_START']);
  });

  it('does not hold a brick off a class that has no break already: the fill is not what took it', async () => {
    // 7A has locks 11:00-12:00 and 12:00-13:00: no break, before the fill. A brick of 7A's own at 10:00 is laid as it would be on a world with no break rule.
    const locks = [lesson('a', '7A', 660, 720), lesson('a2', '7A', 720, 780)];
    const plan = await planFill(world(locks), [brick('k', '7A')], WINDOW, options({ stepMinutes: 60 }));
    expect(plan.placed.map((entry) => entry.startMinutes)).toEqual([480]);
  });

  it('asks nothing of a school with no lunch rule', async () => {
    const none = world(classLocks());
    none.data.lunch = null;
    const shut = [480, 540, 600, 660, 780, 840, 900].map((start) => ({ resourceType: 'TEACHER', userId: 't-n', roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: start, endMinutes: start + 60 }));
    none.data.constraints = shut;
    const brickN: FillBrick = { key: 'n', lesson: lesson('fill:n', 'N', 480, 540, { teacherId: 't-n', isLocked: false }) };
    const plan = await planFill(none, [brickN], WINDOW, options({ stepMinutes: 60 }));
    expect(plan.placed.map((entry) => entry.startMinutes)).toEqual([720]);
  });
});
