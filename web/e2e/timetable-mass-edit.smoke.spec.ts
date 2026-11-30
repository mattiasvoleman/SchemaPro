import { expect, test, type Page } from "@playwright/test";
import { format, scan, scanBothSchemes } from "./axe";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { KIND, STUB_ORIGIN, uid } from "./stub/sessions";

/**
 * Grundschemat, E5b: Flytta in a browser, at 1280, 375 and 320 px.
 *
 *   - two lessons marked, Flytta asks the gateway (a dry run) and the dialog says how many go and how many clash before anything is written; the dialog fits the window with
 *     a wide font, every button is a size a finger can press, axe finds nothing in either theme, and what is written is the very same items, told to cancel;
 *   - the toast has Ångra, and it sends the answer's `undo` as the items of a new request;
 *   - when one of them clashes, the dialog names it with the gateway's sentence and the write is told to park what PARK sets aside.
 *
 * What the dialog says, key by key, is mass-edit-dialog.test.tsx's and the shift itself is lib/mass-edit.test.tsx's, both in jsdom; the judge, the order and the undo are the
 * gateway's (src/calendar/mass-edit.service.spec.ts and probe-mangd.ts). jsdom has no layout, so what is asked here is what only a browser can say. The gateway's answers are
 * made here from the fixture school's own lessons (the stub has no mass edit).
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";
const VIEWPORTS = [
  { name: "1280×800", width: 1280, height: 800 },
  { name: "375×812", width: 375, height: 812 },
  { name: "320×700", width: 320, height: 700 },
];
const WIDE_FONT = "body, button, input, select { font-family: 'DejaVu Sans Mono', monospace !important }";

/** Matematik 7A, Monday 09:25–10:25, and Svenska 7B, Monday 10:40–11:40: the two that are marked. */
const MATH_7A = uid(KIND.masterLesson, 2);
const SWEDISH_7B = uid(KIND.masterLesson, 9);

interface Asked {
  bulk: Array<{ items: Array<{ lessonId: string; patch: Record<string, unknown> }>; dryRun?: boolean; onClash?: string; versionName?: string }>;
}

/** The gateway's answer: what each lesson of the request did, and the request that puts it back. */
function answerOf(body: Asked["bulk"][number], clashing: string[]) {
  const lessons = body.items.map((item) =>
    clashing.includes(item.lessonId)
      ? { lessonId: item.lessonId, status: "REFUSED", code: "MASTER_LESSON_REFUSED", message: "Läraren har en annan lektion då: Matematik 7C tisdag 09:25–10:25.", reasons: ["TEACHER"] }
      : { lessonId: item.lessonId, status: "APPLIED" },
  );
  const going = lessons.filter((lesson) => lesson.status === "APPLIED").length;
  const write = body.dryRun !== true;
  return {
    dryRun: body.dryRun === true,
    onClash: body.onClash ?? "CANCEL",
    versionId: write && going > 0 ? "v-1" : null,
    going,
    clashing: lessons.length - going,
    parked: 0,
    told: 0,
    lessons,
    undo: write ? [...body.items].reverse().map((item) => ({ lessonId: item.lessonId, patch: { dayOfWeek: 1, expected: { dayOfWeek: 2 } } })) : [],
  };
}

async function open(page: Page, baseURL: string, size: { width: number; height: number }, clashing: string[] = []) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  const asked: Asked = { bulk: [] };
  await page.route(`${STUB_ORIGIN}/api/v1/master-lessons/bulk`, async (route) => {
    const body = route.request().postDataJSON() as Asked["bulk"][number];
    asked.bulk.push(body);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answerOf(body, clashing)) });
  });
  await page.setViewportSize(size);
  await page.goto(PAGE);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  await page.addStyleTag({ content: WIDE_FONT });
  return { misses, asked };
}

/** On a phone the board draws one day, and the day is chosen first; at a desk every day is drawn. */
async function showDay(page: Page, day: number) {
  const picker = page.getByRole("group", { name: "Visa en dag" });
  if ((page.viewportSize()?.width ?? 1280) < 768) await expect(picker).toBeVisible();
  if (await picker.count()) await picker.getByRole("button").nth(day - 1).click();
}

const card = (page: Page, id: string) => page.locator(`[data-lesson-id="${id}"]`).first();

/** Marks a lesson the way the board does for a reader with a keyboard (Shift+Enter): a tap on a phone opens the lesson, and marking by touch comes later in E5b. */
async function mark(page: Page, id: string) {
  await card(page, id).focus();
  await page.keyboard.press("Shift+Enter");
}

