import { expect, test, type Page } from "@playwright/test";
import { DESKTOP, PHONE, format, scan, setScheme } from "./axe";
import { freezeClock, settle, signIn } from "./signed-in";
import { GROUPS, SUBJECTS, YEAR } from "./stub/fixtures/world";

/**
 * The panel of Lägg ett första schema, which the signed-in scan of the routes (a11y-app.spec.ts) never draws: it opens `/admin/timetable` as the menu does, and the page
 * takes `?first=1` out of the address as soon as it has read it. Here the panel is opened that way and read in each state a run can be in, in both schemes at a desk and on a
 * phone, with the confirmation of *Ångra allt*. The stub holds a year with no run; the other states are answered here.
 */

const RUN = {
  id: "11111111-2222-4333-8444-555555555555",
  academicYearId: YEAR.id,
  status: "SUCCEEDED",
  mayMoveStanding: false,
  attempt: 1,
  phase: null,
  pass: 0,
  round: 0,
  rounds: 0,
  roundGrade: null,
  total: 40,
  laid: 38,
  placed: 36,
  moved: 2,
  leftover: [{ postId: "p", studentGroupId: GROUPS.g7A.id, subjectId: SUBJECTS.sv.id, reason: "TIME", count: 2 }],
  stopReason: "NOTHING_MORE",
  errorCode: null,
  error: null,
  createdAt: "2026-09-14T06:00:00.000Z",
  finishedAt: "2026-09-14T06:05:00.000Z",
  undoneAt: null,
  versionId: "99999999-2222-4333-8444-555555555555",
  startedBy: "Karin Rektor",
  canContinue: false,
  canUndo: true,
  changed: null,
  publishedSince: "DIRECT",
};

const STATES = [
  { name: "the form", run: null, shows: "Starta" },
  { name: "a run that goes", run: { ...RUN, status: "RUNNING", phase: "ROUNDS", round: 2, rounds: 9, roundGrade: 7, finishedAt: null, canUndo: false, publishedSince: null }, shows: "Stoppa" },
  { name: "a run that ended", run: RUN, shows: "Ångra allt" },
  { name: "a run that was broken off", run: { ...RUN, status: "FAILED", errorCode: "FIRST_SCHEDULE_INTERRUPTED", canContinue: true }, shows: "Fortsätt" },
] as const;

async function open(page: Page, run: unknown) {
  await page.route("**/api/v1/first-schedule?*", (route) => route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ run }) }));
  await page.goto("/sv/admin/timetable?first=1");
  await settle(page);
}

/** The panel, or the dialog, as it stands in both schemes. */
async function read(page: Page, include: string, label: string): Promise<string[]> {
  const reports: string[] = [];
  for (const scheme of ["light", "dark"] as const) {
    await setScheme(page, scheme, true);
    const { violations } = await scan(page, { include });
    if (violations.length > 0) reports.push(`--- ${label} ${scheme}\n${format(violations)}`);
  }
  return reports;
}

for (const state of STATES) {
  test(`Lägg ett första schema, ${state.name}: axe clean at a desk and on a phone`, async ({ page, context, baseURL }) => {
    test.slow();
    await signIn(context, "admin", baseURL!);
    await freezeClock(page);
    const results: string[] = [];
    for (const [size, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
      await page.setViewportSize(viewport);
      await setScheme(page, "light", false);
      await open(page, state.run);
      const panel = page.locator("#first-schedule");
      await expect(panel.getByRole("button", { name: state.shows, exact: true })).toBeVisible();
      results.push(...(await read(page, "#first-schedule", size)));
      if (state.shows === "Ångra allt") {
        await panel.getByRole("button", { name: state.shows, exact: true }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        results.push(...(await read(page, "[role=dialog]", `${size}, the confirmation`)));
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
    }
    expect(results.join("\n"), "WCAG 2.1 AA violations").toBe("");
  });
}
