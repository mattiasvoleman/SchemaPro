import type { LessonRecurrence } from '@prisma/client';
import { ClassLunch, type ClassFrame, type ClassReservation, type ClassServing } from '../common/class-lunch';
import {
  teacherDayBreaches,
  unionMinutes,
  weeksOf,
  type TeacherDayBreach,
  type TeacherDayRule,
  type TeachingLesson,
  type YearSpan,
} from '../common/teacher-day';

/*
 * VARNINGAR MEDAN MAN LÄGGER (D1): WHAT THE FIXED WEEK ALREADY SAYS ABOUT A
 * FÖRLÄGGNING, AND WHAT GENERERA WILL DO ABOUT IT.
 *
 * The judge (placement-judge.ts) answers "may this row stand": a refusal stops
 * a save. A warning never does (the user's decision 5, 2026-11-13: a school
 * that gives a teacher a long day by hand has decided to). It says what the
 * week the school has fixed so far already breaks, and, where the answer is
 * certain, that Generera will refuse the week for that very reason.
 *
 * THE FIXED WEEK is what Generera does not move: the lessons it keeps
 * (preserved-lessons.ts) and the förläggningar. A förläggning with a room is
 * a lock to the engine, a fact that only takes room away from what it places.
 * A förläggning with no room is a pinned lesson (B1, #317): a lesson the
 * engine places itself, at a time it is given, and held to the school's rules
 * like any other (the user's decision 12). That difference is the whole of
 * `refuses`, and the arithmetic below says it per rule:
 *
 *   TEACHER_DAY_TOO_LONG   the teacher's fixed lessons run longer than their
 *                          cap on a weekday. The engine takes locks as they
 *                          are, so a week of locks alone is only said. A pin
 *                          is placed, and refuses when its minutes do not fit
 *                          what the locks leave of the cap
 *                          (`_verify_teacher_day_rules` and the day's
 *                          constraint, both on residual = cap - locked).
 *   TEACHER_WEEK_TOO_MANY_DAYS
 *                          the same for the days. The locks' own weekdays are
 *                          L; a week of pins P refuses when the pins take
 *                          more days than the limit leaves beside L:
 *                          |P \ L| > max(0, N - |L|).
 *   TEACHER_STRETCH_TOO_LONG
 *                          never refuses: the generator keeps the limit for
 *                          teaching in a row as a wish.
 *   CLASS_HAS_NO_LUNCH     the class's own fixed lessons leave no start for
 *                          the lunch break inside the school's window, and the
 *                          class's own hours (its reservations, its frame, the
 *                          servings) take part as the judge reads them
 *                          (common/class-lunch.ts: LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK
 *                          and LUNCH_CAUSES_LEAVE_NO_BREAK). Refuses
 *                          when the engine is asked at all: a lock is
 *                          arithmetic, and a pin is a lesson the lunch has to
 *                          keep clear of. See ASKED below. A class closed the
 *                          whole window that day is not here and is owed no
 *                          meal (the engine's EXEMPT day), and a class whose
 *                          own hours leave it nowhere to eat is refused
 *                          whatever is laid: neither is this row's warning.
 *   NO_ROOM_FREE           a pin whose subject needs a room type has no room
 *                          of that type free: the fixed lessons in rooms of
 *                          the type and the other pins hold every room there
 *                          is. Always refuses, since the warning is about a
 *                          pin, a lesson the engine places, so it is asked.
 *
 * ASKED. Generera does not call the engine when it has nothing to send
 * (optimization-proxy.service.ts: an empty list of requirements answers
 * FEASIBLE at once, and no rule of the engine is read). A week the school has
 * laid entirely by hand, every lesson a lock and no post with a lesson left,
 * can therefore break the class's lunch without Generera refusing it
 * (measured: LÅG-1 of the review of #339). The engine has something to place
 * when a post has a lesson left (`lessonsLeft`, which the board counts and a
 * save asks for) or when any förläggning is a pin, since a pin stays in the
 * lessons its post asks of the engine. `asked` below is that test.
 *
 * ONLY WHERE THE ANSWER IS CERTAIN does a warning say `refuses`. What is left
 * out of each count makes it quieter than the engine and never louder
 * (a room's capacity, years and unavailability narrow its rooms further; the
 * pupils a teaching group shares with a class reach the class's lunch in the
 * engine and not here): Generera may still refuse a week that has no warning,
 * and never the other way round, which is what the adapter probe pins against
 * the real engine. The class's lunch is read by the judge's own arithmetic
 * (common/class-lunch.ts) over the class's own lessons, so the warning and the
 * judge cannot say different things of the same class and weekday.
 *
 * WEEKS, NOT PERIODS. Every count reads the weeks lessons run in together
 * (common/teacher-day.ts weeksOf), as the hand edit does, and never a period
 * index: a läsår has many more periods than terms, and a cause that spans
 * several of them is one cause (periods-are-not-terms). The class's lunch
 * reads a lesson of odd weeks and one of even weeks together, as the engine
 * does, since the meal is the same every week.
 *
 * PURE. Times are minutes since midnight, dates 'YYYY-MM-DD'.
 */

