import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addDays, dayOf, parseDay } from '../../calendar/school-weeks';
import { heldPeriodsOf, yearPeriodsOf, type HeldWindow, type YearPeriods } from '../../optimization/year-periods';
import { classesWithoutBreak, type ClassFrame, type ClassLunchWorld, type ClassReservation, type ClassServing, type LunchLock } from '../class-lunch';

/*
 * What class-lunch.narrow.spec.ts and class-lunch.serving.spec.ts share: the oracle's cases as the fixture writes them (optimization-engine/tests/test_class_lunch_narrow_oracle.py and
 * test_class_lunch_serving_oracle.py), the world each is, the cut of its läsår, and what the gateway answers for of the engine's refusals (the narrow spec's header says how it is read).
 */

export type Window = [number | null, number | null] | null;
export interface Cut {
  periods: number;
  weeks: number[];
  odd: number[];
  weekPeriods: Array<number | null>;
  locks: Array<boolean[] | null>;
  meals: Array<boolean[] | null>;
}
export type Code = 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK' | 'LUNCH_PLACEMENT_COLLIDES' | 'LUNCH_AVAILABILITY_LEAVES_NO_BREAK' | 'LUNCH_CAUSES_LEAVE_NO_BREAK' | 'LUNCH_NO_SERVING_FOR_GROUP';
export interface Case {
  window: [number, number, number];
  classes: string[];
  teaching: string[];
  pairs: Array<[string, string]>;
  calendar: { weeks: number; closed: number[] };
  locks: Array<[string[], number, number, number, boolean, Window, boolean]>;
  meals: Array<[string, number, number, Window]>;
  narrow: {
    spans: Record<string, [number, number] | null>;
    closed: Array<['GROUP' | 'GRADE', string | [number, number], number | null, number, number, string | null]>;
    frames: Array<[number, number, number | null, number, number]>;
  };
  /** The school's servings, when the case has any: years low, high, weekday or null, begin, end. */
  servings?: Array<[number, number, number | null, number, number]>;
  cut: Cut;
  expected: Array<[string, number, number, Code, string]>;
  alone: Array<[string, number, Code, string]>;
  /** For a cell where the engine names a meal on a lock: what it says of the same cell with the placed meals and no locked lesson (class, weekday, period, code, what). Absent from a fixture before it. */
  mealsAlone?: Array<[string, number, number, Code, string]>;
  rule: boolean;
}

export const casesOf = (fixture: string): Case[] => (JSON.parse(readFileSync(join(__dirname, fixture), 'utf8')) as { cases: Case[] }).cases;
export const START = '2026-08-17';
export const dayAt = (offset: number): string => dayOf(addDays(parseDay(START), offset));
const held = (window: Window): HeldWindow => ({ startDate: window?.[0] == null ? null : dayAt(window[0]), endDate: window?.[1] == null ? null : dayAt(window[1]) });

/** The cut of the läsår the way the gateway makes it, for the windows of the world's locks and then its meals (as class-lunch.dated.spec.ts). */
export function cutOf(sample: Case): YearPeriods | null {
  const year = { startDate: START, endDate: dayAt(sample.calendar.weeks * 7 - 1) };
  const breaks = sample.calendar.closed.map((week) => ({ startDate: parseDay(dayAt(week * 7)), endDate: parseDay(dayAt(week * 7 + 6)), minGradeLevel: null, maxGradeLevel: null }));
  const windows = [...sample.locks.map((lock) => lock[5]), ...sample.meals.map((meal) => meal[3])].map((window) => [held(window)]);
  return yearPeriodsOf(year, windows, { breaks, grades: [7] });
}

/**
 * The reservations a caller hands the arithmetic: the undated UNAVAILABLE rows of a CLASS (`GROUP`), and no other (the engine leaves out a year range's, a dated one's and any other kind's for lunch:
 * the readers filter, and the DB probe holds them to it).
 */
const reservationsOf = (sample: Case): ClassReservation[] =>
  sample.narrow.closed.flatMap(([kind, target, dayOfWeek, startMinutes, endMinutes, date]): ClassReservation[] => (kind === 'GROUP' && date === null ? [{ classId: target as string, dayOfWeek, startMinutes, endMinutes }] : []));
const framesOf = (sample: Case): ClassFrame[] => sample.narrow.frames.map(([minGrade, maxGrade, dayOfWeek, startMinutes, endMinutes]) => ({ minGrade, maxGrade, dayOfWeek, startMinutes, endMinutes }));
const servingsOf = (sample: Case): ClassServing[] => (sample.servings ?? []).map(([minGrade, maxGrade, dayOfWeek, startMinutes, endMinutes]) => ({ minGrade, maxGrade, dayOfWeek, startMinutes, endMinutes }));
const spansOf = (sample: Case): Map<string, readonly [number, number]> => new Map(Object.entries(sample.narrow.spans).flatMap(([klass, span]) => (span === null ? [] : [[klass, span] as [string, [number, number]]])));

