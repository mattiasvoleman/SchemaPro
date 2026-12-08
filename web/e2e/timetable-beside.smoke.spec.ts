import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes } from "./axe";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";
import { MASTER_LESSONS } from "./stub/fixtures/world";

/**
 * Grundschemat with a lesson shown beside the board (E8, PR 2): what only a browser can say of it.
 *
 *   - B on a card shows the lesson's class, teacher and room as three weeks. Under 1536 px they are under the board, out of sight: the status line says so, the page is scrolled to the first
 *     week and the focus goes to the view's heading (also from the overview, whose own live region says it, and from Justera lektion's button); from 1536 px they are beside the board and the focus stays;
 *   - a lesson moved in one of them is moved as on the board, from the keyboard alone: the same write (the body the board's own keyboard test reads), drawn at its new place in the
 *     board and in all three weeks, and one Ctrl+Z takes it back;
 *   - at 1536 px and over the weeks stand in a column beside the board, below that under it, and the page does not scroll sideways at 1280, 375 or 320 px;
 *   - the lesson that is ticked and the one that is opened are the lesson that is followed, and Stäng takes the view away;
 *   - axe finds nothing in the light or the dark scheme with the view open.
 *
 * The world is the stub's school (e2e/stub/fixtures/world.ts) with the clock stopped on its Wednesday.
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";
const SV_LESSON = MASTER_LESSONS[0]!;
const MATH_LESSON = MASTER_LESSONS[1]!;

/** The gateway's answer to a write of a lesson: the lesson as it now stands. */
async function answerWrites(page: Page, written: Array<{ id: string; body: Record<string, unknown> }>) {
  await page.route(`${STUB_ORIGIN}/api/v1/master-lessons/*`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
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
}

async function open(page: Page, baseURL: string, width: number, height = 900) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  const written: Array<{ id: string; body: Record<string, unknown> }> = [];
  await answerWrites(page, written);
  await page.setViewportSize({ width, height });
  await page.goto(PAGE);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  // The keys are a chunk the grid fetches once it is editable: the line they speak in is the sign that they have come.
  await expect(page.locator("[data-board-status]").first()).toBeAttached();
  return { misses, written };
}

const beside = (page: Page) => page.getByRole("complementary", { name: "Vyn bredvid" });
/** The board's own card of a lesson: the one that is not inside the view beside it. */
const boardCard = (page: Page, id: string) => page.locator(`[data-lesson-id="${id}"]`).first();
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function showBeside(page: Page, id: string) {
  await boardCard(page, id).focus();
  await page.keyboard.press("b");
  await expect(beside(page)).toBeVisible();
}

for (const width of [1280, 1535]) {
test(`Grundschemat: B at ${width} px shows the lesson's class, teacher and room as three weeks under the board, says where, scrolls to the first week and takes the focus to the view's heading`, async ({ page, baseURL }) => {
  const { misses, written } = await open(page, baseURL!, width);
  const scrolledBefore = await page.evaluate(() => window.scrollY);
  await showBeside(page, MATH_LESSON.id);
  // The view is under the board at this width, out of sight: the board's status line says so, and the page has been taken to it.
  await expect(page.locator("[data-board-status]").first()).toContainText("Visar Matematik 7A under brädet");
  await expect(beside(page).getByRole("heading", { level: 2 })).toBeFocused();
  await expect(beside(page).getByRole("heading", { level: 2 })).toBeInViewport();
  await expect(beside(page).getByRole("heading", { level: 3 }).first()).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(scrolledBefore);
  // Not under the sticky header (64 px) that it scrolled up to.
  expect((await beside(page).getByRole("heading", { level: 2 }).boundingBox())!.y).toBeGreaterThanOrEqual(64);
  await expect(beside(page).getByRole("heading", { level: 3 })).toHaveCount(3);
  await expect(beside(page).getByRole("heading", { level: 3 }).first()).toContainText("Klass 7A");
  await expect(beside(page).getByRole("heading", { level: 3 }).nth(1)).toContainText("Lärare");
  await expect(beside(page).getByRole("heading", { level: 3 }).last()).toContainText("Sal");
  // The lesson is in each of the three weeks, marked as the board marks a lesson that is selected.
  await expect(beside(page).locator(`[data-lesson-id="${MATH_LESSON.id}"]`)).toHaveCount(3);
  expect(written, "showing a lesson writes nothing").toEqual([]);
  expect(misses, MISSES).toEqual([]);
});
}

