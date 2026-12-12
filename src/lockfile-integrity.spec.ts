import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Every package the three lock files install has the npm registry's address and a sha512 checksum.
 *
 * `npm ci` holds a package it downloads to the checksum in the lock file. An entry without one is installed whatever the registry answers with, and nothing says so: npm does
 * not warn, `npm audit` reads versions alone, and the lock file looks the same in a diff. Until 2026-12-01, 268 of the 888 packages in mobile/package-lock.json had neither
 * an address nor a checksum. How they came to have none is not known. This holds all three files, so that the next one is seen in the pull request that brings it.
 *
 * The address is held to the whole form of the registry's own: https://registry.npmjs.org/<name>/-/<name without scope>-<version>.tgz, with the entry's own name (an alias, such
 * as @jest/react-is-18, is installed from another package's archive and says so) or else the package's, and the entry's own version. A `resolved` on another host, or the
 * archive of another version than the entry says, is the kind of change this is for (g609 L-3).
 *
 * Left out are the links to the repository's own packages (`link`) and what is packed inside another package (`inBundle`), which have no archive of their own.
 *
 * It reads files and imports nothing from src/, so no Stryker slice runs it.
 */
interface LockEntry {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  inBundle?: boolean;
}

const ROOT = join(__dirname, '..');

/** The name of the package an entry installs: its own (an alias) or the last one in its path. */
const nameOf = (path: string, entry: LockEntry): string => entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);

/** The registry's address of an archive. */
const archiveOf = (name: string, version: string): string => `https://registry.npmjs.org/${name}/-/${name.slice(name.lastIndexOf('/') + 1)}-${version}.tgz`;

describe.each(['package-lock.json', 'web/package-lock.json', 'mobile/package-lock.json'])('%s', (file) => {
  const { packages } = JSON.parse(readFileSync(join(ROOT, file), 'utf8')) as { packages: Record<string, LockEntry> };
  const installed = Object.entries(packages).filter(([path, entry]) => path.includes('node_modules/') && !entry.link && !entry.inBundle);

  it('is a lock file with packages in it (the check below is not vacuous)', () => {
    expect(installed.length).toBeGreaterThan(300);
  });

  it('has the address in npm’s registry of every package, the archive of its own name and version', () => {
    expect(
      installed
        .filter(([path, entry]) => entry.resolved !== archiveOf(nameOf(path, entry), entry.version ?? ''))
        .map(([path, entry]) => `${path} ${entry.version} ${entry.resolved}`),
    ).toEqual([]);
  });

  it('has the sha512 checksum of every package', () => {
    expect(installed.filter(([, entry]) => !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity ?? '')).map(([path, entry]) => `${path} ${entry.version}`)).toEqual([]);
  });
});
