import { expect, test, type Page } from "@playwright/test";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";
import { MASTER_LESSONS } from "./stub/fixtures/world";

/**
 * The view beside the board (E8, PR 2), the edges that the first specification (timetable-beside.smoke.spec.ts) does not reach, found in the review of #652:
 *
 *   - the list of possible times below the week still lays a lesson (its buttons and its typed clock) while the view is open, and after it has been closed: there is one
 *     value for "what the list asks" on the page (lib/possible-store.ts), and the view draws three more boards on it;
 *   - B on the card of a block says what it does (the block's own dialog opens) and does not say that a view is shown;
 *   - Stäng hands focus to the lesson's card on the board, and does not leave it on <body>;
 *   - on a phone each of the three weeks opens on the day of the lesson that is followed (the board's own opens on today's).
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";
const MATH_LESSON = MASTER_LESSONS[1]!;
const ENGLISH_LESSON = MASTER_LESSONS[3]!;
const MENTOR_LESSON = MASTER_LESSONS[7]!;

async function open(page: Page, baseURL: string, width: number, height = 900) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  const written: Array<{ id: string; body: Record<string, unknown> }> = [];
  await page.route(`${STUB_ORIGIN}/api/v1/master-lessons/*`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    const id = route.request().url().split("/").pop()!;
    const body = route.request().postDataJSON() as Record<string, unknown>;
    written.push({ id, body });
    const row = MASTER_LESSONS.find((lesson) => lesson.id === id)!;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...row, startTime: row.startTime.slice(0, 5), endTime: row.endTime.slice(0, 5), ...body, propagatedLessons: 0, removedCalendarLessons: 0, warnings: [] }),
    });
  });
  await page.setViewportSize({ width, height });
  await page.goto(PAGE);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  await expect(page.locator("[data-board-status]").first()).toBeAttached();
  return { misses, written };
}

const beside = (page: Page) => page.getByRole("complementary", { name: "Vyn bredvid" });
const boardCard = (page: Page, id: string) => page.locator(`[data-lesson-id="${id}"]`).first();
async function showBeside(page: Page, id: string) {
  await boardCard(page, id).focus();
  await page.keyboard.press("b");
  await expect(beside(page)).toBeVisible();
  // The board's keys are drawn in each of the three weeks a moment after the weeks are.
  await expect(page.locator("[data-board-status]")).toHaveCount(4);
}

/** Takes the lesson up on the board and presses the first button of the list of possible times below its week. */
async function layByTheList(page: Page, written: unknown[]) {
  await boardCard(page, MATH_LESSON.id).focus();
  await page.keyboard.press("Space");
  const list = page.locator("[data-possible-list]").first();
  await expect(list).toBeVisible();
  const buttons = list.getByRole("button", { name: /^Lägg Matematik/ });
  await expect(buttons.first()).toBeVisible();
  const before = written.length;
  await buttons.first().click();
  await page.waitForTimeout(600);
  return written.length - before;
}

test("Grundschemat: the list of possible times lays a lesson while the view beside the board is open", async ({ page, baseURL }) => {
  const { misses, written } = await open(page, baseURL!, 1280);
  await showBeside(page, ENGLISH_LESSON.id);
  expect(await layByTheList(page, written)).toBe(1);
  expect(written[0]!.id).toBe(MATH_LESSON.id);
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: the list of possible times lays a lesson after the view beside the board has been shown and closed", async ({ page, baseURL }) => {
  const { misses, written } = await open(page, baseURL!, 1280);
  await showBeside(page, ENGLISH_LESSON.id);
  await beside(page).getByRole("button", { name: "Stäng" }).click();
  await expect(beside(page)).toHaveCount(0);
  expect(await layByTheList(page, written)).toBe(1);
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: a typed clock in the list moves the marker while the view beside the board is open", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  await showBeside(page, ENGLISH_LESSON.id);
  await boardCard(page, MATH_LESSON.id).focus();
  await page.keyboard.press("Space");
  const list = page.locator("[data-possible-list]").first();
  await expect(list).toBeVisible();
  await list.getByLabel("Skriv en tid").fill("11:30");
  await list.getByRole("button", { name: "Flytta markören" }).click();
  await expect(page.locator("[data-board-status]").first()).toContainText(/11:30–12:30: /);
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: B on the card of a block says that its own dialog opens, and shows nothing beside the board", async ({ page, baseURL }) => {
  const { misses, written } = await open(page, baseURL!, 1280);
  const block = page.locator('[data-lesson-id^="block:"]').first();
  await block.focus();
  await page.keyboard.press("b");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator("[data-board-status]").first()).toContainText("är ett block");
  await expect(page.locator("[data-board-status]").first()).not.toContainText("bredvid brädet");
  await expect(beside(page)).toHaveCount(0);
  expect(written).toEqual([]);
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: Stäng hands focus to the lesson's card on the board", async ({ page, baseURL }) => {
  await open(page, baseURL!, 1280);
  await showBeside(page, MATH_LESSON.id);
  const close = beside(page).getByRole("button", { name: "Stäng" });
  await close.focus();
  await page.keyboard.press("Enter");
  await expect(beside(page)).toHaveCount(0);
  await expect(boardCard(page, MATH_LESSON.id)).toBeFocused();
});

