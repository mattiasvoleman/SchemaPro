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
      <MassEditDialog open onOpenChange={onOpenChange} lessons={LESSONS} lessonName={(entry) => `Matte ${entry.id}`} lastDay={5} onApplied={onApplied} {...over} />
    </QueryClientProvider>,
  );
  return { onApplied, onOpenChange, ...view };
}

const post = vi.mocked(api.post);
const bodies = () => post.mock.calls.map((call) => call[1] as { items: Array<{ lessonId: string; patch: Record<string, unknown> }>; dryRun?: boolean; onClash?: string; versionName?: string });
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
    expect(await screen.findByText("1 går, 1 krockar")).toBeTruthy();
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
    ["all of them can be parked", [clash("b")], "De 1 som krockar ställs undan på parkeringen. Ingenting annat ändras."],
    ["some of them can", [clash("b"), clash("c", { code: "LESSON_CHANGED" })], "1 av dem ställs undan på parkeringen. De andra 1 står kvar som de är."],
    ["none of them can (a ring, a card, a lesson somebody changed)", [clash("b", { ring: true })], "De 1 som krockar står kvar som de är."],
  ])("tells what happens to the clashing lessons when %s", async (_name, refused, sentence) => {
    const user = userEvent.setup();
    post.mockResolvedValue(answer({ going: 1, clashing: refused.length, lessons: [{ lessonId: "a", status: "APPLIED" }, ...refused] }));
    draw({ lessons: [lesson("a"), lesson("b"), lesson("c")] });
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText(sentence)).toBeTruthy();
  });

  it("does not ask when the shift takes a lesson out of the week, and says which: a Friday lesson shifted a day", async () => {
    const user = userEvent.setup();
    draw({ lessons: [lesson("a"), lesson("fri", { dayOfWeek: 5 })] });
    await shiftBy(user, "1");
    expect(screen.getByText(/1 lektion skulle hamna utanför veckan eller dygnet/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Pröva" }) as HTMLButtonElement).disabled).toBe(true);
    expect(post).not.toHaveBeenCalled();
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

  it("is told to park the lessons that clash when some do: the choice is the gateway's PARK, and the toast says how many were set aside", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, answer({ going: 1, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, clash("b")] }));
    expect(screen.getByRole("button", { name: "Avbryt" })).toBeTruthy();
    post.mockResolvedValueOnce(written({ going: 1, clashing: 1, parked: 1 }));
    await user.click(screen.getByRole("button", { name: "Flytta de 1 som går" }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(bodies()[1]!.onClash).toBe("PARK");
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

  it("says the catalogue's sentence for a request that ran out of time, in the reader's language", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockRejectedValueOnce(new ApiError(409, "Ändringen hann inte på 15 sekunder.", "MASS_EDIT_TIMED_OUT", { lessons: 2, seconds: 15 }));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    expect(await screen.findByText(/Ändringen hann inte på 15 sekunder, så ingenting skrevs och ingen version sparades\. Ändra färre lektioner åt gången\./)).toBeTruthy();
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
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining("Lektionen har ändrats av någon annan")));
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
});
