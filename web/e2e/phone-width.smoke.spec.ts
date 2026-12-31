import { expect, test } from "@playwright/test";
import { PHONE } from "./axe";
import { sidewaysOf } from "./overlays";
import { freezeClock, settle, signIn } from "./signed-in";
import { YEAR } from "./stub/fixtures/world";

/*
 * Pages that scrolled sideways at a phone's width: the analysis page by its row of tabs, the timplan by the texts for a screen reader in its table, which stood outside the
 * table's own scrolling frame (A11y-2), and the teacher's uppdragsbeskrivning by its table of the post's periods (A11y-3). A wide table scrolls in its frame; the page does not.
 *
 * A pupil's and a guardian's start pages are asked at 320 px, the narrowest the app answers for, with Kommande's list loaded on them.
 */
const NARROW = { width: 320, height: 700 };

const PAGES = [
  { url: "/admin/analysis", persona: "admin", wide: "tablist" },
  { url: "/admin/timplan", persona: "admin", wide: "table" },
  { url: "/admin/kommande", persona: "admin", wide: "list" },
  { url: "/teacher/kommande", persona: "teacher", wide: "list" },
  { url: `/teacher/tjanst/uppdragsbeskrivning?year=${YEAR.id}`, persona: "teacher", wide: "table" },
  { url: "/student", persona: "student", wide: "list", within: "#family-coming", size: NARROW },
  { url: "/guardian", persona: "guardian", wide: "list", within: "#family-coming", size: NARROW },
] as const;

for (const entry of PAGES) {
  const { url, persona, wide } = entry;
  const size = "size" in entry ? entry.size : PHONE;
  test(`${url.split("?")[0]} does not scroll sideways on a phone`, async ({ page, context, baseURL }) => {
    await signIn(context, persona, baseURL!);
    await freezeClock(page);
    await page.setViewportSize(size);
    await page.goto(`/sv${url}`);
    await settle(page);
    await expect(page.locator("main h1")).toBeVisible();
    // The content, not the skeleton: the tables and the tabs are what were too wide.
    await expect(page.locator("within" in entry ? entry.within : "main").getByRole(wide).first()).toBeVisible();
    expect(await sidewaysOf(page)).toBe(0);
  });
}
