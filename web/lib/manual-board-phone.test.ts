import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTranslator } from "use-intl";
import { describe, expect, it } from "vitest";
import sv from "@/messages/sv.json";

/*
 * The user manual (5.3) on the board's day buttons, which the board draws on a phone in the place of the week (components/schedule/board-keys.tsx DayTabs). The test that holds the manual to the page's buttons
 * (src/manual-board.spec.ts) reads the board at 1280 px and does not see them (g660 N7), so the manual says them in one sentence and this holds the sentence to the page's own: the name of the group, and the
 * name each button has, as the page words them (day and count).
 */
const MANUAL = readFileSync(join(__dirname, "..", "..", "docs", "manual", "anvandarmanual.html"), "utf8").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const keys = createTranslator({ locale: "sv", messages: sv, namespace: "boardKeys" }) as unknown as (key: string, values?: Record<string, string | number>) => string;

describe("anvandarmanual 5.3, the board on a phone", () => {
  it("names the group of day buttons and a day button the way the page names them, and says that they are only on a narrow screen", () => {
    expect(MANUAL).toContain(keys("dayPicker"));
    expect(MANUAL).toContain(keys("dayTab", { day: "Måndag", count: 2 }));
    expect(MANUAL).toContain("På en smal skärm (under 768 px, som en telefon) ritar brädet en dag i taget");
  });

  it("says 768 px as the page does: the board draws the day buttons from a screen narrower than 768 px (max-width: 767px)", () => {
    const grid = readFileSync(join(__dirname, "..", "components", "schedule", "timetable-grid.tsx"), "utf8");
    expect(grid).toContain('const NARROW = "(max-width: 767px)";');
    expect(MANUAL).toContain("under 768 px");
  });
});
