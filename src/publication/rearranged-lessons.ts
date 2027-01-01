import type { LessonRecurrence } from '@prisma/client';
import type { RosterScope } from '../calendar/lesson-roster';

/**
 * WHICH LESSONS A PUBLICATION IN UTKAST HAS MADE AGAIN OR TAKEN AWAY UNDER OTHER IDS (E9, g561 L-4; beslutet 2026-12-05).
 *
 * The notices of a publication are chosen lesson by lesson, by the lesson's id. A lesson that is deleted, or made again under a new id (every lesson that is not locked after a
 * Generera in Utkast), has no id to be found by, and nobody was told: the more of the timetable that was laid again, the fewer heard of it. Here the lessons that vanished under
 * their id and those that came under a new one are paired by what they hold (subject, class, extra classes, named pupils, teacher, room, day, time and recurrence: what
 * slotChanged and the audience say of a lesson that keeps its id): a pair is the same lesson made again, and says nothing. What is left on either side is what changed in somebody's week.
 * Halves of one lesson cut at another date than before (g642 F2) are not paired by what they hold, since their weeks differ, but the weeks the lesson is held on together are the same: they say nothing either.
 */

/** A lesson as the pairing reads it, published or in the draft. */
export interface LaidLesson {
  id: string;
  subjectId: string;
  studentGroupId: string;
  extraGroupIds: readonly string[];
  studentIds: readonly string[];
  teacherId: string | null;
  /** The second teacher: told of the lesson (teacher-notices.ts), and no part of what two lessons are paired by. */
  coTeacherId?: string | null;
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

/** What a lesson holds apart from its weeks: what two halves of one lesson have in common. */
const placeOf = (lesson: LaidLesson): string =>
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
  ].join('|');

const contentOf = (lesson: LaidLesson): string => [placeOf(lesson), date(lesson.startDate), date(lesson.endDate)].join('|');

const DAY = 86_400_000;
const dayAfter = (day: string): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + DAY).toISOString().slice(0, 10);

/**
 * The days a set of lessons of one place covers, as intervals that follow on from each other joined (a lesson without a start or an end runs from the first and to the last day there is).
 *
 * Conservative on purpose (g655 F7): only intervals that follow day by day are joined, so two halves with a gap between them, or a window that ends in the middle of a week, are two coverages and not one.
 * `splitWindow` (lesson-weeks.ts) gives halves that follow on from each other, which are joined; a gap is what a hand-edited window has. The cost is a notice too many for a lesson that was only cut, and never
 * one too few: a coverage that is not joined differs from the other side's, and the lesson is told.
 */
function coverage(lessons: readonly LaidLesson[]): string {
  const intervals = lessons
    .map((lesson) => [date(lesson.startDate) || '0000-01-01', date(lesson.endDate) || '9999-12-31'] as const)
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  const joined: Array<[string, string]> = [];
  for (const [from, to] of intervals) {
    const last = joined[joined.length - 1];
    if (last && from <= dayAfter(last[1])) last[1] = to > last[1] ? to : last[1];
    else joined.push([from, to]);
  }
  return joined.map(([from, to]) => `${from}..${to}`).join(',');
}

/** The same order for the same lessons, however they were read: a notice names the first of the week that reaches the person. */
const byWeek = (a: LaidLesson, b: LaidLesson) => a.dayOfWeek - b.dayOfWeek || a.startTime.getTime() - b.startTime.getTime() || (a.id < b.id ? -1 : 1);

/** The lessons that stand somewhere (a parked one does not), by their place. */
function standingByPlace(lessons: readonly LaidLesson[]): Map<string, LaidLesson[]> {
  const places = new Map<string, LaidLesson[]>();
  for (const lesson of lessons) {
    if (lesson.isParked) continue;
    const place = placeOf(lesson);
    const held = places.get(place);
    if (held) held.push(lesson);
    else places.set(place, [lesson]);
  }
  return places;
}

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
  // Halves of one lesson that are cut at another date, or put together and cut again (a restore of a version cut in another week, g642 F2), are lessons that went and lessons that came, and the
  // weeks the lesson is held on are the same as before: nobody's week is changed by it, and it is said of no one. The weeks of a place are the days its lessons cover together, those that stay
  // as well as those that go and come.
  // Both lists are sorted into their places once. Searching them again for every place that changed held the event loop 15 s on a school of 2 000 pupils in a
  // publication after a Generera, when every lesson not locked has a new id (docs/DEPLOYMENT.md §5.5).
  const publishedAt = standingByPlace(published);
  const draftAt = standingByPlace(draft);
  const same = new Set<string>();
  for (const place of new Set([...standing, ...fresh].map(placeOf))) {
    if (coverage(publishedAt.get(place) ?? []) === coverage(draftAt.get(place) ?? [])) same.add(place);
  }
  return { gone: standing.filter((lesson) => !same.has(placeOf(lesson))), fresh: fresh.filter((lesson) => !same.has(placeOf(lesson))) };
}

/** Who a lesson reaches (calendar/lesson-roster.ts): its class and joined groups, and its named pupils. */
export const scopeOfLaid = (lesson: LaidLesson): RosterScope => ({
  subjectId: lesson.subjectId,
  groupIds: [lesson.studentGroupId, ...lesson.extraGroupIds],
  participantIds: [...lesson.studentIds],
});
