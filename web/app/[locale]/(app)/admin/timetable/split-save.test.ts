import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import type { MasterLesson } from "@/lib/types";
import type { HistoryEntry } from "@/lib/use-schedule-history";
import { mergeHalves, saveFrom } from "./split-save";

/*
 * Ändra från vecka N och Slå ihop (E6-3): what is sent, what a step's undo and redo send, and that a refusal leaves no step behind.
 */

const calls = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api: { post: calls.post, patch: calls.patch } }));
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const lesson = (over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id: "l-1", academicYearId: "y1", subjectId: "s", studentGroupId: "g", teacherId: "t-anna", coTeacherId: null, roomId: "r-1", dayOfWeek: 1, startTime: "08:00:00", endTime: "09:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], exemptFrom: [], ...over,
  }) as MasterLesson;

const t = (key: string, values?: Record<string, string>) => (values ? `${key}(${Object.values(values).join("|")})` : key);
let steps: HistoryEntry[];
const history = { write: <T,>(run: (push: (entry: HistoryEntry) => void) => Promise<T>) => run((entry) => steps.push(entry)) };
const ask = <T,>(run: () => Promise<T>) => run();
const queryClient = new QueryClient();
const patch = { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", roomId: "r-1", teacherId: "t-anna", isLocked: false, recurrence: "ALL_WEEKS" as const, startDate: null, endDate: null };

beforeEach(() => {
  steps = [];
  calls.post.mockReset();
  calls.patch.mockReset().mockResolvedValue({});
  toast.success.mockReset();
});

describe("a save from a week", () => {
  const split = (middle: string, over: Record<string, unknown> = {}) => ({ before: { id: "l-1" }, middle: { id: middle, startDate: "2026-11-02", lockedByMove: true }, after: null, ...over });

  it("sends the change without the weeks, with what the page saw, and says the week", async () => {
    calls.post.mockResolvedValue(split("l-2"));
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient, t, locale: "sv" });
    expect(calls.post).toHaveBeenCalledTimes(1);
    const [path, body] = calls.post.mock.calls[0]! as [string, { from: string; change: Record<string, unknown> }];
    expect(path).toBe("/api/v1/master-lessons/l-1/split");
    expect(body.from).toBe("2026-11-02");
    expect(body.change).toMatchObject({ dayOfWeek: 2, startTime: "10:00", endTime: "11:00" });
    expect(body.change).not.toHaveProperty("recurrence");
    expect(body.change).not.toHaveProperty("startDate");
    expect(body.change).not.toHaveProperty("endDate");
    expect(body.change["expected"]).toMatchObject({ dayOfWeek: 1, startTime: "08:00", endTime: "09:00" });
    expect(toast.success).toHaveBeenCalledWith("savedFrom(2 nov.)");
    expect(steps).toHaveLength(1);
    expect(steps[0]!.meta).toMatchObject({ what: "split", from: "2026-11-02" });
  });

  it("undoes by writing the new part back, locked as the move locked it, and putting the two together; redoes by cutting again, and the next undo takes the new part", async () => {
    calls.post.mockResolvedValueOnce(split("l-2")).mockResolvedValueOnce({}).mockResolvedValueOnce(split("l-3")).mockResolvedValue({});
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient, t, locale: "sv" });

    await steps[0]!.undo();
    expect(calls.patch).toHaveBeenLastCalledWith("/api/v1/master-lessons/l-2", expect.objectContaining({ dayOfWeek: 1, startTime: "08:00", isLocked: false, expected: expect.objectContaining({ dayOfWeek: 2, isLocked: true }) }));
    expect(calls.post).toHaveBeenLastCalledWith("/api/v1/master-lessons/merge", { firstId: "l-1", secondId: "l-2" });

    await steps[0]!.redo();
    expect(calls.post).toHaveBeenLastCalledWith("/api/v1/master-lessons/l-1/split", expect.objectContaining({ from: "2026-11-02" }));
    await steps[0]!.undo();
    expect(calls.patch).toHaveBeenLastCalledWith("/api/v1/master-lessons/l-3", expect.anything());
    expect(calls.post).toHaveBeenLastCalledWith("/api/v1/master-lessons/merge", { firstId: "l-1", secondId: "l-3" });
  });

  // What a way back or forward is told (a class without its lunch break) is said by the history, which can only say what the step hands back.
  it("hands the history what the way back and the way forward were told", async () => {
    const back = { code: "LUNCH_BREAK_TAKEN", params: { className: "7A" } };
    const forward = { code: "LUNCH_BREAK_TAKEN", params: { className: "7B" } };
    calls.post.mockResolvedValue(split("l-2"));
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient, t, locale: "sv" });
    calls.patch.mockResolvedValueOnce({ warnings: [back] });
    await expect(steps[0]!.undo()).resolves.toMatchObject({ warnings: [back] });
    calls.post.mockResolvedValueOnce(split("l-3", { changed: { id: "l-3", warnings: [forward] } }));
    await expect(steps[0]!.redo()).resolves.toMatchObject({ warnings: [forward] });
  });

  it("writes the lesson back and puts nothing together when nothing stood before the week", async () => {
    calls.post.mockResolvedValue(split("l-1", { before: null }));
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient, t, locale: "sv" });
    await steps[0]!.undo();
    expect(calls.patch).toHaveBeenCalledWith("/api/v1/master-lessons/l-1", expect.objectContaining({ dayOfWeek: 1 }));
    expect(calls.post).toHaveBeenCalledTimes(1);
  });

  it("leaves no step and says nothing of success when the judge refuses the change", async () => {
    calls.post.mockRejectedValue(new ApiError(409, "x", "MASTER_LESSON_REFUSED", {}));
    await expect(saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient, t, locale: "sv" })).rejects.toBeInstanceOf(ApiError);
    expect(steps).toHaveLength(0);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("drops a step whose undo is refused for good, and keeps one that only failed on the way", async () => {
    calls.post.mockResolvedValue(split("l-2"));
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient, t, locale: "sv" });
    const refused = steps[0]!.refusedUndo!;
    for (const code of ["MASTER_LESSON_REFUSED", "LESSON_CHANGED", "MERGE_NOT_THE_SAME", "SPLIT_NOTHING_FROM"]) expect(refused(new ApiError(409, "x", code, {})), code).toBe(true);
    expect(refused(new ApiError(0, "network"))).toBe(false);
    expect(refused(new ApiError(500, "boom"))).toBe(false);
  });
});

