import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The API's image installs with the npm the lock is written for. CI pins npm 11 in every job that runs `npm ci`, and
 * package.json's engines ask for ^11, but the Dockerfile used the base image's own npm 10, which reads the lock's
 * overrides differently: after jest 30 its `npm ci` refused the lock ("Missing: glob@13.0.7 from lock file") and
 * Railway kept the previous image of the API for every merge after it. CI does not build the image, so nothing here
 * saw it. This holds the Dockerfile, CI and the engines to one npm major, and the pin before the install.
 */
const ROOT = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

describe('the npm the API image installs with', () => {
  const dockerfile = read('Dockerfile');
  const pin = /^RUN npm install -g npm@(\d+)\.(\d+)\.(\d+)\b/m.exec(dockerfile);

  it('is pinned to an exact version in the Dockerfile', () => {
    expect(pin).not.toBeNull();
  });

  it('is installed before the first `npm ci`', () => {
    const install = /^RUN npm ci\b/m.exec(dockerfile);
    expect(install).not.toBeNull();
    expect(pin!.index).toBeLessThan(install!.index);
  });

  it('has the major that package.json asks for and that CI installs', () => {
    const major = pin![1];
    const engines = (JSON.parse(read('package.json')) as { engines: { npm: string } }).engines.npm;
    expect(engines).toBe(`^${major}`);
    const workflows = ['.github/workflows/ci.yml', '.github/workflows/quality-gates.yml'].map(read).join('\n');
    const ciPins = [...workflows.matchAll(/npm install -g npm@(\d+)/g)].map((match) => match[1]);
    expect(ciPins.length).toBeGreaterThan(0);
    expect(new Set(ciPins)).toEqual(new Set([major]));
  });
});
