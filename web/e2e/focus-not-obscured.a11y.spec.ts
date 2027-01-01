import { expect, test, type Page } from "@playwright/test";
import { freezeClock, settle, signIn } from "./signed-in";
import type { Persona } from "./stub/sessions";

/**
 * WCAG 2.2, 2.4.11 Focus Not Obscured (Minimum): a control that takes keyboard focus is not hidden whole behind something of the page's
 * own that is pinned, the header, a wide table's first column or header row, a column of bricks. axe has no rule for it, so these pages
 * are walked with Tab from the top and with Shift+Tab from the bottom, and every control that takes focus is looked for at fifteen points:
 * seen at one of them is enough, as the criterion says. The pages are the ones where controls were hidden (W3, 2027-01-01).
 */
const DESKTOP = { width: 1280, height: 600 };
const PHONE = { width: 375, height: 667 };

const PAGES: ReadonlyArray<{ persona: Persona; path: string; size: { width: number; height: number } }> = [
  { persona: "admin", path: "/sv/admin/people", size: DESKTOP },
  { persona: "admin", path: "/sv/admin/timplan", size: DESKTOP },
  { persona: "admin", path: "/sv/admin/timplan", size: PHONE },
  { persona: "admin", path: "/sv/admin/staffing", size: DESKTOP },
  { persona: "admin", path: "/sv/admin/staffing", size: PHONE },
  { persona: "admin", path: "/sv/admin/placements", size: DESKTOP },
  { persona: "guardian", path: "/sv/guardian", size: PHONE },
];

/** Walks until focus comes back to a control already met; returns how many were met and the ones covered at every point. */
async function walk(page: Page, key: "Tab" | "Shift+Tab") {
  await page.evaluate(() => {
    (window as unknown as { met: Set<Element> }).met = new Set();
  });
  const hidden: string[] = [];
  let met = 0;
  // Bounded: a page has at most a few hundred stops, and the first ones show what is pinned.
  for (let press = 0; press < 160; press++) {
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

for (const { persona, path, size } of PAGES) {
  test(`focus is not hidden whole on ${path} at ${size.width} px`, async ({ page, context, baseURL }) => {
    await page.setViewportSize(size);
    await signIn(context, persona, baseURL!);
    await freezeClock(page);
    await page.goto(path);
    await settle(page);

    const down = await walk(page, "Tab");
    expect(down.met, "controls met going down").toBeGreaterThan(5);
    expect(down.hidden).toEqual([]);

    // From the end: a mark after everything takes focus, so that Shift+Tab goes up from there.
    await page.evaluate(() => {
      const end = document.createElement("span");
      end.tabIndex = -1;
      document.body.appendChild(end);
      end.focus();
      window.scrollTo(0, document.body.scrollHeight);
    });
    const up = await walk(page, "Shift+Tab");
    expect(up.met, "controls met going up").toBeGreaterThan(5);
    expect(up.hidden).toEqual([]);
  });
}
