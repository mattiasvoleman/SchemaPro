import { act, cleanup, render as renderPlain, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";

/*
 * E9, the engine's answer kept: a run that ended after the engine had answered and before the week was written (ENGINE_ANSWER_KEPT) offers "Skriv in det" on the card of the year's
 * newest run, over the real hooks and a fake gateway (the setup is page.adopted-run.test.tsx's). Written by the gateway's path for a schedule candidate; a school that has changed
 * since is told so and the answer is gone.
 *
 * (the setup's own note) D9 of Åtgärdsförslag vid vägran, WITH THE REAL HOOKS (granskning av #393). page.timeout-chunk.test.tsx mocks the history, the run and the
 * start, so what it can say is what the page asks the mock for at the first read. Here the page reads through react-query, over a fake
 * gateway whose answers change as a real one's do: the history is read AGAIN, with another run on top of it, and the page is asked who
 * the last run is then. The run a reload leaves behind is the year's newest run, and stops being shown when it stops being that.
 */

// The card is a lazy module and the page reads through react-query: under load (a suite beside others) one second is too short a wait.
vi.setConfig({ testTimeout: 20_000 });
const SLOW = { timeout: 10_000 };

const gw = vi.hoisted(() => ({
  history: {} as Record<string, Record<string, unknown>[]>,
  jobs: {} as Record<string, Record<string, unknown>>,
  calls: [] as string[],
  started: [] as string[],
  apply: ((id: string): unknown => ({ lessonsCreated: 2, versionId: `version-for-${id}` })) as (id: string) => unknown,
}));

const state = vi.hoisted(() => ({
  years: [] as unknown[],
  requirements: [] as unknown[],
  people: [] as unknown[],
  groups: [] as unknown[],
  memberships: [] as unknown[],
}));

const Y1 = "00000000-0000-4000-8000-0000000000a1";
const Y2 = "00000000-0000-4000-8000-0000000000a2";
const ACTIVE = { id: Y1, name: "2026/27", isActive: true, predecessorId: null, startDate: "2026-08-17", endDate: "2027-06-11" };
const NEXT = { id: Y2, name: "2027/28", isActive: false, predecessorId: Y1, startDate: "2027-08-16", endDate: "2028-06-09" };

const apiGet = vi.hoisted(() => vi.fn());
const apiPost = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: { get: apiGet, post: apiPost },
}));

vi.mock("@/lib/requirement-shares", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/requirement-shares")>()),
  useRequirementShares: () => ({ data: [] }),
}));

vi.mock("@/lib/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queries")>();
  return {
    useAcademicYears: () => ({ data: state.years, isLoading: false, isError: false }),
    useRequirements: () => ({ data: state.requirements, isError: false }),
    useRooms: () => ({ data: [{ id: "r-1" }] }),
    usePeople: () => ({ data: state.people }),
    useGroups: () => ({ data: state.groups }),
    useGroupMemberships: () => ({ data: state.memberships }),
    useStartOptimization: actual.useStartOptimization,
    useApplyKeptAnswer: actual.useApplyKeptAnswer,
    useOptimizationJob: actual.useOptimizationJob,
    useOptimizationHistory: actual.useOptimizationHistory,
    useLunchSettings: () => ({ data: null }),
  };
});

