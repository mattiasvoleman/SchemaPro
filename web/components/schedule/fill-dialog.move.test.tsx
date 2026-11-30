import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { BoardTray } from "@/lib/board-tray";
import type { FillProposal } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * LÄGG DET SOM GÅR, "FÅR FLYTTA" (E7a PR 2), the dialog: the choice and its cap, what the answer says of the lessons it moves, what Ta in and its Ångra say, and what it asks.
 * The gateway finds the moves and writes them; what is held here is that the page asks for them only when it is told to, with the cap it was given, and that it never says
 * "ingenting flyttades" of an answer that moved something.
 */

const propose = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn(), loading: vi.fn() }));
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), proposeFill: propose, applyFill: apply, undoFill: undo }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));

const TRAY: BoardTray = { academicYearId: "y1", bricks: [], tally: { lessons: 40, laid: 37, placedByRow: 0, left: 3 }, groups: [{ studentGroupId: "g1", left: 3 }] };
const groups = new Map([["g1", { name: "7A", gradeLevel: 7 }]]);
const subjects = new Map([["s1", { name: "Matematik" }], ["s2", { name: "Svenska" }]]);
const brick = (key: string, over: Record<string, unknown> = {}) => ({ key, postId: "p1", studentGroupId: "g1", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null, ...over });
const MOVED = {
  lessonId: "l9",
  subjectId: "s2",
  studentGroupId: "g1",
  teacherId: "t2",
  forBrick: "k1",
  from: { dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r1" },
  to: { dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: "r1" },
};
const MOVING: FillProposal = {
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: 3,
  placed: [{ ...brick("k1"), dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r1", noRoom: false, moves: 1 }],
  left: [{ ...brick("k2"), reason: "NO_FREE_START" }, { ...brick("k3"), reason: "JUDGE" }],
  moved: [MOVED],
  truncated: false,
};

let client: QueryClient;
const view = (locale: "sv" | "en" = "sv") =>
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en}>
        <FillDialog open onClose={() => undefined} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
const choice = () => screen.getByRole("checkbox", { name: /Får lektioner som redan ligger flyttas|May lessons that already stand be moved/ }) as HTMLInputElement;
const proposeNow = async (label = /^Föreslå$/) => {
  await screen.findByRole("option", { name: "7A (3 kvar)" });
  fireEvent.click(screen.getByRole("button", { name: label }));
  await waitFor(() => expect(propose).toHaveBeenCalled());
};

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  propose.mockReset().mockResolvedValue(MOVING);
  apply.mockReset().mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [{ key: "k1", lessonId: "l1", created: true, noRoom: false }], moved: ["l9"] });
  undo.mockReset().mockResolvedValue({ restoredLessons: 40, safetyVersionId: "v2" });
  fetchTray.mockReset().mockResolvedValue(TRAY);
  for (const fn of Object.values(toast)) fn.mockReset();
  toast.loading.mockReturnValue("loading-1");
  fillPreview.set(null);
});

afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("the choice", () => {
  it("is off to begin with, says what it does, and asks the gateway to move nothing: the request has no mayMove", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    expect(choice().checked).toBe(false);
    expect(screen.getByText(/En låst lektion flyttas aldrig/)).toBeTruthy();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    await proposeNow();
    expect(propose.mock.calls[0]![0]).toEqual({ academicYearId: "y1", scope: "CLASS", studentGroupId: "g1" });
  });

  it("asks with the cap when it is on: a number box of its own, with the default of five", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(choice());
    const box = screen.getByRole("spinbutton", { name: /Högst så många lektioner flyttas/ }) as HTMLInputElement;
    expect(box.value).toBe("5");
    await proposeNow();
    expect(propose.mock.calls[0]![0]).toMatchObject({ scope: "CLASS", mayMove: { max: 5 } });
  });

  it.each([
    ["12", 12],
    ["0", 5],
    ["", 5],
    ["-3", 1],
    ["2.7", 2],
    ["99", 30],
  ])("sends the cap %j as %d: a whole number from one to what the gateway takes, and the default for what is not a number", async (typed, sent) => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(choice());
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: typed } });
    await proposeNow();
    expect((propose.mock.calls[0]![0] as { mayMove: { max: number } }).mayMove.max).toBe(sent);
  });

  it.each([
    ["0", "5"],
    ["", "5"],
    ["-3", "1"],
    ["2.7", "2"],
    ["99", "30"],
    ["12", "12"],
  ])("shows the number it asked for in the box, not what was typed: %j is shown as %s once it is asked (g546 L-6)", async (typed, shown) => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(choice());
    const box = screen.getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(box, { target: { value: typed } });
    await proposeNow();
    expect(String((propose.mock.calls[0]![0] as { mayMove: { max: number } }).mayMove.max)).toBe(shown);
    expect(box.value).toBe(shown);
  });

  it("shows the number that will be asked as soon as the box is left, before anything is asked", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(choice());
    const box = screen.getByRole("spinbutton") as HTMLInputElement;
    fireEvent.change(box, { target: { value: "99" } });
    // Typing leaves what is typed alone: "1" on the way to "12" is not rewritten under the hand.
    expect(box.value).toBe("99");
    fireEvent.blur(box);
    expect(box.value).toBe("30");
    expect(propose).not.toHaveBeenCalled();
  });

  it("is said in English as well", async () => {
    view("en");
    await screen.findByRole("option", { name: "7A (3 left)" });
    fireEvent.click(choice());
    expect(screen.getByRole("spinbutton", { name: /At most this many lessons are moved/ })).toBeTruthy();
    expect(screen.getByText(/A locked lesson is never moved/)).toBeTruthy();
  });

  it("asks again without it when it is turned off: the next proposal moves nothing", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(choice());
    await proposeNow();
    propose.mockClear();
    fireEvent.click(choice());
    fireEvent.click(await screen.findByRole("button", { name: /^Föreslå igen$/ }));
    await waitFor(() => expect(propose).toHaveBeenCalled());
    expect(propose.mock.calls[0]![0]).not.toHaveProperty("mayMove");
  });
});

