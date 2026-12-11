import { outOfTime } from '../common/bulk';
import { isPoolBusy } from '../database/pool-wait';
import type { ChangeKind } from './class-teacher.types';

/**
 * WHAT A PUBLICATION MAY COST (E5a, the review of the time limits, row 10). `publishClass` carries a class's drafts out one at a time in ONE call that had no limit: measured with the
 * real notices, 62 cancellations were 2 500 statements before a draft was one transaction (R4) and are 2 300 now, 39 s at 17 ms to the database, and 60 days moved were over a minute.
 *
 * The call keeps a budget of statements and charges each draft before it is tried, by its kind. The weights are what a draft of the kind costs from the read of the draft to the COMMIT
 * of its transaction, measured with the notices written for a class of 25 pupils and their guardians (probe-klasslarare (kl-x), and m-klass-w.ts in the notes of
 * the review; the teachers' apps are told after the COMMIT, see NOT IN THE WEIGHTS below), and a fifth over, because what the judging reads grows a little with the lesson (its teachers, its extra groups and the pupils it names) and a weight under the cost would
 * let a call run on:
 *
 *   kind             measured   weight   (the call's own read of the waiting drafts, 4 statements with BEGIN and COMMIT, is not a draft's)
 *   OCCASION_CANCEL        37       45   read the draft again 4, then ONE transaction: the locks, the judging (5), cancel, notices (26, the apps' share of it as far as it fell inside the count), the mark
 *   OCCASION_ROOM          67       80   ... judging 33, change of room 28
 *   OCCASION_MOVE          90      110   ... judging 33, the move with its lock, clash rule, notices 51 (and the apps, as far as they fell inside the count)
 *   TEMPLATE_MOVE          72       90   ... judging 33, the editor's update and what it moves in the calendar 33
 *   TEMPLATE_SPLIT         97      115   ... judging 31, shorten 31 and make the second part 29
 *
 * NOT IN THE WEIGHTS (g597 L-5): what is sent after the COMMIT (the teachers' apps and the board, a transaction of their own that is not waited for) and what `afterFailure` reads after
 * a COMMIT whose answer was lost (a transaction of its own). They come to some statements a draft, and the fifth over is the margin for them: the probe counts at the driver only until
 * `publish` returns, so whether the send falls inside the count is a race, and no weight is measured for it.
 *
 * A draft that is tried again after a clash (up to four passes) is charged again: asking costs the same the second time. The first draft of a call is always tried, so a call is never
 * empty, and a call goes over the budget by at most that one draft (the probe holds the statements counted at the driver to the budget).
 */
export const PUBLISH_STATEMENT_BUDGET = 1_000;

export const PUBLISH_STATEMENTS: Readonly<Record<ChangeKind, number>> = {
  OCCASION_CANCEL: 45,
  OCCASION_ROOM: 80,
  OCCASION_MOVE: 110,
  TEMPLATE_MOVE: 90,
  TEMPLATE_SPLIT: 115,
};

/**
 * The two limits as the engine reads them, in one object so that a spec can lower them for the length of a test. No draft is begun after the call has been going `callMs`: a slow
 * database turns 1 000 statements into minutes (measured: 144 s for 60 lessons at 60 ms more to every statement in the notices of a decision), and what waits at the other end is a
 * person. A draft that has begun is finished.
 */
export const PUBLISH_LIMITS = { statements: PUBLISH_STATEMENT_BUDGET, callMs: 40_000 };

/** Whether an error means the server could not go on rather than that this draft went wrong: the time ran out (TIME), or there was no connection to give (BUSY). */
export function stoppedByOf(error: unknown): 'TIME' | 'BUSY' | null {
  if (isPoolBusy(error)) return 'BUSY';
  const out = outOfTime(error);
  if (out === 'never started') return 'BUSY';
  return out === 'ran out' ? 'TIME' : null;
}

/** The kind of an error and nothing of what it says (a message can carry a name or a row), for the log. */
export function errorTagOf(error: unknown): string {
  const e = error as { code?: unknown; name?: unknown; meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } } } | null | undefined;
  const raw = e?.meta?.driverAdapterError?.cause?.originalCode;
  if (typeof raw === 'string') return raw;
  if (typeof e?.code === 'string') return e.code;
  return typeof e?.name === 'string' ? e.name : 'unknown';
}
