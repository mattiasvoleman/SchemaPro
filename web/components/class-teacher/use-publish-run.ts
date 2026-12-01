"use client";

import { useCallback, useRef, useState } from "react";
import type { PublishOutcome } from "@/lib/class-teacher";

/** One draft of a publication as the page shows it: said in words as it stood when the publication began, and what became of it. */
export interface RunItem {
  id: string;
  label: string;
  outcome: PublishOutcome;
}

export interface PublishRun {
  /** Each draft once, in the order the first answer gave them; an outcome of a later call replaces the one before. */
  items: RunItem[];
  /** A call is out. */
  running: boolean;
  /** The person asked to stop after the call that is out. */
  stopping: boolean;
}

/**
 * A class's publication, asked for in as many calls as it takes. The server keeps a budget for each call (PUBLISH_STATEMENT_BUDGET) and answers the drafts it did not reach as
 * NOT_TRIED with the reason BUDGET; when drafts are left for the budget, the page asks again for just those, and the answers are put in ONE list (a draft once,
 * its latest outcome). It stops when
 *  - nothing is left, or a call left as many drafts as it was asked for (it made no progress: a call always tries the first draft it is given, so what is left gets shorter). A call in which
 *    nothing was published goes on: the drafts that cannot be published (stale, refused, clashing) come first, oldest first, and are charged by their kind, so asking again for everything
 *    would meet the same ones first and never reach the drafts behind them;
 *  - the person asks it to, which takes effect after the call that is out (a call is not cut off: each draft in it is its own transactions and is finished);
 *  - the server says it could not go on (TIME, BUSY): what is left is said, and the person asks again.
 * A call that fails (a network, a 403) ends the run with the outcomes that are in, and `onError` tells the caller, who says it.
 *
 * Nothing is lost when the page is left or reloaded: each draft is done for itself, and the list of waiting drafts says what is left.
 */
export function usePublishRun(call: (ids?: string[]) => Promise<PublishOutcome[]>) {
  const [run, setRun] = useState<PublishRun | null>(null);
  const stopRef = useRef(false);
  const busyRef = useRef(false);
  const callRef = useRef(call);
  callRef.current = call;

  const start = useCallback(
    async (ids: string[] | undefined, labels: ReadonlyMap<string, string>, fallbackLabel: string, onError: (error: unknown) => void) => {
      if (busyRef.current) return;
      busyRef.current = true;
      stopRef.current = false;
      setRun({ items: [], running: true, stopping: false });
      const merged = new Map<string, RunItem>();
      let request = ids;
      try {
        for (;;) {
          const outcomes = await callRef.current(request);
          for (const outcome of outcomes) {
            merged.set(outcome.id, { id: outcome.id, label: merged.get(outcome.id)?.label ?? labels.get(outcome.id) ?? fallbackLabel, outcome });
          }
          setRun({ items: [...merged.values()], running: true, stopping: stopRef.current });
          const left = outcomes.filter((one) => one.outcome === "NOT_TRIED" && one.stoppedBy === "BUDGET");
          if (left.length === 0 || stopRef.current || (request !== undefined && left.length >= request.length)) break;
          request = left.map((one) => one.id);
        }
      } catch (error) {
        onError(error);
      } finally {
        busyRef.current = false;
        // A first call that failed has no outcomes to show: the caller says the failure. Later calls that failed leave the outcomes that are in.
        setRun(merged.size === 0 ? null : { items: [...merged.values()], running: false, stopping: false });
      }
    },
    [],
  );

  /** Stops after the call that is out. */
  const stop = useCallback(() => {
    stopRef.current = true;
    setRun((now) => (now && now.running ? { ...now, stopping: true } : now));
  }, []);

  const dismiss = useCallback(() => setRun(null), []);

  return { run, start, stop, dismiss };
}

/** What is left of a run, and why: the drafts that were not tried, with the reason of the first (a server that could not go on says so over a budget). */
export function leftOf(items: readonly RunItem[]): { count: number; reason: "BUDGET" | "TIME" | "BUSY" } | null {
  const notTried = items.filter((item) => item.outcome.outcome === "NOT_TRIED");
  if (notTried.length === 0) return null;
  const reason = notTried.find((item) => item.outcome.stoppedBy === "TIME" || item.outcome.stoppedBy === "BUSY")?.outcome.stoppedBy ?? "BUDGET";
  return { count: notTried.length, reason };
}
