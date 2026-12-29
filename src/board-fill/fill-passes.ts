import type { FillRound } from "./fill-rounds";

/*
 * TWO COPIES, ONE TEXT: web/lib/fill-passes.ts (the dialog) and src/board-fill/fill-passes.ts (the gateway and the measurement), as fill-rounds.ts beside it has and for the same
 * reason. Change both: src/board-fill/fill-order.spec.ts falls while they differ.
 */

/*
 * PASS ON PASS IN ONE PRESS (E21).
 *
 * *Föreslå det som blev över* is a pass over what a fill left: what is left is planned in rounds of its own (a year at a time, the highest first), and each round is a proposal and a Ta
 * in. A pass lays a little, and what it lays changes the board under what it left, so the next pass lays a little more: DEPLOYMENT §35.21 found 2 to 16 more lessons in 2 to 5 passes
 * after the hand, and a person pressed the button, read, and took in, round after round, until a pass laid nothing. This runs that, and nothing else: each pass is planned from the tray
 * as it stands, each round is asked the tray as it stands (a Ta in renumbers the bricks that are left, so a round's list is read when the round is asked), each proposal is taken in by
 * the very Ta in of the dialog (a version of its own, the judge of the gateway, the question before a change in Direkt, an Ångra of its own), and the run ends when a pass lays nothing, when
 * `cap` passes have been made, or when the person says stop. It does not choose, judge or write anything itself: the dialog and the measurement (scripts/bench/first-schedule-judge.ts) hand it
 * the same four doors, so what is measured is what runs.
 */

/** The most passes one press makes. The ten runs of §35.22 laid nothing after the fifth pass; a school that wants more presses again, and the dialog says the cap was reached. */
export const FILL_PASSES_MAX = 6;

/** What a round asked and what the gateway said it would lay. */
export interface FillPassAnswer<P> {
  proposal: P;
  /** The bricks the round asked about. */
  asked: number;
  /** The bricks the proposal places: none is no Ta in. */
  placed: number;
}

export interface FillPassPorts<P> {
  /** The rounds of a new pass: what is left, planned as the first fill is (planRounds), from the tray as it stands. Empty when nothing is left that a fill can lay. */
  plan(): Promise<FillRound[]>;
  /**
   * The proposal for a round, asked of the tray as it stands; null when the round has no brick to lay now. `passed` is, of a class over the cap, how many of its bricks the earlier round of
   * the same class asked and left (the next round goes on past them). A question the gateway refuses, or that fails, throws.
   */
  propose(round: FillRound, passed: number, at: { pass: number; round: number }): Promise<FillPassAnswer<P> | null>;
  /** Ta in of the proposal, and the hand-over when it was asked for. Throws when the write is refused. */
  take(answer: FillPassAnswer<P>, at: { pass: number; round: number }): Promise<{ laid: number; moved: number }>;
  /**
   * Whether a write that threw wrote nothing and the run may go on without that round, and which of the two it was: `REFUSED`, the check refused the proposal (a class would be left with no
   * lunch break), or `CHANGED`, the board had changed under it. A refused round is left as it was and not asked again in this run (a choice that saves questions: the board is another after a pass that laid something, so a new press may lay what
   * the run left); a changed one is asked again in the next pass, since the next step reads the tray afresh. Neither is the other: only the first is a no of the check. Null (or left out) is a failure
   * that ends the run.
   */
  recover?(failure: unknown): "REFUSED" | "CHANGED" | null;
  /** Whether the person has said stop: asked between steps, and what is on its way finishes (a write is never cut). */
  cancelled(): boolean;
  /** Said as each step begins, for the line that tells how far it has come. */
  step?(now: { pass: number; round: number; rounds: number; stage: "PLAN" | "ASK" | "TAKE"; laid: number }): void;
}

export interface FillPassSummary {
  pass: number;
  /** The rounds of the pass that were asked, and the ones among them that were taken in; and those whose Ta in was refused and left (`recover`). */
  asked: number;
  tookIn: number;
  refused: number;
  changed: number;
  laid: number;
  moved: number;
}

export type FillPassesStop =
  /** A pass laid nothing: what is left is what the fill cannot lay. */
  | "NOTHING"
  /** Nothing is left that a fill can lay. */
  | "EMPTY"
  /** `cap` passes were made and the last still laid something. */
  | "CAP"
  | "CANCELLED"
  /** A question or a write was refused or failed: `failure` is what it threw, and what was taken in before it stands. */
  | "FAILED";

