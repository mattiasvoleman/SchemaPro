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
 * THE SCHOOL'S OWN HOURS (E7a, stängda timmar, ramtid och servering). Three more things narrow where a break may start, and the engine refuses on them together with the locks
 * (`_verify_lunch`: LUNCH_AVAILABILITY_LEAVES_NO_BREAK, LUNCH_NO_SERVING_FOR_GROUP, LUNCH_CAUSES_LEAVE_NO_BREAK), read here as it reads them and held to it by
 * common/__fixtures__/class-lunch-narrow-cases.json and class-lunch-serving-cases.json (optimization-engine/tests/test_class_lunch_narrow_oracle.py and test_class_lunch_serving_oracle.py):
 *   - A CLASS'S OWN RESERVATION (`reservations`): an undated UNAVAILABLE row of the class. One that covers the whole window is the class not being here (an EXEMPT day: no meal is
 *     owed it and nothing is refused); one that covers a part forbids the starts it clashes with. A row of a year range (GRADE_LEVEL) is NOT one (the engine leaves it out of lunch on
 *     purpose: a school was told to say "year 7 eats at 11:30" that way), nor is a dated one or a teacher's or a room's: the caller reads none of those. A row with no weekday is every
 *     teaching day's. Its times are the engine's, floored to the five-minute grid at both ends (`clamp_to_grid`), not compared as minutes.
 *   - A FRAME (`frames`, ramtid): the hours a stage may be taught in. Every frame whose years overlap the class's years (`spans`) applies, and the class is bound by their INTERSECTION, the
 *     break inside it (opening rounded up, closing down); a day they close, or a window too short for the break, leaves nowhere to eat. A class whose years are unknown matches none.
 *   - A SERVING (`servings`, matsalens sittningar, servings.py `allowed_starts`): when a stage eats. A serving whose years overlap the class's may be eaten in, and the windows of the ones that do
 *     UNION, the opposite of the frames (a frame bounds a day, a serving permits a meal); a row of the weekday REPLACES the every-day rows that day. Each window is cut to the grid inward and has to
 *     hold the break (one that cannot contributes nothing, and when none can the class has nowhere to eat). What the class may start in is the servings' union cut by the frames' window.
 * None of them has dates or periods (`_period_view` leaves them alone): they narrow every period alike, and what is period by period is the locks.
 * WHO IS BLAMED. When the school's own hours leave a class nowhere to eat on a weekday (the reservations alone, the frames alone, the servings alone, or them together), the engine refuses
 * whatever lesson lands, so no landing is the one that took the break: such a (class, weekday) has no verdict here ("låt stå", as when a class already lacked its break). A verdict is the locks
 * taking the last start, alone (NO_BREAK) or together with the hours (NO_BREAK with `causes`, the engine's own word for what takes part: locked, locked_closed, locked_declared, locked_closed_declared;
 * a frame and a serving are both `declared` to it).
 *
 * WHAT IT DOES NOT COUNT, and why that is the quiet side. The seats of a sitting (`seats`, the hall's `diningSeats`: LUNCH_SERVING_CANNOT_FEED_STAGE, LUNCH_GROUP_LARGER_THAN_HALL) are a school's own
 * arithmetic over its pupils that no landing changes: they refuse the week whatever lands, and are no one's verdict. The engine asks only when it has something to place (`lessonsLeft`): a week
 * with every lesson laid has no one to refuse it, and this is asked of it all the same, because a class with no break is a week nobody can eat in.
 *
 * Pure: the world is handed in, nothing is read.
 */

/** The engine's day, in minutes (SCHEDULE_DAY_START_MINUTES, SCHEDULE_DAY_END_MINUTES, solver-grid.ts): a lock is clipped to it. */
const DAY_START = DAY_START_MINUTES;
const DAY_END = DAY_END_MINUTES;
/** The engine's scheduled days (SCHEDULE_DAYS): Monday to Friday. A lock on another day falls on no day a meal falls on. */
const FIRST_DAY = 1;
const LAST_DAY = 5;
/** The engine's day in slots (`slots_per_day`). */
const SLOTS_PER_DAY = (DAY_END - DAY_START) / SLOT_MINUTES;

/**
 * A time of an availability row as the engine reads it (`TimeGrid.clamp_to_grid`): folded into the day and FLOORED to the grid at both ends, the end of the day being `SLOTS_PER_DAY`. A
 * window that starts mid-slot covers that slot, and one that ends mid-slot loses the partial slot; the minutes are not compared as they stand.
 */
const gridSlot = (minutes: number): number => (minutes <= DAY_START ? 0 : minutes >= DAY_END ? SLOTS_PER_DAY : Math.floor((minutes - DAY_START) / SLOT_MINUTES));

/** The starts two lists of intervals both hold. */
const intersection = (first: ReadonlyArray<readonly [number, number]>, second: ReadonlyArray<readonly [number, number]>): Array<readonly [number, number]> =>
  first.flatMap(([low, high]) => second.flatMap(([otherLow, otherHigh]) => (Math.max(low, otherLow) <= Math.min(high, otherHigh) ? [[Math.max(low, otherLow), Math.min(high, otherHigh)] as const] : [])));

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
  /**
   * The minutes after the lesson that a break may not start in (changeover.ts: `FrameTimes.changeoverMinutes`): the walk between two things the class does. The engine counts it for a lesson it lays and
   * for a pinned one (`pins.py`: `start + duration + trail + changeover`), and NOT for a locked one (`_lunch_starts_blocked_by_fixed_lessons` takes the lock's window alone); the board counts it for
   * every lesson, which is the stricter of the two, so that a week laid on the board is one the engine takes both ways. It takes no meal the school placed: that question stays the engine's, without it.
   */
  corridorMinutes?: number;
  /** The weeks it runs in are the odd ones or the even ones. The arithmetic does not read it (the meal is every week's, `periods` says the rest); a verdict over both says so in its sentence. */
  parity?: 'ODD' | 'EVEN';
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
   * The reservations of a class that the engine reads for lunch: an undated UNAVAILABLE row of the class (`ClassReservation`). One that covers the whole window makes the class's day
   * EXEMPT (no meal is owed it and nothing is refused); one that covers a part forbids the starts it clashes with.
   */
  reservations?: readonly ClassReservation[];
  /** The school's frames (ramtider): with the classes' `spans`, the window each class may eat in. */
  frames?: readonly ClassFrame[];
  /** A class's years, as the engine's group span (NIOARIG, the span the frames are stated in): which frames reach it. A class without one matches no frame. */
  spans?: ReadonlyMap<string, readonly [number, number]>;
  /** The school's servings (matsalens sittningar): with the classes' `spans`, when each class eats. A stage no serving matches keeps the school's window. */
  servings?: readonly ClassServing[];
}

