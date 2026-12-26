/*
 * The problem codes of Lägg ett första schema, and the sentence a run's row keeps for how it ended. A run's row holds a code and ids, NEVER a sentence somebody else wrote:
 * a refusal of the judge or of the gateway names teachers and classes, and the database's own error text quotes rows (the coordinator's condition 1).
 */

export const FIRST_SCHEDULE_ALREADY_RUNNING = 'FIRST_SCHEDULE_ALREADY_RUNNING';
export const FIRST_SCHEDULE_GENERATE_RUNNING = 'FIRST_SCHEDULE_GENERATE_RUNNING';
export const FIRST_SCHEDULE_NOTHING_TO_LAY = 'FIRST_SCHEDULE_NOTHING_TO_LAY';
export const FIRST_SCHEDULE_NOT_FOUND = 'FIRST_SCHEDULE_NOT_FOUND';
export const FIRST_SCHEDULE_NOT_CONTINUABLE = 'FIRST_SCHEDULE_NOT_CONTINUABLE';
export const FIRST_SCHEDULE_UNDONE = 'FIRST_SCHEDULE_UNDONE';
/** *Fortsätt* of a run whose version *Före första schemat* is gone: what it laid next would have no way back. */
export const FIRST_SCHEDULE_VERSION_GONE = 'FIRST_SCHEDULE_VERSION_GONE';
export const FIRST_SCHEDULE_NOT_ACTIVE = 'FIRST_SCHEDULE_NOT_ACTIVE';
export const FIRST_SCHEDULE_NOT_UNDOABLE = 'FIRST_SCHEDULE_NOT_UNDOABLE';
/** Generera is refused while a run of the year holds its lease. */
export const FIRST_SCHEDULE_RUNNING = 'FIRST_SCHEDULE_RUNNING';

/** The row's codes: how a run that did not finish ended. */
export const FIRST_SCHEDULE_ABANDONED = 'FIRST_SCHEDULE_ABANDONED';
export const FIRST_SCHEDULE_INTERRUPTED = 'FIRST_SCHEDULE_INTERRUPTED';
export const FIRST_SCHEDULE_FAILED = 'FIRST_SCHEDULE_FAILED';
/** Every write of pass after pass found the board changed: the run has not learnt what can be laid, and says so (it can be continued). */
export const FIRST_SCHEDULE_BOARD_BUSY = 'FIRST_SCHEDULE_BOARD_BUSY';

/** The sentences the row keeps, one for each way it can end badly. No value goes into them. */
export const FIRST_SCHEDULE_ERRORS: Readonly<Record<string, string>> = {
  [FIRST_SCHEDULE_ABANDONED]: 'The run stopped before it finished: the service that ran it was restarted or lost.',
  [FIRST_SCHEDULE_INTERRUPTED]: 'The service restarted while the run was going. What was laid stands; continue the run to lay the rest.',
  [FIRST_SCHEDULE_FAILED]: 'The run ended on an error. What was laid stands.',
  [FIRST_SCHEDULE_BOARD_BUSY]: 'The board was changed over and over while the run went, so it could not write. What was laid stands; continue the run when the board is left alone.',
};

/** What a row keeps of a failure: a code that is a name, else the general one, and the sentence that goes with it. Never the failure's own words. */
export function rowFailureOf(code: string | null): { errorCode: string; error: string } {
  const errorCode = code !== null && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : FIRST_SCHEDULE_FAILED;
  return { errorCode, error: FIRST_SCHEDULE_ERRORS[errorCode] ?? FIRST_SCHEDULE_ERRORS[FIRST_SCHEDULE_FAILED]! };
}
