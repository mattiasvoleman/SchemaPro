import type { RecurrenceWindow } from '../calendar/lesson-recurrence';
import { lessonTeachersOf, type LessonShare } from '../common/lesson-shares';
import { demandLeftOf } from './post-demand';
import { coveringGroups, lessonKindOf } from './locked-coverage';

/*
 * HÅLL RESTEN: WHICH OF THE MACHINE'S LESSONS STILL BELONG TO THEIR POST.
 *
 * Håll resten keeps the lessons the last Generera laid, as fixed lessons, and has the engine lay only what the posts still lack around them. A lock is something the school did, and
 * stands as it was made; a lesson the machine laid is not, and the post it was laid for may have been changed since: another teacher, other weeks (every week became odd weeks), fewer
 * lessons, or no post at all. Held as they stand, such a lesson sits beside what the engine lays for the changed post, and a post has a lesson too many, or the wrong teacher's, which no
 * screen tells the school before the week is published (the review of #669, M3).
 *
 * So the machine's lessons are held only while they still answer their post, by the rule the fetch counts a lock by (coveringGroups: the weeks, lockCoversDemand, and the halves of a
 * lesson cut from a week as one lesson): the post is there, the lesson's teacher is one the post names, the lesson runs the post's weeks, and the post has a lesson of that teacher left to
 * answer once the lessons the school made by hand have answered theirs. And two things the count of a lock does not ask, since a lock is the school's and stands as it was made (the second
 * review of #669): the lesson has the length the post asks of that teacher still (a post gone from 60 to 45 minutes does not keep its 60s), and it runs inside the post's period (a post
 * narrowed to the spring does not keep a lesson that runs all year). A lesson that does not is let go: it is not held, so it is in the draft the write replaces, and the engine lays what
 * the post lacks around the ones that stay.
 *
 * Which of the lessons go when the post has fewer than there are is decided by where they stand and nothing else (the earliest day and hour are held, then the id), so that the same week
 * answers the same twice: the run and the write that checks it again read the same set.
 */

/** A lesson of the week as this reads it: the machine's own (a candidate to hold) or one the school made (which holds its place of the post first). */
export interface HoldLesson extends RecurrenceWindow {
  id: string;
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  dayOfWeek: number;
  /** Minutes since midnight. */
  startMinutes: number;
  minutes: number;
}

/** A timplanspost as the count reads it (post-demand.ts). */
export interface HoldPost extends RecurrenceWindow {
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  lessonsPerWeek: number;
  minutesPerLesson: number;
  lessonLengths?: readonly number[] | null;
  shares?: readonly LessonShare[] | null;
}

/**
 * Why a machine lesson is not held. The reasons are the run's StartDropReason, which the page has a sentence for: the post is gone (NO_POST); the lesson does not run the post's weeks or
 * runs outside its period (OTHER_WEEKS); the post has no lesson of this teacher left for it (TEACHER_CHANGED when the teacher is not one the post names, OTHER_LENGTH when it is and
 * asks none of this length of them, MORE_THAN_ASKED when it asks fewer of them than there are); or its block is not complete (BLOCK_OPEN: the fetch says so, the choice here does not).
 */
export type HoldRelease = 'NO_POST' | 'OTHER_WEEKS' | 'OTHER_LENGTH' | 'TEACHER_CHANGED' | 'MORE_THAN_ASKED';

export interface HoldChoice {
  /** The machine's lessons that stay, by id, in no particular order. */
  held: string[];
  /** The ones that are let go, and why. */
  released: Map<string, HoldRelease>;
  /**
   * The held lessons as the board counts them (g669b L-3): a lesson cut from a week is two rows in the table and one lesson on the board, so its halves' ids are one entry here.
   * `held` is these, flat. What a run says of itself counts these, not the rows.
   */
  heldLessons: string[][];
  /** How many lessons, each once however many rows it was cut into, were let go for each reason: `released` counted by lesson. */
  releasedLessons: Partial<Record<HoldRelease, number>>;
}

const keyOf = (studentGroupId: string, subjectId: string): string => `${studentGroupId}:${subjectId}`;

const inOrder = (a: HoldLesson, b: HoldLesson): number =>
  a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const DAY = 86_400_000;

/**
 * The rows of lessons that have no post to count them by, gathered into the lessons the board shows: the halves of a lesson cut from a week are the same in everything but their weeks,
 * and each begins the day after the one before it ends (restore-halves.ts chainsOfHalves). A row that is nobody's half is a lesson of its own.
 */
