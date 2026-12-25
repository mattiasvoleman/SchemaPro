import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAriaBaseline } from "./aria-baseline";
import { DESKTOP, PHONE, scanBothSchemes, setScheme } from "./axe";
import { answerOf, card, MATH_7A, mark, SWEDISH_7B, type Asked } from "./mass-edit-helpers";
import { checkOverlay, factsOf, fitsThePhone, markSeen, opened, sidewaysOf } from "./overlays";
import { askForScenario, freezeClock, settle, signIn } from "./signed-in";
import { MATH_7A_WED, ROOM_ANSWER, SWAP } from "./swap-answers";
import { STUB_ORIGIN } from "./stub/sessions";
import { PLACEMENT_WEEK_SCENARIO } from "./stub/fixtures/timplan-board";
import en from "../messages/en.json";
import sv from "../messages/sv.json";

/**
 * A11y-1 and A11y-2: the dialogs and panels of the schedule board that are reached only through a state (a proposal, a marked selection, a question on its way, a lesson put down on a taken
 * time, a round of the fill taken), tried with the keyboard in both languages and, in Swedish, at a phone's width: opened by the key that opens it, named, with the focus inside, passing
 * axe in both themes, fitting the phone, and, in Swedish at a desk, with the tree a screen reader is told held against e2e/aria-baselines/dialog-*.yml. Escape closes it and the focus is
 * back where it was opened from.
 *
 * What opens on a plain press, anywhere in the app, is tried by every page's own test (`overlays.a11y.spec.ts`); these are the ones that need the page put in a state first. The
 * same states are drawn and measured in the smoke specs (timetable-*.smoke.spec.ts, placement-write-in.smoke.spec.ts); what is asked here is only what the keyboard and the tree say.
 */

type Locale = "sv" | "en";
const LOCALES: Locale[] = ["sv", "en"];
const MESSAGES = { sv, en } as const;

/** A message of the app, by its key ("fillDialog.title"), in a language. */
function say(locale: Locale, key: string): string {
  const found = key.split(".").reduce<unknown>((tree, part) => (tree as Record<string, unknown> | undefined)?.[part], MESSAGES[locale]);
  if (typeof found !== "string") throw new Error(`No message ${key} in ${locale}`);
  return found;
}

interface Surface {
  /** The surface, and the name of its saved tree (aria-baselines/dialog-<name>.yml). */
  name: string;
  /** The page it is on, without the language. */
  url: string;
  /** What is done before the page is opened: a scenario, a stubbed answer. */
  prepare?: (page: Page, locale: Locale) => Promise<void>;
  /** What is done once it is open and before the button is pressed: a selection. */
  ready?: (page: Page, locale: Locale) => Promise<void>;
  /** The button whose key opens it. */
  trigger: (page: Page, locale: Locale) => Locator;
  /** The keys that open it when it is not one button's Enter; the trigger is then where the focus is to be back. */
  keys?: (page: Page) => Promise<void>;
  /** What is done in it, once it is open, to reach the state that is tried; a dialog that takes the first one's place is answered. */
  state?: (page: Page, dialog: Locator, locale: Locale) => Promise<Locator | void>;
  /** The tree is saved after the state (it is of what a screen reader meets there). */
  tree?: boolean;
}

const BOARD = "/admin/timetable";

/** On a phone the board draws one day, and the day is chosen first; at a desk every day is drawn. */
async function showDay(page: Page, locale: Locale, day: number) {
  if ((page.viewportSize()?.width ?? DESKTOP.width) >= 768) return;
  const picker = page.getByRole("group", { name: say(locale, "boardKeys.dayPicker") });
  await picker.getByRole("button").nth(day - 1).click();
}

