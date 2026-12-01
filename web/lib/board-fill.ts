import { api, ApiError } from "@/lib/api";

/*
 * LÄGG DET SOM GÅR, AS THE PAGE READS IT (E7a).
 *
 * POST /api/v1/board-fill/propose (src/board-fill/) lays the bricks of Att lägga that were asked for (a class, a year or the school) one at a time on the
 * best free time each has, with a room, and answers how many fitted and why each of the others was not laid. It writes nothing. POST /api/v1/board-fill/apply
 * ("Ta in") writes the proposal as locked lessons after a version. The judge is the gateway's: nothing here decides what may stand, it says what the gateway
 * answered. And "går inte" is not a word of this answer: a brick that was not laid is "not laid by this", and only the engine can prove that it cannot be.
 */

export type FillScope = "CLASS" | "GRADE" | "SCHOOL";

/** A brick as the answer names it: ids only, the page finds the names in the lists it already reads. */
export interface FillBrickView {
  key: string;
  postId: string;
  studentGroupId: string;
  subjectId: string;
  teacherId: string | null;
  minutes: number;
  /** The lesson on the tray this brick is, or null. */
  lessonId: string | null;
}

export interface FillPlaced extends FillBrickView {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  roomId: string | null;
  /** "Utan sal": the school has no room the generator would put the lesson in. */
  noRoom: boolean;
  /** How many lessons that stood were moved to make room for it ("får flytta"): absent for a brick laid in the free. */
  moves?: number;
}

/** The reasons the gateway leaves a brick for that the page has a sentence for: held to the gateway's own lists by board-fill.contract.test.ts. */
export const FILL_LEFT_REASONS = ["NO_FREE_START", "NO_ROOM", "JUDGE", "TIME", "LOCK_NO_ROOM", "BLOCK", "NO_TEACHER"] as const;
export type FillLeftReason = (typeof FILL_LEFT_REASONS)[number];

export interface FillLeft extends FillBrickView {
  reason: FillLeftReason;
  /** With the reason TIME only: the brick was tried, and the time ran out before the rest of its starts were. Absent for a brick the time ran out before it was begun on. */
  tried?: boolean;
}

/** A lesson that stands and is moved to make room for a brick ("får flytta"): where it stood and where it goes, and the brick it is moved for. Ids only; the page finds the names. */
export interface FillMoved {
  lessonId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  forBrick: string;
  from: { dayOfWeek: number; startMinutes: number; endMinutes: number; roomId: string | null };
  to: { dayOfWeek: number; startMinutes: number; endMinutes: number; roomId: string | null };
}

/** The most bricks one proposal holds, which is the most lessons one Ta in lays (src/board-fill/dto/fill.dto.ts: what the 120 s of a Ta in hold when a statement takes 20 ms to the database and back). */
export const FILL_MAX_BRICKS = 80;

/** The choice "får flytta" and its cap: the most lessons that stand that a Ta in may move (FillMayMoveDto; the gateway's own most is FILL_MAX_MOVED). */
export const FILL_MAY_MOVE_DEFAULT = 5;
export const FILL_MAY_MOVE_MAX = 30;

export interface FillProposal {
  academicYearId: string;
  answeredBy: "FILL";
  /** The grundschema the proposal was made on; Ta in gives it back. */
  basis: string;
  asked: number;
  placed: FillPlaced[];
  left: FillLeft[];
  /** The lessons the proposal moves to make room for bricks: none unless "får flytta" was asked for, and then at most the cap. */
  moved: FillMoved[];
  /** The time ran out before every brick was begun. */
  truncated: boolean;
  /**
   * The classes, among those the bricks reach, that have no lunch break on a weekday already, over the locked lessons the school has: Generera is refused for them
   * whatever the proposal lays. Absent from an older gateway.
   */
  classesWithoutBreak?: Array<{ className: string; dayOfWeek: number; periodFrom?: string; periodTo?: string }>;
}

export interface FillApplied {
  academicYearId: string;
  versionId: string;
  laid: Array<{ key: string; lessonId: string; created: boolean; noRoom: boolean }>;
  /** The lessons that stood and were moved to make room, in the order they were written. Absent from a gateway older than "får flytta". */
  moved?: string[];
}

export interface FillRequest {
  academicYearId: string;
  scope: FillScope;
  studentGroupId?: string;
  gradeLevel?: number;
  /** The choice "får flytta", with its cap. Absent: nothing that stands is moved. */
  mayMove?: { max: number };
}

/** The proposal, or null for an answer that is not the gateway's (a proxy's page, an older gateway's body). */
export async function proposeFill(request: FillRequest, signal?: AbortSignal): Promise<FillProposal | null> {
  const answer = await api.post<FillProposal>("/api/v1/board-fill/propose", request, signal);
  return answer && typeof answer.basis === "string" && Array.isArray(answer.placed) && Array.isArray(answer.left) ? answer : null;
}

/** The gateway takes a version name of at most this many characters (FillApplyDto.versionName). */
export const FILL_VERSION_NAME_MAX = 80;

/**
 * "Ta in": the proposal as it was read, with the basis it was made on. `versionName` names the version saved before the first lesson is written, so that
 * Versioner says what it was a version before ("Före påfyllning: 7A") and not only "Före påfyllning"; the gateway names it so itself when none is given.
 */
