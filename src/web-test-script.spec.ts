import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * `npm test` in web/ runs the Playwright projects the machine can run, and the two that need other browsers are run by name (g496 L-6).
 *
 * `playwright test` with no project runs every project in web/playwright.config.ts, among them pseudonym-firefox and pseudonym-webkit, which need Firefox and WebKit: CI installs Chromium
 * only and names its projects (ci.yml), so `npm test` was a command that failed on a machine set up like CI. The script now names the projects and `test:pseudonym-browsers` names the two;
 * this holds the two lists to the projects of the config, so that a project added there is run by one of them and not by neither.
 *
 * It reads files and imports nothing from src/, so no Stryker slice runs it.
 */
const ROOT = join(__dirname, '..');
const config = readFileSync(join(ROOT, 'web/playwright.config.ts'), 'utf8');
const scripts = (JSON.parse(readFileSync(join(ROOT, 'web/package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;

const projects = [...config.matchAll(/^\s+name: "([^"]+)",$/gm)].map((match) => match[1]!);
const namedBy = (script: string | undefined): string[] => [...(script ?? '').matchAll(/--project=(\S+)/g)].map((match) => match[1]!);
const OTHER_BROWSERS = ['pseudonym-firefox', 'pseudonym-webkit'];

describe('the Playwright projects of web/', () => {
  it('are read from the config (the check below is not vacuous)', () => {
    expect(projects.length).toBeGreaterThan(OTHER_BROWSERS.length);
    expect(projects).toEqual(expect.arrayContaining(OTHER_BROWSERS));
  });

  it('are all run by `npm test` but the two that need Firefox and WebKit', () => {
    expect([...namedBy(scripts['test'])].sort()).toEqual(projects.filter((name) => !OTHER_BROWSERS.includes(name)).sort());
  });

  it('are the two of `test:pseudonym-browsers`, which names those and no other', () => {
    expect([...namedBy(scripts['test:pseudonym-browsers'])].sort()).toEqual([...OTHER_BROWSERS].sort());
  });
});
