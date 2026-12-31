import { timeOfDayInZone } from '../common/utils/time';

/*
 * The child's attendance as the guardian's page shows it (N1): the rows of
 * app.guardian_child_attendance gathered into months and days. Pure: the
 * database has already decided which lessons are the pupil's and which the
 * caller may see.
 *
 * NEVER A FIGURE WITHOUT ITS BASIS. A lesson nobody marked the pupil on is
 * not a lesson they were at. Where half of a month's (or a day's) lessons or
 * more are such, no sum is given for it, only the lessons and how many are
 * not reported.
 *
 * Minutes are the lesson's length. A late arrival has no minutes: none are
 * stored, so they are counted and never summed.
 */

/** A row of app.guardian_child_attendance. */
export interface AttendanceRow {
  day: Date;
  startsAt: Date;
  endsAt: Date;
  subject: string;
  status: 'PRESENT' | 'ABSENT' | 'LATE' | 'EXCUSED' | null;
  cover: 'REPORTED' | 'LEAVE' | null;
}

/** What a listed lesson says. Present is not listed. */
export type AttendanceMark = 'ABSENT' | 'EXCUSED' | 'LATE' | 'NOT_REPORTED' | 'NOT_REPORTED_YET';

export interface AttendanceLessonView {
  /** The school's clock, HH:MM. */
  start: string;
  end: string;
  subject: string;
  mark: AttendanceMark;
  /** An absence report, or a granted leave, covers the lesson's time. */
  cover: 'REPORTED' | 'LEAVE' | null;
}

export interface AttendanceSums {
  excusedMinutes: number;
  unexcusedMinutes: number;
  lateCount: number;
}

export interface AttendanceDayView {
  date: string;
  sums: AttendanceSums | null;
  lessons: AttendanceLessonView[];
}

export interface AttendanceMonthView {
  /** YYYY-MM. */
  month: string;
  /** Lessons that count: every one but today's that nobody has marked yet. */
  lessons: number;
  unreported: number;
  sums: AttendanceSums | null;
  /** The days with a lesson to list, newest first. */
  days: AttendanceDayView[];
}

/** Today's unmarked lesson is not yet "not reported": the teacher has the day to save it. */
function markOf(row: AttendanceRow, date: string, today: string): AttendanceMark | 'PRESENT' {
  if (row.status !== null) return row.status;
  return date >= today ? 'NOT_REPORTED_YET' : 'NOT_REPORTED';
}

interface Counted {
  lessons: number;
  unreported: number;
  sums: AttendanceSums;
}

const nothing = (): Counted => ({ lessons: 0, unreported: 0, sums: { excusedMinutes: 0, unexcusedMinutes: 0, lateCount: 0 } });

function count(into: Counted, mark: AttendanceMark | 'PRESENT', minutes: number): void {
  if (mark === 'NOT_REPORTED_YET') return;
  into.lessons += 1;
  if (mark === 'NOT_REPORTED') into.unreported += 1;
  if (mark === 'EXCUSED') into.sums.excusedMinutes += minutes;
  if (mark === 'ABSENT') into.sums.unexcusedMinutes += minutes;
  if (mark === 'LATE') into.sums.lateCount += 1;
}

/** No sum where half of the lessons or more are not reported, or there is none. */
const sumsOf = (counted: Counted): AttendanceSums | null =>
  counted.lessons === 0 || counted.unreported * 2 >= counted.lessons ? null : counted.sums;

const clock = (instant: Date, timeZone: string): string => timeOfDayInZone(instant, timeZone).toISOString().slice(11, 16);

/**
 * The months, newest first, and in each the days newest first and a day's
 * lessons in clock order. `today` is the school's, YYYY-MM-DD.
 */
export function attendanceMonths(rows: readonly AttendanceRow[], today: string, timeZone: string): AttendanceMonthView[] {
  const months = new Map<string, Counted & { days: Map<string, Counted & { listed: AttendanceLessonView[] }> }>();
  const ordered = [...rows].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.endsAt.getTime() - b.endsAt.getTime());
  for (const row of ordered) {
    // A DATE column is UTC midnight of the school's day.
    const date = row.day.toISOString().slice(0, 10);
    const key = date.slice(0, 7);
    let month = months.get(key);
    if (!month) months.set(key, (month = { ...nothing(), days: new Map() }));
    let day = month.days.get(date);
    if (!day) month.days.set(date, (day = { ...nothing(), listed: [] }));

    const mark = markOf(row, date, today);
    const minutes = Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000);
    count(month, mark, minutes);
    count(day, mark, minutes);
    if (mark !== 'PRESENT') {
      day.listed.push({ start: clock(row.startsAt, timeZone), end: clock(row.endsAt, timeZone), subject: row.subject, mark, cover: row.cover });
    }
  }

  return [...months.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([month, counted]) => ({
      month,
      lessons: counted.lessons,
      unreported: counted.unreported,
      sums: sumsOf(counted),
      days: [...counted.days.entries()]
        .filter(([, day]) => day.listed.length > 0)
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([date, day]) => ({ date, sums: sumsOf(day), lessons: day.listed })),
    }));
}
