import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import type { MassEditAnswer, MassEditLesson, MassKind } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { MassEditDialog } from "./mass-edit-dialog";

/**
 * E5b: the dialog of Byt sal, Byt lärare, Parkera, Lås and Lås upp (Flytta's is mass-edit-dialog.test.tsx). Byt sal and Byt lärare ask first and write the lessons that go,
 * leaving a lesson whose new room or teacher is busy where it is; the others take nothing another lesson holds, so they are not asked about, and say by name what they change
 * and what stands as asked already. All of them write the same items, say what was done and what was locked, and give an Ångra from the toast.
 */

vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...actual, api: { post: vi.fn() } };
});
vi.mock("@/lib/queries", () => ({
  useAcademicYears: () => ({ data: [] }),
  useRooms: () => ({
    data: [
      { id: "r1", name: "Ängen" },
      { id: "r2", name: "Slöjdsalen" },
    ],
  }),
  usePeople: () => ({
    data: [
      { id: "anna", role: "TEACHER", firstName: "Anna", lastName: "Ek" },
      { id: "bo", role: "SCHOOL_ADMIN", teaches: true, firstName: "Bo", lastName: "Lind" },
      { id: "rektor", role: "SCHOOL_ADMIN", teaches: false, firstName: "Rita", lastName: "Rektor" },
      { id: "elev", role: "STUDENT", firstName: "Elsa", lastName: "Elev" },
    ],
  }),
}));

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson => ({
  id,
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: "r1",
  dayOfWeek: 2,
  startTime: "08:00:00",
  endTime: "09:00:00",
  isLocked: false,
  isParked: false,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

const answer = (over: Partial<MassEditAnswer> = {}): MassEditAnswer => ({
  dryRun: false,
  onClash: "CANCEL",
  versionId: "v1",
  going: 2,
  clashing: 0,
  parked: 0,
  told: 0,
  lessons: [
    { lessonId: "a", status: "APPLIED" },
    { lessonId: "b", status: "APPLIED" },
  ],
  undo: [],
  ...over,
});
const clash = (lessonId: string, over: Partial<MassEditLesson> = {}): MassEditLesson => ({ lessonId, status: "REFUSED", code: "MASTER_LESSON_REFUSED", message: `Krock för ${lessonId}.`, reasons: ["ROOM"], ...over });

const post = vi.mocked(api.post);
type Body = { items: Array<{ lessonId: string; patch: Record<string, unknown> }>; dryRun?: boolean; onClash?: string; versionName?: string };
const bodies = () => post.mock.calls.map((call) => call[1] as Body);

function draw(kind: MassKind, lessons: MasterLesson[], over: Partial<React.ComponentProps<typeof MassEditDialog>> = {}) {
  const onApplied = vi.fn();
  const onOpenChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MassEditDialog open onOpenChange={onOpenChange} kind={kind} markedCount={lessons.length} lessons={lessons} lessonName={(entry) => `Matte ${entry.id}`} lastDay={5} onApplied={onApplied} {...over} />
    </QueryClientProvider>,
  );
  return { onApplied, onOpenChange };
}

beforeEach(() => {
  post.mockReset();
  for (const toast of Object.values(toasts)) toast.mockReset();
});

describe("what each kind takes at most", () => {
  it.each([
    ["shift", "Flytta gäller högst 12 lektioner åt gången."],
    ["room", "Byt sal gäller högst 16 lektioner åt gången."],
    ["teacher", "Byt lärare gäller högst 14 lektioner åt gången."],
    ["park", "Parkera gäller högst 14 lektioner åt gången."],
  ] as const)("says the number %s takes, the one that holds for the kind that was chosen", async (kind, sentence) => {
    post.mockResolvedValue(answer({ dryRun: true, going: 1, lessons: [{ lessonId: "a", status: "APPLIED" }] }));
    draw(kind, [lesson("a")]);
    expect(await screen.findByText(sentence)).toBeTruthy();
  });

  it("says the units a lock takes, and that a lesson with an exemption counts two", () => {
    draw("unlock", [lesson("a", { isLocked: true })]);
    expect(screen.getByText("Lås upp gäller högst 22 enheter åt gången: en lektion med undantag med flit räknas som två när låset tas av.")).toBeTruthy();
  });
});

describe("Byt sal", () => {
  it("opens on no room chosen: the school's rooms by name and Ingen sal to pick from, nothing to ask yet, and the dialog says what to do", () => {
    draw("room", [lesson("a"), lesson("b")]);
    expect(screen.getByRole("heading", { name: "Byt sal för 2 lektioner" })).toBeTruthy();
    const options = within(screen.getByLabelText("Sal")).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Välj sal …", "Ingen sal", "Ängen", "Slöjdsalen"]);
    expect((screen.getByRole("button", { name: "Pröva" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Välj en sal och pröva den.")).toBeTruthy();
  });

  it("asks the lessons that are not in the room already, as a question, and says how many have it", async () => {
    const user = userEvent.setup();
    post.mockResolvedValue(answer({ dryRun: true, going: 1, lessons: [{ lessonId: "a", status: "APPLIED" }] }));
    draw("room", [lesson("a", { roomId: "r1" }), lesson("b", { roomId: "r2" })]);
    await user.selectOptions(screen.getByLabelText("Sal"), "r2");
    expect(screen.getByText("1 lektion har redan den salen.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText("1 går, inga krockar")).toBeTruthy();
    expect(bodies()).toEqual([{ dryRun: true, items: [{ lessonId: "a", patch: { roomId: "r2", expected: { roomId: "r1" } } }] }]);
  });

  it("takes the room off with Ingen sal", async () => {
    const user = userEvent.setup();
    post.mockResolvedValue(answer({ dryRun: true, going: 1, lessons: [{ lessonId: "a", status: "APPLIED" }] }));
    draw("room", [lesson("a", { roomId: "r1" })]);
    await user.selectOptions(screen.getByLabelText("Sal"), "none");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText("1 går, inga krockar");
    expect(bodies()[0]!.items).toEqual([{ lessonId: "a", patch: { roomId: null, expected: { roomId: "r1" } } }]);
  });

  it("leaves what clashes where it is (KEEP) and holds the write to the question: a lesson whose new room is busy stays, nobody is set aside for it, and the lessons the question refused are named", async () => {
    const user = userEvent.setup();
    const { onApplied } = draw("room", [lesson("a"), lesson("b")]);
    await user.selectOptions(screen.getByLabelText("Sal"), "r2");
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 1, clashing: 1, lessons: [clash("a"), { lessonId: "b", status: "APPLIED" }] }));
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText("1 går, 1 krock")).toBeTruthy();
    expect(screen.getByText("Den som krockar ändras inte och står kvar.")).toBeTruthy();
    expect(screen.getByText("Matte a")).toBeTruthy();
    // Byt sal has one choice besides Avbryt: the one that leaves them. Setting a lesson aside for a room is not offered.
    expect(screen.queryByRole("button", { name: /ställ undan/ })).toBeNull();
    post.mockResolvedValueOnce(answer({ going: 1, lessons: [{ lessonId: "b", status: "APPLIED" }], undo: [{ lessonId: "b", patch: { roomId: "r1", expected: { roomId: "r2" } } }], noLongerClashing: [] }));
    await user.click(screen.getByRole("button", { name: "Byt sal för den som går" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    // All the items are sent, as the question had them, told to keep what clashes and to hold the write to the lessons that did: the gateway leaves a lesson that clashes where it is.
    expect(bodies()[1]).toEqual({
      items: bodies()[0]!.items,
      onClash: "KEEP",
      expectedClashing: ["a"],
    });
    expect(toasts.success.mock.calls[0]![0]).toBe("Bytte sal för 1 lektion");
  });

  it("says that nothing can get the room when nothing goes, and has nothing to write", async () => {
    const user = userEvent.setup();
    draw("room", [lesson("a"), lesson("b")]);
    await user.selectOptions(screen.getByLabelText("Sal"), "r2");
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 0, clashing: 2, lessons: [clash("a"), clash("b")] }));
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText("Ingen av lektionerna kan få den salen.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Byt sal för/ })).toBeNull();
  });

  it("says in the toast how many already had the room, with an Ångra that sends the answer's undo as it is", async () => {
    const user = userEvent.setup();
    draw("room", [lesson("a", { roomId: "r1" }), lesson("b", { roomId: "r2" })]);
    await user.selectOptions(screen.getByLabelText("Sal"), "r2");
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 1, lessons: [{ lessonId: "a", status: "APPLIED" }] }));
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    const undo = [{ lessonId: "a", patch: { roomId: "r1", expected: { roomId: "r2" } } }];
    post.mockResolvedValueOnce(answer({ going: 1, lessons: [{ lessonId: "a", status: "APPLIED" }], undo }));
    await user.click(await screen.findByRole("button", { name: "Byt sal för 1" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const [title, options] = toasts.success.mock.calls[0]! as [string, { description: string; action: { onClick: () => void } }];
    expect(title).toBe("Bytte sal för 1 lektion");
    expect(options.description).toBe("1 lektion har redan den salen.");
    post.mockResolvedValueOnce(answer({ undo: [] }));
    options.action.onClick();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(2));
    expect(bodies()[2]).toEqual({ items: undo, versionName: "Före ångra" });
  });
});

describe("Byt lärare", () => {
  it("offers whoever teaches, by name: a teacher and an administrator who teaches, not an administrator who does not, nor a pupil", () => {
    draw("teacher", [lesson("a")]);
    expect(screen.getByRole("heading", { name: "Byt lärare för 1 lektion" })).toBeTruthy();
    const options = within(screen.getByLabelText("Lärare")).getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Välj lärare …", "Anna Ek", "Bo Lind"]);
    expect(screen.getByText("Välj en lärare och pröva den.")).toBeTruthy();
  });

  it("asks the lessons that do not have the teacher, leaves the co-teacher out of the patch, and writes the ones that go", async () => {
    const user = userEvent.setup();
    const { onApplied } = draw("teacher", [lesson("a", { coTeacherId: "bo" }), lesson("b", { teacherId: "bo" })]);
    await user.selectOptions(screen.getByLabelText("Lärare"), "bo");
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 0, clashing: 1, lessons: [clash("a", { reasons: ["TEACHER"] })] }));
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText("Ingen av lektionerna kan få den läraren.")).toBeTruthy();
    expect(bodies()[0]).toEqual({ dryRun: true, items: [{ lessonId: "a", patch: { teacherId: "bo", expected: { teacherId: "anna" } } }] });
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("writes and says what was done, in the reader's words", async () => {
    const user = userEvent.setup();
    draw("teacher", [lesson("a"), lesson("b")]);
    await user.selectOptions(screen.getByLabelText("Lärare"), "bo");
    post.mockResolvedValueOnce(answer({ dryRun: true }));
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    post.mockResolvedValueOnce(answer({ told: 4 }));
    await user.click(await screen.findByRole("button", { name: "Byt lärare för 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(toasts.success.mock.calls[0]![0]).toBe("Bytte lärare för 2 lektioner");
    expect((toasts.success.mock.calls[0]![1] as { description: string }).description).toBe("4 elever och vårdnadshavare fick besked.");
  });
});

describe("Parkera is asked as the dialog opens, Lås and Lås upp are said by name and written at once", () => {
  const parkAnswer = (lessons: MassEditLesson[], over: Partial<MassEditAnswer> = {}) => answer({ dryRun: true, going: lessons.length, lessons, ...over });

  it("Parkera asks the gateway the moment it opens, says the answer, and lists the lessons it sets aside by name; the ones that stand on the tray already are said and not sent", async () => {
    post.mockResolvedValueOnce(parkAnswer([{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }]));
    draw("park", [lesson("a"), lesson("b"), lesson("c", { isParked: true })]);
    expect(screen.getByRole("heading", { name: "Parkera 3 lektioner" })).toBeTruthy();
    expect(await screen.findByText("2 går, inga krockar")).toBeTruthy();
    expect(bodies()).toEqual([
      {
        dryRun: true,
        items: [
          { lessonId: "a", patch: { isParked: true, expected: { isParked: false } } },
          { lessonId: "b", patch: { isParked: true, expected: { isParked: false } } },
        ],
      },
    ]);
    expect(screen.getByText("1 lektion står redan på parkeringen.")).toBeTruthy();
    // There is nothing to press before it is asked: no Pröva, and the only way on writes.
    expect(screen.queryByRole("button", { name: "Pröva" })).toBeNull();
    expect(screen.getByRole("button", { name: "Parkera 2" })).toBeTruthy();
  });

  it("Parkera says before it writes that the lessons of a block leave it, by the block's name and with the number, and not in the engine's words", async () => {
    const split = (lessonId: string) => ({ lessonId, status: "APPLIED" as const, warnings: [{ code: "BLOCK_SPLIT", params: { block: "Språkval" } }] });
    post.mockResolvedValueOnce(parkAnswer([split("a"), split("b"), { lessonId: "c", status: "APPLIED" }]));
    draw("park", [lesson("a"), lesson("b"), lesson("c")]);
    expect(await screen.findByText("2 av lektionerna är med i blocken Språkval: de ställs undan en och en och blocken står kvar utan dem. Ångra lägger tillbaka dem där de stod, med deras lås.")).toBeTruthy();
    // The engine's sentence for a split block is about a move, and is not said twice: the answer's own is the block's.
    expect(screen.queryByText(/lektionen har lämnat resten av blocket/)).toBeNull();
  });

  it("Parkera writes the same items it asked about, told to cancel, then says what was done with an Ångra that sends the undo as it is", async () => {
    const user = userEvent.setup();
    const { onApplied, onOpenChange } = draw("park", [lesson("a"), lesson("b")]);
    post.mockResolvedValueOnce(parkAnswer([{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }]));
    await screen.findByText("2 går, inga krockar");
    const undo = [
      { lessonId: "b", patch: { dayOfWeek: 2, startTime: "08:00", endTime: "09:00", roomId: "r1", isLocked: false, isParked: false, expected: { isParked: true, isLocked: false } } },
      { lessonId: "a", patch: { dayOfWeek: 2, startTime: "08:00", endTime: "09:00", roomId: "r1", isLocked: false, isParked: false, expected: { isParked: true, isLocked: false } } },
    ];
    post.mockResolvedValueOnce(answer({ undo }));
    await user.click(screen.getByRole("button", { name: "Parkera 2" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    expect(bodies()[1]).toEqual({ items: bodies()[0]!.items, onClash: "CANCEL" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toasts.success.mock.calls[0]![0]).toBe("Ställde undan 2 lektioner");
    post.mockResolvedValueOnce(answer({ undo: [] }));
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(2));
    // The undo is sent as the gateway made it: where each lesson stood, its room and its lock.
    expect(bodies()[2]).toEqual({ items: undo, versionName: "Före ångra" });
  });

  it("Parkera asks nothing when every marked lesson is on the tray already, and says so", async () => {
    draw("park", [lesson("a", { isParked: true })]);
    expect(screen.getByText("Alla markerade lektioner står redan på parkeringen.")).toBeTruthy();
    // A question is sent a moment after the effect that asks it (the mutation runs in a microtask), so the test lets it go before it says that none was.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Parkera \d/ })).toBeNull();
  });

  it("Lås names the lessons it locks and the lessons that are locked already, and says in the toast how many were", async () => {
    const user = userEvent.setup();
    draw("lock", [lesson("a"), lesson("b"), lesson("c", { isLocked: true })]);
    expect(screen.getByRole("heading", { name: "Lås 3 lektioner" })).toBeTruthy();
    expect(screen.getByText("Låses:")).toBeTruthy();
    expect(screen.getByText("Matte a")).toBeTruthy();
    expect(screen.queryByText("Matte c")).toBeNull();
    expect(screen.getByText("1 lektion är redan låst.")).toBeTruthy();
    post.mockResolvedValueOnce(answer());
    await user.click(screen.getByRole("button", { name: "Lås 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    // Only the lessons whose lock changes are sent, so that the undo takes off these locks and no other: the lock of lesson c, set by somebody else, is not this request's.
    expect(bodies()[0]).toEqual({
      onClash: "CANCEL",
      items: [
        { lessonId: "a", patch: { isLocked: true, propagate: false, expected: { isLocked: false } } },
        { lessonId: "b", patch: { isLocked: true, propagate: false, expected: { isLocked: false } } },
      ],
    });
    const [title, options] = toasts.success.mock.calls[0]! as [string, { description: string }];
    expect(title).toBe("Låste 2 lektioner");
    expect(options.description).toBe("1 lektion är redan låst.");
  });

  it("Lås and Lås upp say how many lessons the card's whole block makes of the marked ones, and Lås upp which of them have an exemption on purpose that goes with the lock", async () => {
    const lessons = [lesson("a", { isLocked: true, exemptFrom: ["FRAME"] }), lesson("b", { isLocked: true }), lesson("c", { isLocked: true, exemptFrom: ["LUNCH"] })];
    draw("unlock", lessons, { markedCount: 1 });
    expect(screen.getByText("Den markerade lektionen blir 3 lektioner: ett lås gäller hela blocket, med de lektioner som står på blockets andra tider.")).toBeTruthy();
    expect(screen.getByText("2 lektioner har ett undantag med flit som tas bort med låset. Ångra lägger tillbaka dem.")).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
  });

  it("Lås says nothing of an exemption for lessons that are locked and have one: putting a lock on takes none away (only the unlock does)", () => {
    draw("lock", [lesson("a", { isLocked: true, exemptFrom: ["FRAME"] }), lesson("b")]);
    expect(screen.queryByText(/undantag med flit som tas bort med låset/)).toBeNull();
  });

  it("Lås says nothing of a block when the marked lessons are all there is, and nothing of an exemption", () => {
    draw("lock", [lesson("a"), lesson("b")]);
    expect(screen.queryByText(/blir \d+ lektioner/)).toBeNull();
    expect(screen.queryByText(/undantag med flit som tas bort med låset/)).toBeNull();
  });

  it("Lås upp takes the lock off the locked lessons only, and says what an unlock ended (an exemption on purpose goes with the lock)", async () => {
    const user = userEvent.setup();
    draw("unlock", [lesson("a", { isLocked: true }), lesson("b")]);
    expect(screen.getByRole("heading", { name: "Lås upp 2 lektioner" })).toBeTruthy();
    expect(screen.getByText("1 lektion är inte låst.")).toBeTruthy();
    post.mockResolvedValueOnce(answer({ going: 1, lessons: [{ lessonId: "a", status: "APPLIED", warnings: [{ code: "EXEMPTION_ENDED", params: { rules: "FRAME" } }] }] }));
    await user.click(screen.getByRole("button", { name: "Lås upp 1" }));
    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    expect(bodies()[0]!.items).toEqual([{ lessonId: "a", patch: { isLocked: false, propagate: false, expected: { isLocked: true } } }]);
    expect(toasts.warning.mock.calls[0]![0]).toBe("Låste upp 1 lektion");
    expect((toasts.warning.mock.calls[0]![1] as { description: string }).description).toContain("En lektion har en varning:");
  });

  it("says the gateway's sentence when it refuses the write (there is no question that could have), and the dialog stays for another try", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = draw("lock", [lesson("a")]);
    post.mockRejectedValueOnce(new ApiError(409, "0 av 1 lektioner går och 1 krockar, så ingenting ändrades. Först i listan: Lektionen har ändrats av någon annan.", "MASS_EDIT_HAS_CLASHES", { going: 0, clashing: 1 }));
    await user.click(screen.getByRole("button", { name: "Lås 1" }));
    expect(await screen.findByText(/Lektionen har ändrats av någon annan/)).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Lås 1" }) as HTMLButtonElement).disabled).toBe(false);
    expect(toasts.success).not.toHaveBeenCalled();
  });
});

describe("what a write locked", () => {
  const moved = (): MassEditAnswer =>
    answer({
      lessons: [
        { lessonId: "a", status: "APPLIED", lockedByMove: true },
        { lessonId: "b", status: "APPLIED" },
      ],
    });

  it("Flytta says how many lessons it locked by moving them, and offers Lås upp for those and for no other, expecting the lock it put on", async () => {
    const user = userEvent.setup();
    draw("shift", [lesson("a"), lesson("b", { isLocked: true })]);
    await user.type(screen.getByLabelText("Dagar"), "1");
    post.mockResolvedValueOnce(answer({ dryRun: true }));
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    post.mockResolvedValueOnce(moved());
    await user.click(await screen.findByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const [, options] = toasts.success.mock.calls[0]! as [string, { description: string; cancel: { label: string; onClick: () => void } }];
    expect(options.description).toBe("1 lektion låstes när den flyttades: nästa Generera lägger inte om den.");
    expect(options.cancel.label).toBe("Lås upp");
    post.mockResolvedValueOnce(answer({ going: 1 }));
    options.cancel.onClick();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(2));
    expect(bodies()[2]).toEqual({ items: [{ lessonId: "a", patch: { isLocked: false, propagate: false, expected: { isLocked: true } } }], versionName: "Före upplåsning" });
    expect(toasts.success.mock.calls[1]![0]).toBe("Upplåst: Generera kan lägga om lektionen.");
  });

  it("offers no Lås upp, and says nothing of a lock, when the write locked nothing (Parkera moves nothing: the lock a lesson had is its own)", async () => {
    const user = userEvent.setup();
    post.mockResolvedValueOnce(answer({ dryRun: true }));
    draw("park", [lesson("a"), lesson("b")]);
    await screen.findByText("2 går, inga krockar");
    post.mockResolvedValueOnce(answer());
    await user.click(screen.getByRole("button", { name: "Parkera 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    const options = toasts.success.mock.calls[0]![1] as { description?: string; cancel?: unknown };
    expect(options.cancel).toBeUndefined();
    expect(options.description ?? "").not.toContain("låstes");
  });

  it("says the gateway's sentence when the Lås upp is refused, because a colleague has unlocked a lesson meanwhile", async () => {
    const user = userEvent.setup();
    draw("shift", [lesson("a")]);
    await user.type(screen.getByLabelText("Dagar"), "1");
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 1, lessons: [{ lessonId: "a", status: "APPLIED" }] }));
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    post.mockResolvedValueOnce(answer({ going: 1, lessons: [{ lessonId: "a", status: "APPLIED", lockedByMove: true }] }));
    await user.click(await screen.findByRole("button", { name: "Flytta 1" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    post.mockRejectedValueOnce(new ApiError(409, "0 av 1 lektioner går och 1 krockar, så ingenting ändrades. Först i listan: Lektionen har ändrats av någon annan.", "MASS_EDIT_HAS_CLASHES"));
    (toasts.success.mock.calls[0]![1] as { cancel: { onClick: () => void } }).cancel.onClick();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining("Lektionen har ändrats av någon annan")));
  });
});
