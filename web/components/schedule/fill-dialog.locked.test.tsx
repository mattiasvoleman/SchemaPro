import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import { heldByLocks, type FillBlockedTime, type FillLeft, type FillProposal, type FillRequest } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import sv from "@/messages/sv.json";

/*
 * VAD SOM STÅR I VÄGEN (E15): each brick that was left says which lessons hold the times the fewest hold, and when only locked lessons of the rounds hold one, the dialog says so and
 * offers "Lås upp omgången", for the chain moves no locked lesson (the coordinator's decision A). Never a silent empty result.
 */

const propose = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const release = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), FILL_MAX_BRICKS: 80, proposeFill: propose, applyFill: apply, releaseFill: release }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const brick = (group: string, nth: number): TrayBrick => ({
  postId: `post-${group}`,
  nth,
  partKey: `part-${group}`,
  lessonId: null,
  studentGroupId: group,
  subjectId: "s1",
  teacherId: "t1",
  coTeacherId: null,
  minutes: 60,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  blockId: null,
  cannotPlace: null,
  possibleTimes: null,
});
const bricksOf = (group: string, count: number) => Array.from({ length: count }, (_, index) => brick(group, index + 1));
const trayOf = (bricks: TrayBrick[]): BoardTray => {
  const left = new Map<string, number>();
  for (const entry of bricks) left.set(entry.studentGroupId, (left.get(entry.studentGroupId) ?? 0) + 1);
  return { academicYearId: "y1", bricks, tally: { lessons: bricks.length, laid: 0, placedByRow: 0, left: bricks.length }, groups: [...left].map(([studentGroupId, count]) => ({ studentGroupId, left: count })) };
};
const groups = new Map([
  ["7a", { name: "7A", gradeLevel: 7 }],
  ["8a", { name: "8A", gradeLevel: 8 }],
]);
const subjects = new Map([["s1", { name: "Matematik" }]]);

const proposalOf = (request: FillRequest, over: Partial<FillProposal> = {}): FillProposal => ({
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: request.bricks?.length ?? 1,
  placed: (request.bricks ?? []).map((ref) => ({ key: `${ref.postId}.${ref.nth}`, postId: ref.postId, studentGroupId: ref.postId.slice(5), subjectId: "s1", teacherId: ref.teacherId, minutes: ref.minutes, lessonId: null, dayOfWeek: 1, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: false })),
  left: [],
  moved: [],
  truncated: false,
  ...over,
});
/** A brick of 7A left for want of a time, with the lessons that hold Monday 09:00. */
const leftWith = (inTheWay: FillBlockedTime[]): FillLeft => ({ key: "post-7a.1", postId: "post-7a", studentGroupId: "7a", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null, reason: "NO_FREE_START", inTheWay }) as FillLeft;
const at = (by: FillBlockedTime["by"]): FillBlockedTime => ({ dayOfWeek: 1, startMinutes: 540, by });
const holding = (lessonId: string | null, over: Partial<FillBlockedTime["by"][number]> = {}): FillBlockedTime["by"][number] => ({ lessonId, subjectId: "s1", studentGroupId: "8a", what: "TEACHER", locked: true, ...over });

let tray: TrayBrick[];

function view() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <FillDialog open onClose={vi.fn()} onApplied={vi.fn()} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}
const pressed = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

/** Round 1 (year 8, the 60) proposed and taken in, so that its lessons are the dialog's; then round 2 answered with `second`. */
async function roundTwo(second: (request: FillRequest) => FillProposal) {
  view();
  fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
  pressed("Föreslå omgång 1 av 2");
  await screen.findByRole("button", { name: "Ta in i schemat" });
  pressed("Ta in i schemat");
  await screen.findByText("Omgång 1: lade 60 av 60.");
  propose.mockImplementationOnce(async (request: FillRequest) => second(request));
  pressed("Föreslå omgång 2 av 2");
}

