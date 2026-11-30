import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * What the specs of round-trip.ts read from outside src/ is in Stryker's sandbox.
 *
 * They import round-trip.ts, so a night's slice that mutates that file runs them, and Stryker copies only what stryker.conf.json's
 * ignorePatterns let through. round-trip.spec.ts reads the guide and the Dockerfile by name; a file the list does not name ends in ENOENT in the first test run,
 * before one mutant is tried, and the slice is red (src/stryker-sandbox-imports.spec.ts holds only what a spec imports, and a file a spec reads is not
 * found there). Found by running the spec in a sandbox made from the list: its last test ended in ENOENT on `Dockerfile`.
 *
 * This spec imports nothing from src, so no Stryker slice runs it; it is for the ordinary run.
 */
const ROOT = join(__dirname, '../..');

const config = JSON.parse(readFileSync(join(ROOT, 'stryker.conf.json'), 'utf8')) as { ignorePatterns: string[] };
const allowed = config.ignorePatterns.filter((pattern) => pattern.startsWith('!')).map((pattern) => pattern.slice(1).replace(/\\([[\]])/g, '$1'));
const inSandbox = (path: string): boolean => allowed.some((entry) => (entry.endsWith('/**') ? path.startsWith(entry.slice(0, -2)) : entry === path));

describe('what the specs of round-trip.ts read from outside src/', () => {
  const specs = readdirSync(__dirname).filter((name) => /^round-trip.*\.spec\.ts$/.test(name) && name !== __filename.split('/').pop());
  const reads = specs.flatMap((name) =>
    [...readFileSync(join(__dirname, name), 'utf8').matchAll(/\bread\('([^']+)'\)/g)].map((match) => match[1]!).filter((path) => !path.startsWith('src/')),
  );

  it('finds what the spec reads (the pattern is not vacuous)', () => {
    expect(reads).toEqual(expect.arrayContaining(['docs/DEPLOYMENT.md', 'Dockerfile']));
  });

  it.each([...new Set(reads)])('has %s in the sandbox', (path) => {
    expect(inSandbox(path)).toBe(true);
  });
});