vi.mock("@/lib/placement-board-queries", () => ({ usePlacementBoard: () => ({ data: undefined }) }));
vi.mock("@/lib/staffing-queries", () => ({
  useStaffingPolicy: () => ({ data: undefined }),
  useTeacherDuties: () => ({ data: [] }),
}));
// Optimeringsprofilen reads the school's profile through react-query and the profile context, which these tests do not provide: it is held on
// its own (use-optimization-profile.test.tsx), and here the sliders start at the defaults.
vi.mock("./use-optimization-profile", () => ({
  useOptimizationProfile: () => ({ weights: { preferredFree: 10, preferredBusy: 5, disruption: 8, spread: 3, teacherGap: 2 }, setWeight: () => undefined, canSave: true, status: "idle" }),
}));
vi.mock("./use-schedule-candidates", () => ({
  useScheduleCandidates: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
  useStartCandidates: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, ...rest }: { children: React.ReactNode }) => <a {...rest}>{children}</a>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: (namespace: string) => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${namespace}.${key}(${Object.values(values).join("|")})` : `${namespace}.${key}`;
    return Object.assign(t, { has: () => true });
  },
}));

const OK_CHECK = { verdict: "OK", years: [], conflicts: null, skipped: ["LUNCH_STAGE"], elapsedMs: 40, checkedBy: "ENGINE" };

const run = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  status: "SUCCEEDED",
  solverStatus: "INFEASIBLE",
  lessonsGenerated: 0,
  conflictSummary: null,
  conflictSummaryCode: null,
  conflicts: [{ category: "TEACHER_OVERLAP", message: `Overlap in ${id}.`, resourceNames: [] }],
  suggestionsOffered: true,
  suggestions: null,
  createdAt: "2026-11-21T08:00:00.000Z",
  finishedAt: "2026-11-21T08:03:10.000Z",
  ...over,
});
const laid = (id: string) => run(id, { solverStatus: "OPTIMAL", lessonsGenerated: 118, conflicts: [], suggestionsOffered: false });

let client: QueryClient;
function render(ui: React.ReactElement) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } });
  return renderPlain(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  cleanup();
  window.history.pushState({}, "", "/");
  gw.history = {};
  gw.jobs = {};
  gw.calls = [];
  gw.started = [];
  gw.apply = (id: string) => ({ lessonsCreated: 2, versionId: `version-for-${id}` });
  state.years = [ACTIVE];
  state.groups = [
    { id: "g-41", academicYearId: Y1, name: "4.1", kind: "CLASS", gradeLevel: 4 },
    { id: "g-ma1", academicYearId: Y1, name: "4ma1", kind: "TEACHING_GROUP", gradeLevel: null },
  ];
  state.people = [
    { id: "p-1", role: "STUDENT", isActive: true, firstName: "E", lastName: "Lev", email: "p1@x", phone: null, invitedAt: null, studentGroupId: "g-41" },
    { id: "t-1", role: "TEACHER", isActive: true, firstName: "T", lastName: "Lärare", email: "t1@x", phone: null, invitedAt: null, studentGroupId: null },
  ];
  state.memberships = [{ studentId: "p-1", studentGroupId: "g-ma1" }];
  state.requirements = [{ id: "req-g-ma1", subjectId: "s-1", studentGroupId: "g-ma1", teacherId: "t-1", lessonsPerWeek: 2, minutesPerLesson: 60 }];
  apiGet.mockReset();
  apiPost.mockReset();
  apiGet.mockImplementation(async (url: string) => {
    gw.calls.push(`GET ${url}`);
    const history = url.match(/^\/api\/v1\/optimization\/jobs\?academicYearId=(.+)$/);
    if (history) return structuredClone(gw.history[history[1]!] ?? []);
    const one = url.match(/^\/api\/v1\/optimization\/jobs\/([^/?]+)$/);
    if (one) {
      const found = gw.jobs[one[1]!];
      if (!found) throw new Error(`no job ${one[1]}`);
      return structuredClone(found);
    }
    return {
      academicYearId: Y2,
      basis: "PROJECTED",
      homeClasses: [],
      counts: { moved: 0, graduates: 0, unplaced: 0 },
      membershipsOutOfDate: { missing: 0, stale: 0 },
    };
  });
  apiPost.mockImplementation(async (url: string, body: { academicYearId?: string }) => {
    gw.calls.push(`POST ${url}`);
    if (url.endsWith("/week-check")) return OK_CHECK;
    const keptApply = url.match(/^\/api\/v1\/optimization\/jobs\/([^/]+)\/answer\/apply$/);
    if (keptApply) return gw.apply(keptApply[1]!);
    if (url === "/api/v1/optimization/jobs") {
      const id = `job-new-${gw.started.length + 1}`;
      gw.started.push(id);
      // The run ends at once, refused: the page reads it by id as soon as it has the id, and the history lists it on top.
      const fresh = run(id);
      gw.jobs[id] = fresh;
      gw.history[body.academicYearId!] = [fresh, ...(gw.history[body.academicYearId!] ?? [])];
      return { jobId: id };
    }
    throw new Error(`unexpected POST ${url}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
const lastRun = () => document.getElementById("last-run");

async function loadPage() {
  vi.resetModules();
  const Page = (await import("./page")).default;
  return Page;
}

const kept = (id: string, over: Record<string, unknown> = {}) =>
  run(id, { status: "FAILED", solverStatus: null, errorCode: "ENGINE_ANSWER_KEPT", errorParams: { cause: "GENERATE_WRITE_CONFLICT" }, answerKept: true, suggestionsOffered: false, conflicts: [], ...over });

describe("the engine's answer a run kept", () => {
  it("offers to write it on the card of the year's newest run, after a reload, with the sentence that says what happened", async () => {
    gw.history[Y1] = [kept("job-1")];
    const Page = await loadPage();
    render(<Page />);
    expect(await screen.findByRole("button", { name: "generate.writeKeptAnswer" }, SLOW)).toBeInTheDocument();
    expect(lastRun()!.textContent).toContain("scheduleCandidates.jobErrors.ENGINE_ANSWER_KEPT");
    // And the way back to a run of its own beside it.
    expect(screen.getAllByRole("button", { name: "generate.runAgain" }).length).toBeGreaterThan(0);
  });

  it("offers nothing when the answer is gone (written, too old, thrown away): the run says what it said, and Generera can be run again", async () => {
    gw.history[Y1] = [kept("job-1", { answerKept: false })];
    const Page = await loadPage();
    render(<Page />);
    await waitFor(() => expect(gw.calls).toContain("GET /api/v1/optimization/jobs?academicYearId=" + Y1), SLOW);
    await settle();
    expect(screen.queryByRole("button", { name: "generate.writeKeptAnswer" })).toBeNull();
  });

  it("offers nothing for a run that ended some other way, or is still going", async () => {
    gw.history[Y1] = [kept("job-1", { errorCode: "ENGINE_RUN_ABANDONED", answerKept: false })];
    const Page = await loadPage();
    render(<Page />);
    await waitFor(() => expect(lastRun()).not.toBeNull(), SLOW);
    expect(screen.queryByRole("button", { name: "generate.writeKeptAnswer" })).toBeNull();
  });

  it("writes it through the run's own route, says so, and reads the history again", async () => {
    gw.history[Y1] = [kept("job-1")];
    const Page = await loadPage();
    render(<Page />);
    const button = await screen.findByRole("button", { name: "generate.writeKeptAnswer" }, SLOW);
    const before = gw.calls.filter((call) => call.startsWith("GET /api/v1/optimization/jobs?")).length;
    // The run is a run that wrote its week now: the history says so when it is read again.
    gw.apply = (id) => {
      gw.history[Y1] = [run(id, { solverStatus: "OPTIMAL", lessonsGenerated: 2, conflicts: [], suggestionsOffered: false })];
      return { lessonsCreated: 2, versionId: "version-1" };
    };
    await userEvent.click(button);
    await waitFor(() => expect(gw.calls).toContain("POST /api/v1/optimization/jobs/job-1/answer/apply"), SLOW);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("generate.keptAnswerWritten"), SLOW);
    await waitFor(() => expect(gw.calls.filter((call) => call.startsWith("GET /api/v1/optimization/jobs?")).length).toBeGreaterThan(before), SLOW);
    await waitFor(() => expect(screen.queryByRole("button", { name: "generate.writeKeptAnswer" })).toBeNull(), SLOW);
  });

  it("tells a school that has changed since the engine answered which parts, as a refused candidate does, and reads the history again: the answer is gone", async () => {
    gw.history[Y1] = [kept("job-1")];
    gw.apply = () => {
      // The gateway throws the answer away as it refuses: the history it is read from afterwards no longer has it.
      gw.history[Y1] = [kept("job-1", { answerKept: false })];
      throw new ApiError(409, "stale", "KEPT_ANSWER_STALE", { changed: "requirements,rosters" });
    };
    const Page = await loadPage();
    render(<Page />);
    await userEvent.click(await screen.findByRole("button", { name: "generate.writeKeptAnswer" }, SLOW));
    await waitFor(() => expect(toast.error).toHaveBeenCalled(), SLOW);
    expect(String(vi.mocked(toast.error).mock.calls[0]![0])).toContain("scheduleCandidates.jobErrors.KEPT_ANSWER_STALE_PARTS");
    // The page reads the history again, and the answer is gone from it.
    await waitFor(() => expect(screen.queryByRole("button", { name: "generate.writeKeptAnswer" })).toBeNull(), SLOW);
  });

  it("says that the answer is gone when another click, or the 24 hours, got there first", async () => {
    gw.history[Y1] = [kept("job-1")];
    gw.apply = () => {
      throw new ApiError(409, "gone", "KEPT_ANSWER_GONE");
    };
    const Page = await loadPage();
    render(<Page />);
    await userEvent.click(await screen.findByRole("button", { name: "generate.writeKeptAnswer" }, SLOW));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("scheduleCandidates.jobErrors.KEPT_ANSWER_GONE"), SLOW);
  });
});
