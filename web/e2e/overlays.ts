import type { Locator, Page, Request } from "@playwright/test";
import { format, scan, setScheme, type Violation } from "./axe";
import { settle } from "./signed-in";

/**
 * What every dialog, menu and list that opens on a press has to be (A11y-1): it has a name, the keyboard opens it and finds the focus inside it, Escape closes it
 * and gives the focus back, and a modal one holds the Tab. The same checks run for a surface the suite is told how to reach (`overlays.a11y.spec.ts`, SURFACES) and for
 * every button of a page that opens one (the crawl), so a new dialog is tried the day it lands, in the page it is opened from, whoever wrote it.
 *
 * Nothing here is a manual assessment or a screen reader's: it is what a browser can say about roles, names, focus and contrast.
 */

/**
 * What opens on a press and takes the focus: a dialog, a confirmation, a menu, a list of choices. A Radix menu is found by its own mark as well as by its role: a menu whose content is
 * given another role would otherwise be no overlay's, and nothing would open it (the board's three filters were such menus until they became dialogs).
 */
export const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-menu-content]';

/** How many px the page is wider than the window: what it scrolls sideways. */
export const sidewaysOf = (page: Page): Promise<number> => page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));

/**
 * What a phone needs of an open dialog: inside its width and its height (a taller one scrolls inside itself), and no more sideways scroll of the page than it had without it (`before`: a page whose
 * own table is wider than a phone scrolls already, which is the page's matter and not the dialog's). Measured where it comes to rest: a sheet slides and zooms in, and a spinner turns for ever.
 */
