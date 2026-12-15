import { api } from "@/lib/api";
import { brickKey, brickSubject, type BoardTray, type TrayBrick } from "@/lib/board-tray";
import type { ClosedCode, PossibleBlocker } from "@/lib/possible-times";

/*
 * VAD KAN LIGGA HÄR, AS THE BOARD ASKS IT (E19).
 *
 * POST /api/v1/master-lessons/what-fits-here (src/calendar/what-fits.service.ts, E3) takes an empty day and clock and the lessons that are waiting
 * (the bricks of Att lägga), and answers which of them can stand there, best first, and for the others why not. Nothing is written. The gateway
 * ranks them with a room in mind: a brick that has a free room at the time comes before one that would stand with none (`roomless`).
 *
 * The board's door is the dialog that opens from a click on an empty time (create-lesson-dialog.tsx); this is the question it asks and the
 * rows it reads, and the choice of which bricks to ask about.
 */

export type FitKind = "FREE" | "CHANGE" | "CLOSED" | "IN_THE_WAY" | "CROWDED" | "STANDS" | "PLACED" | "UNJUDGED";

/** The most the gateway takes in one question (src/calendar/dto/possible-times.dto.ts, WhatFitsDto). */
export const WHAT_FITS_MAX_CANDIDATES = 200;

export interface FitAnswer {
  /** Its place in the request. */
  index: number;
  lessonId: string | null;
  className: string;
  subjectName: string;
  minutes: number;
  answer: FitKind;
  /** 1 is the best of the lessons that fit; null for the others. */
  rank: number | null;
  /** FREE and CHANGE: the room each lesson of the unit would stand in. */
  lessons?: Array<{ lessonId: string; roomId: string | null; startMinutes: number; endMinutes: number }>;
  roomChanged?: boolean;
  /** FREE and CHANGE: the subject uses rooms and no room that the generator would choose is free at the time, so the lesson would stand with none. Absent from a gateway that does not say. */
  roomless?: boolean;
  /** FREE and CHANGE: no room was given and a room that several lessons may share is free as far as the gateway's prune can say, so one may be chosen when the brick is laid (the check counts the seats). Absent from a gateway that does not say. */
  sharedRoom?: boolean;
  /** CLOSED: the rule and what it is about. */
  code?: ClosedCode;
  params?: Record<string, string | number>;
  /** IN_THE_WAY: the lesson that holds it (named in `blockers`). */
  blockerId?: string;
  units?: number;
  locked?: boolean;
}

export interface WhatFits {
  academicYearId: string;
  dayOfWeek: number;
  startMinutes: number;
  /** In the order of the request. */
  answers: FitAnswer[];
  /** The indices of the lessons that fit, best first. */
  fits: number[];
  blockers: Record<string, PossibleBlocker>;
  stats: { candidates: number; judged: number; refused: number; truncated: boolean; elapsedMs: number };
}

/**
 * The bricks to ask about: one for each part (the post's lessons of one teacher and length, which are alike), the ones the tray can lay, a lesson that is on the
 * parking as the lesson it is. A part is asked once because its bricks stand the same wherever they are put.
 */
export function candidatesOf(tray: BoardTray | null | undefined): TrayBrick[] {
  if (!tray) return [];
  const seen = new Set<string>();
  const out: TrayBrick[] = [];
  for (const brick of tray.bricks) {
    if (brick.cannotPlace !== null) continue;
    const key = brick.lessonId ?? brick.partKey;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(brick);
  }
  return out.slice(0, WHAT_FITS_MAX_CANDIDATES);
}

/** What the question is named by: the bricks asked about, so that a change of the tray asks again. */
export const candidatesKey = (bricks: readonly TrayBrick[]): string => bricks.map(brickKey).join(",");

/** Asks which of the bricks can stand at the day and clock (POST /master-lessons/what-fits-here). */
export function askWhatFits(yearId: string, dayOfWeek: number, startTime: string, bricks: readonly TrayBrick[], signal?: AbortSignal): Promise<WhatFits> {
  return api.post<WhatFits>(
    "/api/v1/master-lessons/what-fits-here",
    {
      academicYearId: yearId,
      dayOfWeek,
      startTime,
      candidates: bricks.map((brick) => (brick.lessonId !== null ? { lessonId: brick.lessonId } : { brick: brickSubject(brick, yearId) })),
    },
    signal,
  );
}

/** The answer in the shape the dialog reads, or null for a body that is not the gateway's. */
export function readWhatFits(answer: WhatFits | null | undefined): WhatFits | null {
  return answer && Array.isArray(answer.answers) && Array.isArray(answer.fits) ? answer : null;
}
