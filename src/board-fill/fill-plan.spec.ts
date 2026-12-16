import type { RoomNeeds } from '../optimization/room-eligibility';
import type { RoomFact } from '../calendar/possible-times';
import { makeWorld } from '../swaps/__fixtures__/swap-world';
import { SwapContext } from '../swaps/swap-context';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import { addLessonPoints, planFill, pointsOf, windowOfFrames, type FillBrick, type FillCandidate, type FillOptions, type FillOrder, type FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR, the pure planner (E7a): held against what a brute force knows (nothing but "does anything overlap"), on the swap tests' hourly school
 * and on small worlds laid by hand so that the order of the bricks is what decides.
 */

const base = makeWorld({ seed: 5, classes: 3, perClass: 0 });
const NEEDS: RoomNeeds = { studentGroupSize: 3, minGradeLevel: 7, maxGradeLevel: 7, requiredRoomTypeId: null };
const WINDOW = { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 840 };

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

/** A brick: a lesson of this class and teacher that stands nowhere. */
const brickOf = (key: string, classId: string, teacherId: string, minutes = 60, over: Partial<SwapLesson> = {}): FillBrick => ({
  key,
  lesson: lessonOf(`fill:${key}`, classId, 1, 0, { teacherId, endMinutes: minutes, isGenerated: false, ...over }),
});

const closed = (resource: 'STUDENT_GROUP' | 'TEACHER', id: string, day: number, start: number, end: number): SwapData['constraints'][number] => ({
  resourceType: resource,
  userId: resource === 'TEACHER' ? id : null,
  roomId: null,
  studentGroupId: resource === 'STUDENT_GROUP' ? id : null,
  minGradeLevel: null,
  maxGradeLevel: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: end,
});

function worldWith(data: Partial<SwapData>, rooms: RoomFact[] = [], needs: RoomNeeds | null = NEEDS): FillWorld {
  return { data: { ...base.data, lessons: [], posts: [], ...data }, rooms, wishes: [], needsOf: () => needs, closedWeeks: null, sharedRooms: new Set() };
}

const options = (over: Partial<FillOptions> = {}): FillOptions => ({ order: 'FEWEST', choice: 'EARLIEST', stepMinutes: 60, ...over });

describe('the order is what decides: the brick with the fewest free starts goes first', () => {
  // Teacher Z teaches two bricks of an hour, on Monday between 08:00 and 11:00. Class c1 is open only 09:00–10:00, so its brick has one start. Class c2 is
  // closed before 09:00, so its brick has 09:00 and 10:00; by the keys it comes first, and on its earliest start it takes the only start the other has.
  const trap = (): FillWorld =>
    worldWith({
      constraints: [
        closed('STUDENT_GROUP', 'c1', 1, 480, 540),
        closed('STUDENT_GROUP', 'c1', 1, 600, 660),
        closed('STUDENT_GROUP', 'c2', 1, 480, 540),
      ],
    });
  const bricks = [brickOf('a', 'c2', 'Z'), brickOf('b', 'c1', 'Z')];
  const window = { days: [1], fromMinutes: 480, toMinutes: 660 };

  it('loses the brick with one start when the bricks are taken in the tray\'s order', async () => {
    const plan = await planFill(trap(), bricks, window, options({ order: 'LONGEST' }));
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['a']);
    expect(plan.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([['b', 'NO_FREE_START']]);
  });

  it.each(['FEWEST_ONCE', 'FEWEST_EXACT', 'FEWEST'] as FillOrder[])('lays both when the order is %s', async (order) => {
    const plan = await planFill(trap(), bricks, window, options({ order }));
    expect(plan.left).toEqual([]);
    expect(plan.placed.map((entry) => [entry.brick.key, entry.startMinutes])).toEqual([
      ['b', 540],
      ['a', 600],
    ]);
  });
});

describe('the incremental order counts again the bricks a laid lesson touched', () => {
  // a (teacher Z) has one start, 08:00. b (also Z) has three, c (another teacher) has two. The count stands in the order a, c, b until a is laid: it takes Z's 08:00 from b,
  // which has two left and is before c by its key. Left uncounted, b still has three and c goes before it.
  const world = (): FillWorld =>
    worldWith({
      constraints: [closed('STUDENT_GROUP', 'c1', 1, 540, 840), closed('STUDENT_GROUP', 'c2', 1, 660, 840), closed('STUDENT_GROUP', 'c3', 1, 600, 840)],
    });
  const bricks = [brickOf('a', 'c1', 'Z'), brickOf('b', 'c2', 'Z'), brickOf('c', 'c3', 'T3')];
  const window = { days: [1], fromMinutes: 480, toMinutes: 840 };

  it('lays b before c once a has taken the teacher\'s first hour from it', async () => {
    const plan = await planFill(world(), bricks, window, options({ order: 'FEWEST', stepMinutes: 60 }));
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['a', 'b', 'c']);
  });

  it('counts again a brick of a group that shares a pupil with the class laid in, with no teacher in common', async () => {
    // The teaching group g holds a pupil of c1: a lesson of c1 at 08:00 takes 08:00 from g though no teacher is the same.
    const shared = worldWith({
      groups: [...base.data.groups, { id: 'g', name: 'G', kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null, gradeLevel: null }],
      rosters: {
        ...base.data.rosters,
        membersByGroup: new Map([...base.data.rosters.membersByGroup, ['g', new Set(['p-c1-1'])]]),
        groupsByStudent: new Map([...base.data.rosters.groupsByStudent, ['p-c1-1', new Set(['c1', 'g'])]]),
      },
      constraints: [closed('STUDENT_GROUP', 'c1', 1, 540, 840), closed('STUDENT_GROUP', 'g', 1, 660, 840), closed('STUDENT_GROUP', 'c3', 1, 600, 840)],
    });
    const plan = await planFill(shared, [brickOf('a', 'c1', 'T1'), brickOf('b', 'g', 'T2'), brickOf('c', 'c3', 'T3')], window, options({ order: 'FEWEST', stepMinutes: 60 }));
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['a', 'b', 'c']);
  });

  it('is the order the exact count gives, which counts every brick again every time', async () => {
    const plan = await planFill(world(), bricks, window, options({ order: 'FEWEST_EXACT', stepMinutes: 60 }));
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['a', 'b', 'c']);
  });

  it('is the order of the first count, a c b, when the count is made once', async () => {
    const plan = await planFill(world(), bricks, window, options({ order: 'FEWEST_ONCE', stepMinutes: 60 }));
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['a', 'c', 'b']);
  });
});

