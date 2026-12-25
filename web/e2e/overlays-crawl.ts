import { expect, test, type Locator, type Page } from "@playwright/test";
import { APP_ROUTES } from "./app-routes";
import { DESKTOP, PHONE, setScheme } from "./axe";
import { axeReport, checkOverlay, factsOf, fitsThePhone, goneWithin, markSeen, NOT_PRESSED, opened, OVERLAY, pressAndAwait, sidewaysOf } from "./overlays";
import { freezeClock, settle, signIn } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";

/**
 * A11y-1: every dialog, menu and list of choices that a button of a signed-in page opens (and the shell's own), tried the way a person who uses the keyboard meets it.
 *
 * Each page is opened as the role its layout lets in, and every button in its main part is focused and pressed with Enter, as the keyboard presses it: what that opens is
 * a dialog, a confirmation, a menu or a list. Each of those must have a name, take the focus, close on Escape and hand the focus back, hold the Tab when it is modal, and pass
 * axe with it open. What opened is then opened again in the dark theme and in English (axe and the same checks), so that the names are checked in both languages. Then every button is pressed
 * once more at a phone's width, where a page draws other controls, and what opens has also to fit the phone (A11y-2). A button that is no overlay's is left as it is.
 *
 * A press can bring new buttons into the page (a day is changed, a row is opened, a card unfolds): those are pressed too, one step down and one of each name (A11y-3). The page is loaded anew, the
 * button that brought one is pressed again and then the one. What a press brings after that is not pressed, and neither are the buttons inside what has opened.
 * The surfaces that need a state to be reached (a selection on the board, a proposal in a dialog) are `surfaces.a11y.spec.ts`'s.
 *
 * It is the automated half of the claim in the tillgänglighetsredogörelse and nothing more: not a manual assessment, and not a screen reader's.
 */

/** The most overlays of a page that axe scans in one pass, told apart by role and name (a list of choices by what opened it): the rest are checked for names, focus and keys, and not by axe. */
const MAX_AXE = 25;

/**
 * The most of what opened that is opened again in the dark theme and in English: a row's button repeats what the rows above it open, so the first ones stand for them. Every button is pressed
 * in the first pass and in the phone's.
 */
const REOPEN = 30;

/** The same for what was opened by a button that a press had brought: each of these costs a load of the page and two presses. */
const REOPEN_BELOW = 10;

/** The longest one pass over a page takes: a pass that runs out leaves buttons unpressed, and the test says which and fails. */
const PASS_BUDGET_MS = 300_000;

/** The longest a page's test takes: four passes and the margin between the last one's budget and the end. */
const TEST_TIMEOUT_MS = 4 * PASS_BUDGET_MS + 120_000;

/**
 * A page where a press is known to bring buttons that open something (the day's lessons, once a day with lessons is chosen). The step down has to get there: were it to stop working, every page would
 * pass with nothing tried there, and only the summary line would say so.
 */
const BRINGS_OVERLAYS = "/admin/lessons";

/** The pages whose buttons are being pressed now. */
const PRESSING = new WeakSet<Page>();

const SCOPE_MAIN = "main";
const SCOPE_SHELL = 'header, nav, [role="banner"]';

/** A button that came into the part of the page after another was pressed: which button brought it, and its place among those it brought, which says which it is in the other language too. */
interface Below {
  parent: number;
  nth: number;
}

interface Crawl {
  /** What is wrong, one line each. */
  problems: string[];
  /** What axe found with an overlay open. */
  reports: string[];
  /** The buttons that opened an overlay: their place among the page's buttons and what they are called. */
  hit: Array<{ index: number; name: string }>;
  /** The same for the buttons a press had brought, and how many of those there were. */
  below: Below[];
  brought: number;
  pressed: number;
  /** The overlays told apart by role and name that were met, and how many of them axe scanned. */
  distinct: number;
  scanned: number;
}

const BUTTONS =
  ':is(button, [role="button"], summary):visible:not([disabled]):not([aria-disabled="true"]):not([type="submit"]):not([role="tab"]):not([role="menuitem"]):not([data-sonner-toast] *)';

/**
 * The buttons of a scope. A scope may be a list ("header, nav"): each alternative gets the button selector. Written as `${scope} ${BUTTONS}` a comma would end the scope and leave the
 * alternatives themselves (the header, the nav) as the "buttons", which is what the shell's test pressed: Enter on an element that takes no focus, nothing opened, and it passed.
 */
