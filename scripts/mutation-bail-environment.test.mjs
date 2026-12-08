/**
 * Once a test has failed for a mutant, no more tests are run for it: the Jest
 * environment test/utils/stryker-bail-environment.cjs, with Jest itself.
 *
 *   node --test scripts/mutation-bail-environment.test.mjs
 *
 * Needs no Stryker. What Stryker's runner (9.6.1) makes of a run is written out
 * in `verdict`: a run is an error when a spec crashed while it loaded, and
 * otherwise the mutant is killed when any test failed.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENVIRONMENT = join(ROOT, 'test', 'utils', 'stryker-bail-environment.cjs');
const require = createRequire(import.meta.url);

const verdict = (run) => (run.crashed > 0 ? 'RuntimeError' : run.failed > 0 ? 'Killed' : 'Survived');

/**
 * Runs the specs in one process, in the order given, once for each of `mutants` (null: no active mutant, as in the dry run).
 * A spec calls `ran('…')` to say what was executed. With `plain` Jest has its own environment.
 */
function runs(specs, mutants, { plain = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bail-')));
  try {
    mkdirSync(join(dir, 'test', 'utils'), { recursive: true });
    copyFileSync(ENVIRONMENT, join(dir, 'test', 'utils', 'stryker-bail-environment.cjs'));
    symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'));
    writeFileSync(join(dir, 'package.json'), '{}');
    for (const [name, code] of Object.entries(specs)) {
      writeFileSync(join(dir, `${name}.spec.js`), `const ran = (what) => require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'ran.txt'))}, what + '\\n');\n${code}\n`);
    }
    // In the order of their names: Jest's own order is by size and by what failed last time.
    writeFileSync(
      join(dir, 'sequencer.cjs'),
      "const Sequencer = require('@jest/test-sequencer').default;\nmodule.exports = class extends Sequencer { sort(tests) { return [...tests].sort((a, b) => (a.path < b.path ? -1 : 1)); } };\n",
    );
    const config = {
      rootDir: dir,
      testRegex: '\\.spec\\.js$',
      watchman: false,
      transform: {},
      testSequencer: join(dir, 'sequencer.cjs'),
      ...(plain ? {} : { testEnvironment: join(dir, 'test', 'utils', 'stryker-bail-environment.cjs') }),
    };
    writeFileSync(
      join(dir, 'run.cjs'),
      `const { runCLI } = require('@jest/core');
const fs = require('node:fs');
(async () => {
  const out = [];
  for (const mutant of ${JSON.stringify(mutants)}) {
    fs.rmSync('ran.txt', { force: true });
    if (mutant === null) delete process.env.__STRYKER_ACTIVE_MUTANT__;
    else process.env.__STRYKER_ACTIVE_MUTANT__ = mutant;
    const { results } = await runCLI({ $0: 'x', _: [], config: ${JSON.stringify(JSON.stringify(config))}, runInBand: true, silent: true, reporters: [] }, [${JSON.stringify(dir)}]);
    out.push({ failed: results.numFailedTests, passed: results.numPassedTests, skipped: results.numPendingTests, crashed: results.numRuntimeErrorTestSuites, ran: fs.existsSync('ran.txt') ? fs.readFileSync('ran.txt', 'utf8').trim().split('\\n') : [] });
  }
  fs.writeFileSync('out.json', JSON.stringify(out));
})();`,
    );
    const env = { ...process.env };
    delete env.__STRYKER_ACTIVE_MUTANT__;
    const result = spawnSync(process.execPath, ['run.cjs'], { cwd: dir, encoding: 'utf8', env });
    // A child that is killed (SIGSEGV from V8's garbage collector has been seen on Node 24) writes nothing to stderr; its status and signal are all there is to read.
    assert.ok(existsSync(join(dir, 'out.json')), `status ${result.status}, signal ${result.signal}\n${result.stderr}`);
    return JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const passes = (name) => `test('${name}', () => { ran('${name}'); });`;
const fails = (name) => `test('${name}', () => { ran('${name}'); throw new Error('no'); });`;

test('after the first test that fails for a mutant no other test is run, in that spec or the next, and the mutant is killed', () => {
  const specs = { a: passes('a1') + fails('a2') + passes('a3'), b: `ran('b is loaded');${passes('b1')}${fails('b2')}` };
  const [bail] = runs(specs, ['7']);
  assert.deepEqual(bail, { failed: 1, passed: 1, skipped: 3, crashed: 0, ran: ['a1', 'a2', 'b is loaded'] });
  const [plain] = runs(specs, ['7'], { plain: true });
  assert.deepEqual(plain.ran, ['a1', 'a2', 'a3', 'b is loaded', 'b1', 'b2']);
  assert.equal(verdict(bail), 'Killed');
  assert.equal(verdict(plain), 'Killed');
});

test('every test is run in the dry run, whatever fails, and for a mutant that no test fails for', () => {
  const [dry] = runs({ a: fails('a1') + passes('a2'), b: passes('b1') }, [null]);
  assert.deepEqual(dry.ran, ['a1', 'a2', 'b1']);
  const [survived] = runs({ a: passes('a1') + passes('a2'), b: passes('b1') }, ['0']);
  assert.deepEqual(survived, { failed: 0, passed: 3, skipped: 0, crashed: 0, ran: ['a1', 'a2', 'b1'] });
});

test('the next mutant of the same process starts afresh, and so does the dry run after one', () => {
  // The first test fails for mutant 1 alone.
  const only1 = "test('a1', () => { ran('a1'); if (process.env.__STRYKER_ACTIVE_MUTANT__ === '1') throw new Error('no'); });";
  const [one, two, none, again] = runs({ a: only1 + passes('a2') }, ['1', '2', null, '1']);
  assert.deepEqual([one.ran, two.ran, none.ran], [['a1'], ['a1', 'a2'], ['a1', 'a2']]);
  assert.deepEqual([one, two, none, again].map(verdict), ['Killed', 'Survived', 'Survived', 'Killed']);
});

test('a spec that crashes while it loads is still loaded after a test has failed: the mutant is an error, as without this', () => {
  const specs = { a: fails('a1'), b: "throw new Error('cannot load');" };
  const [bail] = runs(specs, ['7']);
  const [plain] = runs(specs, ['7'], { plain: true });
  assert.equal(verdict(bail), 'RuntimeError');
  assert.equal(verdict(plain), 'RuntimeError');
});

test('what a group has set up is taken down again, and a group after the failure is neither set up nor taken down', () => {
  const group = (name, body) => `describe('${name}', () => { beforeAll(() => ran('${name} up')); afterAll(() => ran('${name} down')); afterEach(() => ran('${name} after')); ${body} });`;
  const [run] = runs({ a: group('one', fails('t1') + passes('t2')) + group('two', passes('t3')), b: group('three', passes('t4')) }, ['7']);
  assert.deepEqual(run.ran, ['one up', 't1', 'one after', 'one down']);
});

test('a hook that fails counts as a failure, and a test that is expected to fail and does is none', () => {
  const [each] = runs({ a: `beforeEach(() => { ran('each'); throw new Error('no'); });${passes('a1')}${passes('a2')}` }, ['7']);
  assert.deepEqual([each.ran, verdict(each)], [['each'], 'Killed']);
  const [all] = runs({ a: `beforeAll(() => { ran('all'); throw new Error('no'); });${passes('a1')}${passes('a2')}`, b: passes('b1') }, ['7']);
  assert.deepEqual([all.ran, verdict(all)], [['all'], 'Killed']);
  const [expected] = runs({ a: "test.failing('a1', () => { ran('a1'); throw new Error('no'); });" + passes('a2') }, ['7']);
  assert.deepEqual([expected.ran, verdict(expected)], [['a1', 'a2'], 'Survived']);
});

test('the mutation config has the environment by its absolute path, which Stryker resolves itself, inside what Stryker copies to its sandbox', () => {
  const { testEnvironment } = require('../jest.mutation.config.js');
  assert.ok(isAbsolute(testEnvironment), testEnvironment);
  assert.equal(realpathSync(testEnvironment), realpathSync(ENVIRONMENT));
  const { ignorePatterns } = JSON.parse(readFileSync(join(ROOT, 'stryker.conf.json'), 'utf8'));
  assert.ok(ignorePatterns.includes('!test/**'), 'the sandbox has test/');
  assert.equal(require('../jest.base.js').unit.testEnvironment, 'node', 'what it extends is what the ordinary run has');
});
