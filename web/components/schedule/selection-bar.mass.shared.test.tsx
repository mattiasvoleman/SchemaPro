import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MasterLesson } from "@/lib/types";
import type { ScheduleHistory } from "@/lib/use-schedule-history";
import { SelectionBar } from "./selection-bar";

/**
 * Two kinds that take the same number of lessons share one sentence on the bar, and a kind that takes another number has its own (the bar groups the kinds that are off by the number they take).
 * The caps of the gateway are all different now (14, 19, 17 and 15: mass-edit.dto.ts), so this holds the grouping with caps where a flytt and a parking take the same, which they did (16 and 16)
 * and may again when E7a's way A raises the caps. The real caps are held by selection-bar.mass.test.tsx.
 */

vi.mock("next-intl", async () => {
  const { createTranslator } = await import("use-intl");
  const sv = (await import("@/messages/sv.json")).default;
  return {
    useLocale: () => "sv",
    useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace: namespace as never }),
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock("./mass-edit-dialog", () => ({ MassEditDialog: () => null }));
vi.mock("@/lib/mass-edit", async (original) => ({ ...(await original<typeof import("@/lib/mass-edit")>()), MASS_EDIT_CAPS: { shift: 14, room: 19, teacher: 17, park: 14 } }));

const lesson = (id: string): MasterLesson => ({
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
});
const many = (count: number) => Array.from({ length: count }, (_, index) => lesson(`l${index}`));

describe("the bar's sentences for the kinds that are off", () => {
  it("says one sentence for the kinds that take the same number, and one for the others, when the marked lessons are more than several kinds take", () => {
    const marked = many(18);
    render(
      <SelectionBar
        shown
        selectedLessons={() => marked}
        deleteLesson={{ mutateAsync: vi.fn() } as never}
        createLesson={{ mutateAsync: vi.fn() } as never}
        history={{ push: vi.fn(), clear: vi.fn() } as unknown as ScheduleHistory}
        showError={vi.fn()}
        onClear={vi.fn()}
        deleteIcon={null}
      />,
    );
    // 18: Flytta and Parkera take 14, Byt lärare 17 and Byt sal 19.
    const both = screen.getByText("Flytta och Parkera gäller högst 14 lektioner åt gången. Rensa några först.");
    const teacher = screen.getByText("Byt lärare gäller högst 17 lektioner åt gången. Rensa några först.");
    for (const name of ["Flytta", "Parkera"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
      expect(screen.getByRole("button", { name })).toHaveAccessibleDescription(both.textContent!);
    }
    expect(screen.getByRole("button", { name: "Byt lärare" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Byt lärare" })).toHaveAccessibleDescription(teacher.textContent!);
    expect(screen.getByRole("button", { name: "Byt sal" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Lås" })).toBeEnabled();
  });
});