describe("putting two halves together", () => {
  it.each([
    ["the open lesson begins first", lesson({ startDate: null, endDate: "2026-11-01" }), { id: "l-2", startDate: "2026-11-02" }, "l-1", "l-2"],
    ["the other half begins first", lesson({ startDate: "2026-11-02" }), { id: "l-0", startDate: "2026-08-17" }, "l-0", "l-1"],
  ])("sends the one that begins first as the first when %s", async (_label, open, other, first, second) => {
    calls.post.mockResolvedValue({ lesson: { id: first }, mergedId: second });
    await mergeHalves({ lesson: open, other, history, queryClient, t });
    expect(calls.post).toHaveBeenCalledWith("/api/v1/master-lessons/merge", { firstId: first, secondId: second });
    expect(toast.success).toHaveBeenCalledWith("merged");
    expect(steps[0]!.meta).toMatchObject({ what: "merge" });
  });

  it("undoes by cutting at the later half's first day again, and redoes by putting the new part back", async () => {
    calls.post.mockResolvedValueOnce({}).mockResolvedValueOnce({ before: { id: "l-1" }, middle: { id: "l-9", startDate: "2026-11-02" }, after: null }).mockResolvedValue({});
    await mergeHalves({ lesson: lesson({ endDate: "2026-11-01" }), other: { id: "l-2", startDate: "2026-11-02" }, history, queryClient, t });
    await steps[0]!.undo();
    expect(calls.post).toHaveBeenLastCalledWith("/api/v1/master-lessons/l-1/split", { from: "2026-11-02" });
    await steps[0]!.redo();
    expect(calls.post).toHaveBeenLastCalledWith("/api/v1/master-lessons/merge", { firstId: "l-1", secondId: "l-9" });
  });
});

