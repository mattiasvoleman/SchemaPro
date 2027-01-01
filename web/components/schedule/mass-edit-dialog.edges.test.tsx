import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import type { MassEditAnswer, MassEditLesson, MassKind } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { WCAG_AA_TAGS } from "@/lib/wcag-tags";
import { MassEditDialog } from "./mass-edit-dialog";

/* What the dialog shows and what it sends in cases the other dialog tests leave open: axe in the kinds the first test file does not scan, lessons that change under an open dialog, a lesson a colleague has removed, and the lists PARK is held to (g564). */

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
  useRooms: () => ({ data: [{ id: "r1", name: "Ängen" }, { id: "r2", name: "Slöjdsalen" }] }),
  usePeople: () => ({ data: [{ id: "anna", role: "TEACHER", firstName: "Anna", lastName: "Ek" }, { id: "bo", role: "TEACHER", firstName: "Bo", lastName: "Lind" }] }),
}));

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson => ({
  id, academicYearId: "y1", subjectId: "Ma", studentGroupId: "7A", teacherId: "anna", coTeacherId: null, roomId: "r1", dayOfWeek: 2, startTime: "08:00:00", endTime: "09:00:00",
  isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], ...over,
});
const answer = (over: Partial<MassEditAnswer> = {}): MassEditAnswer => ({
  dryRun: false, onClash: "CANCEL", versionId: "v1", going: 2, clashing: 0, parked: 0, told: 0,
  lessons: [{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }], undo: [], ...over,
});
const post = vi.mocked(api.post);
type Body = { items: Array<{ lessonId: string; patch: Record<string, unknown> }>; dryRun?: boolean; onClash?: string; versionName?: string; expectedClashing?: string[]; expectedParked?: string[] };
const bodies = () => post.mock.calls.map((call) => call[1] as Body);

function draw(kind: MassKind, lessons: MasterLesson[], over: Partial<React.ComponentProps<typeof MassEditDialog>> = {}) {
  const onApplied = vi.fn();
  const onOpenChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const props = { open: true, onOpenChange, kind, markedCount: lessons.length, lessons, lessonName: (entry: MasterLesson) => `Matte ${entry.id}`, lastDay: 5, onApplied, ...over };
  const view = render(<QueryClientProvider client={client}><MassEditDialog {...props} /></QueryClientProvider>);
  const again = (next: Partial<typeof props>) => view.rerender(<QueryClientProvider client={client}><MassEditDialog {...props} {...next} /></QueryClientProvider>);
  return { onApplied, onOpenChange, again };
}

beforeEach(() => {
  post.mockReset();
  for (const toast of Object.values(toasts)) toast.mockReset();
});

const scan = async () => {
  const axe = (await import("axe-core")).default;
  const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } }, runOnly: [...WCAG_AA_TAGS, "best-practice"] });
  return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")} (${violation.help})`);
};

describe("axe in the other kinds, in jsdom (names, roles, labels, ARIA; not colour)", () => {
  it.each(["room", "teacher", "park", "lock", "unlock"] as const)("%s, opened", async (kind) => {
    post.mockResolvedValue(answer({ dryRun: true, going: 2 }));
    draw(kind, [lesson("a", { isLocked: kind === "unlock", exemptFrom: kind === "unlock" ? ["FRAME"] : undefined }), lesson("b", { isLocked: kind === "unlock" })]);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(await scan()).toEqual([]);
  });

  it("Byt sal with an answer that has a clash", async () => {
    const user = userEvent.setup();
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 1, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "REFUSED", code: "MASTER_LESSON_REFUSED", message: "Salen är redan upptagen.", reasons: ["ROOM"] }] }));
    draw("room", [lesson("a"), lesson("b")]);
    await user.selectOptions(screen.getByLabelText("Sal"), "r2");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText(/1 går, 1 krock/);
    expect(await scan()).toEqual([]);
  });

  it("Lås with a problem", async () => {
    const user = userEvent.setup();
    post.mockRejectedValueOnce(new ApiError(409, "1 av 2 lektioner går och 1 krockar, så ingenting ändrades.", "MASS_EDIT_HAS_CLASHES", { going: 1, clashing: 1, choices: "Parkera ställer inte undan någon av dem. Välj att ändra de 1 som går och låta de 1 stå kvar som de är, eller avbryt." }));
    draw("lock", [lesson("a"), lesson("b")]);
    await user.click(screen.getByRole("button", { name: "Lås 2" }));
    await screen.findByText(/så ingenting ändrades/);
    expect(await scan()).toEqual([]);
  });
});

