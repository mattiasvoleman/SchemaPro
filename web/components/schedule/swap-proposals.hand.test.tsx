import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ApiError } from "@/lib/api";
import { markedBricks } from "@/lib/marked-bricks";
import { swapPreview } from "@/lib/swap-store";
import type { TrayBrick } from "@/lib/board-tray";
import type { SwapProposal, SwapSuggestion } from "@/lib/swaps";
import { SwapProposals, type ProposalAsk } from "./swap-dialog";

/**
 * E20: what the hand can do when Gör plats has stopped. A locked lesson in the way (LOCKED_IN_THE_WAY) is the hand's own lay or move, locked as every lay and move is, and the person may
 * hand it to the engine, as *Lås upp omgången* does for a round: a button that is there only for the locked lessons that stand at the time, that writes nothing until it is pressed, and
 * that asks the question again. And the toast of a Gör plats that laid a brick offers *Föreslå det som blev över* again. The search and the hand-over are the gateway's; what only
 * this page can get wrong is which lessons it names, that it asks again, and the words.
 */

const swaps = vi.hoisted(() => ({
  suggest: { mutateAsync: vi.fn(), isPending: false },
  pair: { mutateAsync: vi.fn(), isPending: false },
  apply: { mutateAsync: vi.fn(), isPending: false },
  refresh: vi.fn(),
}));
const fill = vi.hoisted(() => ({ release: vi.fn() }));

