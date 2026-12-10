import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import type { MassEditAnswer } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { MassEditDialog } from "./mass-edit-dialog";

/*
 * Byt lärare from a week (E6-4): Gäller offers the year's weeks from the second on, the question and the write carry the week, at most seven lessons go, and the
 * undo is sent as it came (with the lessons to put the parts together with).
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
vi.mock("@/lib/api", async () => ({ ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")), api: { post: vi.fn() } }));
vi.mock("@/lib/queries", () => ({
  useAcademicYears: () => ({ data: [{ id: "y1", startDate: "2026-08-17", endDate: "2026-09-18" }] }),
  usePeople: () => ({ data: [{ id: "bo", firstName: "Bo", lastName: "Ek", role: "TEACHER" }] }),
  useRooms: () => ({ data: [] }),
}));

const lesson = (id: string): MasterLesson =>
  ({ id, academicYearId: "y1", subjectId: "Ma", studentGroupId: "7A", teacherId: "anna", coTeacherId: null, roomId: null, dayOfWeek: 2, startTime: "08:00:00", endTime: "09:00:00", isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [] }) as MasterLesson;
const post = vi.mocked(api.post);
const UNDO = [{ lessonId: "part-a", patch: { teacherId: "anna", expected: { teacherId: "bo" } }, mergeInto: "a" }];
const answered = (over: Partial<MassEditAnswer> = {}): MassEditAnswer => ({ dryRun: false, onClash: "CANCEL", versionId: "v1", going: 2, clashing: 0, parked: 0, told: 0, lessons: [], undo: UNDO, ...over });

beforeEach(() => {
  post.mockReset().mockImplementation(async (_path: string, body: unknown) => answered((body as { dryRun?: boolean }).dryRun ? { dryRun: true, versionId: null, undo: [] } : {}));
  toasts.success.mockReset();
});

function draw(lessons: MasterLesson[], kind: "teacher" | "room" = "teacher") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MassEditDialog open onOpenChange={() => {}} kind={kind} markedCount={lessons.length} lessons={lessons} lessonName={(entry) => entry.id} lastDay={5} onApplied={() => {}} />
    </QueryClientProvider>,
  );
}
const choose = (week: string) => {
  fireEvent.change(screen.getByRole("combobox", { name: /Ny lärare|Lärare/ }), { target: { value: "bo" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Gäller" }), { target: { value: week } });
};

describe("Byt lärare: Gäller", () => {
  it("offers the whole year and the year's weeks from the second on, and nothing of the kind for a room", () => {
    draw([lesson("a")]);
    expect([...screen.getByRole("combobox", { name: "Gäller" }).querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Hela läsåret", "Från vecka 35 (24 aug.)", "Från vecka 36 (31 aug.)", "Från vecka 37 (7 sep.)", "Från vecka 38 (14 sep.)"]);
  });

  it("is not offered for a change of room", () => {
    draw([lesson("a")], "room");
    expect(screen.queryByRole("combobox", { name: "Gäller" })).toBeNull();
  });

  it("asks and writes from the week, and takes back with the answer's undo as it came", async () => {
    draw([lesson("a"), lesson("b")]);
    choose("2026-08-31");
    expect(screen.getByText("Från en vecka: högst 7 lektioner åt gången.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pröva" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/master-lessons/bulk", expect.objectContaining({ dryRun: true, from: "2026-08-31" })));
    fireEvent.click(await screen.findByRole("button", { name: /^Byt lärare/ }));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(post.mock.calls.at(-1)![1]).toMatchObject({ from: "2026-08-31", onClash: "CANCEL" });
    (toasts.success.mock.calls[0]![1] as { action: { onClick: () => void } }).action.onClick();
    await waitFor(() => expect(post.mock.calls.at(-1)![1]).toMatchObject({ items: UNDO }));
    expect(post.mock.calls.at(-1)![1]).not.toHaveProperty("from");
  });

  it("takes the answer away when the week is changed after the question: it was asked of the other week", async () => {
    draw([lesson("a")]);
    choose("2026-08-31");
    fireEvent.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByRole("button", { name: /^Byt lärare/ })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Gäller" }), { target: { value: "2026-09-07" } });
    expect(screen.queryByRole("button", { name: /^Byt lärare/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Pröva" })).toBeEnabled();
  });

  it("asks for the whole year when no week is chosen", async () => {
    draw([lesson("a")]);
    choose("");
    fireEvent.click(screen.getByRole("button", { name: "Pröva" }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]![1]).not.toHaveProperty("from");
  });

  it("does not ask for more than seven lessons from a week, and says how many would change", () => {
    draw(Array.from({ length: 8 }, (_, index) => lesson(`l${index}`)));
    choose("2026-08-31");
    expect(screen.getByText("8 lektioner skulle ändras, och från en vecka går högst 7. Markera färre, eller välj Hela läsåret.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pröva" })).toBeDisabled();
  });
});
