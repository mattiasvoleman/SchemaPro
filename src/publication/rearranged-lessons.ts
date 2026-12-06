import type { LessonRecurrence } from '@prisma/client';
import type { RosterScope } from '../calendar/lesson-roster';

/**
 * WHICH LESSONS A PUBLICATION IN UTKAST HAS MADE AGAIN OR TAKEN AWAY UNDER OTHER IDS (E9, g561 L-4; beslutet 2026-12-05).
 *
 * The notices of a publication are chosen lesson by lesson, by the lesson's id. A lesson that is deleted, or made again under a new id (every lesson that is not locked after a
 * Generera in Utkast), has no id to be found by, and nobody was told: the more of the timetable that was laid again, the fewer heard of it. Here the lessons that vanished under
 * their id and those that came under a new one are paired by what they hold (subject, class, extra classes, named pupils, teacher, room, day, time and recurrence: what
 * slotChanged and the audience say of a lesson that keeps its id): a pair is the same lesson made again, and says nothing. What is left on either side is what changed in somebody's week.
 */

/** A lesson as the pairing reads it, published or in the draft. */
export interface LaidLesson {
  id: string;
  subjectId: string;
  studentGroupId: string;
  extraGroupIds: readonly string[];
  studentIds: readonly string[];
  teacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  isParked: boolean;
}

const set = (ids: readonly string[]) => [...new Set(ids)].sort().join(',');
const clock = (value: Date) => value.toISOString().slice(11, 19);
const date = (value: Date | null) => (value === null ? '' : value.toISOString().slice(0, 10));

const contentOf = (lesson: LaidLesson): string =>
  [
    lesson.subjectId,
    lesson.studentGroupId,
    set(lesson.extraGroupIds),
    set(lesson.studentIds),
    lesson.teacherId ?? '',
    lesson.roomId ?? '',
    lesson.dayOfWeek,
    clock(lesson.startTime),
    clock(lesson.endTime),
    lesson.recurrence,
    date(lesson.startDate),
    date(lesson.endDate),
  ].join('|');

/** The same order for the same lessons, however they were read: a notice names the first of the week that reaches the person. */
const byWeek = (a: LaidLesson, b: LaidLesson) => a.dayOfWeek - b.dayOfWeek || a.startTime.getTime() - b.startTime.getTime() || (a.id < b.id ? -1 : 1);

/** The days a publication covers, `YYYY-MM-DD`, both included. */
export interface DayRange {
  from: string;
  to: string;
}

/** A lesson that has ended before the days a publication covers, or begins after them, changes nobody's week by it (g628): taking one away, or laying one, is no news. */
const outside = (lesson: LaidLesson, days: DayRange | undefined): boolean =>
  days !== undefined && ((lesson.endDate !== null && date(lesson.endDate) < days.from) || (lesson.startDate !== null && date(lesson.startDate) > days.to));

/**
 * `gone`: published lessons whose id the draft no longer has. `fresh`: lessons of the draft under an id that was never published. Each less the pairs that hold the same. A parked
 * lesson stands nowhere and is neither, nor is one that lies outside `days`. Nothing is fresh when nothing is gone: a publication that only adds lessons says what it did before.
 */
export function rearrangedLessons(
  published: readonly LaidLesson[],
  draft: readonly LaidLesson[],
  days?: DayRange,
): { gone: LaidLesson[]; fresh: LaidLesson[] } {
  const draftIds = new Set(draft.map((lesson) => lesson.id));
  const publishedIds = new Set(published.map((lesson) => lesson.id));
  const gone = published.filter((lesson) => !lesson.isParked && !outside(lesson, days) && !draftIds.has(lesson.id));
  if (gone.length === 0) return { gone: [], fresh: [] };
  const unpaired = new Map<string, number>();
  for (const lesson of gone) unpaired.set(contentOf(lesson), (unpaired.get(contentOf(lesson)) ?? 0) + 1);
  const fresh: LaidLesson[] = [];
  for (const lesson of draft.filter((item) => !item.isParked && !outside(item, days) && !publishedIds.has(item.id)).sort(byWeek)) {
    const left = unpaired.get(contentOf(lesson)) ?? 0;
    if (left > 0) unpaired.set(contentOf(lesson), left - 1);
    else fresh.push(lesson);
  }
  const standing: LaidLesson[] = [];
  for (const lesson of [...gone].sort(byWeek)) {
    const left = unpaired.get(contentOf(lesson)) ?? 0;
    if (left === 0) continue;
    unpaired.set(contentOf(lesson), left - 1);
    standing.push(lesson);
  }
  return { gone: standing, fresh };
}

/** Who a lesson reaches (calendar/lesson-roster.ts): its class and joined groups, and its named pupils. */
export const scopeOfLaid = (lesson: LaidLesson): RosterScope => ({
  subjectId: lesson.subjectId,
  groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
  participantIds: [...lesson.studentIds],
});
