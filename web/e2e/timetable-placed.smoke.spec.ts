import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes, setScheme } from "./axe";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";
import { MASTER_LESSONS, YEAR } from "./stub/fixtures/world";

/**
 * The förläggningar no lesson stands for, as cards on Grundschemat (L2e). What the layer says and when it is drawn is held in jsdom (components/schedule/placed-layer.test.tsx); here what only a
 * browser can say: a card and a lesson at the same time stand side by side and neither covers the other (at a desk and at a phone's width, and with the text at 200 %), the card takes no pointer but
 * at its link, the lesson is dragged as before and can be dropped where a card is or beside one, a click in an empty part of a card opens a new lesson, and the page holds at a phone's width in both
 * themes.
 *
 * The gateway's tray is answered here (the stub has no förläggningar): one card on Friday, which has no lesson, and one on Monday at the time of 7A's Matematik.
 */

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const MATH = MASTER_LESSONS[1]!;
const row = (id: string, over: Record<string, unknown>) => ({
  id, postId: "p-" + id, blockId: null, studentGroupId: MATH.studentGroupId, subjectId: MATH.subjectId, teacherId: MATH.teacherId, coTeacherId: null,
  roomId: null, dayOfWeek: 5, startMinutes: 10 * 60, endMinutes: 11 * 60, recurrence: "ALL_WEEKS", startDate: null, endDate: null, moved: false, ...over,
});
/** One brick-less tray with two förläggningar no lesson stands for. */
const TRAY = {
  academicYearId: YEAR.id,
  bricks: [],
  tally: { lessons: 3, laid: 3, placedByRow: 3, left: 0 },
  groups: [],
  placed: [row("free", {}), row("beside", { dayOfWeek: 1, startMinutes: 9 * 60 + 25, endMinutes: 10 * 60 + 25, moved: true })],
};

async function open(page: Page, baseURL: string, width: number, written: Array<Record<string, unknown>>, placed: unknown[] = TRAY.placed) {
  await setScheme(page, "light", false);
  await page.setViewportSize({ width, height: 900 });
  await freezeClock(page);
  await signIn(page.context(), "admin", baseURL);
  const misses = watchStubMisses(page);
  await page.route(`${STUB_ORIGIN}/api/v1/board-tray*`, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...TRAY, placed }) }));
  await page.route(`${STUB_ORIGIN}/api/v1/master-lessons/*`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    written.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...MATH, ...written.at(-1), propagatedLessons: 0, removedCalendarLessons: 0, warnings: [] }) });
  });
  await page.goto("/sv/admin/timetable");
  await settle(page);
  return misses;
}

/** The Monday card and the lesson of its time: beside one another, neither over the other. */
async function expectApart(page: Page) {
  const card = (await page.getByRole("group", { name: /^Förläggning av timplansposten .*Måndag 09:25–10:25/ }).boundingBox())!;
  const lesson = (await page.locator(`[data-lesson-id="${MATH.id}"]`).boundingBox())!;
  expect(card.width).toBeGreaterThan(40);
  expect(lesson.width).toBeGreaterThan(40);
  expect(card.x >= lesson.x + lesson.width || lesson.x >= card.x + card.width, `card ${card.x}+${card.width}, lesson ${lesson.x}+${lesson.width}`).toBe(true);
}

const topAt = (page: Page, x: number, y: number) =>
  page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px!, py!)!;
    return { lesson: el.closest("[data-lesson-id]")?.getAttribute("data-lesson-id") ?? null, link: el.closest("a")?.getAttribute("aria-label") ?? null, card: el.closest("[data-placed-layer] [role=group]") !== null };
  }, [x, y]);

test("placed cards: beside the lesson of their time, the pointer passes through them, the lesson drags, the link is clickable", async ({ page, baseURL }) => {
  const written: Array<Record<string, unknown>> = [];
  const misses = await open(page, baseURL!, 1280, written);
  const free = page.getByRole("group", { name: /^Förläggning av timplansposten .*Fredag 10:00–11:00/ });
  await expect(free).toBeVisible();
  await free.scrollIntoViewIfNeeded();
  const box = (await free.boundingBox())!;
  const middle = await topAt(page, box.x + box.width / 2, box.y + box.height - 4);
  expect(middle, "the card itself takes no pointer").toEqual({ lesson: null, link: null, card: false });
  const link = free.getByRole("link");
  const l = (await link.boundingBox())!;
  expect((await topAt(page, l.x + l.width / 2, l.y + l.height / 2)).link).toContain("visa förläggningen");

  const lesson = page.locator(`[data-lesson-id="${MATH.id}"]`);
  await expectApart(page);
  const lb = (await lesson.boundingBox())!;
  expect((await topAt(page, lb.x + lb.width / 2, lb.y + lb.height / 2)).lesson).toBe(MATH.id);

  // Drag the lesson onto the free card: the drop goes by the column's coordinates, the card does not take it.
  await page.mouse.move(lb.x + lb.width / 2, lb.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 8, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => written.length).toBe(1);
  expect(written[0]).toMatchObject({ dayOfWeek: 5, startTime: "10:00", endTime: "11:00" });
  expect(misses, "misses").toEqual([]);
});

