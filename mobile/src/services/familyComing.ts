import { apiRequest } from './api';
import { dateParts, shiftDate } from '../i18n/format';

/**
 * "Kommande": a pupil's tests, hand-ins, dated homework and booked exams
 * ahead — GET /api/v1/family/coming, the read the web's /student and /guardian
 * cards make.
 *
 * The gateway answers under the reader's own RLS: another family's child is
 * the same 404 as an unknown id, a guardian is given nothing of a child of age
 * (`ofAge`), and no row names a teacher, a group or who wrote it. Dates are the
 * school's YYYY-MM-DD and times its HH:MM, drawn as they come.
 *
 * The rules below mirror web/lib/coming.ts: the app is its own package, and a
 * short rule is cheaper to keep in step than a build-time link between the two.
 */

export const COMING_TYPES = ['EXAM', 'HAND_IN', 'HOMEWORK', 'PLANNED_EXAM'] as const;
export type ComingType = (typeof COMING_TYPES)[number];

export interface ComingItem {
  readonly type: ComingType;
  readonly id: string;
  readonly date: string;
  readonly subject: string;
  readonly subjectColor: string | null;
  readonly title: string | null;
  readonly details: string | null;
  readonly start: string | null;
  readonly end: string | null;
  readonly cancelled: boolean;
}

export interface FamilyComing {
  readonly student: { readonly id: string; readonly firstName: string };
  readonly today: string;
  readonly from: string;
  readonly to: string;
  /** A guardian of a pupil of age: nothing is listed. */
  readonly ofAge: boolean;
  readonly items: readonly ComingItem[];
}

export interface ComingRange {
  readonly from: string;
  readonly to: string;
}

/** The longest period the gateway answers in one read. */
const COMING_MAX_DAYS = 366;
/** What "four weeks more" adds. */
const COMING_STEP_DAYS = 28;

/** A child's list, or the pupil's own; `range` null is the gateway's default, eight weeks from the school's today. */
export function fetchFamilyComing(studentId: string, range: ComingRange | null): Promise<FamilyComing> {
  const period = range ? `&from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}` : '';
  return apiRequest<FamilyComing>(`/api/v1/family/coming?studentId=${encodeURIComponent(studentId)}${period}`, { noStore: true });
}

/** The range one step further out, never longer than the gateway answers. */
export function longerRange(range: ComingRange): ComingRange {
  const longest = shiftDate(range.from, COMING_MAX_DAYS - 1);
  const next = shiftDate(range.to, COMING_STEP_DAYS);
  return { from: range.from, to: next < longest ? next : longest };
}

export const mayShowMore = (range: ComingRange): boolean => range.to < shiftDate(range.from, COMING_MAX_DAYS - 1);

/**
 * The rows this build can draw, and how many it cannot. A kind added after the
 * build is counted and said, never drawn as something else and never left out
 * in silence: a family would take the list for the whole of it.
 */
export function knownItems(items: readonly ComingItem[]): { readonly known: ComingItem[]; readonly unknown: number } {
  const known = items.filter((item) => (COMING_TYPES as readonly string[]).includes(item.type));
  return { known, unknown: items.length - known.length };
}

export interface ComingWeek {
  /** The week's Monday. */
  readonly from: string;
  /** Its ISO week number. */
  readonly number: number;
  readonly items: ComingItem[];
}

/** Monday of the ISO week a date is in, and that week's number, by its components. */
function weekOf(date: string): { from: string; number: number } {
  const { year, month, day } = dateParts(date);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7;
  const from = shiftDate(date, 1 - weekday);
  // The week belongs to the year its Thursday is in.
  const thursday = dateParts(shiftDate(from, 3));
  const at = Date.UTC(thursday.year, thursday.month - 1, thursday.day);
  return { from, number: Math.floor((at - Date.UTC(thursday.year, 0, 1)) / 86_400_000 / 7) + 1 };
}

/** The list by ISO week, in the order the gateway gave the items. */
export function weeksOf(items: readonly ComingItem[]): ComingWeek[] {
  const weeks: ComingWeek[] = [];
  for (const item of items) {
    const { from, number } = weekOf(item.date);
    const last = weeks[weeks.length - 1];
    if (last && last.from === from) last.items.push(item);
    else weeks.push({ from, number, items: [item] });
  }
  return weeks;
}
