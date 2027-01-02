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
    expect(days("Mon: Fish\nTue Soup\nWed. Pasta\nMa\u030Andag: Gröt")).toEqual({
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
  });

  it("takes the same weekday again for the same day", () => {
    expect(days("Måndag: Fisk\nMåndag vegetariskt: Linser\nTisdag: Soppa\nTisdag: Sallad\nMåndag: Korv")).toEqual({
      "2027-01-11": ["Fisk", "vegetariskt: Linser"],
      "2027-01-12": ["Soppa", "Sallad"],
      "2027-01-18": ["Korv"],
    });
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

  it("takes a line of dates for a week's title, and no day of it", () => {
    for (const title of ["18/1 - 22/1", "18/1–22/1", "18 januari - 22 januari", "Vecka 3\n18/1 - 22/1", "Måndag 18/1 - fredag 22/1"]) {
      expect(days(`${title}\nMåndag: Fisk\nTisdag: Soppa`)).toEqual({ "2027-01-18": ["Fisk"], "2027-01-19": ["Soppa"] });
    }
  });

  it("reads a week's title with other words before it", () => {
    for (const title of ["Skolmatsedel vecka 3", "Matsedel Björkskolan v.3", "Veckans meny, vecka 3", "Matsedel januari vecka 3"]) {
      expect(days(`${title}\nMåndag: Fisk`)).toEqual({ "2027-01-18": ["Fisk"] });
    }
  });

  it("reads a date set apart from its weekday, and not a half chicken", () => {
    expect(days("Måndag - 18/1\nFisk\nTisdag – 19 januari\nSoppa")).toEqual({ "2027-01-18": ["Fisk"], "2027-01-19": ["Soppa"] });
    expect(days("Måndag: 18/1\nFisk")).toEqual({ "2027-01-18": ["Fisk"] });
    expect(days("Måndag: 1/2 kyckling\nTisdag - 1 maj-buffé")).toEqual({ "2027-01-11": ["1/2 kyckling"], "2027-01-12": ["1 maj-buffé"] });
  });

  it("keeps a day's lines when one of them holds a tab", () => {
    expect(read("Måndag\nFisk\nVegetariskt:\tlinser\nTisdag\nSoppa")).toEqual({ days: { "2027-01-11": ["Fisk", "Vegetariskt: linser"], "2027-01-12": ["Soppa"] }, unplaced: [] });
    expect(days("Måndag\n1.\tFisk\n2.\tLinser")).toEqual({ "2027-01-11": ["Fisk", "Linser"] });
  });

  it("takes two rows of one weekday for one day", () => {
    expect(days("Måndag\tKöttbullar\nMåndag\tLinsbiffar\nTisdag\tFisk")).toEqual({ "2027-01-11": ["Köttbullar", "Linsbiffar"], "2027-01-12": ["Fisk"] });
  });

  it("moves to the week of a span written with its last date only", () => {
    for (const title of ["18-22/1", "18–22 januari", "Matsedel 18/1 - 22/1", "Lunch 18 – 22 januari 2027"]) {
      expect(days(`${title}\nMåndag: Fisk\nTisdag: Soppa`)).toEqual({ "2027-01-18": ["Fisk"], "2027-01-19": ["Soppa"] });
    }
    // Over the turn of a month the last date says which week it is.
    expect(days("29-2/4\nMåndag: Fisk")).toEqual({ "2027-03-29": ["Fisk"] });
    // A day with a dish after its dates is no title.
    expect(days("Måndag 18/1 - 22/1 stängt")).toEqual({ "2027-01-18": ["22/1 stängt"] });
  });

  it("reads a weekday with marks or a picture about it", () => {
    for (const heading of ["Fredag!", "**Fredag**", "Fredag🍕", "🍽️ Fredag", "## Fredag", "**Fredag:**", "Fredag 🎉"]) {
      expect(read(`Måndag: Fisk\n${heading}\nPizza`)).toEqual({ days: { "2027-01-11": ["Fisk"], "2027-01-15": ["Pizza"] }, unplaced: [] });
    }
    expect(days("**Måndag:** Fisk\n**Tisdag 19/1** Soppa\nOnsdag! Pannkakor")).toEqual({
      "2027-01-11": ["Fisk"],
      "2027-01-19": ["Soppa"],
      "2027-01-20": ["Pannkakor"],
    });
    expect(days("**Vecka 3**\n**Måndag:**\n**Fisk**\n**19/1** Soppa")).toEqual({ "2027-01-18": ["Fisk"], "2027-01-19": ["Soppa"] });
  });

  it("gives both days what a line that names two holds", () => {
    for (const heading of ["Onsdag/torsdag:", "Onsdag och torsdag:", "Onsdag & torsdag", "Wednesday and Thursday:"]) {
      expect(days(`${heading} Pannkakor\nSylt\nFredag: Fisk`)).toEqual({
        "2027-01-13": ["Pannkakor", "Sylt"],
        "2027-01-14": ["Pannkakor", "Sylt"],
        "2027-01-15": ["Fisk"],
      });
    }
    expect(days("Onsdag/torsdag 20/1\nSoppa")).toEqual({ "2027-01-20": ["Soppa"], "2027-01-21": ["Soppa"] });
    // A dish after a day is no second day.
    expect(days("Måndag och tisdagssoppa\nTorsdag, fri lunch")).toEqual({ "2027-01-11": ["och tisdagssoppa"], "2027-01-14": ["fri lunch"] });
  });

  it("takes a compound word for a dish, not a date or a week", () => {
    expect(days("Måndag\n1 maj-buffé\n6 juni-tårta\nV8 grönsaksjuice")).toEqual({ "2027-01-11": ["1 maj-buffé", "6 juni-tårta", "V8 grönsaksjuice"] });
    expect(days("Måndag - 1 maj-buffé")).toEqual({ "2027-01-11": ["1 maj-buffé"] });
    for (const title of ["v3", "V 3", "v3:", "v3 - Italien", "v3 (18–22 januari)", "v3 januari", "V.3 Temavecka", "Vecka 3 Temavecka"]) {
      expect(days(`${title}\nMåndag: Fisk`)).toEqual({ "2027-01-18": ["Fisk"] });
    }
    expect(days("v3 Onsdag Gröt")).toEqual({ "2027-01-20": ["Gröt"] });
  });

  it("reads a date set apart by a pipe, a dot, or before small letters where it is the weekday named", () => {
    for (const heading of ["Måndag | 18/1", "Måndag 18.1", "Måndag - 18.1.", "Måndag (18.1)", "Måndag - 18/1 köttbullar", "Måndag: 18 januari köttbullar", "Måndag | 18/1 | köttbullar"]) {
      const found = days(`${heading}\nFisk`);
      expect(Object.keys(found)).toEqual(["2027-01-18"]);
      expect(found["2027-01-18"]!.at(-1)).toBe("Fisk");
    }
    expect(days("Måndag - 18/1 köttbullar")).toEqual({ "2027-01-18": ["köttbullar"] });
    // A part of a whole stays a dish, though 1 February is a Monday; so does a measure, and a date that is another day.
    expect(days("Måndag: 1/2 kyckling")).toEqual({ "2027-01-11": ["1/2 kyckling"] });
    expect(days("Måndag 1.5 liter mjölk")).toEqual({ "2027-01-11": ["1.5 liter mjölk"] });
    expect(days("Tisdag - 18/1 köttbullar")).toEqual({ "2027-01-12": ["18/1 köttbullar"] });
    // Set apart and followed by nothing it is the date, and says that it is another day.
    expect(parsePastedMenu("Tisdag - 18/1", FIRST).days).toEqual([{ date: "2027-01-18", lines: [], writtenWeekday: 2 }]);
  });

  it("takes a day's name after its date for no dish, and says where the two disagree", () => {
    expect(days("18/1 Måndag\nFisk\n19 januari, tisdag: Soppa\n2027-01-20 Onsdagssoppa")).toEqual({
      "2027-01-18": ["Fisk"],
      "2027-01-19": ["Soppa"],
      "2027-01-20": ["Onsdagssoppa"],
    });
    expect(parsePastedMenu("18/1 Tisdag: Fisk", FIRST).days).toEqual([{ date: "2027-01-18", lines: ["Fisk"], writtenWeekday: 2 }]);
  });

  it("takes a column of dates beside the days for the days' dates", () => {
    expect(read("Måndag\t18/1\tKöttbullar\nTisdag\t19 januari\tFisk")).toEqual({
      days: { "2027-01-18": ["Köttbullar"], "2027-01-19": ["Fisk"] },
      unplaced: [],
    });
  });

  it("keeps a list's lines in a pasted document with the day above", () => {
    expect(read("Måndag\no\tFisk\n-\tLinser\n§\tBröd\na)\tFrukt")).toEqual({
      days: { "2027-01-11": ["Fisk", "Linser", "Bröd", "Frukt"] },
      unplaced: [],
    });
  });

  it("lets a written date move the days after it, and a week's line start the week afresh", () => {
    expect(days("18/1: a\nTisdag: b")).toEqual({ "2027-01-18": ["a"], "2027-01-19": ["b"] });
    // Neither the day before the week's line nor its weekday is remembered.
    expect(read("Fredag: a\nVecka 5\nOm köket\nMåndag: b")).toEqual({
      days: { "2027-01-15": ["a"], "2027-02-01": ["b"] },
      unplaced: ["Om köket"],
    });
  });

  it("takes a span of dates for a title also with its week, its year or the days' names", () => {
    for (const title of ["18/1-22/1 (v. 3)", "18/1-22/1 vecka 3", "18/1 - 22/1 2027", "18/1 - 22/1 Lunch", "Måndag 18 – fredag 22 januari", "18/1 t.o.m. 22/1"]) {
      expect(read(`${title}\nMåndag: Fisk\nTisdag: Soppa`, "2027-01-18"), title).toEqual({ days: { "2027-01-18": ["Fisk"], "2027-01-19": ["Soppa"] }, unplaced: [] });
    }
  });

  it("does not take a note or a dish among the days for a week's title", () => {
    for (const line of ["Matsedeln för vecka 4 kommer på fredag.", "Lunchsallad v. 4: Caesarsallad"]) {
      expect(days(`Vecka 3\nMåndag: Fisk\n${line}\nTisdag: Soppa`)).toEqual({ "2027-01-18": ["Fisk", line], "2027-01-19": ["Soppa"] });
    }
    expect(days("Måndag: Fisk\nSkolmatsedel vecka 5\nMåndag: Soppa")).toEqual({ "2027-01-11": ["Fisk"], "2027-02-01": ["Soppa"] });
  });

  it("reads a week's short line before a menu's name, and a spreadsheet's date cells", () => {
    expect(days("V 3 Lunchmatsedel\nMåndag: Fisk")).toEqual({ "2027-01-18": ["Fisk"] });
    expect(days("Måndag\t18-jan\tFisk\nTisdag\t19.1\tSoppa")).toEqual({ "2027-01-18": ["Fisk"], "2027-01-19": ["Soppa"] });
    expect(days("18-jan\tFisk\n19.1\tSoppa")).toEqual({ "2027-01-18": ["Fisk"], "2027-01-19": ["Soppa"] });
  });

  it("keeps apart what comes before the first day", () => {
    expect(read("Välkommen till köket!\n• Måndag: Fisk\n• Ris")).toEqual({ days: { "2027-01-11": ["Fisk", "Ris"] }, unplaced: ["Välkommen till köket!"] });
    expect(read("  \n\t\n")).toEqual({ days: {}, unplaced: [] });
  });
});
