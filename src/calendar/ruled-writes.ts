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

/*
 * And whether the school has a rast that asks at all, counted by the write inside the statement that reads its school (master-lessons.service.ts). A lift to the tray, and a change of a
 * lesson's weeks, dates or classes where it stands, move nothing: the judge reads no rast for them and notes no times, and this says that the week is still to be asked.
 */
const asksAtAll = new WeakSet<object>();

export const noteSchoolAsksBefore = (tx: object): void => {
  asksAtAll.add(tx);
};

export const schoolAsksBefore = (tx: object): boolean => asksAtAll.has(tx);
