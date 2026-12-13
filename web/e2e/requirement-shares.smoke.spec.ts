import { expect, test, type Locator, type Page } from "@playwright/test";
import { freezeClock, settle, signIn, watchStubMisses } from "./signed-in";
import { STUB_ORIGIN } from "./stub/sessions";

// A route handler still fetching when the test ends fails the worker ("route.fetch: Test ended"), outside any test. The routes go first, and a handler in flight fails unseen.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

/**
 * Delade lektioner in the requirement dialog, where each row's fields stand.
 *
 * Reported from production: with a teacher chosen on a row, the name sat on
 * top of the row's label "Lärare", and the red "… min/v över mål" under the
 * picker was covered by "Lägg till lärare". Nothing was positioned: the
 * picker's box was a fixed 36 px, and the chosen teacher's line (name,
 * behörighet badge, minutes; candidateLine in the page) wraps to three rows
 * in the row's narrow column. Centred in the box and not clipped, it stuck
 * out 18 px above and below. jsdom has no layout, so only a browser can say
 * where a box is; that is what this file is for.
 *
 * Asked of every row: the chosen value inside the picker's box, the label
 * above the picker, the remove button level with the row's other fields,
 * nothing past the fieldset's edge, and each row above the next one, the
 * add button under the last and the line under the rows (problem or sums)
 * under the add button.
 *
 * And where the fields stand to each other, which the first reading of the
 * layout left unasked (eight changes to it passed the file): from 640 px
 * Lektioner stands to the right of the picker with its label on the line of
 * "Lärare", however tall the picker has grown; under it the picker has the
 * whole row and Lektioner goes below. Lektioner is a narrow field, so the name
 * keeps the room, and a name of one long word breaks inside the picker.
 */

const REQUIREMENTS = "/sv/admin/requirements";
const MISSES = "the backend stub could not answer these reads; each says which file to add it to or fix";

const VIEWPORTS = [
  { name: "1280×800", width: 1280, height: 800 },
  { name: "375×812", width: 375, height: 812 },
];

/** A dialog once it has zoomed in: a box measured mid-animation is 95 % of itself. */
async function settled(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await dialog.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  return dialog;
}

async function openPost(page: Page, baseURL: string, size: { width: number; height: number }, post: string) {
  await signIn(page.context(), "admin", baseURL);
  await freezeClock(page);
  const misses = watchStubMisses(page);
  await page.setViewportSize(size);
  await page.goto(REQUIREMENTS);
  await settle(page);
  await page.getByRole("button", { name: post }).click();
  const dialog = await settled(page.getByRole("dialog"));
  return { dialog, misses };
}

async function openShares(page: Page, baseURL: string, size: { width: number; height: number }, post: string) {
  const { dialog, misses } = await openPost(page, baseURL, size, post);
  await dialog.getByRole("button", { name: "Dela lektionerna mellan lärare" }).click();
  const shares = dialog.getByRole("group", { name: "Delade lektioner" });
  await expect(shares).toBeVisible();
  return { dialog, shares, misses };
}

/** Chooses a teacher on the row's picker, by the start of the option's name. */
async function choose(page: Page, picker: Locator, option: RegExp) {
  await picker.click();
  await page.getByRole("option", { name: option }).click();
  await expect(page.getByRole("listbox")).toBeHidden();
}

