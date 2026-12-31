/*
 * The child's attendance as the gateway hands it to a guardian, and the
 * school's choice to show it (src/guardian-attendance, migration
 * 20270424090000). Written by hand and held to the gateway's source by
 * guardian-attendance.contract.test.ts.
 */

/** What a listed lesson says. A lesson the child was present at is not listed. */
export type AttendanceMark = "ABSENT" | "EXCUSED" | "LATE" | "NOT_REPORTED" | "NOT_REPORTED_YET";

export interface AttendanceLesson {
  /** The school's clock, HH:MM. */
  start: string;
  end: string;
  subject: string;
  mark: AttendanceMark;
  /** An absence report, or a granted leave, covers the lesson's time. */
  cover: "REPORTED" | "LEAVE" | null;
}

export interface AttendanceSums {
  excusedMinutes: number;
  unexcusedMinutes: number;
  lateCount: number;
}

export interface AttendanceDay {
  date: string;
  /** null: half of the day's lessons or more are not reported. */
  sums: AttendanceSums | null;
  lessons: AttendanceLesson[];
}

export interface AttendanceMonth {
  /** YYYY-MM. */
  month: string;
  /** Lessons that count: every one but today's that nobody has marked yet. */
  lessons: number;
  unreported: number;
  /** null: half of the month's lessons or more are not reported, or there is none to count. */
  sums: AttendanceSums | null;
  /** The days with a lesson to list, newest first. */
  days: AttendanceDay[];
}

export type ChildAttendance =
  | { state: "NOT_SHARED" }
  | { state: "OF_AGE" }
  | {
      state: "SHARED";
      today: string;
      from: string | null;
      to: string | null;
      yearName: string | null;
      cutByRetention: boolean;
      months: AttendanceMonth[];
    };

export interface GuardianAttendanceSettings {
  shares: boolean;
  updatedAt: string | null;
  lastWeek: { from: string; to: string; unreportedLessons: number };
}

/** Whether any lesson of the month says the child was away or late. */
export function hasAbsence(month: AttendanceMonth): boolean {
  return month.days.some((day) =>
    day.lessons.some((lesson) => lesson.mark === "ABSENT" || lesson.mark === "EXCUSED" || lesson.mark === "LATE"),
  );
}

const noon = (date: string): Date => new Date(`${date}T12:00:00Z`);

const capitalised = (text: string, locale: string): string => text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

/** "Oktober 2026", of YYYY-MM. */
export function monthName(locale: string, month: string): string {
  return capitalised(monthInText(locale, month), locale);
}

/** "oktober 2026", as it stands inside a sentence. */
export function monthInText(locale: string, month: string): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(noon(`${month}-01`));
}

/** "Måndag 12 oktober", of YYYY-MM-DD. */
export function dayName(locale: string, date: string): string {
  return capitalised(new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(noon(date)), locale);
}

/** "12 oktober 2026", of YYYY-MM-DD. */
export function fullDate(locale: string, date: string): string {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(noon(date));
}
