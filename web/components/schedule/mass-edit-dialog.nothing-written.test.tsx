import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import type { MassEditAnswer, MassEditLesson, MassKind } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { WCAG_AA_TAGS } from "@/lib/wcag-tags";
import { MassEditDialog } from "./mass-edit-dialog";

/* A write that wrote nothing because every lesson already stood as asked is told as that, with no Ångra of nothing (g564). */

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

describe("a write that wrote nothing because every lesson already stood as asked (versionId null, going > 0, undo [])", () => {
  it("says so and offers no Ångra: an undo of nothing would be a request with no lessons (a 400)", async () => {
    const user = userEvent.setup();
    post.mockResolvedValueOnce(answer({ versionId: null, going: 2, undo: [] }));
    const { onOpenChange, onApplied } = draw("lock", [lesson("a"), lesson("b")]);
    await user.click(screen.getByRole("button", { name: "Lås 2" }));
    await waitFor(() => expect(toasts.info).toHaveBeenCalledWith("Lektionerna stod redan som du bad om. Ingenting ändrades."));
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.warning).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onApplied).not.toHaveBeenCalled();
  });
});
