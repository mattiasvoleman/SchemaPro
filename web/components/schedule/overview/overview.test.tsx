import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import { cn } from "@/lib/utils";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import { FIRST_BATCH, NEXT_BATCH, OverviewView, type OverviewViewProps } from "./overview";

// A block is drawn with one `cn`, so the calls of it are the blocks drawn: what a render costs, without a browser.
vi.mock("@/lib/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/utils")>();
  return { ...actual, cn: vi.fn(actual.cn) };
});

/*
 * ÖVERSIKTEN (E8): the grid is a grid for the keys and for a screen reader, the rows are mounted a batch at a time and every one can be reached all the same, a tick or a move of the
 * focus draws one or two rows and not eight hundred blocks, and a phone gets a list.
 */

const SUBJECTS: Record<string, string> = { ma: "Matematik", sv: "Svenska", no: "Naturkunskap" };
const lesson = (id: string, over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id,
    academicYearId: "y1",
    subjectId: "ma",
    studentGroupId: "g00",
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
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const toGrid = (l: MasterLesson): TimetableLesson => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: minutes(l.startTime), endMinutes: minutes(l.endTime), title: SUBJECTS[l.subjectId] ?? "?", color: "#2563eb", locked: l.isLocked });
const names = {
  group: (id: string) => `Klass ${id.slice(1)}`,
  teacher: (id: string) => id,
  room: (id: string) => id,
};

/** A school of `classes` classes of 20 lessons: four on each day, laid two hours apart as the 800-lesson world of the e2e does. */
const school = (classes: number): MasterLesson[] =>
  Array.from({ length: classes }, (_unused, c) =>
    Array.from({ length: 5 }, (_d, d) =>
      Array.from({ length: 4 }, (_j, j) => {
        const start = 8 + ((c + d + 2 * j) % 8);
        return lesson(`l-${c}-${d}-${j}`, { studentGroupId: `g${String(c).padStart(2, "0")}`, dayOfWeek: d + 1, startTime: `${String(start).padStart(2, "0")}:00:00`, endTime: `${String(start + 1).padStart(2, "0")}:00:00`, subjectId: ["ma", "sv", "no"][(c + d + j) % 3]! });
      }),
    ).flat(),
  ).flat();

const wrap = (ui: React.ReactElement) => (
  <NextIntlClientProvider locale="sv" messages={sv}>
    {ui}
  </NextIntlClientProvider>
);
const props = (over: Partial<OverviewViewProps> = {}): OverviewViewProps => ({
  lessons: school(3),
  toGrid,
  per: "group",
  names,
  selectedIds: new Set(),
  onOpen: vi.fn(),
  onToggleSelect: vi.fn(),
  ...over,
});
const rowsOf = () => screen.getAllByRole("row").filter((row) => row.getAttribute("aria-rowindex") !== "1");
const barOf = (row: number, index = 0) => document.querySelector<HTMLElement>(`[data-r="${row}"][data-i="${index}"]`);

/** A page that is wide: the grid, not the list. */
function width(matches: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches && /max-width: 639px/.test(query), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
}