/** A round of the fill holds no more than a proposal does, so a school of 201 bricks goes a year at a time (the same answer the smoke spec makes). */
async function manyBricks(page: Page) {
  await page.route("**/api/v1/board-tray?**", async (route) => {
    const response = await route.fetch();
    const tray = (await response.json()) as { bricks: Array<Record<string, unknown>>; groups: Array<{ studentGroupId: string; left: number; gradeSpan?: { min: number; max: number } }>; tally: { left: number } };
    const [parked, laid] = tray.bricks;
    const many = (brick: Record<string, unknown>, count: number) => Array.from({ length: count }, (_, index) => ({ ...brick, nth: index + 1 }));
    tray.bricks = [...many(laid!, 120), ...many({ ...parked!, teacherId: laid!.teacherId, cannotPlace: null, lessonId: null }, 80), parked!];
    tray.groups = [
      { studentGroupId: laid!.studentGroupId as string, left: 120, gradeSpan: { min: 7, max: 7 } },
      { studentGroupId: parked!.studentGroupId as string, left: 81, gradeSpan: { min: 8, max: 8 } },
    ];
    tray.tally.left = 201;
    await route.fulfill({ response, json: tray });
  });
}

/** The answers to Byt plats and Gör plats. */
async function stubSwaps(page: Page) {
  const answer = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route(`${STUB_ORIGIN}/api/v1/swaps/pair`, (route) => route.fulfill(answer({ academicYearId: "y1", ok: true, proposal: SWAP, refusals: [] })));
  await page.route(`${STUB_ORIGIN}/api/v1/swaps/suggest`, (route) => route.fulfill(answer(ROOM_ANSWER)));
}

/** The board's own page and heading: what the surfaces on it are reached from. */
async function openBoard(page: Page, locale: Locale, url: string) {
  await page.goto(`/${locale}${url}`);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
}

