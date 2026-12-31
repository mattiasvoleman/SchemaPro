import type { StaffingWarning } from "@/lib/types";
import { api, ApiError } from "@/lib/api";

/*
 * LÄGG DET SOM GÅR, AS THE PAGE READS IT (E7a).
 *
 * POST /api/v1/board-fill/propose (src/board-fill/) lays the bricks of Att lägga that were asked for (a class, a year or the school) one at a time on the
 * best free time each has, with a room, and answers how many fitted and why each of the others was not laid. It writes nothing. POST /api/v1/board-fill/apply
 * ("Ta in") writes the proposal as locked lessons after a version. The judge is the gateway's: nothing here decides what may stand, it says what the gateway
 * answered. And "går inte" is not a word of this answer: a brick that was not laid is "not laid by this", and only the engine can prove that it cannot be.
 */

export type FillScope = "BRICKS" | "CLASS" | "GRADE" | "SCHOOL";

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
  /** The parallel block the lesson was laid in a card of: its block's lessons are taken in together or not at all. Absent for a lesson of no block. */
  blockId?: string;
}

/** The reasons the gateway leaves a brick for that the page has a sentence for: held to the gateway's own lists by board-fill.contract.test.ts. */
export const FILL_LEFT_REASONS = ["NO_FREE_START", "NO_ROOM", "JUDGE", "TIME", "LOCK_NO_ROOM", "BLOCK", "NO_TEACHER"] as const;
export type FillLeftReason = (typeof FILL_LEFT_REASONS)[number];

/** The board rules `stoppedBy` names that the page has words for (the gateway's HardCode without CLASH; board-fill.contract.test.ts). */
export const FILL_STOPPING_RULES = ["FRAME", "LUNCH", "GRADE_RULE", "RAST", "DAY_CAP", "RAST_BEFORE", "OTHER_SCHOOL", "DISTRIBUTION", "TEACHER_DAY_MINUTES", "TEACHER_DAYS", "TEACHER_LUNCH", "TEACHER_DAILY_REST", "PLACEMENT"] as const;
export type FillStoppingRule = (typeof FILL_STOPPING_RULES)[number];

/** The rules of a left brick the page has a word for: a newer gateway's rule is left out and not said as a key. */
export const stoppingRulesOf = (entry: { stoppedBy?: string[] }): FillStoppingRule[] =>
  (entry.stoppedBy ?? []).filter((rule): rule is FillStoppingRule => (FILL_STOPPING_RULES as readonly string[]).includes(rule));

export interface FillLeft extends FillBrickView {
  reason: FillLeftReason;
  /** With the reason TIME only: the brick was tried, and the time ran out before the rest of its starts were. Absent for a brick the time ran out before it was begun on. */
  tried?: boolean;
  /** With the reason NO_FREE_START: the rules that shut the times the teacher and the classes are free at, the one that shuts most first (FILL_STOPPING_RULES). */
  stoppedBy?: string[];
  /** With a reason a move can help against: the times of the week the fewest lessons hold, and what each of them holds (E15). Absent when a rule shuts every time, nothing holds any, or from an older gateway. */
  inTheWay?: FillBlockedTime[];
}

/** The most lessons the gateway's chain moves for one brick (FILL_CHAIN_MOVES in src/board-fill/fill-move.ts, held by board-fill.contract.test.ts). */
export const FILL_CHAIN_MOVES = 2;

/** A lesson that holds a time a left brick might stand at (src/board-fill/fill-blockers.ts). */
export interface FillBlocker {
  /** Null for a brick of this proposal, which stands nowhere yet. */
  lessonId: string | null;
  subjectId: string;
  studentGroupId: string;
  what: "TEACHER" | "ROOM" | "CLASS";
  locked: boolean;
}

export interface FillBlockedTime {
  dayOfWeek: number;
  startMinutes: number;
  by: FillBlocker[];
}

/**
 * The left bricks that have a time only locked lessons hold, split by whether the lessons of that time are all among `releasable` (the lessons the dialog's rounds laid, which it can
 * unlock): a chain moves no locked lesson, so these are the bricks an unlock opens a way for.
 */
