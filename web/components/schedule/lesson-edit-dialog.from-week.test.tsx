import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MasterLesson } from "@/lib/types";
import { LessonEditDialog, type LessonEditDialogProps, type LessonEditDraft } from "./lesson-edit-dialog";

/*
 * Justera lektion: *Gäller från vecka N* and *Slå ihop* (E6-3). The weeks offered are the lesson's own from the second on; a week chosen hides the week fields,
 * asks the judge of the lesson from that Monday, and rides in the draft; the other halves the gateway names are buttons.
 */

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ api: { post, get } }));
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});

const NONE = "__none__";
// A year of eight weeks, from the Monday 2026-08-17 to the Friday of week 41.
const YEAR = { startDate: "2026-08-17", endDate: "2026-10-09" };
const lesson = (over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id: "l-1", academicYearId: "y1", subjectId: "Ma", studentGroupId: "7A", teacherId: "anna", coTeacherId: null, roomId: null, dayOfWeek: 1, startTime: "10:00:00", endTime: "11:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], ...over,
  }) as MasterLesson;
const draftOf = (over: Partial<LessonEditDraft> = {}): LessonEditDraft => ({ dayOfWeek: "1", startTime: "10:00", endTime: "11:00", roomId: NONE, teacherId: "anna", isLocked: false, recurrence: "ALL_WEEKS", startDate: "", endDate: "", ...over });

const props = (over: Partial<LessonEditDialogProps> = {}): LessonEditDialogProps => ({
  open: true, lesson: lesson(), onOpenChange: () => {}, lessonName: "Matematik 7A", draft: draftOf(), onDraftChange: vi.fn(), rooms: [], teachers: [], onDelete: () => {}, deletePending: false, onDuplicate: () => {},
  onPark: () => {}, onSuggestSwaps: () => {}, onShowBeside: () => {}, onCancel: () => {}, onSave: () => {}, savePending: false, none: NONE, year: YEAR, onMerge: vi.fn(), ...over,
});
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(400)));

beforeEach(() => {
  vi.useFakeTimers();
  post.mockReset().mockResolvedValue({ ok: true, moves: [{ lessonId: "l-1", ok: true, refusals: [] }] });
  get.mockReset().mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
});

const options = () => {
  fireEvent.click(screen.getByRole("combobox", { name: "Gäller" }));
  return screen.getAllByRole("option").map((option) => option.textContent);
};

describe("Gäller: the weeks a change can apply from", () => {
  it("offers the whole year, and each week the lesson runs from the second on, by number and date", () => {
    render(<LessonEditDialog {...props()} />);
    expect(options()).toEqual(["Hela läsåret", "Från vecka 35 (24 aug.)", "Från vecka 36 (31 aug.)", "Från vecka 37 (7 sep.)", "Från vecka 38 (14 sep.)", "Från vecka 39 (21 sep.)", "Från vecka 40 (28 sep.)", "Från vecka 41 (5 okt.)"]);
  });

  it("offers only the weeks an odd-weeks lesson runs", () => {
    render(<LessonEditDialog {...props({ lesson: lesson({ recurrence: "ODD_WEEKS" }), draft: draftOf({ recurrence: "ODD_WEEKS" }) })} />);
    expect(options()).toEqual(["Hela läsåret", "Från vecka 37 (7 sep.)", "Från vecka 39 (21 sep.)", "Från vecka 41 (5 okt.)"]);
  });

  it("is not offered without the year, or when the lesson runs one week only", () => {
    const { unmount } = render(<LessonEditDialog {...props({ year: null })} />);
    expect(screen.queryByRole("combobox", { name: "Gäller" })).toBeNull();
    unmount();
    render(<LessonEditDialog {...props({ lesson: lesson({ startDate: "2026-10-05" }) })} />);
    expect(screen.queryByRole("combobox", { name: "Gäller" })).toBeNull();
  });

  it("says why instead of offering weeks to cut from, for a lesson of a block that is split as a whole", () => {
    render(<LessonEditDialog {...props({ wholeBlock: "Språkval 7" })} />);
    expect(screen.queryByRole("combobox", { name: "Gäller" })).toBeNull();
    expect(screen.getByText(/Lektionen är med i blocket Språkval 7\. Ett block delas som helhet/)).toBeInTheDocument();
    // The weeks of the lesson itself are still its own to set.
    expect(screen.getByLabelText("Veckor")).toBeInTheDocument();
  });

  it("puts the week in the draft, hides the week fields and says why", () => {
    const onDraftChange = vi.fn();
    const { rerender } = render(<LessonEditDialog {...props({ onDraftChange })} />);
    expect(screen.getByLabelText("Veckor")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: "Gäller" }));
    fireEvent.click(screen.getByRole("option", { name: "Från vecka 36 (31 aug.)" }));
    expect(onDraftChange).toHaveBeenCalledWith(expect.objectContaining({ from: "2026-08-31" }));
    rerender(<LessonEditDialog {...props({ draft: draftOf({ from: "2026-08-31" }) })} />);
    expect(screen.queryByLabelText("Veckor")).toBeNull();
    expect(screen.getByText("Före veckan står lektionen kvar som den är. Veckorna sätts av det här valet.")).toBeInTheDocument();
  });

  it("asks the judge of the lesson from that week", async () => {
    render(<LessonEditDialog {...props({ draft: draftOf({ dayOfWeek: "2", from: "2026-08-31" }) })} />);
    await settle();
    expect(post).toHaveBeenCalled();
    expect(JSON.stringify(post.mock.calls.at(-1))).toContain('"startDate":"2026-08-31"');
  });
});

