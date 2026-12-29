import { asksALessonBefore } from '../calendar/board-rast-before';
import { createBreather } from '../common/breather';
import { SwapContext, type RastLoss, type WeekLanding } from '../swaps/swap-context';
import type { SwapLesson } from '../swaps/swap-types';
import { planFill, type FillBrick, type FillLeft, type FillOptions, type FillPlaced, type FillPlan, type FillWorld } from './fill-plan';

/*
 * LÄGG FÖRST, LAGA SEDAN (L2c): the single bricks of a school whose rast asks for a lesson before it. On a day with no lesson yet such a rast shuts every time after it, so a planner that
 * holds it from the first brick fills the mornings in the order the bricks come and leaves bricks it would have laid (the provskola's week: 501 of 724 laid with the requirement on its
 * förmiddagsrast, 557 without). Instead the bricks are laid without it, each day that came to lack the lesson is repaired by moving a brick of the proposal's own to before the rast, the day's
 * later bricks go back where no brick can be moved there, and what is not laid is asked again with the requirement. So every proposal holds it, whatever the time allowed.
 *
 * The school's own lessons are never moved, nor the cards and units laid before the single bricks (they were laid with the requirement, and no single brick can take their lesson from them).
 * A school whose rasts ask for nothing is planned as before: one call of the planner, with the world and the options it was given.
 */

/** The shares of the proposal's time: laying may take the first half, repairing may reach this much further, and filling again has what is left. A step that is done early leaves its time to the next. */
export const LAY_SHARE = 0.5;
export const REPAIR_SHARE = 0.15;

/** What stands of the proposal's single bricks, as the judge reads it (FillReads): the repair tells it of each brick it takes up and puts down. */
export interface FillStanding {
  add(lesson: SwapLesson): void;
  remove(lesson: SwapLesson): void;
}

export interface SinglesPlan extends FillPlan {
  /** Bricks that were tried in a step whose answer did not stand, their teachers' days weighed for it: the read of their posts is recorded with the rest. */
  alsoCosted: FillBrick[];
}

/** A laid brick as the lesson it is while the proposal stands. */
export const standingOf = (entry: FillPlaced): SwapLesson => ({
  ...entry.brick.lesson,
  dayOfWeek: entry.dayOfWeek,
  startMinutes: entry.startMinutes,
  endMinutes: entry.endMinutes,
  roomId: entry.roomId,
  isLocked: true,
  isGenerated: false,
});

const landingOf = (entry: FillPlaced): WeekLanding => ({ lesson: entry.brick.lesson, to: { dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes } });

const lossKey = (loss: RastLoss): string => `${loss.groupId}|${loss.dayOfWeek}|${loss.stretch.after}`;

const costed = (entry: FillLeft): boolean => entry.reason === 'JUDGE' || (entry.reason === 'TIME' && entry.freeStarts >= 0);

const statsOf = (stats: FillPlan['stats'], more: FillPlan['stats']): FillPlan['stats'] => ({
  bricks: stats.bricks,
  worlds: stats.worlds + more.worlds,
  elapsedMs: stats.elapsedMs + more.elapsedMs,
  worldMs: stats.worldMs + more.worldMs,
  probeMs: stats.probeMs + more.probeMs,
  costMs: stats.costMs + more.costMs,
  judgeMs: stats.judgeMs + more.judgeMs,
  orderingProbes: stats.orderingProbes + more.orderingProbes,
});

/**
 * planFill for the single bricks of a proposal. `standing` is told of what the repair takes up and puts down; what is laid it hears of through `options.onPlaced`, as with planFill alone.
 */
export async function planSingles(
  world: FillWorld,
  bricks: readonly FillBrick[],
  window: { days: readonly number[]; fromMinutes: number; toMinutes: number },
  options: FillOptions & { budgetMs: number },
  standing: FillStanding,
): Promise<SinglesPlan> {
  const rasts = world.data.rasts;
  if (!asksALessonBefore(rasts) || options.budgetMs <= 0) return { ...(await planFill(world, bricks, window, options)), alsoCosted: [] };
  const now = options.now ?? Date.now;
  const began = now();

  const relaxed: FillWorld = { ...world, data: { ...world.data, rasts: rasts!.map((rast) => ({ ...rast, requiresLessonBefore: false })) } };
  const first = await planFill(relaxed, bricks, window, { ...options, budgetMs: options.budgetMs * LAY_SHARE });
  const repaired = await repair(world, first.placed, options, standing, began + options.budgetMs * (LAY_SHARE + REPAIR_SHARE));

  const still = [...first.left.map((entry) => entry.brick), ...repaired.returned];
  const remaining = options.budgetMs - (now() - began);
  const around: FillWorld = { ...world, data: { ...world.data, lessons: [...world.data.lessons, ...repaired.placed.map(standingOf)] } };
  // With no time left the bricks keep what the laying said of them, and the ones given back were not reached.
  const again =
    remaining > 0 && still.length > 0
      ? await planFill(around, still, window, { ...options, budgetMs: remaining })
      : { placed: [] as FillPlaced[], left: [...first.left, ...repaired.returned.map((brick): FillLeft => ({ brick, reason: 'TIME', freeStarts: -1 }))], stats: null };

  let stats = statsOf(first.stats, repaired.stats);
  if (again.stats) stats = statsOf(stats, again.stats);
  return {
    placed: [...repaired.placed, ...again.placed],
    left: again.left,
    stats,
    alsoCosted: [...first.placed.map((entry) => entry.brick), ...first.left.filter(costed).map((entry) => entry.brick)],
  };
}

