import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The view beside the board is ONE lazy module (E8). The page has 632 B of its budget left, so what it carries must stay out of the route's first load, and it must not take a
 * copy of what another lazy piece carries (the chunker copies a module that two lazy pieces share). These walk the imports, as the overview's own walk does.
 */
const ROOT = resolve(__dirname, "../../..");
const resolveImport = (from: string, specifier: string): string | null => {
  const base = specifier.startsWith("@/") ? join(ROOT, specifier.slice(2)) : specifier.startsWith(".") ? resolve(dirname(from), specifier) : null;
  if (base === null) return null;
  return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((path) => existsSync(path)) ?? null;
};
const IMPORT = /(?:^|\n)\s*(import|export)\s+(type\s+)?([^;]*?)\s*from\s*["']([^"']+)["']/g;
const staticImportsOf = (file: string): string[] => {
  const found: string[] = [];
  for (const [, , typeOnly, clause, specifier] of readFileSync(file, "utf8").matchAll(IMPORT)) {
    if (typeOnly || !specifier) continue;
    const named = /\{([^}]*)\}/.exec(clause ?? "")?.[1]?.split(",").map((name) => name.trim()).filter(Boolean);
    if (named && named.length > 0 && named.every((name) => name.startsWith("type "))) continue;
    const path = resolveImport(file, specifier);
    if (path) found.push(path);
  }
  return found;
};
const graphOf = (entry: string): Set<string> => {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const next of staticImportsOf(file)) walk(next);
  };
  walk(entry);
  return seen;
};
const rel = (paths: Iterable<string>) => [...paths].map((path) => path.slice(ROOT.length + 1)).sort();
const dynamicImportsOf = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].flatMap(([, specifier]) => resolveImport(file, specifier!) ?? []);

const BESIDE = ["components/schedule/beside/beside.tsx", "components/schedule/beside/beside-model.ts"];
/** What a lazy piece beside this one carries, and this one must not carry a second copy of. The grid is not among them: the page has it in its first load, and this one only refers to it. */
const OTHER_LAZY = [
  "components/schedule/overview/overview.tsx",
  "components/schedule/overview/overview-model.ts",
  "lib/placement-drag-tools.ts",
  "lib/placement-mirror.ts",
  "components/schedule/versions-dialog.tsx",
  "components/schedule/swap-dialog.tsx",
  "lib/pdf.ts",
  "lib/conflict-rows.ts",
];

describe("what the page loads in its first paint", () => {
  const page = join(ROOT, "app/[locale]/(app)/admin/timetable/page.tsx");
  const first = rel(graphOf(page));

  it("does not take the view beside the board or its model: they come with the module that is fetched when a lesson is shown beside the board", () => {
    for (const piece of BESIDE) expect(first, piece).not.toContain(piece);
  });

  it("walks the imports at all, and the grid the module draws with is among them (a walk that found nothing would pass the test above)", () => {
    expect(first).toContain("components/schedule/timetable-grid.tsx");
    expect(first.length).toBeGreaterThan(50);
  });

  it("fetches the view in one request: the page's one dynamic import that reaches the model", () => {
    const requested = new Set<string>();
    for (const file of graphOf(page)) for (const target of dynamicImportsOf(file)) requested.add(target);
    expect(rel(requested)).toContain("components/schedule/beside/beside.tsx");
    const reaching = [...requested].filter((target) => graphOf(target).has(join(ROOT, "components/schedule/beside/beside-model.ts")));
    expect(rel(reaching)).toEqual(["components/schedule/beside/beside.tsx"]);
  });
});

describe("what the view beside the board carries", () => {
  const loaded = rel(graphOf(join(ROOT, "components/schedule/beside/beside.tsx")));

  it("takes its model and the grid it draws with, and nothing of the other lazy pieces: none of them could be shared with it", () => {
    expect(loaded).toContain("components/schedule/beside/beside-model.ts");
    expect(loaded).toContain("components/schedule/timetable-grid.tsx");
    for (const piece of OTHER_LAZY) expect(loaded, piece).not.toContain(piece);
  });

  it("asks for nothing on request: the grid's own lazy layers are the grid's, and this module has none", () => {
    for (const file of graphOf(join(ROOT, "components/schedule/beside/beside.tsx"))) {
      if (file.includes("/components/schedule/beside/")) expect(dynamicImportsOf(file), file.slice(ROOT.length + 1)).toEqual([]);
    }
  });
});
