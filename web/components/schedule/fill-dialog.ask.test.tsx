import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { ApiError } from "@/lib/api";
import type { BoardTray } from "@/lib/board-tray";
import { ASK_MAX_BRICKS, type AskAnswer, type FillProposal } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog } from "./fill-dialog";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * FRÅGA MOTORN (E7b), the dialog: the question asked of the engine, what it says of its three answers (laid, proved impossible, could not decide), what it says before it is asked of a
 * selection that may take the engine's whole time, and the question about only what the fill left over. The gateway finds and judges; what is held here is what the page asks, and that it never
 * says "går inte" of an answer that is not a proof.
 */

const propose = vi.hoisted(() => vi.fn());
const ask = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn(), loading: vi.fn() }));
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), proposeFill: propose, askEngine: ask, applyFill: apply }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));

/** A tray of 7A with `layable` bricks the gateway can lay and `blocked` ones it never does (a parallel block's), which "kvar" counts and the limits do not. */
const trayOf = (layable: number, blocked = 0): BoardTray => {
  const bricks = Array.from({ length: layable + blocked }, (_, index) => ({ studentGroupId: "g1", lessonId: null, postId: `p${index}`, cannotPlace: index < layable ? null : "BLOCK" })) as unknown as BoardTray["bricks"];
  const left = layable + blocked;
  return { academicYearId: "y1", bricks, tally: { lessons: 200, laid: 200 - left, placedByRow: 0, left }, groups: [{ studentGroupId: "g1", left }] };
};
const groups = new Map([["g1", { name: "7A", gradeLevel: 7 }]]);
const subjects = new Map([["s1", { name: "Matematik" }], ["s2", { name: "Svenska" }]]);
const brick = (key: string, over: Record<string, unknown> = {}) => ({ key, postId: "p1", studentGroupId: "g1", subjectId: "s1", teacherId: "t1", minutes: 60, lessonId: null, ...over });
const place = (key: string, day: number, start: number, over: Record<string, unknown> = {}) => ({ ...brick(key), dayOfWeek: day, startMinutes: start, endMinutes: start + 60, roomId: null, noRoom: true, ...over });
const FILL: FillProposal = {
  academicYearId: "y1",
  answeredBy: "FILL",
  basis: "b".repeat(32),
  asked: 3,
  placed: [place("k1", 2, 540)],
  left: [{ ...brick("k2"), reason: "JUDGE" }, { ...brick("k3"), reason: "NO_FREE_START" }],
  moved: [],
  truncated: false,
};
const answerOf = (over: Partial<AskAnswer> = {}): AskAnswer => ({
  academicYearId: "y1",
  answeredBy: "ENGINE",
  outcome: "LAID",
  status: "OPTIMAL",
  basis: "e".repeat(32),
  asked: 3,
  placed: [place("k1", 2, 540), place("k2", 3, 600), place("k3", 4, 660)],
  left: [],
  refused: [],
  notAsked: [],
  blockers: [],
  holding: [],
  stats: { elapsedMs: 1500, engineMs: 900, held: 167, fixed: 0, fixedBy: {} },
  ...over,
});

let client: QueryClient;
const view = (locale: "sv" | "en" = "sv") =>
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={locale === "sv" ? sv : en}>
        <FillDialog open onClose={() => undefined} yearId="y1" revision={1} groupById={groups} subjectById={subjects} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
const askNow = async (label = /^Fråga motorn$/) => {
  await screen.findByRole("option", { name: /7A \(\d+ kvar\)/ });
  fireEvent.click(screen.getByRole("button", { name: label }));
  await waitFor(() => expect(ask).toHaveBeenCalled());
};

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  propose.mockReset().mockResolvedValue(FILL);
  ask.mockReset().mockResolvedValue(answerOf());
  apply.mockReset().mockResolvedValue({ academicYearId: "y1", versionId: "v1", laid: [{ key: "k1", lessonId: "l1", created: true, noRoom: false }], moved: [] });
  fetchTray.mockReset().mockResolvedValue(trayOf(3));
  for (const fn of Object.values(toast)) fn.mockReset();
  fillPreview.set(null);
});

afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("what is said before the question is asked", () => {
  it("says what the engine does and how long it takes, and asks about the scope with no cap for moving (it moves nothing)", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    expect(screen.getByText(/Motorn lägger hela urvalet på en gång med allt annat där det står/)).toBeTruthy();
    expect(screen.getByText(/högst 20/)).toBeTruthy();
    await askNow();
    expect(ask.mock.calls[0]![0]).toEqual({ academicYearId: "y1", scope: "CLASS", studentGroupId: "g1" });
  });

  it("says before it asks that a selection of more than thirty bricks may take all twenty seconds and end in 'hann inte avgöra'", async () => {
    fetchTray.mockResolvedValue(trayOf(31));
    view();
    await screen.findByRole("option", { name: "7A (31 kvar)" });
    expect(screen.getByText(/Det är 31 brickor: svaret kan ta hela 20 sekunder och kan bli "hann inte avgöra"/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /^Fråga motorn$/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not ask about more bricks than Ta in takes in: the button is off and the sentence says to ask about one class or year, or to generate with Håll resten", async () => {
    fetchTray.mockResolvedValue(trayOf(ASK_MAX_BRICKS + 1));
    view();
    await screen.findByRole("option", { name: `7A (${ASK_MAX_BRICKS + 1} kvar)` });
    expect(screen.getByText(new RegExp(`Det är ${ASK_MAX_BRICKS + 1} brickor, och en fråga till motorn rymmer högst ${ASK_MAX_BRICKS}`))).toBeTruthy();
    expect((screen.getByRole("button", { name: /^Fråga motorn$/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("counts the bricks the gateway can lay and not a block's: at the limit the button is on though more are left, and the number before a slow question is the same count", async () => {
    fetchTray.mockResolvedValue(trayOf(ASK_MAX_BRICKS, 12));
    view();
    await screen.findByRole("option", { name: `7A (${ASK_MAX_BRICKS + 12} kvar)` });
    expect((screen.getByRole("button", { name: /^Fråga motorn$/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText(new RegExp(`Det är ${ASK_MAX_BRICKS} brickor: svaret kan ta hela 20 sekunder`))).toBeTruthy();
  });

  it("is said in English as well", async () => {
    view("en");
    await screen.findByRole("option", { name: "7A (3 left)" });
    expect(screen.getByRole("button", { name: /^Ask the engine$/ })).toBeTruthy();
    expect(screen.getByText(/The engine lays the whole selection at once with everything else where it stands/)).toBeTruthy();
  });
});

describe("a laid answer", () => {
  it("says how many the engine laid, shows them as the proposal, and Ta in takes them in as it takes in the fill's", async () => {
    view();
    await askNow();
    expect(await screen.findByText(/Motorn lade 3 lektioner\. Det den lade har gått genom samma kontroll som en flytt för hand/)).toBeTruthy();
    expect(await screen.findByText(/Lade 3 av 3/)).toBeTruthy();
    expect(screen.getByText(/Motorn svarade\. Det den lade har gått genom samma kontroll/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Ta in i schemat$/ }));
    await waitFor(() => expect(apply).toHaveBeenCalled());
    expect(apply.mock.calls[0]![0]).toMatchObject({ basis: "e".repeat(32), answeredBy: "ENGINE" });
    expect(apply.mock.calls[0]![0].placed.map((entry: { key: string }) => entry.key)).toEqual(["k1", "k2", "k3"]);
  });

  it("says which places the judge refused, each with the sentence a refused hand edit has, and offers Ta in for the rest only", async () => {
    ask.mockResolvedValue(
      answerOf({
        placed: [place("k1", 2, 540)],
        refused: [{ brick: brick("k2"), refusals: [{ reason: "LUNCH", params: { noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "11:00", windowEnd: "12:30" } }] }],
        asked: 2,
      }),
    );
    view();
    await askNow();
    expect(await screen.findByText(/Kontrollen nekade 1 av platserna motorn lade, och den skrivs inte/)).toBeTruthy();
    expect(screen.getByText(/Matematik 7A: 7A får ingen lunchrast på måndag/)).toBeTruthy();
    expect(screen.getByText(/Lade 1 av 2/)).toBeTruthy();
    // The place the judge refused is a brick left over, as for the fill's own: it stays in Att lägga.
    expect(screen.getByText(/1 fick inga tider som domaren släppte igenom/)).toBeTruthy();
  });
});

describe("an answer that is not a laid one", () => {
  it("says how many of the lessons that stand were kept as locks in the question, in both languages, and says nothing when none were", async () => {
    ask.mockResolvedValue(answerOf({ stats: { elapsedMs: 1500, engineMs: 900, held: 160, fixed: 3, fixedBy: { NOT_STARTABLE: 2, NO_POST: 1 } } }));
    const sv = view();
    await askNow();
    expect(await screen.findByText(/3 lektioner som står hölls fast som lås i frågan, eftersom deras poster inte kan hålla dem på annat sätt\. De flyttas inte\./)).toBeTruthy();
    sv.unmount();

    ask.mockResolvedValue(answerOf({ stats: { elapsedMs: 1500, engineMs: 900, held: 160, fixed: 1, fixedBy: { NO_PLACE: 1 } } }));
    view("en");
    await screen.findByRole("option", { name: "7A (3 left)" });
    fireEvent.click(screen.getByRole("button", { name: /^Ask the engine$/ }));
    expect(await screen.findByText(/One lesson that stands was kept as a lock in the question, because its post cannot hold it any other way\. It is not moved\./)).toBeTruthy();
  });

  it("says nothing of locks when no lesson that stands had to be kept", async () => {
    ask.mockResolvedValue(answerOf());
    view();
    await askNow();
    await screen.findByText(/Motorn lade 3 lektioner/);
    expect(screen.queryByText(/hölls fast som lås/)).toBeNull();
  });

  it("says that the engine proved it, and names the lessons in the way, and a brick the proposal laid by its own words", async () => {
    ask.mockResolvedValue(
      answerOf({
        outcome: "IMPOSSIBLE",
        status: "INFEASIBLE",
        placed: [],
        asked: 1,
        blockers: [
          { lessonId: "L1", studentGroupId: "g1", subjectId: "s2", dayOfWeek: 3, startMinutes: 600, endMinutes: 660 },
          { lessonId: null, brickKey: "k1", studentGroupId: "g1", subjectId: "s1", dayOfWeek: 2, startMinutes: 540, endMinutes: 600 },
        ],
      }),
    );
    view();
    await askNow();
    expect(await screen.findByText(/Motorn har bevisat att brickan inte går att lägga med allt annat där det står/)).toBeTruthy();
    expect(screen.getByText("I vägen står:")).toBeTruthy();
    expect(screen.getByText(/Svenska 7A, Onsdag 10:00–11:00/)).toBeTruthy();
    expect(screen.getByText(/Matematik 7A, Tisdag 09:00–10:00 \(det förslaget lade\)/)).toBeTruthy();
    // Nothing to take in: the engine laid nothing.
    expect(screen.queryByRole("button", { name: /^Ta in i schemat$/ })).toBeNull();
  });

  it("says that the engine could not decide, never that it cannot be done, and offers the question about only what was left over", async () => {
    ask.mockResolvedValue(answerOf({ outcome: "UNDECIDED", status: "TIMEOUT", placed: [] }));
    view();
    await askNow();
    expect(await screen.findByText(/Motorn hann inte avgöra på 20 sekunder\. Det betyder inte att det inte går\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/går inte att lägga/);
    expect(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeTruthy();
  });
});

describe("the question about only what was left over", () => {
  it("holds what the fill laid where it lies: the fill is asked first when the page has none, then the engine with `hold`, and the proposal is both together", async () => {
    ask.mockResolvedValueOnce(answerOf({ outcome: "UNDECIDED", status: "TIMEOUT", placed: [] }));
    view();
    await askNow();
    await screen.findByText(/Motorn hann inte avgöra/);
    ask.mockResolvedValueOnce(answerOf({ asked: 3, holding: ["k1"], placed: [place("k2", 3, 600), place("k3", 4, 660)] }));
    fireEvent.click(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(propose).toHaveBeenCalledTimes(1);
    expect(propose.mock.calls[0]![0]).not.toHaveProperty("mayMove");
    expect(ask.mock.calls[1]![0]).toEqual({ academicYearId: "y1", scope: "CLASS", studentGroupId: "g1", hold: [{ key: "k1", dayOfWeek: 2, startTime: "09:00", roomId: null }] });
    // The proposal is what the fill laid and what the engine laid, and Ta in takes in both.
    expect(await screen.findByText(/Lade 3 av 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Ta in i schemat$/ }));
    await waitFor(() => expect(apply).toHaveBeenCalled());
    expect(apply.mock.calls[0]![0].placed.map((entry: { key: string }) => entry.key)).toEqual(["k1", "k2", "k3"]);
  });

  it("is offered after a proposal that left something over, and uses that proposal without asking the fill again", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Lade 1 av 3/);
    ask.mockResolvedValueOnce(answerOf({ asked: 3, holding: ["k1"], placed: [place("k2", 3, 600), place("k3", 4, 660)] }));
    fireEvent.click(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ }));
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(propose).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0]![0].hold).toEqual([{ key: "k1", dayOfWeek: 2, startTime: "09:00", roomId: null }]);
  });

  it("keeps the fill's proposal when the engine proves the rest impossible, so that what the fill laid can still be taken in", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Lade 1 av 3/);
    ask.mockResolvedValueOnce(answerOf({ outcome: "IMPOSSIBLE", status: "INFEASIBLE", placed: [], holding: ["k1"], asked: 3, blockers: [{ lessonId: null, brickKey: "k1", studentGroupId: "g1", subjectId: "s1", dayOfWeek: 2, startMinutes: 540, endMinutes: 600 }] }));
    fireEvent.click(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ }));
    await screen.findByText(/Motorn har bevisat/);
    expect(screen.getByText(/Lade 1 av 3/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Ta in i schemat$/ })).toBeTruthy();
    // It is still the fill's proposal, and says so: the engine laid nothing of it.
    expect(screen.getByText(/Påfyllningen svarade, och den bevisar ingenting/)).toBeTruthy();
  });

  it("does not hold what a fill proposal laid when it moved lessons that stand (they are not where the schedule has them): the fill is asked again without moving anything", async () => {
    propose.mockReset().mockResolvedValueOnce({ ...FILL, moved: [{ lessonId: "l9", subjectId: "s2", studentGroupId: "g1", teacherId: "t2", forBrick: "k1", from: { dayOfWeek: 2, startMinutes: 540, endMinutes: 600, roomId: null }, to: { dayOfWeek: 3, startMinutes: 600, endMinutes: 660, roomId: null } }] }).mockResolvedValueOnce(FILL);
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Lade 1 av 3/);
    ask.mockResolvedValueOnce(answerOf({ asked: 3, holding: ["k1"], placed: [place("k2", 3, 600), place("k3", 4, 660)] }));
    fireEvent.click(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ }));
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(propose).toHaveBeenCalledTimes(2);
    expect(propose.mock.calls[1]![0]).not.toHaveProperty("mayMove");
  });
});