export type PlacementWarningCode =
  | 'TEACHER_DAY_TOO_LONG'
  | 'TEACHER_WEEK_TOO_MANY_DAYS'
  /** The post's days are HR data: the reader without HR-läs is told there is a limit and not what it is. */
  | 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN'
  | 'TEACHER_STRETCH_TOO_LONG'
  | 'TEACHER_STRETCH_TOO_LONG_HIDDEN'
  | 'CLASS_HAS_NO_LUNCH'
  | 'NO_ROOM_FREE'
  /** A saved row stands closer to another lesson than the ramtid's `changeoverMinutes` (placement-judge.ts TooClose). It refuses only for a row, or beside a row, that the engine holds as a pin: one with no room, or a lesson of a block. */
  | 'CHANGEOVER';

export type PlacementWarningParams = Record<string, string | number>;

export interface PlacementWarning {
  code: PlacementWarningCode;
  /**
   * Whether Generera will refuse the week because of what this says. True only where the arithmetic proves it; false
   * is not a promise that it will not (the engine may find another reason), only that this one does not stop it.
   */
  refuses: boolean;
  params?: PlacementWarningParams;
}

/**
 * The judge's rows that stand too close, each added to its row's warnings (the lists are per judged row, as the judge's verdicts are). The judge found them, so that the warning and a save's
 * refusal for the same minutes cannot say different things.
 */
export function withTooClose(
  warned: readonly (readonly PlacementWarning[])[],
  tooClose: readonly { index: number; params: PlacementWarningParams; refusedByEngine: boolean }[],
): PlacementWarning[][] {
  const lists = warned.map((list) => [...list]);
  for (const found of tooClose) lists[found.index]?.push({ code: 'CHANGEOVER', refuses: found.refusedByEngine, params: found.params });
  return lists;
}

/** A warning as an answer states it: whose row it is about, in the answer's own rows. */
export interface PlacementWarningView extends PlacementWarning {
  /** The row's id in the same answer (a post's row, or a block's lesson). */
  rowId: string;
  requirementId: string;
  /** A block's lesson: the block it is in. */
  blockId?: string;
}

/** One lesson of the fixed week. */
export interface FixedItem {
  /** The place in the caller's list of rows to warn about; null for a lesson Generera keeps and for a row beside. */
  row: number | null;
  /** A förläggning with no room: the engine places it itself, at this time (B1). */
  pin: boolean;
  teacherIds: readonly string[];
  groupIds: readonly string[];
  subjectId: string;
  roomId: string | null;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  recurrence: LessonRecurrence;
  startDate: string | null;
  endDate: string | null;
}

