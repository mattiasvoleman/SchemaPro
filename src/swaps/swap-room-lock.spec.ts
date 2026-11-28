import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { lockRoomsGiven } from './swap-room-lock';

/**
 * The room an apply gives (E5a, g524 L-2): one advisory lock for each, in id order, bounded as the year's lock is. What the lock buys, two applies that
 * give the same free room to two lessons not both let through, is proved against a real database (scripts/test/probe-annan-sal.ts, as-i); this holds the
 * statements it is made of: which rooms, in which order, and what a wait that ran out answers.
 */

type Call = { text: string; values: unknown[] };

function aTx(previous = '0', failOn?: (call: Call) => Error | null) {
  const calls: Call[] = [];
  const record = (strings: TemplateStringsArray | { sql?: string; strings?: string[] }, values: unknown[]): Call => {
    const text = Array.isArray(strings) ? (strings as string[]).join('?') : (strings as { sql?: string; strings?: string[] }).sql ?? (strings as { strings?: string[] }).strings?.join('?') ?? '';
    return { text, values };
  };
  const tx = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(record(strings, values));
      return [{ previous }];
    }),
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const call = record(strings, values);
      calls.push(call);
      const failure = failOn?.(call);
      if (failure) throw failure;
      return 0;
    }),
  };
  return { tx: tx as unknown as PrismaClient, calls };
}

const locks = (calls: Call[]) => calls.filter((call) => /pg_advisory_xact_lock/.test(call.text)).map((call) => call.values[0]);

describe('lockRoomsGiven', () => {
  it('takes one lock for each room, in id order, a room given twice once, and no room that is none', async () => {
    const { tx, calls } = aTx();
    await lockRoomsGiven(tx, ['room-b', null, 'room-a', 'room-b', undefined, 'room-c']);
    expect(locks(calls)).toEqual(['room-a', 'room-b', 'room-c']);
  });

  it('takes the rooms in the order of the database’s spelling: a room spelled in upper case is the same lock in the same place (g526)', async () => {
    // The key is built from `::uuid::text` and so is one for both spellings, but the order is that of the strings: 'E4…' sorts before 'b1…' and 'e4…' after it,
    // and two applies that give the same two rooms, spelled differently, would meet the locks in opposite orders (a deadlock, answered 409 WRITE_CONFLICT).
    const a = 'b1860000-0000-4000-8000-000000000001';
    const b = 'e4860000-0000-4000-8000-000000000002';
    const lower = aTx();
    await lockRoomsGiven(lower.tx, [b, a]);
    const upper = aTx();
    await lockRoomsGiven(upper.tx, [b.toUpperCase(), a]);
    expect(locks(lower.calls)).toEqual([a, b]);
    expect(locks(upper.calls)).toEqual([a, b]);
    // One room spelled both ways is one lock.
    const twice = aTx();
    await lockRoomsGiven(twice.tx, [a, a.toUpperCase()]);
    expect(locks(twice.calls)).toEqual([a]);
  });

  it('takes nothing, and reads nothing, when no room is given: an apply that gives none waits for no one', async () => {
    const { tx, calls } = aTx();
    await lockRoomsGiven(tx, []);
    await lockRoomsGiven(tx, [null, undefined]);
    expect(calls).toEqual([]);
  });

  it('bounds the wait at five seconds and puts the transaction’s own lock_timeout back, so the later row waits are what they were', async () => {
    const { tx, calls } = aTx('3s');
    await lockRoomsGiven(tx, ['room-a']);
    const sets = calls.filter((call) => /set_config/.test(call.text));
    expect(sets.map((call) => call.text.includes("'5s'") || call.values[0])).toEqual([true, '3s']);
    // The bound is set before the first lock and put back after the last.
    const order = calls.map((call) => (/set_config/.test(call.text) ? 'set' : /pg_advisory_xact_lock/.test(call.text) ? 'lock' : 'read'));
    expect(order).toEqual(['read', 'set', 'lock', 'set']);
  });

  it('answers a wait that ran out with the 409 of a busy schedule, and anything else as it is', async () => {
    const waited = aTx('0', (call) => (/pg_advisory_xact_lock/.test(call.text) ? new Error('canceling statement due to lock timeout') : null));
    await expect(lockRoomsGiven(waited.tx, ['room-a'])).rejects.toMatchObject({ response: { code: 'SCHEDULE_BUSY' } });
    await expect(lockRoomsGiven(waited.tx, ['room-a'])).rejects.toBeInstanceOf(ConflictException);
    const broken = aTx('0', (call) => (/pg_advisory_xact_lock/.test(call.text) ? new Error('connection reset') : null));
    await expect(lockRoomsGiven(broken.tx, ['room-a'])).rejects.toThrow('connection reset');
  });
});
