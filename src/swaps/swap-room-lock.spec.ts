import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { lockRoomsOfApply } from './swap-room-lock';

/**
 * The rooms an apply puts lessons in (E5a, g524 L-2, g526 L-1): one advisory lock for each, in id order, bounded as the year's lock is. What the lock buys,
 * two applies that give the same free room to two lessons, or one that gives it and one that keeps it on the same time, not both let through, is proved
 * against a real database (scripts/test/probe-annan-sal.ts, as-i and as-k); this holds the statements it is made of: which rooms, in which order, and what
 * a wait that ran out answers.
 */

type Call = { text: string; values: unknown[] };

/** `standing`: the rooms the lessons of the apply stand in, as the one read of the lock answers them. */
function aTx(previous = '0', failOn?: (call: Call) => Error | null, standing: string[] = []) {
  const calls: Call[] = [];
  // A raw call is a tagged template (its strings are an array, the values follow) or one Prisma.sql object (its strings and values are its own).
  const record = (strings: TemplateStringsArray | { sql?: string; strings?: string[]; values?: unknown[] }, values: unknown[]): Call => {
    if (Array.isArray(strings)) return { text: (strings as string[]).join('?'), values };
    const sql = strings as { sql?: string; strings?: string[]; values?: unknown[] };
    return { text: sql.sql ?? sql.strings?.join('?') ?? '', values: sql.values ?? values };
  };
  const tx = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(record(strings, values));
      return [{ previous, standing }];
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

describe('lockRoomsOfApply', () => {
  it('takes one lock for each room, in id order, a room given twice once, and no room that is none', async () => {
    const { tx, calls } = aTx();
    await lockRoomsOfApply(tx, ['room-b', null, 'room-a', 'room-b', undefined, 'room-c'], []);
    expect(locks(calls)).toEqual(['room-a', 'room-b', 'room-c']);
  });

  it('takes the rooms in the order of the database’s spelling: a room spelled in upper case is the same lock in the same place (g526)', async () => {
    // The key is built from `::uuid::text` and so is one for both spellings, but the order is that of the strings: 'E4…' sorts before 'b1…' and 'e4…' after it,
    // and two applies that give the same two rooms, spelled differently, would meet the locks in opposite orders (a deadlock, answered 409 WRITE_CONFLICT).
    const a = 'b1860000-0000-4000-8000-000000000001';
    const b = 'e4860000-0000-4000-8000-000000000002';
    const lower = aTx();
    await lockRoomsOfApply(lower.tx, [b, a], []);
    const upper = aTx();
    await lockRoomsOfApply(upper.tx, [b.toUpperCase(), a], []);
    expect(locks(lower.calls)).toEqual([a, b]);
    expect(locks(upper.calls)).toEqual([a, b]);
    // One room spelled both ways is one lock.
    const twice = aTx();
    await lockRoomsOfApply(twice.tx, [a, a.toUpperCase()], []);
    expect(locks(twice.calls)).toEqual([a]);
  });

  it('locks the rooms the moved lessons stand in as well as the rooms given, once each, in id order, spelled as the database spells them (g526 L-1)', async () => {
    // A lesson that keeps R1 on its new time and a lesson that is given R1 on the same time are the race: the keeper's room is locked too.
    const lessons = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    const { tx, calls } = aTx('0', undefined, ['room-c', 'ROOM-A', 'room-b']);
    const held = await lockRoomsOfApply(tx, ['room-b', null], lessons);
    expect(locks(calls)).toEqual(['room-a', 'room-b', 'room-c']);
    // What it holds is what it answers, in the spelling the keys are made of: the apply holds the rows' rooms to it (g532).
    expect([...held!].sort()).toEqual(['room-a', 'room-b', 'room-c']);
    // The read is asked of the lessons the apply moves: no other rooms are locked than theirs and the given ones.
    const read = calls.find((call) => /ANY\(/.test(call.text))!;
    expect(read.values).toEqual([lessons]);
  });

  it('locks the rooms of the lessons when none is given: two lessons that keep one room and are moved to one time are the same race', async () => {
    const { tx, calls } = aTx('0', undefined, ['room-a']);
    await lockRoomsOfApply(tx, [], ['11111111-1111-4111-8111-111111111111']);
    expect(locks(calls)).toEqual(['room-a']);
  });

  it('takes no lock, and asks one question, when no room is given and no lesson stands in one: an apply of such lessons waits for no one', async () => {
    const { tx, calls } = aTx('0', undefined, []);
    const held = await lockRoomsOfApply(tx, [null, undefined], ['11111111-1111-4111-8111-111111111111']);
    expect(calls).toHaveLength(1);
    expect(locks(calls)).toEqual([]);
    expect(held!.size).toBe(0);
    // A read that answers no list (a lesson with no row, a fake) is no room either.
    const none = aTx();
    (none.tx.$queryRaw as unknown as jest.Mock).mockResolvedValueOnce([{ previous: '0', standing: null }]);
    await lockRoomsOfApply(none.tx, [], ['11111111-1111-4111-8111-111111111111']);
    expect(locks(none.calls)).toEqual([]);
  });

  it('bounds the wait at five seconds and puts the transaction’s own lock_timeout back, so the later row waits are what they were', async () => {
    const { tx, calls } = aTx('3s');
    await lockRoomsOfApply(tx, ['room-a'], []);
    const sets = calls.filter((call) => /set_config/.test(call.text));
    expect(sets.map((call) => call.text.includes("'5s'") || call.values[0])).toEqual([true, '3s']);
    // The bound is set before the first lock and put back after the last.
    const order = calls.map((call) => (/set_config/.test(call.text) ? 'set' : /pg_advisory_xact_lock/.test(call.text) ? 'lock' : 'read'));
    expect(order).toEqual(['read', 'set', 'lock', 'set']);
  });

  it('answers a wait that ran out with the 409 of a busy schedule, and anything else as it is', async () => {
    const waited = aTx('0', (call) => (/pg_advisory_xact_lock/.test(call.text) ? new Error('canceling statement due to lock timeout') : null));
    await expect(lockRoomsOfApply(waited.tx, ['room-a'], [])).rejects.toMatchObject({ response: { code: 'SCHEDULE_BUSY' } });
    await expect(lockRoomsOfApply(waited.tx, ['room-a'], [])).rejects.toBeInstanceOf(ConflictException);
    const broken = aTx('0', (call) => (/pg_advisory_xact_lock/.test(call.text) ? new Error('connection reset') : null));
    await expect(lockRoomsOfApply(broken.tx, ['room-a'], [])).rejects.toThrow('connection reset');
  });
});
