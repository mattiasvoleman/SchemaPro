import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * THE RLS SUITE'S SECTIONS HAVE ONE NUMBER EACH (omgång 15, E9, the indexes under a lesson's teachers, classes and pupils).
 *
 * rls-policies.sql (as the API's role) and rls-owner-checks.sql (as the owner) are numbered across both files: a section of
 * the one that shares a number with a section of the other says so with an `o` (600 and 600o). A section that takes a number
 * the other file already holds, with no `o`, makes two notices read `ut 603:` and a failed check named "603 ..." belong to
 * either. #573 took 603 in the owner file while main's rls-policies.sql had it (K6-b); nothing noticed, as nothing reads the
 * numbers. This does: every `RAISE NOTICE 'ut <label>:` over the two files is the only one with that label.
 *
 * It reads two files and imports nothing from src/, so Stryker's sandbox needs none of them.
 */

const ROOT = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

/** The label of every section's closing notice: `ut 600o: % checks` is `600o`, `ut 601 (authenticated): % checks` is `601 (authenticated)`. */
const labelsOf = (sql: string): string[] => [...sql.matchAll(/RAISE NOTICE 'ut (\d+[a-z]*(?: \([^)]*\))?):/g)].map((match) => match[1]!);

describe('the RLS suite numbers each section once', () => {
  const policies = labelsOf(read('scripts/test/rls-policies.sql'));
  const owner = labelsOf(read('scripts/test/rls-owner-checks.sql'));

  it('reads the notices it means to (not an empty list that passes)', () => {
    expect(policies.length).toBeGreaterThan(10);
    expect(owner.length).toBeGreaterThan(5);
    expect(policies).toContain('603');
    expect(owner).toContain('602o');
  });

  it('has no label twice, in one file or across the two', () => {
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const label of [...policies, ...owner]) {
      if (seen.has(label)) twice.add(label);
      seen.add(label);
    }
    expect([...twice]).toEqual([]);
  });
});
