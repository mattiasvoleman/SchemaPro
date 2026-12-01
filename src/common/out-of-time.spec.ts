import { Prisma } from '@prisma/client';
import { REFUSED_STATEMENT_MESSAGE } from '../database/ended-transaction-guard';
import { NEVER_STARTED } from '../database/pool-wait';
import { outOfTime } from './bulk';

describe('outOfTime: how a call ran out of its time', () => {
  it("says 'ran out' for Prisma's expired transaction and for a statement cancelled by statement_timeout, and 'never started' for a transaction that never got a connection", () => {
    expect(outOfTime(new Prisma.PrismaClientKnownRequestError('Transaction API error: A query cannot be executed on an expired transaction.', { code: 'P2028', clientVersion: 'test' }))).toBe('ran out');
    expect(outOfTime(new Prisma.PrismaClientKnownRequestError(`Transaction API error: ${NEVER_STARTED}`, { code: 'P2028', clientVersion: 'test' }))).toBe('never started');
    expect(outOfTime(new Prisma.PrismaClientKnownRequestError('cancelled', { code: 'P2010', clientVersion: 'test', meta: { driverAdapterError: { cause: { originalCode: '57014' } } } }))).toBe('ran out');
  });

  it("says 'ran out' for the statement the end-of-transaction guard refused: a nested write was still sending statements when its transaction's time ended it, and that is what reaches the caller when it beats P2028", () => {
    // What the caller is handed (measured, 60 classes at 20 ms, a Ta in of 103 writes): an Error with the guard's sentence, carrying the client's version, which is no PrismaClientKnownRequestError.
    const refused = Object.assign(new Error(REFUSED_STATEMENT_MESSAGE), { clientVersion: '7.10.0' });
    expect(outOfTime(refused)).toBe('ran out');
  });

  it("says nothing for a P2028 of a transaction that is closed for a reason other than its time: a query sent after it committed or was rolled back, a time never given (a bug in the caller, not the clock)", () => {
    const p2028 = (message: string) => new Prisma.PrismaClientKnownRequestError(`Transaction API error: ${message}`, { code: 'P2028', clientVersion: 'test' });
    expect(outOfTime(p2028('Transaction already closed: A query cannot be executed on a committed transaction.'))).toBeNull();
    expect(outOfTime(p2028('Transaction already closed: A query cannot be executed on a transaction that was rolled back.'))).toBeNull();
    expect(outOfTime(p2028('timeout is required'))).toBeNull();
    expect(outOfTime(p2028('Internal Consistency Error: Active transaction found in closed transactions list.'))).toBeNull();
    // The clock, in each of the two places Prisma says it: a query and the commit on an expired transaction.
    expect(outOfTime(p2028('A query cannot be executed on an expired transaction. The timeout for this transaction was 15000 ms, however 15012 ms passed since the start of the transaction.'))).toBe('ran out');
    expect(outOfTime(p2028('A commit cannot be executed on an expired transaction. The timeout for this transaction was 15000 ms, however 15012 ms passed since the start of the transaction.'))).toBe('ran out');
    // And a transaction Prisma no longer has a record of is left as a timeout: under load the list of closed ones is a hundred long, and a statement sent late by a transaction that expired finds it gone.
    expect(outOfTime(p2028("Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore, or was obtained before disconnecting."))).toBe('ran out');
  });

  it("says 'ran out' for a statement cancelled by statement_timeout, with or without the database's sentence, and nothing for one cancelled by an administrator (57014 too)", () => {
    const cancelled = (originalMessage?: string) =>
      new Prisma.PrismaClientKnownRequestError('Raw query failed.', {
        code: 'P2010',
        clientVersion: 'test',
        meta: { driverAdapterError: { cause: { originalCode: '57014', ...(originalMessage === undefined ? {} : { originalMessage }) } } },
      });
    expect(outOfTime(cancelled('canceling statement due to statement timeout'))).toBe('ran out');
    expect(outOfTime(cancelled())).toBe('ran out');
    expect(outOfTime(cancelled('canceling statement due to user request'))).toBeNull();
  });

  it('says nothing for an error that is no timeout', () => {
    expect(outOfTime(new Error('connect ECONNREFUSED'))).toBeNull();
    expect(outOfTime(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }))).toBeNull();
    expect(outOfTime('Statement refused')).toBeNull();
  });
});
