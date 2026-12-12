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
 *
 * A list that is written and wrong is another matter: the tests that could kill
 * a mutant are not run, and Stryker calls it a survivor. So the list is held to
 * Stryker's plan first (listProblems). If it is wrong, the run ends here, before
 * the first mutant: no mutant has a verdict, there is no report, and
 * mutation-slice.mjs makes the night red. A list that cannot be made at all is not
 * a wrong one, and the run goes on without it in four cases (g588 L-8): the variable
 * is not set (a direct `npx stryker run`; mutation-slice.mjs always sets it), the dry
 * run never reported its tests, an exception is thrown while the list is made or
 * held to the plan (Stryker logs it, as above), and a plan without a mutant (the file
 * is written with none). The floors are measured with a list, and without it a slice
 * can take longer than its job.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { declareClassPlugin, PluginKind } from '@stryker-mutator/api/plugin';
import { coveringSpecs, listProblems } from './mutation-covering-specs.mjs';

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
    const problems = listProblems(covering, this.tests, mutantPlans, process.cwd());
    if (problems.length > 0) {
      const first = problems.slice(0, 3).join('; ');
      console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}The list of the specs that cover each mutant is wrong for ${problems.length} of its mutants, so none is run: ${first}${problems.length > 3 ? '; …' : ''}. Mend coveringSpecs in scripts/mutation-covering-specs.mjs.`);
      process.exit(1);
    }
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(covering) + '\n');
    const lists = Object.values(covering.mutants);
    const mean = lists.length === 0 ? 0 : lists.reduce((sum, list) => sum + list.length, 0) / lists.length;
    console.log(`COVERING-SPECS ${lists.length} mutants with ${mean.toFixed(1)} spec files each on average, of the slice's ${covering.specs.length}`);
  }
}
CoveringReporter.inject = [];

export const strykerPlugins = [declareClassPlugin(PluginKind.Reporter, 'covering', CoveringReporter)];
