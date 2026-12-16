import { expect, test, type Page } from "@playwright/test";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";

/**
 * Grundschemat, E7b "Fråga motorn": the button in the fill dialog, the engine's answer drawn on the board as the fill's proposal is, what the page says of the lessons that stand and were kept
 * as locks in the question, and a question the gateway refuses before the engine is asked, said in words.
 *
 * What the dialog says of each answer in each language is fill-dialog.ask.test.tsx's, in jsdom. What is asked here is what only a browser can say: that the request goes out as the gateway takes it,
 * that the answer is a proposal on the board that Ta in sends on, and that a refusal's values reach its sentence.
 *
 * The answers are the stub gateway's (e2e/stub/fixtures/gateway-board-fill.ts): the shape the real ones have. What the engine lays and the gateway counts is held to the real ones by
 * scripts/test/probe-fraga-motorn.ts, probe-fraga-motorn-varldar.ts and probe-fraga-motorn-lunch.ts.
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";

async function open(page: Page, baseURL: string) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  const asked: Array<Record<string, unknown>> = [];
  const askIds: Array<string | null> = [];
  const taken: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    // The question carries its id in the query (`?askId=`), so the path is what names the route.
    const url = new URL(request.url());
    if (url.pathname === "/api/v1/board-fill/ask-engine") {
      askIds.push(url.searchParams.get("askId"));
      asked.push(request.postDataJSON() as Record<string, unknown>);
    }
    if (url.pathname === "/api/v1/board-fill/apply") taken.push(request.postDataJSON() as Record<string, unknown>);
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(PAGE);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  return { misses, asked, askIds, taken };
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Lägg det som går" });

test("Fråga motorn: asks about the scope, draws what the engine laid as a proposal, says how many lessons were kept as locks, and Ta in sends the engine's basis", async ({ page, baseURL }) => {
  const { misses, asked, askIds, taken } = await open(page, baseURL!);
  await page.getByRole("button", { name: "Lägg det som går", exact: true }).click();
  await dialog(page).getByRole("radio", { name: "Hela skolan (2 kvar)" }).check();
  await dialog(page).getByRole("button", { name: "Fråga motorn", exact: true }).click();

  await expect(dialog(page).getByText(/Motorn lade 1 lektion/)).toBeVisible();
  await expect(dialog(page).getByText("2 lektioner som står hölls fast som lås i frågan, eftersom deras poster inte kan hålla dem på annat sätt. De flyttas inte.")).toBeVisible();
  await expect(page.locator("[data-fill-box]")).toHaveCount(1);
  await expect(page.locator("[data-fill-box]")).toContainText("Engelska 7B 09:00");
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ scope: "SCHOOL" });
  // The id Avbryt names the question by is in the query, and not in the body, which an older gateway would refuse (g747).
  expect(asked[0]).not.toHaveProperty("askId");
  expect(askIds[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  await dialog(page).getByRole("button", { name: "Ta in i schemat" }).click();
  await expect.poll(() => taken.length).toBe(1);
  expect(taken[0]).toMatchObject({ basis: "0123456789abcdef0123456789abcdef", items: [{ dayOfWeek: 2, startTime: "09:00" }] });
  await expect(dialog(page)).toHaveCount(0);
  expect(misses, MISSES).toEqual([]);
});

test("Fråga motorn: a question the gateway refuses because the kept lessons would take a class's only lunch break is said with the class, the day and the lessons, and nothing is drawn", async ({ page, baseURL }) => {
  const { misses, asked } = await open(page, baseURL!);
  await page.getByRole("button", { name: "Lägg det som går", exact: true }).click();
  await dialog(page).getByRole("combobox").selectOption({ label: "8A (1 kvar)" });
  await dialog(page).getByRole("button", { name: "Fråga motorn", exact: true }).click();

  await expect(dialog(page).getByRole("alert")).toContainText("Hålls de 2 lektionerna som står fast som lås i frågan får klass 8A ingen lunchrast (Måndag: Matematik 8A 12:00–12:30; Svenska 8A 12:30–13:00). Generera med Årets grundschema som det är i stället, eller flytta en av dem.");
  await expect(page.locator("[data-fill-box]")).toHaveCount(0);
  expect(asked[0]).toMatchObject({ scope: "CLASS" });
  expect(misses, MISSES).toEqual([]);
});

test("Fråga motorn: Avbryt can be pressed with the mouse and reached with the keyboard while the question is on its way, and gives the button back (g769 H1, L9)", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!);
  // The question is held: the engine does not answer, as it does not for the 20 to 45 seconds a real question takes.
  await page.route((url) => url.pathname === "/api/v1/board-fill/ask-engine", () => undefined);
  await page.getByRole("button", { name: "Lägg det som går", exact: true }).click();
  await dialog(page).getByRole("radio", { name: "Hela skolan (2 kvar)" }).check();
  await dialog(page).getByRole("button", { name: "Fråga motorn", exact: true }).click();
  // A button in a disabled fieldset is disabled, whatever a test that fires its click event says: Avbryt stands outside it, is enabled and has the focus, and a real click reaches it.
  const stop = dialog(page).getByRole("button", { name: "Avbryt" });
  await expect(stop).toBeVisible();
  await expect(stop).toBeEnabled();
  expect(await stop.evaluate((element) => element.closest("fieldset[disabled]") === null && !element.matches(":disabled"))).toBe(true);
  await expect(stop).toBeFocused();
  await stop.click();
  await expect(dialog(page).getByRole("button", { name: "Fråga motorn", exact: true })).toBeEnabled();
  await expect(dialog(page).getByRole("button", { name: "Avbryt" })).toHaveCount(0);
  // The focus goes where the question was asked from, and not to the page behind (g769b L1).
  await expect(dialog(page).getByRole("button", { name: "Fråga motorn", exact: true })).toBeFocused();
  expect(misses, MISSES).toEqual([]);
});
