import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { swapPreview } from "@/lib/swap-store";
import { ApiError } from "@/lib/api";
import type { TrayBrick } from "@/lib/board-tray";
import type { SwapProposal, SwapSuggestion } from "@/lib/swaps";
import { SwapProposals, type ProposalAsk } from "./swap-dialog";

/**
 * E5a, Annan ledig sal and Gör plats for a brick: what the list asks for, what it says of a room that changes, what an apply and its undo send back,
 * and how a brick is laid in the same apply. The search, the rooms and the judge are the gateway's (src/swaps): what only this page can get wrong is
 * the round trip (a `room` that is not sent back is a double booking the gateway refuses), and the words.
 */

const swaps = vi.hoisted(() => ({
  suggest: { mutateAsync: vi.fn(), isPending: false },
  pair: { mutateAsync: vi.fn(), isPending: false },
  apply: { mutateAsync: vi.fn(), isPending: false },
}));

vi.mock("@/lib/swaps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/swaps")>()),
  useSwaps: () => swaps,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
const restore = vi.hoisted(() => vi.fn());
vi.mock("@/lib/board-fill", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/board-fill")>()), undoFill: restore }));
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

const slot = (dayOfWeek: number, start: number, length = 60) => ({ dayOfWeek, startMinutes: start, endMinutes: start + length });
const view = (id: string, subjectName: string, groupName: string, roomId: string | null = null) => ({ id, subjectName, groupName, teacherId: null, coTeacherId: null, roomId, isLocked: false });
const ROOM_NAMES: Record<string, string> = { "r-1": "A101", "r-2": "B202", "r-3": "C303" };
const roomName = (id: string) => ROOM_NAMES[id] ?? null;

/** Matematik 7A is asked to Tisdag 10:00, where Kemi 7B stands in B202; Kemi takes C303 in place of going out of B202's day. */
const WITH_ROOM: SwapProposal = {
  id: "p-room",
  kind: "MAKE_ROOM",
  moves: [
    { lessonId: "l-a", from: slot(1, 480), to: slot(2, 600) },
    { lessonId: "l-b", from: slot(2, 540), to: slot(2, 600), room: { from: "r-2", to: "r-3" } },
  ],
  parallels: [],
  external: [],
  hard: ["CLASH"],
  soft: [{ code: "MOVED_LESSONS", unit: "LESSONS", before: 0, after: 2, delta: 2 }],
  lessons: [view("l-a", "Matematik", "7A", "r-1"), view("l-b", "Kemi", "7B", "r-2")],
  removedCalendarLessons: 0,
  levels: { "l-a": 0, "l-b": 1 },
  depth: 1,
};

const stats = { partners: 1, candidates: 1, judged: 1, refused: 0, truncated: false, chainsCut: false, elapsedMs: 5, phasesMs: { read: 1, index: 1, warm: 1, search: 1 } };
const suggestion = (proposals: SwapProposal[], over: Partial<SwapSuggestion> = {}): SwapSuggestion => ({
  lessonId: "l-a",
  academicYearId: "y-1",
  unit: { lessonIds: ["l-a"], links: [] },
  selectedLocked: false,
  proposals,
  makeRoom: { target: slot(2, 600), blockers: [{ lessonIds: ["l-b"], subjectName: "Kemi", groupName: "7B", isLocked: false }], depth: 3, landingsCut: false },
  stats,
  ...over,
});

const onApplied = vi.fn();
const onDone = vi.fn();
function list(ask: ProposalAsk, names: (id: string) => string | null = roomName) {
  return render(<SwapProposals ask={ask} teacherName={() => null} roomName={names} onApplied={onApplied} onDone={onDone} />);
}
const ROOM: ProposalAsk = { kind: "room", lessonId: "l-a", target: { dayOfWeek: 2, startMinutes: 600 } };
const DROP: ProposalAsk = { kind: "swap", lessonId: "l-a", target: { dayOfWeek: 2, startMinutes: 600 } };

beforeEach(() => {
  vi.clearAllMocks();
  swapPreview.set(null);
  swaps.apply.mutateAsync.mockResolvedValue({
    propagatedLessons: 0,
    removedCalendarLessons: 0,
    versionId: "v-1",
    // The gateway's undo is the same moves reversed, the rooms too.
    undo: [
      { lessonId: "l-a", from: slot(2, 600), to: slot(1, 480) },
      { lessonId: "l-b", from: slot(2, 600), to: slot(2, 540), room: { from: "r-3", to: "r-2" } },
    ],
  });
});

describe("Annan ledig sal: the list asks for it, says it, and sends it back", () => {
  it("asks for other rooms in Gör plats, and not when it only looks for the lesson to swap with", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    list(ROOM);
    await screen.findByText("1 förslag, de bästa först");
    expect(swaps.suggest.mutateAsync).toHaveBeenCalledWith({ lessonId: "l-a", makeRoom: { dayOfWeek: 2, startTime: "10:00", otherRooms: true }, limit: 8 });

    // A drop on a taken time asks the gateway who stands there, and swaps with that lesson by Byt plats: the proposals of this question are not shown.
    swaps.suggest.mutateAsync.mockClear();
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([]));
    list(DROP);
    await waitFor(() => expect(swaps.suggest.mutateAsync).toHaveBeenCalledTimes(1));
    expect(swaps.suggest.mutateAsync.mock.calls[0]![0]).toEqual({ lessonId: "l-a", makeRoom: { dayOfWeek: 2, startTime: "10:00" }, limit: 8 });
  });

  it("says which room a lesson is given, in the page's names, beside where it moves", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    list(ROOM);
    await screen.findByText("1 förslag, de bästa först");
    const [proposal] = screen.getAllByRole("listitem").filter((li) => li.getAttribute("data-swap-proposal") === "MAKE_ROOM");
    const change = within(proposal!).getByText("sal B202 → C303");
    expect(change).toHaveAttribute("data-swap-room-change");
    // Only the lesson that changes room says so: the picked lesson keeps its room.
    expect(within(proposal!).getAllByText(/^sal /)).toHaveLength(1);
  });

  it("says that the lesson changes room when the page cannot name them", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    list(ROOM, () => null);
    await screen.findByText("1 förslag, de bästa först");
    expect(screen.getByText("byter sal")).toBeInTheDocument();
  });

  it("says that it changes room, and not a half sentence, when the page can name only one of the two rooms", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    list(ROOM, (id) => (id === "r-3" ? "C303" : null));
    await screen.findByText("1 förslag, de bästa först");
    expect(screen.getByText("byter sal")).toBeInTheDocument();
    expect(screen.queryByText(/→ C303|sal null|sal undefined/)).not.toBeInTheDocument();
  });

  it("sends the room of each move back to the apply as it came, and the undo with the rooms reversed", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    list(ROOM);
    await screen.findByText("1 förslag, de bästa först");
    await user.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(swaps.apply.mutateAsync).toHaveBeenCalledTimes(1));
    expect(swaps.apply.mutateAsync.mock.calls[0]![0]).toEqual({
      lessonId: "l-a",
      moves: [
        { lessonId: "l-a", from: { dayOfWeek: 1, startTime: "08:00", endTime: "09:00" }, to: { dayOfWeek: 2, startTime: "10:00", endTime: "11:00" } },
        { lessonId: "l-b", from: { dayOfWeek: 2, startTime: "09:00", endTime: "10:00" }, to: { dayOfWeek: 2, startTime: "10:00", endTime: "11:00" }, room: { from: "r-2", to: "r-3" } },
      ],
    });
    // Ångra sends what the gateway answered: the same moves backwards, and the room back to the one the lesson stood in (g524 L-5).
    const options = vi.mocked(toast.success).mock.calls[0]![1] as unknown as { action: { onClick: () => void } };
    options.action.onClick();
    await waitFor(() => expect(swaps.apply.mutateAsync).toHaveBeenCalledTimes(2));
    const undo = swaps.apply.mutateAsync.mock.calls[1]![0] as { moves: Array<{ lessonId: string; room?: { from: string; to: string } }> };
    expect(undo.moves.find((move) => move.lessonId === "l-b")?.room).toEqual({ from: "r-3", to: "r-2" });
    expect(undo.moves.find((move) => move.lessonId === "l-a")).not.toHaveProperty("room");
  });

  it("gives the board the names of the rooms WITH the proposal in view: one value, by the page's names, and gone with the list", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    const { unmount } = list(ROOM);
    await screen.findByText("1 förslag, de bästa först");
    // The list's text and the board's layer are set one after the other (the layer in an effect), so the layer is waited for too: under CI's load the
    // text was there a moment before it (main 9fcca249d, run 46274397559).
    // The rooms the proposal gives, named; a room the page cannot name is left out and is said as no room.
    await waitFor(() => expect(swapPreview.get()).toMatchObject({ id: "p-room", roomNames: { "r-3": "C303" } }));
    expect(Object.keys(swapPreview.get()!.roomNames ?? {})).toEqual(["r-3"]);
    unmount();
    expect(swapPreview.get()).toBeNull();
  });

  it("draws the proposal again when the button that says it is on the board is pressed and another list has taken the board and gone (g533)", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    const older = list(ROOM);
    await waitFor(() => expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "C303" }));
    const newer = render(<SwapProposals ask={{ ...ROOM, lessonId: "l-z" }} teacherName={() => null} roomName={(id) => `Sal ${id}`} onApplied={onApplied} onDone={onDone} />);
    await waitFor(() => expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "Sal r-3" }));
    newer.unmount();
    expect(swapPreview.get()).toBeNull();
    // The older list still says "Visas på brädet" for its proposal: pressing it puts the proposal there, with the older list's own names.
    const shown = within(older.container).getByRole("button", { name: "Visas på brädet" });
    await userEvent.click(shown);
    expect(swapPreview.get()).toMatchObject({ id: "p-room", roomNames: { "r-3": "C303" } });
    // Pressed again while the board already shows it, it draws nothing more.
    const seen: unknown[] = [];
    const unsubscribe = swapPreview.subscribe(() => seen.push(swapPreview.get()));
    await userEvent.click(shown);
    expect(seen).toEqual([]);
    unsubscribe();
    older.unmount();
    expect(swapPreview.get()).toBeNull();
  });

  it("draws again when a name arrives after the proposal is in view, and not when the host only hands in a new function that names the same (g526 L-7)", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    const seen: Array<Record<string, string> | undefined> = [];
    const unsubscribe = swapPreview.subscribe(() => seen.push(swapPreview.get()?.roomNames));
    const { rerender, unmount } = list(ROOM, () => null);
    // On the board first, and without names: an empty board has none either.
    await waitFor(() => expect(swapPreview.get()?.id).toBe("p-room"));
    expect(swapPreview.get()?.roomNames).toBeUndefined();
    const askedBefore = seen.length;

    // The page's rooms have come: the same proposal, now with its names.
    const named = (id: string) => ROOM_NAMES[id] ?? null;
    rerender(<SwapProposals ask={ROOM} teacherName={() => null} roomName={named} onApplied={onApplied} onDone={onDone} />);
    await waitFor(() => expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "C303" }));
    // A new function that names the same rooms is not a new preview.
    const settled = seen.length;
    rerender(<SwapProposals ask={ROOM} teacherName={() => null} roomName={(id) => named(id)} onApplied={onApplied} onDone={onDone} />);
    expect(seen.length).toBe(settled);
    expect(settled).toBeGreaterThan(askedBefore);
    // What the list redrew is what it takes away when it goes.
    unmount();
    expect(swapPreview.get()).toBeNull();
    unsubscribe();
  });

  it("takes a name off the board when the page can no longer name the room, and draws it again when it can (g533)", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    const { rerender, unmount } = list(ROOM);
    await waitFor(() => expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "C303" }));
    // The brick form's room choices are asked again for a new time: until they have come the page names no room, and the board must not go on saying one.
    rerender(<SwapProposals ask={ROOM} teacherName={() => null} roomName={() => null} onApplied={onApplied} onDone={onDone} />);
    expect(swapPreview.get()).toMatchObject({ id: "p-room" });
    expect(swapPreview.get()?.roomNames).toBeUndefined();
    rerender(<SwapProposals ask={ROOM} teacherName={() => null} roomName={roomName} onApplied={onApplied} onDone={onDone} />);
    expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "C303" });
    unmount();
    expect(swapPreview.get()).toBeNull();
  });

  it("draws a proposal once when it arrives with its names, and once when another is chosen (g533)", async () => {
    const other: SwapProposal = { ...WITH_ROOM, id: "p-other", moves: [WITH_ROOM.moves[0]!, { ...WITH_ROOM.moves[1]!, room: { from: "r-2", to: "r-1" } }] };
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM, other]));
    const drawn: string[] = [];
    const unsubscribe = swapPreview.subscribe(() => {
      const now = swapPreview.get();
      if (now) drawn.push(`${now.id} ${JSON.stringify(now.roomNames ?? null)}`);
    });
    const { unmount } = list(ROOM);
    await screen.findByText("2 förslag, de bästa först");
    await waitFor(() => expect(drawn.length).toBeGreaterThan(0));
    // Two different names in one render (the proposal and its rooms) are one draw, not a draw and a redraw of the same value.
    expect(drawn).toEqual([`p-room {"r-3":"C303"}`]);
    await userEvent.click(screen.getByRole("button", { name: "Visa på brädet" }));
    await waitFor(() => expect(swapPreview.get()?.id).toBe("p-other"));
    expect(drawn).toEqual([`p-room {"r-3":"C303"}`, `p-other {"r-1":"A101"}`]);
    unsubscribe();
    unmount();
  });

  it("does not take away the proposal another list shows when it goes: the brick form's list and the drop dialog's can stand at the same time (g526 L-6)", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    const first = list(ROOM);
    await screen.findByText("1 förslag, de bästa först");
    const second = render(<SwapProposals ask={{ ...ROOM, lessonId: "l-z" }} teacherName={() => null} roomName={(id) => `Sal ${id}`} onApplied={onApplied} onDone={onDone} />);
    await waitFor(() => expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "Sal r-3" }));
    // The older list goes; the newer one's proposal, with its own names, is still the one drawn.
    first.unmount();
    expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "Sal r-3" });
    second.unmount();
    expect(swapPreview.get()).toBeNull();
  });

  it("does not take the board back when a name arrives late in the older list: the proposal drawn is the newer list's (g532 L-4)", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    // The brick form's list stands first, and the rooms it names have not come (the form's room choices are asked after a moment).
    const older = list(ROOM, () => null);
    // On the board first, and without names: an empty board has none either.
    await waitFor(() => expect(swapPreview.get()?.id).toBe("p-room"));
    expect(swapPreview.get()?.roomNames).toBeUndefined();
    // The drop dialog's list is asked after it and takes the board with names of its own.
    const newer = render(<SwapProposals ask={{ ...ROOM, lessonId: "l-z" }} teacherName={() => null} roomName={(id) => `Sal ${id}`} onApplied={onApplied} onDone={onDone} />);
    await waitFor(() => expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "Sal r-3" }));
    const drawn = swapPreview.get();
    // The older list's rooms come now: its names are its own, and the board stays the newer list's.
    older.rerender(<SwapProposals ask={ROOM} teacherName={() => null} roomName={(id) => `Gamla ${id}`} onApplied={onApplied} onDone={onDone} />);
    await waitFor(() => expect(screen.getAllByText("sal Gamla r-2 → Gamla r-3").length).toBeGreaterThan(0));
    expect(swapPreview.get()).toBe(drawn);
    expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "Sal r-3" });
    newer.unmount();
    // The older list does not take the board back by being there either: what it put there is gone.
    expect(swapPreview.get()).toBeNull();
  });

  it("does not take the board from the newer list when the older one is asked something new and has nothing to show for a moment (g533)", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([WITH_ROOM]));
    const older = list(ROOM, () => null);
    await screen.findByText("1 förslag, de bästa först");
    const newer = render(<SwapProposals ask={{ ...ROOM, lessonId: "l-z" }} teacherName={() => null} roomName={(id) => `Sal ${id}`} onApplied={onApplied} onDone={onDone} />);
    await waitFor(() => expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "Sal r-3" }));
    const drawn = swapPreview.get();
    // The brick form's fields change: its list asks again, and until it is answered it holds no proposal. What stands on the board is not its to take away.
    swaps.suggest.mutateAsync.mockImplementationOnce(() => new Promise<SwapSuggestion>(() => undefined));
    older.rerender(<SwapProposals ask={{ ...ROOM, target: { dayOfWeek: 3, startMinutes: 600 } }} teacherName={() => null} roomName={() => null} onApplied={onApplied} onDone={onDone} />);
    await waitFor(() => expect(swaps.suggest.mutateAsync).toHaveBeenCalledTimes(3));
    expect(swapPreview.get()).toBe(drawn);
    newer.unmount();
    expect(swapPreview.get()).toBeNull();
  });
});

