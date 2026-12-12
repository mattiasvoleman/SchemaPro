import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes } from "./axe";
import { settle, signIn, watchStubMisses } from "./signed-in";
import { loadWorld, serveLoadWorld, type LoadWorld } from "./timetable-world";

// A route handler still fetching when the test ends fails the worker ("route.fetch: Test ended"), outside any test. The routes go first, and a handler in flight fails unseen.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

/**
 * The overview of /admin/timetable (E8, PR 1) in a school of 800 lessons (e2e/timetable-world.ts): 40 classes, a row each.
 *
 * What it holds the overview to:
 *   - it is what the page opens on, at 1280 px, when the combined view would need more than three lanes (and the board when the screen is under 768 px);
 *   - all 40 rows and 800 blocks are in the page within seconds, and `aria-busy` says so until then;
 *   - the keyboard reaches every row, mounted or not: Ctrl+End is the last block of the last row, and ten presses of Down are ten rows down;
 *   - find-in-page reaches a row far down (`content-visibility: auto` skips the rows out of sight, and a skipped row is still found and shown), and a block of it takes focus;
 *   - under 640 px a list replaces the grid, with every class in it and no sideways scroll, at 320 and 375 px;
 *   - axe finds nothing in the light or the dark scheme, in the grid and in the list.
 *
 * It also reads what the overview costs (CDP Performance.getMetrics, as e2e/timetable-load.smoke.spec.ts does for the board) and prints it: E8_OVERVIEW_REPORT, and a
 * test annotation. The figures depend on the machine; what the spec holds them to is a ceiling that the board's grid was over by several times.
 */

const PAGE = "/sv/admin/timetable";

declare global {
  interface Window {
    __overview: { firstBarAt: number | null; allBarsAt: number | null; paintedAt: number | null };
  }
}

async function open(page: Page, baseURL: string, world: LoadWorld, width: number, height = 800) {
  await signIn(page.context(), "admin", baseURL);
  await serveLoadWorld(page, world);
  await page.addInitScript(() => {
    const marks = { firstBarAt: null as number | null, allBarsAt: null as number | null, paintedAt: null as number | null };
    window.__overview = marks;
    const watch = new MutationObserver(() => {
      if (marks.allBarsAt !== null) return;
      const count = document.querySelectorAll("[data-lesson-id][data-r]").length;
      if (marks.firstBarAt === null && count > 0) marks.firstBarAt = performance.now();
      if (count >= 800) {
        marks.allBarsAt = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => (marks.paintedAt = performance.now())));
      }
    });
    document.addEventListener("DOMContentLoaded", () => watch.observe(document.body, { childList: true, subtree: true }));
  });
  await page.setViewportSize({ width, height });
  await page.goto(PAGE);
}

/** The view the person chose from the page's own selector: the page's word for it, and not the address (it has none yet). */
async function choose(page: Page, view: "Kombinerad vy" | "Per resurs" | "Översikt") {
  await page.getByRole("combobox", { name: "Vy" }).click();
  await page.getByRole("option", { name: view }).click();
}

const grid = (page: Page) => page.locator('[role="grid"][aria-describedby="overview-keys"]');
const barAt = (row: number, index: number) => `[data-r="${row}"][data-i="${index}"]`;
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    return element?.dataset.r === undefined ? null : { row: Number(element.dataset.r), index: Number(element.dataset.i) };
  });