describe('the time a brick is laid on: the cheapest, or the cheapest that leaves the others a start', () => {
  // Teacher Z teaches two bricks on Monday between 08:00 and 14:00. X (two hours, class c2) can stand 09:00–11:00 or 12:00–14:00; Y (an hour, class c1) can
  // stand at 09:00 or at 10:00. On the cost alone X takes the earlier time, which holds Z for both of Y's: Y is left. The one that keeps the others open
  // takes 12:00 for X and has room for Y.
  const world = (): FillWorld =>
    worldWith({
      constraints: [
        closed('STUDENT_GROUP', 'c2', 1, 480, 540),
        closed('STUDENT_GROUP', 'c2', 1, 660, 720),
        closed('STUDENT_GROUP', 'c1', 1, 480, 540),
        closed('STUDENT_GROUP', 'c1', 1, 660, 840),
      ],
    });
  const bricks = [brickOf('x', 'c2', 'Z', 120), brickOf('y', 'c1', 'Z', 60)];
  const window = { days: [1], fromMinutes: 480, toMinutes: 840 };

  it('lays the cheapest first and loses a brick to it', async () => {
    const plan = await planFill(world(), bricks, window, options({ choice: 'COST', stepMinutes: 60 }));
    expect(plan.placed.map((entry) => [entry.brick.key, entry.startMinutes])).toEqual([['x', 540]]);
    expect(plan.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([['y', 'NO_FREE_START']]);
  });

  it('takes the cheapest of the starts that leave every other brick one, and lays both', async () => {
    const plan = await planFill(world(), bricks, window, options({ choice: 'KEEP_OPEN', stepMinutes: 60 }));
    expect(plan.left).toEqual([]);
    // Y at 10:00 and not 09:00: with X at 12:00 the teacher's gap is an hour there and two at 09:00, and the cost is what chooses among the starts that are left.
    expect(plan.placed.map((entry) => [entry.brick.key, entry.startMinutes])).toEqual([
      ['x', 720],
      ['y', 600],
    ]);
  });

  it('is the cheapest under an order that does not count what the others have left', async () => {
    const plan = await planFill(world(), bricks, window, options({ order: 'LONGEST', choice: 'KEEP_OPEN', stepMinutes: 60 }));
    expect(plan.placed.map((entry) => [entry.brick.key, entry.startMinutes])).toEqual([['x', 540]]);
  });
});

describe('what a laid brick is held to', () => {
  it('is laid on a start the world has nobody in: no clash of teacher, class or room, with the bricks laid before it standing', async () => {
    // A brute force on random worlds: take lessons out, put them back, and replay every placement in order against a fresh context.
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const school = makeWorld({ seed, classes: 4, teachers: 5, rooms: 4, perClass: 18 });
      const gone = school.data.lessons.filter((_, index) => index % 4 === 0);
      const goneIds = new Set(gone.map((lesson) => lesson.id));
      const data = { ...school.data, lessons: school.data.lessons.filter((lesson) => !goneIds.has(lesson.id)) };
      const rooms: RoomFact[] = ['r1', 'r2', 'r3', 'r4'].map((id) => ({ id, name: id, capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null }));
      const bricks = gone.map((lesson): FillBrick => ({ key: lesson.id, lesson: { ...lesson, id: `fill:${lesson.id}`, roomId: null, dayOfWeek: 1, startMinutes: 0, endMinutes: 60 } }));
      const world: FillWorld = { data, rooms, wishes: [], needsOf: () => NEEDS, closedWeeks: null, sharedRooms: new Set() };
      for (const order of ['LONGEST', 'FEWEST'] as FillOrder[]) {
        const plan = await planFill(world, bricks, { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 840 }, options({ order, choice: 'COST' }));
        expect(plan.placed.length + plan.left.length).toBe(bricks.length);
        const standing = [...data.lessons];
        for (const entry of plan.placed) {
          const asLesson: SwapLesson = { ...entry.brick.lesson, id: entry.brick.key, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes, roomId: entry.roomId };
          const context = new SwapContext({ ...data, lessons: standing }, {});
          const way = context.inTheWay({ lesson: asLesson, to: { dayOfWeek: asLesson.dayOfWeek, startMinutes: asLesson.startMinutes, endMinutes: asLesson.endMinutes } }, new Set());
          expect([seed, order, entry.brick.key, way.lessons.map((lesson) => lesson.id), way.closures]).toEqual([seed, order, entry.brick.key, [], []]);
          expect(entry.roomId === null || ['r1', 'r2', 'r3', 'r4'].includes(entry.roomId)).toBe(true);
          standing.push(asLesson);
        }
      }
    }
  });

  it('moves nothing that stands: the world it was given is the world it leaves', async () => {
    const school = makeWorld({ seed: 9, classes: 3, perClass: 14 });
    const before = JSON.stringify(school.data.lessons);
    const world: FillWorld = { data: school.data, rooms: [], wishes: [], needsOf: () => null, closedWeeks: null, sharedRooms: new Set() };
    const bricks = [brickOf('x', 'c1', 'tx'), brickOf('y', 'c2', 'ty'), brickOf('z', 'c3', 'tz')];
    const plan = await planFill(world, bricks, WINDOW, options({ choice: 'COST' }));
    expect(plan.placed.length).toBe(3);
    expect(JSON.stringify(school.data.lessons)).toBe(before);
    expect(plan.placed.every((entry) => !('exempt' in entry))).toBe(true);
  });

  it('never lays a brick outside the frame, in the class\'s meal or in a closed hour of its teacher, since the prune closes them and the fill gives no exemption', async () => {
    const world = worldWith({
      frames: [{ min: 7, max: 7, day: null, start: 540, end: 660 }],
      sittings: [{ studentGroupId: 'c1', dayOfWeek: 1, startMinutes: 600, endMinutes: 630 }],
      constraints: [closed('TEACHER', 'T', 1, 540, 570)],
      groups: base.data.groups,
    });
    const plan = await planFill(world, [brickOf('a', 'c1', 'T', 30)], { days: [1], fromMinutes: 480, toMinutes: 720 }, options({ stepMinutes: 15 }));
    // 09:00–09:30 is the teacher's closed half hour, 10:00–10:30 the meal, and the frame ends at 11:00: 09:30 is the first start there is.
    expect(plan.placed.map((entry) => [entry.startMinutes, entry.endMinutes])).toEqual([[570, 600]]);
    const everywhere = await planFill(world, [brickOf('b', 'c1', 'T', 30)], { days: [1], fromMinutes: 480, toMinutes: 720 }, options({ stepMinutes: 15, choice: 'COST' }));
    for (const entry of everywhere.placed) {
      expect(entry.startMinutes).toBeGreaterThanOrEqual(540);
      expect(entry.endMinutes).toBeLessThanOrEqual(660);
      expect(entry.startMinutes < 630 && 600 < entry.endMinutes).toBe(false);
    }
  });
});

