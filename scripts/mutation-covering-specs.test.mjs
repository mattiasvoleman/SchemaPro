/**
 * A mutant's run loads the specs that cover it and no others: the list of them,
 * the Jest filter that reads it, and Jest itself with the filter.
 *
 *   node --test scripts/mutation-covering-specs.test.mjs
 *
 * Needs no Stryker. The last tests start the repository's own Jest, as
 * Stryker's runner does, in a project of plain JavaScript made for them.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coveringSpecs } from './mutation-covering-specs.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const UTILS = join(ROOT, 'test', 'utils');
const FILTER = join(UTILS, 'stryker-covering-filter.cjs');
const SEQUENCER = join(UTILS, 'stryker-sequencer.cjs');
/** What the filter, the order of the specs and the environment are made of. */
const PARTS = ['stryker-covering-filter.cjs', 'stryker-covering-list.cjs', 'stryker-sequencer.cjs', 'stryker-bail-environment.cjs'];
const require = createRequire(import.meta.url);

const run = (id, testFilter) => ({ plan: 'Run', mutant: { id }, runOptions: { testFilter } });

test('a mutant gets the files of the tests that cover it, each once, relative to the project', () => {
  const tests = [
    { id: 'a one', fileName: '/p/src/a.spec.ts' },
    { id: 'a two', fileName: '/p/src/a.spec.ts' },
    { id: 'b one', fileName: '/p/src/b.spec.ts' },
    { id: 'c one', fileName: '/p/src/deep/c.spec.ts' },
  ];
  const { specs, mutants } = coveringSpecs(tests, [run('1', ['a one', 'a two']), run('2', ['c one', 'a one'])], '/p');
  assert.deepEqual(mutants['1'].map((i) => specs[i]), ['src/a.spec.ts']);
  assert.deepEqual(mutants['2'].map((i) => specs[i]), ['src/a.spec.ts', 'src/deep/c.spec.ts']);
});

test('a test name that two specs share gives a mutant both of them: an id is a name, and either may be the one that covers it', () => {
  const tests = [
    { id: 'refuses another school', fileName: '/p/src/a.spec.ts' },
    { id: 'refuses another school', fileName: '/p/src/b.spec.ts' },
  ];
  const { specs, mutants } = coveringSpecs(tests, [run('1', ['refuses another school'])], '/p');
  assert.deepEqual(mutants['1'].map((i) => specs[i]), ['src/a.spec.ts', 'src/b.spec.ts']);
});

test('a mutant is left out, so that every related spec is loaded, when what covers it is not known file by file', () => {
  const tests = [
    { id: 'known', fileName: '/p/src/a.spec.ts' },
    // One of two tests of this name has no file: the mutant cannot be held to the other one's.
    { id: 'half known', fileName: '/p/src/a.spec.ts' },
    { id: 'half known' },
    { id: 'half known too' },
    { id: 'half known too', fileName: '/p/src/a.spec.ts' },
  ];
  const plans = [
    run('1', ['known']),
    run('2', ['known', 'not in the dry run']),
    run('3', ['half known']),
    run('4', ['half known too']),
    run('5', undefined), // static, run against everything
    run('6', []), // covered by nothing, and never run
    { plan: 'EarlyResult', mutant: { id: '7', status: 'Ignored' } },
  ];
  assert.deepEqual(Object.keys(coveringSpecs(tests, plans, '/p').mutants), ['1']);
});

test("what each spec's tests took in the dry run is added up beside its name, and a test without a file or a time adds nothing", () => {
  const tests = [
    { id: 'a one', fileName: '/p/src/a.spec.ts', timeSpentMs: 5 },
    { id: 'b one', fileName: '/p/src/b.spec.ts', timeSpentMs: 70 },
    { id: 'a two', fileName: '/p/src/a.spec.ts', timeSpentMs: 25 },
    { id: 'b two', fileName: '/p/src/b.spec.ts' },
    { id: 'lost', timeSpentMs: 9000 },
  ];
  const { specs, ms } = coveringSpecs(tests, [], '/p');
  assert.deepEqual([specs, ms], [['src/a.spec.ts', 'src/b.spec.ts'], [30, 70]]);
});

