import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import {
  DATABASE_BUSY_DETAIL,
  DATABASE_BUSY_RETRY_AFTER_SECONDS,
  DATABASE_BUSY_RUN_DETAIL,
  isConnectionLost,
  isPoolBusy,
  NEVER_STARTED,
  retryOnceIfBusyOrConflict,
  retryOnceIfBusyOrConflictOrConnectionLost,
  retryOnceIfConnectionLost,
  retryOnceIfConnectionLostOrConflict,
  retryOnceIfPoolBusy,
  TRANSACTION_TIMED_OUT,
} from './pool-wait';

const prismaError = (code: string, message: string): Prisma.PrismaClientKnownRequestError =>
  new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: Prisma.prismaVersion.client });

describe('isPoolBusy', () => {
  it('is true for Prisma\'s refusal of a transaction that found no connection in its maxWait', () => {
    expect(isPoolBusy(prismaError('P2028', `Transaction API error: ${NEVER_STARTED}.`))).toBe(true);
  });

  it('is true for pg\'s own wait for a connection, a plain Error', () => {
    expect(isPoolBusy(new Error('timeout exceeded when trying to connect'))).toBe(true);
  });

  it('is false for a transaction that started and then expired, for every other code, and for anything else', () => {
    expect(isPoolBusy(prismaError('P2028', 'Transaction API error: Transaction already closed.'))).toBe(false);
    expect(isPoolBusy(prismaError('P2002', NEVER_STARTED))).toBe(false);
    expect(isPoolBusy(new Error('connection terminated unexpectedly'))).toBe(false);
    expect(isPoolBusy(new Error(`wrapped: timeout exceeded when trying to connect`))).toBe(false);
    expect(isPoolBusy(null)).toBe(false);
    expect(isPoolBusy('timeout exceeded when trying to connect')).toBe(false);
  });
});

