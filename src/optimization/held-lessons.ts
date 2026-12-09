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
 * answer once the lessons the school made by hand have answered theirs. A lesson that does not is let go: it is not held, so it is in the draft the write replaces, and the engine
 * lays the post's lessons around the ones that stay.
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
 * Why a machine lesson is not held. The reasons are the run's StartDropReason, which the page has a sentence for: the post is gone (NO_POST), runs other weeks (OTHER_WEEKS), has no lesson
 * of this teacher left (TEACHER_CHANGED when the teacher is not one the post names, MORE_THAN_ASKED when it is and the post has fewer lessons than there are), or its block is not
 * complete (BLOCK_OPEN: the fetch says so, the choice here does not).
 */
export type HoldRelease = 'NO_POST' | 'OTHER_WEEKS' | 'TEACHER_CHANGED' | 'MORE_THAN_ASKED';

export interface HoldChoice {
  /** The machine's lessons that stay, by id, in no particular order. */
  held: string[];
  /** The ones that are let go, and why. */
  released: Map<string, HoldRelease>;
}

const keyOf = (studentGroupId: string, subjectId: string): string => `${studentGroupId}:${subjectId}`;

const inOrder = (a: HoldLesson, b: HoldLesson): number =>
  a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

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
    const groups = coveringGroups(lessons, post, (lesson) => lessonKindOf(lesson.minutes, lesson.teacherId)).map((group) =>
      [...group].sort(inOrder),
    );
    const inGroup = new Set(groups.flat().map((lesson) => lesson.id));
    // Every lesson of ours that answers none of the post's weeks.
    for (const lesson of ours) if (!inGroup.has(lesson.id)) released.set(lesson.id, 'OTHER_WEEKS');
    // What the lessons the school made have answered, then what each lesson of ours may answer of the rest: its teacher's, the nearest length, a tie toward the shorter (coverLockedLessons).
    const answeredByHand = groups.filter((group) => group.some((lesson) => !candidateIds.has(lesson.id)));
    const ofOurs = groups.filter((group) => group.every((lesson) => candidateIds.has(lesson.id))).sort((a, b) => inOrder(a[0]!, b[0]!));
    const slots = demandLeftOf(
      post,
      answeredByHand.map((group) => ({ minutes: group[0]!.minutes, teacherId: group[0]!.teacherId })),
      {},
    ).afterLocks.map((slot) => ({ ...slot }));
    // A chain of halves the school has cut in two, one of them by hand, keeps its other half: letting it go would leave the school's half alone.
    for (const group of answeredByHand) for (const lesson of group) if (candidateIds.has(lesson.id)) held.push(lesson.id);
    const named = new Set(lessonTeachersOf({ ...post, shares: post.shares ?? [] }).map((lesson) => lesson.teacherId));
    for (const group of ofOurs) {
      const first = group[0]!;
      let best = -1;
      slots.forEach((slot, index) => {
        if (slot.teacherId !== first.teacherId) return;
        if (best < 0) {
          best = index;
          return;
        }
        const distance = Math.abs(slot.minutes - first.minutes);
        const bestDistance = Math.abs(slots[best]!.minutes - first.minutes);
        if (distance < bestDistance || (distance === bestDistance && slot.minutes < slots[best]!.minutes)) best = index;
      });
      if (best < 0) {
        for (const lesson of group) released.set(lesson.id, named.has(first.teacherId) ? 'MORE_THAN_ASKED' : 'TEACHER_CHANGED');
        continue;
      }
      slots.splice(best, 1);
      for (const lesson of group) held.push(lesson.id);
    }
  }
  return { held, released };
}
