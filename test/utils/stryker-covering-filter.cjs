'use strict';

/**
 * A Jest filter (jest.mutation.config.js) that loads, for one mutant, only the specs that hold the tests that cover it.
 *
 * Jest finds the specs related to the mutated file first and passes their paths here, so this can only take specs away. Those it
 * takes away have no test that covers the mutant: Jest would load each of them and then skip its tests, by Stryker's
 * testNamePattern. scripts/mutation-covering-specs.mjs has the measurements and says which mutants are in the list.
 *
 * Everything is let through, as if there were no filter:
 *  - in the dry run (no active mutant), which has to run every related spec to learn which tests cover what;
 *  - where there is no list: a run that mutation-slice.mjs did not start, or a list that could not be written;
 *  - for a mutant the list does not have;
 *  - where no related spec is in the mutant's list. Jest would then run nothing, and Stryker reads a run of nothing as a mutant
 *    that survived.
 *
 * Stryker sets __STRYKER_ACTIVE_MUTANT__ in its runner process before it starts Jest there. stryker-covering-list.cjs reads the list.
 *
 * Jest 30 wants `filtered` as the paths themselves. Jest 29 took `{ test }` objects, and under Jest 30 those match no spec, so every
 * mutant would run nothing (scripts/mutation-covering-specs.test.mjs fails then).
 */
const { coveringList, specOf } = require('./stryker-covering-list.cjs');

module.exports = async function coveringFilter(testPaths) {
  const all = { filtered: testPaths };
  const mutant = process.env.__STRYKER_ACTIVE_MUTANT__;
  if (mutant === undefined) return all;
  const list = coveringList();
  const indices = list?.mutants[mutant];
  if (indices === undefined) return all;
  const specs = new Set(indices.map((i) => list.specs[i]));
  const filtered = testPaths.filter((path) => specs.has(specOf(path)));
  return filtered.length > 0 ? { filtered } : all;
};
