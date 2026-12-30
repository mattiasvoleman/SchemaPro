import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The database probes run in two jobs since #619 (rls and rls-probes in .github/workflows/ci.yml) and in three since #845 (rls-long), and each sets up a database of its
 * own the same way: the same env, the same steps up to and with the RLS assertions (checkout, Node, npm, the install, the client, the
 * database, the migrations and the seed, the assertions whose fixtures the probes act in), and the same two steps at the end (the
 * database's log, the tear-down). Nothing in Actions keeps two copies of a step alike, so a bump of a pinned action, a new env value
 * or a changed seed in one job would pass in the others unseen, and they would then test different setups (g619 LÅG 5).
 * This holds the copies to each other as text: a change to one fails here until the others have it too.
 */

/**
 * The workflow, read from the checkout. A tree without `.github` (the sandbox a mutation run copies the sources to does not copy it) says so, instead of an ENOENT
 * from a line nobody wrote (g625 F8).
 */
function readWorkflowAt(path: string): string[] {
  try {
    return readFileSync(path, 'utf8').split(/\r?\n/);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`no ${path}: this spec reads the workflow from the checkout, and a copy of the sources without .github cannot run it`);
    throw error;
  }
}

const WORKFLOW = readWorkflowAt(join(__dirname, '..', '.github/workflows/ci.yml'));

