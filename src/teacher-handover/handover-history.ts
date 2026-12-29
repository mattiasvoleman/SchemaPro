import { addDays, dayOf, mondayOf, parseDay } from '../calendar/school-weeks';
import { lengthPartsOf, lessonCountOf, type LessonShape } from '../common/lesson-lengths';
import { postKey } from '../common/lesson-posts';
import type { LessonShare } from '../common/lesson-shares';
import type { HandoverPostView } from '../optimization/interfaces/week-check.interface';
import { cutMondayFor, dayBefore, weekdayOf } from './handover-plan';

/*
 * DET SOM GÄLLDE FÖRE DATUMET (V2b): a handover changes the post at once, and keeps what the post was BEFORE the date in "TeacherHandoverPosts" (20270413090000).
 * Two questions are asked of it, and nothing else reads it:
 *
 *   - THE LOAD (src/staffing): a post is split at each date, so that who carried it before is charged until then and who carries it now from then
 *     (splitAtHandovers). Chains are one row each, A to B and B to C: three parts.
 *   - A LESSON'S TEACHER (the readers that compare a grundschema lesson's teacher with the post's): the half of a lesson that ends before the date is
 *     still the earlier teacher's on the row, and counts as the successor's place on the post (HandoverHistory.seenAsNow). Nothing is written.
 *
 * Pure: the service reads, this says. An empty history answers every question with what it was asked, so a school without handovers reads as before.
 */

/** One row of "TeacherHandoverPosts", with its shares; in the order of their dates, then of their making. */
export interface HandoverEntry {
  requirementId: string;
  /** The date the successor takes over, 'YYYY-MM-DD'. */
  fromDate: string;
  fromTeacherId: string | null;
  toTeacherId: string | null;
  beforeTeacherId: string | null;
  beforeCoTeacherId: string | null;
  beforeShares: readonly LessonShare[];
}

/**
 * Where the load's standardvecka splits a post: the Monday of the date's week for a date from Monday to Wednesday, the Monday after for Thursday to Sunday.
 * The standardvecka counts a week that a dated row covers any day of WHOLE (teaching-weeks.ts), so a split in the middle of a week would charge that week to both.
 * The week goes to whoever has the most school days in it. The posts of employment (employment-periods.ts) differ: there a week belongs to what applies on its Monday.
 */
export function loadBoundary(date: string): string {
  const monday = mondayOf(parseDay(date));
  return dayOf(weekdayOf(date) <= 3 ? monday : addDays(monday, 7));
}

/**
 * The shares of an earlier version of a post as they fit the post as it is now: the lessons' count and lengths are the post's today (a change of them by hand
 * applies to the whole year), so a saved share that no longer fits is cut to what does, by the database's own rules (a length of the post, no more of it
 * than it has, and one lesson left for the lead). In the shares' own order, so that the answer is the same every time.
 */
export function fitShares(post: LessonShape, shares: readonly LessonShare[]): LessonShare[] {
  const left = new Map(lengthPartsOf(post).map((part) => [part.minutes, part.count]));
  let room = Math.max(0, lessonCountOf(post) - 1);
  const fitted: LessonShare[] = [];
  for (const share of shares) {
    const lessons = Math.min(share.lessons, left.get(share.minutes) ?? 0, room);
    if (lessons <= 0) continue;
    fitted.push({ teacherId: share.teacherId, minutes: share.minutes, lessons });
    left.set(share.minutes, left.get(share.minutes)! - lessons);
    room -= lessons;
  }
  return fitted;
}

const later = (a: string | null, b: string): string => (a !== null && a > b ? a : b);
const earlier = (a: string | null, b: string): string => (a !== null && a < b ? a : b);

interface SplitRow extends LessonShape {
  teacherId: string | null;
  coTeacherId: string | null;
  shares?: readonly LessonShare[];
  startDate?: string | null;
  endDate?: string | null;
  noDays?: boolean;
}

/**
 * A post split at its handovers: `past` is one row per earlier version that runs on a day, with that version's teachers and dates, and `current` is the post
 * itself from the last date. `handoverFrom` is that date: a write that sets the post's own start earlier keeps it (mergeRequirement). A post that ends before the
 * date has no current part: `current` is then marked `noDays`.
 */
export function splitAtHandovers<T extends SplitRow>(
  row: T,
  entries: readonly HandoverEntry[],
): { current: T & { handoverFrom?: string; noDays?: boolean }; past: T[] } {
  if (entries.length === 0) return { current: row, past: [] };
  // A part of a post that runs the whole year is weighed as its share of the post's own weeks, so that the parts sum to what the post counted before.
  const whole = row.startDate == null && row.endDate == null ? { partOfWholeYear: true } : {};
  const past: T[] = [];
  let start = row.startDate ?? null;
  let boundary = '';
  for (const entry of entries) {
    boundary = loadBoundary(entry.fromDate);
    const end = earlier(row.endDate ?? null, dayBefore(boundary));
    if ((start === null || start <= end) && (row.startDate == null || row.startDate <= end)) {
      const shares = fitShares(row, entry.beforeShares);
      past.push({
        ...row,
        teacherId: entry.beforeTeacherId,
        coTeacherId: entry.beforeCoTeacherId,
        // Only when there are any, as load-input reads a row nobody shares.
        ...(row.shares !== undefined || shares.length > 0 ? { shares } : {}),
        startDate: start,
        endDate: end,
        ...whole,
      });
    }
    start = later(start, boundary);
  }
  const over = start !== null && row.endDate != null && start > row.endDate;
  return { current: { ...row, startDate: start, handoverFrom: boundary, ...whole, ...(over ? { noDays: true } : {}) }, past };
}