export function heldByLocks(left: readonly FillLeft[], releasable: ReadonlySet<string>): { ofRounds: number; others: number } {
  let ofRounds = 0;
  let others = 0;
  for (const entry of left) {
    // Only a time the chain could move after an unlock: it moves at most FILL_CHAIN_MOVES lessons (src/board-fill/fill-move.ts), so a time held by more is no time an unlock opens.
    const locked = (entry.inTheWay ?? []).filter((time) => time.by.length <= FILL_CHAIN_MOVES && time.by.every((blocker) => blocker.locked && blocker.lessonId !== null));
    if (locked.some((time) => time.by.every((blocker) => releasable.has(blocker.lessonId!)))) ofRounds += 1;
    else if (locked.length > 0) others += 1;
  }
  return { ofRounds, others };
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
export const FILL_MAX_BRICKS = 160;

/** The choice "får flytta" and its cap: the most lessons that stand that a Ta in may move (FillMayMoveDto; the gateway's own most is FILL_MAX_MOVED). */
export const FILL_MAY_MOVE_DEFAULT = 5;
export const FILL_MAY_MOVE_MAX = 30;

export interface FillProposal {
  academicYearId: string;
  /** Who answered: the fill, which proves nothing, or the engine (Fråga motorn) whose answer, laid and passed by the judge, is taken in the same way. */
  answeredBy: "FILL" | "ENGINE";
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
  classesWithoutBreak?: Array<{ className: string; dayOfWeek: number; also?: string; periodFrom?: string; periodTo?: string }>;
}

export interface FillApplied {
  academicYearId: string;
  versionId: string;
  laid: Array<{ key: string; lessonId: string; created: boolean; noRoom: boolean }>;
  /** The year's grundschema as the Ta in left it, sent back by its Ångra. Absent from a gateway before E7c. */
  after?: string;
  /** The lessons that stood and were moved to make room, in the order they were written. Absent from a gateway older than "får flytta". */
  moved?: string[];
  /** What a hand is told of the lessons this moved in the published calendar (PARKED_ROWS_MET), in Direkt. Absent from an older gateway. */
  warnings?: StaffingWarning[];
}

/** What a hand-over answers (src/board-fill/fill-release.service.ts, FillReleaseResult). */
export interface FillReleased {
  academicYearId: string;
  /** The version saved before the write; null when nothing was handed over. */
  versionId: string | null;
  /** The lessons handed over now, and the ones that were the machine's and unlocked already. */
  released: number;
  already: number;
  /** The lessons left as they were (on the tray, from a förläggning, with an exemption, with other classes or named pupils, or sharing its post's weeks with another lesson). */
  kept: Array<{ lessonId: string; reason: string }>;
  /** What this left the year as: the Ångra of the round before it restores only while the year still holds this. */
  after: string;
}

/**
 * "Lås upp omgången" (E13): the lessons a Ta in laid or moved, handed to the engine as its own: unlocked, and the machine's, so that Generera can start from them
 * ("Årets grundschema som det är") instead of holding them fast. After a version, in one transaction; nothing moves.
 */
export function releaseFill(academicYearId: string, lessonIds: readonly string[], versionName?: string): Promise<FillReleased> {
  const name = versionName?.trim().slice(0, FILL_VERSION_NAME_MAX);
  return api.post<FillReleased>("/api/v1/board-fill/release", { academicYearId, lessonIds: [...lessonIds], ...(name ? { versionName: name } : {}) });
}

/** The reasons a brick that was left is one that "får flytta" may make room for (src/board-fill/fill-move.ts, MOVABLE_REASONS): held to the gateway's list by board-fill.contract.test.ts. */
export const FILL_MOVABLE_REASONS: readonly FillLeftReason[] = ["NO_FREE_START", "NO_ROOM", "JUDGE"];

/**
 * A brick named as the tray names it, from the key an answer gives it (`postId|teacherId or -|minutes|nth`, src/board-fill/brick-key.ts): what a question about chosen bricks
 * (scope BRICKS) takes. Null for a key that is not one.
 */
export function brickRefOfKey(key: string): { postId: string; teacherId: string | null; minutes: number; nth: number } | null {
  const [postId, teacher, minutes, nth, ...rest] = key.split("|");
  if (!postId || !teacher || rest.length > 0) return null;
  const length = Number(minutes);
  const index = Number(nth);
  if (!Number.isInteger(length) || length <= 0 || !Number.isInteger(index) || index <= 0) return null;
  return { postId, teacherId: teacher === "-" ? null : teacher, minutes: length, nth: index };
}

export interface FillRequest {
  academicYearId: string;
  scope: FillScope;
  /** BRICKS: the bricks marked in Att lägga, named as the tray names them (src/board-fill/dto/fill.dto.ts, FillBrickRefDto). */
  bricks?: Array<{ postId: string; teacherId: string | null; minutes: number; nth: number }>;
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
  /** In Direkt, in every restore (with zeros for a year with nothing published): what the restore did to the published lessons (src/calendar/restore-calendar.ts). Absent in Utkast, where nothing is published until the school publishes (g534 L-4). */
  calendar?: { removed: number; moved?: number; told?: number };
}

/**
 * The Ångra of a Ta in: the version saved before it, restored. A restore replaces the year's grundschema as the version had it, so with `expectedState` (what the
 * Ta in answered as `after`) the gateway restores only while the year still holds what the Ta in left, and refuses with 409 RESTORE_CHANGED_SINCE otherwise: the
 * toast offers it for some seconds, but a round's Ångra stays in the dialog while it is open, and nothing done since may go without a word. The restore saves a
 * version of its own first (`safetyVersionId`).
 */
export function undoFill(versionId: string, confirmHandChanged?: number, expectedState?: string): Promise<FillUndone> {
  return api.post<FillUndone>(`/api/v1/schedule-versions/${versionId}/restore`, {
    ...(confirmHandChanged === undefined ? {} : { confirmHandChanged }),
    ...(expectedState === undefined ? {} : { expectedState }),
  });
}

export const RESTORE_CHANGED_SINCE = "RESTORE_CHANGED_SINCE";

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
  /** The grundschema is not the one the proposal was made on: ask again. `rules`: the lessons are, and a rule, a rast or a class list is not. */
  | { kind: "STALE"; rules?: true }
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
  if (error.code === BOARD_FILL_STALE) return error.params?.["reason"] === "RULES" ? { kind: "STALE", rules: true } : { kind: "STALE" };
  if (error.code === MASTER_LESSON_REFUSED || error.code === BOARD_ROOM_NOT_ALLOWED) return { kind: "REFUSED" };
  if (error.status === 0 || error.status === 502 || error.status === 504) return { kind: "UNKNOWN" };
  return { kind: "OTHER" };
}

