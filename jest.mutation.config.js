/**
 * Single-project Jest config used only by Stryker (see stryker.conf.json).
 *
 * Deliberately unit-tests-only and free of any `projects` array or coverage
 * thresholds: Stryker drives coverage itself, and a failing global threshold
 * would abort every mutant run.
 */
const path = require('node:path');
const { globals, unit } = require('./jest.base');

module.exports = {
  ...globals,
  ...unit,
  rootDir: __dirname,
  // For each mutant, only the specs that cover it are loaded, and not every spec related to its file.
  filter: '<rootDir>/test/utils/stryker-covering-filter.cjs',
  // For a mutant the specs whose tests take the least time are run first.
  testSequencer: path.join(__dirname, 'test', 'utils', 'stryker-sequencer.cjs'),
  // Once a test has failed for a mutant, no more tests are run for it. Absolute: Stryker resolves the path itself, without <rootDir>.
  testEnvironment: path.join(__dirname, 'test', 'utils', 'stryker-bail-environment.cjs'),
  // Stryker reports its own progress; per-mutant jest output is noise.
  reporters: ['default'],
};