export function worldOf(sample: Case, periods: YearPeriods | null): ClassLunchWorld {
  const sharing = new Map<string, string[]>();
  for (const [first, second] of sample.pairs) {
    for (const [owner, other] of [[first, second], [second, first]] as const) {
      const list = sharing.get(owner) ?? [];
      if (!list.includes(other)) list.push(other);
      sharing.set(owner, list);
    }
  }
  const mask = (index: number): boolean[] | undefined => (periods === null ? undefined : (periods.masks[index] ?? undefined));
  return {
    rule: { startMinutes: sample.window[0], endMinutes: sample.window[1], minutes: sample.window[2] },
    eating: new Set(sample.classes),
    sharing,
    ...(periods === null ? {} : { periodCount: periods.weeks.length }),
    locks: sample.locks.map(([groupIds, dayOfWeek, startMinutes, endMinutes, odd], index): LunchLock => {
      const periodsOfLock = heldPeriodsOf(periods, mask(index), odd ? 'ODD_WEEKS' : 'ALL_WEEKS');
      return { groupIds, dayOfWeek, startMinutes, endMinutes, ...(periodsOfLock ? { periods: periodsOfLock } : {}) };
    }),
    meals: sample.meals.map(([groupId, dayOfWeek, startMinutes], index) => {
      const periodsOfMeal = mask(sample.locks.length + index);
      return { groupId, dayOfWeek, startMinutes, ...(periodsOfMeal ? { periods: periodsOfMeal } : {}) };
    }),
    reservations: reservationsOf(sample),
    frames: framesOf(sample),
    spans: spansOf(sample),
    ...(sample.servings === undefined ? {} : { servings: servingsOf(sample) }),
  };
}

export const keyOf = (klass: string, day: number, period: number, kind: string, causes: string): string => `${klass}|${day}|${period}|${kind}|${causes}`;

/** What the gateway answers for, read off the engine's refusals (the header says how). */
export function expectedVerdicts(sample: Case): string[] {
  const alone = new Set(sample.alone.map(([klass, day]) => `${klass}|${day}`));
  // A meal on a lock is a landing's only when the engine does not refuse the cell's meals without the locks too (g662 L-3): a meal on the class's own reservation is refused all the same.
  const mealsAlone = new Set((sample.mealsAlone ?? []).map(([klass, day, period]) => `${klass}|${day}|${period}`));
  const out: string[] = [];
  for (const [klass, day, period, code, detail] of sample.expected) {
    if (code === 'LUNCH_PLACEMENT_COLLIDES') {
      if (detail === 'locked' && !mealsAlone.has(`${klass}|${day}|${period}`)) out.push(keyOf(klass, day, period, 'MEAL_ON_LOCK', ''));
      continue;
    }
    if (alone.has(`${klass}|${day}`)) continue;
    if (code === 'LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK') out.push(keyOf(klass, day, period, 'NO_BREAK', ''));
    else if (code === 'LUNCH_CAUSES_LEAVE_NO_BREAK' && detail.startsWith('locked')) out.push(keyOf(klass, day, period, 'NO_BREAK', detail === 'locked' ? '' : detail));
  }
  return out.sort();
}
export const verdictsOf = (world: ClassLunchWorld): string[] => classesWithoutBreak(world).map((entry) => keyOf(entry.classId, entry.dayOfWeek, entry.period ?? -1, entry.kind, entry.causes ?? '')).sort();


/**
 * Whether the words of a class warning (`ownHoursLeaveNowhere`'s `also`) are the ones the engine names for the same cell with no lock and no meal (`alone`: its code and, for LUNCH_CAUSES_LEAVE_NO_BREAK, its `causes`):
 * the frames and servings alone (LUNCH_NO_SERVING_FOR_GROUP) are `declared` and/or `served` and never `closed`, the reservations alone (LUNCH_AVAILABILITY_LEAVES_NO_BREAK) are `closed` and no other, and the hours together
 * (LUNCH_CAUSES_LEAVE_NO_BREAK) say `closed` when the engine's `causes` does and a word of the frames or the servings when it says `declared`.
 */
export function alsoIsWhatTheEngineNames(also: string, code: Code, causes: string): boolean {
  const words = also.split('_').filter((word) => word !== '');
  const declared = words.filter((word) => word === 'declared' || word === 'served');
  if (code === 'LUNCH_NO_SERVING_FOR_GROUP') return !words.includes('closed') && declared.length > 0;
  if (code === 'LUNCH_AVAILABILITY_LEAVES_NO_BREAK') return words.length === 1 && words[0] === 'closed';
  if (code === 'LUNCH_CAUSES_LEAVE_NO_BREAK') return words.includes('closed') === causes.includes('closed') && (declared.length > 0) === causes.includes('declared');
  return false;
}