describe('the answer', () => {
  it('says "not laid" for a brick no start fits, and lays the others', async () => {
    const world = worldWith({ constraints: [closed('TEACHER', 'Gone', 1, 0, 1440), closed('TEACHER', 'Gone', 2, 0, 1440), closed('TEACHER', 'Gone', 3, 0, 1440), closed('TEACHER', 'Gone', 4, 0, 1440), closed('TEACHER', 'Gone', 5, 0, 1440)] });
    const plan = await planFill(world, [brickOf('a', 'c1', 'Gone'), brickOf('b', 'c2', 'Here')], WINDOW, options());
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['b']);
    expect(plan.left).toEqual([{ brick: expect.objectContaining({ key: 'a' }), reason: 'NO_FREE_START', freeStarts: 0 }]);
  });

  it('asks the judge in the order of the cost and lays on the first start it lets through, naming which of them that was', async () => {
    const asked: number[] = [];
    const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, options({ judge: async (candidate) => (asked.push(candidate.startMinutes), asked.length >= 3) }));
    expect(asked).toHaveLength(3);
    expect(plan.placed[0]).toMatchObject({ rank: 3, startMinutes: asked[2] });
  });

  it('leaves a brick the judge refused every start of, as JUDGE, after the tries it was given', async () => {
    let tries = 0;
    const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, options({ judgeTries: 4, judgeTriesMax: 4, judge: async () => (tries++, false) }));
    expect(tries).toBe(4);
    expect(plan.left).toEqual([{ brick: expect.objectContaining({ key: 'a' }), reason: 'JUDGE', freeStarts: expect.any(Number) }]);
  });

  describe('a judge that keeps refusing: the second round (g517 L-3, g536 M-1)', () => {
    // A frame with a start every five minutes: far more starts than the most the judge is asked about. LONGEST, so that the bricks are tried in the order they are named in.
    const many = options({ stepMinutes: 5, order: 'LONGEST' });
    /** A clock that moves with every question to the judge, as a database that answers in `step` milliseconds does. */
    const slowJudge = (step: number, answer: (candidate: FillCandidate, calls: number) => boolean, clock: { now: number }, calls: Map<string, number>) => async (candidate: FillCandidate) => {
      clock.now += step;
      const count = (calls.get(candidate.brick.key) ?? 0) + 1;
      calls.set(candidate.brick.key, count);
      return answer(candidate, count);
    };

    it('is asked about more starts than the first six when the proposal has time, and lays the brick on the first it lets through', async () => {
      let tries = 0;
      const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 100_000, judge: async () => ++tries > 8 });
      expect(tries).toBe(9);
      expect(plan.left).toEqual([]);
      expect(plan.placed[0]).toMatchObject({ rank: 9 });
    });

    it('asks the seventh start first: the second round goes on where the first left off, and asks twenty-four different starts at the most, then says JUDGE', async () => {
      const asked: string[] = [];
      const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 100_000, judge: async (candidate) => (asked.push(`${candidate.dayOfWeek}:${candidate.startMinutes}`), false) });
      expect(asked).toHaveLength(24);
      expect(new Set(asked).size).toBe(24);
      expect(plan.left.map((entry) => entry.reason)).toEqual(['JUDGE']);
      let tries = 0;
      const seventh = await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 100_000, judge: async () => ++tries > 6 });
      expect(seventh.placed[0]).toMatchObject({ rank: 7 });
      expect(tries).toBe(7);
      // The starts it had free are the same however far down it was laid.
      const first = await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 100_000, judge: async () => true });
      expect(seventh.placed[0]!.freeStarts).toBe(first.placed[0]!.freeStarts);
      expect(first.placed[0]!.freeStarts).toBeGreaterThan(24);
    });

    it('asks no more than judgeTries of a caller that gives no time to spend: judgeTries is then the most it asks (g536 L-5)', async () => {
      let tries = 0;
      await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, judge: async () => (tries++, false) });
      expect(tries).toBe(6);
      tries = 0;
      await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, judgeTries: 4, judge: async () => (tries++, false) });
      expect(tries).toBe(4);
      tries = 0;
      await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, judgeTries: 4, judgeTriesMax: 24, judge: async () => (tries++, false) });
      expect(tries).toBe(4);
    });

    it('is asked about more than judgeTriesMax when judgeTries is higher: judgeTriesMax is a most over both rounds, never fewer than the first', async () => {
      let tries = 0;
      await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 100_000, judgeTries: 8, judgeTriesMax: 4, judge: async () => (tries++, false) });
      expect(tries).toBe(8);
    });

    it('asks the first six whatever the time, and the rest only while the proposal has time left: a brick the second round is not begun for stays JUDGE, as the first round left it', async () => {
      // The clock moves 100 ms with every judgement and the time given is 450: six are asked (the clock then reads 600), and the second round is not begun.
      const clock = { now: 0 };
      const calls = new Map<string, number>();
      const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 450, now: () => clock.now, judge: slowJudge(100, () => false, clock, calls) });
      expect(calls.get('a')).toBe(6);
      expect(plan.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([['a', 'JUDGE']]);
    });

    it('does not count the starts of a brick the second round will not be begun for: the time is looked at before it, and the time that counting takes is in it (g536 M-1)', async () => {
      // The time is out when the first round is done (six questions at 100 ms against 450 given). The round counts nothing: the world is asked for the brick's needs as often as
      // it is when there is no second round at all.
      const needsCalls: string[] = [];
      const world = (): FillWorld => ({ ...worldWith({}), needsOf: (lesson) => (needsCalls.push(lesson.id), NEEDS) });
      const run = async (over: Partial<FillOptions>) => {
        const clock = { now: 0 };
        needsCalls.length = 0;
        await planFill(world(), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 450, now: () => clock.now, judge: slowJudge(100, () => false, clock, new Map()), ...over });
        return needsCalls.length;
      };
      expect(await run({})).toBe(await run({ judgeTriesMax: 6 }));
    });

    it('leaves a brick as JUDGE when the time ran out while its starts were being counted: no question was asked, so it was not cut off in the middle of any', async () => {
      // Six questions at 100 ms against 700 given: the clock reads 600 when the second round is begun, and the counting of the starts takes 200 ms of it.
      const clock = { now: 0 };
      const calls = new Map<string, number>();
      const judge = slowJudge(100, () => false, clock, calls);
      const plan = await planFill({ ...worldWith({}), needsOf: () => (calls.get('a') === 6 ? (clock.now += 200, NEEDS) : NEEDS) }, [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 700, now: () => clock.now, judge });
      expect(calls.get('a')).toBe(6);
      expect(plan.left.map((entry) => entry.reason)).toEqual(['JUDGE']);
    });

    it('asks the second round after every brick has been tried, and lays nothing before the first round is done: the brick the judge let through first is laid first', async () => {
      // a is refused its first six starts and let through on the seventh; b is let through on its first. The questions come a x 6, b, and then a's seventh.
      const asked: string[] = [];
      const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T1'), brickOf('b', 'c2', 'T2')], WINDOW, {
        ...many,
        budgetMs: 100_000,
        judge: async (candidate) => {
          asked.push(candidate.brick.key);
          return candidate.brick.key === 'b' || asked.filter((key) => key === 'a').length > 6;
        },
      });
      expect(asked).toEqual(['a', 'a', 'a', 'a', 'a', 'a', 'b', 'a']);
      expect(plan.placed.map((entry) => [entry.brick.key, entry.rank])).toEqual([['b', 1], ['a', 7]]);
      expect(plan.left).toEqual([]);
    });

    it('asks about the starts that are free in the schedule as it stands, and not about the ones that were free when the first round ranked them: what the first round laid since stands on them (g536 M-1)', async () => {
      // a (90 minutes, class c1) is refused its six first starts, Monday 08:00 to 08:25. b (60 minutes, the same class) is let through on its first, Monday 08:00, and stands there. By the
      // first ranking a's seventh start is Monday 08:30, which b stands on; the starts that are free now begin at 09:00. A seventh asked from the old ranking is refused by any real judge.
      const asked: Array<[string, number]> = [];
      const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T1', 90), brickOf('b', 'c1', 'T2')], WINDOW, {
        ...many,
        budgetMs: 100_000,
        judge: async (candidate) => {
          asked.push([candidate.brick.key, candidate.startMinutes]);
          return candidate.brick.key === 'b' || asked.filter(([key]) => key === 'a').length > 6;
        },
      });
      expect(asked.filter(([key]) => key === 'a').map(([, start]) => start)).toEqual([480, 485, 490, 495, 500, 505, 540]);
      expect(plan.placed.map((entry) => [entry.brick.key, entry.startMinutes])).toEqual([['b', 480], ['a', 540]]);
      expect(plan.left).toEqual([]);
      // Its rank is its place among the starts that are free when it is laid: with b standing, 08:00 to 08:55 are not, so 09:00 is the first. Six refusals plus the one question is seven.
      expect(plan.placed[1]!.rank).toBe(1);
    });

    it('counts the free starts again after each brick the second round lays: the next brick is not asked about a start the one before it stands on', async () => {
      // a and b are of one class and both refused their first six starts (Monday 08:00 to 08:25). In the second round a is asked 08:30 and let through, and stands on 08:30 to 09:30. b is
      // asked the first start that is free with a standing: 09:30, and not 08:30 to 09:25, which a covers.
      const asked: Array<[string, number]> = [];
      const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T1'), brickOf('b', 'c1', 'T2')], WINDOW, {
        ...many,
        budgetMs: 100_000,
        judge: async (candidate) => {
          asked.push([candidate.brick.key, candidate.startMinutes]);
          return asked.filter(([key]) => key === candidate.brick.key).length > 6;
        },
      });
      expect(asked.filter(([key]) => key === 'a').map(([, start]) => start)).toEqual([480, 485, 490, 495, 500, 505, 510]);
      expect(asked.filter(([key]) => key === 'b').map(([, start]) => start)).toEqual([480, 485, 490, 495, 500, 505, 570]);
      expect(plan.placed.map((entry) => [entry.brick.key, entry.startMinutes])).toEqual([['a', 510], ['b', 570]]);
    });

    describe('patience: the round gives up when the judge lets nothing through (g536 L-9)', () => {
      /** Bricks whose key ends in 'h' are refused every start; the others are let through from the seventh question about them on. Bricks are tried in the order of their keys. */
      const run = async (keys: string[], over: Partial<FillOptions> = {}) => {
        const calls = new Map<string, number>();
        const bricks = keys.map((key, index) => brickOf(key, `c${(index % 3) + 1}`, `T${key}`));
        const plan = await planFill(worldWith({}), bricks, WINDOW, {
          ...many,
          budgetMs: 100_000,
          judge: async (candidate) => {
            const count = (calls.get(candidate.brick.key) ?? 0) + 1;
            calls.set(candidate.brick.key, count);
            return !candidate.brick.key.endsWith('h') && count > 6;
          },
          ...over,
        });
        return { plan, calls };
      };

      it('stops after the bricks in a row it has asked all about and none let through, and leaves the rest as the first round left them: JUDGE, not TIME', async () => {
        const { plan, calls } = await run(['k1h', 'k2h', 'k3h', 'k4z'], { secondRoundPatience: 2 });
        expect([calls.get('k1h'), calls.get('k2h'), calls.get('k3h')]).toEqual([24, 24, 6]);
        expect(calls.get('k4z')).toBe(6);
        expect(plan.placed).toEqual([]);
        expect(plan.left.map((entry) => entry.reason)).toEqual(['JUDGE', 'JUDGE', 'JUDGE', 'JUDGE']);
      });

      it('counts again from a brick it lays: the patience is for bricks in a row', async () => {
        // k1 fails, k2 is laid, k3 and k4 fail: two in a row after k2, so k5 is not asked. Never counting again after k2 would have stopped at k3.
        const { plan, calls } = await run(['k1h', 'k2b', 'k3h', 'k4h', 'k5e'], { secondRoundPatience: 2 });
        expect([calls.get('k1h'), calls.get('k2b'), calls.get('k3h'), calls.get('k4h'), calls.get('k5e')]).toEqual([24, 7, 24, 24, 6]);
        expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['k2b']);
      });

      it('has the patience of eight bricks unless it is told another: after eight in a row it gives up, and after seven it asks the next', async () => {
        const hopeless = (count: number) => Array.from({ length: count }, (_, index) => `k${index + 1}h`);
        expect((await run([...hopeless(7), 'z9'])).plan.placed.map((entry) => entry.brick.key)).toEqual(['z9']);
        expect((await run([...hopeless(8), 'z9'])).plan.placed).toEqual([]);
      });

      it('does not count a brick it had nothing left to ask about: the round goes on past it', async () => {
        // k1h (class c1, 150 minutes, refused everything) has eight starts in the first round and is asked six. Then k2b, of the same class, is laid on the only start its teacher has
        // (11:00 to 13:30), and in the second round every start k1h has not been asked about is under k2b: no question is left for it. k3z has questions to ask and is let through on
        // the seventh. With a patience of one, a k1h that counted as fruitless would end the round before k3z.
        const calls = new Map<string, number>();
        const world = worldWith({}, [], NEEDS);
        const constrained = { ...world, data: { ...world.data, constraints: [closed('TEACHER', 'Tb', 1, 0, 660), closed('TEACHER', 'Tb', 1, 810, 1440)] } };
        const plan = await planFill(
          constrained,
          [brickOf('k1h', 'c1', 'Th', 150), brickOf('k2b', 'c1', 'Tb', 150), brickOf('k3z', 'c2', 'Tz')],
          { days: [1], fromMinutes: 480, toMinutes: 840 },
          {
            ...options({ stepMinutes: 30, order: 'LONGEST' }),
            budgetMs: 100_000,
            secondRoundPatience: 1,
            judge: async (candidate) => {
              const count = (calls.get(candidate.brick.key) ?? 0) + 1;
              calls.set(candidate.brick.key, count);
              return candidate.brick.key === 'k2b' || (candidate.brick.key === 'k3z' && count > 6);
            },
          },
        );
        expect(calls.get('k1h')).toBe(6);
        expect(calls.get('k3z')).toBe(7);
        expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['k2b', 'k3z']);
        expect(plan.left.map((entry) => entry.brick.key)).toEqual(['k1h']);
      });
    });

    describe('patience for one teacher: a teacher the judge lets nothing through for is not asked about again (g546 L-3)', () => {
      /** Bricks whose key ends in 'h' are refused every start; the others are let through from the seventh question about them on. Each entry is [key, teacher]; bricks are tried in the order of their keys. */
      const run = async (entries: Array<[string, string | null]>, over: Partial<FillOptions> = {}, patience: Partial<FillOptions> = { secondRoundTeacherPatience: 2 }) => {
        const calls = new Map<string, number>();
        const bricks = entries.map(([key, teacher], index) => brickOf(key, `c${(index % 3) + 1}`, teacher as string));
        const plan = await planFill(worldWith({}), bricks, WINDOW, {
          ...many,
          budgetMs: 100_000,
          ...patience,
          judge: async (candidate) => {
            const count = (calls.get(candidate.brick.key) ?? 0) + 1;
            calls.set(candidate.brick.key, count);
            return !candidate.brick.key.endsWith('h') && count > 6;
          },
          ...over,
        });
        return { plan, calls };
      };

      it('does not begin the other bricks of a teacher two of whose bricks in a row were asked all they could be and none let through, and asks the bricks of the other teachers', async () => {
        const { plan, calls } = await run([['k1h', 'T1'], ['k2h', 'T1'], ['k3z', 'T1'], ['k4z', 'T2']]);
        expect([calls.get('k1h'), calls.get('k2h')]).toEqual([24, 24]);
        // k3z was asked its six in the first round and nothing more: the teacher is given up on. k4z, of another teacher, is let through on the seventh.
        expect(calls.get('k3z')).toBe(6);
        expect(calls.get('k4z')).toBe(7);
        expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['k4z']);
        // What is not begun is left as the first round left it: JUDGE, and not TIME.
        expect(plan.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([['k1h', 'JUDGE'], ['k2h', 'JUDGE'], ['k3z', 'JUDGE']]);
      });

      it('starts the teacher\'s count again from a brick of the teacher\'s that is laid: the count is for bricks in a row', async () => {
        const { calls } = await run([['k1h', 'T1'], ['k2b', 'T1'], ['k3h', 'T1'], ['k4z', 'T1']]);
        // k1h fails (one), k2b is laid (none), k3h fails (one): k4z is asked. Never counting again after k2b would have given T1 up at k3h.
        expect([calls.get('k1h'), calls.get('k2b'), calls.get('k3h'), calls.get('k4z')]).toEqual([24, 7, 24, 7]);
      });

      it('has the patience of three bricks unless it is told another (g567)', async () => {
        const entries: Array<[string, string]> = [['k1h', 'T1'], ['k2h', 'T1'], ['k3z', 'T1']];
        // Told nothing: two in a row are not enough to give the teacher up, and three are.
        expect((await run(entries, {}, {})).plan.placed.map((entry) => entry.brick.key)).toEqual(['k3z']);
        expect((await run([['k1h', 'T1'], ['k2h', 'T1'], ['k3h', 'T1'], ['k4z', 'T1']], {}, {})).plan.placed).toEqual([]);
        expect((await run(entries)).plan.placed).toEqual([]);
        expect((await run(entries, { secondRoundTeacherPatience: 3 })).plan.placed.map((entry) => entry.brick.key)).toEqual(['k3z']);
        expect((await run([['k1h', 'T1'], ['k2z', 'T1']], { secondRoundTeacherPatience: 1 })).plan.placed).toEqual([]);
        expect((await run([['k1h', 'T1'], ['k2z', 'T1']])).plan.placed.map((entry) => entry.brick.key)).toEqual(['k2z']);
      });

      it('holds a refusal against the people a brick HAS, a teacher and a co-teacher together: the bricks of the same teacher with no co-teacher, or another, are asked all the same (g567)', async () => {
        // Two bricks of T1 taught with C1 are asked all they could be and none let through; what the judge refused may be C1's. T1's brick with no co-teacher is not given up on for it.
        const calls = new Map<string, number>();
        const co = (key: string, classId: string, coTeacherId: string | null) => brickOf(key, classId, 'T1', 60, { coTeacherId });
        const bricks = [co('k1h', 'c1', 'C1'), co('k2h', 'c2', 'C1'), co('k3z', 'c3', null), co('k4z', 'c1', 'C2')];
        const plan = await planFill(worldWith({}), bricks, WINDOW, {
          ...many,
          budgetMs: 100_000,
          secondRoundTeacherPatience: 2,
          judge: async (candidate) => {
            const count = (calls.get(candidate.brick.key) ?? 0) + 1;
            calls.set(candidate.brick.key, count);
            return !candidate.brick.key.endsWith('h') && count > 6;
          },
        });
        expect([calls.get('k1h'), calls.get('k2h')]).toEqual([24, 24]);
        expect(plan.placed.map((entry) => entry.brick.key).sort()).toEqual(['k3z', 'k4z']);
        // And the pair is given up on all the same: a third brick of T1 with C1 is not begun.
        const again = await planFill(worldWith({}), [co('k1h', 'c1', 'C1'), co('k2h', 'c2', 'C1'), co('k3z', 'c3', 'C1')], WINDOW, { ...many, budgetMs: 100_000, secondRoundTeacherPatience: 2, judge: async (candidate) => !candidate.brick.key.endsWith('h') && (calls.set(`again|${candidate.brick.key}`, (calls.get(`again|${candidate.brick.key}`) ?? 0) + 1), (calls.get(`again|${candidate.brick.key}`) ?? 0) > 6) });
        expect(again.placed).toEqual([]);
      });

      it('has no teacher to give up on for a brick with none: its bricks are only held to the patience of the round', async () => {
        const { plan } = await run([['k1h', null], ['k2h', null], ['k3h', null], ['k4z', null]], { secondRoundPatience: 99 });
        expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['k4z']);
      });

      it('does not give up on a teacher\'s bricks when the round\'s own patience ends first, and the time is the same as before for a school whose bricks have each a teacher of their own', async () => {
        const hopeless = Array.from({ length: 8 }, (_, index): [string, string] => [`k${index + 1}h`, `T${index + 1}`]);
        const { plan } = await run([...hopeless, ['z9', 'Tz']]);
        // Eight teachers, one brick each: the teacher's count never reaches two, and the round's patience of eight ends the round before z9, as it did.
        expect(plan.placed).toEqual([]);
      });

      it('does not count a brick it does not begin for a teacher, nor start the round\'s count again for it: the round gives up when its bricks in a row were asked all they could be (g567)', async () => {
        // k3z is not begun (T1 is given up on after k1h and k2h): it is not a brick that was asked, and it is not a brick that was laid. The round's patience is three: k1h, k2h and k4h end it before k5h.
        const { calls, plan } = await run([['k1h', 'T1'], ['k2h', 'T1'], ['k3z', 'T1'], ['k4h', 'T2'], ['k5h', 'T3'], ['k6z', 'T4']], { secondRoundPatience: 3 });
        expect([calls.get('k3z'), calls.get('k5h'), calls.get('k6z')]).toEqual([6, 6, 6]);
        expect(plan.placed).toEqual([]);
      });

      it('has no one to give up on for a brick with no teacher of its own but a co-teacher: the co-teacher\'s bricks are held to the patience of the round (g567)', async () => {
        const calls = new Map<string, number>();
        const bricks = ['k1h', 'k2h', 'k3z'].map((key, index) => brickOf(key, `c${index + 1}`, 'x', 60, { teacherId: null, coTeacherId: 'C1' }));
        const plan = await planFill(worldWith({}), bricks, WINDOW, {
          ...many,
          budgetMs: 100_000,
          secondRoundTeacherPatience: 2,
          judge: async (candidate) => {
            const count = (calls.get(candidate.brick.key) ?? 0) + 1;
            calls.set(candidate.brick.key, count);
            return !candidate.brick.key.endsWith('h') && count > 6;
          },
        });
        expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['k3z']);
      });
    });

    it('tells the callback of a brick the second round lays, before it asks about the next: the judge of the service sees it standing', async () => {
      const told: string[] = [];
      const log: string[] = [];
      const calls = new Map<string, number>();
      await planFill(worldWith({}), [brickOf('a', 'c1', 'T1'), brickOf('b', 'c2', 'T2')], WINDOW, {
        ...many,
        budgetMs: 100_000,
        onPlaced: (placed) => told.push(placed.brick.key),
        judge: async (candidate) => {
          const count = (calls.get(candidate.brick.key) ?? 0) + 1;
          calls.set(candidate.brick.key, count);
          log.push(`${candidate.brick.key}${count}:${told.join('')}`);
          return count > 6;
        },
      });
      expect(told).toEqual(['a', 'b']);
      // The seventh of a is asked with nothing laid, the seventh of b with a standing.
      expect(log.slice(-2)).toEqual(['a7:', 'b7:a']);
    });

    it('lays at least what the first round alone lays, and the same bricks on the same starts, when the judge refuses some bricks for ever and the time is short (g536 M-1)', async () => {
      // Three long bricks the judge refuses every start of, and six it lets through at once. Every question takes 100 ms and the time given is 2 450: the first round takes
      // 3 x 6 questions for the hopeless bricks and 6 for the others, 2 400 ms. A planner that asked 24 of the hopeless ones in the first round would leave the six to TIME.
      const bricks = [
        ...['h1', 'h2', 'h3'].map((key, index) => brickOf(key, `c${index + 1}`, `T${key}`, 90)),
        ...['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map((key, index) => brickOf(key, `c${(index % 3) + 1}`, `T${key}`, 60)),
      ];
      const run = async (over: Partial<FillOptions>) => {
        const clock = { now: 0 };
        return planFill(worldWith({}), bricks, WINDOW, { ...many, budgetMs: 2_450, now: () => clock.now, judge: slowJudge(100, (candidate) => candidate.brick.key.startsWith('f'), clock, new Map()), ...over });
      };
      const firstRoundOnly = await run({ judgeTriesMax: 6 });
      const both = await run({});
      expect(firstRoundOnly.placed.map((entry) => entry.brick.key)).toEqual(['f1', 'f2', 'f3', 'f4', 'f5', 'f6']);
      expect(both.placed).toEqual(firstRoundOnly.placed);
      expect(firstRoundOnly.left.map((entry) => entry.reason)).toEqual(['JUDGE', 'JUDGE', 'JUDGE']);
    });

    it('leaves a brick the time runs out on in the middle of its extra starts as TIME, and the others it was not begun for as JUDGE (g536 L-4)', async () => {
      // The six starts of the first round are asked at 100 ms each (the clock reads 1 800 after the three hopeless bricks, 2 400 after the six others), and the time given is
      // 2 450: the second round asks one start of h1 (2 400 < 2 450), then finds the time spent in the middle of it, and h2 and h3 are not begun.
      const bricks = [
        ...['h1', 'h2', 'h3'].map((key, index) => brickOf(key, `c${index + 1}`, `T${key}`, 90)),
        ...['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map((key, index) => brickOf(key, `c${(index % 3) + 1}`, `T${key}`, 60)),
      ];
      const clock = { now: 0 };
      const calls = new Map<string, number>();
      const plan = await planFill(worldWith({}), bricks, WINDOW, { ...many, budgetMs: 2_450, now: () => clock.now, judge: slowJudge(100, (candidate) => candidate.brick.key.startsWith('f'), clock, calls) });
      expect(calls.get('h1')).toBe(7);
      expect(calls.get('h2')).toBe(6);
      expect(calls.get('h3')).toBe(6);
      expect(plan.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([['h1', 'TIME'], ['h2', 'JUDGE'], ['h3', 'JUDGE']]);
    });

    it('stops asking in the middle of the extra starts when the time runs out there, and not only before them: the time is looked at before each question', async () => {
      // 100 ms a question and 950 given: the six of the first round (the clock then reads 600), and the second round asks while it reads less than 950 (600, 700, 800 and 900):
      // ten in all. A time looked at once, before the first extra start, would go on to 24.
      const clock = { now: 0 };
      const calls = new Map<string, number>();
      const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T')], WINDOW, { ...many, budgetMs: 950, now: () => clock.now, judge: slowJudge(100, () => false, clock, calls) });
      expect(calls.get('a')).toBe(10);
      expect(plan.left.map((entry) => entry.reason)).toEqual(['TIME']);
    });

    it('counts the time the proposal has spent, and not the time this brick or this round has: the second round is cut where the proposal\'s time ends', async () => {
      // Brick a is let through by its first judgement, which takes 9 000 of the 9 950 ms given. Brick b is refused at 100 ms each: six in the first round (the clock reads 9 600), and the
      // second round asks while it reads under 9 950 (9 600 to 9 900): four more, ten in all. A time counted from the start of the round, or of the brick, would see little spent and ask 24.
      const clock = { now: 0 };
      const asked: string[] = [];
      const plan = await planFill(worldWith({}), [brickOf('a', 'c1', 'T1'), brickOf('b', 'c2', 'T2')], WINDOW, {
        ...many,
        budgetMs: 9_950,
        now: () => clock.now,
        judge: async (candidate) => {
          asked.push(candidate.brick.key);
          clock.now += candidate.brick.key === 'a' ? 9_000 : 100;
          return candidate.brick.key === 'a';
        },
      });
      expect(asked.filter((key) => key === 'b')).toHaveLength(10);
      expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['a']);
      expect(plan.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([['b', 'TIME']]);
    });
  });

  it('leaves the bricks not begun when the time is out, as TIME, and keeps what it had laid', async () => {
    // The clock moves 100 ms with every judgement; the time given is 150: two bricks are begun, and the third is not.
    let clock = 0;
    const plan = await planFill(
      worldWith({}),
      [brickOf('a', 'c1', 'T1'), brickOf('b', 'c2', 'T2'), brickOf('c', 'c3', 'T3')],
      WINDOW,
      options({ order: 'LONGEST', budgetMs: 150, now: () => clock, judge: async () => ((clock += 100), true) }),
    );
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['a', 'b']);
    expect(plan.left).toEqual([{ brick: expect.objectContaining({ key: 'c' }), reason: 'TIME', freeStarts: -1 }]);
  });

  it('tells the callback of each brick as it is laid, in order, before the next is asked about', async () => {
    const told: string[] = [];
    const asked: string[] = [];
    await planFill(worldWith({}), [brickOf('a', 'c1', 'T1'), brickOf('b', 'c2', 'T2')], WINDOW, options({ order: 'LONGEST', onPlaced: (placed) => told.push(placed.brick.key), judge: async (candidate) => (asked.push(`${candidate.brick.key}:${told.join('')}`), true) }));
    expect(told).toEqual(['a', 'b']);
    expect(asked).toEqual(['a:', 'b:a']);
  });
});

