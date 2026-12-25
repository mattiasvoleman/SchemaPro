import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { MASS_EDIT_RING_SENTENCE, type MassEditAnswer, type MassEditLesson } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { MassEditDialog } from "./mass-edit-dialog";

/**
 * Flytta (E5b): the dialog of the shift. A question first ("20 går, 2 krockar"), the choice the gateway gives (change the ones that go and set the clashing aside, or
 * cancel), the write as the very same items, and Ångra from the toast.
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

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson => ({
  id,
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: null,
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
  dryRun: true,
  onClash: "CANCEL",
  versionId: null,
  going: 2,
  clashing: 0,
  parked: 0,
  told: 0,
  lessons: [],
  undo: [],
  ...over,
});
const clash = (lessonId: string, over: Partial<MassEditLesson> = {}): MassEditLesson => ({ lessonId, status: "REFUSED", code: "MASTER_LESSON_REFUSED", message: `Krock för ${lessonId}.`, reasons: ["TEACHER"], ...over });

const LESSONS = [lesson("a"), lesson("b", { dayOfWeek: 3 })];

function draw(over: Partial<React.ComponentProps<typeof MassEditDialog>> = {}) {
  const onApplied = vi.fn();
  const onOpenChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MassEditDialog open onOpenChange={onOpenChange} kind="shift" markedCount={LESSONS.length} lessons={LESSONS} lessonName={(entry) => `Matte ${entry.id}`} lastDay={5} onApplied={onApplied} {...over} />
    </QueryClientProvider>,
  );
  return { onApplied, onOpenChange, ...view };
}

const post = vi.mocked(api.post);
const bodies = () => post.mock.calls.map((call) => call[1] as { items: Array<{ lessonId: string; patch: Record<string, unknown> }>; dryRun?: boolean; onClash?: string; versionName?: string; expectedClashing?: string[] });
const shiftBy = async (user: ReturnType<typeof userEvent.setup>, days: string, minutes = "0") => {
  const dayField = screen.getByLabelText("Dagar");
  await user.clear(dayField);
  await user.type(dayField, days);
  const minuteField = screen.getByLabelText("Minuter");
  await user.clear(minuteField);
  await user.type(minuteField, minutes);
};

beforeEach(() => {
  post.mockReset();
  for (const toast of Object.values(toasts)) toast.mockReset();
});

describe("Flytta: asking before writing", () => {
  it("opens on no shift: nothing can be asked yet, and the dialog says what to do", () => {
    draw();
    expect(screen.getByRole("heading", { name: "Flytta 2 lektioner" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Pröva" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Välj en förskjutning/)).toBeTruthy();
  });

  it("asks the same items as a question (dryRun) and says how many go and how many clash, in the page's words", async () => {
    const user = userEvent.setup();
    post.mockResolvedValue(answer({ going: 1, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, clash("b")] }));
    draw();
    await shiftBy(user, "1", "30");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText("1 går, 1 krock")).toBeTruthy();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toBe("/api/v1/master-lessons/bulk");
    expect(bodies()[0]).toEqual({
      dryRun: true,
      items: [
        { lessonId: "a", patch: { dayOfWeek: 3, startTime: "08:30", endTime: "09:30", expected: { dayOfWeek: 2, startTime: "08:00", endTime: "09:00" } } },
        { lessonId: "b", patch: { dayOfWeek: 4, startTime: "08:30", endTime: "09:30", expected: { dayOfWeek: 3, startTime: "08:00", endTime: "09:00" } } },
      ],
    });
  });

  it("says a refused row from the catalogue where the row has the code and params, and as the gateway wrote it where it has not", async () => {
    const user = userEvent.setup();
    post.mockResolvedValue(
      answer({
        going: 0,
        clashing: 3,
        lessons: [
          clash("a", { message: "Gatewayens svenska.", params: { reason: "FRAME" } }),
          clash("b", { code: "LESSON_CHANGED", message: "Gatewayens svenska om b." }),
          clash("c", { code: "A_CODE_WITHOUT_A_SENTENCE", message: "Gatewayens mening om c." }),
        ],
      }),
    );
    draw({ lessons: ["a", "b", "c"].map((id) => lesson(id)) });
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText(/Tiden ligger utanför ramtiden för klassens stadium/)).toBeTruthy();
    expect(screen.getByText(/Lektionen har ändrats av någon annan sedan sidan läste den/)).toBeTruthy();
    expect(screen.getByText(/Gatewayens mening om c\./)).toBeTruthy();
    expect(screen.queryByText(/Gatewayens svenska/)).toBeNull();
  });

  it("names the lessons that cannot go, five at most and the rest counted, each with the judge's sentence", async () => {
    const user = userEvent.setup();
    const many = ["c1", "c2", "c3", "c4", "c5", "c6", "c7"].map((id) => clash(id));
    post.mockResolvedValue(answer({ going: 0, clashing: 7, lessons: many }));
    draw({ lessons: many.map((entry) => lesson(entry.lessonId)) });
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText("0 går, 7 krockar")).toBeTruthy();
    expect(screen.getByText("Ingen av lektionerna går att flytta så här.")).toBeTruthy();
    expect(screen.getByText("Matte c1")).toBeTruthy();
    expect(screen.getByText(/Krock för c5\./)).toBeTruthy();
    expect(screen.queryByText("Matte c6")).toBeNull();
    expect(screen.getByText("… och 2 till")).toBeTruthy();
    // Nothing goes, so there is nothing to write: the only way on is to change the shift and ask again.
    expect(screen.queryByRole("button", { name: /Flytta de/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Pröva" })).toBeTruthy();
  });

  it("says a ring once, in the dialog's own words, and takes the gateway's sentence off each lesson", async () => {
    const user = userEvent.setup();
    const ring = ["a", "b"].map((id) => clash(id, { ring: true, message: `Krock för ${id}. ${MASS_EDIT_RING_SENTENCE}` }));
    post.mockResolvedValue(answer({ going: 0, clashing: 2, lessons: ring }));
    draw();
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText("0 går, 2 krockar");
    expect(screen.getAllByText(/Krock för [ab]\.$/)).toHaveLength(2);
    expect(screen.queryByText(/Lektionerna väntar på varandra: var och en/)).toBeNull();
    expect(screen.getAllByText(/Lektionerna som väntar på varandra tar var och en något/)).toHaveLength(1);
  });

  it.each([
    ["all of them can be parked", [clash("b")], "Den som krockar ställs undan på parkeringen. Ingenting annat ändras.", true],
    ["some of them can", [clash("b"), clash("c", { code: "LESSON_CHANGED" })], "1 av dem ställs undan på parkeringen. Den andra står kvar som den är.", true],
    ["none of them can (a ring, a card, a lesson somebody changed)", [clash("b", { ring: true })], null, false],
  ])("tells what happens to the clashing lessons when %s: they stay (the first choice), and are set aside only when they can be (the second)", async (_name, refused, sentence, canPark) => {
    const user = userEvent.setup();
    post.mockResolvedValue(answer({ going: 1, clashing: refused.length, lessons: [{ lessonId: "a", status: "APPLIED" }, ...refused] }));
    draw({ lessons: [lesson("a"), lesson("b"), lesson("c")] });
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    // The first choice is always there and says what it does to them: nothing.
    expect(await screen.findByText(refused.length === 1 ? "Den som krockar ändras inte och står kvar." : "De 2 som krockar ändras inte och står kvar.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Flytta den som går" })).toBeTruthy();
    // The second says what it does, and is there for the lessons it can set aside and for no other.
    if (sentence !== null) expect(screen.getByText(sentence)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Flytta den som går och ställ undan resten" }) !== null).toBe(canPark);
  });

  it("does not make a number that is too big smaller: 99 days is not asked as 6, it takes the lesson out of the week (g553)", async () => {
    const user = userEvent.setup();
    draw({ lessons: [lesson("mon", { dayOfWeek: 1 })], lastDay: 7 });
    await shiftBy(user, "99");
    expect(screen.getByText(/1 lektion skulle hamna utanför veckan eller dygnet/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Pröva" }) as HTMLButtonElement).disabled).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it("does not ask when the shift takes a lesson out of the week, and says which: a Friday lesson shifted a day", async () => {
    const user = userEvent.setup();
    draw({ lessons: [lesson("a"), lesson("fri", { dayOfWeek: 5 })] });
    await shiftBy(user, "1");
    expect(screen.getByText(/1 lektion skulle hamna utanför veckan eller dygnet/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Pröva" }) as HTMLButtonElement).disabled).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it("shows the answer of the question that was asked last, and not a late answer to an older one (the dialog was shut and opened again while the first was on its way) (g553)", async () => {
    const user = userEvent.setup();
    const resolvers: Array<(value: MassEditAnswer) => void> = [];
    post.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve as never)));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (open: boolean) => (
      <QueryClientProvider client={client}>
        <MassEditDialog open={open} onOpenChange={vi.fn()} kind="shift" markedCount={LESSONS.length} lessons={LESSONS} lessonName={(entry) => `Matte ${entry.id}`} lastDay={5} onApplied={vi.fn()} />
      </QueryClientProvider>
    );
    const view = render(ui(true));
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    view.rerender(ui(false));
    view.rerender(ui(true));
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(resolvers).toHaveLength(2);
    resolvers[1]!(answer({ going: 2, clashing: 0 }));
    await screen.findByText("2 går, inga krockar");
    resolvers[0]!(answer({ going: 0, clashing: 2, lessons: [clash("a"), clash("b")] }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getByText("2 går, inga krockar")).toBeTruthy();
    expect(screen.queryByText(/0 går/)).toBeNull();
  });

  it("drops the answer when a field changes: what was asked is not what would be sent", async () => {
    const user = userEvent.setup();
    post.mockResolvedValue(answer({ going: 2, clashing: 0, lessons: [{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }] }));
    draw();
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByRole("button", { name: "Flytta 2" })).toBeTruthy();
    await user.clear(screen.getByLabelText("Dagar"));
    await user.type(screen.getByLabelText("Dagar"), "2");
    expect(screen.queryByRole("button", { name: "Flytta 2" })).toBeNull();
    expect(screen.queryByText("2 går, inga krockar")).toBeNull();
    expect(screen.getByRole("button", { name: "Pröva" })).toBeTruthy();
  });

  it("says why when the question fails, in the gateway's sentence, and nothing was written", async () => {
    const user = userEvent.setup();
    post.mockRejectedValue(new ApiError(409, "Grundschemat skrivs om just nu. Försök igen om en stund.", "SCHEDULE_BUSY"));
    draw();
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText(/Grundschemat skrivs om just nu/)).toBeTruthy();
    expect(bodies().every((body) => body.dryRun === true)).toBe(true);
  });

  it("says what holds the year in the web's sentence when the gateway sends it (`by`), and nothing was written (g568b L-6)", async () => {
    const user = userEvent.setup();
    post.mockRejectedValue(new ApiError(409, "Grundschemat skrivs om just nu. Försök igen om en stund.", "SCHEDULE_BUSY", { by: "LESSON" }));
    draw();
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText(/En annan ändring håller just den här lektionen eller lunchfönstret samma dag och måste bli klar först/)).toBeTruthy();
    expect(bodies().every((body) => body.dryRun === true)).toBe(true);
  });
});

describe("Flytta: writing, and Ångra", () => {
  const goingAll = () => answer({ going: 2, clashing: 0, lessons: [{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }] });
  const written = (over: Partial<MassEditAnswer> = {}): MassEditAnswer => ({
    ...goingAll(),
    dryRun: false,
    versionId: "v1",
    undo: [{ lessonId: "b", patch: { dayOfWeek: 3, expected: { dayOfWeek: 4 } } }, { lessonId: "a", patch: { dayOfWeek: 2, expected: { dayOfWeek: 3 } } }],
    ...over,
  });
  const asked = async (user: ReturnType<typeof userEvent.setup>, question: MassEditAnswer) => {
    post.mockResolvedValueOnce(question);
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText(/går, /);
  };

  it("greys out the X while a write is on its way, as the other dialogs do, and leaves it alone while a question is (g553)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockImplementationOnce(() => new Promise(() => undefined));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    expect((within(screen.getByRole("dialog")).getByRole("button", { name: "Stäng" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("is shut by Esc while the question is on its way, as Avbryt shuts it: nothing is written by a question (g553)", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = draw();
    post.mockImplementationOnce(() => new Promise(() => undefined));
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect((within(screen.getByRole("dialog")).getByRole("button", { name: "Stäng" }) as HTMLButtonElement).disabled).toBe(false);
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("sends the very items it asked about, told to cancel when nothing clashes, closes, lets the page's undo list go, and says what was done with an Ångra for 15 s", async () => {
    const user = userEvent.setup();
    const { onApplied, onOpenChange } = draw();
    await asked(user, goingAll());
    post.mockResolvedValueOnce(written({ told: 12 }));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
    const [question, write] = bodies();
    expect(write).toEqual({ items: question!.items, onClash: "CANCEL" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    const [title, options] = toasts.success.mock.calls[0]! as [string, { description?: string; duration: number; action: { label: string } }];
    expect(title).toBe("Flyttade 2 lektioner");
    expect(options.description).toBe("12 elever och vårdnadshavare fick besked.");
    expect(options.duration).toBe(15_000);
    expect(options.action.label).toBe("Ångra");
  });

  it("says before the write what the question knows beyond the marked lessons: the lessons a card's move locks that are not marked, the other half of a term split that follows, and what a lesson is warned of (g553)", async () => {
    const user = userEvent.setup();
    draw();
    const card = { status: "APPLIED" as const, card: true as const, lockedByMove: true as const };
    await asked(
      user,
      answer({
        going: 2,
        clashing: 0,
        lessons: [
          { lessonId: "a", ...card, lockedLessonIds: ["a", "b", "x1", "x2", "x3", "x4"], followedLessonIds: ["f1", "f2"], warnings: [{ code: "BLOCK_SPLIT", params: { block: "Språkval" } }] },
          { lessonId: "b", ...card },
        ],
      }),
    );
    expect(screen.getByText("Flytten låser också 4 lektioner som inte är markerade: blockets andra kort.")).toBeTruthy();
    expect(screen.getByText("2 lektioner som inte är markerade följer med: blockets andra halva på samma tider.")).toBeTruthy();
    expect(screen.getByText(/En lektion får en varning när den flyttas:/)).toBeTruthy();
  });

  it("says nothing of reach when the write reaches the marked lessons only", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, answer({ going: 2, clashing: 0, lessons: [{ lessonId: "a", status: "APPLIED", lockedByMove: true }, { lessonId: "b", status: "APPLIED", lockedByMove: true }] }));
    expect(screen.queryByText(/som inte är markerade/)).toBeNull();
    expect(screen.queryByText(/får en varning/)).toBeNull();
  });

  it("has three choices when some clash: leave them (KEEP), set them aside (PARK) or cancel, and the write is held to the question: it names the lessons the question said clash", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, answer({ going: 1, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, clash("b")] }));
    expect(screen.getByRole("button", { name: "Avbryt" })).toBeTruthy();
    post.mockResolvedValueOnce(written({ going: 1, clashing: 1, parked: 0, noLongerClashing: [] }));
    await user.click(screen.getByRole("button", { name: "Flytta den som går" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(bodies()[1]).toMatchObject({ onClash: "KEEP", expectedClashing: ["b"] });
    expect(bodies()[1]).not.toHaveProperty("expectedParked");
    expect(toasts.success.mock.calls[0]![0]).toBe("Flyttade 1 lektion");
    expect((toasts.success.mock.calls[0]![1] as { description?: string }).description).toBeUndefined();
  });

  it("sets the clashing lessons aside when that is chosen: PARK, held to the same answer, and the toast says how many were set aside", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, answer({ going: 1, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, clash("b")] }));
    post.mockResolvedValueOnce(written({ going: 1, clashing: 1, parked: 1, noLongerClashing: [] }));
    await user.click(screen.getByRole("button", { name: "Flytta den som går och ställ undan resten" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(bodies()[1]).toMatchObject({ onClash: "PARK", expectedClashing: ["b"], expectedParked: ["b"] });
    expect((toasts.success.mock.calls[0]![1] as { description: string }).description).toBe("1 lektion ställdes undan på parkeringen.");
  });

  it("names every lesson the question refused, whatever for (a ring, a lesson somebody changed), so that none of them is a surprise at the write", async () => {
    const user = userEvent.setup();
    draw({ lessons: [lesson("a"), lesson("b"), lesson("c"), lesson("d")] });
    await asked(user, answer({ going: 1, clashing: 3, lessons: [{ lessonId: "a", status: "APPLIED" }, clash("b"), clash("c", { ring: true }), clash("d", { code: "LESSON_CHANGED" })] }));
    post.mockResolvedValueOnce(written({ going: 1, clashing: 3, noLongerClashing: [] }));
    await user.click(screen.getByRole("button", { name: "Flytta den som går" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(bodies()[1]!.expectedClashing).toEqual(["b", "c", "d"]);
  });

  it("cancels, with no word of the clashes, when none clashed in the question: a lesson that begins to clash since is a 409 and not left or set aside", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockResolvedValueOnce(written());
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(bodies()[1]).toEqual({ items: bodies()[0]!.items, onClash: "CANCEL" });
  });

  it("says so when the write is more than the question said: a lesson that clashed then goes now, the gateway writes it and says which, and the toast does not pass it for the answer (g553)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, answer({ going: 2, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }, clash("c")] }));
    post.mockResolvedValueOnce(written({ going: 3, clashing: 0, parked: 0, noLongerClashing: ["c"] }));
    await user.click(screen.getByRole("button", { name: "Flytta de 2 som går" }));
    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    expect(toasts.success).not.toHaveBeenCalled();
    const description = (toasts.warning.mock.calls[0]![1] as { description: string }).description;
    expect(description).toContain("En lektion som krockade när du prövade gick nu: frågan sa att 2 går, det blev 3. Ångra ställer tillbaka allt.");
  });

  it("asks again, with the new numbers and the lesson by name, when a lesson the question said goes clashes now: nothing was written (MASS_EDIT_ANSWER_CHANGED)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, answer({ going: 2, clashing: 0, lessons: [{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }] }));
    post.mockRejectedValueOnce(new ApiError(409, "Sedan du prövade har schemat ändrats.", "MASS_EDIT_ANSWER_CHANGED", { going: 1, clashing: 1, newClashing: 1, lessonIds: "b", names: "Matematik 7A" }));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    expect(await screen.findByText("Sedan du prövade har schemat ändrats: 1 går nu och 1 krockar. Svaret gäller inte längre för: Matematik 7A. Ingenting ändrades. Pröva igen.")).toBeTruthy();
    expect(toasts.success).not.toHaveBeenCalled();
    // The answer is the old one's no more: the dialog asks again.
    expect(screen.queryByRole("button", { name: "Flytta 2" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pröva" })).toBeTruthy();
  });

  it("says nothing of it when the write is what the question said", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, answer({ going: 1, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, clash("b")] }));
    post.mockResolvedValueOnce(written({ going: 1, clashing: 1, parked: 1, noLongerClashing: [] }));
    await user.click(screen.getByRole("button", { name: "Flytta den som går och ställ undan resten" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect((toasts.success.mock.calls[0]![1] as { description: string }).description).toBe("1 lektion ställdes undan på parkeringen.");
  });

  it("warns, with the first sentences of what the lessons were told, when the write comes with warnings", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockResolvedValueOnce(written({ lessons: [{ lessonId: "a", status: "APPLIED", warnings: [{ code: "BLOCK_SPLIT", params: { block: "Språkval" } }] }, { lessonId: "b", status: "APPLIED" }] }));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    expect(toasts.success).not.toHaveBeenCalled();
    expect((toasts.warning.mock.calls[0]![1] as { description: string }).description).toContain("En lektion har en varning:");
  });

  it("is no success when the write changed nothing (a 200 with no version): nothing is said as done, there is no Ångra of nothing, the dialog stays and asks to be tried again (g553)", async () => {
    const user = userEvent.setup();
    const { onApplied, onOpenChange } = draw();
    await asked(user, answer({ going: 1, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, clash("b", { code: "LESSON_IS_PLACED" })] }));
    post.mockResolvedValueOnce(written({ going: 0, clashing: 2, versionId: null, undo: [], lessons: [clash("a", { code: "LESSON_CHANGED" }), clash("b", { code: "LESSON_IS_PLACED" })] }));
    await user.click(screen.getByRole("button", { name: /^Flytta (de 1 som|den som) går$/ }));
    expect(await screen.findByText("Ingen lektion flyttades: 2 lektioner hade ändrats eller krockade sedan du prövade. Ingenting är ändrat. Pröva igen.")).toBeTruthy();
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.warning).not.toHaveBeenCalled();
    expect(onApplied).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Pröva" })).toBeTruthy();
  });

  it("asks the school's question in Direkt around the write and not around the question, and an Avbryt on it leaves the dialog as it was", async () => {
    const user = userEvent.setup();
    const guard = vi.fn(async () => {
      throw new DirectReachDeclined();
    });
    const { onApplied, onOpenChange } = draw({ guard: guard as never });
    await asked(user, goingAll());
    expect(guard).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(guard).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledTimes(1);
    expect(onApplied).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
    // Nothing is said as a failure either: no notice in the dialog.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Flytta 2" })).toBeTruthy();
  });

  it("sends Ångra once when it is pressed twice before the first is answered (a second request writes a second version of nothing) (g553)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockResolvedValueOnce(written());
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    post.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve({ ...written(), undo: [] }), 30)));
    const press = (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick;
    press();
    press();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(2));
    expect(bodies().filter((body) => body.versionName === "Före ångra")).toHaveLength(1);
  });

  it("says the gateway's sentence and drops the answer when something clashes now that did not when it was asked (409 MASS_EDIT_HAS_CLASHES)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockRejectedValueOnce(new ApiError(409, "1 av 2 lektioner går och 1 krockar, så ingenting ändrades.", "MASS_EDIT_HAS_CLASHES", { going: 1, clashing: 1 }));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    expect(await screen.findByText(/1 av 2 lektioner går och 1 krockar, så ingenting ändrades\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Flytta 2" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pröva" })).toBeTruthy();
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("does not say 'nothing happened' when the write got no answer: the gateway may have written it, and the dialog says so and drops the answer (g553)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockRejectedValueOnce(new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE"));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    expect(await screen.findByText("Servern svarade inte, så det går inte att veta om ändringen gick igenom. Schemat läses om: titta efter innan du flyttar igen.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Flytta 2" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pröva" })).toBeTruthy();
  });

  it("says the catalogue's sentence for a request that ran out of time, in the reader's language", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockRejectedValueOnce(new ApiError(409, "Ändringen hann inte på 15 sekunder.", "MASS_EDIT_TIMED_OUT", { lessons: 2, seconds: 15 }));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    expect(await screen.findByText(/Ändringen hann inte på 15 sekunder, så ingenting skrevs och ingen version sparades\. Ändra färre lektioner åt gången\./)).toBeTruthy();
  });

  it("keeps a way to undo again when Ångra failed, for as long as Ångra stayed: the sentence of a refusal asks for it (\"ångra igen\"), and the toast that had Ångra is gone (g553)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    const result = written();
    post.mockResolvedValueOnce(result);
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    post.mockRejectedValueOnce(new ApiError(409, "0 av 2 lektioner går och 2 krockar, så ingenting ändrades. Först i listan: Blockets kort är inte längre helt: Spanska 7C är ställd undan sedan flytten. Lägg tillbaka lektionen från Parkering och ångra igen.", "MASS_EDIT_HAS_CLASHES"));
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
    const [sentence, options] = toasts.error.mock.calls[0]! as [string, { duration: number; action: { label: string; onClick: () => void } }];
    expect(sentence).toContain("Lägg tillbaka lektionen från Parkering och ångra igen.");
    expect(options.duration).toBe(15_000);
    expect(options.action.label).toBe("Ångra igen");
    // The lesson is put back from Parkering, and the same undo is sent again: the answer's own `undo`, told to cancel.
    post.mockResolvedValueOnce({ ...written({ told: 0 }), undo: [] });
    options.action.onClick();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Ändringen ångrades", undefined));
    expect(bodies()[3]).toEqual({ items: result.undo, versionName: "Före ångra" });
  });

  it("keeps it too when the network or the gateway's being busy was the reason", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockResolvedValueOnce(written());
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    for (const [index, failure] of [new ApiError(0, "Failed to fetch", "CLIENT_NETWORK_FAILURE"), new ApiError(409, "Grundschemat skrivs om just nu. Försök igen om en stund.", "SCHEDULE_BUSY")].entries()) {
      post.mockRejectedValueOnce(failure);
      (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
      await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(index + 1));
      expect((toasts.error.mock.calls[index]![1] as { action?: { label: string } }).action?.label).toBe("Ångra igen");
    }
  });

  it("puts it back from the toast: the answer's undo as the items of a new request, told to cancel, and the page's list goes again", async () => {
    const user = userEvent.setup();
    const { onApplied } = draw();
    await asked(user, goingAll());
    const result = written();
    post.mockResolvedValueOnce(result);
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    post.mockResolvedValueOnce({ ...written({ told: 3 }), undo: [] });
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(2));
    expect(bodies()[2]).toEqual({ items: result.undo, versionName: "Före ångra" });
    expect(toasts.success.mock.calls[1]).toEqual(["Ändringen ångrades", { description: "3 elever och vårdnadshavare fick besked." }]);
    expect(onApplied).toHaveBeenCalledTimes(2);
  });

  it("says why an undo is refused, in the gateway's sentence, and leaves the lessons as they are", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockResolvedValueOnce(written());
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    post.mockRejectedValueOnce(new ApiError(409, "0 av 2 lektioner går och 1 krockar, så ingenting ändrades. Först i listan: Lektionen har ändrats av någon annan.", "MASS_EDIT_HAS_CLASHES"));
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining("Lektionen har ändrats av någon annan"), expect.objectContaining({ duration: 15_000 })));
  });

  it("asks the school's question in Direkt around the undo as around the write (g553 L-11): a school that took its answer back meanwhile is asked again, and the undo is sent anew", async () => {
    const user = userEvent.setup();
    const guard = vi.fn(async <T,>(run: () => Promise<T>) => run());
    draw({ guard: guard as never });
    await asked(user, goingAll());
    post.mockResolvedValueOnce(written());
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(guard).toHaveBeenCalledTimes(1);
    post.mockResolvedValueOnce({ ...written(), undo: [] });
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(2));
    // The write and the undo are both asked: the guard is the page's, which asks only when the gateway refuses for the school's missing answer.
    expect(guard).toHaveBeenCalledTimes(2);
    expect(bodies()[2]).toMatchObject({ versionName: "Före ångra" });
  });

  it("says that the undo was not done, and has Ångra igen, when the school will not answer the question that the undo is asked (Avbryt)", async () => {
    const user = userEvent.setup();
    const guard = vi.fn(async <T,>(run: () => Promise<T>) => run());
    draw({ guard: guard as never });
    await asked(user, goingAll());
    post.mockResolvedValueOnce(written());
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    guard.mockImplementationOnce(async () => {
      throw new DirectReachDeclined();
    });
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    const [text, options] = toasts.error.mock.calls[0]! as [string, { action: { label: string } }];
    expect(text).toBe("Ångran gjordes inte: skolan har inte svarat på frågan om att familjerna får veta. Svara på den och ångra igen.");
    expect(options.action.label).toBe("Ångra igen");
  });

  it("says the explanation and then the choices when the write is told to cancel and something clashes now, and a refused undo says the explanation only (g553 L-10)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    const params = { going: 1, clashing: 1, choices: "Välj att ändra de som går och parkera resten, att ändra de som går och låta resten stå kvar, eller att avbryta." };
    post.mockRejectedValueOnce(new ApiError(409, "1 av 2 lektioner går och 1 krockar, så ingenting ändrades.", "MASS_EDIT_HAS_CLASHES", params));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    expect(await screen.findByText(`1 av 2 lektioner går och 1 krockar, så ingenting ändrades. ${params.choices}`)).toBeTruthy();
    // The same refusal as the answer to an undo: the toast says what is wrong and no choice that the toast cannot offer.
    post.mockResolvedValueOnce(goingAll());
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    post.mockResolvedValueOnce(written({ undo: [{ lessonId: "a", patch: { dayOfWeek: 1 } }] }));
    await user.click(await screen.findByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    post.mockRejectedValueOnce(new ApiError(409, "0 av 1 lektioner går och 1 krockar, så ingenting ändrades.", "MASS_EDIT_HAS_CLASHES", params));
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(toasts.error.mock.calls[0]![0]).toBe("0 av 1 lektioner går och 1 krockar, så ingenting ändrades.");
  });

  it("keeps the dialog shut against Esc and Avbryt while a write is on its way", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = draw();
    await asked(user, goingAll());
    post.mockImplementationOnce(() => new Promise(() => undefined));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    const dialog = screen.getByRole("dialog");
    expect((within(dialog).getByRole("button", { name: "Avbryt" }) as HTMLButtonElement).disabled).toBe(true);
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("writes once when Flytta is pressed twice in a row: the button is off while the write is on its way (g553)", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(written()), 30)));
    await user.dblClick(screen.getByRole("button", { name: "Flytta 2" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(bodies().filter((body) => body.dryRun !== true)).toHaveLength(1);
  });
});

describe("Flytta: Ångra, when the way back takes a lunch break", () => {
  it("says it (LUNCH_BREAK_TAKEN), beside what it says of the families", async () => {
    const user = userEvent.setup();
    draw();
    const lunch = { code: "LUNCH_BREAK_TAKEN", params: { noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "11:00", windowEnd: "12:30" } };
    post.mockResolvedValueOnce(answer({ going: 1, clashing: 0, lessons: [{ lessonId: "a", status: "APPLIED" }] }));
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText(/går, /);
    post.mockResolvedValueOnce({ ...answer({ going: 1, clashing: 0, lessons: [{ lessonId: "a", status: "APPLIED" }] }), dryRun: false, versionId: "v1", undo: [{ lessonId: "a", patch: { dayOfWeek: 1 } }] });
    await user.click(screen.getByRole("button", { name: /^Flytta/ }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    post.mockResolvedValueOnce({ ...answer({ going: 1, clashing: 0, lessons: [{ lessonId: "a", status: "APPLIED", warnings: [lunch] }] }), dryRun: false, versionId: "v2", undo: [] });
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    expect(toasts.warning.mock.calls[0]![0]).toBe("Ändringen ångrades");
    expect((toasts.warning.mock.calls[0]![1] as { description: string }).description).toContain("lunchrast");
  });
});
