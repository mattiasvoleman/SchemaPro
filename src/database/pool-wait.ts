import { Prisma } from '@prisma/client';
import { isWriteConflict } from '../common/utils/prisma-errors';

/** The `code` of the 503 a request gets when no connection came free in time. */
export const DATABASE_BUSY = 'DATABASE_BUSY';

/** What that refusal says in English, for the 503's `detail` and for a run's stored `error` (a Generera job has no response to send it in). */
export const DATABASE_BUSY_DETAIL = 'The server is busy right now, and nothing was done. Try again in a moment.';

/**
 * The `code` of the answer to a transaction that started and then ran out of its time (Prisma's expiry, P2028; the database's
 * `statement_timeout`, 57014; or the ended-transaction guard's refusal of the next statement): a 500 like the one it was, with a
 * code and a sentence instead of "an unexpected database error". The status stays 500 on purpose: a client that retries on 503 or
 * 504 could do again what was already saved, and the web's and the mobile's retries are unchanged by it.
 */
export const TRANSACTION_TIMED_OUT = 'TRANSACTION_TIMED_OUT';

/**
 * What it says in English. It does NOT say that nothing was saved: that is true of a route with one transaction and not of one that
 * writes in several (the notices after a decision, a publication that writes and then synchronises); the one route that knows it
 * is one transaction says so itself (common/bulk.ts, 409 BULK_TIMED_OUT).
 */
export const TRANSACTION_TIMED_OUT_DETAIL = 'It took longer than the server allows. Check what was saved before you try again.';

/**
 * The same 500 for a request that only reads (GET, HEAD): there is nothing it could have saved, so the sentence does not send the reader to look
 * for what was saved (a list that did not load is not a thing to check), and a second try, or less at a time, is what helps.
 */
export const READ_TIMED_OUT = 'READ_TIMED_OUT';
export const READ_TIMED_OUT_DETAIL = 'It took longer than the server allows. Try again in a moment, or ask for less at a time.';

/**
 * Prisma's message for a transaction that found no connection within its
 * maxWait (TransactionManagerError, P2028). Every other P2028 is a transaction
 * that started and then expired or was closed by its timeout.
 */
export const NEVER_STARTED = 'Unable to start a transaction in the given time';

/**
 * pg-pool's own message when its wait for a connection ends first
 * (`connectionTimeoutMillis`, pool-config.ts: the URL's `pool_timeout`, 10 s
 * unless set). It is a plain Error, not a Prisma one, which is why the
 * exception filter used to answer it as the unexpected error it is not.
 */
const PG_CONNECT_TIMEOUT = 'timeout exceeded when trying to connect';

/**
 * Whether `error` is the pool saying it has no connection for the caller: the
 * transaction never started, so nothing ran and nothing was written, and a
 * second try in a moment is as safe as the first.
 *
 * That is a busy server and not a bug, and it is answered as one: a 503
 * DATABASE_BUSY, not a 500 (http-exception.filter.ts). Either wait can end
 * first, Prisma's (PrismaService's CONNECTION_WAIT_MS) or pg's own, and the
 * two read alike here.
 */
export function isPoolBusy(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === 'P2028' && error.message.includes(NEVER_STARTED);
  }
  return error instanceof Error && error.message === PG_CONNECT_TIMEOUT;
}

/**
 * The seconds a 503 DATABASE_BUSY asks the caller to wait before it asks again (`Retry-After`). The refusal
 * came after ten seconds of waiting for a connection, and what holds the pool is mostly a long transaction,
 * a Generera's or a Kontrollera veckan's fetch of a school's week (a few seconds to tens of them): a caller that
 * comes straight back meets the same full pool.
 */
export const DATABASE_BUSY_RETRY_AFTER_SECONDS = 5;

/**
 * Runs `attempt`, and runs it once more when the pool had no connection for it (isPoolBusy): the transaction
 * never started, so nothing ran and the second try is as safe as the first. Any other failure, and a second
 * refusal, is the caller's as it is.
 *
 * For a call whose whole effect is one transaction, and whose loss is dear: Generera's write after the engine
 * (the review of #419, L-2), where "try again in a moment" would send the school back to the engine for minutes.
 * Not for a call that does anything outside its transaction before it can be refused.
 */
export async function retryOnceIfPoolBusy<T>(attempt: () => Promise<T>, onRetry?: (error: unknown) => void): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!isPoolBusy(error)) throw error;
    onRetry?.(error);
    return attempt();
  }
}

/**
 * `retryOnceIfPoolBusy`, and also after the database aborted the attempt for a concurrent writer (a deadlock, 40P01, or a serialization failure, 40001: `isWriteConflict`)
 * (E9, g571). For a transaction whose input is the answer of something that took minutes (Generera's write after the engine): the attempt is all or nothing, so a second one
 * starts from what the database holds and re-checks it, and the answer is not lost to a collision of milliseconds with another writer of the same lesson rows. Once, and
 * the second failure is the caller's.
 */
export async function retryOnceIfBusyOrConflict<T>(attempt: () => Promise<T>, onRetry?: (error: unknown) => void): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!isPoolBusy(error) && !isWriteConflict(error)) throw error;
    onRetry?.(error);
    return attempt();
  }
}
