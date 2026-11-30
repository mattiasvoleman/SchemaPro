'use strict';

/**
 * The order of the spec files in the mutation run (jest.mutation.config.js): for a mutant, the spec whose tests took the least time in
 * the dry run goes first, and one whose time is not known goes last.
 *
 * A mutant's run stops at the first test that fails (stryker-bail-environment.cjs), so what comes first decides what a killed mutant costs.
 * Jest's own order is the worst there is for that: after what failed last time it has the longest spec first, or the largest file where
 * it has no time, because it is made to fill several workers. Here there is one spec at a time. The order cannot change a verdict: a mutant
 * is killed when any of its tests fails, and one that no test fails for has all of them run.
 *
 * In the dry run (no active mutant), and where there is no list of times, the order is Jest's own.
 */
const { default: Sequencer } = require('@jest/test-sequencer');
const { coveringList, specOf } = require('./stryker-covering-list.cjs');

module.exports = class StrykerSequencer extends Sequencer {
  sort(tests) {
    const list = process.env.__STRYKER_ACTIVE_MUTANT__ === undefined ? null : coveringList();
    if (!list?.ms) return super.sort(tests);
    const times = new Map(list.specs.map((spec, i) => [spec, list.ms[i]]));
    const timeOf = ({ path }) => times.get(specOf(path)) ?? Number.MAX_VALUE;
    return [...tests].sort((a, b) => timeOf(a) - timeOf(b) || (a.path < b.path ? -1 : 1));
  }
};
