import { batchOf, beginBatch } from '../calendar/write-batch';
import { BoardFillService } from './board-fill.service';

/*
 * THE BATCH OF A QUESTION AND OF A PROPOSAL (write-batch.ts): begun for the transaction, not exclusive, and ended whatever the judge does. What it changes of the answer is held by the
 * oracle against Postgres (scripts/test/probe-judgelaid-orakel.ts); this holds that a failure leaves nothing begun behind it.
 */

type Proto = Record<string, (this: unknown, ...args: unknown[]) => Promise<unknown>>;
const proto = BoardFillService.prototype as unknown as Proto;

describe('a question and a proposal begin a batch of their own and end it', () => {
  const seen: Array<{ exclusive: boolean } | null> = [];
  const inside = (tx: object) => async (): Promise<never> => {
    const batch = batchOf(tx);
    seen.push(batch ? { exclusive: batch.exclusive } : null);
    throw new Error('the judge failed');
  };

  beforeEach(() => {
    seen.length = 0;
  });

  it('judgeLaid: the batch is begun for the transaction, not exclusive, and ended when the judge throws', async () => {
    const tx = {};
    await expect(proto['judgeLaid']!.call({ judgeLaidIn: inside(tx) }, tx, {}, [], [])).rejects.toThrow('the judge failed');
    expect(seen).toEqual([{ exclusive: false }]);
    expect(batchOf(tx)).toBeNull();
  });

  it('propose: the batch is begun for the transaction it runs in, not exclusive, and ended when the proposal throws', async () => {
    const tx = {};
    const self = { prisma: { withRls: (_user: unknown, body: (client: object) => Promise<unknown>) => body(tx) }, budgetMs: 1, proposeIn: inside(tx) };
    await expect(proto['propose']!.call(self, {}, {})).rejects.toThrow('the judge failed');
    expect(seen).toEqual([{ exclusive: false }]);
    expect(batchOf(tx)).toBeNull();
  });

  it('judgeLaid answers what judgeLaidIn answers, and leaves no batch behind it', async () => {
    const tx = {};
    const answer = { placed: [], refused: [] };
    await expect(proto['judgeLaid']!.call({ judgeLaidIn: async () => answer }, tx, {}, [], [])).resolves.toBe(answer);
    expect(batchOf(tx)).toBeNull();
  });

  it('a transaction that has a batch already (Ta in`s, exclusive) keeps it, for the question and for the proposal alike', async () => {
    const tx = {};
    const outer = beginBatch(tx, { exclusive: true });
    await expect(proto['judgeLaid']!.call({ judgeLaidIn: inside(tx) }, tx, {}, [], [])).rejects.toThrow('the judge failed');
    expect(seen).toEqual([{ exclusive: true }]);
    expect(batchOf(tx)).toBe(outer);
    seen.length = 0;
    const self = { prisma: { withRls: (_user: unknown, body: (client: object) => Promise<unknown>) => body(tx) }, budgetMs: 1, proposeIn: inside(tx) };
    await expect(proto['propose']!.call(self, {}, {})).rejects.toThrow('the judge failed');
    expect(seen).toEqual([{ exclusive: true }]);
    expect(batchOf(tx)).toBe(outer);
  });
});
