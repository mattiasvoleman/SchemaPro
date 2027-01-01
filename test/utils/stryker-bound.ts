/**
 * A bound on how long code may take, for a spec that guards the cost of a reader or a calculation against a regression.
 *
 * Under Stryker the code under test is instrumented: every statement reports the test that reached it, and every mutant is a switch
 * the code reads on each pass. That is not "several times" the plain cost but ten to a hundred times it for a loop over characters or
 * rows: the nightly slices of 2026-11-25 and 2026-11-29 took 2.8 to 5.3 s for cases of 50 to 260 ms plain. A bound held there measures
 * the instrumentation and the runner, not the code, and fails the first test run (the dry run) before one mutant is tried. A mutant
 * that does make the code slow is caught by Stryker itself, by its hit limit or its timeout (stryker.conf.json: timeoutMS and
 * timeoutFactor), and both count as detected. So a bound holds in every ordinary run and not in a mutation run.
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

/**
 * How large an input is: `full` in an ordinary run, and `underStryker` in a mutation run. For a test whose input is large only to
 * show that the code copes with the size.
 *
 * timeBound lets such a test take its time under Stryker, but the time is still spent: for every mutant the test covers, and first in
 * the dry run, which Stryker ends after five minutes. On 2026-11-30 slice 18's dry run did not finish in that time. Two tests fed
 * schedule-exchange/csv.ts, which reads a character at a time, about 29.5 million characters, and 60 % of the statements and branches
 * Istanbul counted in that slice's files went away with the small sizes. Istanbul's count is not Stryker's time: the two tests are
 * the likely cause, and a run of the slice is what shows it.
 *
 * An ordinary run proves the full size. Keep the smaller one large enough that every assertion still means what it says.
 */
export function strykerSize(full: number, underStryker: number): number {
  return (globalThis as { __stryker__?: unknown }).__stryker__ === undefined ? full : underStryker;
}

/**
 * The CPU time a call takes, in milliseconds: the least of up to three measurements, where one is enough when it is under the bound.
 * The bound is the one the spec then compares with, read through timeBound.
 *
 * CPU time rather than the clock on the wall: the machine is shared, and the wall clock counts the other processes too. It still counts
 * what the process's other threads did meanwhile and the collection of a heap the code did not fill. In CI every suite shares one
 * process, with a heap near 2 GB: a case of untis-gpu.spec.ts that costs 0.4 to 0.6 s there read 1.5 s three times on 2026-12-31, while
 * five measurements in a row on each of three inputs stayed under 0.62. What is added falls on single measurements; code that is
 * slow at every call is slow in all three, so the bound itself stands.
 *
 * The call is made again when the first was slow, so it must bear being made more than once, and each call must cost the same: code that
 * remembers answers between calls is slow only in the first, and the least of three then hides it. No code measured here does today
 * (the memos in lesson-table.ts and asc-xml.ts live for one call); a spec for code that does must give each call new input.
 */
export function cpuMillis<T>(bound: number, body: () => T): { result: T; ms: number } {
  const measure = (): { result: T; ms: number } => {
    const before = process.cpuUsage();
    const result = body();
    const used = process.cpuUsage(before);
    return { result, ms: (used.user + used.system) / 1000 };
  };
  let least = measure();
  for (let again = 0; again < 2 && least.ms >= bound; again += 1) {
    const next = measure();
    if (next.ms < least.ms) least = next;
  }
  return least;
}
