import { DAY_END_MINUTES, DAY_START_MINUTES, SLOT_MINUTES } from './solver-grid';
import { weeksOf, type TeachingLesson, type YearSpan } from './teacher-day';
import { arrivingDays, firstWeek } from './week-rules';

/*
 * LÄRARENS LUNCH AND DYGNSVILA ON WHAT THE BOARD PROPOSES (L2d): A PROPOSAL MAY NOT TAKE MORE OF EITHER THAN THE WEEK HAD ALREADY TAKEN.
 *
 * The generator holds both as hard rules (scheduler_solver.py `_add_teacher_lunch`, `_add_teacher_rest`). Counted here as it counts them:
 *
 *   LUNCH  on every school day, a free stretch of the rule's minutes inside its window, the window rounded inward to the grid and held to the school day. A lesson takes its own time and
 *          the corridor after it; a reservation and another school's hold take theirs. A day whose whole window is reserved owes no lunch.
 *   REST   from the end of a school day's last lesson to the start of the next school day's first. A reservation is not teaching and shortens no night; Friday to Monday is not asked.
 *
 * A night two locked lessons already break is the generator's to leave as it stands (lockedNightsShort).
 *
 * WHAT IS COUNTED IS WHAT IS MISSING: the minutes the longest free stretch falls short of the lunch, and the minutes a night falls short of the rest. A week that misses some already is
 * not locked by it; a proposal may not miss more, on any day of any real week. Two differences from the generator: a window narrower than the lunch owes the window (the generator refuses
 * the whole request), and weeks are told apart week by week, where the generator tells them apart by period and parity.
 */

export interface TeacherTimesRule {
  /** The lunch window on the grid and inside the school day, and the minutes owed in it; null where the rule asks no lunch. */
  lunch: { startMinutes: number; endMinutes: number; minutes: number } | null;
  /** Null: no rest is asked. */
  restMinutes: number | null;
}

/** A lesson, and the minutes after it that its teacher cannot eat in: the corridor. */
export type TeacherTimesLesson = TeachingLesson & { afterMinutes?: number };

/** A weekly stretch in which the teacher is not there: a reservation, or another school's hold. */
export interface ClosedTime {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
}

export type TeacherTimesWorse = { kind: 'LUNCH'; dayOfWeek: number; minutes: number } | { kind: 'REST'; firstDay: number; secondDay: number; min: number };

/** The generator's school days (SCHEDULE_DAYS), and the only nights it asks about. */
const SCHOOL_DAYS = [1, 2, 3, 4, 5] as const;
const MINUTES_PER_DAY = 24 * 60;

const down = (minutes: number): number => Math.floor(minutes / SLOT_MINUTES) * SLOT_MINUTES;
const up = (minutes: number): number => Math.ceil(minutes / SLOT_MINUTES) * SLOT_MINUTES;

/** A work rule's lunch and rest, the times in minutes past midnight, or null where it asks neither (a window wholly outside the school day asks no lunch). */
export function teacherTimesOf(row: {
  lunchMinutes: number | null;
  lunchStart: number | null;
  lunchEnd: number | null;
  restMinutes: number | null;
}): TeacherTimesRule | null {
  let lunch: TeacherTimesRule['lunch'] = null;
  if (row.lunchMinutes !== null && row.lunchStart !== null && row.lunchEnd !== null) {
    const startMinutes = Math.max(up(row.lunchStart), DAY_START_MINUTES);
    const endMinutes = Math.min(down(row.lunchEnd), DAY_END_MINUTES);
    if (endMinutes > startMinutes) lunch = { startMinutes, endMinutes, minutes: Math.min(up(row.lunchMinutes), endMinutes - startMinutes) };
  }
  return lunch === null && row.restMinutes === null ? null : { lunch, restMinutes: row.restMinutes };
}

/** The longest stretch of [from, to) that nothing in `busy` takes. */
function longestFree(busy: Array<[number, number]>, from: number, to: number): number {
  let longest = 0;
  let cursor = from;
  for (const [start, end] of busy.sort((a, b) => a[0] - b[0])) {
    if (end <= cursor) continue;
    if (start >= to) break;
    longest = Math.max(longest, start - cursor);
    cursor = end;
  }
  return Math.max(longest, to - cursor);
}

