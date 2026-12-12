import { describe, expect, it } from "vitest";
import type { MasterLesson } from "@/lib/types";
import type { TimetableLesson } from "@/components/schedule/timetable-grid";
import { abbreviate, buildOverview, moveFocus, NO_RESOURCE, PAGE_ROWS, type OverviewNames, type OverviewPer, type OverviewRow } from "./overview-model";

/*
 * ÖVERSIKTEN (E8): what a row says, which rows there are, and where a key takes the focus. Pure: the component draws what this says.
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

const names: OverviewNames = {
  group: (id) => ({ g7a: "7A", g7b: "7B", g8a: "8A", g10: "10A" })[id],
  teacher: (id) => ({ "t-anna": "A. Ek", "t-bo": "B. Lind" })[id],
  room: (id) => ({ r1: "A12", r2: "B3" })[id],
};
const words = { day: (day: number) => ["", "Måndag", "Tisdag", "Onsdag", "Torsdag", "Fredag"][day] ?? "", locked: "låst", clash: "Krock", noTeacher: "Ingen lärare", noRoom: "Ingen sal" };
const SUBJECTS: Record<string, string> = { ma: "Matematik", sv: "Svenska", io: "Idrott och hälsa" };
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const toGrid = (l: MasterLesson, extra: Partial<TimetableLesson> = {}): TimetableLesson => ({
  id: l.id,
  dayOfWeek: l.dayOfWeek,
  startMinutes: minutes(l.startTime),
  endMinutes: minutes(l.endTime),
  title: SUBJECTS[l.subjectId] ?? "?",
  color: "#2563eb",
  locked: l.isLocked,
  ...extra,
});
const overview = (lessons: MasterLesson[], per: OverviewPer = "group", grid: (l: MasterLesson) => TimetableLesson = toGrid) => buildOverview({ lessons, toGrid: grid, per, names, words });

describe("abbreviate", () => {
  it("gives a one-word subject its first three letters, and a longer one the initials of its words", () => {
    expect(abbreviate("Matematik")).toBe("Mat");
    expect(abbreviate("Idrott och hälsa")).toBe("IOH");
    expect(abbreviate("Svenska som andraspråk")).toBe("SSA");
    expect(abbreviate("Bild/Slöjd")).toBe("BS");
    expect(abbreviate("åk")).toBe("Åk");
    expect(abbreviate("  ")).toBe("?");
  });
});

describe("the rows of the overview", () => {
  it("is one row for each class that has a lesson, in the order of their names with numbers as numbers (7A, 8A, 10A)", () => {
    const { rows } = overview([lesson("a", { studentGroupId: "g10" }), lesson("b", { studentGroupId: "g8a" }), lesson("c", { studentGroupId: "g7a" })]);
    expect(rows.map((row) => row.label)).toEqual(["7A", "8A", "10A"]);
  });

  it("puts a lesson more than one class has in the row of each class, once", () => {
    const { rows } = overview([lesson("a", { extraGroupIds: ["g7b", "g7a"] })]);
    expect(rows.map((row) => [row.label, row.bars.map((bar) => bar.id)])).toEqual([["7A", ["a"]], ["7B", ["a"]]]);
  });

  it("is one row for each teacher, the co-teacher's too, and one for the lessons nobody teaches, last", () => {
    const { rows } = overview([lesson("a", { coTeacherId: "t-bo" }), lesson("b", { teacherId: null, dayOfWeek: 2 }), lesson("c", { teacherId: "t-bo", dayOfWeek: 3 })], "teacher");
    expect(rows.map((row) => [row.label, row.key, row.bars.map((bar) => bar.id)])).toEqual([
      ["A. Ek", "t-anna", ["a"]],
      ["B. Lind", "t-bo", ["a", "c"]],
      ["Ingen lärare", NO_RESOURCE, ["b"]],
    ]);
  });

  it("is one row for each room, and one for the lessons that have no room, last", () => {
    const { rows } = overview([lesson("a"), lesson("b", { roomId: null }), lesson("c", { roomId: "r2", dayOfWeek: 2 })], "room");
    expect(rows.map((row) => row.label)).toEqual(["A12", "B3", "Ingen sal"]);
  });

  it("leaves out a lesson that is on no day of the week the grid has, and the class that has only such lessons has no row (the weekend is a day of the week: overview.week.test.tsx)", () => {
    const { rows } = overview([lesson("a", { dayOfWeek: 8 }), lesson("b", { studentGroupId: "g8a" })]);
    expect(rows.map((row) => row.label)).toEqual(["8A"]);
  });

  it("is no rows for no lessons, and a day of 08:00–16:00 to draw them in", () => {
    const model = overview([]);
    expect(model.rows).toEqual([]);
    expect([model.start, model.end]).toEqual([480, 960]);
  });

  it("spans whole hours, from the earliest start to the latest end, and at least four hours", () => {
    // 08:40 rounds down to 08:00 and 14:10 up to 15:00, not to the nearest half hour: a measure of 30 minutes would give 08:30 and 14:30 (g648 F17).
    expect(overview([lesson("a", { startTime: "08:40:00", endTime: "09:10:00" }), lesson("b", { startTime: "13:00:00", endTime: "14:10:00", dayOfWeek: 2 })])).toMatchObject({ start: 480, end: 900 });
    expect(overview([lesson("a", { startTime: "09:00:00", endTime: "10:00:00" })])).toMatchObject({ start: 540, end: 780 });
  });
});

describe("a block", () => {
  it("says the day and the time, the subject, what the row does not say, and the lock, for a reader who cannot see it", () => {
    const { rows } = overview([lesson("a", { isLocked: true })]);
    expect(rows[0]!.bars[0]).toMatchObject({ id: "a", day: 1, start: 480, end: 540, abbr: "Mat", title: "Matematik", detail: "A. Ek · A12", locked: true });
    expect(rows[0]!.bars[0]!.label).toBe("Måndag 08:00–09:00, Matematik, A. Ek · A12, låst");
  });

  it("says what a row of another kind does not: the class and the room in a teacher's, the class and the teacher in a room's", () => {
    expect(overview([lesson("a")], "teacher").rows[0]!.bars[0]!.detail).toBe("7A · A12");
    expect(overview([lesson("a", { extraGroupIds: ["g7b"] })], "room").rows[0]!.bars[0]!.detail).toBe("7A + 7B · A. Ek");
  });

  it("names a clash with the words of the card and the reason it has, and marks the row", () => {
    const { rows } = overview([lesson("a")], "group", (l) => toGrid(l, { conflicted: true, conflictNote: "Läraren har Kemi 8B" }));
    expect(rows[0]!.bars[0]!.label).toContain("Krock: Läraren har Kemi 8B");
    expect([rows[0]!.bars[0]!.conflicted, rows[0]!.clash]).toEqual([true, true]);
    expect(overview([lesson("a")]).rows[0]!.clash).toBe(false);
  });

  it("carries the card's weeks note and mark in its words, as the board says them", () => {
    const { rows } = overview([lesson("a")], "group", (l) => toGrid(l, { recurrenceNote: "udda veckor", mark: "Undantag", markLabel: "Undantag: ramtiden" }));
    expect(rows[0]!.bars[0]!.label).toContain("udda veckor, Undantag: ramtiden");
  });

  it("stacks the blocks of a row that overlap in a day, and leaves a row of no overlap one lane high", () => {
    const { rows } = overview([lesson("a", { teacherId: "t-anna" }), lesson("b", { teacherId: "t-anna", startTime: "08:30:00", endTime: "09:30:00" }), lesson("c", { teacherId: "t-anna", dayOfWeek: 2 })], "teacher");
    const [row] = rows;
    expect(row!.lanes).toBe(2);
    expect(row!.bars.map((bar) => [bar.id, bar.lane, bar.lanes])).toEqual([["a", 0, 2], ["b", 1, 2], ["c", 0, 1]]);
    expect(overview([lesson("a")]).rows[0]!.lanes).toBe(1);
  });

  it("orders the blocks of a row by the week: the day, then the start", () => {
    const { rows } = overview([lesson("late", { dayOfWeek: 3 }), lesson("second", { startTime: "10:00:00", endTime: "11:00:00" }), lesson("first")]);
    expect(rows[0]!.bars.map((bar) => bar.id)).toEqual(["first", "second", "late"]);
  });

  it("has a signature that changes with anything that is drawn of it, and with nothing else", () => {
    const sig = (extra: Partial<TimetableLesson>, over: Partial<MasterLesson> = {}) => overview([lesson("a", over)], "group", (l) => toGrid(l, extra)).rows[0]!.bars[0]!.sig;
    const base = sig({});
    expect(sig({})).toBe(base);
    for (const changed of [sig({ color: "#dc2626" }), sig({ locked: true }), sig({ conflicted: true }), sig({ title: "Svenska" }), sig({ mark: "Undantag", markLabel: "Undantag" }), sig({}, { startTime: "09:00:00", endTime: "10:00:00" }), sig({}, { teacherId: "t-bo" })]) {
      expect(changed).not.toBe(base);
    }
  });
});

describe("the keys", () => {
  /** Three rows: 7A with two lessons on Monday and one on Wednesday, 7B with one on Tuesday, 8A with two on Monday. */
  const rows: OverviewRow[] = overview(
    [
      lesson("a1"),
      lesson("a2", { startTime: "10:00:00", endTime: "11:00:00" }),
      lesson("a3", { dayOfWeek: 3 }),
      lesson("b1", { studentGroupId: "g7b", dayOfWeek: 2, startTime: "09:00:00", endTime: "10:00:00" }),
      lesson("c1", { studentGroupId: "g8a", startTime: "08:00:00", endTime: "09:00:00" }),
      lesson("c2", { studentGroupId: "g8a", startTime: "13:00:00", endTime: "14:00:00" }),
    ],
    "group",
  ).rows;
  const id = (at: { row: number; index: number } | null) => (at ? rows[at.row]!.bars[at.index]!.id : null);

  it("moves along the row in the order of the week, and stops at its ends", () => {
    expect(id(moveFocus(rows, { row: 0, index: 0 }, "right"))).toBe("a2");
    expect(id(moveFocus(rows, { row: 0, index: 1 }, "right"))).toBe("a3");
    expect(moveFocus(rows, { row: 0, index: 2 }, "right")).toBeNull();
    expect(id(moveFocus(rows, { row: 0, index: 2 }, "left"))).toBe("a2");
    expect(moveFocus(rows, { row: 0, index: 0 }, "left")).toBeNull();
  });

  it("goes to the nearest block of the next row in the week, and does not stop at the last row that is mounted: the rows are the model's", () => {
    expect(id(moveFocus(rows, { row: 0, index: 0 }, "down"))).toBe("b1");
    // From 7B's Tuesday 09:00 to 8A, whose lessons are both on Monday: the later one (13:00) is nearer in the week than the earlier (08:00).
    expect(id(moveFocus(rows, { row: 1, index: 0 }, "down"))).toBe("c2");
    expect(id(moveFocus(rows, { row: 2, index: 1 }, "up"))).toBe("b1");
    expect(moveFocus(rows, { row: 2, index: 0 }, "down")).toBeNull();
    expect(moveFocus(rows, { row: 0, index: 0 }, "up")).toBeNull();
  });

  it("takes the block of the same time on the same day before one an hour on, and a day on before a day back", () => {
    // From a2 (Monday 10:00) to the row of 8A: Monday 08:00 is two hours away, Monday 13:00 three: the earlier one.
    expect(id(moveFocus(rows, { row: 0, index: 1 }, "down"))).toBe("b1");
    const grid = overview([lesson("x", { startTime: "10:00:00", endTime: "11:00:00" }), lesson("y", { studentGroupId: "g8a", startTime: "09:00:00", endTime: "10:00:00" }), lesson("z", { studentGroupId: "g8a", startTime: "12:00:00", endTime: "13:00:00" })]).rows;
    expect(moveFocus(grid, { row: 0, index: 0 }, "down")).toEqual({ row: 1, index: 0 });
  });

  it("goes to the ends of the row, and with Ctrl to the first and the last block of the grid", () => {
    expect(id(moveFocus(rows, { row: 0, index: 1 }, "home"))).toBe("a1");
    expect(id(moveFocus(rows, { row: 0, index: 0 }, "end"))).toBe("a3");
    expect(moveFocus(rows, { row: 0, index: 0 }, "home")).toBeNull();
    expect(id(moveFocus(rows, { row: 1, index: 0 }, "top"))).toBe("a1");
    expect(id(moveFocus(rows, { row: 0, index: 0 }, "bottom"))).toBe("c2");
    expect(moveFocus(rows, { row: 0, index: 0 }, "top")).toBeNull();
    expect(moveFocus(rows, { row: 2, index: 1 }, "bottom")).toBeNull();
  });

  it("moves a page of rows, to the last row at most, and says nothing where it cannot move", () => {
    const many = overview(Array.from({ length: 30 }, (_unused, index) => lesson(`l${index}`, { studentGroupId: `g${index}` }))).rows;
    expect(moveFocus(many, { row: 0, index: 0 }, "pageDown")!.row).toBe(PAGE_ROWS);
    expect(moveFocus(many, { row: 28, index: 0 }, "pageDown")!.row).toBe(many.length - 1);
    expect(moveFocus(many, { row: many.length - 1, index: 0 }, "pageDown")).toBeNull();
    expect(moveFocus(many, { row: 20, index: 0 }, "pageUp")!.row).toBe(20 - PAGE_ROWS);
    expect(moveFocus(many, { row: 3, index: 0 }, "pageUp")!.row).toBe(0);
    expect(moveFocus(many, { row: 0, index: 0 }, "pageUp")).toBeNull();
  });

  it("goes nowhere from a place that is not there", () => {
    expect(moveFocus(rows, { row: 9, index: 0 }, "down")).toBeNull();
    expect(moveFocus([], { row: 0, index: 0 }, "top")).toBeNull();
  });
});
