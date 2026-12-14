import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pristine } from '../test/utils/pristine-source';

/*
 * A spec that parses source reads the originals (test/utils/pristine-source.ts): in Stryker's sandbox the sliced files are instrumented, and a reader of them finds other code than the repository's,
 * which ends the nightly slice in its first test run (problems.spec.ts, slice 11, 2026-12-13).
 *
 * WHAT THIS DOES NOT SEE: a spec that reads a source file as plain text, without parsing it (import-body-door.pipe.spec.ts and suggestions-contract.spec.ts, which both go through `pristine` too).
 *
 * This spec imports nothing from src, so no Stryker slice runs it; it is for the ordinary run.
 */
const SRC = __dirname;

const specs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return specs(path);
    return path.endsWith('.spec.ts') && path !== __filename ? [path] : [];
  });

describe('the specs that parse source', () => {
  it('read it through pristine, so that a mutation run reads the repository and not the instrumented copy', () => {
    const parsing = specs(SRC)
      .map((path) => ({ path: relative(SRC, path), text: readFileSync(path, 'utf8') }))
      .filter((spec) => spec.text.includes('createSourceFile('));
    // The readers there are today: the guard must not pass by finding none.
    expect(parsing.length).toBeGreaterThanOrEqual(9);
    expect(parsing.filter((spec) => !/from '(?:\.\.\/)+test\/utils\/pristine-source';/.test(spec.text) || !/\bpristine\(join\(/.test(spec.text)).map((spec) => spec.path)).toEqual([]);
  });
});

describe('pristine', () => {
  it('takes a path in a sandbox to the same path in the repository, and leaves another as it is', () => {
    expect(pristine('/repo/.stryker-tmp/sandbox-06oPl8/src/common')).toBe('/repo/src/common');
    expect(pristine('/repo/.stryker-tmp/sandbox-06oPl8')).toBe('/repo');
    expect(pristine('/repo/src/common')).toBe('/repo/src/common');
    expect(pristine('/repo/.stryker-tmp/reports')).toBe('/repo/.stryker-tmp/reports');
  });
});
