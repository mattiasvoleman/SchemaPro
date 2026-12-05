import { DAY_END_MINUTES, DAY_START_MINUTES, SLOT_MINUTES } from './solver-grid';

/*
 * KLASSENS LUNCHRAST, I ELEVRYMDEN: THE ENGINE'S REFUSAL, AS ARITHMETIC THE GATEWAY CAN ASK.
 *
 * Generera is refused before any search when the lessons the school has locked leave a class no break of `minutes` inside the lunch window on some
 * weekday (optimization-engine/app/solver/scheduler_solver.py, `_verify_lunch`: LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK), and when a meal the school placed by hand lies
 * on a locked lesson (`_verify_lunch_placements`: LUNCH_PLACEMENT_COLLIDES). A lesson laid or moved by hand is a locked lesson, so the judge, Möjliga tider, the
 * swaps, Gör plats, Att lägga, Flera på en gång and Lägg det som går all say yes to a landing that the next Generera then refuses, unless they ask what the engine asks.
 *
 * WHAT THE ENGINE COUNTS, and so what this counts (all of it read from the engine's source and held to its own answers by
 * common/__fixtures__/class-lunch-cases.json, which optimization-engine/tests/test_class_lunch_oracle.py asks the engine about and class-lunch.spec.ts asks this):
 *
 *   - THE PUPIL SPACE. A locked lesson takes the window of every home class it names (its group and its extra groups) and of every group that shares a pupil
 *     with one it names, when that group eats. A teaching group (a nivågrupp, a half class) has no meal of its own: it takes its pupils' classes' breaks.
 *   - THE 5-MINUTE GRID. A lesson is rounded outward to whole slots of the engine's grid (08:00 to 18:00, five minutes), and a break starts on the grid inside the
 *     window and ends inside it. A break of L minutes starting at s clashes with a lesson [a, b) exactly when s + L > a and s < b.
 *   - EVERY WEEK. A lesson of the odd or the even weeks takes the window as one of every week does: the meal is every week's.
 *   - A MEAL THE SCHOOL PLACED BY HAND rescues its class's day, wherever it lies, and is held to the locked lessons instead: it may not lie on one that reaches its
 *     class. A meal a generation laid is NOT here: Generera deletes it and lays it again (a meal as it lies is a different, stricter reading, board-rules.ts).
 *
 * PERIOD BY PERIOD (E7a, lunchdomaren och datum). A lesson with dates (a part of the year, one half of a lesson that was split) and a meal with dates run in some of the PERIODS the gateway
 * cuts the läsår into (optimization/year-periods.ts: weeks that hold the same dated entries are one period), and the engine asks its question of each period on its own, with the
 * locks and the placed meals that run in it (`_period_view`: `lunchPerPeriod`). So does this: `periodCount` says how many periods the world has, a lock or a meal says which of them it
 * runs in (`periods`, a mask over them; absent is every period), and every verdict is a verdict of a class on a weekday IN A PERIOD. A world with one period (every school that dates
 * nothing) is asked as it always was and answers without a `period`. The week rule is the one that cuts the year (a week is Monday to Sunday, and two windows that share a week meet
 * in it), because the masks are made by that function: this reads masks, not dates. Parity is not read: a lock of the odd weeks takes the window as one of every week does.
 *
 * WHAT IT DOES NOT COUNT, and why that is the quiet side. A school's reservations of a class (an unavailable hour), a serving and a frame also narrow
 * where a break may start, and the engine refuses on those together (LUNCH_CAUSES_LEAVE_NO_BREAK, LUNCH_AVAILABILITY_LEAVES_NO_BREAK): they are not read here, so a week
 * the engine refuses for them and not for the locked lessons alone passes. The engine asks only when it has something to place (`lessonsLeft`): a week with every lesson
 * laid has no one to refuse it, and this is asked of it all the same, because a class with no break is a week nobody can eat in.
 *
 * Pure: the world is handed in, nothing is read.
 */

/** The engine's day, in minutes (SCHEDULE_DAY_START_MINUTES, SCHEDULE_DAY_END_MINUTES, solver-grid.ts): a lock is clipped to it. */
const DAY_START = DAY_START_MINUTES;
const DAY_END = DAY_END_MINUTES;
/** The engine's scheduled days (SCHEDULE_DAYS): Monday to Friday. A lock on another day falls on no day a meal falls on. */
const FIRST_DAY = 1;
const LAST_DAY = 5;

