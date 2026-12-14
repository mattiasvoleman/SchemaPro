import { HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { outOfTime } from '../common/bulk';
import { isWriteConflict } from '../common/utils/prisma-errors';
import { DATABASE_BUSY, DATABASE_BUSY_RUN_DETAIL, TRANSACTION_TIMED_OUT, TRANSACTION_TIMED_OUT_DETAIL, isConnectionLost, isPoolBusy } from '../database/pool-wait';
import { DIRECT_REACH_UNANSWERED } from '../publication/direct-reach';
import { isLockTimeout } from '../publication/publish-mode';
import { lessonExclusionOf } from '../calendar/lesson-exclusion';

/**
 * HOW A GENERERA RUN THAT FAILED IS SAID: ALWAYS BY A CODE (E9, omgång 15, beslutet ~06:55).
 *
 * A run ends FAILED with the code of what refused it where the failure was a refusal the gateway had thought of (a HttpException with a `code`), and with none for every other:
 * the engine's 503 with a sentence and no code, a database error, a TypeError. A run with no code is said by its English message or by nothing on the page, and a run that ended so
 * cannot be told from one whose answer was lost after the engine had given it. Here each way a run can end without a code is named, and the last resort is a code
 * too (GENERATE_FAILED_UNEXPECTED), so that no run leaves this module without one. The database holds the net under it: a row that becomes FAILED with no code is given
 * RUN_FAILED_UNCLASSIFIED (OptimizationJobs_failed_has_a_code, 20270326090000), which this module never produces.
 *
 * What the filter would have answered a request is what a run stores (a pool with no connection, a transaction out of its time): the same code, said once.
 */

/** The engine answered 503 without a code (callAiEngine: it was unreachable or unavailable). */
export const ENGINE_UNAVAILABLE_CODE = 'ENGINE_UNAVAILABLE';
/** A refusal without a code: a 4xx the run met and nothing names. */
export const GENERATE_REFUSED = 'GENERATE_REFUSED';
/** A 5xx without a code that is not the engine's. */
export const GENERATE_SERVICE_ERROR = 'GENERATE_SERVICE_ERROR';
/** The connection to the database was lost in the middle of one of the run's transactions. */
export const DATABASE_CONNECTION_LOST = 'DATABASE_CONNECTION_LOST';
/** A write the database aborted for another that ran at once (a deadlock, a serialization failure). */
export const GENERATE_WRITE_CONFLICT = 'GENERATE_WRITE_CONFLICT';
/** A wait for a row or a table lock that ended at the limit (lock_timeout). */
export const GENERATE_LOCK_TIMEOUT = 'GENERATE_LOCK_TIMEOUT';
/** Any other error of the database the run met. */
export const GENERATE_DATABASE_ERROR = 'GENERATE_DATABASE_ERROR';
/** Everything else: a bug, an error nobody foresaw. */
export const GENERATE_FAILED_UNEXPECTED = 'GENERATE_FAILED_UNEXPECTED';
/** The run ended after the engine had answered and before the week was written: the answer is kept, and can be written (ENGINE_ANSWER_KEPT). */
export const ENGINE_ANSWER_KEPT = 'ENGINE_ANSWER_KEPT';

/**
 * A run whose engine had answered and whose week was written (triggerScheduling returned) and then failed: the failure is that of the write of the run's own end, and every
 * sentence of the failure's code that says nothing was written would be false of it (g736 F2, g736b F1). It is stored as this code, which the page has a sentence of its own for.
 */
export const GENERATE_END_NOT_RECORDED = 'GENERATE_END_NOT_RECORDED';
export const RUN_END_NOT_RECORDED_DETAIL = 'The run had finished, but the server could not record its end. What it wrote, if it wrote anything, is in the timetable: look at it before you try again.';

/** `failure` as it is stored when the engine had answered before it: the end that was not recorded, with what failed kept beside it as `cause`. */
export function failureAfterTheAnswer(failure: RunFailure): RunFailure {
  return { message: RUN_END_NOT_RECORDED_DETAIL, code: GENERATE_END_NOT_RECORDED, params: { cause: failure.code }, subjectIds: [] };
}

export interface RunFailure {
  message: string;
  code: string;
  params: Record<string, string | number> | null;
  /** Whose post a days refusal is about (work-days.ts); empty for every other. */
  subjectIds: readonly string[];
}

const asParams = (value: unknown): Record<string, string | number> | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const out: Record<string, string | number> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'string' || typeof entry === 'number') out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : null;
};