const SURFACES: Surface[] = [
  {
    name: "lagg-det-som-gar",
    url: BOARD,
    trigger: (page, locale) => page.getByRole("button", { name: say(locale, "fillDialog.button"), exact: true }),
    tree: true,
  },
  {
    name: "lagg-det-som-gar-forslag",
    url: BOARD,
    trigger: (page, locale) => page.getByRole("button", { name: say(locale, "fillDialog.button"), exact: true }),
    state: async (page, dialog, locale) => {
      await dialog.getByRole("button", { name: say(locale, "fillDialog.propose"), exact: true }).click();
      // The board at a desk draws every day; a phone draws one, and the proposal is not of that one.
      if ((page.viewportSize()?.width ?? DESKTOP.width) >= 768) await expect(page.locator("[data-fill-box]")).toHaveCount(1);
      // The button that was pressed is gone behind what it brought, and the focus is on the line that says what the proposal laid, not on the page's top (A11y-1, L8).
      await expect(dialog.locator('p[role="status"][tabindex="-1"]').first()).toBeFocused();
    },
    tree: true,
  },
  {
    name: "fraga-motorn-pa-vag",
    url: BOARD,
    prepare: async (page) => {
      // The engine does not answer, as it does not for the 20 to 45 seconds a real question takes: Avbryt is what the dialog offers meanwhile.
      await page.route((url) => url.pathname === "/api/v1/board-fill/ask-engine" && url.origin === STUB_ORIGIN, () => undefined);
    },
    trigger: (page, locale) => page.getByRole("button", { name: say(locale, "fillDialog.button"), exact: true }),
    state: async (page, dialog, locale) => {
      await dialog.getByRole("radio").first().check();
      await dialog.getByRole("button", { name: say(locale, "fillDialog.ask"), exact: true }).click();
      await expect(dialog.getByRole("button", { name: say(locale, "common.cancel"), exact: true })).toBeVisible();
    },
    tree: true,
  },
  {
    name: "lagg-till-lektion",
    url: BOARD,
    trigger: (page, locale) => page.getByRole("button", { name: say(locale, "timetable.addLesson") }).first(),
    state: async (page, dialog, locale) => {
      // A time of Monday that nothing in the fixture school holds, as the smoke spec asks it.
      await dialog.getByLabel(say(locale, "timetable.editStart"), { exact: true }).fill("15:00");
      // The end too: the saved tree is to hold a lesson that could be laid, not one that ends before it starts.
      await dialog.getByLabel(say(locale, "timetable.editEnd"), { exact: true }).fill("16:00");
      await dialog.getByRole("button", { name: say(locale, "whatFits.show"), exact: true }).click();
      await expect(dialog.getByRole("list").first()).toBeVisible();
    },
    tree: true,
  },
  {
    name: "flytta-lektioner",
    url: BOARD,
    prepare: async (page) => {
      await page.route(`${STUB_ORIGIN}/api/v1/master-lessons/bulk`, async (route) => {
        const body = route.request().postDataJSON() as Asked["bulk"][number];
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answerOf(body, [])) });
      });
    },
    ready: async (page, locale) => {
      await showDay(page, locale, 1);
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
    },
    trigger: (page, locale) => page.getByRole("button", { name: say(locale, "timetable.bulkShift"), exact: true }),
    tree: true,
  },
  {
    name: "skriv-in-forlaggningarna",
    url: "/admin/placements",
    prepare: async (page) => {
      await askForScenario(page, PLACEMENT_WEEK_SCENARIO);
    },
    trigger: (page, locale) => page.getByRole("button", { name: say(locale, "writeIn.openButton") }).first(),
    tree: true,
  },
  {
    name: "byt-plats",
    url: BOARD,
    prepare: stubSwaps,
    ready: async (page, locale) => {
      await showDay(page, locale, 1);
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
    },
    trigger: (page, locale) => page.getByRole("button", { name: say(locale, "timetable.bulkSwap"), exact: true }),
    // As in gor-plats below: the preview comes with a request after the dialog, and the tree is read with it in.
    state: async (page, dialog, locale) => {
      await expect(dialog.getByRole("list", { name: say(locale, "swaps.pair.title"), exact: true })).toBeVisible();
      return dialog;
    },
    tree: true,
  },
  {
    name: "gor-plats",
    url: BOARD,
    prepare: stubSwaps,
    ready: (page, locale) => showDay(page, locale, 3),
    // Matematik 7A (Wednesday 13:00) taken up with the keyboard and put down at 10:45, where Svenska 7A stands.
    trigger: (page) => card(page, MATH_7A_WED),
    keys: async (page) => {
      await page.keyboard.press("Space");
      for (let step = 0; step < 9; step += 1) await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
    },
    state: async (page, dialog, locale) => {
      await dialog.getByRole("button", { name: say(locale, "swaps.dropOffers.room"), exact: true }).focus();
      await page.keyboard.press("Enter");
      const room = page.getByRole("dialog", { name: say(locale, "swaps.dropOffers.roomTitle"), exact: true });
      await expect(room).toBeVisible();
      // The proposals come with a request after the dialog: the tree is read with them in (read before them, it lacked all 41 of their lines on a busy machine).
      await expect(room.getByRole("list", { name: say(locale, "swaps.room.title"), exact: true })).toBeVisible();
      return room;
    },
    tree: true,
  },
  {
    name: "las-upp-omgangen",
    url: BOARD,
    prepare: manyBricks,
    trigger: (page, locale) => page.getByRole("button", { name: say(locale, "fillDialog.button"), exact: true }),
    state: async (page, dialog, locale) => {
      await dialog.getByRole("radio", { name: /201/ }).check();
      await dialog.getByRole("button", { name: say(locale, "fillDialog.proposeRound").replace("{at}", "1").replace("{of}", "2"), exact: true }).click();
      await dialog.getByRole("button", { name: say(locale, "fillDialog.take"), exact: true }).click();
      // The round is in: its lessons are locked and the school's until the button hands them over.
      const unlock = dialog.getByRole("button", { name: say(locale, "fillDialog.handOverRound").replace("{at}", "1"), exact: true });
      await unlock.focus();
      await page.keyboard.press("Enter");
      await expect(dialog.getByText(say(locale, "fillDialog.roundHandedOver"))).toBeVisible();
      // The button is gone with its job done: the focus is on a line of the dialog, not on the page's top.
      await expect
        .poll(() => dialog.evaluate((element) => element.contains(document.activeElement) && document.activeElement !== element), {
          message: "after the hand-over the focus is on something inside the dialog (the round's line), not on the dialog itself or the page's top",
        })
        .toBe(true);
    },
    tree: true,
  },
];