/** The school's lunch: a break of `minutes` that starts on the grid inside [startMinutes, endMinutes). */
export interface ClassLunchRule {
  startMinutes: number;
  endMinutes: number;
  minutes: number;
}

/** A lesson the generation keeps where it stands (a fixed lesson to the engine): where, and the groups it names (its group and its extra groups). */
export interface LunchLock {
  /** The lesson's id, for a caller that takes a lesson out of the world (a lesson that moves leaves where it stood). */
  id?: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  groupIds: readonly string[];
  /**
   * The lock stands over its class's meal on purpose (Undantag med flit, `exemptFromLunch`): a meal the school placed may lie on it, so it is left out of the question whether a
   * meal lies on a lock (the engine's `_verify_lunch_placements` filters it out). It still takes the break of a class with no meal of its own placed.
   */
  exempt?: boolean;
  /**
   * The periods of the world it runs in, a mask as long as `periodCount` (the engine's `periods` of a fixed lesson). Absent: every period, as a lesson without dates runs. A lesson
   * with dates has the mask `yearPeriodsOf` gives it, and the engine's `_period_view` keeps the lock in exactly the periods this says.
   */
  periods?: readonly boolean[];
}

/** A meal the school placed by hand: the class eats from `startMinutes`, on that weekday, every week. */
export interface PlacedMeal {
  groupId: string;
  dayOfWeek: number;
  startMinutes: number;
  /**
   * A meal that holds only some weeks of the year, without saying which (a caller that has no cut of the year): it rescues its class's day in EVERY period from the arithmetic and no
   * lesson is refused for lying on it. Superseded by `periods`; kept for a caller that does not know the periods, which is the quiet side.
   */
  dated?: boolean;
  /**
   * The periods the meal holds in (the engine's `lunchPlacements[].periods`). In a period it holds in, the meal pins the class's day and no lesson of the class may lie on it; in the
   * others the class has no meal of this kind and the locks of the period decide. Absent: every period.
   */
  periods?: readonly boolean[];
}

export interface ClassLunchWorld {
  rule: ClassLunchRule;
  /**
   * How many periods the läsår is cut into for what the locks and the meals say (`yearPeriodsOf`): the length of every mask. Absent or 1: the world has no periods, and is asked as
   * a year with nothing dated is.
   */
  periodCount?: number;
  /** The groups that eat: the home classes the week concerns (never a teaching group or a half). */
  eating: ReadonlySet<string>;
  /** group -> the groups that share a pupil with it, both ways (the engine's `_groups_sharing_students`). */
  sharing: ReadonlyMap<string, readonly string[]>;
  locks: readonly LunchLock[];
  meals: readonly PlacedMeal[];
  /**
   * The classes the school has closed the whole lunch window on a weekday, by a reservation of the class (an undated UNAVAILABLE row of the class that covers the window): the engine's
   * EXEMPT day (`_lunch_starts_blocked_by_constraints`). No meal is owed the class that day and `_verify_lunch` refuses nothing for it, so nothing is refused here either.
   */
  closed?: ReadonlyArray<{ classId: string; dayOfWeek: number }>;
}

export type LunchBreakKind =
  /** The locked lessons leave the class no start for its break inside the window (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK). */
  | 'NO_BREAK'
  /** A meal the school placed lies on a locked lesson that reaches its class (LUNCH_PLACEMENT_COLLIDES). */
  | 'MEAL_ON_LOCK';

export interface ClassWithoutBreak {
  classId: string;
  dayOfWeek: number;
  kind: LunchBreakKind;
  /** The period it holds in, counted from 0, in a world with periods; absent in a world without. */
  period?: number;
}

/** The slots a lock takes on its day, rounded outward and clipped to the engine's day; null when it falls outside it. */
function slotsOf(lock: LunchLock): [number, number] | null {
  if (lock.dayOfWeek < FIRST_DAY || lock.dayOfWeek > LAST_DAY) return null;
  const start = Math.max(lock.startMinutes, DAY_START);
  const end = Math.min(lock.endMinutes, DAY_END);
  if (end <= start) return null;
  return [Math.floor((start - DAY_START) / SLOT_MINUTES), Math.ceil((end - DAY_START) / SLOT_MINUTES)];
}

