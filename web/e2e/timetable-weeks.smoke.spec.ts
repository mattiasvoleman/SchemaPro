import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes, setScheme } from "./axe";
import { MATH_7A as MARKED, MISSES, PAGE, WIDE_FONT, answerOf, card, mark, open as openBoard, type Asked } from "./mass-edit-helpers";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { KIND, STUB_ORIGIN, uid } from "./stub/sessions";

/**
 * Veckor på grundschemat (E6-3), as a browser draws it: the picker stands in the page at a phone's width and a desk's in both themes, axe finds nothing, a period is
 * said, and a lesson moved while a period is shown is sent as a cut of the lesson with the change on the period's part. What a week or a period holds is
 * board-week.test.tsx's, and what is sent for a drag split-save.test.ts's and page.test.tsx's.
 */

// Matematik 7A, Monday 09:25–10:25 (the lesson the mass-edit specs mark).
const MATH_7A = MARKED;

async function open(page: Page, baseURL: string, size: { width: number; height: number }, scheme: "light" | "dark") {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  await page.setViewportSize(size);
  await page.goto(PAGE);
  await settle(page);
  await setScheme(page, scheme, true);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  await page.getByRole("button", { name: "Veckor" }).click();
  await expect(page.getByRole("combobox", { name: "Vecka" })).toBeVisible();
  return misses;
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const size of [{ width: 320, height: 700 }, { width: 1280, height: 800 }]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`Veckor at ${size.width}×${size.height}, ${scheme}: a week and a period stand in the page, said, and pass axe`, async ({ page, baseURL }) => {
      const misses = await open(page, baseURL!, size, scheme);
      await page.addStyleTag({ content: WIDE_FONT });
      await page.getByRole("combobox", { name: "Vecka" }).selectOption({ index: 1 });
      await page.getByRole("combobox", { name: "Till och med" }).selectOption({ index: 3 });
      await expect(page.getByText(/^Visar vecka \d+–\d+/)).toBeVisible();
      await expect(page.getByText(/Dra en lektion eller ett blockkort för att flytta det bara under perioden/)).toBeVisible();
      expect(await sideways(page), "the page scrolls sideways").toBeLessThanOrEqual(0);
      expect((await scanBothSchemes(page, "Veckor på brädet", true)).join("\n"), "WCAG 2.1 AA violations").toBe("");
      expect(misses, MISSES).toEqual([]);
    });
  }
}

test("a lesson moved with the keys while a period is shown is sent as a cut with the change on the period", async ({ page, baseURL }) => {
  const asked: Array<{ path: string; body: Record<string, unknown> }> = [];
  await page.route(`${STUB_ORIGIN}/api/v1/master-lessons/*/split`, async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    asked.push({ path: new URL(route.request().url()).pathname, body });
    const part = { id: uid(KIND.masterLesson, 99), startDate: body["from"], lockedByMove: true };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ before: { id: MATH_7A }, middle: part, after: { id: uid(KIND.masterLesson, 98) } }) });
  });
  const misses = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  await page.getByRole("combobox", { name: "Vecka" }).selectOption({ index: 1 });
  await page.getByRole("combobox", { name: "Till och med" }).selectOption({ index: 3 });
  const from = await page.getByRole("combobox", { name: "Vecka" }).inputValue();
  const to = await page.getByRole("combobox", { name: "Till och med" }).inputValue();

  await card(page, MATH_7A).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^Ändringen gäller /)).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]!.path).toBe(`/api/v1/master-lessons/${MATH_7A}/split`);
  expect(asked[0]!.body).toMatchObject({ from, to, change: { dayOfWeek: 1 } });
  expect(misses, MISSES).toEqual([]);
});

for (const size of [{ width: 320, height: 700 }, { width: 1280, height: 800 }]) {
  test(`Byt lärare from a week at ${size.width}×${size.height}: Gäller is chosen, the question carries the week, and the dialog passes axe`, async ({ page, baseURL }) => {
    const asked: Array<Record<string, unknown>> = [];
    const { misses } = await openBoard(page, baseURL!, size);
    await page.route(`${STUB_ORIGIN}/api/v1/master-lessons/bulk`, async (route) => {
      const body = route.request().postDataJSON() as Asked["bulk"][number] & Record<string, unknown>;
      asked.push(body);
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answerOf(body, [])) });
    });
    if (size.width < 768) await page.getByRole("group", { name: "Visa en dag" }).getByRole("button").first().click();
    await mark(page, MARKED);
    await page.getByRole("button", { name: "Byt lärare", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "Lärare" }).selectOption({ index: 1 });
    await dialog.getByRole("combobox", { name: "Gäller" }).selectOption({ index: 1 });
    await expect(dialog.getByText(/^Från en vecka: högst 7/)).toBeVisible();
    await dialog.getByRole("button", { name: "Pröva" }).click();
    await expect(dialog.getByText(/går, .* krockar/)).toBeVisible();
    expect(asked.at(-1)).toMatchObject({ dryRun: true, from: await dialog.getByRole("combobox", { name: "Gäller" }).inputValue() });
    expect((await scanBothSchemes(page, "Byt lärare från en vecka", true)).join("\n"), "WCAG 2.1 AA violations").toBe("");
    expect(misses, MISSES).toEqual([]);
  });
}
