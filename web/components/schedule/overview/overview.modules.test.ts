import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The overview is ONE lazy module (E8). A bundle gate measures what the route's first load names and says nothing of which import did it, nor of a second lazy piece that took its
 * own copy of what the overview carries (the chunker copies a module that two lazy pieces share): these walk the imports, as lib/placement-drag-tools.test.ts does for the
 * placements page.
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

const OVERVIEW = ["components/schedule/overview/overview.tsx", "components/schedule/overview/overview-model.ts"];
/** What a lazy piece beside the overview carries, and the overview must not carry a second copy of: the grid, the drag tools, the dialogs, the exports. */
const OTHER_LAZY = ["components/schedule/timetable-grid.tsx", "lib/placement-drag-tools.ts", "lib/placement-mirror.ts", "components/schedule/versions-dialog.tsx", "components/schedule/swap-dialog.tsx", "lib/pdf.ts", "lib/conflict-rows.ts"];

describe("what the page loads in its first paint", () => {
  const page = join(ROOT, "app/[locale]/(app)/admin/timetable/page.tsx");
  const first = rel(graphOf(page));

  it("does not take the overview or its model: they come with the module that is fetched when the view is shown", () => {
    for (const piece of OVERVIEW) expect(first, piece).not.toContain(piece);
  });

  it("walks the imports at all (a walk that found nothing would pass the test above)", () => {
    expect(first).toContain("lib/day-lanes.ts");
    expect(first).toContain("components/schedule/timetable-grid.tsx");
    expect(first.length).toBeGreaterThan(50);
  });

  it("fetches the overview in one request: the page's one dynamic import that reaches the model", () => {
    const requested = new Set<string>();
    for (const file of graphOf(page)) for (const target of dynamicImportsOf(file)) requested.add(target);
    expect(rel(requested)).toContain("components/schedule/overview/overview.tsx");
    const reaching = [...requested].filter((target) => graphOf(target).has(join(ROOT, "components/schedule/overview/overview-model.ts")));
    expect(rel(reaching)).toEqual(["components/schedule/overview/overview.tsx"]);
  });
});

describe("what the overview carries", () => {
  const loaded = rel(graphOf(join(ROOT, "components/schedule/overview/overview.tsx")));

  it("takes the model and the board's own lane rule, and nothing of the other lazy pieces: none of them could be shared with it", () => {
    expect(loaded).toContain("components/schedule/overview/overview-model.ts");
    expect(loaded).toContain("lib/day-lanes.ts");
    for (const piece of OTHER_LAZY) expect(loaded, piece).not.toContain(piece);
  });

  it("asks for nothing on request: it is the end of its own chain", () => {
    for (const file of graphOf(join(ROOT, "components/schedule/overview/overview.tsx"))) {
      if (file.includes("/components/schedule/overview/")) expect(dynamicImportsOf(file), file.slice(ROOT.length + 1)).toEqual([]);
    }
  });
});
