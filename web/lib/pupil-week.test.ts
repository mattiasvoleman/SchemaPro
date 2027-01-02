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
  const moved = { kind: "moved" as const, word: "Flyttad", text: "Flyttad från tis 10:15" };
  const study = { kind: "study" as const, word: "Självstudier", text: "Självstudier" };
  const switched = { kind: "otherGroup" as const, word: "Bytt lektion", text: "Bytt lektion" };
  const room = { kind: "room" as const, word: "Ny sal", text: "Ny sal" };
  const drawn = (marks: Array<typeof moved | typeof study | typeof switched | typeof room>, over: Partial<FamilyLesson> = {}) =>
    pupilWeekGrid({ lessons: [lesson(over)], lunches: [], rasts: [] }, { ...words, marks: () => marks }).lessons[0]!;

  it("puts the move's word in the card's corner and its sentence with it, and nothing on a plain lesson", () => {
    expect([drawn([moved]).mark, drawn([moved]).markLabel, drawn([moved]).subtitle]).toEqual(["Flyttad", "Flyttad från tis 10:15", "AB, CD"]);
    expect(drawn([])).not.toHaveProperty("mark");
    expect(drawn([study])).not.toHaveProperty("mark");
    expect(drawn([switched])).not.toHaveProperty("markLabel");
  });

  it("says supervised study in the teachers' place and a switched lesson before whoever holds it", () => {
    expect(drawn([study], { teachers: [] }).subtitle).toBe("Självstudier");
    expect(drawn([switched]).subtitle).toBe("Bytt lektion · AB, CD");
    expect(drawn([switched], { substitute: true, teachers: [] }).subtitle).toBe("Bytt lektion · Vikarie");
    const both = drawn([study, moved, switched]);
    expect([both.subtitle, both.mark]).toEqual(["Bytt lektion · Självstudier", "Flyttad"]);
  });

  it("puts a new room's word in the corner, and on the line where the corner has the move's", () => {
    const alone = drawn([room]);
    expect([alone.mark, alone.markLabel, alone.subtitle]).toEqual(["Ny sal", "Ny sal", "AB, CD"]);
    expect(alone).not.toHaveProperty("lineMarks");
    const both = drawn([moved, room, switched]);
    expect([both.mark, both.markLabel, both.subtitle]).toEqual(["Flyttad", "Flyttad från tis 10:15", "Bytt lektion · Ny sal · AB, CD"]);
    expect(both.lineMarks).toEqual(["Bytt lektion", "Ny sal"]);
  });

  it("keeps what the line says of a change, for a card that draws no line", () => {
    expect(drawn([study, moved, switched]).lineMarks).toEqual(["Självstudier", "Bytt lektion"]);
    expect(drawn([moved])).not.toHaveProperty("lineMarks");
    expect(drawn([])).not.toHaveProperty("lineMarks");
  });
});
