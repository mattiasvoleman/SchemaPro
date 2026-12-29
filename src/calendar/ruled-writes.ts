import type { AskedTimes } from './board-rast-before';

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
 * The same of a rast that asks for a lesson before it (board-rast-before.ts): the judge notes its times as it reads the school's rasts for a lesson that moves (day-rules-judge.ts), at no
 * statement of its own, and a school without one notes nothing.
 */
const asking = new WeakMap<object, AskedTimes>();

export const noteAskingRast = (tx: object, times: AskedTimes): void => {
  asking.set(tx, times);
};

/** The times of the rasts that ask, or null where the judge met none. */
export const askedTimesNoted = (tx: object): AskedTimes | null => asking.get(tx) ?? null;