function lessonsOfRows(rows: readonly HoldLesson[]): HoldLesson[][] {
  const same = (lesson: HoldLesson): string =>
    [lesson.studentGroupId, lesson.subjectId, lesson.teacherId ?? '', lesson.dayOfWeek, lesson.startMinutes, lesson.minutes, lesson.recurrence ?? ''].join('|');
  const byKind = new Map<string, HoldLesson[]>();
  for (const row of rows) byKind.set(same(row), [...(byKind.get(same(row)) ?? []), row]);
  const lessons: HoldLesson[][] = [];
  for (const kind of byKind.values()) {
    const left = [...kind].sort((a, b) => (a.startDate?.getTime() ?? -Infinity) - (b.startDate?.getTime() ?? -Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    while (left.length > 0) {
      const chain = [left.shift()!];
      for (;;) {
        const end = chain[chain.length - 1]!.endDate;
        const next = end ? left.findIndex((other) => other.startDate?.getTime() === end.getTime() + DAY) : -1;
        if (next < 0) break;
        chain.push(left.splice(next, 1)[0]!);
      }
      lessons.push(chain);
    }
  }
  return lessons;
}

/** Whether lessons run inside the post's period: where the post has a first or a last day, they have one that is no wider. */
const liesInside = (first: HoldLesson, last: HoldLesson, post: HoldPost): boolean =>
  (!post.startDate || (!!first.startDate && first.startDate >= post.startDate)) && (!post.endDate || (!!last.endDate && last.endDate <= post.endDate));

/**
 * Which of the machine's lessons to hold. `candidates` are the lessons Generera would replace (generatedMastersWhere), `byHand` the lessons it keeps (keptMastersWhere) and the posts
 * of the year; both lists in any order.
 */
export function chooseHeldLessons(candidates: readonly HoldLesson[], byHand: readonly HoldLesson[], posts: readonly HoldPost[]): HoldChoice {
  const postOf = new Map(posts.map((post) => [keyOf(post.studentGroupId, post.subjectId), post]));
  const candidateIds = new Set(candidates.map((lesson) => lesson.id));
  const held: string[] = [];
  const released = new Map<string, HoldRelease>();
  const byKey = new Map<string, HoldLesson[]>();
  for (const lesson of [...byHand, ...candidates]) {
    const key = keyOf(lesson.studentGroupId, lesson.subjectId);
    byKey.set(key, [...(byKey.get(key) ?? []), lesson]);
  }
  for (const [key, lessons] of byKey) {
    const ours = lessons.filter((lesson) => candidateIds.has(lesson.id));
    if (ours.length === 0) continue;
    const post = postOf.get(key);
    if (!post) {
      for (const lesson of ours) released.set(lesson.id, 'NO_POST');
      continue;
    }
    // The lessons as the fetch counts them (coveringGroups over what Generera keeps and what it would replace, as they stand), so that the halves of a lesson cut from a week are one.
    // A group's first lesson is its first half (the one that begins first), which is what the fetch judges a cut lesson by (coveringLessons): the group is not re-sorted here by day, hour and id, or
    // a lesson cut at the same hour and given to another teacher from the cut week would be judged by whichever half has the smaller id.
    const groups = coveringGroups(lessons, post, (lesson) => lessonKindOf(lesson.minutes, lesson.teacherId));
    const inGroup = new Set(groups.flat().map((lesson) => lesson.id));
    // Every lesson of ours that answers none of the post's weeks.
    for (const lesson of ours) if (!inGroup.has(lesson.id)) released.set(lesson.id, 'OTHER_WEEKS');
    // What the lessons the school made have answered, then what each lesson of ours may answer of the rest: its teacher's, of its own length.
    const answeredByHand = groups.filter((group) => group.some((lesson) => !candidateIds.has(lesson.id)));
    const ofOurs = groups.filter((group) => group.every((lesson) => candidateIds.has(lesson.id))).sort((a, b) => inOrder(a[0]!, b[0]!));
    const slots = demandLeftOf(
      post,
      answeredByHand.map((group) => ({ minutes: group[0]!.minutes, teacherId: group[0]!.teacherId })),
      {},
    ).afterLocks.map((slot) => ({ ...slot }));
    // A chain of halves the school has cut in two, one of them by hand, keeps its other half: letting it go would leave the school's half alone.
    for (const group of answeredByHand) for (const lesson of group) if (candidateIds.has(lesson.id)) held.push(lesson.id);
    // Everything the post asks, with its teacher: what a lesson that finds nothing left is told apart by.
    const asked = lessonTeachersOf({ ...post, shares: post.shares ?? [] });
    for (const group of ofOurs) {
      const first = group[0]!;
      let reason: HoldRelease | null = null;
      if (!liesInside(first, group[group.length - 1]!, post)) reason = 'OTHER_WEEKS';
      else {
        const at = slots.findIndex((slot) => slot.teacherId === first.teacherId && slot.minutes === first.minutes);
        if (at >= 0) slots.splice(at, 1);
        else if (!asked.some((lesson) => lesson.teacherId === first.teacherId)) reason = 'TEACHER_CHANGED';
        else reason = asked.some((lesson) => lesson.teacherId === first.teacherId && lesson.minutes === first.minutes) ? 'MORE_THAN_ASKED' : 'OTHER_LENGTH';
      }
      for (const lesson of group) {
        if (reason === null) held.push(lesson.id);
        else released.set(lesson.id, reason);
      }
    }
  }
  // Counted as the board counts: by lesson, not by row (g669b L-3). The lessons are the machine's own, whatever post judged them, so that the halves of one lesson are one whichever way each half
  // was judged (a half that alone encloses the post's weeks is a lesson of its own to the fetch, and its other half is outside them).
  const boardOf = new Map<string, number>();
  lessonsOfRows(candidates).forEach((lesson, at) => lesson.forEach((half) => boardOf.set(half.id, at)));
  const heldByLesson = new Map<number, string[]>();
  for (const id of held) heldByLesson.set(boardOf.get(id)!, [...(heldByLesson.get(boardOf.get(id)!) ?? []), id]);
  // A lesson is counted once: where one of its halves is held the lesson is held (the other half alone was let go for the weeks it does not run), and where each is let go for another reason it is
  // counted under the first of them. Else `offered` (held plus let go) would be two for one lesson on the board.
  const releasedBy = new Map<HoldRelease, Set<number>>();
  const counted = new Set<number>(heldByLesson.keys());
  for (const [id, reason] of released) {
    const at = boardOf.get(id)!;
    if (counted.has(at)) continue;
    counted.add(at);
    releasedBy.set(reason, (releasedBy.get(reason) ?? new Set<number>()).add(at));
  }
  const releasedLessons: Partial<Record<HoldRelease, number>> = {};
  for (const [reason, lessons] of releasedBy) releasedLessons[reason] = lessons.size;
  return { held, released, heldLessons: [...heldByLesson.values()], releasedLessons };
}