export type WarningsByRow = Map<number, PlacementWarning[]>;

const add = (into: WarningsByRow, row: number, warning: PlacementWarning): void => {
  const list = into.get(row);
  if (!list) into.set(row, [warning]);
  else if (!list.some((held) => held.code === warning.code && JSON.stringify(held.params) === JSON.stringify(warning.params))) list.push(warning);
};

/**
 * The class's lunch, added to a row: one warning for a weekday however many sets of weeks the row is in. The class's own hours are the same in every set, so two sets of one row differ in `also` only
 * when the lessons alone leave the class no start in one of them (no word) and not in the other (the hours' words): that is one warning, and it says the words, which hold in both.
 */
const addLunch = (into: WarningsByRow, row: number, warning: PlacementWarning): void => {
  const bare = (params: PlacementWarningParams | undefined): string => JSON.stringify(Object.fromEntries(Object.entries(params ?? {}).filter(([key]) => key !== 'also')));
  const held = into.get(row)?.find((one) => one.code === warning.code && bare(one.params) === bare(warning.params));
  if (held === undefined) return add(into, row, warning);
  if (held.params?.['also'] === undefined && warning.params?.['also'] !== undefined) held.params = { ...held.params!, also: warning.params['also'] };
};

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// ---------------------------------------------------------------------------
// The teacher's day
// ---------------------------------------------------------------------------

/**
 * Whether Generera must refuse this breach: the pins in a week the breach holds are what the engine cannot place.
 * `taking` are the teacher's fixed lessons, ids the position in it.
 */
function dayBreachRefuses(breach: Extract<TeacherDayBreach, { kind: 'DAILY_CAP' }>, items: readonly FixedItem[], lessons: readonly TeachingLesson[]): boolean {
  const weeks = weeksOf(lessons);
  return weeks.some((week) => {
    const onDay = week.filter((lesson) => lesson.dayOfWeek === breach.dayOfWeek);
    const pins = onDay.filter((lesson) => items[Number(lesson.id)]!.pin);
    if (pins.length === 0) return false;
    const locked = onDay.filter((lesson) => !items[Number(lesson.id)]!.pin);
    const placed = pins.reduce((sum, lesson) => sum + (lesson.endMinutes - lesson.startMinutes), 0);
    return placed > Math.max(0, breach.cap - unionMinutes(locked));
  });
}

function daysBreachRefuses(max: number, items: readonly FixedItem[], lessons: readonly TeachingLesson[]): boolean {
  return weeksOf(lessons).some((week) => {
    const locked = new Set(week.filter((lesson) => !items[Number(lesson.id)]!.pin).map((lesson) => lesson.dayOfWeek));
    const pinned = new Set(week.filter((lesson) => items[Number(lesson.id)]!.pin).map((lesson) => lesson.dayOfWeek));
    const beyond = [...pinned].filter((day) => !locked.has(day)).length;
    return beyond > Math.max(0, max - locked.size);
  });
}

/**
 * Lärarens dag over the fixed week: for each teacher with a rule, the breaches the rows make, as one warning on every
 * row of a breach. The arithmetic is the hand edit's (teacherDayBreaches, `about` the rows), so the two say the same
 * thing about the same week.
 */
