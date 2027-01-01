import { HOLDING, shiftDay, termOf, type CounterRow, type DayRead } from './cover-context';
import type { DayProposal, ProposalItem } from './day-proposal';

/**
 * "FÖRDELA VECKAN" (cover-suggestions.service.ts) is "Fördela dagen" run once
 * per day from today to Sunday, in date order, as though each day had been
 * written before the next was proposed. What writing a day changes for the
 * days after it is two things: the vikarie gets the lesson (proposeDay's
 * `already`), and the absent teacher loses it. This file is the second.
 *
 * It matters for somebody away one day and here another, who may be asked to
 * cover on the second: a day whose lessons have all been taken over is no
 * teaching day for their deltid in days, and their week is that much lighter
 * when they are ranked.
 */

/**
 * The most rows one week's proposal is made for, and one week's apply takes; a larger week is done a day at a time. Lower than the other bulk decisions: the notices
 * of an apply are written after its commit a lesson at a time, within a bound on their time (cover.service.ts NOTICES_BUDGET_MS), and a week is what fills it.
 */
export const WEEK_PROPOSAL_CAP = 100;

/** Per absent person, how many of their lessons of the week each vikarie has (the förtur, day-proposal.ts). */
export type Held = Map<string, Map<string, number>>;

export function addHeld(held: Held, absentTeacherId: string, userId: string): void {
  const theirs = held.get(absentTeacherId) ?? new Map<string, number>();
  theirs.set(userId, (theirs.get(userId) ?? 0) + 1);
  held.set(absentTeacherId, theirs);
}

/** A row of the board as the förtur reads it: the item's own figures, and of its statement row the two that tell two vikaries of one lesson apart. */
export interface HeldRow {
  absentTeacherId: string;
  status: string;
  substituteId: string | null;
  decidedSubstituteId?: string | null;
  coveringSubstituteIds?: readonly string[] | null;
}

/**
 * From the board's rows of one week: the covered ones, by whom the calendar has on them. A lesson whose two teachers are away may have two vikaries, and the
 * item names the same one for both: then it is the one this pair's decision named, if they are still on it. A question still out counts for nobody.
 */
export function heldBy(rows: readonly HeldRow[]): Held {
  const held: Held = new Map();
  for (const row of rows) {
    if (row.status !== 'COVERED') continue;
    const named = row.decidedSubstituteId;
    const who = named && row.coveringSubstituteIds?.includes(named) ? named : row.substituteId;
    if (who) addHeld(held, row.absentTeacherId, who);
  }
  return held;
}

/** A lesson an earlier day's pick takes from the teacher it is covered for. */
export interface Taken {
  userId: string;
  lessonId: string;
  date: string;
  minutes: number;
  /** They stood on it as a vikarie, so it is one cover fewer in their counter. */
  asSubstitute: boolean;
}

export interface WeekProposal {
  /** Monday and Sunday. */
  from: string;
  to: string;
  /** The open rows there are to distribute, the asked ones not among them; above `cap` nothing is proposed. */
  rows: number;
  cap: number;
  /** One fingerprint per day that was looked at, so that a refused write can name the day that moved. */
  basis: { date: string; basis: string }[];
  items: (ProposalItem & { date: string })[];
  unassigned: (DayProposal['unassigned'][number] & { date: string })[];
  /** Rows with a question still out: left to whoever was asked. */
  asked: { date: string; lessonId: string; absenceId: string; userIds: string[] }[];
}

/** The dates of the week that can still hold an open row: from today, or from Monday in a week to come. */
export function datesFrom(week: { from: string; to: string }, today: string): string[] {
  const dates: string[] = [];
  for (let date = today > week.from ? today : week.from; date <= week.to; date = shiftDay(date, 1)) dates.push(date);
  return dates;
}

/**
 * `date`'s reading as it will be once the lessons in `taken` have gone to their
 * vikaries. `reads` holds the readings of the days those lessons are on, which
 * say whether anything is left for the teacher to do there.
 */
export function asWritten(reads: ReadonlyMap<string, DayRead>, date: string, taken: readonly Taken[]): DayRead {
  const read = reads.get(date)!;
  if (taken.length === 0) return read;
  const lost = new Map<string, Taken[]>();
  for (const entry of taken) lost.set(entry.userId, [...(lost.get(entry.userId) ?? []), entry]);
  const days = new Map(read.days);
  for (const [userId, theirs] of lost) {
    const day = days.get(userId);
    if (!day) continue;
    const gone = new Set(theirs.map((entry) => entry.lessonId));
    const teaches = (on: string) =>
      (reads.get(on)?.days.get(userId)?.lessons ?? []).some(
        (lesson) => lesson.date === on && HOLDING.includes(lesson.status) && !gone.has(lesson.id),
      );
    const emptied = new Set(theirs.map((entry) => entry.date).filter((on) => !teaches(on)));
    days.set(userId, {
      ...day,
      lessons: day.lessons.filter((lesson) => !gone.has(lesson.id)),
      // Read only for those with a limit on their days.
      ...(day.weekTeachingDates ? { weekTeachingDates: day.weekTeachingDates.filter((on) => !emptied.has(on)) } : {}),
    });
  }
  return { ...read, days };
}

/** The week's minutes and the cover counter, less what `taken` takes: what the ranking would read on `date`. */
export function countedAsWritten(
  counted: { counter: ReadonlyMap<string, CounterRow>; weekMinutes: ReadonlyMap<string, number> },
  taken: readonly Taken[],
  date: string,
  year: { startDate: string; endDate: string } | null,
): { counter: Map<string, CounterRow>; weekMinutes: Map<string, number> } {
  const term = termOf(date, year);
  const counter = new Map(counted.counter);
  const weekMinutes = new Map(counted.weekMinutes);
  for (const entry of taken) {
    weekMinutes.set(entry.userId, (weekMinutes.get(entry.userId) ?? 0) - entry.minutes);
    const row = counter.get(entry.userId);
    if (!entry.asSubstitute || !row) continue;
    counter.set(entry.userId, {
      ...row,
      weekLessons: row.weekLessons - 1,
      termLessons: row.termLessons - (entry.date >= term.from && entry.date <= term.to ? 1 : 0),
    });
  }
  return { counter, weekMinutes };
}
