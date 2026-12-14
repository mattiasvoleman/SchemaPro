import { act, cleanup, render as renderPlain, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";

/*
 * The question before a write in Direkt that takes published lessons off the calendar (g502 L-7), from the Generera page: the run, and "Skriv in det". The real hook and the real dialog
 * over a fake gateway, so the order is held: the question, the school's answer to the gateway, and only then the write; a no writes nothing.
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
  ask: true,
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
    // The card of where the run starts reads the year's versions; without it the card does not arrive (its boundary leaves it out).
    useScheduleVersions: () => ({ data: [], isSuccess: true }),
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
  gw.ask = true;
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
    if (url.startsWith("/api/v1/publication-settings/direct-reach")) {
      return { academicYearId: Y1, mode: "DIRECT", period: { from: "2026-08-17", to: "2027-06-11" }, acknowledgedAt: null, ask: gw.ask, audience: { pupils: 24, guardians: 40 } };
    }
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
    if (url === "/api/v1/publication-settings/direct-reach/acknowledge") {
      gw.ask = false;
      return { academicYearId: Y1, mode: "DIRECT", period: { from: "2026-08-17", to: "2027-06-11" }, acknowledgedAt: "2026-11-21T09:00:00.000Z", ask: false, audience: null };
    }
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

const writes = () => gw.calls.filter((call) => call.startsWith("POST") && !call.endsWith("/week-check"));
const question = () => screen.findByRole("dialog", { name: "directReach.title" }, SLOW);
/** The page's own Generera, once the year's data is there to run. */
async function runButton() {
  const button = await screen.findByRole("button", { name: "generate.run" }, SLOW);
  await waitFor(() => expect(button).toBeEnabled(), SLOW);
  return button;
}

describe("Generera in Direkt asks before it takes published lessons off the calendar", () => {
  it("asks before it starts a run, says what the run does, and starts it after the school has answered", async () => {
    gw.history[Y1] = [laid("job-1")];
    const Page = await loadPage();
    render(<Page />);
    await userEvent.click(await runButton());

    const dialog = await question();
    expect(dialog.textContent).toContain("directReach.period(2026-08-17|2027-06-11)");
    expect(dialog.textContent).toContain("directReach.regenerate");
    expect(dialog.textContent).toContain("directReach.audienceSeen(24|40)");
    // A rewrite sends no notice, and does not say that it does.
    expect(dialog.textContent).not.toContain("directReach.who");
    expect(gw.calls).toContain("GET /api/v1/publication-settings/direct-reach?academicYearId=" + Y1);
    expect(writes()).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: "directReach.stayDirect" }));

    await waitFor(() => expect(writes()).toEqual(["POST /api/v1/publication-settings/direct-reach/acknowledge", "POST /api/v1/optimization/jobs"]), SLOW);
  });

  // Håll resten keeps the lessons and removes only those it lets go, so the question says that and not that the laid lessons are replaced (g742, finding 8).
  it("says of a run of Håll resten that only the lessons it lets go are removed", async () => {
    gw.history[Y1] = [laid("job-1")];
    const Page = await loadPage();
    render(<Page />);
    await userEvent.click(await screen.findByRole("radio", { name: /generate\.startHold/ }, SLOW));
    await userEvent.click(await runButton());

    const dialog = await question();
    expect(dialog.textContent).toContain("directReach.holdRest");
    expect(dialog.textContent).not.toContain("directReach.regenerate");
    expect(dialog.textContent).toContain("directReach.audienceSeen(24|40)");
  });

  it("starts nothing when the school says no, and says nothing of it", async () => {
    gw.history[Y1] = [laid("job-1")];
    const Page = await loadPage();
    render(<Page />);
    await userEvent.click(await runButton());
    const dialog = await question();

    await userEvent.click(within(dialog).getByRole("button", { name: "common.cancel" }));
    await settle();

    expect(screen.queryByRole("dialog", { name: "directReach.title" })).toBeNull();
    expect(writes()).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("asks nothing of a school that has answered", async () => {
    gw.ask = false;
    gw.history[Y1] = [laid("job-1")];
    const Page = await loadPage();
    render(<Page />);
    await userEvent.click(await runButton());

    await waitFor(() => expect(writes()).toEqual(["POST /api/v1/optimization/jobs"]), SLOW);
    expect(screen.queryByRole("dialog", { name: "directReach.title" })).toBeNull();
  });

  it("asks before it writes a kept answer, offers no utkast there, and writes it after the answer", async () => {
    gw.history[Y1] = [kept("job-1")];
    const Page = await loadPage();
    render(<Page />);
    await userEvent.click(await screen.findByRole("button", { name: "generate.writeKeptAnswer" }, SLOW));

    const dialog = await question();
    expect(dialog.textContent).toContain("directReach.keptDraft");
    expect(within(dialog).queryByRole("button", { name: "directReach.useDraft" })).toBeNull();
    expect(writes()).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: "directReach.stayDirect" }));

    await waitFor(
      () => expect(writes()).toEqual(["POST /api/v1/publication-settings/direct-reach/acknowledge", "POST /api/v1/optimization/jobs/job-1/answer/apply"]),
      SLOW,
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("generate.keptAnswerWritten"), SLOW);
  });

  it("says of a kept answer that waits for the school's answer that the school has not answered", async () => {
    gw.history[Y1] = [kept("job-1", { errorParams: { cause: "DIRECT_REACH_UNANSWERED" } })];
    const Page = await loadPage();
    render(<Page />);

    await screen.findByRole("button", { name: "generate.writeKeptAnswer" }, SLOW);
    expect(lastRun()!.textContent).toContain("scheduleCandidates.jobErrors.ENGINE_ANSWER_KEPT_REACH");
  });
});
