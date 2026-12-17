import { beginReadMemo, memoOf, ReadMemo } from './read-memo';

describe('ReadMemo: what a transaction that asks of many lessons reads once (g771 L2)', () => {
  it('reads a fact once, whatever number of lessons ask for it, and keeps each key apart', async () => {
    const memo = new ReadMemo();
    const read = jest.fn(async () => 'a');
    const other = jest.fn(async () => 'b');
    expect(await Promise.all([memo.once('k', read), memo.once('k', read), memo.once('l', other)])).toEqual(['a', 'a', 'b']);
    expect(await memo.once('k', read)).toBe('a');
    expect(read).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('does not keep a read that failed: the next lesson asks again, and the one that asked gets the error', async () => {
    const memo = new ReadMemo();
    const read = jest.fn<Promise<string>, []>().mockRejectedValueOnce(new Error('lost')).mockResolvedValue('found');
    await expect(memo.once('k', read)).rejects.toThrow('lost');
    await Promise.resolve();
    expect(await memo.once('k', read)).toBe('found');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('belongs to the transaction that began it: another transaction, and one that began none, find nothing', () => {
    const one = {};
    const two = {};
    expect(memoOf(one)).toBeNull();
    const memo = beginReadMemo(one);
    expect(memoOf(one)).toBe(memo);
    expect(memoOf(two)).toBeNull();
    expect(beginReadMemo(two)).not.toBe(memo);
  });
});
