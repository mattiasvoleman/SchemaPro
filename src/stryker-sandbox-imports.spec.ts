import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/*
 * What a spec imports from outside src/ is in Stryker's sandbox.
 *
 * Stryker copies only what stryker.conf.json's ignorePatterns let through, and runs the specs that import a file the slice mutates. A
 * spec that imports a file outside src/ (a script, the web's copy of a table) that the list does not name ends in "Cannot find module"
 * in the first test run, before one mutant is tried, and the slice it was dealt to is red (slice 12, 2026-11-28, was ENOENT on a file a
 * spec read; operator/new-school-state.spec.ts was the next, found by reading). A file a spec only reads is not found here, since
 * where a path is read is not written the way an import is: `npx stryker run --dryRunOnly` names it.
 *
 * This spec imports nothing from src, so no Stryker slice runs it; it is for the ordinary run.
 */
const ROOT = join(__dirname, '..');
const SRC = join(ROOT, 'src');

/** The paths the list lets through by name, and the directories it lets through whole (`dir/**`). A bracket in a pattern is escaped. */
const config = JSON.parse(readFileSync(join(ROOT, 'stryker.conf.json'), 'utf8')) as { ignorePatterns: string[] };
const allowed = config.ignorePatterns.filter((pattern) => pattern.startsWith('!')).map((pattern) => pattern.slice(1).replace(/\\([[\]])/g, '$1'));
const inSandbox = (path: string): boolean => allowed.some((entry) => (entry.endsWith('/**') ? path.startsWith(entry.slice(0, -2)) : entry === path));

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });

/** The file a relative specifier names from a file, with the endings a TypeScript import leaves off; null if there is none. */
const resolved = (from: string, specifier: string): string | null => {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && !readdirSafe(candidate)) return candidate;
  }
  return null;
};
const readdirSafe = (path: string): boolean => {
  try {
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
};

const RELATIVE_IMPORT = /\b(?:from|import|require\()\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

/** Every file outside src/ that a file imports, and that those import in their turn (the ones that lie in src/ are all in the sandbox). */
const outsideSrc = (start: string, seen = new Set<string>()): Set<string> => {
  const text = readFileSync(start, 'utf8');
  for (const [, specifier] of text.matchAll(RELATIVE_IMPORT)) {
    const target = resolved(start, specifier!);
    if (target === null || target.startsWith(SRC) || seen.has(target)) continue;
    seen.add(target);
    outsideSrc(target, seen);
  }
  return seen;
};

describe('what a spec imports from outside src/', () => {
  const imported = new Map<string, string[]>();
  for (const spec of files(SRC).filter((path) => path.endsWith('.spec.ts') && path !== __filename)) {
    for (const target of outsideSrc(spec)) {
      const name = relative(ROOT, target);
      imported.set(name, [...(imported.get(name) ?? []), relative(SRC, spec)]);
    }
  }

  it('finds the imports that cross out of src/ (the pattern is not vacuous)', () => {
    expect([...imported.keys()]).toEqual(
      expect.arrayContaining(['web/lib/admin-areas.ts', 'scripts/test/generate-rls-area-matrix.ts', 'web/lib/suggestion-types.ts', 'scripts/operator/new-school.ts']),
    );
  });

  it('has every one of them in the sandbox, with the specs that import it named when one is not', () => {
    const missing = [...imported].filter(([name]) => !inSandbox(name)).map(([name, specs]) => `${name} (imported by ${specs.join(', ')})`);
    expect(missing).toEqual([]);
  });
});