/**
 * What the answer says in numbers, for the sentence "Lade 31 av 36. Ingenting annat flyttades.": how many were laid of how many were asked
 * about, and how many were left for each reason.
 */
export type FillShownReason = FillLeftReason | "TIME_TRIED" | "OTHER";

/**
 * The reason a brick that was left is shown under, by the count and by the list alike (g715 F8). A reason a newer gateway gave that this page has no sentence for is "OTHER", so that every brick left is
 * counted and listed somewhere. A brick the time ran out on after it had been tried is a reason of its own for the reader (TIME_TRIED): "not tried" is not what is true of it (g536 L-6).
 */
export function shownReasonOf(entry: { reason: string; tried?: boolean }): FillShownReason {
  return entry.reason === "TIME" && entry.tried === true ? "TIME_TRIED" : (FILL_LEFT_REASONS as readonly string[]).includes(entry.reason) ? (entry.reason as FillLeftReason) : "OTHER";
}

export function fillFigures(proposal: FillProposal): { laid: number; asked: number; left: number; byReason: Partial<Record<FillShownReason, number>> } {
  const byReason: Partial<Record<FillShownReason, number>> = {};
  for (const entry of proposal.left) {
    const reason = shownReasonOf(entry);
    byReason[reason] = (byReason[reason] ?? 0) + 1;
  }
  return { laid: proposal.placed.length, asked: proposal.asked, left: proposal.left.length, byReason };
}

/*
 * FRÅGA MOTORN (E7b): the same bricks asked of the engine as ONE question with every other lesson held where it stands. POST /api/v1/board-fill/ask-engine answers LAID (a proposal the judge has
 * let through, taken in by the same Ta in), IMPOSSIBLE (proved, with the lessons in the way named) or UNDECIDED (the engine ran out of its 20 seconds: nothing is proved, and the page never says
 * "går inte" of it). Nothing is written, and no lesson that stands is moved.
 */

/**
 * The most bricks a question is about (the gateway's FILL_ASK_MAX_BRICKS, never more than Ta in takes in). And the number over which the page says before it asks that the answer may take the engine's
 * whole time. Held to the gateway's by board-fill.contract.test.ts.
 */
export const ASK_MAX_BRICKS = 80;
export const ASK_WARN_BRICKS = 30;
/** The engine's own time for a question, in seconds. */
export const ASK_SECONDS = 20;

