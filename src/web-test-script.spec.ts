import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * `npm test` in web/ runs the Playwright projects the machine can run, and the two that need other browsers are run by name (g496 L-6).
 *
 * `playwright test` with no project runs every project in web/playwright.config.ts, among them pseudonym-firefox and pseudonym-webkit, which need Firefox and WebKit: CI installs Chromium
 * only and names its projects (ci.yml), so `npm test` was a command that failed on a machine set up like CI. The script now names the projects and `test:pseudonym-browsers` names the two;
 * this holds the two lists to the projects of the config, so that a project added there is run by one of them and not by neither. What the second needs is said by its `pre` script every time it
 * is run, since the script's name does not (g708 F11 a): the browsers and a production build served with E2E_STUB_PORT, which the comment at the projects in the config also says.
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

  it('say what `test:pseudonym-browsers` needs before it runs: the browsers to install, and a production build with E2E_STUB_PORT', () => {
    const before = scripts['pretest:pseudonym-browsers'];
    expect(before).toContain('npx playwright install firefox webkit');
    expect(before).toContain('E2E_STUB_PORT');
    expect(before).toContain('npm run build && npm run start');
    // npm runs a `pre` script of the same name by itself, and that is the only thing that makes the message appear.
    expect(scripts['test:pseudonym-browsers']).toBeDefined();
    // The message is not a Playwright project's name: it must not be read as one of the two lists above.
    expect(namedBy(before)).toEqual([]);
    // What the message says is what the config says (the comment above the two projects).
    expect(config).toContain('npx playwright install firefox webkit');
    expect(config).toContain('E2E_STUB_PORT');
  });
});
