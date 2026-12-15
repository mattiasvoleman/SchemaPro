import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pristine } from '../test/utils/pristine-source';

/*
 * A spec that parses source reads the originals (test/utils/pristine-source.ts): in Stryker's sandbox the sliced files are instrumented, and a reader of them finds other code than the repository's,
 * which ends the nightly slice in its first test run (problems.spec.ts, slice 11, 2026-12-13).
 *
 * WHAT THIS DOES NOT SEE: a spec that reads a source file as plain text, without parsing it. Such a spec goes through `pristine` too when a slice can run it (it imports the gateway) and it
 * reads a file a slice mutates (import-body-door.pipe.spec.ts, suggestions-contract.spec.ts and suggestions.spec.ts do); a rule for every read of a `.ts` file would name a dozen specs that
 * read the web's or the app's files, so it is not held here (review g749, F2).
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
    // A spec that parses a string it made itself reads no file, and needs nothing.
    const parsing = specs(SRC)
      .map((path) => ({ path: relative(SRC, path), text: readFileSync(path, 'utf8') }))
      .filter((spec) => spec.text.includes('createSourceFile(') && /\breaddirSync\(|\breadFileSync\(/.test(spec.text));
    // The readers there are today: the guard must not pass by finding none.
    expect(parsing.length).toBeGreaterThanOrEqual(9);
    const offenders = parsing
      .filter((spec) => !/from '(?:\.\.\/|\.\/)+test\/utils\/pristine-source';/.test(spec.text) || !/\bpristine\(/.test(spec.text))
      .map((spec) => {
        const line = spec.text.slice(0, spec.text.indexOf('createSourceFile(')).split('\n').length;
        return `src/${spec.path}:${line} parses source and does not read it through pristine(): import { pristine } from test/utils/pristine-source and wrap the path or its root, as in pristine(join(__dirname, 'x.ts')) (why: src/stryker-source-readers.spec.ts)`;
      });
    expect(offenders).toEqual([]);
  });
});

describe('pristine', () => {
  it('takes a path in a sandbox to the same path in the repository, and leaves another as it is', () => {
    expect(pristine('/repo/.stryker-tmp/sandbox-06oPl8/src/common')).toBe('/repo/src/common');
    expect(pristine('/repo/.stryker-tmp/sandbox-06oPl8')).toBe('/repo');
    expect(pristine('/repo/src/common')).toBe('/repo/src/common');
    expect(pristine('/repo/.stryker-tmp/reports')).toBe('/repo/.stryker-tmp/reports');
  });

  it('names the directory stryker.conf.json keeps its sandboxes in, and Stryker does not work in place', () => {
    const conf = JSON.parse(readFileSync(join(__dirname, '..', 'stryker.conf.json'), 'utf8')) as { tempDirName?: string; inPlace?: boolean };
    // Stryker makes <cwd>/<tempDirName>/sandbox-XXXXXX. In place there is no sandbox: the originals are overwritten with the instrumented files, and there is no path to go back by.
    expect(conf.inPlace ?? false).toBe(false);
    expect(pristine(join('/repo', conf.tempDirName ?? '.stryker-tmp', 'sandbox-aB3dE9', 'src'))).toBe('/repo/src');
  });
});
