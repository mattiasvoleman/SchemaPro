import { splitWindow, type LessonWindow, type YearDays } from '../calendar/lesson-weeks';
import { addDays, dayOf, mondayOf, parseDay } from '../calendar/school-weeks';
import type { LessonShare } from '../common/lesson-shares';

/*
 * EN NY LÄRARE TAR ÖVER FRÅN ETT DATUM (V2): what moves, and from when. Pure: the service reads, this says.
 *
 * THE DATE IS ANY DAY. A lesson is cut at the Monday of the week of its first day on or after the date (a Wednesday's handover moves this week's Wednesday, Thursday and Friday lessons and
 * next week's Monday and Tuesday ones), so the week cut of a lesson (lesson-weeks.ts splitWindow) says the date exactly. An uppdrag and a shift are dated by the day: the old row ends the day
 * before, a new one starts on the date.
 */

/** ISO weekday, 1 Monday, of a 'YYYY-MM-DD'. */
/** The kinds of a run's items that say something was written: without one there is nothing to take back, and the run says nothing of who has a pass (handover-holds.ts). */
export const WRITTEN_KINDS: readonly string[] = ['POST', 'LESSON', 'CALENDAR_ROW'];

export const weekdayOf = (day: string): number => ((parseDay(day).getUTCDay() + 6) % 7) + 1;

/** The first date on or after `day` with the ISO weekday `weekday`. */
export function firstDateOnOrAfter(day: string, weekday: number): string {
  return dayOf(addDays(parseDay(day), (weekday - weekdayOf(day) + 7) % 7));
}

/** The Monday of the week in which a lesson of `weekday` is first held on or after `day`: where the lesson is cut. */
export function cutMondayFor(day: string, weekday: number): string {
  return dayOf(mondayOf(parseDay(firstDateOnOrAfter(day, weekday))));
}

export type LessonCut =
  /** The lesson has nothing before the date: it changes whole. */
  | { kind: 'WHOLE' }
  /** It is cut at this Monday, and the part from it changes. */
  | { kind: 'CUT'; cutFrom: string }
  /** It runs no school day from the date: nothing to take over. */
  | { kind: 'ENDED' };

/** How a lesson of the grundschema takes the change, by its window, the year's lov for its class and its weekday. */
export function cutOfLesson(window: LessonWindow, year: YearDays, fromDate: string, weekday: number): LessonCut {
  const cutFrom = cutMondayFor(fromDate, weekday);
  const split = splitWindow(window, year, cutFrom, null, weekday);
  if (split.ok) return split.before === null ? { kind: 'WHOLE' } : { kind: 'CUT', cutFrom };
  // Before the year's first week there is nothing to cut at, and nothing before it: the lesson changes whole.
  if (split.reason === 'FROM_OUTSIDE_YEAR' && cutFrom <= year.startDate) return { kind: 'WHOLE' };
  return { kind: 'ENDED' };
}

/** What happens to a dated row (an uppdrag, a shift) that names the leaving teacher. */
export type DatedAction =
  /** It begins on the date or after: the whole row changes hands. */
  | 'MOVE'
  /** It runs over the date: it ends the day before, and a copy starts on the date. */
  | 'SPLIT'
  /** It is over before the date: it stays. */
  | 'ENDED';

export function datedAction(validFrom: string | null, validTo: string | null, fromDate: string, yearStart: string): DatedAction {
  if (validTo !== null && validTo < fromDate) return 'ENDED';
  return (validFrom ?? yearStart) >= fromDate ? 'MOVE' : 'SPLIT';
}

/**
 * How a rastvakt takes the change. It is dated by its weekday and not by the day (SupervisionShifts_dates_on_the_weekday): it changes hands at its first pass on or after the date, and
 * that is the date the page says. No pass before that one: the whole row moves; passes on both sides of it: the row is cut there; none from the date on: it stays.
 */
export function shiftChange(
  validFrom: string | null,
  validTo: string | null,
  fromDate: string,
  year: { startDate: string; endDate: string },
  weekday: number,
): { action: DatedAction; changesFrom: string | null } {
  const begins = validFrom ?? year.startDate;
  const changesFrom = firstDateOnOrAfter(begins > fromDate ? begins : fromDate, weekday);
  if (changesFrom > (validTo ?? year.endDate)) return { action: 'ENDED', changesFrom: null };
  return { action: firstDateOnOrAfter(begins, weekday) >= changesFrom ? 'MOVE' : 'SPLIT', changesFrom };
}

/** The day before a 'YYYY-MM-DD'. */
export const dayBefore = (day: string): string => dayOf(addDays(parseDay(day), -1));

/** The posts' lesson parts a teacher holds, as the preview names them. */
export type PostRole = 'LEAD' | 'CO_TEACHER' | 'SHARE';

export interface PostTeachers {
  teacherId: string | null;
  coTeacherId: string | null;
  shares?: readonly LessonShare[];
}

export function postRoles(post: PostTeachers, userId: string): PostRole[] {
  const roles: PostRole[] = [];
  if (post.teacherId === userId) roles.push('LEAD');
  if (post.coTeacherId === userId) roles.push('CO_TEACHER');
  if ((post.shares ?? []).some((share) => share.teacherId === userId)) roles.push('SHARE');
  return roles;
}

/**
 * A post's teachers with the successor in the leaving teacher's places. The successor already on the post is not named twice: a lead takes the co-teacher's place out, and two shares of
 * one length become one with the lessons of both (the unique key of a share is its teacher and length).
 */