export async function fitsThePhone(page: Page, overlay: Locator, where: string, before = 0): Promise<string[]> {
  await overlay.evaluate((element) =>
    Promise.all(
      element
        .getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  const box = await overlay.boundingBox();
  const { width, height } = page.viewportSize()!;
  const problems: string[] = [];
  if (box && (box.x < -0.5 || box.x + box.width > width + 0.5)) problems.push(`${where}: it is ${Math.round(box.width)} px wide at x ${Math.round(box.x)}, outside the phone's ${width}`);
  if (box && (box.y < -0.5 || box.y + box.height > height + 0.5)) problems.push(`${where}: it is ${Math.round(box.height)} px tall at y ${Math.round(box.y)}, outside the phone's ${height}`);
  const sideways = await sidewaysOf(page);
  if (sideways > before) problems.push(`${where}: the page scrolls sideways by ${sideways} px under it (${before} px without)`);
  return problems;
}

/** A press that is no business of a crawl: it ends the session or leaves the page. */
export const NOT_PRESSED = /logga ut|sign out|log out/i;

/**
 * Presses Enter and waits for what the press opens to be there. A dialog whose code is fetched on its first press is not up after 300 ms on a busy machine: the crawl then went on, and the late
 * dialog was taken for the next button's ("Versioner" was judged with Lägg till lektion's dialog open, and told that the focus went back to the wrong button). So the scripts the press asks for
 * are waited for, and 300 ms after the last one (React holds a fallback that long before it draws what came). A press that fetches no script waits the 300 ms and no more.
 */
export async function pressAndAwait(page: Page, ms = 10_000) {
  const waiting = new Set<Request>();
  let asked = 0;
  const onAsk = (request: Request) => {
    if (request.resourceType() !== "script") return;
    asked += 1;
    waiting.add(request);
  };
  const onAnswer = (request: Request) => waiting.delete(request);
  page.on("request", onAsk).on("requestfinished", onAnswer).on("requestfailed", onAnswer);
  try {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    const until = Date.now() + ms;
    for (let waitedFor = 0; asked > waitedFor && Date.now() < until; ) {
      waitedFor = asked;
      while (waiting.size > 0 && Date.now() < until) await page.waitForTimeout(50);
      await page.waitForTimeout(300);
    }
  } finally {
    page.off("request", onAsk).off("requestfinished", onAnswer).off("requestfailed", onAnswer);
  }
}

/** Marks what is on the page already, so that what a press opens is told from it. */
export async function markSeen(page: Page) {
  await page.evaluate((selector) => {
    const visible = (element: Element) => {
      const box = element.getClientRects();
      return box.length > 0 && getComputedStyle(element).visibility !== "hidden";
    };
    for (const element of document.querySelectorAll("[data-overlay-seen]")) element.removeAttribute("data-overlay-seen");
    for (const element of document.querySelectorAll("[data-overlay-trigger]")) element.removeAttribute("data-overlay-trigger");
    for (const element of document.querySelectorAll("[data-overlay-under-test]")) element.removeAttribute("data-overlay-under-test");
    for (const element of document.querySelectorAll(selector)) if (visible(element)) element.setAttribute("data-overlay-seen", "");
  }, OVERLAY);
}

/** The outermost overlay a press opened (an overlay inside it is its content), marked for a locator; null when none. */
export async function opened(page: Page): Promise<Locator | null> {
  const found = await page.evaluate((selector) => {
    const visible = (element: Element) => {
      const box = element.getClientRects();
      return box.length > 0 && getComputedStyle(element).visibility !== "hidden";
    };
    const fresh = [...document.querySelectorAll(selector)].filter((element) => visible(element) && !element.hasAttribute("data-overlay-seen"));
    const outer = fresh.filter((element) => !fresh.some((other) => other !== element && other.contains(element)));
    outer.slice(0, 1).forEach((element) => element.setAttribute("data-overlay-under-test", ""));
    return outer.length;
  }, OVERLAY);
  return found > 0 ? page.locator("[data-overlay-under-test]").first() : null;
}

export interface OverlayFacts {
  role: string;
  name: string;
  /** The focus is somewhere inside it. */
  focusInside: boolean;
  /** The page behind cannot be reached: the app draws a mark over it for a modal dialog (components/ui/dialog.tsx). */
  modal: boolean;
  /** How many controls the keyboard reaches inside it. */
  tabbable: number;
}

/** What an assistive technology is told of an overlay, and where the focus is. */
export async function factsOf(overlay: Locator): Promise<OverlayFacts> {
  return overlay.evaluate((element) => {
    const labelled = element.getAttribute("aria-labelledby");
    // What a name made of other elements is: an element's own aria-label, or else its text (a menu is named by the button that opened it, and an icon button by its label).
    const byId = labelled
      ? labelled
          .split(/\s+/)
          .map((id) => {
            const named = document.getElementById(id);
            return named?.getAttribute("aria-label")?.trim() || named?.textContent?.trim() || "";
          })
          .join(" ")
          .trim()
      : "";
    const name = element.getAttribute("aria-label")?.trim() || byId;
    const tabbable = [...element.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')].filter(
      (control) => !control.hasAttribute("disabled") && control.getAttribute("tabindex") !== "-1" && control.getClientRects().length > 0,
    ).length;
    return {
      role: element.getAttribute("role") ?? "",
      name,
      focusInside: element.contains(document.activeElement),
      modal: document.querySelector("[data-modal-overlay]") !== null,
      tabbable,
    };
  });
}

/** Whether the overlay is still on the page. */
export const isOpen = async (overlay: Locator): Promise<boolean> => (await overlay.count()) > 0 && (await overlay.first().isVisible().catch(() => false));

/** Waits for an overlay to go, up to `ms`. */
export async function goneWithin(overlay: Locator, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!(await isOpen(overlay))) return true;
    await overlay.page().waitForTimeout(50);
  }
  return !(await isOpen(overlay));
}

/**
 * The checks of one open overlay, as lines that say what is wrong; empty when it is as it should be. The control that opened it carries the mark `data-overlay-trigger` (to see the focus go back to it).
 * Leaves the overlay closed when it can: Escape first, then a button that says Stäng or Avbryt.
 */
