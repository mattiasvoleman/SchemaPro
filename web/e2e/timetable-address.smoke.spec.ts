import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes } from "./axe";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { MASTER_LESSONS, NEXT_YEAR } from "./stub/fixtures/world";

/**
 * Grundschemat, E8 PR 3: what the page shows is in the address, and the cards can be coloured by teacher or room.
 *
 *   - the views, the filters, the lesson beside the board and the colour that are chosen are in the address as they are chosen, and an address that is copied opens the same views in another
 *     tab: the page that opens from it shows what it showed, with nothing of it chosen again;
 *   - an address that says nothing opens the page as it opens (no query is written for the page's own defaults), and an address that names things the school does not have opens the page and
 *     takes them out of the address;
 *   - the colour is a choice with a key in words (which colour is whose), the cards' colours are the palette's and differ by teacher, the page does not scroll sideways at 320, 375 and 1280 px, the
 *     choice is made with the keyboard, and axe finds nothing in the light or the dark scheme with the key drawn.
 *
 * The world is the stub's school (e2e/stub/fixtures/world.ts) with the clock stopped on its Wednesday.
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";
const MATH_LESSON = MASTER_LESSONS[1]!;

/** `board`: the page is on a view that draws the board and so its keys (the overview does not). */
async function open(page: Page, baseURL: string, width: number, address = "", height = 900, board = true) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  await page.setViewportSize({ width, height });
  await page.goto(`${PAGE}${address}`);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  if (board) await expect(page.locator("[data-board-status]").first()).toBeAttached();
  return { misses };
}

