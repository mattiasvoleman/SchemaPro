import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import type { MassEditAnswer, MassEditLesson, MassKind } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { WCAG_AA_TAGS } from "@/lib/wcag-tags";
import { MassEditDialog } from "./mass-edit-dialog";

/* What the dialog of Lås and Lås upp says when the gateway refuses the write: the explanation, and none of the choices that a request told to cancel and a dialog that asked first have (g564). */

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

describe("what a refused lock says (the choices of a request that has none)", () => {
  it("a refused Lås must not tell the reader to choose between things the dialog does not offer", async () => {
    const user = userEvent.setup();
    const choices = "Parkera ställer inte undan någon av dem. Välj att ändra de 1 som går och låta de 1 stå kvar som de är, eller avbryt.";
    post.mockRejectedValueOnce(new ApiError(409, "1 av 2 lektioner går och 1 krockar, så ingenting ändrades. Först i listan: Klassen får ingen lunchrast på tisdag.", "MASS_EDIT_HAS_CLASHES", { going: 1, clashing: 1, choices }));
    draw("lock", [lesson("a"), lesson("b")]);
    await user.click(screen.getByRole("button", { name: "Lås 2" }));
    const text = await screen.findByText(/Klassen får ingen lunchrast/);
    expect(text.textContent).not.toContain("Välj att ändra");
  });
});
