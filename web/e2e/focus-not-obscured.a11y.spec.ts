import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { freezeClock, settle, signIn } from "./signed-in";
import type { Persona } from "./stub/sessions";

/**
 * WCAG 2.2, 2.4.11 Focus Not Obscured (Minimum): a control that takes keyboard focus is not hidden whole behind something of the page's
 * own that is pinned, the header, a wide table's first column or header row, a column of bricks. axe has no rule for it, so these pages
 * are walked with Tab from the top and with Shift+Tab from the bottom, and every control that takes focus is looked for at fifteen points:
 * seen at one of them is enough, as the criterion says. The pages are the ones where controls were hidden (W3, 2027-01-01).
 * Each page names one control of its own content: a page whose content never came has the header's and the menu's stops to walk, and
 * nothing hidden among them.
 */
const DESKTOP = { width: 1280, height: 600 };
const PHONE = { width: 375, height: 667 };

type Named = (main: Locator) => Locator;

const addPerson: Named = (main) => main.getByRole("button", { name: "Lägg till person" });
const timplanCell: Named = (main) => main.getByRole("textbox", { name: /minuter per vecka$/ }).first();
const teacherRow: Named = (main) => main.getByRole("button", { name: /^Visa [A-ZÅÄÖ]/ }).first();
const placementFilter: Named = (main) => main.getByRole("group", { name: "Filter", exact: true }).getByRole("button").first();
const childChoice: Named = (main) => main.getByRole("combobox", { name: "Barn" }).first();

const PAGES: ReadonlyArray<{ persona: Persona; path: string; size: { width: number; height: number }; content: Named }> = [
  { persona: "admin", path: "/sv/admin/people", size: DESKTOP, content: addPerson },
  { persona: "admin", path: "/sv/admin/timplan", size: DESKTOP, content: timplanCell },
  { persona: "admin", path: "/sv/admin/timplan", size: PHONE, content: timplanCell },
  { persona: "admin", path: "/sv/admin/staffing", size: DESKTOP, content: teacherRow },
  { persona: "admin", path: "/sv/admin/staffing", size: PHONE, content: teacherRow },
  { persona: "admin", path: "/sv/admin/placements", size: DESKTOP, content: placementFilter },
  { persona: "guardian", path: "/sv/guardian", size: PHONE, content: childChoice },
];

async function open(page: Page, context: BrowserContext, baseURL: string, persona: Persona, path: string, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await signIn(context, persona, baseURL);
  await freezeClock(page);
  await page.goto(path);
  await settle(page);
}

/** Whether the walk just made gave this control focus. */
const metBy = (control: Locator) => control.evaluate((el) => (window as unknown as { met: Set<Element> }).met.has(el));

/** A mark before or after everything takes focus, so that the next Tab or Shift+Tab goes on from that end of the page. */
async function from(page: Page, end: "start" | "end") {
  await page.evaluate((at) => {
    const mark = document.createElement("span");
    mark.tabIndex = -1;
    if (at === "start") document.body.prepend(mark);
    else document.body.appendChild(mark);
    mark.focus();
    window.scrollTo(0, at === "start" ? 0 : document.body.scrollHeight);
  }, end);
}

/** Walks until focus comes back to a control already met, or after `most` presses; returns how many were met and the ones covered at every point. */
async function walk(page: Page, key: "Tab" | "Shift+Tab", most = 160) {
  await page.evaluate(() => {
    (window as unknown as { met: Set<Element> }).met = new Set();
  });
  const hidden: string[] = [];
  let met = 0;
  // Bounded: a page has at most a few hundred stops, and the first ones show what is pinned.
  for (let press = 0; press < most; press++) {
    await page.keyboard.press(key);
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return "none";
      const seen = (window as unknown as { met: Set<Element> }).met;
      if (seen.has(el)) return "again";
      seen.add(el);
      const box = el.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) return "ok";
      let cover = "outside the window";
      for (const fx of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        for (const fy of [0.1, 0.5, 0.9]) {
          const hit = document.elementFromPoint(box.left + box.width * fx, box.top + box.height * fy);
          if (!hit) continue;
          if (el.contains(hit) || hit.contains(el) || (hit.closest("label") as HTMLLabelElement | null)?.control === el) return "ok";
          cover = `${hit.tagName.toLowerCase()}.${String(hit.getAttribute("class")).split(" ").slice(0, 4).join(".")}`;
        }
      }
      return `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}" under ${cover}`;
    });
    if (at === "again") break;
    if (at === "none") continue;
    met += 1;
    if (at !== "ok") hidden.push(at);
  }
  return { met, hidden };
}

for (const { persona, path, size, content } of PAGES) {
  test(`focus is not hidden whole on ${path} at ${size.width} px`, async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!, persona, path, size);
    const control = content(page.getByRole("main"));
    await expect(control).toBeVisible();

    const down = await walk(page, "Tab");
    expect(await metBy(control), "a control of the page's content met going down").toBe(true);
    expect(down.hidden).toEqual([]);

    await from(page, "end");
    const up = await walk(page, "Shift+Tab");
    expect(up.met, "controls met going up").toBeGreaterThan(5);
    expect(up.hidden).toEqual([]);
  });
}

// A ticked row pins a bar of its own at the bottom of the window (components/bulk), which the other cases never show.
test("focus is not hidden whole under the bar a ticked row pins on /sv/admin/people", async ({ page, context, baseURL }) => {
  await open(page, context, baseURL!, "admin", "/sv/admin/people", DESKTOP);
  await page.getByRole("checkbox", { name: "Markera Klara Dal" }).check();
  await expect(page.locator("[data-pinned-footer]")).toBeVisible();

  // The bar comes after every row, so this walk has to go through the whole page: the list alone has about a hundred stops.
  const whole = 400;
  await from(page, "start");
  const down = await walk(page, "Tab", whole);
  expect(await metBy(page.locator("[data-pinned-footer]").getByRole("button", { name: "Avmarkera" })), `the bar's own button met among ${down.met} controls`).toBe(true);
  expect(down.hidden).toEqual([]);

  await from(page, "end");
  const up = await walk(page, "Shift+Tab", whole);
  expect(up.met, "controls met going up").toBeGreaterThan(5);
  expect(up.hidden).toEqual([]);
});

// The offsets that keep a control clear of what is pinned must not move the page for those already in the header (globals.css).
test("a menu of the header, opened and closed, leaves a page that is scrolled down where it was", async ({ page, context, baseURL }) => {
  await open(page, context, baseURL!, "admin", "/sv/admin/people", { width: DESKTOP.width, height: 400 });
  await page.evaluate(() => window.scrollTo(0, 300));
  const before = await page.evaluate(() => window.scrollY);
  expect(before, "a page long enough to be scrolled").toBeGreaterThan(100);

  // The user menu is the header's last.
  const trigger = page.locator('header.top-row button[aria-haspopup="menu"]').last();
  await trigger.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
});
