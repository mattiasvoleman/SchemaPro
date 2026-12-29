import { judgeLessons, type JudgeItem, type JudgeWorld } from '../calendar/lesson-judge';
import type { RoomFact } from '../calendar/possible-times';
import { stat } from 'node:fs';
import { createBreather } from '../common/breather';
import type { RoomNeeds } from '../optimization/room-eligibility';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import * as makeRoom from '../swaps/swap-make-room';
import type { SwapUnit } from '../swaps/swap-types';
import type { SwapData, SwapGroup } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import { whatStandsInTheWay } from './fill-blockers';
import { planCards, type FillCard } from './fill-cards';
import { fillByMoving } from './fill-move';
import { planFill, type FillBrick, type FillLeft, type FillWorld } from './fill-plan';
import { planUnits } from './fill-units';

/*
 * FÖRSLAGET SLÄPPER HÄNDELSESLINGAN (common/breather.ts). The API is one process, and a proposal is counting: the judge answers most of its questions from memory, so its awaits
 * never let a waiting request in. What is held here is that a turn of the loop comes between the units of work of every planner, counted and never timed: with a breather whose slice is
 * nothing, every call of it is a turn, and a setImmediate that asks for itself again counts them. A planner that stops calling it fails here, whatever the machine is doing.
 */

const base = makeWorld({ seed: 5, classes: 3, perClass: 0 });
const NEEDS: RoomNeeds = { studentGroupSize: 3, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: null };
const WINDOW = { days: [1, 2], fromMinutes: 480, toMinutes: 660 };
const ROOM = (id: string): RoomFact => ({ id, name: id.toUpperCase(), capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null });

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

const worldWith = (data: Partial<SwapData> = {}, rooms: RoomFact[] = [ROOM('r1'), ROOM('r2'), ROOM('r3')]): FillWorld => ({
  data: { ...base.data, lessons: [], posts: [], ...data },
  rooms,
  wishes: [],
  needsOf: () => NEEDS,
  closedWeeks: null,
  sharedRooms: new Set(),
});

/** How many turns the loop has had, counted by a setImmediate that asks for itself again until `stop`. */
function countTurns(): { read: () => number; stop: () => void } {
  let count = 0;
  let on = true;
  const tick = (): void => {
    count += 1;
    if (on) setImmediate(tick);
  };
  setImmediate(tick);
  const stop = (): void => {
    on = false;
  };
  counting.push(stop);
  return { read: () => count, stop };
}

/** A counter that a failed assertion left running asks for its own turn for ever, and jest never exits. */
const counting: Array<() => void> = [];
afterEach(() => counting.splice(0).forEach((stop) => stop()));

/** A judge that notes the turn it was asked on, and says no to the first `refusals` questions so that there are many. */
function noting(turns: { read: () => number }, refusals: number): { seen: number[]; answer: () => boolean } {
  const seen: number[] = [];
  return {
    seen,
    answer: () => {
      seen.push(turns.read());
      return seen.length > refusals;
    },
  };
}

/** Between any two questions to the judge the loop has had a turn. */
const expectTurnBetween = (seen: readonly number[]): void => {
  expect(seen.length).toBeGreaterThan(3);
  expect(seen.slice(1).every((turn, at) => turn > seen[at]!)).toBe(true);
};

