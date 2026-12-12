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
 * DET SOM BLEV ÖVER, PER SKÄL, OCH GÖR PLATS FÖR DE VALDA (E13 d): what the fill left is listed brick by brick under the reason it was left for, in the order the reasons have; the
 * bricks "får flytta" can make room for (no free time, no free room, no time the check let through) have a box; and the chosen ones are asked again with "får flytta" on, together
 * with what the proposal laid, and nothing else of what was left. The gateway finds the moves; what is held here is what the page asks and what it shows.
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

const LEFT: FillProposal = {
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: 6,
  placed: [{ ...brick("p1|t1|60|1"), dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: "r1", noRoom: false }],
  left: [
    { ...brick("p1|t1|60|2"), reason: "NO_FREE_START" },
    { ...brick("p2|-|45|1", { postId: "p2", teacherId: null, minutes: 45, subjectId: "s2" }), reason: "NO_TEACHER" },
    { ...brick("p3|t3|60|1", { postId: "p3", teacherId: "t3", subjectId: "s2" }), reason: "JUDGE" },
    { ...brick("p1|t1|60|3"), reason: "NO_FREE_START" },
    { ...brick("p4|t4|90|1", { postId: "p4", teacherId: "t4", minutes: 90 }), reason: "NO_ROOM" },
  ],
  moved: [],
  truncated: false,
};

const proposeNow = async () => {
  await screen.findByRole("option", { name: "7A (3 kvar)" });
  fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
  await waitFor(() => expect(propose).toHaveBeenCalled());
  await screen.findByText(/Ta in i schemat/);
};

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  propose.mockReset().mockResolvedValue(LEFT);
  apply.mockReset().mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [{ key: "p1|t1|60|1", lessonId: "l1", created: true, noRoom: false }], moved: [] });
  undo.mockReset().mockResolvedValue({ restoredLessons: 40, safetyVersionId: "v2" });
  fetchTray.mockReset().mockResolvedValue(TRAY);
  for (const fn of Object.values(toast)) fn.mockReset();
  fillPreview.set(null);
});

afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("what was left, brick by brick under its reason", () => {
  it("lists the bricks of each reason, in the order the reasons have, and a box only for the reasons \"får flytta\" can make room for", async () => {
    view();
    await proposeNow();
    const summaries = screen.getAllByText(/: visa de \d+ brickorna/).map((node) => node.textContent);
    expect(summaries).toEqual([
      "Ingen ledig tid: visa de 2 brickorna",
      "Ingen ledig sal: visa de 1 brickorna",
      "Kontrollen släppte inte igenom någon tid: visa de 1 brickorna",
      "Ingen lärare på posten: visa de 1 brickorna",
    ]);
    const boxes = screen.getAllByRole("checkbox").filter((box) => (box as HTMLInputElement).name === "");
    // Four bricks can be moved for (two with no free time, one with no room, one the check refused), and the one with no teacher cannot.
    expect(boxes).toHaveLength(4);
    expect(screen.getByText("Svenska 7A, 45 min")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Svenska 7A, 45 min" })).toBeNull();
  });

  it("lists a brick under the reason the figures count it under: the time that ran out after a try is its own list, and a reason this page has no word for is listed as Annat (g715 F8)", async () => {
    propose.mockResolvedValue({
      ...LEFT,
      placed: [],
      left: [
        { ...brick("p1|t1|60|2"), reason: "TIME" },
        { ...brick("p3|t3|60|1", { postId: "p3", teacherId: "t3", subjectId: "s2" }), reason: "TIME", tried: true },
        { ...brick("p4|t4|90|1", { postId: "p4", teacherId: "t4", minutes: 90 }), reason: "FUTURE_REASON" },
      ],
    });
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findAllByText(/: visa de \d+ brickorna/);
    expect(screen.getAllByText(/: visa de \d+ brickorna/).map((node) => node.textContent)).toEqual([
      "Tiden tog slut: visa de 1 brickorna",
      "Tiden tog slut under försöket: visa de 1 brickorna",
      "Annat: visa de 1 brickorna",
    ]);
  });

  it("offers nothing to ask until a brick is chosen, and says how many are chosen on the button", async () => {
    view();
    await proposeNow();
    expect(screen.queryByRole("button", { name: /Gör plats för de valda/ })).toBeNull();
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Matematik 7A, 60 min" })[0]!);
    fireEvent.click(screen.getByRole("checkbox", { name: "Matematik 7A, 90 min" }));
    expect(screen.getByRole("button", { name: "Gör plats för de valda (2)" })).toBeEnabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Matematik 7A, 90 min" }));
    expect(screen.getByRole("button", { name: "Gör plats för de valda (1)" })).toBeTruthy();
  });

  it("asks again with the chosen bricks and what was laid, \"får flytta\" on with the cap in the box, and nothing else of what was left", async () => {
    view();
    await proposeNow();
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Matematik 7A, 60 min" })[1]!);
    fireEvent.click(screen.getByRole("checkbox", { name: "Svenska 7A, 60 min" }));
    propose.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för de valda (2)" }));
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(1));
    const asked = propose.mock.calls[0]![0] as { scope: string; bricks: Array<Record<string, unknown>>; mayMove: { max: number } };
    expect(asked.scope).toBe("BRICKS");
    expect(asked.mayMove).toEqual({ max: 5 });
    // What was laid first, then the chosen, as the tray names a brick: post, teacher (null for none), minutes and which of them.
    expect(asked.bricks).toEqual([
      { postId: "p1", teacherId: "t1", minutes: 60, nth: 1 },
      { postId: "p1", teacherId: "t1", minutes: 60, nth: 3 },
      { postId: "p3", teacherId: "t3", minutes: 60, nth: 1 },
    ]);
    // The box the cap is in is on now, since the question was asked with it.
    expect((screen.getByRole("checkbox", { name: /Får lektioner som redan ligger flyttas/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("asks with the cap the reader typed in the box and not the default, and lets go of the choice when a new answer is shown (review g715)", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(screen.getByRole("checkbox", { name: /Får lektioner som redan ligger flyttas/ }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Ta in i schemat/);
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Matematik 7A, 60 min" })[0]!);
    propose.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för de valda (1)" }));
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(1));
    expect((propose.mock.calls[0]![0] as { mayMove: { max: number } }).mayMove).toEqual({ max: 12 });
    // The new answer leaves bricks over again: none of them is chosen, whatever was chosen before.
    await screen.findByText(/Ta in i schemat/);
    expect(screen.queryByRole("button", { name: /Gör plats för de valda/ })).toBeNull();
    for (const box of screen.getAllByRole("checkbox", { name: /Matematik 7A, 60 min|Matematik 7A, 90 min|Svenska 7A, 60 min/ })) expect((box as HTMLInputElement).checked).toBe(false);
  });

  it("shows the new answer, with no brick chosen in it, and takes it in as it takes in any proposal", async () => {
    view();
    await proposeNow();
    fireEvent.click(screen.getAllByRole("checkbox", { name: "Matematik 7A, 60 min" })[0]!);
    propose.mockResolvedValueOnce({ ...LEFT, asked: 2, placed: [LEFT.placed[0]!, { ...brick("p1|t1|60|2"), dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: "r1", noRoom: false, moves: 1 }], left: [], moved: [] });
    fireEvent.click(screen.getByRole("button", { name: "Gör plats för de valda (1)" }));
    await screen.findByText(/lade 2 av 2|2 av 2/);
    expect(screen.queryByRole("button", { name: /Gör plats för de valda/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ta in i schemat" }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect((apply.mock.calls[0]![0] as FillProposal).placed).toHaveLength(2);
  });
});