/** Whether the rule is one the engine can read: on the grid, inside the day, the window at least as long as the break. A rule it would refuse by name is no rule here. */
function readable(rule: ClassLunchRule): { first: number; last: number; length: number } | null {
  const onGrid = (minutes: number) => (minutes - DAY_START) % SLOT_MINUTES === 0;
  if (rule.minutes <= 0 || rule.minutes % SLOT_MINUTES !== 0) return null;
  if (!onGrid(rule.startMinutes) || rule.startMinutes < DAY_START || rule.startMinutes >= DAY_END) return null;
  // The engine reads the window's end as a time inside the day too (`parse_hhmmss`: before DAY_END), so a window that ends with the day is one it refuses by name.
  if (!onGrid(rule.endMinutes) || rule.endMinutes <= DAY_START || rule.endMinutes >= DAY_END) return null;
  const length = rule.minutes / SLOT_MINUTES;
  const first = (rule.startMinutes - DAY_START) / SLOT_MINUTES;
  const end = (rule.endMinutes - DAY_START) / SLOT_MINUTES;
  if (end - first < length) return null;
  return { first, last: end - length, length };
}

/** One lock's reach on one class and day: the starts of a break it rules out, [first, last] in slots, the lesson it is, and the periods it holds in (absent: every period). */
interface Reach {
  exempt?: boolean;
  id: string | undefined;
  first: number;
  last: number;
  periods?: readonly boolean[];
}

/** A meal the school placed for a class on a weekday: the slot it starts at (none for a meal that is only known to be dated) and the periods it holds in (absent: every period). */
interface Meal {
  slot: number | null;
  periods?: readonly boolean[];
}

/** Whether something that holds in `periods` (absent: every period) holds in period `period` (absent: the world has none). */
const holdsIn = (periods: readonly boolean[] | undefined, period: number | undefined): boolean => periods === undefined || period === undefined || periods[period] === true;

/**
 * The world as the engine reads it, indexed by weekday and class, so that a caller that asks about many landings does not walk every lock for each. Built once for a
 * world; the world must not change under it (build another).
 */
export class ClassLunch {
  private readonly rule: { first: number; last: number; length: number } | null;
  /** How many periods the world is asked in: 1 for a world with none, which is then asked once, without a period. */
  private readonly periodCount: number;
  /** weekday -> class -> the locks that reach it that day. */
  private readonly reaching = new Map<number, Map<string, Reach[]>>();
  /** weekday -> class -> the meals the school placed for it, whether dated or not. */
  private readonly placed = new Map<number, Map<string, Meal[]>>();
  /** `${class}|${weekday}` of the days a class is closed the whole window. */
  private readonly closedDays = new Set<string>();

  constructor(private readonly world: ClassLunchWorld) {
    this.rule = readable(world.rule);
    this.periodCount = Math.max(1, world.periodCount ?? 1);
    for (const entry of world.closed ?? []) this.closedDays.add(`${entry.classId}|${entry.dayOfWeek}`);
    if (this.rule === null) return;
    for (const lock of world.locks) {
      const reach = this.reachOf(lock);
      if (reach === null) continue;
      this.checkMask(lock.periods, 'a lock');
      const byClass = this.reaching.get(lock.dayOfWeek) ?? new Map<string, Reach[]>();
      this.reaching.set(lock.dayOfWeek, byClass);
      for (const classId of this.classesOf(lock.groupIds)) {
        const list = byClass.get(classId) ?? [];
        list.push({ id: lock.id, ...(lock.exempt === true ? { exempt: true } : {}), ...(lock.periods ? { periods: lock.periods } : {}), ...reach });
        byClass.set(classId, list);
      }
    }
    const length = this.rule.length;
    for (const meal of world.meals) {
      if (!world.eating.has(meal.groupId)) continue;
      const slot = (meal.startMinutes - DAY_START) / SLOT_MINUTES;
      // A meal off the grid or past the day is the engine's other refusal (LUNCH_PLACEMENT_OFF_GRID): not read here, and it rescues nothing.
      if (!Number.isInteger(slot) || slot < 0 || slot + length > (DAY_END - DAY_START) / SLOT_MINUTES) continue;
      this.checkMask(meal.periods, 'a meal');
      const byClass = this.placed.get(meal.dayOfWeek) ?? new Map<string, Meal[]>();
      this.placed.set(meal.dayOfWeek, byClass);
      const list = byClass.get(meal.groupId) ?? [];
      // A meal that is only said to be dated (no periods) pins the day in every period and lies on nothing: no slot is kept.
      list.push({ slot: meal.dated === true && meal.periods === undefined ? null : slot, ...(meal.periods ? { periods: meal.periods } : {}) });
      byClass.set(meal.groupId, list);
    }
  }

