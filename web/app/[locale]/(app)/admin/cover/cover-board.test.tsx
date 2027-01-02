import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import sv from "@/messages/sv.json";
import { ApiError, api } from "@/lib/api";
import type { Board, BoardItem, Candidates, DayProposal, SubstitutePreview, SubstituteRow, WeekProposal } from "@/lib/cover-types";
import { CoverBoard } from "./cover-board";
import { REFETCHED_ON_EVENT, shouldRefetch } from "./use-cover-realtime";

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
};

/**
 * Vikarietavla over the real cover hooks and the real Swedish messages, the
 * gateway answering by path. What only the board decides: which decision a
 * pair is offered, that every decision carries the status the admin saw
 * (`expected`, so a second admin's change is COVER_STALE and not a silent
 * overwrite), that a cancel sends no reason, that bulk sends only the
 * eligible pairs, and that "Fördela dagen" applies exactly the ticked
 * proposals with the proposal's basis.
 *
 * The lessons are in 2030, so none has started when the test runs.
 */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } };
});
const get = api.get as unknown as Mock;
const post = api.post as unknown as Mock;
const del = api.delete as unknown as Mock;

vi.mock("@/lib/queries", () => ({
  usePeople: () => ({
    data: [
      { id: "t-anna", role: "TEACHER", isActive: true, firstName: "Anna", lastName: "Lind" },
      { id: "t-bo", role: "TEACHER", isActive: true, firstName: "Bo", lastName: "Ek" },
      { id: "t-cia", role: "TEACHER", isActive: true, firstName: "Cia", lastName: "Holm" },
      { id: "t-dan", role: "TEACHER", isActive: true, firstName: "Dan", lastName: "Ström" },
      // A teacher the gateway names no candidate and no refusal for: the one the "other teacher" select holds.
      { id: "t-eva", role: "TEACHER", isActive: true, firstName: "Eva", lastName: "Lund" },
      // An administrator who teaches (Users.teaches) and one who does not: neither is in the pool, and neither is asked (SP409).
      { id: "a-maja", role: "SCHOOL_ADMIN", isActive: true, firstName: "Maja", lastName: "Mark", teaches: true },
      { id: "a-rolf", role: "SCHOOL_ADMIN", isActive: true, firstName: "Rolf", lastName: "Rektor" },
    ],
  }),
  useSubjects: () => ({
    data: [
      { id: "s-ma", name: "Matematik" },
      { id: "s-en", name: "Engelska" },
      { id: "s-sv", name: "Svenska" },
    ],
  }),
  useGroups: () => ({ data: [{ id: "g-7a", name: "7A" }, { id: "g-8b", name: "8B" }] }),
  useRooms: () => ({ data: [{ id: "r-12", name: "Sal 12" }] }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const DATE = "2030-10-14";

function pair(overrides: Partial<BoardItem>): BoardItem {
  return {
    absenceId: "a-anna",
    absentTeacherId: "t-anna",
    absentRole: "LEAD",
    lessonId: "l-ma",
    date: DATE,
    startsAt: `${DATE}T07:00:00.000Z`,
    endsAt: `${DATE}T08:00:00.000Z`,
    subjectId: "s-ma",
    studentGroupId: "g-7a",
    extraGroupIds: [],
    roomId: "r-12",
    lessonStatus: "SCHEDULED",
    cancelCause: null,
    teachers: [{ teacherId: "t-anna", role: "LEAD" }],
    substituteId: null,
    decision: null,
    decidedAt: null,
    status: "OPEN",
    decisionStale: false,
    passed: false,
    outsideAbsence: false,
    ...overrides,
  };
}

const OPEN_MA = pair({});
const OPEN_EN = pair({
  lessonId: "l-en",
  subjectId: "s-en",
  studentGroupId: "g-8b",
  roomId: null,
  startsAt: `${DATE}T09:00:00.000Z`,
  endsAt: `${DATE}T10:00:00.000Z`,
});
const COVERED = pair({
  lessonId: "l-cov",
  subjectId: "s-sv",
  startsAt: `${DATE}T11:00:00.000Z`,
  endsAt: `${DATE}T12:00:00.000Z`,
  teachers: [{ teacherId: "t-dan", role: "SUBSTITUTE" }],
  substituteId: "t-dan",
  decision: "SUBSTITUTE",
  status: "COVERED",
});

const BOARD: Board = {
  from: DATE,
  to: DATE,
  items: [OPEN_MA, OPEN_EN, COVERED],
  summary: { open: 2, covered: 1, cancelled: 0, handled: 0, passedOpen: 0 },
  absences: [{ id: "a-anna", userId: "t-anna", startsAt: `${DATE}T00:00:00Z`, endsAt: "2030-10-15T00:00:00Z" }],
  // Lektionslogg: Anna left the substitute a note for her mathematics.
  notedLessonIds: ["l-ma"],
};

const CANDIDATES: Candidates = {
  lessonId: "l-ma",
  candidates: [
    {
      userId: "t-bo",
      kind: "STAFF",
      score: 52,
      qualificationKind: "LEGITIMATION",
      reasons: [
        { code: "QUAL_LEGITIMATION", params: { subject: "Matematik", grades: "7–9" }, points: 40 },
        { code: "GAP_FILL", params: {}, points: 12 },
      ],
      counter: { weekLessons: 0, termLessons: 2 },
      load: { weekMinutes: 900, targetMinutes: 1100 },
    },
    {
      userId: "t-cia",
      kind: "POOL",
      score: 0,
      qualificationKind: null,
      reasons: [{ code: "POOL", params: {}, points: 0 }],
      counter: { weekLessons: 1, termLessons: 4 },
      load: { weekMinutes: 0, targetMinutes: null },
    },
  ],
  excluded: [{ userId: "t-dan", codes: [{ code: "ABSENT", params: {} }] }],
};

const PROPOSAL: DayProposal = {
  date: DATE,
  basis: "b".repeat(64),
  items: [
    { lessonId: "l-ma", absenceId: "a-anna", userId: "t-bo", score: 52, reasons: [] },
    { lessonId: "l-en", absenceId: "a-anna", userId: "t-cia", score: 0, reasons: [] },
  ],
  unassigned: [],
};

function renderBoard(view: "day" | "week" = "day") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="sv" messages={sv} timeZone="Europe/Stockholm">
        <CoverBoard initialDate={DATE} initialView={view} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const rowOf = (subject: string) => screen.getByRole("cell", { name: subject }).closest("tr")!;
/*
 * The board renders twice, split by CSS alone: a list below sm and the table
 * from sm. jsdom loads no stylesheet, so both are in the tree here; a test
 * that ticks every box takes the table's, or each pair would be ticked twice.
 */
const table = () => screen.getByRole("table", { name: /^Lektioner som behöver vikarie/ });
const phoneList = () => screen.getByRole("list", { name: /^Lektioner som behöver vikarie/ });

beforeEach(() => {
  vi.resetAllMocks();
  get.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/cover/board")) return BOARD;
    if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
    if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
    if (path === "/api/v1/retention/purged-before") return [];
    if (path.includes("/candidates")) return CANDIDATES;
    throw new Error(`unexpected GET ${path}`);
  });
});

describe("Vikarietavla", () => {
  it("shows each pair's status in Swedish, the day's summary, and no reason anywhere", async () => {
    renderBoard();
    expect(await screen.findByRole("cell", { name: "Matematik" })).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith(`/api/v1/cover/board?from=${DATE}&to=${DATE}`);
    expect(within(rowOf("Matematik")).getByText("Behöver vikarie")).toBeInTheDocument();
    expect(within(rowOf("Svenska")).getByText("Vikarie tillsatt")).toBeInTheDocument();
    expect(within(rowOf("Svenska")).getByText("Dan Ström")).toBeInTheDocument();
    // The day's summary is a KPI strip (a <dl>) above the board, not a row of chips.
    const open = screen.getAllByText("Behöver vikarie").find((element) => element.tagName === "DT")!;
    expect(open.nextElementSibling).toHaveTextContent("2");
    expect(screen.queryByText(/Sjuk|Vård av barn/)).not.toBeInTheDocument();
  });

  it("says which lessons have a note to the substitute, and never what it says (Lektionslogg)", async () => {
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    expect(within(rowOf("Matematik")).getByText("Notis till vikarien")).toBeInTheDocument();
    expect(within(rowOf("Engelska")).queryByText("Notis till vikarien")).not.toBeInTheDocument();
  });

  it("lists each pair on a phone with its lesson, room, absent teacher and state, acting on the same selection and dialogs", async () => {
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    const items = within(phoneList()).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    const maths = items.find((item) => item.textContent?.includes("Matematik"))!;
    expect(maths.querySelector("p")).toHaveTextContent(/–\d{2}:\d{2} · 7A · Matematik$/);
    expect(within(maths).getByText("Sal 12 · Anna Lind")).toBeInTheDocument();
    expect(within(maths).getByText("Behöver vikarie")).toBeInTheDocument();
    // No room: the line says who is away, without a dash in front.
    const english = items.find((item) => item.textContent?.includes("Engelska"))!;
    expect(within(english).getByText("Anna Lind")).toBeInTheDocument();
    const swedish = items.find((item) => item.textContent?.includes("Svenska"))!;
    expect(within(swedish).getByText("Vikarie: Dan Ström")).toBeInTheDocument();
    expect(within(swedish).getByRole("button", { name: /^Ångra Anna Lind/ })).toBeInTheDocument();

    // The box is labelled as the table's is, and ticks the same pair.
    await user.click(within(maths).getByRole("checkbox", { name: /^Välj Anna Lind: .* · Matematik · 7A$/ }));
    expect(screen.getByText("1 valda")).toBeInTheDocument();
    expect(within(rowOf("Matematik")).getByRole("checkbox")).toBeChecked();

    await user.click(within(maths).getByRole("button", { name: /^Tillsätt vikarie Anna Lind/ }));
    expect(await within(await screen.findByRole("dialog")).findByText("Legitimerad i Matematik för åk 7–9")).toBeInTheDocument();
  });

  it("marks every decision as Drift's, and leaves the board's reading and its navigation to every reader", async () => {
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    expect(screen.getByRole("button", { name: /Fördela dagen/ })).toHaveAttribute("data-writes", "DRIFT");
    // A pair's decisions sit together: the button in sight and "Fler val" are hidden with them.
    const maths = rowOf("Matematik");
    expect(within(maths).getByRole("button", { name: /^Tillsätt vikarie Anna Lind/ }).closest("[data-writes]")).toHaveAttribute(
      "data-writes",
      "DRIFT",
    );
    expect(within(maths).getByRole("button", { name: /^Fler val Anna Lind/ }).closest("[data-writes]")).toHaveAttribute(
      "data-writes",
      "DRIFT",
    );
    expect(within(rowOf("Svenska")).getByRole("button", { name: /^Ångra Anna Lind/ }).closest("[data-writes]")).toHaveAttribute(
      "data-writes",
      "DRIFT",
    );
    // A pair is chosen only for the bulk decisions.
    expect(within(maths).getByRole("checkbox")).toHaveAttribute("data-writes", "DRIFT");
    const phoneMaths = within(phoneList())
      .getAllByRole("listitem")
      .find((item) => item.textContent?.includes("Matematik"))!;
    expect(within(phoneMaths).getByRole("checkbox").closest("label")).toHaveAttribute("data-writes", "DRIFT");
    for (const box of within(table()).getAllByRole("checkbox")) await user.click(box);
    for (const name of ["Ställ in valda (2)", "Självstudier för valda (2)", "Ångra valda (1)"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute("data-writes", "DRIFT");
    }
    expect(screen.getByRole("button", { name: "Avmarkera" })).not.toHaveAttribute("data-writes");
    expect(screen.getByRole("tab", { name: "Vecka" })).not.toHaveAttribute("data-writes");
    expect(screen.getByRole("button", { name: "Idag" })).not.toHaveAttribute("data-writes");
  });

  it("says the board could not be read, and never draws a failed read as a day with nothing to cover", async () => {
    get.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/cover/board")) throw new ApiError(500, "boom");
      if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
      if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
      if (path === "/api/v1/retention/purged-before") return [];
      throw new Error(`unexpected GET ${path}`);
    });
    renderBoard();
    expect(await screen.findByRole("heading", { name: "Vikarietavlan kunde inte hämtas" })).toBeInTheDocument();
    expect(screen.queryByText("Inga lektioner behöver vikarie")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Fördela dagen/ })).toBeDisabled();
  });

  it("assigns a ranked candidate with the status the admin saw, the reasons in plain Swedish", async () => {
    post.mockResolvedValue({ lessonId: "l-ma", absenceId: "a-anna", warnings: [] });
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    await user.click(within(rowOf("Matematik")).getByRole("button", { name: /Tillsätt vikarie/ }));

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Legitimerad i Matematik för åk 7–9")).toBeInTheDocument();
    expect(within(dialog).getByText("Har håltimme – lektioner före och efter")).toBeInTheDocument();
    expect(within(dialog).getByText("Vikariepoolen", { selector: "div" })).toBeInTheDocument();
    // Who could not, and why — "away", never the reason.
    expect(within(dialog).getByText("Kan inte (1)")).toBeInTheDocument();
    expect(within(dialog).getByText("Är själv frånvarande")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: /Bo Ek/ }));
    await user.click(within(dialog).getByRole("button", { name: "Tillsätt" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cover/lessons/l-ma/decision", {
        absenceId: "a-anna",
        kind: "SUBSTITUTE",
        substituteId: "t-bo",
        expected: "OPEN",
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("Vikarie tillsatt");
  });

  it("offers no administrator among the other teachers a vikarie can be picked from, the one who teaches included (SP409)", async () => {
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    await user.click(within(rowOf("Matematik")).getByRole("button", { name: /Tillsätt vikarie/ }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Legitimerad i Matematik för åk 7–9");
    const others = Array.from(dialog.querySelectorAll("#cover-other option")).map((option) => option.textContent);
    // Not vacuous: the select holds the teacher who is no candidate, and neither Maja nor Rolf.
    expect(others).toContain("Eva Lund");
    expect(others).not.toContain("Maja Mark");
    expect(others).not.toContain("Rolf Rektor");
  });

  it("names each candidate briefly to a screen reader, with the reasons as its description, not inside the button", async () => {
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    await user.click(within(rowOf("Matematik")).getByRole("button", { name: /Tillsätt vikarie/ }));
    const dialog = await screen.findByRole("dialog");
    const bo = await within(dialog).findByRole("button", { name: "Bo Ek 52 p" });
    expect(bo.querySelector("ul, li, p")).toBeNull();
    expect(bo).toHaveAttribute("aria-pressed", "false");
    expect(bo).toHaveAccessibleDescription(/Legitimerad i Matematik för åk 7–9.*Har håltimme/);
  });

  it("cancels after a confirmation, as TEACHER_UNAVAILABLE on the gateway, with no reason and no note", async () => {
    post.mockResolvedValue({ lessonId: "l-ma", absenceId: "a-anna", warnings: [] });
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    // Ställ in sits under the row's "Fler val"; "Tillsätt vikarie" is the one decision in sight.
    expect(within(rowOf("Matematik")).queryByRole("button", { name: /Ställ in/ })).not.toBeInTheDocument();
    await user.click(within(rowOf("Matematik")).getByRole("button", { name: /Fler val/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Ställ in" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Ingen anledning skickas till elever eller vårdnadshavare.");
    await user.click(within(dialog).getByRole("button", { name: "Ställ in" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cover/lessons/l-ma/decision", {
        absenceId: "a-anna",
        kind: "CANCELLED",
        expected: "OPEN",
      }),
    );
  });

  // A change of the lesson's teachers can leave a day with nobody, while the decision says the co-teacher takes it: the pair is open again, and the words
  // are about the lesson, not about a vikarie that was never there.
  it("says that no other teacher is left when the co-teacher's decision no longer holds, and offers a vikarie", async () => {
    const emptied = pair({ decision: "CO_TEACHER", status: "OPEN", decisionStale: true, teachers: [] });
    const answered = get.getMockImplementation()!;
    get.mockImplementation(async (path: string) =>
      path.startsWith("/api/v1/cover/board") ? { ...BOARD, items: [emptied], summary: { open: 1, covered: 0, cancelled: 0, handled: 0, passedOpen: 0 } } : answered(path),
    );
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    const row = rowOf("Matematik");
    expect(within(row).getByText("Ingen annan lärare är kvar på lektionen")).toBeInTheDocument();
    expect(within(row).queryByText("Vikarien är borttagen sedan beslutet")).not.toBeInTheDocument();
    expect(within(row).getByRole("button", { name: /Tillsätt vikarie/ })).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /Medläraren håller/ })).not.toBeInTheDocument();
  });

  it("says a stale decision in words and reads the board again", async () => {
    post.mockRejectedValue(new ApiError(409, "Lektionen har ändrats sedan tavlan lästes.", "COVER_STALE", { current: "COVERED" }));
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    const reads = get.mock.calls.filter(([path]) => String(path).startsWith("/api/v1/cover/board")).length;
    await user.click(within(rowOf("Matematik")).getByRole("button", { name: /Fler val/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Självstudier under tillsyn" }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Lektionen har ändrats sedan tavlan lästes. Tavlan är uppdaterad – titta och försök igen.",
      ),
    );
    await waitFor(() =>
      expect(get.mock.calls.filter(([path]) => String(path).startsWith("/api/v1/cover/board")).length).toBeGreaterThan(reads),
    );
  });

  it("undoes a decision on the lesson it was made for", async () => {
    del.mockResolvedValue({ lessonId: "l-cov", absenceId: "a-anna" });
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    const covered = rowOf("Svenska");
    expect(within(covered).queryByRole("button", { name: /Tillsätt vikarie/ })).not.toBeInTheDocument();
    await user.click(within(covered).getByRole("button", { name: /Ångra/ }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("/api/v1/cover/lessons/l-cov/decision?absenceId=a-anna"));
  });

  // An undone cancellation goes ahead again: what it meets is said after the write, never asked before it.
  describe("an undone cancellation", () => {
    const off = (lessonId: string, subjectId: string) => pair({ lessonId, subjectId, status: "CANCELLED", decision: "CANCELLED", lessonStatus: "CANCELLED", cancelCause: "TEACHER_UNAVAILABLE" });
    const withCancelled = () => {
      const board = { ...BOARD, items: [off("l-ma", "s-ma"), off("l-en", "s-en"), COVERED] };
      get.mockImplementation(async (path: string) => {
        if (path.startsWith("/api/v1/cover/board")) return board;
        if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
        if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
        if (path === "/api/v1/retention/purged-before") return [];
        throw new Error(`unexpected GET ${path}`);
      });
    };
    const STANDING = "/api/v1/calendar-lessons/standing-stops";

    it("says what the lesson meets now that it goes ahead again; an undone vikarie asks nothing", async () => {
      withCancelled();
      del.mockResolvedValue({ lessonId: "l-ma", absenceId: "a-anna" });
      post.mockResolvedValue([{ lessonId: "l-ma", status: "SCHEDULED", stops: [{ kind: "ROOM" }] }]);
      const user = userEvent.setup();
      renderBoard();
      await screen.findByRole("cell", { name: "Matematik" });
      await user.click(within(rowOf("Matematik")).getByRole("button", { name: /Ångra/ }));
      await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("1 återinsatt lektion krockar", expect.objectContaining({ description: expect.stringContaining("Salen är upptagen då") })));
      // Said after the fact, so nothing waits on it and no time limit is set.
      expect(post).toHaveBeenCalledWith(STANDING, { lessonIds: ["l-ma"] }, undefined);

      post.mockClear();
      await user.click(within(rowOf("Svenska")).getByRole("button", { name: /Ångra/ }));
      await waitFor(() => expect(del).toHaveBeenCalledTimes(2));
      expect(post).not.toHaveBeenCalled();
    });

    it("asks once for a bulk undo, and says nothing of a lesson that is still cancelled", async () => {
      withCancelled();
      post.mockImplementation(async (path: string) =>
        path === STANDING
          ? [
              { lessonId: "l-ma", status: "CANCELLED", stops: [{ kind: "ROOM" }] },
              { lessonId: "l-en", status: "SCHEDULED", stops: [{ kind: "TEACHER" }] },
            ]
          : { done: 3 },
      );
      const user = userEvent.setup();
      renderBoard();
      await screen.findByRole("cell", { name: "Matematik" });
      for (const box of within(table()).getAllByRole("checkbox")) await user.click(box);
      await user.click(screen.getByRole("button", { name: "Ångra valda (3)" }));
      await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Ångra" }));
      await waitFor(() => expect(post).toHaveBeenCalledWith(STANDING, { lessonIds: ["l-ma", "l-en"] }, undefined));
      await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("1 återinsatt lektion krockar", expect.objectContaining({ description: expect.stringContaining("Läraren har en annan lektion då") })));
      expect(JSON.stringify(toast.warning.mock.calls)).not.toContain("Salen är upptagen");
    });
  });

  it("sends a bulk action for the selected pairs it applies to, and only those", async () => {
    post.mockResolvedValue({ done: 2 });
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    for (const box of within(table()).getAllByRole("checkbox")) await user.click(box);
    // Three selected; two are open, one is covered.
    expect(screen.getByText("3 valda")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Självstudier för valda (2)" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cover/bulk", {
        action: "SUPERVISED_STUDY",
        items: [
          { lessonId: "l-ma", absenceId: "a-anna", expected: "OPEN" },
          { lessonId: "l-en", absenceId: "a-anna", expected: "OPEN" },
        ],
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("2 lektioner uppdaterade");
  });

  it("asks before a bulk cancel or undo, naming how many, and sends nothing until it is confirmed", async () => {
    post.mockResolvedValue({ done: 2 });
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    for (const box of within(table()).getAllByRole("checkbox")) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Ställ in valda (2)" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Ställ in 2 lektioner?");
    expect(post).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Ställ in" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/cover/bulk", expect.objectContaining({ action: "CANCELLED" })));

    post.mockClear();
    for (const box of within(table()).getAllByRole("checkbox")) if (!(box as HTMLInputElement).checked) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Ångra valda (1)" }));
    const undoDialog = await screen.findByRole("dialog");
    expect(undoDialog).toHaveTextContent("Ångra 1 beslut?");
    await user.click(within(undoDialog).getByRole("button", { name: "Avbryt" }));
    expect(post).not.toHaveBeenCalled();
  });

  it("drops the publication banner once the board has been read again", async () => {
    post.mockRejectedValue(new ApiError(409, "En publicering pågår.", "PUBLISH_IN_PROGRESS"));
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    await user.click(within(rowOf("Matematik")).getByRole("button", { name: /Fler val/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Självstudier under tillsyn" }));
    expect(await screen.findByText("En publicering pågår. Tavlan väntar – försök igen om en stund.")).toBeInTheDocument();
    // The next read of the board (another day, a realtime refetch, the poll) is after the publish.
    await user.click(screen.getByRole("button", { name: "Nästa" }));
    await waitFor(() =>
      expect(screen.queryByText("En publicering pågår. Tavlan väntar – försök igen om en stund.")).not.toBeInTheDocument(),
    );
  });

  it("applies the day's proposal as ticked, with its basis, and asks again when the day moved", async () => {
    let applies = 0;
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/proposal")) return PROPOSAL;
      if (path.endsWith("/apply")) {
        applies += 1;
        if (applies === 1) throw new ApiError(409, "Dagen har ändrats.", "COVER_PROPOSAL_STALE");
        return { applied: 1 };
      }
      throw new Error(`unexpected POST ${path}`);
    });
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    await user.click(screen.getByRole("button", { name: /Fördela dagen/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Anna Lind → Bo Ek")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith(`/api/v1/cover/days/${DATE}/proposal`, {});

    // Untick the English lesson; apply keeps the mathematics one.
    const boxes = within(dialog).getAllByRole("checkbox");
    await user.click(boxes[1]!);
    await user.click(within(dialog).getByRole("button", { name: "Tillämpa 1" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(`/api/v1/cover/days/${DATE}/apply`, {
        basis: PROPOSAL.basis,
        items: [{ lessonId: "l-ma", absenceId: "a-anna", userId: "t-bo" }],
      }),
    );
    // Stale: said in words, and a fresh proposal is computed.
    expect(toast.error).toHaveBeenCalledWith("Dagen har ändrats sedan förslaget gjordes. Ett nytt förslag räknas fram.");
    await waitFor(() =>
      expect(post.mock.calls.filter(([path]) => String(path).endsWith("/proposal"))).toHaveLength(2),
    );
    await user.click(await within(dialog).findByRole("button", { name: "Tillämpa 2" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 vikarie tillsatt"));
  });

  it.each([
    [{ applied: 0, alreadyApplied: 2 }, "success", "Förslaget var redan tillämpat: 2 vikarier var redan tillsatta."],
    [{ applied: 0, alreadyApplied: 1 }, "success", "Förslaget var redan tillämpat: 1 vikarie var redan tillsatt."],
    [new ApiError(500, "It took longer than the server allows. Check what was saved before you try again.", "TRANSACTION_TIMED_OUT"), "error", "Det tog längre tid än servern tillåter, så ingenting sparades. Försök igen, eller bocka ur några rader och tillämpa färre åt gången."],
  ] as const)("says what an apply came to when it was done already, or ran out of time and saved nothing (%#)", async (answer, kind, sentence) => {
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/proposal")) return PROPOSAL;
      if (answer instanceof ApiError) throw answer;
      return answer;
    });
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    await user.click(screen.getByRole("button", { name: /Fördela dagen/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("button", { name: "Tillämpa 2" }));
    await waitFor(() => expect(toast[kind]).toHaveBeenCalledWith(sentence));
  });

  it("says in the dialog that a proposal failed, rather than leaving it empty, and computes again on Räkna om", async () => {
    let proposals = 0;
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/proposal")) {
        proposals += 1;
        if (proposals === 1) throw new ApiError(500, "boom");
        return PROPOSAL;
      }
      throw new Error(`unexpected POST ${path}`);
    });
    const user = userEvent.setup();
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    await user.click(screen.getByRole("button", { name: /Fördela dagen/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Förslaget kunde inte räknas fram")).toBeInTheDocument();
    expect(within(dialog).getByText("Ingen vikarie har tillsatts. Försök igen med Räkna om.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /Tillämpa/ })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Räkna om" }));
    expect(await within(dialog).findByText("Anna Lind → Bo Ek")).toBeInTheDocument();
    expect(within(dialog).queryByText("Förslaget kunde inte räknas fram")).not.toBeInTheDocument();
  });
});

describe("Fördela veckan", () => {
  // DATE is a Monday; the second lesson is on Tuesday.
  const TUE = "2030-10-15";
  const TUE_SV = pair({ lessonId: "l-sv", date: TUE, subjectId: "s-sv", startsAt: `${TUE}T07:00:00.000Z`, endsAt: `${TUE}T08:00:00.000Z` });
  // A Wednesday whose one lesson is asked about: a day with nothing proposed.
  const WED = "2030-10-16";
  const WED_EN = pair({ lessonId: "l-wed", date: WED, subjectId: "s-en", studentGroupId: "g-8b", startsAt: `${WED}T07:00:00.000Z`, endsAt: `${WED}T08:00:00.000Z` });
  const WEEK_BOARD: Board = { ...BOARD, to: "2030-10-20", items: [OPEN_MA, OPEN_EN, TUE_SV, WED_EN], summary: { open: 4, covered: 0, cancelled: 0, handled: 0, passedOpen: 0 } };
  const WEEK: WeekProposal = {
    from: DATE,
    to: "2030-10-20",
    rows: 2,
    cap: 100,
    basis: [
      { date: DATE, basis: "a".repeat(64) },
      { date: TUE, basis: "b".repeat(64) },
    ],
    items: [
      { date: DATE, lessonId: "l-ma", absenceId: "a-anna", userId: "t-bo", score: 52, reasons: [] },
      { date: TUE, lessonId: "l-sv", absenceId: "a-anna", userId: "t-cia", score: 0, reasons: [] },
    ],
    unassigned: [],
    asked: [
      { date: DATE, lessonId: "l-en", absenceId: "a-anna", userIds: ["t-dan", "t-eva"] },
      { date: WED, lessonId: "l-wed", absenceId: "a-anna", userIds: ["t-eva"] },
    ],
  };

  beforeEach(() => {
    get.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/cover/board")) return WEEK_BOARD;
      if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
      if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
      if (path === "/api/v1/retention/purged-before") return [];
      throw new Error(`unexpected GET ${path}`);
    });
  });

  async function openWeek() {
    const user = userEvent.setup();
    renderBoard("week");
    const button = await screen.findByRole("button", { name: /Fördela veckan/ });
    await waitFor(() => expect(button).toBeEnabled());
    expect(button).toHaveAttribute("data-writes", "DRIFT");
    expect(screen.queryByRole("button", { name: /Fördela dagen/ })).not.toBeInTheDocument();
    await user.click(button);
    return { user, dialog: await screen.findByRole("dialog") };
  }

  it("shows the week's proposal by day with who is asked, and applies the ticked rows with each day's basis", async () => {
    post.mockImplementation(async (path: string) => {
      // One lesson with two absent teachers: one asked about, nobody for the other.
      if (path.endsWith("/proposal")) return { ...WEEK, unassigned: [{ date: WED, lessonId: "l-wed", absenceId: "a-otto", why: "NO_FEASIBLE_CANDIDATE" }] };
      if (path.endsWith("/apply")) return { applied: 1 };
      throw new Error(`unexpected POST ${path}`);
    });
    const { user, dialog } = await openWeek();
    expect(post).toHaveBeenCalledWith(`/api/v1/cover/weeks/${DATE}/proposal`, {});
    expect(await within(dialog).findByRole("heading", { name: "Fördela veckan – vecka 42" })).toBeInTheDocument();
    const days = within(dialog).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
    expect(days).toEqual(["måndag 14 oktober", "tisdag 15 oktober", "onsdag 16 oktober"]);
    expect(within(dialog).getByRole("heading", { level: 4, name: "Utan förslag (1)" })).toBeInTheDocument();
    const monday = within(dialog).getByRole("list", { name: "Föreslagna vikarier, måndag 14 oktober" });
    expect(within(monday).getByText("Anna Lind → Bo Ek")).toBeInTheDocument();
    const tuesday = within(dialog).getByRole("list", { name: "Föreslagna vikarier, tisdag 15 oktober" });
    expect(within(tuesday).getByText("Anna Lind → Cia Holm")).toBeInTheDocument();
    expect(within(dialog).getAllByRole("heading", { name: "Frågade (1)" })).toHaveLength(2);
    expect(within(dialog).getByText("frågan är ute till Dan Ström, Eva Lund")).toBeInTheDocument();
    expect(
      within(dialog).getAllByText("Den som är tillfrågad räknas som upptagen den tiden och föreslås inte till något annat då. Lektionen räknas också in i dagens tak, dygnsvilan och veckans arbetsdagar."),
    ).toHaveLength(2);

    await user.click(within(monday).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Tillämpa 1" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(`/api/v1/cover/weeks/${DATE}/apply`, {
        basis: WEEK.basis,
        items: [{ lessonId: "l-sv", absenceId: "a-anna", userId: "t-cia" }],
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 vikarie tillsatt"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it.each([
    [{ date: TUE }, "Något har ändrats tisdag 15 oktober sedan förslaget gjordes, så ingen vikarie tillsattes. Veckan räknas om."],
    [{ lessonId: "l-sv", date: TUE }, /^.*Svenska · 7A tisdag 15 oktober går inte längre ihop med resten, så ingen vikarie tillsattes\. Veckan räknas om\.$/],
    [{}, "Veckan har ändrats sedan förslaget gjordes, så ingen vikarie tillsattes. Veckan räknas om."],
  ] as const)("stays open, says which day or row it was and computes the week again when nothing could be written (%#)", async (params, sentence) => {
    let applies = 0;
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/proposal")) return WEEK;
      applies += 1;
      if (applies === 1) throw new ApiError(409, "Dagen har ändrats.", "COVER_PROPOSAL_STALE", params);
      throw new ApiError(500, "It took longer than the server allows.", "TRANSACTION_TIMED_OUT");
    });
    const { user, dialog } = await openWeek();
    await user.click(await within(dialog).findByRole("button", { name: "Tillämpa 2" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(sentence);
    await waitFor(() => expect(post.mock.calls.filter(([path]) => String(path).endsWith("/proposal"))).toHaveLength(2));
    expect(toast.error).not.toHaveBeenCalled();
    // The sentence is about that press: the next one says its own.
    await user.click(await within(dialog).findByRole("button", { name: "Tillämpa 2" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says that it is writing, and takes no second press and no closing until the answer has come", async () => {
    let answer!: (value: { applied: number }) => void;
    post.mockImplementation((path: string) => (path.endsWith("/proposal") ? Promise.resolve(WEEK) : new Promise((resolve) => (answer = resolve))));
    const { user, dialog } = await openWeek();
    const apply = await within(dialog).findByRole("button", { name: "Tillämpa 2" });
    // The region is there before it has anything to say: one that arrives with its words is not read out everywhere.
    const status = within(dialog).getByRole("status");
    expect(status).toBeEmptyDOMElement();
    await user.click(apply);
    await waitFor(() => expect(status).toHaveTextContent("Vikarierna skrivs och får sina besked. För en hel vecka kan det ta en halv minut."));
    expect(apply).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Räkna om" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Uteslut Bo Ek och räkna om" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Stäng" })).toBeDisabled();
    await user.click(apply);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(post.mock.calls.filter(([path]) => String(path).endsWith("/apply"))).toHaveLength(1);
    answer({ applied: 2 });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("proposes nothing above the cap and says how many rows the week has", async () => {
    post.mockImplementation(async () => ({ ...WEEK, rows: 101, basis: [], items: [], asked: [] }));
    const { dialog } = await openWeek();
    expect(
      await within(dialog).findByText("Veckan har 101 öppna lektioner. Högst 100 går att fördela på en gång: använd Fördela dagen, en dag i taget."),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/Det finns inga öppna lektioner/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Tillämpa 0" })).toBeDisabled();
  });

  it("keeps a row unticked through a refused write and a recompute, and ticks it again when somebody else is proposed", async () => {
    let proposals = 0;
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/apply")) throw new ApiError(409, "Dagen har ändrats.", "COVER_PROPOSAL_STALE", { lessonId: "l-sv", date: TUE });
      proposals += 1;
      // The third time somebody else is proposed on Monday.
      return proposals < 3 ? WEEK : { ...WEEK, items: [{ ...WEEK.items[0]!, userId: "t-dan" }, WEEK.items[1]!] };
    });
    const { user, dialog } = await openWeek();
    const monday = () => within(dialog).findByRole("list", { name: "Föreslagna vikarier, måndag 14 oktober" });
    await user.click(within(await monday()).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Tillämpa 1" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /går inte längre ihop med resten.*Det kan bero på en rad tidigare i veckan som är urbockad\. Ta med den, eller bocka ur den nekade raden också\.$/,
    );
    await waitFor(() => expect(proposals).toBe(2));
    expect(await within(dialog).findByRole("button", { name: "Tillämpa 1" })).toBeEnabled();
    expect(within(await monday()).getByRole("checkbox")).not.toBeChecked();
    await user.click(within(dialog).getByRole("button", { name: "Räkna om" }));
    expect(await within(dialog).findByRole("button", { name: "Tillämpa 2" })).toBeEnabled();
    expect(within(await monday()).getByRole("checkbox")).toBeChecked();
  });

  // GRANSKNING G5b, huvud 95d644d64: G4 anpassad till rättningen.
  it("G4: a reopened dialog starts with every row ticked, and a refusal with nothing unticked says nothing about unticked rows", async () => {
    post.mockImplementation(async (path: string) => {
      if (path.endsWith("/proposal")) return WEEK;
      throw new ApiError(409, "Dagen har ändrats.", "COVER_PROPOSAL_STALE", { lessonId: "l-sv", date: TUE });
    });
    const { user, dialog } = await openWeek();
    const monday = await within(dialog).findByRole("list", { name: "Föreslagna vikarier, måndag 14 oktober" });
    await user.click(within(monday).getByRole("checkbox"));
    await user.click(within(dialog).getByRole("button", { name: "Stäng" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Fördela veckan/ }));
    const again = await screen.findByRole("dialog");
    await user.click(await within(again).findByRole("button", { name: "Tillämpa 2" }));
    expect(await within(again).findByRole("alert")).not.toHaveTextContent(/urbockad/);
  });

  it("says when there is nothing left to distribute", async () => {
    post.mockImplementation(async () => ({ ...WEEK, rows: 0, basis: [], items: [], asked: [] }));
    const { dialog } = await openWeek();
    expect(await within(dialog).findByText("Det finns inga öppna lektioner att fördela resten av veckan.")).toBeInTheDocument();
  });

  it("leaves a person out of every day and asks again", async () => {
    post.mockImplementation(async () => WEEK);
    const { user, dialog } = await openWeek();
    await user.click(await within(dialog).findByRole("button", { name: "Uteslut Bo Ek och räkna om" }));
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(`/api/v1/cover/weeks/${DATE}/proposal`, { excludeUserIds: ["t-bo"] }));
    expect(await within(dialog).findByText("Utesluten: Bo Ek")).toBeInTheDocument();
  });

  it("says how many rastvaktspass are open that week, and shows them", async () => {
    const open = {
      shiftId: "s-gard",
      date: TUE,
      absenceId: "a-anna",
      absentTeacherId: "t-anna",
      areaId: "area-gard",
      areaName: "Skolgården",
      startsAt: `${TUE}T08:00:00.000Z`,
      endsAt: `${TUE}T08:20:00.000Z`,
      decision: null,
      decidedAt: null,
      substituteId: null,
      status: "OPEN" as const,
      decisionStale: false,
      passed: false,
      outsideAbsence: false,
    };
    get.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/cover/board")) return { ...WEEK_BOARD, supervision: [open], supervisionSummary: { open: 1, covered: 0, handled: 0, passedOpen: 0 } };
      if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
      if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
      if (path === "/api/v1/retention/purged-before") return [];
      throw new Error(`unexpected GET ${path}`);
    });
    post.mockImplementation(async () => WEEK);
    const { user, dialog } = await openWeek();
    expect(await within(dialog).findByText(/^Ett rastvaktspass hos de frånvarande är öppet den här veckan\./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Visa passen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("an absent rastvakt's passes (Rastvakt i vardagen)", () => {
  const PASS = {
    shiftId: "s-gard",
    date: DATE,
    absenceId: "a-anna",
    absentTeacherId: "t-anna",
    areaId: "area-gard",
    areaName: "Skolgården",
    startsAt: `${DATE}T08:00:00.000Z`,
    endsAt: `${DATE}T08:20:00.000Z`,
    decision: null,
    decidedAt: null,
    substituteId: null,
    status: "OPEN" as const,
    decisionStale: false,
    passed: false,
    outsideAbsence: false,
  };
  const WITH_PASS: Board = {
    ...BOARD,
    items: [],
    summary: { open: 0, covered: 0, cancelled: 0, handled: 0, passedOpen: 0 },
    supervision: [PASS, { ...PASS, shiftId: "s-hall", areaId: "area-hall", areaName: "Matsalen", startsAt: `${DATE}T10:30:00.000Z`, endsAt: `${DATE}T11:00:00.000Z`, decision: "SUBSTITUTE", substituteId: "t-dan", status: "COVERED" }],
    supervisionSummary: { open: 1, covered: 1, handled: 0, passedOpen: 0 },
  };
  const passTable = () => screen.getByRole("table", { name: /^Rastvaktspass där läraren är frånvarande/ });
  const passRow = (area: string) => within(passTable()).getByRole("cell", { name: area }).closest("tr")!;

  beforeEach(() => {
    get.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/cover/board")) return WITH_PASS;
      if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
      if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
      if (path === "/api/v1/retention/purged-before") return [];
      if (path === `/api/v1/cover/supervision/s-gard/${DATE}/candidates`) {
        return {
          shiftId: "s-gard",
          date: DATE,
          candidates: [
            {
              userId: "t-bo",
              kind: "STAFF",
              score: 16,
              reasons: [
                { code: "KNOWS_AREA", params: { area: "Skolgården" }, points: 10 },
                { code: "ON_SITE", params: {}, points: 6 },
              ],
              counter: { weekLessons: 1, termLessons: 3, weekPasses: 1, termPasses: 2 },
            },
          ],
          excluded: [{ userId: "t-cia", codes: [{ code: "BUSY_SUPERVISION", params: {} }] }],
        };
      }
      throw new Error(`unexpected GET ${path}`);
    });
  });

  it("lists the passes when no lesson needs cover, each with its place, absent teacher, state and vikarie, never a reason", async () => {
    renderBoard();
    expect(await screen.findByRole("heading", { name: "Rastvakt" })).toBeInTheDocument();
    // The board names each area itself; no read of its own to wait for.
    await within(passTable()).findByRole("cell", { name: "Skolgården" });
    expect(screen.queryByText(/Inget att täcka|Inga lektioner/)).not.toBeInTheDocument();
    expect(within(passRow("Skolgården")).getByText("Behöver rastvakt")).toBeInTheDocument();
    expect(within(passRow("Skolgården")).getByText("Anna Lind")).toBeInTheDocument();
    expect(within(passRow("Matsalen")).getByText("Vikarie tillsatt")).toBeInTheDocument();
    expect(within(passRow("Matsalen")).getByText("Dan Ström")).toBeInTheDocument();
    expect(screen.getByText(/^1 behöver rastvakt · 1 med vikarie/)).toBeInTheDocument();
    // An open pass is offered a vikarie or none; a covered one only Ångra.
    expect(within(passRow("Matsalen")).queryByRole("button", { name: /Tillsätt vikarie/ })).not.toBeInTheDocument();
    expect(within(passRow("Matsalen")).getByRole("button", { name: /Ångra/ })).toBeInTheDocument();
    expect(screen.queryByText(/Sjuk|Vård av barn/)).not.toBeInTheDocument();
  });

  it("books a ranked vikarie for a pass with the status the admin saw, and leaves another without one", async () => {
    post.mockResolvedValue({ shiftId: "s-gard", date: DATE, warnings: [] });
    const user = userEvent.setup();
    renderBoard();
    await within(await screen.findByRole("table", { name: /^Rastvaktspass/ })).findByRole("cell", { name: "Skolgården" });
    await user.click(within(passRow("Skolgården")).getByRole("button", { name: /Tillsätt vikarie/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Har egna pass i Skolgården")).toBeInTheDocument();
    expect(within(dialog).getByText("2 vikariepass i veckan · 5 i terminen")).toBeInTheDocument();
    await user.click(within(dialog).getByText(/Kan inte/));
    expect(within(dialog).getByText("Har rastvakt då")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: /^Bo Ek/ }));
    await user.click(within(dialog).getByRole("button", { name: "Tillsätt" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(`/api/v1/cover/supervision/s-gard/${DATE}/decision`, {
        absenceId: "a-anna",
        kind: "SUBSTITUTE",
        substituteId: "t-bo",
        expected: "OPEN",
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("Vikarien är inbokad. Hen får en notis om passet.");

    await user.click(within(passRow("Skolgården")).getByRole("button", { name: /Utan ersättare/ }));
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith(`/api/v1/cover/supervision/s-gard/${DATE}/decision`, {
        absenceId: "a-anna",
        kind: "NO_COVER",
        expected: "OPEN",
      }),
    );
  });

  it("says a decision is left on a day its pass no longer runs, and offers Ångra alone, even with the vikarie away", async () => {
    const answer = get.getMockImplementation()!;
    get.mockImplementation(async (path: string) =>
      path.startsWith("/api/v1/cover/board")
        ? {
            ...WITH_PASS,
            supervision: [{ ...PASS, decision: "SUBSTITUTE", substituteId: "t-dan", decisionStale: true, runs: false }],
            supervisionSummary: { open: 1, covered: 0, handled: 0, passedOpen: 0 },
          }
        : answer(path),
    );
    renderBoard();
    await within(await screen.findByRole("table", { name: /^Rastvaktspass/ })).findByRole("cell", { name: "Skolgården" });
    expect(within(passRow("Skolgården")).getByText(/Passet går inte längre den dagen/)).toBeInTheDocument();
    expect(within(passRow("Skolgården")).queryByRole("button", { name: /Tillsätt vikarie/ })).not.toBeInTheDocument();
    expect(within(passRow("Skolgården")).queryByRole("button", { name: /Utan ersättare/ })).not.toBeInTheDocument();
    expect(within(passRow("Skolgården")).getByRole("button", { name: /Ångra/ })).toBeInTheDocument();
  });

  it("marks every pass decision as Drift's, so a reading administrator is shown none of them", async () => {
    renderBoard();
    await within(await screen.findByRole("table", { name: /^Rastvaktspass/ })).findByRole("cell", { name: "Skolgården" });
    for (const name of [/^Tillsätt vikarie/, /^Utan ersättare/]) {
      expect(within(passRow("Skolgården")).getByRole("button", { name }).closest("[data-writes]")).toHaveAttribute("data-writes", "DRIFT");
    }
    expect(within(passRow("Matsalen")).getByRole("button", { name: /^Ångra/ }).closest("[data-writes]")).toHaveAttribute("data-writes", "DRIFT");
  });

  it("says a pass decided by somebody else meanwhile in words, and reads the board again", async () => {
    post.mockRejectedValue(new ApiError(409, "Passet har ändrats sedan tavlan lästes.", "COVER_STALE", { current: "HANDLED" }));
    const user = userEvent.setup();
    renderBoard();
    await within(await screen.findByRole("table", { name: /^Rastvaktspass/ })).findByRole("cell", { name: "Skolgården" });
    const reads = get.mock.calls.filter(([path]) => String(path).startsWith("/api/v1/cover/board")).length;
    await user.click(within(passRow("Skolgården")).getByRole("button", { name: /Utan ersättare/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Passet har ändrats sedan tavlan lästes. Tavlan är uppdaterad – titta igen innan du bestämmer."),
    );
    await waitFor(() =>
      expect(get.mock.calls.filter(([path]) => String(path).startsWith("/api/v1/cover/board")).length).toBeGreaterThan(reads),
    );
  });

  it("closes the suggestions of a pass the gateway says is no longer the board's, says why and reads the board again", async () => {
    const answer = get.getMockImplementation()!;
    get.mockImplementation(async (path: string) => {
      if (path === `/api/v1/cover/supervision/s-gard/${DATE}/candidates`) {
        throw new ApiError(404, "Passet berörs inte av frånvaron.", "SUPERVISION_COVER_NOT_AFFECTED");
      }
      return answer(path);
    });
    const user = userEvent.setup();
    renderBoard();
    await within(await screen.findByRole("table", { name: /^Rastvaktspass/ })).findByRole("cell", { name: "Skolgården" });
    const reads = get.mock.calls.filter(([path]) => String(path).startsWith("/api/v1/cover/board")).length;
    await user.click(within(passRow("Skolgården")).getByRole("button", { name: /Tillsätt vikarie/ }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Passet berörs inte längre av frånvaron. Tavlan är uppdaterad."),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByText(/Förslagen kunde inte hämtas/)).not.toBeInTheDocument();
    await waitFor(() =>
      expect(get.mock.calls.filter(([path]) => String(path).startsWith("/api/v1/cover/board")).length).toBeGreaterThan(reads),
    );
  });

  it("says a decision is left on an absence withdrawn by an older API, and offers Ångra alone", async () => {
    const answer = get.getMockImplementation()!;
    get.mockImplementation(async (path: string) =>
      path.startsWith("/api/v1/cover/board")
        ? { ...WITH_PASS, supervision: [{ ...PASS, decision: "SUBSTITUTE", substituteId: "t-dan", status: "COVERED", absenceActive: false }] }
        : answer(path),
    );
    renderBoard();
    await within(await screen.findByRole("table", { name: /^Rastvaktspass/ })).findByRole("cell", { name: "Skolgården" });
    expect(within(passRow("Skolgården")).getByText(/Frånvaron är återkallad/)).toBeInTheDocument();
    expect(within(passRow("Skolgården")).queryByRole("button", { name: /Tillsätt vikarie/ })).not.toBeInTheDocument();
    expect(within(passRow("Skolgården")).getByRole("button", { name: /Ångra/ })).toBeInTheDocument();
  });

  it("undoes a pass's decision by its pass and date", async () => {
    del.mockResolvedValue({ shiftId: "s-hall", date: DATE });
    const user = userEvent.setup();
    renderBoard();
    await within(await screen.findByRole("table", { name: /^Rastvaktspass/ })).findByRole("cell", { name: "Matsalen" });
    await user.click(within(passRow("Matsalen")).getByRole("button", { name: /Ångra/ }));
    await waitFor(() => expect(del).toHaveBeenCalledWith(`/api/v1/cover/supervision/s-hall/${DATE}/decision`));
    expect(toast.success).toHaveBeenCalledWith("Beslutet är ångrat.");
  });
});

describe("a vikarie who is at another school of the huvudman then", () => {
  const SENTENCE = "Dan Ström står också på Skola h då, enligt schemat där.";
  const boardIs = (board: Board) => {
    get.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/cover/board")) return board;
      if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
      if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
      if (path === "/api/v1/retention/purged-before") return [];
      throw new Error(`unexpected GET ${path}`);
    });
  };
  const AT = [{ teacherId: "t-dan", schools: "Skola h" }];
  const PASS = {
    shiftId: "s-hall",
    date: DATE,
    absenceId: "a-anna",
    absentTeacherId: "t-anna",
    areaId: "area-hall",
    areaName: "Matsalen",
    startsAt: `${DATE}T10:30:00.000Z`,
    endsAt: `${DATE}T11:00:00.000Z`,
    decision: "SUBSTITUTE" as const,
    decidedAt: null,
    substituteId: "t-dan",
    status: "COVERED" as const,
    decisionStale: false,
    passed: false,
    outsideAbsence: false,
  };

  it("says it on the lesson's row and in the phone's list, under the vikarie, and on no other row", async () => {
    boardIs({ ...BOARD, items: [OPEN_MA, { ...COVERED, elsewhere: AT }] });
    renderBoard();
    await screen.findByRole("table", { name: /^Lektioner som behöver vikarie/ });
    expect(within(rowOf("Svenska")).getByText(SENTENCE)).toBeInTheDocument();
    expect(within(rowOf("Matematik")).queryByText(SENTENCE)).not.toBeInTheDocument();
    expect(within(phoneList()).getByText(SENTENCE)).toBeInTheDocument();
    // The day's figures count work to do, and this is not counted.
    expect(screen.queryByText("Det gick inte att läsa om en vikarie", { exact: false })).not.toBeInTheDocument();
  });

  it("says it on a rastvakt's pass too", async () => {
    boardIs({ ...BOARD, items: [], supervision: [{ ...PASS, elsewhere: AT }], supervisionSummary: { open: 0, covered: 1, handled: 0, passedOpen: 0 } });
    renderBoard();
    const passes = await screen.findByRole("table", { name: /^Rastvaktspass där läraren är frånvarande/ });
    expect(within(within(passes).getByRole("cell", { name: "Matsalen" }).closest("tr")!).getByText(SENTENCE)).toBeInTheDocument();
    expect(screen.getAllByText(SENTENCE)).toHaveLength(2);
  });

  it("says that the other school could not be read, so that no line is not taken for an answer", async () => {
    boardIs({ ...BOARD, elsewhereUnread: true });
    renderBoard();
    expect(await screen.findByText("Det gick inte att läsa om en vikarie också står på en annan skola.")).toBeInTheDocument();
  });
});

describe("the board's realtime", () => {
  const window = { from: "2030-10-14", to: "2030-10-20" };

  it("refetches on a cover change that touches the dates on screen, and not on one that does not", () => {
    expect(shouldRefetch("cover_board_updated", { from: "2030-10-16", to: "2030-10-16", changedAt: "x" }, window)).toBe(true);
    expect(shouldRefetch("cover_board_updated", { from: "2030-10-21", to: "2030-10-22" }, window)).toBe(false);
  });

  it("refetches an open candidate list too: another admin's booking can take one of its people", () => {
    expect(REFETCHED_ON_EVENT.map((key) => key[0])).toEqual(["coverBoard", "coverCandidates"]);
  });

  it("refetches on a published or regenerated timetable, and on a payload it cannot read", () => {
    expect(shouldRefetch("master_timetable_updated", {}, window)).toBe(true);
    expect(shouldRefetch("cover_board_updated", null, window)).toBe(true);
    expect(shouldRefetch("timetable_presence", {}, window)).toBe(false);
  });
});

describe("Vikarie till markerade", () => {
  const ITEMS = [
    { lessonId: "l-ma", absenceId: "a-anna" },
    { lessonId: "l-en", absenceId: "a-anna" },
  ];
  const ranking = (): SubstitutePreview => ({
    basis: "a".repeat(64),
    rows: null,
    candidates: [
      { userId: "t-bo", kind: "STAFF", rows: 2, clean: 1, counter: { weekLessons: 1, termLessons: 3 } },
      { userId: "t-cia", kind: "POOL", rows: 1, clean: 1, counter: { weekLessons: 0, termLessons: 0 } },
    ],
    outOfReach: 2,
  });
  const row = (lessonId: string, overrides: Partial<SubstituteRow>): SubstituteRow => ({
    lessonId,
    absenceId: "a-anna",
    take: true,
    verdict: "OK",
    warnings: [],
    fingerprint: `${lessonId}-seen`,
    follows: null,
    refusal: null,
    current: null,
    ...overrides,
  });
  /** The preview of the two ticked lessons: the English one warns, and is ticked only when the ticks say so. */
  const judged = (body: { items: { lessonId: string; take?: boolean; approved?: string[] }[] }): SubstitutePreview => {
    const english = body.items.find((item) => item.lessonId === "l-en")?.take === true;
    return {
      basis: (english ? "c" : "b").repeat(64),
      candidates: null,
      outOfReach: 0,
      rows: [
        row("l-ma", {}),
        row("l-en", { take: english, verdict: "WARNING", fingerprint: "lunch-30", warnings: [{ code: "COVER_BREAKS_LUNCH", params: { minutes: 30 } }] }),
      ],
    };
  };

  /** Ticks the two open lessons and opens the dialog. */
  async function open(user: ReturnType<typeof userEvent.setup>) {
    renderBoard();
    await screen.findByRole("cell", { name: "Matematik" });
    await user.click(within(rowOf("Matematik")).getByRole("checkbox"));
    await user.click(within(rowOf("Engelska")).getByRole("checkbox"));
    const button = screen.getByRole("button", { name: "Vikarie … (2)" });
    expect(button).toHaveAttribute("data-writes", "DRIFT");
    await user.click(button);
    return screen.findByRole("dialog");
  }

  it("ranks the people, counts the rows for the one chosen, and writes the ticked rows with their warnings approved", async () => {
    post.mockImplementation(async (path: string, body: { substituteId?: string; items: { lessonId: string; take?: boolean }[] }) => {
      if (path.endsWith("/substitute/preview")) return body.substituteId ? judged(body) : ranking();
      if (path === "/api/v1/cover/bulk/substitute") return { applied: 2 };
      throw new Error(`unexpected POST ${path}`);
    });
    const user = userEvent.setup();
    const dialog = await open(user);
    const bo = await within(dialog).findByRole("button", { name: /Bo Ek/ });
    expect(bo).toHaveTextContent("kan ta 2 av 2");
    expect(bo).toHaveTextContent("1 vikarielektion den här veckan, 3 den här terminen");
    expect(within(dialog).getByRole("button", { name: /Cia Holm/ })).toHaveTextContent("Vikarie i poolen");
    expect(within(dialog).getByText("2 personer kan inte ta någon av lektionerna.")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/api/v1/cover/bulk/substitute/preview", { items: ITEMS });

    await user.click(bo);
    expect(await within(dialog).findByText("1 av 2 lektioner är ibockade.")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/api/v1/cover/bulk/substitute/preview", { substituteId: "t-bo", items: ITEMS });
    const [maths, english] = within(dialog).getAllByRole("checkbox");
    expect(maths).toBeChecked();
    expect(english).not.toBeChecked();
    expect(english).toHaveAccessibleDescription("Varning: Vikarien förlorar sin lunch på 30 min.");

    // Ticked by the person: counted again, with every tick sent.
    await user.click(english!);
    expect(await within(dialog).findByText("2 av 2 lektioner är ibockade.")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("/api/v1/cover/bulk/substitute/preview", {
      substituteId: "t-bo",
      items: [{ ...ITEMS[0], take: true }, { ...ITEMS[1], take: true, approved: ["COVER_BREAKS_LUNCH"] }],
    });
    await user.click(within(dialog).getByRole("button", { name: "Tillsätt på 2 lektioner" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cover/bulk/substitute", {
        substituteId: "t-bo",
        basis: "c".repeat(64),
        items: [
          { ...ITEMS[0], take: true, fingerprint: "l-ma-seen" },
          { ...ITEMS[1], take: true, fingerprint: "lunch-30" },
        ],
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("Bo Ek är tillsatt på 2 lektioner.");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.queryByText("2 valda")).not.toBeInTheDocument();
  });

  it.each([
    [new ApiError(409, "New warning.", "COVER_NEW_WARNING", { lessonId: "l-en" }), /^.*Engelska · 8B: Det har tillkommit en varning sedan du såg raderna\./],
    [new ApiError(409, "Stale.", "COVER_PROPOSAL_STALE"), /^Något har ändrats sedan raderna räknades fram\. Ingenting sparades; raderna räknas om\.$/],
  ])("keeps the dialog and counts again when the write is refused (%#)", async (refusal, sentence) => {
    let previews = 0;
    post.mockImplementation(async (path: string, body: { substituteId?: string; items: { lessonId: string; take?: boolean }[] }) => {
      if (path.endsWith("/substitute/preview")) {
        if (!body.substituteId) return ranking();
        previews += 1;
        return judged(body);
      }
      throw refusal;
    });
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.click(await within(dialog).findByRole("button", { name: /Bo Ek/ }));
    await user.click(await within(dialog).findByRole("button", { name: "Tillsätt på 1 lektion" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(sentence)));
    await waitFor(() => expect(previews).toBe(2));
    expect(within(dialog).getByRole("checkbox", { name: /Matematik/ })).toBeChecked();
  });

  /** Opens the dialog for Bo Ek, with the preview answered by `answer` and the write by `{ applied }`. */
  async function forBo(answer: (body: { items: { lessonId: string; take?: boolean; approved?: string[] }[] }) => unknown) {
    post.mockImplementation(async (path: string, body: { substituteId?: string; items: { lessonId: string; take?: boolean }[] }) => {
      if (path.endsWith("/substitute/preview")) return body.substituteId ? answer(body) : ranking();
      return { applied: 1 };
    });
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.click(await within(dialog).findByRole("button", { name: /Bo Ek/ }));
    return { user, dialog, boxes: () => within(dialog).getAllByRole("checkbox") };
  }

  /** The maths lesson warns and starts unticked; the English one warns once the maths one is ticked, unless its own warning was ticked on. */
  const daily = (body: { items: { lessonId: string; take?: boolean; approved?: string[] }[] }): SubstitutePreview => {
    const item = (lessonId: string) => body.items.find((entry) => entry.lessonId === lessonId)!;
    const maths = item("l-ma").take === true;
    const capped = maths ? [{ code: "COVER_EXCEEDS_DAILY_CAP", params: { minutes: 60 } }] : [];
    const through = capped.length === 0 || item("l-en").approved?.includes("COVER_EXCEEDS_DAILY_CAP") === true;
    return {
      basis: "b".repeat(64),
      candidates: null,
      outOfReach: 0,
      rows: [
        row("l-ma", { take: maths, verdict: "WARNING", warnings: [{ code: "COVER_BREAKS_LUNCH", params: { minutes: 30 } }] }),
        row("l-en", { take: item("l-en").take !== false && through, verdict: capped.length ? "WARNING" : "OK", warnings: capped, fingerprint: capped.length ? "capped" : "clean" }),
      ],
    };
  };

  it("says that a ticked row got a warning and is no longer ticked, and writes it only once it is ticked with it", async () => {
    const { user, dialog, boxes } = await forBo(daily);
    expect(await within(dialog).findByText("1 av 2 lektioner är ibockade.")).toBeInTheDocument();
    await user.click(boxes()[0]!);
    const status = await within(dialog).findByText("En rad har fått en varning och är inte längre ibockad. 1 av 2 lektioner är ibockade.");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(boxes()[0]).toBeChecked();
    expect(boxes()[1]).not.toBeChecked();
    // The focus stays on the box that was pressed.
    expect(boxes()[0]).toHaveFocus();

    // Ticked with the warning on it: the codes go along, and what is written is what was shown.
    await user.click(boxes()[1]!);
    expect(await within(dialog).findByText("2 av 2 lektioner är ibockade.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Tillsätt på 2 lektioner" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/api/v1/cover/bulk/substitute", {
        substituteId: "t-bo",
        basis: "b".repeat(64),
        items: [
          { ...ITEMS[0], take: true, fingerprint: "l-ma-seen" },
          { ...ITEMS[1], take: true, fingerprint: "capped" },
        ],
      }),
    );
  });

  it("does not tick an unticked row again by itself when the warning goes", async () => {
    const { user, dialog, boxes } = await forBo(daily);
    await within(dialog).findByText("1 av 2 lektioner är ibockade.");
    await user.click(boxes()[0]!);
    await within(dialog).findByText(/^En rad har fått en varning/);
    await user.click(boxes()[0]!);
    expect(await within(dialog).findByText("0 av 2 lektioner är ibockade.")).toBeInTheDocument();
    expect(boxes()[1]).not.toBeChecked();
    expect(post).toHaveBeenLastCalledWith("/api/v1/cover/bulk/substitute/preview", {
      substituteId: "t-bo",
      items: [{ ...ITEMS[0], take: false }, { ...ITEMS[1], take: false }],
    });
  });

  it("moves the box as it is pressed, before the rows are counted", async () => {
    let answer: (value: unknown) => void = () => {};
    const { user, boxes, dialog } = await forBo((body) => {
      if (body.items.every((item) => item.take === undefined)) return judged(body);
      return new Promise((resolve) => (answer = () => resolve(judged(body))));
    });
    await within(dialog).findByText("1 av 2 lektioner är ibockade.");
    await user.click(boxes()[1]!);
    expect(within(dialog).getByText("Räknar om …")).toBeInTheDocument();
    expect(boxes()[1]).toBeChecked();
    expect(boxes()[0]).toBeChecked();
    answer(undefined);
    expect(await within(dialog).findByText("2 av 2 lektioner är ibockade.")).toBeInTheDocument();
  });

  it("keeps an earlier press when another box is pressed while the first is counted", async () => {
    const { user, boxes, dialog } = await forBo((body) => (body.items.every((item) => item.take === undefined) ? judged(body) : new Promise(() => {})));
    await within(dialog).findByText("1 av 2 lektioner är ibockade.");
    // The first out and the second in, neither counted yet.
    await user.click(boxes()[0]!);
    await user.click(boxes()[1]!);
    expect(boxes()[0]).not.toBeChecked();
    expect(boxes()[1]).toBeChecked();
    expect(post).toHaveBeenLastCalledWith("/api/v1/cover/bulk/substitute/preview", {
      substituteId: "t-bo",
      items: [{ ...ITEMS[0], take: false }, { ...ITEMS[1], take: true, approved: ["COVER_BREAKS_LUNCH"] }],
    });
  });

  it("keeps the rows and the ticks when a count is refused, says why, and asks again", async () => {
    let refuse = true;
    const { user, boxes, dialog } = await forBo((body) => {
      if (refuse && body.items.some((item) => item.take !== undefined)) throw new ApiError(429, "Too many.", "TOO_MANY_REQUESTS", { seconds: 20 });
      return judged(body);
    });
    await within(dialog).findByText("1 av 2 lektioner är ibockade.");
    await user.click(boxes()[1]!);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Det gick inte att räkna fram vikarier");
    expect(alert).toHaveTextContent(/För många förfrågningar/);
    expect(boxes()).toHaveLength(2);
    expect(boxes()[1]).toBeChecked();
    expect(within(dialog).getByRole("button", { name: /^Tillsätt på/ })).toBeDisabled();
    refuse = false;
    await user.click(within(alert).getByRole("button", { name: "Försök igen" }));
    expect(await within(dialog).findByText("2 av 2 lektioner är ibockade.")).toBeInTheDocument();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says the gateway's sentence when who can take the rows is refused", async () => {
    post.mockRejectedValue(new ApiError(409, "Det föregående läsåret är inte aktiverat.", "ROLLOVER_NOT_ACTIVATED"));
    const user = userEvent.setup();
    const dialog = await open(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Det föregående läsåret är inte aktiverat.");
    expect(within(alert).getByRole("button", { name: "Försök igen" })).toBeInTheDocument();
  });

  it.each([
    ["LESSON_NOT_FOUND", "Lektionen finns inte längre. Ladda om sidan."],
    ["CALENDAR_LESSON_COMPLETED", "Lektionen är redan genomförd."],
    ["SUBSTITUTE_NOT_ACTIVE_TEACHER", "Personen är inte en aktiv lärare."],
  ])("puts a refused row's reason in words (%s)", async (code, sentence) => {
    const { boxes, dialog } = await forBo(() => ({
      basis: "b".repeat(64),
      candidates: null,
      outOfReach: 0,
      rows: [row("l-ma", { take: false, verdict: "REFUSED", refusal: { code } }), row("l-en", {})],
    }));
    await within(dialog).findByText("1 av 2 lektioner är ibockade.");
    expect(boxes()[0]).toHaveAccessibleDescription(`Går inte: ${sentence}`);
    expect(boxes()[0]).toBeDisabled();
  });

  /** Two absences on the one lesson: Anna's and Eva's. */
  const twoOnOneLesson = () => {
    const both = [pair({ lessonId: "l-ma" }), pair({ lessonId: "l-ma", absenceId: "a-eva", absentTeacherId: "t-eva" })];
    get.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/cover/board")) return { ...BOARD, items: both };
      if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
      if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
      if (path === "/api/v1/retention/purged-before") return [];
      throw new Error(`unexpected GET ${path}`);
    });
  };

  /** Ticks both and picks Bo. */
  async function bothForBo() {
    const user = userEvent.setup();
    renderBoard();
    await screen.findAllByRole("cell", { name: "Matematik" });
    for (const box of within(table()).getAllByRole("checkbox")) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Vikarie … (2)" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("button", { name: /Bo Ek/ }));
    await within(dialog).findAllByRole("checkbox");
    return { user, dialog };
  }

  it("shuts the row that goes with another of the same lesson, and says whose", async () => {
    twoOnOneLesson();
    post.mockImplementation(async (_path: string, body: { substituteId?: string; items?: { absenceId: string; take?: boolean }[] }) =>
      body.substituteId
        ? {
            basis: "d".repeat(64),
            candidates: null,
            outOfReach: 0,
            rows: [
              row("l-ma", { absenceId: "a-eva", take: body.items!.find((item) => item.absenceId === "a-eva")?.take !== false }),
              row("l-ma", { take: false, verdict: "FOLLOWS", follows: "a-eva" }),
            ],
          }
        : ranking(),
    );
    const { user, dialog } = await bothForBo();
    const [leader, follower] = within(dialog).getAllByRole("checkbox");
    expect(leader).toBeChecked();
    expect(follower).toBeDisabled();
    expect(follower).toBeChecked();
    expect(follower).toHaveAccessibleDescription("Följer med raden för Eva Lund: det är samma lektion.");
    // Counted with its leader, as the list counts it.
    expect(within(dialog).getByText("2 av 2 lektioner är ibockade.")).toBeInTheDocument();
    await user.click(leader!);
    expect(await within(dialog).findByText("0 av 2 lektioner är ibockade.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Tillsätt på 0 lektioner" })).toBeDisabled();
    expect(within(dialog).getAllByRole("checkbox")[1]).not.toBeChecked();
    await user.click(within(dialog).getAllByRole("checkbox")[0]!);
    await within(dialog).findByText("2 av 2 lektioner är ibockade.");
    // The gateway writes the leader's row alone and says one; both are covered.
    post.mockImplementationOnce(async () => ({ applied: 1 }));
    await user.click(within(dialog).getByRole("button", { name: "Tillsätt på 2 lektioner" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Bo Ek är tillsatt på 2 lektioner."));
  });

  it("says that a follower's leader cannot be done", async () => {
    twoOnOneLesson();
    post.mockImplementation(async (_path: string, body: { substituteId?: string }) =>
      body.substituteId
        ? {
            basis: "d".repeat(64),
            candidates: null,
            outOfReach: 0,
            rows: [
              row("l-ma", { absenceId: "a-eva", take: false, verdict: "REFUSED", refusal: { code: "SUBSTITUTE_ON_LESSON" } }),
              row("l-ma", { take: false, verdict: "FOLLOWS", follows: "a-eva" }),
            ],
          }
        : ranking(),
    );
    const { dialog } = await bothForBo();
    const [, follower] = within(dialog).getAllByRole("checkbox");
    expect(follower).not.toBeChecked();
    expect(follower).toHaveAccessibleDescription("Följer med raden för Eva Lund, som inte går.");
    expect(within(dialog).getByText("0 av 2 lektioner är ibockade.")).toBeInTheDocument();
  });

  it("says what a decided row has today and leaves it unticked and shut, and an open question on a row that can be ticked", async () => {
    post.mockImplementation(async (_path: string, body: { substituteId?: string }) =>
      body.substituteId
        ? {
            basis: "d".repeat(64),
            candidates: null,
            outOfReach: 0,
            rows: [
              row("l-ma", { take: false, verdict: "DECIDED", current: { status: "COVERED", decision: "SUBSTITUTE", substituteId: "t-dan", stale: false, asked: 0 } }),
              row("l-en", { take: false, current: { status: "OPEN", decision: null, substituteId: null, stale: false, asked: 2 } }),
            ],
          }
        : ranking(),
    );
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.click(await within(dialog).findByRole("button", { name: /Bo Ek/ }));
    const [maths, english] = await within(dialog).findAllByRole("checkbox");
    expect(maths).toBeDisabled();
    expect(maths).toHaveAccessibleDescription("Har redan en vikarie: Dan Ström. Ångra beslutet först om den ska bytas ut.");
    expect(english).toBeEnabled();
    expect(english).toHaveAccessibleDescription("Förfrågan ute till 2 personer. Tillsätter du här tas den tillbaka. Går.");
    expect(within(dialog).getByRole("button", { name: "Tillsätt på 0 lektioner" })).toBeDisabled();
  });

  it("says how many of the absent teacher's rastvaktspass are open in the week, with the way to them", async () => {
    const passes = [
      { shiftId: "p1", status: "OPEN", passed: false, absentTeacherId: "t-anna" },
      { shiftId: "p2", status: "COVERED", passed: false, absentTeacherId: "t-anna" },
      { shiftId: "p3", status: "OPEN", passed: false, absentTeacherId: "t-eva" },
    ].map((pass) => ({
      ...pass,
      date: DATE,
      absenceId: "a-anna",
      areaId: "yard",
      areaName: "Skolgården",
      startsAt: `${DATE}T08:00:00.000Z`,
      endsAt: `${DATE}T08:20:00.000Z`,
      decision: null,
      decidedAt: null,
      substituteId: null,
      decisionStale: false,
      outsideAbsence: false,
    }));
    get.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/cover/board")) return { ...BOARD, supervision: passes };
      if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
      if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
      if (path === "/api/v1/retention/purged-before") return [];
      throw new Error(`unexpected GET ${path}`);
    });
    post.mockResolvedValue(ranking());
    const user = userEvent.setup();
    const dialog = await open(user);
    expect(
      await within(dialog).findByText("Ett rastvaktspass hos de frånvarande är öppet den här veckan. Vikarien tar lektionerna, inte passen."),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Visa passen" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("tab", { name: "Vecka" })).toHaveAttribute("aria-selected", "true");
  });

  it("does not take more than sixty ticked lessons, and says why", async () => {
    const many = Array.from({ length: 61 }, (_, i) => pair({ lessonId: `l-${i}` }));
    get.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/v1/cover/board")) return { ...BOARD, items: many };
      if (path.startsWith("/api/v1/cover/counter")) return { date: DATE, rows: [] };
      if (path.startsWith("/api/v1/cover/fairness")) return { from: DATE, to: DATE, rows: [] };
      if (path === "/api/v1/retention/purged-before") return [];
      throw new Error(`unexpected GET ${path}`);
    });
    const user = userEvent.setup({ delay: null });
    renderBoard();
    await screen.findAllByRole("cell", { name: "Matematik" });
    for (const box of within(table()).getAllByRole("checkbox")) await user.click(box);
    expect(screen.getByRole("button", { name: "Vikarie … (61)" })).toBeDisabled();
    expect(screen.getByText("Högst 60 lektioner åt gången för en vikarie.")).toBeInTheDocument();
    // Sixty-one presses on a board of sixty-one rows: most of the default five seconds on its own.
  }, 20_000);
});
