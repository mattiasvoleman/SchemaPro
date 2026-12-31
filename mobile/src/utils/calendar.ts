/**
 * The arithmetic of the date and time pickers. Dates are "YYYY-MM-DD" and built from their parts, never parsed as instants (i18n/format.ts).
 */

export interface Month {
  readonly year: number;
  /** 1–12. */
  readonly month: number;
}

const pad2 = (value: number): string => (value < 10 ? `0${value}` : String(value));

export const monthOf = (date: string): Month => ({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) });

export function shiftMonth({ year, month }: Month, by: number): Month {
  const at = new Date(Date.UTC(year, month - 1 + by, 1));
  return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1 };
}

/** The weeks of a month, Monday first, seven cells each; null before the first day and after the last. */
export function monthGrid({ year, month }: Month): Array<Array<string | null>> {
  const lead = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: Array<string | null> = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= length; day += 1) cells.push(`${year}-${pad2(month)}-${pad2(day)}`);
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/** The hours and minutes a school day's absence is told in. */
export const HOURS: readonly string[] = Array.from({ length: 15 }, (_, index) => pad2(6 + index));
export const MINUTES: readonly string[] = Array.from({ length: 12 }, (_, index) => pad2(index * 5));
