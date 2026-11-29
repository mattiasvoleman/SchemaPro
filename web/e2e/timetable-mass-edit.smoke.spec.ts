import { expect, test } from "@playwright/test";
import { format, scan, scanBothSchemes } from "./axe";
import { distinct, fits, MATH_7A, mark, MISSES, open, showDay, SWEDISH_7B, VIEWPORTS, type Asked } from "./mass-edit-helpers";

/**
 * Grundschemat, E5b: Flytta in a browser, at 1280, 375 and 320 px.
 *
 *   - two lessons marked, Flytta asks the gateway (a dry run) and the dialog says how many go and how many clash before anything is written; the dialog fits the window with
 *     a wide font, every button is a size a finger can press, axe finds nothing in either theme, and what is written is the very same items, told to cancel;
 *   - the toast has Ångra, and it sends the answer's `undo` as the items of a new request;
 *   - when one of them clashes, the dialog names it with the gateway's sentence and the write is told to park what PARK sets aside.
 *
 * What the dialog says, key by key, is mass-edit-dialog.test.tsx's and the shift itself is lib/mass-edit.test.tsx's, both in jsdom; the judge, the order and the undo are the
 * gateway's (src/calendar/mass-edit.service.spec.ts and probe-mangd.ts). jsdom has no layout, so what is asked here is what only a browser can say. The gateway's answers are
 * made here from the fixture school's own lessons (the stub has no mass edit).
 */


for (const size of VIEWPORTS) {
  test.describe(`at ${size.name}`, () => {
    test("Flytta: two lessons marked, the dialog says how many go before anything is written, fits, passes axe in both themes, writes the same items told to cancel, and Ångra sends the undo", async ({ page, baseURL }) => {
      const { misses, asked } = await open(page, baseURL!, size);
      await showDay(page, 1);
      const bar = page.getByRole("button", { name: "Flytta", exact: true });
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
      await expect(bar).toBeEnabled();
      expect(asked.bulk, "nothing is asked until the button is pressed").toEqual([]);
      await bar.click();

      const dialog = page.getByRole("dialog", { name: "Flytta 2 lektioner" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Pröva" })).toBeDisabled();
      await dialog.getByLabel("Dagar").fill("1");
      await dialog.getByRole("button", { name: "Pröva" }).click();
      await expect(dialog.getByText("2 går, inga krockar")).toBeVisible();
      const question = distinct(asked.bulk);
      expect(question).toHaveLength(1);
      expect(question[0]).toMatchObject({ dryRun: true });
      expect((question[0] as Asked["bulk"][number]).items.map((item) => [item.lessonId, item.patch["dayOfWeek"]])).toEqual([
        [MATH_7A, 2],
        [SWEDISH_7B, 2],
      ]);

      const measured = await fits(page);
      expect(measured.problems).toEqual([]);
      expect(measured.scrollWidth).toBeLessThanOrEqual(measured.innerWidth + 1);
      expect(await scanBothSchemes(page, "Flytta", true)).toEqual([]);

      await dialog.getByRole("button", { name: "Flytta 2" }).click();
      await expect.poll(() => asked.bulk.filter((body) => body.dryRun !== true).length).toBe(1);
      const write = asked.bulk.find((body) => body.dryRun !== true)!;
      expect(write.onClash).toBe("CANCEL");
      expect(write.items).toEqual((question[0] as Asked["bulk"][number]).items);
      await expect(dialog).toBeHidden();

      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Flyttade 2 lektioner" });
      await expect(toast).toBeVisible();
      await toast.getByRole("button", { name: "Ångra", exact: true }).click();
      await expect.poll(() => asked.bulk.length).toBe(3);
      expect(asked.bulk[2]).toMatchObject({ versionName: "Före ångra" });
      expect(asked.bulk[2]!.items.map((item) => item.lessonId)).toEqual([SWEDISH_7B, MATH_7A]);
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Ändringen ångrades" })).toBeVisible();
      expect(misses, MISSES).toEqual([]);
    });

    test("Flytta: when one clashes the dialog names it with the gateway's sentence, says what each choice does, and the write is told to keep it or to park it, held to the question", async ({ page, baseURL }) => {
      const { asked } = await open(page, baseURL!, size, [SWEDISH_7B]);
      await showDay(page, 1);
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
      await page.getByRole("button", { name: "Flytta", exact: true }).click();

      const dialog = page.getByRole("dialog", { name: "Flytta 2 lektioner" });
      await dialog.getByLabel("Dagar").fill("1");
      await dialog.getByRole("button", { name: "Pröva" }).click();
      // Exact, so that "1 krockar" (the form before g553) is not taken for it.
      await expect(dialog.getByText("1 går, 1 krock", { exact: true })).toBeVisible();
      await expect(dialog.getByText("Går inte")).toBeVisible();
      await expect(dialog.getByText(/Läraren har en annan lektion då/)).toBeVisible();
      await expect(dialog.getByText("Den som krockar ändras inte och står kvar.")).toBeVisible();
      await expect(dialog.getByText("Den som krockar ställs undan på parkeringen. Ingenting annat ändras.")).toBeVisible();
      const measured = await fits(page);
      expect(measured.problems).toEqual([]);
      expect(measured.scrollWidth).toBeLessThanOrEqual(measured.innerWidth + 1);
      const found = await scan(page);
      expect(format(found.violations)).toBe("");

      // Two choices that write and Avbryt: the first leaves the lesson that clashes where it is, the second sets it aside.
      await expect(dialog.getByRole("button", { name: "Flytta den som går", exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Flytta den som går och ställ undan resten" }).click();
      await expect.poll(() => asked.bulk.filter((body) => body.dryRun !== true).length).toBe(1);
      const write = asked.bulk.find((body) => body.dryRun !== true)!;
      expect(write.onClash).toBe("PARK");
      expect((write as { expectedClashing?: string[] }).expectedClashing).toEqual([SWEDISH_7B]);
      await expect(dialog).toBeHidden();
    });

    test("Flytta: the first choice leaves what clashes where it is (KEEP), held to the lessons the question said clash", async ({ page, baseURL }) => {
      const { asked } = await open(page, baseURL!, size, [SWEDISH_7B]);
      await showDay(page, 1);
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
      await page.getByRole("button", { name: "Flytta", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Flytta 2 lektioner" });
      await dialog.getByLabel("Dagar").fill("1");
      await dialog.getByRole("button", { name: "Pröva" }).click();
      await dialog.getByRole("button", { name: "Flytta den som går", exact: true }).click();
      await expect.poll(() => asked.bulk.filter((body) => body.dryRun !== true).length).toBe(1);
      const write = asked.bulk.find((body) => body.dryRun !== true)! as { onClash?: string; expectedClashing?: string[] };
      expect(write.onClash).toBe("KEEP");
      expect(write.expectedClashing).toEqual([SWEDISH_7B]);
      await expect(dialog).toBeHidden();
    });
  });
}