interface Missing {
  short: number;
  worse: TeacherTimesWorse;
}

/** What the lessons leave missing on the days of `days`, by day and by night. */
function missingIn(rule: TeacherTimesRule, lessons: readonly TeacherTimesLesson[], closed: readonly ClosedTime[], days: ReadonlySet<number>): Map<string, Missing> {
  const missing = new Map<string, Missing>();
  const taking = lessons.filter((lesson) => lesson.endMinutes > lesson.startMinutes);
  const { lunch } = rule;
  if (lunch !== null) {
    for (const dayOfWeek of days) {
      if (!SCHOOL_DAYS.includes(dayOfWeek as (typeof SCHOOL_DAYS)[number])) continue;
      const reserved = closed.filter((time) => time.dayOfWeek === dayOfWeek).map((time): [number, number] => [down(time.startMinutes), up(time.endMinutes)]);
      // Reserved end to end: the teacher is not there, and no lunch is owed (the generator's reading).
      if (longestFree([...reserved], lunch.startMinutes, lunch.endMinutes) === 0) continue;
      const busy = taking
        .filter((lesson) => lesson.dayOfWeek === dayOfWeek)
        .map((lesson): [number, number] => [down(lesson.startMinutes), up(lesson.endMinutes + (lesson.afterMinutes ?? 0))]);
      const short = lunch.minutes - longestFree([...busy, ...reserved], lunch.startMinutes, lunch.endMinutes);
      if (short > 0) missing.set(`lunch:${dayOfWeek}`, { short, worse: { kind: 'LUNCH', dayOfWeek, minutes: lunch.minutes } });
    }
  }
  const rest = rule.restMinutes;
  if (rest !== null) {
    for (const [index, firstDay] of SCHOOL_DAYS.slice(0, -1).entries()) {
      const secondDay = SCHOOL_DAYS[index + 1]!;
      if (!days.has(firstDay) && !days.has(secondDay)) continue;
      const evening = taking.filter((lesson) => lesson.dayOfWeek === firstDay);
      const morning = taking.filter((lesson) => lesson.dayOfWeek === secondDay);
      if (evening.length === 0 || morning.length === 0) continue;
      const night = (secondDay - firstDay) * MINUTES_PER_DAY + Math.min(...morning.map((l) => down(l.startMinutes))) - Math.max(...evening.map((l) => up(l.endMinutes)));
      const short = up(rest) - night;
      if (short > 0) missing.set(`rest:${firstDay}`, { short, worse: { kind: 'REST', firstDay, secondDay, min: rest } });
    }
  }
  return missing;
}

/** Whether the teacher's lessons as they stand `after` miss more lunch or rest than `before`, on some day of some week: the first way they do, or null. */
export function teacherTimesWorsened(
  rule: TeacherTimesRule,
  before: readonly TeacherTimesLesson[],
  after: readonly TeacherTimesLesson[],
  closed: readonly ClosedTime[],
  year?: YearSpan,
): TeacherTimesWorse | null {
  // Only a day a lesson arrives on can miss more.
  const arriving = arrivingDays(before, after);
  // All the lessons at once is more than any week holds: what misses nothing against them misses nothing in any week.
  if (arriving.size === 0 || missingIn(rule, after, closed, arriving).size === 0) return null;
  return firstWeek(before, after, year, (was, now): TeacherTimesWorse | null => {
    const had = missingIn(rule, was, closed, arriving);
    for (const [key, { short, worse }] of missingIn(rule, now, closed, arriving)) {
      if (short > (had.get(key)?.short ?? 0)) return worse;
    }
    return null;
  });
}

export type TeacherTimesBreach = TeacherTimesWorse & {
  /** The lessons of `about` that take the lunch's time or cut the night, sorted. */
  lessonIds: string[];
};

