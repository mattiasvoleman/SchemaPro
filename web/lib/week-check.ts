import { useMutation } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { generalKey } from "@/lib/api-error-text";

/*
 * Kontrollera veckan: what the engine's quick checks find out about a week
 * BEFORE any timetable is searched for (POST /optimization/week-check). Its
 * own file, beside lib/queries.ts, which is in every route's chunk graph and
 * has nothing to spare. Shared by every page that asks the question: Generera
 * (useWeekCheck) and Förlägg i veckan, which loads this module with import()
 * when somebody presses the button (askWeekCheck).
 *
 * AN `OK` IS NOT "A TIMETABLE EXISTS". The checks can prove a week impossible
 * and say that it is tight; they cannot prove it possible. `skipped` says what
 * did not run, and the panel says it in words (components/schedule/week-check).
 */

export type WeekCheckVerdict = "OK" | "TIGHT" | "IMPOSSIBLE";

/**
 * What the check did not run: the lunch stage always, the question whether the
 * förläggningar are why on an impossible week that carries some, a week load
 * whose seconds ran out (a year without a row is then NOT counted), and the
 * engine itself when every post is hand-placed.
 */
export type WeekCheckSkipped = "LUNCH_STAGE" | "PLACEMENTS_PROBE" | "WEEK_LOAD_DEADLINE" | "ENGINE";

export interface WeekCheckYear {
  /** The year, or null for the entries whose years are unknown. */
  year: number | null;
  demandMinutes: number;
  capacityMinutes: number;
  /** Whole percent, rounded down. */
  percent: number;
  /** Proved above the supply: no timetable exists. */
  over: boolean;
  /**
   * LOWER BOUNDS in whole minutes (M13): what must go out of the year's week, or the frame times offer more, for the bound to fall under the
   * limit for a tight week, and, for a year over its supply, how many minutes of it have no frame time to stand in. Absent or 0 from an
   * engine that does not say: a page then says no figure.
   */
  freeMinutes?: number;
  widenMinutes?: number;
  shortMinutes?: number;
  /** Where a teacher of their own is needed (T1): empty `teachers` for a year with nothing shared, absent from an API or engine that says nothing of it. */
  ownTeacher?: OwnTeacher;
}

/**
 * Per teacher who stands on a teaching group's post of a tight year and on another post: that year's posts, by the school's names (never a teacher's). `otherYear` says
 * the teacher also has a post outside the year; `needsOwn` marks the posts that would need another teacher for none of them to share one.
 */
export interface OwnTeacher {
  needed: number;
  teachers: Array<{ posts: Array<{ id: string; name: string; needsOwn: boolean; sameYear?: boolean; otherYear: boolean }> }>;
}

/** One cause, the way a refused run's rows have it: the same sentences, through the engine catalogue. */
export interface WeekCheckConflict {
  category: string;
  code: string | null;
  message: string;
  params: Record<string, string | number> | null;
  resourceNames?: string[];
}

/** A post a run would lay in full beside lessons it keeps and does not count, since they run other weeks than the post: the lessons with the weeks they share with it. */
export interface BesidePost {
  groupName: string;
  subjectName: string;
  /** `className` only on a lesson filed under another class, which the post's class sits too (samläsning). */
  lessons: Array<{ dayOfWeek: number; startTime: string; endTime: string; recurrence: "ALL_WEEKS" | "ODD_WEEKS" | "EVEN_WEEKS"; from: string | null; to: string | null; className?: string }>;
}

/** A post whose class gets more lessons than it gives, some of them another class's lessons that it sits too (samläsning). */
export interface OverPost {
  groupName: string;
  subjectName: string;
  has: number;
  gives: number;
  shared: Array<{ className: string; dayOfWeek: number; startTime: string; endTime: string }>;
}

/** A post that a lesson of another class answers while none of the post's teachers holds it: its teacher gets that much less to teach. */
export interface OtherTeacherPost {
  groupName: string;
  subjectName: string;
  lessons: Array<{ className: string; dayOfWeek: number; startTime: string; endTime: string }>;
}

/** A post that changes teacher from a date ahead: a run lays the whole year with the teacher it has from then. */
export interface HandoverPost {
  groupName: string;
  subjectName: string;
  /** "YYYY-MM-DD". */
  from: string;
}

export interface WeekCheckResult {
  verdict: WeekCheckVerdict;
  /** The years at or above 85 % of their frame time, heaviest first. A year not here is not said anything of. */
  years: WeekCheckYear[];
  conflicts: {
    summary: string;
    summaryCode: string;
    summaryParams: Record<string, string | number> | null;
    conflicts: WeekCheckConflict[];
  } | null;
  skipped: WeekCheckSkipped[];
  /** Absent when there is none, and from a gateway that does not say. */
  besidePosts?: BesidePost[];
  /** Said, never asked about: it does not stop or question a run. Absent when there is none, and from a gateway that does not say. */
  overPosts?: OverPost[];
  /** Said, never asked about, as `overPosts`. Absent when there is none, and from a gateway that does not say. */
  otherTeacherPosts?: OtherTeacherPost[];
  /** The posts that change teacher after today. Absent when there is none, and from a gateway that does not say. */
  handovers?: HandoverPost[];
  elapsedMs: number;
  /** The gateway's own pre-flight refuses before the engine is asked (a post without a teacher). */
  checkedBy: "ENGINE" | "GATEWAY";
}

