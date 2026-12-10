import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { historyOf } from "@/lib/schedule-history.fixture";
import type { MasterLesson } from "@/lib/types";
import type { HistoryEntry } from "@/lib/use-schedule-history";
import { SelectionBar } from "./selection-bar";

/*
 * Ta bort on a selection (g683 F2): asked first, then ONE request in one transaction after a version, with an Ångra that makes the lessons again in one request,
 * and no more lessons than Parkera takes. The question before a change in Direkt that reaches families (P5, beslut 8) is asked around the removal.
 */
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api: { post } }));
// The real catalogue through the real translator: the buttons under test are the reader's.
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const lesson = (id: string, overrides: Partial<MasterLesson> = {}): MasterLesson => ({
  id,
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startTime: "14:30:00",
  endTime: "15:30:00",
  isLocked: true,
  isParked: false,
  recurrence: "ODD_WEEKS",
  startDate: null,
  endDate: null,
  extraGroupIds: ["8B"],
  studentIds: ["p1"],
  ...overrides,
});

beforeEach(() => {
  post.mockReset().mockImplementation(async (path: string) => (path.endsWith("/restore") ? { lessonIds: ["new-a", "new-b"] } : { deleted: 2 }));
});

function draw(selected: MasterLesson[], guard?: <T>(run: () => Promise<T>) => Promise<T>) {
  const showError = vi.fn();
  const onClear = vi.fn();
  const pushed: HistoryEntry[] = [];
  render(<SelectionBar shown selectedLessons={() => selected} history={historyOf(pushed)} showError={showError} guard={guard} onClear={onClear} deleteIcon={null} />);
  return { showError, onClear, pushed };
}
const press = () => fireEvent.click(screen.getByRole("button", { name: "Ta bort" }));
const confirm = () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Ta bort" }));

describe("Ta bort on a selection", () => {
  it("asks first, with the number, and writes nothing when the answer is no", () => {
    const { pushed } = draw([lesson("a"), lesson("b")]);
    press();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Ta bort 2 lektioner?");
    expect(dialog).toHaveTextContent("I Direkt tas också publicerade lektioner som inte har börjat bort ur kalendern");
    fireEvent.click(within(dialog).getByRole("button", { name: "Avbryt" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(pushed).toEqual([]);
  });

  it("removes them in one request, asked around once, with one step to take back", async () => {
    const asked = vi.fn(async <T,>(run: () => Promise<T>) => run());
    const { pushed, onClear } = draw([lesson("a"), lesson("b")], asked as never);
    press();
    confirm();
    await vi.waitFor(() => expect(onClear).toHaveBeenCalled());
    expect(post.mock.calls).toEqual([["/api/v1/master-lessons/bulk/delete", { lessonIds: ["a", "b"] }]]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.meta).toEqual({ what: "bulk-delete", count: 2 });
  });

  it("takes it back by making the lessons again in one request, and a redo removes the ones made", async () => {
    const { pushed } = draw([lesson("a"), lesson("b", { exemptFrom: ["FRAME"] as never })]);
    press();
    confirm();
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    post.mockClear();
    await pushed[0]!.undo();
    const [path, body] = post.mock.calls[0]! as [string, { lessons: Array<Record<string, unknown>> }];
    expect(path).toBe("/api/v1/master-lessons/bulk/restore");
    expect(body.lessons).toHaveLength(2);
    // What an undo must not lose: the weeks, the extra classes, the named pupils, the lock and the exemption.
    expect(body.lessons[0]).toMatchObject({ recurrence: "ODD_WEEKS", extraGroupIds: ["8B"], studentIds: ["p1"], isLocked: true, startTime: "14:30" });
    expect(body.lessons[1]).toMatchObject({ exempt: ["FRAME"] });
    post.mockClear();
    await pushed[0]!.redo();
    expect(post.mock.calls).toEqual([["/api/v1/master-lessons/bulk/delete", { lessonIds: ["new-a", "new-b"] }]]);
  });

  it("records nothing and says so when the school answers no to the question in Direkt", async () => {
    const declined = vi.fn(async () => {
      throw new DirectReachDeclined();
    });
    const { showError, pushed, onClear } = draw([lesson("a")], declined as never);
    press();
    confirm();
    await vi.waitFor(() => expect(showError).toHaveBeenCalledTimes(1));
    expect(showError.mock.calls[0]![0]).toBeInstanceOf(DirectReachDeclined);
    expect(post).not.toHaveBeenCalled();
    expect(pushed).toEqual([]);
    expect(onClear).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("drops the step when the judge refuses to put one back, which it will again", async () => {
    const { pushed } = draw([lesson("a")]);
    press();
    confirm();
    await vi.waitFor(() => expect(pushed).toHaveLength(1));
    expect(pushed[0]!.refusedUndo?.(new ApiError(409, "no", "MASTER_LESSON_REFUSED"))).toBe(true);
    expect(pushed[0]!.refusedUndo?.(new Error("network"))).toBe(false);
  });

  it("is off for more lessons than Parkera takes, and says the number", () => {
    draw(Array.from({ length: 15 }, (_, index) => lesson(`l-${index}`)));
    const button = screen.getByRole("button", { name: "Ta bort" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Ta bort gäller högst 14 lektioner/);
  });

  it("is on at fourteen", () => {
    draw(Array.from({ length: 14 }, (_, index) => lesson(`l-${index}`)));
    expect(screen.getByRole("button", { name: "Ta bort" })).toBeEnabled();
  });
});
