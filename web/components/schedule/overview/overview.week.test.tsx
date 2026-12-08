import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import { OverviewView, type OverviewViewProps } from "./overview";
import { buildOverview, OVERVIEW_DAYS } from "./overview-model";

/*
 * ÖVERSIKTEN (E8): the days it has a column for are the board's (grid: seven when a lesson is on a Saturday or a Sunday), so that no lesson the board shows is missing from the
 * overview.
 */

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id, academicYearId: "y1", subjectId: "ma", studentGroupId: "g00", teacherId: "t-anna", coTeacherId: null, roomId: "r1", dayOfWeek: 1, startTime: "08:00:00", endTime: "09:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], ...over,
  }) as MasterLesson;
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const toGrid = (l: MasterLesson): TimetableLesson => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: minutes(l.startTime), endMinutes: minutes(l.endTime), title: "Matematik", color: "#2563eb", locked: l.isLocked });
const names = { group: (id: string) => `Klass ${id.slice(1)}`, teacher: (id: string) => id, room: (id: string) => id };
const words = { day: (day: number) => String(day), locked: "låst", clash: "Krock", noTeacher: "Ingen lärare", noRoom: "Ingen sal" };
const wrap = (ui: React.ReactElement) => (
  <NextIntlClientProvider locale="sv" messages={sv}>
    {ui}
  </NextIntlClientProvider>
);
const props = (over: Partial<OverviewViewProps> = {}): OverviewViewProps => ({ lessons: [], toGrid, per: "group", names, selectedIds: new Set(), onOpen: vi.fn(), onToggleSelect: vi.fn(), ...over });

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => vi.unstubAllGlobals());

describe("the days of the overview", () => {
  it("are Monday to Friday for a school that has no lesson at a weekend", () => {
    const model = buildOverview({ lessons: [lesson("a"), lesson("b", { dayOfWeek: 5 })], toGrid, per: "group", names, words });
    expect(model.days).toBe(OVERVIEW_DAYS);
  });

  it("are the whole week for a school that has a lesson on a Saturday, and the lesson is in its class's row", () => {
    const model = buildOverview({ lessons: [lesson("a"), lesson("b", { dayOfWeek: 6 })], toGrid, per: "group", names, words });
    expect(model.days).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(model.rows.map((row) => row.bars.map((bar) => bar.id))).toEqual([["a", "b"]]);
  });

  it("is a column for each of them in the grid, said by aria-colcount, and a lesson on a Sunday is a block in the row", () => {
    render(wrap(<OverviewView {...props({ lessons: [lesson("a"), lesson("b", { dayOfWeek: 7 })] })} />));
    const grid = screen.getByRole("grid");
    expect(grid.getAttribute("aria-colcount")).toBe("8");
    expect(within(grid).getAllByRole("columnheader").map((header) => header.textContent?.replace(/\d+/g, "").trim())).toEqual(["Per klass", "Måndag", "Tisdag", "Onsdag", "Torsdag", "Fredag", "Lördag", "Söndag"]);
    expect(within(screen.getAllByRole("row")[1]!).getAllByRole("gridcell")).toHaveLength(7);
    expect(document.querySelector('[data-lesson-id="b"]')!.getAttribute("aria-label")).toMatch(/^Söndag 08:00–09:00/);
  });

  it("is the same in the list: the weekend's lessons are in it", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: /max-width: 639px/.test(query), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
    render(wrap(<OverviewView {...props({ lessons: [lesson("a"), lesson("b", { dayOfWeek: 6 })] })} />));
    expect(within(screen.getByRole("region", { name: "Översikt · Per klass" })).getAllByRole("heading", { level: 4 }).map((heading) => heading.textContent)).toEqual(["Måndag", "Lördag"]);
  });
});