/**
 * What a check came to. Never an exception: a check that cannot answer must
 * not stop the run it was asked before, so every failure is an outcome the
 * caller reads.
 */
export type WeekCheckOutcome =
  /**
   * The engine's (or the gateway's) answer. `academicYearId` is the year it is about, so that a follow-up question
   * (what the week would be with teacher choice, components/schedule/week-check-choice.tsx) is asked about the same
   * year without the page having to pass it on.
   */
  | { kind: "result"; result: WeekCheckResult; academicYearId?: string }
  /** The payload itself is refused, in the sentence a Generera is refused with ("locked lessons leave 7A no lunch"). */
  | { kind: "refused"; code: string | null; message: string; params: Record<string, string | number> | null }
  /** No answer: the engine is older than the API, the API older than this page, or something failed. */
  | { kind: "unavailable"; reason: "ENGINE_OLDER" | "ERROR"; message: string };

/**
 * The longest a check is waited for. It answers in a few seconds; the gateway's own wait for the engine is thirty,
 * and a Generera that waits longer than that for a check is held by the one thing that was asked to cost it nothing.
 * A check that has not answered by then is one that cannot (`unavailable`), and the run goes on.
 */
export const WEEK_CHECK_WAIT_MS = 15_000;

/** A signal that ends the wait; none in a browser that has no AbortSignal.timeout, where the check waits as it did. */
function waitOf(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(ms)
    : undefined;
}

/** The gateway's code for an engine that does not know the route yet (deploys are minutes apart). */
export const ENGINE_LACKS_WEEK_CHECK = "ENGINE_LACKS_WEEK_CHECK";

/**
 * Whether the week is one to ask about before a run: tight, impossible, refused by name, one where some weeks would get more lessons than the timplan gives, or
 * one where a post changes teacher ahead.
 */
export function warnsBeforeRun(outcome: WeekCheckOutcome | null | undefined): boolean {
  if (!outcome) return false;
  if (outcome.kind === "refused") return true;
  return (
    outcome.kind === "result" &&
    (outcome.result.verdict !== "OK" || (outcome.result.besidePosts?.length ?? 0) > 0 || (outcome.result.handovers?.length ?? 0) > 0)
  );
}

export function classifyWeekCheckError(error: unknown): WeekCheckOutcome {
  if (error instanceof ApiError) {
    // A refusal of the payload is the 400 Generera gives, with the engine's code
    // and values; the status alone is a malformed request and has no code.
    // The body parser's own coded 400 (a body that is not JSON) is not the engine's refusal of a week: generalKey knows it (g448 L-2). Its other code, an encoding it will not
    // read, comes with 415 and does not get here; generalKey would know it too.
    if (error.status === 400 && error.code && generalKey(error) === null) {
      return { kind: "refused", code: error.code, message: error.message, params: error.params ?? null };
    }
    if (error.code === ENGINE_LACKS_WEEK_CHECK) {
      return { kind: "unavailable", reason: "ENGINE_OLDER", message: error.message };
    }
    // An API that predates the route answers Nest's own 404, "Cannot POST /…" (this page can be deployed first). A 404
    // with another sentence is the gateway saying something is not there ("the läsår does not exist"), which is no
    // function that is coming.
    if (error.status === 404 && /^Cannot POST /.test(error.message)) {
      return { kind: "unavailable", reason: "ENGINE_OLDER", message: error.message };
    }
    return { kind: "unavailable", reason: "ERROR", message: error.message };
  }
  return { kind: "unavailable", reason: "ERROR", message: error instanceof Error ? error.message : "" };
}

/**
 * POST week-check for a year, as an outcome whatever happened: it never throws.
 * A plain function, so that a page near its bundle budget can load this module
 * when somebody asks (Förlägg i veckan) instead of carrying it.
 */
export async function askWeekCheck(academicYearId: string): Promise<WeekCheckOutcome> {
  try {
    const result = await api.post<WeekCheckResult>(
      "/api/v1/optimization/week-check",
      { academicYearId },
      waitOf(WEEK_CHECK_WAIT_MS),
    );
    return { kind: "result", result, academicYearId };
  } catch (error) {
    return classifyWeekCheckError(error);
  }
}

/**
 * askWeekCheck as a mutation, for the page that asks before a run. Never
 * retried: it is read-only, but a second ask is the person's to make, and the
 * route is throttled. `check` resolves with the outcome whatever happened, so a
 * caller that goes on to a run does not need a catch.
 */
export function useWeekCheck() {
  const mutation = useMutation<WeekCheckOutcome, never, string>({
    retry: false,
    mutationFn: askWeekCheck,
  });
  return {
    outcome: mutation.data ?? null,
    isPending: mutation.isPending,
    check: mutation.mutateAsync,
    reset: mutation.reset,
  };
}