describe("what a refused question says", () => {
  it.each([
    [new ApiError(409, "x", "BOARD_FILL_ASK_BUSY", { reason: "GENERATE" }), /Generera pågår\. Vänta tills den är klar och fråga sedan\./],
    [new ApiError(409, "x", "BOARD_FILL_ASK_BUSY", { reason: "ANOTHER_QUESTION" }), /En fråga till motorn pågår redan för skolan/],
    // The reasons the gateway keeps for a no (the lessons that cannot be held as pins are kept as locks, and are no longer a no of their own).
    [new ApiError(409, "x", "BOARD_FILL_ASK_CANNOT_HOLD", { reason: "LUNCH", lessons: 3, className: "7A", dayOfWeek: 1, named: "Matematik 7A 12:00–12:30; Svenska 7A 12:30–13:00" }), /Hålls de 3 lektionerna som står fast som lås i frågan får klass 7A ingen lunchrast \(Måndag: Matematik 7A 12:00–12:30; Svenska 7A 12:30–13:00\)\. Generera med Håll resten i stället, eller flytta en av dem\./],
    [new ApiError(409, "x", "BOARD_FILL_ASK_CANNOT_HOLD", { reason: "REFUSED", refusal: "PLACEMENTS_REFUSED_SUMMARY", lessons: 1 }), /En förläggning på timplanen kan inte stå kvar när 1 lektion som står hålls fast\. Flytta eller ta bort förläggningen/],
    [new ApiError(409, "x", "BOARD_FILL_ASK_CANNOT_HOLD", { reason: "REFUSED", refusal: "BLOCK_PARTLY_LOCKED", lessons: 2 }), /Veckan nekas när 2 lektioner som står hålls fast \(BLOCK_PARTLY_LOCKED\)\./],
    [new ApiError(409, "x", "BOARD_FILL_ASK_CANNOT_HOLD", { reason: "PROPOSAL", lessons: 2 }), /2 brickor som förslaget lade går inte att hålla stilla i en fråga till motorn: deras poster har ingen plats av den längden kvar\./],
    [new ApiError(409, "x", "BOARD_FILL_ASK_CANNOT_HOLD", { reason: "DOES_NOT_SETTLE", lessons: 4 }), /4 lektioner som står går inte att hålla stilla i en fråga till motorn, ens när de andra hålls fast\./],
    [new ApiError(409, "x", "BOARD_FILL_ASK_WEEK_REFUSED"), /Veckan kan inte genereras som den är/],
    [new ApiError(409, "x", "BOARD_FILL_ASK_WEEK_REFUSED", { refusal: "LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK", className: "7B", dayOfWeek: 3 }), /Klass 7B får ingen lunchrast \(Onsdag\), och motorn kan inte svara på en fråga om en vecka som Generera nekar\. Generera lägger inte om veckan så länge det är så/],
    [new ApiError(502, "x", "BOARD_FILL_ASK_ENGINE_FAULT"), /Motorns svar höll inte mot frågan/],
    [new ApiError(409, "x", "BOARD_FILL_STALE"), /Schemat har ändrats sedan förslaget gjordes/],
    [new ApiError(400, "x", "BOARD_FILL_ASK_TOO_MANY", { asked: 150, max: 80 }), /Det är 150 brickor, och en fråga till motorn rymmer högst 80/],
  ])("says it in the page's words: %#", async (failure, sentence) => {
    ask.mockRejectedValue(failure);
    view();
    await askNow();
    expect((await screen.findByRole("alert")).textContent).toMatch(sentence);
    expect(apply).not.toHaveBeenCalled();
  });

  it("says that the question could not be asked when the answer is not the gateway's", async () => {
    ask.mockResolvedValue(null);
    view();
    await askNow();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Frågan gick inte att ställa/);
  });
});
