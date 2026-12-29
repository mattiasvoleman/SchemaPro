import { makeWorld } from '../swaps/__fixtures__/swap-world';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import { FILL_BLOCKED_TIMES, rulesThatShut, whatStandsInTheWay } from './fill-blockers';
import type { FillBrick, FillWorld } from './fill-plan';

/*
 * "VAD SOM STÅR I VÄGEN" (E15): the times said for a left brick, against small schools laid by hand. What stands in the way is Gör plats's own `inTheWay` (held against the
 * judge in its own specs); what is held here is which times are said, in which order, and what each lesson is said to hold.
 */

const base = makeWorld({ seed: 5, classes: 4, perClass: 0 });
// Monday and Tuesday, 08:00 to 10:00: two starts of an hour each day.
const WINDOW = { days: [1, 2], fromMinutes: 480, toMinutes: 600 };

const lessonOf = (id: string, classId: string, day: number, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: `s-${id}`,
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
const closed = (teacher: string, day: number): SwapData['constraints'][number] => ({
  resourceType: 'TEACHER',
  userId: teacher,
  roomId: null,
  studentGroupId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  dayOfWeek: day,
  startMinutes: 0,
  endMinutes: 1440,
});
const said = async (world: FillWorld, brick: FillBrick, proposed: string[] = []) => (await whatStandsInTheWay(world, WINDOW, [brick], new Set(proposed), { stepMinutes: 60 })).get(brick.key)!;
const told = (times: Awaited<ReturnType<typeof said>>) => times.map((time) => [time.dayOfWeek, time.startMinutes, time.by.map((blocker) => [blocker.lessonId, blocker.what, blocker.locked])]);

describe('what stands in the way of a brick that was left (E15)', () => {
  it('begins on no brick once its time is spent: the bricks it did not reach have no row, and the ones before have theirs', async () => {
    const world = worldWith([lessonOf('A', 'c1', 1, 480)], { constraints: [] });
    let clock = 0;
    // The clock moves one tick each time it is read: the first brick is begun on, the second is not. A breather that waits for nobody: the real one counts what it waited in real
    // milliseconds, and those taken from the made-up clock put the deadline off when the machine is busy.
    const out = await whatStandsInTheWay(world, WINDOW, [brickOf('k1', 'c1', 'T'), brickOf('k2', 'c1', 'U')], new Set(), { stepMinutes: 60, deadline: 1, now: () => clock++, breathe: async () => {} });
    expect([...out.keys()]).toEqual(['k1']);
    expect(told(out.get('k1')!)).toEqual([[1, 480, [['A', 'CLASS', false]]]]);
  });

  it('spends its time on its own counting, not on what it waited for other requests', async () => {
    const world = worldWith([lessonOf('A', 'c1', 1, 480)], { constraints: [] });
    let clock = 0;
    let away = 0;
    // Every pause is a hundred ticks of other requests' work: the budget of fifty is not touched by them.
    const breathe = Object.assign(
      async () => {
        clock += 100;
        away += 100;
      },
      { away: () => away },
    );
    const out = await whatStandsInTheWay(world, WINDOW, [brickOf('k1', 'c1', 'T'), brickOf('k2', 'c1', 'U')], new Set(), { stepMinutes: 60, deadline: 50, now: () => clock, breathe });
    expect([...out.keys()]).toEqual(['k1', 'k2']);
  });

  it('waits for other requests ten seconds at most, so that the proposal’s transaction still ends', async () => {
    const world = worldWith([lessonOf('A', 'c1', 1, 480)], { constraints: [] });
    let clock = 0;
    let away = 0;
    const breathe = Object.assign(
      async () => {
        clock += 4_000;
        away += 4_000;
      },
      { away: () => away },
    );
    const out = await whatStandsInTheWay(world, WINDOW, [brickOf('k1', 'c1', 'T'), brickOf('k2', 'c1', 'U'), brickOf('k3', 'c1', 'V')], new Set(), { stepMinutes: 60, deadline: 50, now: () => clock, breathe });
    // Every pause is four seconds of others' work. Before the first brick 8 s have been waited, all left out; while it is told of far more, of which 10 s are: the time is up at the second.
    expect([...out.keys()]).toEqual(['k1']);
  });

  it('leaves out its own waiting and not what the breather had waited before the sentences began', async () => {
    const world = worldWith([lessonOf('A', 'c1', 1, 480)], { constraints: [] });
    const breathe = Object.assign(async () => {}, { away: () => 1_000 });
    const out = await whatStandsInTheWay(world, WINDOW, [brickOf('k1', 'c1', 'T')], new Set(), { stepMinutes: 60, deadline: 50, now: () => 100, breathe });
    expect(out.size).toBe(0);
  });

  it('says the lesson that holds a time and what it holds: the teacher first, then the room, else the class', async () => {
    const room = { id: 'r1', name: 'Sal 1', capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null };
    const needs = { studentGroupSize: 3, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: null };
    // Monday 08:00 the brick's teacher teaches another class; Monday 09:00 another class holds the only room; Tuesday 08:00 the brick's class has a lesson.
    const world = { ...worldWith([lessonOf('A', 'c2', 1, 480, { teacherId: 'T', roomId: 'r9' }), lessonOf('B', 'c3', 1, 540, { roomId: 'r1' }), lessonOf('C', 'c1', 2, 480)], { constraints: [] }), rooms: [room], needsOf: () => needs };
    const all = (await whatStandsInTheWay(world, WINDOW, [brickOf('k1', 'c1', 'T')], new Set(), { stepMinutes: 60 })).get('k1')!;
    expect(all).toHaveLength(FILL_BLOCKED_TIMES);
    const each = await Promise.all([1, 2].flatMap((day) => [480, 540].map((start) => ({ day, start }))).map(async ({ day, start }) => {
      // Each time on its own, by shutting the teacher out of the others.
      const only = { ...world, data: { ...world.data, lessons: world.data.lessons.filter((lesson) => lesson.dayOfWeek === day && lesson.startMinutes === start) } };
      return told(await said(only, brickOf('k1', 'c1', 'T')));
    }));
    expect(each).toEqual([[[1, 480, [['A', 'TEACHER', false]]]], [[1, 540, [['B', 'ROOM', false]]]], [[2, 480, [['C', 'CLASS', false]]]], []]);
  });

  it('counts a co-teacher on either side as the teacher', async () => {
    const lessons = [lessonOf('A', 'c2', 1, 480, { teacherId: 'x', coTeacherId: 'T' }), lessonOf('B', 'c3', 1, 540, { teacherId: 'Y' })];
    const world = worldWith(lessons, { constraints: [closed('T', 2), closed('Y', 2)] });
    expect(told(await said(world, brickOf('k1', 'c1', 'T', { coTeacherId: 'Y' })))).toEqual([
      [1, 480, [['A', 'TEACHER', false]]],
      [1, 540, [['B', 'TEACHER', false]]],
    ]);
  });

  it('says the times with the fewest lessons in the way first, then those with the fewest locked, and no more than two', async () => {
    const lessons = [
      // Monday 08:00: two lessons (the class's and the teacher's). Monday 09:00: one locked. Tuesday 08:00: one not locked. Tuesday 09:00: one not locked.
      lessonOf('A', 'c1', 1, 480),
      lessonOf('A2', 'c2', 1, 480, { teacherId: 'T' }),
      lessonOf('L', 'c1', 1, 540, { isLocked: true }),
      lessonOf('U', 'c1', 2, 480),
      lessonOf('V', 'c1', 2, 540),
    ];
    const times = await said(worldWith(lessons), brickOf('k1', 'c1', 'T'));
    expect(times).toHaveLength(2);
    expect(times.map((time) => time.by.map((blocker) => blocker.lessonId))).toEqual([['U'], ['V']]);
    // With one unlocked time only, the locked one is said before the one with two lessons.
    expect((await said(worldWith(lessons.filter((lesson) => lesson.id !== 'V'), { constraints: [] }), brickOf('k1', 'c1', 'T'))).map((time) => time.by.map((blocker) => [blocker.lessonId, blocker.locked]))).toEqual([[['U', false]], [['L', true]]]);
  });

  it('lists no time a rule shuts and none that nobody holds', async () => {
    const world = worldWith([lessonOf('A', 'c1', 1, 480)], { constraints: [closed('T', 2)] });
    // Monday 09:00 is free and Tuesday is shut: Monday 08:00 alone is held.
    expect(told(await said(world, brickOf('k1', 'c1', 'T')))).toEqual([[1, 480, [['A', 'CLASS', false]]]]);
    expect(await said(worldWith([], { constraints: [closed('T', 1), closed('T', 2)] }), brickOf('k1', 'c1', 'T'))).toEqual([]);
  });

  it('gives a brick of the proposal no lesson id, and keeps its subject and class', async () => {
    const world = worldWith([lessonOf('fill:other', 'c1', 1, 480, { isLocked: true })], { constraints: [closed('T', 2)] });
    expect((await said(world, brickOf('k1', 'c1', 'T'), ['fill:other']))[0]!.by).toEqual([{ lessonId: null, subjectId: 's-fill:other', studentGroupId: 'c1', what: 'CLASS', locked: true }]);
  });

  it('answers each brick beside the same lessons, none of the bricks standing, and nothing for no bricks', async () => {
    const world = worldWith([lessonOf('A', 'c1', 1, 480)], { constraints: [] });
    const two = await whatStandsInTheWay(world, WINDOW, [brickOf('k1', 'c1', 'T'), brickOf('k2', 'c1', 'U')], new Set(), { stepMinutes: 60 });
    expect([...two.keys()]).toEqual(['k1', 'k2']);
    expect(told(two.get('k2')!)).toEqual([[1, 480, [['A', 'CLASS', false]]]]);
    expect((await whatStandsInTheWay(world, WINDOW, [], new Set(), { stepMinutes: 60 })).size).toBe(0);
  });
});

describe('which rule shut the times that were free (L2a)', () => {
  const at = (clock: string): Date => new Date(`1970-01-01T${clock}:00.000Z`);
  // A rast of year 7 over both starts of the window: 08:00-09:00 and 09:00-10:00 each touch 08:55-09:05.
  const rasts = [{ name: 'Förmiddagsrast', minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: null, startTime: at('08:55'), endTime: at('09:05') }];
  const rules = async (world: FillWorld, brick: FillBrick) => (await rulesThatShut(world, WINDOW, [brick], { stepMinutes: 60 })).get(brick.key);

  it('names the rast where the teacher and the class are free and the rast is what shuts every start', async () => {
    await expect(rules(worldWith([], { rasts }), brickOf('k', 'c1', 'T'))).resolves.toEqual(['RAST']);
  });

  it('names the day’s maximum, and both with the one that shuts the most times first', async () => {
    const full = [lessonOf('A', 'c1', 1, 480)];
    // Monday holds its one lesson: the maximum shuts Monday 09:00, the only start free of the lesson; Tuesday is free.
    await expect(rules(worldWith(full, { maxLessonsPerDay: 1 }), brickOf('k', 'c1', 'T'))).resolves.toEqual(['DAY_CAP']);
    // With the rast as well, Tuesday's two starts lie on it and Monday 09:00 does too: the rast is asked first of each, so it is the one rule said.
    await expect(rules(worldWith(full, { maxLessonsPerDay: 1, rasts }), brickOf('k', 'c1', 'T'))).resolves.toEqual(['RAST']);
  });

  it('says nothing of a brick no rule shuts, and of one that only lessons and closures shut', async () => {
    await expect(rules(worldWith([]), brickOf('k', 'c1', 'T'))).resolves.toBeUndefined();
    await expect(rules(worldWith([], { constraints: [closed('T', 1), closed('T', 2)] }), brickOf('k', 'c1', 'T'))).resolves.toBeUndefined();
  });
});
