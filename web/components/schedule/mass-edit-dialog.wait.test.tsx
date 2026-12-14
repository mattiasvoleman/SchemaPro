import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MasterLesson } from "@/lib/types";

/**
 * A refused row is said from the table of codes (K2d), and the answer of the question is a 200, which lib/api.ts holds back for nothing: the dialog draws again when the
 * table comes (lib/use-problem-codes.ts). mass-edit-dialog.test.tsx has the table at once (vitest.setup.ts asks for it); this starts without it.
 */
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});
const post = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api: { post } }));

const lesson = (id: string): MasterLesson =>
  ({ id, academicYearId: "y1", subjectId: "Ma", studentGroupId: "7A", teacherId: "anna", coTeacherId: null, roomId: null, dayOfWeek: 2, startTime: "08:00:00", endTime: "09:00:00", isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [] }) as MasterLesson;

describe("MassEditDialog and the table of codes", () => {
  beforeEach(() => {
    vi.resetModules();
    post.mockReset();
  });
  afterEach(() => {
    vi.doUnmock("@/lib/problem-codes");
  });

  it("says the catalogue's sentence of a refused row when the table comes after the answer", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.doMock("@/lib/problem-codes", async () => {
      await held;
      return vi.importActual("@/lib/problem-codes");
    });
    post.mockResolvedValue({ dryRun: true, onClash: "CANCEL", versionId: null, going: 0, clashing: 1, parked: 0, told: 0, undo: [], lessons: [{ lessonId: "a", status: "REFUSED", code: "LESSON_CHANGED", message: "Gatewayens svenska." }] });
    const { MassEditDialog } = await import("./mass-edit-dialog");
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MassEditDialog open onOpenChange={vi.fn()} kind="shift" lessons={[lesson("a")]} markedCount={1} lessonName={() => "7A · Ma"} lastDay={5} onApplied={vi.fn()} />
      </QueryClientProvider>,
    );

    await user.clear(screen.getByRole("spinbutton", { name: /dagar/i }));
    await user.type(screen.getByRole("spinbutton", { name: /dagar/i }), "1");
    await user.click(screen.getByRole("button", { name: "Pröva" }));
    expect(await screen.findByText(/Gatewayens svenska\./)).toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.getByText(/Lektionen har ändrats av någon annan sedan sidan läste den/)).toBeInTheDocument());
    expect(screen.queryByText(/Gatewayens svenska/)).not.toBeInTheDocument();
  });
});
