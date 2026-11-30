import { expect, test } from "@playwright/test";
import { scanBothSchemes } from "./axe";
import { distinct, fits, MATH_7A, mark, MISSES, open, showDay, SWEDISH_7B, VIEWPORTS, type Asked } from "./mass-edit-helpers";
import { KIND, uid } from "./stub/sessions";

/**
 * Grundschemat, E5b: Byt sal and Parkera in a browser, at 1280, 375 and 320 px (Flytta's is timetable-mass-edit.smoke.spec.ts, and the other kinds say the same dialog).
 *
 *   - Byt sal: the dialog offers the school's rooms by name, asks before it writes ("2 går, inga krockar"), fits the window with a wide font, has buttons a finger can press, passes
 *     axe in both themes, and writes the same items told to cancel;
 *   - Parkera: asked as the dialog opens (it has nothing to choose first), says the answer, writes the same items, and the toast's Ångra sends the answer's `undo`.
 *
 * What each kind says, key by key, is mass-edit-dialog.kinds.test.tsx's, and what the gateway does with the items is src/calendar/mass-edit.service.spec.ts's and probe-mangd.ts's. The
 * gateway's answers are made here from the fixture school's own lessons (the stub has no mass edit). jsdom has no layout, so what is asked here is what only a browser can say.
 */

const SAL_201 = uid(KIND.room, 3);

for (const size of VIEWPORTS) {
  test.describe(`at ${size.name}`, () => {
    test("Byt sal: the school's rooms to choose from, asked before it is written, fits, passes axe in both themes, and writes the same items told to cancel", async ({ page, baseURL }) => {
      const { misses, asked } = await open(page, baseURL!, size);
      await showDay(page, 1);
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
      await page.getByRole("button", { name: "Byt sal", exact: true }).click();

      const dialog = page.getByRole("dialog", { name: "Byt sal för 2 lektioner" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Pröva" })).toBeDisabled();
      await expect(dialog.getByText("Välj en sal och pröva den.")).toBeVisible();
      await dialog.getByLabel("Sal", { exact: true }).selectOption({ label: "Sal 201" });
      await dialog.getByRole("button", { name: "Pröva" }).click();
      await expect(dialog.getByText("2 går, inga krockar")).toBeVisible();
      const question = distinct(asked.bulk);
      expect(question).toHaveLength(1);
      expect(question[0]).toMatchObject({ dryRun: true });
      expect((question[0] as Asked["bulk"][number]).items.map((item) => [item.lessonId, item.patch["roomId"]])).toEqual([
        [MATH_7A, SAL_201],
        [SWEDISH_7B, SAL_201],
      ]);

      const measured = await fits(page);
      expect(measured.problems).toEqual([]);
      expect(measured.scrollWidth).toBeLessThanOrEqual(measured.innerWidth + 1);
      expect(await scanBothSchemes(page, "Byt sal", true)).toEqual([]);

      await dialog.getByRole("button", { name: "Byt sal för 2", exact: true }).click();
      await expect.poll(() => asked.bulk.filter((body) => body.dryRun !== true).length).toBe(1);
      const write = asked.bulk.find((body) => body.dryRun !== true)!;
      expect(write.onClash).toBe("CANCEL");
      expect(write.items).toEqual((question[0] as Asked["bulk"][number]).items);
      await expect(dialog).toBeHidden();
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Bytte sal för 2 lektioner" })).toBeVisible();
      expect(misses, MISSES).toEqual([]);
    });

    test("Byt sal: when one clashes the dialog names it and has one choice besides Avbryt, which leaves it where it is: all the items are written, told to keep what clashes and held to the question", async ({ page, baseURL }) => {
      const { asked } = await open(page, baseURL!, size, [SWEDISH_7B]);
      await showDay(page, 1);
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
      await page.getByRole("button", { name: "Byt sal", exact: true }).click();

      const dialog = page.getByRole("dialog", { name: "Byt sal för 2 lektioner" });
      await dialog.getByLabel("Sal", { exact: true }).selectOption({ label: "Sal 201" });
      await dialog.getByRole("button", { name: "Pröva" }).click();
      await expect(dialog.getByText("1 går, 1 krock", { exact: true })).toBeVisible();
      await expect(dialog.getByText("Den som krockar ändras inte och står kvar.")).toBeVisible();
      await expect(dialog.getByRole("button", { name: /ställ undan/ })).toHaveCount(0);
      const measured = await fits(page);
      expect(measured.problems).toEqual([]);
      expect(measured.scrollWidth).toBeLessThanOrEqual(measured.innerWidth + 1);

      await dialog.getByRole("button", { name: "Byt sal för den som går" }).click();
      await expect.poll(() => asked.bulk.filter((body) => body.dryRun !== true).length).toBe(1);
      const write = asked.bulk.find((body) => body.dryRun !== true)! as { onClash?: string; expectedClashing?: string[]; items: Array<{ lessonId: string }> };
      expect(write.onClash).toBe("KEEP");
      expect(write.expectedClashing).toEqual([SWEDISH_7B]);
      expect(write.items.map((item) => item.lessonId)).toEqual([MATH_7A, SWEDISH_7B]);
      await expect(dialog).toBeHidden();
    });

    test("Parkera: asks as the dialog opens, says the answer and the lessons, fits, passes axe in both themes, writes the same items, and Ångra sends the undo", async ({ page, baseURL }) => {
      const { misses, asked } = await open(page, baseURL!, size);
      await showDay(page, 1);
      await mark(page, MATH_7A);
      await mark(page, SWEDISH_7B);
      await page.getByRole("button", { name: "Parkera", exact: true }).click();

      const dialog = page.getByRole("dialog", { name: "Parkera 2 lektioner" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("2 går, inga krockar")).toBeVisible();
      const question = distinct(asked.bulk);
      expect(question).toHaveLength(1);
      expect(question[0]).toMatchObject({ dryRun: true });
      expect((question[0] as Asked["bulk"][number]).items.map((item) => [item.lessonId, item.patch["isParked"]])).toEqual([
        [MATH_7A, true],
        [SWEDISH_7B, true],
      ]);
      const measured = await fits(page);
      expect(measured.problems).toEqual([]);
      expect(measured.scrollWidth).toBeLessThanOrEqual(measured.innerWidth + 1);
      expect(await scanBothSchemes(page, "Parkera", true)).toEqual([]);

      await dialog.getByRole("button", { name: "Parkera 2", exact: true }).click();
      await expect.poll(() => asked.bulk.filter((body) => body.dryRun !== true).length).toBe(1);
      const write = asked.bulk.find((body) => body.dryRun !== true)!;
      expect(write).toMatchObject({ onClash: "CANCEL" });
      expect(write.items).toEqual((question[0] as Asked["bulk"][number]).items);
      await expect(dialog).toBeHidden();

      const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Ställde undan 2 lektioner" });
      await expect(toast).toBeVisible();
      await toast.getByRole("button", { name: "Ångra", exact: true }).click();
      // The dev server runs the effect that asks twice (StrictMode): what was asked is counted once each.
      await expect.poll(() => distinct(asked.bulk).length).toBe(3);
      const undo = asked.bulk[asked.bulk.length - 1]!;
      expect(undo).toMatchObject({ versionName: "Före ångra" });
      expect(undo.items.map((item) => item.lessonId)).toEqual([SWEDISH_7B, MATH_7A]);
      expect(misses, MISSES).toEqual([]);
    });
  });
}
