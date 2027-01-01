import { describe, expect, it } from "vitest";
import { parsePastedMenu } from "./school-menu-paste";

// Monday 11 January 2027, in ISO week 2.
const FIRST = "2027-01-11";
const read = (text: string, first = FIRST) => {
  const { days, unplaced } = parsePastedMenu(text, first);
  return { days: Object.fromEntries(days.map((day) => [day.date, day.lines])), unplaced };
};
const days = (text: string, first = FIRST) => read(text, first).days;

describe("parsePastedMenu", () => {
  it("takes a week of weekdays, with the dish on the day's line or under it", () => {
    expect(days("Måndag: Fisk\nTisdag - Soppa\nOnsdag\n  Pannkakor\n  Vegetariskt: linser\n\nTors. Köttbullar\nfredag Pasta")).toEqual({
      "2027-01-11": ["Fisk"],
      "2027-01-12": ["Soppa"],
      "2027-01-13": ["Pannkakor", "Vegetariskt: linser"],
      "2027-01-14": ["Köttbullar"],
      "2027-01-15": ["Pasta"],
    });
  });

  it("reads English days and short forms, and a ring written apart", () => {
    expect(days("Mon: Fish\nTue Soup\nWed. Pasta\nMa\u030Angdag: Gröt")).toEqual({
      "2027-01-11": ["Fish"],
      "2027-01-12": ["Soup"],
      "2027-01-13": ["Pasta"],
      "2027-01-18": ["Gröt"],
    });
  });

  it("does not take a dish for a day", () => {
    expect(days("Måndag\nTisdagssoppa\nFri från nötter\n1/2 kyckling\n11 portioner ris\nMåndag-fredag: frukt")).toEqual({
      "2027-01-11": ["Tisdagssoppa", "Fri från nötter", "1/2 kyckling", "11 portioner ris", "Måndag-fredag: frukt"],
    });
    expect(days("Fri: Pannkakor")).toEqual({ "2027-01-15": ["Pannkakor"] });
  });

  it("takes dates in three ways, with or without a weekday", () => {
    expect(days("2027-01-11 Fisk\n12/1 Soppa\n13 januari: Pasta\nTorsdag den 14 jan. Gröt\nFredag (15/1)\nPaj")).toEqual({
      "2027-01-11": ["Fisk"],
      "2027-01-12": ["Soppa"],
      "2027-01-13": ["Pasta"],
      "2027-01-14": ["Gröt"],
      "2027-01-15": ["Paj"],
    });
  });

  it("puts a date without a year nearest the first week", () => {
    expect(days("31/12 Fisk", "2027-01-04")).toEqual({ "2026-12-31": ["Fisk"] });
    expect(days("4/1 Fisk", "2026-12-28")).toEqual({ "2027-01-04": ["Fisk"] });
  });

  it("lets the date win over the weekday, and says so", () => {
    expect(parsePastedMenu("Måndag 12/1: Fisk", FIRST).days).toEqual([{ date: "2027-01-12", lines: ["Fisk"], writtenWeekday: 1 }]);
    expect(parsePastedMenu("Tisdag 12/1: Fisk", FIRST).days).toEqual([{ date: "2027-01-12", lines: ["Fisk"] }]);
    // The day after a wrong date stays in the same week.
    expect(Object.keys(days("Måndag: a\nTisdag 14/1: b\nOnsdag: c"))).toEqual(["2027-01-11", "2027-01-13", "2027-01-14"]);
  });

  it("moves to the week a line names", () => {
    expect(days("Vecka 4\nMåndag: Fisk\nMatsedel v. 5 (1–5 februari)\nTisdag: Soppa\nv.3: Onsdag Gröt")).toEqual({
      "2027-01-25": ["Fisk"],
      "2027-02-02": ["Soppa"],
      "2027-01-20": ["Gröt"],
    });
    // Week 53 of 2026 is the week before week 1 of 2027.
    expect(days("Vecka 53\nMåndag: Fisk", "2027-01-04")).toEqual({ "2026-12-28": ["Fisk"] });
    expect(parsePastedMenu("Vecka 4 – Temavecka Italien\nMåndag: Fisk", FIRST).unplaced).toEqual(["Temavecka Italien"]);
  });

  it("goes on to the next week when the days start over", () => {
    expect(days("Måndag: a\nFredag: b\nMåndag: c\nOnsdag: d\nTisdag: e")).toEqual({
      "2027-01-11": ["a"],
      "2027-01-15": ["b"],
      "2027-01-18": ["c"],
      "2027-01-20": ["d"],
      "2027-01-26": ["e"],
    });
    expect(days("Måndag: a\nMåndag: b")).toEqual({ "2027-01-11": ["a"], "2027-01-18": ["b"] });
  });

  it("reads a table out of a spreadsheet, the first column the day and the rest lines", () => {
    expect(read('Dag\tRätt\tVegetariskt\nMåndag\tFisk, potatis och sås\tLinsgryta\n\t"Bröd\nFrukt"\t\n12/1\t- Soppa\t\nTips\tÄt frukost')).toEqual({
      days: {
        "2027-01-11": ["Fisk, potatis och sås", "Linsgryta", "Bröd", "Frukt"],
        "2027-01-12": ["Soppa"],
      },
      unplaced: ["Dag Rätt Vegetariskt", "Tips Ät frukost"],
    });
  });

  it("keeps apart what comes before the first day", () => {
    expect(read("Välkommen till köket!\n• Måndag: Fisk\n• Ris")).toEqual({ days: { "2027-01-11": ["Fisk", "Ris"] }, unplaced: ["Välkommen till köket!"] });
    expect(read("  \n\t\n")).toEqual({ days: {}, unplaced: [] });
  });
});
