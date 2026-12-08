import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sv from "@/messages/sv.json";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import { OverviewView } from "./overview";

/*
 * ÖVERSIKTEN (E8, g648 F7): a parallel block is one block here as on the board. The overview draws each lesson of it in its own class's row, and a press on one of them (Space, a click with
 * Ctrl, a click, Enter) is a press on the block: what is ticked is the card (the id the board's selection holds), the card ticks every lesson of it that is drawn, and the editor opened is
 * the block's. A lesson that is in no card is a lesson, as before.
 */
const lesson = (id: string, group: string, over: Partial<MasterLesson> = {}): MasterLesson =>
  ({
    id, academicYearId: "y1", subjectId: "ma", studentGroupId: group, teacherId: `t-${id}`, coTeacherId: null, roomId: null, dayOfWeek: 2, startTime: "08:00:00", endTime: "09:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], ...over,
  }) as MasterLesson;
const toGrid = (l: MasterLesson): TimetableLesson => ({ id: l.id, dayOfWeek: l.dayOfWeek, startMinutes: 480, endMinutes: 540, title: "Språkval", color: "#2563eb", locked: l.isLocked, recurrenceNote: undefined }) as TimetableLesson;
const names = { group: (id: string) => `Klass ${id}`, teacher: (id: string) => id, room: (id: string) => id };

/** Two lessons of one block (a card of the two, as block-cards.tsx makes it) and one lesson that is in no block. */
const LESSONS = [lesson("a", "g1"), lesson("b", "g2"), lesson("alone", "g3")];
const CARD = "block:a";
const blocks = {
  cardIdOf: (id: string) => (id === "a" || id === "b" ? CARD : undefined),
  lessonIdsOf: (id: string) => (id === CARD ? ["a", "b"] : undefined),
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => vi.unstubAllGlobals());

const bar = (id: string) => document.querySelector<HTMLElement>(`[data-lesson-id="${id}"]`)!;
const drawn = (props: Partial<React.ComponentProps<typeof OverviewView>> = {}) => {
  const onOpen = vi.fn();
  const onToggleSelect = vi.fn();
  const view = render(
    <NextIntlClientProvider locale="sv" messages={sv}>
      <OverviewView lessons={LESSONS} toGrid={toGrid} per="group" names={names} selectedIds={new Set()} onOpen={onOpen} onToggleSelect={onToggleSelect} blocks={blocks} {...props} />
    </NextIntlClientProvider>,
  );
  return { onOpen, onToggleSelect, ...view };
};

