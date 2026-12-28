/*
 * WHICH TRANSACTIONS WROTE A LESSON THAT STANDS UNDER A RULE A PROPOSAL HOLDS: a post's ämnesfördelning, or a limit of a teacher's day. The write finds out as it looks for what to warn of
 * (master-lessons.service.ts), at no statement of its own, and the finished week of such a write is what swaps/week-rules-of-a-write.ts asks. A school with neither rule notes nothing.
 */
const ruled = new WeakSet<object>();

export const noteRuledWrite = (tx: object): void => {
  ruled.add(tx);
};

export const wroteUnderWeekRules = (tx: object): boolean => ruled.has(tx);

/*
 * The same of a rast that asks for a lesson before it (board-rast-before.ts): the judge notes it as it reads the school's rasts for a lesson that moves (day-rules-judge.ts), at no
 * statement of its own, and a school without one notes nothing.
 */
const asking = new WeakSet<object>();

export const noteAskingRast = (tx: object): void => {
  asking.add(tx);
};

export const wroteWhereARastAsks = (tx: object): boolean => asking.has(tx);
