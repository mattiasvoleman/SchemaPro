/*
 * WHAT *LÅS UPP OMGÅNGEN* LEAVES WITH THE SCHOOL (E13 a, E20).
 *
 * A lesson is not handed to the engine when the engine would not be left free to move it, and `FillReleaseService` says why by name. The rule is a function of its own so that
 * the lists that offer the hand-over (Gör plats names the locked lessons that stand at a time, and a button hands them over) read the same rule as the write: a button that is
 * offered for a lesson the write leaves with the school answers "0 lämnades över" and asks the same question again (g768 M2).
 *
 *   PARKED          on the tray: it occupies nothing
 *   FROM_PLACEMENT  written from a förläggning: its post keeps it
 *   EXEMPT          stands against a rule on purpose
 *   OTHERS          another class or named pupils: preserved-lessons.ts keeps those whatever their flags say
 *   CUT             one of several lessons that run their post's weeks between them (answeringTogether): most often the parts of a lesson cut from a week. The engine cannot plan a window,
 *                   so a part it was given alone would be deleted and the post's lesson laid for the whole year beside the parts that stay, one lesson more than the timplan in their weeks
 */
import type { RecurrenceWindow } from '../calendar/lesson-recurrence';
import { coveringGroups, lessonKindOf } from '../optimization/locked-coverage';
import { keptByGenerera } from '../optimization/preserved-lessons';

/** A timplanspost's weeks. */
export interface PostWeeks extends RecurrenceWindow {
  studentGroupId: string;
  subjectId: string;
}

/** A lesson of the year as `answeringTogether` reads it. */
export interface BoardLesson extends RecurrenceWindow {
  id: string;
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  startTime: Date;
  endTime: Date;
  isParked?: boolean;
  isGenerated: boolean;
  isLocked: boolean;
  fromPlacement: boolean;
  extraGroups: readonly unknown[];
  participants: readonly unknown[];
}

const minutesBetween = (start: Date, end: Date): number => (end.getUTCHours() - start.getUTCHours()) * 60 + end.getUTCMinutes() - start.getUTCMinutes();

/**
 * The lessons that answer their post only TOGETHER: two or more that run the post's weeks between them and none of them alone, as Generera counts its locks (coveringGroups, over the lessons it
 * keeps). Asked of what stands, not of where the lessons came from: two lessons laid by hand for a term each, or the parts of a cut with no band after a file import, are one lesson to Generera
 * too, and a part whose other half is on the tray or removed is not. Let one of a group go and the rest no longer run the post's weeks. Read by the write and by the list that offers it.
 */
export function answeringTogether(lessons: readonly BoardLesson[], posts: readonly PostWeeks[]): Set<string> {
  const byPost = new Map<string, BoardLesson[]>();
  for (const lesson of lessons) {
    // `?.` as in releaseKeptReason: a spec's mock row may lack a list.
    if (lesson.isParked === true || !keptByGenerera({ ...lesson, _count: { extraGroups: lesson.extraGroups?.length ?? 0, participants: lesson.participants?.length ?? 0 } })) continue;
    const key = `${lesson.studentGroupId}:${lesson.subjectId}`;
    byPost.set(key, [...(byPost.get(key) ?? []), lesson]);
  }
  const together = new Set<string>();
  for (const post of posts) {
    const mine = byPost.get(`${post.studentGroupId}:${post.subjectId}`);
    if (!mine) continue;
    for (const group of coveringGroups(mine, post, (lesson) => lessonKindOf(minutesBetween(lesson.startTime, lesson.endTime), lesson.teacherId))) {
      if (group.length > 1) for (const lesson of group) together.add(lesson.id);
    }
  }
  return together;
}

export type ReleaseKeptReason = 'PARKED' | 'FROM_PLACEMENT' | 'EXEMPT' | 'OTHERS' | 'CUT';

/** A lesson row as the write reads it, or as a snapshot of the year holds it (which has no parked lessons: `isParked` is the one field it may leave out). The three lists and `answersWithOthers` are required so that a select that drops one does not compile: the write would hand the lesson over; the `?.` below is for the mock rows of a spec. */
export interface ReleaseKeptRow {
  isParked?: boolean;
  fromPlacement: boolean;
  exemptFrom: readonly unknown[];
  extraGroups: readonly unknown[];
  participants: readonly unknown[];
  /** Whether the lesson is one of `answeringTogether`'s. */
  answersWithOthers: boolean;
}

/** Why the hand-over leaves this lesson with the school, or null when it is handed over. */
export function releaseKeptReason(row: ReleaseKeptRow): ReleaseKeptReason | null {
  if (row.isParked === true) return 'PARKED';
  if (row.fromPlacement) return 'FROM_PLACEMENT';
  if ((row.exemptFrom?.length ?? 0) > 0) return 'EXEMPT';
  if ((row.extraGroups?.length ?? 0) > 0 || (row.participants?.length ?? 0) > 0) return 'OTHERS';
  if (row.answersWithOthers) return 'CUT';
  return null;
}
