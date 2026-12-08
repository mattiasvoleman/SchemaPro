import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import { OverviewView } from "./overview";

/*
 * ÖVERSIKTEN (E8): a block is a few pixels wide and says its subject's first letter. What a reader who hovers it is told is the whole sentence the block says to a screen reader: its day
 * and time, its lesson, what stands with it, and its marks (the weeks it runs, locked, a clash), not the subject and the teacher alone.
 */
const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id, academicYearId: "y1", subjectId: "ma", studentGroupId: "g00", teacherId: "t-anna", coTeacherId: null, roomId: "r1", dayOfWeek: 2, startTime: "08:00:00", endTime: "09:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], ...over,
  }) as MasterLesson;
const toGrid = (l: MasterLesson): TimetableLesson => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: 480, endMinutes: 540, title: "Matematik", color: "#2563eb", locked: l.isLocked, recurrenceNote: l.recurrence === "ODD_WEEKS" ? "udda" : l.startDate ? "period" : undefined });
const names = { group: (id: string) => `Klass ${id.slice(1)}`, teacher: (id: string) => id, room: (id: string) => id };

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => vi.unstubAllGlobals());

describe("what a block says when it is hovered", () => {
  it("is the sentence it says to a screen reader: the day and the time, the lesson, what stands with it and its marks", () => {
    render(
      <NextIntlClientProvider locale="sv" messages={sv}>
        <OverviewView lessons={[lesson("odd", { recurrence: "ODD_WEEKS", isLocked: true }), lesson("period", { dayOfWeek: 3, startDate: "2026-09-01" })]} toGrid={toGrid} per="group" names={names} selectedIds={new Set()} onToggleSelect={vi.fn()} />
      </NextIntlClientProvider>,
    );
    const odd = document.querySelector<HTMLElement>('[data-lesson-id="odd"]')!;
    expect(odd.title).toBe("Tisdag 08:00–09:00, Matematik, t-anna · r1, udda, låst");
    expect(odd.title).toBe(odd.getAttribute("aria-label"));
    expect(document.querySelector<HTMLElement>('[data-lesson-id="period"]')!.title).toContain("period");
  });
});
