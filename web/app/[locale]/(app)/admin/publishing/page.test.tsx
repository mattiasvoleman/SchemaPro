import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, configure, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { ApiError, api } from "@/lib/api";
import { PUBLICATION_KEYS } from "@/lib/publication-keys";
import type { PublicationSettings, PublicationTimeline } from "@/lib/publication-types";
import PublishingPage from "./page";

/**
 * /admin/publishing over the real hooks and the real Swedish messages (an
 * untranslated key or an unfilled ICU argument throws), with the gateway
 * answering by path. What only this page decides: which switch it offers and
 * that the policy sends only what was changed, which segment is valid today, the refill's "Fyll på ändå"
 * after the lunch warning. Schemavisaren, once a tab here, is /admin/schemavisaren.
 */

// Every row here draws the whole page, with its card of some twenty checks, and most wait for two reads one after the other: the settings, then what the card asks once it is drawn. Run beside the whole suite
// the file takes seven times its own time, and the second a findBy* is given by default ran out before the draft was read. Nothing earlier than the line itself says that it has arrived, so the wait is longer.
configure({ asyncUtilTimeout: 4_000 });
// The test's own limit is 5 s by default, which the first of two such waits can all but use up: under load the test then stopped on its limit and not on the line it waits for.
vi.setConfig({ testTimeout: 30_000 });

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});
const get = api.get as unknown as Mock;
const post = api.post as unknown as Mock;
const put = api.put as unknown as Mock;

vi.mock("@/lib/queries", () => ({
  useAcademicYears: () => ({
    data: [{ id: "y26", name: "2026/27", startDate: "2026-08-17", endDate: "2027-06-11", isActive: true, predecessorId: null }],
  }),
  useGroups: () => ({
    data: [
      { id: "g-7a", academicYearId: "y26", name: "7A", kind: "CLASS", gradeLevel: 7 },
      { id: "g-old", academicYearId: "y25", name: "6A", kind: "CLASS", gradeLevel: 6 },
    ],
  }),
  usePeople: () => ({
    data: [
      { id: "t-anna", role: "TEACHER", firstName: "Anna", lastName: "Berg", isActive: true },
      { id: "t-bo", role: "TEACHER", firstName: "Bo", lastName: "Ek", isActive: true },
      { id: "p-1", role: "STUDENT", firstName: "Ada", lastName: "Lind", isActive: true },
    ],
  }),
  useRooms: () => ({ data: [{ id: "r-12", name: "Sal 12" }] }),
  useSubjects: () => ({ data: [] }),
}));
vi.mock("@/i18n/navigation", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const SETTINGS: PublicationSettings = {
  publishMode: "DIRECT",
  stored: false,
  gateClashes: "WARN",
  gateParked: "WARN",
  gateUnplaced: "WARN",
  gateUnstaffed: "WARN",
  gateMissingTeacher: "WARN",
  gateMissingRoom: "WARN",
  gateStaffing: "WARN",
  gateTimplan: "WARN",
  gateOverlap: "WARN",
  gatePast: "WARN",
  gateLunch: "WARN",
  gateWeekSplit: "WARN",
  gateGap: "WARN",
  gateDayOpsLost: "WARN",
  gateEmptyHalf: "WARN",
  gateOtherSchool: "WARN",
  gateDeviations: "WARN",
  gateLunchBreak: "WARN",
  viewerAudience: "STAFF",
  viewerClassMode: "OFF",
  viewerGroupMode: "OFF",
  viewerTeacherMode: "OFF",
  viewerStudentMode: "OFF",
  viewerRoomMode: "OFF",
  publicTeacherDisplay: "NONE",
  publicShowMeals: true,
  publicMinGroupSize: 5,
  publicEmbedGroups: false,
  publicEmbedTeachers: false,
  publicEmbedRooms: false,
  publicEmbedOrigins: [],
  calendarFeedTeachers: false,
  calendarFeedStudents: false,
  calendarFeedGuardians: false,
};

const publication = (id: string, kind: string, validFrom: string, validTo: string) => ({
  id,
  kind,
  outcome: "PUBLISHED",
  publishMode: "DRAFT",
  validFrom,
  validTo,
  publishedAt: `${validFrom}T07:00:00.000Z`,
  publishedByUserId: null,
  created: 400,
  cancelled: 2,
  skipped: 0,
  moved: 0,
  removed: 0,
  adopted: 0,
  lessonCount: 40,
  gates: [{ code: "PUB_NO_ROOM", severity: "WARN", count: 1, items: [], params: {} }],
  acknowledgedWarnings: true,
});

const TIMELINE: PublicationTimeline = {
  academicYearId: "y26",
  today: "2026-10-10",
  publications: [
    publication("ht", "BASELINE", "2026-08-17", "2027-06-11"),
    publication("vt", "PUBLISH", "2027-01-11", "2027-06-11"),
  ] as PublicationTimeline["publications"],
  segments: [
    { publicationId: "ht", from: "2026-08-17", to: "2027-01-10" },
    { publicationId: "vt", from: "2027-01-11", to: "2027-06-11" },
  ],
  validNow: "ht",
};

const server = vi.hoisted(() => ({ settings: null as unknown, draft: null as unknown }));

function answer() {
  get.mockImplementation(async (path: string) => {
    if (path === "/api/v1/publication-settings") return server.settings;
    if (path.startsWith("/api/v1/publications/state")) return server.draft;
    if (path.startsWith("/api/v1/publications")) return TIMELINE;
    throw new Error(`unexpected GET ${path}`);
  });
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
          <PublishingPage />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    ),
  };
}