export function applyFill(proposal: FillProposal, versionName?: string): Promise<FillApplied> {
  const name = versionName?.trim().slice(0, FILL_VERSION_NAME_MAX);
  return api.post<FillApplied>("/api/v1/board-fill/apply", {
    academicYearId: proposal.academicYearId,
    basis: proposal.basis,
    items: proposal.placed.map((entry) => {
      // The lessons moved for this brick go with it: the gateway writes them first, to the place the proposal found.
      const moves = (proposal.moved ?? []).filter((move) => move.forBrick === entry.key);
      return {
        key: entry.key,
        dayOfWeek: entry.dayOfWeek,
        startTime: clockOf(entry.startMinutes),
        roomId: entry.roomId,
        ...(moves.length > 0
          ? {
              moves: moves.map((move) => ({
                lessonId: move.lessonId,
                dayOfWeek: move.to.dayOfWeek,
                startTime: clockOf(move.to.startMinutes),
                // The room is named only when the move changes it.
                ...(move.to.roomId !== null && move.to.roomId !== move.from.roomId ? { roomId: move.to.roomId } : {}),
              })),
            }
          : {}),
      };
    }),
    ...(name ? { versionName: name } : {}),
  });
}

/** What the restore of a version answers (src/calendar/schedule-versions.service.ts). */
export interface FillUndone {
  restoredLessons: number;
  /** The version the restore saved before it replaced the schedule: the way back from the Ångra. */
  safetyVersionId: string;
  /** In Direkt, for a year with published lessons: what the restore did to them (src/calendar/restore-calendar.ts). Absent in Utkast and for a year with nothing published. */
  calendar?: { removed: number; moved?: number; told?: number };
}

/**
 * The Ångra of a Ta in: the version saved before it, restored. A restore replaces the year's grundschema as the version had it, so what anybody else changed
 * after the Ta in goes with it; the restore saves a version of its own first (`safetyVersionId`), and the toast that offers it is up for a few seconds only.
 */
export function undoFill(versionId: string, confirmHandChanged?: number): Promise<FillUndone> {
  return api.post<FillUndone>(`/api/v1/schedule-versions/${versionId}/restore`, confirmHandChanged === undefined ? {} : { confirmHandChanged });
}

/**
 * The second question of a restore in Direkt (E9, 409 `RESTORE_LOSES_HAND_WORK`): the restore would take published lessons somebody has worked on (a substitute, another
 * room, a note, a lesson log, a moved pupil, a decision about an absence), and the gateway asks for the number back before it does. The same code and parameters as
 * Versioner's restore (components/schedule/versions-dialog.tsx).
 */
export const RESTORE_LOSES_HAND_WORK = "RESTORE_LOSES_HAND_WORK";
export interface HandWork {
  removed: number;
  moved: number;
  handChanged: number;
  /** Of `handChanged`, the rows that stay and let go of a pupil's move (g531 L-5); left out by a gateway from before it (lib/hand-work-words.ts reads that as it was). */
  lapsed?: number;
}
export function handWorkOf(error: unknown): HandWork | null {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== RESTORE_LOSES_HAND_WORK) return null;
  const params = error.params ?? {};
  return {
    removed: Number(params["removed"] ?? 0),
    moved: Number(params["moved"] ?? 0),
    handChanged: Number(params["handChanged"] ?? 0),
    ...(params["lapsed"] === undefined ? {} : { lapsed: Number(params["lapsed"]) }),
  };
}

/** "HH:MM" of a minute of the day. */
export function clockOf(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** The codes the gateway answers with that the page words itself. */
export const BOARD_FILL_STALE = "BOARD_FILL_STALE";
export const MASTER_LESSON_REFUSED = "MASTER_LESSON_REFUSED";
export const BOARD_ROOM_NOT_ALLOWED = "BOARD_ROOM_NOT_ALLOWED";

/** What a refused "Ta in" is, for the dialog to say and to offer the way on. */
export type FillFailure =
  /** The grundschema is not the one the proposal was made on: ask again. */
  | { kind: "STALE" }
  /** The judge refused a time it let through when the proposal was made (somebody laid something since): ask again. */
  | { kind: "REFUSED" }
  /**
   * No answer came: the connection broke, or the edge gave up (502, 504) over a transaction that runs on. The write may have landed, and a second Ta in on
   * the same proposal would then be refused as stale, with "nothing was written" said of a schedule that has the lessons. Every other refusal is the
   * gateway's answer and rolled the write back.
   */
  | { kind: "UNKNOWN" }
  | { kind: "OTHER" };

export function fillFailureOf(error: unknown): FillFailure {
  if (!(error instanceof ApiError)) return { kind: "OTHER" };
  if (error.code === BOARD_FILL_STALE) return { kind: "STALE" };
  if (error.code === MASTER_LESSON_REFUSED || error.code === BOARD_ROOM_NOT_ALLOWED) return { kind: "REFUSED" };
  if (error.status === 0 || error.status === 502 || error.status === 504) return { kind: "UNKNOWN" };
  return { kind: "OTHER" };
}

/**
 * What the answer says in numbers, for the sentence "Lade 31 av 36. Ingenting annat flyttades.": how many were laid of how many were asked
 * about, and how many were left for each reason.
 */
export type FillShownReason = FillLeftReason | "TIME_TRIED" | "OTHER";

export function fillFigures(proposal: FillProposal): { laid: number; asked: number; left: number; byReason: Partial<Record<FillShownReason, number>> } {
  const byReason: Partial<Record<FillShownReason, number>> = {};
  for (const entry of proposal.left) {
    // A reason a newer gateway gave that this page has no sentence for is counted as "OTHER", so that every brick left is counted somewhere. A brick the time ran out on after it
    // had been tried is a reason of its own for the reader (TIME_TRIED): "not tried" is not what is true of it (g536 L-6).
    const reason: FillShownReason = entry.reason === "TIME" && entry.tried === true ? "TIME_TRIED" : (FILL_LEFT_REASONS as readonly string[]).includes(entry.reason) ? entry.reason : "OTHER";
    byReason[reason] = (byReason[reason] ?? 0) + 1;
  }
  return { laid: proposal.placed.length, asked: proposal.asked, left: proposal.left.length, byReason };
}