describe("what the answer says of the lessons it moves", () => {
  it("never says that nothing was moved: it says how many lessons that stood were moved to make room", async () => {
    view();
    fireEvent.click((await screen.findByRole("option", { name: "7A (3 kvar)" }), choice()));
    await proposeNow();
    expect(await screen.findByText("Lade 1 av 3. Flyttade 1 lektion som låg för att få plats.")).toBeTruthy();
    expect(screen.queryByText(/Ingenting annat flyttades/)).toBeNull();
  });

  it("says Lade N av M. Ingenting annat flyttades. of an answer that moved nothing, as it did", async () => {
    propose.mockResolvedValue({ ...MOVING, moved: [], placed: [{ ...MOVING.placed[0]!, moves: undefined }] });
    view();
    await proposeNow();
    expect(await screen.findByText("Lade 1 av 3. Ingenting annat flyttades.")).toBeTruthy();
  });

  it("lists each lesson moved with where it stood and where it goes, and says so of another room", async () => {
    propose.mockResolvedValue({ ...MOVING, moved: [MOVED, { ...MOVED, lessonId: "l10", to: { ...MOVED.to, roomId: "r2" } }] });
    view();
    fireEvent.click((await screen.findByRole("option", { name: "7A (3 kvar)" }), choice()));
    await proposeNow();
    fireEvent.click(await screen.findByText("Visa de 2 flyttade"));
    expect(screen.getByText("Svenska 7A: Tisdag 09:00–10:00 till Onsdag 10:00–11:00")).toBeTruthy();
    expect(screen.getByText("Svenska 7A: Tisdag 09:00–10:00 till Onsdag 10:00–11:00, i en annan sal")).toBeTruthy();
  });

  it("shows no list of moved lessons when none was moved", async () => {
    propose.mockResolvedValue({ ...MOVING, moved: [] });
    view();
    await proposeNow();
    await screen.findByText(/Lade 1 av 3/);
    expect(screen.queryByText(/flyttade$/)).toBeNull();
  });

  it("says that what was left was tried by moving too, when the choice was on and a brick was left for want of a time, a room or the judge", async () => {
    view();
    fireEvent.click((await screen.findByRole("option", { name: "7A (3 kvar)" }), choice()));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "4" } });
    await proposeNow();
    expect(await screen.findByText("Det som blev över prövades också med att flytta högst 4 lektioner, och ingen väg hittades.")).toBeTruthy();
  });

  it("says that the cap is reached, and to raise it, when as many lessons were moved as it allows", async () => {
    propose.mockResolvedValue({ ...MOVING, moved: [MOVED, { ...MOVED, lessonId: "l10" }] });
    view();
    fireEvent.click((await screen.findByRole("option", { name: "7A (3 kvar)" }), choice()));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "2" } });
    await proposeNow();
    expect(await screen.findByText("Taket på 2 flyttade lektioner är nått: höj det och föreslå igen för resten.")).toBeTruthy();
    expect(screen.queryByText(/ingen väg hittades/)).toBeNull();
  });

  it("says nothing of trying to move for bricks it never tries to move for: a block, a lesson with no teacher, a rule for rooms or the time", async () => {
    propose.mockResolvedValue({ ...MOVING, left: [{ ...brick("k2"), reason: "BLOCK" }, { ...brick("k3"), reason: "NO_TEACHER" }, { ...brick("k4"), reason: "LOCK_NO_ROOM" }, { ...brick("k5"), reason: "TIME" }] });
    view();
    fireEvent.click((await screen.findByRole("option", { name: "7A (3 kvar)" }), choice()));
    await proposeNow();
    await screen.findByText(/Lade 1 av 3/);
    expect(screen.queryByText(/prövades också med att flytta/)).toBeNull();
    expect(screen.queryByText(/Taket på/)).toBeNull();
  });

  it("says nothing of moving when the choice was off, whatever was left", async () => {
    view();
    await proposeNow();
    await screen.findByText(/Lade 1 av 3/);
    expect(screen.queryByText(/prövades också med att flytta/)).toBeNull();
    expect(screen.queryByText(/Taket på/)).toBeNull();
  });

  it("puts the moved lessons on the board with the bricks, under the names the board knows them by", async () => {
    view();
    fireEvent.click((await screen.findByRole("option", { name: "7A (3 kvar)" }), choice()));
    await proposeNow();
    await screen.findByText(/Lade 1 av 3/);
    const shown = fillPreview.get();
    expect(shown?.proposal.moved).toEqual([MOVED]);
    expect(shown?.labels.get("moved:l9")).toBe("Svenska 7A");
    expect(shown?.labels.get("k1")).toBe("Matematik 7A");
  });
});

