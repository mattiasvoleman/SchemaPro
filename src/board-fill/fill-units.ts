import { gradeSpanOf } from '../optimization/room-eligibility';
import type { SwapLesson } from '../swaps/swap-types';
import { layCard, type CardOptions } from './fill-cards';
import { pointsOf, type FillBrick, type FillPlaced, type FillWorld } from './fill-plan';

/*
 * LÄGG DET SOM GÅR, GRUPPÄMNEN ÅRSKURSVIS (E14): the groups a subject has in one year, whose pupils are drawn from several classes, are laid as ONE unit, a lesson for each group at the
 * same time, and not one group at a time.
 *
 * WHY. A group of pupils drawn from three classes takes a pupil out of each class at once. Laid one group at a time, the planner puts a subject's six groups on six different times, and every
 * one of them is a time the year's other lessons cannot have for the pupils in it: the year runs out of times that are free for everyone, and what is left over is the groups of the last subjects.
 * Laid together, the same six groups take one time, as a school lays them (the groups of a subject run in parallel because they share no pupil). This is the planner's own old step, a card
 * (fill-cards.ts: a lesson for each member at one start, every member passing the prune, a room of its own for each), without the part that makes a block's card whole or nothing: a block
 * is the generation's to refuse when it is partly locked, a year's groups of a subject are not, so a unit that cannot be laid whole is laid in halves, and what cannot be laid in halves is
 * left to the one-by-one step (planFill), which lays it around what stands.
 *
 * WHICH GROUPS. A TEACHING_GROUP (not a half, not a group that replaces a subject) that has pupils from at least two classes of one year, with a lesson to lay among the bricks asked; the
 * groups of one subject, one year and one length, taken in turn while they share no pupil and no teacher with one already taken. A brick of a group with others lessons shared (`extraGroupIds`)
 * is nobody's unit. The cards are the k-th lesson of each group taken, as many as the group with the fewest has; what is more is left over.
 *
 * Pure, as fill-cards.ts: no database and no clock of its own. The caller lays the single bricks after it, with the standing lessons this returns in the world.
 */

export interface UnitPlan {
  /** The lessons the units laid, in the order they were laid. */
  placed: FillPlaced[];
  /** The same as locked lessons, for the world the single bricks are laid in. */
  standing: SwapLesson[];
  /** The bricks no unit laid, in the order they came: the single bricks' (planFill). */
  singles: FillBrick[];
  stats: { families: number; cards: number; cardsLaid: number; split: number; bricksInCards: number; ms: number };
}

interface Window {
  days: readonly number[];
  fromMinutes: number;
  toMinutes: number;
}

const lengthOf = (brick: FillBrick): number => brick.lesson.endMinutes - brick.lesson.startMinutes;
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A year's groups of a subject, and the lessons each is to be laid with: what a card is cut from. */
export interface UnitFamily {
  key: string;
  /** Each member group's bricks, in the order they came. All members have as many as the fewest has. */
  members: FillBrick[][];
}

