import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import sv from "@/messages/sv.json";

/**
 * Kontrollera veckan's own words, checked against the catalogues as the reader gets them. The component tests echo
 * keys, so they prove which sentence is said, never what the catalogue holds: "Åk 7 är minst 94 % full. Kör ändå?" is the
 * sentence the phase was asked for, and it is only ever read through the real ICU.
 */

const ROOT = join(__dirname, "..");
const SOURCE_DIRS = ["app", "components", "lib"];

const sourcesOf = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === ".next" ? [] : sourcesOf(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) ? [readFileSync(path, "utf8")] : [];
  });

const swedish = createTranslator({ locale: "sv", messages: sv, namespace: "weekCheck" });
const english = createTranslator({ locale: "en", messages: en, namespace: "weekCheck" });

describe("weekCheck", () => {
  it("asks the question the phase was written for, in both languages", () => {
    expect(swedish("ask.titleTight", { grades: "7", percent: 94 })).toBe("Åk 7 är minst 94 % full. Kör ändå?");
    expect(english("ask.titleTight", { grades: "7", percent: 94 })).toBe("Year 7 is at least 94 % full. Run anyway?");
    expect(swedish("ask.titleTight", { grades: "any", percent: 90 })).toBe("Klasserna med okänd årskurs är minst 90 % full. Kör ändå?");
    expect(english("ask.titleTight", { grades: "any", percent: 90 })).toBe("The classes of unknown year are at least 90 % full. Run anyway?");
  });

  it("says a year's share of its frame time, and what a year over it needs", () => {
    const none = { freeMinutes: 0, widenMinutes: 0 };
    expect(swedish("yearTight", { grades: "9", percent: 97, ...none })).toBe("Åk 9 ligger på minst 97 % av ramtiden.");
    expect(swedish("yearTight", { grades: "any", percent: 88, ...none })).toBe("Klasserna med okänd årskurs ligger på minst 88 % av ramtiden.");
    expect(swedish("yearOver", { grades: "9", demandMinutes: 2365, capacityMinutes: 2275, shortMinutes: 0 })).toBe(
      "Åk 9 behöver mer än ramtiden ger: minst 2365 av 2275 minuter.",
    );
    expect(english("yearTight", { grades: "9", percent: 97, ...none })).toBe("Year 9 is at least 97 % of the frame time.");
    expect(english("yearTight", { grades: "any", percent: 88, ...none })).toBe("The classes of unknown year are at least 88 % of the frame time.");
  });

  it("says how many minutes a year has to lose, or its frame times offer more, as lower limits, and what has no frame time to stand in", () => {
    expect(swedish("yearTight", { grades: "8", percent: 85, freeMinutes: 13, widenMinutes: 15 })).toBe(
      "Åk 8 ligger på minst 85 % av ramtiden: veckan måste minska med minst 13 minuter, eller ramtiderna ge minst 15 minuter mer, för att årskursen ska komma under gränsen för en trång vecka.",
    );
    expect(swedish("yearTight", { grades: "any", percent: 90, freeMinutes: 40, widenMinutes: 47 })).toContain("för att klasserna ska komma under gränsen");
    expect(english("yearTight", { grades: "8", percent: 85, freeMinutes: 13, widenMinutes: 15 })).toBe(
      "Year 8 is at least 85 % of the frame time: to get it under the limit for a tight week, the week has to lose at least 13 minutes, or the frame times offer at least 15 minutes more.",
    );
    expect(swedish("yearOver", { grades: "9", demandMinutes: 2365, capacityMinutes: 2275, shortMinutes: 90 })).toBe(
      "Åk 9 behöver mer än ramtiden ger: minst 2365 av 2275 minuter, så minst 90 minuter saknar plats i ramtiden.",
    );
    expect(english("yearOver", { grades: "9", demandMinutes: 2365, capacityMinutes: 2275, shortMinutes: 90 })).toBe(
      "Year 9 needs more than the frame time gives: at least 2365 of 2275 minutes, so at least 90 minutes have no frame time to stand in.",
    );
    // One minute is "1 minut" and "1 minute", never "1 minuter" (the engine can answer 1: a year at 1,871 of 2,200 minutes).
    expect(swedish("yearTight", { grades: "8", percent: 86, freeMinutes: 1, widenMinutes: 1 })).toContain("minska med minst 1 minut, eller ramtiderna ge minst 1 minut mer");
    expect(english("yearTight", { grades: "8", percent: 86, freeMinutes: 1, widenMinutes: 1 })).toContain("lose at least 1 minute, or the frame times offer at least 1 minute more");
    expect(swedish("yearOver", { grades: "9", demandMinutes: 2276, capacityMinutes: 2275, shortMinutes: 1 })).toContain("minst 1 minut saknar plats");
    expect(english("yearOver", { grades: "9", demandMinutes: 2276, capacityMinutes: 2275, shortMinutes: 1 })).toContain("at least 1 minute has no frame time");
    const accountSv = createTranslator({ locale: "sv", messages: sv, namespace: "generate.timeoutAccount" });
    const accountEn = createTranslator({ locale: "en", messages: en, namespace: "generate.timeoutAccount" });
    expect(accountSv("tightYear", { grades: "8", percent: 86, freeMinutes: 1 })).toBe("Åk 8: minst 86 %, minst 1 minut att frigöra");
    expect(accountEn("tightYear", { grades: "8", percent: 86, freeMinutes: 1 })).toBe("Year 8: at least 86 %, at least 1 minute to free");
    expect(accountSv("tightYear", { grades: "8", percent: 86, freeMinutes: 13 })).toBe("Åk 8: minst 86 %, minst 13 minuter att frigöra");
    const rowsSv = createTranslator({ locale: "sv", messages: sv, namespace: "engineMessages" });
    const rowsEn = createTranslator({ locale: "en", messages: en, namespace: "engineMessages" });
    const teacher = { requirements: 2, demandMinutes: 851, capacityMinutes: 1000, percent: 85, fullTeachers: 1, threshold: 85 };
    expect(rowsSv("TIGHT_TEACHER_LOAD", { ...teacher, freeMinutes: 1 })).toContain("Minst 1 minut mindre i veckan skulle ta läraren under det.");
    expect(rowsEn("TIGHT_TEACHER_LOAD", { ...teacher, freeMinutes: 1 })).toContain("At least 1 minute less a week would bring them under it.");
    expect(rowsEn("TIGHT_TEACHER_LOAD", { ...teacher, freeMinutes: 161 })).toContain("At least 161 minutes less a week");
    // The card says how many teachers the rows name: at most twelve, never "which" of twenty (MAX_FULL_TEACHERS_NAMED), and the one row of one.
    expect(accountSv("fullTeachers", { count: 20, threshold: 85 })).toContain("tar upp högst tolv av dem");
    expect(accountEn("fullTeachers", { count: 20, threshold: 85 })).toContain("name at most twelve of them");
    expect(accountSv("fullTeachers", { count: 1, threshold: 85 })).toContain("Raden under Upptäckta konflikter tar upp läraren");
    expect(accountEn("fullTeachers", { count: 1, threshold: 85 })).toContain("The row under Detected conflicts names the teacher");
    // The note under them says that they are lower limits and not that the week can then be placed, in both languages.
    expect(swedish("yearsBound")).toMatch(/minst-tal/);
    expect(swedish("yearsBound")).toMatch(/inte att veckan då går att lägga/);
    expect(english("yearsBound")).toMatch(/lower limits/);
    expect(english("yearsBound")).toMatch(/not that the week can then be placed/);
  });

  it("never gives a year's percent without the word for what it is: the least its week needs, as the engine's own row says it", () => {
    // The percentage is a lower bound whether or not the count finished (a year's least week is bounded from below, week_load.py),
    // and the row under it says "at least". A line that said "94 %" beside a row that said "at least 94 %" read as two figures.
    for (const [translate, word] of [[swedish, /minst/], [english, /at least/]] as const) {
      for (const key of ["yearTight", "ask.titleTight"] as const) {
        for (const grades of ["7", "any"]) {
          expect(translate(key, { grades, percent: 91, freeMinutes: 0, widenMinutes: 0 }), `${key} ${grades}`).toMatch(word);
        }
      }
    }
  });

  it("has a sentence for every verdict and everything a check can leave out", () => {
    // WeekCheckVerdict and WeekCheckSkipped (lib/week-check.ts), which the engine's schema lists by the same names.
    for (const verdict of ["OK", "TIGHT", "IMPOSSIBLE"]) {
      expect(swedish(`verdict.${verdict}` as never), verdict).not.toMatch(/^weekCheck\./);
      expect(english(`verdict.${verdict}` as never), verdict).not.toMatch(/^weekCheck\./);
    }
    for (const skipped of ["LUNCH_STAGE", "PLACEMENTS_PROBE", "WEEK_LOAD_DEADLINE", "ENGINE"]) {
      expect(swedish(`skipped.${skipped}` as never), skipped).not.toMatch(/^weekCheck\./);
      expect(english(`skipped.${skipped}` as never), skipped).not.toMatch(/^weekCheck\./);
    }
    expect(Object.keys(sv.weekCheck.verdict)).toEqual(["OK", "TIGHT", "IMPOSSIBLE"]);
    expect(Object.keys(sv.weekCheck.skipped)).toEqual(["LUNCH_STAGE", "PLACEMENTS_PROBE", "WEEK_LOAD_DEADLINE", "ENGINE"]);
  });

  it("never lets an OK read as a timetable that exists", () => {
    expect(sv.weekCheck.okBody).toContain("ingen garanti");
    expect(en.weekCheck.okBody).toContain("no guarantee");
  });

  it("says a check that did not finish as that, with its figures as lower bounds, in both languages", () => {
    expect(swedish("okCutTitle")).toBe("Förkontrollen hann inte räkna klart veckan");
    expect(english("okCutTitle")).toBe("The pre-check did not finish counting the week");
    expect(sv.weekCheck.okCutBody).toContain("ingen garanti");
    expect(en.weekCheck.okCutBody).toContain("no guarantee");
    expect(swedish("atLeast")).toContain("lägst så höga");
    // It stands under a year over its frame time as well, whose line says minutes and no percent ("minst 2365 av 2275 minuter"), as the
    // English says "figures": a note about "Procenttalen" under a list with none is a note about nothing.
    expect(swedish("atLeast")).not.toMatch(/procent/i);
    expect(english("atLeast")).toContain("at least");
  });

  it("asks for the refused run in the run history in words a reader has", () => {
    expect(sv.weekCheck.ask.bodyImpossible).toBe(
      "Generera skulle neka veckan inom några sekunder. Kör den ändå om du vill ha den nekade körningen i körhistoriken.",
    );
    expect(sv.weekCheck.ask.bodyImpossible).not.toContain("nekan");
  });

  it("has no sentence that nothing says", () => {
    const code = SOURCE_DIRS.flatMap((dir) => sourcesOf(join(ROOT, dir))).join("\n");
    const flat = (catalogue: Record<string, unknown>, prefix = ""): string[] =>
      Object.entries(catalogue).flatMap(([key, value]) =>
        value !== null && typeof value === "object" ? flat(value as Record<string, unknown>, `${prefix}${key}.`) : [`${prefix}${key}`],
      );
    // verdict.* and skipped.* are said through a template (`verdict.${...}`), which is held by the test above.
    const unused = flat(sv.weekCheck).filter(
      (key) => !/^(verdict|skipped)\./.test(key) && !code.includes(`"${key}"`) && !code.includes(`weekCheck.${key}`),
    );
    expect(unused).toEqual([]);
  });
});