describe("a block in the overview", () => {
  it("is ticked by Space on any lesson of it: the card is what is ticked, and a lesson that is in no card is its own", async () => {
    const { onToggleSelect } = drawn();
    const user = userEvent.setup();
    bar("b").focus();
    await user.keyboard(" ");
    expect(onToggleSelect).toHaveBeenLastCalledWith(CARD);
    bar("alone").focus();
    await user.keyboard(" ");
    expect(onToggleSelect).toHaveBeenLastCalledWith("alone");
  });

  it("is ticked by a click with Ctrl, and opened by a click: the card's editor", async () => {
    const { onToggleSelect, onOpen } = drawn();
    const user = userEvent.setup();
    await user.keyboard("{Control>}");
    await user.click(bar("b"));
    await user.keyboard("{/Control}");
    expect(onToggleSelect).toHaveBeenLastCalledWith(CARD);
    await user.click(bar("b"));
    expect(onOpen).toHaveBeenLastCalledWith(CARD);
    await user.click(bar("alone"));
    expect(onOpen).toHaveBeenLastCalledWith("alone");
  });

  it("marks every lesson of the card that is ticked, and no other", () => {
    drawn({ selectedIds: new Set([CARD]) });
    // The marks are the word a screen reader gets after the sentence of the block (`overviewSelected`).
    expect(bar("a").getAttribute("aria-label")).toMatch(/, vald$/);
    expect(bar("b").getAttribute("aria-label")).toMatch(/, vald$/);
    expect(bar("alone").getAttribute("aria-label")).not.toMatch(/vald/);
  });

  it("marks a lesson that is in no card when it is ticked, with the blocks known as without", () => {
    drawn({ selectedIds: new Set(["alone"]) });
    expect(bar("alone").getAttribute("aria-label")).toMatch(/, vald$/);
    expect(bar("a").getAttribute("aria-label")).not.toMatch(/vald/);
  });

  it("follows the blocks when they change under a tick: the card that now holds another lesson ticks it too", () => {
    const view = (blocksNow: typeof blocks) => (
      <NextIntlClientProvider locale="sv" messages={sv}>
        <OverviewView lessons={LESSONS} toGrid={toGrid} per="group" names={names} selectedIds={ticked} onToggleSelect={vi.fn()} blocks={blocksNow} />
      </NextIntlClientProvider>
    );
    const ticked = new Set([CARD]);
    const { rerender } = render(view(blocks));
    expect(bar("alone").getAttribute("aria-label")).not.toMatch(/vald/);
    rerender(view({ cardIdOf: blocks.cardIdOf, lessonIdsOf: (id) => (id === CARD ? ["a", "b", "alone"] : undefined) }));
    expect(bar("alone").getAttribute("aria-label")).toMatch(/, vald$/);
  });

  it("is a lesson per lesson while the blocks have not been read: nothing is translated", async () => {
    const { onToggleSelect, onOpen } = drawn({ blocks: undefined, selectedIds: new Set(["a"]) });
    const user = userEvent.setup();
    expect(bar("a").getAttribute("aria-label")).toMatch(/, vald$/);
    expect(bar("b").getAttribute("aria-label")).not.toMatch(/, vald$/);
    bar("b").focus();
    await user.keyboard(" ");
    expect(onToggleSelect).toHaveBeenLastCalledWith("b");
    await user.click(bar("b"));
    expect(onOpen).toHaveBeenLastCalledWith("b");
  });

  it("is a lesson, and not the block, while a filter leaves one lesson of it in view (the board's rule: a card shows while two of its lessons do, or its only one)", async () => {
    // `b` is not in view: the reader sees one lesson of the block, and a press on it is a press on it, and not on a lesson the reader cannot see (Ta bort would take it).
    const { onToggleSelect, onOpen } = drawn({ lessons: [LESSONS[0]!, LESSONS[2]!] });
    const user = userEvent.setup();
    bar("a").focus();
    await user.keyboard(" ");
    expect(onToggleSelect).toHaveBeenLastCalledWith("a");
    await user.click(bar("a"));
    expect(onOpen).toHaveBeenLastCalledWith("a");
  });

  it("is still the block while two of its three lessons are in view, and a block of one lesson is its card", async () => {
    const three = { cardIdOf: (id: string) => (["a", "b", "c"].includes(id) ? "block:a3" : id === "d" ? "block:d" : undefined), lessonIdsOf: (id: string) => (id === "block:a3" ? ["a", "b", "c"] : id === "block:d" ? ["d"] : undefined) };
    const { onToggleSelect } = drawn({ lessons: [lesson("a", "g1"), lesson("b", "g2"), lesson("d", "g4")], blocks: three });
    const user = userEvent.setup();
    bar("b").focus();
    await user.keyboard(" ");
    expect(onToggleSelect).toHaveBeenLastCalledWith("block:a3");
    bar("d").focus();
    await user.keyboard(" ");
    expect(onToggleSelect).toHaveBeenLastCalledWith("block:d");
  });

  it("does not offer to open a block to a reader who may only read", async () => {
    const { onToggleSelect } = drawn({ onOpen: undefined });
    const user = userEvent.setup();
    await user.click(bar("a"));
    expect(onToggleSelect).not.toHaveBeenCalled();
  });
});
