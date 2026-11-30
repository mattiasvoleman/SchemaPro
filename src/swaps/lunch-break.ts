import { ClassLunch, type ClassLunchRule, type ClassLunchWorld, type ClassWithoutBreak, type LunchLock, type PlacedMeal } from '../common/class-lunch';
import type { Rosters } from '../optimization/room-eligibility';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson, SwapSlot } from './swap-types';

/*
 * KLASSENS LUNCHRAST, AS THE BOARD'S RULE: the gateway's facts, read the way the engine reads them (common/class-lunch.ts is the arithmetic, held to the engine by an oracle).
 *
 * The board's LUNCH rule holds a lesson to the meals of its own groups as they lie (board-rules.ts). A lesson laid or moved by hand is a locked lesson, and the engine
 * refuses Generera when the locked lessons of the school leave a class no break in the lunch window, counting every group that shares a pupil with the class
 * (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK), and when a meal the school placed by hand lies on one of them (LUNCH_PLACEMENT_COLLIDES). This is that rule, asked of a landing:
 * the classes it leaves without a break that had one, and the placed meals it lies on. It is the same reason, LUNCH, so every road that already says LUNCH says it (the
 * judge, Möjliga tider, the swaps, Gör plats, Att lägga, Flera på en gång, Lägg det som går), and Lägg ändå stays what it is.
 *
 * WHICH LESSONS ARE LOCKS. The lessons Generera keeps where they stand (preserved-lessons.ts: not parked, and made by hand, locked, with a second class or with named
 * pupils): they are the engine's fixed lessons. A lesson Generera laid and nobody has taken over is the engine's to lay again around the locks, and takes nothing here. A
 * lesson that lands (a move, a swap, a brick laid) is locked by the landing: that is decision 2 of the manual editing surface, and it is what the fill and Ta in write.
 * A lesson with dates is left out (class-lunch.ts says why: the quiet side).
 */

/** What the rule needs of a lesson to say whether it is a lock: SwapLesson has all of it. */
export interface LockSource {
  id: string;
  studentGroupId: string;
  extraGroupIds: readonly string[];
  studentIds: readonly string[];
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  isLocked: boolean;
  isGenerated: boolean;
  startDate: string | null;
  endDate: string | null;
  /** Stands over its class's meal on purpose: the engine leaves it out of the question whether a meal the school placed lies on a lock. */
  exemptFromLunch?: boolean;
  /** Written from a förläggning that no row with a room stands behind: no lock to the engine (placement-locks.ts). */
  phantom?: boolean;
}

/** Whether Generera keeps the lesson where it stands (preserved-lessons.ts PRESERVED_FROM_REGENERATION, as the swap snapshot's fields say it). */
export const isKept = (lesson: Pick<LockSource, 'isLocked' | 'isGenerated' | 'extraGroupIds' | 'studentIds'>): boolean =>
  lesson.isLocked || !lesson.isGenerated || lesson.extraGroupIds.length > 0 || lesson.studentIds.length > 0;

/** The lock a lesson is, or null when it is not one the arithmetic reads (not kept, or with dates). */
export function lockOf(lesson: LockSource): LunchLock | null {
  if (lesson.phantom === true || !isKept(lesson) || lesson.startDate !== null || lesson.endDate !== null) return null;
  return { id: lesson.id, dayOfWeek: lesson.dayOfWeek, startMinutes: lesson.startMinutes, endMinutes: lesson.endMinutes, groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds], ...(lesson.exemptFromLunch === true ? { exempt: true } : {}) };
}

/**
 * group -> the home classes that eat among the groups its pupils sit in, from the rosters: a class reaches itself, a teaching group the classes of its pupils, a half its
 * class. That is the engine's pairs (a pupil's groups, a class and its halves) read from the class's side, and all the arithmetic asks of them.
 */
export function classesOfGroups(
  rosters: Pick<Rosters, 'membersByGroup' | 'homeClassOf' | 'halfPairs'>,
  groupIds: Iterable<string>,
  eating: ReadonlySet<string>,
): Map<string, string[]> {
  const reach = new Map<string, Set<string>>();
  const add = (group: string, klass: string | null | undefined): void => {
    if (!klass || !eating.has(klass)) return;
    let set = reach.get(group);
    if (!set) reach.set(group, (set = new Set()));
    set.add(klass);
  };
  for (const group of groupIds) {
    add(group, group);
    for (const pupil of rosters.membersByGroup.get(group) ?? []) add(group, rosters.homeClassOf.get(pupil));
  }
  for (const [first, second] of rosters.halfPairs) {
    add(first, second);
    add(second, first);
  }
  return new Map([...reach].map(([group, classes]) => [group, [...classes]]));
}

/**
 * Whether a reservation of a class closes the whole lunch window: an undated UNAVAILABLE row of the class (the caller has read no other) that covers it. The engine owes the class
 * no meal that weekday then (its EXEMPT day) and refuses nothing for it; a row that covers only a part of the window narrows where a break may start, which is not read here.
 */
export const closesTheWindow = (row: { startMinutes: number; endMinutes: number }, rule: { startMinutes: number; endMinutes: number }): boolean => row.startMinutes <= rule.startMinutes && row.endMinutes >= rule.endMinutes;