vi.mock("@/lib/swaps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/swaps")>()),
  useSwaps: () => swaps,
}));
vi.mock("@/lib/board-fill", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/board-fill")>()),
  releaseFill: fill.release,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

const slot = (dayOfWeek: number, start: number, length = 60) => ({ dayOfWeek, startMinutes: start, endMinutes: start + length });
const brick = {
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
const ASK: ProposalAsk = { kind: "brick", brick, yearId: "y-1", roomId: null, target: { dayOfWeek: 2, startMinutes: 600 } };
const stats = { partners: 1, candidates: 1, judged: 1, refused: 0, truncated: false, chainsCut: false, elapsedMs: 5, phasesMs: { read: 1, index: 1, warm: 1, search: 1 } };
const stuck = (blockers: NonNullable<SwapSuggestion["makeRoom"]>["blockers"], by: "LOCKED_IN_THE_WAY" | "CLOSED" = "LOCKED_IN_THE_WAY"): SwapSuggestion => ({
  lessonId: "",
  academicYearId: "y-1",
  unit: { lessonIds: [], links: [] },
  selectedLocked: false,
  proposals: [],
  makeRoom: { target: slot(2, 600), blockers, stuck: by, depth: 3, landingsCut: false },
  stats,
});
const LAYS: SwapProposal = {
  id: "p-brick",
  kind: "MAKE_ROOM",
  moves: [{ lessonId: "l-b", from: slot(2, 600), to: slot(4, 540) }],
  parallels: [],
  external: [],
  hard: ["CLASH"],
  soft: [{ code: "MOVED_LESSONS", unit: "LESSONS", before: 0, after: 1, delta: 1 }],
  lessons: [{ id: "l-b", subjectName: "Kemi", groupName: "7B", teacherId: null, coTeacherId: null, roomId: null, isLocked: false }],
  removedCalendarLessons: 0,
  levels: { "l-b": 1 },
  depth: 1,
  lay: { lessonId: null, subjectName: "Matematik", groupName: "7A", teacherId: "t-1", coTeacherId: null, roomId: null, slot: slot(2, 600) },
};
const found = (): SwapSuggestion => ({ ...stuck([]), proposals: [LAYS], makeRoom: { target: slot(2, 600), blockers: [], depth: 3, landingsCut: false } });

const onApplied = vi.fn();
const onDone = vi.fn();
const list = (ask: ProposalAsk = ASK, othersLeft?: boolean) => render(<SwapProposals ask={ask} teacherName={() => null} roomName={() => null} onApplied={onApplied} onDone={onDone} othersLeft={othersLeft} />);

beforeEach(() => {
  vi.clearAllMocks();
  swapPreview.set(null);
  markedBricks.set("", []);
  swaps.refresh.mockReset();
  fill.release.mockResolvedValue({ academicYearId: "y-1", versionId: "v-1", released: 3, already: 0, kept: [], after: "a" });
});

describe("Gör plats stops on a locked lesson: the hand may give it to the engine, and the question is asked again", () => {
  const BLOCKERS = [
    { lessonIds: ["l-b", "l-c"], subjectName: "Kemi", groupName: "7B", isLocked: true, lockedLessonIds: ["l-b", "l-c"], releasableLessonIds: ["l-b", "l-c"] },
    { lessonIds: ["l-d"], subjectName: "Biologi", groupName: "7B", isLocked: true, lockedLessonIds: ["l-d"], releasableLessonIds: ["l-d"] },
    { lessonIds: ["l-e"], subjectName: "Musik", groupName: "7C", isLocked: false, lockedLessonIds: [], releasableLessonIds: [] },
  ];

  it("names only the locked lessons at the time, hands nothing over before it is pressed, and says what it does", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(stuck(BLOCKERS));
    list();
    const button = await screen.findByRole("button", { name: "Lämna de 3 låsta lektionerna till motorn" });
    expect(button.getAttribute("data-writes")).toBe("SCHEMALAGGNING DRIFT");
    expect(screen.getByText(/nästa Generera får flytta dem/)).toBeInTheDocument();
    expect(screen.getByText(/Sedan frågas det om igen/)).toBeInTheDocument();
    // The consequences are read with the button, and the way back is named before it is pressed.
    expect(button).toHaveAccessibleDescription(/nästa Generera får flytta dem/);
    expect(button).toHaveAccessibleDescription(/versionen ”Före överlämning till motorn” under Versioner/);
    expect(fill.release).not.toHaveBeenCalled();
  });

  it("hands the locked lessons of the blockers over in the year of the question, says what the gateway kept, and asks again", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValueOnce(stuck(BLOCKERS)).mockResolvedValueOnce(found());
    fill.release.mockResolvedValue({ academicYearId: "y-1", versionId: "v-1", released: 2, already: 0, kept: [{ lessonId: "l-d", reason: "EXEMPT" }], after: "a" });
    list();
    await user.click(await screen.findByRole("button", { name: "Lämna de 3 låsta lektionerna till motorn" }));
    await waitFor(() => expect(fill.release).toHaveBeenCalledTimes(1));
    expect(fill.release).toHaveBeenCalledWith("y-1", ["l-b", "l-c", "l-d"]);
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("2 lektioner lämnades till motorn"));
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("1 lämnades kvar"));
    // The board is read again (the locks changed), and the same time is asked again: it now has a proposal.
    expect(onApplied).toHaveBeenCalledWith(true);
    // Every list that shows a lock or a version is read again, whoever hosts the list (g768 L3).
    expect(swaps.refresh).toHaveBeenCalledTimes(1);
    await screen.findByText("1 förslag, de bästa först");
    expect(swaps.suggest.mutateAsync).toHaveBeenCalledTimes(2);
    expect(swaps.suggest.mutateAsync.mock.calls[1]![0]).toEqual(swaps.suggest.mutateAsync.mock.calls[0]![0]);
    expect(screen.queryByRole("button", { name: /Lämna de/ })).not.toBeInTheDocument();
  });

  it("does not ask again, and does not let go of the page's earlier steps, when the gateway kept every lesson (a förläggning counts as locked here, and is not handed over)", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(stuck(BLOCKERS));
    fill.release.mockResolvedValue({ academicYearId: "y-1", versionId: null, released: 0, already: 0, kept: [{ lessonId: "l-b", reason: "FROM_PLACEMENT" }, { lessonId: "l-c", reason: "FROM_PLACEMENT" }, { lessonId: "l-d", reason: "EXEMPT" }], after: "a" });
    list();
    await user.click(await screen.findByRole("button", { name: "Lämna de 3 låsta lektionerna till motorn" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("3 lämnades kvar")));
    expect(swaps.suggest.mutateAsync).toHaveBeenCalledTimes(1);
    expect(onApplied).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Lämna de 3 låsta lektionerna till motorn" })).toBeEnabled();
  });

  it("is not there for a time that is shut, for blockers that are not locked, or for an answer with proposals", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(stuck(BLOCKERS, "CLOSED"));
    const closed = list();
    await screen.findByText(/Tiden är stängd av en regel/);
    expect(screen.queryByRole("button", { name: /Lämna de/ })).not.toBeInTheDocument();
    closed.unmount();

    swaps.suggest.mutateAsync.mockResolvedValue(stuck([{ ...BLOCKERS[2]! }]));
    const open = list();
    await screen.findByText(/En låst lektion står i vägen/);
    expect(screen.queryByRole("button", { name: /Lämna/ })).not.toBeInTheDocument();
    open.unmount();

    swaps.suggest.mutateAsync.mockResolvedValue(found());
    list();
    await screen.findByText("1 förslag, de bästa först");
    expect(screen.queryByRole("button", { name: /Lämna/ })).not.toBeInTheDocument();
  });

  it("says a hand-over that the gateway refused, and a school that changed under it, and leaves the question as it was", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(stuck(BLOCKERS));
    fill.release.mockRejectedValueOnce(new ApiError(409, "gone", "BOARD_FILL_STALE"));
    list();
    await user.click(await screen.findByRole("button", { name: "Lämna de 3 låsta lektionerna till motorn" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Schemat har ändrats sedan listan togs fram, så ingenting lämnades till motorn. Läs om brädet och fråga igen."));
    expect(swaps.suggest.mutateAsync).toHaveBeenCalledTimes(1);
    expect(onApplied).not.toHaveBeenCalled();
    // The button is the reader's again.
    expect(screen.getByRole("button", { name: "Lämna de 3 låsta lektionerna till motorn" })).toBeEnabled();
  });

  it("says a hand-over that waits for a Generera in its own sentence, and asks nothing again", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(stuck(BLOCKERS));
    fill.release.mockRejectedValueOnce(new ApiError(409, "running", "BOARD_RELEASE_GENERATE_RUNNING"));
    list();
    await user.click(await screen.findByRole("button", { name: "Lämna de 3 låsta lektionerna till motorn" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Generera pågår för läsåret")));
    expect(swaps.suggest.mutateAsync).toHaveBeenCalledTimes(1);
    expect(swaps.refresh).not.toHaveBeenCalled();
  });

  it("hands over the locked lesson of a unit and not the ones that stand beside it: a block of three with one locked is one lesson (g768 M1)", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValueOnce(stuck([{ lessonIds: ["b-1", "b-2", "b-3"], subjectName: "Moderna språk", groupName: "7 språkval", isLocked: true, lockedLessonIds: ["b-2"], releasableLessonIds: ["b-2"] }])).mockResolvedValueOnce(found());
    list();
    const button = await screen.findByRole("button", { name: "Lämna den låsta lektionen till motorn" });
    await user.click(button);
    await waitFor(() => expect(fill.release).toHaveBeenCalledTimes(1));
    expect(fill.release).toHaveBeenCalledWith("y-1", ["b-2"]);
  });

  it("is not offered for a lesson that the hand-over leaves with the school, and says so (g768 M2)", async () => {
    const placed = { lessonIds: ["p-1"], subjectName: "Matematik", groupName: "7A", isLocked: true, lockedLessonIds: ["p-1"], releasableLessonIds: [] };
    swaps.suggest.mutateAsync.mockResolvedValue(stuck([placed]));
    const only = list();
    await screen.findByText(/Lektioner som är förlagda, har ett undantag, fler klasser eller namngivna elever, eller delar postens veckor med en annan lektion, kan inte lämnas över härifrån, och en sådan lektion står i vägen/);
    expect(screen.queryByRole("button", { name: /Lämna/ })).not.toBeInTheDocument();
    only.unmount();

    // A time where another locked lesson is kept stays stuck whatever is handed over: the lessons are said, and no button hands the hand's lesson over for nothing (g768b).
    swaps.suggest.mutateAsync.mockResolvedValue(stuck([placed, BLOCKERS[1]!, { ...placed, lessonIds: ["p-2"], lockedLessonIds: ["p-2"] }]));
    list();
    await screen.findByText(/och 2 sådana lektioner står i vägen/);
    expect(screen.queryByRole("button", { name: /Lämna/ })).not.toBeInTheDocument();
  });

  it("is not offered for the lesson of a unit whose other locked lesson the hand-over keeps: the unit would stand locked still (g768b)", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(stuck([{ lessonIds: ["b-1", "b-2", "b-3"], subjectName: "Moderna språk", groupName: "7 språkval", isLocked: true, lockedLessonIds: ["b-1", "b-2"], releasableLessonIds: ["b-1"] }]));
    list();
    await screen.findByText(/och en sådan lektion står i vägen/);
    expect(screen.queryByRole("button", { name: /Lämna/ })).not.toBeInTheDocument();
  });

  it("offers nothing on an answer that says nothing of which lessons are locked (a gateway before E20)", async () => {
    swaps.suggest.mutateAsync.mockResolvedValue(stuck([{ lessonIds: ["l-b"], subjectName: "Kemi", groupName: "7B", isLocked: true }]));
    list();
    await screen.findByText(/En låst lektion står i vägen/);
    expect(screen.queryByRole("button", { name: /Lämna/ })).not.toBeInTheDocument();
  });
});