  private checkMask(mask: readonly boolean[] | undefined, what: string): void {
    if (mask !== undefined && mask.length !== this.periodCount) throw new Error(`${what} runs in ${mask.length} periods, and the world has ${this.periodCount}`);
  }

  /** The periods a verdict is asked in: each of the world's, or the one without a number for a world that has none. */
  private periods(): Array<number | undefined> {
    return this.periodCount > 1 ? Array.from({ length: this.periodCount }, (_unused, period) => period) : [undefined];
  }

  /** The starts a lock rules out for a break, in slots, or null when it falls on no day the engine schedules. */
  private reachOf(lock: LunchLock): { first: number; last: number } | null {
    const slots = slotsOf(lock);
    if (slots === null || this.rule === null) return null;
    return { first: slots[0] - this.rule.length + 1, last: slots[1] - 1 };
  }

  /** The classes that eat among the groups a lock names and the groups that share a pupil with them. */
  private classesOf(groupIds: readonly string[]): string[] {
    const reached: string[] = [];
    for (const named of groupIds) {
      for (const group of [named, ...(this.world.sharing.get(named) ?? [])]) {
        if (this.world.eating.has(group) && !reached.includes(group)) reached.push(group);
      }
    }
    return reached;
  }

  /** Whether a class has a start for its break that day, over the given reaches (the engine's `_admissible_lunch_starts`, as a question of emptiness). */
  private hasStart(reaches: readonly Pick<Reach, 'first' | 'last'>[]): boolean {
    const rule = this.rule!;
    for (let start = rule.first; start <= rule.last; start += 1) {
      if (!reaches.some(({ first, last }) => first <= start && start <= last)) return true;
    }
    return false;
  }

  /** The locks of a class on a weekday that hold in a period. */
  private reachesIn(day: number, classId: string, period: number | undefined): Reach[] {
    return (this.reaching.get(day)?.get(classId) ?? []).filter((reach) => holdsIn(reach.periods, period));
  }

  /** What is the matter with a class on a weekday in a period over the given reaches (the locks that hold in it), if anything. */
  private verdictOf(classId: string, day: number, reaches: readonly Reach[], period: number | undefined): LunchBreakKind | null {
    if (this.closedDays.has(`${classId}|${day}`)) return null;
    const meals = (this.placed.get(day)?.get(classId) ?? []).filter((meal) => holdsIn(meal.periods, period));
    if (meals.length > 0) {
      // The engine asks the locks that block exactly the meal's start: a start s is blocked by a lock when first <= s <= last.
      return meals.some((meal) => meal.slot !== null && reaches.some((reach) => reach.exempt !== true && reach.first <= meal.slot! && meal.slot! <= reach.last)) ? 'MEAL_ON_LOCK' : null;
    }
    return reaches.length > 0 && !this.hasStart(reaches) ? 'NO_BREAK' : null;
  }

  /** What is the matter with a class on a weekday in a period over every lock of the world, if anything: `withoutBreak` asked of one. For a caller that compares two worlds with different cuts. */
  verdictIn(classId: string, day: number, period: number | undefined): LunchBreakKind | null {
    if (this.rule === null) return null;
    return this.verdictOf(classId, day, this.reachesIn(day, classId, period), period);
  }

  /** The classes that eat among the groups and the groups that share a pupil with them: which classes a lesson of these groups reaches. */
  classesReached(groupIds: readonly string[]): string[] {
    return this.classesOf(groupIds);
  }

