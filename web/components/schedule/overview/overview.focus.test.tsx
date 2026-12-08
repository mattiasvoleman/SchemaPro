import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import { OverviewView, type OverviewViewProps } from "./overview";

/*
 * ÖVERSIKTEN (E8): the focus stays on a block when the lessons are made again under the reader (a colleague's change lands, the reader's own save comes back), and a key that was
 * sent to a block the data took away does not wait for a block that turns up there later.
 */

const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id, academicYearId: "y1", subjectId: "ma", studentGroupId: "g00", teacherId: "t-anna", coTeacherId: null, roomId: "r1", dayOfWeek: 1, startTime: "08:00:00", endTime: "09:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], ...over,
  }) as MasterLesson;
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const toGrid = (l: MasterLesson): TimetableLesson => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: minutes(l.startTime), endMinutes: minutes(l.endTime), title: l.subjectId === "ma" ? "Matematik" : "Svenska", color: "#2563eb", locked: l.isLocked });
const names = { group: (id: string) => `Klass ${id.slice(1)}`, teacher: (id: string) => id, room: (id: string) => id };
const wrap = (ui: React.ReactElement) => (
  <NextIntlClientProvider locale="sv" messages={sv}>
    {ui}
  </NextIntlClientProvider>
);
const props = (over: Partial<OverviewViewProps> = {}): OverviewViewProps => ({ lessons: [], toGrid, per: "group", names, selectedIds: new Set(), onOpen: vi.fn(), onToggleSelect: vi.fn(), ...over });
const barOf = (row: number, index = 0) => document.querySelector<HTMLElement>(`[data-r="${row}"][data-i="${index}"]`);
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`);

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => vi.unstubAllGlobals());

const a = lesson("a", { startTime: "08:00:00", endTime: "09:00:00" });
const b = lesson("b", { startTime: "09:00:00", endTime: "10:00:00" });
const c = lesson("c", { startTime: "10:00:00", endTime: "11:00:00" });

describe("the focus when the lessons are made again under the reader", () => {
  it("stays on a block when a block before it in its row is taken away", async () => {
    const view = render(wrap(<OverviewView {...props({ lessons: [a, b, c] })} />));
    byId("c")!.focus();
    await act(async () => view.rerender(wrap(<OverviewView {...props({ lessons: [a, c] })} />)));
    expect(document.activeElement).toBe(byId("c"));
  });

  it("stays on a block whose lesson is changed where it stands", async () => {
    const view = render(wrap(<OverviewView {...props({ lessons: [a, b, c] })} />));
    byId("b")!.focus();
    await act(async () => view.rerender(wrap(<OverviewView {...props({ lessons: [a, { ...b, subjectId: "sv" }, c] })} />)));
    expect(document.activeElement).toBe(byId("b"));
    expect(byId("b")!.getAttribute("aria-label")).toContain("Svenska");
  });

  it("stays on a block whose lesson another lesson of its row is added before", async () => {
    const view = render(wrap(<OverviewView {...props({ lessons: [b, c] })} />));
    byId("c")!.focus();
    await act(async () => view.rerender(wrap(<OverviewView {...props({ lessons: [a, b, c] })} />)));
    expect(document.activeElement).toBe(byId("c"));
    // and it is the block in the tab order, in the place it now has
    expect(byId("c")!.tabIndex).toBe(0);
  });

  it("stays on a block that the reader moved to a later time in the same day (after the editor is closed)", async () => {
    const view = render(wrap(<OverviewView {...props({ lessons: [a, b, c] })} />));
    byId("a")!.focus();
    await act(async () => view.rerender(wrap(<OverviewView {...props({ lessons: [{ ...a, startTime: "11:00:00", endTime: "12:00:00" }, b, c] })} />)));
    expect(document.activeElement).toBe(byId("a"));
  });

  it("puts the tab stop on the first block of the new rows when the choice of class, teacher or room is changed", async () => {
    const many = Array.from({ length: 30 }, (_unused, index) => lesson(`l${index}`, { studentGroupId: `g${String(index).padStart(2, "0")}`, teacherId: `t${String(index).padStart(2, "0")}` }));
    const view = render(wrap(<OverviewView {...props({ lessons: many })} />));
    await act(async () => barOf(20)!.focus());
    expect(barOf(20)!.tabIndex).toBe(0);
    await act(async () => view.rerender(wrap(<OverviewView {...props({ lessons: many, per: "teacher" })} />)));
    const stops = [...document.querySelectorAll<HTMLElement>("[data-lesson-id]")].filter((bar) => bar.tabIndex === 0);
    expect(stops.map((bar) => bar.dataset.r)).toEqual(["0"]);
  });
});

describe("a key sent to a block that is not there", () => {
  it("does not take the focus later, when a block turns up at that place", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const many = Array.from({ length: 60 }, (_unused, index) => lesson(`l${index}`, { studentGroupId: `g${String(index).padStart(2, "0")}` }));
    const user = userEvent.setup();
    const view = render(wrap(<OverviewView {...props({ lessons: many })} />));
    barOf(0)!.focus();
    // Ctrl+End asks for the last row, and in the same breath the lessons are made again without it: the key's target is gone before it is drawn.
    await act(async () => {
      byId("l0")!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true }));
      view.rerender(wrap(<OverviewView {...props({ lessons: many.slice(0, 30) })} />));
    });
    barOf(3)!.focus();
    await act(async () => view.rerender(wrap(<OverviewView {...props({ lessons: many })} />)));
    await user.keyboard("{ArrowRight}");
    expect((document.activeElement as HTMLElement).dataset.r).toBe("3");
  });
});
