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
 * WHAT IT CHANGES. A spec that is not loaded cannot fail to load. Stryker calls
 * a mutant RuntimeError, which counts as neither detected nor undetected, when
 * any spec of the run crashes while it loads, whatever the tests of the others
 * say. Without the list that could be a spec with no test that covers the
 * mutant, one that runs the mutated code at its top level; with it only the
 * covering specs decide. Checked with plain Jest on 2026-11-29: over 1,508
 * statements of 12 files, with Istanbul's count of which specs hit each, the
 * filter kept every spec with a test that hits the statement; and of 19 mutants
 * made by hand in class-halves.ts and stored-conflicts.ts, run both ways, 17 had
 * the same verdict and the same failing tests, and two went from RuntimeError
 * to Killed, both held back by placement-refusal-lines.spec.ts, which loads
 * the code and tests none of it. A crash while a covering spec loads is still a
 * RuntimeError. So a score can move either way, and a floor measured without
 * the filter is not one measured with it.
 *
 * WHAT IS RETURNED. `specs` is the spec files, relative to `root`, `ms` what
 * the tests of each took together in the dry run, which the specs are run in
 * the order of (test/utils/stryker-sequencer.cjs), and
 * `mutants` maps a mutant's id to indices into `specs`. `tests` is the dry run's
 * list: a test's id is its full name, so two specs that have a test of the same
 * name share an id, and a mutant that id covers gets both of them. A mutant is
 * left out, and then runs against every related spec as before, when it has no
 * test filter (a static mutant that is run against everything), or when a test
 * that covers it is in a file nobody named.
 */

import { relative } from 'node:path';

export function coveringSpecs(tests, mutantPlans, root) {
  const specs = [];
  const ms = [];
  const indexOf = new Map();
  // A test's id → the indices of the spec files that have a test of that name, or null where one of them is unknown.
  const filesOf = new Map();
  for (const test of tests) {
    if (!test.fileName) {
      filesOf.set(test.id, null);
      continue;
    }
    const spec = relative(root, test.fileName);
    if (!indexOf.has(spec)) {
      indexOf.set(spec, specs.push(spec) - 1);
      ms.push(0);
    }
    ms[indexOf.get(spec)] += test.timeSpentMs ?? 0;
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
  return { specs, ms, mutants };
}
