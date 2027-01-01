import { apiRequest } from './api';
import { areMonths, type AttendanceMonth } from './childAttendance';

/*
 * The signed-in pupil's own attendance, a läsår at a time (src/attendance/student-attendance.service.ts;
 * web/lib/own-attendance.ts says the same). Nothing of it is stored on the phone.
 */

export interface OwnAttendanceYear {
  /** The läsår shown, to its last day or to today. Null when the school has had none yet. */
  readonly year: { readonly id: string; readonly name: string; readonly from: string; readonly to: string } | null;
  /** The läsår to choose between, newest first. */
  readonly years: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Marks from before this day have been purged by the school. */
  readonly purgedBefore: string | null;
  /** Lessons somebody has marked the pupil on, and how many of them they were at, on time or late. */
  readonly marked: number;
  readonly attended: number;
  readonly months: readonly AttendanceMonth[];
}

const hasTexts = (value: unknown, keys: readonly string[]): boolean =>
  typeof value === 'object' && value !== null && keys.every((key) => typeof (value as Record<string, unknown>)[key] === 'string');

/** An installed app outlives the gateway it was written for: a body it cannot draw is a failed fetch, not a crash. */
function isDrawable(answer: unknown): answer is OwnAttendanceYear {
  if (typeof answer !== 'object' || answer === null) return false;
  const view = answer as Record<string, unknown>;
  return (
    (view['year'] === null || hasTexts(view['year'], ['id', 'name', 'from', 'to'])) &&
    Array.isArray(view['years']) &&
    view['years'].every((year) => hasTexts(year, ['id', 'name'])) &&
    (view['purgedBefore'] === null || typeof view['purgedBefore'] === 'string') &&
    typeof view['marked'] === 'number' &&
    typeof view['attended'] === 'number' &&
    areMonths(view['months'])
  );
}

/** Whose attendance it is is the token's to say. `yearId` null: today's läsår. */
export async function fetchOwnAttendanceYear(yearId: string | null): Promise<OwnAttendanceYear> {
  const query = yearId === null ? '' : `?yearId=${encodeURIComponent(yearId)}`;
  const answer = await apiRequest<unknown>(`/api/v1/attendance/mine/year${query}`, { noStore: true });
  if (!isDrawable(answer)) throw new Error('The attendance answer has a form this app does not know.');
  return answer;
}

/** How many of the month's marked lessons the pupil was at, on time or late: the others are listed as away. */
export function attendedIn(month: AttendanceMonth): number {
  const away = month.days.flatMap((day) => day.lessons).filter((lesson) => lesson.mark === 'ABSENT' || lesson.mark === 'EXCUSED').length;
  return month.lessons - away;
}
