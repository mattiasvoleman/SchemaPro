import { describe, expect, it } from "vitest";
import { dayToAdd, draftOf, longerRange, mayShowMore, weeksOf, type ComingItem } from "./coming";

const item = (over: Partial<ComingItem> = {}): ComingItem => ({
  type: "EXAM",
  id: "t1",
  date: "2026-10-20",
  groupIds: ["g1"],
  groups: ["7A"],
  subjectId: "s1",
  subject: "Matematik",
  subjectColor: null,
  title: "Bråk",
  details: null,
  start: null,
  end: null,
  cancelled: false,
  mayEdit: true,
  mayRemove: false,
  writtenBy: "Anna Lind",
  updatedAt: "2026-10-01T08:00:00.000Z",
  ...over,
});

describe("Kommande helpers", () => {
  it("groups the list by ISO week, across the turn of the year", () => {
    const weeks = weeksOf([item(), item({ id: "t2", date: "2026-10-25" }), item({ id: "t3", date: "2026-10-26" }), item({ id: "t4", date: "2027-01-03" })]);
    expect(weeks.map((week) => [week.from, week.number, week.items.length])).toEqual([
      ["2026-10-19", 43, 2],
      ["2026-10-26", 44, 1],
      ["2026-12-28", 53, 1],
    ]);
  });

  it("opens a form only for a task the reader may change", () => {
    expect(draftOf(item({ details: "Kap 4" }))).toEqual({
      id: "t1",
      groupId: "g1",
      subjectId: "s1",
      kind: "EXAM",
      title: "Bråk",
      details: "Kap 4",
      date: "2026-10-20",
      cancelled: false,
      mayRemove: false,
      basis: "2026-10-01T08:00:00.000Z",
    });
    expect(draftOf(item({ mayEdit: false }))).toBeNull();
    expect(draftOf(item({ type: "HOMEWORK" }))).toBeNull();
    expect(draftOf(item({ type: "PLANNED_EXAM" }))).toBeNull();
  });

  it("opens a lesson's new task on the lesson's day only while that day is not past, by the school's clock", () => {
    // Half past midnight in Sweden: the 21st there, still the 20th in UTC.
    const now = new Date("2026-10-20T22:30:00.000Z");
    expect(dayToAdd("2026-10-20", "Europe/Stockholm", now)).toBeUndefined();
    expect(dayToAdd("2026-10-21", "Europe/Stockholm", now)).toBe("2026-10-21");
    // The same instant is still the 20th west of Sweden.
    expect(dayToAdd("2026-10-20", "America/New_York", now)).toBe("2026-10-20");
  });

  it("shows four more weeks at a time, never more than the gateway answers", () => {
    expect(longerRange({ from: "2026-10-20", to: "2026-11-16" })).toEqual({ from: "2026-10-20", to: "2026-12-14" });
    const longest = { from: "2026-10-20", to: "2027-10-20" };
    expect(longerRange({ from: "2026-10-20", to: "2027-10-10" })).toEqual(longest);
    expect(mayShowMore(longest)).toBe(false);
    expect(mayShowMore({ from: "2026-10-20", to: "2027-10-19" })).toBe(true);
  });
});
