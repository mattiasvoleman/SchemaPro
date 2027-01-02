import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./signed-in";

test.describe("auth gating and locale routing", () => {
  test("unauthenticated visitors are redirected to the Swedish login page", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/sv\/login$/);
  });

  test("protected admin routes redirect to login", async ({ page }) => {
    await page.goto("/sv/admin");
    await expect(page).toHaveURL(/\/sv\/login$/);
  });

  test("login page renders in Swedish by default", async ({ page }) => {
    await page.goto("/sv/login");
    await expect(page.getByRole("button", { name: "Logga in", exact: true })).toBeVisible();
    await expect(page.getByLabel(/e-post/i)).toBeVisible();
  });

  test("login page renders in English under /en", async ({ page }) => {
    await page.goto("/en/login");
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.getByLabel(/email/i)).toBeVisible();
  });

  test("forgot-password flow is reachable from the login page", async ({ page }) => {
    await page.goto("/sv/login");
    await page.getByRole("link", { name: /glömt lösenord/i }).click();
    await expect(page).toHaveURL(/\/sv\/forgot-password$/);
  });

  test("login form validates before submitting", async ({ page }) => {
    await page.goto("/en/login");
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    // Empty form must not navigate away (HTML5 required fields).
    await submit.click();
    await expect(page).toHaveURL(/\/en\/login$/);
  });
});

/**
 * The browser build swaps parts of the Supabase SDK for stubs that refuse to be used (next.config.mjs, utils/supabase/*-stub.ts). The unit tests and the bundle gate
 * never run the built client, so these two do: one sign-in that goes out and one sign-out, each through the auth client the browser got.
 */
test.describe("the browser's auth client", () => {
  /** What the page threw, and what a stub refused where the SDK only logged it (auth-js catches what a subscriber throws). */
  const failures = (page: Page) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.text().includes("not bundled in the browser build")) errors.push(message.text());
    });
    return errors;
  };

  test("sends the password form and says the answer", async ({ page }) => {
    const errors = failures(page);
    await page.goto("/en/login");
    await page.getByLabel(/email/i).fill("nobody@example.com");
    await page.getByLabel(/password/i).fill("wrong-password");
    const sent = page.waitForRequest((request) => request.url().includes("/auth/v1/token"));
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await sent;
    await expect(page.getByRole("alert").filter({ hasText: "Invalid email or password." })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("signs out from the user menu", async ({ page, context, baseURL }) => {
    const errors = failures(page);
    await signIn(context, "admin", baseURL!);
    await page.goto("/en/admin/timetable");
    await page.waitForLoadState("networkidle");
    const sent = page.waitForRequest((request) => request.url().includes("/auth/v1/logout"));
    await page.locator("header button.rounded-full").click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await sent;
    await expect(page).toHaveURL(/\/en\/login$/);
    expect(errors).toEqual([]);
  });
});
