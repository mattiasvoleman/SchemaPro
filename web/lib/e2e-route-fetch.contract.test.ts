import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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

/** Any `.fetch` (also `r.fetch(`, `route\n.fetch(`, `route.fetch.call(route)`): the handler's parameter is not always called `route`. */
const FETCH = /\.\s*fetch\b/;
/** The hook is held to the top level of the file (column 0), where it covers every test; one inside a `test.describe` is indented and covers that block only. */
const UNROUTE_HOOK = /^test\.afterEach\(\s*async\s*\(\s*\{\s*page\s*\}\s*\)\s*=>\s*\{[^}]*\bpage\.unrouteAll\(\s*\{\s*behavior:\s*"ignoreErrors"\s*\}\s*\)/m;
/** A route on a context (`context.route(`, `page.context().route(`) is not reached by `page.unrouteAll`. */
const CONTEXT_ROUTE = /\b(?:context|browserContext)\s*\.\s*route\s*\(|\.context\(\)\s*\.\s*route\s*\(/;

/** The file's text without comments, so that a hook or a call that is only written about in a comment counts for nothing. A `//` or `/*` is a comment when it starts the line or follows a space (not in `http://`, nor in a route glob that has a star and a slash). */
const read = (path: string): string => readFileSync(path, "utf8").replace(/(^|\s)\/\*[\s\S]*?\*\//g, "$1").replace(/(^|\s)\/\/.*$/gm, "$1");

/** The modules a file imports from the e2e folder by a relative path (`from "…"` or `import("…")`, either quote), as absolute paths of existing files: x.ts, x.tsx, x/index.ts, and x.js read as x.ts. */
const importsOf = (path: string, text: string): string[] =>
  [...text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].flatMap((match) => {
    const base = join(dirname(path), match[1]!.replace(/\.js$/, ""));
    return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")].filter((target) => existsSync(target) && statSync(target).isFile());
  });

/** Whether a file calls `.fetch`, or imports a module that reaches one. */
const reachesFetch = (path: string, seen: Set<string> = new Set()): boolean => {
  if (seen.has(path)) return false;
  seen.add(path);
  const text = read(path);
  return FETCH.test(text) || importsOf(path, text).some((target) => reachesFetch(target, seen));
};

/** Every file under a folder, subfolders too: Playwright's testDir takes a spec in a subfolder as well. */
const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });

const specs = filesUnder(E2E).filter((path) => path.endsWith(".spec.ts"));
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

  it("puts no route on a context: page.unrouteAll does not reach it", () => {
    const onContext = filesUnder(E2E)
      .filter((path) => path.endsWith(".ts"))
      .filter((path) => CONTEXT_ROUTE.test(read(path)))
      .map((path) => path.slice(E2E.length + 1));
    expect(onContext).toEqual([]);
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
    // A hook inside a describe block covers that block only, and one that is only written about in a comment is no hook.
    expect(`test.describe("a", () => {\n  test.afterEach(async ({ page }) => {\n    await page.unrouteAll({ behavior: "ignoreErrors" });\n  });\n});`).not.toMatch(UNROUTE_HOOK);
    // A hook on one test only is no hook for the file.
    expect(`test("a", async ({ page }) => {\n  await page.unrouteAll({ behavior: "ignoreErrors" });\n});`).not.toMatch(UNROUTE_HOOK);
  });
});
