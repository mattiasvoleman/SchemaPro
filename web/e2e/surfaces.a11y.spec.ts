import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAriaBaseline } from "./aria-baseline";
import { DESKTOP, scanBothSchemes, setScheme } from "./axe";
import { answerOf, MATH_7A, mark, SWEDISH_7B, type Asked } from "./mass-edit-helpers";
import { checkOverlay, factsOf, markSeen, opened } from "./overlays";
import { askForScenario, freezeClock, settle, signIn } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";
import { PLACEMENT_WEEK_SCENARIO } from "./stub/fixtures/timplan-board";
import en from "../messages/en.json";
import sv from "../messages/sv.json";

/**
 * A11y-1: the dialogs and panels of the schedule board that are reached only through a state (a proposal, a marked selection, a question on its way), tried with the keyboard in both
 * languages: opened by the key on the button that opens it, named, with the focus inside, passing axe in both themes, and, in Swedish, with the tree a screen reader is told held against
 * e2e/aria-baselines/dialog-*.yml. Escape closes it and the focus is back on the button.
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
  /** What is done in it, once it is open, to reach the state that is tried. */
  state?: (page: Page, dialog: Locator, locale: Locale) => Promise<void>;
  /** The tree is saved after the state (it is of what a screen reader meets there). */
  tree?: boolean;
}

const BOARD = "/admin/timetable";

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
      await expect(page.locator("[data-fill-box]")).toHaveCount(1);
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
    ready: async (page) => {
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
];

for (const surface of SURFACES) {
  test(`dialog ${surface.name}`, async ({ page, context, baseURL }) => {
    test.setTimeout(300_000);
    await signIn(context, "admin", baseURL!);
    await freezeClock(page);
    await page.setViewportSize(DESKTOP);
    const problems: string[] = [];
    const reports: string[] = [];
    for (const locale of LOCALES) {
      const where = `${locale} ${surface.name}`;
      await surface.prepare?.(page, locale);
      await openBoard(page, locale, surface.url);
      await surface.ready?.(page, locale);
      const trigger = surface.trigger(page, locale);
      await expect(trigger, `${where}: the button that opens it`).toBeVisible();
      await markSeen(page);
      await trigger.evaluate((element) => element.setAttribute("data-overlay-trigger", ""));
      await trigger.focus();
      await page.keyboard.press("Enter");
      const dialog = (await (async () => {
        for (let attempt = 0; attempt < 20; attempt += 1) {
          const found = await opened(page);
          if (found) return found;
          await page.waitForTimeout(100);
        }
        return null;
      })()) as Locator | null;
      if (!dialog) {
        problems.push(`${where}: the key on the button opened nothing`);
        continue;
      }
      if (surface.state) await surface.state(page, dialog, locale);
      const facts = await factsOf(dialog);
      if (locale === "sv" && surface.tree) await expectAriaBaseline(dialog, `dialog-${surface.name}`);
      reports.push(...(await scanBothSchemes(page, `${where} (${facts.role} "${facts.name}")`, true)));
      await setScheme(page, "light", true);
      problems.push(...(await checkOverlay(page, dialog, where)));
    }
    expect.soft(problems, "what the keyboard meets").toEqual([]);
    expect(reports.join("\n"), "WCAG 2.1 AA violations").toBe("");
  });
}
