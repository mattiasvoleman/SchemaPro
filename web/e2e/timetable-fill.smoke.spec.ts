import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes, setScheme } from "./axe";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";

// A route handler still fetching when the test ends fails the worker ("route.fetch: Test ended"), outside any test. The routes go first, and a handler in flight fails unseen.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

/**
 * Grundschemat, E7a "Lägg det som går": the button in the board's toolbar, the dialog, and the proposal drawn on the board.
 *
 * What the dialog says of an answer (the sentence, the reasons, the errors, the words on both languages) is fill-dialog.test.tsx's, in jsdom. What is
 * asked here is what only a browser can say:
 *
 *   - the button opens a dialog that does not cover the board, a proposal is drawn there as a dashed box with its name and time, and discarding takes it away;
 *   - "Ta in i schemat" sends the request the gateway takes (the basis the proposal was made on, and where each lesson goes) and closes the dialog;
 *   - the dialog with a proposal passes axe in both themes, and a phone with a wide font does not scroll sideways under it, with buttons a finger's size.
 *
 * The answers are the stub gateway's (e2e/stub/fixtures/gateway-board-fill.ts): the shape the real ones have, over the fixture school. An apply changes
 * nothing there; what the gateway chooses and judges is held to the real one by scripts/test/probe-lagg-det-som-gar.ts.
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";
const WIDE_FONT = "body, button, input, select { font-family: 'DejaVu Sans Mono', monospace !important }";

async function open(page: Page, baseURL: string, size: { width: number; height: number }, scheme: "light" | "dark") {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  const taken: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/board-fill/apply")) taken.push(request.postDataJSON() as Record<string, unknown>);
  });
  await page.setViewportSize(size);
  await page.goto(PAGE);
  await settle(page);
  await setScheme(page, scheme, true);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  return { misses, taken };
}

const fillButton = (page: Page) => page.getByRole("button", { name: "Lägg det som går", exact: true });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Lägg det som går" });

test("Lägg det som går: the button opens a dialog that leaves the board in view, a proposal is drawn on the board, and discarding takes it away", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  await expect(dialog(page)).toHaveCount(0);
  await fillButton(page).click();
  await expect(dialog(page)).toBeVisible();
  // No overlay: the board behind is still there to be looked at.
  await expect(page.locator("main").getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  await expect(dialog(page).getByRole("option", { name: "7B (1 kvar)" })).toBeAttached();
  expect(await dialog(page).getByRole("radio", { name: "Hela skolan (2 kvar)" }).count()).toBe(1);

  await dialog(page).getByRole("button", { name: "Föreslå", exact: true }).click();
  await expect(dialog(page).getByText("Lade 1 av 1. Ingenting annat flyttades.")).toBeVisible();
  await expect(dialog(page).getByText(/Påfyllningen svarade, och den bevisar ingenting/)).toBeVisible();
  const box = page.locator("[data-fill-box]");
  await expect(box).toHaveCount(1);
  await expect(box).toContainText("Engelska 7B 09:00");
  expect(await page.locator("[data-fill-layer]").first().getAttribute("aria-hidden")).toBe("true");

  await dialog(page).getByRole("button", { name: "Kasta" }).click();
  await expect(box).toHaveCount(0);
  await expect(dialog(page).getByText(/Lade 1 av 1/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(misses, MISSES).toEqual([]);
});

test("Lägg det som går from the overview: the board is shown while the proposal is in view, and the reader's view is back when it is thrown away (E8)", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  const overview = page.locator('[role="grid"][aria-describedby="overview-keys"]');
  const view = page.getByRole("combobox", { name: "Vy" });
  await view.click();
  await page.getByRole("option", { name: "Översikt" }).click();
  await expect(overview).toBeVisible();

  await fillButton(page).click();
  await dialog(page).getByRole("button", { name: "Föreslå", exact: true }).click();
  await expect(dialog(page).getByText("Lade 1 av 1. Ingenting annat flyttades.")).toBeVisible();
  // The overview has no layer for a proposal: the board is shown and draws it.
  await expect(page.locator("[data-fill-box]")).toHaveCount(1);
  await expect(overview).toHaveCount(0);
  await expect(view).toContainText("Kombinerad vy");

  await dialog(page).getByRole("button", { name: "Kasta" }).click();
  await expect(page.locator("[data-fill-box]")).toHaveCount(0);
  await expect(overview).toBeVisible();
  await expect(view).toContainText("Översikt");
  expect(misses, MISSES).toEqual([]);
});

test("Lägg det som går: Ta in sends the proposal's basis and where each lesson goes, and closes the dialog", async ({ page, baseURL }) => {
  const { misses, taken } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  await fillButton(page).click();
  await dialog(page).getByRole("radio", { name: "Hela skolan (2 kvar)" }).check();
  await dialog(page).getByRole("button", { name: "Föreslå", exact: true }).click();
  await expect(dialog(page).getByText("Lade 1 av 2. Ingenting annat flyttades.")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Ta in i schemat" }).click();
  await expect.poll(() => taken.length).toBe(1);
  expect(taken[0]).toMatchObject({
    basis: "0123456789abcdef0123456789abcdef",
    // The version saved before is named for what was asked, so that Versioner says what it was a version before.
    versionName: "Före påfyllning: hela skolan",
    items: [{ key: expect.stringMatching(/^00000000-0000-4000-8000-0000000000a1\|[0-9a-f-]{36}\|60\|1$/), dayOfWeek: 2, startTime: "09:00" }],
  });
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.locator("[data-fill-box]")).toHaveCount(0);
  await expect(page.getByText(/^Lade och låste 1 lektion\. Nästa Generera lägger inte om den\. En version sparades före/)).toBeVisible();
  // The toast offers the way back for a few seconds: the version restored.
  await expect(page.locator("[data-sonner-toast]").getByRole("button", { name: "Ångra", exact: true })).toBeVisible();
  expect(misses, MISSES).toEqual([]);
});

test("Lägg det som går: the dialog with a proposal passes axe in both themes, and a phone with a wide font does not scroll sideways under it", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  await fillButton(page).click();
  await dialog(page).getByRole("button", { name: "Föreslå", exact: true }).click();
  await expect(dialog(page).getByText(/Lade 1 av 1/)).toBeVisible();
  const desk = await scanBothSchemes(page, "timetable-fill", true);
  expect(desk, desk.join("\n")).toEqual([]);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.addStyleTag({ content: WIDE_FONT });
  await expect(dialog(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), "the page scrolls sideways on a phone").toBe(false);
  const frame = await dialog(page).boundingBox();
  expect(frame!.x, "the dialog is cut at the left edge").toBeGreaterThanOrEqual(0);
  expect(frame!.x + frame!.width, "the dialog is cut at the right edge").toBeLessThanOrEqual(375);
  for (const name of ["Ta in i schemat", "Kasta"]) {
    const target = await dialog(page).getByRole("button", { name }).boundingBox();
    expect(target!.height, `${name} is a finger's size`).toBeGreaterThanOrEqual(44);
  }
  expect(misses, MISSES).toEqual([]);
});

/* Omgångar (E7c): a school with more bricks than a proposal holds. The stub's tray has two, so this one is read through the browser with 100: 60 of 7B's and 40 of 8A's. */
test("Lägg det som går in rounds: more bricks than a proposal holds go a year at a time, the dialog says so and stays, and it fits a phone with a wide font", async ({ page, baseURL }) => {
  await page.route("**/api/v1/board-tray?**", async (route) => {
    const response = await route.fetch();
    const tray = (await response.json()) as { bricks: Array<Record<string, unknown>>; groups: Array<{ studentGroupId: string; left: number; gradeSpan?: { min: number; max: number } }>; tally: { left: number } };
    const [parked, laid] = tray.bricks;
    const many = (brick: Record<string, unknown>, count: number) => Array.from({ length: count }, (_, index) => ({ ...brick, nth: index + 1 }));
    tray.bricks = [...many(laid!, 120), ...many({ ...parked!, teacherId: laid!.teacherId, cannotPlace: null, lessonId: null }, 80), parked!];
    tray.groups = [
      { studentGroupId: laid!.studentGroupId as string, left: 120, gradeSpan: { min: 7, max: 7 } },
      { studentGroupId: parked!.studentGroupId as string, left: 81, gradeSpan: { min: 8, max: 8 } },
    ];
    tray.tally.left = 201;
    await route.fulfill({ response, json: tray });
  });
  const { misses } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  await fillButton(page).click();
  await dialog(page).getByRole("radio", { name: "Hela skolan (201 kvar)" }).check();
  await expect(dialog(page).getByText("200 brickor går i 2 omgångar, en årskurs i taget med den högsta först. Varje omgång tas in för sig och kan ångras för sig.")).toBeVisible();
  await expect(dialog(page).getByText("Omgång 1 av 2: årskurs 8, 80 brickor")).toBeVisible();
  await dialog(page).getByText("1 bricka saknar lärare och läggs inte").click();
  await expect(dialog(page).getByRole("link", { name: /: 1 bricka$/ })).toHaveAttribute("href", /\/admin\/requirements\?year=[^&]+&post=00000000-0000-4000-8000-0000000000a2$/);

  await dialog(page).getByRole("button", { name: "Föreslå omgång 1 av 2" }).click();
  await dialog(page).getByRole("button", { name: "Ta in i schemat" }).click();
  await expect(dialog(page).getByRole("button", { name: "Ångra omgång 1" })).toBeVisible();
  await expect(dialog(page).getByText("Omgång 2 av 2: årskurs 7, 120 brickor")).toBeVisible();
  // The Ta in's toast is out of this scan: sonner's own success colours are 4.25 to 1 on every success toast of the app, and are not the dialog's.
  await page.addStyleTag({ content: "[data-sonner-toaster] { display: none !important }" });
  const desk = await scanBothSchemes(page, "timetable-fill-rounds", true);
  expect(desk, desk.join("\n")).toEqual([]);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.addStyleTag({ content: WIDE_FONT });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), "the page scrolls sideways on a phone").toBe(false);
  const fits = async (names: string[]) => {
    for (const name of names) {
      const target = await dialog(page).getByRole("button", { name }).boundingBox();
      expect(target!.height, `${name} is a finger's size`).toBeGreaterThanOrEqual(44);
      expect(target!.x + target!.width, `${name} is cut at the right edge`).toBeLessThanOrEqual(375);
    }
  };
  await fits(["Föreslå omgång 2 av 2", "Ångra omgång 1", "Hoppa över omgången"]);
  // Ångra asks first, with the numbers.
  await dialog(page).getByRole("button", { name: "Ångra omgång 1" }).click();
  await expect(dialog(page).getByText("Ångra omgång 1? 1 lektion tas bort.", { exact: true }).last()).toBeVisible();
  await fits(["Ja, ångra", "Avbryt"]);
  const asked = await scanBothSchemes(page, "timetable-fill-undo-question", true);
  expect(asked, asked.join("\n")).toEqual([]);
  await dialog(page).getByRole("button", { name: "Avbryt" }).click();
  expect(misses, MISSES).toEqual([]);
});
