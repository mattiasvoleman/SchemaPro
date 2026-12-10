/**
 * What a pupil's consent on a list is now: the one definition, used by every screen and count (the database
 * stores answers, never "who has consented").
 *
 * The latest answer decides (ConsentEntries are only added to, ordered by when they were written, then by id):
 * GRANTED, DECLINED or WITHDRAWN. A pupil with no answer is MISSING. The one thing that comes before the answer is a
 * request to the guardians that is still open and was made after it: a Kvittens request of the rule ALL linked to
 * the list, which a guardian can still answer, makes the pupil ASKED (a consent that was withdrawn and is being asked
 * for again, or a pupil nobody has answered for, is waited for). A request nobody can answer any more (every
 * guardian's custody has ended) waits for nothing.
 *
 * TIMES TO THE MICROSECOND. The database orders and compares the answers by timestamptz, which it keeps to the microsecond, and a JavaScript
 * Date keeps milliseconds: two answers 300 microseconds apart were the same instant here, and a withdrawal and a new request that far
 * apart gave WITHDRAWN on the page and ASKED in the database's own count (g574-L-2). A time that comes with its database text
 * (`recordedAtUs`, `askedAtUs`: UTC, fixed width, `YYYY-MM-DDTHH:MM:SS.UUUUUU`) is compared as that text, which orders as the times do;
 * a time without one is its Date, to the millisecond, written the same way.
 */

export type ConsentKind = 'GRANTED' | 'DECLINED' | 'WITHDRAWN';
export type ConsentState = ConsentKind | 'ASKED' | 'MISSING';

export interface StateEntry {
  id: string;
  kind: ConsentKind;
  recordedAt: Date;
  /** The database's own time of the answer, to the microsecond (see the top of the file). */
  recordedAtUs?: string;
}

/** One Kvittens request linked to the list, as it stands for the pupil (app.ack_status). */
export interface StateAsk {
  requestId: string;
  askedAt: Date;
  /** The database's own time of the link, to the microsecond (see the top of the file). */
  askedAtUs?: string;
  /** Guardians asked, and how many of them can still confirm and have not. */
  asked: number;
  waiting: number;
  met: boolean;
}

/** A time as fixed-width UTC text to the microsecond: the database's own when it is given, else the Date's milliseconds and three zeros. */
export function microsOf(at: Date, us?: string): string {
  return us ?? `${at.toISOString().slice(0, -1)}000`;
}

const entryTime = (entry: { recordedAt: Date; recordedAtUs?: string }): string => microsOf(entry.recordedAt, entry.recordedAtUs);

/** The answers in the order they were written: oldest first. */
export function inOrder<T extends { id: string; recordedAt: Date; recordedAtUs?: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => {
    const [x, y] = [entryTime(a), entryTime(b)];
    return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function latestOf<T extends { id: string; recordedAt: Date; recordedAtUs?: string }>(entries: readonly T[]): T | null {
  const ordered = inOrder(entries);
  return ordered.length > 0 ? ordered[ordered.length - 1]! : null;
}

/** The request that is waiting for a guardian and was made after the latest answer, the newest first. */
export function openAskOf(asks: readonly StateAsk[], latest: StateEntry | null): StateAsk | null {
  const askTime = (ask: StateAsk): string => microsOf(ask.askedAt, ask.askedAtUs);
  const open = asks
    .filter((ask) => !ask.met && ask.waiting > 0 && (!latest || askTime(ask) > entryTime(latest)))
    .sort((a, b) => (askTime(a) < askTime(b) ? 1 : askTime(a) > askTime(b) ? -1 : 0));
  return open[0] ?? null;
}

export function consentStateOf(entries: readonly StateEntry[], asks: readonly StateAsk[]): { state: ConsentState; latest: StateEntry | null; ask: StateAsk | null } {
  const latest = latestOf(entries);
  const ask = openAskOf(asks, latest);
  if (ask) return { state: 'ASKED', latest, ask };
  return { state: latest ? latest.kind : 'MISSING', latest, ask: null };
}

export interface ConsentCounts {
  pupils: number;
  granted: number;
  declined: number;
  withdrawn: number;
  asked: number;
  missing: number;
}

export function countStates(states: readonly ConsentState[]): ConsentCounts {
  const counts: ConsentCounts = { pupils: states.length, granted: 0, declined: 0, withdrawn: 0, asked: 0, missing: 0 };
  for (const state of states) {
    if (state === 'GRANTED') counts.granted += 1;
    else if (state === 'DECLINED') counts.declined += 1;
    else if (state === 'WITHDRAWN') counts.withdrawn += 1;
    else if (state === 'ASKED') counts.asked += 1;
    else counts.missing += 1;
  }
  return counts;
}
