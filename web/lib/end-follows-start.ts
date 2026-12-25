/*
 * SLUT FÖLJER START, in Lägg till lektion and Justera lektion (A11y-3). A lesson keeps its length when its start is moved, until the person has
 * written End: a start moved from 08:00 to 07:00 under an end that stayed at 09:00 saved a lesson of two hours without saying so. Each window
 * holds the two clocks as the text of its fields, and the two facts below beside them in its draft; neither is sent with a save.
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

/** The draft with a new start: End comes along, unless it has been written by hand. */
export function withStart<D extends FollowingClocks>(draft: D, startTime: string): D {
  if (draft.endByHand) return { ...draft, startTime };
  const from = minutesOfField(draft.startTime);
  const to = minutesOfField(draft.endTime);
  const lengthMinutes = draft.lengthMinutes ?? (from !== null && to !== null && to > from ? to - from : undefined);
  const start = minutesOfField(startTime);
  // A field that is empty or half typed moves nothing, and the length is kept for the next whole clock.
  if (start === null || lengthMinutes === undefined) return { ...draft, startTime, lengthMinutes };
  return { ...draft, startTime, lengthMinutes, endTime: fieldOf(Math.min(start + lengthMinutes, 23 * 60 + 59)) };
}

/** The draft with an end the person wrote: it stays there. */
export function withEnd<D extends FollowingClocks>(draft: D, endTime: string): D {
  return { ...draft, endTime, endByHand: true };
}

/** The draft with a proposed time, which is a pair of clocks: End follows Start from it again. */
export function withProposedTime<D extends FollowingClocks>(draft: D, startMinutes: number, endMinutes: number): D {
  return { ...draft, startTime: fieldOf(startMinutes), endTime: fieldOf(endMinutes), lengthMinutes: endMinutes - startMinutes, endByHand: false };
}
