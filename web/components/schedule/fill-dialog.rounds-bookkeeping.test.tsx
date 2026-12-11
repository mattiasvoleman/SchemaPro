import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/api";
import type { BoardTray, TrayBrick } from "@/lib/board-tray";
import type { FillProposal, FillRequest } from "@/lib/board-fill";
import { fillPreview } from "@/lib/fill-store";
import { FillDialog, type FillDialogProps } from "./fill-dialog";
import sv from "@/messages/sv.json";

/*
 * PÅFYLLNINGEN I OMGÅNGAR (E7c), the bookkeeping that fill-dialog.rounds.test.tsx leaves out: a class over the cap, Ångra twice and Ångra of the last of two rounds, a year that
 * empties with its last round, a proposal that is let go when its schedule is, a refused-as-stale round that makes the tray be read again, the edge of 80 and 81, what is
 * left over held to a proposal, and where the focus goes when a round is taken in.
 */

const propose = vi.hoisted(() => vi.fn());
const ask = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
const fetchTray = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
// The cap is pinned: these are of how rounds go, with small trays. What the real cap is, fill-dialog.limit.test.tsx and the handbook's test hold.
vi.mock("@/lib/board-fill", async (original) => ({ ...(await original<typeof import("@/lib/board-fill")>()), FILL_MAX_BRICKS: 80, proposeFill: propose, askEngine: ask, applyFill: apply, undoFill: undo }));
vi.mock("@/lib/board-tray", async (original) => ({ ...(await original<typeof import("@/lib/board-tray")>()), fetchTray }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/i18n/navigation", () => ({ Link: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const brick = (group: string, nth: number, over: Partial<TrayBrick> = {}): TrayBrick => ({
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
  ...over,
});
const bricksOf = (group: string, count: number, over: Partial<TrayBrick> = {}) => Array.from({ length: count }, (_, index) => brick(group, index + 1, over));
const trayOf = (bricks: TrayBrick[]): BoardTray => {
  const left = new Map<string, number>();
  for (const entry of bricks) left.set(entry.studentGroupId, (left.get(entry.studentGroupId) ?? 0) + 1);
  return { academicYearId: "y1", bricks, tally: { lessons: bricks.length, laid: 0, placedByRow: 0, left: bricks.length }, groups: [...left].map(([studentGroupId, count]) => ({ studentGroupId, left: count })) };
};
const groups = new Map([
  ["7a", { name: "7A", gradeLevel: 7 }],
  ["7b", { name: "7B", gradeLevel: 7 }],
  ["8a", { name: "8A", gradeLevel: 8 }],
  ["9a", { name: "9A", gradeLevel: 9 }],
]);
const subjects = new Map([["s1", { name: "Matematik" }]]);

const keyOfRef = (ref: { postId: string; nth: number }) => `${ref.postId}.${ref.nth}`;
/** A proposal that lays every brick it is asked (BRICKS), or `lays` of them when given. */
let lays: (request: FillRequest) => number | null = () => null;
const proposalOf = (request: FillRequest): FillProposal => {
  const refs = request.bricks ?? [{ postId: "post-7a", teacherId: "t1", minutes: 60, nth: 1 }];
  const n = lays(request) ?? refs.length;
  return {
    academicYearId: "y1",
    answeredBy: "FILL",
    basis: "b".repeat(32),
    asked: refs.length,
    placed: refs.slice(0, n).map((ref) => ({ key: keyOfRef(ref), postId: ref.postId, studentGroupId: ref.postId.slice(5), subjectId: "s1", teacherId: ref.teacherId, minutes: ref.minutes, lessonId: null, dayOfWeek: 1, startMinutes: 540, endMinutes: 600, roomId: null, noRoom: false })),
    left: refs.slice(n).map((ref) => ({ key: keyOfRef(ref), postId: ref.postId, studentGroupId: ref.postId.slice(5), subjectId: "s1", teacherId: ref.teacherId, minutes: ref.minutes, lessonId: null, reason: "NO_FREE_START" as const })),
    moved: [],
    truncated: false,
  };
};

let tray: TrayBrick[];
const onClose = vi.fn();
const onApplied = vi.fn();
let versions: number;
/** The tray as it stood before each Ta in, by version id: an Ångra puts it back. */
let before: Map<string, TrayBrick[]>;