const triggersOf = (page: Page, scope: string) =>
  page.locator(
    scope
      .split(",")
      .map((part) => `${part.trim()} ${BUTTONS}`)
      .join(", "),
  );

/**
 * Numbers the buttons that are pressed by their place on the page as it has just loaded: a later pass (dark, English) presses the buttons that opened something by this number, and counted
 * again from the page as an earlier press left it, the same number was another button (a press that expands, filters or sorts moves every button after it). Answers how many are numbered.
 */
async function tag(page: Page, scope: string): Promise<number> {
  return triggersOf(page, scope).evaluateAll((elements) => {
    for (const old of document.querySelectorAll("[data-crawl-index]")) old.removeAttribute("data-crawl-index");
    elements.forEach((element, index) => element.setAttribute("data-crawl-index", String(index)));
    return elements.length;
  });
}

/** What the buttons of a scope are called, null for one inside an overlay: what has opened is no part of the page, whether it is drawn inside the scope or not. */
const namesOutside = (page: Page, scope: string): Promise<Array<string | null>> =>
  triggersOf(page, scope).evaluateAll(
    (elements, overlays) =>
      elements.map((element) =>
        element.closest(overlays) ? null : (element.getAttribute("aria-label") || (element as HTMLElement).innerText || "").replace(/\s+/g, " ").trim().slice(0, 60) || "(no name)",
      ),
    OVERLAY,
  );

/** The buttons that are there now and were not when the page had loaded, as their places among all of them. */
const broughtIn = (names: Array<string | null>, loaded: ReadonlySet<string | null>): number[] =>
  names.flatMap((name, place) => (name === null || loaded.has(name) || NOT_PRESSED.test(name) ? [] : [place]));

/**
 * Presses the page's buttons one by one with the keyboard and tries what opens, and then, one step down, the buttons those presses brought. `only` and `below` limit it to the places a first pass
 * found an overlay at, `axe` to scan the page with each distinct overlay open.
 */
