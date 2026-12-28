/*
 * WHICH TRANSACTIONS WROTE A LESSON THAT STANDS UNDER A RULE A PROPOSAL HOLDS: a post's ämnesfördelning, or a limit of a teacher's day. The write finds out as it looks for what to warn of
 * (master-lessons.service.ts), at no statement of its own, and the finished week of such a write is what swaps/week-rules-of-a-write.ts asks. A school with neither rule notes nothing.
 */
const ruled = new WeakSet<object>();

export const noteRuledWrite = (tx: object): void => {
  ruled.add(tx);
};

export const wroteUnderWeekRules = (tx: object): boolean => ruled.has(tx);