const view = (page: Page) => page.getByRole("combobox", { name: "Vy" });
const colour = (page: Page) => page.getByRole("combobox", { name: "Färg" });
const per = (page: Page) => page.getByRole("combobox", { name: "Per" });
const search = (page: Page) => new URL(page.url()).search;
const card = (page: Page, id: string) => page.locator(`[data-lesson-id="${id}"]`).first();
const borderOf = (page: Page, id: string) => card(page, id).evaluate((element) => getComputedStyle(element).borderLeftColor);
async function choose(page: Page, box: ReturnType<typeof view>, option: string) {
  await box.click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("Grundschemat: an address that says nothing opens the page as it opens, and writes nothing to the address", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  await expect(colour(page)).toContainText("Efter ämne");
  expect(search(page)).toBe("");
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: what is chosen is in the address, and an address that is copied opens the same views in another tab", async ({ page, baseURL, context }) => {
  const { misses } = await open(page, baseURL!, 1280);
  await choose(page, view(page), "Översikt");
  await choose(page, per(page), "Per lärare");
  await choose(page, colour(page), "Efter lärare");
  await card(page, MATH_LESSON.id).first().focus();
  await page.keyboard.press("b");
  await expect(page.getByRole("complementary", { name: "Vyn bredvid" })).toBeVisible();
  await expect.poll(() => search(page)).toContain("view=overview");
  expect(search(page)).toContain("per=teacher");
  expect(search(page)).toContain("color=teacher");
  expect(search(page)).toContain(`beside=${MATH_LESSON.id}`);

  // The address, opened in another tab: the same views, with nothing chosen again.
  const copied = await context.newPage();
  await freezeClock(copied);
  await copied.setViewportSize({ width: 1280, height: 900 });
  await copied.goto(page.url());
  await settle(copied);
  await expect(view(copied)).toContainText("Översikt");
  await expect(per(copied)).toContainText("Per lärare");
  await expect(colour(copied)).toContainText("Efter lärare");
  await expect(copied.getByRole("complementary", { name: "Vyn bredvid" }).getByRole("heading", { level: 2 })).toContainText("Bredvid:");
  await expect(copied.getByRole("region", { name: "Färgförklaring: lärare" })).toBeVisible();
  // The page that was opened from an address has not been scrolled to the view, nor given its focus: it is as the link says, from the top.
  expect(await copied.evaluate(() => window.scrollY)).toBe(0);
  await expect(copied.getByRole("complementary", { name: "Vyn bredvid" }).getByRole("heading", { level: 2 })).not.toBeFocused();
  expect(search(copied)).toBe(search(page));
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: the menu's row for the page the reader is on starts over: the address is empty, and so is what the page shows, so that a copy opens what is shown (g653 F3)", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280, "?view=overview&color=teacher", 900, false);
  await expect(colour(page)).toContainText("Efter lärare");
  await expect(view(page)).toContainText("Översikt");
  // The row of the menu for the page that is open: Next navigates to the route with no parameters and does not draw the page again.
  await page.getByRole("navigation").getByRole("link", { name: "Grundschema", exact: true }).first().click();
  await expect.poll(() => search(page)).toBe("");
  await expect(colour(page)).toContainText("Efter ämne");
  await expect(view(page)).not.toContainText("Översikt");
  // A copy of the address opens what the page shows now.
  const copied = await page.context().newPage();
  await freezeClock(copied);
  await copied.setViewportSize({ width: 1280, height: 900 });
  await copied.goto(page.url());
  await settle(copied);
  await expect(colour(copied)).toContainText("Efter ämne");
  await expect(view(copied)).not.toContainText("Översikt");
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: a page opened with no address, where the menu's row has none either, starts over by the row too, the second time as well (g653b: the router's own search did not move)", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280, "", 900, false);
  const row = page.getByRole("navigation").getByRole("link", { name: "Grundschema", exact: true }).first();
  for (const round of [1, 2]) {
    await choose(page, view(page), "Översikt");
    await choose(page, colour(page), round === 1 ? "Efter lärare" : "Efter sal");
    await expect.poll(() => search(page)).toContain("color=");
    // The page wrote this address itself with replaceState, so the router still has the one it rendered, which is the row's own: the click is a navigation to the search the router already had.
    await row.click();
    await expect.poll(() => search(page)).toBe("");
    await expect(colour(page)).toContainText("Efter ämne");
    await expect(view(page)).not.toContainText("Översikt");
    // Nothing is written back over it.
    await page.waitForTimeout(400);
    expect(search(page)).toBe("");
  }
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: Back from the start over comes to the address that was left, and the page shows it (g653b)", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280, "", 900, false);
  await choose(page, colour(page), "Efter lärare");
  await expect.poll(() => search(page)).toContain("color=teacher");
  await page.getByRole("navigation").getByRole("link", { name: "Grundschema", exact: true }).first().click();
  await expect.poll(() => search(page)).toBe("");
  await expect(colour(page)).toContainText("Efter ämne");
  await page.goBack();
  await expect.poll(() => search(page)).toContain("color=teacher");
  await expect(colour(page)).toContainText("Efter lärare");
  await page.goForward();
  await expect.poll(() => search(page)).toBe("");
  await expect(colour(page)).toContainText("Efter ämne");
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: the menu's row starts over and keeps the year that is being planned: the address gets ?year= back, and a copy of it opens next year (g657 F3, g653b F2)", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280, "", 900, false);
  const row = page.getByRole("navigation").getByRole("link", { name: "Grundschema", exact: true }).first();
  await page.getByRole("group", { name: "Läsår att planera" }).getByRole("button", { name: `${NEXT_YEAR.name} (nästa, inte aktiverat)` }).click();
  await choose(page, colour(page), "Efter lärare");
  await expect.poll(() => search(page)).toContain("color=teacher");
  expect(search(page)).toContain(`year=${NEXT_YEAR.id}`);
  await row.click();
  // The page starts over (the colour is the default, the address says nothing of it) and goes on planning next year, which the address says again.
  await expect.poll(() => search(page)).toBe(`?year=${NEXT_YEAR.id}`);
  await expect(colour(page)).toContainText("Efter ämne");
  await expect(page.getByRole("group", { name: "Läsår att planera" }).getByRole("button", { name: `${NEXT_YEAR.name} (nästa, inte aktiverat)` })).toHaveAttribute("aria-pressed", "true");
  // Nothing is written over it, and it is not written again.
  await page.waitForTimeout(400);
  expect(search(page)).toBe(`?year=${NEXT_YEAR.id}`);
  // A copy of the address opens next year, with the defaults.
  const copied = await page.context().newPage();
  await freezeClock(copied);
  await copied.setViewportSize({ width: 1280, height: 900 });
  await copied.goto(page.url());
  await settle(copied);
  await expect(copied.getByRole("group", { name: "Läsår att planera" }).getByRole("button", { name: `${NEXT_YEAR.name} (nästa, inte aktiverat)` })).toHaveAttribute("aria-pressed", "true");
  await expect(colour(copied)).toContainText("Efter ämne");
  // The active year, chosen again, leaves the address as it did, and a second click on the row then has no year to put back.
  await page.getByRole("group", { name: "Läsår att planera" }).getByRole("button", { name: /\(aktivt\)$/ }).click();
  await expect.poll(() => search(page)).toBe("");
  await row.click();
  await page.waitForTimeout(400);
  expect(search(page)).toBe("");
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: the menu's row keeps next year when the year is all that was chosen: the router was told of the year's write, so the row's navigation is heard (g653b F6, g657 F3)", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280, "", 900, false);
  const row = page.getByRole("navigation").getByRole("link", { name: "Grundschema", exact: true }).first();
  const next = page.getByRole("group", { name: "Läsår att planera" }).getByRole("button", { name: `${NEXT_YEAR.name} (nästa, inte aktiverat)` });
  // No view, colour or filter is chosen, so the year's write is the only one the router could have been told of. Written with history.state the router still holds the address it opened on (empty), the
  // row's navigation to the route with no parameters changes nothing it can hear, and the year is lost from the address while the page goes on showing it (the test above chooses a colour first, whose write the router
  // does hear, and so does not see this).
  await next.click();
  await expect.poll(() => search(page)).toBe(`?year=${NEXT_YEAR.id}`);
  const length = await page.evaluate(() => window.history.length);
  await row.click();
  // The navigation happened (a step in the history), and the year is in the address again after it.
  await expect.poll(() => page.evaluate(() => window.history.length)).toBeGreaterThan(length);
  await expect.poll(() => search(page)).toBe(`?year=${NEXT_YEAR.id}`);
  await page.waitForTimeout(400);
  expect(search(page)).toBe(`?year=${NEXT_YEAR.id}`);
  await expect(next).toHaveAttribute("aria-pressed", "true");
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: router.refresh() keeps what the page shows: the address keeps the colour and the year it was written with (g653b F6)", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280, "", 900, false);
  // The year last: the write of the year is the last the router is told of, or not told of.
  await choose(page, colour(page), "Efter lärare");
  await expect.poll(() => search(page)).toContain("color=teacher");
  await page.getByRole("group", { name: "Läsår att planera" }).getByRole("button", { name: `${NEXT_YEAR.name} (nästa, inte aktiverat)` }).click();
  await expect.poll(() => search(page)).toContain(`year=${NEXT_YEAR.id}`);
  const before = search(page);
  expect(before).toContain(`year=${NEXT_YEAR.id}`);
  // Next's own write of the address it knows, after the server's answer: it knew the page's writes and writes them back as they are.
  await page.evaluate(() => (window as unknown as { next: { router: { refresh: () => void } } }).next.router.refresh());
  await page.waitForTimeout(800);
  expect(search(page)).toBe(before);
  await expect(colour(page)).toContainText("Efter lärare");
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: a filter is in the address, a reload opens the page filtered, and taking the filter off takes it out of the address", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  await page.getByRole("button", { name: "Grupper" }).click();
  await page.getByRole("menuitemcheckbox", { name: "7A", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => search(page)).toMatch(/^\?group=[0-9a-f-]{36}$/);
  const filtered = search(page);
  await page.reload();
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  expect(search(page)).toBe(filtered);
  // The page opened from the address is filtered: the picker says so, and what is chosen is taken off again by the picker.
  await expect(page.getByRole("button", { name: "Grupper" })).toContainText("7A");
  await page.getByRole("button", { name: "Grupper" }).click();
  await page.getByRole("button", { name: "Alla grupper" }).click();
  await page.keyboard.press("Escape");
  await expect.poll(() => search(page)).toBe("");
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: an address that names what the school does not have opens the page and takes it out of the address", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280, "?group=00000000-0000-4000-8000-00000000dead&beside=00000000-0000-4000-8000-00000000beef&view=board");
  await expect.poll(() => search(page)).not.toContain("dead");
  expect(search(page)).not.toContain("beef");
  // What belongs to the address and is not the page's own stays.
  expect(search(page)).toContain("view=board");
  await expect(page.getByRole("complementary", { name: "Vyn bredvid" })).toHaveCount(0);
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: the cards are coloured by teacher, with a key in words, and by room, and the colours are the palette's and differ by teacher", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  const bySubject = await borderOf(page, MATH_LESSON.id);
  await choose(page, colour(page), "Efter lärare");
  const key = page.getByRole("region", { name: "Färgförklaring: lärare" });
  await expect(key).toBeVisible();
  expect(await key.getByRole("listitem").count()).toBeGreaterThanOrEqual(2);
  // Each name beside a swatch that is no text for a screen reader.
  await expect(key.locator("[data-colour-swatch]").first()).toHaveAttribute("aria-hidden", "true");
  const swatches = await key.locator("[data-colour-swatch]").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor));
  expect(new Set(swatches).size, "different teachers have different colours, as far as the palette goes").toBeGreaterThanOrEqual(2);
  // A card has the colour its teacher's swatch has.
  const cardBorders = await page.locator("[data-lesson-id]:not([data-r])").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).borderLeftColor));
  for (const border of new Set(cardBorders)) expect(swatches, `${border} is a colour of the key`).toContain(border);
  expect(swatches).toContain(await borderOf(page, MATH_LESSON.id));
  await choose(page, colour(page), "Efter sal");
  await expect(page.getByRole("region", { name: "Färgförklaring: salar" })).toBeVisible();
  await choose(page, colour(page), "Efter ämne");
  await expect(page.getByRole("region", { name: /Färgförklaring/ })).toHaveCount(0);
  expect(await borderOf(page, MATH_LESSON.id)).toBe(bySubject);
  expect(misses, MISSES).toEqual([]);
});

test("Grundschemat: the colour is chosen with the keyboard alone", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, 1280);
  await colour(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("listbox")).toBeVisible();
  // The list takes the focus to the option that is chosen a few frames after it opens: the arrow is pressed after that, as a reader's is.
  await expect(page.getByRole("option", { name: "Efter ämne", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("option", { name: "Efter lärare", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(colour(page)).toContainText("Efter lärare");
  await expect(page.getByRole("region", { name: "Färgförklaring: lärare" })).toBeVisible();
  await expect.poll(() => search(page)).toContain("color=teacher");
  expect(misses, MISSES).toEqual([]);
});

for (const width of [320, 375, 1280]) {
  test(`Grundschemat: the colour and its key do not make the page scroll sideways at ${width} px, and axe finds nothing in the light or the dark scheme`, async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    const { misses } = await open(page, baseURL!, width, "?color=teacher", 800);
    await expect(page.getByRole("region", { name: "Färgförklaring: lärare" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    const reports = await scanBothSchemes(page, `/admin/timetable colour ${width}px`, true);
    expect(reports.join("\n")).toBe("");
    expect(misses, MISSES).toEqual([]);
  });
}