describe("Ta in and its Ångra", () => {
  it("takes in the brick with the lessons moved for it, and says so in the toast", async () => {
    view();
    fireEvent.click((await screen.findByRole("option", { name: "7A (3 kvar)" }), choice()));
    await proposeNow();
    fireEvent.click(await screen.findByRole("button", { name: "Ta in i schemat" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(apply.mock.calls[0]![0]).toMatchObject({ moved: [MOVED] });
    expect(toast.success.mock.calls[0]![0]).toBe("Lade och låste 1 lektion och flyttade och låste 1 lektion som låg för att få plats. Nästa Generera lägger inte om dem. En version sparades före: se Versioner.");
  });

  it("says Lade N lektioner. as it always did when nothing was moved", async () => {
    apply.mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [{ key: "k1", lessonId: "l1", created: true, noRoom: false }] });
    propose.mockResolvedValue({ ...MOVING, moved: [] });
    view();
    await proposeNow();
    fireEvent.click(await screen.findByRole("button", { name: "Ta in i schemat" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(toast.success.mock.calls[0]![0]).toBe("Lade och låste 1 lektion. Nästa Generera lägger inte om den. En version sparades före: se Versioner.");
  });

  it.each([
    ["sv" as const, 2, 3, "Lade och låste 2 lektioner och flyttade och låste 3 lektioner som låg för att få plats. Nästa Generera lägger inte om dem. En version sparades före: se Versioner."],
    ["sv" as const, 3, 1, "Lade och låste 3 lektioner och flyttade och låste 1 lektion som låg för att få plats. Nästa Generera lägger inte om dem. En version sparades före: se Versioner."],
    ["en" as const, 2, 3, "Laid and locked 2 lessons and moved and locked 3 lessons that stood to make room. The next Generera does not move them. A version was saved before: see Versions."],
    ["en" as const, 1, 1, "Laid and locked 1 lesson and moved and locked 1 lesson that stood to make room. The next Generera does not move them. A version was saved before: see Versions."],
    ["en" as const, 1, 0, "Laid and locked 1 lesson. The next Generera does not move it. A version was saved before: see Versions."],
    ["en" as const, 2, 0, "Laid and locked 2 lessons. The next Generera does not move them. A version was saved before: see Versions."],
  ])("counts what it says in the toast from what was written, the lessons laid and the lessons moved apart (%s: %d laid, %d moved) (g567)", async (locale, laid, moved, sentence) => {
    apply.mockResolvedValue({
      academicYearId: "y1",
      versionId: "v1",
      laid: Array.from({ length: laid }, (_, n) => ({ key: `k${n + 1}`, lessonId: `l${n + 1}`, created: true, noRoom: false })),
      moved: Array.from({ length: moved }, (_, n) => `m${n + 1}`),
    });
    propose.mockResolvedValue(moved > 0 ? MOVING : { ...MOVING, moved: [] });
    view(locale);
    if (moved > 0) fireEvent.click((await screen.findByRole("option", { name: locale === "sv" ? "7A (3 kvar)" : "7A (3 left)" }), choice()));
    await screen.findByRole("option", { name: locale === "sv" ? "7A (3 kvar)" : "7A (3 left)" });
    fireEvent.click(screen.getByRole("button", { name: locale === "sv" ? /^Föreslå$/ : /^Propose$/ }));
    await waitFor(() => expect(propose).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: locale === "sv" ? "Ta in i schemat" : "Take into the schedule" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(toast.success.mock.calls[0]![0]).toBe(sentence);
  });

  it("says that the Ångra put the moved lessons back, with the ones it took back", async () => {
    view();
    fireEvent.click((await screen.findByRole("option", { name: "7A (3 kvar)" }), choice()));
    await proposeNow();
    fireEvent.click(await screen.findByRole("button", { name: "Ta in i schemat" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    (toast.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    expect(toast.success.mock.calls[1]![0]).toBe("Tog tillbaka 1 lektion som påfyllningen lade och flyttade tillbaka 1 lektion. Schemat är som före påfyllningen. En version sparades före återställningen: se Versioner.");
  });
});