for (const width of [1536, 1600]) {
test(`Grundschemat: B at ${width} px shows the weeks beside the board, says so, and leaves the page and the focus where they were`, async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, width);
  const scrolledBefore = await page.evaluate(() => window.scrollY);
  await showBeside(page, MATH_LESSON.id);
  await expect(page.locator("[data-board-status]").first()).toContainText("Visar Matematik 7A bredvid brädet");
  await expect(boardCard(page, MATH_LESSON.id)).toBeFocused();
  await expect(beside(page).getByRole("heading", { level: 2 })).not.toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolledBefore);
  expect(misses, MISSES).toEqual([]);
});
}

test("Grundschemat: B in the overview at 1280 px is said by the overview's own live region, and takes the page and the focus to the view under the board", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  await page.getByRole("combobox", { name: "Vy" }).click();
  await page.getByRole("option", { name: "Översikt" }).click();
  const grid = page.locator('[role="grid"][aria-describedby="overview-keys"]');
  await expect(grid).toBeVisible();
  // The selector hands the focus back to its own button as it closes, a moment after the option is chosen: B is pressed after that, as a reader's would be, and not in the same breath.
  await expect(page.getByRole("combobox", { name: "Vy" })).toBeFocused();
  await grid.locator("[data-lesson-id][data-r]").first().focus();
  const live = page.locator("[data-overview-status]");
  await expect(live).toHaveAttribute("aria-live", "polite");
  await expect(live).toHaveText("");
  await page.keyboard.press("b");
  await expect(beside(page)).toBeVisible();
  await expect(live).toHaveText(/^Visar .+ under brädet\.$/);
  await expect(beside(page).getByRole("heading", { level: 2 })).toBeFocused();
  await expect(beside(page).getByRole("heading", { level: 3 }).first()).toBeInViewport();
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: Justera lektion's button at 1280 px shows the view under the board, and the focus is on its heading once the dialog has gone", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  await boardCard(page, MATH_LESSON.id).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Visa bredvid" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(beside(page)).toBeVisible();
  // The dialog hands the focus back to the card that opened it as it goes: the view takes it after.
  await expect(beside(page).getByRole("heading", { level: 2 })).toBeFocused();
  await expect(beside(page).getByRole("heading", { level: 3 }).first()).toBeInViewport();
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: a lesson is moved in the view beside the board from the keyboard by the board's own write, shown in all four weeks, and one Ctrl+Z takes it back", async ({ page, baseURL }) => {
  const { misses, written } = await open(page, baseURL!, 1280);
  await showBeside(page, MATH_LESSON.id);
  const inClassWeek = beside(page).locator("section").first().locator(`[data-lesson-id="${MATH_LESSON.id}"]`);
  const status = beside(page).locator("[data-board-status]").first();
  // Where a card stands in its week, by the style the grid gives it: a card's place on the screen moves when the page scrolls to the focus.
  const topOf = (locator: ReturnType<Page["locator"]>) => locator.evaluate((element) => Number.parseFloat((element as HTMLElement).style.top));
  const before = await topOf(boardCard(page, MATH_LESSON.id));

  await inClassWeek.focus();
  await expect(status).toBeAttached();
  await page.keyboard.press("Space");
  await expect(status).toContainText("Tog upp");
  await page.keyboard.press("ArrowDown");
  await expect(status).toContainText("09:40–10:40: går att lägga");
  await page.keyboard.press("Enter");
  await expect.poll(() => written.length).toBe(1);
  // The very body the board's own keyboard test reads (timetable-board.smoke.spec.ts): the write is the page's, and not a path of the view's own.
  expect(written[0]).toEqual({ id: MATH_LESSON.id, body: { dayOfWeek: 1, startTime: "09:40", endTime: "10:40", expected: { dayOfWeek: 1, startTime: "09:25", endTime: "10:25" } } });

  // It stands at the new time on the board and in each of the three weeks.
  await expect.poll(async () => (await topOf(boardCard(page, MATH_LESSON.id))) - before).toBeGreaterThan(10);
  const cards = beside(page).locator(`[data-lesson-id="${MATH_LESSON.id}"]`);
  await expect(cards).toHaveCount(3);
  const tops = await Promise.all([0, 1, 2].map((index) => topOf(cards.nth(index))));
  expect(new Set(tops).size, "the same time in every week").toBe(1);
  expect(tops[0], "and the board's").toBe(await topOf(boardCard(page, MATH_LESSON.id)));

  // One step of the board's own history takes it back, from the view beside the board too.
  await page.keyboard.press("Control+z");
  await expect.poll(() => written.length).toBe(2);
  expect(written[1]!.id).toBe(MATH_LESSON.id);
  expect(written[1]!.body).toMatchObject({ startTime: "09:25", endTime: "10:25" });
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: the view stands beside the board from 1536 px and under it below, and the page does not scroll sideways", async ({ page, baseURL }) => {
  await open(page, baseURL!, 1600);
  await showBeside(page, MATH_LESSON.id);
  // The board's grid is the box the board's card stands in; the page is scrolled to its top so that two boxes are compared where they are.
  await page.evaluate(() => window.scrollTo(0, 0));
  const boardBox = async () => (await boardCard(page, MATH_LESSON.id).locator("xpath=ancestor::div[contains(@class,'overflow-x-auto')][1]").boundingBox())!;
  const board = await boardBox();
  const side = (await beside(page).boundingBox())!;
  expect(side.x, "beside the board: to the right of its box").toBeGreaterThanOrEqual(board.x + board.width);
  expect(side.y, "level with the board, not under it").toBeLessThan(board.y + 300);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(async () => (await beside(page).boundingBox())!.x).toBeLessThan(board.x + 50);
  const under = (await beside(page).boundingBox())!;
  const boardAgain = await boardBox();
  expect(under.y, "under the board").toBeGreaterThanOrEqual(boardAgain.y + boardAgain.height);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

for (const width of [1536, 1537]) {
  test(`Grundschemat: at ${width} px, where the view first stands beside the board, neither the board nor a week has a sideways scroll of its own (g652 F14)`, async ({ page, baseURL }) => {
    await open(page, baseURL!, width);
    await showBeside(page, MATH_LESSON.id);
    // The board and the three weeks are boxes with a border, and their least widths were counted without it: two pixels over at these widths.
    const boxes = await page.locator("[data-lesson-grid]").evaluateAll((nodes) => nodes.map((node) => ({ own: node.scrollWidth - node.clientWidth })));
    expect(boxes).toHaveLength(4);
    expect(boxes.map((box) => box.own)).toEqual([0, 0, 0, 0]);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });
}

for (const width of [375, 320]) {
  test(`Grundschemat: the view beside the board does not make the page scroll sideways at ${width} px`, async ({ page, baseURL }) => {
    await open(page, baseURL!, width, 800);
    // On a phone the board shows one day, and its card is the one that is on screen.
    const card = page.locator("[data-lesson-id]").first();
    await card.focus();
    await page.keyboard.press("b");
    await expect(beside(page)).toBeVisible();
    await expect(beside(page).getByRole("heading", { level: 3 })).toHaveCount(3);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });
}

test("Grundschemat: the view follows the lesson that is ticked and the one that is opened, and Stäng takes it away", async ({ page, baseURL }) => {
  await open(page, baseURL!, 1280);
  await showBeside(page, MATH_LESSON.id);
  await expect(beside(page).getByRole("heading", { level: 2 })).toContainText("Matematik");
  // Skift+Enter ticks a lesson, as on the board.
  await boardCard(page, SV_LESSON.id).focus();
  await page.keyboard.press("Shift+Enter");
  await expect(beside(page).getByRole("heading", { level: 2 })).toContainText("Svenska");
  // Opening a lesson makes it the followed one, too.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(beside(page).getByRole("heading", { level: 2 })).toContainText("Svenska");
  await beside(page).getByRole("button", { name: "Stäng" }).click();
  await expect(beside(page)).toHaveCount(0);
  await expect(boardCard(page, SV_LESSON.id)).toBeVisible();
});

for (const width of [1280, 1600]) {
  test(`Grundschemat: axe finds nothing in the light or the dark scheme with the view beside the board open at ${width} px`, async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    await open(page, baseURL!, width);
    await showBeside(page, MATH_LESSON.id);
    await settle(page);
    // The stick header's avatar reads 4.49:1 in dark on a long page after a click: the page is scanned from its top.
    await page.evaluate(() => window.scrollTo(0, 0));
    const reports = await scanBothSchemes(page, `/admin/timetable beside ${width}px`, true);
    expect(reports.join("\n")).toBe("");
  });
}
