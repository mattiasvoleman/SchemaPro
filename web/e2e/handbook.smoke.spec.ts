import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { WCAG_AA_TAGS } from "./axe";
import { sidewaysOf } from "./overlays";
import { signIn } from "./signed-in";
import { accessToken, authUser, PEOPLE } from "./stub/sessions";

/*
 * The handbooks in the app (/handbok/…), against the production build: the way in through the sign-in, the menu's link, and the page on a phone.
 */

test("a signed-out reader of a section signs in and comes to that section", async ({ page }) => {
  // The stub refuses every password (the login page's own error baseline), so this one sign-in is answered here.
  await page.route("**/auth/v1/token**", (route) =>
    route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: { access_token: accessToken(PEOPLE.admin), refresh_token: "stub-refresh", token_type: "bearer", expires_in: 3600, expires_at: 4_102_444_800, user: authUser(PEOPLE.admin) },
    }),
  );
  await page.goto("/sv/handbok/anvandare#s39");
  // The #section never reaches the server: the browser carries it through the redirect.
  await expect(page).toHaveURL(/\/sv\/login\?handbok=anvandare#s39$/);
  await page.getByLabel("E-post").fill(PEOPLE.admin.email);
  await page.getByLabel("Lösenord").fill("stub-password");
  await page.getByRole("button", { name: "Logga in", exact: true }).click();
  await expect(page).toHaveURL(/\/sv\/handbok\/anvandare#s39$/);
  await expect(page.locator("#s39")).toBeInViewport();
});

for (const [persona, home, manual] of [
  ["admin", "/sv/admin", "anvandare"],
  ["teacher", "/sv/teacher", "larare"],
  ["guardian", "/sv/guardian", "vardnadshavare"],
] as const) {
  test(`the menu of ${persona} opens its handbook in a tab of its own, and fetches nothing of it before`, async ({ page, context, baseURL }) => {
    await signIn(context, persona, baseURL!);
    const asked: string[] = [];
    context.on("request", (request) => asked.push(request.url()));
    await page.goto(home);
    const link = page.getByRole("link", { name: "Handbok", exact: true });
    await expect(link).toHaveAttribute("href", `/sv/handbok/${manual}`);
    await page.waitForLoadState("networkidle");
    expect(asked.filter((url) => url.includes("/handbok"))).toEqual([]);

    const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await expect(tab).toHaveURL(new RegExp(`/sv/handbok/${manual}$`));
    await expect(tab.getByRole("heading", { level: 1 })).toBeVisible();
  });
}

test("a pupil has no handbook link: there is no handbook for pupils", async ({ page, context, baseURL }) => {
  await signIn(context, "student", baseURL!);
  await page.goto("/sv/student");
  await expect(page.getByRole("link", { name: "Tillgänglighetsredogörelse" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Handbok", exact: true })).toHaveCount(0);
});

test("a row of the contents goes to its section", async ({ page, context, baseURL }) => {
  await signIn(context, "admin", baseURL!);
  await page.goto("/sv/handbok/anvandare");
  await page.getByRole("link", { name: "3.9 Ditt första schema" }).click();
  await expect(page).toHaveURL(/#s39$/);
  await expect(page.locator("#s39")).toBeInViewport();
});

test("there is no handbook under another name", async ({ page, context, baseURL }) => {
  await signIn(context, "admin", baseURL!);
  expect((await page.goto("/sv/handbok/nagot"))!.status()).toBe(404);
});

for (const manual of ["anvandare", "larare", "vardnadshavare"]) {
  test(`${manual} reads on a narrow phone, with text at twice the size, and axe finds nothing`, async ({ page, context, baseURL }) => {
    test.setTimeout(180_000);
    await signIn(context, "admin", baseURL!);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/sv/handbok/${manual}`);
    await expect(page.locator("html")).toHaveAttribute("lang", "sv");
    expect(await sidewaysOf(page)).toBe(0);
    expect((await new AxeBuilder({ page }).withTags(WCAG_AA_TAGS).analyze()).violations).toEqual([]);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    expect(await sidewaysOf(page)).toBe(0);
  });
}