beforeEach(() => {
  tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
  fetchTray.mockReset().mockImplementation(async () => trayOf(tray));
  propose.mockReset().mockImplementation(async (request: FillRequest) => proposalOf(request));
  apply.mockReset().mockImplementation(async (proposal: FillProposal) => {
    const laid = new Set(proposal.placed.map((entry) => entry.studentGroupId));
    tray = tray.filter((entry) => !laid.has(entry.studentGroupId));
    return { academicYearId: "y1", versionId: "v1", after: "1".repeat(32), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
  });
  release.mockReset().mockImplementation(async (_year: string, ids: string[]) => ({ academicYearId: "y1", versionId: "hv", released: ids.length, already: 0, kept: [], after: "e".repeat(32) }));
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("vad som står i vägen för det som blev över", () => {
  it("says it for the brick, and when only the round's locked lessons hold it says why and offers to unlock the round, with the move allowed after", async () => {
    await roundTwo((request) => proposalOf(request, { placed: [], left: [leftWith([at([holding("l-post-8a.1")])])] }));
    expect(await screen.findByText("I vägen: Måndag 09:00 Matematik 8A (läraren, låst)")).toBeTruthy();
    expect(screen.getByText("Inget av det här går att lägga med lektionerna låsta. Lås upp omgången, så kan kedjan flytta dem.")).toBeTruthy();
    // The button is described by the sentence and by what unlocking does, as the round's own button is.
    expect(screen.getByRole("button", { name: "Lås upp omgången" })).toHaveAccessibleDescription(/Inget av det här går att lägga.*Lås upp lämnar omgångens lektioner till motorn/);
    pressed("Lås upp omgången");
    await waitFor(() => expect(release).toHaveBeenCalledWith("y1", expect.arrayContaining(["l-post-8a.1", "l-post-8a.60"])));
    await screen.findByText("Lämnad till motorn.");
    // The message goes with the lock, and the next question may move.
    expect(screen.queryByRole("button", { name: "Lås upp omgången" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Får lektioner som redan ligger flyttas?" })).toBeChecked();
  });

  it("says how many, not all of it, when the round laid something", async () => {
    await roundTwo((request) => proposalOf(request, { left: [leftWith([at([holding("l-post-8a.1", { what: "ROOM" })])])] }));
    expect(await screen.findByText("1 bricka har en tid som bara låsta lektioner från omgången håller. Lås upp den, så kan kedjan flytta dem.")).toBeTruthy();
    expect(screen.getByText("I vägen: Måndag 09:00 Matematik 8A (salen, låst)")).toBeTruthy();
  });

  it("says that a locked lesson is never moved, with no button, when the dialog's rounds did not lay it", async () => {
    await roundTwo((request) => proposalOf(request, { placed: [], left: [leftWith([at([holding("by-hand")])])] }));
    expect(await screen.findByText("1 bricka har en tid som bara låsta lektioner håller. En låst lektion flyttas aldrig: lås upp den på brädet, så kan kedjan flytta den.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lås upp omgången" })).toBeNull();
  });

  it("says a brick of the proposal as that, and no message when a lesson of the time may move", async () => {
    await roundTwo((request) => proposalOf(request, { left: [leftWith([at([holding(null, { what: "CLASS" }), holding("l-post-8a.2", { locked: false })])])] }));
    expect(await screen.findByText("I vägen: Måndag 09:00 Matematik 8A (klassen, i förslaget), Matematik 8A (läraren)")).toBeTruthy();
    expect(screen.queryByText(/bara låsta lektioner/)).toBeNull();
  });
});

describe("what an unlock promises (review of #751)", () => {
  it("says nothing of an unlock for a time that more lessons hold than the chain moves", async () => {
    await roundTwo((request) => proposalOf(request, { placed: [], left: [leftWith([at([holding("l-post-8a.1"), holding("l-post-8a.2"), holding("l-post-8a.3")])])] }));
    expect(await screen.findByText(/I vägen: Måndag 09:00/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lås upp omgången" })).toBeNull();
    expect(screen.queryByText(/så kan kedjan flytta/)).toBeNull();
  });

  it("does not say that none of it can be laid when only some of what was left is held by locks", async () => {
    const free: FillLeft = { ...leftWith([at([holding("l-post-8a.2", { locked: false })])]), key: "post-7a.2" };
    await roundTwo((request) => proposalOf(request, { placed: [], left: [leftWith([at([holding("l-post-8a.1")])]), free] }));
    expect(await screen.findByText("1 bricka har en tid som bara låsta lektioner från omgången håller. Lås upp den, så kan kedjan flytta dem.")).toBeTruthy();
    expect(screen.queryByText(/Inget av det här går att lägga/)).toBeNull();
  });

  it("drops the proposal that was made with the lessons locked once they are unlocked, and does not tell the reader to unlock what was just unlocked", async () => {
    await roundTwo((request) => proposalOf(request, { placed: [], left: [leftWith([at([holding("l-post-8a.1")])])] }));
    await screen.findByText("Inget av det här går att lägga med lektionerna låsta. Lås upp omgången, så kan kedjan flytta dem.");
    pressed("Lås upp omgången");
    await screen.findByText("Lämnad till motorn.");
    await waitFor(() => expect(screen.queryByText(/I vägen:/)).toBeNull());
    expect(screen.queryByText(/lås upp den på brädet/)).toBeNull();
    expect(screen.getByRole("button", { name: "Föreslå omgång 2 av 2" })).toBeTruthy();
  });

  it("keeps the proposal when the unlock did not go through", async () => {
    release.mockImplementationOnce(async () => {
      throw new Error("nope");
    });
    await roundTwo((request) => proposalOf(request, { placed: [], left: [leftWith([at([holding("l-post-8a.1")])])] }));
    await screen.findByText("Inget av det här går att lägga med lektionerna låsta. Lås upp omgången, så kan kedjan flytta dem.");
    pressed("Lås upp omgången");
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByText("I vägen: Måndag 09:00 Matematik 8A (läraren, låst)")).toBeTruthy();
  });
});

describe("the focus after Lås upp omgången for what stands in the way", () => {
  /**
   * The browser takes the focus off a button that is disabled; jsdom does not. The render after the press is what disables it, so the focus goes after that: taken within the press, it was gone
   * before React had run the proposal's own focus effect, when that had not run yet, and the effect sent the focus to the result line (a test that failed in the whole suite and passed alone).
   */
  const loseFocus = async () => {
    await Promise.resolve();
    const spare = document.createElement("input");
    document.body.append(spare);
    spare.focus();
    spare.remove();
  };
  const held = async () => {
    await roundTwo((request) => proposalOf(request, { placed: [], left: [leftWith([at([holding("l-post-8a.1")])])] }));
    return screen.findByRole("button", { name: "Lås upp omgången" });
  };

  it("refused: back to the button that was pressed, not to the round's own", async () => {
    const button = await held();
    release.mockImplementationOnce(async () => {
      await loseFocus();
      throw new Error("nope");
    });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Lås upp omgången" })));
    expect(screen.getByRole("button", { name: "Lås upp omgång 1" })).toBeTruthy();
  });

  // Three years, so that two rounds are taken in and still locked: the first is refused and the second goes through, which takes the button for all of them away.
  it("one refused, a later one gone through: to the refused round's button, not the line of the one that went", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60), ...bricksOf("9a", 70)];
    let version = 0;
    apply.mockImplementation(async (proposal: FillProposal) => {
      const laid = new Set(proposal.placed.map((entry) => entry.studentGroupId));
      tray = tray.filter((entry) => !laid.has(entry.studentGroupId));
      version += 1;
      return { academicYearId: "y1", versionId: `v${version}`, after: String(version).repeat(32), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
    });
    view();
    fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
    for (const round of [1, 2]) {
      fireEvent.click(await screen.findByRole("button", { name: `Föreslå omgång ${round} av 3` }));
      fireEvent.click(await screen.findByRole("button", { name: "Ta in i schemat" }));
    }
    await screen.findByRole("button", { name: "Föreslå omgång 3 av 3" });
    const heldBy = apply.mock.calls.map((call) => holding(`l-${(call[0] as FillProposal).placed[0]!.key}`));
    propose.mockImplementationOnce(async (request: FillRequest) => proposalOf(request, { placed: [], left: [leftWith([at(heldBy)])] }));
    pressed("Föreslå omgång 3 av 3");
    const button = await screen.findByRole("button", { name: "Lås upp omgångarna" });
    release
      .mockImplementationOnce(async () => {
        await loseFocus();
        throw new Error("nope");
      })
      .mockImplementationOnce(async (_year: string, ids: string[]) => {
        await loseFocus();
        return { academicYearId: "y1", versionId: "hv", released: ids.length, already: 0, kept: [], after: "e".repeat(32) };
      });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Lås upp omgångarna" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Lås upp omgång 1" })));
  });

  it("a round's own button refused while the button for all stands: back to the round's own", async () => {
    const button = await held();
    release.mockImplementationOnce(async () => {
      await loseFocus();
      throw new Error("nope");
    });
    const own = screen.getByRole("button", { name: "Lås upp omgång 1" });
    expect(own).not.toBe(button);
    own.focus();
    fireEvent.click(own);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Lås upp omgång 1" })));
  });

  it("handed over: the button is gone, so the round's line", async () => {
    const button = await held();
    release.mockImplementationOnce(async (_year: string, ids: string[]) => {
      await loseFocus();
      return { academicYearId: "y1", versionId: "hv", released: ids.length, already: 0, kept: [], after: "e".repeat(32) };
    });
    button.focus();
    fireEvent.click(button);
    await screen.findByText("Lämnad till motorn.");
    await waitFor(() => expect(document.activeElement?.textContent).toContain("Omgång 1: lade 60 av 60."));
    expect(document.activeElement?.tagName).toBe("LI");
  });
});

describe("heldByLocks", () => {
  it("counts a brick once, with the rounds' lessons before any other's, and only a time every lesson of which is locked and stands", () => {
    const releasable = new Set(["a", "b"]);
    const mixed = leftWith([at([holding("a"), holding("x", { locked: false })])]);
    const ofRounds = leftWith([at([holding("x")]), at([holding("a"), holding("b")])]);
    const other = leftWith([at([holding("a"), holding("x")])]);
    const proposed = leftWith([at([holding(null)])]);
    const none = leftWith([]);
    expect(heldByLocks([mixed, ofRounds, other, proposed, none, { ...none, inTheWay: undefined }], releasable)).toEqual({ ofRounds: 1, others: 1 });
    expect(heldByLocks([leftWith([at([holding("a"), holding("b"), holding("a")])])], releasable)).toEqual({ ofRounds: 0, others: 0 });
  });
});
