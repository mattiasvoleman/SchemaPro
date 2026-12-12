import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import type { MasterLesson } from "@/lib/types";
import type { BlockKit } from "../block-cards";
import type { TimetableLesson } from "../timetable-grid";
import { noteBesideAsked } from "@/lib/beside-layout";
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
const toGrid = (l: MasterLesson): TimetableLesson => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: 480, endMinutes: 540, title: "Mat", color: "#2563eb" });

const props = (over: Partial<BesideViewProps> = {}): BesideViewProps => ({
  lesson: followed,
  lessons,
  toGrid,
  blocks: null,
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
  asked: 1,
  onFollow: vi.fn(),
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
      // A number: the day a phone opens the week on, which is the followed lesson's own (one day is drawn there).
      expect(grid.companion).toBe(followed.dayOfWeek);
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

  it("marks what is ticked on the board in every week, and not the followed lesson: a card is drawn and read as selected only when it is (the bar counts the ticked ones)", () => {
    show({ selectedIds: new Set(["c"]) });
    for (const grid of grids) expect([...(grid.selectedIds as Set<string>)].sort()).toEqual(["c"]);
    grids.length = 0;
    show();
    for (const grid of grids) expect([...(grid.selectedIds as Set<string>)]).toEqual([]);
  });

  it("is not editable for a reader, in every week", () => {
    show({ editable: false });
    for (const grid of grids) expect(grid.editable).toBe(false);
  });

  it("names the kind of each week before its name, unless the name says it already: a room called Sal 101 is not Sal Sal 101 (g652 F12)", () => {
    show({ names: { ...names, room: (id: string) => ({ r1: "Sal 101", r2: "Idrottshallen" })[id] } });
    const headings = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent ?? "");
    expect(headings[0]).toMatch(/^Klass 7A/);
    expect(headings[2]).toMatch(/^Sal 101/);
    expect(headings[2]).not.toMatch(/Sal Sal/);
    expect(headings).toHaveLength(3);
  });

  it("names the kind before a name that only begins with the same letters: a room called Salong 3 is Sal Salong 3, and one called Sal 101 or Sal is not (g653 F14)", () => {
    show({ names: { ...names, room: (id: string) => ({ r1: "Salong 3", r2: "Sal" })[id] } });
    const headings = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent ?? "");
    expect(headings[2]).toMatch(/^Sal Salong 3/);
  });

  it("does not repeat the kind for a room called exactly Sal, nor for Sal 101 or Sal101 (g653 F14)", () => {
    for (const room of ["Sal", "Sal 101", "Sal101"]) {
      show({ names: { ...names, room: () => room } });
      const headings = screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent ?? "");
      expect(headings[2], room).toMatch(room === "Sal" ? /^Sal\d/ : room === "Sal 101" ? /^Sal 101/ : /^Sal101/);
      expect(headings[2], room).not.toMatch(/Sal Sal/);
      cleanup();
    }
  });

  it("says that the lesson is parked when it is, and not only the title of a lesson that has no place (g652 F11)", () => {
    show({ lesson: lesson("a", { isParked: true }), lessons: [lesson("a", { isParked: true }), ...lessons.slice(1)] });
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Bredvid: Matematik · 7A · A. Ek · A12 (parkerad: står inte i schemat)");
  });

  it("closes with its button", async () => {
    const { p } = show();
    await userEvent.click(screen.getByRole("button", { name: "Stäng" }));
    expect(p.onClose).toHaveBeenCalledTimes(1);
  });

  it("hands focus on to the lesson's card on the board when it closes: its own button goes with it, and focus with the button", async () => {
    const p = props();
    render(
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <button type="button" data-lesson-id="a" tabIndex={0}>
          the board's card
        </button>
        <BesideView {...p} />
      </NextIntlClientProvider>,
    );
    const close = screen.getByRole("button", { name: "Stäng" });
    close.focus();
    await userEvent.click(close);
    expect(p.onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "the board's card" })).toHaveFocus();
  });

  it("hands focus to the board's card in the tab order when the lesson has none on the board (filtered out)", async () => {
    const p = props();
    render(
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <button type="button" data-lesson-id="z" tabIndex={0}>
          another card
        </button>
        <BesideView {...p} />
      </NextIntlClientProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Stäng" }));
    expect(screen.getByRole("button", { name: "another card" })).toHaveFocus();
  });

  it("draws the weeks once for the lessons it has, and not again for a render that changed none of them", () => {
    const one = vi.fn(toGrid);
    const view = show({ toGrid: one });
    const first = one.mock.calls.length;
    expect(first).toBe(6);
    view.rerender(
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <BesideView {...view.p} grid={{ ...view.p.grid }} />
      </NextIntlClientProvider>,
    );
    expect(one.mock.calls.length).toBe(first);
  });

  it("draws the lessons of a week as the board draws them: a parallel block is one card, through the board's own function", () => {
    const seen: string[][] = [];
    const blocks = { grid: (these: MasterLesson[], one: (l: MasterLesson) => TimetableLesson) => (seen.push(these.map((l) => l.id)), these.map(one)) } as unknown as BlockKit;
    show({ blocks });
    expect(seen).toEqual([["a", "b"], ["a", "c"], ["a", "d"]]);
  });

  it("leaves a parked lesson out of every week, and draws lesson by lesson while the blocks have not been read", () => {
    show({ lessons: [...lessons, lesson("p", { teacherId: "t-bo", isParked: true })] });
    expect(grids.map((grid) => (grid.lessons as TimetableLesson[]).map((l) => l.id).join(","))).toEqual(["a,b", "a,c", "a,d"]);
  });

  describe("what it follows", () => {
    const rerender = (view: ReturnType<typeof show>, over: Partial<BesideViewProps>) =>
      view.rerender(
        <NextIntlClientProvider locale="sv" messages={sv as never}>
          <BesideView {...view.p} {...over} />
        </NextIntlClientProvider>,
      );

    it("follows the lesson that is opened, and the one that is ticked alone, from the next change on", () => {
      const view = show();
      rerender(view, { editingId: "b" });
      expect(view.p.onFollow).toHaveBeenLastCalledWith("b");
      rerender(view, { editingId: undefined, selectedIds: new Set(["c"]) });
      expect(view.p.onFollow).toHaveBeenLastCalledWith("c");
      expect(view.p.onFollow).toHaveBeenCalledTimes(2);
    });

    it("does not take what is ticked or opened when it is first shown for what it was asked to show", () => {
      const view = show({ selectedIds: new Set(["c"]), editingId: "b" });
      expect(view.p.onFollow).not.toHaveBeenCalled();
      rerender(view, { selectedIds: new Set(["c"]) });
      expect(view.p.onFollow).toHaveBeenCalledWith("c");
    });

    it("does not follow a block's card, more than one tick, or an id that is no lesson", () => {
      const view = show();
      rerender(view, { selectedIds: new Set(["block:a"]) });
      rerender(view, { selectedIds: new Set(["b", "c"]) });
      rerender(view, { editingId: "nobody" });
      expect(view.p.onFollow).not.toHaveBeenCalled();
    });
  });

  /*
   * Where the view stands (g652 F8): from 1536 px beside the board, below it under the board and out of sight. Asked for there, it takes the page to its first week and the focus to its heading;
   * beside the board it leaves both where they are, and a lesson it follows is not an ask.
   */
  describe("where it stands", () => {
    const widths = (width: number) =>
      vi.stubGlobal("matchMedia", (query: string) => {
        const min = /min-width: (\d+)px/.exec(query);
        return { matches: min ? width >= Number(min[1]) : false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
      });
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    const heading = () => screen.getByRole("heading", { level: 2 });
    const stub = () => {
      Element.prototype.scrollIntoView = scrolled;
      scrolled.mockClear();
    };
    afterEach(() => {
      vi.unstubAllGlobals();
      Element.prototype.scrollIntoView = original;
      document.querySelectorAll('[role="dialog"]').forEach((node) => node.remove());
    });

    it("under the board: scrolls to its first week and takes the focus to its heading", async () => {
      widths(1280);
      stub();
      show();
      await waitFor(() => expect(heading()).toHaveFocus());
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(scrolled.mock.contexts[0]).toBe(screen.getByRole("complementary", { name: "Vyn bredvid" }));
      expect(scrolled).toHaveBeenCalledWith({ block: "start" });
      // The heading is focusable by script only: it is no stop in the tab order.
      expect(heading()).toHaveAttribute("tabindex", "-1");
    });

    it("takes the focus in the very render that draws the view when no dialog is open: what a reader presses next is pressed in the view, and not in the moment before the focus has moved", () => {
      widths(1280);
      stub();
      show();
      // No waiting: the effect has run when render returns.
      expect(heading()).toHaveFocus();
      expect(scrolled).toHaveBeenCalledTimes(1);
    });

    it("beside the board (from 1536 px): the page is not scrolled and the focus stays where it was", async () => {
      widths(1536);
      stub();
      const before = document.body.appendChild(document.createElement("button"));
      before.focus();
      show();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(scrolled).not.toHaveBeenCalled();
      expect(before).toHaveFocus();
      before.remove();
    });

    it("each ask takes it there again, and a lesson it follows does not", async () => {
      widths(1280);
      stub();
      const view = show();
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
      // The reader asks from the board, where B is pressed on a lesson: the first ask left the focus on the heading, which is in the view.
      (document.activeElement as HTMLElement).blur();
      const rerender = (over: Partial<BesideViewProps>) =>
        view.rerender(
          <NextIntlClientProvider locale="sv" messages={sv as never}>
            <BesideView {...view.p} {...over} />
          </NextIntlClientProvider>,
        );
      rerender({ asked: 2, lesson: lessons[1]! });
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(2));
      // Followed by being opened: no ask.
      rerender({ asked: 2, lesson: lessons[1]!, editingId: "c" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(scrolled).toHaveBeenCalledTimes(2);
    });

    it("waits for a dialog that is closing, which hands the focus back to what opened it, and takes the focus after it", async () => {
      widths(1280);
      stub();
      const dialog = document.body.appendChild(document.createElement("div"));
      dialog.setAttribute("role", "dialog");
      show();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(scrolled).not.toHaveBeenCalled();
      dialog.remove();
      await waitFor(() => expect(heading()).toHaveFocus());
      expect(scrolled).toHaveBeenCalledTimes(1);
    });

    // The first ask fetches the module, which comes when it comes (g652b): a reader who has gone on in the meantime is not answered with a page that jumps and a focus that leaves them.
    for (const type of ["keydown", "pointerdown", "wheel"]) {
      it(`leaves the page and the focus alone when ${type} has come since the ask, which is what a reader who has gone on with something else has done`, async () => {
        widths(1280);
        stub();
        const field = document.body.appendChild(document.createElement("input"));
        noteBesideAsked();
        field.focus();
        document.dispatchEvent(new Event(type, { bubbles: true }));
        show();
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(scrolled).not.toHaveBeenCalled();
        expect(field).toHaveFocus();
        field.remove();
      });
    }

    it("takes the page and the focus again for a later ask, which clears what was done before it", async () => {
      widths(1280);
      stub();
      noteBesideAsked();
      document.dispatchEvent(new Event("keydown", { bubbles: true }));
      noteBesideAsked();
      show();
      expect(heading()).toHaveFocus();
      expect(scrolled).toHaveBeenCalledTimes(1);
    });

    it("leaves a dialog that is closing alone as well when the reader has gone on while it closed", async () => {
      widths(1280);
      stub();
      const dialog = document.body.appendChild(document.createElement("div"));
      dialog.setAttribute("role", "dialog");
      noteBesideAsked();
      show();
      document.dispatchEvent(new Event("keydown", { bubbles: true }));
      dialog.remove();
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(scrolled).not.toHaveBeenCalled();
      expect(heading()).not.toHaveFocus();
    });

    // B on a card in the view itself (g652b G3): the reader asks from the weeks and is in the weeks; a page that jumps to the top of the view with the focus off their card takes them from their place.
    it("leaves the page and the focus alone when the ask comes from a card in the view, and has answered", () => {
      widths(1280);
      stub();
      const onAnswered = vi.fn();
      noteBesideAsked();
      const view = show({ asked: 0, onAnswered });
      // The grid is a recorder here and draws no cards: a card of the view is a button that is put in its region.
      const card = screen.getByRole("complementary", { name: "Vyn bredvid" }).appendChild(document.createElement("button"));
      card.setAttribute("data-lesson-id", "d");
      card.focus();
      expect(card).toHaveFocus();
      view.rerender(
        <NextIntlClientProvider locale="sv" messages={sv as never}>
          <BesideView {...view.p} asked={1} onAnswered={onAnswered} />
        </NextIntlClientProvider>,
      );
      expect(scrolled).not.toHaveBeenCalled();
      expect(card).toHaveFocus();
      expect(heading()).not.toHaveFocus();
      expect(onAnswered).toHaveBeenCalledTimes(1);
    });

    // A view answers an ask once (g652b G5): the page then sets `asked` back to 0, so that the view that comes back (its lesson gone for a moment and here again) does not take the page again.
    it("answers an ask once, under the board and beside it, and says nothing for a view that nobody asked for", () => {
      widths(1280);
      stub();
      const asked = vi.fn();
      noteBesideAsked();
      show({ asked: 0, onAnswered: asked });
      expect(asked).not.toHaveBeenCalled();
      expect(scrolled).not.toHaveBeenCalled();
      cleanup();
      show({ asked: 1, onAnswered: asked });
      expect(asked).toHaveBeenCalledTimes(1);
      expect(scrolled).toHaveBeenCalledTimes(1);
      cleanup();
      // Beside the board nothing is taken, and the ask is answered all the same: a later narrower window does not find it still open.
      widths(1536);
      scrolled.mockClear();
      asked.mockClear();
      show({ asked: 1, onAnswered: asked });
      expect(asked).toHaveBeenCalledTimes(1);
      expect(scrolled).not.toHaveBeenCalled();
    });

    it("answers a reader who has gone on as well: the ask is over whether the page was taken or not", () => {
      widths(1280);
      stub();
      const asked = vi.fn();
      noteBesideAsked();
      document.dispatchEvent(new Event("keydown", { bubbles: true }));
      show({ onAnswered: asked });
      expect(scrolled).not.toHaveBeenCalled();
      expect(asked).toHaveBeenCalledTimes(1);
    });
  });
});
