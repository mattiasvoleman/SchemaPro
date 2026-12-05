import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The database probes run in two jobs since #619 (rls and rls-probes in .github/workflows/ci.yml), and each sets up a database of its
 * own the same way: the same env, the same steps up to and with the RLS assertions (checkout, Node, npm, the install, the client, the
 * database, the migrations and the seed, the assertions whose fixtures the probes act in), and the same two steps at the end (the
 * database's log, the tear-down). Nothing in Actions keeps two copies of a step alike, so a bump of a pinned action, a new env value
 * or a changed seed in one job would pass in the other unseen, and the two halves would then test different setups (g619 LÅG 5).
 * This holds the copies to each other as text: a change to one fails here until the other has it too.
 */

const WORKFLOW = readFileSync(join(__dirname, '..', '.github/workflows/ci.yml'), 'utf8').split('\n');

/** The lines of a top-level job, from its key to the line before the next job's (or the end of the file). */
function job(key: string): string[] {
  const start = WORKFLOW.indexOf(`  ${key}:`);
  if (start < 0) throw new Error(`no job ${key} in ci.yml`);
  const next = WORKFLOW.findIndex((line, index) => index > start && /^ {2}[a-z][a-z-]*:$/.test(line));
  const lines = WORKFLOW.slice(start, next < 0 ? undefined : next);
  while (lines.length > 0 && lines.at(-1)!.trim() === '') lines.pop();
  return lines;
}

/** The lines from the first that is `from` (exactly) up to, not with, the first after it that is `to`. */
function between(lines: string[], from: string, to: string): string[] {
  const start = lines.indexOf(from);
  if (start < 0) throw new Error(`no line "${from.trim()}"`);
  const end = lines.indexOf(to, start + 1);
  if (end < 0) throw new Error(`no line "${to.trim()}" after "${from.trim()}"`);
  return lines.slice(start, end);
}

/** The setup: the steps up to and with the RLS assertions (the step's two lines). */
function setup(lines: string[]): string[] {
  const steps = lines.indexOf('    steps:');
  const assertions = lines.indexOf('      - name: RLS policy assertions');
  if (steps < 0 || assertions < steps) throw new Error('no steps up to the RLS assertions');
  return lines.slice(steps, assertions + 2);
}

/** The steps from the database's log to the end of the job. */
function tail(lines: string[]): string[] {
  const logs = lines.indexOf('      - name: Database logs');
  if (logs < 0) throw new Error('no step "Database logs"');
  return lines.slice(logs);
}

describe('the two database jobs set up their databases alike (g619 LÅG 5)', () => {
  const first = job('rls');
  const second = job('rls-probes');

  it('both are named "Database — …", which the merge check counts as one family', () => {
    expect(first[1]).toMatch(/^ {4}name: Database — /);
    expect(second[1]).toMatch(/^ {4}name: Database — /);
  });

  it('have the same time limit and the same env', () => {
    const limit = (lines: string[]) => lines.filter((line) => line.startsWith('    timeout-minutes:'));
    expect(limit(second)).toEqual(limit(first));
    expect(limit(first)).toHaveLength(1);
    expect(between(second, '    env:', '    steps:')).toEqual(between(first, '    env:', '    steps:'));
  });

  it('have the same steps up to and with the RLS assertions', () => {
    const steps = setup(first);
    expect(setup(second)).toEqual(steps);
    // What the copies hold, so that two empty slices cannot pass: from the checkout to the assertions, the seed among them.
    expect(steps[1]).toMatch(/^ {6}- uses: actions\/checkout@/);
    expect(steps.join('\n')).toContain('npm run db:seed');
    expect(steps.at(-1)).toBe('        run: ./scripts/test/run-rls-tests.sh');
  });

  it('end with the same two steps: the database\'s log, also when the job is cut at its limit, and the tear-down', () => {
    const steps = tail(first);
    expect(tail(second)).toEqual(steps);
    expect(steps.join('\n')).toContain('if: failure() || cancelled()');
    expect(steps.filter((line) => line.startsWith('      - name:'))).toEqual(['      - name: Database logs', '      - name: Tear down']);
  });
});