describe('the room', () => {
  const rooms: RoomFact[] = [
    { id: 'big', name: 'Stor', capacity: 30, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null },
    { id: 'small', name: 'Liten', capacity: 4, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null },
  ];

  it('is the smallest the generator\'s rule allows that nothing holds at the time', async () => {
    const plan = await planFill(worldWith({}, rooms), [brickOf('a', 'c1', 'T')], WINDOW, options());
    expect(plan.placed[0]!.roomId).toBe('small');
  });

  it('is another when the first is taken by a lesson that stands', async () => {
    const taken = lessonOf('stands', 'c3', 1, 480, { roomId: 'small', teacherId: 'Other' });
    const plan = await planFill(worldWith({ lessons: [taken] }, rooms), [brickOf('a', 'c1', 'T')], { days: [1], fromMinutes: 480, toMinutes: 600 }, options());
    expect(plan.placed[0]).toMatchObject({ startMinutes: 480, roomId: 'big' });
  });

  it('is a room of a kind that no subject demands before one that some subject does, and the demanded one when the others are taken (E18)', async () => {
    const special: RoomFact[] = [
      { id: 'art', name: 'Bildsal 1', capacity: 30, roomTypeId: 'bild', minGradeLevel: null, maxGradeLevel: null, building: null, demanded: true },
      { id: 'klass', name: 'Sal 02', capacity: 40, roomTypeId: 'klass', minGradeLevel: null, maxGradeLevel: null, building: null, demanded: false },
    ];
    // The art room is the smaller and the first by name, and is left to the lesson that demands it.
    const plan = await planFill(worldWith({}, special), [brickOf('a', 'c1', 'T')], WINDOW, options());
    expect(plan.placed[0]!.roomId).toBe('klass');
    // With the classroom taken at the only start, the brick is given the art room and not left without a room.
    const taken = lessonOf('stands', 'c3', 1, 480, { roomId: 'klass', teacherId: 'Other' });
    const held = await planFill(worldWith({ lessons: [taken] }, special), [brickOf('a', 'c1', 'T')], { days: [1], fromMinutes: 480, toMinutes: 540 }, options());
    expect(held.placed[0]).toMatchObject({ startMinutes: 480, roomId: 'art' });
  });

  it('is none when the school has no room the rule allows, and the brick is laid all the same', async () => {
    const plan = await planFill(worldWith({}, rooms, { ...NEEDS, studentGroupSize: 60 }), [brickOf('a', 'c1', 'T')], WINDOW, options());
    expect(plan.placed[0]!.roomId).toBeNull();
  });

  it('closes a start for want of a room when rooms there are and every one is taken then', async () => {
    const both = [lessonOf('s1', 'c2', 1, 480, { roomId: 'big', teacherId: 'O1' }), lessonOf('s2', 'c3', 1, 480, { roomId: 'small', teacherId: 'O2' })];
    const plan = await planFill(worldWith({ lessons: both }, rooms), [brickOf('a', 'c1', 'T')], { days: [1], fromMinutes: 480, toMinutes: 600 }, options());
    expect(plan.placed[0]!.startMinutes).toBe(540);
  });

  // g517 L-1: the answer told the school the time had run out when it was the room. A brick left for want of a room is NO_ROOM, and one left for want of a time stays
  // NO_FREE_START, so that the page can say which of the two the school has to mend.
  const WINDOW_ONE_HOUR = { days: [1], fromMinutes: 480, toMinutes: 540 };
  const bothHeld = (): SwapLesson[] => [lessonOf('s1', 'c2', 1, 480, { roomId: 'big', teacherId: 'O1' }), lessonOf('s2', 'c3', 1, 480, { roomId: 'small', teacherId: 'O2' })];

  it('is left as NO_ROOM when the teacher and the class are free and every room the rule allows is taken at every such start', async () => {
    const plan = await planFill(worldWith({ lessons: bothHeld() }, rooms), [brickOf('a', 'c1', 'T')], WINDOW_ONE_HOUR, options());
    expect(plan.placed).toEqual([]);
    expect(plan.left).toEqual([{ brick: expect.objectContaining({ key: 'a' }), reason: 'NO_ROOM', freeStarts: 0 }]);
  });

  it('is NO_ROOM when some starts are the teacher\'s and the rest are the room\'s: one start that only the room holds is enough', async () => {
    // T is closed 08:00–09:00 (the first start) and the rooms are taken 09:00–10:00 (the second): nothing is laid, and the second start is the room's.
    const held = [lessonOf('s1', 'c2', 1, 540, { roomId: 'big', teacherId: 'O1' }), lessonOf('s2', 'c3', 1, 540, { roomId: 'small', teacherId: 'O2' })];
    const world = worldWith({ lessons: held, constraints: [closed('TEACHER', 'T', 1, 480, 540)] }, rooms);
    const plan = await planFill(world, [brickOf('a', 'c1', 'T')], { days: [1], fromMinutes: 480, toMinutes: 600 }, options());
    expect(plan.left.map((entry) => entry.reason)).toEqual(['NO_ROOM']);
  });

  it('stays NO_FREE_START when it is the time that is out, however many rooms there are', async () => {
    const plan = await planFill(worldWith({ constraints: [closed('TEACHER', 'T', 1, 0, 1440)] }, rooms), [brickOf('a', 'c1', 'T')], WINDOW_ONE_HOUR, options());
    expect(plan.left).toEqual([{ brick: expect.objectContaining({ key: 'a' }), reason: 'NO_FREE_START', freeStarts: 0 }]);
  });

  it('is laid in the free room at the same start, and so left as neither', async () => {
    const plan = await planFill(worldWith({ lessons: bothHeld().slice(0, 1) }, rooms), [brickOf('a', 'c1', 'T')], WINDOW_ONE_HOUR, options());
    expect(plan.left).toEqual([]);
    expect(plan.placed[0]).toMatchObject({ startMinutes: 480, roomId: 'small' });
  });
});