export function teacherDayWarningsOf(
  items: readonly FixedItem[],
  rules: ReadonlyMap<string, TeacherDayRule>,
  showsHr: boolean,
): { warnings: WarningsByRow; hrTold: string[] } {
  const warnings: WarningsByRow = new Map();
  const hrTold: string[] = [];
  for (const [teacherId, rule] of rules) {
    const mine = items.flatMap((item, position) =>
      item.teacherIds.includes(teacherId)
        ? [
            {
              id: String(position),
              dayOfWeek: item.dayOfWeek,
              startMinutes: item.startMinutes,
              endMinutes: item.endMinutes,
              recurrence: item.recurrence,
              startDate: item.startDate,
              endDate: item.endDate,
            } satisfies TeachingLesson,
          ]
        : [],
    );
    const about = new Set(mine.filter((lesson) => items[Number(lesson.id)]!.row !== null).map((lesson) => lesson.id));
    if (about.size === 0) continue;
    for (const breach of teacherDayBreaches(rule, mine, about)) {
      let warning: PlacementWarning;
      if (breach.kind === 'DAILY_CAP') {
        warning = {
          code: 'TEACHER_DAY_TOO_LONG',
          refuses: dayBreachRefuses(breach, items, mine),
          params: { day: breach.dayOfWeek, minutes: breach.minutes, cap: breach.cap },
        };
      } else if (breach.kind === 'WORK_DAYS') {
        hrTold.push(teacherId);
        warning = showsHr
          ? { code: 'TEACHER_WEEK_TOO_MANY_DAYS', refuses: daysBreachRefuses(breach.max, items, mine), params: { days: breach.days, max: breach.max } }
          : { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', refuses: daysBreachRefuses(breach.max, items, mine) };
      } else {
        hrTold.push(teacherId);
        warning = showsHr
          ? {
              code: 'TEACHER_STRETCH_TOO_LONG',
              refuses: false,
              params: { day: breach.dayOfWeek, minutes: breach.minutes, max: breach.max, breakMinutes: breach.breakMinutes },
            }
          : { code: 'TEACHER_STRETCH_TOO_LONG_HIDDEN', refuses: false };
      }
      for (const id of breach.lessonIds) {
        const row = items[Number(id)]!.row;
        if (row !== null) add(warnings, row, warning);
      }
    }
  }
  return { warnings, hrTold };
}

// ---------------------------------------------------------------------------
// The class's lunch
// ---------------------------------------------------------------------------

/** The school's lunch: a break of `minutes` that starts on the slot grid inside [startMinutes, endMinutes). */
export interface LunchRule {
  startMinutes: number;
  endMinutes: number;
  minutes: number;
}

/**
 * The school's own hours that narrow where a class's break may start, as the judge reads them (class-lunch.ts, E7a): the classes' reservations (undated UNAVAILABLE rows), the frames, the servings, and
 * each class's years (NIOARIG) which the frames and the servings are stated against. Absent: none, as a school with no such hours.
 */
export interface LunchHours {
  reservations: readonly ClassReservation[];
  frames: readonly ClassFrame[];
  servings: readonly ClassServing[];
  spans: ReadonlyMap<string, readonly [number, number]>;
}

/** A meal the school placed by hand: the class eats then, in the weeks it holds, and the day needs no start found. */
export interface HandMeal {
  groupId: string;
  dayOfWeek: number;
  startDate: string | null;
  endDate: string | null;
}

const FIRST_DAY = '0000-01-01';
const LAST_DAY = '9999-12-31';
const dayAfter = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * Whether the meals together hold every day of [from, to], a null bound being the läsår's own (a meal's null bound is
 * open the same way, so only a meal with no bound holds an unbounded stretch).
 */
export function mealsCover(meals: readonly HandMeal[], from: string, to: string): boolean {
  const sorted = meals
    .map((meal) => ({ start: meal.startDate ?? FIRST_DAY, end: meal.endDate ?? LAST_DAY }))
    .sort((a, b) => a.start.localeCompare(b.start));
  // The first day not yet held: every meal must begin on or before it to leave no gap.
  let reach = from;
  for (const meal of sorted) {
    if (meal.start > reach) return false;
    if (meal.end >= to) return true;
    if (meal.end >= reach) reach = dayAfter(meal.end);
  }
  return false;
}