/** Whether the lesson is one of those that leave this lunch or this night short. */
function takesPart(rule: TeacherTimesRule, breach: TeacherTimesWorse, lesson: TeacherTimesLesson, week: readonly TeacherTimesLesson[]): boolean {
  if (breach.kind === 'LUNCH') {
    const window = rule.lunch!;
    return lesson.dayOfWeek === breach.dayOfWeek && down(lesson.startMinutes) < window.endMinutes && up(lesson.endMinutes + (lesson.afterMinutes ?? 0)) > window.startMinutes;
  }
  const on = (day: number) => week.filter((other) => other.dayOfWeek === day && other.endMinutes > other.startMinutes);
  const nights = (breach.secondDay - breach.firstDay) * MINUTES_PER_DAY;
  if (lesson.dayOfWeek === breach.firstDay) return nights + Math.min(...on(breach.secondDay).map((l) => down(l.startMinutes))) - up(lesson.endMinutes) < up(breach.min);
  return lesson.dayOfWeek === breach.secondDay && nights + down(lesson.startMinutes) - Math.max(...on(breach.firstDay).map((l) => up(l.endMinutes))) < up(breach.min);
}

/**
 * The lunches and nights that the lessons in `about`, those a hand edit just wrote, take part in leaving short, in any week: what the edit is warned of, whether or not the week missed
 * as much before (the warnings of a teacher's day say the same, teacher-day.ts teacherDayBreaches).
 */
export function teacherTimesBreaches(rule: TeacherTimesRule, lessons: readonly TeacherTimesLesson[], closed: readonly ClosedTime[], about: ReadonlySet<string>): TeacherTimesBreach[] {
  const days = new Set(lessons.filter((lesson) => about.has(lesson.id)).map((lesson) => lesson.dayOfWeek));
  if (days.size === 0 || missingIn(rule, lessons, closed, days).size === 0) return [];
  const found = new Map<string, { worse: TeacherTimesWorse; lessonIds: Set<string> }>();
  for (const week of weeksOf(lessons)) {
    for (const [key, { worse }] of missingIn(rule, week, closed, days)) {
      const involved = week.filter((lesson) => about.has(lesson.id) && takesPart(rule, worse, lesson, week));
      if (involved.length === 0) continue;
      const held = found.get(key) ?? found.set(key, { worse, lessonIds: new Set<string>() }).get(key)!;
      for (const lesson of involved) held.lessonIds.add(lesson.id);
    }
  }
  return [...found.values()].map(({ worse, lessonIds }) => ({ ...worse, lessonIds: [...lessonIds].sort() }));
}

/** A night that two locked lessons break on their own: the weeks it happens in, by the parity of the ISO week. */
export interface LockedNightShort {
  firstDay: number;
  weeks: 'ALL' | 'ODD' | 'EVEN';
}

/**
 * The nights on which `locks`, one teacher's locked lessons, leave less than the rest asked between themselves, in some real week. The generator lays such a week and makes the night no
 * shorter (scheduler_solver.py `_add_teacher_rest`, `asked`), so the run says which nights they are. Every pair of locks that a week can hold counts: a week is short where some pair is.
 */
export function lockedNightsShort(restMinutes: number, locks: readonly TeachingLesson[], year?: YearSpan): LockedNightShort[] {
  const taking = locks.filter((lesson) => lesson.endMinutes > lesson.startMinutes);
  return SCHOOL_DAYS.slice(0, -1).flatMap((firstDay): LockedNightShort[] => {
    let odd = false;
    let even = false;
    for (const evening of taking.filter((lesson) => lesson.dayOfWeek === firstDay)) {
      for (const morning of taking.filter((lesson) => lesson.dayOfWeek === firstDay + 1)) {
        if (MINUTES_PER_DAY + down(morning.startMinutes) - up(evening.endMinutes) >= up(restMinutes)) continue;
        if (!weeksOf([evening, morning], year).some((week) => week.length === 2)) continue;
        // One of the two sits in every other week only, or neither does.
        const parity = [evening.recurrence, morning.recurrence].find((recurrence) => recurrence === 'ODD_WEEKS' || recurrence === 'EVEN_WEEKS');
        odd ||= parity !== 'EVEN_WEEKS';
        even ||= parity !== 'ODD_WEEKS';
      }
    }
    return odd || even ? [{ firstDay, weeks: odd && even ? 'ALL' : odd ? 'ODD' : 'EVEN' }] : [];
  });
}