/** Every box the layout promises something about, read in one pass. */
function layout(shares: Locator) {
  return shares.evaluate((fieldset) => {
    const box = (element: Element | null | undefined) => {
      if (!element) throw new Error("an element the layout check needs is missing");
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    const rows = [...fieldset.children]
      .filter((child) => child.querySelector("button[role=combobox]"))
      .map((row) => {
        const picker = row.querySelector("button[role=combobox]")!;
        const value = picker.firstElementChild;
        return {
          text: picker.textContent ?? "",
          row: box(row),
          label: box(row.querySelector("label")),
          picker: box(picker),
          value: box(value),
          // The name, the badge and the minutes one by one, by their text's
          // own lines: the value's box clips, so a name cut at its edge would
          // leave the box inside, and a span is as wide as its row however
          // its text is aligned in it.
          parts: [...(value?.querySelectorAll("*") ?? [])]
            .filter((part) => part.childElementCount === 0 && part.textContent?.trim())
            .flatMap((part) => {
              const range = document.createRange();
              range.selectNodeContents(part);
              return [...range.getClientRects()].map(({ top, bottom, left, right }) => ({
                text: part.textContent!,
                top,
                bottom,
                left,
                right,
              }));
            }),
          lessons: box(row.querySelector("input[type=number]")),
          lessonsLabel: box(row.querySelector("label[for*='-lessons-']")),
          // The arrow beside the value: drawn, and as wide as it is drawn when nothing is squeezed.
          chevron: box(picker.querySelector(":scope > svg")),
          remove: box([...row.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.startsWith("Ta bort"))),
        };
      });
    const add = [...fieldset.querySelectorAll("button")].find((b) => b.textContent?.includes("Lägg till lärare"));
    const dialog = fieldset.closest("[role=dialog]")!;
    return {
      fieldset: box(fieldset),
      rows,
      add: box(add),
      line: box(fieldset.querySelector("[aria-live]")),
      scrollsSideways: dialog.scrollWidth > dialog.clientWidth,
    };
  });
}

type Layout = Awaited<ReturnType<typeof layout>>;

/** Half a pixel for subpixel rounding: boxes are compared, not drawn. */
const EPS = 0.5;

/** From this width the row has room for Lektioner beside the picker (Tailwind's `sm`). */
const BESIDE_FROM = 640;

function expectInFlow(
  facts: Layout,
  where: string,
  width: number,
  // `sideways: false` where the summary line, not the rows, may run past the dialog; `chosen: false` for a row with no teacher yet.
  { sideways = true, chosen = true }: { sideways?: boolean; chosen?: boolean } = {},
) {
  facts.rows.forEach((row, index) => {
    const at = `${where}, row ${index + 1} (${row.text})`;
    if (width >= BESIDE_FROM) {
      expect(row.lessons.left, `${at}: Lektioner stands to the right of the picker`).toBeGreaterThanOrEqual(row.picker.right - EPS);
      expect(row.lessons.top, `${at}: Lektioner stands on the picker's row, not below it`).toBeLessThan(row.picker.bottom);
      expect(Math.abs(row.lessonsLabel.top - row.label.top), `${at}: "Lektioner" stands on the line of "Lärare", however tall the picker is`).toBeLessThanOrEqual(1);
      expect(row.chevron.right - row.chevron.left, `${at}: the arrow keeps its 16 px`).toBeCloseTo(16, 0);
    } else {
      expect(row.lessons.top, `${at}: under ${BESIDE_FROM} px Lektioner goes under the picker`).toBeGreaterThanOrEqual(row.picker.bottom - EPS);
      expect(row.chevron.right - row.chevron.left, `${at}: the arrow keeps its 16 px`).toBeCloseTo(16, 0);
    }
    expect(row.lessons.right - row.lessons.left, `${at}: Lektioner is 5rem wide, so the name keeps the room`).toBeCloseTo(80, 0);
    expect(row.value.top, `${at}: the chosen line starts inside the picker`).toBeGreaterThanOrEqual(row.picker.top - EPS);
    expect(row.value.bottom, `${at}: the chosen line ends inside the picker`).toBeLessThanOrEqual(row.picker.bottom + EPS);
    expect(row.value.right, `${at}: the chosen line stops at the picker's edge`).toBeLessThanOrEqual(row.picker.right + EPS);
    if (chosen) {
      expect(row.parts.length, `${at}: the chosen line has its parts`).toBeGreaterThan(0);
      expect(Math.abs(row.parts[0]!.left - row.value.left), `${at}: the name starts at the picker's left, as a field's text does`).toBeLessThanOrEqual(1);
    }
    for (const part of row.parts) {
      expect(
        part.left >= row.value.left - EPS &&
          part.right <= row.value.right + EPS &&
          part.top >= row.value.top - EPS &&
          part.bottom <= row.value.bottom + EPS,
        `${at}: "${part.text}" is whole inside the picker, not cut at its edge`,
      ).toBe(true);
    }
    expect(row.label.bottom, `${at}: "Lärare" stands above its picker`).toBeLessThanOrEqual(row.picker.top + EPS);
    expect(Math.abs(row.remove.top - row.lessons.top), `${at}: the remove button is level with Lektioner`).toBeLessThanOrEqual(1);
    expect(Math.max(row.picker.right, row.remove.right), `${at}: nothing past the fieldset`).toBeLessThanOrEqual(facts.fieldset.right + EPS);
    const below = facts.rows[index + 1]?.row ?? facts.add;
    expect(row.row.bottom, `${at}: the row ends above what follows it`).toBeLessThanOrEqual(below.top + EPS);
    expect(row.picker.bottom, `${at}: the picker ends above what follows its row`).toBeLessThanOrEqual(below.top + EPS);
  });
  expect(facts.add.bottom, `${where}: the line under the rows is under "Lägg till lärare"`).toBeLessThanOrEqual(facts.line.top + EPS);
  if (sideways) expect(facts.scrollsSideways, `${where}: the dialog does not scroll sideways`).toBe(false);
}

for (const size of VIEWPORTS) {
  test(`Delade lektioner at ${size.name}: a chosen teacher's line stays in its picker, one row or two`, async ({ page, baseURL }) => {
    const { shares, misses } = await openShares(page, baseURL!, size, "Biologi för 7A: 2 lektioner à 60 minuter");
    const pickers = shares.getByRole("combobox");

    // The production report: a teacher without behörighet, over their mål —
    // the longest line the picker shows, three rows in the row's column.
    await choose(page, pickers.nth(0), /^Bo Ek/);
    await expect(pickers.nth(0), "the fixture still makes this the long line").toContainText(/Saknar behörighet.*över mål/);
    const one = await layout(shares);
    expectInFlow(one, "one row", size.width);
    // The line breaks between the chip and the minutes, not before the chip: name and chip share the first row when
    // they fit it, and the minutes are the second (the chip's own box does not take part in the wrap).
    const [name, ...rest] = one.rows[0]!.parts;
    const chip = rest.find((part) => part.text.startsWith("Saknar"))!;
    const minutes = rest.find((part) => part.text.includes("min/v"))!;
    expect(Math.abs(chip.top - name!.top), "the chip stands on the name's row").toBeLessThanOrEqual(4);
    expect(minutes.top, "the minutes stand under them").toBeGreaterThan(chip.bottom - 4);

    // A second row on a two-lesson post: the lead would keep none, so the
    // problem line stands under the add button, which stands under both rows.
    await shares.getByRole("button", { name: "Lägg till lärare" }).click();
    // The new row, before a teacher is chosen: the picker holds a short word, and on a phone it still has the whole
    // row to itself, so Lektioner goes under it and does not squeeze in beside it.
    expectInFlow(await layout(shares), "an added row with no teacher yet", size.width, { chosen: false });
    await choose(page, pickers.nth(1), /^Eva Holm/);
    await expect(shares.locator("[aria-live]")).toContainText("Läraren ovan behåller minst en lektion");
    expectInFlow(await layout(shares), "two rows and a problem", size.width);

    expect(misses, MISSES).toEqual([]);
  });

  test(`Delade lektioner at ${size.name}: a name longer than the picker breaks inside it`, async ({ page, baseURL }) => {
    // The fixture school's names are short. This one is Bo Ek's, renamed in
    // what the stub answers the browser, so his badge and minutes come along:
    // wider than the picker at both sizes, so it has to break to stay inside.
    await page.route(`${STUB_ORIGIN}/**`, async (route) => {
      const response = await route.fetch();
      if (!(response.headers()["content-type"] ?? "").includes("json")) return route.fulfill({ response });
      const body = (await response.text())
        .replaceAll('"firstName":"Bo"', '"firstName":"Maria-Kristina Charlotte"')
        .replaceAll('"lastName":"Ek"', '"lastName":"Lindblom-Johansson Söderström"');
      await route.fulfill({ response, body });
    });
    const { shares, misses } = await openShares(page, baseURL!, size, "Biologi för 7A: 2 lektioner à 60 minuter");
    const picker = shares.getByRole("combobox").nth(0);
    await choose(page, picker, /^Maria-Kristina Charlotte Lindblom-Johansson Söderström/);
    await expect(picker).toContainText(/Saknar behörighet.*över mål/);
    expectInFlow(await layout(shares), "a long name", size.width);

    expect(misses, MISSES).toEqual([]);
  });

  test(`Delade lektioner at ${size.name}: a name of one long word breaks inside the picker`, async ({ page, baseURL }) => {
    // No space or hyphen to break at: 70 characters in a picker that holds
    // about 20. Only overflow-wrap lets it break; without it the name runs
    // out past the picker's edge. The summary line under the rows does not
    // break a word that long (also on the page as it was), so whether the
    // dialog scrolls sideways is not asked here.
    await page.route(`${STUB_ORIGIN}/**`, async (route) => {
      const response = await route.fetch();
      if (!(response.headers()["content-type"] ?? "").includes("json")) return route.fulfill({ response });
      const body = (await response.text()).replaceAll('"firstName":"Bo"', `"firstName":"${"Aabcdefghi".repeat(7)}"`);
      await route.fulfill({ response, body });
    });
    const { shares, misses } = await openShares(page, baseURL!, size, "Biologi för 7A: 2 lektioner à 60 minuter");
    await choose(page, shares.getByRole("combobox").nth(0), /^Aabcdefghi/);
    const facts = await layout(shares);
    expectInFlow(facts, "one long word", size.width, { sideways: false });
    const wordWidth = facts.rows[0]!.parts[0]!.right - facts.rows[0]!.parts[0]!.left;
    expect(wordWidth, "the word is not drawn on one line wider than the picker").toBeLessThan(facts.rows[0]!.picker.right - facts.rows[0]!.picker.left);

    expect(misses, MISSES).toEqual([]);
  });

  test(`Delade lektioner at ${size.name}: on a post of two lengths, Längd stands in the row too`, async ({ page, baseURL }) => {
    const { shares, misses } = await openShares(
      page,
      baseURL!,
      size,
      "Moderna språk för Moderna språk franska 7: 1 lektion à 60 minuter och 1 lektion à 40 minuter",
    );
    await choose(page, shares.getByRole("combobox").nth(0), /^Bo Ek/);
    await choose(page, shares.getByRole("combobox", { name: "Längd" }), /^40 min/);
    const facts = await layout(shares);
    expectInFlow(facts, "two lengths", size.width);
    expect(facts.rows).toHaveLength(1);

    expect(misses, MISSES).toEqual([]);
  });

  test(`Dela i halvklass at ${size.name}: a chosen teacher's line kept to one row leaves the picker 36 px`, async ({ page, baseURL }) => {
    // The other dialog that shows candidateLine. Its pickers sit side by side
    // and cut the line to one row (max-h-6, 24 px), so a growing picker there
    // would stand taller than its neighbour. The picker's content area is one
    // row, 24 px (ui/select.tsx): a value of one row never makes it grow.
    const { dialog, misses } = await openPost(page, baseURL!, size, "Biologi för 7A: 2 lektioner à 60 minuter");
    if (size.width >= 1280) {
      // On the desktop the post dialog's lead teacher is one row too.
      const post = await heights(dialog);
      expect(post, "the post dialog's pickers, each one row, are 36 px").toEqual(
        Object.fromEntries(Object.keys(post).map((id) => [id, 36])),
      );
    }
    await dialog.getByRole("button", { name: "Dela i halvklass …" }).click();
    const halves = await settled(page.getByRole("dialog", { name: /i halvklass/ }));
    const picker = halves.getByRole("combobox", { name: "Lärare i Biologi (valfritt)", exact: true });
    await choose(page, picker, /^Bo Ek/);
    await expect(picker, "the fixture still makes this a line that wraps").toContainText(/Saknar behörighet.*över mål/);
    // The line is cut at its one row: its box is 24 px with overflow hidden, so what does not fit is not drawn past it.
    const cut = await picker.evaluate((element) => {
      const line = element.querySelector("[data-candidate-line]")!;
      return { overflow: getComputedStyle(line).overflowY, height: line.getBoundingClientRect().height };
    });
    expect(cut.overflow, "the chosen line is clipped to its box").toBe("hidden");
    expect(cut.height, "the chosen line's box is one row").toBeLessThanOrEqual(24.5);
    const sizes = await heights(halves);
    expect(Object.keys(sizes).length, "the halves dialog's pickers").toBeGreaterThan(2);
    expect(sizes, "every picker in the halves dialog is 36 px, the chosen teacher's too").toEqual(
      Object.fromEntries(Object.keys(sizes).map((id) => [id, 36])),
    );

    expect(misses, MISSES).toEqual([]);
  });
}

/** Each picker's height in a dialog, by its id, to the half pixel. */
function heights(dialog: Locator) {
  return dialog.evaluate((element) =>
    Object.fromEntries(
      [...element.querySelectorAll("button[role=combobox]")].map((picker) => [
        picker.id,
        Math.round(picker.getBoundingClientRect().height * 2) / 2,
      ]),
    ),
  );
}
