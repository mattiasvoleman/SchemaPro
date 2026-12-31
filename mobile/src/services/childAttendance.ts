import { apiRequest } from './api';

/*
 * The child's attendance as the gateway hands it to a guardian (N1,
 * src/guardian-attendance; web/lib/guardian-attendance.ts says the same).
 *
 * Nothing of it is stored on the phone: it is asked for when the screen is
 * looked at and lives in the screen's memory, so a school that stops showing
 * it, or a child who comes of age, leaves nothing behind.
 */

/** What a listed lesson says. A lesson the child was present at is not listed. */
export type AttendanceMark = 'ABSENT' | 'EXCUSED' | 'LATE' | 'NOT_REPORTED' | 'NOT_REPORTED_YET';

export interface AttendanceLesson {
  /** The school's clock, HH:MM. */
  readonly start: string;
  readonly end: string;
  readonly subject: string;
  readonly mark: AttendanceMark;
  /** An absence report, or a granted leave, covers the lesson's time. */
  readonly cover: 'REPORTED' | 'LEAVE' | null;
}

export interface AttendanceSums {
  readonly excusedMinutes: number;
  readonly unexcusedMinutes: number;
  readonly lateCount: number;
}

export interface AttendanceDay {
  readonly date: string;
  /** null: half of the day's lessons or more are not reported. */
  readonly sums: AttendanceSums | null;
  readonly lessons: readonly AttendanceLesson[];
}

export interface AttendanceMonth {
  /** YYYY-MM. */
  readonly month: string;
  /** Lessons that count: every one but today's that nobody has marked yet. */
  readonly lessons: number;
  readonly unreported: number;
  /** null: half of the month's lessons or more are not reported, or there is none to count. */
  readonly sums: AttendanceSums | null;
  /** The days with a lesson to list, newest first. */
  readonly days: readonly AttendanceDay[];
}

/** NOT_SHARED: the school has not turned it on. OF_AGE: the child has come of age. */
export type ChildAttendance =
  | { readonly state: 'NOT_SHARED' }
  | { readonly state: 'OF_AGE' }
  | {
      readonly state: 'SHARED';
      readonly today: string;
      readonly from: string | null;
      readonly to: string | null;
      readonly yearName: string | null;
      readonly cutByRetention: boolean;
      readonly months: readonly AttendanceMonth[];
    };

/** One child's school year; the gateway records the read (Läslogg). */
export function fetchChildAttendance(studentId: string): Promise<ChildAttendance> {
  return apiRequest<ChildAttendance>(`/api/v1/family/attendance?studentId=${encodeURIComponent(studentId)}`, { noStore: true });
}

/** Whether any lesson of the month says the child was away or late. */
export function hasAbsence(month: AttendanceMonth): boolean {
  return month.days.some((day) => day.lessons.some((lesson) => lesson.mark === 'ABSENT' || lesson.mark === 'EXCUSED' || lesson.mark === 'LATE'));
}
