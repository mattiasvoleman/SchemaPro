import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import type { MassEditAnswer } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { MassEditDialog } from "./mass-edit-dialog";

/* Parkera asks as the dialog opens. When the marked lessons change under the open dialog (a colleague parks or puts back one of them) the answer is no longer the answer, and the dialog must say so and offer a new question: it has no field to touch, so nothing else would ask again (g564). */

vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return { ...actual, api: { post: vi.fn() } };
});
vi.mock("@/lib/queries", () => ({ useAcademicYears: () => ({ data: [] }),
  useRooms: () => ({ data: [] }), usePeople: () => ({ data: [] }) }));

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson => ({
  id, academicYearId: "y1", subjectId: "Ma", studentGroupId: "7A", teacherId: "anna", coTeacherId: null, roomId: "r1", dayOfWeek: 2, startTime: "08:00:00", endTime: "09:00:00",
  isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], ...over,
});
const answer = (): MassEditAnswer => ({ dryRun: true, onClash: "CANCEL", versionId: null, going: 2, clashing: 0, parked: 0, told: 0, lessons: [{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }], undo: [] });
const post = vi.mocked(api.post);

beforeEach(() => post.mockReset());

describe("Parkera when the marked lessons change under the open dialog", () => {
  it("offers a new question when the answer it showed no longer holds, and asks it when pressed", async () => {
    post.mockResolvedValue(answer());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const props = { open: true, onOpenChange: vi.fn(), kind: "park" as const, markedCount: 3, lessonName: (entry: MasterLesson) => `Matte ${entry.id}`, lastDay: 5, onApplied: vi.fn() };
    const view = render(<QueryClientProvider client={client}><MassEditDialog {...props} lessons={[lesson("a"), lesson("b"), lesson("c")]} /></QueryClientProvider>);
    await screen.findByText(/2 går, inga krockar/);
    // A colleague has set lesson c aside meanwhile: the page reads the lessons again, and the plan is two lessons and not three.
    view.rerender(<QueryClientProvider client={client}><MassEditDialog {...props} lessons={[lesson("a"), lesson("b"), lesson("c", { isParked: true })]} /></QueryClientProvider>);
    await waitFor(() => expect(screen.queryByText(/2 går, inga krockar/)).toBeNull());
    const again = await screen.findByRole("button", { name: "Pröva" });
    expect((again as HTMLButtonElement).disabled).toBe(false);
    again.click();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect((post.mock.calls[1]![1] as { items: Array<{ lessonId: string }> }).items.map((item) => item.lessonId)).toEqual(["a", "b"]);
  });

  it("offers a new question when the first one failed (it has no field to touch either)", async () => {
    post.mockRejectedValueOnce(new ApiError(500, "Internal Server Error")).mockResolvedValue(answer());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MassEditDialog open onOpenChange={vi.fn()} kind="park" markedCount={2} lessons={[lesson("a"), lesson("b")]} lessonName={(entry) => entry.id} lastDay={5} onApplied={vi.fn()} /></QueryClientProvider>);
    const again = await screen.findByRole("button", { name: "Pröva" });
    again.click();
    await screen.findByText(/2 går, inga krockar/);
    expect(post).toHaveBeenCalledTimes(2);
  });
});