/** From now on the gateway refuses GETs to `path` (or paths starting with it). */
function failFrom(path: string) {
  const answering = get.getMockImplementation()!;
  get.mockImplementation(async (asked: string) => {
    if (asked.startsWith(path)) throw new ApiError(500, "boom");
    return answering(asked);
  });
}

describe("/admin/publishing", () => {
  beforeEach(() => {
    // reset, not clear: a row that fails before its queued answer is used
    // must not hand that answer to the next row.
    vi.resetAllMocks();
    server.settings = { ...SETTINGS };
    server.draft = {
      academicYearId: "y26",
      publishMode: "DRAFT",
      publicationId: "ht",
      added: [],
      changed: [],
      removed: [],
      pendingRemovals: 0,
    };
    answer();
  });

  it("says a school that never switched publishes directly, and lists which publication is valid when", async () => {
    renderPage();
    expect(await screen.findByText("Direkt")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Byt till utkastläge" })).toBeInTheDocument();
    const rows = (await screen.findAllByRole("row")).map((row) => row.textContent);
    expect(rows).toContain("2026-08-172027-01-10Utgångsläge2026-08-17Gäller nu");
    expect(rows).toContain("2027-01-112027-06-11Publicering2027-01-11Kommande");
    // No draft actions in direct mode.
    expect(screen.queryByRole("button", { name: "Kassera utkast" })).toBeNull();
    expect(screen.queryByText("Fyll på publicerat schema")).toBeNull();
  });

  it("switches to utkastläge after a confirmation, and says why the way back is refused", async () => {
    const user = userEvent.setup();
    post.mockImplementationOnce(async () => {
      server.settings = { ...SETTINGS, publishMode: "DRAFT", stored: true };
      return { publishMode: "DRAFT", baselines: [] };
    });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Byt till utkastläge" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Byt till utkastläge" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/publication-settings/mode", { publishMode: "DRAFT" }));

    post.mockRejectedValueOnce(new ApiError(409, "Utkastet för 2026/27 skiljer sig …", "PUBLISH_DRAFT_PENDING", { year: "2026/27" }));
    await user.click(await screen.findByRole("button", { name: "Byt till direkt publicering" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Byt till direkt publicering" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Utkastet skiljer sig från det publicerade schemat. Publicera utkastet från i dag till läsårets slut",
    );
  });

  it("refills the published timetable from today, and asks again when lunch is not set", async () => {
    server.settings = { ...SETTINGS, publishMode: "DRAFT", stored: true };
    post
      .mockRejectedValueOnce(new ApiError(409, "…", "PUBLISH_WARNINGS_UNACKNOWLEDGED", { warnings: "PUB_LUNCH_NOT_SET" }))
      .mockResolvedValueOnce({ result: { created: 12, cancelled: 0, skipped: 3 }, gates: [], publicationId: "r" });
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("Utkastet är detsamma som det publicerade schemat.")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Fyll på" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/publications/refill", {
        academicYearId: "y26",
        validFrom: "2026-10-10",
        validTo: "2027-06-11",
      }),
    );
    // The warning is named before it can be acknowledged.
    expect(await screen.findByRole("status")).toHaveTextContent("Lunch är inte inställd");
    await user.click(await screen.findByRole("button", { name: "Fyll på ändå" }));
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith("/api/v1/publications/refill", {
        academicYearId: "y26",
        validFrom: "2026-10-10",
        validTo: "2027-06-11",
        acknowledgeWarnings: true,
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("12 lektioner skrevs i kalendern.");
  });

  it("forgets an acknowledgement when the refill's range changes", async () => {
    server.settings = { ...SETTINGS, publishMode: "DRAFT", stored: true };
    post.mockRejectedValueOnce(new ApiError(409, "…", "PUBLISH_WARNINGS_UNACKNOWLEDGED", { warnings: "PUB_LUNCH_NOT_SET" }));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Fyll på" }));
    expect(await screen.findByRole("button", { name: "Fyll på ändå" })).toBeInTheDocument();
    const to = screen.getByRole("textbox", { name: "Giltig t.o.m." });
    await user.clear(to);
    await user.type(to, "2027-05-31");
    expect(await screen.findByRole("button", { name: "Fyll på" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fyll på ändå" })).toBeNull();
  });

  it("discards a pending draft after a confirmation that names the safety version", async () => {
    server.settings = { ...SETTINGS, publishMode: "DRAFT", stored: true };
    server.draft = { ...(server.draft as object), removed: [{ id: "l" }] };
    post.mockResolvedValueOnce({ restored: 1, removed: 0, safetyVersionId: "v" });
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByText("1 ändring i grundschemat väntar på att publiceras.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Kassera utkast" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Före kasserat utkast");
    await user.click(within(dialog).getByRole("button", { name: "Kassera utkast" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/publications/discard", { academicYearId: "y26" }));
  });

  it("says the settings could not be read when the first read fails", async () => {
    failFrom("/api/v1/publication-settings");
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 2, name: "Publiceringsinställningarna kunde inte hämtas" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Direkt")).toBeNull();
  });

  it("keeps the settings it has read when a refetch fails, and says so above them", async () => {
    const { queryClient } = renderPage();
    expect(await screen.findByText("Direkt")).toBeInTheDocument();

    failFrom("/api/v1/publication-settings");
    await act(() => queryClient.refetchQueries({ queryKey: PUBLICATION_KEYS.settings }));

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("Publiceringsinställningarna kunde inte hämtas");
    expect(notice).toHaveTextContent(sv.common.refetchFailedHint);
    expect(screen.getByText("Direkt")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Publiceringsinställningarna kunde inte hämtas" })).toBeNull();
  });

  it("marks each write with the areas its route names, and keeps the checks' choices on screen without a pointer", async () => {
    server.settings = { ...SETTINGS, publishMode: "DRAFT", stored: true };
    server.draft = { ...(server.draft as object), removed: [{ id: "l" }] };
    const user = userEvent.setup();
    renderPage();
    // POST /publication-settings/mode and PUT /publication-settings: Publicering's.
    expect(await screen.findByRole("button", { name: "Byt till direkt publicering" })).toHaveAttribute("data-writes", "PUBLICERING");
    expect(screen.getByRole("button", { name: "Spara" })).toHaveAttribute("data-writes", "PUBLICERING");
    expect(screen.getByRole("combobox", { name: "Krockar (lärare, sal, grupp, tillgänglighet)" })).toHaveAttribute(
      "data-writes-inert",
      "PUBLICERING",
    );
    // POST /publications (the review's preview too) and /publications/refill: the class's two areas.
    expect(screen.getByRole("button", { name: "Granska och publicera utkastet" })).toHaveAttribute("data-writes", "PUBLICERING DRIFT");
    expect(screen.getByRole("region", { name: "Fyll på publicerat schema" })).toHaveAttribute("data-writes", "PUBLICERING DRIFT");
    // POST /publications/discard puts the grundschema back: Schemaläggning's as well.
    expect(await screen.findByRole("button", { name: "Kassera utkast" })).toHaveAttribute(
      "data-writes",
      "PUBLICERING SCHEMALAGGNING DRIFT",
    );
    // The log is read.
    const log = await screen.findByRole("button", { name: "Logg (2)" });
    expect(log).not.toHaveAttribute("data-writes");
    await user.click(screen.getByRole("button", { name: "Granska och publicera utkastet" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Publicera" })).toHaveAttribute("data-writes", "PUBLICERING DRIFT");
  });

  it("saves only the checks that were changed", async () => {
    put.mockResolvedValueOnce({ ...SETTINGS, gateClashes: "REFUSE", stored: true });
    const user = userEvent.setup();
    renderPage();
    const trigger = await screen.findByRole("combobox", { name: "Krockar (lärare, sal, grupp, tillgänglighet)" });
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Stoppar" }));
    await user.click(screen.getByRole("button", { name: "Spara" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith("/api/v1/publication-settings", { gateClashes: "REFUSE" }));
  });
});

describe("/admin/publishing › Avsteg från skolans regler", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    server.settings = { ...SETTINGS };
    server.draft = {
      academicYearId: "y26",
      publishMode: "DRAFT",
      publicationId: "ht",
      added: [],
      changed: [],
      removed: [],
      pendingRemovals: 0,
    };
    answer();
  });

  const NAME = "Avsteg från skolans regler i det senast tillämpade schemat";

  it("lists the check among the others, as a warning until the school says otherwise", async () => {
    renderPage();
    const trigger = await screen.findByRole("combobox", { name: NAME });
    expect(trigger).toHaveTextContent("Varnar");
    expect(trigger).toHaveAttribute("data-writes-inert", "PUBLICERING");
  });

  it("saves the check alone when the school makes it stop a publish", async () => {
    put.mockResolvedValueOnce({ ...SETTINGS, gateDeviations: "REFUSE", stored: true });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("combobox", { name: NAME }));
    await user.click(await screen.findByRole("option", { name: "Stoppar" }));
    await user.click(screen.getByRole("button", { name: "Spara" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith("/api/v1/publication-settings", { gateDeviations: "REFUSE" }));
  });

  it("reads a school that set it to stop as stopping", async () => {
    server.settings = { ...SETTINGS, gateDeviations: "REFUSE", stored: true };
    renderPage();
    expect(await screen.findByRole("combobox", { name: NAME })).toHaveTextContent("Stoppar");
  });
});

describe("/admin/publishing › header", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    server.settings = { ...SETTINGS };
    answer();
  });

  it("leads to the print set from the page's header", async () => {
    renderPage();
    expect(await screen.findByText("Skriv ut scheman")).toBeInTheDocument();
  });

  it("leads to Schemavisaren, which is no longer a tab here, and shows none of its cards", async () => {
    renderPage();
    expect(await screen.findByText("Skriv ut scheman")).toBeInTheDocument();
    expect(screen.getByText("Schemavisaren")).toBeInTheDocument();
    expect(screen.queryByRole("tab")).toBeNull();
    // The planner's three cards are all there is: mode, validity, the checks.
    expect(await screen.findByText("Direkt")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Inbäddning på skolans webbplats" })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Visa aldrig/ })).toBeNull();
  });
});
