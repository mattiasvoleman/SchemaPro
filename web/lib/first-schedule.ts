import { api } from "@/lib/api";

/*
 * LÄGG ETT FÖRSTA SCHEMA (F1c): what the board knows of a run. The run is the gateway's (src/first-schedule); this is its read, its four buttons and what the panel says of
 * it. The types are the gateway's answer written out here (first-schedule.service.ts `FirstScheduleView`, first-schedule.steps.ts `Leftover`); first-schedule.contract.test.ts
 * holds them to it.
 */

export type RunStatus = "PENDING" | "RUNNING" | "STOPPING" | "SUCCEEDED" | "STOPPED" | "FAILED";
export type RunPhase = "ENGINE" | "ROUNDS" | "PASSES" | "ROOM" | "AGAIN" | "CLASSROOMS";

export interface Leftover {
  postId: string;
  studentGroupId: string;
  subjectId: string;
  reason: string;
  count: number;
  /** With NO_FREE_START: the rules that shut the free times (FILL_STOPPING_RULES, lib/board-fill.ts). */
  stoppedBy?: string[];
  /** Every lesson is of a parallel block's card: no brick of their own. Absent where one has. */
  card?: boolean;
}

export interface FirstScheduleRun {
  id: string;
  academicYearId: string;
  status: RunStatus;
  mayMoveStanding: boolean;
  attempt: number;
  phase: RunPhase | null;
  pass: number;
  round: number;
  rounds: number;
  roundGrade: number | null;
  total: number;
  /** The lessons on the board, whoever laid them; `placed` is the run's own. */
  laid: number;
  placed: number;
  moved: number;
  leftover: Leftover[] | null;
  stopReason: string | null;
  errorCode: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  undoneAt: string | null;
  versionId: string | null;
  startedBy: string | null;
  canContinue: boolean;
  canUndo: boolean;
  changed: { at: string | null; by: string | null } | null;
  /** Something of the year has been published since the run began, so *Ångra allt* takes it out of the calendar too: at once (DIRECT) or at the next publication (DRAFT). */
  publishedSince: "DIRECT" | "DRAFT" | null;
}

export const FIRST_SCHEDULE_KEY = "firstSchedule";
/** The toolbar's button (first-schedule-head.tsx), which the closed panel gives the focus back to. */
export const FIRST_SCHEDULE_BUTTON = "first-schedule-button";
export const firstScheduleKey = (yearId: string) => [FIRST_SCHEDULE_KEY, yearId] as const;

/** How often a going run is read. */
export const POLL_MS = 3000;

export const isActive = (run: Pick<FirstScheduleRun, "status">): boolean => run.status === "PENDING" || run.status === "RUNNING" || run.status === "STOPPING";

const base = "/api/v1/first-schedule";

export const fetchFirstSchedule = (yearId: string): Promise<FirstScheduleRun | null> =>
  api.get<{ run: FirstScheduleRun | null }>(`${base}?academicYearId=${encodeURIComponent(yearId)}`).then((answer) => answer.run);
export const startFirstSchedule = (academicYearId: string, mayMoveStanding: boolean): Promise<{ runId: string }> => api.post(base, { academicYearId, mayMoveStanding });
export const stopFirstSchedule = (runId: string): Promise<void> => api.post(`${base}/${runId}/stop`);
export const continueFirstSchedule = (runId: string): Promise<{ runId: string }> => api.post(`${base}/${runId}/continue`);
/** `confirmHandChanged`: the count a RESTORE_LOSES_HAND_WORK answer gave, sent back to say the hand work may be lost (Direkt). */
export const undoFirstSchedule = (runId: string, confirmHandChanged?: number): Promise<unknown> =>
  api.post(`${base}/${runId}/undo`, confirmHandChanged === undefined ? {} : { confirmHandChanged });

/** What changes when the run has written (or was undone): the board is read again when this does. */
export const boardMark = (run: FirstScheduleRun | null): string =>
  run === null ? "" : [run.id, run.attempt, run.status, run.laid, run.placed, run.moved, run.undoneAt ?? ""].join(":");