/**
 * What a run that ends on the Direkt question stores. The refusal's own sentence is for somebody at the screen ("answer, and the change is made"), which is not true of a run that has
 * ended: nothing of it is made later (g742, finding 7). The page says it by its code; this is for who reads the run over the API.
 */
const RUN_UNANSWERED_MESSAGE =
  'Körningen skulle ta bort publicerade lektioner i läget Direkt, och skolan har inte svarat på frågan om det, så ingenting skrevs. Svara på frågan eller byt till utkast och kör igen.';

/** The sentence and the code a run that failed with `error` is stored with. Never without a code. */
export function runFailureOf(error: unknown, subjectIdsOf: (error: HttpException) => readonly string[] = () => []): RunFailure {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const subjectIds = subjectIdsOf(error);
    const status = error.getStatus();
    const shape = typeof body === 'object' && body !== null ? (body as { message?: unknown; code?: unknown; params?: unknown }) : null;
    const message = shape ? (typeof shape.message === 'string' ? shape.message : error.message) : typeof body === 'string' ? body : error.message;
    if (shape && typeof shape.code === 'string' && shape.code !== '') {
      return { message: shape.code === DIRECT_REACH_UNANSWERED ? RUN_UNANSWERED_MESSAGE : message, code: shape.code, params: asParams(shape.params), subjectIds };
    }
    // A refusal with a sentence and no code: by what the status says it was.
    if (status === HttpStatus.SERVICE_UNAVAILABLE || status === HttpStatus.BAD_GATEWAY || status === HttpStatus.GATEWAY_TIMEOUT) {
      return { message, code: ENGINE_UNAVAILABLE_CODE, params: shape ? asParams(shape.params) : null, subjectIds };
    }
    return { message, code: status >= 500 ? GENERATE_SERVICE_ERROR : GENERATE_REFUSED, params: shape ? asParams(shape.params) : null, subjectIds };
  }
  // The pool had no connection for one of the run's own transactions, twice for the write after the engine (the retry in triggerScheduling): a busy server, which the
  // exception filter answers as 503 DATABASE_BUSY. A run has no response to answer in; it stores what the filter would have said.
  if (isPoolBusy(error)) return { message: DATABASE_BUSY_RUN_DETAIL, code: DATABASE_BUSY, params: null, subjectIds: [] };
  if (isWriteConflict(error)) {
    return { message: 'The database ended the write for another one that ran at the same time. Nothing was written.', code: GENERATE_WRITE_CONFLICT, params: null, subjectIds: [] };
  }
  // The week the engine laid stood against a lesson somebody saved while it solved: the database refused the double booking (ML409, 20270331090000), and nothing was
  // written. It is a write that lost a race, said as one: running Generera again holds the lesson that was saved meanwhile, as it holds every lesson of the school's own.
  if (lessonExclusionOf(error) !== null) {
    return { message: 'The week the engine laid stands against a lesson that was saved while it was solved. The database refused it. Nothing was written.', code: GENERATE_WRITE_CONFLICT, params: null, subjectIds: [] };
  }
  if (isLockTimeout(error)) {
    return { message: 'The write waited for a row somebody else held, and gave up. Nothing was written.', code: GENERATE_LOCK_TIMEOUT, params: null, subjectIds: [] };
  }
  if (outOfTime(error) !== null) {
    return { message: TRANSACTION_TIMED_OUT_DETAIL, code: TRANSACTION_TIMED_OUT, params: null, subjectIds: [] };
  }
  if (isConnectionLost(error)) {
    return { message: 'The connection to the database was lost. A write whose answer was lost may have gone through: see the grundschema before running again.', code: DATABASE_CONNECTION_LOST, params: null, subjectIds: [] };
  }
  if (
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientValidationError ||
    error instanceof Prisma.PrismaClientInitializationError ||
    error instanceof Prisma.PrismaClientRustPanicError
  ) {
    return { message: 'The database refused one of the run\'s statements.', code: GENERATE_DATABASE_ERROR, params: null, subjectIds: [] };
  }
  return {
    message: error instanceof Error && error.message !== '' ? error.message : 'The optimization run failed.',
    code: GENERATE_FAILED_UNEXPECTED,
    params: null,
    subjectIds: [],
  };
}
