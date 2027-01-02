import { afterEach, describe, expect, it, vi } from "vitest";
import type { PupilChange } from "@/lib/pupil-change-queries";
import { dayIsOutside, removedByClassChange } from "./planned-change-notes";

const GROUPS = [
  { id: "7a", academicYearId: "this" },
  { id: "7b", academicYearId: "this" },
  { id: "8a", academicYearId: "next" },
  { id: "6a", academicYearId: "last" },
];
const planned = (over: Partial<PupilChange> = {}): PupilChange =>
  ({ id: "c-1", kind: "MOVE", date: "2027-03-15", studentGroup: { id: "7b", name: "7B" }, refusedCode: null, ...over }) as PupilChange;
const removed = (change: PupilChange, from: string | null, to: string | null) =>
  removedByClassChange([change], { from, to, groups: GROUPS, activeYearId: "this", today: "2027-02-01" }).length === 1;

// The database's rule (pupil_changes_follow_users, 20270509090000), as the form says it before the save.
describe("removedByClassChange", () => {
  it.each([
    ["a class kept takes nothing", planned(), "7a", "7a", false],
    ["another class of the same läsår takes the move", planned(), "7a", "7b", true],
    ["a start goes as a move does", planned({ kind: "START" }), null, "7a", true],
    ["the last day stays", planned({ kind: "END", studentGroup: null }), "7a", "7b", false],
    ["out of this läsår's class takes the move", planned(), "7a", null, true],
    ["out of an earlier läsår's class does not", planned(), "6a", null, false],
    ["a class of another läsår than the plan's does not", planned(), "7a", "8a", false],
    ["a start goes with a class of another läsår too", planned({ kind: "START" }), null, "8a", true],
    ["a start made by hand on its day is done", planned({ kind: "START", date: "2027-02-01" }), null, "7b", false],
    ["a plan whose class is gone goes", planned({ studentGroup: null }), "7a", "7b", true],
    ["a move made by hand on its day is done, not taken away", planned({ date: "2027-02-01" }), "7a", "7b", false],
    ["a move made by hand before its day is taken away", planned({ date: "2027-02-02" }), "7a", "7b", true],
    ["a day that has come does not save the plan of another class", planned({ date: "2027-02-01", studentGroup: { id: "7b", name: "7B" } }), "7b", "7a", true],
    ["a refused one is taken away on its day too", planned({ date: "2027-02-01", refusedCode: "PUPIL_CHANGE_CLASS_GONE" }), "7a", "7b", true],
  ] as const)("%s", (_what, change, from, to, goes) => {
    expect(removed(change, from, to)).toBe(goes);
  });
});

describe("dayIsOutside", () => {
  afterEach(() => vi.useRealTimers());

  // Half an hour past midnight in Sweden: the 1st there, still the 31st in UTC.
  it.each([
    ["today", "2027-02-01", true],
    ["tomorrow", "2027-02-02", false],
    ["the läsår's last day", "2027-06-11", false],
    ["the day after it", "2027-06-12", true],
    ["no day yet", "", false],
  ])("%s", (_what, day, outside) => {
    vi.useFakeTimers({ now: new Date("2027-01-31T23:30:00Z"), toFake: ["Date"] });
    expect(dayIsOutside(day, "2027-06-11")).toBe(outside);
  });
});
