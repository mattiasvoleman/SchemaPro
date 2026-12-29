import { makeWorld } from '../swaps/__fixtures__/swap-world';
import { SwapContext } from '../swaps/swap-context';
import type { SwapData } from '../swaps/swap-snapshot';
import type { SwapLesson } from '../swaps/swap-types';
import { planFill, type FillBrick, type FillCandidate, type FillOptions, type FillWorld } from './fill-plan';
import { planSingles, standingOf } from './fill-rast';

/*
 * LÄGG FÖRST, LAGA SEDAN (L2c): a class whose förmiddagsrast (10:00–10:20) asks for a lesson before it, lessons of an hour on the hour from 08:00 to 14:00. Each world is small enough that
 * what must happen is read off it: who is free when, and so which brick can be moved before the rast and which cannot.
 */

const base = makeWorld({ seed: 5, classes: 2, perClass: 0 });
const RAST = { name: 'Rasten', minGradeLevel: 7, maxGradeLevel: 7, dayOfWeek: null, startTime: new Date(Date.UTC(1970, 0, 1, 10, 0)), endTime: new Date(Date.UTC(1970, 0, 1, 10, 20)) };
const ASKS = { ...RAST, requiresLessonBefore: true };
const WINDOW = { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 840 };

const lessonOf = (id: string, teacherId: string, day: number, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: 'Matematik',
  studentGroupId: 'c1',
  groupName: 'C1',
  teacherId,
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

const brickOf = (key: string, teacherId: string): FillBrick => ({ key, lesson: lessonOf(`fill:${key}`, teacherId, 1, 0, { endMinutes: 60, isGenerated: false }) });

const closed = (teacherId: string, day: number, start = 480, end = 840): SwapData['constraints'][number] => ({
  resourceType: 'TEACHER',
  userId: teacherId,
  roomId: null,
  studentGroupId: null,
  minGradeLevel: null,
  maxGradeLevel: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: end,
});

/** The teacher is free on `day` from 11:00 (after the rast) and at no other time of the week. */
const onlyAfterTheRast = (teacherId: string, day: number): SwapData['constraints'] => [...[1, 2, 3, 4, 5].filter((other) => other !== day).map((other) => closed(teacherId, other)), closed(teacherId, day, 480, 660)];

function worldWith(data: Partial<SwapData>): FillWorld {
  return { data: { ...base.data, lessons: [], posts: [], lunch: null, rasts: [ASKS], ...data }, rooms: [], wishes: [], needsOf: () => null, closedWeeks: null, sharedRooms: new Set() };
}

/** planSingles as the service calls it: the lessons laid are told to what stands, and the repair tells it of what it takes up and puts down. */
async function run(world: FillWorld, bricks: FillBrick[], over: Partial<FillOptions & { budgetMs: number }> = {}) {
  const standing = new Map<string, SwapLesson>();
  const add = (lesson: SwapLesson): void => {
    expect(standing.has(lesson.id)).toBe(false);
    standing.set(lesson.id, lesson);
  };
  const remove = (lesson: SwapLesson): void => {
    expect(standing.get(lesson.id)).toEqual(lesson);
    standing.delete(lesson.id);
  };
  const plan = await planSingles(world, bricks, WINDOW, { order: 'FEWEST', choice: 'EARLIEST', stepMinutes: 60, budgetMs: 60_000, onPlaced: (entry) => add(standingOf(entry)), ...over }, { add, remove });
  // What the judge is left with is what the plan lays, each where the plan says.
  expect([...standing.values()].sort((a, b) => a.id.localeCompare(b.id))).toEqual(plan.placed.map(standingOf).sort((a, b) => a.id.localeCompare(b.id)));
  // Every brick once: laid or left.
  expect([...plan.placed, ...plan.left].map((entry) => entry.brick.key).sort()).toEqual(bricks.map((brick) => brick.key).sort());
  return plan;
}

const laid = (plan: Awaited<ReturnType<typeof run>>): Array<[string, number, number]> => plan.placed.map((entry) => [entry.brick.key, entry.dayOfWeek, entry.startMinutes] as [string, number, number]).sort();
const left = (plan: Awaited<ReturnType<typeof run>>): Array<[string, string]> => plan.left.map((entry) => [entry.brick.key, entry.reason] as [string, string]).sort();

/** No day of the finished proposal has come to lack its lesson before the rast. */
function holds(world: FillWorld, plan: Awaited<ReturnType<typeof run>>): boolean {
  const school = new SwapContext(world.data);
  return school.rastLosses(plan.placed.map((entry) => ({ lesson: entry.brick.lesson, to: { dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes } })), new Set()).length === 0;
}

describe('the single bricks of a school whose rast asks for a lesson before it', () => {
  // X can only be laid on Friday after the rast. Y is free all week, and is laid on Monday at 08:00 as the earliest.
  const friday = () => worldWith({ constraints: onlyAfterTheRast('A', 5) });
  const bricks = () => [brickOf('x', 'A'), brickOf('y', 'B')];

  it('lays a brick the requirement from the start would leave, by moving one of its own to before the rast', async () => {
    const fromTheStart = await planFill(friday(), bricks(), WINDOW, { order: 'FEWEST', choice: 'EARLIEST', stepMinutes: 60 });
    expect(fromTheStart.placed.map((entry) => entry.brick.key)).toEqual(['y']);

    const plan = await run(friday(), bricks());
    expect(laid(plan)).toEqual([
      ['x', 5, 660],
      ['y', 5, 480],
    ]);
    expect(plan.left).toEqual([]);
    expect(holds(friday(), plan)).toBe(true);
    // The teachers' days of both were weighed while laying, whatever became of the places.
    expect(plan.alsoCosted.map((brick) => brick.key).sort()).toEqual(['x', 'y']);
  });

  it('names, among the bricks it weighed, one the judge refused while laying and the second round never asked of the judge', async () => {
    // Z is free on Friday 08:00–09:00 alone and the judge refuses it there. The repair then moves Y into that hour, so the second round finds Z no free start and weighs nothing: the
    // teacher's day was still counted, and that read of their post is recorded (EMPLOYMENT) from this list.
    const world = worldWith({ constraints: [...onlyAfterTheRast('A', 5), ...[1, 2, 3, 4].map((day) => closed('Z', day)), closed('Z', 5, 540, 840)] });
    const plan = await run(world, [...bricks(), brickOf('z', 'Z')], { judge: async (candidate) => candidate.brick.key !== 'z' });
    expect(left(plan)).toEqual([['z', 'NO_FREE_START']]);
    expect(plan.alsoCosted.map((brick) => brick.key).sort()).toEqual(['x', 'y', 'z']);
  });

  it('gives the later brick back when nothing can be moved there, and asks it again with the requirement', async () => {
    const plan = await run(friday(), [brickOf('x', 'A')]);
    expect(plan.placed).toEqual([]);
    expect(left(plan)).toEqual([['x', 'NO_FREE_START']]);
    expect(plan.alsoCosted.map((brick) => brick.key)).toEqual(['x']);
  });

  it('never moves the school\'s own lessons, and counts nothing against a day that lacked the lesson before it was asked', async () => {
    // The class's own lesson on Monday could mend Friday, and is not moved; on Thursday the school has one after the rast with none before, which the proposal neither mends nor is held back by.
    const world = worldWith({ constraints: onlyAfterTheRast('A', 5), lessons: [lessonOf('own', 'C', 1, 480), lessonOf('late', 'D', 4, 720)] });
    const before = JSON.stringify(world.data.lessons);
    const plan = await run(world, [brickOf('x', 'A')]);
    expect(left(plan)).toEqual([['x', 'NO_FREE_START']]);
    expect(JSON.stringify(world.data.lessons)).toBe(before);
    const thursday = await run(worldWith({ constraints: onlyAfterTheRast('A', 4), lessons: world.data.lessons }), [brickOf('x', 'A')]);
    expect(laid(thursday)).toEqual([['x', 4, 660]]);
  });

  it('takes no move that leaves another day without its lesson', async () => {
    // Z can only be laid on Monday after the rast, and Y, the one brick that could go to Friday's morning, is Monday's lesson before it.
    const world = worldWith({ constraints: [...onlyAfterTheRast('A', 5), ...onlyAfterTheRast('E', 1)] });
    const plan = await run(world, [brickOf('x', 'A'), brickOf('y', 'B'), brickOf('z', 'E')]);
    expect(laid(plan)).toEqual([
      ['y', 1, 480],
      ['z', 1, 660],
    ]);
    expect(left(plan)).toEqual([['x', 'NO_FREE_START']]);
    expect(holds(world, plan)).toBe(true);
  });

  it('moves the day\'s own later brick to before the rast when it can go there', async () => {
    // x is kept from Friday's morning while the bricks are laid (the judge's word then), and not after: the one brick there is mends its own day.
    let refusals = 2;
    const plan = await run(worldWith({ constraints: [1, 2, 3, 4].map((day) => closed('A', day)) }), [brickOf('x', 'A')], {
      judge: async (candidate) => !(candidate.startMinutes < 620 && refusals-- > 0),
    });
    expect(laid(plan)).toEqual([['x', 5, 480]]);
    // Moved, and not laid anew: it keeps what was said of how hard it was to place (the third start it was asked on).
    expect(plan.placed[0]!.rank).toBe(3);
  });

  it('tries no more bricks once the repair\'s time has passed, though one of them would have mended the day', async () => {
    let clock = 0;
    // p is laid before q, so it is the first tried on Friday.
    const plan = await run(friday(), [brickOf('x', 'A'), brickOf('p', 'B'), brickOf('q', 'C')], {
      budgetMs: 1000,
      now: () => clock,
      judge: async (candidate) => {
        if (candidate.brick.key !== 'p' || candidate.dayOfWeek !== 5) return true;
        clock += 5000;
        return false;
      },
    });
    expect(laid(plan)).toEqual([
      ['p', 1, 480],
      ['q', 1, 540],
    ]);
    expect(left(plan)).toEqual([['x', 'TIME']]);
  });

  it('stops laying at half the proposal\'s time, so that the repair has its own', async () => {
    // 150 ms a question: four bricks are laid before half of 1 000 is passed, the repair moves one of them, and the fifth is laid in the filling again.
    let clock = 0;
    const plan = await run(friday(), [brickOf('x', 'A'), brickOf('p', 'B'), brickOf('q', 'C'), brickOf('r', 'D'), brickOf('s', 'E')], {
      budgetMs: 1000,
      now: () => clock,
      judge: async () => {
        clock += 150;
        return true;
      },
    });
    expect(plan.left).toEqual([]);
    expect(laid(plan).find(([key]) => key === 'x')).toEqual(['x', 5, 660]);
    expect(holds(friday(), plan)).toBe(true);
  });

  it('takes no move that mends only some of the weeks', async () => {
    // Y runs the odd weeks: on Friday morning it would leave the even weeks without their lesson before the rast, so it stays where it was laid.
    const odd: FillBrick = { key: 'y', lesson: { ...brickOf('y', 'B').lesson, recurrence: 'ODD_WEEKS' } };
    const plan = await run(friday(), [brickOf('x', 'A'), odd]);
    expect(laid(plan)).toEqual([['y', 1, 480]]);
    expect(left(plan)).toEqual([['x', 'NO_FREE_START']]);
  });

  it('asks the judge about the new place, and gives the later brick back when it says no', async () => {
    const asked: FillCandidate[] = [];
    const plan = await run(friday(), bricks(), {
      judge: async (candidate) => {
        asked.push(candidate);
        return !(candidate.brick.key === 'y' && candidate.dayOfWeek === 5);
      },
    });
    expect(asked.some((candidate) => candidate.brick.key === 'y' && candidate.dayOfWeek === 5 && candidate.startMinutes === 480)).toBe(true);
    expect(laid(plan)).toEqual([['y', 1, 480]]);
    expect(left(plan)).toEqual([['x', 'NO_FREE_START']]);
  });

  it('holds the requirement when the time to repair is out', async () => {
    // Every question to the judge takes 400 ms of a proposal of 1 000: the two bricks are laid, and the repair's 650 are gone before it starts.
    let clock = 0;
    const plan = await run(friday(), bricks(), {
      budgetMs: 1000,
      now: () => clock,
      judge: async () => {
        clock += 400;
        return true;
      },
    });
    expect(laid(plan)).toEqual([['y', 1, 480]]);
    expect(left(plan)).toEqual([['x', 'NO_FREE_START']]);
    expect(holds(friday(), plan)).toBe(true);
  });

  it('keeps what the laying said and tells the given back as not reached when the proposal\'s time is spent', async () => {
    let clock = 0;
    const world = worldWith({ constraints: [...onlyAfterTheRast('A', 5), ...onlyAfterTheRast('N', 4)] });
    const plan = await run(world, [brickOf('x', 'A'), brickOf('n', 'N')], {
      budgetMs: 1000,
      now: () => clock,
      judge: async (candidate) => {
        if (candidate.brick.key !== 'x') return false;
        clock += 2000;
        return true;
      },
    });
    // n was refused by the judge while laying, x laid and given back with no time left to ask it again.
    expect(plan.placed).toEqual([]);
    expect(left(plan)).toEqual([
      ['n', 'JUDGE'],
      ['x', 'TIME'],
    ]);
  });

  it('plans a school that asks nothing as the planner alone does: the same places, the same questions, nothing taken up again', async () => {
    for (const rasts of [[RAST], []]) {
      const world = worldWith({ rasts, constraints: onlyAfterTheRast('A', 5) });
      const asked: string[][] = [[], []];
      const judgeInto = (list: string[]) => async (candidate: FillCandidate) => {
        list.push(`${candidate.brick.key}|${candidate.dayOfWeek}|${candidate.startMinutes}`);
        return !(candidate.brick.key === 'y' && candidate.startMinutes === 480);
      };
      const options = { order: 'FEWEST', choice: 'KEEP_OPEN', stepMinutes: 60, budgetMs: 60_000 } as const;
      const alone = await planFill(world, bricks(), WINDOW, { ...options, judge: judgeInto(asked[0]!) });
      const standing = { add: jest.fn(), remove: jest.fn() };
      const through = await planSingles(world, bricks(), WINDOW, { ...options, judge: judgeInto(asked[1]!) }, standing);
      expect(through.placed).toEqual(alone.placed);
      expect(through.left).toEqual(alone.left);
      expect(through.alsoCosted).toEqual([]);
      expect(through.stats.worlds).toBe(alone.stats.worlds);
      expect(through.stats.orderingProbes).toBe(alone.stats.orderingProbes);
      expect(asked[1]).toEqual(asked[0]);
      expect(standing.add).not.toHaveBeenCalled();
      expect(standing.remove).not.toHaveBeenCalled();
    }
  });
});