/** A run this long ended is no longer shown by itself: the button opens it. */
export const SHOWS_ITSELF_MS = 24 * 60 * 60_000;

export function showsByItself(run: FirstScheduleRun, now: number): boolean {
  if (isActive(run)) return true;
  if (run.undoneAt !== null || run.finishedAt === null) return false;
  return now - Date.parse(run.finishedAt) < SHOWS_ITSELF_MS;
}

/** A closed panel stays closed for that attempt, in this browser: localStorage, and nothing when it may not be used. */
const closedKey = (run: Pick<FirstScheduleRun, "id" | "attempt">) => `firstSchedule.closed.${run.id}.${run.attempt}`;

export function rememberClosed(run: Pick<FirstScheduleRun, "id" | "attempt">): void {
  try {
    window.localStorage.setItem(closedKey(run), "1");
  } catch {
    // Private mode or a full store: the panel opens again next time.
  }
}

export function wasClosed(run: Pick<FirstScheduleRun, "id" | "attempt">): boolean {
  try {
    return window.localStorage.getItem(closedKey(run)) !== null;
  } catch {
    return false;
  }
}

/** The reasons the panel has a sentence for; anything else is said as OTHER. */
export const LEFT_REASONS = [
  "NO_FREE_START",
  "NO_ROOM",
  "JUDGE",
  "LOCK_NO_ROOM",
  "TIME",
  "BLOCK",
  "NO_TEACHER",
  "REFUSED",
  "STANDING_IN_THE_WAY",
  "LOCKED_IN_THE_WAY",
  "BOARD_CHANGED",
  "NOT_TRIED",
] as const;
export type LeftReason = (typeof LEFT_REASONS)[number] | "OTHER";
export const reasonOf = (reason: string): LeftReason => ((LEFT_REASONS as readonly string[]).includes(reason) ? (reason as LeftReason) : "OTHER");

/** One line of what was left: a class and a subject for one reason, with the lessons of all its posts counted. */
export interface LeftRow {
  studentGroupId: string;
  subjectId: string;
  group: string;
  subject: string;
  reason: LeftReason;
  count: number;
  /** The rules of all its posts' lines, each once. */
  stoppedBy?: string[];
  card?: boolean;
}

/** The leftover as the panel lists it: by class, then subject, then reason; a class or subject the page has no name for is left out of the name, not the list. */
export function leftRows(leftover: readonly Leftover[], groupName: (id: string) => string | undefined, subjectName: (id: string) => string | undefined): LeftRow[] {
  const rows = new Map<string, LeftRow>();
  for (const line of leftover) {
    const reason = reasonOf(line.reason);
    const key = `${line.studentGroupId}|${line.subjectId}|${reason}`;
    let row = rows.get(key);
    if (row) row.count += line.count;
    else rows.set(key, (row = { studentGroupId: line.studentGroupId, subjectId: line.subjectId, group: groupName(line.studentGroupId) ?? "?", subject: subjectName(line.subjectId) ?? "?", reason, count: line.count, ...(line.card ? { card: true } : {}) }));
    // One post's lessons in a block and another's outside it, on one row: there is a brick to open.
    if (!line.card) delete row.card;
    if (line.stoppedBy) row.stoppedBy = [...new Set([...(row.stoppedBy ?? []), ...line.stoppedBy])];
  }
  const byName = new Intl.Collator("sv", { numeric: true });
  return [...rows.values()].sort((a, b) => byName.compare(a.group, b.group) || byName.compare(a.subject, b.subject) || a.reason.localeCompare(b.reason));
}

/** "25 dec. 14:05", in the reader's language and the browser's zone. */
export const runInstant = (instant: string, locale: string): string =>
  new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(instant));

/** "14:05:32": when the run was last read, for a panel whose reads fail. */
export const readInstant = (ms: number, locale: string): string =>
  new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(ms));