describe("Gör plats for a brick: the list asks for it, shows where it is laid, and applies the moves and the lay as one", () => {
  const brick: TrayBrick = {
    lessonId: null,
    postId: "11111111-1111-4111-8111-111111111111",
    partKey: "abcdef0123456789",
    nth: 0,
    subjectId: "s-1",
    studentGroupId: "g-1",
    teacherId: "t-1",
    coTeacherId: null,
    minutes: 60,
    recurrence: "WEEKLY",
    startDate: null,
    endDate: null,
    possibleTimes: null,
  } as unknown as TrayBrick;
  const ask = (over: Partial<Extract<ProposalAsk, { kind: "brick" }>> = {}): ProposalAsk => ({
    kind: "brick",
    brick,
    yearId: "y-1",
    roomId: "r-1",
    target: { dayOfWeek: 2, startMinutes: 600 },
    ...over,
  });
  const LAYS: SwapProposal = {
    ...WITH_ROOM,
    id: "p-brick",
    moves: [{ lessonId: "l-b", from: slot(2, 600), to: slot(4, 540) }],
    levels: { "l-b": 1 },
    lay: { lessonId: null, subjectName: "Matematik", groupName: "7A", teacherId: "t-1", coTeacherId: null, roomId: "r-3", slot: slot(2, 600) },
  };

  it("asks about a brick by what its post says, in the room the form had, and lets Gör plats give it another", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([LAYS], { lessonId: "" }));
    list(ask());
    await screen.findByText("1 förslag, de bästa först");
    const body = swaps.suggest.mutateAsync.mock.calls[0]![0] as Record<string, unknown>;
    expect(body).not.toHaveProperty("lessonId");
    expect(body["brick"]).toMatchObject({ academicYearId: "y-1", studentGroupId: "g-1", subjectId: "s-1", teacherId: "t-1", minutes: 60, roomId: "r-1" });
    expect(body["makeRoom"]).toEqual({ dayOfWeek: 2, startTime: "10:00", otherRooms: true });
  });

  it("asks about a lesson on the tray as the lesson it is, and a brick without a room asks without one", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([LAYS]));
    list(ask({ brick: { ...brick, lessonId: "les-9" } }));
    await screen.findByText("1 förslag, de bästa först");
    expect(swaps.suggest.mutateAsync.mock.calls[0]![0]).toEqual({ lessonId: "les-9", makeRoom: { dayOfWeek: 2, startTime: "10:00", otherRooms: true }, limit: 8 });

    swaps.suggest.mutateAsync.mockClear();
    list(ask({ roomId: null }));
    await waitFor(() => expect(swaps.suggest.mutateAsync).toHaveBeenCalledTimes(1));
    expect(swaps.suggest.mutateAsync.mock.calls[0]![0]).not.toHaveProperty("brick.roomId");
  });

  it("says where the brick is laid and in which room, beside the lessons that move", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([LAYS]));
    list(ask());
    await screen.findByText("1 förslag, de bästa först");
    const [proposal] = screen.getAllByRole("listitem").filter((li) => li.getAttribute("data-swap-proposal") === "MAKE_ROOM");
    const lay = proposal!.querySelector("[data-swap-lay]") as HTMLElement;
    expect(within(lay).getByText("Matematik 7A")).toBeInTheDocument();
    expect(within(lay).getByText("läggs Tisdag 10:00–11:00, i C303")).toBeInTheDocument();
    // The room the brick is laid in is named for the board's layer, with the proposal it belongs to (the layer comes in an effect, so it is waited for).
    await waitFor(() => expect(swapPreview.get()?.roomNames).toEqual({ "r-3": "C303" }));
    // Nobody is "picked" in this question: no lesson of the moves was chosen.
    expect(within(proposal!).queryByText("(Vald)")).not.toBeInTheDocument();
  });

  it("applies the moves for a brick with the lay in the same request, in the time and the room the proposal says, and offers no Ångra to a gateway that says nothing of what it left", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([LAYS]));
    swaps.apply.mutateAsync.mockResolvedValue({
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      versionId: "v-1",
      undo: [{ lessonId: "l-b", from: slot(4, 540), to: slot(2, 600) }],
      lockedByMove: true,
      lockedLessonIds: ["l-b"],
      laid: { lesson: { id: "new-1", dayOfWeek: 2, startTime: "10:00", endTime: "11:00", roomId: "r-3" }, noRoom: false },
    });
    list(ask());
    await screen.findByText("1 förslag, de bästa först");
    await user.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(swaps.apply.mutateAsync).toHaveBeenCalledTimes(1));
    const sent = swaps.apply.mutateAsync.mock.calls[0]![0] as Record<string, unknown>;
    // No picked lesson, a brick, and the lay the tray's own lay would have sent for that time and that room.
    expect(sent).not.toHaveProperty("lessonId");
    expect(sent["forBrick"]).toBe(true);
    expect(sent["lay"]).toEqual({
      academicYearId: "y-1",
      postId: "11111111-1111-4111-8111-111111111111",
      teacherId: "t-1",
      minutes: 60,
      partKey: "abcdef0123456789",
      dayOfWeek: 2,
      startTime: "10:00",
      roomId: "r-3",
    });
    expect(sent["moves"]).toEqual([{ lessonId: "l-b", from: { dayOfWeek: 2, startTime: "10:00", endTime: "11:00" }, to: { dayOfWeek: 4, startTime: "09:00", endTime: "10:00" } }]);
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    // Without what the write left (`after`) no restore can be held to it, and the moves alone would land on the laid lesson: the toast says where the way back is.
    const [text, options] = vi.mocked(toast.success).mock.calls[0]! as unknown as [string, { action?: { label: string; onClick: () => void }; description?: string }];
    expect(text).toMatch(/^Lektionen är lagd och låst, och 1 lektion bytte tid för att göra plats\./);
    expect(text).toContain("går att återställa");
    // Where the way back is, as the stale-undo text says it (undoStale): the version's name and the place that lists it (g526).
    expect(text).toContain("”Före byte”");
    expect(text).toContain("under Versioner");
    // The one action on it is not an Ångra: it asks for the fill's dialog again on the whole school, since the board has changed under what was left over (E20).
    expect(options.action?.label).toBe("Föreslå det som blev över");
    // The lock the move put on the lesson is said without "Ångra tar låset av": there is no Ångra here to take it off.
    expect(options.description).toBe("Lektionen är låst, så nästa Generera lägger inte om den.");
  });

  const LAID = {
    propagatedLessons: 0,
    removedCalendarLessons: 2,
    versionId: "v-1",
    undo: [{ lessonId: "l-b", from: slot(4, 540), to: slot(2, 600) }],
    lockedByMove: true,
    lockedLessonIds: ["l-b"],
    after: "f".repeat(32),
    laid: { lesson: { id: "new-1", dayOfWeek: 2, startTime: "10:00", endTime: "11:00", roomId: "r-3" }, noRoom: false },
  };
  type ToastOptions = { action?: { label: string; onClick: () => void }; cancel?: { label: string; onClick: () => void }; description?: string };
  const apply = async (askHandWork?: (work: { removed: number; moved: number; handChanged: number }) => Promise<boolean>) => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([LAYS]));
    swaps.apply.mutateAsync.mockResolvedValue(LAID);
    render(<SwapProposals ask={ask()} teacherName={() => null} roomName={roomName} onApplied={onApplied} onDone={onDone} askHandWork={askHandWork} />);
    await screen.findByText("1 förslag, de bästa först");
    await user.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    return vi.mocked(toast.success).mock.calls[0]![1] as unknown as ToastOptions;
  };

  it("offers an Ångra of a laid brick that restores the version before it, held to what the write left, and keeps *Föreslå det som blev över* beside it", async () => {
    restore.mockResolvedValue({ restoredLessons: 3, safetyVersionId: "v-2", calendar: { removed: 0, moved: 1, told: 0 } });
    const options = await apply();
    expect(options.action?.label).toBe("Ångra");
    expect(options.cancel?.label).toBe("Föreslå det som blev över");
    expect(options.description).toContain("Ångra tar låset av.");
    options.action!.onClick();
    await waitFor(() => expect(restore).toHaveBeenCalledWith("v-1", undefined, "f".repeat(32)));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(2));
    const [text, said] = vi.mocked(toast.success).mock.calls[1]! as unknown as [string, ToastOptions];
    expect(text).toBe("Ångrat. Schemat är som före bytet, och lektionen ligger kvar att lägga.");
    // The calendar lessons the swap removed do not come back, and the lesson moved back is said.
    expect(said.description).toContain("1 publicerad lektion i kalendern flyttades tillbaka.");
    expect(said.description).toContain("2 kalenderlektioner som togs bort kommer inte tillbaka");
    expect(swaps.apply.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("keeps Ångra on a toast of its own when *Föreslå det som blev över* takes the one it stood on", async () => {
    restore.mockResolvedValue({ restoredLessons: 3, safetyVersionId: "v-2" });
    const options = await apply();
    expect(toast.message).not.toHaveBeenCalled();
    options.cancel!.onClick();
    const [text, kept] = vi.mocked(toast.message).mock.calls[0]! as unknown as [string, ToastOptions & { duration?: number }];
    expect(text).toBe("Bytet går fortfarande att ångra.");
    expect(kept.action?.label).toBe("Ångra");
    expect(kept.duration).toBeGreaterThan(60_000);
    kept.action!.onClick();
    await waitFor(() => expect(restore).toHaveBeenCalledWith("v-1", undefined, "f".repeat(32)));
  });

  it("says where the way back is when the year has been changed since, and asks about hand work before it takes published lessons", async () => {
    restore.mockRejectedValueOnce(new ApiError(409, "x", "RESTORE_CHANGED_SINCE"));
    const changed = await apply();
    changed.action!.onClick();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Schemat har ändrats sedan bytet, så det går inte att ångra härifrån. Återställ versionen ”Före byte” under Versioner."));
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  it("sends the count of hand work back when it is accepted, and restores nothing when it is not", async () => {
    const work = new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 1, moved: 0, handChanged: 4 });
    restore.mockRejectedValueOnce(work).mockResolvedValue({ restoredLessons: 1, safetyVersionId: "v-2" });
    const asked = vi.fn(async () => true);
    const accepted = await apply(asked);
    accepted.action!.onClick();
    await waitFor(() => expect(restore).toHaveBeenLastCalledWith("v-1", 4, "f".repeat(32)));
    expect(asked).toHaveBeenCalledWith({ removed: 1, moved: 0, handChanged: 4 });
  });

  it("says nothing was restored when the reader says no to the question of hand work", async () => {
    restore.mockRejectedValueOnce(new ApiError(409, "x", "RESTORE_LOSES_HAND_WORK", { removed: 1, moved: 0, handChanged: 4 }));
    const refused = await apply(async () => false);
    refused.action!.onClick();
    await waitFor(() => expect(toast.message).toHaveBeenCalledWith("Inget återställdes. Versionen ”Före byte” ligger kvar i Versioner."));
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it("a lesson on the tray is laid back by its own id, and a brick laid without a room says so", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(suggestion([{ ...LAYS, lay: { ...LAYS.lay!, lessonId: "les-9", roomId: null } }]));
    swaps.apply.mutateAsync.mockResolvedValue({
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      versionId: "v-1",
      undo: [],
      laid: { lesson: { id: "les-9", dayOfWeek: 2, startTime: "10:00", endTime: "11:00", roomId: null }, noRoom: true },
    });
    list(ask({ brick: { ...brick, lessonId: "les-9" } }));
    await screen.findByText("1 förslag, de bästa först");
    expect(screen.getByText("läggs Tisdag 10:00–11:00, utan sal")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(swaps.apply.mutateAsync).toHaveBeenCalledTimes(1));
    expect((swaps.apply.mutateAsync.mock.calls[0]![0] as { lay: { lessonId: string; roomId: string | null } }).lay).toMatchObject({ lessonId: "les-9", roomId: null });
    expect(vi.mocked(toast.success).mock.calls[0]![0]).toMatch(/^Lektionen är lagd och låst, utan sal,/);
  });
});
