import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "use-intl";
import { describe, expect, it, vi } from "vitest";
import { DayTabs } from "@/components/schedule/board-keys";
import sv from "@/messages/sv.json";

// The page's own translators, over the Swedish messages, so that the buttons are drawn with the names a reader meets.
vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => createTranslator({ locale: "sv", messages: sv, namespace } as never),
  useLocale: () => "sv",
}));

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

  it("presses the button of the day that is shown and no other, and says so: 'och den dag som visas är nedtryckt' (g666 L-8, H06)", () => {
    const html = renderToStaticMarkup(createElement(DayTabs, { lessons: [{ dayOfWeek: 1 }, { dayOfWeek: 1 }, { dayOfWeek: 2 }] as never, dayCount: 5, shown: 2, onChoose: () => undefined }));
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((match) => match[0]);
    expect(buttons).toHaveLength(5);
    // One group, named as the manual names it, and one button for each day with the day and its count in its name.
    expect(html).toContain(`role="group" aria-label="${keys("dayPicker")}"`);
    expect(buttons[0]).toContain(`aria-label="${keys("dayTab", { day: "Måndag", count: 2 })}"`);
    const pressed = buttons.filter((button) => button.includes('aria-pressed="true"'));
    expect(pressed).toHaveLength(1);
    expect(pressed[0]).toContain(`aria-label="${keys("dayTab", { day: "Tisdag", count: 1 })}"`);
    expect(buttons.filter((button) => button.includes('aria-pressed="false"'))).toHaveLength(4);
    expect(MANUAL).toContain("och den dag som visas är nedtryckt");
  });

  it("is handed the day the grid draws: the pressed button is the column on the screen, not a day the grid does not show (g667: the call site)", () => {
    const grid = readFileSync(join(__dirname, "..", "components", "schedule", "timetable-grid.tsx"), "utf8");
    // The one day the grid shows on a phone, and the one it hands DayTabs; the lessons it draws are those of that day.
    expect(grid).toContain("const shownDay = narrow ? Math.min(dayCount, chosenDay ?? (new Date().getDay() || 7)) : null;");
    expect(grid).toContain("<keys.DayTabs lessons={lessons} dayCount={dayCount} shown={shownDay} onChoose={setChosenDay} notes={dayNotes} />");
    expect(grid).toContain("(!shownDay || lesson.dayOfWeek === shownDay)");
  });
});