/**
 * The class's lunch over the fixed week: a weekday on which the class's own lessons, in some weeks, leave the break no
 * start inside the school's window. The engine's arithmetic exactly (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK): a break of
 * L minutes starting at s clashes with a lesson [a, b) when s + L > a and s < b, and the starts are the slot grid from
 * the window's start to its end less L. A meal the school placed by hand for the class on that day, in all the weeks
 * the lessons run together, rescues the day (the engine skips a pinned day in every one of its lunch refusals).
 *
 * `classes` are the groups that eat (the home classes); a lesson reaches a class when it names it, as lead group or as
 * an extra group. Refuses when the engine is asked (see ASKED in the file's first paragraphs): `lessonsLeft` is whether
 * any post of the year has a lesson left for it to place, and a pin anywhere in the fixed week is a lesson it places.
 * Absent reads as true, the answer for a caller that has not counted the year's posts (the engine is then asked).
 */
export function classLunchWarningsOf(
  items: readonly FixedItem[],
  lunch: LunchRule,
  classes: ReadonlySet<string>,
  meals: readonly HandMeal[],
  year: YearSpan,
  lessonsLeft = true,
  hours: LunchHours | null = null,
): WarningsByRow {
  const warnings: WarningsByRow = new Map();
  const asked = lessonsLeft || items.some((item) => item.pin);
  const last = lunch.endMinutes - lunch.minutes;
  if (last < lunch.startMinutes) return warnings;
  for (const classId of classes) {
    const ofClass = items.filter((item) => item.groupIds.includes(classId));
    if (!ofClass.some((item) => item.row !== null)) continue;
    const days = [...new Set(ofClass.map((item) => item.dayOfWeek))].sort((a, b) => a - b);
    for (const day of days) {
      const onDay = ofClass.filter((item) => item.dayOfWeek === day);
      if (!onDay.some((item) => item.row !== null)) continue;
      // The meal is every week's: odd and even weeks' lessons are read as one, and only the dates cut the year.
      const sets = weeksOf(onDay.map((item) => ({ ...item, recurrence: 'ALL_WEEKS' as const })), year);
      for (const set of sets) {
        if (!set.some((item) => item.row !== null)) continue;
        // The judge's own question of this class on this weekday over these lessons (class-lunch.ts): none when a start is left, when the class is not here (closed the whole window) and when its own
        // hours leave it nowhere to eat whatever is laid; otherwise what takes part beside the lessons (`also`).
        const detail = new ClassLunch({
          rule: lunch,
          eating: new Set([classId]),
          sharing: new Map(),
          locks: set.map((item) => ({ groupIds: [classId], dayOfWeek: day, startMinutes: item.startMinutes, endMinutes: item.endMinutes })),
          meals: [],
          ...(hours === null
            ? {}
            : {
                reservations: hours.reservations.filter((row) => row.classId === classId),
                frames: hours.frames,
                servings: hours.servings,
                spans: hours.spans,
              }),
        }).detailIn(classId, day, undefined);
        if (detail === null) continue;
        // The days these lessons run together: after the latest start and before the earliest end, inside the läsår.
        const from = set.reduce((max, item) => (item.startDate !== null && item.startDate > max ? item.startDate : max), year.startDate);
        const to = set.reduce((min, item) => (item.endDate !== null && item.endDate < min ? item.endDate : min), year.endDate);
        const handPlaced = meals.filter((meal) => meal.groupId === classId && meal.dayOfWeek === day);
        if (mealsCover(handPlaced, from, to)) continue;
        for (const item of set) {
          if (item.row !== null) {
            addLunch(warnings, item.row, {
              code: 'CLASS_HAS_NO_LUNCH',
              refuses: asked,
              params: { day, windowStart: clock(lunch.startMinutes), windowEnd: clock(lunch.endMinutes), minutes: lunch.minutes, ...(detail.also ? { also: detail.also } : {}) },
            });
          }
        }
      }
    }
  }
  return warnings;
}