// A pause is a whole turn of the loop (common/breather.ts): two immediates, so the counter above reads two for each.
describe('the breather gives the loop back when it has held it for a slice, and only then', () => {
  it('waits for a turn once the slice has passed, and measures the next from the turn', async () => {
    let clock = 0;
    const turns = countTurns();
    const breathe = createBreather(50, () => clock);
    clock = 49;
    await breathe();
    expect(turns.read()).toBe(0);
    clock = 50;
    await breathe();
    expect(turns.read()).toBe(2);
    clock = 99;
    await breathe();
    expect(turns.read()).toBe(2);
    clock = 100;
    await breathe();
    expect(turns.read()).toBe(4);
    turns.stop();
  });

  it('holds the loop for 50 ms when no slice is given, as every caller does: a quarter of the 200 ms a waiting request may be held', async () => {
    let clock = 0;
    const turns = countTurns();
    const breathe = createBreather(undefined, () => clock);
    const seen: number[] = [];
    for (const at of [49, 50]) {
      clock = at;
      await breathe();
      seen.push(turns.read());
    }
    // Stopped before the assertion: a counter left running after a failed one holds jest open.
    turns.stop();
    expect(seen).toEqual([0, 2]);
  });
});

describe('the turn a breather waits for is a whole one', () => {
  // Asked from a callback of I/O, as after the database's answer: one immediate alone runs before the loop has read the network again, and what waits gets in only after the next slice.
  it('lets what became due during the slice run before it resumes, when the count began in a callback of I/O', async () => {
    const ran = await new Promise<boolean>((resolve) => {
      stat(__filename, () => {
        let due = false;
        setTimeout(() => {
          due = true;
        }, 0);
        // The loop is held for 3 ms, so that the timer is due before the breather is asked.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);
        void createBreather(0)().then(() => resolve(due));
      });
    });
    expect(ran).toBe(true);
  });
});