// manyBricks fetches inside a route: a handler still waiting on the stub when a test ends fails after it, as an error of no test (lib/e2e-route-fetch.contract.test.ts).
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

/** How a surface is tried: in both languages at a desk, and in Swedish at a phone's width. */
const RUNS = [
  { locale: "sv" as Locale, size: DESKTOP, label: "sv" },
  { locale: "en" as Locale, size: DESKTOP, label: "en" },
  { locale: "sv" as Locale, size: PHONE, label: "sv phone" },
];

// The measure itself, on a page of its own: a dialog that sticks out of a phone with nothing to scroll is told, either way, and one that fits is not (g783: only the width was measured).
test("a dialog wider or taller than a phone is told", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const centred = (width: number, height: number) =>
    `<div role="dialog" aria-label="Prov" style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);width:${width}px;height:${height}px"></div>`;
  const told = async (width: number, height: number) => {
    await page.setContent(centred(width, height));
    return fitsThePhone(page, page.getByRole("dialog"), "prov");
  };
  expect(await told(300, 600)).toEqual([]);
  expect(await told(300, 1_200)).toEqual([expect.stringContaining(`1200 px tall at y -178, outside the phone's ${PHONE.height}`)]);
  expect(await told(500, 600)).toEqual([expect.stringContaining(`500 px wide at x -55, outside the phone's ${PHONE.width}`)]);
});

for (const surface of SURFACES) {
  test(`dialog ${surface.name}`, async ({ page, context, baseURL }) => {
    test.setTimeout(300_000);
    await signIn(context, "admin", baseURL!);
    await freezeClock(page);
    const problems: string[] = [];
    const reports: string[] = [];
    for (const run of RUNS) {
      const { locale } = run;
      const where = `${run.label} ${surface.name}`;
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.setViewportSize(run.size);
      await surface.prepare?.(page, locale);
      await openBoard(page, locale, surface.url);
      await surface.ready?.(page, locale);
      const trigger = surface.trigger(page, locale);
      await expect(trigger, `${where}: what opens it`).toBeVisible();
      await markSeen(page);
      await trigger.evaluate((element) => element.setAttribute("data-overlay-trigger", ""));
      await trigger.focus();
      const sideways = run.size === PHONE ? await sidewaysOf(page) : 0;
      if (surface.keys) await surface.keys(page);
      else await page.keyboard.press("Enter");
      let dialog = (await (async () => {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const found = await opened(page);
          if (found) return found;
          await page.waitForTimeout(100);
        }
        return null;
      })()) as Locator | null;
      if (!dialog) {
        problems.push(`${where}: the key opened nothing`);
        continue;
      }
      if (surface.state) dialog = (await surface.state(page, dialog, locale)) ?? dialog;
      const facts = await factsOf(dialog);
      if (run.label === "sv" && surface.tree) await expectAriaBaseline(dialog, `dialog-${surface.name}`);
      if (run.size === PHONE) problems.push(...(await fitsThePhone(page, dialog, where, sideways)));
      reports.push(...(await scanBothSchemes(page, `${where} (${facts.role} "${facts.name}")`, true)));
      await setScheme(page, "light", true);
      problems.push(...(await checkOverlay(page, dialog, where)));
    }
    expect.soft(problems, "what the keyboard meets").toEqual([]);
    expect(reports.join("\n"), "WCAG 2.1 AA violations").toBe("");
  });
}
