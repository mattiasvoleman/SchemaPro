import type { PrismaClient } from '@prisma/client';
import { withoutNestedLoops } from './lesson-audience';

/**
 * The planner setting around a statement that joins rows to an `unnest` (g561, after g556 M-1). A statement that fails has aborted the transaction, and a restoring statement
 * after it is refused with 25P02 and would REPLACE the error that matters (a deadlock, a refusal of row security, a trigger's refusal): the setting is not restored on a failure.
 */
describe('withoutNestedLoops', () => {
  /** A transaction that behaves as Postgres does: once a statement has failed, every later statement is refused with 25P02 until the transaction ends. */
  const transaction = () => {
    const sent: string[] = [];
    let aborted = false;
    const tx = {
      $executeRawUnsafe: jest.fn(async (statement: string) => {
        if (aborted) throw Object.assign(new Error('25P02 current transaction is aborted, commands ignored until end of transaction block'), { code: '25P02' });
        sent.push(statement);
        return 0;
      }),
    } as unknown as PrismaClient;
    return { tx, sent, abort: () => (aborted = true) };
  };

  it('turns nested loops off, runs the statement, and turns them on again', async () => {
    const { tx, sent } = transaction();
    const answer = await withoutNestedLoops(tx, async () => {
      sent.push('the statement');
      return 7;
    });
    expect(answer).toBe(7);
    expect(sent).toEqual(['SET LOCAL enable_nestloop = off', 'the statement', 'SET LOCAL enable_nestloop = on']);
  });

  it('lets the error of a statement that fails be the error the caller gets: a restoring statement after it is refused as 25P02 and must not replace it (g556 M-1)', async () => {
    const { tx, sent, abort } = transaction();
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    await expect(
      withoutNestedLoops(tx, async () => {
        abort();
        throw deadlock;
      }),
    ).rejects.toBe(deadlock);
    expect(sent).toEqual(['SET LOCAL enable_nestloop = off']);
  });
});
