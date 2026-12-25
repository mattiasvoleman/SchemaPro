import { expect, test } from "@playwright/test";
import { PHONE } from "./axe";
import { sidewaysOf } from "./overlays";
import { freezeClock, settle, signIn } from "./signed-in";

/*
 * Two pages scrolled sideways at a phone's width (A11y-2): the analysis page by its row of tabs, and the timplan by the texts for a screen reader in its table, which stood outside the
 * table's own scrolling frame. A wide table scrolls in its frame; the page does not.
 */
for (const url of ["/admin/analysis", "/admin/timplan"]) {
  test(`${url} does not scroll sideways on a phone`, async ({ page, context, baseURL }) => {
    await signIn(context, "admin", baseURL!);
    await freezeClock(page);
    await page.setViewportSize(PHONE);
    await page.goto(`/sv${url}`);
    await settle(page);
    await expect(page.locator("main h1")).toBeVisible();
    // The content, not the skeleton: the table and the tabs are what were too wide.
    await expect(page.locator("main").getByRole(url === "/admin/timplan" ? "table" : "tablist").first()).toBeVisible();
    expect(await sidewaysOf(page)).toBe(0);
  });
}