/**
 * The posts that change teacher after `today` ('YYYY-MM-DD'), by name, in the order of class and subject: the list the check before Generera shows, and the one
 * the question before Förslag shows.
 */
export function handoverViews(history: HandoverHistory, today: string, groupName: (id: string) => string, subjectName: (id: string) => string): HandoverPostView[] {
  return history
    .upcoming(today)
    .map((post) => ({ groupName: groupName(post.studentGroupId), subjectName: subjectName(post.subjectId), from: post.fromDate }))
    .sort((a, b) => a.groupName.localeCompare(b.groupName, 'sv') || a.subjectName.localeCompare(b.subjectName, 'sv'));
}

/** A grundschema lesson as the readers have it: its class and subject (the post's key), its teachers, its weekday and the last day it runs. */
export interface LessonAsLaid {
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  coTeacherId?: string | null;
  dayOfWeek: number;
  /** Absent or null: it runs to the year's end. */
  endDate?: string | Date | null;
}

/** What a post is today: the history's other side. */
export interface PostNow {
  id: string;
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  /** The post's last day, where the reader has it: a post that ends before its next date changes teacher never (upcoming). */
  endDate?: string | Date | null;
}

const keyOf = (row: { studentGroupId: string; subjectId: string }): string => postKey(row.studentGroupId, row.subjectId);

/**
 * The year's history as the lessons' readers ask it. One post per class and subject (the timplanspost's own unique key), so a lesson finds its post by the
 * two ids it carries.
 */
export class HandoverHistory {
  static readonly NONE = new HandoverHistory([], []);

  private readonly posts: ReadonlyMap<string, { post: PostNow; entries: HandoverEntry[] }>;

  constructor(posts: readonly PostNow[], entries: readonly HandoverEntry[]) {
    const byPost = new Map<string, HandoverEntry[]>();
    for (const entry of entries) {
      const list = byPost.get(entry.requirementId);
      if (list) list.push(entry);
      else byPost.set(entry.requirementId, [entry]);
    }
    this.posts = new Map(
      posts.flatMap((post) => {
        const own = byPost.get(post.id);
        return own ? [[keyOf(post), { post, entries: own }] as const] : [];
      }),
    );
  }

  get isEmpty(): boolean {
    return this.posts.size === 0;
  }

  /** The posts that change teacher after `today` ('YYYY-MM-DD'), each with the next date it does. A post that ends before that date is not one. */
  upcoming(today: string): Array<{ studentGroupId: string; subjectId: string; fromDate: string }> {
    return [...this.posts.values()].flatMap(({ post, entries }) => {
      const next = entries.find((entry) => entry.fromDate > today);
      const last = post.endDate == null ? null : typeof post.endDate === 'string' ? post.endDate : dayOf(post.endDate);
      return next && (last === null || last >= next.fromDate) ? [{ studentGroupId: post.studentGroupId, subjectId: post.subjectId, fromDate: next.fromDate }] : [];
    });
  }

  /** Each of the lessons as it counts today (seenAsNow). */
  allAsNow<T extends LessonAsLaid>(lessons: readonly T[]): T[] {
    return lessons.map((lesson) => this.seenAsNow(lesson));
  }

  /**
   * The lesson with the teachers it counts as today: a half that ends before a handover's date (before the Monday it was cut at, cutMondayFor) names the
   * earlier version's teachers, and each is read as the same place on the post now. A lesson that runs on to the date, or has no end, is compared as it is:
   * one that still names the leaving teacher there is a lesson the post no longer asks for. The same object when nothing changes.
   * `studentGroupId` names the class whose post is read, for a lesson two classes share (lesson-posts.ts): each post has its own history.
   */
  seenAsNow<T extends LessonAsLaid>(lesson: T, studentGroupId: string = lesson.studentGroupId): T {
    const found = this.posts.get(postKey(studentGroupId, lesson.subjectId));
    if (!found || lesson.endDate == null) return lesson;
    const end = typeof lesson.endDate === 'string' ? lesson.endDate : dayOf(lesson.endDate);
    const { post, entries } = found;
    const at = entries.findIndex((entry) => end < cutMondayFor(entry.fromDate, lesson.dayOfWeek));
    if (at === -1) return lesson;
    const version = entries[at]!;
    const teacher = (): string | null => {
      const held = lesson.teacherId;
      if (held === version.beforeTeacherId) return post.teacherId;
      if (held === null || !version.beforeShares.some((share) => share.teacherId === held)) return held;
      // A share's holder goes where the handovers from then on sent them.
      return entries.slice(at).reduce<string | null>((holder, entry) => (holder === entry.fromTeacherId && entry.toTeacherId !== null ? entry.toTeacherId : holder), held);
    };
    const teacherId = teacher();
    let coTeacherId = lesson.coTeacherId;
    if (coTeacherId != null && coTeacherId === version.beforeCoTeacherId) coTeacherId = post.coTeacherId;
    // The successor who already stood on the post takes one place, not two.
    if (coTeacherId != null && coTeacherId === teacherId) coTeacherId = null;
    if (teacherId === lesson.teacherId && coTeacherId === lesson.coTeacherId) return lesson;
    return { ...lesson, teacherId, ...(lesson.coTeacherId !== undefined ? { coTeacherId } : {}) };
  }
}
