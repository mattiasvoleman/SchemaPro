import { describe, expect, it } from "vitest";
import type { FamilyLesson } from "@/lib/family-schedule";
import { pupilWeekGrid } from "./pupil-week";

/** The pupil's week as the grid draws it: the school's own clock and dates, whatever zone the reader sits in. */

const words = { substitute: "Vikarie", meal: "Lunch" };

const lesson = (over: Partial<FamilyLesson> = {}): FamilyLesson => ({
  id: "l-1",
  date: "2026-09-08",
  start: "08:10",
  end: "09:00",
  // An instant that would draw elsewhere if it were read: the school's clock is what places the lesson.
  startsAt: "2026-09-08T00:00:00.000Z",
  endsAt: "2026-09-08T01:00:00.000Z",
  subjectId: "s-ma",
  subject: "Matematik",
  subjectColor: "#123456",
  room: "B204",
  teachers: ["AB", "CD"],
  status: "SCHEDULED",
  substitute: false,
  ...over,
});

describe("pupilWeekGrid", () => {
  it("places each entry by its date and the school's HH:MM", () => {
    const grid = pupilWeekGrid(
      {
        lessons: [lesson()],
        lunches: [{ id: "m-1", date: "2026-09-13", start: "11:40", end: "12:00" }],
        rasts: [{ id: "r-1", date: "2026-09-07", start: "09:40", end: "10:00", name: "Förmiddagsrast" }],
      },
      words,
    );
    expect(grid.lessons).toEqual([
      { id: "l-1", dayOfWeek: 2, startMinutes: 490, endMinutes: 540, title: "Matematik", subtitle: "AB, CD", room: "B204", color: "#123456", cancelled: false },
    ]);
    expect(grid.meals).toEqual([{ id: "m-1", dayOfWeek: 7, startMinutes: 700, endMinutes: 720, label: "Lunch" }]);
    expect(grid.rasts).toEqual([{ id: "r-1", dayOfWeek: 1, startMinutes: 580, endMinutes: 600, label: "Förmiddagsrast" }]);
  });

  it("marks a substituted lesson and names nobody, and says nothing where the school names nobody", () => {
    const { lessons } = pupilWeekGrid(
      {
        lessons: [lesson({ substitute: true, teachers: [] }), lesson({ teachers: [], room: null }), lesson({ status: "CANCELLED", teachers: [] })],
        lunches: [],
        rasts: [],
      },
      words,
    );
    expect(lessons.map((l) => [l.subtitle, l.room, l.cancelled])).toEqual([
      ["Vikarie", "B204", false],
      [undefined, undefined, false],
      [undefined, "B204", true],
    ]);
  });
});

describe("pupilWeekGrid, a lesson's marks", () => {
  it("puts the first mark's word on the card and all of them in what is said of it, and nothing on a plain lesson", () => {
    const { lessons } = pupilWeekGrid(
      { lessons: [lesson({ id: "marked" }), lesson({ id: "plain" })], lunches: [], rasts: [] },
      {
        ...words,
        marks: (entry) => (entry.id === "marked" ? [{ word: "Flyttad", text: "Flyttad från tis 10:15" }, { word: "Annan grupp", text: "Annan grupp" }] : []),
      },
    );
    expect(lessons.map((l) => [l.id, l.mark, l.markLabel])).toEqual([
      ["marked", "Flyttad", "Flyttad från tis 10:15, Annan grupp"],
      ["plain", undefined, undefined],
    ]);
    expect(lessons[1]).not.toHaveProperty("mark");
  });
});