/** Calls the filter as Jest does, in a process of its own, since it remembers the list it has read. */
function filtered(paths, { list, mutant } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'covering-'));
  try {
    const env = { PATH: process.env.PATH };
    if (list !== undefined) {
      env.MUTATION_COVERING_SPECS = join(dir, 'covering-specs.json');
      if (list !== null) writeFileSync(env.MUTATION_COVERING_SPECS, JSON.stringify(list));
    }
    if (mutant !== undefined) env.__STRYKER_ACTIVE_MUTANT__ = mutant;
    const code = `require(${JSON.stringify(FILTER)})(${JSON.stringify(paths)}).then((r) => console.log(JSON.stringify(r.filtered.map((f) => f.test))))`;
    const result = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const A = join(ROOT, 'src', 'a.spec.ts');
const B = join(ROOT, 'src', 'b.spec.ts');
const LIST = { specs: ['src/a.spec.ts', 'src/b.spec.ts', 'src/elsewhere.spec.ts'], mutants: { 7: [1], 8: [2], 0: [0] } };

test('the filter lets through the specs of the active mutant, and mutant 0 is one', () => {
  assert.deepEqual(filtered([A, B], { list: LIST, mutant: '7' }), [B]);
  assert.deepEqual(filtered([A, B], { list: LIST, mutant: '0' }), [A]);
});

test('the filter lets every spec through where it cannot know, or where nothing would be left to run', () => {
  assert.deepEqual(filtered([A, B], { list: LIST }), [A, B], 'the dry run has no active mutant');
  assert.deepEqual(filtered([A, B], { mutant: '7' }), [A, B], 'a run that mutation-slice.mjs did not start');
  assert.deepEqual(filtered([A, B], { list: null, mutant: '7' }), [A, B], 'the list was not written');
  assert.deepEqual(filtered([A, B], { list: LIST, mutant: '9' }), [A, B], 'a mutant the list does not have');
  // Jest would run no test at all, and Stryker would call the mutant a survivor.
  assert.deepEqual(filtered([A, B], { list: LIST, mutant: '8' }), [A, B], 'none of the related specs covers it');
});

test('a list that comes after the first question is read: only a list that was there is remembered', () => {
  const dir = mkdtempSync(join(tmpdir(), 'covering-'));
  try {
    const path = join(dir, 'covering-specs.json');
    const code = `
      const filter = require(${JSON.stringify(FILTER)});
      const paths = ${JSON.stringify([A, B])};
      (async () => {
        const before = (await filter(paths)).filtered.length;
        require('node:fs').writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(JSON.stringify(LIST))});
        console.log(JSON.stringify([before, (await filter(paths)).filtered.length]));
      })();`;
    const result = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { PATH: process.env.PATH, MUTATION_COVERING_SPECS: path, __STRYKER_ACTIVE_MUTANT__: '7' } });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [2, 1]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the mutation config has the order of the specs, by its absolute path', () => {
  const { testSequencer } = require('../jest.mutation.config.js');
  assert.equal(testSequencer, SEQUENCER);
});

test('the mutation config has the filter, at a path inside what Stryker copies to its sandbox', () => {
  const { filter } = require('../jest.mutation.config.js');
  assert.equal(filter, '<rootDir>/test/utils/stryker-covering-filter.cjs');
  assert.ok(existsSync(FILTER));
  const { ignorePatterns } = JSON.parse(readFileSync(join(ROOT, 'stryker.conf.json'), 'utf8'));
  assert.ok(ignorePatterns.includes('!test/**'), 'the sandbox has test/');
});

/**
 * Jest as Stryker's runner starts it for a mutant: related to the mutated file, in band, with a pattern of the covering tests. Three
 * specs import src/a.js, and each writes its name to a file when it is loaded. Returns the specs that were loaded and the tests that ran.
 */
