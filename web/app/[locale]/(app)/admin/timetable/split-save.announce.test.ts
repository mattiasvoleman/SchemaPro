import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MasterLesson } from "@/lib/types";
import type { HistoryEntry } from "@/lib/use-schedule-history";
import { saveFrom } from "./split-save";

/*
 * A save from a week says what a plain save says (E6-3): the lock the move set and the warnings the change drew, in the toast the page makes of them (announceSaved).
 */

const calls = vi.hoisted(() => ({ post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api: { post: calls.post, patch: calls.patch } }));
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const lesson = (): MasterLesson =>
  ({
    id: "l-1", academicYearId: "y1", subjectId: "s", studentGroupId: "g", teacherId: "t-anna", coTeacherId: null, roomId: "r-1", dayOfWeek: 1, startTime: "08:00:00", endTime: "09:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], exemptFrom: [],
  }) as MasterLesson;

const t = (key: string, values?: Record<string, string>) => (values ? `${key}(${Object.values(values).join("|")})` : key);
const history = { write: <T,>(run: (push: (entry: HistoryEntry) => void) => Promise<T>) => run(() => undefined) };
const ask = <T,>(run: () => Promise<T>) => run();
const patch = { dayOfWeek: 2, startTime: "10:00", endTime: "11:00", roomId: "r-1", teacherId: "t-anna", isLocked: false };

beforeEach(() => {
  calls.post.mockReset();
  toast.success.mockReset();
});

describe("what a save from a week says", () => {
  const answer = { before: { id: "l-1" }, middle: { id: "l-2", startDate: "2026-11-02", lockedByMove: true }, after: null, changed: { id: "l-2", propagatedLessons: 4, lockedByMove: true, warnings: [{ code: "W" }] } };

  it("hands what the change came to to the page's own say, under the week's title, and makes no plain toast of its own", async () => {
    calls.post.mockResolvedValue(answer);
    const announce = vi.fn();
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient: new QueryClient(), t, locale: "sv", announce });
    expect(announce).toHaveBeenCalledWith(answer.changed, undefined, "savedFrom(2 nov.)");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says it as a plain toast when the page gives no way to say more", async () => {
    calls.post.mockResolvedValue(answer);
    await saveFrom({ lesson: lesson(), from: "2026-11-02", patch, history, ask, queryClient: new QueryClient(), t, locale: "sv" });
    expect(toast.success).toHaveBeenCalledWith("savedFrom(2 nov.)");
  });
});
