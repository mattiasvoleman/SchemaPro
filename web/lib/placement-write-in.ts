import type { StaffingWarning } from "@/lib/types";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { REQUIREMENT_PLACEMENTS_KEY } from "@/lib/requirement-placements";

/*
 * SKRIV IN FÖRLÄGGNINGARNA (E4b), the web's half: what a write of the year's förläggningar to the grundschema would do (GET), and the write (POST). The gateway's
 * side is src/requirement-placements/placement-write-in.* (the service says what is written, replaced and left, and why).
 *
 * Kept in a module of its own, fetched with the dialog the first time somebody presses the button: the week of förläggningar has no bytes to spare (components/placements/write-in-dialog.tsx).
 */

/** Why a förläggning was left: the week does not hold it (or the generator would not take its room), it leaves the room to the engine, it is a parallel block's, or its lesson is on the tray (parkeringen). */
export type WriteInReason = "REFUSED" | "NO_ROOM" | "BLOCK" | "PARKED";

/** A förläggning left, as the gateway names it. `verdict` is the week's verdict for REFUSED, in the words a row of the board has it (reason and params). */
export interface WriteInNotWritten {
  rowId: string;
  requirementId?: string;
  blockId?: string;
  reason: WriteInReason;
  verdict?: { reason?: string; params?: Record<string, unknown> };
}

/** The answer of the preview and of the write: GET and POST answer the same shape; `preview` says which it was. */
export interface WriteInAnswer {
  academicYearId: string;
  preview: boolean;
  lessonsWritten: number;
  lessonsReplaced: number;
  calendarLessonsRemoved: number;
  postsWritten: number;
  notWritten: WriteInNotWritten[];
  /** The version taken before anything was replaced, to put back; null for a preview and for a write that changed nothing. */
  safetyVersionId: string | null;
  /** The class-days the written lessons leave with no lunch break, which had one before (LUNCH_BREAK_TAKEN): absent when none, and in a preview. */
  warnings?: StaffingWarning[];
}

/** The key of one year's preview, under a prefix of its own so that a write can drop it. */
export const WRITE_IN_KEY = ["placement-write-in"] as const;
export const writeInKey = (academicYearId: string) => [...WRITE_IN_KEY, academicYearId] as const;

/** What a write would do now, written nowhere. A read every administrator may make. */
export function fetchWriteInPreview(academicYearId: string): Promise<WriteInAnswer> {
  return api.get<WriteInAnswer>(`/api/v1/placement-write-in?academicYearId=${encodeURIComponent(academicYearId)}`);
}

/**
 * Writes them. 409 SCHEDULE_BUSY while the year is being rewritten by something else, 409 DIRECT_REACH_UNANSWERED (in Direkt, when the write reaches published lessons and the school has not
 * answered the question: nothing is written, and the page asks it, lib/direct-reach.ts), and a refusal rolls the write back whole.
 */
export function writeIn(academicYearId: string): Promise<WriteInAnswer> {
  return api.post<WriteInAnswer>("/api/v1/placement-write-in", { academicYearId });
}

/** How long the gateway counts a Generera job as running (GENERATE_JOB_WINDOW_MS): an older PENDING or RUNNING one has lost its process. */
export const GENERATE_RUNNING_MS = 15 * 60 * 1000;

/**
 * Whether a Generera run of the year is going now. A write does not stop one, and the run then saves nothing (409 GENERATE_STALE: the grundschema it was made from has changed), which the
 * dialog says before the press.
 */
export async function fetchGenerateRunning(academicYearId: string): Promise<boolean> {
  const jobs = await api.get<Array<{ status: string; createdAt: string }>>(`/api/v1/optimization/jobs?academicYearId=${encodeURIComponent(academicYearId)}`);
  return Array.isArray(jobs) && jobs.some((job) => (job.status === "PENDING" || job.status === "RUNNING") && Date.now() - Date.parse(job.createdAt) < GENERATE_RUNNING_MS);
}

/**
 * After a write: the week of förläggningar (the board and every post's rows sit under REQUIREMENT_PLACEMENTS_KEY), the preview, and what reads the grundschema (its lessons, the calendar's days, a
 * teacher's absence lessons and a single lesson, which a sweep of the calendar leaves out of date as it does after a swap, and the versions, one of which is the restore point the write took) are read again.
 */
export async function invalidateAfterWriteIn(client: QueryClient): Promise<void> {
  await Promise.all(
    [REQUIREMENT_PLACEMENTS_KEY, WRITE_IN_KEY, ["masterLessons"], ["calendarLessons"], ["dayLessons"], ["teacherLessons"], ["teacherAbsenceLessons"], ["lesson"], ["scheduleVersions"], ["boardTray"]].map((queryKey) =>
      client.invalidateQueries({ queryKey }),
    ),
  );
}
