import type { LessonRecurrence, MasterLesson } from "@/lib/types";
import type { ExemptRule } from "@/lib/exemptions";

export const NONE = "__none__";

/** Normalizes DB time values ("HH:MM:SS") to input-friendly "HH:MM". */
export function toHHMM(time: string): string {
  return time.slice(0, 5);
}

export function minutesToHHMM(minutes: number): string {
  const h = String(Math.floor(minutes / 60)).padStart(2, "0");
  const m = String(minutes % 60).padStart(2, "0");
  return `${h}:${m}`;
}

/** The editable fields of a lesson, as a gateway-ready patch. */
export interface LessonSnapshot {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  roomId: string | null;
  teacherId: string | null;
  isLocked: boolean;
  isParked: boolean;
  recurrence: LessonRecurrence;
  startDate: string | null;
  endDate: string | null;
  /** Undantag med flit: said only on a lesson that has one, so an undo of a move from an exempt time puts the exemption back with it. */
  exempt?: ExemptRule[];
}

export function snapshotOf(lesson: MasterLesson): LessonSnapshot {
  return {
    dayOfWeek: lesson.dayOfWeek,
    startTime: toHHMM(lesson.startTime),
    endTime: toHHMM(lesson.endTime),
    roomId: lesson.roomId,
    teacherId: lesson.teacherId,
    isLocked: lesson.isLocked,
    isParked: lesson.isParked,
    recurrence: lesson.recurrence,
    startDate: lesson.startDate,
    endDate: lesson.endDate,
    ...(lesson.exemptFrom && lesson.exemptFrom.length > 0 ? { exempt: lesson.exemptFrom } : {}),
  };
}


export type GroupBy = "none" | "teacher" | "room" | "group";

/** The view of the week: the combined board, a board for each class, teacher or room, and the overview of the whole school (E8). */
export type ViewKind = "board" | "resources" | "overview";

/** The lanes the combined view's busiest day may have before its cards are too narrow to read (under 80 px at 1280 px): past this the overview is the default (E8). */
export const MOST_READABLE_LANES = 3;

/**
 * What the page shows when the reader has not chosen a view: the overview for a school whose combined view would be cut in more lanes than can be read, on a screen wide
 * enough for it (under 768 px the board shows one day, and is the default whatever the school). A view the reader has chosen is kept.
 */
export function defaultView(widestLanes: number, wide: boolean): ViewKind {
  return wide && widestLanes > MOST_READABLE_LANES ? "overview" : "board";
}
