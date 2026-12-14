import { Prisma } from '@prisma/client';
import { driverAdapterCode, isWriteConflict } from '../common/utils/prisma-errors';

/** The `code` of the 503 a request gets when no connection came free in time. */
export const DATABASE_BUSY = 'DATABASE_BUSY';

/** What that refusal says in English, for the 503's `detail` and for a run's stored `error` (a Generera job has no response to send it in). */
export const DATABASE_BUSY_DETAIL = 'The server is busy right now, and nothing was done. Try again in a moment.';

/**
 * What a RUN stores for the same refusal (a Generera job's or a schemaförslag run's own transaction found no connection, or lost it): the run took minutes in the engine, so "nothing was
 * done" is not true of it (g705 anmärkning, g623 F6); what is true is that the timetable is unchanged, since no write of the run's got through. The page words it by the code.
 */
export const DATABASE_BUSY_RUN_DETAIL = 'The server was too busy to finish the run, so it ended without a result. The timetable is unchanged. Try again in a moment.';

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
 * pg's own words when the connection under a running client goes: while a statement or a COMMIT waits for its answer, and for
 * the next statement after that. Plain Errors, not Prisma ones.
 */
const PG_CONNECTION_LOST: ReadonlySet<string> = new Set(['Connection terminated unexpectedly', 'Client has encountered a connection error and is not queryable']);

/** The database ending the session itself (57P01, 57P02) or a connection exception (class 08). Not 57P05 or 25P03, which are timeouts. */
const SQLSTATE_CONNECTION_LOST = /^(?:57P0[12]|08[0-9A-Z]{3})$/;

/**
 * Whether `error` says the connection was lost under a transaction that had started. What the transaction wrote is NOT known
 * to be undone: a COMMIT that reached the database and whose answer was lost reads the same as one that never arrived.
 * Measured through Prisma 7 and adapter-pg by ending the backend and by cutting the socket, before and during a statement and
 * at COMMIT: pg's two messages above, or Prisma's error carrying the SQLSTATE (P2010 for raw statements, P2039 for the rest), or, for a COMMIT the database answered with its
 * ending of the session, the adapter's own DriverAdapterError with the SQLSTATE under `cause` (measured U15: 57P01 while the COMMIT waited; which of the two a lost COMMIT reads
 * as is a matter of whether Node had read the server's words before the COMMIT was written).
 * A database that cannot be reached at all (ECONNREFUSED) is not this: nothing was lost, and a second try meets the same.
 */
export function isConnectionLost(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P1017') return true;
    const cause = (error.meta as { driverAdapterError?: { cause?: { kind?: unknown; originalCode?: unknown } } } | undefined)?.driverAdapterError?.cause;
    return cause?.kind === 'ConnectionClosed' || (typeof cause?.originalCode === 'string' && SQLSTATE_CONNECTION_LOST.test(cause.originalCode));
  }
  const atCommit = driverAdapterCode(error);
  if (atCommit !== undefined) return SQLSTATE_CONNECTION_LOST.test(atCommit);
  if (adapterSaysClosed(error)) return true;
  return error instanceof Error && PG_CONNECTION_LOST.has(error.message);
}

/** The adapter's own error for a socket that went (ECONNRESET): no SQLSTATE to read. */
function adapterSaysClosed(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'DriverAdapterError' &&
    (error as { cause?: { kind?: unknown } }).cause?.kind === 'ConnectionClosed'
  );
}

/**
 * Runs `attempt`, and runs it once more when the connection was lost under it (isConnectionLost). Only for a transaction that
 * may be run twice: the first may have committed, so what it writes must be the same the second time and it must create
 * nothing. The second failure is the caller's.
 */
export async function retryOnceIfConnectionLost<T>(attempt: () => Promise<T>, onRetry?: (error: unknown) => void): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!isConnectionLost(error)) throw error;
    onRetry?.(error);
    return attempt();
  }
}

/**
 * `retryOnceIfConnectionLost`, and also after the database aborted the attempt for a concurrent writer (a deadlock, 40P01, or a serialization failure, 40001:
 * `isWriteConflict`) (g612 L-4). An aborted attempt wrote nothing, so the second is at least as safe as after a lost connection, and the same rule holds for the
 * transaction: it creates nothing, and what it writes it writes the same the second time. Once; the second failure is the caller's.
 */
export async function retryOnceIfConnectionLostOrConflict<T>(attempt: () => Promise<T>, onRetry?: (error: unknown) => void): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!isConnectionLost(error) && !isWriteConflict(error)) throw error;
    onRetry?.(error);
    return attempt();
  }
}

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

/**
 * `retryOnceIfBusyOrConflict`, and also after a lost connection (isConnectionLost) (g622). For a transaction that is the same when it is made twice: the first
 * try may have committed, and the second finds that and leaves (a write guarded by a status the first one moved: a run's end, which only a RUNNING run takes).
 * NOT for one that creates a row: it would create it again. Once; the second failure is the caller's.
 */
export async function retryOnceIfBusyOrConflictOrConnectionLost<T>(attempt: () => Promise<T>, onRetry?: (error: unknown) => void): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!isPoolBusy(error) && !isWriteConflict(error) && !isConnectionLost(error)) throw error;
    onRetry?.(error);
    return attempt();
  }
}
