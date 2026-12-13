import { createClient } from "@/utils/supabase/client";
import { pageSchool, schoolHeaders } from "@/lib/school-choice";
import { NETWORK_FAILURE } from "@/lib/network-failure";
import { loadProblemCodes, problemCodesReady } from "@/lib/problem-code-loader";

/**
 * Typed client for the NestJS gateway. All mutations and AI actions go
 * through this API, and so does every read of other people's personal data —
 * the school's people, memberships, attendance, absence reports, leave
 * requests and guardian links — because the gateway records each such read
 * in the läslogg, and a read through PostgREST leaves no record. What still
 * reads Supabase directly under RLS is a user's own row (the session's
 * profile, a pupil's own attendance) and the tables the läslogg does not
 * cover: subjects, rooms, groups, lessons and the like.
 */

// Trailing slashes are stripped: every `path` below already starts with one,
// and the resulting `//api/v1/...` is a different route that the API 404s.
const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /**
     * The gateway's machine-readable reason, when it sends one.
     *
     * The status alone cannot tell two 409s apart, and they ask for different
     * things of the reader: ROOM_PROPOSAL_STALE means "the schedule moved,
     * compute again", while a clash is a message to show. The message is
     * English prose written for a log, so it is no key to branch on.
     */
    public readonly code?: string,
    /**
     * The values the code's sentence is written from, when the gateway sends
     * them — STAFF_TEACHER_NOT_QUALIFIED carries the subject and the grades,
     * so the reader can render the sentence in its own language from the
     * engine catalogue (lib/engine-message.ts) rather than show `detail`.
     * The gateway forwards only a flat object of short scalars.
     */
    public readonly params?: Record<string, string | number>,
    /**
     * The sentences the gateway's validation gave for a 400, when it gave any:
     * `errors` of the problem, flattened. They are the one place the gateway
     * says WHICH field it refused, and `detail` beside them is the constant
     * "One or more fields failed validation." (lib/api-error-text.ts shows them).
     */
    public readonly problems?: readonly string[],
    /**
     * The request's method. A refused GET was a read (the gateway checks a query's parameters with a DTO too), and what is said of it
     * is not that something was not saved.
     */
    public readonly method?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * How many of the validation sentences are kept. Three are shown (lib/api-error-text.ts) and the rest are counted for the reader, so
 * the count is true as far as this reaches: a bound on a runaway list, not on what is told.
 */
const MAX_PROBLEMS = 100;

/** The sentences of a problem's `errors` (field name → sentences), in order, or undefined when it holds none. */
function problemSentences(errors: unknown): string[] | undefined {
  if (typeof errors !== "object" || errors === null || Array.isArray(errors)) return undefined;
  const sentences = Object.values(errors)
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .filter((sentence): sentence is string => typeof sentence === "string" && sentence !== "");
  return sentences.length > 0 ? sentences.slice(0, MAX_PROBLEMS) : undefined;
}

async function authHeader(): Promise<Record<string, string>> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) {
    throw new ApiError(401, "Not authenticated.");
  }
  return { Authorization: `Bearer ${session.access_token}` };
}

async function request<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  school?: string,
): Promise<T> {
  if (!API_BASE_URL) {
    throw new ApiError(0, "NEXT_PUBLIC_API_BASE_URL is not configured.");
  }

  // The table of code sentences comes with the page's first request, so it is there when something is refused (lib/problem-code-loader.ts).
  void loadProblemCodes();

  // The school the page was rendered for, for a session with more than one
  // (lib/school-choice.ts); a read may name another of the person's schools.
  const headers: Record<string, string> = { ...(await authHeader()), ...schoolHeaders(school ?? pageSchool()) };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    });
  } catch (cause) {
    // A cancelled request is the caller's own doing and stays what it was.
    if (signal?.aborted || (cause as { name?: unknown } | null)?.name === "AbortError") throw cause;
    // No answer at all: offline, the gateway down, a refused connection. fetch
    // rejects with a bare TypeError ("Failed to fetch", "Load failed"), which a
    // handler cannot tell from its own bug; this one is named, so the reader is
    // told in their language that the server was not reached (apiErrorText).
    throw new ApiError(0, cause instanceof Error ? cause.message : String(cause), NETWORK_FAILURE);
  }

  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    let code: string | undefined;
    let params: Record<string, string | number> | undefined;
    let problems: string[] | undefined;
    try {
      const problem = (await response.json()) as {
        detail?: string;
        message?: string;
        code?: unknown;
        params?: unknown;
        errors?: unknown;
      };
      detail = problem.detail ?? problem.message ?? detail;
      if (typeof problem.code === "string") code = problem.code;
      if (problem.params && typeof problem.params === "object" && !Array.isArray(problem.params)) {
        params = problem.params as Record<string, string | number>;
      }
      problems = problemSentences(problem.errors);
    } catch {
      // Non-JSON error body; keep the generic message.
    }
    // The page's school is no longer the person's to work in (removed,
    // deactivated, or closed to this sign-in, Flera skolor per inloggning):
    // the page is drawn again for a school that is. A read at another of the
    // person's schools that is refused fails alone; drawn again, the page
    // would ask it again.
    const page = pageSchool();
    if (code === "SCHOOL_NOT_AVAILABLE" && page && (school ?? page) === page) window.location.reload();
    if (code) await problemCodesReady();
    throw new ApiError(response.status, detail, code, params, problems, method);
  }

  if (response.status === 204) {
    return undefined as T;
  }
  // A handler that returns null — GET /staffing-policy for a school that has
  // never saved its row — leaves Nest's Express adapter a 200 with no body at
  // all, not the JSON `null`. response.json() throws on that, and the reader
  // would take "nothing saved yet" for "could not be read".
  const text = await response.text();
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

export const api = {
  /** `school`: read at another of the person's schools than the page's (the guardian's other children). */
  get: <T>(path: string, options?: { school?: string }) => request<T>("GET", path, undefined, undefined, options?.school),
  /** `signal`: a superseded read sent as a POST (a dry run) is cancelled, not left to finish. */
  post: <T>(path: string, body?: unknown, signal?: AbortSignal) => request<T>("POST", path, body, signal),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  delete: <T>(path: string) => request<T>("DELETE", path),
};
