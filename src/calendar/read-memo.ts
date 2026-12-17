/*
 * WHAT A TRANSACTION THAT ASKS OF MANY LESSONS READS ONCE (E18c, g771).
 *
 * A Ta in has a batch (write-batch.ts) that keeps the facts no lesson it writes can change, and a hand edit has none and reads as it always did. A third kind writes many lessons
 * one by one through the hand edit's own write and has no batch: Flera på en gång. Its lessons ask the room they are given the same things (the room, the subject, the groups of
 * the year, the pupils of the classes, the school's LOCK rules) and the answer is the same for each of them, since nothing a mass edit writes changes a room, a subject or a roster.
 *
 * So such a transaction says so (`beginReadMemo`), and the readers that know what they may keep (`roomRefusalOf`) keep it for the transaction (`memoOf`); every other reader reads as
 * before. A hand edit that is no part of one finds no memo and reads exactly what it read. The memo is dropped with the transaction (a WeakMap), and a failed read is not kept.
 */
export class ReadMemo {
  private readonly kept = new Map<string, Promise<unknown>>();

  once<T>(key: string, read: () => Promise<T>): Promise<T> {
    let answer = this.kept.get(key) as Promise<T> | undefined;
    if (!answer) {
      answer = read();
      this.kept.set(key, answer);
      answer.catch(() => this.kept.delete(key));
    }
    return answer;
  }
}

const MEMOS = new WeakMap<object, ReadMemo>();

/** Begins the memo of a transaction that writes many lessons one by one: Flera på en gång's, and nobody else's. */
export function beginReadMemo(tx: object): ReadMemo {
  const memo = new ReadMemo();
  MEMOS.set(tx, memo);
  return memo;
}

/** The transaction's memo, or null for a hand edit that has none. */
export function memoOf(tx: object): ReadMemo | null {
  return MEMOS.get(tx) ?? null;
}