  /** The classes with no break (or a meal on a lock) on the given weekdays, in each period, over every lock of the world. */
  withoutBreak(days?: readonly number[]): ClassWithoutBreak[] {
    if (this.rule === null) return [];
    const found: ClassWithoutBreak[] = [];
    const weekdays = days ?? [...this.reaching.keys(), ...this.placed.keys()];
    for (const day of new Set(weekdays)) {
      const classes = new Set([...(this.reaching.get(day)?.keys() ?? []), ...(this.placed.get(day)?.keys() ?? [])]);
      for (const classId of classes) {
        for (const period of this.periods()) {
          const kind = this.verdictOf(classId, day, this.reachesIn(day, classId, period), period);
          if (kind !== null) found.push({ classId, dayOfWeek: day, kind, ...(period === undefined ? {} : { period }) });
        }
      }
    }
    return found.sort(byDayClassPeriod);
  }

  /**
   * What the landings introduce: the classes, weekdays and periods that have no break once `leaving` (the ids of the lessons that move) are gone from where they stood and the
   * landings are locked where they land, and that did not before. A class that already had none in a period is not blamed for it there ("låt stå"), and a landing that leaves a
   * class what it had is no one's refusal. A landing holds in the periods its mask says (absent: every period), and is asked in no other: a lesson of the autumn takes nothing from
   * the spring.
   */
  introducedBy(landings: readonly LunchLock[], leaving: ReadonlySet<string> = new Set()): ClassWithoutBreak[] {
    if (this.rule === null) return [];
    const found: ClassWithoutBreak[] = [];
    const days = new Set(landings.map((landing) => landing.dayOfWeek));
    for (const day of days) {
      const arriving = new Map<string, Reach[]>();
      for (const landing of landings) {
        if (landing.dayOfWeek !== day) continue;
        const reach = this.reachOf(landing);
        if (reach === null) continue;
        this.checkMask(landing.periods, 'a landing');
        for (const classId of this.classesOf(landing.groupIds)) arriving.set(classId, [...(arriving.get(classId) ?? []), { id: landing.id, ...(landing.periods ? { periods: landing.periods } : {}), ...reach }]);
      }
      for (const [classId, added] of arriving) {
        for (const period of this.periods()) {
          const addedHere = added.filter((reach) => holdsIn(reach.periods, period));
          if (addedHere.length === 0) continue;
          const standing = this.reachesIn(day, classId, period);
          const before = this.verdictOf(classId, day, standing, period);
          const after = this.verdictOf(classId, day, [...standing.filter((reach) => reach.id === undefined || !leaving.has(reach.id)), ...addedHere], period);
          if (after !== null && after !== before) found.push({ classId, dayOfWeek: day, kind: after, ...(period === undefined ? {} : { period }) });
        }
      }
    }
    return found.sort(byDayClassPeriod);
  }
}

const byDayClassPeriod = (a: ClassWithoutBreak, b: ClassWithoutBreak): number =>
  a.dayOfWeek - b.dayOfWeek || a.classId.localeCompare(b.classId) || (a.period ?? 0) - (b.period ?? 0) || a.kind.localeCompare(b.kind);

/**
 * The classes that have no break on a weekday, or none to eat it at, over the locked lessons: what Generera is refused for. `days` limits the answer to some weekdays
 * (the caller asks about the one a landing is on). A class is listed once per day and kind.
 */
export function classesWithoutBreak(world: ClassLunchWorld, days?: readonly number[]): ClassWithoutBreak[] {
  return new ClassLunch(world).withoutBreak(days);
}

/**
 * The classes and days a landing makes break-less that were not already: the landing lock is added to the world, and what is new is what it did. A class that already
 * has no break that day is not blamed for it ("låt stå": the lesson that moves is not the one that took the break). `world.locks` must not hold the lesson that moves, at
 * the place it leaves.
 */
export function breaksIntroducedBy(world: ClassLunchWorld, landing: LunchLock): ClassWithoutBreak[] {
  return new ClassLunch(world).introducedBy([landing]);
}

/** The classes that eat among the given groups and the groups that share a pupil with them: which classes a lesson of these groups reaches. */
export function classesReachedBy(world: ClassLunchWorld, groupIds: readonly string[]): string[] {
  const reached: string[] = [];
  for (const named of groupIds) {
    for (const group of [named, ...(world.sharing.get(named) ?? [])]) {
      if (world.eating.has(group) && !reached.includes(group)) reached.push(group);
    }
  }
  return reached;
}