/** A job's key line (GitHub lets an id hold letters, digits, `-` and `_`; a comment may follow the colon). */
const JOB_KEY = /^ {2}([A-Za-z_][\w-]*):\s*(?:#.*)?$/;

/** The lines of a top-level job, from its key to the line before the next job's (or the end of the file). */
function job(key: string): string[] {
  const start = WORKFLOW.findIndex((line) => JOB_KEY.exec(line)?.[1] === key);
  if (start < 0) throw new Error(`no job ${key} in ci.yml`);
  const next = WORKFLOW.findIndex((line, index) => index > start && (JOB_KEY.test(line) || /^[A-Za-z_]/.test(line)));
  const lines = WORKFLOW.slice(start, next < 0 ? undefined : next);
  // What stands after the last step and above the next job's key is the next job's, not this one's: blank lines, and comments at the job keys' indent or less.
  while (lines.length > 1 && /^(\s*|\s{0,2}#.*)$/.test(lines.at(-1)!)) lines.pop();
  return lines;
}

/** The job a slice of lines is of, as a failure names it: its key line (`rls:`), which `job` leaves first. */
const of = (lines: string[]): string => `job ${lines[0]?.trim() ?? '(none)'}`;

/** The lines from the first that is `from` (exactly) up to, not with, the first after it that is `to`. */
function between(lines: string[], from: string, to: string): string[] {
  const start = lines.indexOf(from);
  if (start < 0) throw new Error(`no line "${from.trim()}" in ${of(lines)}`);
  const end = lines.indexOf(to, start + 1);
  if (end < 0) throw new Error(`no line "${to.trim()}" after "${from.trim()}" in ${of(lines)}`);
  return lines.slice(start, end);
}

/** The setup: the steps up to and with the RLS assertions, the whole of that step (its `if`, `env` and `continue-on-error` too, wherever they stand). */
function setup(lines: string[]): string[] {
  const steps = lines.indexOf('    steps:');
  const assertions = lines.indexOf('      - name: RLS policy assertions');
  if (steps < 0 || assertions < steps) throw new Error(`no steps up to the RLS assertions in ${of(lines)}`);
  // The step ends at the next line that is not blank and is indented no further than a step's dash: the next step, or a comment before it.
  const next = lines.findIndex((line, index) => index > assertions && /^ {0,6}\S/.test(line));
  const slice = lines.slice(steps, next < 0 ? undefined : next);
  while (slice.at(-1)!.trim() === '') slice.pop();
  return slice;
}

/** The steps from the database's log to the end of the job. */
function tail(lines: string[]): string[] {
  const logs = lines.indexOf('      - name: Database logs');
  if (logs < 0) throw new Error(`no step "Database logs" in ${of(lines)}`);
  return lines.slice(logs);
}

/** The job's own keys above its steps (the runner, the time limit, the env, anything else), without its name and the comments at its own indent. */
function header(lines: string[]): string[] {
  return between(lines, lines[0]!, '    steps:')
    .slice(1)
    .filter((line) => !line.startsWith('    name:') && !line.startsWith('    #'));
}

/** The job's own `name:` line, wherever it stands among the job's keys. */
const name = (lines: string[]): string => lines.find((line) => line.startsWith('    name:')) ?? '(no name)';

describe('the first two database jobs set up their databases alike (g619 LÅG 5)', () => {
  const first = job('rls');
  const second = job('rls-probes');

  it('both are named "Database — …", which the merge check counts as one family', () => {
    expect(name(first)).toMatch(/^ {4}name: Database — /);
    expect(name(second)).toMatch(/^ {4}name: Database — /);
  });

  it('have the same time limit, and the same runner, env and any other key above the steps', () => {
    const limit = (lines: string[]) => lines.filter((line) => line.startsWith('    timeout-minutes:'));
    expect(limit(second)).toEqual(limit(first));
    expect(limit(first)).toHaveLength(1);
    expect(header(second)).toEqual(header(first));
    // What the copies hold, so that two empty slices cannot pass.
    expect(header(first).filter((line) => /^ {4}(runs-on|env):/.test(line))).toHaveLength(2);
  });

  it('have the same steps up to and with the RLS assertions', () => {
    const steps = setup(first);
    expect(setup(second)).toEqual(steps);
    // What the copies hold, so that two empty slices cannot pass: from the checkout to the assertions, the seed among them.
    expect(steps[1]).toMatch(/^ {6}- uses: actions\/checkout@/);
    expect(steps.join('\n')).toContain('npm run db:seed');
    // And that the slice ends with the assertions' step, whole, and does not run on into the first probe.
    expect(steps.filter((line) => line.startsWith('      - ')).at(-1)).toBe('      - name: RLS policy assertions');
    expect(steps).toContain('        run: ./scripts/test/run-rls-tests.sh');
  });

  it('end with the same two steps: the database\'s log, also when the job is cut at its limit, and the tear-down', () => {
    const steps = tail(first);
    expect(tail(second)).toEqual(steps);
    expect(steps.join('\n')).toContain('if: failure() || cancelled()');
    expect(steps.filter((line) => line.startsWith('      - name:'))).toEqual(['      - name: Database logs', '      - name: Tear down']);
  });
});

describe('a tree without the workflow says so (g625 F8)', () => {
  it('names the file, and says the spec reads it from the checkout', () => {
    expect(() => readWorkflowAt(join(__dirname, 'no-such-folder', '.github/workflows/ci.yml'))).toThrow(/no-such-folder.*ci\.yml: this spec reads the workflow from the checkout, and a copy of the sources without \.github cannot run it/);
  });

  it('lets any other failure through as it is (a folder where a file should be is no missing .github)', () => {
    expect(() => readWorkflowAt(__dirname)).toThrow(/EISDIR/);
  });
});

describe('a failure names the job it is about (g625 F6)', () => {
  // The two halves are copies of one another, and a message that only says what is missing leaves the reader to guess which half it is.
  const bare = ['  rls-probes:', '    steps:', '      - name: Something else'];

  it('when a line is missing', () => {
    expect(() => between(bare, '    env:', '    steps:')).toThrow(/in job rls-probes:/);
    expect(() => between(bare, '    steps:', '    nowhere:')).toThrow(/in job rls-probes:/);
  });

  it('when the setup has no assertions, and when the end has no log', () => {
    expect(() => setup(bare)).toThrow(/in job rls-probes:/);
    expect(() => tail(bare)).toThrow(/in job rls-probes:/);
  });

  it('and does not name a job where there are no lines', () => {
    expect(of([])).toBe('job (none)');
  });
});

/*
 * ci.yml says to split again when a job passes 40 minutes on a slow runner. The third (rls-long), and any after it, is named "Database — …" too, and is held to the
 * first as the second is, whatever its key: found by its name, so that this does not wait for someone to add the key to a list.
 */
describe('every job named "Database — …" is set up as the first is', () => {
  // The keys of the jobs named "Database — …": the job's `name:` stands between its key and the next line at the keys' indent or less.
  const database = WORKFLOW.flatMap((line, index) => {
    const key = /^ {2}([A-Za-z_][\w-]*):\s*(?:#.*)?$/.exec(line)?.[1];
    if (key === undefined || index < WORKFLOW.indexOf('jobs:')) return [];
    const end = WORKFLOW.findIndex((other, at) => at > index && /^ {0,2}[A-Za-z_]/.test(other));
    return WORKFLOW.slice(index, end < 0 ? undefined : end).some((other) => /^ {4}name: Database — /.test(other)) ? [key] : [];
  });

  it('finds the three there are (the pattern is not vacuous)', () => {
    expect(database).toEqual(expect.arrayContaining(['rls', 'rls-probes', 'rls-long']));
  });

  for (const key of database.filter((candidate) => candidate !== 'rls' && candidate !== 'rls-probes')) {
    it(`${key} has the time limit, the env, the setup and the end that rls has`, () => {
      const first = job('rls');
      const further = job(key);
      const limit = (lines: string[]) => lines.filter((line) => line.startsWith('    timeout-minutes:'));
      expect(limit(further)).toEqual(limit(first));
      expect(header(further)).toEqual(header(first));
      expect(setup(further)).toEqual(setup(first));
      expect(tail(further)).toEqual(tail(first));
    });
  }

  it('runs each step in one of them: one moved to another job is not left in the first', () => {
    // Every step between the setup and the log: the e2e runs too, whose names do not end in "probe".
    const steps = database.flatMap((key) => {
      const lines = job(key);
      return lines.slice(lines.indexOf('      - name: RLS policy assertions') + 1, lines.indexOf('      - name: Database logs')).filter((line) => /^ {6}- name: /.test(line));
    });
    expect(steps.length).toBeGreaterThan(90);
    expect(steps.filter((line, at) => steps.indexOf(line) !== at)).toEqual([]);
  });

  /** The probes no job runs, and why it is so: they need the real engine, or are an oracle too slow for a gate. */
  const BY_HAND = [
    'probe-att-lagga-motor.ts',
    'probe-forlagg-block-motor.ts',
    'probe-forlagg-block-varldar.ts',
    'probe-forlagg-bradet.ts',
    'probe-forlagg-par-motor.ts',
    'probe-forlagg-tillbaka-motor.ts',
    'probe-forlagg-utan-sal.ts',
    'probe-forlagg-veckan-skriv.ts',
    'probe-fraga-motorn-lunch.ts',
    'probe-fraga-motorn-varldar.ts',
    'probe-hall-resten-motor.ts',
    'probe-lunch-datum.ts',
    'probe-schema-som-start-motor.ts',
    'probe-skriv-in-motor.ts',
    'probe-ta-in-orakel.ts',
    'probe-undantag-motor.ts',
    'probe-vaxlingstid.ts',
  ];

  it('runs every probe there is but those run by hand: a step lost in a move, or a probe no step was written for, is found here', () => {
    const folder = join(__dirname, '..', 'scripts', 'test');
    // What the jobs' steps name (a comment names nothing), and what those files take in: the adapter probe runs many sections that are files of their own.
    const reached = new Set<string>();
    const waiting = database.flatMap((key) => job(key).filter((line) => !/^\s*#/.test(line)).flatMap((line) => [...line.matchAll(/scripts\/test\/([\w-]+\.ts)/g)].map((found) => found[1]!)));
    for (let file = waiting.pop(); file !== undefined; file = waiting.pop()) {
      if (reached.has(file) || !existsSync(join(folder, file))) continue;
      reached.add(file);
      const source = readFileSync(join(folder, file), 'utf8');
      waiting.push(...[...source.matchAll(/(?:from|import\(|require\()\s*'\.\/([\w-]+)'/g)].map((found) => `${found[1]!}.ts`));
    }
    const probes = readdirSync(folder).filter((file) => /^probe-.*\.ts$|-probe\.ts$/.test(file));
    expect(probes.length).toBeGreaterThan(150);
    expect(probes.filter((file) => !reached.has(file)).sort()).toEqual(BY_HAND);
  });

  it('runs the four e2e files that need a database', () => {
    const text = database.flatMap((key) => job(key).filter((line) => /^\s*run:/.test(line))).join('\n');
    for (const file of ['huvudman-gets', 'skyddad-identitet', 'skyddad-identitet-synk', 'schemavisaren-lagen']) expect(text).toContain(`test/${file}.e2e-spec.ts`);
  });
});

/*
 * Håll resten has a probe in CI (the review of #669, M4): the gateway's guarantees that only a run against a database sees (the held lessons are what the rebuilt fetch holds before and
 * after the write, every held lesson keeps its id, the lessons of a changed post are let go) were watched by a probe that needed the real engine and ran by hand, and a regression in them
 * passed every unit spec. The probe that runs in CI has an engine stub of its own; the one that needs the real engine is its sibling and is not in the workflow.
 */
describe('the probe of Håll resten runs in the Database job', () => {
  const probes = job('rls-probes');
  const step = (): string[] => {
    const start = probes.indexOf('      - name: Håll resten probe');
    if (start < 0) throw new Error('no step "Håll resten probe" in rls-probes');
    const next = probes.findIndex((line, index) => index > start && /^ {6}- name:/.test(line));
    return probes.slice(start, next < 0 ? undefined : next);
  };

  it('is a step of the second Database job, and runs scripts/test/probe-hall-resten.ts', () => {
    expect(step()).toContain('        run: npx ts-node --transpile-only scripts/test/probe-hall-resten.ts');
  });

  it('is given the database as the API role and the owner, and no engine: it starts the stub it asks', () => {
    const text = step().join('\n');
    expect(text).toContain('DATABASE_URL: postgresql://app_authenticated:');
    expect(text).toContain('PROBE_OWNER_URL: postgresql://postgres:');
    expect(text).not.toContain('AI_ENGINE_URL');
    const probe = readFileSync(join(__dirname, '..', 'scripts', 'test', 'probe-hall-resten.ts'), 'utf8');
    expect(probe).toContain("process.env['AI_ENGINE_URL'] = await engine.listen()");
  });

  it('is not the probe that needs the real engine: that one is run by hand and is in no job', () => {
    // A comment of the workflow may name it; no step runs it.
    expect(WORKFLOW.filter((line) => /^\s*run:/.test(line) && line.includes('probe-hall-resten-motor'))).toEqual([]);
    const motor = readFileSync(join(__dirname, '..', 'scripts', 'test', 'probe-hall-resten-motor.ts'), 'utf8');
    expect(motor).toContain("process.env['AI_ENGINE_URL']");
    expect(motor).toContain('run by hand');
  });
});