describe('the room under the school\'s LOCK rules (g524 M-1)', () => {
  // A lesson of a subject the school has locked to some rooms is in none other: the generator keeps to the rule as it keeps to the seats and the type.
  const room = (id: string, capacity: number): RoomFact => ({ id, name: id, capacity, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null });
  const rooms: RoomFact[] = [room('big', 30), room('mid', 20), room('small', 4)];
  const lockedTo = (world: FillWorld, ids: readonly string[], subjectId = 's1'): FillWorld => ({ ...world, lockedRoomsOf: (lesson) => (lesson.subjectId === subjectId ? new Set(ids) : null) });
  const ONE_HOUR = { days: [1], fromMinutes: 480, toMinutes: 540 };
  const holding = (...ids: string[]): SwapLesson[] => ids.map((roomId, index) => lessonOf(`h${index}`, `c${index + 2}`, 1, 480, { roomId, teacherId: `O${index}` }));

  it('lays the brick in the best room the rule leaves it, and not in the best room there is', async () => {
    expect((await planFill(worldWith({}, rooms), [brickOf('a', 'c1', 'T')], ONE_HOUR, options())).placed[0]!.roomId).toBe('small');
    expect((await planFill(lockedTo(worldWith({}, rooms), ['big', 'mid']), [brickOf('a', 'c1', 'T')], ONE_HOUR, options())).placed[0]!.roomId).toBe('mid');
  });

  it('leaves it as NO_ROOM when every room the rule leaves is taken, and does not lay it in a free room the rule leaves out', async () => {
    const plan = await planFill(lockedTo(worldWith({ lessons: holding('big', 'mid') }, rooms), ['big', 'mid']), [brickOf('a', 'c1', 'T')], ONE_HOUR, options());
    expect(plan.placed).toEqual([]);
    expect(plan.left).toEqual([{ brick: expect.objectContaining({ key: 'a' }), reason: 'NO_ROOM', freeStarts: 0 }]);
    // The control: the rule gone, the same school lays it in the free room at the same start.
    const free = await planFill(worldWith({ lessons: holding('big', 'mid') }, rooms), [brickOf('a', 'c1', 'T')], ONE_HOUR, options());
    expect(free.placed[0]).toMatchObject({ startMinutes: 480, roomId: 'small' });
  });

  it('is a rule of the brick\'s own subject: another subject\'s brick in the same school is laid as before', async () => {
    const plan = await planFill(lockedTo(worldWith({}, rooms), ['big'], 's1'), [brickOf('a', 'c1', 'T', 60, { subjectId: 's2' })], ONE_HOUR, options());
    expect(plan.placed[0]!.roomId).toBe('small');
  });

  it('counts a brick locked to one room with its room, as a brick of a scarce room is counted, so that it goes before a brick of the same free starts that has the whole school to choose from', async () => {
    const five = ['r1', 'r2', 'r3', 'r4', 'r5'].map((id) => room(id, 30));
    // r1 is held at the first start. Brick b's subject is locked to r1, so it has one start (the second); brick a has two. By their keys a would come first.
    const world = lockedTo(worldWith({ lessons: [lessonOf('h', 'c3', 1, 480, { roomId: 'r1', teacherId: 'O' })] }, five), ['r1'], 's9');
    const bricks = [brickOf('a', 'c1', 'A'), brickOf('b', 'c2', 'B', 60, { subjectId: 's9' })];
    const plan = await planFill(world, bricks, { days: [1], fromMinutes: 480, toMinutes: 600 }, options({ order: 'FEWEST' }));
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['b', 'a']);
    expect(plan.placed.find((entry) => entry.brick.key === 'b')).toMatchObject({ startMinutes: 540, roomId: 'r1' });
  });

  it('leaves a brick whose rule names rooms that are gone as LOCK_NO_ROOM, and lays the others, and does not lay it "Utan sal" as it does when no room has the seats (g528 L-4)', async () => {
    const world = lockedTo(worldWith({}, rooms), ['gone'], 's9');
    const bricks = [brickOf('a', 'c1', 'A'), brickOf('b', 'c2', 'B', 60, { subjectId: 's9' })];
    const plan = await planFill(world, bricks, ONE_HOUR, options());
    expect(plan.left).toEqual([{ brick: expect.objectContaining({ key: 'b' }), reason: 'LOCK_NO_ROOM', freeStarts: 0 }]);
    expect(plan.placed.map((entry) => entry.brick.key)).toEqual(['a']);
    // The same school with the brick's needs too big for every room: no rule is what it lacks, and it is laid without a room, as before.
    const tooBig = lockedTo({ ...worldWith({}, rooms), needsOf: () => ({ ...NEEDS, studentGroupSize: 60 }) }, ['gone'], 's9');
    const noRoom = await planFill(tooBig, [brickOf('b', 'c2', 'B', 60, { subjectId: 's9' })], ONE_HOUR, options());
    expect(noRoom.left).toEqual([]);
    expect(noRoom.placed[0]).toMatchObject({ roomId: null });
  });

  it('takes the next start when the only room the rule leaves is held at the first, though other rooms are free then', async () => {
    const plan = await planFill(lockedTo(worldWith({ lessons: holding('mid') }, rooms), ['mid']), [brickOf('a', 'c1', 'T')], { days: [1], fromMinutes: 480, toMinutes: 600 }, options());
    expect(plan.placed[0]).toMatchObject({ startMinutes: 540, roomId: 'mid' });
  });
});

