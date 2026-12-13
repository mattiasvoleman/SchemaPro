import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlacementBoard } from "@/lib/placement-board";
import { ApiError } from "@/lib/api";
import { placementBoardKey } from "@/lib/placement-board-queries";
import PlacementsPage from "./page";

/**
 * Skriv in förläggningarna on Förlägg i veckan (E4b): the button beside Kontrollera veckan, the dialog behind a lazy import that is not drawn (or fetched) before the press, the names the dialog gets of the
 * förläggningar it leaves, and that the dialog is of the year the page shows. The dialog itself is tested apart (components/placements/write-in-dialog.test.tsx). The scaffolding is
 * page.week-check.test.tsx's, kept apart so that the other features of this page do not edit one file.
 */

const state = vi.hoisted(() => ({
  board: undefined as unknown,
  jobs: [] as Array<{ id: string; status: string; solverStatus: string | null; finishedAt: string | null; createdAt: string }>,
}));

/** The year choice the page was given, which a test calls to change year. */
const choose = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api }));
/** The läsår the page shows, which a test sets to change it (the real hook is the Läsår choice of the header). */
const planning = vi.hoisted(() => ({ year: { id: "y1", name: "2026/27", startDate: "2026-08-15", endDate: "2027-06-11", isActive: true } }));
vi.mock("@/lib/planning-year", () => ({
  usePlanningYear: () => ({
    year: planning.year,
    active: { id: "y1" },
    successor: null,
    choose,
    rosters: null,
    rostersFailed: false,
  }),
}));
vi.mock("@/components/profile-context", () => ({
  useProfile: () => ({ profile: { adminProfile: "SCHEMALAGGARE" } }),
  useReadOnly: () => false,
}));
vi.mock("@/lib/queries", () => ({
  useGroups: () => ({ data: [{ id: "g-7a", academicYearId: "y1", name: "7A", kind: "CLASS", gradeLevel: 7 }], isLoading: false }),
  useSubjects: () => ({ data: [{ id: "s-ma", name: "Matematik", color: "#2563eb" }], isLoading: false }),
  useRooms: () => ({ data: [{ id: "r-a12", name: "A12" }], isLoading: false }),
  usePeople: () => ({ data: [{ id: "anna", role: "TEACHER", firstName: "Anna", lastName: "Ek", isActive: true }], isLoading: false }),
  useConstraints: () => ({ data: [] }),
  useFrameTimes: () => ({ data: [] }),
  useGroupMemberships: () => ({ data: [] }),
  useRoomPreferences: () => ({ data: [] }),
  useOptimizationHistory: () => ({ data: state.jobs }),
}));
/** The dialog, as a stub that says what the page gave it: the year, and the names the page makes of a förläggning left. Counted when its module is fetched. */
const dialog = vi.hoisted(() => ({ fetched: 0 }));
vi.mock("@/components/placements/write-in-dialog", () => {
  dialog.fetched += 1;
  return {
    WriteInDialog: ({ year, nameOf, onClose }: { year: { id: string; name: string; isActive: boolean }; nameOf: (left: { rowId: string; requirementId?: string; blockId?: string }) => string; onClose: () => void }) => (
      <div data-testid="write-in-dialog" data-year={year.id} data-active={String(year.isActive)}>
        <p data-testid="name-row">{nameOf({ rowId: "row-1", requirementId: "post-ma" })}</p>
        <p data-testid="name-gone">{nameOf({ rowId: "no-such-row", requirementId: "post-ma" })}</p>
        <p data-testid="name-block">{nameOf({ rowId: "block-row", blockId: "b-1" })}</p>
        <p data-testid="name-block-gone">{nameOf({ rowId: "block-row", blockId: "no-such-block" })}</p>
        <button onClick={onClose}>stub-close</button>
      </div>
    ),
  };
});
vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, ...rest }: { children: React.ReactNode }) => <a {...rest}>{children}</a>,
}));
vi.mock("next-intl", () => ({
  useLocale: () => "sv",
  useTranslations: () =>
    Object.assign(
      (key: string, values?: Record<string, unknown>) => (values ? `${key}(${Object.values(values).join("|")})` : key),
      { has: () => true },
    ),
}));

const row = (id: string, day: number, start: string, over: Partial<PlacementBoard["placements"][number]> = {}): PlacementBoard["placements"][number] => ({
  id,
  requirementId: "post-ma",
  dayOfWeek: day,
  startTime: start,
  endTime: `${String(Number(start.slice(0, 2)) + 1).padStart(2, "0")}${start.slice(2)}`,
  minutes: 60,
  roomId: "r-a12",
  roomName: "A12",
  recurrence: "ALL_WEEKS",
  teacherId: null,
  changedAt: "2026-11-16T08:00:00.000Z",
  verdict: { ok: true },
  ...over,
});

