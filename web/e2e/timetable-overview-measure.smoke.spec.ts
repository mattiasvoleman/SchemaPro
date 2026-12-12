import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./signed-in";
import { loadWorld, serveLoadWorld, type LoadLesson, type LoadWorld } from "./timetable-world";

// A route handler still fetching when the test ends fails the worker ("route.fetch: Test ended"), outside any test. The routes go first, and a handler in flight fails unseen.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

/**
 * The measurements behind the overview's default (E8, PR 1).
 *
 * 1. How many lanes the combined view needs in a day, and how wide a card is then, at 320, 375, 768 and 1280 px, for 100, 200, 400 and 800 lessons, in two schools.
 * 2. What each of the two views costs at 1280 px for the same four sizes: the time from choosing it to the frame that shows all its lessons, and what 60 pointer moves over it cost
 *    in script and task time (CDP Performance.getMetrics, as e2e/timetable-load.smoke.spec.ts reads them).
 *
 *   "e2"      the board's own load world (e2e/timetable-world.ts): a class has four lessons a day two hours apart, from 08:00 on the hour, so eight starts in a day.
 *   "skewed"  a school with the starts of a real one: 08:30, 09:30, 10:30, then lunch, then 13:00 and 14:00; a class has four of those five in a day.
 *
 * It opens the page at each size, notes which view the page chose on its own (the overview from more than three lanes at 768 px or more), chooses the combined view, and reads the cards:
 * the lanes of the widest day (the grid sets a card's width to 1/lanes of its column minus 6 px) and the narrowest card in pixels. Under 768 px the board shows one day, today's
 * (the spec runs on a Monday's date only when the clock is Monday; any day has the same lanes in these two worlds, which are the same every day).
 *
 * It is a measurement and not a gate, so it does nothing unless E8_MEASURE is set: `E8_MEASURE=1 E2E_WEB_PORT=… npx playwright test --project=smoke e2e/timetable-overview-lanes`.
 * It prints E8_LANES_REPORT, a table, and the figures go in the PR text.
 */

const PAGE = "/sv/admin/timetable";
const SIZES = [100, 200, 400, 800] as const;
const WIDTHS = [320, 375, 768, 1280] as const;
const STARTS = [510, 570, 630, 780, 840];

/** A world of this many lessons whose starts are those of a real school: five slots in a day, four of them used by a class. */
function skewed(world: LoadWorld, size: number): LoadLesson[] {
  return world.lessons.slice(0, size).map((lesson, index) => {
    const klass = Math.floor(index / 20);
    const day = lesson.dayOfWeek;
    const j = index % 4;
    const free = (klass + day) % 5;
    const slots = [0, 1, 2, 3, 4].filter((slot) => slot !== free);
    return { ...lesson, startMinutes: STARTS[slots[j]!]! };
  });
}

interface Cell {
  world: "e2" | "skewed";
  lessons: number;
  width: number;
  /** The view the page opened on without being asked. */
  opensOn: string;
  /** The lanes of the widest day on the board, and the narrowest card in pixels, the day column in pixels. */
  lanes: number;
  cardPx: number;
  columnPx: number;
}

async function read(page: Page): Promise<{ lanes: number; cardPx: number; columnPx: number }> {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll<HTMLElement>("[data-lesson-id]:not([data-r])")];
    let lanes = 1;
    let cardPx = Infinity;
    let columnPx = 0;
    for (const card of cards) {
      const match = /calc\(([\d.]+)% - 6px\)/.exec(card.style.width);
      if (match) lanes = Math.max(lanes, Math.round(100 / Number(match[1])));
      cardPx = Math.min(cardPx, card.getBoundingClientRect().width);
      columnPx = Math.max(columnPx, card.parentElement?.getBoundingClientRect().width ?? 0);
    }
    return { lanes, cardPx: Math.round(cardPx), columnPx: Math.round(columnPx) };
  });
}

async function chosen(page: Page, view: "Kombinerad vy" | "Översikt", size: number): Promise<number> {
  const trigger = page.getByRole("combobox", { name: "Vy" });
  await trigger.click();
  await page.evaluate(() => {
    // The clock starts at the click on the option (the person's choice), and stops two frames after every lesson of the view is in the page.
    document.addEventListener("click", () => ((window as unknown as { __chose: number }).__chose = performance.now()), { capture: true, once: true });
  });
  const selector = view === "Översikt" ? "[data-lesson-id][data-r]" : "[data-lesson-id]:not([data-r])";
  const done = page.evaluate(
    ([where, expected]) =>
      new Promise<number>((resolve) => {
        const watch = new MutationObserver(() => {
          if (document.querySelectorAll(where as string).length < (expected as number)) return;
          watch.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - (window as unknown as { __chose: number }).__chose)));
        });
        watch.observe(document.body, { childList: true, subtree: true });
      }),
    [selector, size] as const,
  );
  await page.getByRole("option", { name: view }).click();
  return Math.round(await done);
}

