import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useState } from "react";
import type { MasterLesson } from "@/lib/types";
import { LessonList, type LessonListProps } from "./lesson-list";
import sv from "@/messages/sv.json";
import en from "@/messages/en.json";

/*
 * LEKTIONSLISTAN (E5b, resten): the view's lessons as a table, with filters of its own, boxes to mark many, and arrows between the rows. What is marked is the
 * page's own selection, so what the list says of it must be what the page holds.
 */

const lesson = (over: Partial<MasterLesson> & { id: string }): MasterLesson =>
  ({
    academicYearId: "y1", subjectId: "ma", studentGroupId: "g7a", teacherId: "anna", coTeacherId: null, roomId: "r1", dayOfWeek: 1, startTime: "08:00:00", endTime: "09:00:00",
    isLocked: false, isParked: false, recurrence: "ALL_WEEKS", startDate: null, endDate: null, extraGroupIds: [], studentIds: [], ...over,
  }) as MasterLesson;

const LESSONS = [
  lesson({ id: "wed", dayOfWeek: 3, subjectId: "sv", studentGroupId: "g7b", teacherId: "bo", isLocked: true }),
  lesson({ id: "mon-9", startTime: "09:00:00", endTime: "10:00:00", recurrence: "ODD_WEEKS", roomId: null }),
  lesson({ id: "mon-8-b", studentGroupId: "g7b", recurrence: "EVEN_WEEKS", teacherId: null }),
  lesson({ id: "mon-8-a", coTeacherId: "bo", startDate: "2027-01-11" }),
];
const subjects = new Map([["ma", { name: "Matematik" }], ["sv", { name: "Svenska" }]]);
const classes: Record<string, string> = { g7a: "7A", g7b: "7B" };
const teachers: Record<string, string> = { anna: "A. Ek", bo: "B. Lind" };

/** The list with a selection of its own, marked and unmarked as the page does it. */
function Harness({ onSelection, writable = true, over = {}, start = [] }: { onSelection?: (ids: string[]) => void; writable?: boolean; over?: Partial<LessonListProps>; start?: string[] }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set(start));
  const change = (next: Set<string>) => {
    setSelected(next);
    onSelection?.([...next].sort());
  };
  return (
    <LessonList
      lessons={LESSONS}
      groupLabel={(entry) => classes[entry.studentGroupId]!}
      subjects={subjects}
      names={{ teacher: (id) => teachers[id], room: (id) => (id === "r1" ? "A12" : undefined) }}
      conflicts={new Set(["mon-8-a"])}
      exempt={new Set(["wed"])}
      inBlock={(id) => id === "mon-9"}
      selectedIds={selected}
      onSelectMany={(ids, toggle) => {
        const off = toggle && ids.every((id) => selected.has(id));
        const next = new Set(selected);
        for (const id of ids) if (off) next.delete(id);
        else next.add(id);
        change(next);
      }}
      onClear={() => change(new Set())}
      onOpen={writable ? vi.fn() : undefined}
      {...over}
    />
  );
}

const view = (props: React.ComponentProps<typeof Harness> = {}, locale: "sv" | "en" = "sv") =>
  render(
    <NextIntlClientProvider locale={locale} messages={(locale === "sv" ? sv : en) as never}>
      <Harness {...props} />
    </NextIntlClientProvider>,
  );

/** The rows' text, cell by cell, without the box's cell. */
const rows = () => within(screen.getByRole("table", { name: "Vyns lektioner" })).getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").slice(1).map((cell) => cell.textContent));
const box = (name: string) => screen.getByRole("checkbox", { name });
const BOXES = ["Markera Matematik 7A, Måndag 08:00", "Markera Matematik 7B, Måndag 08:00", "Markera Matematik 7A, Måndag 09:00", "Markera Svenska 7B, Onsdag 08:00"];
const choose = (name: string, value: string) => fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });

afterEach(cleanup);

