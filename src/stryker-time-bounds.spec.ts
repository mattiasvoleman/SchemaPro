import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { cpuMillis, strykerSize, timeBound } from '../test/utils/stryker-bound';

/*
 * A spec that compares how long code took with a bound goes through timeBound (test/utils/stryker-bound.ts).
 *
 * Under Stryker the code is instrumented and a loop over rows or characters costs ten to a hundred times its plain time, so a bound that a
 * plain run holds with room to spare is broken in the first test run, before one mutant is tried, and the whole night's slice is red
 * (slice 13 on 2026-11-29 and slice 9 on 2026-11-25, at 2.8 to 5.3 s against 1.5 s). The spec that is found is the one whose code is
 * dealt that night; the others wait for theirs. This reads the specs, so the next one is found here and not by a red night.
 *
 * This spec imports nothing from src, so no Stryker slice runs it; it is for the ordinary run.
 */
const SRC = __dirname;

/** The ways a spec in this repo measures how long a call took, and compares it with a bound. */
const MEASURES = /cpuMillis\(|process\.hrtime|performance\.now\(|process\.cpuUsage\(|Date\.now\(\) - [A-Za-z_]\w*\)\.toBeLessThan|(?:const|let) \w+ = Date\.now\(\) - [A-Za-z_]\w*;/;

/**
 * Specs that wait on a real timer of tens of milliseconds (a server that never answers, a lane that gives up after 25 or 80 ms) and
 * hold the wait to a second or two. Instrumentation does not stretch a wait, and what the bound proves is that the wait ends.
 */
const WAITS = new Set(['notifications/expo-push.client.spec.ts', 'notifications/notification-delivery.service.spec.ts']);

const specs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__fixtures__' ? [] : specs(path);
    return entry.name.endsWith('.spec.ts') && path !== __filename ? [path] : [];
  });

describe('the time bounds the specs hold, under Stryker', () => {
  const measuring = specs(SRC)
    .map((path) => ({ file: relative(SRC, path), text: readFileSync(path, 'utf8') }))
    .filter(({ text }) => MEASURES.test(text));

  it('finds the specs that measure time (the pattern is not vacuous)', () => {
    expect(measuring.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        'schedule-exchange/untis-gpu.spec.ts',
        'schedule-exchange/reader-limits.spec.ts',
        'schedule-exchange/asc-xml.spec.ts',
        'common/timplan-planned.spec.ts',
        'common/timplan-scheduled.spec.ts',
        'board-fill/fill-cards.spec.ts',
        'schedule-exchange/file-safety.spec.ts',
        'schedule-exchange/lesson-table.spec.ts',
      ]),
    );
  });

  it('has every one of them read its bound through timeBound, but those that only wait', () => {
    const unguarded = measuring.filter(({ file, text }) => !WAITS.has(file) && !text.includes('timeBound(')).map(({ file }) => file);
    expect(unguarded).toEqual([]);
  });

  it('names no spec in the list of waits that has gone', () => {
    const files = new Set(measuring.map(({ file }) => file));
    expect([...WAITS].filter((file) => !files.has(file))).toEqual([]);
  });

  describe('timeBound', () => {
    const global = globalThis as { __stryker__?: unknown };

    afterEach(() => {
      delete global.__stryker__;
    });

    it('is the bound in an ordinary run', () => {
      expect(global.__stryker__).toBeUndefined();
      expect(timeBound(1500)).toBe(1500);
    });

    it('is no bound while Stryker has put its counters on the global, and the question is asked when the bound is read', () => {
      const bound = timeBound;
      global.__stryker__ = {};
      expect(bound(1500)).toBe(Number.POSITIVE_INFINITY);
      expect(1e9).toBeLessThan(bound(1500));
      delete global.__stryker__;
      expect(bound(1500)).toBe(1500);
    });
  });

  describe('cpuMillis', () => {
    /** Each call costs what the list says, in milliseconds of CPU time, and answers which call it was. */
    const costing = (costs: number[]) => {
      let spent = 0;
      let calls = 0;
      jest.spyOn(process, 'cpuUsage').mockImplementation((before) => ({ user: spent * 1000 - (before?.user ?? 0), system: 0 }));
      return () => {
        spent += costs[calls]!;
        calls += 1;
        return calls;
      };
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('measures once when the first is under the bound', () => {
      expect(cpuMillis(1500, costing([400, 1]))).toEqual({ result: 1, ms: 400 });
    });

    it('measures again when the first is not, and gives the least', () => {
      expect(cpuMillis(1500, costing([1600, 400, 1]))).toEqual({ result: 2, ms: 400 });
      expect(cpuMillis(1500, costing([1500, 1700, 1600, 1]))).toEqual({ result: 1, ms: 1500 });
    });

    it('takes three measurements and no more, and again when the first is the bound itself', () => {
      expect(cpuMillis(1500, costing([1600, 1700, 400, 1]))).toEqual({ result: 3, ms: 400 });
      expect(cpuMillis(1500, costing([1500, 400]))).toEqual({ result: 2, ms: 400 });
    });

    it('counts the time of the process’s own system calls too', () => {
      jest.spyOn(process, 'cpuUsage').mockImplementation((before) => (before ? { user: 1000, system: 2000 } : { user: 0, system: 0 }));
      expect(cpuMillis(1500, () => 'x')).toEqual({ result: 'x', ms: 3 });
    });

    it('does not make slow code pass: all three are over the bound', () => {
      expect(cpuMillis(1500, costing([2000, 1900, 2100])).ms).toBeGreaterThan(1500);
    });
  });

  describe('strykerSize', () => {
    const global = globalThis as { __stryker__?: unknown };

    afterEach(() => {
      delete global.__stryker__;
    });

    it('is the size the test is about in an ordinary run, and the small one under Stryker', () => {
      expect(strykerSize(32_767, 1000)).toBe(32_767);
      global.__stryker__ = {};
      expect(strykerSize(32_767, 1000)).toBe(1000);
    });
  });
});
