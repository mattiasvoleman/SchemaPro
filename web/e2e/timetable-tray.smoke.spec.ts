import { expect, test, type Page } from "@playwright/test";
import { scanBothSchemes, setScheme } from "./axe";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";
import { MASTER_LESSONS, ROOM_LIST } from "./stub/fixtures/world";

/**
 * Grundschemat, E4 "Att lägga": the tray's head in the board's toolbar, the panel under it, and a lay.
 *
 * What the panel is made of (the bricks, the words, the errors) is tray.test.tsx's, in jsdom. What is asked here is what only a browser can say:
 *
 *   - the head says how many lessons are laid and the button opens the panel under the toolbar, which lists the bricks in words;
 *   - a brick is laid from a possible time the gateway offers, with the room it ranks first, by keys and buttons alone, and the request is the one
 *     the gateway takes (the part, the picture it was read in, where and in which room);
 *   - the panel passes axe in both themes, and a phone with a wide font does not scroll sideways under it.
 *
 * The answers are the stub gateway's (e2e/stub/fixtures/gateway-board-tray.ts and gateway-possible-times.ts): the shape the real ones have, over the
 * fixture school. A lay changes nothing there; what the gateway counts and judges is held to the real one by scripts/test/probe-att-lagga.ts.
 */

const PAGE = "/sv/admin/timetable";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";
const WIDE_FONT = "body, button, input, select { font-family: 'DejaVu Sans Mono', monospace !important }";
const LESSONS = MASTER_LESSONS.length + 1;

async function open(page: Page, baseURL: string, size: { width: number; height: number }, scheme: "light" | "dark") {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  const laid: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/board-tray/lay")) laid.push(request.postDataJSON() as Record<string, unknown>);
  });
  await page.setViewportSize(size);
  await page.goto(PAGE);
  await settle(page);
  await setScheme(page, scheme, true);
  await expect(page.getByRole("heading", { level: 1, name: "Grundschema" })).toBeVisible();
  return { misses, laid };
}

const trayButton = (page: Page) => page.getByRole("button", { name: /^Att lägga/ });

test("Att lägga: the head says how many lessons are laid, the button opens the panel, and the panel lists the bricks in words", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  await expect(page.getByText(`${LESSONS - 2} av ${LESSONS} lektioner lagda`)).toBeVisible();
  await expect(trayButton(page)).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("region", { name: "Att lägga" })).toHaveCount(0);

  await trayButton(page).click();
  const panel = page.getByRole("region", { name: "Att lägga" });
  await expect(panel).toBeVisible();
  await expect(trayButton(page)).toHaveAttribute("aria-expanded", "true");
  const rows = panel.getByRole("list", { name: "2 brickor" }).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Bild 8A");
  await expect(rows.nth(0)).toContainText("På parkeringen");
  await expect(rows.nth(0)).toContainText("Saknar lärare");
  await expect(rows.nth(1)).toContainText("Engelska 7B");
  await expect(rows.nth(1)).toContainText("Anna Lind, 60 min, varje vecka");
  // The brick nobody teaches cannot be laid; the other can.
  await expect(panel.getByRole("button", { name: "Lägg Bild 8A" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Lägg Engelska 7B, Anna Lind, 60 min", exact: true })).toBeVisible();

  await panel.getByRole("button", { name: "Stäng Att lägga" }).click();
  await expect(panel).toHaveCount(0);
  expect(misses, MISSES).toEqual([]);
});

test("Att lägga: a brick is laid from a time the gateway offers, with the room it ranks first, and the request names the part and the picture it was read in", async ({ page, baseURL }) => {
  const { misses, laid } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  await trayButton(page).click();
  const panel = page.getByRole("region", { name: "Att lägga" });
  await panel.getByRole("button", { name: "Lägg Engelska 7B, Anna Lind, 60 min", exact: true }).click();
  const form = panel.getByRole("form", { name: "Lägg Engelska 7B, Anna Lind, 60 min", exact: true });
  await expect(form).toBeVisible();

  const first = form.getByRole("button", { name: /^1\. / });
  await expect(first).toBeVisible();
  const chosen = /(\d\d:\d\d)–/.exec((await first.textContent())!)![1]!;
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(form.getByRole("textbox", { name: /Start/ })).toHaveValue(chosen);
  // The room the gateway ranks first is in the field before anybody has chosen one.
  await expect(form.getByRole("combobox", { name: "Sal" })).not.toHaveValue("");

  await form.getByRole("button", { name: "Lägg", exact: true }).click();
  await expect.poll(() => laid.length).toBe(1);
  expect(laid[0]).toMatchObject({ postId: "00000000-0000-4000-8000-0000000000a1", partKey: "0123456789abcdef", minutes: 60, startTime: chosen });
  expect(laid[0]!["roomId"]).toEqual(expect.any(String));
  await expect(page.getByText(/^Lagd och låst: Engelska 7B /)).toBeVisible();
  await expect(form).toHaveCount(0);
  // The focus is on the panel, not lost to the page.
  await expect(panel.getByRole("heading", { name: "Att lägga" })).toBeFocused();
  expect(misses, MISSES).toEqual([]);
});

test("Att lägga: the panel with a lay form open passes axe in both themes, and a phone with a wide font does not scroll sideways under it", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  await trayButton(page).click();
  const panel = page.getByRole("region", { name: "Att lägga" });
  await panel.getByRole("button", { name: "Lägg Engelska 7B, Anna Lind, 60 min", exact: true }).click();
  await expect(panel.getByRole("button", { name: /^1\. / })).toBeVisible();
  const desk = await scanBothSchemes(page, "timetable-tray", true);
  expect(desk, desk.join("\n")).toEqual([]);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.addStyleTag({ content: WIDE_FONT });
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), "the page scrolls sideways on a phone").toBe(false);
  const target = await panel.getByRole("button", { name: "Avbryt" }).boundingBox();
  expect(target!.height, "a button is a finger's size").toBeGreaterThanOrEqual(44);
  expect(misses, MISSES).toEqual([]);
});

