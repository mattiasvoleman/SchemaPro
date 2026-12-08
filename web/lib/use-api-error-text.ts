import { useCallback, useEffect, useRef, useState } from "react";
import type { ProblemLookup } from "@/lib/api-error-text";

/** What the hook reads of the module it fetches: the sentence. */
interface Sentences {
  apiErrorText: (error: unknown, tCommon: ProblemLookup) => string;
}

/*
 * THE SENTENCE OF A REFUSAL, FROM A MODULE THE FIRST LOAD DOES NOT CARRY (E8). `apiErrorText` and the tables it speaks from (lib/problem-codes.ts, lib/validation-problems.ts) are about
 * 3,5 KB gzipped of a route whose budget is its own first load, and nothing of them is wanted before a write has been refused. They are fetched as soon as the page is up, when nobody has
 * yet had the time to be refused anything, and kept: an error that comes with the network gone is still said in words, from what was fetched while there was one. Before they have come,
 * and when the chunk does not, the general sentence `fallback` says that something went wrong, and a chunk that did not come is asked for again by that refusal.
 *
 * `load` is where they are fetched from. A page that fetches a lazy chunk of its own which already carries them (the timetable's lesson dialogs: form-field and publication-messages take
 * lib/api-error-text.ts) passes that chunk's loader: a chunk made on request copies what the page does not carry, so a second import of the module from the page was a second copy, fetched twice.
 */
export function useApiErrorText(tCommon: ProblemLookup, fallback: string, load: () => Promise<Sentences> = () => import("@/lib/api-error-text")): (error: unknown) => string {
  const [said, setSaid] = useState<Sentences | null>(null);
  // The fetch under way, if any. A chunk that does not come (a dropped connection, a deploy that replaced it) is not the end: the next refusal that has to be said
  // with the general sentence asks for it again, so the one after that is said in words, without a reload of the page (review of #651, MEDEL 2).
  const fetching = useRef<Promise<void> | null>(null);
  const loadRef = useRef(load);
  const fetchSentences = useCallback(() => {
    if (fetching.current) return;
    fetching.current = loadRef.current().then(
      (loaded) => setSaid(loaded),
      () => {
        fetching.current = null;
      },
    );
  }, []);
  useEffect(fetchSentences, [fetchSentences]);
  return useCallback(
    (error) => {
      if (said) return said.apiErrorText(error, tCommon);
      fetchSentences();
      return fallback;
    },
    [said, tCommon, fallback, fetchSentences],
  );
}