describe('several requests that count at once', () => {
  it('of those that wait, one resumes in each turn of the loop: a turn holds one request’s slice, however many wait', async () => {
    const turns = countTurns();
    const seen: number[] = [];
    const request = async (): Promise<void> => {
      const breathe = createBreather(0);
      for (let at = 0; at < 4; at += 1) {
        await breathe();
        seen.push(turns.read());
      }
    };
    await Promise.all([request(), request(), request()]);
    turns.stop();
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('says how long it waited for its turns, so that a time budget can leave that out', async () => {
    let clock = 0;
    const breathe = createBreather(50, () => clock);
    clock = 50;
    const waiting = breathe();
    clock = 130;
    await waiting;
    expect(breathe.away!()).toBe(80);
  });
});

describe('every planner of the fill gives the loop back between its units of work', () => {
  const bricks = (): FillBrick[] => ['a', 'b', 'c', 'd', 'e', 'f'].map((key, at) => brickOf(key, `c${(at % 3) + 1}`, `T${at}`));

  it('planFill: between two questions to the judge, in the first round and in the second', async () => {
    const turns = countTurns();
    const judge = noting(turns, 14);
    await planFill(worldWith(), bricks(), WINDOW, { order: 'FEWEST', choice: 'EARLIEST', stepMinutes: 60, judgeTries: 2, judgeTriesMax: 8, budgetMs: 1e9, breathe: createBreather(0), judge: async () => judge.answer() });
    turns.stop();
    expectTurnBetween(judge.seen);
  });

  it('planFill: while it ranks the free starts of one brick, with no judge to ask', async () => {
    const turns = countTurns();
    const plan = await planFill(worldWith(), bricks().slice(0, 1), WINDOW, { order: 'FEWEST', choice: 'KEEP_OPEN', stepMinutes: 60, breathe: createBreather(0) });
    turns.stop();
    // Three starts a day, two days: each costed with a turn of its own, and the brick's own loop besides.
    expect(plan.placed).toHaveLength(1);
    expect(turns.read()).toBeGreaterThan(6);
  });

  it.each(['FEWEST', 'FEWEST_ONCE'] as const)('planFill: between the first counting of one brick and of the next, in the order %s', async (order) => {
    const events: string[] = [];
    const asked = bricks();
    const world = { ...worldWith(), needsOf: (lesson: SwapLesson) => (events.push(lesson.id), NEEDS) };
    await planFill(world, asked, WINDOW, {
      order,
      choice: 'EARLIEST',
      stepMinutes: 60,
      breathe: async () => {
        events.push('pause');
      },
    });
    // The school is built first, and asks of every brick. From there on, where each brick is asked about for the first time: between two such places the loop has had a turn.
    const counting = events.slice(events.indexOf('pause'));
    const first = asked.map((brick) => counting.indexOf(brick.lesson.id)).sort((a, b) => a - b);
    expect(first[0]).toBeGreaterThan(0);
    expect(first.slice(1).every((at, index) => counting.slice(first[index], at).includes('pause'))).toBe(true);
  });

  it('planUnits: between two questions to the judge', async () => {
    const turns = countTurns();
    const judge = noting(turns, 4);
    const groups: SwapGroup[] = [...base.data.groups];
    const rosters = { ...base.data.rosters, membersByGroup: new Map(base.data.rosters.membersByGroup), groupsByStudent: new Map([...base.data.rosters.groupsByStudent].map(([id, set]) => [id, new Set(set)])), gradeOfGroup: new Map(base.data.rosters.gradeOfGroup) };
    ['ga', 'gb', 'gc'].forEach((name, index) => {
      groups.push({ id: name, name, kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 });
      const pupils = base.classIds.map((classId) => `p-${classId}-${index + 1}`);
      rosters.membersByGroup.set(name, new Set(pupils));
      for (const pupil of pupils) rosters.groupsByStudent.get(pupil)!.add(name);
      rosters.gradeOfGroup.set(name, 7);
    });
    const members = ['ga', 'gb', 'gc'].map((groupId, at) => brickOf(`u${at}`, groupId, `T${at}`));
    await planUnits(worldWith({ groups, rosters }), members, WINDOW, { stepMinutes: 60, breathe: createBreather(0), judge: async () => judge.answer() });
    turns.stop();
    expectTurnBetween(judge.seen);
  });

  it('planCards: between two questions to the judge', async () => {
    const turns = countTurns();
    const judge = noting(turns, 4);
    const cards: FillCard[] = [1, 2].map((session) => ({ blockId: `x${session}`, bricks: [brickOf(`x1.${session}`, 'c1', 't1'), brickOf(`x2.${session}`, 'c2', 't2')] }));
    await planCards(worldWith(), cards, WINDOW, { stepMinutes: 60, breathe: createBreather(0), judge: async () => judge.answer() });
    turns.stop();
    expectTurnBetween(judge.seen);
  });

  it('fillByMoving: between two questions to the judge, and so between the targets of Gör plats', async () => {
    const turns = countTurns();
    const seen: number[] = [];
    // Class c1 has a lesson in each start of Monday and Tuesday is closed to the brick's teacher: the only ways are over a lesson of the class, and the judge says no to every one.
    const lessons = [480, 540, 600].map((start, at) => lessonOf(`l${at}`, 'c1', 1, start));
    const closed: SwapData['constraints'][number] = { resourceType: 'TEACHER', userId: 'Z', roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 2, startMinutes: 0, endMinutes: 1440 };
    const brick = brickOf('b', 'c1', 'Z');
    await fillByMoving({ ...worldWith({ lessons, constraints: [closed] }, []), needsOf: () => null }, WINDOW, [], [{ brick, reason: 'NO_FREE_START', freeStarts: 0 }], {
      maxMoved: 5,
      deadline: Number.POSITIVE_INFINITY,
      stepMinutes: 60,
      breathe: createBreather(0),
      judge: async (sets) => {
        seen.push(turns.read());
        return sets.map(() => false);
      },
    });
    turns.stop();
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.slice(1).every((turn, at) => turn > seen[at]!)).toBe(true);
  });

  it('fillByMoving: a pause before it begins, one at every brick that is left, and one more when it has built the school to move for one', async () => {
    let pauses = 0;
    // A brick the time ran out on is not moved for; one with no free start is.
    const left: FillLeft[] = [
      { brick: brickOf('a', 'c1', 'Z'), reason: 'TIME', freeStarts: 0 },
      { brick: brickOf('b', 'c1', 'Z'), reason: 'NO_FREE_START', freeStarts: 0 },
      { brick: brickOf('c', 'c1', 'Z'), reason: 'TIME', freeStarts: 0 },
    ];
    // No days, so that no time is asked about and nothing is searched: the pauses left are the ones named.
    await fillByMoving(worldWith(), { ...WINDOW, days: [] }, [], left, {
      maxMoved: 5,
      deadline: Number.POSITIVE_INFINITY,
      stepMinutes: 60,
      judge: async (sets) => sets.map(() => false),
      breathe: async () => {
        pauses += 1;
      },
    });
    expect(pauses).toBe(1 + left.length + 1);
  });

  it('whatStandsInTheWay: a turn for every brick and every day', async () => {
    const turns = countTurns();
    const lessons = [480, 540, 600].map((start, at) => lessonOf(`l${at}`, 'c1', 1, start));
    const asked = [brickOf('a', 'c1', 'T1'), brickOf('b', 'c1', 'T2'), brickOf('c', 'c1', 'T3')];
    await whatStandsInTheWay(worldWith({ lessons }), WINDOW, asked, new Set(), { stepMinutes: 60, breathe: createBreather(0) });
    turns.stop();
    expect(turns.read()).toBeGreaterThanOrEqual(asked.length * WINDOW.days.length);
  });

  /*
   * A day of a proposal is many starts, and every one is counted: on a big week a turn a day is 150 ms of one day. Five-minute starts over two days of three hours are 25 starts a day, so a
   * planner that only gives the loop back a day at a time has a handful of turns where these have fifty.
   */
  const STARTS = 2 * 25;
  const shut = (teacherId: string): SwapData['constraints'] => [1, 2].map((dayOfWeek) => ({ resourceType: 'TEACHER' as const, userId: teacherId, roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek, startMinutes: 0, endMinutes: 1440 }));

  it.each([
    ['planCards', (turns: { read: () => number }) => planCards(worldWith({ constraints: shut('t1') }), [{ blockId: 'x', bricks: [brickOf('x1', 'c1', 't1'), brickOf('x2', 'c2', 't2')] }], WINDOW, { stepMinutes: 5, breathe: createBreather(0) }).then(() => turns.read())],
    [
      'planUnits',
      async (turns: { read: () => number }) => {
        const groups: SwapGroup[] = [...base.data.groups];
        const rosters = { ...base.data.rosters, membersByGroup: new Map(base.data.rosters.membersByGroup), groupsByStudent: new Map([...base.data.rosters.groupsByStudent].map(([id, set]) => [id, new Set(set)])), gradeOfGroup: new Map(base.data.rosters.gradeOfGroup) };
        ['ga', 'gb'].forEach((name, index) => {
          groups.push({ id: name, name, kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 });
          const pupils = base.classIds.map((classId) => `p-${classId}-${index + 1}`);
          rosters.membersByGroup.set(name, new Set(pupils));
          for (const pupil of pupils) rosters.groupsByStudent.get(pupil)!.add(name);
          rosters.gradeOfGroup.set(name, 7);
        });
        await planUnits(worldWith({ groups, rosters, constraints: shut('t1') }), [brickOf('u1', 'ga', 't1'), brickOf('u2', 'gb', 't2')], WINDOW, { stepMinutes: 5, breathe: createBreather(0) });
        return turns.read();
      },
    ],
    ['whatStandsInTheWay', (turns: { read: () => number }) => whatStandsInTheWay(worldWith({ constraints: shut('T1') }), WINDOW, [brickOf('a', 'c1', 'T1')], new Set(), { stepMinutes: 5, breathe: createBreather(0) }).then(() => turns.read())],
    ['fillByMoving', (turns: { read: () => number }) => fillByMoving(worldWith({ constraints: shut('Z') }, []), WINDOW, [], [{ brick: brickOf('b', 'c1', 'Z'), reason: 'NO_FREE_START', freeStarts: 0 }], { maxMoved: 5, deadline: Number.POSITIVE_INFINITY, stepMinutes: 5, breathe: createBreather(0), judge: async (sets) => sets.map(() => false) }).then(() => turns.read())],
  ])('%s: a turn at every start it counts, not only every day', async (_name, run) => {
    const turns = countTurns();
    const seen = await run(turns);
    turns.stop();
    expect(seen).toBeGreaterThanOrEqual(STARTS);
  });

  it('searchMakeRoom: a turn while it builds the sets of moves, one for each time it asks about, and one for each set it costs', async () => {
    // A class with a lesson at every start of Monday: a lesson of Tuesday that wants Monday 08:00 displaces one, which has many places to go.
    const lessons = [480, 540, 600, 660].map((start, at) => lessonOf(`l${at}`, 'c1', 1, start));
    const picked = lessonOf('p', 'c1', 2, 480);
    const units = new Map<string, SwapUnit>([...lessons, picked].map((l) => [l.id, { id: l.id, members: [l], links: [], slot: { dayOfWeek: l.dayOfWeek, startMinutes: l.startMinutes, endMinutes: l.endMinutes }, locked: false }]));
    let pauses = 0;
    const atSet: number[] = [];
    const atTime: number[] = [];
    const input: makeRoom.MakeRoomInput = {
      picked: units.get('p')!,
      placed: true,
      target: { dayOfWeek: 1, startMinutes: 480 },
      unitOf: units,
      starts: [480, 540, 600, 660, 720],
      days: [1, 2, 3],
      world: {
        inTheWay: (moving, to) => {
          atTime.push(pauses);
          return { lessons: [...lessons, picked].filter((o) => !moving.members.some((m) => m.id === o.id) && o.dayOfWeek === to.dayOfWeek && o.startMinutes < to.endMinutes && to.startMinutes < o.endMinutes), closed: false };
        },
        landingsClash: (a, b) => a.to.dayOfWeek === b.to.dayOfWeek && a.to.startMinutes < b.to.endMinutes && b.to.startMinutes < a.to.endMinutes,
      },
      soft: (moves) => {
        atSet.push(pauses);
        return { costs: [], score: moves.length };
      },
      judge: async (sets) => sets.map(() => true),
      limit: 5,
      budgetMs: 1e9,
      depth: 2,
      maxUnits: 3,
      breathe: async () => {
        pauses += 1;
      },
    };
    await makeRoom.searchMakeRoom(input);
    expect(atSet.length).toBeGreaterThan(5);
    // Before the first set is costed the sets have been built, and building them pauses as it goes: between any two times asked about, after the first (the target itself).
    expect(atTime.length).toBeGreaterThan(20);
    expect(atTime.slice(2).every((pause, at) => pause > atTime[at + 1]!)).toBe(true);
    expect(atSet[0]).toBeGreaterThan(5);
    expect(atSet.slice(1).every((pause, at) => pause > atSet[at]!)).toBe(true);
  });

  it('searchMakeRoom: a pause where it lays the picked unit even when nothing has to move, and one before the set is costed', async () => {
    const picked = lessonOf('p', 'c1', 2, 480);
    const unit: SwapUnit = { id: 'p', members: [picked], links: [], slot: { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 }, locked: false };
    const events: string[] = [];
    await makeRoom.searchMakeRoom({
      picked: unit,
      placed: true,
      target: { dayOfWeek: 1, startMinutes: 480 },
      unitOf: new Map([['p', unit]]),
      starts: [480],
      days: [1],
      world: { inTheWay: () => (events.push('asked'), { lessons: [], closed: false }), landingsClash: () => false },
      soft: (moves) => (events.push('costed'), { costs: [], score: moves.length }),
      judge: async (sets) => sets.map(() => true),
      limit: 1,
      budgetMs: 1e9,
      depth: 1,
      maxUnits: 1,
      breathe: async () => {
        events.push('pause');
      },
    });
    expect(events.slice(events.indexOf('asked') + 1, events.indexOf('costed'))).toEqual(['pause', 'pause']);
  });

  it('fillByMoving: the search of Gör plats runs on the proposal’s breather, not one of its own', async () => {
    const search = jest.spyOn(makeRoom, 'searchMakeRoom');
    const lessons = [480, 540, 600].map((start, at) => lessonOf(`l${at}`, 'c1', 1, start));
    const closed: SwapData['constraints'][number] = { resourceType: 'TEACHER', userId: 'Z', roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 2, startMinutes: 0, endMinutes: 1440 };
    const breathe = createBreather(0);
    await fillByMoving({ ...worldWith({ lessons, constraints: [closed] }, []), needsOf: () => null }, WINDOW, [], [{ brick: brickOf('b', 'c1', 'Z'), reason: 'NO_FREE_START', freeStarts: 0 }], {
      maxMoved: 5,
      deadline: Number.POSITIVE_INFINITY,
      stepMinutes: 60,
      breathe,
      judge: async (sets) => sets.map(() => false),
    });
    expect(search.mock.calls.length).toBeGreaterThan(0);
    expect(search.mock.calls.every(([input]) => input.breathe === breathe)).toBe(true);
    search.mockRestore();
  });

  it('judgeLessons: a pause before every item at each of the three rules it asks one item at a time, the clash, the lunch and the board’s', async () => {
    let pauses = 0;
    const lesson = { id: 'l', studentGroupId: 'c1', subjectId: 's1' };
    const placement = { dayOfWeek: 1, startMinutes: 480, endMinutes: 540, teacherId: 't1', coTeacherId: null, roomId: null, extraGroupIds: [], studentIds: [], recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null };
    // Items that stand nowhere yet have moved, so the lunch rule and the board's rules are asked of each; a school of a database with nothing in it.
    const items: JudgeItem[] = [1, 2, 3, 4].map(() => ({ lesson, candidate: placement }));
    const nothing = new Proxy(
      {},
      {
        get: (_target, model: string) =>
          model.startsWith('$')
            ? async () => []
            : new Proxy({}, { get: (_model, method: string) => async () => (method === 'findMany' || method === 'groupBy' ? [] : null) }),
      },
    );
    const world = { academicYearId: 'y', schoolId: 's', basis: { kind: 'CURRENT' }, gradeNumbering: 'NIOARIG' } as unknown as JudgeWorld;
    await judgeLessons(nothing as never, { findConflicts: async () => [] } as never, world, items, {
      breathe: async () => {
        pauses += 1;
      },
    });
    expect(pauses).toBe(3 * items.length);
  });

  it('judgeLessons: a turn for every item it is asked about, when the caller says so', async () => {
    const turns = countTurns();
    const asked: number[] = [];
    const masters = {
      findConflicts: async () => {
        asked.push(turns.read());
        return [];
      },
    };
    const lesson = { id: 'l', studentGroupId: 'c1', subjectId: 's1' };
    const placement = { dayOfWeek: 1, startMinutes: 480, endMinutes: 540, teacherId: 't1', coTeacherId: null, roomId: null, extraGroupIds: [], studentIds: [], recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null };
    // Items that stand where they are asked and become no lock: the clash rule alone is asked, so nothing is read.
    const items: JudgeItem[] = [1, 2, 3, 4].map(() => ({ lesson, candidate: placement, stands: placement }));
    const world = { academicYearId: 'y', schoolId: 's', basis: null, gradeNumbering: 'NIOARIG' } as unknown as JudgeWorld;
    await judgeLessons({} as never, masters as never, world, items, { breathe: createBreather(0) });
    turns.stop();
    expect(asked).toHaveLength(4);
    expect(asked.slice(1).every((turn, at) => turn > asked[at]!)).toBe(true);
  });
});
