import { expect, test, type Page } from "@playwright/test";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";

/*
 * The child's attendance, the guardian's page and the school's card for it, on
 * the narrowest screen with the widest text: a phone at 320 px, a wide font and
 * the text at double size. What is asked here is what only a browser can say:
 * nothing makes the page scroll sideways, no line of text ends outside the
 * window and none outside the box drawn around it (a lesson's, the card's, the
 * dialog's), with every month's lessons unfolded.
 */

const WIDE_FONT = "body, button, input, select, textarea { font-family: 'DejaVu Sans Mono', monospace !important }";
const DOUBLE_TEXT = "html { font-size: 200% !important }";
const VIEWPORTS = [
  { name: "320×700", width: 320, height: 700 },
  { name: "1280×800", width: 1280, height: 800 },
];
const MISSES = "the backend stub could not answer these reads";

/** Sideways scroll of the page, and every line of text of `scope` that ends outside the window or outside the nearest box drawn around it. */
const overflowOf = (page: Page, scope: string) =>
  page.evaluate((selector) => {
    const box = document.querySelector<HTMLElement>(selector)!;
    const past: string[] = [];
    const outside: string[] = [];
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      // Text for a screen reader only is a 1 px box; a table of its own that scrolls is not the page's edge.
      if (!node.textContent?.trim() || !parent || parent.closest(".sr-only, .overflow-x-auto, .overflow-auto")) continue;
      let drawn: HTMLElement | null = parent;
      while (drawn && parseFloat(getComputedStyle(drawn).borderRightWidth) === 0) drawn = drawn.parentElement;
      const limit = drawn ? drawn.getBoundingClientRect().right : window.innerWidth;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width === 0) continue;
        if (rect.right > window.innerWidth + 1 || rect.left < -1) past.push(node.textContent.trim().slice(0, 40));
        if (rect.right > limit + 1) outside.push(`${node.textContent.trim().slice(0, 40)} +${Math.round(rect.right - limit)}px`);
      }
    }
    return { past, outside, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  }, scope);

for (const viewport of VIEWPORTS) {
  test(`the guardian's page stays inside ${viewport.name} with a wide font and double text`, async ({ page, context, baseURL }) => {
    await signIn(context, "guardian", baseURL!);
    await freezeClock(page);
    const misses = watchStubMisses(page);
    await page.setViewportSize(viewport);
    await page.goto("/sv/guardian/attendance");
    await settle(page);
    await page.addStyleTag({ content: `${WIDE_FONT}\n${DOUBLE_TEXT}` });
    const months = page.locator("details");
    await expect(months.first()).toBeVisible();
    for (const summary of await page.locator("details:not([open]) > summary").all()) await summary.click();

    // Each mark and each cover is a word on the screen, never a colour alone.
    for (const word of ["Ogiltig frånvaro", "Giltig frånvaro", "Sen ankomst", "Inte rapporterad", "Anmäld", "Beviljad ledighet"]) {
      await expect(page.getByRole("main").getByText(word, { exact: true }).first(), word).toBeVisible();
    }
    const overflow = await overflowOf(page, "main");
    expect(overflow.past, "text outside the window").toEqual([]);
    expect(overflow.outside, "text outside its box").toEqual([]);
    expect(overflow.sideways, "the page scrolls sideways").toBeLessThanOrEqual(0);
    expect(misses, MISSES).toEqual([]);
  });

  test(`the school's card stays inside ${viewport.name} with a wide font and double text`, async ({ page, context, baseURL }) => {
    await signIn(context, "admin", baseURL!);
    await freezeClock(page);
    const misses = watchStubMisses(page);
    await page.setViewportSize(viewport);
    await page.goto("/sv/admin/reporting-rate");
    await settle(page);
    await page.addStyleTag({ content: `${WIDE_FONT}\n${DOUBLE_TEXT}` });
    const card = page.locator("#guardian-attendance");
    await expect(card.getByRole("button", { name: "Sluta visa" })).toBeVisible();
    const closed = await overflowOf(page, "#guardian-attendance");
    expect(closed.past, "text outside the window").toEqual([]);
    expect(closed.outside, "text outside its box").toEqual([]);

    await card.getByRole("button", { name: "Sluta visa" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(async () => {
      const dialog = await overflowOf(page, "[role=dialog]");
      expect([...dialog.past, ...dialog.outside]).toEqual([]);
    }).toPass({ timeout: 5_000 });
    expect(misses, MISSES).toEqual([]);
  });
}