export const ASK_OUTCOMES = ["LAID", "IMPOSSIBLE", "UNDECIDED"] as const;
export type AskOutcome = (typeof ASK_OUTCOMES)[number];

/** A lesson that stands that the engine's proof names as in the way, or a brick the question holds where the proposal put it (`brickKey`). Ids only; the page finds the names. */
export interface AskBlocker {
  lessonId: string | null;
  brickKey?: string;
  studentGroupId: string;
  subjectId: string;
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
}

/** A line of the engine's proof that is no lesson that stands, as the gateway sends a refusal's lines (stored-conflicts.ts conflictView): the code and values the sentence is made of, and the engine's English. */
export interface AskConflict {
  category?: string;
  code?: string;
  params?: Record<string, string | number>;
  message: string;
  resourceNames: string[];
}

/** What the judge said of a place the engine laid, as it says it of a hand edit: the code of the refusal and its values. */
export interface AskRefusal {
  brick: FillBrickView;
  refusals: Array<{ reason: string; params: Record<string, unknown> }>;
}

export interface AskAnswer {
  academicYearId: string;
  answeredBy: "ENGINE";
  outcome: AskOutcome;
  status: string;
  basis: string;
  asked: number;
  /** LAID: the bricks the engine laid that the judge let through. */
  placed: FillPlaced[];
  left: FillLeft[];
  refused: AskRefusal[];
  /** Bricks that could not be given a place in the question: left as they were. */
  notAsked: Array<{ brick: FillBrickView; reason: string }>;
  blockers: AskBlocker[];
  /** IMPOSSIBLE: the lines of the proof that are no lesson that stands (a teacher closed that hour, a subject twice a day, no room to give), as a refusal of Generera's has them: the engine's sentence by its code. */
  conflicts: AskConflict[];
  /** The bricks of the question that were held where a proposal put them. */
  holding: string[];
  /**
   * `held`: the lessons that stand and are held as a pin of their post. `fixed`: the ones that cannot be held that way (a teacher for each lesson, the school's own pins, no post or no
   * place of that length in the week) and are kept as locks in the question instead, and `fixedBy` says why.
   */
  stats: { elapsedMs: number; engineMs: number; held: number; fixed: number; fixedBy: Record<string, number> };
}

/** A brick of a proposal that the question holds where the proposal put it. */
export interface AskHold {
  key: string;
  dayOfWeek: number;
  startTime: string;
  roomId: string | null;
}

export interface AskRequest {
  academicYearId: string;
  scope: FillScope;
  studentGroupId?: string;
  gradeLevel?: number;
  hold?: AskHold[];
  /** The `basis` of the proposal `hold` comes from: a held place is a place of that week, and the gateway refuses the question as Ta in does when the grundschema has moved since. */
  basis?: string;
  /** The page's own name for the question (a uuid): Avbryt asks the gateway to let go of it by this (cancelAsk). Sent in the query, which a gateway before the field ignores. */
  askId?: string;
}

/** The answer, or null for one that is not the gateway's (a proxy's page, an older gateway's body). */
export async function askEngine(request: AskRequest, signal?: AbortSignal): Promise<AskAnswer | null> {
  const { askId, ...body } = request;
  const answer = await api.post<AskAnswer>(`/api/v1/board-fill/ask-engine${askId === undefined ? "" : `?askId=${encodeURIComponent(askId)}`}`, body, signal);
  if (!(answer && answer.answeredBy === "ENGINE" && (ASK_OUTCOMES as readonly string[]).includes(answer.outcome) && typeof answer.basis === "string" && Array.isArray(answer.placed))) return null;
  // The lines of the proof are read as a list: an answer that has none (a gateway older than the field) has an empty one, and the dialog never meets `undefined`.
  return Array.isArray(answer.conflicts) ? answer : ({ ...answer, conflicts: [] } as AskAnswer);
}

/**
 * Avbryt's own call: lets go of the question with this id on the gateway, for a road on which the closed connection does not reach it (g747). Nothing is said when it fails: a gateway before the route
 * answers 404, and the closed connection is then what there is.
 */
export async function cancelAsk(askId: string): Promise<void> {
  await api.delete(`/api/v1/board-fill/ask-engine/${encodeURIComponent(askId)}`).catch(() => undefined);
}

