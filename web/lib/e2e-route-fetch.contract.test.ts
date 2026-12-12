import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A smoke spec whose route handler calls `route.fetch()` must unroute at the end of each test.
 *
 * A handler still waiting on the stub when the test ends is not stopped with the test: it fails after it, with `route.fetch: Test ended`, and Playwright reports that as an error that belongs to
 * no test. All 507 tests passed in the run of main at be5524a62 and the Web job was red on that one error (placement-block-week.smoke.spec.ts, the board route rewritten on its way to the page).
 * Playwright's own remedy is `await page.unrouteAll({ behavior: "ignoreErrors" })` before the end of the test, which drops the routes and lets a handler in flight fail unseen. A hook does it for
 * every test of the file, whatever the test did with `page.route`.
 *
 * The files are read as text: a Playwright spec cannot be loaded by vitest. A spec is held to this when it calls `route.fetch(` itself or imports a helper that does (timetable-world.ts routes the
 * 800-lesson world of three specs through one), and a helper that imports such a helper is followed the same way.
 */
const E2E = join(__dirname, "..", "e2e");

const FETCH = /\broute\.fetch\(/;
const UNROUTE_HOOK = /test\.afterEach\(\s*async\s*\(\s*\{\s*page\s*\}\s*\)\s*=>\s*\{[^}]*\bpage\.unrouteAll\(\s*\{\s*behavior:\s*"ignoreErrors"\s*\}\s*\)/;

const read = (path: string): string => readFileSync(path, "utf8");

/** The modules a file imports from the e2e folder by a relative path, as absolute paths of existing .ts files. */
const importsOf = (path: string, text: string): string[] =>
  [...text.matchAll(/\bfrom\s+"(\.{1,2}\/[^"]+)"/g)]
    .map((match) => join(dirname(path), `${match[1]}.ts`))
    .filter((target) => existsSync(target));

/** Whether a file calls `route.fetch(`, or imports a module that reaches one. */
const reachesFetch = (path: string, seen: Set<string> = new Set()): boolean => {
  if (seen.has(path)) return false;
  seen.add(path);
  const text = read(path);
  return FETCH.test(text) || importsOf(path, text).some((target) => reachesFetch(target, seen));
};

const specs = readdirSync(E2E)
  .filter((name) => name.endsWith(".spec.ts"))
  .map((name) => join(E2E, name));
const held = specs.filter((path) => reachesFetch(path));

describe("the smoke specs that fetch inside a route", () => {
  it("are found (the check below is not vacuous)", () => {
    expect(held.length).toBeGreaterThanOrEqual(19);
    const names = held.map((path) => path.slice(E2E.length + 1));
    // One that calls route.fetch itself, and one that reaches it only through timetable-world.ts.
    expect(names).toEqual(expect.arrayContaining(["placement-block-week.smoke.spec.ts", "timetable-overview.smoke.spec.ts"]));
  });

  it.each(held.map((path) => [path.slice(E2E.length + 1), path] as const))("%s unroutes at the end of each test", (_name, path) => {
    expect(read(path)).toMatch(UNROUTE_HOOK);
  });
});

describe("the hook this holds the specs to", () => {
  it("is the one the specs have, and not a lookalike", () => {
    const hook = `test.afterEach(async ({ page }) => {\n  await page.unrouteAll({ behavior: "ignoreErrors" });\n});`;
    expect(hook).toMatch(UNROUTE_HOOK);
    // Without the option the call waits for the handler in flight, and fails with it.
    expect(`test.afterEach(async ({ page }) => {\n  await page.unrouteAll();\n});`).not.toMatch(UNROUTE_HOOK);
    // Awaited for the routes that stay (the default), not for the ones in flight.
    expect(`test.afterEach(async ({ page }) => {\n  await page.unrouteAll({ behavior: "wait" });\n});`).not.toMatch(UNROUTE_HOOK);
    // A hook on one test only is no hook for the file.
    expect(`test("a", async ({ page }) => {\n  await page.unrouteAll({ behavior: "ignoreErrors" });\n});`).not.toMatch(UNROUTE_HOOK);
  });
});