describe("Slå ihop", () => {
  const half = lesson({ endDate: "2026-09-13" });

  it("is a button for each half the gateway names, and gives the half to the page", async () => {
    get.mockResolvedValue([{ id: "l-2", startDate: "2026-09-14", endDate: null }]);
    const onMerge = vi.fn();
    render(<LessonEditDialog {...props({ lesson: half, draft: draftOf({ endDate: "2026-09-13" }), onMerge })} />);
    await settle();
    expect(get).toHaveBeenCalledWith("/api/v1/master-lessons/l-1/merge-candidates");
    fireEvent.click(screen.getByRole("button", { name: "Slå ihop med halvan från 14 sep." }));
    expect(onMerge).toHaveBeenCalledWith(expect.objectContaining({ id: "l-2" }));
  });

  it("names the half from the start of the year", async () => {
    get.mockResolvedValue([{ id: "l-0", startDate: null, endDate: "2026-09-13" }]);
    render(<LessonEditDialog {...props({ lesson: lesson({ startDate: "2026-09-14" }), draft: draftOf({ startDate: "2026-09-14" }) })} />);
    await settle();
    expect(screen.getByRole("button", { name: "Slå ihop med halvan från läsårets början" })).toBeInTheDocument();
  });

  it.each([
    ["a lesson that runs the whole year", { lesson: lesson() }],
    ["a page that offers no merge", { lesson: half, onMerge: undefined }],
    ["a closed dialog", { lesson: half, open: false }],
  ])("asks nothing for %s", async (_label, over) => {
    render(<LessonEditDialog {...props(over)} />);
    await settle();
    expect(get).not.toHaveBeenCalled();
  });

  it("offers no half from an earlier opening while a dialog opened again for the same lesson waits for its answer (g684 F10 c)", async () => {
    get.mockResolvedValueOnce([{ id: "l-2", startDate: "2026-09-14", endDate: null }]);
    const { rerender } = render(<LessonEditDialog {...props({ lesson: half, draft: draftOf({ endDate: "2026-09-13" }) })} />);
    await settle();
    expect(screen.getByRole("button", { name: "Slå ihop med halvan från 14 sep." })).toBeInTheDocument();
    rerender(<LessonEditDialog {...props({ lesson: half, draft: draftOf({ endDate: "2026-09-13" }), open: false })} />);
    // Opened again, the answer is still on its way: the half of the last opening is not offered meanwhile.
    get.mockReturnValueOnce(new Promise(() => undefined));
    rerender(<LessonEditDialog {...props({ lesson: half, draft: draftOf({ endDate: "2026-09-13" }) })} />);
    expect(screen.queryByRole("button", { name: /Slå ihop/ })).toBeNull();
  });

  it("offers nothing when the reading fails", async () => {
    get.mockRejectedValue(new Error("no"));
    render(<LessonEditDialog {...props({ lesson: half })} />);
    await settle();
    expect(screen.queryByRole("button", { name: /Slå ihop/ })).toBeNull();
  });
});