/** What a question the gateway refused is, for the dialog to say. */
export const BOARD_FILL_ASK_TOO_MANY = "BOARD_FILL_ASK_TOO_MANY";
export const BOARD_FILL_ASK_BUSY = "BOARD_FILL_ASK_BUSY";
export const BOARD_FILL_ASK_CANNOT_HOLD = "BOARD_FILL_ASK_CANNOT_HOLD";
export const BOARD_FILL_ASK_WEEK_REFUSED = "BOARD_FILL_ASK_WEEK_REFUSED";
export const BOARD_FILL_ASK_ENGINE_FAULT = "BOARD_FILL_ASK_ENGINE_FAULT";

/** Why the gateway would not hold the lessons that stand for the question (the `reason` of BOARD_FILL_ASK_CANNOT_HOLD), the ones it has a sentence for and "OTHER" for any it does not. */
export const ASK_CANNOT_HOLD_REASONS = ["LUNCH", "REFUSED", "PROPOSAL", "DOES_NOT_SETTLE"] as const;
export type AskCannotHoldReason = (typeof ASK_CANNOT_HOLD_REASONS)[number] | "OTHER";

/** The engine's refusal of a week whose locks leave a class no lunch break: the one the gateway counts itself, before the engine is asked. */
export const LUNCH_REFUSAL = "LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK";

export type AskFailure =
  | { kind: "STALE" }
  | { kind: "BUSY"; reason: "GENERATE" | "ANOTHER_QUESTION" }
  | { kind: "TOO_MANY"; asked: number; max: number }
  | { kind: "CANNOT_HOLD"; reason: AskCannotHoldReason; lessons: number; className: string; dayOfWeek: number; named: string; refusal: string }
  | { kind: "WEEK_REFUSED"; lunch: boolean; className: string; dayOfWeek: number }
  | { kind: "ENGINE_FAULT" }
  | { kind: "OTHER" };

export function askFailureOf(error: unknown): AskFailure {
  if (!(error instanceof ApiError)) return { kind: "OTHER" };
  const params = (error.params ?? {}) as Record<string, unknown>;
  if (error.code === BOARD_FILL_STALE) return { kind: "STALE" };
  if (error.code === BOARD_FILL_ASK_BUSY) return { kind: "BUSY", reason: params["reason"] === "GENERATE" ? "GENERATE" : "ANOTHER_QUESTION" };
  if (error.code === BOARD_FILL_ASK_TOO_MANY) return { kind: "TOO_MANY", asked: Number(params["asked"]) || 0, max: Number(params["max"]) || ASK_MAX_BRICKS };
  if (error.code === BOARD_FILL_ASK_CANNOT_HOLD) {
    const reason = (ASK_CANNOT_HOLD_REASONS as readonly string[]).includes(String(params["reason"])) ? (params["reason"] as AskCannotHoldReason) : "OTHER";
    return {
      kind: "CANNOT_HOLD",
      reason,
      lessons: Number(params["lessons"]) || 0,
      className: typeof params["className"] === "string" ? params["className"] : "",
      dayOfWeek: Number(params["dayOfWeek"]) || 0,
      named: typeof params["named"] === "string" ? params["named"] : "",
      refusal: typeof params["refusal"] === "string" ? params["refusal"] : "",
    };
  }
  if (error.code === BOARD_FILL_ASK_WEEK_REFUSED) {
    return { kind: "WEEK_REFUSED", lunch: params["refusal"] === LUNCH_REFUSAL, className: typeof params["className"] === "string" ? params["className"] : "", dayOfWeek: Number(params["dayOfWeek"]) || 0 };
  }
  if (error.code === BOARD_FILL_ASK_ENGINE_FAULT) return { kind: "ENGINE_FAULT" };
  return { kind: "OTHER" };
}

/**
 * The proposal a laid answer is, for the dialog's own Ta in: the bricks the question held (what the fill laid) and the bricks the engine laid, in one list, and what the engine could not lay
 * or the judge refused as the bricks left. `held` is the fill's proposal the question held bricks of, when it did.
 */
export function proposalOfAnswer(answer: AskAnswer, held?: FillProposal | null): FillProposal {
  const heldPlaced = (held?.placed ?? []).filter((entry) => answer.holding.includes(entry.key));
  return {
    academicYearId: answer.academicYearId,
    answeredBy: "ENGINE",
    basis: answer.basis,
    // `asked` is every brick of the scope the question was about, the held ones included.
    asked: answer.asked,
    placed: [...heldPlaced, ...answer.placed],
    left: [...answer.left, ...answer.refused.map((entry) => ({ ...entry.brick, reason: "JUDGE" as const }))],
    moved: [],
    truncated: false,
  };
}
