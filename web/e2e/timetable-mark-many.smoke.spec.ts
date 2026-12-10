import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes, setScheme } from "./axe";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";

/**
 * Markera många på grundschemat (E5b, resten): lektionslistan, dagens rubrik, Ctrl+A och brickorna, as a browser draws and keys them. What each marks and sends is the
 * jsdom tests' (lesson-list.test.tsx, board-keys.test.tsx, tray.marked.test.tsx, page.test.tsx); asked here is what only a browser can say: the list stands in the page
 * without it scrolling sideways, at a phone's width and a desk's, in both themes and with a wide font; the keys go between the rows of a real table; the day's name is a
 * button a pointer and a keyboard press; and axe finds nothing.
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";
const WIDE_FONT = "body, button, input, select { font-family: 'DejaVu Sans Mono', monospace !important }";

async function open(page: Page, baseURL: string, size: { width: number; height: number }, scheme: "light" | "dark", search = "") {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  await page.setViewportSize(size);
  await page.goto(`${PAGE}${search}`);
  await settle(page);
  await setScheme(page, scheme, true);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  return misses;
}

const list = (page: Page) => page.getByRole("table", { name: "Vyns lektioner" });
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const size of [{ width: 320, height: 700 }, { width: 375, height: 812 }, { width: 1280, height: 800 }]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`Lektionslistan at ${size.width}×${size.height}, ${scheme}: the table stands in the page, and all of it can be marked`, async ({ page, baseURL }) => {
      const misses = await open(page, baseURL!, size, scheme, "?view=list");
      await page.addStyleTag({ content: WIDE_FONT });
      await expect(list(page)).toBeVisible();
      const rows = await list(page).locator("tbody tr").count();
      expect(rows).toBeGreaterThan(0);
      await page.getByRole("checkbox", { name: `Markera alla i listan (${rows})` }).check();
      await expect(page.getByText(`${rows} valda`)).toBeVisible();
      expect(await sideways(page), "the page scrolls sideways").toBeLessThanOrEqual(0);
      expect(misses, MISSES).toEqual([]);
    });
  }
}

test("Lektionslistan with a keyboard: one box in the tab order, arrows between the rows, Space and Ctrl+A mark", async ({ page, baseURL }) => {
  const misses = await open(page, baseURL!, { width: 1280, height: 800 }, "light", "?view=list");
  const boxes = list(page).getByRole("checkbox");
  const count = await boxes.count();
  await expect(list(page).locator('tbody input[tabindex="0"]')).toHaveCount(1);
  await boxes.first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(boxes.nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByText("1 valda")).toBeVisible();
  await page.keyboard.press("Control+a");
  await expect(page.getByText(`${count} valda`)).toBeVisible();
  // A filter changes what is on screen, and the marks go.
  await page.getByRole("combobox", { name: "Läge" }).selectOption("locked");
  await expect(page.getByText(/valda$/)).toHaveCount(0);
  expect(misses, MISSES).toEqual([]);
});

test("Lektionslistan passes axe in both themes, with lessons marked", async ({ page, baseURL }) => {
  const misses = await open(page, baseURL!, { width: 1280, height: 800 }, "light", "?view=list");
  await list(page).getByRole("checkbox").first().check();
  await expect(page.getByText("1 valda")).toBeVisible();
  expect((await scanBothSchemes(page, "Lektionslistan", true)).join("\n"), "WCAG 2.1 AA violations").toBe("");
  expect(misses, MISSES).toEqual([]);
});

test("Brädet: the day's name marks the day, and Ctrl+A on a lesson marks the week", async ({ page, baseURL }) => {
  const misses = await open(page, baseURL!, { width: 1280, height: 800 }, "light", "?view=board");
  const monday = page.getByRole("button", { name: "Måndag: markera alla lektioner" });
  await expect(monday).toHaveAttribute("aria-pressed", "false");
  await monday.click();
  await expect(monday).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(/^\d+ valda$/)).toBeVisible();
  await monday.press("Enter");
  await expect(page.getByText(/^\d+ valda$/)).toHaveCount(0);

  // The bar counts lessons and not cards (a parallel block's card is two of them): what the week says it holds is what is marked.
  const week = Number(/(\d+) lektion(?:er)? \/ vecka/.exec((await page.getByRole("main").textContent())!)![1]);
  await page.locator("[data-lesson-grid] [data-lesson-id]").first().focus();
  await page.keyboard.press("Control+a");
  await expect(page.getByText(`${week} valda`)).toBeVisible();
  expect((await scanBothSchemes(page, "Brädet med markerade lektioner", true)).join("\n"), "WCAG 2.1 AA violations").toBe("");
  expect(misses, MISSES).toEqual([]);
});

test("Ta bort asks first with the number, passes axe open, and removes the marked lessons in one request", async ({ page, baseURL }) => {
  const asked: Array<{ lessonIds: string[] }> = [];
  await page.route(`${STUB_ORIGIN}/api/v1/master-lessons/bulk/delete`, async (route) => {
    asked.push(route.request().postDataJSON() as { lessonIds: string[] });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ deleted: asked.at(-1)!.lessonIds.length, removedCalendarLessons: 0, versionId: "v-1" }) });
  });
  const misses = await open(page, baseURL!, { width: 1280, height: 800 }, "light", "?view=board");
  await page.getByRole("button", { name: "Måndag: markera alla lektioner" }).click();
  const marked = Number(/^(\d+) valda$/.exec((await page.getByText(/^\d+ valda$/).textContent())!)![1]);
  await page.getByRole("button", { name: "Ta bort", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: marked === 1 ? "Ta bort 1 lektion?" : `Ta bort ${marked} lektioner?` });
  await expect(dialog).toBeVisible();
  expect((await scanBothSchemes(page, "Frågan före Ta bort", true)).join("\n"), "WCAG 2.1 AA violations").toBe("");
  expect(asked).toEqual([]);
  await dialog.getByRole("button", { name: "Ta bort" }).click();
  await expect(page.getByText(marked === 1 ? "1 lektion togs bort" : `${marked} lektioner togs bort`)).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]!.lessonIds).toHaveLength(marked);
  expect(misses, MISSES).toEqual([]);
});

test("Att lägga: the marked bricks are asked of Lägg det som går, and the panel passes axe with them marked", async ({ page, baseURL }) => {
  const misses = await open(page, baseURL!, { width: 375, height: 812 }, "light");
  const asked: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/board-fill/propose")) asked.push(request.postDataJSON() as Record<string, unknown>);
  });
  await page.addStyleTag({ content: WIDE_FONT });
  await page.getByRole("button", { name: /^Att lägga/ }).click();
  const panel = page.getByRole("region", { name: "Att lägga" });
  await panel.getByRole("checkbox", { name: "Markera alla (1)" }).check();
  expect(await sideways(page), "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect((await scanBothSchemes(page, "Att lägga med en markerad bricka", true)).join("\n"), "WCAG 2.1 AA violations").toBe("");
  await panel.getByRole("button", { name: "Lägg det som går för de markerade (1)" }).click();
  const dialog = page.getByRole("dialog", { name: "Lägg det som går" });
  await expect(dialog.getByRole("radio", { name: "De markerade brickorna (1)" })).toBeChecked();
  await dialog.getByRole("button", { name: "Föreslå" }).click();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toMatchObject({ scope: "BRICKS", bricks: [{ minutes: 60, nth: 1 }] });
  expect(misses, MISSES).toEqual([]);
});