function jestAsStryker({ list, mutant, pattern }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'covering-jest-')));
  try {
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'test', 'utils'), { recursive: true });
    for (const part of PARTS) copyFileSync(join(UTILS, part), join(dir, 'test', 'utils', part));
    writeFileSync(join(dir, 'package.json'), '{}');
    writeFileSync(join(dir, 'src', 'a.js'), 'module.exports = () => 1;\n');
    for (const name of ['one', 'two', 'three']) {
      writeFileSync(
        join(dir, 'src', `${name}.spec.js`),
        `const a = require('./a');\nrequire('node:fs').appendFileSync(${JSON.stringify(join(dir, 'loaded.txt'))}, '${name}\\n');\ntest('${name} calls a', () => expect(a()).toBe(1));\n`,
      );
    }
    writeFileSync(
      join(dir, 'jest.config.js'),
      "module.exports = { rootDir: __dirname, roots: ['<rootDir>/src'], testRegex: '\\\\.spec\\\\.js$', watchman: false, transform: {}, filter: '<rootDir>/test/utils/stryker-covering-filter.cjs' };\n",
    );
    const env = { ...process.env };
    delete env.__STRYKER_ACTIVE_MUTANT__;
    delete env.MUTATION_COVERING_SPECS;
    if (list) {
      env.MUTATION_COVERING_SPECS = join(dir, 'covering-specs.json');
      writeFileSync(env.MUTATION_COVERING_SPECS, JSON.stringify(list));
    }
    if (mutant !== undefined) env.__STRYKER_ACTIVE_MUTANT__ = mutant;
    const args = [join(ROOT, 'node_modules', 'jest', 'bin', 'jest.js'), '-c', join(dir, 'jest.config.js'), '--runInBand', '--passWithNoTests', '--json', '--testNamePattern', pattern, '--findRelatedTests', join(dir, 'src', 'a.js')];
    const result = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    const loaded = existsSync(join(dir, 'loaded.txt')) ? readFileSync(join(dir, 'loaded.txt'), 'utf8').trim().split('\n').sort() : [];
    return { loaded, passed: report.numPassedTests };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const THREE = { specs: ['src/one.spec.js', 'src/two.spec.js', 'src/three.spec.js'], mutants: { 4: [1] } };

test('with the filter Jest loads the covering spec alone, and the same test runs as without it', () => {
  // Without the list Jest is as it was: all three related specs are loaded, for one test.
  assert.deepEqual(jestAsStryker({ mutant: '4', pattern: '(two calls a)' }), { loaded: ['one', 'three', 'two'], passed: 1 });
  assert.deepEqual(jestAsStryker({ list: THREE, mutant: '4', pattern: '(two calls a)' }), { loaded: ['two'], passed: 1 });
});

test('the dry run loads every related spec with the list in place', () => {
  assert.deepEqual(jestAsStryker({ list: THREE, pattern: 'calls a' }), { loaded: ['one', 'three', 'two'], passed: 3 });
});

/**
 * The tests that were run, in order, in a project with the mutation run's filter, order and environment. Jest's own order has the largest
 * file first: big, middle, small. Each spec has one test, and the one of `failing` fails.
 */
