import { describe, expect, it } from "vitest";
import { dayFlags, type FlaggedLesson } from "./day-flags";
import type { Rast } from "./rasts";

const lesson = (start: string, end: string, over: Partial<FlaggedLesson> = {}): FlaggedLesson => ({
  studentGroupId: "7A",
  dayOfWeek: 1,
  startTime: `${start}:00`,
  endTime: `${end}:00`,
  recurrence: "ALL_WEEKS",
  startDate: null,
  endDate: null,
  ...over,
});

const rast = (over: Partial<Rast> = {}): Rast => ({
  id: "r",
  name: "Förmiddagsrast",
  minGradeLevel: 7,
  maxGradeLevel: 9,
  dayOfWeek: null,
  startTime: "09:42:00",
  endTime: "09:58:00",
  requiresLessonBefore: false,
  ...over,
});

const span = { min: 7, max: 7 };

describe("dayFlags, the day headings of a class's week", () => {
  it("counts the lessons on a rast, the rast rounded outward to five minutes and its edges free", () => {
    const lessons = [lesson("08:50", "09:45"), lesson("10:00", "11:00"), lesson("09:00", "09:40")];
    expect(dayFlags(lessons, "7A", [rast()], span, null)).toEqual(new Map([[1, { over: null, onRast: 1 }]]));
  });

  it("rounds the rast's end up to the next five minutes, and its start down", () => {
    // The rast is 09:42–09:58: the board keeps it as 09:40–10:00, as Generera does.
    expect(dayFlags([lesson("09:59", "11:00")], "7A", [rast()], span, null).get(1)?.onRast).toBe(1);
    expect(dayFlags([lesson("08:50", "09:41")], "7A", [rast()], span, null).get(1)?.onRast).toBe(1);
  });

  it("reaches no rast of other years, and no day of a lesson set aside", () => {
    expect(dayFlags([lesson("09:00", "10:00")], "7A", [rast({ minGradeLevel: 4, maxGradeLevel: 6 })], span, null).size).toBe(0);
    expect(dayFlags([lesson("09:00", "10:00", { isParked: true })], "7A", [rast()], span, null).size).toBe(0);
  });

  it("says a day past the maximum with its count, and none at the maximum", () => {
    const hours = [lesson("08:00", "09:00"), lesson("10:00", "11:00"), lesson("11:00", "12:00")];
    expect(dayFlags(hours, "7A", [], span, 2)).toEqual(new Map([[1, { over: 3, onRast: 0 }]]));
    expect(dayFlags(hours, "7A", [], span, 3).size).toBe(0);
  });

  it("counts a lesson the class is also given, and not another group's", () => {
    const lessons = [lesson("08:00", "09:00"), lesson("10:00", "11:00", { studentGroupId: "7B", extraGroupIds: ["7A"] }), lesson("11:00", "12:00", { studentGroupId: "7B" })];
    expect(dayFlags(lessons, "7A", [], span, 1).get(1)?.over).toBe(2);
  });

  it("counts odd and even weeks apart, and terms apart", () => {
    const halves = [lesson("08:00", "09:00"), lesson("10:00", "11:00", { recurrence: "ODD_WEEKS" }), lesson("10:00", "11:00", { recurrence: "EVEN_WEEKS" })];
    expect(dayFlags(halves, "7A", [], span, 2).size).toBe(0);
    const terms = [lesson("08:00", "09:00"), lesson("10:00", "11:00", { startDate: "2026-08-18", endDate: "2026-12-18" }), lesson("10:00", "11:00", { startDate: "2027-01-11", endDate: "2027-06-10" })];
    expect(dayFlags(terms, "7A", [], span, 2).size).toBe(0);
    expect(dayFlags([...terms, lesson("13:00", "14:00", { startDate: "2027-01-11" })], "7A", [], span, 2).get(1)?.over).toBe(3);
  });
});
