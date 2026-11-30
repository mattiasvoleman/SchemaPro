import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * EVERY PATH THAT WRITES OR REMOVES THOUSANDS OF ROWS WITH KEYS TO THE LESSONS SAYS WHAT IT DOES ABOUT THE PLANS A CONNECTION KEPT (E9, L-1, "H-main").
 *
 * The plans of a foreign key's checks and cascades are kept per connection, and a connection that has met the keys while the tables were a page or two keeps a plan that reads
 * the whole table for each check (plan-hygiene.ts, DEPLOYMENT.md §47). The paths that write or remove thousands of rows throw them away right before the first big statement;
 * this keeps the list of those paths, so that a path that is added or taken away is named here with the reason.
 *
 * It reads src/ (not the specs) and fails on
 *
 *  1. a file that imports plan-hygiene.ts that is not in USERS, or a file of USERS that does not;
 *  2. `DISCARD PLANS` anywhere but in plan-hygiene.ts: the paths ask for it by the helpers (which hold the order and the threshold and are tested), not in SQL of their own.
 *
 * The paths that DO NOT renew, with the reason, are in DEPLOYMENT.md §47.2: one lesson changed, a pupil's move, a vikarie's decision, a register (a statement has a few checks).
 */

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');

/** The files that ask for the plans to be made again, and for which path. */
const USERS: Record<string, string> = {
  'src/calendar/materialise-writes.ts': 'the first publication, a refill and the new lessons of a publication: the lessons, then what hangs on them',
  'src/publication/draft-publish.ts': 'the publication of a draft: the rows taken',
  'src/optimization/optimization-proxy.service.ts': "Generera's write: the two removals",
  'src/calendar/schedule-versions.service.ts': 'a version restored: the replaced lessons and their rows',
  'src/calendar/mass-edit.service.ts': 'a mass change: once before the loop',
  'src/resources/academic-years.service.ts': 'a year removed',
  'src/resources/student-groups.service.ts': 'a class removed, one or many',
  'src/publication/cancellation-core.ts': "a bulk avbokning's batch rows",
  'src/publication/activity-replacements.ts': "a schedule activity's replacement lessons",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__fixtures__' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}
const files = sources(SRC).map((path) => ({ file: relative(ROOT, path), text: readFileSync(path, 'utf8') }));

describe('the plans of the keys: who asks for them to be made again', () => {
  it('the files that import plan-hygiene are the ones this list names', () => {
    const importing = files.filter(({ file, text }) => file !== 'src/database/plan-hygiene.ts' && /from '(?:\.\.?\/)+(?:database\/)?plan-hygiene'/.test(text)).map(({ file }) => file);
    expect(importing.sort()).toEqual(Object.keys(USERS).sort());
  });

  it('DISCARD PLANS is sent by plan-hygiene.ts and nowhere else', () => {
    expect(files.filter(({ text }) => /DISCARD\s+PLANS/i.test(text)).map(({ file }) => file)).toEqual(['src/database/plan-hygiene.ts']);
  });
});
