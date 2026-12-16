import { expect, test, type Page } from "@playwright/test";
import { APP_ROUTES } from "./app-routes";
import { DESKTOP, setScheme } from "./axe";
import { axeReport, checkOverlay, factsOf, markSeen, NOT_PRESSED, opened } from "./overlays";
import { freezeClock, settle, signIn } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";

/**
 * A11y-1: every dialog, menu and list of choices that a button of a signed-in page opens (and the shell's own), tried the way a person who uses the keyboard meets it.
 *
 * Each page is opened as the role its layout lets in, and every button in its main part is focused and pressed with Enter, as the keyboard presses it: what that opens is
 * a dialog, a confirmation, a menu or a list. Each of those must have a name, take the focus, close on Escape and hand the focus back, hold the Tab when it is modal, and pass
 * axe with it open. What opened is then opened again in the dark theme and in English (axe and the same checks), so that the names are checked in both languages. A button that is no
 * overlay's is left as it is. The surfaces that need a state to be reached (a selection on the board, a proposal in a dialog) are the next file's (`surfaces.a11y.spec.ts`).
 *
 * It is the automated half of the claim in the tillgänglighetsredogörelse and nothing more: not a manual assessment, and not a screen reader's.
 */

/** The most buttons of one page that are pressed: the board's lesson cards are many and are the next file's. */
const CAP = 30;

/** The most distinct overlays of a page that axe scans in one pass: a page with more is checked in full for names, focus and keys, and its first ones for axe. */
const MAX_AXE = 6;

/** The longest one pass over a page takes: a page whose every button leaves it (and is opened again) is not pressed for ever; what is left is said, not failed. */
const PASS_BUDGET_MS = 100_000;

/** The pages whose buttons are being pressed now. */
const PRESSING = new WeakSet<Page>();

const SCOPE_MAIN = "main";
const SCOPE_SHELL = 'header, nav, [role="banner"]';

interface Crawl {
  /** What is wrong, one line each. */
  problems: string[];
  /** What axe found with an overlay open. */
  reports: string[];
  /** The buttons that opened an overlay: their place among the page's buttons and what they are called. */
  hit: Array<{ index: number; name: string }>;
  pressed: number;
}

const triggersOf = (page: Page, scope: string) =>
  page.locator(
    `${scope} :is(button, [role="button"], summary):visible:not([disabled]):not([aria-disabled="true"]):not([type="submit"]):not([role="tab"]):not([role="menuitem"]):not([data-sonner-toast] *)`,
  );

/**
 * Presses the page's buttons one by one with the keyboard and tries what opens. `only` limits it to the places a first pass found an overlay at, `axe` to scan the page with
 * each distinct overlay open.
 */
async function crawl(page: Page, url: string, scope: string, label: string, options: { only?: number[]; axe: boolean }): Promise<Crawl> {
  const result: Crawl = { problems: [], reports: [], hit: [], pressed: 0 };
  const seen = new Set<string>();
  PRESSING.add(page);
  const until = Date.now() + PASS_BUDGET_MS;
  const triggers = triggersOf(page, scope);
  const total = Math.min(await triggers.count(), CAP);
  for (let index = 0; index < total; index += 1) {
    if (options.only && !options.only.includes(index)) continue;
    if (Date.now() > until) {
      console.log(`${label}: out of time at button #${index} of ${total}`);
      break;
    }
    const trigger = triggers.nth(index);
    if (!(await trigger.isVisible().catch(() => false))) continue;
    const name = ((await trigger.getAttribute("aria-label")) || (await trigger.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim().slice(0, 60) || "(no name)";
    if (NOT_PRESSED.test(name)) continue;
    const where = `${label} › "${name}" (#${index})`;
    const before = new URL(page.url()).pathname;
    await markSeen(page);
    try {
      await trigger.focus({ timeout: 1_500 });
    } catch {
      result.problems.push(`${where}: the button cannot be reached with the keyboard (it takes no focus)`);
      continue;
    }
    await trigger.evaluate((element) => element.setAttribute("data-overlay-trigger", "")).catch(() => undefined);
    await page.keyboard.press("Enter");
    result.pressed += 1;
    await page.waitForTimeout(300);
    if (new URL(page.url()).pathname !== before) {
      await page.goto(url);
      await settle(page);
      continue;
    }
    const overlay = await opened(page);
    if (!overlay) continue;
    result.hit.push({ index, name });
    const facts = await factsOf(overlay);
    const key = `${facts.role}|${facts.name}`;
    if (options.axe && !seen.has(key) && seen.size < MAX_AXE) {
      seen.add(key);
      result.reports.push(...(await axeReport(page, `${where}, the ${facts.role} open`)));
    }
    result.problems.push(...(await checkOverlay(page, overlay, where)));
    // What is left open or has moved the page is put right before the next press.
    if ((await overlay.count()) > 0 && (await overlay.isVisible().catch(() => false))) {
      await page.goto(url);
      await settle(page);
    }
  }
  PRESSING.delete(page);
  return result;
}

/** The paths of a file a button asks for. */
const FILES = /\/(csv|export|pdf|ics|xlsx|download)(\/|$)|\.(csv|ics|pdf|xlsx)$/i;

/**
 * A button that is no overlay's is a button that does something: it writes, or starts a download. The crawl presses every button, so a write is answered here with a refusal
 * the page handles as it handles the gateway's (the stub is never asked): nothing is changed, and the stub is not left with a request it has no answer for.
 */
async function refuseWrites(page: Page) {
  await page.route(`${STUB_ORIGIN}/**`, (route) => {
    // Only while the buttons are pressed: the page's own reads that are POSTs (a plan's preview) are answered as they are when it loads.
    if (!PRESSING.has(page)) return route.fallback();
    if (["GET", "HEAD", "OPTIONS"].includes(route.request().method())) {
      // A file a button asks for (a CSV, a calendar file, a PDF) is a read the stub has no fixture for, and the crawl does not read the file: it is answered with an empty one.
      return FILES.test(new URL(route.request().url()).pathname) ? route.fulfill({ status: 200, contentType: "text/plain", body: "" }) : route.fallback();
    }
    return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ statusCode: 409, message: "The crawl writes nothing.", code: "CRAWL_WRITES_NOTHING" }) });
  });
}