function order({ list, mutant, failing }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'order-')));
  try {
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'test', 'utils'), { recursive: true });
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    for (const part of PARTS) copyFileSync(join(UTILS, part), join(dir, 'test', 'utils', part));
    writeFileSync(join(dir, 'package.json'), '{}');
    for (const [name, size] of [['big', 3000], ['middle', 2000], ['small', 1000]]) {
      const body = `require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'ran.txt'))}, '${name}\\n'); expect('${name}').not.toBe('${failing}');`;
      writeFileSync(join(dir, 'src', `${name}.spec.js`), `test('${name}', () => { ${body} });\n// ${'x'.repeat(size)}\n`);
    }
    const utils = (file) => join(dir, 'test', 'utils', file);
    const config = {
      rootDir: dir,
      testRegex: '\\.spec\\.js$',
      watchman: false,
      transform: {},
      cacheDirectory: join(dir, 'cache'),
      filter: utils('stryker-covering-filter.cjs'),
      testSequencer: utils('stryker-sequencer.cjs'),
      testEnvironment: utils('stryker-bail-environment.cjs'),
    };
    writeFileSync(join(dir, 'jest.config.json'), JSON.stringify(config));
    const env = { ...process.env };
    delete env.__STRYKER_ACTIVE_MUTANT__;
    delete env.MUTATION_COVERING_SPECS;
    if (list) {
      env.MUTATION_COVERING_SPECS = join(dir, 'covering-specs.json');
      writeFileSync(env.MUTATION_COVERING_SPECS, JSON.stringify(list));
    }
    if (mutant !== undefined) env.__STRYKER_ACTIVE_MUTANT__ = mutant;
    const result = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'jest', 'bin', 'jest.js'), '-c', join(dir, 'jest.config.json'), '--runInBand'], { cwd: dir, encoding: 'utf8', env });
    assert.ok(existsSync(join(dir, 'ran.txt')), result.stderr);
    return readFileSync(join(dir, 'ran.txt'), 'utf8').trim().split('\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const COSTS = { specs: ['src/big.spec.js', 'src/middle.spec.js', 'src/small.spec.js'], ms: [20, 10, 4000], mutants: { 4: [0, 1, 2] } };

test('for a mutant the specs are run from the one whose tests took the least time, and in Jest\'s own order in the dry run and without a list of times', () => {
  assert.deepEqual(order({ list: COSTS, mutant: '4' }), ['middle', 'big', 'small']);
  assert.deepEqual(order({ list: COSTS }), ['big', 'middle', 'small'], 'the dry run');
  assert.deepEqual(order({ mutant: '4' }), ['big', 'middle', 'small'], 'no list');
  assert.deepEqual(order({ list: { specs: COSTS.specs, mutants: COSTS.mutants }, mutant: '4' }), ['big', 'middle', 'small'], 'a list from before it had times');
});

test('a spec the list has no time for is run last, and two of those in the order of their names', () => {
  // The mutant is not in the list, so all the specs are let through, and the list knows the time of one.
  assert.deepEqual(order({ list: { specs: ['src/small.spec.js'], ms: [4000], mutants: {} }, mutant: '9' }), ['small', 'big', 'middle']);
});

test('so a mutant that a cheap spec kills never runs the dear one, whatever the size of their files', () => {
  assert.deepEqual(order({ list: COSTS, mutant: '4', failing: 'middle' }), ['middle']);
});

// ---- Two things the tests above did not hold in place (g575, 2026-11-30).

test('two specs with the same time, or none, are run in the order of their paths, whatever order Jest found them in', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sequence-'));
  try {
    const list = join(dir, 'covering-specs.json');
    writeFileSync(list, JSON.stringify({ specs: ['src/a.spec.js', 'src/b.spec.js'], ms: [5, 5], mutants: {} }));
    const code = `
      const Sequencer = require(${JSON.stringify(SEQUENCER)});
      const sequencer = new Sequencer({ contexts: new Set(), globalConfig: {} });
      const path = (name) => ({ path: ${JSON.stringify(ROOT)} + '/src/' + name + '.spec.js' });
      console.log(JSON.stringify(sequencer.sort([path('d'), path('c'), path('b'), path('a')]).map((test) => test.path.slice(-14))));`;
    const result = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { PATH: process.env.PATH, MUTATION_COVERING_SPECS: list, __STRYKER_ACTIVE_MUTANT__: '7' } });
    assert.equal(result.status, 0, result.stderr);
    // a and b have the time 5 each, c and d none: a, b, then c, d.
    assert.deepEqual(JSON.parse(result.stdout), ['/src/a.spec.js', '/src/b.spec.js', '/src/c.spec.js', '/src/d.spec.js']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stryker.conf.json keeps what the floors in scripts/mutation-slices.json were measured with: a run that changes one of these needs the slices measured again', () => {
  const conf = JSON.parse(readFileSync(join(ROOT, 'stryker.conf.json'), 'utf8'));
  // Stryker's own factor is 1.5, with which a slow survivor was called a Timeout, which counts as detected: 98.13 % against 81.60 % for swap-make-room.ts.
  assert.equal(conf.timeoutFactor, 3);
  assert.equal(conf.timeoutMS, 10_000);
  assert.deepEqual(conf.testRunnerNodeArgs, ['--max-old-space-size=2560']);
  assert.equal(conf.ignoreStatic, true);
  assert.equal(conf.coverageAnalysis, 'perTest');
  assert.equal(conf.concurrency, 4);
});
