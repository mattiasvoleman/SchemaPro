import type { LessonRecurrence } from '@prisma/client';
import { runsBetween, runsOn, type RecurrenceWindow } from '../calendar/lesson-recurrence';
import type { BesidePostView } from './interfaces/week-check.interface';

/*
 * LEKTIONER SOM GÅR ANDRA VECKOR ÄN SIN POST. A post is answered by a lesson only when the lesson runs all the post's weeks with the post's recurrence, or by halves that follow on from each other
 * and between them do (coveringGroups, locked-coverage.ts). A lesson of the post that does neither counts for nothing, rightly: the engine places a post once for all its weeks. So Generera lays the
 * post in full beside it, and in the weeks the two share the class has more lessons than the post gives.
 *
 * Which lessons those are is said here, for the check before a run (week-check.service.ts) and for Kontroll före publicering (publication-gates.reader.ts), so that the two say the same of the same
 * lesson. Nothing here changes what is counted.
 */

/** A lesson as these questions read it. */
export type WeeklyLesson = RecurrenceWindow & { dayOfWeek: number };

/** The weeks a lesson and its post share: the narrower recurrence, and the days both run (null is the year's own end of it). */
export interface SharedWeeks {
  recurrence: LessonRecurrence;
  from: Date | null;
  to: Date | null;
}

const later = (a: Date | null | undefined, b: Date | null | undefined): Date | null => (!a ? (b ?? null) : !b || a > b ? a : b);
const earlier = (a: Date | null | undefined, b: Date | null | undefined): Date | null => (!a ? (b ?? null) : !b || a < b ? a : b);

/** The weeks the lesson runs while the post does, or null when it never runs then (odd against even, another part of the year). */
export function sharedWeeksOf(lesson: WeeklyLesson, post: RecurrenceWindow): SharedWeeks | null {
  const own = lesson.recurrence ?? 'ALL_WEEKS';
  const posts = post.recurrence ?? 'ALL_WEEKS';
  if (own !== posts && own !== 'ALL_WEEKS' && posts !== 'ALL_WEEKS') return null;
  const recurrence = own === 'ALL_WEEKS' ? posts : own;
  const from = later(lesson.startDate, post.startDate);
  const to = earlier(lesson.endDate, post.endDate);
  // An open end has weeks enough; between two dates the lesson's own weekday has to fall in one of the shared weeks.
  if (from && to && !runsBetween({ recurrence, startDate: from, endDate: to }, lesson.dayOfWeek, from, to)) return null;
  return { recurrence, from, to };
}

/**
 * The post's lessons that run some week the post does and answer none of it. `answering` is what coveringGroups made of the same lessons: the caller has it, and it is not worked out twice.
 */
export function lessonsBesidePost<T extends WeeklyLesson>(
  lessons: readonly T[],
  answering: readonly (readonly T[])[],
  post: RecurrenceWindow,
): { lesson: T; weeks: SharedWeeks }[] {
  const counted = new Set<T>(answering.flat());
  return lessons.flatMap((lesson) => {
    if (counted.has(lesson)) return [];
    const weeks = sharedWeeksOf(lesson, post);
    return weeks ? [{ lesson, weeks }] : [];
  });
}

/**
 * Those of them that have a lesson of their own in the läsår: one whose shared weeks lie outside it, or hold no week of its parity before the year ends, gives no week too many. Asked apart from
 * lessonsBesidePost, whose caller before a run reads the year only when there is something to ask of it.
 */
export function besideInYear<T extends WeeklyLesson>(
  beside: readonly { lesson: T; weeks: SharedWeeks }[],
  year: { startDate: Date; endDate: Date },
): { lesson: T; weeks: SharedWeeks }[] {
  return beside.filter(({ lesson, weeks }) => {
    const window = { recurrence: weeks.recurrence, startDate: weeks.from, endDate: weeks.to };
    return runsBetween(window, lesson.dayOfWeek, year.startDate, year.endDate);
  });
}

const DAY_MS = 86_400_000;

/**
 * A post's lessons beside it as the check before a run sends them: the class, the subject, and each lesson with the weeks it shares. No id and no teacher.
 * `filedUnder` names the class of a lesson that the post's class sits as an extra group (samläsning), which the class does not see under itself.
 */
export function besidePostView<T extends WeeklyLesson & { startTime: Date; endTime: Date }>(
  groupName: string,
  subjectName: string,
  beside: readonly { lesson: T; weeks: SharedWeeks }[],
  filedUnder: (lesson: T) => string | undefined = () => undefined,
): BesidePostView {
  const day = (date: Date | null): string | null => (date ? date.toISOString().slice(0, 10) : null);
  return {
    groupName,
    subjectName,
    lessons: beside
      .map(({ lesson, weeks }) => ({
        dayOfWeek: lesson.dayOfWeek,
        startTime: lesson.startTime.toISOString().slice(11, 16),
        endTime: lesson.endTime.toISOString().slice(11, 16),
        recurrence: weeks.recurrence,
        from: day(weeks.from),
        to: day(weeks.to),
        ...((className) => (className ? { className } : {}))(filedUnder(lesson)),
      }))
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime) || (a.from ?? '').localeCompare(b.from ?? '')),
  };
}

/**
 * The most lessons of the post that any one week holds, among the weeks `lesson` runs with it: counted on the days the lessons actually run, inside the läsår and the post's own weeks. 0 when the
 * lesson runs in none. It tells a timetable that already holds too many from one where the lesson only stands where the post's own lesson would be.
 */
export function mostLessonsInAWeek(
  lesson: WeeklyLesson,
  ofThePost: readonly WeeklyLesson[],
  post: RecurrenceWindow,
  year: { startDate: Date; endDate: Date },
): number {
  const runsInWeek = (one: WeeklyLesson, monday: number): boolean => {
    const day = new Date(monday + (one.dayOfWeek - 1) * DAY_MS);
    return day >= year.startDate && day <= year.endDate && runsOn(one, day) && runsOn(post, day);
  };
  let most = 0;
  const firstMonday = year.startDate.getTime() - ((year.startDate.getUTCDay() || 7) - 1) * DAY_MS;
  for (let monday = firstMonday; monday <= year.endDate.getTime(); monday += 7 * DAY_MS) {
    if (!runsInWeek(lesson, monday)) continue;
    most = Math.max(most, ofThePost.filter((other) => runsInWeek(other, monday)).length);
  }
  return most;
}