/** A lunchsittning: the years (NIOARIG) that may eat in the hours it holds, on a weekday or (no weekday) on every teaching day. */
export interface ClassServing {
  minGrade: number;
  maxGrade: number;
  dayOfWeek: number | null;
  startMinutes: number;
  endMinutes: number;
}

/** An undated UNAVAILABLE row of a class (the caller has read no other): the minutes of the day it holds the class free of, on a weekday or (no weekday) on every teaching day. */
export interface ClassReservation {
  classId: string;
  dayOfWeek: number | null;
  startMinutes: number;
  endMinutes: number;
}

/** A ramtid: the hours the years `minGrade` to `maxGrade` (NIOARIG) may be taught in, on a weekday or (no weekday) on every teaching day. */
export interface ClassFrame {
  minGrade: number;
  maxGrade: number;
  dayOfWeek: number | null;
  startMinutes: number;
  endMinutes: number;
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
  /**
   * For a NO_BREAK that the locks do not cause alone: what takes part, the engine's own word (LUNCH_CAUSES_LEAVE_NO_BREAK `causes`): `locked_closed` (the class's reservations), `locked_declared` (a frame)
   * or `locked_closed_declared`. Absent when the locked lessons alone leave the class no start, and for a meal on a lock.
   */
  causes?: string;
  /**
   * What takes part, said the way a sentence can say it truthfully: `closed` (a reservation of the class reaches the window), `declared` (a frame cuts the window for the class) or `closed_declared`.
   * `causes` is the engine's own word and names `declared` whenever a frame reaches the class, also one that leaves the window as it is (every school has one from 08:00 to 16:00), which a sentence to a
   * school must not blame; it is here for the oracle, and this for the sentence. Present exactly when `causes` is.
   */
  also?: string;
  /**
   * Lessons of the odd weeks and of the even weeks are both in the window: they are counted together, since the meal is every week's, so each week on its own may well have a break. The sentence
   * says it. Absent otherwise.
   */
  bothWeeks?: true;
  /** The period it holds in, counted from 0, in a world with periods; absent in a world without. */
  period?: number;
}

