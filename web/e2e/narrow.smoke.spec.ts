import { expect, test, type Page } from "@playwright/test";
import type { FamilySchedule } from "../lib/family-schedule";
import { sidewaysOf } from "./overlays";
import { freezeClock, settle, signIn } from "./signed-in";
import type { Persona } from "./stub/sessions";

/**
 * A phone 320 px wide, also with twice the text size: the bell's and the account's menus are no wider than the window, a long bell's menu is reached to its last row, the two start pages do not
 * scroll sideways, and a page's way back stays inside the window. jsdom lays nothing out, so only a browser can say.
 */

type Locale = "sv" | "en";

/** The wide font of the CI runner's kind (as in block-placement.smoke.spec.ts): a runner's text is wider than a Mac's, and what fits here may not fit there. */
const WIDE_FONT = "body, button, input, select { font-family: 'DejaVu Sans Mono', monospace !important }";

/** A subject as long as a school may name one: the stub's own are short, and fit wherever they are put. */
const LONG_SUBJECT = "Samhällsorienterande ämnen";

async function withLongSubject(page: Page) {
  await page.route(/\/api\/v1\/family\/schedule/, async (route) => {
    const response = await route.fetch();
    const schedule = (await response.json()) as FamilySchedule;
    await route.fulfill({ response, json: { ...schedule, lessons: schedule.lessons.map((lesson) => ({ ...lesson, subject: LONG_SUBJECT })) } });
  });
}

/** As many notices as the bell reads at once. */
async function withFullBell(page: Page) {
  await page.route(/\/rest\/v1\/Notifications/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const rows = Array.from({ length: 20 }, (_, n) => ({ id: `notice-${n}`, type: "LESSON_CANCELLED", meta: { subjectName: "Svenska", startsAt: "2026-10-12T08:00:00Z" }, readAt: null, createdAt: "2026-10-12T06:00:00Z" }));
    await route.fulfill({ response, json: rows });
  });
}

async function open(page: Page, baseURL: string, persona: Persona, path: string, width: number, textSize: string, height = 800) {
  await signIn(page.context(), persona, baseURL);
  await freezeClock(page);
  await page.setViewportSize({ width, height });
  await page.goto(path);
  await settle(page);
  // No transitions: a tab grows over 150 ms when the text size changes, and was measured before it had.
  await page.addStyleTag({ content: `*, *::before, *::after { transition: none !important; } html { font-size: ${textSize}; } ${WIDE_FONT}` });
}

/**
 * What of `selector` reaches past the sides of the window or of `selector` itself, by tag and first words: a failure then says what to look at. `framed` leaves out what a frame that
 * scrolls sideways holds (a wide table in its TableScroll); the frame itself is measured.
 */
const outsideOf = (page: Page, selector: string, framed = false) =>
  page.locator(selector).evaluate((root, skipFramed) => {
    const own = root.getBoundingClientRect();
    const [from, to] = [Math.max(0, own.left), Math.min(window.innerWidth, own.right)];
    const inFrame = (element: Element) => {
      for (let at = element.parentElement; at && at !== root; at = at.parentElement) if (["auto", "scroll"].includes(getComputedStyle(at).overflowX)) return true;
      return false;
    };
    return [root, ...root.querySelectorAll("*")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        // A text for a screen reader alone is a pixel wide and clipped.
        return box.width > 1 && (box.right > to + 0.5 || box.left < from - 0.5) && !(skipFramed && inFrame(element));
      })
      .map((element) => `${element.tagName.toLowerCase()} "${element.textContent?.trim().slice(0, 40)}" ${Math.round(element.getBoundingClientRect().left)}..${Math.round(element.getBoundingClientRect().right)}`);
  }, framed);

/** The menu that opens from the top row's button number `index` (menu, language, theme, bell, account), where it has come to rest. */
async function openMenu(page: Page, index: number) {
  await page.locator("header:has(+ #main) button").nth(index).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await menu.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined))));
}

for (const locale of ["sv", "en"] as const satisfies readonly Locale[]) {
  for (const [width, textSize] of [
    [320, "100%"],
    [320, "200%"],
    [375, "100%"],
  ] as const) {
    for (const [name, index] of [
      ["the bell's", 3],
      ["the account's", 4],
    ] as const) {
      test(`${name} menu in ${locale} at ${width} px with ${textSize} text is no wider than the window, nor is anything in it`, async ({ page, baseURL }) => {
        await open(page, baseURL!, "admin", `/${locale}/admin`, width, textSize);
        await openMenu(page, index);
        expect(await outsideOf(page, '[role="menu"]')).toEqual([]);
        // Air on both sides: the menu does not lie against the window's edge.
        const box = (await page.getByRole("menu").boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(7.5);
        expect(box.x + box.width).toBeLessThanOrEqual(width - 7.5);
      });
    }
  }

  test(`the bell's menu with 20 notices in ${locale} is reached to its last row at 320×480 px with 200 % text`, async ({ page, baseURL }) => {
    await withFullBell(page);
    await open(page, baseURL!, "admin", `/${locale}/admin`, 320, "200%", 480);
    await openMenu(page, 3);
    const menu = page.getByRole("menu");
    // Mark all as read, the 20 notices and the way to the settings.
    await expect(menu.getByRole("menuitem")).toHaveCount(22);
    const last = menu.getByRole("menuitem").last();
    await expect(last).not.toBeInViewport();
    await menu.hover();
    await page.mouse.wheel(0, 20_000);
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await menu.evaluate((element) => element.scrollTo(0, 0));
    await expect(last).not.toBeInViewport();
    await page.keyboard.press("End");
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 0.99 });
  });

  for (const persona of ["admin", "guardian"] as const) {
    test(`/${persona} in ${locale} does not scroll sideways at 320 px with 200 % text`, async ({ page, baseURL }) => {
      await withLongSubject(page);
      await open(page, baseURL!, persona, `/${locale}/${persona}`, 320, "200%");
      await expect(page.locator("main h1")).toBeVisible();
      if (persona === "guardian") await expect(page.getByText(LONG_SUBJECT).first()).toBeVisible();
      expect(await outsideOf(page, "main", true)).toEqual([]);
      expect(await sidewaysOf(page)).toBe(0);
    });
  }

  for (const [path, persona] of [
    ["/admin/timplan/tackning", "admin"],
    ["/admin/activities/exams", "admin"],
    ["/teacher/absence-stats", "teacher"],
  ] as const) {
    test(`the way back from ${path} in ${locale} stays inside a window of 320 px with 200 % text`, async ({ page, baseURL }) => {
      await open(page, baseURL!, persona, `/${locale}${path}`, 320, "200%");
      // The page's header alone: what the page holds below it is its own matter.
      const back = page.locator("main div:has(> h1) > a");
      await expect(back).toBeVisible();
      expect(await outsideOf(page, "main div:has(> h1) > a")).toEqual([]);
    });
  }
}