test("Grundschemat on a phone: each week opens on the day of the lesson that is followed", async ({ page, baseURL }) => {
  await open(page, baseURL!, 375, 800);
  // The clock is stopped on a Wednesday: the board opens on it, and the mentor lesson is Thursday's.
  await page.getByRole("button", { name: /^Torsdag: / }).first().click();
  await boardCard(page, MENTOR_LESSON.id).focus();
  await page.keyboard.press("b");
  await expect(beside(page)).toBeVisible();
  await expect(beside(page).getByRole("button", { pressed: true })).toHaveCount(3);
  for (const pressed of await beside(page).getByRole("button", { pressed: true }).all()) await expect(pressed).toHaveAccessibleName(/^Torsdag: /);
  await expect(beside(page).locator(`[data-lesson-id="${MENTOR_LESSON.id}"]`)).toHaveCount(3);
});

/*
 * The first B on a page fetches the view's module, which comes when it comes (g652b): what the reader does in the meantime is theirs.
 */
test("Grundschemat: the view's module comes late, and a reader who is in the list's clock field is not taken out of it, nor the page away from it", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  let slow = false;
  await page.route("**/_next/static/**/*.js", async (route) => {
    if (slow) await new Promise((resolve) => setTimeout(resolve, 2500));
    await route.continue();
  });
  // The list's own module first, so that only the view's is slow.
  await boardCard(page, MATH_LESSON.id).focus();
  await page.keyboard.press("Space");
  await expect(page.locator("[data-possible-list]").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-possible-list]")).toHaveCount(0);
  await boardCard(page, MATH_LESSON.id).focus();
  slow = true;
  await page.keyboard.press("b");
  await page.keyboard.press("Space");
  const field = page.locator("[data-possible-list]").first().getByLabel("Skriv en tid");
  await expect(field).toBeVisible();
  await field.focus();
  const scrolled = await page.evaluate(() => window.scrollY);
  await expect(beside(page)).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(300);
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => window.scrollY), "the page was not taken away").toBe(scrolled);
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: the first B and the keys typed right after it are all the card's or all the view's, and never half of a lift", async ({ page, baseURL }) => {
  const { misses, written } = await open(page, baseURL!, 1280);
  await boardCard(page, MATH_LESSON.id).focus();
  await page.keyboard.press("b");
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(beside(page)).toBeVisible();
  await page.waitForTimeout(1000);
  const heading = await beside(page).getByRole("heading", { level: 2 }).evaluate((element) => element === document.activeElement);
  const lifted = /Tog upp|går att lägga|Flyttar/.test((await page.locator("[data-board-status]").first().textContent()) ?? "");
  // Either the keys reached the card (it was lifted and laid, and the focus is still on it) or the focus had moved first (nothing was lifted and nothing written).
  if (lifted) {
    expect(written, "a lift that was started is finished").toHaveLength(1);
    expect(heading, "and the focus did not leave it half way").toBe(false);
  } else {
    expect(written).toHaveLength(0);
    expect(heading).toBe(true);
  }
  expect(misses, MISSES).toEqual([]);
});
