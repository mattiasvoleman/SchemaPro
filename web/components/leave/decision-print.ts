import { readMarks } from "@/lib/protected-people";

/*
 * The leave decision on paper: the browser's print, which is also how a PDF is made. The only module of the decision
 * that prints, so it is its entry of lib/people-files.ts (PEOPLE_FILES), with HOLDS_OUT: the school does not print the
 * decision about a pupil it has marked as having a protected identity. A family prints the decision about its own
 * child and may not read the marks. The marks are read at the click, and a read that fails prints nothing.
 */

/** Whether the school has marked the pupil as having a protected identity, read now. */
export async function pupilIsMarked(studentId: string): Promise<boolean> {
  return (await readMarks()).has(studentId);
}

/** Opens the print dialog; the sheet (DecisionSheet) is on the page by then. */
export function printDecisionSheet(): void {
  window.print();
}
