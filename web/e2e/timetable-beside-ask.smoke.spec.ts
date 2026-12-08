import { expect, test, type Page } from "@playwright/test";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { MASTER_LESSONS } from "./stub/fixtures/world";

/**
 * The view beside the board (E8, PR 3), the asks that the review of #652 (g652b) left for it:
 *
 *   - B on a card in the view itself, under the board, leaves the page and the focus where the reader is: a reader who follows lessons from one week to the next keeps their place, and the
 *     view shows the lesson they asked for (G3);
 *   - Justera lektion's button from 1536 px, where the view stands beside the board and nothing moves, is said in a live region of the page's own, and under the board, where the focus goes to
 *     the view's heading, it says nothing of its own (G4).
 *
 * The world is the stub's school (e2e/stub/fixtures/world.ts) with the clock stopped on its Wednesday.
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";
const MATH_LESSON = MASTER_LESSONS[1]!;

async function open(page: Page, baseURL: string, width: number, height = 900) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  await page.setViewportSize({ width, height });
  await page.goto(PAGE);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  await expect(page.locator("[data-board-status]").first()).toBeAttached();
  return { misses };
}

const beside = (page: Page) => page.getByRole("complementary", { name: "Vyn bredvid" });
const boardCard = (page: Page, id: string) => page.locator(`[data-lesson-id="${id}"]`).first();

test("Grundschemat: B on a card in the view under the board leaves the page and the focus where the reader is, and the view shows that lesson", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  await boardCard(page, MATH_LESSON.id).focus();
  await page.keyboard.press("b");
  await expect(beside(page)).toBeVisible();
  // The board's keys are drawn in each of the weeks a moment after the weeks are.
  await expect.poll(() => page.locator("[data-board-status]").count()).toBeGreaterThan(1);
  const heading = beside(page).getByRole("heading", { level: 2 });
  await expect(heading).toBeFocused();
  const first = await heading.textContent();

  // A card of another lesson in the view: the reader goes there, and asks.
  const other = beside(page).locator(`[data-lesson-id]:not([data-lesson-id="${MATH_LESSON.id}"]):not([data-r])`).first();
  await other.focus();
  await expect(other).toBeFocused();
  const id = await other.getAttribute("data-lesson-id");
  const y = await page.evaluate(() => window.scrollY);
  await page.keyboard.press("b");
  await expect(heading).not.toHaveText(first!);
  // The view has been given a moment to take the page, which it does not do.
  await page.waitForTimeout(300);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - y)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => document.activeElement?.closest("aside")?.getAttribute("aria-label"))).toBe("Vyn bredvid");
  expect(id).toBeTruthy();
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: Justera lektion's button says what it did from 1536 px, where nothing moves, and nothing of its own under the board", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1600);
  const said = page.locator("[data-beside-status]");
  await expect(said).toHaveAttribute("aria-live", "polite");
  await expect(said).toHaveText("");
  await boardCard(page, MATH_LESSON.id).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Visa bredvid" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(beside(page)).toBeVisible();
  await expect(said).toHaveText(/^Visar .+ bredvid brädet\.$/);
  // Beside the board the focus is where the dialog gave it back: the lesson's card.
  await expect(beside(page).getByRole("heading", { level: 2 })).not.toBeFocused();
  // Stäng takes the sentence with it.
  await beside(page).getByRole("button", { name: "Stäng" }).click();
  await expect(said).toHaveText("");

  // Under the board the heading takes the focus and is read: the sentence is not said twice.
  await page.setViewportSize({ width: 1280, height: 900 });
  await boardCard(page, MATH_LESSON.id).click();
  await page.getByRole("dialog").getByRole("button", { name: "Visa bredvid" }).click();
  await expect(beside(page).getByRole("heading", { level: 2 })).toBeFocused();
  await expect(said).toHaveText("");
  expect(misses, MISSES).toEqual([]);
});