/**
 * A warning about a class and a weekday, with no row to sit on (E7a PR 6, g664 L-5): the class's own hours (its reservations, its frame, the servings) leave it nowhere to eat inside the school's lunch window,
 * with or without a lesson. The engine refuses the week whatever is laid then (LUNCH_AVAILABILITY_LEAVES_NO_BREAK, LUNCH_NO_SERVING_FOR_GROUP, LUNCH_CAUSES_LEAVE_NO_BREAK), no row of the week is the cause, and
 * so no row's warning says it. `refuses` is the engine being asked at all (ASKED above). Only the board carries these: it is the whole week's.
 */
export interface ClassWarning {
  code: 'CLASS_HOURS_LEAVE_NO_LUNCH';
  refuses: boolean;
  classId: string;
  params: PlacementWarningParams;
}

/**
 * The classes among `classes` whose own hours alone leave them nowhere to eat on a weekday of the school week, in class and weekday order. `names` says each class's name for the sentence; a class with no name
 * is not asked. The same arithmetic as the judge's (class-lunch.ts `ownHoursLeaveNowhere`), over no lesson at all.
 */
export function classHoursWarningsOf(
  items: readonly FixedItem[],
  lunch: LunchRule,
  classes: ReadonlySet<string>,
  names: ReadonlyMap<string, string>,
  hours: LunchHours | null,
  lessonsLeft = true,
  meals: readonly HandMeal[] = [],
  year: YearSpan | null = null,
): ClassWarning[] {
  if (hours === null || lunch.endMinutes - lunch.minutes < lunch.startMinutes) return [];
  const asked = lessonsLeft || items.some((item) => item.pin);
  const found: ClassWarning[] = [];
  // In the order of the classes' names (and their ids where two have one name), which is the order a reader looks for them in.
  const byName = (a: string, b: string): number => (names.get(a) ?? '').localeCompare(names.get(b) ?? '', 'sv', { numeric: true }) || a.localeCompare(b);
  for (const classId of [...classes].sort(byName)) {
    const className = names.get(classId);
    if (className === undefined) continue;
    const world = new ClassLunch({
      rule: lunch,
      eating: new Set([classId]),
      sharing: new Map(),
      locks: [],
      meals: [],
      reservations: hours.reservations.filter((row) => row.classId === classId),
      frames: hours.frames,
      servings: hours.servings,
      spans: hours.spans,
    });
    for (let day = 1; day <= 5; day += 1) {
      const nowhere = world.ownHoursLeaveNowhere(classId, day);
      if (nowhere === null) continue;
      // A meal the school placed by hand for the class on that weekday, in every week of the läsår, pins the day: the engine skips a pinned day in every one of its lunch refusals, so the class's own hours
      // leave it nothing to refuse there (a meal ON a forbidden start is refused as a meal instead, and is no row of this week either), exactly as classLunchWarningsOf lets it rescue the day.
      if (year !== null && mealsCover(meals.filter((meal) => meal.groupId === classId && meal.dayOfWeek === day), year.startDate, year.endDate)) continue;
      found.push({
        code: 'CLASS_HOURS_LEAVE_NO_LUNCH',
        refuses: asked,
        classId,
        params: { className, day, windowStart: clock(lunch.startMinutes), windowEnd: clock(lunch.endMinutes), minutes: lunch.minutes, also: nowhere.also },
      });
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// A room of the right kind
// ---------------------------------------------------------------------------

/** What a room-less lesson needs: the type of the subject's rooms, by the subject. */
export interface RoomFacts {
  /** The type each room has; a room of no type is of none. */
  typeOfRoom: ReadonlyMap<string, string | null>;
  /** How many rooms each type has. */
  roomsOfType: ReadonlyMap<string, number>;
  /** The type each subject needs, when it needs one. */
  typeOfSubject: ReadonlyMap<string, string | null>;
  /** The name of each type, for the sentence. */
  nameOfType: ReadonlyMap<string, string>;
  /** The types with a room that takes several lessons at once (Placeringsregler, rule 3): not counted, since one lesson to a room is no longer the engine's count. */
  shareable?: ReadonlySet<string>;
}

/**
 * A pin with no room of its subject's type free at its time, among what is fixed. The rooms the fixed lessons hold
 * and the other pins' (each takes one of its own type) are counted over the weeks they run together; the pin is
 * warned when, at any minute of its lesson, they come to more than the rooms the type has. Always refuses.
 *
 * Only a subject that needs a type is asked: one that does not takes any room, and the engine has no kind to run out
 * of. A room's capacity, years and unavailable hours are not asked, which leaves the count too generous and so quiet.
 */
export function noRoomWarningsOf(items: readonly FixedItem[], facts: RoomFacts): WarningsByRow {
  const warnings: WarningsByRow = new Map();
  const typeOfItem = (item: FixedItem): string | null =>
    item.roomId === null ? (item.pin ? (facts.typeOfSubject.get(item.subjectId) ?? null) : null) : (facts.typeOfRoom.get(item.roomId) ?? null);
  const types = new Set(
    items
      .filter((item) => item.pin && item.roomId === null && item.row !== null)
      .map(typeOfItem)
      .filter((type): type is string => type !== null && !(facts.shareable?.has(type) ?? false)),
  );
  for (const type of types) {
    const holding = items.filter((item) => typeOfItem(item) === type);
    const rooms = facts.roomsOfType.get(type) ?? 0;
    for (const week of weeksOf(holding)) {
      for (const pin of week.filter((item) => item.pin && item.roomId === null && item.row !== null)) {
        const against = week.filter((item) => item.dayOfWeek === pin.dayOfWeek && item.startMinutes < pin.endMinutes && pin.startMinutes < item.endMinutes);
        // The most lessons at one moment inside the pin's own lesson: the busiest start among the pin and those that overlap it.
        const moments = [pin.startMinutes, ...against.map((item) => item.startMinutes).filter((start) => start > pin.startMinutes && start < pin.endMinutes)];
        const busiest = Math.max(...moments.map((at) => against.filter((item) => item.startMinutes <= at && at < item.endMinutes).length));
        if (busiest > rooms) {
          add(warnings, pin.row!, {
            code: 'NO_ROOM_FREE',
            refuses: true,
            params: { day: pin.dayOfWeek, start: clock(pin.startMinutes), end: clock(pin.endMinutes), roomType: facts.nameOfType.get(type) ?? '' },
          });
        }
      }
    }
  }
  return warnings;
}

// ---------------------------------------------------------------------------

export interface WarningInput {
  items: readonly FixedItem[];
  /** How many rows are to be warned about. */
  rows: number;
  teacherRules: ReadonlyMap<string, TeacherDayRule>;
  showsHr: boolean;
  lunch: { rule: LunchRule; classes: ReadonlySet<string>; meals: readonly HandMeal[]; year: YearSpan; hours?: LunchHours } | null;
  rooms: RoomFacts | null;
  /** Whether any post of the year has a lesson left for the engine to place (classLunchWarningsOf). Absent: true. */
  lessonsLeft?: boolean;
}

/** Every warning, per row, in a fixed order: the teacher's day, the class's lunch, the room. */
export function placementWarningsOf(input: WarningInput): { byRow: PlacementWarning[][]; hrTold: string[] } {
  const parts: WarningsByRow[] = [];
  const day = teacherDayWarningsOf(input.items, input.teacherRules, input.showsHr);
  parts.push(day.warnings);
  if (input.lunch) parts.push(classLunchWarningsOf(input.items, input.lunch.rule, input.lunch.classes, input.lunch.meals, input.lunch.year, input.lessonsLeft, input.lunch.hours ?? null));
  if (input.rooms) parts.push(noRoomWarningsOf(input.items, input.rooms));
  const byRow = Array.from({ length: input.rows }, (_, row) => parts.flatMap((part) => part.get(row) ?? []));
  return { byRow, hrTold: [...new Set(day.hrTold)] };
}