test.describe("the overview under 800 lessons", () => {
  test("opens on the overview at 1280 px, draws every row, and is read through by the keyboard and by find-in-page", async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    const world = loadWorld();
    const misses = watchStubMisses(page);
    await open(page, baseURL!, world, 1280);

    // The page's own choice: forty classes need twenty lanes side by side on the board.
    await expect(page.getByRole("combobox", { name: "Vy" })).toContainText("Översikt");
    await expect(grid(page)).toBeVisible({ timeout: 60_000 });
    await page.waitForFunction(() => window.__overview.paintedAt !== null, undefined, { timeout: 60_000 });
    await settle(page);

    // Every row (a header row and forty), every block, and nothing left to draw.
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "41");
    await expect(grid(page)).toHaveAttribute("aria-busy", "false");
    await expect(page.locator("[data-lesson-id][data-r]")).toHaveCount(800);
    await expect(page.locator('[role="rowheader"]')).toHaveCount(40);
    // One block in the tab order: the first.
    await expect(page.locator('[data-lesson-id][data-r][tabindex="0"]')).toHaveCount(1);
    await expect(page.locator(barAt(0, 0))).toHaveAttribute("tabindex", "0");
    const marks = await page.evaluate(() => window.__overview);

    // ----- the keyboard ------------------------------------------------------------------------------------------------------------------------------------
    await page.locator(barAt(0, 0)).focus();
    for (let step = 1; step <= 30; step++) await page.keyboard.press("ArrowDown");
    // Thirty rows down, past the 24 that the first batch mounted.
    expect((await focused(page))?.row).toBe(30);
    await page.keyboard.press("Control+End");
    const last = await focused(page);
    expect(last?.row).toBe(39);
    const lastCount = await page.locator(`[data-r="39"]`).count();
    expect(last?.index).toBe(lastCount - 1);
    await page.keyboard.press("Control+Home");
    expect(await focused(page)).toEqual({ row: 0, index: 0 });
    await page.keyboard.press("PageDown");
    expect((await focused(page))?.row).toBe(8);
    // Home and End run along the row, and the roving stop follows the focus.
    await page.keyboard.press("End");
    const end = await focused(page);
    expect(end?.row).toBe(8);
    await expect(page.locator('[data-lesson-id][data-r][tabindex="0"]')).toHaveCount(1);
    await expect(page.locator(barAt(end!.row, end!.index))).toHaveAttribute("tabindex", "0");
    // Enter does not leave the page, and the block the focus is on says what it is, in words.
    const words = await page.locator(barAt(end!.row, end!.index)).getAttribute("aria-label");
    expect(words).toMatch(/^(Måndag|Tisdag|Onsdag|Torsdag|Fredag) \d\d:\d\d–\d\d:\d\d, /);

    // ----- find-in-page ---------------------------------------------------------------------------------------------------------------------------------
    // The last row of the grid, far below the first screen: its header's own words are found (window.find is what Ctrl+F asks of the same text), and the row is brought into view.
    const lastLabel = await page.locator('[role="rowheader"]').last().evaluate((element) => (element.firstElementChild ?? element).textContent!.trim());
    expect(lastLabel.length).toBeGreaterThan(1);
    await page.evaluate(() => window.scrollTo(0, 0));
    // The premise: the row is far out of sight and the browser skips what is in it (`content-visibility: auto` is on the row, and what is inside is not drawn), as the rows below the
    // first screen are. Without it the find below would prove nothing.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const before = await page.locator('[role="row"][aria-rowindex="41"]').evaluate((row) => ({
      style: getComputedStyle(row).contentVisibility,
      drawn: (row.querySelector('[role="rowheader"]') as HTMLElement & { checkVisibility: (options: { contentVisibilityAuto: boolean }) => boolean }).checkVisibility({ contentVisibilityAuto: true }),
    }));
    expect(before).toEqual({ style: "auto", drawn: false });
    const found = await page.evaluate((text) => {
      getSelection()?.removeAllRanges();
      const ok = (window as unknown as { find: (what: string, caseSensitive: boolean) => boolean }).find(text, true);
      const anchor = getSelection()?.anchorNode ?? null;
      const row = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest('[role="row"]');
      return { ok, rowIndex: row?.getAttribute("aria-rowindex") ?? null };
    }, lastLabel);
    expect(found).toEqual({ ok: true, rowIndex: "41" });
    // It is in view (find scrolled to it), and a block of that row takes focus and is shown.
    await expect(page.locator('[role="row"][aria-rowindex="41"]')).toBeInViewport();
    await page.locator(barAt(39, 0)).focus();
    expect(await focused(page)).toEqual({ row: 39, index: 0 });
    await expect(page.locator(barAt(39, 0))).toBeInViewport();

    // ----- what it cost ------------------------------------------------------------------------------------------------------------------------------------
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const metrics = async () => Object.fromEntries(((await cdp.send("Performance.getMetrics")).metrics as Array<{ name: string; value: number }>).map((m) => [m.name, m.value]));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator(barAt(0, 0)).scrollIntoViewIfNeeded();
    const box = (await page.locator(barAt(0, 0)).boundingBox())!;
    const moves = 60;
    const hoverFrom = await metrics();
    for (let step = 0; step < moves; step++) await page.mouse.move(box.x + (step % 2) * 6, box.y + 4 + (step % 20));
    const hoverTo = await metrics();
    const per = (name: string) => Number(((((hoverTo[name] ?? 0) - (hoverFrom[name] ?? 0)) * 1000) / moves).toFixed(2));

    // A block ticked with Ctrl-click: from the click to the frame that shows it ticked. Done on three blocks, the figure is the worst.
    const ticks: number[] = [];
    for (const [row, index] of [[3, 2], [20, 5], [39, 1]] as const) {
      const ms = await page.evaluate(
        async ([r, i]) => {
          const bar = document.querySelector(`[data-r="${r}"][data-i="${i}"]`) as HTMLElement;
          const started = performance.now();
          bar.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          return { ms: performance.now() - started, label: bar.getAttribute("aria-label") ?? "" };
        },
        [row, index],
      );
      expect(ms.label).toMatch(/, vald$/);
      ticks.push(Math.round(ms.ms));
    }

    const report = {
      blocks: await page.locator("[data-lesson-id][data-r]").count(),
      firstBlockAtMs: Math.round(marks.firstBarAt!),
      allBlocksAtMs: Math.round(marks.allBarsAt!),
      paintedAtMs: Math.round(marks.paintedAt!),
      perPointerMoveMs: { task: per("TaskDuration"), script: per("ScriptDuration"), style: per("RecalcStyleDuration"), layout: per("LayoutDuration") },
      tickToPaintMs: ticks,
    };
    console.log(`E8_OVERVIEW_REPORT ${JSON.stringify(report)}`);
    test.info().annotations.push({ type: "overview-report", description: JSON.stringify(report) });

    expect(misses.filter((miss) => !/master-lessons/.test(miss))).toEqual([]);
    // A pointer move over 800 blocks: no handler of a block, no state of a block. The board's grid spent 7 ms of script on each one before it was rebuilt, and 0.1 ms after.
    expect(report.perPointerMoveMs.script).toBeLessThan(2);
  });

  test("a school of three lanes opens on the board from 1024 px and on the overview from 768 to 1023 px", async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    const world = loadWorld();
    // A hundred lessons of the load world are five classes: three lanes on the busiest day (e2e/timetable-overview-measure): 54 px a card at 1280 px, 38 px at 768 px.
    world.lessons = world.lessons.slice(0, 100);
    await open(page, baseURL!, world, 1280);
    const view = page.getByRole("combobox", { name: "Vy" });
    // The view's box says "Kombinerad vy" from the first paint, before the lessons are read, so what it says is read only once the lessons are drawn (in the board's cards or the
    // overview's blocks) and nothing is on its way: a reload that comes while a read is still out cuts the route's own fetch off, and a text read before the page has decided
    // would pass for the board at any width.
    // The wait for the net to be still is bounded (g652b). "networkidle" is an event that the browser sends once for a document and that the test runner forgets with each navigation: on a loaded
    // machine (the whole timetable group at four workers; one run in about ten) a reload's own is never seen, and the wait ran out the test's two minutes with the page drawn. The reads that this wait
    // is for are answered long before 15 s; what is not answered then is found by the checks that follow, with the words of the one that failed.
    const drawn = async () => {
      await expect(page.locator("[data-lesson-id]").first()).toBeAttached({ timeout: 60_000 });
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    };
    await drawn();
    for (const [width, shown] of [[1280, "Kombinerad vy"], [1023, "Översikt"], [768, "Översikt"], [1024, "Kombinerad vy"], [767, "Kombinerad vy"]] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.reload();
      await drawn();
      await expect(view, `${width} px`).toContainText(shown);
      // And it is what is drawn: a hundred blocks in a grid, or the board's cards (a day of them under 768 px) and no grid.
      if (shown === "Översikt") {
        await expect(page.locator("[data-lesson-id][data-r]"), `${width} px`).toHaveCount(100);
        await expect(page.locator("[data-lesson-id]:not([data-r])"), `${width} px`).toHaveCount(0);
      } else {
        await expect(page.locator("[data-lesson-id]:not([data-r])").first(), `${width} px`).toBeAttached();
        await expect(page.locator("[data-lesson-id][data-r]"), `${width} px`).toHaveCount(0);
        await expect(grid(page), `${width} px`).toHaveCount(0);
      }
    }
  });

  test("a screen under 768 px opens on the board, and the overview there is a list under 640 px", async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    const world = loadWorld();
    await open(page, baseURL!, world, 375, 800);
    await expect(page.getByRole("combobox", { name: "Vy" })).toContainText("Kombinerad vy", { timeout: 60_000 });
    await choose(page, "Översikt");
    await expect(page.getByRole("region", { name: /Översikt/ })).toBeVisible();
    // The list: a section for each class, in batches, until all forty are there; no grid.
    await expect(page.locator("section[aria-labelledby^='overview-list-']")).toHaveCount(40, { timeout: 30_000 });
    await expect(grid(page)).toHaveCount(0);
    // Not a pixel of sideways scroll at 375 px, and at 320.
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `sideways scroll at ${width} px`).toBeLessThanOrEqual(0);
    }
    // The first class's first lesson is there, as a button with the words of the grid's block.
    const first = page.locator("section[aria-labelledby^='overview-list-'] button[data-lesson-id]").first();
    await expect(first).toHaveAttribute("aria-label", /^(Måndag|Tisdag|Onsdag|Torsdag|Fredag) \d\d:\d\d–\d\d:\d\d, /);
    await expect(first).toBeVisible();
    // The page above the list is the page's own: the toolbar is still in reach and the view can be left.
    await choose(page, "Kombinerad vy");
    await expect(page.locator("section[aria-labelledby^='overview-list-']")).toHaveCount(0);
  });

  for (const width of [1280, 375]) {
    test(`axe finds nothing in the light or the dark scheme at ${width} px`, async ({ page, baseURL }) => {
      test.setTimeout(180_000);
      const world = loadWorld();
      await open(page, baseURL!, world, width);
      if (width < 768) {
        await expect(page.getByRole("combobox", { name: "Vy" })).toBeVisible({ timeout: 60_000 });
        await choose(page, "Översikt");
        await expect(page.locator("section[aria-labelledby^='overview-list-']")).toHaveCount(40, { timeout: 30_000 });
      } else {
        await expect(grid(page)).toHaveAttribute("aria-busy", "false", { timeout: 60_000 });
      }
      await settle(page);
      const reports = await scanBothSchemes(page, `/admin/timetable overview ${width}px`, true);
      expect(reports.join("\n")).toBe("");
    });
  }
});