function view(over: Partial<FillDialogProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <FillDialog open onClose={onClose} onApplied={onApplied} yearId="y1" revision={1} groupById={groups} subjectById={subjects} {...over} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return { ...result, client };
}

const afterOf = (n: number) => String(n).repeat(32);
/** The Ångra of a round: pressed, and the question about it answered. */
const takeBack = (name: string) => {
  pressed(name);
  pressed("Ja, ångra");
};
const school = async () => fireEvent.click(await screen.findByRole("radio", { name: /^Hela skolan/ }));
const pressed = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const asked = (n: number) => propose.mock.calls[n]![0] as FillRequest;
const keysAsked = (n: number) => asked(n).bricks!.map(keyOfRef);
async function fillRound(button: string | RegExp) {
  await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
  pressed(button);
  await screen.findByRole("button", { name: "Ta in i schemat" });
  pressed("Ta in i schemat");
}

beforeEach(() => {
  tray = [];
  lays = () => null;
  versions = 0;
  before = new Map();
  fetchTray.mockReset().mockImplementation(async () => trayOf(tray));
  propose.mockReset().mockImplementation(async (request: FillRequest) => proposalOf(request));
  // The engine lays every brick it is asked about, as the fill does.
  ask.mockReset().mockImplementation(async (request: FillRequest) => {
    const given = proposalOf(request);
    return { academicYearId: "y1", answeredBy: "ENGINE", outcome: "LAID", status: "OPTIMAL", basis: "e".repeat(32), asked: given.asked, placed: given.placed, left: [], refused: [], notAsked: [], blockers: [], conflicts: [], holding: [], stats: { elapsedMs: 1, engineMs: 1, held: 0, fixed: 0, fixedBy: {} } };
  });
  // Ta in takes the bricks it laid out of the tray, brick by brick, as the gateway does.
  apply.mockReset().mockImplementation(async (proposal: FillProposal) => {
    const id = `v${++versions}`;
    before.set(id, tray);
    const laid = new Set(proposal.placed.map((entry) => entry.key));
    tray = tray.filter((entry) => !laid.has(keyOfRef(entry)));
    return { academicYearId: "y1", versionId: id, after: afterOf(versions), laid: proposal.placed.map((entry) => ({ key: entry.key, lessonId: `l-${entry.key}`, created: true, noRoom: false })) };
  });
  undo.mockReset().mockImplementation(async (versionId: string) => {
    tray = before.get(versionId)!;
    return { restoredLessons: 0, safetyVersionId: "s" };
  });
  toast.success.mockReset();
  toast.error.mockReset();
  onClose.mockReset();
  onApplied.mockReset();
  fillPreview.set(null);
});
afterEach(() => {
  cleanup();
  fillPreview.set(null);
});

