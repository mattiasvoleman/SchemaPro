import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { WCAG_AA_TAGS, format, scan } from "./axe";

/**
 * WHAT THE SCAN THE OTHER SPECS CALL DOES RUN (W3). axe ships `target-size` (WCAG 2.5.8, a target of at least 24 by 24 CSS pixels) switched off, so that asking for the tag is what turns it
 * on. Without a proof of it, a change of axe or of the tag list could leave the scans green and the rule never run. The page below is made here and needs nothing of the app.
 */

const button = (name: string, style = "") => `<button type="button" aria-label="${name}" style="width:16px;height:16px;padding:0;border:0;${style}"></button>`;

/** Two targets of 16 by 16 a pixel apart: too small, and too close to each other for the spacing exception. */
const TOO_SMALL = `<!doctype html><html lang="sv"><head><title>Mål</title></head><body><main><h1>Mål</h1><p>${button("Första")}${button("Andra", "margin-left:1px")}</p></main></body></html>`;

test("the scan finds two small targets side by side: target-size runs", async ({ page }) => {
  await page.setContent(TOO_SMALL);
  const { violations } = await scan(page);
  const found = violations.find((violation) => violation.id === "target-size");
  expect(found?.nodes.length, format(violations)).toBe(2);
});

test("and does not without the 2.2 tag, which is why the list holds it", async ({ page }) => {
  await page.setContent(TOO_SMALL);
  const without = WCAG_AA_TAGS.filter((tag) => tag !== "wcag22aa");
  expect(without).toHaveLength(WCAG_AA_TAGS.length - 1);
  const { violations, passes, incomplete } = await new AxeBuilder({ page }).withTags(without).analyze();
  expect([...violations, ...passes, ...incomplete].map((rule) => rule.id)).not.toContain("target-size");
});
