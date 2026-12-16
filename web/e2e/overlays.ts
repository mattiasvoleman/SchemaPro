import type { Locator, Page } from "@playwright/test";
import { format, scan, setScheme, type Violation } from "./axe";
import { settle } from "./signed-in";

/**
 * What every dialog, menu and list that opens on a press has to be (A11y-1): it has a name, the keyboard opens it and finds the focus inside it, Escape closes it
 * and gives the focus back, and a modal one holds the Tab. The same checks run for a surface the suite is told how to reach (`overlays.a11y.spec.ts`, SURFACES) and for
 * every button of a page that opens one (the crawl), so a new dialog is tried the day it lands, in the page it is opened from, whoever wrote it.
 *
 * Nothing here is a manual assessment or a screen reader's: it is what a browser can say about roles, names, focus and contrast.
 */

/** What opens on a press and takes the focus: a dialog, a confirmation, a menu, a list of choices. */
export const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** A press that is no business of a crawl: it ends the session or leaves the page. */
export const NOT_PRESSED = /logga ut|sign out|log out/i;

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
    // The focus goes back to what opened it (or to something the page chose); never to the top of the page, where a keyboard user starts over. The control is the one that was pressed,
    // found by its mark: a control the page has drawn again meanwhile (a list that was read again) is gone, and its place is no one's.
    // Radix hands the focus back a tick after the dialog is gone, and a slow machine takes longer: it is waited for, up to a second and a half, before it is called lost.
    const marked = page.locator("[data-overlay-trigger]").first();
    const lost = async (): Promise<boolean | null> => ((await marked.count()) > 0 ? await marked.evaluate(() => document.activeElement === document.body || document.activeElement === null).catch(() => null) : null);
    let back = await lost();
    for (let waited = 0; back === true && waited < 1_500; waited += 100) {
      await page.waitForTimeout(100);
      back = await lost();
    }
    if (back === true) problems.push(`${where}: after Escape the focus is on the page's top, not on the control that opened the ${facts.role}`);
  }
  return problems;
}

/** The axe violations of the page as it stands, as a report line per scheme; the page is left in the scheme it was in. */
export async function axeReport(page: Page, label: string, keep: (violations: Violation[]) => Violation[] = (violations) => violations): Promise<string[]> {
  // Not the toasts: one that a press brings up fades in while axe reads the page, and a colour half way to its own is read as too weak (4.3 for the error toast, which is 4.9 at rest; `lib/toast-colors.test.ts` holds the
  // colours at rest). A toast is no overlay of the page, and its life is not the dialog's.
  const violations = keep((await scan(page, { exclude: ["[data-sonner-toaster]"] })).violations);
  return violations.length > 0 ? [`--- ${label}\n${format(violations)}`] : [];
}

export { setScheme, settle };
