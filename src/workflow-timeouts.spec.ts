import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Every job of both workflows has a `timeout-minutes` (g542 L-5).
 *
 * A job without one is cut at GitHub's 360 minutes, so a hung step (a database that never answers, a download that never ends, a browser that does not start) holds a runner for six
 * hours and the pull request's checks stay yellow for as long. Five of ci.yml's eight jobs had none until 2026-12-14. A limit is for a hang and not for a slow night, which is why this
 * holds it only to be set and not to be over two hours: the value of each is its job's own business (the comment at it says what it was set from).
 *
 * It reads the two workflow files and imports nothing from src/, so no Stryker slice runs it (stryker.conf.json's ignorePatterns need no entry).
 */
const WORKFLOWS = ['ci.yml', 'quality-gates.yml'];
const LONGEST_MINUTES = 120;

/** A job's key line under `jobs:` (GitHub lets an id hold letters, digits, `-` and `_`; a comment may follow the colon). */
const JOB_KEY = /^ {2}([A-Za-z_][\w-]*):\s*(?:#.*)?$/;

function readWorkflow(file: string): string[] {
  const path = join(__dirname, '..', '.github/workflows', file);
  try {
    return readFileSync(path, 'utf8').split(/\r?\n/);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`no ${path}: this spec reads the workflow from the checkout, and a copy of the sources without .github cannot run it`);
    throw error;
  }
}

/** The jobs of a workflow with the `timeout-minutes` each states at the job's own level (four spaces), or null. */
function timeoutsOf(lines: string[]): Map<string, number | null> {
  const jobsAt = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsAt < 0) throw new Error('no jobs: in the workflow');
  const out = new Map<string, number | null>();
  let current: string | null = null;
  for (const line of lines.slice(jobsAt + 1)) {
    if (/^[A-Za-z_]/.test(line)) break; // another top-level key ends the jobs
    const key = JOB_KEY.exec(line)?.[1];
    if (key) {
      current = key;
      out.set(key, null);
      continue;
    }
    const minutes = /^ {4}timeout-minutes:\s*(\d+)\s*(?:#.*)?$/.exec(line)?.[1];
    if (current && minutes) out.set(current, Number(minutes));
  }
  return out;
}

describe('the timeouts of the workflows’ jobs', () => {
  it.each(WORKFLOWS)('%s: every job has one, and none is longer than two hours', (file) => {
    const jobs = timeoutsOf(readWorkflow(file));
    expect(jobs.size).toBeGreaterThan(0);
    const without = [...jobs].filter(([, minutes]) => minutes === null).map(([key]) => key);
    expect(without).toEqual([]);
    const long = [...jobs].filter(([, minutes]) => minutes !== null && (minutes < 1 || minutes > LONGEST_MINUTES)).map(([key, minutes]) => `${key}: ${minutes}`);
    expect(long).toEqual([]);
  });

  it('knows the jobs it counts: the eight of ci.yml are all read', () => {
    expect([...timeoutsOf(readWorkflow('ci.yml')).keys()].sort()).toEqual(['api', 'api-image', 'mobile', 'rls', 'rls-probes', 'security', 'solver', 'web']);
  });

  it('reads a limit only where a job states it: a step’s or a nested key’s is not the job’s', () => {
    const lines = [
      'name: x',
      'jobs:',
      '  a:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: x',
      '        timeout-minutes: 5',
      '  b:   # a comment',
      '    timeout-minutes: 30 # a reason',
      '    steps: []',
      '  c:',
      '    strategy:',
      '      timeout-minutes: 7',
      'env:',
      '  d:',
      '    timeout-minutes: 9',
    ];
    expect([...timeoutsOf(lines)]).toEqual([['a', null], ['b', 30], ['c', null]]);
  });
});