test("placed cards: a card of 40 minutes shows that its lesson moves there, and a card after a lesson of a quarter starts under that lesson's card", async ({ page, baseURL }) => {
  // A quarter of an hour right before the free card of Friday, drawn taller than it is long.
  const quarter = { ...MATH, id: "00000000-0000-4000-8000-00000000e2e5", dayOfWeek: 5, startTime: "09:45:00", endTime: "10:00:00", extraGroups: [], participants: [] };
  await page.route(`${STUB_ORIGIN}/rest/v1/MasterLessons*`, async (route) => {
    const answer = await route.fetch();
    const rows = (await answer.json()) as unknown[];
    await route.fulfill({ response: answer, json: [...rows, quarter] });
  });
  const forty = row("forty", { startMinutes: 13 * 60, endMinutes: 13 * 60 + 40, moved: true });
  await open(page, baseURL!, 1280, [], [...TRAY.placed, forty]);

  const short = page.getByRole("group", { name: /^Förläggning av timplansposten .*Fredag 13:00–13:40/ });
  await short.scrollIntoViewIfNeeded();
  const card = (await short.boundingBox())!;
  const line = (await short.getByText("Flyttas hit vid Generera", { exact: true }).boundingBox())!;
  expect(line.y + line.height).toBeLessThanOrEqual(card.y + card.height);

  const free = page.getByRole("group", { name: /^Förläggning av timplansposten .*Fredag 10:00–11:00/ });
  await free.scrollIntoViewIfNeeded();
  const lesson = (await page.locator(`[data-lesson-id="${quarter.id}"]`).boundingBox())!;
  const after = (await free.boundingBox())!;
  expect(after.y).toBeGreaterThanOrEqual(lesson.y + lesson.height - 0.5);
  const link = (await free.getByRole("link").boundingBox())!;
  expect((await topAt(page, link.x + link.width / 2, link.y + 2)).link).toContain("visa förläggningen");
});

test("placed cards: a lesson dropped beside a card gets the time the pointer says", async ({ page, baseURL }) => {
  const written: Array<Record<string, unknown>> = [];
  const misses = await open(page, baseURL!, 1280, written);
  const card = page.getByRole("group", { name: /^Förläggning av timplansposten .*Måndag 09:25–10:25/ });
  await card.scrollIntoViewIfNeeded();
  const lesson = page.locator(`[data-lesson-id="${MATH.id}"]`);
  const lb = (await lesson.boundingBox())!;
  const cb = (await card.boundingBox())!;
  // Half an hour down, let go over the card's half of the column.
  await page.mouse.move(lb.x + lb.width / 2, lb.y + 8);
  await page.mouse.down();
  await page.mouse.move(cb.x + cb.width / 2, lb.y + 8 + lb.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => written.length).toBe(1);
  expect(written[0]).toMatchObject({ dayOfWeek: 1, startTime: "09:55", endTime: "10:55" });
  expect(misses, "misses").toEqual([]);
});

for (const width of [1280, 375]) {
  test(`placed cards: with the text at 200 % at ${width} px the card stands beside the lesson and its link is in reach`, async ({ page, baseURL }) => {
    // The reader's own text size, which every rem follows.
    const browser = await page.context().newCDPSession(page);
    await browser.send("Page.enable");
    await browser.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
    await open(page, baseURL!, width, []);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe("32px");
    if (width < 768) await page.getByRole("button", { name: /^Måndag: / }).click();
    const card = page.getByRole("group", { name: /^Förläggning av timplansposten .*Måndag/ });
    await card.scrollIntoViewIfNeeded();
    await expectApart(page);
    const link = card.getByRole("link");
    await link.scrollIntoViewIfNeeded();
    const l = (await link.boundingBox())!;
    expect((await topAt(page, l.x + Math.min(l.width, 20) / 2, l.y + Math.min(l.height, 16) / 2)).link).toContain("visa förläggningen");
  });
}

test("placed cards: a click on an empty part of a card opens a new lesson", async ({ page, baseURL }) => {
  const misses = await open(page, baseURL!, 1280, []);
  const free = page.getByRole("group", { name: /^Förläggning av timplansposten .*Fredag 10:00–11:00/ });
  await free.scrollIntoViewIfNeeded();
  const box = (await free.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4);
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(misses, "misses").toEqual([]);
});

test("placed cards: at 375 px, and axe in both schemes", async ({ page, baseURL }) => {
  await open(page, baseURL!, 375, []);
  await page.getByRole("button", { name: /^Måndag: / }).click();
  await expect(page.getByRole("group", { name: /^Förläggning av timplansposten .*Måndag/ })).toBeVisible();
  await expectApart(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await scanBothSchemes(page, "Grundschemat with placed cards at 375 px", true)).toEqual([]);
});
