import { expect, test, type Page } from "@playwright/test";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";

/**
 * Sök in a browser, for what jsdom cannot say: the hits at 320 px and at twice the text size, the whole search from the keyboard, each kind of link and Back from it, and that the
 * search kept for Back is gone after a sign-out that reloads nothing. The stub answers one hit of each kind (e2e/stub/fixtures/gateway-reads.ts).
 */

const SEARCH = "/sv/admin/search";
const TYPED = "Nord 7A";

const field = (page: Page) => page.getByRole("searchbox", { name: "Namn, klass eller sal" });
const hits = (page: Page) => page.getByRole("region", { name: "Personer" });

/** The searches the page has asked the gateway for. */
function asked(page: Page): string[] {
  const searches: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().startsWith(`${STUB_ORIGIN}/api/v1/search`)) searches.push(request.postData() ?? "");
  });
  return searches;
}

async function open(page: Page, baseURL: string, width: number) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  await page.setViewportSize({ width, height: 800 });
  await page.goto(SEARCH);
  await settle(page);
}

async function search(page: Page) {
  await field(page).fill(TYPED);
  await field(page).press("Enter");
  await expect(hits(page)).toBeVisible();
}

/** What of the page's own content reaches past the window's right edge, by the text's own boxes: a clipping parent would hide a cut name. */
const beyond = (page: Page) =>
  page.getByRole("main").evaluate((main) => {
    const out: string[] = [];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) if (rect.width > 1 && (rect.right > window.innerWidth + 1 || rect.left < -1)) out.push(node.textContent!.trim());
    }
    for (const control of main.querySelectorAll("a, button, input")) {
      const rect = control.getBoundingClientRect();
      if (rect.width > 1 && rect.right > window.innerWidth + 1) out.push(control.getAttribute("aria-label") ?? control.textContent ?? control.tagName);
    }
    return out;
  });

for (const [width, textSize] of [
  [320, "100%"],
  [320, "200%"],
  [1280, "200%"],
] as const) {
  test(`the hits at ${width} px with ${textSize} text: nothing of them past the edge`, async ({ page, baseURL }) => {
    const misses = watchStubMisses(page);
    await open(page, baseURL!, width);
    await page.addStyleTag({ content: `html { font-size: ${textSize}; }` });
    await search(page);
    await expect(page.getByRole("link", { name: "Visa i Personer för Anna Lind" })).toBeVisible();
    expect(await beyond(page)).toEqual([]);
    await page.screenshot({ path: `test-results/search-${width}-${textSize.replace("%", "")}.png`, fullPage: true });
    expect(misses).toEqual([]);
  });
}

test("the whole search from the keyboard", async ({ page, baseURL }) => {
  const searches = asked(page);
  await open(page, baseURL!, 1280);
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(TYPED);
  await page.keyboard.press("Enter");
  await expect(hits(page)).toBeVisible();
  // From the field: the button, then the links in the order of the page.
  const order: string[] = [];
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press("Tab");
    // Past the last link the focus leaves the page's content, and the body has no name.
    order.push(await page.evaluate(() => (document.activeElement === document.body ? "" : document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? "")));
  }
  const links = order.filter((name) => name.includes(" för "));
  expect(links).toEqual([
    "Schema för 7A",
    "Schema för Sal 101",
    "Anmäl frånvaro för Ella Nord",
    "Schema för Ella Nord",
    "Vårdnadshavare för Ella Nord",
    "Visa i Personer för Ella Nord",
    "Visa i Personer för Sara Nord",
    "Schema för Anna Lind",
    "Visa i Personer för Anna Lind",
  ]);
  for (let step = 0; step < 12; step += 1) await page.keyboard.press("Shift+Tab");
  await expect(field(page)).toBeFocused();
  await page.getByRole("link", { name: "Schema för 7A" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/sv\/admin\/timetable\?/);
  expect(searches).toHaveLength(1);
});

test("each kind of link, and Back from it: the text and the hits are there, and nothing is asked again", async ({ page, baseURL }) => {
  const searches = asked(page);
  const misses = watchStubMisses(page);
  await open(page, baseURL!, 1280);
  await search(page);

  const follow = async (link: string, address: RegExp, there: () => Promise<void>) => {
    await page.getByRole("link", { name: link }).click();
    await page.waitForURL(address);
    await there();
    await page.goBack();
    await page.waitForURL(/\/sv\/admin\/search$/);
    await expect(field(page)).toHaveValue(TYPED);
    await expect(hits(page)).toBeVisible();
  };
  const inPeople = (name: string) => async () => expect(page.locator("#people-search")).toHaveValue(name);
  const onBoard = async () => expect(page.getByRole("heading", { level: 1 })).toHaveText("Grundschema");

  await follow("Schema för 7A", /\/admin\/timetable\?view=board&group=/, onBoard);
  await follow("Schema för Sal 101", /\/admin\/timetable\?view=board&per=room&room=/, onBoard);
  await follow("Schema för Anna Lind", /\/admin\/timetable\?view=board&per=teacher&teacher=/, onBoard);
  await follow("Anmäl frånvaro för Ella Nord", /\/admin\/people\/pupil\?id=[^&]+$/, async () => expect(page.getByRole("dialog", { name: "Anmäl frånvaro" })).toBeVisible());
  await follow("Vårdnadshavare för Ella Nord", /\/admin\/people\?guardians=/, async () => expect(page.getByRole("dialog", { name: "Vårdnadshavare för Ella Nord" })).toBeVisible());
  await follow("Visa i Personer för Sara Nord", /\/admin\/people\?person=/, inPeople("Sara Nord"));

  expect(searches).toHaveLength(1);
  expect(page.url()).not.toContain("Nord");
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain("Nord");
  expect(misses).toEqual([]);
});

test("the kept search is gone after a sign-out, without any reload to empty it", async ({ page, baseURL }) => {
  const searches = asked(page);
  await open(page, baseURL!, 1280);
  await search(page);
  // A mark on the window: it lasts as long as the page's own memory, so while it stands nothing has been loaded anew.
  await page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true));

  await page.locator("header").getByRole("button", { name: "Rut Rektorsson" }).click();
  await page.getByRole("menuitem", { name: "Logga ut" }).click();
  await page.waitForURL(/\/sv\/login/);

  await signIn(page.context(), "admin", baseURL!);
  await page.evaluate((to) => (window as unknown as { next: { router: { push: (href: string) => void } } }).next.router.push(to), SEARCH);
  await page.waitForURL(/\/sv\/admin\/search$/);
  await expect(field(page)).toHaveValue("");
  await expect(hits(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true);
  expect(searches).toHaveLength(1);
});
