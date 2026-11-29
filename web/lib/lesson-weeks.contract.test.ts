import { describe, expect, it } from "vitest";
import fixture from "../../src/calendar/__fixtures__/lesson-weeks-cases.json";
import { addDays, runsInWeek, SCHOOL_DAYS, weeksOfYear } from "./placement-weeks";

/**
 * The weeks of a läsår and the days a lesson runs, the board's copy against the gateway's.
 *
 * web/lib/placement-weeks.ts is the browser's copy of src/calendar/lesson-weeks.ts (the weeks of a läsår that have a school day) and of the server's `runsOn`
 * (which days a lesson runs on), and both suites replay the same fixture, generated on the gateway side (lesson-weeks.spec.ts there). If they drift, the board
 * offers a week the gateway does not cut at, or draws a lesson in a week it does not run (E6).
 */

interface Window {
  recurrence: "ALL_WEEKS" | "ODD_WEEKS" | "EVEN_WEEKS";
  startDate: string | null;
  endDate: string | null;
  runs: string[];
}
interface Case {
  name: string;
  year: { startDate: string; endDate: string };
  mondays: string[];
  windows: Window[];
}

const { cases } = fixture as unknown as { cases: Case[] };

describe("the board reads the weeks as the gateway does", () => {
  it.each(cases.map((entry) => [entry.name, entry] as const))("%s: the Mondays of the weeks that have a school day", (_name, entry) => {
    expect(weeksOfYear(entry.year.startDate, entry.year.endDate).map((week) => week.monday)).toEqual(entry.mondays);
  });

  it.each(cases.flatMap((entry) => entry.windows.map((window) => [`${entry.name}: ${window.recurrence} ${window.startDate ?? "-"}..${window.endDate ?? "-"}`, entry, window] as const)))(
    "%s: the days the lesson runs on",
    (_name, entry, window) => {
      const ran: string[] = [];
      for (const week of weeksOfYear(entry.year.startDate, entry.year.endDate)) {
        for (let dayOfWeek = 1; dayOfWeek <= SCHOOL_DAYS; dayOfWeek += 1) {
          const day = addDays(week.monday, dayOfWeek - 1);
          if (day < entry.year.startDate || day > entry.year.endDate) continue;
          if (runsInWeek(window, dayOfWeek, week.monday)) ran.push(day);
        }
      }
      expect(ran).toEqual(window.runs);
    },
  );
});
