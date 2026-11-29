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
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coveringSpecs } from './mutation-covering-specs.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FILTER = join(ROOT, 'test', 'utils', 'stryker-covering-filter.cjs');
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
    copyFileSync(FILTER, join(dir, 'test', 'utils', 'stryker-covering-filter.cjs'));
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
