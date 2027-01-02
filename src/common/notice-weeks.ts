import { isoWeekNumber } from '../calendar/lesson-recurrence';
import { todayInZone } from './utils/time';

/**
 * THE LESSONS OF ONE PERSON'S ONE WEEK, for the notices that are told as one (G5c): a press that puts a vikarie on many lessons (Fördela dagen, Fördela veckan, Vikarie till
 * markerade) tells each person once for the week, not once for every lesson. The week is the ISO week of the lesson's day on the school's clock.
 */
export interface WeekOfLessons<L> {
  userId: string;
  /** The Monday of the week, YYYY-MM-DD: two years have a week 1. */
  monday: string;
  /** The ISO week number, as the notice says it. */
  week: number;
  /** In day and time order, each once. */
  lessons: L[];
}

export function weekOf(startsAt: Date, timezone: string): { monday: string; week: number } {
  const day = todayInZone(timezone, startsAt);
  const monday = new Date(day);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return { monday: monday.toISOString().slice(0, 10), week: isoWeekNumber(day) };
}

/** What each person is told of, gathered by person and week, in the order the person and the week were first met. */
export function byPersonAndWeek<L extends { id: string; startsAt: Date }>(told: Iterable<{ userId: string; lesson: L }>, timezone: string): Array<WeekOfLessons<L>> {
  const weeks = new Map<string, { userId: string; monday: string; week: number; lessons: Map<string, L> }>();
  // A lesson's week is read once: a press names the same lesson to a class and its guardians.
  const ofLesson = new Map<string, { monday: string; week: number }>();
  for (const { userId, lesson } of told) {
    let when = ofLesson.get(lesson.id);
    if (!when) ofLesson.set(lesson.id, (when = weekOf(lesson.startsAt, timezone)));
    const key = `${userId}|${when.monday}`;
    let entry = weeks.get(key);
    if (!entry) weeks.set(key, (entry = { userId, ...when, lessons: new Map() }));
    entry.lessons.set(lesson.id, lesson);
  }
  return [...weeks.values()].map(({ lessons, ...rest }) => ({
    ...rest,
    lessons: [...lessons.values()].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id)),
  }));
}

/** A notice's `meta` holds at most this many lessons (a press decides no more); the number said is all of them. */
export const NOTICE_META_LESSONS = 200;