describe("a Gör plats that laid a brick offers Föreslå det som blev över again", () => {
  it("puts the offer on the toast, and the offer asks the fill's dialog for the whole school", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(found());
    swaps.apply.mutateAsync.mockResolvedValue({
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      versionId: "v-1",
      undo: [],
      laid: { lesson: { id: "new-1", dayOfWeek: 2, startTime: "10:00", endTime: "11:00", roomId: null }, noRoom: true },
    });
    list();
    await screen.findByText("1 förslag, de bästa först");
    await user.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    const [, options] = vi.mocked(toast.success).mock.calls[0]! as unknown as [string, { action?: { label: string; onClick: () => void } }];
    expect(options.action?.label).toBe("Föreslå det som blev över");
    const before = markedBricks.get();
    expect(before.leftOver).toBe(false);
    act(() => options.action!.onClick());
    // Asked for the year the brick was laid in: the toast stands for 15 seconds, and the head lets go of a question about another year than the page shows.
    expect(markedBricks.get()).toMatchObject({ asked: before.asked + 1, leftOver: true, leftOverYear: "y-1" });
  });

  it("has no such offer when the brick laid was the last one in the tray (g768 L7)", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue(found());
    swaps.apply.mutateAsync.mockResolvedValue({
      propagatedLessons: 0,
      removedCalendarLessons: 0,
      versionId: "v-1",
      undo: [],
      laid: { lesson: { id: "new-1", dayOfWeek: 2, startTime: "10:00", endTime: "11:00", roomId: null }, noRoom: false },
    });
    list(ASK, false);
    await screen.findByText("1 förslag, de bästa först");
    await user.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    const [, options] = vi.mocked(toast.success).mock.calls[0]! as unknown as [string, { action?: unknown }];
    expect(options.action).toBeUndefined();
  });

  it("a swap of lessons has no such offer: it has its Ångra", async () => {
    const user = userEvent.setup();
    swaps.suggest.mutateAsync.mockResolvedValue({ ...found(), lessonId: "l-a", proposals: [{ ...LAYS, lay: undefined }] });
    swaps.apply.mutateAsync.mockResolvedValue({ propagatedLessons: 0, removedCalendarLessons: 0, versionId: "v-1", undo: [{ lessonId: "l-b", from: slot(4, 540), to: slot(2, 600) }] });
    list({ kind: "room", lessonId: "l-a", target: { dayOfWeek: 2, startMinutes: 600 } });
    await screen.findByText("1 förslag, de bästa först");
    await user.click(screen.getByRole("button", { name: "Tillämpa" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    const [, options] = vi.mocked(toast.success).mock.calls[0]! as unknown as [string, { action?: { label: string } }];
    expect(options.action?.label).toBe("Ångra");
  });
});
