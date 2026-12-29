import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The `a11y` project of web/playwright.config.ts runs in ci.yml's job `a11y`, in shards that are together the whole of it (A11y-2).
 *
 * Playwright's `--shard=i/n` deals every test of a project to one of n parts, so that nothing is lost there. What can lose tests is the workflow and the config around it: a matrix that does not run
 * every i of n, a filter on the command, a step that is skipped or may fail, a shard cancelled because another failed, the config narrowing the project in CI, or the job gone and the project run
 * nowhere. `holes` names each of these, and is tried on copies of the real workflow with one fault each, so that it is shown to be able to fail. It also holds the run's own end
 * (`--global-timeout`) to come before the job's limit, so that a hang is reported.
 *
 * It reads files and imports nothing from src/, so no Stryker slice runs it.
 */
const ROOT = join(__dirname, '..');
const workflow = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const config = readFileSync(join(ROOT, 'web/playwright.config.ts'), 'utf8');

/** The lines of a top-level job, from its key to the line before the next one's; none when there is no such job. */
function job(text: string, key: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^ {2}${key}:\\s*(?:#.*)?$`).test(line));
  if (start < 0) return [];
  const next = lines.findIndex((line, index) => index > start && /^( {2})?[A-Za-z_][\w-]*:/.test(line));
  return lines.slice(start, next < 0 ? undefined : next);
}

/** What is wrong with how a workflow runs the `a11y` project, one line each; none when every test of it is run. */
function holes(text: string): string[] {
  const lines = job(text, 'a11y').filter((line) => !/^\s*#/.test(line));
  if (lines.length === 0) return ['there is no job `a11y`'];
  const found: string[] = [];
  const runs = lines.flatMap((line) => /\bplaywright test\b(.*)$/.exec(line)?.[1]?.trim() ?? []);
  const command = /^--project=a11y --shard=\$\{\{ matrix\.shard \}\}\/(\d+)(?: --global-timeout=(\d+))?$/.exec(runs[0] ?? '');
  const total = Number(command?.[1] ?? 0);
  if (runs.length !== 1 || total < 1) found.push(`the job runs ${JSON.stringify(runs)} and not the whole project's shard alone: --project=a11y --shard=\${{ matrix.shard }}/N`);
  // The run's own end, with five minutes left for the setup and the report: a job cut off at its limit may leave none.
  const limit = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(lines.join('\n'))?.[1] ?? 0);
  const own = Number(command?.[2] ?? 0) / 60_000;
  if (!(own > 0 && own <= limit - 5)) found.push(`the run ends itself after ${own} minutes and the job after ${limit}: --global-timeout is to be at most ${limit - 5} minutes`);
  const matrix = /^ {8}shard: \[([^\]]*)\]\s*$/m.exec(lines.join('\n'))?.[1]?.split(',').map((n) => Number(n.trim()));
  const every = Array.from({ length: total }, (_, at) => at + 1);
  if (JSON.stringify(matrix) !== JSON.stringify(every)) found.push(`the matrix runs shards ${JSON.stringify(matrix)} of ${total}: every one of ${JSON.stringify(every)} is to run`);
  if (!lines.includes(`    name: Web — accessibility (\${{ matrix.shard }}/${total})`)) found.push('the job is not named "Web — accessibility (<shard>/<total>)", with the total of the command');
  if (!lines.includes('      fail-fast: false')) found.push('a shard that fails cancels the others (fail-fast is not false): every one is to report');
  // A job or a step that is skipped or allowed to fail, or a matrix with rows taken out, is a shard that was not tried. The upload of the report alone says `if:`, to run when the tests failed.
  const skips = lines.filter((line) => /^\s*(-\s+)?(if|continue-on-error|exclude|include):/.test(line) && line.trim() !== 'if: always()');
  if (skips.length > 0) found.push(`what can skip or forgive a shard: ${skips.map((line) => line.trim()).join(', ')}`);
  return found;
}

describe('the accessibility suite in CI', () => {
  it('is run whole, by the shards of one job', () => {
    expect(holes(workflow)).toEqual([]);
  });

  it('is run by that job and by no other of ci.yml', () => {
    const naming = workflow.split(/\r?\n/).filter((line) => !/^\s*#/.test(line) && /--project=a11y\b/.test(line));
    expect(naming).toHaveLength(1);
    expect(job(workflow, 'a11y')).toContain(naming[0]);
  });

  // The crawl of every page's buttons is one module run in thirds by three files (web/e2e/overlays-crawl.ts): a third that no file calls is a third of the pages that nothing tries.
  it('runs each third of the crawl from a file of the project', () => {
    const calls = readdirSync(join(ROOT, 'web/e2e'))
      .filter((file) => /a11y\.spec\.ts$/.test(file))
      .flatMap((file) => [...readFileSync(join(ROOT, 'web/e2e', file), 'utf8').matchAll(/^crawlPages\((\d)\);$/gm)].map((call) => Number(call[1])));
    expect(calls.sort()).toEqual([0, 1, 2]);
    const crawl = readFileSync(join(ROOT, 'web/e2e/overlays-crawl.ts'), 'utf8');
    expect(crawl).toContain('if (at++ % 3 !== part) continue;');
  });

  it('is narrowed by nothing in the config: no filter and no shard of its own', () => {
    expect(config).toContain('testMatch: /(a11y|a11y-app|aria)\\.spec\\.ts/');
    expect(config).not.toMatch(/^\s*(grep|grepInvert|testIgnore|shard)\s*:/m);
    // A test.only committed would narrow every shard to it: CI refuses it (g783: one shard ran one test, the other none, both exit 0).
    expect(config).toMatch(/^\s*forbidOnly: isCI,/m);
  });

  it.each<[string, (text: string) => string]>([
    ['a shard that the matrix does not run', (text) => text.replace('shard: [1, 2, 3]', 'shard: [1, 2]')],
    ['a quarter of which three run', (text) => text.replace('--shard=${{ matrix.shard }}/3', '--shard=${{ matrix.shard }}/4').replace('(${{ matrix.shard }}/3)', '(${{ matrix.shard }}/4)')],
    ['a filter on the command', (text) => text.replace('--global-timeout=3000000', '--global-timeout=3000000 --grep-invert overlays')],
    ['a file named on the command', (text) => text.replace('--shard=${{ matrix.shard }}/3', '--shard=${{ matrix.shard }}/3 aria.spec')],
    ['no end of its own', (text) => text.replace(' --global-timeout=3000000', '')],
    ['an end that comes with the job’s', (text) => text.replace('--global-timeout=3000000', '--global-timeout=3600000')],
    ['a shard cancelled with the others', (text) => text.replace('      fail-fast: false\n', '')],
    ['a skipped job', (text) => text.replace('  a11y:\n', "  a11y:\n    if: github.event_name == 'push'\n")],
    ['a step that may fail', (text) => text.replace('      - name: Accessibility (axe-core)\n', '      - name: Accessibility (axe-core)\n        continue-on-error: true\n')],
    ['a matrix with a row taken out', (text) => text.replace('        shard: [1, 2, 3]\n', '        shard: [1, 2, 3]\n        exclude:\n          - shard: 2\n')],
    ['the job gone', (text) => text.replace('  a11y:\n', '  other:\n')],
  ])('is not let off with %s', (_fault, mutate) => {
    const faulty = mutate(workflow);
    expect(faulty).not.toBe(workflow);
    expect(holes(faulty)).not.toEqual([]);
  });
});
