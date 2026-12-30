/**
 * A lesson moved for its day by the scheduler (V1b): the gateway's answers, typed (src/calendar/day-move-rules.ts), and the little the dialog works out itself.
 * day-move.contract.test.ts holds the lists to the gateway's.
 */

import { CONFLICT_KINDS, type ConflictView } from "./class-teacher";

/** Where a lesson stands for its day, on the school's clock. */
export interface DayMovePlace {
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM. */
  startTime: string;
  endTime: string;
  roomId: string | null;
}

export const DAY_MOVE_STOP_KINDS = [...CONFLICT_KINDS, "OTHER_SCHOOL", "SUBSTITUTE_ABSENT"] as const;
export const DAY_MOVE_NOTICES = ["BECOMES_OPEN", "LEAVES_ABSENCE", "REGULAR_TEACHER_BUSY", "SUPERVISION"] as const;
export const DAY_MOVE_RULES = ["FRAME", "LUNCH"] as const;

export interface DayMoveStop {
  kind: (typeof DAY_MOVE_STOP_KINDS)[number];
  other?: ConflictView["other"];
  /** OTHER_SCHOOL: what the two schools share, and the other schools by name (none for a borrowed room outside its window). */
  resource?: "TEACHER" | "ROOM";
  schools?: string[];
}

export type DayMoveRule = (typeof DAY_MOVE_RULES)[number];
export type DayMoveNotice = (typeof DAY_MOVE_NOTICES)[number];

export interface DayMovePreview {
  /** The lesson as the preview saw it; the write answers for it. */
  version: string;
  stops: DayMoveStop[];
  /** Broken, and passed with Flytta ändå. */
  rules: DayMoveRule[];
  notices: DayMoveNotice[];
}

/** A moved lesson that something stands against where it is now. */
export interface DayMoveStanding {
  lessonId: string;
  stops: DayMoveStop[];
}

export interface DayMoveWrite extends DayMovePlace {
  /** Ångra: where the move it undoes put the lesson. The gateway writes nothing when the lesson no longer stands there. */
  from?: DayMovePlace;
  version: string;
  accept?: DayMoveRule[];
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export const isClock = (value: string): boolean => CLOCK.test(value);

const minutesOf = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

/** The end that keeps the lesson's length when its start moves, never past the day. */
export function endAfter(start: string, was: { startTime: string; endTime: string }): string {
  const minutes = Math.min(minutesOf(start) + minutesOf(was.endTime) - minutesOf(was.startTime), 23 * 60 + 59);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Monday to Friday of the date's week, and `other` (where the lesson stood before) when it is not one of them. */
export function dayChoices(date: string, other?: string): string[] {
  const monday = new Date(`${date}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const days = [0, 1, 2, 3, 4].map((add) => {
    const day = new Date(monday);
    day.setUTCDate(day.getUTCDate() + add);
    return day.toISOString().slice(0, 10);
  });
  return other && !days.includes(other) ? [...days, other].sort() : days;
}