test.describe("what the two views cost", () => {
  test.skip(!process.env.E8_MEASURE, "a measurement for the PR text, not a gate: set E8_MEASURE=1");

  test("at 1280 px for 100, 200, 400 and 800 lessons", async ({ page, baseURL }) => {
    test.setTimeout(900_000);
    const world = loadWorld();
    const all = world.lessons.slice();
    await signIn(page.context(), "admin", baseURL!);
    await serveLoadWorld(page, world);
    await page.setViewportSize({ width: 1280, height: 800 });
    const rows: string[] = [];
    for (const size of SIZES) {
      world.lessons = all.slice(0, size);
      await page.goto(PAGE);
      const trigger = page.getByRole("combobox", { name: "Vy" });
      await expect(trigger).toBeVisible({ timeout: 60_000 });
      await expect(page.locator("[data-lesson-id]").first()).toBeAttached({ timeout: 60_000 });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const metrics = async () => Object.fromEntries(((await cdp.send("Performance.getMetrics")).metrics as Array<{ name: string; value: number }>).map((m) => [m.name, m.value]));
      // The board first (cold: the overview module is not loaded if the page opened on the board), then the overview, then both again (warm).
      const ms: Record<string, number[]> = { board: [], overview: [] };
      const perMove: Record<string, { task: number; script: number }> = {};
      const opensOn = ((await trigger.textContent()) ?? "").trim();
      for (const [step, view] of (["Kombinerad vy", "Översikt", "Kombinerad vy", "Översikt"] as const).entries()) {
        const key = view === "Översikt" ? "overview" : "board";
        // The view the page opened on is measured where it stands (no choice to time); every other step is a choice.
        if (step === 0 && opensOn === view) await page.waitForTimeout(300);
        else ms[key]!.push(await chosen(page, view, size));
        // The overview mounts its rows in batches; the pointer is not moved until all are there.
        if (view === "Översikt") await expect(page.locator('[role="grid"][aria-busy="false"]')).toBeAttached();
        await page.waitForTimeout(300);
        const from = await metrics();
        for (let step = 0; step < 60; step++) await page.mouse.move(700 + (step % 2) * 6, 500 + (step % 40));
        const to = await metrics();
        perMove[key] = { task: Number(((((to.TaskDuration ?? 0) - (from.TaskDuration ?? 0)) * 1000) / 60).toFixed(2)), script: Number(((((to.ScriptDuration ?? 0) - (from.ScriptDuration ?? 0)) * 1000) / 60).toFixed(2)) };
      }
      rows.push(`${size}\t${opensOn}\tboard ${ms.board!.join("/")} ms (cold/warm)\toverview ${ms.overview!.join("/")} ms\tper move: board script ${perMove.board!.script} task ${perMove.board!.task}, overview script ${perMove.overview!.script} task ${perMove.overview!.task}`);
    }
    console.log(`E8_COST_REPORT\nlessons\topensOn\ttime to all lessons\t\tper pointer move (ms)\n${rows.join("\n")}`);
    test.info().annotations.push({ type: "cost-report", description: rows.join("\n") });
  });
});

test.describe("lanes and card widths of the combined view", () => {
  test.skip(!process.env.E8_MEASURE, "a measurement for the PR text, not a gate: set E8_MEASURE=1");

  test("at 320, 375, 768 and 1280 px for 100, 200, 400 and 800 lessons", async ({ page, baseURL }) => {
    test.setTimeout(900_000);
    const world = loadWorld();
    const all = world.lessons.slice();
    await signIn(page.context(), "admin", baseURL!);
    await serveLoadWorld(page, world);
    const cells: Cell[] = [];

    for (const kind of ["e2", "skewed"] as const) {
      for (const size of SIZES) {
        world.lessons = kind === "e2" ? all.slice(0, size) : skewed({ ...world, lessons: all }, size);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 800 });
          await page.goto(PAGE);
          const view = page.getByRole("combobox", { name: "Vy" });
          await expect(view).toBeVisible({ timeout: 60_000 });
          await expect(page.locator("[data-lesson-id]").first()).toBeAttached({ timeout: 60_000 });
          const opensOn = ((await view.textContent()) ?? "").trim();
          if (opensOn !== "Kombinerad vy") {
            await view.click();
            await page.getByRole("option", { name: "Kombinerad vy" }).click();
            await expect(page.locator("[data-lesson-id]:not([data-r])").first()).toBeAttached();
          }
          // The board of a wide screen has every lesson; a narrow one only the day it shows.
          if (width >= 768) await expect(page.locator("[data-lesson-id]:not([data-r])")).toHaveCount(size);
          await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          cells.push({ world: kind, lessons: size, width, opensOn, ...(await read(page)) });
        }
      }
    }

    const rows = cells.map((cell) => `${cell.world}\t${cell.lessons}\t${cell.width}\t${cell.opensOn}\t${cell.lanes}\t${cell.cardPx}\t${cell.columnPx}`);
    console.log(`E8_LANES_REPORT\nworld\tlessons\twidth\topensOn\tlanes\tcardPx\tcolumnPx\n${rows.join("\n")}`);
    test.info().annotations.push({ type: "lanes-report", description: JSON.stringify(cells) });
  });
});
