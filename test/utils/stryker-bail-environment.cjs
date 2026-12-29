'use strict';

/**
 * The Jest environment of the mutation run (jest.mutation.config.js): once a test has failed for a mutant, no more tests are run
 * for it.
 *
 * WHY. One failed test is enough for Stryker to call a mutant killed, and Stryker means a run to stop there (its `disableBail` is
 * off by default, and of the tests that failed it reports the first). But Jest has no bail for a run started from code
 * (jest#11766), so Stryker's Jest runner (9.6.1) turns it off and every covering test is run for every mutant. The covering tests
 * of src/swaps/swap-make-room.ts take 63 s a mutant, which makes the file's 375 mutants at least 98 minutes for the four test
 * processes of a job that was then cancelled at 90. Nearly all of it is one function, so it cannot be dealt in line ranges, and the dear
 * tests hold the answer to an exhaustive check, so they are not made smaller.
 *
 * THE VERDICT IS THE SAME, WITH TWO EXCEPTIONS (below). Stryker's runner calls a run an error when a spec crashed while it loaded, and otherwise the mutant is killed
 * when any test failed and survives when none did; tests that were skipped count for nothing. Here a test is skipped only when one has
 * failed, so a mutant no test fails for has all its tests run. Every spec is still loaded, so one that crashes while it loads
 * still makes the run an error. What can differ is (1) a run that failed a test and after it ran into Stryker's time limit or hit limit:
 * that was a Timeout and is now Killed, and both count as detected; and (2) one that failed a test and in a later spec then threw in an
 * afterAll, or ended the process: that was a runtime error, which counts for nothing, and is now Killed, because the later spec's tests
 * and hooks are not run. The second moves the score, up where it happens.
 *
 * HOW. jest-circus tells the environment of a test before it decides whether to skip it, and of a group before it runs the
 * group's beforeAll, so a group that has begun still gets its afterAll. Stryker wraps this class in its own, which calls
 * handleTestEvent here first, and the path in the config is absolute because Stryker resolves it without Jest's <rootDir>.
 *
 * Stryker sets __STRYKER_ACTIVE_MUTANT__ before it starts Jest for a mutant, and takes it away after. Jest loads this file with
 * Node's own require, so `killed` is shared by all the spec files of a run. The next mutant has another id, and in the dry run
 * (no active mutant) every test is run.
 */
const { TestEnvironment } = require('jest-environment-node');

/** The mutant a test has failed for, the last one this process ran into. */
let killed;

module.exports = class StrykerBailEnvironment extends TestEnvironment {
  async handleTestEvent(event) {
    const mutant = process.env.__STRYKER_ACTIVE_MUTANT__;
    if (mutant === undefined) {
      killed = undefined;
      return;
    }
    if (event.name === 'test_done' && event.test.errors.length > 0) killed = mutant;
    if (killed !== mutant) return;
    if (event.name === 'test_start') event.test.mode = 'skip';
    if (event.name === 'run_describe_start') event.describeBlock.mode = 'skip';
  }
};