/**
 * Every day the laid bricks leave without its lesson before a rast is repaired: a brick of the day's later ones, else one of another day, is moved to before the rast, the move taken only when
 * it mends the day and breaks no other; where none can be, or the time is out, the day's later bricks are given back. Ends with no day lost: a loss is always a brick's that lies after the rast.
 */
async function repair(
  world: FillWorld,
  laid: readonly FillPlaced[],
  options: FillOptions,
  standing: FillStanding,
  deadline: number,
): Promise<{ placed: FillPlaced[]; returned: FillBrick[]; stats: FillPlan['stats'] }> {
  const now = options.now ?? Date.now;
  const breathe = options.breathe ?? createBreather();
  const placed = new Map(laid.map((entry) => [entry.brick.key, entry]));
  const returned: FillBrick[] = [];
  let stats: FillPlan['stats'] = { bricks: 0, worlds: 0, elapsedMs: 0, worldMs: 0, probeMs: 0, costMs: 0, judgeMs: 0, orderingProbes: 0 };
  // The school as the bricks came to it: what each loss is counted against.
  const school = new SwapContext(world.data, { closedWeeks: world.closedWeeks, sharedRooms: world.sharedRooms });
  const losses = (): RastLoss[] => school.rastLosses([...placed.values()].map(landingOf), new Set());
  const holds = (entry: FillPlaced, members: ReadonlySet<string>): boolean => [entry.brick.lesson.studentGroupId, ...entry.brick.lesson.extraGroupIds].some((id) => members.has(id));
  const later = (entry: FillPlaced, loss: RastLoss): boolean => entry.dayOfWeek === loss.dayOfWeek && entry.startMinutes >= loss.stretch.after;

  const moveBefore = async (target: RastLoss, open: readonly RastLoss[]): Promise<boolean> => {
    const members = school.sharersOf(target.groupId);
    const was = new Set(open.map(lossKey));
    const mine = [...placed.values()].filter((entry) => holds(entry, members));
    for (const entry of [...mine.filter((one) => later(one, target)), ...mine.filter((one) => one.dayOfWeek !== target.dayOfWeek)]) {
      if (now() >= deadline) return false;
      await breathe();
      standing.remove(standingOf(entry));
      const others = [...placed.values()].filter((one) => one !== entry).map(standingOf);
      const within = { days: [target.dayOfWeek], fromMinutes: target.stretch.from, toMinutes: target.stretch.to };
      const plan = await planFill({ ...world, data: { ...world.data, lessons: [...world.data.lessons, ...others] } }, [entry.brick], within, {
        ...options,
        order: 'LONGEST',
        budgetMs: undefined,
        onPlaced: undefined,
      });
      stats = statsOf(stats, plan.stats);
      const moved = plan.placed[0];
      if (moved) {
        // Where it was first laid says how hard it was to place: the free starts asked here are of one stretch of one day.
        const there = { ...moved, freeStarts: entry.freeStarts, rank: entry.rank };
        placed.set(entry.brick.key, there);
        const after = losses();
        if (after.every((loss) => was.has(lossKey(loss))) && !after.some((loss) => lossKey(loss) === lossKey(target))) {
          standing.add(standingOf(there));
          return true;
        }
        placed.set(entry.brick.key, entry);
      }
      standing.add(standingOf(entry));
    }
    return false;
  };

  for (let open = losses(); open.length > 0; open = losses()) {
    await breathe();
    const target = open[0]!;
    if (now() < deadline && (await moveBefore(target, open))) continue;
    const members = school.sharersOf(target.groupId);
    const back = [...placed.values()].filter((entry) => later(entry, target) && holds(entry, members));
    // A loss is brought by a brick after the rast (lossesBefore), so there is one to give back; without this a fault would turn here for ever.
    if (back.length === 0) throw new Error(`No brick to give back for a lost lesson before ${target.rast} (${lossKey(target)})`);
    for (const entry of back) {
      placed.delete(entry.brick.key);
      standing.remove(standingOf(entry));
      returned.push(entry.brick);
    }
  }
  return { placed: [...placed.values()], returned, stats };
}