describe("the marked lessons change under an open dialog (a colleague moves one)", () => {
  it("drops the answer when what the page saw of a lesson has changed: the old answer is not the answer to what would be sent", async () => {
    const user = userEvent.setup();
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 2 }));
    const { again } = draw("room", [lesson("a"), lesson("b")]);
    await user.selectOptions(screen.getByLabelText("Sal"), "r2");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText(/2 går, inga krockar/);
    // A colleague has changed the room of lesson b meanwhile: the page reads the lessons again.
    again({ lessons: [lesson("a"), lesson("b", { roomId: "r2" })] });
    await waitFor(() => expect(screen.queryByText(/2 går, inga krockar/)).toBeNull());
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("keeps the answer when a field the request does not name changes (the gateway holds that: the write is held to the question)", async () => {
    const user = userEvent.setup();
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 2 }));
    const { again } = draw("room", [lesson("a"), lesson("b")]);
    await user.selectOptions(screen.getByLabelText("Sal"), "r2");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText(/2 går, inga krockar/);
    again({ lessons: [lesson("a"), lesson("b", { teacherId: "bo" })] });
    expect(screen.queryByText(/2 går, inga krockar/)).toBeTruthy();
  });
});

describe("a lesson a colleague has removed", () => {
  it("says it in the catalogue's sentence when the gateway answers MASS_EDIT_LESSON_GONE", async () => {
    const user = userEvent.setup();
    post.mockRejectedValueOnce(new ApiError(404, "2 av lektionerna finns inte längre: de har tagits bort, eller så är en ändring från en vecka redan ångrad. Ingenting ändrades. Markera lektionerna igen.", "MASS_EDIT_LESSON_GONE", { count: 2, lessonIds: "a,b" }));
    draw("lock", [lesson("a"), lesson("b")]);
    await user.click(screen.getByRole("button", { name: "Lås 2" }));
    expect(await screen.findByText(/En eller flera av de markerade lektionerna finns inte längre/)).toBeTruthy();
  });
});

describe("the write that is a question's answer to a lesson that the question refused for another reason", () => {
  it("sends expectedParked only with PARK, and the very ids the answer shows as parkable", async () => {
    const user = userEvent.setup();
    const refused: MassEditLesson[] = [
      { lessonId: "b", status: "REFUSED", code: "MASTER_LESSON_REFUSED", message: "Krock.", reasons: ["TEACHER"] },
      { lessonId: "c", status: "REFUSED", code: "MASTER_LESSON_REFUSED", message: "Ring.", reasons: ["TEACHER"], ring: true },
      { lessonId: "d", status: "REFUSED", code: "LESSON_CHANGED", message: "Ändrad.", reasons: [] },
    ];
    post.mockResolvedValueOnce(answer({ dryRun: true, going: 1, clashing: 3, lessons: [{ lessonId: "a", status: "APPLIED" }, ...refused] }));
    draw("shift", [lesson("a"), lesson("b"), lesson("c"), lesson("d")]);
    const days = screen.getByLabelText("Dagar");
    await user.clear(days);
    await user.type(days, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText(/1 går, 3 krockar/);
    post.mockResolvedValueOnce(answer({ going: 1, clashing: 3, parked: 1, lessons: [] }));
    await user.click(screen.getByRole("button", { name: /ställ undan resten/ }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(bodies()[1]).toMatchObject({ onClash: "PARK", expectedClashing: ["b", "c", "d"], expectedParked: ["b"] });
  });
});
