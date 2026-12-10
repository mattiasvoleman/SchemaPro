import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes, setScheme } from "./axe";
import { askForScenario, freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { PLACEMENT_WEEK_SCENARIO } from "./stub/fixtures/timplan-board";

/**
 * Skriv in förläggningarna on Förlägg i veckan (E4b's door, spår E:s rest PR 2), as a browser draws it. What the dialog says of the gateway's answer, and what it does with the write, is
 * write-in-dialog.test.tsx's, in jsdom, which has no layout. What is asked here is what only a browser can say, at a phone's width and a desk's, in both themes and with a wide font: the dialog
 * is drawn in the window, the page does not scroll sideways under it, every line of it stands inside its box (the rectangle of the text itself, because a parent that clips hides a sentence that
 * is cut), the press writes and the way to the board is there, and axe finds nothing.
 *
 * The scenario (e2e/stub/fixtures/timplan-board.ts, writeInOf) writes one förläggning, leaves two with their reasons and replaces one lesson of an earlier run.
 */

const PAGE = "/sv/admin/placements";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";

const VIEWPORTS = [
  { name: "320×700", width: 320, height: 700 },
  { name: "375×812", width: 375, height: 812 },
  { name: "1280×800", width: 1280, height: 800 },
];
const SCHEMES = ["light", "dark"] as const;

/** The wide font of the CI runner's kind: every text measured in it is wider than on this Mac. */
const WIDE_FONT = "body, button, input, select { font-family: 'DejaVu Sans Mono', monospace !important }";

async function open(page: Page, baseURL: string, size: { width: number; height: number }, scheme: (typeof SCHEMES)[number]) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  await askForScenario(page, PLACEMENT_WEEK_SCENARIO);
  const misses = watchStubMisses(page);
  await page.setViewportSize(size);
  await page.goto(PAGE);
  await settle(page);
  await setScheme(page, scheme, true);
  await expect(page.getByRole("heading", { level: 1, name: "Förlägg i veckan" })).toBeVisible();
  return misses;
}

const theDialog = (page: Page) => page.getByRole("dialog", { name: "Skriv in förläggningarna" });

/** The dialog opens with a short zoom and slide: what is measured is where it ends up (block-placement.smoke.spec.ts, date-field.smoke.spec.ts). */
const rested = (page: Page) => theDialog(page).evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));

/** Every line of text in the dialog that reaches past it, and how far the page can be scrolled sideways. */
function measure(page: Page) {
  return page.evaluate(() => {
    const EPS = 0.5;
    const problems: string[] = [];
    const dialog = document.querySelector('[role="dialog"]')!;
    const box = dialog.getBoundingClientRect();
    if (box.left < -EPS || box.right > window.innerWidth + EPS) problems.push(`the dialog reaches past the window: ${box.left}..${box.right} of ${window.innerWidth}`);
    const walker = document.createTreeWalker(dialog, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      if (!text.data.trim() || text.parentElement?.closest(".sr-only")) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      for (const rect of range.getClientRects()) {
        if (rect.right > box.right + EPS || rect.left < box.left - EPS) problems.push(`"${text.data.slice(0, 60)}" reaches past the dialog: ${rect.left}..${rect.right} of ${box.left}..${box.right}`);
      }
    }
    return { problems, sideways: document.documentElement.scrollWidth - window.innerWidth };
  });
}

for (const size of VIEWPORTS) {
  for (const scheme of SCHEMES) {
    test(`Skriv in förläggningarna at ${size.name}, ${scheme}: what a write would do is said in the window, and the press writes and says it`, async ({ page, baseURL }) => {
      const misses = await open(page, baseURL!, size, scheme);
      await page.addStyleTag({ content: WIDE_FONT });

      await page.getByRole("button", { name: "Skriv in förläggningarna" }).click();
      const dialog = theDialog(page);
      await expect(dialog.getByText("1 lektion skrivs in, för 1 post.")).toBeVisible();
      await expect(dialog.getByTestId("write-in-left")).toHaveCount(2);
      await expect(dialog.getByText("2 förläggningar skrivs inte in")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Skriv in" })).toBeEnabled();
      await rested(page);
      expect(await measure(page)).toEqual({ problems: [], sideways: expect.any(Number) });
      expect((await measure(page)).sideways).toBeLessThanOrEqual(0);

      await dialog.getByRole("button", { name: "Skriv in" }).click();
      await expect(dialog.getByRole("link", { name: "Öppna brädet" })).toHaveAttribute("href", "/sv/admin/timetable");
      // What is left is said as left, in the past, once the write is made.
      await expect(dialog.getByText("2 förläggningar skrevs inte in")).toBeVisible();
      await rested(page);
      expect(await measure(page)).toEqual({ problems: [], sideways: expect.any(Number) });
      expect((await measure(page)).sideways).toBeLessThanOrEqual(0);
      expect(misses, MISSES).toEqual([]);
    });
  }
}

test("Skriv in förläggningarna: no automated accessibility violation in the dialog in either theme, at a phone's width", async ({ page, baseURL }) => {
  const misses = await open(page, baseURL!, { width: 375, height: 812 }, "light");
  await page.getByRole("button", { name: "Skriv in förläggningarna" }).click();
  await expect(theDialog(page).getByTestId("write-in-left")).toHaveCount(2);

  expect(await scanBothSchemes(page, "Skriv in förläggningarna", true)).toEqual([]);
  expect(misses, MISSES).toEqual([]);
});
