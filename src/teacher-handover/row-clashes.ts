import type { PlacementLock } from '../common/placement-locks';
import { weeksCanOverlap } from '../calendar/lesson-recurrence';
import { meetOnlyInClosedWeeks, type ClosedWeeks, type HeldWeeks } from '../calendar/school-weeks';

/*
 * TWO FÖRLÄGGNINGAR OF ONE TEACHER AT ONE TIME, MADE BY A HANDOVER (L2e, g830 M1). A post that changes teacher takes its förläggningar with it, and nothing held one förläggning against another: the
 * successor could get two at once, which the editor of the rows refuses and Generera refuses afterwards (PLACEMENT_CANNOT_STAND, TEACHER). The rule is the clash rule's own for a teacher: the same
 * weekday, the clock overlaps, the weeks can meet in a week with school, and a teacher of one is a teacher of the other. A pair that shared a teacher already is not new, and is not told.
 */

const teachersOf = (row: PlacementLock): string[] => [row.teacherId, row.coTeacherId].filter((id): id is string => id !== undefined);
const heldOf = (row: PlacementLock): HeldWeeks => ({ recurrence: row.window?.recurrence ?? 'ALL_WEEKS', startDate: row.window?.startDate ?? null, endDate: row.window?.endDate ?? null });
const dateOf = (day: string | null | undefined): Date | null => (day ? new Date(`${day}T00:00:00.000Z`) : null);
const weeksOf = (row: PlacementLock) => ({ recurrence: row.window?.recurrence ?? 'ALL_WEEKS', startDate: dateOf(row.window?.startDate), endDate: dateOf(row.window?.endDate) });
const byPlace = (a: PlacementLock, b: PlacementLock): number => a.dayOfWeek - b.dayOfWeek || a.startMinutes - b.startMinutes || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface RowPair {
  /** The row the handover gave the teacher. */
  moved: PlacementLock;
  other: PlacementLock;
}

/** `before` and `after` are the same rows in the same order: a row the handover left alone is the same object in both. `closedWeeks` is asked only where a pair shares the clock. */
export async function newRowClashes(before: readonly PlacementLock[], after: readonly PlacementLock[], teacherId: string, closedWeeks: () => Promise<ClosedWeeks | null>): Promise<RowPair[]> {
  const theirs = after.flatMap((row, index) => (teachersOf(row).includes(teacherId) ? [{ row, was: before[index]!, moved: row !== before[index] }] : []));
  const found: RowPair[] = [];
  theirs.forEach((first, index) => {
    for (const second of theirs.slice(index + 1)) {
      if (first.row.dayOfWeek !== second.row.dayOfWeek || first.row.startMinutes >= second.row.endMinutes || second.row.startMinutes >= first.row.endMinutes) continue;
      // They shared a teacher already: the two stood so before the handover.
      const had = teachersOf(first.was);
      if (teachersOf(second.was).some((id) => had.includes(id))) continue;
      if (!weeksCanOverlap(weeksOf(first.row), weeksOf(second.row))) continue;
      found.push(first.moved ? { moved: first.row, other: second.row } : { moved: second.row, other: first.row });
    }
  });
  if (found.length === 0) return [];
  const closed = await closedWeeks();
  return found
    .filter(({ moved, other }) => !meetOnlyInClosedWeeks(heldOf(moved), heldOf(other), closed, moved.dayOfWeek))
    .sort((a, b) => byPlace(a.moved, b.moved) || byPlace(a.other, b.other));
}
