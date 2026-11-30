import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MASS_EDIT_MAX_LOCK_UNITS } from "@/lib/mass-edit";
import type { MasterLesson } from "@/lib/types";
import type { ScheduleHistory } from "@/lib/use-schedule-history";
import { SelectionBar } from "./selection-bar";

/* The dialog of a lock stays open when the block of the marked lessons grows to exactly what a request holds, and is shut by one unit more (g564). */
vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("./mass-edit-dialog", () => ({ MassEditDialog: (props: Record<string, unknown>) => <div data-testid="mass-dialog" data-open={String(props["open"])} /> }));

const lesson = (id: string): MasterLesson => ({
  id, academicYearId: "y1", subjectId: "Ma", studentGroupId: "7A", teacherId: "anna", coTeacherId: null, roomId: null, dayOfWeek: 2, startTime: "08:00:00", endTime: "09:00:00",
  isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [],
});
const many = (count: number) => Array.from({ length: count }, (_, index) => lesson(`l${index}`));

describe("the dialog of a lock when the block grows under it", () => {
  it("stays open at exactly the units a request holds, and is shut by one more", async () => {
    let block = many(5);
    const bar = () => (
      <SelectionBar
        shown
        selectedLessons={(whole) => (whole ? block : many(1))}
        deleteLesson={{} as never}
        createLesson={{} as never}
        history={{ push: vi.fn(), clear: vi.fn() } as unknown as ScheduleHistory}
        showError={vi.fn()}
        onClear={vi.fn()}
        deleteIcon={null}
      />
    );
    const view = render(bar());
    fireEvent.click(screen.getByRole("button", { name: "Lås" }));
    expect(await screen.findByTestId("mass-dialog")).toHaveAttribute("data-open", "true");
    block = many(MASS_EDIT_MAX_LOCK_UNITS);
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "true");
    block = many(MASS_EDIT_MAX_LOCK_UNITS + 1);
    view.rerender(bar());
    expect(screen.getByTestId("mass-dialog")).toHaveAttribute("data-open", "false");
  });
});
