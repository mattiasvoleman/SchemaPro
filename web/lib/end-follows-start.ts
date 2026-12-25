/*
 * SLUT FÖLJER START, in every window where a Start and an End are one thing's span: a lesson, a class teacher's move, a booking, a break, a lunch sitting, a duty shift, an activity
 * (A11y-3). It keeps its length when its start is moved, until the person has written End: a start moved from 08:00 to 07:00 under an end that stayed at 09:00 saved a lesson of two hours
 * without saying so. Each window holds the two clocks as the text of its fields, and the two facts below beside them in its draft; neither is sent with a save.
 * A window where the two clocks are free limits (frame times, opening hours, absence) does not use it.
 */

export interface FollowingClocks {
  startTime: string;
  endTime: string;
  /** The length End follows Start with, in minutes: read from the two clocks the first time Start changes. */
  lengthMinutes?: number;
  /** End has been written by hand, so it stays where the person put it. */
  endByHand?: boolean;
}

/** 600 for "10:00"; null while a time field is empty or half typed. */
function minutesOfField(value: string): number | null {
  const match = /^(\d{2}):(\d{2})/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

const fieldOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** The minutes between the two clocks of a window; null when a field is not a whole clock, or the end is not after the start. */
export function lengthOfClocks(startTime: string, endTime: string): number | null {
  const from = minutesOfField(startTime);
  const to = minutesOfField(endTime);
  return from !== null && to !== null && to > from ? to - from : null;
}

/** The draft with a new start: End comes along, unless it has been written by hand. */
export function withStart<D extends FollowingClocks>(draft: D, startTime: string): D {
  const shown = lengthOfClocks(draft.startTime, draft.endTime);
  const start = minutesOfField(startTime);
  // A field that is emptied or half typed moves nothing, and keeps the length the two clocks had.
  if (draft.endByHand) return start === null && shown !== null ? { ...draft, startTime, lengthMinutes: shown } : { ...draft, startTime };
  const lengthMinutes = draft.lengthMinutes ?? shown ?? undefined;
  if (start === null || lengthMinutes === undefined) return { ...draft, startTime, lengthMinutes };
  return { ...draft, startTime, lengthMinutes, endTime: fieldOf(Math.min(start + lengthMinutes, 23 * 60 + 59)) };
}

/** The draft with an end the person wrote: it stays there. */
export function withEnd<D extends FollowingClocks>(draft: D, endTime: string): D {
  const shown = lengthOfClocks(draft.startTime, draft.endTime);
  return minutesOfField(endTime) === null && shown !== null ? { ...draft, endTime, endByHand: true, lengthMinutes: shown } : { ...draft, endTime, endByHand: true };
}

/** The length a free time is searched for: the two clocks', and with a field empty the one the window has kept; null when there is none. */
export function searchedLength(draft: FollowingClocks): number | null {
  if (minutesOfField(draft.startTime) !== null && minutesOfField(draft.endTime) !== null) return lengthOfClocks(draft.startTime, draft.endTime);
  return draft.lengthMinutes ?? null;
}

/** The draft with a proposed time, which is a pair of clocks: End follows Start from it again. */
export function withProposedTime<D extends FollowingClocks>(draft: D, startMinutes: number, endMinutes: number): D {
  return { ...draft, startTime: fieldOf(startMinutes), endTime: fieldOf(endMinutes), lengthMinutes: endMinutes - startMinutes, endByHand: false };
}
