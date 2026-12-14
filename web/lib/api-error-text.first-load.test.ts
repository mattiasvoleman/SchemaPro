import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The sentences a refused write is told with (lib/api-error-text.ts, lib/problem-sentences.ts and lib/validation-problems.ts) are
 * not in a route's first load: lib/api.ts, which every page loads, names its one constant from lib/network-failure.ts, and the pages that need the sentences fetch them
 * (lib/use-api-error-text.ts). api-error-text.contract.test.ts reads api.ts for a `from "@/lib/api-error-text"`; that is one spelling of the import. This walks what the files import, whatever the
 * spelling (a side-effect import, a re-export, a relative path, another quote), through every file between, which is how the sentences come back by a module api.ts reaches.
 */
const ROOT = resolve(__dirname, "..");
const SENTENCES = ["lib/api-error-text.ts", "lib/problem-sentences.ts", "lib/validation-problems.ts"].map((path) => join(ROOT, path));
/** The table of codes, about 3,3 KB gzipped: fetched by lib/problem-code-loader.ts and by nothing that imports it (K2d). */
const TABLE = join(ROOT, "lib/problem-codes.ts");

const resolveImport = (from: string, specifier: string): string | null => {
  const base = specifier.startsWith("@/") ? join(ROOT, specifier.slice(2)) : specifier.startsWith(".") ? resolve(dirname(from), specifier) : null;
  if (base === null) return null;
  return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((path) => /\.tsx?$/.test(path) && existsSync(path)) ?? null;
};

/** The comments are not code: a sentence that names the module in a comment is no import. */
const withoutComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");

// `import "x"`, `import x from "x"`, `import { a } from "x"`, `export { a } from "x"`, `export * from "x"`, in either quote. `import type` and `export type` are erased; so is an import of only `type` names.
// `import("x")` is not matched on purpose: it is a fetch on request, the one way the sentences are meant to come.
const IMPORT = /(?:^|[\n;])\s*(import|export)\s+(type\s+)?([^;"']*?)\s*(?:from\s*)?["']([^"']+)["']\s*;?/g;
const staticImportsOf = (file: string): string[] => {
  const found: string[] = [];
  for (const match of withoutComments(readFileSync(file, "utf8")).matchAll(IMPORT)) {
    const [text, keyword, typeOnly, clause, specifier] = match;
    if (typeOnly || !specifier) continue;
    if (keyword === "export" && !/\bfrom\b/.test(text)) continue;
    const names = /\{([^}]*)\}/.exec(clause ?? "")?.[1]?.split(",").map((name) => name.trim()).filter(Boolean);
    if (names && names.length > 0 && names.every((name) => name.startsWith("type "))) continue;
    const path = resolveImport(file, specifier);
    if (path) found.push(path);
  }
  return found;
};

/** The files a module takes with it, and for each the file that took it. */
function reachFrom(entry: string): Map<string, string | null> {
  const via = new Map<string, string | null>([[entry, null]]);
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop()!;
    for (const next of staticImportsOf(file)) {
      if (via.has(next)) continue;
      via.set(next, file);
      stack.push(next);
    }
  }
  return via;
}
const chainTo = (via: Map<string, string | null>, file: string): string => {
  const chain: string[] = [];
  for (let at: string | null | undefined = file; at; at = via.get(at)) chain.unshift(at.slice(ROOT.length + 1));
  return chain.join(" -> ");
};
const sentencesTaken = (entry: string) => {
  const via = reachFrom(join(ROOT, entry));
  return SENTENCES.filter((path) => via.has(path)).map((path) => chainTo(via, path));
};

describe("the sentences of a refusal are not in a route's first load (E8)", () => {
  it("is able to see them: a module that imports lib/api-error-text.ts reaches what it speaks from", () => {
    // Without this a walk that found nothing anywhere (a pattern that matches no import) would pass the three below.
    const taken = sentencesTaken("lib/leave-errors.ts");
    expect(taken.map((chain) => chain.split(" -> ").pop())).toEqual(expect.arrayContaining(["lib/api-error-text.ts", "lib/problem-sentences.ts", "lib/validation-problems.ts"]));
  });

  it("is able to read the spellings of an import: a side-effect import, a re-export and a relative path are followed, a type import is not", () => {
    const via = reachFrom(join(ROOT, "lib/api-error-text.ts"));
    expect(via.has(join(ROOT, "lib/problem-sentences.ts"))).toBe(true);
    expect(via.has(join(ROOT, "lib/validation-problems.ts"))).toBe(true);
    // problem-sentences.ts takes `type ProblemLookup` from api-error-text.ts and nothing back: a cycle of values would be a cycle in the walk too, which ends.
    expect(staticImportsOf(join(ROOT, "lib/problem-sentences.ts"))).not.toContain(join(ROOT, "lib/api-error-text.ts"));
  });

  it("does not come with lib/api.ts, which every page loads, by any file it takes", () => {
    expect(sentencesTaken("lib/api.ts")).toEqual([]);
  });

  it("imports the table of codes statically nowhere, so that no route carries it and the build holds one copy (K2d)", () => {
    const sources = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        if (entry.name === "node_modules" || entry.name.startsWith(".") || entry.name === "__fixtures__") return [];
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return sources(path);
        return /\.tsx?$/.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name) ? [path] : [];
      });
    const files = ["app", "components", "lib", "utils", "i18n"].flatMap((root) => sources(join(ROOT, root)));
    // A walk that found nothing, or read no imports, would pass.
    expect(files.length).toBeGreaterThan(500);
    expect(files.filter((file) => staticImportsOf(file).includes(join(ROOT, "lib/problem-code-loader.ts"))).length).toBeGreaterThan(3);
    expect(files.filter((file) => staticImportsOf(file).includes(TABLE)).map((file) => relative(ROOT, file))).toEqual([]);
    // The one way in: the loader's import on request.
    expect(readFileSync(join(ROOT, "lib/problem-code-loader.ts"), "utf8")).toMatch(/import\("@\/lib\/problem-codes"\)/);
  });

  it("does not come with the hook that fetches it: the hook takes only the type of the lookup", () => {
    expect(sentencesTaken("lib/use-api-error-text.ts")).toEqual([]);
  });

  it("does not come with /admin/timetable's page, by any file it takes statically (a lazy import is a fetch, and is the way they come)", () => {
    expect(sentencesTaken("app/[locale]/(app)/admin/timetable/page.tsx")).toEqual([]);
  });
});