export async function checkOverlay(
  page: Page,
  overlay: Locator,
  where: string,
  options: { escapeCloses?: boolean } = {},
): Promise<string[]> {
  const problems: string[] = [];
  const facts = await factsOf(overlay);
  // A list of choices that a combobox opened is named by the combobox, which has the control's own name (the select-only pattern); a dialog, a confirmation and a menu name themselves.
  if (facts.name === "" && facts.role !== "listbox") problems.push(`${where}: the ${facts.role} has no name (aria-labelledby or aria-label)`);
  if (!facts.focusInside) problems.push(`${where}: the focus is not inside the ${facts.role} that opened`);
  if (facts.tabbable === 0 && facts.role !== "listbox") problems.push(`${where}: nothing in the ${facts.role} can be reached with the keyboard`);
  if (facts.modal && facts.role !== "listbox" && facts.tabbable > 0) {
    // A modal one holds the Tab: round it and a few more presses, and the focus is still in it.
    for (let press = 0; press < facts.tabbable + 2; press += 1) {
      await page.keyboard.press("Tab");
      if (!(await overlay.evaluate((element) => element.contains(document.activeElement)).catch(() => false))) {
        problems.push(`${where}: the Tab leaves the modal ${facts.role} after ${press + 1} presses`);
        break;
      }
    }
    await page.keyboard.press("Shift+Tab");
    if (!(await overlay.evaluate((element) => element.contains(document.activeElement)).catch(() => false))) {
      problems.push(`${where}: Shift+Tab leaves the modal ${facts.role}`);
    }
  }
  await page.keyboard.press("Escape");
  const closed = await goneWithin(overlay, 1_500);
  if (!closed) {
    if (options.escapeCloses !== false) problems.push(`${where}: Escape does not close the ${facts.role}`);
    const way = overlay.getByRole("button", { name: /^(stäng|avbryt|close|cancel)$/i }).first();
    if (await way.count()) await way.click({ timeout: 2_000 }).catch(() => undefined);
    await goneWithin(overlay, 1_000);
  } else {
    // The focus goes back to the control that opened it, which is the one that was pressed, found by its mark: a control the page has drawn again meanwhile (a list that was read again) is gone, and its
    // place is no one's. Radix hands the focus back a tick after the dialog is gone, and a slow machine takes longer: it is waited for, up to a second and a half, before it is called lost.
    const marked = page.locator("[data-overlay-trigger]").first();
    const elsewhere = async (): Promise<string | null> =>
      (await marked.count()) > 0
        ? await marked
            .evaluate((trigger) => {
              const active = document.activeElement;
              if (active && trigger.contains(active)) return null;
              return !active || active === document.body ? "the page's top" : `${active.tagName.toLowerCase()} "${(active.getAttribute("aria-label") || active.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40)}"`;
            })
            .catch(() => null)
        : null;
    let found = await elsewhere();
    for (let waited = 0; found !== null && waited < 1_500; waited += 100) {
      await page.waitForTimeout(100);
      found = await elsewhere();
    }
    if (found !== null) problems.push(`${where}: after Escape the focus is on ${found}, not on the control that opened the ${facts.role}`);
  }
  return problems;
}

/** The axe violations of the page as it stands, as a report line per scheme; the page is left in the scheme it was in. */
export async function axeReport(page: Page, label: string, keep: (violations: Violation[]) => Violation[] = (violations) => violations): Promise<string[]> {
  // Not the toasts: one that a press brings up fades in while axe reads the page, and a colour half way to its own is read as too weak (4.3 for the error toast, which is 4.9 at rest; `lib/toast-colors.test.ts` holds the
  // colours at rest). A toast is no overlay of the page, and its life is not the dialog's.
  // Colour contrast is read of the opened surface alone: the page behind a modal one is dimmed and out of use, which the rule does not ask about, and read there the header's initials came out at 4.0. The page
  // itself is scanned for contrast at rest (`a11y-app.spec.ts`). Every other rule is read of the whole page with the surface open.
  const exclude = ["[data-sonner-toaster]"];
  const rest = await scan(page, { exclude, disable: ["color-contrast"] });
  const contrast = await scan(page, { exclude, include: "[data-overlay-under-test]", only: ["color-contrast"] });
  const violations = keep([...rest.violations, ...contrast.violations]);
  return violations.length > 0 ? [`--- ${label}\n${format(violations)}`] : [];
}

export { setScheme, settle };
