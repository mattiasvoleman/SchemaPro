import { useEffect, useSyncExternalStore } from "react";
import { loadProblemCodes, onProblemCodes, problemCodeTable } from "@/lib/problem-code-loader";

/**
 * Whether the table of codes has come. A component that says a sentence from it while it draws (problemSentence: the judge's reasons of Justera lektion, the restore check's)
 * calls this, so that it draws again when the table comes: the answer it says the sentence of is data, not a refusal, and lib/api.ts holds no answer back for the table.
 * Without it a sentence said before the table came stays the gateway's own, in Swedish on an English page, until something else makes the component draw again.
 */
export function useProblemCodes(): boolean {
  useEffect(() => {
    void loadProblemCodes();
  }, []);
  return useSyncExternalStore(
    onProblemCodes,
    () => problemCodeTable() !== null,
    () => false,
  );
}
