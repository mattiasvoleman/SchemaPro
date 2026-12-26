/*
 * WHAT THE SECOND QUESTION OF A RESTORE IN DIREKT SAYS (E9, g531 L-5), in one place for the two pages that ask it: Versioner (components/schedule/versions-dialog.tsx) and the
 * Ångra of a Ta in (lib/use-hand-work-ask.tsx). Each had the choice of sentence and the values it is given written out, and a sentence that is given another name than it
 * wants is not said (next-intl answers with the key): #534 gave "the pupil's move" sentence a new name for its number, and the page that was not changed said the key.
 */

/** The numbers of the 409 RESTORE_LOSES_HAND_WORK: `lapsed` is the part of `handChanged` that stays in the calendar and lets go of a pupil's move, and is left out by a gateway from before it. */
export interface HandWorkFigures {
  removed: number;
  handChanged: number;
  lapsed?: number;
}

/** `lapsed`, as the gateway says it; a gateway that does not says only what it always said: with no row taken off the hand work can only be lapses, and with rows taken off it is read as it was. */
export const lapsedOf = (work: HandWorkFigures): number => work.lapsed ?? (work.removed === 0 ? work.handChanged : 0);

export type HandWorkWords = {
  title: "versionRestoreLapseTitle" | "versionRestoreHandWorkTitle";
  body: "versionRestoreLapseBody" | "versionRestoreHandWorkBody" | "versionRestoreMixedBody" | "undoTrayHandWorkBody";
  values: Record<string, number>;
};

/** Rows that go ("tar bort N, M av dem har…"), rows that stay and let go of a move ("flyttade elever släpps"), and both when there are both, each with its own number. */
export function handWorkWords(work: HandWorkFigures): HandWorkWords {
  const lapsed = lapsedOf(work);
  const gone = work.handChanged - lapsed;
  if (lapsed === 0) return { title: "versionRestoreHandWorkTitle", body: "versionRestoreHandWorkBody", values: { removed: work.removed, handChanged: work.handChanged } };
  if (gone === 0) return { title: "versionRestoreLapseTitle", body: "versionRestoreLapseBody", values: { handChanged: work.handChanged } };
  return { title: "versionRestoreHandWorkTitle", body: "versionRestoreMixedBody", values: { removed: work.removed, gone, lapsed } };
}

/** The board's Ångra of a lift from the tray (409 TRAY_UNDO_LOSES_HAND_WORK): rows go, and none lapses. */
export function undoTrayWords(work: Pick<HandWorkFigures, "removed" | "handChanged">): HandWorkWords {
  return { title: "versionRestoreHandWorkTitle", body: "undoTrayHandWorkBody", values: { removed: work.removed, handChanged: work.handChanged } };
}
