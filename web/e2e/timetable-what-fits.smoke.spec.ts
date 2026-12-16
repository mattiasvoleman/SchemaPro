import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes, setScheme } from "./axe";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { ROOM_LIST } from "./stub/fixtures/world";

/**
 * Grundschemat, E19 "Vad kan ligga här?": the door in the dialog a click on empty time opens.
 *
 * What the list is made of (the order, the words, the errors) is what-fits-here.test.tsx's, in jsdom. What is asked here is what only a browser can say:
 *
 *   - the dialog has the door, closed, and nothing is asked until it is opened;
 *   - opened for a time the fixture school has free, it lists the brick of Att lägga that fits with a room, and the lay it makes is the one the gateway
 *     takes (the part, the picture it was read in, where and in which room), after which the dialog is closed;
 *   - the open dialog passes axe in both themes, and a phone does not scroll sideways under it.
 *
 * The answers are the stub gateway's (e2e/stub/fixtures/gateway-possible-times.ts, whatFitsHere): the shape the real ones have; what the gateway
 * judges is held to the real one by scripts/test/probe-mojliga-tider.ts.
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";

async function open(page: Page, baseURL: string) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  const laid: Array<Record<string, unknown>> = [];
  const asked: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    if (request.url().endsWith("/api/v1/board-tray/lay")) laid.push(request.postDataJSON() as Record<string, unknown>);
    if (request.url().endsWith("/api/v1/master-lessons/what-fits-here")) asked.push(request.postDataJSON() as Record<string, unknown>);
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(PAGE);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  await page.getByRole("button", { name: "Lägg till lektion" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Lägg till lektion" });
  await expect(dialog).toBeVisible();
  return { misses, laid, asked, dialog };
}

test("Vad kan ligga här?: the dialog has the door closed, asks nothing until it is opened, and lists the brick that fits with a room", async ({ page, baseURL }) => {
  const { misses, asked, dialog } = await open(page, baseURL!);
  await expect(dialog.getByText("Vad kan ligga här?")).toBeVisible();
  expect(asked).toEqual([]);

  // A time of Monday that nothing in the fixture school holds.
  await dialog.getByLabel("Start").fill("15:00");
  await dialog.getByRole("button", { name: "Fråga" }).click();
  const list = dialog.getByRole("list", { name: "1 bricka får plats" });
  await expect(list).toBeVisible();
  await expect(list.getByRole("listitem")).toContainText("Engelska 7B");
  await expect(list.getByRole("listitem")).toContainText(`sal ${ROOM_LIST[0]!.name}`);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ dayOfWeek: 1, startTime: "15:00" });
  expect(misses, MISSES).toEqual([]);
});

test("Vad kan ligga här?: Lägg här lays the brick at that time in the room the answer says, and the dialog closes", async ({ page, baseURL }) => {
  const { misses, laid, dialog } = await open(page, baseURL!);
  await dialog.getByLabel("Start").fill("15:00");
  await dialog.getByRole("button", { name: "Fråga" }).click();
  await dialog.getByRole("button", { name: "Lägg Engelska 7B Måndag 15:00" }).click();
  await expect(dialog).toHaveCount(0);
  expect(laid).toHaveLength(1);
  expect(laid[0]).toMatchObject({ dayOfWeek: 1, startTime: "15:00", roomId: ROOM_LIST[0]!.id, minutes: 60 });
  expect(misses, MISSES).toEqual([]);
});

test("Vad kan ligga här?: the opened door passes axe in both themes, and a phone does not scroll sideways", async ({ page, baseURL }) => {
  const { dialog } = await open(page, baseURL!);
  await dialog.getByLabel("Start").fill("15:00");
  await dialog.getByRole("button", { name: "Fråga" }).click();
  await expect(dialog.getByRole("list", { name: "1 bricka får plats" })).toBeVisible();
  await setScheme(page, "light", true);
  const desk = await scanBothSchemes(page, "timetable-what-fits", true);
  expect(desk, desk.join("\n")).toEqual([]);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), "the page scrolls sideways on a phone").toBe(false);
});
