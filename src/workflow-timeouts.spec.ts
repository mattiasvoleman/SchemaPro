import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Every job of every workflow has a `timeout-minutes` (g542 L-5, and g739 F11: every file of .github/workflows, so that a third workflow is held to it the day it is added).
 *
 * A job without one is cut at GitHub's 360 minutes, so a hung step (a database that never answers, a download that never ends, a browser that does not start) holds a runner for six
 * hours and the pull request's checks stay yellow for as long. Five of ci.yml's eight jobs had none until 2026-12-14. A limit is for a hang and not for a slow night, which is why this
 * holds it only to be set and not to be over two hours: the value of each is its job's own business (the comment at it says what it was set from).
 *
 * A job that calls a reusable workflow (`uses:` at the job's own level) is left out: GitHub refuses a `timeout-minutes` beside it, and the called workflow's own jobs are held in its own file.
 *
 * It reads the workflow files and imports nothing from src/, so no Stryker slice runs it (stryker.conf.json's ignorePatterns need no entry).
 */
const LONGEST_MINUTES = 120;
const WORKFLOW_DIR = join(__dirname, '..', '.github/workflows');

/** Every workflow file of the checkout, by name. */
function workflowFiles(): string[] {
  try {
    return readdirSync(WORKFLOW_DIR).filter((name) => /\.ya?ml$/.test(name)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`no ${WORKFLOW_DIR}: this spec reads the workflows from the checkout, and a copy of the sources without .github cannot run it`);
    throw error;
  }
}
const WORKFLOWS = workflowFiles();

/** A job's key line under `jobs:` (GitHub lets an id hold letters, digits, `-` and `_`; a comment may follow the colon). */
const JOB_KEY = /^ {2}([A-Za-z_][\w-]*):\s*(?:#.*)?$/;

function readWorkflow(file: string): string[] {
  const path = join(WORKFLOW_DIR, file);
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
    // A job that calls a reusable workflow has no steps of its own to hang, and GitHub refuses a limit beside `uses:`.
    if (current && /^ {4}uses:\s*\S/.test(line)) out.delete(current);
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

  it('reads every workflow file there is, and at least the two it was written for (a directory that read as empty would pass every row)', () => {
    expect(WORKFLOWS).toEqual(expect.arrayContaining(['ci.yml', 'quality-gates.yml']));
    expect(WORKFLOWS.every((file) => /\.ya?ml$/.test(file))).toBe(true);
  });

  it('knows the jobs it counts: the eleven of ci.yml are all read', () => {
    expect([...timeoutsOf(readWorkflow('ci.yml')).keys()].sort()).toEqual(['a11y', 'api', 'api-image', 'mobile', 'rls', 'rls-long', 'rls-probes', 'security', 'solver', 'solver-image', 'web']);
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

  it('leaves a job that calls a reusable workflow out, and counts the one beside it', () => {
    const lines = ['jobs:', '  calls:', '    uses: ./.github/workflows/other.yml', '  runs:', '    runs-on: ubuntu-latest', '    timeout-minutes: 10', '    steps:', '      - uses: actions/checkout@x'];
    expect([...timeoutsOf(lines)]).toEqual([['runs', 10]]);
  });
});