describe("the rounds' bookkeeping", () => {
  it("a class over the cap takes rounds of its own, each asking what the one before left, and never the same brick twice", async () => {
    tray = [...bricksOf("7a", 90), ...bricksOf("8a", 5)];
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 3");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    await screen.findByText(/^Omgång 2 av 3: årskurs 7, 80 brickor/);
    await fillRound("Föreslå omgång 2 av 3");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    await screen.findByText(/^Omgång 3 av 3: årskurs 7, 10 brickor/);
    await fillRound("Föreslå omgång 3 av 3");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(3));
    const all = [0, 1, 2].flatMap(keysAsked);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(95);
    await screen.findByText("Alla omgångar är gjorda: 95 lektioner lades. Ingen bricka ligger kvar att lägga.");
  });

  it("the edge: 80 bricks are one proposal as before, 81 go in rounds", async () => {
    tray = bricksOf("7a", 80);
    view();
    await school();
    expect(screen.queryByText(/går i \d+ omgångar/)).toBeNull();
    expect(screen.queryByText(/^Omgång 1 av/)).toBeNull();
    cleanup();
    tray = bricksOf("7a", 81);
    view();
    await school();
    expect(screen.getByRole("status").textContent).toContain("81 brickor går i 2 omgångar");
  });

  it("Ångra takes back the last of two rounds, then the first, and the toast's Ångra of a round already taken back does nothing", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText(/^Omgång 1: lade/);
    await fillRound("Föreslå omgång 2 av 2");
    await screen.findByText(/^Omgång 2: lade/);
    const toastOfRound2 = (toast.success.mock.calls[1]![1] as { action: { onClick: () => void } }).action;
    takeBack("Ångra omgång 2");
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(1));
    expect(undo.mock.calls[0]![0]).toBe("v2");
    await waitFor(() => expect(screen.queryByText(/^Omgång 2: lade/)).toBeNull());
    toastOfRound2.onClick();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(undo).toHaveBeenCalledTimes(1);
    takeBack("Ångra omgång 1");
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    expect(undo.mock.calls[1]![0]).toBe("v1");
    await waitFor(() => expect(screen.queryByText(/^Omgång 1: lade/)).toBeNull());
    expect(screen.getByText(/^Omgång 1 av 2/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Ångra omgång/ })).toBeNull();
  });

  it("a year that is empty after its last round keeps what the rounds laid and the Ångra of the last, though it has left the list of years", async () => {
    tray = [...bricksOf("7a", 45), ...bricksOf("7b", 45), ...bricksOf("8a", 3)];
    view();
    await screen.findByRole("radio", { name: "En årskurs" });
    fireEvent.click(screen.getByRole("radio", { name: "En årskurs" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Årskurs" }), { target: { value: "7" } });
    expect(screen.getByRole("status").textContent).toContain("90 brickor går i 2 omgångar");
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText(/^Omgång 1: lade/);
    await fillRound("Föreslå omgång 2 av 2");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    await screen.findByText(/^Omgång 2: lade/);
    takeBack("Ångra omgång 2");
    await waitFor(() => expect(undo).toHaveBeenCalledWith("v2", undefined, afterOf(2)));
  });

  it("Ångra lets go of the proposal of the next round: it was made on the schedule that is gone, and Ta in would be refused", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText(/^Omgång 1: lade/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå omgång 2 av 2" })).toBeEnabled());
    pressed("Föreslå omgång 2 av 2");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    takeBack("Ångra omgång 1");
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(/^Omgång 1: lade/)).toBeNull());
    expect(screen.getByText(/^Omgång 1 av 2/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ta in i schemat" })).toBeNull();
  });

  it("a round the gateway refuses as stale makes the dialog read the tray again, so that the same list is not asked again", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText(/^Omgång 1: lade/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå omgång 2 av 2" })).toBeEnabled());
    // A colleague laid 7A's first ten by hand: round 2's list names bricks that are not on the tray any more.
    tray = tray.filter((entry) => !(entry.studentGroupId === "7a" && entry.nth <= 10));
    propose.mockRejectedValueOnce(new ApiError(409, "Grundschemat har ändrats sedan förslaget gjordes. Läs om det och försök igen. Inget ändrades.", "BOARD_FILL_STALE"));
    const trayReads = fetchTray.mock.calls.length;
    pressed("Föreslå omgång 2 av 2");
    await screen.findByRole("alert");
    await waitFor(() => expect(fetchTray.mock.calls.length).toBeGreaterThan(trayReads));
    await screen.findByText(/^Omgång 2 av 2: årskurs 7, 30 brickor/);
  });

  /** Proposes what the button names and passes over it, with nothing written. */
  const passOver = async (button: string, calls: number) => {
    await waitFor(() => expect(screen.getByRole("button", { name: button })).toBeEnabled());
    pressed(button);
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(calls));
    await waitFor(() => expect(screen.getByRole("button", { name: "Hoppa över omgången" })).toBeEnabled());
    pressed("Hoppa över omgången");
  };

  it("what is left over goes in rounds of its own and reaches every brick of it, as often as it is asked", async () => {
    // Three groups of 40 and nothing is laid by any round: 120 are left, which no one proposal holds.
    tray = [...bricksOf("7a", 40), ...bricksOf("7b", 40), ...bricksOf("9a", 40)];
    lays = () => 0;
    view();
    await school();
    await passOver("Föreslå omgång 1 av 2", 1);
    await passOver("Föreslå omgång 2 av 2", 2);
    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå det som blev över" })).toBeEnabled());
    pressed("Föreslå det som blev över");
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(3));
    await screen.findByText("Det som blev över, omgång 1 av 2: 40 brickor");
    await waitFor(() => expect(screen.getByRole("button", { name: "Hoppa över omgången" })).toBeEnabled());
    pressed("Hoppa över omgången");
    expect(screen.getByText("Det som blev över, omgång 2 av 2: 80 brickor")).toBeTruthy();
    await passOver("Föreslå det som blev över", 4);
    const left = [2, 3].flatMap(keysAsked);
    expect(new Set(left).size).toBe(120);
    // A pass that laid nothing can be asked again, with whatever is chosen then.
    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå det som blev över" })).toBeEnabled());
  });

  it("a class over the cap goes on past what a round could not lay, in the plan and in what is left over (g689 F7)", async () => {
    tray = bricksOf("7a", 90);
    // The first round lays 30 of its 80: the second asks the ten never asked, not the fifty that found no place.
    lays = (request) => (request.bricks!.length === 80 ? 30 : 0);
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText(/^Omgång 2 av 2: årskurs 7, 10 brickor/);
    await passOver("Föreslå omgång 2 av 2", 2);
    expect(keysAsked(1)).toEqual(Array.from({ length: 10 }, (_, index) => `post-7a.${81 + index}`));
    // Sixty are left, which is one round of its own.
    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå det som blev över" })).toBeEnabled());
    pressed("Föreslå det som blev över");
    await waitFor(() => expect(propose).toHaveBeenCalledTimes(3));
    expect(asked(2).bricks).toHaveLength(60);
  });

  it("a Ta in the gateway refuses (the judge, the changeover time, the rule of D1) leaves the run where it was: the round is asked again, nothing is booked, the tray is read again", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
    view();
    await school();
    apply.mockRejectedValueOnce(new ApiError(409, "Lektionen nekades.", "MASTER_LESSON_REFUSED"));
    pressed("Föreslå omgång 1 av 2");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    const trayReads = fetchTray.mock.calls.length;
    pressed("Ta in i schemat");
    await screen.findByRole("alert");
    await waitFor(() => expect(fetchTray.mock.calls.length).toBeGreaterThan(trayReads));
    expect(screen.queryByText(/^Omgång 1: lade/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Ångra omgång/ })).toBeNull();
    expect(screen.getByText(/^Omgång 1 av 2: årskurs 8, 60 brickor/)).toBeTruthy();
    await fillRound("Föreslå omgång 1 av 2");
    await screen.findByText(/^Omgång 1: lade 60 av 60/);
  });

  it("a proposal made for one class and left standing when the school is chosen is taken in as the single proposal it was, and is no round 1 of the school's run (g689 F6)", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
    view();
    await screen.findByRole("radio", { name: "En klass" });
    fireEvent.click(screen.getByRole("radio", { name: "En klass" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Klass" }), { target: { value: "7a" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Föreslå" })).toBeEnabled());
    pressed("Föreslå");
    await screen.findByRole("button", { name: "Ta in i schemat" });
    // The reader looks at the school, whose rounds are two, while the class's proposal stands.
    fireEvent.click(screen.getByRole("radio", { name: /^Hela skolan/ }));
    expect(screen.getByText(/^Omgång 1 av 2/)).toBeTruthy();
    pressed("Ta in i schemat");
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    // Taken in, and done: the dialog closes as it does for any single proposal, and no round was taken for the school.
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByText(/^Omgång 1: lade/)).toBeNull();
  });

  it("what Fråga motorn laid for the round at hand is taken in as that round, though no round was proposed first: the run goes on and the dialog stays (g689 F6)", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
    view();
    await school();
    await waitFor(() => expect(screen.getByRole("button", { name: /^Fråga motorn$/ })).toBeEnabled());
    pressed(/^Fråga motorn$/);
    await screen.findByRole("button", { name: "Ta in i schemat" });
    expect(propose).not.toHaveBeenCalled();
    pressed("Ta in i schemat");
    await screen.findByText(/^Omgång 1: lade 60 av 60/);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("the focus goes to the line that names the next round when a round is taken in, since the button that was pressed is gone", async () => {
    tray = [...bricksOf("7a", 40), ...bricksOf("8a", 60)];
    view();
    await school();
    await fillRound("Föreslå omgång 1 av 2");
    const line = await screen.findByText(/^Omgång 2 av 2: årskurs 7, 40 brickor/);
    await waitFor(() => expect(document.activeElement).toBe(line));
  });
});
