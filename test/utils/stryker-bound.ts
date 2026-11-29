/**
 * A bound on how long code may take, for a spec that guards the cost of a reader or a calculation against a regression.
 *
 * Under Stryker the code under test is instrumented: every statement reports the test that reached it, and every mutant is a switch
 * the code reads on each pass. That is not "several times" the plain cost but ten to a hundred times it for a loop over characters or
 * rows: the nightly slices of 2026-11-25 and 2026-11-29 took 2.8 to 5.3 s for cases of 50 to 260 ms plain. A bound held there measures
 * the instrumentation and the runner, not the code, and fails the first test run (the dry run) before one mutant is tried. A mutant
 * that does make the code slow is caught by Stryker itself, by its hit limit or its timeout (10 s and 1.5 times the covering tests'
 * time), and both count as detected. So a bound holds in every ordinary run and not in a mutation run.
 *
 * The question is asked when the bound is read, not when this module loads: by then Stryker's test environment and the instrumented
 * files have both put their counters on `globalThis.__stryker__` (Stryker's default namespace; stryker.conf.json does not change it),
 * whichever way the run was started.
 *
 * Every spec that compares a measured time with a bound goes through here (src/stryker-time-bounds.spec.ts holds them to it), so
 * that the next one is not found by a red night.
 */
export function timeBound(ms: number): number {
  return (globalThis as { __stryker__?: unknown }).__stryker__ === undefined ? ms : Number.POSITIVE_INFINITY;
}
