import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/*
 * Every package with a lockfile refuses to resolve a version published less than seven days ago (`min-release-age=7` in the .npmrc beside its package.json; docs/DEPLOYMENT.md §10).
 *
 * The packages are found by looking for lockfiles and not named here, so that a new one cannot come in without the rule. npm reads the .npmrc of the package it works in and
 * not of a folder above it, so each needs its own.
 *
 * It reads files and imports nothing from src/, so no Stryker slice runs it.
 */
const ROOT = join(__dirname, '..');
const DAYS = 7;
/** Folders whose lockfiles are somebody else's or a build's copy: a dependency's own, what a build wrote. Folders whose name starts with a dot are left out as well (.git, .claude). */
const NOT_OURS = new Set(['node_modules', 'dist', 'coverage', 'Pods', 'build']);

function packagesIn(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const here = entries.some((entry) => entry.name === 'package-lock.json' || entry.name === 'npm-shrinkwrap.json') ? [relative(ROOT, dir)] : [];
  return here.concat(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !NOT_OURS.has(entry.name))
      .flatMap((entry) => packagesIn(join(dir, entry.name))),
  );
}

/** The settings of an .npmrc, the way npm reads them: `key=value` lines, `#` and `;` comments, the last line of a key wins, a key may be quoted, and what follows a `[section]` line is another key. */
function settingsOf(file: string): Map<string, string> {
  const settings = new Map<string, string>();
  let section = '';
  for (const line of readFileSync(file, 'utf8').split(/[\r\n]+/)) {
    const text = line.trim();
    if (text === '' || text.startsWith('#') || text.startsWith(';')) continue;
    const header = /^\[([^\]]*)\]$/.exec(text);
    if (header) {
      section = `${header[1]}.`;
      continue;
    }
    const equals = text.indexOf('=');
    const key = (equals < 0 ? text : text.slice(0, equals)).trim().replace(/^(["'])(.*)\1$/, '$2');
    settings.set(section + key, equals < 0 ? 'true' : text.slice(equals + 1).trim());
  }
  return settings;
}

const PACKAGES = packagesIn(ROOT);

describe('the seven days a new version waits', () => {
  it('finds the packages by their lockfiles (the checks below are not vacuous)', () => {
    expect(PACKAGES).toEqual(expect.arrayContaining(['', 'web', 'mobile']));
  });

  describe.each(PACKAGES.map((dir) => [dir === '' ? '(the root)' : dir, dir]))('%s', (_name, dir) => {
    const file = join(ROOT, dir, '.npmrc');

    it(`has min-release-age of ${DAYS} or more in the .npmrc beside its lockfile`, () => {
      expect(existsSync(file)).toBe(true);
      const age = Number(settingsOf(file).get('min-release-age'));
      expect(age).toBeGreaterThanOrEqual(DAYS);
    });

    // A committed exception would outlive the fix it was made for: an urgent one is a flag on one command (docs/DEPLOYMENT.md §10). `before` would override the age.
    it('lifts the rule for no package and sets no date in its stead', () => {
      expect([...settingsOf(file).keys()].filter((key) => /^(min-release-age-exclude(\[\])?|before)$/.test(key))).toEqual([]);
    });
  });
});
