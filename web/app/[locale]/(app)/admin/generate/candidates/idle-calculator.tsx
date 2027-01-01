"use client";

import { useEffect, useMemo } from "react";
import type { IdleComparison, IdleSummary } from "@/lib/candidates/idle";
import { idleContextOf, idleOf, type IdleInputs } from "@/lib/candidates/idle-run";
import type { MasterLesson } from "@/lib/types";

export interface IdleCalculatorProps {
  inputs: IdleInputs;
  /** The grundschema as it stands. */
  current: readonly MasterLesson[];
  /** Each candidate's grundschema as it would stand after an apply. */
  candidates: ReadonlyArray<{ id: string; week: readonly MasterLesson[] }>;
  /** `of` is the current week the result was counted from: the page shows a figure only under the week it belongs to. */
  onResult: (result: IdleComparison, of: readonly MasterLesson[]) => void;
}

/*
 * The håltimmar of every week on the compare page, computed. React.lazy
 * (never next/dynamic, whose loader costs 1.4 KB of its own), because this
 * is what brings lib/gaps.ts and the conflict engine in: the page draws its
 * table first and fills these two rows when the module has arrived.
 *
 * It draws nothing. The figures belong to cells all over the table, so they
 * travel up to the page rather than this module owning the markup — which
 * also means the table is never torn down and rebuilt when the module lands,
 * and a reader's focus inside it stays put.
 *
 * One week a task, not all in the effect: a whole school takes up to a second
 * per week, five weeks at most, and the date field must paint and take its
 * next key in between. A newer week ends the count it replaces.
 */
export default function IdleCalculator({ inputs, current, candidates, onResult }: IdleCalculatorProps) {
  const context = useMemo(() => idleContextOf(inputs), [inputs]);
  const measured = useMemo(() => new WeakMap<readonly MasterLesson[], IdleSummary>(), [context]);

  useEffect(() => {
    const queue = [current, ...candidates.map((candidate) => candidate.week)].filter((week) => !measured.has(week));
    let timer = 0;
    const step = () => {
      const week = queue.shift();
      if (week) {
        measured.set(week, idleOf(week, context));
        timer = window.setTimeout(step, 0);
        return;
      }
      onResult(
        {
          current: measured.get(current)!,
          byCandidate: new Map(candidates.map((candidate) => [candidate.id, measured.get(candidate.week)!])),
        },
        current,
      );
    };
    timer = window.setTimeout(step, 0);
    return () => window.clearTimeout(timer);
  }, [context, measured, current, candidates, onResult]);

  return null;
}