describe("what the list says", () => {
  it("lists the view's lessons by day, hour and class, with the time, the teachers, the room, the weeks and what is said of each", () => {
    view();
    expect(within(screen.getByRole("table")).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Markering", "Dag", "Tid", "Ämne", "Klass", "Lärare", "Sal", "Veckor", "Läge"]);
    expect(rows()).toEqual([
      ["Måndag", "08:00–09:00", "Matematik", "7A", "A. Ek, B. Lind", "A12", "period", "Krock"],
      ["Måndag", "08:00–09:00", "Matematik", "7B", "", "A12", "jämna", ""],
      ["Måndag", "09:00–10:00", "Matematik", "7A", "A. Ek", "", "udda", "Utan sal, Block"],
      ["Onsdag", "08:00–09:00", "Svenska", "7B", "B. Lind", "A12", "Varje vecka", "Låst, Undantag"],
    ]);
    expect(screen.getByText("4 lektioner av 4")).toBeInTheDocument();
  });

  it("is written in English too", () => {
    view({}, "en");
    expect(screen.getByRole("table", { name: "The view's lessons" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Mark all in the list (4)" })).toBeInTheDocument();
    expect(screen.getByText("4 lessons of 4")).toBeInTheDocument();
  });

  it.each([
    ["Dag", "3", [3]],
    ["Ämne", "sv", [3]],
    ["Veckor", "every", [0, 3]],
    ["Veckor", "odd", [2]],
    ["Veckor", "even", [1]],
    ["Veckor", "period", [0]],
    ["Läge", "locked", [3]],
    ["Läge", "free", [0, 1, 2]],
    ["Läge", "noRoom", [2]],
    ["Läge", "clash", [0]],
  ])("narrows by %s %s to just those rows", (filter, value, left) => {
    view();
    choose(filter, value);
    expect(screen.getAllByRole("checkbox", { name: /^Markera (?!alla)/ }).map((element) => element.getAttribute("aria-label"))).toEqual(left.map((index) => BOXES[index]));
    expect(screen.getByText(`${left.length === 1 ? "1 lektion" : `${left.length} lektioner`} av 4`)).toBeInTheDocument();
  });

  it("offers the days and subjects the view holds, and says when the filters leave nothing", () => {
    view();
    expect(within(screen.getByRole("combobox", { name: "Dag" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["Alla dagar", "Måndag", "Onsdag"]);
    expect(within(screen.getByRole("combobox", { name: "Ämne" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["Alla ämnen", "Matematik", "Svenska"]);
    choose("Dag", "3");
    choose("Läge", "noRoom");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Inga lektioner passar filtren.")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("a choice the page's own filters have taken away (g683)", () => {
  it("is no choice: the select shows all, and so does the list", () => {
    const { rerender } = view();
    choose("Ämne", "sv");
    choose("Dag", "3");
    expect(screen.getByText("1 lektion av 4")).toBeInTheDocument();
    // The page is filtered to a class that has maths on Mondays only.
    const left = LESSONS.filter((entry) => entry.subjectId === "ma");
    rerender(
      <NextIntlClientProvider locale="sv" messages={sv as never}>
        <Harness over={{ lessons: left }} />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole("combobox", { name: "Ämne" })).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Dag" })).toHaveValue("");
    expect(screen.getByText("3 lektioner av 3")).toBeInTheDocument();
  });
});

describe("what the filters offer and how the mark-all box stands (g683)", () => {
  it("keeps offering every day and subject the view holds while the filters narrow the rows", () => {
    view();
    choose("Ämne", "sv");
    expect(within(screen.getByRole("combobox", { name: "Dag" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["Alla dagar", "Måndag", "Onsdag"]);
    choose("Ämne", "");
    choose("Dag", "3");
    expect(within(screen.getByRole("combobox", { name: "Ämne" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["Alla ämnen", "Matematik", "Svenska"]);
  });

  it("is mixed, and not checked, with some rows marked, and checked, and not mixed, with all of them", () => {
    view();
    fireEvent.click(box(BOXES[0]!));
    expect(box("Markera alla i listan (4)")).toBePartiallyChecked();
    expect(box("Markera alla i listan (4)")).not.toBeChecked();
    fireEvent.click(box("Markera alla i listan (4)"));
    expect(box("Markera alla i listan (4)")).toBeChecked();
    expect(box("Markera alla i listan (4)")).not.toBePartiallyChecked();
  });
});

describe("marking in the list", () => {
  it("marks one lesson and unmarks it, and says how many are marked", () => {
    const onSelection = vi.fn();
    view({ onSelection });
    fireEvent.click(box(BOXES[0]!));
    expect(onSelection).toHaveBeenLastCalledWith(["mon-8-a"]);
    expect(screen.getByRole("status")).toHaveTextContent("1 lektion markerad");
    expect(screen.getByRole("checkbox", { name: "Markera alla i listan (4)" })).toBePartiallyChecked();
    fireEvent.click(box(BOXES[0]!));
    expect(onSelection).toHaveBeenLastCalledWith([]);
    // Unmarking the last one is said too, and not left silent (g683 F9 a).
    expect(screen.getByRole("status")).toHaveTextContent("0 lektioner markerade");
  });

  it("marks all the filters show, and no other, and unmarks them with the same box", () => {
    const onSelection = vi.fn();
    view({ onSelection });
    choose("Dag", "1");
    fireEvent.click(box("Markera alla i listan (3)"));
    expect(onSelection).toHaveBeenLastCalledWith(["mon-8-a", "mon-8-b", "mon-9"]);
    expect(box("Markera alla i listan (3)")).toBeChecked();
    fireEvent.click(box("Markera alla i listan (3)"));
    expect(onSelection).toHaveBeenLastCalledWith([]);
  });

  it("lets the marks go when a filter changes, since what is marked is what is seen", () => {
    const onSelection = vi.fn();
    const onClear = vi.fn();
    view({ onSelection, start: ["wed"], over: { onClear } });
    choose("Dag", "1");
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("does not clear a selection there is not", () => {
    const onClear = vi.fn();
    view({ over: { onClear } });
    choose("Ämne", "ma");
    expect(onClear).not.toHaveBeenCalled();
  });

  it("opens the lesson's dialog from its subject, whose name says which lesson", () => {
    const onOpen = vi.fn();
    view({ over: { onOpen } });
    fireEvent.click(screen.getByRole("button", { name: "Svenska 7B, Onsdag 08:00: justera" }));
    expect(onOpen).toHaveBeenCalledWith("wed");
  });

  it("has no box and no button for a reader, and no marking with the keys", () => {
    const onSelection = vi.fn();
    view({ writable: false, onSelection });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(within(screen.getByRole("table")).getAllByRole("columnheader")).toHaveLength(8);
    expect(fireEvent.keyDown(screen.getByRole("table").querySelector("tbody")!, { key: "a", ctrlKey: true })).toBe(true);
    expect(onSelection).not.toHaveBeenCalled();
  });
});

describe("the list with a keyboard", () => {
  const tabbable = () => screen.getByRole("table").querySelectorAll<HTMLElement>('tbody [tabindex="0"]');

  it("has one row's box and button in the tab order, and the arrows, Home and End move between rows in the same column", () => {
    view();
    expect([...tabbable()].map((element) => element.getAttribute("aria-label"))).toEqual([BOXES[0], "Matematik 7A, Måndag 08:00: justera"]);
    box(BOXES[0]!).focus();
    fireEvent.keyDown(box(BOXES[0]!), { key: "ArrowDown" });
    expect(box(BOXES[1]!)).toHaveFocus();
    expect([...tabbable()][0]).toBe(box(BOXES[1]!));
    fireEvent.keyDown(box(BOXES[1]!), { key: "End" });
    expect(box(BOXES[3]!)).toHaveFocus();
    expect(fireEvent.keyDown(box(BOXES[3]!), { key: "ArrowDown" })).toBe(true);
    expect(box(BOXES[3]!)).toHaveFocus();
    fireEvent.keyDown(box(BOXES[3]!), { key: "Home" });
    expect(box(BOXES[0]!)).toHaveFocus();
    const open = screen.getByRole("button", { name: "Matematik 7A, Måndag 08:00: justera" });
    open.focus();
    fireEvent.keyDown(open, { key: "ArrowDown" });
    expect(screen.getByRole("button", { name: "Matematik 7B, Måndag 08:00: justera" })).toHaveFocus();
  });

  it("puts the row that has focus in the tab order, however it got focus", () => {
    view();
    fireEvent.focus(box(BOXES[2]!));
    expect([...tabbable()][0]).toBe(box(BOXES[2]!));
    // A filter that takes the row away hands the place to the first row shown.
    choose("Dag", "3");
    expect([...tabbable()][0]).toBe(box(BOXES[3]!));
  });

  it("leaves an arrow with Alt to the browser and the system", () => {
    view();
    box(BOXES[0]!).focus();
    expect(fireEvent.keyDown(box(BOXES[0]!), { key: "ArrowDown", altKey: true })).toBe(true);
    expect(box(BOXES[0]!)).toHaveFocus();
  });

  it("marks what Shift and an arrow pass, and moves without marking without Shift", () => {
    const onSelection = vi.fn();
    view({ onSelection });
    fireEvent.keyDown(box(BOXES[0]!), { key: "ArrowDown" });
    expect(onSelection).not.toHaveBeenCalled();
    fireEvent.keyDown(box(BOXES[1]!), { key: "ArrowDown", shiftKey: true });
    expect(onSelection).toHaveBeenLastCalledWith(["mon-8-b", "mon-9"]);
    fireEvent.keyDown(box(BOXES[2]!), { key: "ArrowDown", shiftKey: true });
    expect(onSelection).toHaveBeenLastCalledWith(["mon-8-b", "mon-9", "wed"]);
  });

  it("marks every row between with Shift and Home or End, and not the two ends alone (g683 F10)", () => {
    const onSelection = vi.fn();
    view({ onSelection });
    fireEvent.keyDown(box(BOXES[0]!), { key: "End", shiftKey: true });
    expect(onSelection).toHaveBeenLastCalledWith(["mon-8-a", "mon-8-b", "mon-9", "wed"]);
  });

  it("marks every row between with Shift and Home too: from a fresh list, so that End has not marked them already (g683 F10)", () => {
    const onSelection = vi.fn();
    view({ onSelection });
    fireEvent.keyDown(box(BOXES[2]!), { key: "Home", shiftKey: true });
    expect(onSelection).toHaveBeenLastCalledWith(["mon-8-a", "mon-8-b", "mon-9"]);
  });

  it("marks every row the filters show with Ctrl+A or Cmd+A, in place of the browser's select-all, and leaves other chords alone", () => {
    const onSelection = vi.fn();
    view({ onSelection });
    choose("Dag", "1");
    expect(fireEvent.keyDown(box(BOXES[0]!), { key: "c", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(box(BOXES[0]!), { key: "a", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(onSelection).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(box(BOXES[0]!), { key: "a", metaKey: true })).toBe(false);
    expect(onSelection).toHaveBeenLastCalledWith(["mon-8-a", "mon-8-b", "mon-9"]);
  });
});
