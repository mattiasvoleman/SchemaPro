import type { LessonRecurrence } from '@prisma/client';
import type { LunchYearReads } from '../common/lunch-year-reads';

/*
 * THE FÖRLÄGGNINGAR NO LESSON STANDS FOR (L2e): the board draws each as a card of its own, so that a school sees where Generera will lay it. A card is not a lesson and cannot be moved there.
 *
 * A row has no card while a lesson written from a förläggning stands on the board where the row says: of the row's post (class and subject), on its day, at its time, for its length and in its weeks
 * (all, odd or even). Who teaches it and in which room do not move it, and neither do the dates, which a handover cuts in two halves. A row without such a lesson has a card: it was never written,
 * or its lesson is on the tray, or the förläggning was moved since. In the last case `moved` says that the lesson left behind is moved there by the next Generera.
 */

export interface TrayPlaced {
  /** The row's id (placement-locks.ts): a block's förläggning is one card for each member. */
  id: string;
  postId: string;
  blockId: string | null;
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  /** The room the row names, null where Generera chooses it. */
  roomId: string | null;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  recurrence: LessonRecurrence;
  startDate: string | null;
  endDate: string | null;
  /** A lesson written from the row stands elsewhere on the board. */
  moved: boolean;
}

/** A lesson written from a förläggning that stands on the board (not on the tray), whether or not it has been opened to a second class since. */
export interface WrittenStanding {
  id: string;
  studentGroupId: string;
  subjectId: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  recurrence: LessonRecurrence;
}

const byPlace = (a: TrayPlaced, b: TrayPlaced): number =>
  a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const placeKey = (groupId: string, subjectId: string, dayOfWeek: number, startMinutes: number, endMinutes: number, recurrence: LessonRecurrence): string =>
  `${groupId}|${subjectId}|${dayOfWeek}|${startMinutes}|${endMinutes}|${recurrence}`;

export function unwrittenRowsOf(year: Pick<LunchYearReads, 'placements' | 'countedByRow'>, written: readonly WrittenStanding[]): TrayPlaced[] {
  const at = new Map<string, string[]>();
  for (const lesson of written) {
    const key = placeKey(lesson.studentGroupId, lesson.subjectId, lesson.dayOfWeek, lesson.startMinutes, lesson.endMinutes, lesson.recurrence);
    at.set(key, [...(at.get(key) ?? []), lesson.id]);
  }
  // Each lesson stands for one row: two rows at one place need two lessons there.
  const used = new Set<string>();
  const atARow = new Set<string>();
  const without = year.placements.filter((row) => {
    const there = row.groupIds.flatMap((groupId) => at.get(placeKey(groupId, row.subjectId!, row.dayOfWeek, row.startMinutes, row.endMinutes, row.window?.recurrence ?? 'ALL_WEEKS')) ?? []);
    for (const id of there) atARow.add(id);
    const lessonId = there.find((id) => !used.has(id));
    if (lessonId) used.add(lessonId);
    return !lessonId;
  });
  /*
   * A lesson counted for a row, standing on the board at no row's place: the förläggning was moved from there. As many of its post's cards as there are such lessons say so, the card the count
   * names first. The count pairs by teachers and weeks before place, so for a post that has changed teacher or term since, it can name a row that a lesson already stands for.
   * A row has one class (placementLockOfRow; a block gives one row for each member), so `groupIds[0]` is its post's.
   */
  const postKey = (groupId: string, subjectId: string): string => `${groupId}|${subjectId}`;
  const onBoard = new Map(written.map((lesson) => [lesson.id, lesson]));
  const behind = new Map<string, string[]>();
  for (const [lessonId, rowId] of year.countedByRow) {
    const lesson = onBoard.get(lessonId);
    if (!lesson || atARow.has(lessonId)) continue;
    const key = postKey(lesson.studentGroupId, lesson.subjectId);
    behind.set(key, [...(behind.get(key) ?? []), rowId]);
  }
  const left = new Set<string>();
  for (const [key, named] of behind) {
    const cards = without.filter((row) => postKey(row.groupIds[0]!, row.subjectId!) === key);
    cards.sort((a, b) => Number(named.includes(b.id)) - Number(named.includes(a.id)));
    for (const row of cards.slice(0, named.length)) left.add(row.id);
  }
  return without
    .map((row) => ({
      id: row.id,
      postId: row.postId!,
      blockId: row.blockId ?? null,
      studentGroupId: row.groupIds[0]!,
      subjectId: row.subjectId!,
      teacherId: row.teacherId ?? null,
      coTeacherId: row.coTeacherId ?? null,
      roomId: row.roomId ?? null,
      dayOfWeek: row.dayOfWeek,
      startMinutes: row.startMinutes,
      endMinutes: row.endMinutes,
      recurrence: row.window?.recurrence ?? 'ALL_WEEKS',
      startDate: row.window?.startDate ?? null,
      endDate: row.window?.endDate ?? null,
      moved: left.has(row.id),
    }))
    .sort(byPlace);
}