/** What `detailOf` says of a class-day: what a verdict carries besides whose and when. */
export type LunchDetail = Pick<ClassWithoutBreak, 'kind' | 'causes' | 'also' | 'bothWeeks'>;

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
  /** The slots after `last` that a break may not start in either (the lesson's corridor); a meal the school placed is not held to it. */
  corridor?: number;
  periods?: readonly boolean[];
  parity?: 'ODD' | 'EVEN';
}

/** A meal the school placed for a class on a weekday: the slot it starts at (none for a meal that is only known to be dated) and the periods it holds in (absent: every period). */
interface Meal {
  slot: number | null;
  periods?: readonly boolean[];
}

/**
 * What the school's own hours do to one class's day: whether the class is not here (EXEMPT), the starts its reservations forbid (slots, [first, last]) and whether any of them reaches the window,
 * and the starts a frame leaves it (absent: no frame reaches it; an empty range, `low > high`, a day the frames close or a window too short for the break).
 */
interface Narrowing {
  exempt: boolean;
  forbidden: ReadonlyArray<readonly [number, number]>;
  reservationReaches: boolean;
  /** The starts the frames and the servings leave the class together (a list of intervals in slots; none, `null`, when no frame and no serving reaches it; empty when they leave it nowhere). */
  declared: ReadonlyArray<readonly [number, number]> | null;
  /** Whether the frames alone cut the window for the class (the starts they leave are fewer than the window has), and not only reach it. */
  frameCuts: boolean;
  /** Whether the servings alone cut the window for the class. */
  servingCuts: boolean;
}
const UNNARROWED: Narrowing = { exempt: false, forbidden: [], reservationReaches: false, declared: null, frameCuts: false, servingCuts: false };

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
  /** class -> its reservations. */
  private readonly reservationsOf = new Map<string, ClassReservation[]>();
  /** `${weekday}|${class}` -> what the school's own hours do to it, built when first asked. */
  private readonly narrowings = new Map<string, Narrowing>();
  /** Whether the world has any reservation, frame or serving at all: a world without is asked as it always was. */
  private readonly narrows: boolean;

  constructor(private readonly world: ClassLunchWorld) {
    this.rule = readable(world.rule);
    this.periodCount = Math.max(1, world.periodCount ?? 1);
    for (const row of world.reservations ?? []) {
      if (!world.eating.has(row.classId)) continue;
      const list = this.reservationsOf.get(row.classId) ?? [];
      list.push(row);
      this.reservationsOf.set(row.classId, list);
    }
    this.narrows = this.reservationsOf.size > 0 || (world.frames?.length ?? 0) > 0 || (world.servings?.length ?? 0) > 0;
    if (this.rule === null) return;
    for (const lock of world.locks) {
      const reach = this.reachOf(lock);
      if (reach === null) continue;
      this.checkMask(lock.periods, 'a lock');
      const byClass = this.reaching.get(lock.dayOfWeek) ?? new Map<string, Reach[]>();
      this.reaching.set(lock.dayOfWeek, byClass);
      for (const classId of this.classesOf(lock.groupIds)) {
        const list = byClass.get(classId) ?? [];
        list.push({ id: lock.id, ...(lock.exempt === true ? { exempt: true } : {}), ...(lock.periods ? { periods: lock.periods } : {}), ...(lock.parity ? { parity: lock.parity } : {}), ...reach });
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
  private reachOf(lock: LunchLock): { first: number; last: number; corridor?: number } | null {
    const slots = slotsOf(lock);
    if (slots === null || this.rule === null) return null;
    const corridor = Math.ceil((lock.corridorMinutes ?? 0) / SLOT_MINUTES);
    return { first: slots[0] - this.rule.length + 1, last: slots[1] - 1, ...(corridor > 0 ? { corridor } : {}) };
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

  /**
   * What the school's own hours do to a class on a weekday, as the engine reads them (`_lunch_starts_blocked_by_constraints`, `_declared_lunch_domain`, `frames.day_windows`). The same for every
   * period: `_period_view` leaves the reservations and the frames alone.
   */
  private narrowingOf(classId: string, day: number): Narrowing {
    if (!this.narrows || this.rule === null) return UNNARROWED;
    const key = `${day}|${classId}`;
    const kept = this.narrowings.get(key);
    if (kept !== undefined) return kept;
    const built = this.narrowingBuilt(classId, day, this.rule);
    this.narrowings.set(key, built);
    return built;
  }

  private narrowingBuilt(classId: string, day: number, rule: { first: number; last: number; length: number }): Narrowing {
    const windowEnd = rule.last + rule.length;
    const forbidden: Array<readonly [number, number]> = [];
    let reservationReaches = false;
    for (const row of this.reservationsOf.get(classId) ?? []) {
      if (row.dayOfWeek !== null && row.dayOfWeek !== day) continue;
      const start = gridSlot(row.startMinutes);
      const end = gridSlot(row.endMinutes);
      // A window that misses the engine's day constrains nothing.
      if (end <= start) continue;
      // One row that covers the whole window is the class not being here: no meal is owed it, whatever else the day holds.
      if (start <= rule.first && end >= windowEnd) return { ...UNNARROWED, exempt: true };
      const first = start - rule.length + 1;
      const last = end - 1;
      forbidden.push([first, last]);
      if (!(last < rule.first || first > rule.last)) reservationReaches = true;
    }
    const span = this.world.spans?.get(classId);
    const frame = span === undefined ? null : this.frameStarts(span, day, rule.length);
    const serving = span === undefined ? null : this.servingStarts(span, day, rule.length);
    // The servings permit and the frames bound: what the class may start in is the servings' union cut by the frames' window, and either alone when only one reaches it.
    const declared = frame === null ? serving : serving === null ? frame : intersection(serving, frame);
    const cuts = (starts: ReadonlyArray<readonly [number, number]> | null): boolean =>
      starts !== null && Array.from({ length: rule.last - rule.first + 1 }, (_unused, at) => rule.first + at).some((start) => !starts.some(([low, high]) => low <= start && start <= high));
    return { exempt: false, forbidden, reservationReaches, declared, frameCuts: cuts(frame), servingCuts: cuts(serving) };
  }

  /**
   * Where a class's break may start, by the frames: the intersection of every frame whose years overlap the class's on the weekday (`frames.py` `day_windows`), the break inside it (the opening
   * rounded up, the closing down; a day they close, or a window too short for the break, leaves nowhere). `null` only when the school has no frame at all: when frames exist and none reaches the
   * class's years the window is the whole day, as the engine reads it (a frame that exists and a class whose years are known are "declared" to it whether or not a frame matches).
   */
  private frameStarts(span: readonly [number, number], day: number, length: number): ReadonlyArray<readonly [number, number]> | null {
    const frames = this.world.frames ?? [];
    if (frames.length === 0) return null;
    let open = 0;
    let close = SLOTS_PER_DAY;
    for (const frame of frames) {
      if ((frame.dayOfWeek !== null && frame.dayOfWeek !== day) || span[1] < frame.minGrade || span[0] > frame.maxGrade) continue;
      // Inward at both ends: a break may not start before the frame opens, nor run past its close.
      open = Math.max(open, Math.ceil((frame.startMinutes - DAY_START) / SLOT_MINUTES));
      close = Math.min(close, Math.floor((frame.endMinutes - DAY_START) / SLOT_MINUTES));
    }
    // A list of intervals (starts, in slots): the frames alone give one, or none.
    return close > open && close - length >= open ? [[open, close - length]] : [];
  }

  /**
   * Where a class's break may start, by the servings (`servings.py` `allowed_starts`): the servings whose years overlap the class's, those of the weekday in place of the every-day ones when there
   * are any, and the UNION of their windows, each cut to the grid inward and holding the break (one that cannot contributes nothing). `null` when no serving speaks of the class that day (it keeps the
   * school's window); an empty list when some do and none can hold the break.
   */
  private servingStarts(span: readonly [number, number], day: number, length: number): ReadonlyArray<readonly [number, number]> | null {
    const matching = (this.world.servings ?? []).filter((serving) => !(span[1] < serving.minGrade || span[0] > serving.maxGrade));
    if (matching.length === 0) return null;
    const today = matching.filter((serving) => serving.dayOfWeek === day);
    const applicable = today.length > 0 ? today : matching.filter((serving) => serving.dayOfWeek === null);
    if (applicable.length === 0) return null;
    const windows: Array<readonly [number, number]> = [];
    for (const serving of applicable) {
      const first = Math.max(Math.ceil((serving.startMinutes - DAY_START) / SLOT_MINUTES), 0);
      const last = Math.min(Math.floor((serving.endMinutes - DAY_START) / SLOT_MINUTES) - length, SLOTS_PER_DAY - length);
      if (last >= first) windows.push([first, last]);
    }
    return windows;
  }

  /**
   * Whether a class has a start for its break that day, over the given reaches (the engine's `_admissible_lunch_starts`, as a question of emptiness), inside the window, inside what a frame
   * leaves it and clear of its reservations.
   */
  private hasStart(reaches: readonly Pick<Reach, 'first' | 'last' | 'corridor'>[], narrowing: Narrowing = UNNARROWED): boolean {
    const rule = this.rule!;
    const declared = narrowing.declared;
    for (let start = rule.first; start <= rule.last; start += 1) {
      if (declared !== null && !declared.some(([low, high]) => low <= start && start <= high)) continue;
      if (reaches.some(({ first, last, corridor }) => first <= start && start <= last + (corridor ?? 0))) continue;
      if (narrowing.forbidden.some(([first, last]) => first <= start && start <= last)) continue;
      return true;
    }
    return false;
  }

  /** The locks of a class on a weekday that hold in a period. */
  private reachesIn(day: number, classId: string, period: number | undefined): Reach[] {
    return (this.reaching.get(day)?.get(classId) ?? []).filter((reach) => holdsIn(reach.periods, period));
  }

  /** What is the matter with a class on a weekday in a period over the given reaches (the locks that hold in it), if anything, and what takes part when the locks are not alone in it. */
  private detailOf(classId: string, day: number, reaches: readonly Reach[], period: number | undefined): LunchDetail | null {
    const narrowing = this.narrowingOf(classId, day);
    if (narrowing.exempt) return null;
    const meals = (this.placed.get(day)?.get(classId) ?? []).filter((meal) => holdsIn(meal.periods, period));
    if (meals.length > 0) {
      // A meal that lies on a start the class's own reservation forbids is refused whatever the locks are (LUNCH_PLACEMENT_COLLIDES, `closed`: the engine names the first placement it reaches, and without any lock the
      // reservation's still stands): the school's own, and no landing's, however many meals the cell has and wherever the locks lie (g662 L-3, held to the engine by the oracles' `mealsAlone`).
      if (meals.some((meal) => meal.slot !== null && narrowing.forbidden.some(([first, last]) => first <= meal.slot! && meal.slot! <= last))) return null;
      // The engine asks the locks that block exactly the meal's start: a start s is blocked by a lock when first <= s <= last.
      return meals.some((meal) => meal.slot !== null && reaches.some((reach) => reach.exempt !== true && reach.first <= meal.slot! && meal.slot! <= reach.last)) ? { kind: 'MEAL_ON_LOCK' } : null;
    }
    if (reaches.length === 0) return null;
    // The school's own hours leave the class nowhere to eat: the engine refuses whatever lands, so no landing is the one that took the break.
    if (narrowing !== UNNARROWED && !this.hasStart([], narrowing)) return null;
    if (this.hasStart(reaches, narrowing)) return null;
    const both = this.bothParities(reaches) ? { bothWeeks: true as const } : {};
    if (!this.hasStart(reaches)) return { kind: 'NO_BREAK', ...both };
    const also = [narrowing.reservationReaches ? 'closed' : null, narrowing.frameCuts ? 'declared' : null, narrowing.servingCuts ? 'served' : null].filter((part) => part !== null).join('_');
    return { kind: 'NO_BREAK', causes: ['locked', narrowing.reservationReaches ? 'closed' : null, narrowing.declared !== null ? 'declared' : null].filter((part) => part !== null).join('_'), also, ...both };
  }

  /** Whether the locks that take a start of the window hold both one of the odd weeks and one of the even ones. */
  private bothParities(reaches: readonly Reach[]): boolean {
    const within = reaches.filter((reach) => reach.parity !== undefined && reach.first <= this.rule!.last && reach.last >= this.rule!.first);
    return within.some((reach) => reach.parity === 'ODD') && within.some((reach) => reach.parity === 'EVEN');
  }

  /**
   * Whether the school's own hours ALONE leave a class nowhere to eat on a weekday (no lock asked): the engine then refuses the week whatever lesson lands, and no landing is the one that took the break
   * ("låt stå"), so the verdicts above say nothing; a caller that wants to tell the schemaläggare of the week the school itself has made impossible asks here. `also` is what takes part, in the words of a
   * verdict's `also` (`closed`, `declared`, `served` and their combinations), but only the source or sources the engine names for the cell (its refusal of the hours alone: the frames and servings, else the reservations,
   * else all together), and not every one that happens to cut the window as a verdict's `also` is. None for a class that is not here that day (closed the whole window: owed no meal), for a class the hours do not narrow, and
   * for one the hours leave a start.
   */
  ownHoursLeaveNowhere(classId: string, day: number): { also: string } | null {
    if (this.rule === null || !this.world.eating.has(classId)) return null;
    const narrowing = this.narrowingOf(classId, day);
    if (narrowing.exempt || narrowing === UNNARROWED || this.hasStart([], narrowing)) return null;
    // The words are the ones the engine names, in the order it asks (`_verify_lunch`): the frames and the servings alone leave no start (LUNCH_NO_SERVING_FOR_GROUP: they are the cause, and the reservations are not
    // named), else the reservations alone leave none (LUNCH_AVAILABILITY_LEAVES_NO_BREAK: they are), else it is the hours together (LUNCH_CAUSES_LEAVE_NO_BREAK: every one that cuts the window).
    const declaredWords = [narrowing.frameCuts ? 'declared' : null, narrowing.servingCuts ? 'served' : null].filter((part) => part !== null);
    const declaredAlone = narrowing.declared !== null && !this.hasStart([], { ...UNNARROWED, declared: narrowing.declared });
    const closedAlone = !this.hasStart([], { ...UNNARROWED, forbidden: narrowing.forbidden });
    const words = declaredAlone ? declaredWords : closedAlone ? ['closed'] : [narrowing.reservationReaches ? 'closed' : null, ...declaredWords].filter((part) => part !== null);
    return { also: words.join('_') };
  }

  /** What is the matter with a class on a weekday in a period over every lock of the world, if anything: `withoutBreak` asked of one. For a caller that compares two worlds with different cuts. */
  verdictIn(classId: string, day: number, period: number | undefined): LunchBreakKind | null {
    return this.detailIn(classId, day, period)?.kind ?? null;
  }

  /** `verdictIn` with what takes part in a NO_BREAK that the locks do not cause alone (`causes`). */
  detailIn(classId: string, day: number, period: number | undefined): LunchDetail | null {
    if (this.rule === null) return null;
    return this.detailOf(classId, day, this.reachesIn(day, classId, period), period);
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
          const detail = this.detailOf(classId, day, this.reachesIn(day, classId, period), period);
          if (detail !== null) found.push({ classId, dayOfWeek: day, ...detail, ...(period === undefined ? {} : { period }) });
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
        for (const classId of this.classesOf(landing.groupIds)) arriving.set(classId, [...(arriving.get(classId) ?? []), { id: landing.id, ...(landing.periods ? { periods: landing.periods } : {}), ...(landing.parity ? { parity: landing.parity } : {}), ...reach }]);
      }
      for (const [classId, added] of arriving) {
        for (const period of this.periods()) {
          const addedHere = added.filter((reach) => holdsIn(reach.periods, period));
          if (addedHere.length === 0) continue;
          const standing = this.reachesIn(day, classId, period);
          const before = this.detailOf(classId, day, standing, period);
          const after = this.detailOf(classId, day, [...standing.filter((reach) => reach.id === undefined || !leaving.has(reach.id)), ...addedHere], period);
          if (after !== null && after.kind !== before?.kind) found.push({ classId, dayOfWeek: day, ...after, ...(period === undefined ? {} : { period }) });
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
