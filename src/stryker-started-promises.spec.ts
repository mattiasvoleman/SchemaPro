import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/*
 * A spec starts a call where it awaits it.
 *
 * A list of promises that are started at once and awaited one by one leaves every rejection after the first with no handler, when the
 * first rejects, and Node ends the process on an unhandled rejection. In an ordinary run that is one obscure crash in place of a failed
 * test; in a mutation run it is the process of Stryker's test runner, which is started again for another try at the mutant, and a mutant
 * that ends every try is a RuntimeError, which counts for nothing in the score. In the run of all slices on 2026-11-30 there were 366 such
 * deaths in four slices, most of them with stacks through integration/ss12000-v2: ss12000-v2.contract.spec.ts started eleven calls and
 * awaited them in a loop, and one mutant that made a later one reject, tried with plain Jest, ended the process in that spec alone.
 *
 * The shape that is looked for is the one the spec had: an array typed as holding promises, filled by calls. List thunks instead
 * (`() => service.call()`), and await each where it is called. Promise.all and Promise.allSettled handle every rejection, and a spec that
 * wants one of them says so. This reads the specs, so the next spec of the kind is found here and not by a run that lost its mutants.
 *
 * This spec imports nothing from src, so no Stryker slice runs it; it is for the ordinary run.
 */
const SRC = __dirname;

/** `Array<[string, Promise<unknown>]> = [`, `Promise<X>[] = [` and `Array<Promise<X>> = [`: an array of promises filled where it is declared. */
const STARTED = /(?:Array<(?:\[(?:(?!=>)[^\]])*)?Promise<[^=]*?>\]?>|Promise<[^=]*?>\[\])\s*=\s*\[/;

const specs = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__fixtures__' ? [] : specs(path);
    return entry.name.endsWith('.spec.ts') && path !== __filename ? [path] : [];
  });

describe('a spec does not start calls it awaits later', () => {
  it('sees the shape it looks for (the pattern is not vacuous)', () => {
    expect(STARTED.test('const cases: Array<[string, Promise<unknown>]> = [')).toBe(true);
    expect(STARTED.test('const pending: Promise<void>[] = [')).toBe(true);
    expect(STARTED.test('const all: Array<Promise<number>> = [')).toBe(true);
    expect(STARTED.test('const cases: Array<[string, () => Promise<unknown>]> = [')).toBe(false);
    expect(STARTED.test('const rows: Array<[string, number]> = [')).toBe(false);
    expect(STARTED.test('const bodies: Array<[string, (exempt: unknown) => Promise<string[]>]> = [')).toBe(false);
  });

  it('finds none in the specs', () => {
    const found = specs(SRC).flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, i) => (STARTED.test(line) ? [`${relative(SRC, path)}:${i + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });
});