/** The families among the bricks, and not the bricks that are none's: the groups a subject has in one year with pupils from several classes that can stand at one time. */
export function unitFamiliesOf(world: FillWorld, bricks: readonly FillBrick[]): UnitFamily[] {
  const { rosters, groups } = world.data;
  const kindOf = new Map(groups.map((group) => [group.id, group]));
  const eligible = new Map<string, boolean>();
  const gradeOf = new Map<string, number | null>();
  const isUnitGroup = (groupId: string): boolean => {
    const known = eligible.get(groupId);
    if (known !== undefined) return known;
    const group = kindOf.get(groupId);
    const members = rosters.membersByGroup.get(groupId);
    let ok = group !== undefined && group.kind === 'TEACHING_GROUP' && group.halfOfId === null && group.replacesSubjectId === null && members !== undefined && members.size > 0;
    if (ok) {
      const classes = new Set<string>();
      for (const pupil of members!) {
        const home = rosters.homeClassOf.get(pupil);
        if (home) classes.add(home);
      }
      const span = gradeSpanOf(rosters, [groupId]);
      ok = classes.size >= 2 && span !== null && span.min === span.max;
      gradeOf.set(groupId, ok ? span!.min : null);
    }
    eligible.set(groupId, ok);
    return ok;
  };

  const byFamily = new Map<string, Map<string, FillBrick[]>>();
  for (const brick of bricks) {
    const groupId = brick.lesson.studentGroupId;
    if (brick.lesson.extraGroupIds.length > 0 || !isUnitGroup(groupId)) continue;
    const key = `${brick.lesson.subjectId}|${gradeOf.get(groupId)}|${lengthOf(brick)}`;
    const family = byFamily.get(key) ?? new Map<string, FillBrick[]>();
    family.set(groupId, [...(family.get(groupId) ?? []), brick]);
    byFamily.set(key, family);
  }

  const families: UnitFamily[] = [];
  for (const [key, own] of [...byFamily].sort(([a], [b]) => order(a, b))) {
    // The groups with the most lessons first, then by name: a group that is left out is the one with the fewest to lay.
    const candidates = [...own].sort(([a, first], [b, second]) => second.length - first.length || order(a, b));
    const taken: Array<{ groupId: string; bricks: FillBrick[] }> = [];
    const pupils = new Set<string>();
    const teachers = new Set<string>();
    for (const [groupId, list] of candidates) {
      const members = rosters.membersByGroup.get(groupId)!;
      const people = list.flatMap((brick) => [brick.lesson.teacherId, brick.lesson.coTeacherId]).filter((id): id is string => id !== null);
      if ([...members].some((pupil) => pupils.has(pupil)) || people.some((id) => teachers.has(id))) continue;
      for (const pupil of members) pupils.add(pupil);
      for (const id of people) teachers.add(id);
      taken.push({ groupId, bricks: list });
    }
    if (taken.length < 2) continue;
    const cards = Math.min(...taken.map((entry) => entry.bricks.length));
    families.push({ key, members: taken.map((entry) => entry.bricks.slice(0, cards)) });
  }
  return families;
}

/**
 * Lays the units: for each family the cards, the biggest family first. A card that cannot be laid whole is laid in two halves (the members in the order they stand, cut in the middle),
 * each half the same way, until a half is one brick, which is the single step's. Nothing is left over by this: what it did not lay comes back in `singles`.
 */
export async function planUnits(world: FillWorld, bricks: readonly FillBrick[], window: Window, options: CardOptions): Promise<UnitPlan> {
  const now = options.now ?? Date.now;
  const began = now();
  const points = options.starts === 'POINTS' ? pointsOf(world.data, window) : null;
  const families = unitFamiliesOf(world, bricks).sort((a, b) => b.members.length - a.members.length || lengthOf(b.members[0]![0]!) - lengthOf(a.members[0]![0]!) || order(a.key, b.key));
  const stats: UnitPlan['stats'] = { families: families.length, cards: 0, cardsLaid: 0, split: 0, bricksInCards: 0, ms: 0 };
  const placed: FillPlaced[] = [];
  const standing: SwapLesson[] = [];
  const timeIsOut = (): boolean => options.budgetMs !== undefined && now() - began > options.budgetMs;

  /** One card of members: laid whole, or in halves. */
  const lay = async (members: readonly FillBrick[]): Promise<void> => {
    if (members.length < 2 || timeIsOut()) return;
    const outcome = await layCard(world, { blockId: 'unit', bricks: members }, standing, [], window, points, options);
    if (!('reason' in outcome)) {
      placed.push(...outcome.placed);
      standing.push(...outcome.lessons);
      options.onPlaced?.(outcome.placed);
      stats.cardsLaid += 1;
      stats.bricksInCards += members.length;
      return;
    }
    if (outcome.reason === 'TIME' || members.length === 2) return;
    stats.split += 1;
    const middle = Math.ceil(members.length / 2);
    await lay(members.slice(0, middle));
    await lay(members.slice(middle));
  };

  for (const family of families) {
    const cards = family.members[0]!.length;
    stats.cards += cards;
    for (let at = 0; at < cards; at += 1) await lay(family.members.map((list) => list[at]!));
  }
  const laidKeys = new Set(placed.map((entry) => entry.brick.key));
  stats.ms = now() - began;
  return { placed, standing, singles: bricks.filter((brick) => !laidKeys.has(brick.key)), stats };
}
