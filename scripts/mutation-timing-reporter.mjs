/**
 * A Stryker reporter that records what each file cost, for scripts/mutation-slice.mjs.
 *
 * Mutants arrive in file order, so the wall time between one result and the
 * next, summed per file, is the time that file held the runner (four test
 * processes at once, so it is the file's share of the run and not a single
 * mutant's latency). Mutants that need no test run — no coverage, ignored —
 * arrive at once and cost nothing. Next to it the file records what Stryker
 * planned for it from the dry run: how many mutants had to be run, and the
 * summed net time of the tests that cover them. 2026-11-02's slices showed that
 * the planned time does not predict the wall time (Stryker estimated static
 * mutants at 59% of a slice's time and leaving them out saved far less), so
 * both are kept and the measured one is what the slices are dealt by.
 *
 * Written to $MUTATION_TIMING_FILE every 200 results and when Stryker winds
 * up, and a line per file ("FILE-TIME <ms> <results> <planned runs> <file>")
 * goes to the log each time the file changes, so a job that is cancelled still
 * leaves what it had, in the log as well as in the artifact.
 *
 * While the mutants run, a line a minute ("MEMORY <MB>") says how little memory the
 * machine had available at the lowest, sampled every second. A mutant that makes a
 * loop allocate without end can take the runner with it: the job dies with "shutdown
 * signal" or "lost communication" and no artifact is uploaded. Where the log is
 * kept, its last lines tell a runner that ran out of memory from one that did not.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
import { dirname, relative } from 'node:path';
import { declareClassPlugin, PluginKind } from '@stryker-mutator/api/plugin';

const OUT = process.env.MUTATION_TIMING_FILE;
// For finding a mutant that hurts the runner: the plan, in the order Stryker runs it.
// MUTATION_PLAN_ONLY=1 stops after writing it, before any mutant is run.
const PLAN_OUT = process.env.MUTATION_PLAN_FILE;

const relativeToProject = (file) => relative(process.cwd(), file);

class TimingReporter {
  constructor() {
    this.files = new Map();
    this.last = Date.now();
    this.results = 0;
    this.current = null;
  }

  entry(file) {
    if (!this.files.has(file)) {
      this.files.set(file, { ms: 0, mutants: 0, run: 0, plannedNetMs: 0, plannedTests: 0, statuses: {} });
    }
    return this.files.get(file);
  }

  onMutationTestingPlanReady({ mutantPlans }) {
    if (PLAN_OUT) {
      mkdirSync(dirname(PLAN_OUT), { recursive: true });
      const rows = mutantPlans.map((p, i) => [i, p.plan, relativeToProject(p.mutant.fileName), p.mutant.location?.start?.line, p.mutant.mutatorName, p.mutant.replacement]);
      writeFileSync(PLAN_OUT, JSON.stringify(rows) + '\n');
      if (process.env.MUTATION_PLAN_ONLY === '1') process.exit(0);
    }
    for (const plan of mutantPlans) {
      const entry = this.entry(relativeToProject(plan.mutant.fileName));
      entry.mutants++;
      if (plan.plan === 'Run') {
        entry.run++;
        entry.plannedNetMs += plan.netTime ?? 0;
        entry.plannedTests += plan.runOptions?.testFilter?.length ?? 0;
      }
    }
    this.last = Date.now();
    this.watchMemory();
  }

  /** The timer does not keep Stryker alive, and stops with the run. */
  watchMemory() {
    let lowest = Infinity;
    let samples = 0;
    this.memory = setInterval(() => {
      lowest = Math.min(lowest, freemem());
      if (++samples % 60 !== 0) return;
      console.log(`MEMORY ${Math.round(lowest / 1_048_576)} MB available at the lowest in the last minute`);
      lowest = Infinity;
    }, 1000);
    this.memory.unref();
  }

  onMutantTested(result) {
    const now = Date.now();
    const file = relativeToProject(result.fileName);
    if (this.current !== null && this.current !== file) this.line(this.current);
    this.current = file;
    const entry = this.entry(file);
    entry.ms += now - this.last;
    entry.statuses[result.status] = (entry.statuses[result.status] ?? 0) + 1;
    this.last = now;
    if (++this.results % 200 === 0) this.write();
  }

  wrapUp() {
    clearInterval(this.memory);
    if (this.current !== null) this.line(this.current);
    this.write();
  }

  line(file) {
    const e = this.files.get(file);
    const done = Object.values(e.statuses).reduce((sum, n) => sum + n, 0);
    console.log(`FILE-TIME ${e.ms} ${done} ${e.run} ${file}`);
  }

  write() {
    if (!OUT) return;
    mkdirSync(dirname(OUT), { recursive: true });
    const files = Object.fromEntries([...this.files].sort(([a], [b]) => (a < b ? -1 : 1)));
    writeFileSync(OUT, JSON.stringify({ results: this.results, files }, null, 1) + '\n');
  }
}
TimingReporter.inject = [];

export const strykerPlugins = [declareClassPlugin(PluginKind.Reporter, 'timing', TimingReporter)];
