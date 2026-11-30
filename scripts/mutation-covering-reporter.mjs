/**
 * A Stryker reporter that writes which spec files cover each mutant, to
 * $MUTATION_COVERING_SPECS, for the Jest filter in
 * test/utils/stryker-covering-filter.cjs. See mutation-covering-specs.mjs for why.
 *
 * Stryker calls a reporter's method and goes on without waiting for a promise,
 * so the file is written synchronously, inside the event that comes before the
 * first mutant is scheduled: no mutant runs without it. If writing it fails,
 * Stryker logs the error and goes on, and the filter, finding no file, lets
 * every related spec through, as before: slow, with the same result.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { declareClassPlugin, PluginKind } from '@stryker-mutator/api/plugin';
import { coveringSpecs } from './mutation-covering-specs.mjs';

const OUT = process.env.MUTATION_COVERING_SPECS;

class CoveringReporter {
  constructor() {
    this.tests = null;
  }

  onDryRunCompleted({ result }) {
    this.tests = result.tests;
  }

  onMutationTestingPlanReady({ mutantPlans }) {
    if (!OUT || this.tests === null) return;
    const covering = coveringSpecs(this.tests, mutantPlans, process.cwd());
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(covering) + '\n');
    const lists = Object.values(covering.mutants);
    const mean = lists.length === 0 ? 0 : lists.reduce((sum, list) => sum + list.length, 0) / lists.length;
    console.log(`COVERING-SPECS ${lists.length} mutants with ${mean.toFixed(1)} spec files each on average, of the slice's ${covering.specs.length}`);
  }
}
CoveringReporter.inject = [];

export const strykerPlugins = [declareClassPlugin(PluginKind.Reporter, 'covering', CoveringReporter)];
