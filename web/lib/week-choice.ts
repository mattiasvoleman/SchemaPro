import { startOfIsoWeek } from "@/lib/utils";

/*
 * ONE WEEK OF THE GRUNDSCHEMA. A läsår cut into periods has lessons that never share a week. A report that lays them on top of each other reads a week nobody
 * has: a lesson of one period fills a hole of another. So a report names its week, and reads the lessons that run in it. Used by /admin/gaps.
 */

const pad = (value: number) => String(value).padStart(2, "0");

/** The date as the school's calendar writes it, YYYY-MM-DD, from the clock on the wall. */
export const localDay = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export function parsedDay(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

export const mondayOf = (day: string): string => localDay(startOfIsoWeek(parsedDay(day)));

/** The date of the week's ISO weekday, 1-7. */
export function dateOfWeekday(monday: string, day: number): string {
  const date = parsedDay(monday);
  date.setDate(date.getDate() + day - 1);
  return localDay(date);
}

/** Whether a written date is a day of the läsår. A date field lets through any year, also one of five or six figures, which compares wrong as text. */
export const inYear = (day: string, year: { startDate: string; endDate: string }): boolean =>
  /^\d{4}-/.test(day) && day >= year.startDate.slice(0, 10) && day <= year.endDate.slice(0, 10);

/**
 * Today where the year holds it and holds a school day of its week; else the first whole week of the year. A year may start on a Saturday, and the weekdays of
 * that week are no days of it.
 */
export function startWeek(year: { startDate: string; endDate: string }, today: string): string {
  if (inYear(today, year) && [1, 2, 3, 4, 5].some((day) => inYear(dateOfWeekday(mondayOf(today), day), year))) return today;
  const first = parsedDay(year.startDate.slice(0, 10));
  const monday = startOfIsoWeek(first);
  if (monday < first) monday.setDate(monday.getDate() + 7);
  return localDay(monday);
}

/** Whether a lesson's dates, both ends included, hold `on`. A saved version may hold a full timestamp where the grid holds a date. */
export const runsOn = (lesson: { startDate?: string | null; endDate?: string | null }, on: string): boolean =>
  !(lesson.startDate && lesson.startDate.slice(0, 10) > on) && !(lesson.endDate && lesson.endDate.slice(0, 10) < on);

/**
 * The lessons that run in the week of `monday`, each judged on the date of its own weekday: a weekday outside the läsår is no day of the schedule, whatever the
 * lesson's dates say. Odd and even weeks are left to whoever reads them.
 */
export function lessonsOfWeek<T extends { dayOfWeek: number; startDate?: string | null; endDate?: string | null }>(
  lessons: readonly T[],
  monday: string,
  year: { startDate: string; endDate: string },
): T[] {
  return lessons.filter((lesson) => {
    const on = dateOfWeekday(monday, lesson.dayOfWeek);
    return inYear(on, year) && runsOn(lesson, on);
  });
}