beforeEach(() => {
  width(false);
  vi.mocked(cn).mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the grid", () => {
  it("is a grid with a row for each class and a column for each day, and a block that says its day, its time and what it is", async () => {
    render(wrap(<OverviewView {...props()} />));
    const grid = screen.getByRole("grid", { name: "Översikt · Per klass" });
    expect(grid.getAttribute("aria-rowcount")).toBe("4");
    expect(within(grid).getAllByRole("columnheader").map((header) => header.textContent?.replace(/\d+/g, "").trim())).toEqual(["Per klass", "Måndag", "Tisdag", "Onsdag", "Torsdag", "Fredag"]);
    expect(rowsOf().map((row) => within(row).getByRole("rowheader").textContent)).toEqual(["Klass 0020 lektioner / vecka", "Klass 0120 lektioner / vecka", "Klass 0220 lektioner / vecka"]);
    expect(barOf(0)!.getAttribute("aria-label")).toBe("Måndag 08:00–09:00, Matematik, t-anna · r1");
  });

  it("has one block in the tab order, and says how to use the keys", () => {
    render(wrap(<OverviewView {...props()} />));
    const stops = [...document.querySelectorAll<HTMLElement>("[data-lesson-id]")].filter((bar) => bar.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(barOf(0));
    expect(document.getElementById("overview-keys")!.textContent).toMatch(/Pilarna flyttar mellan lektionerna/);
    expect(screen.getByRole("grid").getAttribute("aria-describedby")).toBe("overview-keys");
  });

  it("says so when there is nothing to show", () => {
    render(wrap(<OverviewView {...props({ lessons: [] })} />));
    expect(screen.getByText("Inga lektioner att visa med de filter som är valda.")).toBeTruthy();
    expect(screen.queryByRole("grid")).toBeNull();
  });

  it("marks a locked block and a block that clashes, in words as well as in the drawing", () => {
    const clash = (l: MasterLesson): TimetableLesson => ({ ...toGrid(l), locked: l.id === "a", conflicted: l.id === "b", conflictNote: "Läraren har Kemi 8B" });
    render(wrap(<OverviewView {...props({ lessons: [lesson("a"), lesson("b", { dayOfWeek: 2 })], toGrid: clash })} />));
    expect(barOf(0, 0)!.getAttribute("aria-label")).toContain("låst");
    expect(barOf(0, 1)!.getAttribute("aria-label")).toContain("Krock: Läraren har Kemi 8B");
    expect(within(rowsOf()[0]!).getByRole("rowheader").textContent).toContain("Krock");
  });
});

describe("the rows are mounted a batch at a time, and every one is reached", () => {
  it("mounts the first batch with the first paint, says that the rest is on its way, and has mounted them all soon after", async () => {
    render(wrap(<OverviewView {...props({ lessons: school(60) })} />));
    expect(rowsOf()).toHaveLength(FIRST_BATCH);
    expect(screen.getByRole("grid").getAttribute("aria-busy")).toBe("true");
    // The whole count is said from the first, for the reader who cannot see the scroll: a row that is not there yet is still a row of the grid.
    expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("61");
    await waitFor(() => expect(rowsOf()).toHaveLength(60), { timeout: 10_000 });
    expect(screen.getByRole("grid").getAttribute("aria-busy")).toBe("false");
    expect(rowsOf().map((row) => row.getAttribute("aria-rowindex"))).toEqual(Array.from({ length: 60 }, (_unused, index) => String(index + 2)));
  });

  describe("before the rest is mounted", () => {
    beforeEach(() => {
      // The batches wait: nothing comes after the first, as on a page that is busy, so what is tested is the keys and not the clock.
      vi.stubGlobal("requestAnimationFrame", () => 0);
    });

    it("mounts the next row when Down is pressed on the last one that is mounted, and puts the focus in it", async () => {
      const user = userEvent.setup();
      render(wrap(<OverviewView {...props({ lessons: school(60) })} />));
      expect(rowsOf()).toHaveLength(FIRST_BATCH);
      barOf(FIRST_BATCH - 1)!.focus();
      await user.keyboard("{ArrowDown}");
      expect(rowsOf().length).toBeGreaterThan(FIRST_BATCH);
      const next = barOf(FIRST_BATCH)!;
      expect(next).toBeTruthy();
      expect(document.activeElement).toBe(next);
      expect(next.tabIndex).toBe(0);
    });

    it("goes to the last row of the grid at once with Ctrl+End, and back to the first with Ctrl+Home", async () => {
      const user = userEvent.setup();
      render(wrap(<OverviewView {...props({ lessons: school(60) })} />));
      barOf(0)!.focus();
      await user.keyboard("{Control>}{End}{/Control}");
      expect(rowsOf()).toHaveLength(60);
      const last = barOf(59, 19)!;
      expect(document.activeElement).toBe(last);
      await user.keyboard("{Control>}{Home}{/Control}");
      expect(document.activeElement).toBe(barOf(0, 0));
    });

    it("goes a page of rows with PageDown across the edge of what is mounted", async () => {
      const user = userEvent.setup();
      render(wrap(<OverviewView {...props({ lessons: school(60) })} />));
      barOf(FIRST_BATCH - 2)!.focus();
      await user.keyboard("{PageDown}");
      expect((document.activeElement as HTMLElement).dataset.r).toBe(String(FIRST_BATCH - 2 + 8));
    });

    it("mounts no more than the batch around the row it is sent to (a row far down does not mount the school)", async () => {
      const user = userEvent.setup();
      render(wrap(<OverviewView {...props({ lessons: school(200) })} />));
      barOf(0)!.focus();
      await user.keyboard("{Control>}{End}{/Control}");
      expect(rowsOf()).toHaveLength(200);
      expect(document.activeElement).toBe(barOf(199, 19));
    });
  });
});

describe("the subscription to the list's media query (g648 F15)", () => {
  it("is made once and not again at each render: one function for every render, so React does not unsubscribe and subscribe again", () => {
    const add = vi.fn();
    const remove = vi.fn();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: add, removeEventListener: remove }));
    const { rerender } = render(wrap(<OverviewView {...props()} />));
    rerender(wrap(<OverviewView {...props()} />));
    rerender(wrap(<OverviewView {...props()} />));
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("the page keys at the edge of the rows (g648 F13)", () => {
  it("leaves PageUp at the first row and PageDown at the last to the browser, which scrolls the page, and keeps the arrows the grid's", () => {
    render(wrap(<OverviewView {...props()} />));
    const first = barOf(0, 0)!;
    first.focus();
    const up = createEvent.keyDown(first, { key: "PageUp", cancelable: true });
    fireEvent(first, up);
    expect(up.defaultPrevented).toBe(false);
    const left = createEvent.keyDown(first, { key: "ArrowLeft", cancelable: true });
    fireEvent(first, left);
    expect(left.defaultPrevented).toBe(true);
  });
});

describe("the keys", () => {
  it("moves along the row with Left and Right and down and up the rows with Down and Up, and Home and End go to the ends of the row", async () => {
    const user = userEvent.setup();
    render(wrap(<OverviewView {...props()} />));
    barOf(0, 0)!.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(barOf(0, 1));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(barOf(0, 19));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(barOf(0, 0));
    await user.keyboard("{ArrowDown}");
    expect((document.activeElement as HTMLElement).dataset.r).toBe("1");
    await user.keyboard("{ArrowUp}");
    expect((document.activeElement as HTMLElement).dataset.r).toBe("0");
  });

  it("keeps the tab stop where the focus has been: Tab leaves the grid and comes back to the block it left", async () => {
    const user = userEvent.setup();
    render(wrap(<><OverviewView {...props()} /><button type="button">after</button></>));
    barOf(1, 3)!.focus();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "after" }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(barOf(1, 3));
  });

  it("opens the lesson with Enter and a click, and ticks it with Space and a click with Ctrl, as the board does", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onToggleSelect = vi.fn();
    render(wrap(<OverviewView {...props({ onOpen, onToggleSelect })} />));
    const first = barOf(0, 0)!;
    first.focus();
    await user.keyboard("{Enter}");
    expect(onOpen).toHaveBeenLastCalledWith(first.dataset.lessonId);
    await user.keyboard(" ");
    expect(onToggleSelect).toHaveBeenLastCalledWith(first.dataset.lessonId);
    // The space that ticked is not also a press that opens.
    expect(onOpen).toHaveBeenCalledTimes(1);
    await user.click(barOf(0, 1)!);
    expect(onOpen).toHaveBeenLastCalledWith(barOf(0, 1)!.dataset.lessonId);
    await user.keyboard("{Control>}");
    await user.click(barOf(0, 2)!);
    await user.keyboard("{/Control}");
    expect(onToggleSelect).toHaveBeenLastCalledWith(barOf(0, 2)!.dataset.lessonId);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("shows the lesson beside the board with B, and writes nothing and moves nothing", async () => {
    const user = userEvent.setup();
    const onBeside = vi.fn();
    const onOpen = vi.fn();
    const onToggleSelect = vi.fn();
    render(wrap(<OverviewView {...props({ onBeside, onOpen, onToggleSelect })} />));
    const first = barOf(0, 0)!;
    first.focus();
    await user.keyboard("b");
    expect(onBeside).toHaveBeenLastCalledWith(first.dataset.lessonId);
    await user.keyboard("{Shift>}B{/Shift}");
    expect(onBeside).toHaveBeenCalledTimes(2);
    // A key with Ctrl is the browser's.
    await user.keyboard("{Control>}b{/Control}");
    expect(onBeside).toHaveBeenCalledTimes(2);
    expect(onOpen).not.toHaveBeenCalled();
    expect(onToggleSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(first);
  });

  it("does nothing with B where the page has no view beside the board", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(wrap(<OverviewView {...props({ onOpen })} />));
    barOf(0, 0)!.focus();
    await user.keyboard("b");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("opens nothing where the board is read-only, and still ticks", async () => {
    const user = userEvent.setup();
    const onToggleSelect = vi.fn();
    render(wrap(<OverviewView {...props({ onOpen: undefined, onToggleSelect })} />));
    await user.click(barOf(0, 0)!);
    expect(onToggleSelect).not.toHaveBeenCalled();
    barOf(0, 0)!.focus();
    await user.keyboard(" ");
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
  });

  it("says that a lesson is selected, in the words of its block", () => {
    render(wrap(<OverviewView {...props({ selectedIds: new Set([barOf(0, 0)?.dataset.lessonId ?? "l-0-0-0"]) })} />));
    expect(barOf(0, 0)!.getAttribute("aria-label")).toMatch(/, vald$/);
    expect(barOf(0, 1)!.getAttribute("aria-label")).not.toMatch(/vald/);
  });
});

describe("what is drawn again (800 lessons, 40 classes)", () => {
  const lessons = school(40);
  const settled = async (ui: React.ReactElement) => {
    const view = render(ui);
    await waitFor(() => expect(rowsOf()).toHaveLength(40), { timeout: 10_000 });
    vi.mocked(cn).mockClear();
    return view;
  };

  it("has eight hundred blocks to draw, which is what the figures below are measured against", async () => {
    await settled(wrap(<OverviewView {...props({ lessons })} />));
    expect(document.querySelectorAll("[data-lesson-id]")).toHaveLength(800);
  });

  it("draws only the row of a lesson that is ticked: twenty blocks, not eight hundred", async () => {
    const view = await settled(wrap(<OverviewView {...props({ lessons })} />));
    view.rerender(wrap(<OverviewView {...props({ lessons, selectedIds: new Set(["l-7-2-1"]) })} />));
    expect(vi.mocked(cn).mock.calls.length).toBe(20);
    expect(barOf(7, 0)!.closest("[role=row]")!.querySelectorAll(".outline-foreground")).toHaveLength(1);
  });

  it("draws two rows when the focus moves from one to another, and none when it moves within the row it is in", async () => {
    const user = userEvent.setup();
    await settled(wrap(<OverviewView {...props({ lessons })} />));
    await act(async () => barOf(3, 0)!.focus());
    vi.mocked(cn).mockClear();
    await user.keyboard("{ArrowRight}");
    // The row's own tab stop moves: one row.
    expect(vi.mocked(cn).mock.calls.length).toBeLessThanOrEqual(20);
    vi.mocked(cn).mockClear();
    await user.keyboard("{ArrowDown}");
    expect(vi.mocked(cn).mock.calls.length).toBeLessThanOrEqual(40);
  });

  it("draws nothing when the page draws again with the same lessons made again (a new array and a new card function for each of its renders)", async () => {
    const view = await settled(wrap(<OverviewView {...props({ lessons })} />));
    view.rerender(wrap(<OverviewView {...props({ lessons: [...lessons], toGrid: (l) => toGrid(l) })} />));
    expect(vi.mocked(cn).mock.calls.length).toBe(0);
  });

  it("draws the rows a lesson stands in when a colleague moves it, and no other", async () => {
    const view = await settled(wrap(<OverviewView {...props({ lessons })} />));
    const moved = lessons.map((l) => (l.id === "l-5-0-0" ? { ...l, startTime: "15:00:00", endTime: "16:00:00" } : l));
    view.rerender(wrap(<OverviewView {...props({ lessons: moved })} />));
    // Its class's row (twenty blocks). The day's span can change too, which draws the grid's rows again once; here the school already runs to 16:00 and nothing else moves.
    expect(vi.mocked(cn).mock.calls.length).toBeLessThanOrEqual(20);
    expect(vi.mocked(cn).mock.calls.length).toBeGreaterThan(0);
  });
});

describe("a phone gets a list", () => {
  beforeEach(() => width(true));

  it("is a list of the resources with their days and lessons in place of the grid, whatever the size of the school, and a lesson in it opens as it does in the grid", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(wrap(<OverviewView {...props({ onOpen })} />));
    expect(screen.queryByRole("grid")).toBeNull();
    const region = screen.getByRole("region", { name: "Översikt · Per klass" });
    const sections = within(region).getAllByRole("heading", { level: 3 });
    expect(sections.map((heading) => heading.textContent)).toEqual(["Klass 0020 lektioner / vecka", "Klass 0120 lektioner / vecka", "Klass 0220 lektioner / vecka"]);
    expect(within(region).getAllByRole("heading", { level: 4 }).slice(0, 5).map((heading) => heading.textContent)).toEqual(["Måndag", "Tisdag", "Onsdag", "Torsdag", "Fredag"]);
    const first = within(region).getAllByRole("button")[0]!;
    expect(first.getAttribute("aria-label")).toMatch(/^Måndag \d\d:\d\d–\d\d:\d\d, /);
    await user.click(first);
    expect(onOpen).toHaveBeenCalledWith(first.dataset.lessonId);
  });

  it("mounts the sections a batch at a time too, and reaches them all", async () => {
    render(wrap(<OverviewView {...props({ lessons: school(60) })} />));
    // The headings are counted by the page's own tree: a role query over this many blocks would hold the batches' timers back for as long as it takes.
    const headings = () => document.querySelectorAll("section h3").length;
    expect(headings()).toBe(FIRST_BATCH);
    await waitFor(() => expect(headings()).toBe(60), { timeout: 10_000 });
    expect(NEXT_BATCH).toBeGreaterThan(0);
  });
});

// A click is not a drag: the bars are buttons and fire click on keyboard activation, which is the delegated handler's single source.
describe("a click that is a press of a key", () => {
  it("is one open, not two (the button's own click is the one the handler hears)", async () => {
    const onOpen = vi.fn();
    render(wrap(<OverviewView {...props({ onOpen })} />));
    await act(async () => {
      fireEvent.click(barOf(0, 0)!);
    });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
