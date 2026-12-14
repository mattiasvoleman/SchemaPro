import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import type { MassEditAnswer } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import { MassEditDialog } from "./mass-edit-dialog";

/*
 * A refused Lås is written without a question, and the gateway's 409 carries the first lesson's sentence in Swedish alone (U14). The dialog asks about the same lessons (dryRun) and says the
 * one that cannot in the reader's language, here Swedish, from its own code and params (the English twin: mass-edit-dialog.refused-lock-english.test.tsx).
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

const lesson = (id: string): MasterLesson => ({
  id,
  academicYearId: "y1",
  subjectId: "Ma",
  studentGroupId: "7A",
  teacherId: "anna",
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startTime: "11:00:00",
  endTime: "12:00:00",
  isLocked: false,
  isParked: false,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  extraGroupIds: [],
  studentIds: [],
});
const LESSONS = [lesson("a"), lesson("b")];
const SWEDISH = "1 av 2 lektioner går och 1 krockar, så ingenting ändrades. Först i listan: Klassen 7A får ingen lunchrast på måndag.";
const refusal = () => new ApiError(409, SWEDISH, "MASS_EDIT_HAS_CLASHES", { going: 1, clashing: 1 });
const asked: MassEditAnswer = {
  dryRun: true,
  onClash: "CANCEL",
  versionId: null,
  going: 1,
  clashing: 1,
  parked: 0,
  told: 0,
  undo: [],
  lessons: [
    {
      lessonId: "b",
      status: "REFUSED",
      code: "MASTER_LESSON_REFUSED",
      message: "Klassen 7A får ingen lunchrast på måndag.",
      reasons: ["LUNCH"],
      params: { reason: "LUNCH", noBreak: 1, className: "7A", day: 1, minutes: 30, windowStart: "11:00", windowEnd: "13:00" },
    },
  ],
};

const post = vi.mocked(api.post);

function draw() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MassEditDialog open onOpenChange={vi.fn()} kind="lock" markedCount={2} lessons={LESSONS} lessonName={(entry) => `Maths ${entry.id}`} lastDay={5} onApplied={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  post.mockReset();
});

describe("a refused lock, read in Swedish", () => {
  it("asks about the same lessons and says the one that cannot, with its reason, in Swedish from the dialog's own sentence (and not the gateway's)", async () => {
    post.mockRejectedValueOnce(refusal()).mockResolvedValueOnce(asked);
    draw();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Lås 2" }));

    const problem = await screen.findByText(/Inget ändrades: 1 lektion går inte att låsa\. Först i listan, Maths b: /);
    expect(problem.textContent).toContain("7A får ingen lunchrast på måndag");
    expect(problem.textContent).not.toContain("krockar");
    
    const [, written] = post.mock.calls[0]! as [string, { items: unknown[]; dryRun?: boolean }];
    const [, question] = post.mock.calls[1]! as [string, { items: unknown[]; dryRun?: boolean }];
    expect(question).toEqual({ items: written.items, dryRun: true });
  });

  it("keeps the gateway's sentence when the question cannot be had", async () => {
    post.mockRejectedValueOnce(refusal()).mockRejectedValueOnce(new ApiError(503, "x"));
    draw();

    await userEvent.setup().click(screen.getByRole("button", { name: "Lås 2" }));

    await waitFor(() => expect(screen.getByText(SWEDISH)).toBeInTheDocument());
  });
});