async function crawl(page: Page, url: string, scope: string, label: string, options: { only?: number[]; below?: Below[]; axe: boolean; phone?: boolean }): Promise<Crawl> {
  const result: Crawl = { problems: [], reports: [], hit: [], below: [], brought: 0, pressed: 0, distinct: 0, scanned: 0 };
  const seen = new Set<string>();
  const met = new Set<string>();
  PRESSING.add(page);
  const until = Date.now() + PASS_BUDGET_MS;
  const total = await tag(page, scope);
  const loaded = new Set(await namesOutside(page, scope));
  const reload = async () => {
    await page.goto(url);
    await settle(page);
    await tag(page, scope);
  };

  /** One press with the keyboard and the trial of what it opens: true when something did. `then` is run on the page as the press left it, before what opened is shut. */
  const press = async (trigger: Locator, name: string, where: string, then?: () => Promise<void>): Promise<boolean> => {
    const before = new URL(page.url()).pathname;
    await markSeen(page);
    const sideways = options.phone ? await sidewaysOf(page) : 0;
    try {
      await trigger.focus({ timeout: 1_500 });
    } catch {
      result.problems.push(`${where}: the button cannot be reached with the keyboard (it takes no focus)`);
      return false;
    }
    await trigger.evaluate((element) => element.setAttribute("data-overlay-trigger", "")).catch(() => undefined);
    await pressAndAwait(page);
    result.pressed += 1;
    if (new URL(page.url()).pathname !== before) {
      await reload();
      return false;
    }
    await then?.();
    const overlay = await opened(page);
    if (!overlay) return false;
    const facts = await factsOf(overlay);
    // A list of choices has no name of its own: it is told apart by the control that opened it.
    const key = `${facts.role}|${facts.name || (facts.role === "listbox" ? name : "")}`;
    met.add(key);
    if (options.axe && !seen.has(key) && seen.size < MAX_AXE) {
      seen.add(key);
      result.reports.push(...(await axeReport(page, `${where}, the ${facts.role} open`)));
    }
    if (options.phone) result.problems.push(...(await fitsThePhone(page, overlay, where, sideways)));
    result.problems.push(...(await checkOverlay(page, overlay, where)));
    // What is left open or has moved the page is put right before the next press.
    if ((await overlay.count()) > 0 && (await overlay.isVisible().catch(() => false))) await reload();
    return true;
  };

  /** What each name a press has brought is reached by: the first press that brought it. */
  const brought = new Map<string, number>();
  for (let index = 0; index < total; index += 1) {
    if (options.only && !options.only.includes(index)) continue;
    if (Date.now() > until) {
      result.problems.push(`${label}: out of time at button #${index} of ${total}: the rest were not pressed`);
      break;
    }
    const trigger = page.locator(`[data-crawl-index="${index}"]`).first();
    // A list the page draws again (after a refused write, a read) loses its numbers with its elements: the page is loaded anew and numbered again, or the buttons after the first are never pressed.
    if ((await trigger.count()) === 0) await reload();
    if (!(await trigger.isVisible().catch(() => false))) continue;
    const name = ((await trigger.getAttribute("aria-label")) || (await trigger.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim().slice(0, 60) || "(no name)";
    if (NOT_PRESSED.test(name)) continue;
    // What a press brings is what is there after it and was not before: what an earlier press brought is still on the page and is that one's.
    const earlier = options.only ? null : new Set(await namesOutside(page, scope));
    const collect = async () => {
      const names = await namesOutside(page, scope);
      for (const place of broughtIn(names, loaded)) if (!earlier!.has(names[place]!) && !brought.has(names[place]!)) brought.set(names[place]!, index);
    };
    if (await press(trigger, name, `${label} › "${name}" (#${index})`, options.only ? undefined : collect)) result.hit.push({ index, name });
  }
  result.brought = brought.size;

  // One step down. The first pass looks for each by its name; a pass that is given what to try (`below`), which may be in another language, by its place among what its button brings.
  const down: Array<{ parent: number; nth?: number; wanted?: string }> = options.below ?? [...brought].map(([wanted, parent]) => ({ parent, wanted }));
  for (const one of down) {
    if (Date.now() > until) {
      result.problems.push(`${label}: out of time among the buttons a press brings: the rest were not pressed`);
      break;
    }
    await reload();
    const where = `${label} › #${one.parent} › ${one.wanted ? `"${one.wanted}"` : `the button it brings at #${one.nth}`}`;
    let names: Array<string | null> = [];
    let among: number[] = [];
    let place: number | undefined;
    const look = async () => {
      names = await namesOutside(page, scope);
      among = broughtIn(names, loaded);
      place = one.wanted === undefined ? among[one.nth!] : among.find((at) => names[at] === one.wanted);
    };
    await look();
    // A page that remembers what was unfolded (a choice it keeps) has the button there as it loads: pressing its opener again would fold it away.
    if (place === undefined) {
      const opener = page.locator(`[data-crawl-index="${one.parent}"]`).first();
      await markSeen(page);
      try {
        await opener.focus({ timeout: 1_500 });
      } catch {
        result.problems.push(`${where}: the button that brought it could not be pressed again`);
        continue;
      }
      await pressAndAwait(page);
      // A press that brought buttons and opened something too: it is shut, so that what it brought can be reached.
      const above = await opened(page);
      if (above) {
        await page.keyboard.press("Escape");
        await goneWithin(above, 1_500);
      }
      // What is read after a press is waited for: a list that a slow machine has not drawn yet is not one that is gone.
      for (let waited = 0; place === undefined && waited <= 3_000; waited += 250) {
        if (waited > 0) await page.waitForTimeout(250);
        await look();
      }
    }
    if (place === undefined) {
      result.problems.push(`${where}: it was not brought again`);
      continue;
    }
    const name = names[place]!;
    if (await press(triggersOf(page, scope).nth(place), name, `${label} › #${one.parent} › "${name}"`)) result.below.push({ parent: one.parent, nth: among.indexOf(place) });
  }
  PRESSING.delete(page);
  result.distinct = met.size;
  result.scanned = seen.size;
  return result;
}

/** The POSTs that read: a preview, and a check of the week. */
const READ_POSTS = /\/(preview|week-check)$/;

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
    // A POST that is a read (what a dialog asks before it writes: a preview, a week's check, a `dryRun`) is answered by the stub, which has an answer for each (gateway-family.ts, gateway-misc.ts,
    // gateway-school-breaks.ts); refused, the dialog is tried in its error state and not as it is when it is open.
    if (route.request().method() === "POST" && (READ_POSTS.test(new URL(route.request().url()).pathname) || /"dryRun"\s*:\s*true/.test(route.request().postData() ?? ""))) return route.fallback();
    return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ statusCode: 409, message: "The crawl writes nothing.", code: "CRAWL_WRITES_NOTHING" }) });
  });
}

