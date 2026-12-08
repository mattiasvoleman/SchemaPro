import { useCallback } from "react";
import type { ProblemLookup } from "@/lib/api-error-text";
import { useLazyModule } from "@/lib/use-lazy-module";

/*
 * THE SENTENCE OF A REFUSAL, FROM A MODULE THE FIRST LOAD DOES NOT CARRY (E8). `apiErrorText` and the tables it speaks from (lib/problem-codes.ts, lib/validation-problems.ts) are about
 * 3,5 KB gzipped of a route whose budget is its own first load, and nothing of them is wanted before a write has been refused. They are fetched as soon as the page is up, when nobody has
 * yet had the time to be refused anything, and kept: an error that comes with the network gone is still said in words, from what was fetched while there was one. Before they have come,
 * and when the chunk does not, the general sentence `fallback` says that something went wrong.
 */
export function useApiErrorText(tCommon: ProblemLookup, fallback: string): (error: unknown) => string {
  const said = useLazyModule(() => import("@/lib/api-error-text"), () => undefined);
  return useCallback((error) => (said ? said.apiErrorText(error, tCommon) : fallback), [said, tCommon, fallback]);
}