export function handoverPost<T extends PostTeachers>(post: T, fromId: string, toId: string): T {
  let teacherId = post.teacherId === fromId ? toId : post.teacherId;
  let coTeacherId = post.coTeacherId === fromId ? toId : post.coTeacherId;
  const merged: LessonShare[] = [];
  for (const share of post.shares ?? []) {
    const holder = share.teacherId === fromId ? toId : share.teacherId;
    const same = merged.find((other) => other.teacherId === holder && other.minutes === share.minutes);
    if (same) same.lessons += share.lessons;
    else merged.push({ ...share, teacherId: holder });
  }
  // The lead takes every lesson no share takes: a share of the lead's own is the lead's lessons, and not a second name.
  const shares = merged.filter((share) => share.teacherId !== teacherId);
  if (coTeacherId === teacherId) coTeacherId = null;
  return { ...post, teacherId, coTeacherId, ...(post.shares !== undefined ? { shares } : {}) };
}

/** The successor both co-teacher and holder of a share, which the database refuses (REQUIREMENT_SHARES_DO_NOT_FIT TEACHER_ON_POST): such a post is left as it is. */
export const twiceOnPost = (post: { coTeacherId: string | null; shares?: ReadonlyArray<{ teacherId: string | null }> }): boolean =>
  post.coTeacherId !== null && (post.shares ?? []).some((share) => share.teacherId === post.coTeacherId);

/** A lesson's two teachers once the successor has taken the leaving teacher's place: one who was on it already is listed once, as the lead. */
export function teachersAfter(lesson: { teacherId: string | null; coTeacherId: string | null }, fromId: string, toId: string): { teacherId: string | null; coTeacherId: string | null } {
  const teacherId = lesson.teacherId === fromId ? toId : lesson.teacherId;
  const coTeacherId = lesson.coTeacherId === fromId ? toId : lesson.coTeacherId;
  return { teacherId, coTeacherId: coTeacherId === teacherId ? null : coTeacherId };
}

export interface HandoverRow {
  /** UTC instant the dated lesson starts. */
  startsAt: Date;
  masterLessonId: string | null;
  hasAttendance: boolean;
  cancelled: boolean;
  teachers: ReadonlyArray<{ teacherId: string; role: 'LEAD' | 'ASSISTANT' | 'SUBSTITUTE' }>;
}

export type RowClass =
  /** The successor becomes its ordinary teacher. */
  | 'TAKEN_OVER'
  /** The successor already stands in on it: the vikarie mark goes and they are its ordinary teacher. */
  | 'BECOMES_ORDINARY'
  /** Somebody stands in and the leaving teacher is not on the row, so it is for them: the row stays as it is. */
  | 'OTHER_SUBSTITUTE'
  /** A lesson already begun, or with attendance: nothing changes it. */
  | 'PASSED'
  /** A row the leaving teacher was put on by hand, of no grundschema lesson being handed over. */
  | 'MANUAL'
  /** The leaving teacher stands in for another on it: it needs a new vikarie, the handover does not move it. */
  | 'LEAVING_SUBSTITUTES'
  /** A cancelled lesson ahead: it changes teacher with the rest, and is counted on its own. */
  | 'CANCELLED'
  /** Nothing to change: the leaving teacher is not on it. */
  | 'UNTOUCHED';

export function classifyRow(
  row: HandoverRow,
  args: { fromId: string; toId: string; now: Date; lessonsMoved: ReadonlySet<string>; everything: boolean },
): RowClass | null {
  const mine = row.masterLessonId !== null && args.lessonsMoved.has(row.masterLessonId);
  const leaving = row.teachers.find((teacher) => teacher.teacherId === args.fromId);
  const successor = row.teachers.find((teacher) => teacher.teacherId === args.toId);
  // Nobody's: neither a lesson being handed over nor one the leaving teacher is on.
  if (!mine && !leaving) return null;
  if (row.startsAt.getTime() <= args.now.getTime() || row.hasAttendance) return 'PASSED';
  // A cancelled lesson the leaving teacher stands in on needs no new vikarie.
  if (leaving?.role === 'SUBSTITUTE') return row.cancelled ? 'UNTOUCHED' : 'LEAVING_SUBSTITUTES';
  const changes = ((): RowClass => {
    if (successor?.role === 'SUBSTITUTE' && (mine || leaving)) return 'BECOMES_ORDINARY';
    // A vikarie with the leaving teacher gone from the row stands in for them. One beside them stands in for somebody else: the leaving teacher is swapped as on any row.
    if (mine && !leaving && row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE' && teacher.teacherId !== args.toId)) return 'OTHER_SUBSTITUTE';
    if (!leaving) return 'UNTOUCHED';
    if (mine) return 'TAKEN_OVER';
    // A row the leaving teacher was added to for one date. With the whole tjänst it goes along; with a chosen part it belongs to the other handover.
    return args.everything ? 'MANUAL' : 'UNTOUCHED';
  })();
  return row.cancelled && changes !== 'UNTOUCHED' ? 'CANCELLED' : changes;
}

/** Two dated windows ('YYYY-MM-DD' or null for open) share a day. */
export function datesMeet(a: { from: string | null; to: string | null }, b: { from: string | null; to: string | null }): boolean {
  if (a.from !== null && b.to !== null && a.from > b.to) return false;
  return !(b.from !== null && a.to !== null && b.from > a.to);
}
