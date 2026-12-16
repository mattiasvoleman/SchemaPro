import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
const cancel = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn(), loading: vi.fn() }));
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), proposeFill: propose, askEngine: ask, cancelAsk: cancel, applyFill: apply }));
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
  conflicts: [],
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
  cancel.mockReset().mockResolvedValue(undefined);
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
    expect(ask.mock.calls[0]![0]).toEqual({ academicYearId: "y1", scope: "CLASS", studentGroupId: "g1", askId: expect.any(String) });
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

  it("says that the engine was put no question when every brick was left out of it, and not that it laid 0 lessons (g572 L-3)", async () => {
    ask.mockResolvedValue(answerOf({ status: "NOT_ASKED", placed: [], asked: 2, notAsked: [{ brick: brick("k1"), reason: "POST_WITH_OWN_PLACES" }, { brick: brick("k2", { subjectId: "s2" }), reason: "NO_PLACE" }] }));
    view();
    await askNow();
    expect(await screen.findByText("Motorn fick ingen fråga, så ingen lektion är lagd.")).toBeTruthy();
    expect(screen.queryByText(/Motorn lade 0 lektioner/)).toBeNull();
    expect(screen.getByText(/2 brickor ingick inte i frågan, eftersom veckan inte har någon plats av deras längd eller deras poster har egna fästen/)).toBeTruthy();
    expect(screen.getByText("Matematik 7A")).toBeTruthy();
    expect(screen.getByText("Svenska 7A")).toBeTruthy();
  });

  it("names the bricks left out of the question beside the ones it laid: 'Lade 1 av 3' has two bricks no sentence accounts for (g572 L-3)", async () => {
    ask.mockResolvedValue(answerOf({ placed: [place("k1", 2, 540)], asked: 3, notAsked: [{ brick: brick("k2"), reason: "NO_PLACE" }, { brick: brick("k3", { subjectId: "s2" }), reason: "NO_PLACE" }] }));
    view();
    await askNow();
    expect(await screen.findByText(/Motorn lade 1 lektion\./)).toBeTruthy();
    expect(screen.getByText(/2 brickor ingick inte i frågan/)).toBeTruthy();
    expect(screen.getByText("Svenska 7A")).toBeTruthy();
  });

  it("says it in English as well, and says nothing of bricks left out when none were", async () => {
    ask.mockResolvedValue(answerOf({ status: "NOT_ASKED", placed: [], asked: 1, notAsked: [{ brick: brick("k1"), reason: "NO_PLACE" }] }));
    view("en");
    fireEvent.click(await screen.findByRole("button", { name: /^Ask the engine$/ }));
    expect(await screen.findByText("The engine was not asked anything, so no lesson is laid.")).toBeTruthy();
    expect(screen.getByText(/1 brick was left out of the question/)).toBeTruthy();
    cleanup();
    ask.mockResolvedValue(answerOf());
    view();
    await askNow();
    await screen.findByText(/Motorn lade 3 lektioner/);
    expect(screen.queryByText(/ingick inte i frågan/)).toBeNull();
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
    expect(screen.getByText(/1 fick inga tider som kontrollen släppte igenom/)).toBeTruthy();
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

describe("what the proof says beside the lessons in the way, and when an answer is read (g570)", () => {
  const impossible = (over: Partial<AskAnswer> = {}) =>
    answerOf({ outcome: "IMPOSSIBLE", status: "INFEASIBLE", placed: [], asked: 1, blockers: [], conflicts: [], ...over });

  it("says the lines of the proof that are no lesson, in the engine's sentences: the common reason is a rule, and a bare 'bevisat' with no reason is no help to the reader", async () => {
    ask.mockResolvedValue(
      impossible({
        conflicts: [
          { category: "AVAILABILITY", code: "SUBJECT_DISTRIBUTION_PER_DAY", params: { requirement: "Matematik 7A", maxPerDay: 1 }, message: "Matematik 7A may have at most 1 lesson a day.", resourceNames: ["7A"] },
          { category: "AVAILABILITY", code: "AVAIL_CONSTRAINT_BLOCKS_LESSONS", params: { kind: "TEACHER", day: 1, start: "09:00", end: "10:00" }, message: "A limit for a teacher blocks lessons.", resourceNames: [] },
        ],
      }),
    );
    view();
    await askNow();
    await screen.findByText(/Motorn har bevisat att brickan inte går att lägga/);
    expect(screen.getByText("Beviset säger också:")).toBeTruthy();
    expect(screen.getByText(/Matematik 7A får ha högst 1 lektion per dag/)).toBeTruthy();
    expect(screen.getByText(/En begränsning för en lärare på måndagar 09:00–10:00 blockerar lektioner som måste läggas/)).toBeTruthy();
  });

  it("says no such heading when the proof names only lessons", async () => {
    ask.mockResolvedValue(impossible({ blockers: [{ lessonId: "L1", studentGroupId: "g1", subjectId: "s2", dayOfWeek: 3, startMinutes: 600, endMinutes: 660 }] }));
    view();
    await askNow();
    await screen.findByText("I vägen står:");
    expect(screen.queryByText("Beviset säger också:")).toBeNull();
  });

  it("does not leave the answer to one selection beside another: 'bevisat omöjligt' is read only while the reader still has the scope it was given for", async () => {
    ask.mockResolvedValue(impossible());
    view();
    await askNow();
    await screen.findByText(/Motorn har bevisat att brickan inte går att lägga/);
    fireEvent.click(screen.getByRole("radio", { name: /^Hela skolan/ }));
    expect(screen.queryByText(/Motorn har bevisat/)).toBeNull();
    // Back on the scope it was asked of, it is the answer to it again.
    fireEvent.click(screen.getByRole("radio", { name: /^En klass$/ }));
    expect(screen.getByText(/Motorn har bevisat att brickan inte går att lägga/)).toBeTruthy();
  });

  it("does not offer the question about what was left over beside another selection's 'hann inte avgöra' either", async () => {
    ask.mockResolvedValue(answerOf({ outcome: "UNDECIDED", status: "TIMEOUT", placed: [] }));
    view();
    await askNow();
    await screen.findByText(/Motorn hann inte avgöra/);
    expect(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Hela skolan/ }));
    expect(screen.queryByText(/Motorn hann inte avgöra/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeNull();
  });

  it("offers the question about what a proposal left over only beside the selection the proposal was made for: its places are the places of that selection's bricks", async () => {
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Lade 1 av 3/);
    expect(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Hela skolan/ }));
    expect(screen.queryByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^En klass$/ }));
    expect(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeTruthy();
  });

  it("takes the engine's sentence about a laid answer away when Ta in is refused as stale: 'Ta in tar in det' is no sentence to leave beside a proposal that is gone", async () => {
    apply.mockRejectedValue(new ApiError(409, "", "BOARD_FILL_STALE", {}));
    view();
    await askNow();
    await screen.findByText(/Motorn lade 3 lektioner/);
    fireEvent.click(screen.getByRole("button", { name: /^Ta in i schemat$/ }));
    await screen.findByText(/Schemat har ändrats sedan förslaget gjordes/);
    expect(screen.queryByText(/Motorn lade 3 lektioner/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Ta in i schemat$/ })).toBeNull();
  });

  it("lets the question about what was left over wrap on a narrow phone: its label is long and the dialog clips what it cannot wrap", async () => {
    ask.mockResolvedValue(answerOf({ outcome: "UNDECIDED", status: "TIMEOUT", placed: [] }));
    view();
    await askNow();
    const button = await screen.findByRole("button", { name: /^Fråga om bara det som blev över$/ });
    expect(button.className).toContain("whitespace-normal");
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
    expect(ask.mock.calls[1]![0]).toEqual({ academicYearId: "y1", scope: "CLASS", studentGroupId: "g1", hold: [{ key: "k1", dayOfWeek: 2, startTime: "09:00", roomId: null }], basis: FILL.basis, askId: expect.any(String) });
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
    // The held places are the places of that proposal, in the grundschema it was made on: the question says which, and the gateway refuses it when the schedule has moved (g570).
    expect(ask.mock.calls[0]![0].basis).toBe(FILL.basis);
    // A question with nothing held names no basis.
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
    [new ApiError(409, "x", "BOARD_FILL_ASK_CANNOT_HOLD", { reason: "LUNCH", lessons: 3, className: "7A", dayOfWeek: 1, named: "Matematik 7A 12:00–12:30; Svenska 7A 12:30–13:00" }), /Hålls de 3 lektionerna som står fast som lås i frågan får klass 7A ingen lunchrast \(Måndag: Matematik 7A 12:00–12:30; Svenska 7A 12:30–13:00\)\. Generera med Årets grundschema som det är i stället, eller flytta en av dem\./],
    [new ApiError(409, "x", "BOARD_FILL_ASK_CANNOT_HOLD", { reason: "REFUSED", refusal: "PLACEMENTS_REFUSED_SUMMARY", lessons: 1 }), /En förläggning på timplanen kan inte stå kvar när 1 lektion som står hålls fast\. Flytta eller ta bort förläggningen, eller generera med Årets grundschema som det är\./],
    [new ApiError(409, "x", "BOARD_FILL_ASK_CANNOT_HOLD", { reason: "REFUSED", refusal: "BLOCK_PARTLY_LOCKED", lessons: 2 }), /Veckan nekas när 2 lektioner som står hålls fast \(BLOCK_PARTLY_LOCKED\)\. Generera med Årets grundschema som det är i stället: då får motorn flytta dem\./],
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

describe("what the page holds to while a question is on its way and after it (g570, the tests the mutants of the dialog showed were missing)", () => {
  it("is off while the question is on its way, and says that it asks", async () => {
    ask.mockReturnValue(new Promise(() => undefined));
    view();
    await screen.findByRole("option", { name: /7A \(\d+ kvar\)/ });
    fireEvent.click(screen.getByRole("button", { name: /^Fråga motorn$/ }));
    const asking = await screen.findByRole("button", { name: /^Frågar motorn…$/ });
    expect((asking as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Avbryt släpper frågan: ingenting skrivs, motorn slutar räkna och du kan fråga igen direkt.")).toBeTruthy();
    fireEvent.click(asking);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  // g747 MEDEL 1: the closed connection may not reach the gateway, so Avbryt also names the question to it.
  it("names the question it gives up to the gateway, by the id the question was asked with: Avbryt, and closing the dialog", async () => {
    ask.mockReturnValue(new Promise(() => undefined));
    const first = view();
    await askNow();
    const asked = (ask.mock.calls[0]![0] as { askId: string }).askId;
    expect(asked).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(cancel).not.toHaveBeenCalled();
    // userEvent and not fireEvent: a button in a disabled fieldset cannot be pressed in a browser, and fireEvent does not see that (g769 H1, L9). Avbryt of the question stands outside the fieldset.
    await userEvent.click(await screen.findByRole("button", { name: "Avbryt" }));
    expect(cancel.mock.calls).toEqual([[asked]]);
    first.unmount();
    // The one that was let go of is not named again.
    expect(cancel).toHaveBeenCalledTimes(1);

    cancel.mockClear();
    ask.mockClear();
    const second = view();
    await askNow();
    const next = (ask.mock.calls[0]![0] as { askId: string }).askId;
    expect(next).not.toBe(asked);
    second.unmount();
    expect(cancel.mock.calls).toEqual([[next]]);
  });

  it("names no question to the gateway once it is answered", async () => {
    const page = view();
    await askNow();
    await screen.findByText(/Motorn lade/);
    page.unmount();
    expect(cancel).not.toHaveBeenCalled();
  });

  it("lets the question go with Avbryt, which gives the button back and says nothing of an answer that comes after (g572 L-6)", async () => {
    let answerNow: (value: AskAnswer) => void = () => undefined;
    ask.mockReturnValue(new Promise<AskAnswer>((resolve) => (answerNow = resolve)));
    view();
    await screen.findByRole("option", { name: /7A \(\d+ kvar\)/ });
    expect(screen.queryByRole("button", { name: "Avbryt" })).toBeNull();
    expect(screen.queryByText(/Avbryt släpper frågan/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Fråga motorn$/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Avbryt" }));
    // g711 M1: what Avbryt does is the request's own abort (the browser closes the connection, which is all the gateway and the engine go by), and the hint says what it does only while the question is on its way.
    const given = ask.mock.calls[0]![1] as AbortSignal;
    expect(given.aborted).toBe(true);
    expect(screen.queryByText(/Avbryt släpper frågan/)).toBeNull();
    const again = await screen.findByRole("button", { name: /^Fråga motorn$/ });
    expect((again as HTMLButtonElement).disabled).toBe(false);
    // Avbryt, which had the focus, is gone: the button that asked has it (g769b L1), and not the page behind.
    await waitFor(() => expect(document.activeElement).toBe(again));
    expect(screen.queryByRole("button", { name: "Avbryt" })).toBeNull();
    answerNow(answerOf({ outcome: "IMPOSSIBLE", status: "INFEASIBLE", placed: [], asked: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/Motorn har bevisat/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says nothing of an answer that arrives after the dialog was let go of: the question was dropped, and its answer is no one's", async () => {
    let answerNow: (value: AskAnswer) => void = () => undefined;
    ask.mockReturnValue(new Promise<AskAnswer>((resolve) => (answerNow = resolve)));
    view();
    await screen.findByRole("option", { name: /7A \(\d+ kvar\)/ });
    fireEvent.click(screen.getByRole("button", { name: /^Fråga motorn$/ }));
    await waitFor(() => expect(ask).toHaveBeenCalled());
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    answerNow(answerOf({ outcome: "IMPOSSIBLE", status: "INFEASIBLE", placed: [], asked: 1 }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/Motorn har bevisat/)).toBeNull();
  });

  it("asks the engine nothing when the dialog was let go of while the fill was still laying what is held: the question about what was left over is dropped with the dialog", async () => {
    ask.mockResolvedValueOnce(answerOf({ outcome: "UNDECIDED", status: "TIMEOUT", placed: [] }));
    let proposeNow: (value: FillProposal) => void = () => undefined;
    propose.mockReturnValue(new Promise<FillProposal>((resolve) => (proposeNow = resolve)));
    view();
    await askNow();
    await screen.findByText(/Motorn hann inte avgöra/);
    fireEvent.click(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ }));
    await waitFor(() => expect(propose).toHaveBeenCalled());
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    proposeNow(FILL);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("takes the old answer away when the fill is asked for a new proposal: 'bevisat omöjligt' is no sentence to leave beside what the fill has laid since", async () => {
    ask.mockResolvedValue(answerOf({ outcome: "IMPOSSIBLE", status: "INFEASIBLE", placed: [], asked: 1 }));
    view();
    await askNow();
    await screen.findByText(/Motorn har bevisat/);
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Lade 1 av 3/);
    expect(screen.queryByText(/Motorn har bevisat/)).toBeNull();
  });

  it("counts what the engine was asked about without the bricks the question held: one brick asked and two held is 'brickan', and the proof is of that one", async () => {
    ask.mockResolvedValue(answerOf({ outcome: "IMPOSSIBLE", status: "INFEASIBLE", placed: [], asked: 3, holding: ["k1", "k2"], notAsked: [] }));
    view();
    await askNow();
    expect(await screen.findByText(/Motorn har bevisat att brickan inte går att lägga/)).toBeTruthy();
  });

  it("does not offer the question about what was left over when the fill left only what no question can lay (a block's bricks, a post with no teacher)", async () => {
    propose.mockResolvedValue({ ...FILL, left: [{ ...brick("k2"), reason: "BLOCK" }, { ...brick("k3"), reason: "NO_TEACHER" }] });
    view();
    await screen.findByRole("option", { name: "7A (3 kvar)" });
    fireEvent.click(screen.getByRole("button", { name: /^Föreslå$/ }));
    await screen.findByText(/Lade 1 av 3/);
    expect(screen.queryByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeNull();
  });

  it("does not offer the question about what was left over after the engine's own proposal: nothing of it is the fill's to hold", async () => {
    ask.mockResolvedValue(answerOf({ refused: [{ brick: brick("k9"), refusals: [{ reason: "LUNCH", params: {} }] }], placed: [place("k1", 2, 540)], asked: 2 }));
    view();
    await askNow();
    await screen.findByText(/Lade 1 av 2/);
    expect(screen.queryByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeNull();
  });

  it("offers the question about what was left over again when the engine could not prove the rest of the fill's proposal either: the proposal stays, and so does the question it was made for", async () => {
    ask.mockResolvedValueOnce(answerOf({ outcome: "UNDECIDED", status: "TIMEOUT", placed: [] }));
    view();
    await askNow();
    await screen.findByText(/Motorn hann inte avgöra/);
    ask.mockResolvedValueOnce(answerOf({ outcome: "IMPOSSIBLE", status: "INFEASIBLE", placed: [], holding: ["k1"], asked: 3 }));
    fireEvent.click(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ }));
    await screen.findByText(/Motorn har bevisat/);
    expect(screen.getByRole("button", { name: /^Fråga om bara det som blev över$/ })).toBeTruthy();
  });
});
