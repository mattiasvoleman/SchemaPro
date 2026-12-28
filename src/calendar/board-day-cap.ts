import type { YearSpan } from '../common/teacher-day';
import { isoWeekNumber } from './lesson-recurrence';
import { addDays, dayOf, parseDay, weeksOfYear, weeksWithSchool, type SchoolDays } from './school-weeks';

/*
 * DAGSTAKET, AS THE BOARD'S RULE: "Max lektioner per dag" (LunchSettings.maxLessonsPerDayPerGroup), counted as Generera counts it.
 *
 * The engine counts LESSONS, not minutes (a double lesson is one), of each group a lesson stands on (the requirement's group; a locked lesson on every group it is for, and never more
 * on a class because a teaching group of its pupils has one), on each weekday of each real week: an odd week and an even week are counted apart, and so are the parts of the year that
 * dated lessons make. The board's proposals are held to the same count; a person's own change is told.
 *
 * ONLY WHAT A CHANGE BRINGS IN COUNTS. A day is against a change when some week of it holds more lessons after the change than before it AND more than the cap. A day that already
 * passes the cap locks nothing: moving off it is free, moving within it is free, and only an added lesson is refused.
 *
 * PURE. The weeks asked are the two of an alternating year when nothing is dated, and the läsår's weeks with a school day when something is.
 */

/** What the count needs of a lesson: the weeks it runs in. */
export interface CapLesson {
  startDate: string | null;
  endDate: string | null;
  recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS' | null;
}

/** The läsår, for the weeks of a dated world. */
export interface CapYear {
  span: YearSpan;
  schoolDays?: SchoolDays | undefined;
}

export interface CapWeek {
  /** The week's Monday, or null for the two stand-ins of a world with no dates. */
  monday: string | null;
  odd: boolean;
}

const UNDATED: readonly CapWeek[] = [
  { monday: null, odd: true },
  { monday: null, odd: false },
];

/** The weeks of the läsår with a school day, each with its parity: what a world with something dated is counted over. */
export function capWeeksOfYear(year: CapYear): CapWeek[] {
  const school = weeksWithSchool(year.span, year.schoolDays);
  return weeksOfYear(year.span)
    .filter((_, index) => school[index])
    .map(({ monday }) => ({ monday, odd: isoWeekNumber(parseDay(monday)) % 2 === 1 }));
}

export const isDatedLesson = (lesson: CapLesson): boolean => lesson.startDate !== null || lesson.endDate !== null;

/**
 * The weeks to count over, for these lessons: the läsår's when one of them has dates, else the odd and the even week. A dated lesson in a world whose läsår was not read is counted in
 * both stand-ins, whatever its dates: the stricter reading.
 */
export function capWeeksFor(lessons: Iterable<CapLesson>, weeksOfTheYear: () => readonly CapWeek[] | null): readonly CapWeek[] {
  for (const lesson of lessons) {
    if (isDatedLesson(lesson)) return weeksOfTheYear() ?? UNDATED;
  }
  return UNDATED;
}

/** Whether a lesson on `dayOfWeek` is held in the week. */
export function runsInCapWeek(lesson: CapLesson, week: CapWeek, dayOfWeek: number): boolean {
  if (lesson.recurrence === 'ODD_WEEKS' && !week.odd) return false;
  if (lesson.recurrence === 'EVEN_WEEKS' && week.odd) return false;
  if (week.monday === null || !isDatedLesson(lesson)) return true;
  const date = dayOf(addDays(parseDay(week.monday), dayOfWeek - 1));
  return (lesson.startDate === null || lesson.startDate <= date) && (lesson.endDate === null || lesson.endDate >= date);
}

const countIn = (lessons: readonly CapLesson[], week: CapWeek, dayOfWeek: number): number =>
  lessons.reduce((count, lesson) => count + (runsInCapWeek(lesson, week, dayOfWeek) ? 1 : 0), 0);

/** The most lessons any week holds on the day. */
export function mostOnDay(lessons: readonly CapLesson[], dayOfWeek: number, weeks: readonly CapWeek[]): number {
  return weeks.reduce((most, week) => Math.max(most, countIn(lessons, week, dayOfWeek)), 0);
}

/**
 * The count of the fullest week in which a change brings the day past the cap, or null: a week holding more after than before and more than the cap. `before` is the day as it stands,
 * `after` as it would stand.
 */
export function dayCapPassed(before: readonly CapLesson[], after: readonly CapLesson[], cap: number, dayOfWeek: number, weeks: readonly CapWeek[]): number | null {
  if (after.length <= cap) return null;
  let worst: number | null = null;
  for (const week of weeks) {
    const now = countIn(after, week, dayOfWeek);
    if (now > cap && now > countIn(before, week, dayOfWeek)) worst = Math.max(worst ?? 0, now);
  }
  return worst;
}