export interface LunchBreakFacts {
  rule: ClassLunchRule;
  eating: ReadonlySet<string>;
  /** The classes closed the whole window on a weekday (closesTheWindow). */
  closed?: ReadonlyArray<{ classId: string; dayOfWeek: number }>;
  names: ReadonlyMap<string, string>;
  /** group -> the eating classes its pupils sit in (classesOfGroups). */
  reach: ReadonlyMap<string, readonly string[]>;
  locks: readonly LunchLock[];
  meals: readonly PlacedMeal[];
}

export interface LunchBreakVerdict {
  classId: string;
  className: string;
  dayOfWeek: number;
  kind: ClassWithoutBreak['kind'];
}

/** The rule asked of landings, over one world. Built once per world: the index is the cost, and a question is cheap. */
export class LunchBreakRule {
  private readonly lunch: ClassLunch;
  private readonly facts: LunchBreakFacts;

  /** The school's lunch: the window and the break, for the sentence that says which class lacks it. */
  get rule(): ClassLunchRule {
    return this.facts.rule;
  }

  constructor(facts: LunchBreakFacts) {
    this.facts = facts;
    const world: ClassLunchWorld = { rule: facts.rule, eating: facts.eating, sharing: facts.reach, locks: facts.locks, meals: facts.meals, ...(facts.closed ? { closed: facts.closed } : {}) };
    this.lunch = new ClassLunch(world);
  }

  /** The classes that have no break, as the world stands: what the landings are measured against. */
  standing(): LunchBreakVerdict[] {
    return this.lunch.withoutBreak().map((entry) => this.verdictOf(entry));
  }

  /**
   * What the lessons that land introduce. `landings` are the lessons as they will stand (each locked where it lands), `leaving` the ids of the lessons that move: they are
   * gone from where they stood. Empty when the rule is no rule the engine reads (no lunch window, a window the engine refuses by name).
   */
  introducedBy(landings: ReadonlyArray<{ id: string | null; groupIds: readonly string[]; slot: SwapSlot }>, leaving: ReadonlySet<string>): LunchBreakVerdict[] {
    return this.lunch
      .introducedBy(
        landings.map((landing) => ({ ...(landing.id === null ? {} : { id: landing.id }), dayOfWeek: landing.slot.dayOfWeek, startMinutes: landing.slot.startMinutes, endMinutes: landing.slot.endMinutes, groupIds: landing.groupIds })),
        leaving,
      )
      .map((entry) => this.verdictOf(entry));
  }

  private verdictOf(entry: ClassWithoutBreak): LunchBreakVerdict {
    return { ...entry, className: this.facts.names.get(entry.classId) ?? '' };
  }
}

/** The engine's lunch refusal for a school's world, or null when the school has no lunch rule the engine would read, or no class that eats. */
export function lunchBreakRuleOfData(data: SwapData): LunchBreakRule | null {
  if (data.lunch === null) return null;
  const eating = new Set(data.groups.filter((group) => group.kind === 'CLASS' && group.halfOfId === null).map((group) => group.id));
  if (eating.size === 0) return null;
  const rule = { startMinutes: data.lunch.start, endMinutes: data.lunch.end, minutes: data.lunch.minutes };
  return new LunchBreakRule({
    rule,
    eating,
    // The snapshot holds the undated UNAVAILABLE rows only (readSwapData).
    closed: data.constraints.flatMap((row) =>
      row.resourceType === 'STUDENT_GROUP' && row.studentGroupId !== null && eating.has(row.studentGroupId) && row.dayOfWeek !== null && closesTheWindow(row, rule) ? [{ classId: row.studentGroupId, dayOfWeek: row.dayOfWeek }] : [],
    ),
    names: new Map(data.groups.map((group) => [group.id, group.name])),
    reach: classesOfGroups(data.rosters, data.groups.map((group) => group.id), eating),
    locks: data.lessons.flatMap((lesson) => {
      const lock = lockOf(lesson);
      return lock === null ? [] : [lock];
    }),
    meals: data.sittings.flatMap((sitting) =>
      sitting.placed === true
        ? [{ groupId: sitting.studentGroupId, dayOfWeek: sitting.dayOfWeek, startMinutes: sitting.startMinutes, ...(sitting.startDate != null || sitting.endDate != null ? { dated: true } : {}) }]
        : [],
    ),
  });
}

/**
 * The classes that have no break already, over the locked lessons the school has, among those the given lessons reach: said to the schemaläggare before a fill lays anything, so
 * that a fill is never silent about a week the engine would refuse before it. They are not the fill's doing and the rule does not hold the bricks of that class and day off
 * (a landing is refused only for a break it takes).
 */
export function classesWithoutBreakAmong(data: SwapData, lessons: readonly Pick<SwapLesson, 'studentGroupId' | 'extraGroupIds'>[]): Array<{ className: string; dayOfWeek: number }> {
  const rule = lunchBreakRuleOfData(data);
  if (rule === null) return [];
  const eating = new Set(data.groups.filter((group) => group.kind === 'CLASS' && group.halfOfId === null).map((group) => group.id));
  const reach = classesOfGroups(data.rosters, lessons.flatMap((lesson) => [lesson.studentGroupId, ...lesson.extraGroupIds]), eating);
  const reached = new Set([...reach.values()].flat());
  return rule
    .standing()
    .filter((entry) => reached.has(entry.classId))
    .map((entry) => ({ className: entry.className, dayOfWeek: entry.dayOfWeek }));
}
