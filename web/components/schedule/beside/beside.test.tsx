import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "../timetable-grid";
import { BesideView, type BesideViewProps } from "./beside";

// The grid is the page's own and heavy; what this module owes it is the lessons and the page's writes, so the grid is a recorder of the props it was given.
const grids: Array<Record<string, unknown>> = [];
vi.mock("../timetable-grid", () => ({
  TimetableGrid: (props: Record<string, unknown>) => {
    grids.push(props);
    return <div data-testid="grid" data-lessons={(props.lessons as TimetableLesson[]).map((l) => l.id).join(",")} />;
  },
}));

/*
 * VYN BREDVID (E8): three weeks, the board's own grid for each, and nothing of its own to write with.
 */

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id,
    academicYearId: "y1",
    subjectId: "ma",
    studentGroupId: "g7a",
    teacherId: "t-anna",
    coTeacherId: null,
    roomId: "r1",
    dayOfWeek: 1,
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
  }) as MasterLesson;

const followed = lesson("a");
const lessons = [followed, lesson("b", { teacherId: "t-bo", roomId: "r2" }), lesson("c", { studentGroupId: "g8a", roomId: "r2" }), lesson("d", { studentGroupId: "g8a", teacherId: "t-bo" })];
const names = { group: (id: string) => ({ g7a: "7A", g8a: "8A" })[id], teacher: (id: string) => ({ "t-anna": "A. Ek", "t-bo": "B. Lind" })[id], room: (id: string) => ({ r1: "A12", r2: "B3" })[id] };
const drawn = (these: MasterLesson[]): TimetableLesson[] => these.map((l) => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: 480, endMinutes: 540, title: "Mat", color: "#2563eb" }));

const props = (over: Partial<BesideViewProps> = {}): BesideViewProps => ({
  lesson: followed,
  lessons,
  drawn,
  names,
  title: "Matematik · 7A · A. Ek · A12",
  editable: true,
  selectedIds: new Set<string>(),
  grid: {
    onLessonCommand: vi.fn(),
    onLessonClick: vi.fn(),
    onLessonChange: vi.fn(),
    validateChange: vi.fn(() => true),
    onInvalidDrop: vi.fn(),
    onDropOutside: vi.fn(),
    onToggleSelect: vi.fn(),
  },
  onClose: vi.fn(),
  ...over,
});
const show = (over: Partial<BesideViewProps> = {}) => {
  grids.length = 0;
  const p = props(over);
  const view = render(
    <NextIntlClientProvider locale="sv" messages={sv as never}>
      <BesideView {...p} />
    </NextIntlClientProvider>,
  );
  return { p, ...view };
};

describe("BesideView", () => {
  it("draws the class, the teacher and the room of the lesson as a week each, named as the page names them", () => {
    show();
    const region = screen.getByRole("complementary", { name: "Vyn bredvid" });
    expect(within(region).getByRole("heading", { level: 2 })).toHaveTextContent("Bredvid: Matematik · 7A · A. Ek · A12");
    const headings = within(region).getAllByRole("heading", { level: 3 }).map((h) => h.textContent ?? "");
    expect(headings).toHaveLength(3);
    expect(headings[0]).toMatch(/^Klass 7A/);
    expect(headings[1]).toMatch(/^Lärare A\. Ek/);
    expect(headings[2]).toMatch(/^Sal A12/);
    expect(screen.getAllByTestId("grid").map((grid) => grid.getAttribute("data-lessons"))).toEqual(["a,b", "a,c", "a,d"]);
  });

  it("gives each grid the board's own mode and the second-grid property, and no empty-slot click of its own", () => {
    show();
    expect(grids).toHaveLength(3);
    for (const grid of grids) {
      expect(grid.board).toBe(true);
      expect(grid.companion).toBe(true);
      expect(grid.editable).toBe(true);
      expect(grid.onSlotClick).toBeUndefined();
    }
  });

  it("gives each grid the page's own functions, not copies: a move here is the board's write", () => {
    const { p } = show();
    for (const grid of grids) {
      expect(grid.onLessonChange).toBe(p.grid.onLessonChange);
      expect(grid.validateChange).toBe(p.grid.validateChange);
      expect(grid.onInvalidDrop).toBe(p.grid.onInvalidDrop);
      expect(grid.onDropOutside).toBe(p.grid.onDropOutside);
      expect(grid.onLessonCommand).toBe(p.grid.onLessonCommand);
      expect(grid.onLessonClick).toBe(p.grid.onLessonClick);
      expect(grid.onToggleSelect).toBe(p.grid.onToggleSelect);
    }
  });

  it("marks the followed lesson in every week, with the ones that are ticked on the board", () => {
    show({ selectedIds: new Set(["c"]) });
    for (const grid of grids) expect([...(grid.selectedIds as Set<string>)].sort()).toEqual(["a", "c"]);
  });

  it("is not editable for a reader, in every week", () => {
    show({ editable: false });
    for (const grid of grids) expect(grid.editable).toBe(false);
  });

  it("closes with its button", async () => {
    const { p } = show();
    await userEvent.click(screen.getByRole("button", { name: "Stäng" }));
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it("draws the lessons of a week as the board draws them: through the page's own function", () => {
    const seen: string[][] = [];
    show({ drawn: (these) => (seen.push(these.map((l) => l.id)), drawn(these)) });
    expect(seen).toEqual([["a", "b"], ["a", "c"], ["a", "d"]]);
  });
});
