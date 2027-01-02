import type { Locale } from './translate';

/**
 * Dates and times in the reader's language, without Intl.
 *
 * Hermes' Intl support depends on how the engine was built, and
 * toLocaleTimeString's hour cycle follows the device's region rather than the
 * app's language: a Swedish reader on an American-region phone got "8:05 AM".
 * Jest runs on Node's full ICU and would pass whatever the device does, so
 * these are hand-written tables and arithmetic instead — the same output on
 * every engine, and testable for what a phone will actually show.
 *
 *   * times are 24-hour, zero-padded, on the DEVICE's clock for an instant
 *     ("08:05"): an ISO instant from the database is a moment, and the phone
 *     shows it where the phone is — as the screens always have;
 *   * a server date "YYYY-MM-DD" is split into its components and never passed
 *     to new Date('YYYY-MM-DD'), which parses as UTC midnight and is the
 *     previous day anywhere west of Greenwich.
 */

const WEEKDAYS: Record<Locale, readonly string[]> = {
  // Sunday first, as Date#getDay counts.
  sv: ['söndag', 'måndag', 'tisdag', 'onsdag', 'torsdag', 'fredag', 'lördag'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};

const WEEKDAYS_SHORT: Record<Locale, readonly string[]> = {
  sv: ['sön', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
};

const MONTHS: Record<Locale, readonly string[]> = {
  sv: ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};

const MONTHS_SHORT: Record<Locale, readonly string[]> = {
  sv: ['jan', 'feb', 'mars', 'apr', 'maj', 'juni', 'juli', 'aug', 'sep', 'okt', 'nov', 'dec'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

const pad2 = (value: number): string => (value < 10 ? `0${value}` : String(value));

/** The components of a "YYYY-MM-DD" (any trailing time is ignored). */
export function dateParts(date: string): { year: number; month: number; day: number } {
  const [year, month, day] = date.slice(0, 10).split('-').map(Number) as [number, number, number];
  return { year, month, day };
}

/** Sunday-first weekday of a calendar date, by its components. */
function weekdayIndex(date: string): number {
  const { year, month, day } = dateParts(date);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** "tisdag" / "Tuesday" — a calendar date's weekday, as it stands inside a sentence. */
export function weekdayName(date: string, locale: Locale): string {
  return WEEKDAYS[locale][weekdayIndex(date)]!;
}

/** "08:05" — an instant on the device's clock, 24-hour. */
export function formatTime(iso: string): string {
  const at = new Date(iso);
  return `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

/** "08:00–08:45". */
export function formatTimeRange(startIso: string, endIso: string): string {
  return `${formatTime(startIso)}–${formatTime(endIso)}`;
}

/** "tisdag 13 oktober" / "Tuesday 13 October" — a calendar date, no zone involved. */
export function formatDayHeading(date: string, locale: Locale): string {
  const { month, day } = dateParts(date);
  return `${WEEKDAYS[locale][weekdayIndex(date)]} ${day} ${MONTHS[locale][month - 1]}`;
}

/** "23 mars 2027" / "23 March 2027" — a calendar date with its year. */
export function formatDate(date: string, locale: Locale): string {
  const { year, month, day } = dateParts(date);
  return `${day} ${MONTHS[locale][month - 1]} ${year}`;
}

/** "tisdag 23 mars 2027" — a calendar date in full, as a picker's day is read aloud. */
export function formatFullDay(date: string, locale: Locale): string {
  return `${formatDayHeading(date, locale)} ${dateParts(date).year}`;
}

/** "tis 23 mars 2027" — a calendar date as a chosen day is shown. */
export function formatPickedDay(date: string, locale: Locale): string {
  const { year, month, day } = dateParts(date);
  return `${WEEKDAYS_SHORT[locale][weekdayIndex(date)]} ${day} ${MONTHS_SHORT[locale][month - 1]} ${year}`;
}

/** "mars 2027" / "March 2027" — the month a calendar shows. */
export function formatMonth(year: number, month: number, locale: Locale): string {
  return `${MONTHS[locale][month - 1]} ${year}`;
}

/** The calendar's column heads, Monday first. */
export function weekdayHeads(locale: Locale): readonly string[] {
  const [sunday, ...rest] = WEEKDAYS_SHORT[locale];
  return [...rest, sunday!];
}

/**
 * "tis 10:15": where a lesson moved for its day stood, with the date when that
 * was another week than the one it is held in ("fre 16 okt 10:15").
 */
export function movedFromWhen(from: { readonly date: string; readonly start: string }, on: string, locale: Locale): string {
  const mondayOf = (date: string): string => shiftDate(date, -((weekdayIndex(date) + 6) % 7));
  const weekday = WEEKDAYS_SHORT[locale][weekdayIndex(from.date)];
  const day = mondayOf(from.date) === mondayOf(on) ? weekday : `${weekday} ${formatShortDate(from.date, locale)}`;
  return `${day} ${from.start}`;
}

/** "13 okt" / "13 Oct" — a calendar date, short. */
export function formatShortDate(date: string, locale: Locale): string {
  const { month, day } = dateParts(date);
  return `${day} ${MONTHS_SHORT[locale][month - 1]}`;
}

/** "tis 13 okt 08:00" / "Tue 13 Oct 08:00" — an instant on the device's clock. */
export function formatDateTime(iso: string, locale: Locale): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${WEEKDAYS_SHORT[locale][at.getDay()]} ${at.getDate()} ${MONTHS_SHORT[locale][at.getMonth()]} ${formatTime(iso)}`;
}

/** "tis 13 okt" — the device's calendar day of an instant. */
export function formatDayOfInstant(iso: string, locale: Locale): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${WEEKDAYS_SHORT[locale][at.getDay()]} ${at.getDate()} ${MONTHS_SHORT[locale][at.getMonth()]}`;
}

/** The device's calendar date of an instant, "YYYY-MM-DD" — for "today" on the phone. */
export function localDate(at: Date = new Date()): string {
  return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;
}

/**
 * Today as the school counts it, "YYYY-MM-DD": the gateway's schoolToday for
 * the child when it said one, the phone's own day only when an older gateway
 * did not. The gateway holds a report and a leave to the school's day, and a
 * phone abroad is on another: in New York at 20:00 it is already tomorrow in
 * Stockholm, in Bangkok at 03:00 still yesterday.
 */
export function schoolDate(schoolToday: string | undefined, at: Date = new Date()): string {
  return schoolToday ?? localDate(at);
}

/** A calendar date shifted by whole days, by its components. */
export function shiftDate(date: string, days: number): string {
  const { year, month, day } = dateParts(date);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}