async function openPage(page: Page, url: string, locale: "sv" | "en") {
  await page.goto(`/${locale}${url}`);
  await settle(page);
  // A page that did not render has no buttons, and a crawl of none passes: a server error (a broken build cache once) left every page's test green with nothing pressed.
  await expect(page.locator("main h1, main h2").first(), `${locale} ${url} rendered`).toBeVisible();
}

async function tryPage(page: Page, url: string, scope: string, label: string) {
  await openPage(page, url, "sv");
  await setScheme(page, "light", true);
  const first = await crawl(page, `/sv${url}`, scope, `sv ${label}`, { axe: true });
  const problems = [...first.problems];
  const reports = [...first.reports];
  const only = first.hit.slice(0, REOPEN).map((entry) => entry.index);
  const below = first.below.slice(0, REOPEN_BELOW);
  if (only.length > 0 || below.length > 0) {
    // What opened is opened again in the dark theme and in English: the same checks, and axe.
    await openPage(page, url, "sv");
    await setScheme(page, "dark", true);
    const dark = await crawl(page, `/sv${url}`, scope, `sv dark ${label}`, { only, below, axe: true });
    reports.push(...dark.reports);
    problems.push(...dark.problems);
    await openPage(page, url, "en");
    await setScheme(page, "light", true);
    const english = await crawl(page, `/en${url}`, scope, `en ${label}`, { only, below, axe: true });
    reports.push(...english.reports);
    problems.push(...english.problems);
  }
  // Every button again at a phone's width, where a page draws other controls (a menu, a card for a row) and a dialog has to fit.
  await page.setViewportSize(PHONE);
  await openPage(page, url, "sv");
  await setScheme(page, "light", true);
  const phone = await crawl(page, `/sv${url}`, scope, `sv phone ${label}`, { axe: true, phone: true });
  reports.push(...phone.reports);
  problems.push(...phone.problems);
  await page.setViewportSize(DESKTOP);
  return {
    problems,
    reports,
    below: first.below.length,
    summary: `${first.hit.length + first.below.length} of ${first.pressed} presses opened one (${first.below.length} of the ${first.brought} buttons a press brought); axe scanned ${first.scanned} of ${first.distinct} distinct; phone ${phone.hit.length + phone.below.length} of ${phone.pressed} (${phone.below.length} of ${phone.brought})`,
  };
}

/**
 * A test for every page of the app and every role let in, in three parts that take every third one. Each part is a file of its own, one near each third of the project's list of tests: Playwright's shards are
 * runs of that list in file order, and the crawl in one file took one shard almost whole (A11y-3).
 */
export function crawlPages(part: 0 | 1 | 2) {
  let at = 0;
  for (const route of APP_ROUTES) {
    for (const persona of route.personas) {
      if (at++ % 3 !== part) continue;
      test(`overlays ${persona} ${route.page}`, async ({ page, context, baseURL }) => {
        test.setTimeout(TEST_TIMEOUT_MS);
        await signIn(context, persona, baseURL!);
        await freezeClock(page);
        await refuseWrites(page);
        await page.setViewportSize(DESKTOP);
        const done = await tryPage(page, route.url, SCOPE_MAIN, route.page);
        console.log(`overlays ${persona} ${route.page}: ${done.summary}`);
        if (route.page === BRINGS_OVERLAYS) expect(done.below, "what a press brings is pressed, and opens").toBeGreaterThan(0);
        expect.soft(done.problems, "what the keyboard meets in the dialogs, menus and lists this page opens").toEqual([]);
        expect.soft(done.reports.join("\n"), "WCAG 2.1 AA violations with an overlay open").toBe("");
      });
    }
  }
}

/** The shell's own: the menus of the header and the menu column, once for each role. */
export function crawlShell() {
  for (const persona of ["admin", "teacher", "student", "guardian"] as const) {
    test(`overlays ${persona} shell`, async ({ page, context, baseURL }) => {
      test.setTimeout(TEST_TIMEOUT_MS);
      await signIn(context, persona, baseURL!);
      await freezeClock(page);
      await refuseWrites(page);
      await page.setViewportSize(DESKTOP);
      const done = await tryPage(page, "/notifications", SCOPE_SHELL, "shell");
      console.log(`overlays ${persona} shell: ${done.summary}`);
      expect.soft(done.problems, "what the keyboard meets in the shell's menus").toEqual([]);
      expect.soft(done.reports.join("\n"), "WCAG 2.1 AA violations with a shell menu open").toBe("");
    });
  }
}
