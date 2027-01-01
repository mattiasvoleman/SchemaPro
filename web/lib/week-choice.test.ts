import { describe, expect, it } from "vitest";
import { dateOfWeekday, inYear, lessonsOfWeek, mondayOf, runsOn, startWeek } from "./week-choice";

const YEAR = { startDate: "2026-08-15", endDate: "2027-06-11" };

describe("week-choice", () => {
  it("finds the week's Monday and the dates of its weekdays, over a month and a year's end", () => {
    expect(mondayOf("2027-01-03")).toBe("2026-12-28");
    expect(mondayOf("2026-12-28")).toBe("2026-12-28");
    expect(dateOfWeekday("2026-12-28", 4)).toBe("2026-12-31");
    expect(dateOfWeekday("2026-12-28", 5)).toBe("2027-01-01");
    expect(dateOfWeekday("2027-03-22", 7)).toBe("2027-03-28");
  });

  it("starts at today where the year holds it, else at the year's first whole week", () => {
    // The year starts on a Saturday: that week holds no school day of it, on the Saturday or the Sunday.
    expect(["2026-08-15", "2026-08-16"].map((today) => startWeek(YEAR, today))).toEqual(["2026-08-17", "2026-08-17"]);
    // A Saturday of a week with school days stays today.
    expect(startWeek(YEAR, "2026-08-22")).toBe("2026-08-22");
    expect(startWeek(YEAR, "2027-06-11")).toBe("2027-06-11");
    // The year starts on a Saturday: its first whole week is the next one.
    expect(startWeek(YEAR, "2026-08-14")).toBe("2026-08-17");
    expect(startWeek(YEAR, "2027-06-12")).toBe("2026-08-17");
    expect(startWeek({ startDate: "2026-08-17T00:00:00.000Z", endDate: "2027-06-11T00:00:00.000Z" }, "2026-01-01")).toBe("2026-08-17");
  });

  it("knows a day of the year from another, also one of a year of six figures", () => {
    expect(["2026-08-15", "2027-06-11"].map((day) => inYear(day, YEAR))).toEqual([true, true]);
    // 202608-01-01 sorts between the two as text.
    expect(["2026-08-14", "2027-06-12", "0002-01-13", "202608-01-01"].map((day) => inYear(day, YEAR))).toEqual([false, false, false, false]);
  });

  it("holds both ends of a lesson's dates, and an open end", () => {
    const span = { startDate: "2027-01-04", endDate: "2027-01-08" };
    expect(["2027-01-03", "2027-01-04", "2027-01-08", "2027-01-09"].map((on) => runsOn(span, on))).toEqual([false, true, true, false]);
    expect(runsOn({ startDate: "2027-01-04T00:00:00.000Z" }, "2027-01-04")).toBe(true);
    expect(runsOn({ startDate: null, endDate: null }, "2027-01-04")).toBe(true);
  });

  it("judges each lesson on the date of its own weekday", () => {
    const lessons = [
      { id: "ends-tuesday", dayOfWeek: 2, startDate: null, endDate: "2027-01-05" },
      { id: "ends-tuesday-on-wednesday", dayOfWeek: 3, startDate: null, endDate: "2027-01-05" },
      { id: "starts-wednesday", dayOfWeek: 3, startDate: "2027-01-06", endDate: null },
      { id: "starts-wednesday-on-tuesday", dayOfWeek: 2, startDate: "2027-01-06", endDate: null },
      { id: "undated", dayOfWeek: 1 },
    ];
    expect(lessonsOfWeek(lessons, "2027-01-04", YEAR).map((lesson) => lesson.id)).toEqual(["ends-tuesday", "starts-wednesday", "undated"]);
  });

  it("holds no weekday outside the year, whatever the lesson's dates say", () => {
    const lessons = [1, 3, 5].map((dayOfWeek) => ({ id: String(dayOfWeek), dayOfWeek }));
    // The year from a Wednesday, and to a Wednesday.
    expect(lessonsOfWeek(lessons, "2027-01-04", { startDate: "2027-01-06", endDate: "2027-06-11" }).map((lesson) => lesson.id)).toEqual(["3", "5"]);
    expect(lessonsOfWeek(lessons, "2027-01-04", { startDate: "2026-08-17T00:00:00.000Z", endDate: "2027-01-06T00:00:00.000Z" }).map((lesson) => lesson.id)).toEqual(["1", "3"]);
  });
});

describe("week-choice — a week that is partly of the year (g906)", () => {
  it("stays at today where any weekday of today's week is a day of the year", () => {
    // The year from a Wednesday: the Thursday of that week is today and stays.
    expect(startWeek({ startDate: "2026-08-19", endDate: "2027-06-11" }, "2026-08-20")).toBe("2026-08-20");
    // The year to a Wednesday: the Tuesday of that week is today and stays.
    expect(startWeek({ startDate: "2026-08-17", endDate: "2027-06-09" }, "2027-06-08")).toBe("2027-06-08");
  });
});
