import { costOf, prepare, probeAt, roomsByFit, type PossibleSubject, type RoomFact } from '../calendar/possible-times';
import { gradeSpanOf } from '../optimization/room-eligibility';
import { createBreather, type Breathe } from '../common/breather';
import { SwapContext } from '../swaps/swap-context';
import type { SoftCost, SwapLesson, SwapUnit } from '../swaps/swap-types';
import { beside, laid, roomsFor, worldWith, type CardOptions } from './fill-cards';
import { addLessonPoints, pointsOf, startTimesOf, type FillBrick, type FillLeftReason, type FillPlaced, type FillWorld } from './fill-plan';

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

export interface UnitOptions extends CardOptions {
  /** As FillOptions.growStarts: a unit laid is a start for the units after it. Absent: no. */
  growStarts?: boolean;
}

export interface UnitPlan {
  /** The lessons the units laid, in the order they were laid. */
  placed: FillPlaced[];
  /** The same as locked lessons, for the world the single bricks are laid in. */
  standing: SwapLesson[];
  /** The bricks no unit laid, in the order they came: the single bricks' (planFill). */
  singles: FillBrick[];
  stats: { families: number; cards: number; cardsLaid: number; partial: number; bricksInCards: number; ms: number; /** Why a card (or half) was not laid whole, by reason, counted per attempt. */ refused: Record<string, number> };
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
    // One subject, one year, one length and the same weeks: a lesson of the autumn term is no card's partner of a spring term's, nor one of the odd weeks of the even.
    const key = `${brick.lesson.subjectId}|${gradeOf.get(groupId)}|${lengthOf(brick)}|${brick.lesson.recurrence}|${brick.lesson.startDate ?? ''}|${brick.lesson.endDate ?? ''}`;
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

interface UnitTime {
  dayOfWeek: number;
  startMinutes: number;
  /** The members (indices into the asked members) that stand at this time, each with its room. */
  at: number[];
  rooms: Array<string | null>;
  score: number;
  scores: number[];
  costs: SoftCost[][];
}

/**
 * The most members of a unit that can stand at one time, at the best such time: each passes the prune (probeAt) at it, each has a room of its own that holds, and they do not clash with each
 * other. The times with the most members first, a tie to the lowest cost summed over them, then the earlier. When no time holds two, why: NO_ROOM when the prune lets two through and no rooms
 * hold them, else NO_FREE_START. The judge is asked about the best times, a whole set of lessons at a time.
 */
async function layUnit(
  world: FillWorld,
  members: readonly FillBrick[],
  standing: readonly SwapLesson[],
  window: Window,
  points: readonly number[] | null,
  options: CardOptions,
  breathe: Breathe,
): Promise<{ placed: FillPlaced[]; lessons: SwapLesson[]; laidMembers: FillBrick[] } | { reason: FillLeftReason }> {
  const possible = worldWith(world, standing, members.map((brick) => brick.lesson));
  const asked = members.map((brick) => {
    const subject: PossibleSubject = { unit: possible.context.unitOf.get(brick.lesson.id) as SwapUnit, lesson: brick.lesson, unplaced: true };
    const needs = possible.needsOf(brick.lesson);
    const allowed: readonly RoomFact[] = needs === null ? [] : roomsByFit(possible.rooms, needs, undefined, possible.lockedRoomsOf?.(brick.lesson, needs) ?? null);
    return { brick, subject, prepared: prepare(possible, subject), allowed };
  });
  const length = lengthOf(members[0]!);
  const times: UnitTime[] = [];
  let withoutRooms = 0;
  for (const dayOfWeek of window.days) {
    for (const startMinutes of startTimesOf(points, window, options.stepMinutes, length)) {
      await breathe();
      const fit = asked.map((_, index) => index).filter((index) => probeAt(possible, asked[index]!.subject, asked[index]!.prepared, dayOfWeek, startMinutes).kind === 'CANDIDATE');
      if (fit.length < 2) continue;
      const to = { dayOfWeek, startMinutes, endMinutes: startMinutes + length };
      const free = new Map<number, Array<string | null>>();
      for (const index of fit) {
        const member = asked[index]!;
        free.set(
          index,
          member.allowed.length === 0
            ? [null]
            : member.allowed
                .filter((room) => {
                  const landing = { lesson: { ...member.brick.lesson, roomId: room.id }, to };
                  const way = possible.context.inTheWay(landing, new Set(), true);
                  return way.lessons.length === 0 && way.closures.length === 0 && possible.context.boardRefusal(landing) === null;
                })
                .map((room) => room.id),
        );
      }
      // Those with no room are left out; of the rest, the one with the fewest rooms is left out until the rest can have a room each.
      let at = fit.filter((index) => free.get(index)!.length > 0);
      let rooms: Array<string | null> | null = null;
      while (at.length >= 2 && (rooms = roomsFor(possible, at.map((index) => free.get(index)!))) === null) {
        const fewest = at.reduce((least, index) => (free.get(index)!.length < free.get(least)!.length ? index : least), at[0]!);
        at = at.filter((index) => index !== fewest);
      }
      if (at.length < 2 || rooms === null) {
        withoutRooms += 1;
        continue;
      }
      const costed = at.map((index, place) => costOf(possible, asked[index]!.subject, { dayOfWeek, startMinutes, rooms: new Map([[asked[index]!.brick.lesson.id, rooms![place]!]]), roomChanged: false }));
      times.push({ dayOfWeek, startMinutes, at, rooms, score: costed.reduce((sum, entry) => sum + entry.score, 0), scores: costed.map((entry) => entry.score), costs: costed.map((entry) => entry.costs) });
    }
  }
  if (times.length === 0) return { reason: withoutRooms > 0 ? 'NO_ROOM' : 'NO_FREE_START' };
  times.sort((a, b) => b.at.length - a.at.length || a.score - b.score || a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes);
  let tried = 0;
  for (const time of times) {
    await breathe();
    if (tried >= (options.judgeTries ?? 6)) break;
    const chosen = time.at.map((index) => asked[index]!.brick);
    const lessons = chosen.map((brick, place) => laid(brick, time.dayOfWeek, time.startMinutes, time.rooms[place]!));
    // Members that stand in one another's way at this time (a teacher or a pupil in two of them) are no unit: the next time.
    if (!beside(world, standing, lessons)) continue;
    tried += 1;
    const placed: FillPlaced[] = chosen.map((brick, place) => ({
      brick,
      dayOfWeek: time.dayOfWeek,
      startMinutes: time.startMinutes,
      endMinutes: time.startMinutes + length,
      roomId: time.rooms[place]!,
      score: time.scores[place]!,
      costs: time.costs[place]!,
      freeStarts: times.length,
      rank: tried,
    }));
    if (options.judge && !(await options.judge(placed.map(({ brick, dayOfWeek, startMinutes, endMinutes, roomId }) => ({ brick, dayOfWeek, startMinutes, endMinutes, roomId })), []))) continue;
    return { placed, lessons, laidMembers: chosen };
  }
  return { reason: tried === 0 ? 'NO_FREE_START' : 'JUDGE' };
}

/**
 * Lays the units: for each family the cards, the biggest family first. A card is laid by as many of its members as can stand at one time (the best such time), and what is left of it by as
 * many of the rest as can stand at another, and so on until fewer than two are left. Nothing is left over by this: what it did not lay comes back in `singles`.
 */
export async function planUnits(world: FillWorld, bricks: readonly FillBrick[], window: Window, options: UnitOptions): Promise<UnitPlan> {
  const now = options.now ?? Date.now;
  const breathe = options.breathe ?? createBreather();
  const began = now();
  let points = options.starts === 'POINTS' ? pointsOf(world.data, window) : null;
  // Building a context of a big week takes tens of milliseconds, and so do the points: a turn between them.
  await breathe();
  // With `growStarts` (as planFill's): a unit laid is a point for the units after it.
  const pointSet = points !== null && options.growStarts ? new Set(points) : null;
  const corridors = pointSet !== null ? new SwapContext(world.data) : null;
  const corridorsBefore = corridors !== null ? [...new Set(bricks.map((brick) => corridors.corridorOfGroup(brick.lesson.studentGroupId)))] : [];
  await breathe();
  const families = unitFamiliesOf(world, bricks).sort((a, b) => b.members.length - a.members.length || lengthOf(b.members[0]![0]!) - lengthOf(a.members[0]![0]!) || order(a.key, b.key));
  const stats: UnitPlan['stats'] = { families: families.length, cards: 0, cardsLaid: 0, partial: 0, bricksInCards: 0, ms: 0, refused: {} };
  const placed: FillPlaced[] = [];
  const standing: SwapLesson[] = [];
  const timeIsOut = (): boolean => options.budgetMs !== undefined && now() - began > options.budgetMs;

  for (const family of families) {
    const cards = family.members[0]!.length;
    stats.cards += cards;
    for (let at = 0; at < cards; at += 1) {
      let rest: readonly FillBrick[] = family.members.map((list) => list[at]!);
      const cardSize = rest.length;
      while (rest.length >= 2 && !timeIsOut()) {
        await breathe();
        const outcome = await layUnit(world, rest, standing, window, points, options, breathe);
        if ('reason' in outcome) {
          stats.refused[outcome.reason] = (stats.refused[outcome.reason] ?? 0) + 1;
          break;
        }
        placed.push(...outcome.placed);
        standing.push(...outcome.lessons);
        if (pointSet !== null && corridors !== null) {
          let grew = false;
          for (const lesson of outcome.lessons) grew = addLessonPoints(pointSet, lesson, window, corridors.corridorOfGroup(lesson.studentGroupId), corridorsBefore) || grew;
          if (grew) points = [...pointSet].sort((a, b) => a - b);
        }
        options.onPlaced?.(outcome.placed);
        stats.cardsLaid += 1;
        stats.bricksInCards += outcome.laidMembers.length;
        if (outcome.laidMembers.length < cardSize) stats.partial += 1;
        rest = rest.filter((brick) => !outcome.laidMembers.includes(brick));
      }
    }
  }
  const laidKeys = new Set(placed.map((entry) => entry.brick.key));
  stats.ms = now() - began;
  return { placed, standing, singles: bricks.filter((brick) => !laidKeys.has(brick.key)), stats };
}