async function openPage(page: Page, url: string, locale: "sv" | "en") {
  await page.goto(`/${locale}${url}`);
  await settle(page);
}

async function tryPage(page: Page, url: string, scope: string, label: string) {
  await openPage(page, url, "sv");
  await setScheme(page, "light", true);
  const first = await crawl(page, `/sv${url}`, scope, `sv ${label}`, { axe: true });
  const problems = [...first.problems];
  const reports = [...first.reports];
  const only = first.hit.map((entry) => entry.index);
  if (only.length > 0) {
    // What opened is opened again in the dark theme and in English: the same checks, and axe.
    await openPage(page, url, "sv");
    await setScheme(page, "dark", true);
    const dark = await crawl(page, `/sv${url}`, scope, `sv dark ${label}`, { only, axe: true });
    reports.push(...dark.reports);
    problems.push(...dark.problems);
    await openPage(page, url, "en");
    await setScheme(page, "light", true);
    const english = await crawl(page, `/en${url}`, scope, `en ${label}`, { only, axe: true });
    reports.push(...english.reports);
    problems.push(...english.problems);
  }
  return { problems, reports, opened: first.hit.length, pressed: first.pressed };
}

for (const route of APP_ROUTES) {
  for (const persona of route.personas) {
    test(`overlays ${persona} ${route.page}`, async ({ page, context, baseURL }) => {
      test.setTimeout(300_000);
      await signIn(context, persona, baseURL!);
      await freezeClock(page);
      await refuseWrites(page);
      await page.setViewportSize(DESKTOP);
      const done = await tryPage(page, route.url, SCOPE_MAIN, route.page);
      console.log(`overlays ${persona} ${route.page}: ${done.opened} of ${done.pressed} presses opened one`);
      expect.soft(done.problems, "what the keyboard meets in the dialogs, menus and lists this page opens").toEqual([]);
      expect.soft(done.reports.join("\n"), "WCAG 2.1 AA violations with an overlay open").toBe("");
    });
  }
}

/** The shell's own: the menus of the header and the menu column, once for each role. */
for (const persona of ["admin", "teacher", "student", "guardian"] as const) {
  test(`overlays ${persona} shell`, async ({ page, context, baseURL }) => {
    test.setTimeout(300_000);
    await signIn(context, persona, baseURL!);
    await freezeClock(page);
    await refuseWrites(page);
    await page.setViewportSize(DESKTOP);
    const done = await tryPage(page, "/notifications", SCOPE_SHELL, "shell");
    console.log(`overlays ${persona} shell: ${done.opened} of ${done.pressed} presses opened one`);
    expect.soft(done.problems, "what the keyboard meets in the shell's menus").toEqual([]);
    expect.soft(done.reports.join("\n"), "WCAG 2.1 AA violations with a shell menu open").toBe("");
  });
}