export interface FillPassesResult {
  /** The passes begun. */
  passes: number;
  asked: number;
  tookIn: number;
  /** The rounds whose Ta in the check refused, which the run went on without and does not ask again; and those the board had changed under, which it went on without and may ask again. */
  refused: number;
  changed: number;
  laid: number;
  moved: number;
  stopped: FillPassesStop;
  failure?: unknown;
  /** The step that threw when the run ended on a failure: a question (`ASK`, and the reading of the tray before it: `PLAN`) is not a write (`TAKE`), and what a failure to answer means differs. */
  failedAt?: "PLAN" | "ASK" | "TAKE";
  perPass: FillPassSummary[];
}

/**
 * Pass after pass, round after round. A pass that laid nothing ends the run (a pass asks the same of the same board, so another would say the same), and a pass that was cut short by `cancelled` counts for what it laid.
 */
export async function runFillPasses<P>(ports: FillPassPorts<P>, cap: number = FILL_PASSES_MAX): Promise<FillPassesResult> {
  const result: FillPassesResult = { passes: 0, asked: 0, tookIn: 0, refused: 0, changed: 0, laid: 0, moved: 0, stopped: "CAP", perPass: [] };
  /** The rounds the check refused, by the classes they hold and how far into them they go (`passed`): a round that was refused is not asked again in this run, and the next round of a class over the cap is another round. */
  const refusedRounds = new Set<string>();
  const keyOf = (round: FillRound, passed: number) => `${round.grade ?? "-"}|${[...round.groupIds].sort().join(",")}|${passed}`;
  let stage: "PLAN" | "ASK" | "TAKE" = "PLAN";
  try {
    for (let pass = 1; pass <= cap; pass += 1) {
      if (ports.cancelled()) return { ...result, stopped: "CANCELLED" };
      stage = "PLAN";
      ports.step?.({ pass, round: 0, rounds: 0, stage: "PLAN", laid: result.laid });
      const rounds = await ports.plan();
      if (rounds.length === 0) return { ...result, stopped: "EMPTY" };
      const summary: FillPassSummary = { pass, asked: 0, tookIn: 0, refused: 0, changed: 0, laid: 0, moved: 0 };
      result.passes = pass;
      result.perPass.push(summary);
      let passed = 0;
      for (const [index, round] of rounds.entries()) {
        if (ports.cancelled()) return { ...result, stopped: "CANCELLED" };
        const at = { pass, round: index + 1 };
        // A round the check has refused in this run is left alone: its bricks are still there, and a later round of the same class goes on past them as if it had been asked.
        if (refusedRounds.has(keyOf(round, passed))) {
          passed = round.groupIds[0] === rounds[index + 1]?.groupIds[0] ? passed + round.count : 0;
          continue;
        }
        stage = "ASK";
        ports.step?.({ ...at, rounds: rounds.length, stage: "ASK", laid: result.laid });
        const answer = await ports.propose(round, passed, at);
        // The person may have said stop while the question was on its way (or while the tray was read before it): what it answered is let go, and nothing is written for it. A write that has begun is
        // never cut, but the step before one is a step too (granskning g769).
        if (ports.cancelled()) return { ...result, stopped: "CANCELLED" };
        let unlaid = 0;
        if (answer !== null) {
          summary.asked += 1;
          result.asked += 1;
          unlaid = answer.asked;
          if (answer.placed > 0) {
            // A write is not cut: the person's stop is read before the next step, and this one is finished and counted.
            stage = "TAKE";
            ports.step?.({ ...at, rounds: rounds.length, stage: "TAKE", laid: result.laid });
            try {
              const written = await ports.take(answer, at);
              summary.tookIn += 1;
              result.tookIn += 1;
              summary.laid += written.laid;
              summary.moved += written.moved;
              result.laid += written.laid;
              result.moved += written.moved;
              unlaid = Math.max(0, answer.asked - written.laid);
            } catch (failure) {
              // A refusal wrote nothing: the round stays as it was and the others go on. A refused round is remembered and not asked again; a board that had changed under it is asked again.
              const kind = ports.recover?.(failure) ?? null;
              if (kind === null) throw failure;
              if (kind === "REFUSED") {
                refusedRounds.add(keyOf(round, passed));
                summary.refused += 1;
                result.refused += 1;
              } else {
                summary.changed += 1;
                result.changed += 1;
              }
            }
          }
        }
        // Two rounds of the same class follow each other, and only a class over the cap has two (the dialog's `onward`).
        const sameClass = round.groupIds[0] === rounds[index + 1]?.groupIds[0];
        passed = sameClass ? passed + unlaid : 0;
      }
      if (summary.laid === 0) return { ...result, stopped: "NOTHING" };
    }
    return { ...result, stopped: "CAP" };
  } catch (failure) {
    return { ...result, stopped: "FAILED", failure, failedAt: stage };
  }
}