describe('retryOnceIfPoolBusy', () => {
  const busy = () => prismaError('P2028', `Transaction API error: ${NEVER_STARTED}.`);

  it('runs a call that goes through once, and says nothing', async () => {
    const attempt = jest.fn().mockResolvedValue('written');
    const onRetry = jest.fn();

    await expect(retryOnceIfPoolBusy(attempt, onRetry)).resolves.toBe('written');

    expect(attempt).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('runs a call the pool had no connection for a second time, tells the caller, and returns what the second gives', async () => {
    const refusal = busy();
    const attempt = jest.fn().mockRejectedValueOnce(refusal).mockResolvedValueOnce('written');
    const onRetry = jest.fn();

    await expect(retryOnceIfPoolBusy(attempt, onRetry)).resolves.toBe('written');

    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith(refusal);
  });

  it('retries pg\'s own wait too, and needs no listener', async () => {
    const attempt = jest.fn().mockRejectedValueOnce(new Error('timeout exceeded when trying to connect')).mockResolvedValueOnce(1);

    await expect(retryOnceIfPoolBusy(attempt)).resolves.toBe(1);
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('is two tries and no more: a second refusal is the caller\'s', async () => {
    const second = busy();
    const attempt = jest.fn().mockRejectedValueOnce(busy()).mockRejectedValueOnce(second).mockResolvedValue('never');

    await expect(retryOnceIfPoolBusy(attempt)).rejects.toBe(second);

    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('does not run a call again for a failure that is not the pool\'s, whose transaction may have started', async () => {
    const failure = prismaError('P2034', 'Transaction failed due to a write conflict or a deadlock.');
    const attempt = jest.fn().mockRejectedValue(failure);
    const onRetry = jest.fn();

    await expect(retryOnceIfPoolBusy(attempt, onRetry)).rejects.toBe(failure);

    expect(attempt).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });
});

describe('DATABASE_BUSY_RETRY_AFTER_SECONDS', () => {
  it('is a whole, positive number of seconds: a Retry-After carries no fraction', () => {
    expect(Number.isInteger(DATABASE_BUSY_RETRY_AFTER_SECONDS)).toBe(true);
    expect(DATABASE_BUSY_RETRY_AFTER_SECONDS).toBeGreaterThan(0);
  });
});

describe('retryOnceIfBusyOrConflict (E9, g571)', () => {
  const deadlock = () => prismaError('P2034', 'Transaction failed due to a write conflict or a deadlock. Please retry your transaction');

  it('runs the attempt again once after a deadlock and answers what the second gives', async () => {
    const attempt = jest.fn().mockRejectedValueOnce(deadlock()).mockResolvedValueOnce('written');
    const onRetry = jest.fn();
    await expect(retryOnceIfBusyOrConflict(attempt, onRetry)).resolves.toBe('written');
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('still retries a transaction that never found a connection', async () => {
    const attempt = jest.fn().mockRejectedValueOnce(prismaError('P2028', `Transaction API error: ${NEVER_STARTED}.`)).mockResolvedValueOnce('written');
    await expect(retryOnceIfBusyOrConflict(attempt)).resolves.toBe('written');
  });

  it('stops after the second failure, and never retries anything else (a timeout of the transaction, a refusal)', async () => {
    const twice = jest.fn().mockRejectedValue(deadlock());
    await expect(retryOnceIfBusyOrConflict(twice)).rejects.toMatchObject({ code: 'P2034' });
    expect(twice).toHaveBeenCalledTimes(2);
    const expired = jest.fn().mockRejectedValue(prismaError('P2028', 'Transaction API error: Transaction already closed.'));
    await expect(retryOnceIfBusyOrConflict(expired)).rejects.toMatchObject({ code: 'P2028' });
    expect(expired).toHaveBeenCalledTimes(1);
    const refused = jest.fn().mockRejectedValue(new Error('refused'));
    await expect(retryOnceIfBusyOrConflict(refused)).rejects.toThrow('refused');
    expect(refused).toHaveBeenCalledTimes(1);
  });
});

/** Prisma's error for a statement the database refused through the driver adapter: raw statements say P2010, the rest P2039 (measured). */
const refused = (sqlstate: string, code = 'P2010') =>
  new Prisma.PrismaClientKnownRequestError('Raw query failed', {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta: { driverAdapterError: { cause: { kind: 'postgres', originalCode: sqlstate } } },
  });

/** How Prisma 7.10 rejects a COMMIT the database refused: the adapter's own error, with no code and no meta, and the driver's fields under `cause` (measured, g621). */
const atCommit = (originalCode: string): Error =>
  Object.assign(new Error('TransactionWriteConflict'), { name: 'DriverAdapterError', cause: { originalCode, originalMessage: 'deadlock detected', kind: 'TransactionWriteConflict' } });

/** The adapter's error for a COMMIT the database answered with its ending of the session (measured U15), and for a socket that went. */
const endedAtCommit = (originalCode = '57P01'): Error =>
  Object.assign(new Error('terminating connection due to administrator command'), {
    name: 'DriverAdapterError',
    cause: { originalCode, originalMessage: 'terminating connection due to administrator command', kind: 'postgres', severity: 'FATAL' },
  });
const closedAtCommit = (): Error => Object.assign(new Error('Server has closed the connection.'), { name: 'DriverAdapterError', cause: { kind: 'ConnectionClosed' } });

describe('isConnectionLost', () => {
  it('is true for the adapter\'s own error of a COMMIT the database ended, or whose socket went, and false for one it refused for another reason', () => {
    expect(isConnectionLost(endedAtCommit())).toBe(true);
    expect(isConnectionLost(endedAtCommit('57P02'))).toBe(true);
    expect(isConnectionLost(endedAtCommit('08006'))).toBe(true);
    expect(isConnectionLost(closedAtCommit())).toBe(true);
    expect(isConnectionLost(atCommit('40P01'))).toBe(false);
    expect(isConnectionLost(atCommit('23505'))).toBe(false);
    // A timeout that ends a session is not a lost connection (57P05 idle session, 25P03 idle in transaction).
    expect(isConnectionLost(endedAtCommit('57P05'))).toBe(false);
    // The adapter's own errors for a socket that timed out and a database that cannot be reached carry no SQLSTATE and are not a lost connection: the first may have committed or not and is
    // left to the caller, the second means nothing ran. And only the adapter's own error is read for `ConnectionClosed` under `cause`: any other Error that carries it is not.
    expect(isConnectionLost(Object.assign(new Error('Socket timeout'), { name: 'DriverAdapterError', cause: { kind: 'SocketTimeout' } }))).toBe(false);
    expect(isConnectionLost(Object.assign(new Error('Cannot reach'), { name: 'DriverAdapterError', cause: { kind: 'DatabaseNotReachable' } }))).toBe(false);
    expect(isConnectionLost(Object.assign(new Error('Server has closed the connection.'), { cause: { kind: 'ConnectionClosed' } }))).toBe(false);
  });

  it('is true for pg\'s two words for a connection that went, and for Prisma\'s error carrying the database ending the session or a connection exception', () => {
    expect(isConnectionLost(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isConnectionLost(new Error('Client has encountered a connection error and is not queryable'))).toBe(true);
    expect(isConnectionLost(refused('57P01'))).toBe(true);
    expect(isConnectionLost(refused('57P01', 'P2039'))).toBe(true);
    expect(isConnectionLost(refused('57P02'))).toBe(true);
    expect(isConnectionLost(refused('08006'))).toBe(true);
    // The whole class 08 counts, the letters of 08P01 and the unknown outcome of a COMMIT (08007) included.
    expect(isConnectionLost(refused('08P01'))).toBe(true);
    expect(isConnectionLost(refused('08007'))).toBe(true);
    expect(isConnectionLost(prismaError('P1017', 'Server has closed the connection.'))).toBe(true);
    expect(
      isConnectionLost(new Prisma.PrismaClientKnownRequestError('x', { code: 'P2010', clientVersion: 'x', meta: { driverAdapterError: { cause: { kind: 'ConnectionClosed' } } } })),
    ).toBe(true);
  });

  it('is false for a timeout, a conflict, a refusal, a database that cannot be reached, and anything else', () => {
    // 57P05 and 25P03 end a session for idling, 57014 is a statement out of time, 40P01 a deadlock.
    for (const sqlstate of ['57P05', '25P03', '57014', '40P01', '23505', '57P03']) expect(isConnectionLost(refused(sqlstate))).toBe(false);
    expect(isConnectionLost(prismaError('P2028', 'Transaction API error: Transaction already closed.'))).toBe(false);
    expect(isConnectionLost(prismaError('P2034', 'Transaction failed due to a write conflict'))).toBe(false);
    expect(isConnectionLost(new Error('Connection terminated'))).toBe(false);
    expect(isConnectionLost(new Error('timeout exceeded when trying to connect'))).toBe(false);
    expect(isConnectionLost(Object.assign(new Error(''), { code: 'ECONNREFUSED' }))).toBe(false);
    expect(isConnectionLost(null)).toBe(false);
    expect(isConnectionLost('Connection terminated unexpectedly')).toBe(false);
  });
});

describe('retryOnceIfConnectionLost', () => {
  it('runs the attempt once more after a lost connection, says so, and answers with the second', async () => {
    const lost = new Error('Connection terminated unexpectedly');
    const attempt = jest.fn().mockRejectedValueOnce(lost).mockResolvedValue('written');
    const onRetry = jest.fn();
    await expect(retryOnceIfConnectionLost(attempt, onRetry)).resolves.toBe('written');
    expect(attempt).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledWith(lost);
  });

  it('stops after the second loss, and never retries anything else', async () => {
    const twice = jest.fn().mockRejectedValue(new Error('Connection terminated unexpectedly'));
    await expect(retryOnceIfConnectionLost(twice)).rejects.toThrow('Connection terminated unexpectedly');
    expect(twice).toHaveBeenCalledTimes(2);
    const expired = jest.fn().mockRejectedValue(prismaError('P2028', 'Transaction API error: Transaction already closed.'));
    await expect(retryOnceIfConnectionLost(expired)).rejects.toMatchObject({ code: 'P2028' });
    expect(expired).toHaveBeenCalledTimes(1);
  });
});

describe('retryOnceIfConnectionLostOrConflict (g612 L-4)', () => {
  const deadlock = () => prismaError('P2034', 'Transaction failed due to a write conflict or a deadlock. Please retry your transaction');

  it('runs the attempt once more after a lost connection or a write conflict, says so, and answers with the second', async () => {
    // Every shape a deadlock has been measured in under withRls: P2034 from a model call, the SQLSTATE under P2039 (a model call) and under P2010 (a raw statement, which
    // is how `present`'s own lock statement is refused), and the adapter's own error at COMMIT.
    for (const first of [new Error('Connection terminated unexpectedly'), deadlock(), refused('40P01', 'P2039'), refused('40001', 'P2039'), refused('40P01'), refused('40001'), atCommit('40P01'), atCommit('40001')]) {
      const attempt = jest.fn().mockRejectedValueOnce(first).mockResolvedValue('written');
      const onRetry = jest.fn();
      await expect(retryOnceIfConnectionLostOrConflict(attempt, onRetry)).resolves.toBe('written');
      expect(attempt).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenCalledWith(first);
    }
  });

  it('stops after the second failure, and never retries anything else (a transaction out of time, a pool with no connection, a refusal)', async () => {
    const twice = jest.fn().mockRejectedValue(deadlock());
    await expect(retryOnceIfConnectionLostOrConflict(twice)).rejects.toMatchObject({ code: 'P2034' });
    expect(twice).toHaveBeenCalledTimes(2);
    // A lock timeout (55P03) and a statement out of time (57014), as a statement and as a COMMIT: a second try waits for the same rows and meets the same wall.
    const others = [
      prismaError('P2028', 'Transaction API error: Transaction already closed.'),
      prismaError('P2028', `Transaction API error: ${NEVER_STARTED}.`),
      refused('23505'),
      refused('55P03'),
      refused('57014'),
      atCommit('55P03'),
      atCommit('23505'),
      new Error('refused'),
    ];
    for (const other of others) {
      const once = jest.fn().mockRejectedValue(other);
      await expect(retryOnceIfConnectionLostOrConflict(once)).rejects.toBe(other);
      expect(once).toHaveBeenCalledTimes(1);
    }
  });
});

describe('retryOnceIfBusyOrConflict (g622): the shapes a refusal has under withRls', () => {
  it('runs the attempt once more after each shape a deadlock or a serialization failure has been measured in, and after a pool with no connection', async () => {
    // P2034 from a model call, the SQLSTATE under P2039 (a model call) and under P2010 (a raw statement: the run row's lock), the adapter's own error at COMMIT,
    // and both of the pool's refusals (Prisma's P2028 and pg's own plain Error). Candidate runs write after the engine with this helper (g622).
    const deadlock = prismaError('P2034', 'Transaction failed due to a write conflict or a deadlock. Please retry your transaction');
    const neverStarted = prismaError('P2028', `Transaction API error: ${NEVER_STARTED}.`);
    for (const first of [deadlock, refused('40P01', 'P2039'), refused('40001', 'P2039'), refused('40P01'), refused('40001'), atCommit('40P01'), atCommit('40001'), neverStarted, new Error('timeout exceeded when trying to connect')]) {
      const attempt = jest.fn().mockRejectedValueOnce(first).mockResolvedValue('written');
      const onRetry = jest.fn();
      await expect(retryOnceIfBusyOrConflict(attempt, onRetry)).resolves.toBe('written');
      expect(attempt).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenCalledWith(first);
    }
  });

  it('never retries anything else, a lost connection included (the first try may have committed), and fails with the second failure', async () => {
    const others = [
      new Error('Connection terminated unexpectedly'),
      refused('57P01'),
      refused('57P01', 'P2039'),
      atCommit('57P01'),
      refused('23505'),
      refused('55P03'),
      refused('57014'),
      refused('57014', 'P2039'),
      atCommit('55P03'),
      atCommit('23505'),
      prismaError('P2028', 'Transaction API error: Transaction already closed.'),
      prismaError('P2002', 'Unique constraint failed'),
      new Error('refused'),
    ];
    for (const other of others) {
      const once = jest.fn().mockRejectedValue(other);
      await expect(retryOnceIfBusyOrConflict(once)).rejects.toBe(other);
      expect(once).toHaveBeenCalledTimes(1);
    }
    const second = atCommit('40001');
    const twice = jest.fn().mockRejectedValueOnce(refused('40P01')).mockRejectedValueOnce(second);
    await expect(retryOnceIfBusyOrConflict(twice)).rejects.toBe(second);
    expect(twice).toHaveBeenCalledTimes(2);
  });
});

describe('retryOnceIfBusyOrConflictOrConnectionLost (g622)', () => {
  it('runs the attempt once more after a pool with no connection, a deadlock or serialization failure in every shape, and a lost connection in every shape', async () => {
    const firsts = [
      prismaError('P2028', `Transaction API error: ${NEVER_STARTED}.`),
      new Error('timeout exceeded when trying to connect'),
      prismaError('P2034', 'Transaction failed due to a write conflict or a deadlock'),
      refused('40P01'),
      refused('40001', 'P2039'),
      atCommit('40P01'),
      new Error('Connection terminated unexpectedly'),
      new Error('Client has encountered a connection error and is not queryable'),
      refused('57P01'),
      refused('08006', 'P2039'),
      prismaError('P1017', 'Server has closed the connection.'),
      endedAtCommit(),
      closedAtCommit(),
    ];
    for (const first of firsts) {
      const attempt = jest.fn().mockRejectedValueOnce(first).mockResolvedValue('written');
      const onRetry = jest.fn();
      await expect(retryOnceIfBusyOrConflictOrConnectionLost(attempt, onRetry)).resolves.toBe('written');
      expect(attempt).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenCalledWith(first);
    }
  });

  it('never retries anything else, and fails with the second failure', async () => {
    const others = [
      prismaError('P2028', 'Transaction API error: Transaction already closed.'),
      refused('23505'),
      refused('55P03'),
      refused('57014'),
      atCommit('55P03'),
      prismaError('P2002', 'Unique constraint failed'),
      new Error('refused'),
    ];
    for (const other of others) {
      const once = jest.fn().mockRejectedValue(other);
      await expect(retryOnceIfBusyOrConflictOrConnectionLost(once)).rejects.toBe(other);
      expect(once).toHaveBeenCalledTimes(1);
    }
    const second = new Error('Connection terminated unexpectedly');
    const twice = jest.fn().mockRejectedValueOnce(refused('40P01')).mockRejectedValueOnce(second);
    await expect(retryOnceIfBusyOrConflictOrConnectionLost(twice)).rejects.toBe(second);
    expect(twice).toHaveBeenCalledTimes(2);
  });
});

describe('the operator\'s document says what the API answers to a transaction that ran out of its time', () => {
  const deployment = readFileSync(join(__dirname, '..', '..', 'docs', 'DEPLOYMENT.md'), 'utf8');

  it('names the code, the statement_timeout every withRls transaction gets, and the work no statement_timeout reaches', () => {
    expect(deployment).toContain(TRANSACTION_TIMED_OUT);
    expect(deployment).toMatch(/gives its own time[\s\S]{0,80}`statement_timeout`/);
    expect(deployment).toMatch(/Work done at COMMIT[\s\S]{0,80}not under `statement_timeout`/);
  });
});

describe('the two sentences of DATABASE_BUSY (g705 anmärkning, g623 F6)', () => {
  it('says "nothing was done" of a request that never got a connection, and not of a run that took minutes in the engine: it says the timetable is unchanged', () => {
    expect(DATABASE_BUSY_DETAIL).toMatch(/nothing was done/);
    expect(DATABASE_BUSY_RUN_DETAIL).not.toMatch(/nothing was done/);
    expect(DATABASE_BUSY_RUN_DETAIL).toMatch(/timetable is unchanged/);
  });
});
