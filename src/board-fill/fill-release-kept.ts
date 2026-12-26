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
 *   CUT             a part of a lesson cut from a week (lesson-split.service.ts). No part is ever Generera's: the engine cannot plan a window, and a part it was given alone would be
 *                   deleted and the post's lesson laid for the whole year beside the parts that stay, one lesson more than the timplan in their weeks
 */
export type ReleaseKeptReason = 'PARKED' | 'FROM_PLACEMENT' | 'EXEMPT' | 'OTHERS' | 'CUT';

/** A lesson row as the write reads it, or as a snapshot of the year holds it (which has no parked lessons: `isParked` is the one field it may leave out). The three lists and `partOfCut` are required so that a select that drops one does not compile: the write would hand the lesson over; the `?.` below is for the mock rows of a spec. */
export interface ReleaseKeptRow {
  isParked?: boolean;
  fromPlacement: boolean;
  exemptFrom: readonly unknown[];
  extraGroups: readonly unknown[];
  participants: readonly unknown[];
  /** Cut from another lesson (`splitOfId`), or another lesson that stands on the board is cut from it: a lesson on the tray is no part of what the week holds. */
  partOfCut: boolean;
}

/** Why the hand-over leaves this lesson with the school, or null when it is handed over. */
export function releaseKeptReason(row: ReleaseKeptRow): ReleaseKeptReason | null {
  if (row.isParked === true) return 'PARKED';
  if (row.fromPlacement) return 'FROM_PLACEMENT';
  if ((row.exemptFrom?.length ?? 0) > 0) return 'EXEMPT';
  if ((row.extraGroups?.length ?? 0) > 0 || (row.participants?.length ?? 0) > 0) return 'OTHERS';
  if (row.partOfCut) return 'CUT';
  return null;
}