describe('the starts asked about', () => {
  describe('addLessonPoints (E14, growStarts)', () => {
    const frame = { fromMinutes: 480, toMinutes: 960 };
    const sorted = (points: Set<number>): number[] => [...points].sort((a, b) => a - b);

    it('adds the lesson\'s start, its end, the end and its own corridor, and the start less each corridor of the classes still to be laid, and says the set grew', () => {
      const points = new Set<number>();
      expect(addLessonPoints(points, { startMinutes: 600, endMinutes: 660 }, frame, 5, [5, 10])).toBe(true);
      expect(sorted(points)).toEqual([590, 595, 600, 660, 665]);
    });

    it('says the set did not grow when every point stood, and adds nothing', () => {
      const points = new Set([590, 595, 600, 660, 665]);
      expect(addLessonPoints(points, { startMinutes: 600, endMinutes: 660 }, frame, 5, [5, 10])).toBe(false);
      expect(sorted(points)).toEqual([590, 595, 600, 660, 665]);
      // One point missing is a growth, and only that point is added.
      points.delete(590);
      expect(addLessonPoints(points, { startMinutes: 600, endMinutes: 660 }, frame, 5, [5, 10])).toBe(true);
      expect(sorted(points)).toEqual([590, 595, 600, 660, 665]);
    });

    it('keeps to the window, its two edges included', () => {
      const early = new Set<number>();
      addLessonPoints(early, { startMinutes: 480, endMinutes: 540 }, frame, 0, [5]);
      expect(sorted(early)).toEqual([480, 540]);
      const late = new Set<number>();
      addLessonPoints(late, { startMinutes: 900, endMinutes: 960 }, frame, 5, [0]);
      expect(sorted(late)).toEqual([900, 960]);
    });
  });

  it('are the grid with STEP, and the points where something begins or ends with POINTS, so a lesson that packs against another is laid there', async () => {
    const standing = lessonOf('stands', 'c1', 1, 480, { endMinutes: 525, teacherId: 'Other' });
    const world = worldWith({ lessons: [standing] });
    const window = { days: [1], fromMinutes: 480, toMinutes: 720 };
    const onGrid = await planFill(world, [brickOf('a', 'c1', 'T', 45)], window, options({ stepMinutes: 60 }));
    const onPoints = await planFill(world, [brickOf('a', 'c1', 'T', 45)], window, options({ stepMinutes: 60, starts: 'POINTS' }));
    expect(onGrid.placed[0]!.startMinutes).toBe(540);
    expect(onPoints.placed[0]!.startMinutes).toBe(525);
  });

  it('are, with growStarts, the points of the lessons this call lays too: a class gets lessons back to back from a week with nothing in it (E14)', async () => {
    // Nothing stands, so the points are the frame's two ends: 08:00 and 11:00. A brick of an hour asked at the points has 08:00 and 10:00, and the third has none.
    const window = { days: [1], fromMinutes: 480, toMinutes: 660 };
    const bricks = [brickOf('a', 'c1', 'T1'), brickOf('b', 'c1', 'T2'), brickOf('c', 'c1', 'T3')];
    const asBefore = await planFill(worldWith({}), bricks, window, options({ starts: 'POINTS' }));
    expect(asBefore.placed.map((entry) => entry.startMinutes)).toEqual([480, 600]);
    expect(asBefore.left.map((entry) => [entry.brick.key, entry.reason])).toEqual([['c', 'NO_FREE_START']]);
    const grown = await planFill(worldWith({}), bricks, window, options({ starts: 'POINTS', growStarts: true }));
    expect(grown.left).toEqual([]);
    expect(grown.placed.map((entry) => entry.startMinutes).sort()).toEqual([480, 540, 600]);
  });

  it('grows the points by the corridor too: a lesson laid is followed by the ramtid\'s minutes before the next start of its class (E14)', async () => {
    const frames = [{ min: 7, max: 9, day: null, start: 480, end: 720, changeover: 5 }];
    const window = { days: [1], fromMinutes: 480, toMinutes: 720 };
    const plan = await planFill(worldWith({ frames }), [brickOf('a', 'c1', 'T1'), brickOf('b', 'c1', 'T2')], window, options({ starts: 'POINTS', growStarts: true, stepMinutes: 5 }));
    expect(plan.left).toEqual([]);
    const starts = plan.placed.map((entry) => entry.startMinutes).sort((x, y) => x - y);
    // The second lesson starts five minutes after the first ends, as the corridor says, and no earlier.
    expect(starts[1]! - (starts[0]! + 60)).toBe(5);
  });

  it('are the points of the school: the lessons\' starts and ends, the meals, the closed hours, the frame', () => {
    const data = { ...base.data, lessons: [lessonOf('x', 'c1', 1, 495)], sittings: [{ studentGroupId: 'c1', dayOfWeek: 1, startMinutes: 700, endMinutes: 730 }], constraints: [closed('TEACHER', 'T', 1, 600, 640)], frames: [{ min: 7, max: 9, day: null, start: 480, end: 900 }] };
    expect(pointsOf(data, { fromMinutes: 480, toMinutes: 900 })).toEqual([480, 495, 555, 600, 640, 700, 730, 900]);
  });

  it('has, where a ramtid writes minutes between lessons, the first start after a lesson and the last before it (g681)', () => {
    const data = { ...base.data, lessons: [lessonOf('x', 'c1', 1, 495)], sittings: [], constraints: [], frames: [{ min: 7, max: 9, day: null, start: 480, end: 900, changeover: 5 }] };
    // The lesson is 08:15-09:15: 09:20 after it, 08:10 before it, beside the points it has anyway.
    expect(pointsOf(data, { fromMinutes: 480, toMinutes: 900 })).toEqual([480, 490, 495, 555, 560, 900]);
  });

  it('lays no brick where its own ombyte, dusch or marginal cross the day\u2019s edge: the earliest start has the ombyte after 08:00, and the latest ends with dusch and marginal by 18:00 (g695)', async () => {
    const posts = [{ studentGroupId: 'c1', subjectId: 's1', blockId: null, minutesBefore: 10, minutesAfter: 20, distribution: { maxLessonsPerDay: null, minDaysBetween: null } }];
    const frames = [{ min: 1, max: 9, day: null, start: 480, end: 1080, changeover: 5 }];
    const world = worldWith({ posts, frames });
    const early = await planFill(world, [brickOf('a', 'c1', 'tA')], { days: [1], fromMinutes: 480, toMinutes: 1080 }, options({ stepMinutes: 5 }));
    expect(early.placed.map((entry) => entry.startMinutes)).toEqual([490]);
    // From 16:40 on, a start of an hour leaves less than the dusch and the marginal (25 minutes) before 18:00: none is free.
    const late = await planFill(world, [brickOf('b', 'c1', 'tB')], { days: [1], fromMinutes: 1000, toMinutes: 1080 }, options({ stepMinutes: 5 }));
    expect(late.placed).toEqual([]);
    expect(late.left.map((entry) => entry.reason)).toEqual(['NO_FREE_START']);
  });

  it('takes the standing lesson\u2019s own minutes after it and the brick\u2019s own before it, where the stages write different ones (g681 F9)', () => {
    const rosters = { ...base.data.rosters, gradeOfGroup: new Map([['c1', 7], ['c2', 8]]) };
    const frames = [{ min: 7, max: 7, day: null, start: 480, end: 900, changeover: 10 }, { min: 8, max: 9, day: null, start: 480, end: 900, changeover: 5 }];
    const data = { ...base.data, rosters, lessons: [lessonOf('x', 'c2', 1, 600)], sittings: [], constraints: [], frames };
    // 10:00-11:00 of an eighth grader (5 minutes after): 11:05 after it. A brick of a seventh grade (10 minutes after) ends by 09:50, and 11:10 is no point of anything.
    expect(pointsOf(data, { fromMinutes: 480, toMinutes: 900 }, ['c1'])).toEqual([480, 590, 600, 660, 665, 900]);
  });

  it('are the days and the hours the frames give: a school with no frame asks the weekdays, seven to eighteen', () => {
    expect(windowOfFrames({ ...base.data, frames: [] })).toEqual({ days: [1, 2, 3, 4, 5], fromMinutes: 420, toMinutes: 1080 });
    expect(windowOfFrames({ ...base.data, frames: [{ min: 7, max: 9, day: 2, start: 500, end: 800 }, { min: 7, max: 9, day: 4, start: 480, end: 900 }] })).toEqual({ days: [2, 4], fromMinutes: 480, toMinutes: 900 });
  });
});

describe('a shared room and whether it is open (g698 M-3, fc21)', () => {
  it('is asked of a single brick as any other room is: a shared hall shut until 10:00 takes it at 10:00 and not before', async () => {
    const hall: RoomFact = { id: 'hall', name: 'Hallen', capacity: 60, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null, building: null };
    const shut = { resourceType: 'ROOM', userId: null, roomId: 'hall', studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: 480, endMinutes: 600 } as SwapData['constraints'][number];
    const world: FillWorld = { ...worldWith({ constraints: [shut] }, [hall]), sharedRooms: new Set(['hall']) };
    const plan = await planFill(world, [brickOf('a', 'c1', 'T1')], { days: [1], fromMinutes: 480, toMinutes: 660 }, options());
    expect(plan.placed.map((entry) => [entry.startMinutes, entry.roomId])).toEqual([[600, 'hall']]);
  });
});