test("Att lägga: a lay the judge refuses offers Gör plats for the time, says what makes room and where the brick is laid, and applies both in one request", async ({ page, baseURL }) => {
  const { misses } = await open(page, baseURL!, { width: 1280, height: 800 }, "light");
  // The stub's lay always goes; this one is refused as a taken time is, and Gör plats answers one proposal: a lesson that stands moves to Friday, in
  // another room, and the brick is laid at the asked time in the room the form held.
  const mover = MASTER_LESSONS.find((lesson) => !lesson.isParked && lesson.roomId !== null)!;
  const toRoom = ROOM_LIST.find((room) => room.id !== mover.roomId)!;
  const minutesOf = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
  const asked: Array<Record<string, unknown>> = [];
  const applied: Array<Record<string, unknown>> = [];
  await page.route(`${STUB_ORIGIN}/api/v1/board-tray/lay`, (route) =>
    route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ message: "Anna Lind har en annan lektion då.", code: "MASTER_LESSON_REFUSED", params: { reason: "TEACHER", reasons: "TEACHER" } }) }),
  );
  await page.route(`${STUB_ORIGIN}/api/v1/swaps/suggest`, (route) => {
    const body = route.request().postDataJSON() as { makeRoom: { dayOfWeek: number; startTime: string } };
    asked.push(body as unknown as Record<string, unknown>);
    const at = { dayOfWeek: body.makeRoom.dayOfWeek, startMinutes: minutesOf(body.makeRoom.startTime), endMinutes: minutesOf(body.makeRoom.startTime) + 60 };
    const from = { dayOfWeek: mover.dayOfWeek, startMinutes: minutesOf(mover.startTime), endMinutes: minutesOf(mover.endTime) };
    const to = { dayOfWeek: 5, startMinutes: 8 * 60, endMinutes: 9 * 60 };
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        lessonId: "",
        academicYearId: "y1",
        unit: { lessonIds: [], links: [] },
        selectedLocked: false,
        proposals: [
          {
            id: "brick-1",
            kind: "MAKE_ROOM",
            moves: [{ lessonId: mover.id, from, to, room: { from: mover.roomId, to: toRoom.id } }],
            parallels: [],
            external: [],
            hard: ["CLASH", "FRAME", "LUNCH"],
            soft: [{ code: "MOVED_LESSONS", unit: "LESSONS", before: 0, after: 1, delta: 1 }],
            lessons: [{ id: mover.id, subjectName: "Svenska", groupName: "7A", teacherId: null, coTeacherId: null, roomId: mover.roomId, isLocked: false }],
            removedCalendarLessons: 0,
            levels: { [mover.id]: 1 },
            depth: 1,
            lay: { lessonId: null, subjectName: "Engelska", groupName: "7B", teacherId: null, coTeacherId: null, roomId: toRoom.id, slot: at },
          },
        ],
        makeRoom: { target: at, blockers: [{ lessonIds: [mover.id], subjectName: "Svenska", groupName: "7A", isLocked: false }], depth: 3, landingsCut: false },
        stats: { partners: 1, candidates: 1, judged: 1, refused: 0, truncated: false, chainsCut: false, elapsedMs: 5, phasesMs: { read: 1, index: 1, warm: 1, search: 1 } },
      }),
    });
  });
  await page.route(`${STUB_ORIGIN}/api/v1/swaps/apply`, (route) => {
    applied.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ lessons: [], propagatedLessons: 0, removedCalendarLessons: 0, versionId: "v-1", undo: [], laid: { lesson: { id: "n1", dayOfWeek: 2, startTime: "09:00", endTime: "10:00", roomId: toRoom.id }, noRoom: false } }),
    });
  });

  await trayButton(page).click();
  const panel = page.getByRole("region", { name: "Att lägga" });
  await panel.getByRole("button", { name: "Lägg Engelska 7B, Anna Lind, 60 min", exact: true }).click();
  const form = panel.getByRole("form", { name: "Lägg Engelska 7B, Anna Lind, 60 min", exact: true });
  await form.getByRole("button", { name: /^1\. / }).click();
  await expect(form.getByRole("combobox", { name: "Sal" })).not.toHaveValue("");
  await form.getByRole("button", { name: "Lägg", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("Anna Lind har en annan lektion då.");

  await form.getByRole("button", { name: "Gör plats för den här tiden" }).click();
  const make = form.locator("[data-brick-make-room]");
  await expect(make.getByText("1 förslag, de bästa först")).toBeVisible();
  expect(asked[0]!["brick"]).toMatchObject({ minutes: 60, roomId: expect.any(String) });
  expect((asked[0]!["makeRoom"] as Record<string, unknown>)["otherRooms"]).toBe(true);
  // What goes, with the room it is given, and where the brick is laid, in the page's names.
  await expect(make.locator("[data-swap-room-change]")).toHaveText(new RegExp(`^sal .+ → ${toRoom.name}$`));
  await expect(make.locator("[data-swap-lay]")).toContainText("Engelska 7B");
  await expect(make.locator("[data-swap-lay]")).toContainText("läggs");
  await expect(make.locator("[data-swap-lay]")).toContainText(`i ${toRoom.name}`);

  // The list passes axe in both themes, and a phone with a wide font does not scroll sideways under it.
  const desk = await scanBothSchemes(page, "timetable-tray-make-room", true);
  expect(desk, desk.join("\n")).toEqual([]);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.addStyleTag({ content: WIDE_FONT });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), "the page scrolls sideways on a phone").toBe(false);
  await page.setViewportSize({ width: 1280, height: 800 });

  await make.getByRole("button", { name: "Tillämpa" }).click();
  await expect.poll(() => applied.length).toBe(1);
  expect(applied[0]).toMatchObject({ forBrick: true, lay: { postId: "00000000-0000-4000-8000-0000000000a1", partKey: "0123456789abcdef", roomId: toRoom.id } });
  expect(applied[0]).not.toHaveProperty("lessonId");
  expect((applied[0]!["moves"] as Array<{ lessonId: string; room?: unknown }>)[0]).toMatchObject({ lessonId: mover.id, room: { from: mover.roomId, to: toRoom.id } });
  await expect(page.getByText(/^Lektionen är lagd och låst/)).toBeVisible();
  await expect(form).toHaveCount(0);
  expect(misses, MISSES).toEqual([]);
});