/** The dialog must be inside the window with no sideways scroll of the page, and every button of it a size a finger can press (44 px on a phone). */
async function fits(page: Page) {
  // Measured where it comes to rest: a dialog opens with the app's own 200 ms zoom-in.
  await page.locator('[role="dialog"]').first().evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  return page.evaluate(() => {
    const root = document.querySelector('[role="dialog"]') as HTMLElement | null;
    const problems: string[] = [];
    if (!root) return { problems: ["the dialog is not there"], scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth };
    const box = root.getBoundingClientRect();
    if (box.left < -0.5 || box.right > window.innerWidth + 0.5) problems.push(`the dialog reaches past the window: ${Math.round(box.left)}–${Math.round(box.right)} of ${window.innerWidth}`);
    if (box.bottom > window.innerHeight + 0.5) problems.push(`the dialog reaches below the window: ${Math.round(box.bottom)} of ${window.innerHeight}`);
    for (const button of root.querySelectorAll("button")) {
      const rect = button.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const name = (button.textContent ?? "").trim() || button.getAttribute("aria-label") || "(unnamed)";
      // The cross every dialog of the app has (components/ui/dialog.tsx, 16×16) is the shared component's and not this dialog's.
      if (name === "Stäng" && button.classList.contains("absolute")) continue;
      if (rect.height < 24 || rect.width < 24) problems.push(`"${name}" is smaller than 24×24: ${Math.round(rect.width)}×${Math.round(rect.height)}`);
      if (window.innerWidth <= 640 && rect.height < 43.5) problems.push(`"${name}" is lower than 44 px on a phone: ${Math.round(rect.height)}`);
      if (rect.right > box.right + 0.5 || rect.left < box.left - 0.5) problems.push(`"${name}" reaches past the dialog`);
    }
    return { problems, scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth };
  });
}

/** What was asked, once each: the dev server runs effects twice (StrictMode). */
const distinct = (asked: unknown[]) => [...new Set(asked.map((entry) => JSON.stringify(entry)))].map((entry) => JSON.parse(entry) as unknown);

for (const size of VIEWPORTS) {
  test.describe(`at ${size.name}`, () => {
    test("Flytta: two lessons marked, the dialog says how many go before anything is written, fits, passes axe in both themes, writes the same items told to cancel, and Ångra sends the undo", async ({ page, baseURL }) => {
      const { misses, asked } = await open(page, baseURL!, size);
      await showDay(page, 1);
      const bar = page.getByRole("button", { name: "Flytta", exact: true });
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
      await expect(bar).toBeEnabled();
      expect(asked.bulk, "nothing is asked until the button is pressed").toEqual([]);
      await bar.click();

      const dialog = page.getByRole("dialog", { name: "Flytta 2 lektioner" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Pröva" })).toBeDisabled();
      await dialog.getByLabel("Dagar").fill("1");
      await dialog.getByRole("button", { name: "Pröva" }).click();
      await expect(dialog.getByText("2 går, inga krockar")).toBeVisible();
      const question = distinct(asked.bulk);
      expect(question).toHaveLength(1);
      expect(question[0]).toMatchObject({ dryRun: true });
      expect((question[0] as Asked["bulk"][number]).items.map((item) => [item.lessonId, item.patch["dayOfWeek"]])).toEqual([
        [MATH_7A, 2],
        [SWEDISH_7B, 2],
      ]);

      const measured = await fits(page);
      expect(measured.problems).toEqual([]);
      expect(measured.scrollWidth).toBeLessThanOrEqual(measured.innerWidth + 1);
      expect(await scanBothSchemes(page, "Flytta", true)).toEqual([]);

      await dialog.getByRole("button", { name: "Flytta 2" }).click();
      await expect.poll(() => asked.bulk.filter((body) => body.dryRun !== true).length).toBe(1);
      const write = asked.bulk.find((body) => body.dryRun !== true)!;
      expect(write.onClash).toBe("CANCEL");
      expect(write.items).toEqual((question[0] as Asked["bulk"][number]).items);
      await expect(dialog).toBeHidden();

      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Flyttade 2 lektioner" });
      await expect(toast).toBeVisible();
      await toast.getByRole("button", { name: "Ångra", exact: true }).click();
      await expect.poll(() => asked.bulk.length).toBe(3);
      expect(asked.bulk[2]).toMatchObject({ versionName: "Före ångra" });
      expect(asked.bulk[2]!.items.map((item) => item.lessonId)).toEqual([SWEDISH_7B, MATH_7A]);
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Ändringen ångrades" })).toBeVisible();
      expect(misses, MISSES).toEqual([]);
    });

    test("Flytta: when one clashes the dialog names it with the gateway's sentence, and the write is told to park what PARK sets aside", async ({ page, baseURL }) => {
      const { asked } = await open(page, baseURL!, size, [SWEDISH_7B]);
      await showDay(page, 1);
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
      await page.getByRole("button", { name: "Flytta", exact: true }).click();

      const dialog = page.getByRole("dialog", { name: "Flytta 2 lektioner" });
      await dialog.getByLabel("Dagar").fill("1");
      await dialog.getByRole("button", { name: "Pröva" }).click();
      // Exact, so that "1 krockar" (the form before g553) is not taken for it.
      await expect(dialog.getByText("1 går, 1 krock", { exact: true })).toBeVisible();
      await expect(dialog.getByText("Går inte")).toBeVisible();
      await expect(dialog.getByText(/Läraren har en annan lektion då/)).toBeVisible();
      await expect(dialog.getByText("Den som krockar ställs undan på parkeringen. Ingenting annat ändras.")).toBeVisible();
      const measured = await fits(page);
      expect(measured.problems).toEqual([]);
      expect(measured.scrollWidth).toBeLessThanOrEqual(measured.innerWidth + 1);
      const found = await scan(page);
      expect(format(found.violations)).toBe("");

      await dialog.getByRole("button", { name: "Flytta den som går" }).click();
      await expect.poll(() => asked.bulk.filter((body) => body.dryRun !== true).length).toBe(1);
      expect(asked.bulk.find((body) => body.dryRun !== true)!.onClash).toBe("PARK");
      await expect(dialog).toBeHidden();
    });
  });
}
