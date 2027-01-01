import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import { DirectReachDeclined } from "@/lib/direct-reach";
import { MASS_EDIT_RING_SENTENCE, type MassEditAnswer, type MassEditLesson } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { WCAG_AA_TAGS } from "@/lib/wcag-tags";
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
      <MassEditDialog open onOpenChange={onOpenChange} kind="shift" markedCount={LESSONS.length} lessons={LESSONS} lessonName={(entry) => `Matte ${entry.id}`} lastDay={5} onApplied={onApplied} {...over} />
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


const goingAll = () => answer({ going: 2, clashing: 0, lessons: [{ lessonId: "a", status: "APPLIED" }, { lessonId: "b", status: "APPLIED" }] });

/*
 * g553: axe over the dialog in each of its modes, in jsdom. The browser gate (web/e2e/a11y-app.spec.ts) does not open the selection bar, and the smoke spec of Flytta runs axe in a
 * browser for the dialog with an answer; this one is cheap, runs in every unit run, and holds what jsdom can hold: names, roles, labels, ARIA. It does not hold colour contrast or
 * layout, which only a browser can.
 */
describe("Flytta: axe in each mode of the dialog", () => {
  const scan = async () => {
    const axe = (await import("axe-core")).default;
    const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } }, runOnly: [...WCAG_AA_TAGS, "best-practice"] });
    return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")} (${violation.help})`);
  };
  const asked = async (user: ReturnType<typeof userEvent.setup>, question: MassEditAnswer) => {
    post.mockResolvedValueOnce(question);
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByText(/går, /);
  };

  it("with nothing asked yet", async () => {
    draw();
    expect(await scan()).toEqual([]);
  });

  it("with lessons that the shift takes out of the week", async () => {
    const user = userEvent.setup();
    draw({ lessons: [lesson("a"), lesson("fri", { dayOfWeek: 5 })] });
    await shiftBy(user, "1");
    expect(await scan()).toEqual([]);
  });

  it("with an answer, a clash and a ring", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, answer({ going: 1, clashing: 1, lessons: [{ lessonId: "a", status: "APPLIED" }, clash("b", { ring: true, message: `Krock. ${MASS_EDIT_RING_SENTENCE}` })] }));
    expect(await scan()).toEqual([]);
  });

  it("with a problem", async () => {
    const user = userEvent.setup();
    draw();
    post.mockRejectedValueOnce(new ApiError(409, "Grundschemat skrivs om just nu. Försök igen om en stund.", "SCHEDULE_BUSY"));
    await shiftBy(user, "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    await screen.findByRole("alert");
    expect(await scan()).toEqual([]);
  });

  it("with a write on its way", async () => {
    const user = userEvent.setup();
    draw();
    await asked(user, goingAll());
    post.mockImplementationOnce(() => new Promise(() => undefined));
    await user.click(screen.getByRole("button", { name: "Flytta 2" }));
    expect(await scan()).toEqual([]);
  });
});
