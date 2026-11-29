/**
 * Which spec files hold the tests that cover each mutant, for the Jest filter
 * test/utils/stryker-covering-filter.cjs. mutation-covering-reporter.mjs
 * writes the answer once Stryker has planned its run. Kept out of the reporter so
 * that it is tested without Stryker installed.
 *
 * WHY. Stryker's jest runner (9.6.1) starts Jest once per mutant with
 * `--findRelatedTests <the mutated file>` and a `testNamePattern` of the tests
 * that cover it. The pattern skips tests and not files: every spec that imports
 * the file, directly or through others, is loaded for every mutant in it, and
 * all but the covering ones then run nothing. With 147 specs related to
 * src/calendar/lesson-roster.ts, one mutant's Jest took 17 to 33 CPU seconds,
 * and 0.2 to 0.7 with the one spec that has the tests (2026-11-29, a laptop, the
 * same 15 tests run both times). In the logs of seven nights what a mutant of a
 * file cost follows the number of specs related to the file (a straight line,
 * R² 0.76 to 0.99 a night), and that number grows: there were 284 unit specs
 * when the slices were dealt on 2026-11-02 and 607 on 2026-11-29. Six nights
 * were cancelled at 90 minutes, the last with 893 of its 5,417 mutants run.
 *
 * WHAT IS RETURNED. `specs` is the spec files, relative to `root`, and
 * `mutants` maps a mutant's id to indices into it. `tests` is the dry run's
 * list: a test's id is its full name, so two specs that have a test of the same
 * name share an id, and a mutant that id covers gets both of them. A mutant is
 * left out, and then runs against every related spec as before, when it has no
 * test filter (a static mutant that is run against everything), or when a test
 * that covers it is in a file nobody named.
 */

import { relative } from 'node:path';

export function coveringSpecs(tests, mutantPlans, root) {
  const specs = [];
  const indexOf = new Map();
  // A test's id → the indices of the spec files that have a test of that name, or null where one of them is unknown.
  const filesOf = new Map();
  for (const test of tests) {
    if (!test.fileName) {
      filesOf.set(test.id, null);
      continue;
    }
    const spec = relative(root, test.fileName);
    if (!indexOf.has(spec)) indexOf.set(spec, specs.push(spec) - 1);
    if (!filesOf.has(test.id)) filesOf.set(test.id, new Set());
    filesOf.get(test.id)?.add(indexOf.get(spec));
  }

  const mutants = {};
  for (const plan of mutantPlans) {
    const ids = plan.plan === 'Run' ? plan.runOptions.testFilter : undefined;
    if (!ids?.length) continue;
    const files = ids.map((id) => filesOf.get(id) ?? null);
    if (files.includes(null)) continue;
    mutants[plan.mutant.id] = [...new Set(files.flatMap((set) => [...set]))].sort((a, b) => a - b);
  }
  return { specs, mutants };
}