describe("a save in a period", () => {
  const split = (over: Record<string, unknown> = {}) => ({ before: { id: "l-1" }, middle: { id: "l-2", startDate: "2026-11-02" }, after: { id: "l-3" }, ...over });

  it("sends the period's last week, says the period by its Monday and Friday, and records both", async () => {
    calls.post.mockResolvedValue(split());
    await saveFrom({ lesson: lesson(), from: "2026-11-02", to: "2026-11-16", patch, history, ask, queryClient, t, locale: "sv" });
    expect(calls.post.mock.calls[0]![1]).toMatchObject({ from: "2026-11-02", to: "2026-11-16" });
    expect(toast.success).toHaveBeenCalledWith("savedPeriod(2 nov.|20 nov.)");
    expect(steps[0]!.meta).toMatchObject({ what: "split", from: "2026-11-02", to: "2026-11-16" });
  });

  it("undoes by putting the three parts together again: the part before takes the period, then what came after", async () => {
    calls.post.mockResolvedValueOnce(split()).mockResolvedValue({});
    await saveFrom({ lesson: lesson(), from: "2026-11-02", to: "2026-11-16", patch, history, ask, queryClient, t, locale: "sv" });
    await steps[0]!.undo();
    expect(calls.post.mock.calls.slice(1)).toEqual([
      ["/api/v1/master-lessons/merge", { firstId: "l-1", secondId: "l-2" }],
      ["/api/v1/master-lessons/merge", { firstId: "l-1", secondId: "l-3" }],
    ]);
  });

  it("puts only what came after together when the period starts where the lesson does", async () => {
    calls.post.mockResolvedValueOnce(split({ before: null, middle: { id: "l-1", startDate: null } })).mockResolvedValue({});
    await saveFrom({ lesson: lesson(), from: "2026-08-17", to: "2026-11-16", patch, history, ask, queryClient, t, locale: "sv" });
    await steps[0]!.undo();
    expect(calls.patch).toHaveBeenCalledWith("/api/v1/master-lessons/l-1", expect.anything());
    expect(calls.post.mock.calls.slice(1)).toEqual([["/api/v1/master-lessons/merge", { firstId: "l-1", secondId: "l-3" }]]);
  });
});

describe("what the first write and the last step must still do (E6-3)", () => {
  const split = { before: { id: "l-1" }, middle: { id: "l-2", startDate: "2026-11-02" }, after: null };

  it("asks the school first: the write is made inside the question, and nothing is sent when it is not answered", async () => {
    calls.post.mockResolvedValue(split);
    let asked = 0;
    const answered = <T,>(run: () => Promise<T>): Promise<T> => {
      asked += 1;
      return run();
    };
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask: answered, queryClient, t, locale: "sv" });
    expect(asked).toBe(1);

    calls.post.mockClear();
    steps = [];
    const declined = async <T,>(_run: () => Promise<T>): Promise<T> => undefined as T;
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask: declined, queryClient, t, locale: "sv" });
    expect(calls.post).not.toHaveBeenCalled();
    expect(steps).toHaveLength(0);
  });

  it("reads the board again after a cut, every list it is drawn from", async () => {
    calls.post.mockResolvedValue(split);
    const invalidate = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient, t, locale: "sv" });
    expect(invalidate.mock.calls.map(([filters]) => (filters as { queryKey: string[] }).queryKey[0]).sort()).toEqual(["boardTray", "calendarLessons", "masterLessons", "teacherLessons"]);
    invalidate.mockRestore();
  });

  it("undoes a merge made from the later half by cutting at that half's own first day", async () => {
    calls.post.mockResolvedValueOnce({}).mockResolvedValueOnce({ before: { id: "l-0" }, middle: { id: "l-9", startDate: "2026-11-02" }, after: null }).mockResolvedValue({});
    await mergeHalves({ lesson: lesson({ startDate: "2026-11-02" }), other: { id: "l-0", startDate: "2026-08-17" }, history, queryClient, t });
    await steps[0]!.undo();
    expect(calls.post).toHaveBeenLastCalledWith("/api/v1/master-lessons/l-0/split", { from: "2026-11-02" });
  });
});
