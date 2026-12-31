import { expect, test, type Page } from "@playwright/test";
import { freezeClock, settle, signIn } from "./signed-in";
import type { Persona } from "./stub/sessions";

/**
 * The app's top row (menu, language, theme, bell, account) on a phone with twice the text size: nothing of it past the window's edge, and no button gone or made smaller to get it
 * there. jsdom lays nothing out, so only a browser can say.
 */

const START: Record<Persona, string> = { admin: "/admin", teacher: "/teacher", student: "/student", guardian: "/guardian" };

/** What each button measured at 320 px and 200 % text before the row was made to fit: menu, language, theme, bell, account. */
const AT_LEAST = [
  { width: 32, height: 72 },
  { width: 32, height: 72 },
  { width: 32, height: 72 },
  { width: 32, height: 72 },
  { width: 72, height: 72 },
];

async function open(page: Page, baseURL: string, persona: Persona, locale: "sv" | "en", width: number, textSize: string) {
  await signIn(page.context(), persona, baseURL);
  await freezeClock(page);
  await page.setViewportSize({ width, height: 800 });
  await page.goto(`/${locale}${START[persona]}`);
  await settle(page);
  await page.addStyleTag({ content: `html { font-size: ${textSize}; }` });
}

/** The row's buttons and whatever of the row reaches outside the window. */
const measure = (page: Page) =>
  page.locator("header:has(+ #main)").evaluate((header) => {
    const outside = [header, ...header.querySelectorAll("*")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && (box.right > window.innerWidth + 0.5 || box.left < -0.5);
      })
      .map((element) => element.getAttribute("aria-label") ?? element.tagName.toLowerCase());
    const buttons = [...header.querySelectorAll("button")]
      .map((button) => button.getBoundingClientRect())
      .filter((box) => box.width > 0)
      .map((box) => ({ left: box.left, right: box.right, width: box.width, height: box.height }));
    const style = getComputedStyle(header);
    return { outside, buttons, gap: style.columnGap, padding: style.paddingLeft };
  });

for (const persona of Object.keys(START) as Persona[]) {
  for (const locale of ["sv", "en"] as const) {
    test(`the top row of ${persona} in ${locale} at 320 px with 200 % text stands inside the window`, async ({ page, baseURL }) => {
      await open(page, baseURL!, persona, locale, 320, "200%");
      const { outside, buttons } = await measure(page);
      expect(outside).toEqual([]);
      expect(buttons).toHaveLength(AT_LEAST.length);
      for (const [index, button] of buttons.entries()) {
        expect(button.width, `button ${index} width`).toBeGreaterThanOrEqual(AT_LEAST[index]!.width - 0.5);
        expect(button.height, `button ${index} height`).toBeGreaterThanOrEqual(AT_LEAST[index]!.height - 0.5);
        if (index > 0) expect(button.left, `button ${index} over the one before`).toBeGreaterThanOrEqual(buttons[index - 1]!.right);
      }
    });
  }
}

// The space between and beside the buttons: as it was at the text size most have and on wider screens, and at most a share of a narrow window with large text.
for (const [width, textSize, gap, padding] of [
  [320, "100%", "12px", "16px"],
  [320, "200%", "12px", "16px"],
  [375, "100%", "12px", "16px"],
  [639, "100%", "12px", "16px"],
  [640, "100%", "12px", "24px"],
  [768, "100%", "12px", "24px"],
  [1280, "200%", "24px", "48px"],
] as const) {
  test(`the top row at ${width} px with ${textSize} text keeps its spacing`, async ({ page, baseURL }) => {
    await open(page, baseURL!, "admin", "sv", width, textSize);
    const row = await measure(page);
    expect([row.gap, row.padding]).toEqual([gap, padding]);
    expect(row.outside).toEqual([]);
  });
}

test("at 320 px with the usual text size every button stands where it stood, at its size", async ({ page, baseURL }) => {
  await open(page, baseURL!, "admin", "sv", 320, "100%");
  const { buttons } = await measure(page);
  expect(buttons.map((button) => [button.left, button.width, button.height])).toEqual([16, 124, 172, 220, 268].map((left) => [left, 36, 36]));
});