const board = (over: Partial<PlacementBoard> = {}): PlacementBoard => ({
  academicYearId: "y1",
  timetable: { placedLessons: 2, writtenAt: "2026-11-16T09:00:00.000Z" },
  // No parallel block in this world (the board of a gateway before the blocks, or a year with none).
  blocks: [],
  posts: [
    {
      id: "post-ma",
      studentGroupId: "g-7a",
      subjectId: "s-ma",
      teacherId: "anna",
      coTeacherId: null,
      recurrence: "ALL_WEEKS",
      startDate: null,
      endDate: null,
      cannotPlace: null,
      parts: [{ teacherId: "anna", minutes: 60, count: 3, locked: 0, placed: 2, left: 1, cannotPlace: null }],
      rowsKey: "k000000000000001",
    },
  ],
  placements: [row("row-1", 2, "10:00"), row("row-2", 4, "13:00")],
  kept: [],
  meals: [],
  ...over,
});


let client: QueryClient;
const renderPage = () => {
  window.history.replaceState(null, "", "/sv/admin/placements");
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PlacementsPage />
    </QueryClientProvider>,
  );
};
const ready = async () => {
  await screen.findByTestId("placement-summary");
};
const openButton = () => screen.getByRole("button", { name: "openButton" });
const renderBlocks = (): PlacementBoard["blocks"] => [
  {
    id: "b-1",
    name: "Språkval åk 7",
    memberIds: ["post-ma"],
    lengths: [60],
    recurrence: "ALL_WEEKS",
    followsBlockId: null,
    cannotPlace: null,
    rows: [{ id: "block-row", dayOfWeek: 3, startTime: "09:00", endTime: "10:00", minutes: 60, recurrence: "ALL_WEEKS", rooms: [], changedAt: "2026-11-16T09:00:00.000Z", verdicts: [] }],
    rowsKey: "e3b0c44298fc1c14",
  },
];

beforeEach(() => {
  state.board = board({ blocks: renderBlocks() });
  state.jobs = [];
  planning.year = { id: "y1", name: "2026/27", startDate: "2026-08-15", endDate: "2027-06-11", isActive: true };
  choose.mockReset();
  api.get.mockReset().mockImplementation(async () => structuredClone(state.board));
  api.put.mockReset();
  api.post.mockReset();
});

afterEach(() => {
  window.history.replaceState(null, "", "/sv/admin/placements");
  vi.restoreAllMocks();
});

describe("the button Skriv in förläggningarna", () => {
  it("carries the areas of its route, as Kontrollera veckan's does, and is not pressed for the school: no dialog and no request when the page opens", async () => {
    renderPage();
    await ready();

    expect(openButton()).toHaveAttribute("data-writes", "SCHEMALAGGNING DRIFT");
    expect(openButton()).toBeEnabled();
    expect(screen.queryByTestId("write-in-dialog")).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
    // The module of the dialog is not fetched either (this is the first test of the file, before any press has fetched it): the route has no bytes to spare.
    expect(dialog.fetched).toBe(0);
  });

  it("is switched off until the week is drawn: the dialog names its rows by the week", async () => {
    api.get.mockImplementation(() => new Promise(() => undefined));
    renderPage();

    expect(openButton()).toBeDisabled();
  });

  it("opens the dialog for the year the page shows, and closes it again", async () => {
    renderPage();
    await ready();
    const user = userEvent.setup();

    await user.click(openButton());
    const open = await screen.findByTestId("write-in-dialog");
    expect(dialog.fetched).toBe(1);
    expect(open).toHaveAttribute("data-year", "y1");
    expect(open).toHaveAttribute("data-active", "true");
    await user.click(within(open).getByRole("button", { name: "stub-close" }));

    expect(screen.queryByTestId("write-in-dialog")).toBeNull();
  });

  it("gives the dialog the next year, and that it is not the active one, when that is the year planned", async () => {
    planning.year = { id: "y2", name: "2027/28", startDate: "2027-08-15", endDate: "2028-06-11", isActive: false };
    state.board = board({ academicYearId: "y2", blocks: renderBlocks() });
    renderPage();
    await ready();

    await userEvent.setup().click(openButton());

    const open = await screen.findByTestId("write-in-dialog");
    expect(open).toHaveAttribute("data-year", "y2");
    expect(open).toHaveAttribute("data-active", "false");
  });

  it("names a förläggning left by its post and the day and clock of its row, a block's by the block and the day and clock of its lesson, and a row the week no longer has by its post alone", async () => {
    renderPage();
    await ready();

    await userEvent.setup().click(openButton());

    // The translators of this file echo their keys, so the day is its number: "2 10:00–11:00" is Tuesday at ten.
    expect((await screen.findByTestId("name-row")).textContent).toBe("Matematik 7A 2 10:00–11:00");
    expect(screen.getByTestId("name-gone").textContent).toBe("Matematik 7A");
    expect(screen.getByTestId("name-block").textContent).toBe("Språkval åk 7 3 09:00–10:00");
    // A block the board does not have is named as one, never as nothing (an empty name leaves a line that begins with a colon).
    expect(screen.getByTestId("name-block-gone").textContent).toBe("gone");
  });
});
