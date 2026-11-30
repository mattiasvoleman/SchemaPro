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

  it('says nothing for an error that is no timeout', () => {
    expect(outOfTime(new Error('connect ECONNREFUSED'))).toBeNull();
    expect(outOfTime(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }))).toBeNull();
    expect(outOfTime('Statement refused')).toBeNull();
  });
});
