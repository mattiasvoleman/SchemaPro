import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The API's image installs with the npm the lock is written for. CI pins npm 11 in every job that runs `npm ci`, and
 * package.json's engines ask for ^11, but the Dockerfile used the base image's own npm 10, which reads the lock's
 * overrides differently: after jest 30 its `npm ci` refused the lock ("Missing: glob@13.0.7 from lock file") and
 * Railway kept the previous image of the API for every merge after it. ci.yml did not build the image then (only the
 * nightly Quality Gates' API-latency job did, after the merge), so nothing on a pull request saw it; its job
 * `api-image` builds it now. This holds the Dockerfile, CI and the engines to one npm major, the pin before the
 * install, and that job to the root Dockerfile.
 */
const ROOT = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const WORKFLOWS = ['.github/workflows/ci.yml', '.github/workflows/quality-gates.yml'];

describe('the npm the API image installs with', () => {
  const dockerfile = read('Dockerfile');
  const pin = /^RUN npm install -g npm@(\d+)\.(\d+)\.(\d+)\b/m.exec(dockerfile);
  // A missing pin is the first test's failure; the others stop with a sentence instead of a TypeError on null.
  const exactPin = (): RegExpExecArray => {
    if (pin === null) throw new Error('the Dockerfile has no `RUN npm install -g npm@x.y.z` line (see the first test)');
    return pin;
  };

  it('is pinned to an exact version in the Dockerfile', () => {
    expect(pin).not.toBeNull();
  });

  it('is installed before the first `npm ci`', () => {
    const install = /^RUN npm ci\b/m.exec(dockerfile);
    expect(install).not.toBeNull();
    expect(exactPin().index).toBeLessThan(install!.index);
  });

  it('has the major that package.json asks for and that CI installs', () => {
    const major = exactPin()[1];
    const engines = (JSON.parse(read('package.json')) as { engines: { npm: string } }).engines.npm;
    expect(engines).toBe(`^${major}`);
    const workflows = WORKFLOWS.map(read).join('\n');
    // Whatever follows the `@` up to its first dot, so that `npm@latest` is a major of its own and is refused.
    const ciPins = [...workflows.matchAll(/npm install -g npm@([^\s.]+)/g)].map((match) => match[1]);
    expect(ciPins.length).toBeGreaterThan(0);
    expect(new Set(ciPins)).toEqual(new Set([major]));
  });

  it('is installed in every CI job before that job runs `npm ci`', () => {
    const ran = /^\s*(?:-\s+)?(?:run:\s*)?npm ci\b/m;
    const without = WORKFLOWS.flatMap((file) =>
      // The jobs are the keys two spaces in under `jobs:`; a job's text runs to the next one.
      read(file)
        .split(/^jobs:\n/m)[1]!
        .split(/^  (?=[A-Za-z0-9_-]+:\s*$)/m)
        .filter((job) => ran.test(job))
        .filter((job) => {
          const install = ran.exec(job)!.index;
          const npm = /npm install -g npm@\d+/.exec(job);
          return npm === null || npm.index > install;
        })
        .map((job) => `${file}: ${job.split('\n')[0]!.trim()}`),
    );
    expect(without).toEqual([]);
  });

  it('is built from the root Dockerfile on every pull request, by a job of ci.yml that does not push it', () => {
    const ci = read('.github/workflows/ci.yml');
    const job = ci.split(/^  api-image:\n/m)[1]?.split(/^  (?=[A-Za-z0-9_-]+:\s*$)/m)[0];
    expect(job).toBeDefined();
    const build = /^\s+run: docker build --file Dockerfile --tag (\S+) \.$/m.exec(job!);
    expect(build).not.toBeNull();
    expect(job).not.toMatch(/docker push|--push|build-push-action|push:\s*true|docker login/);
    // The merge check counts the jobs named "API — …" and the five other families' by their prefix; any other name leaves this one unseen.
    expect(job).toMatch(/^ {4}name: API — /m);
    // Nothing holds it back or hides its verdict: no `if` or `continue-on-error` on the job or a step, and no `|| true` after a command.
    expect(job).not.toMatch(/^\s+(?:- )?(?:if|continue-on-error):/m);
    expect(job).not.toMatch(/\|\|\s*(?:true|:|exit 0)\s*$/m);
    // The image it checks is the one it built.
    expect(job).toContain(`docker run --rm --entrypoint node ${build![1]} -e '`);
    // Under `on: pull_request` with nothing under it (no paths, branches or types), so that every pull request builds it.
    expect(ci).toMatch(/^on:\n  push:\n    branches: \[main\]\n  pull_request:\n(?! )/m);
  });

  it('is what Railway builds: no file at the root that configures the build of the service in another way (g654 L-7)', () => {
    // A railway.json or railway.toml (config as code) can name another builder or its own commands for the service, a nixpacks.toml or railpack.json changes what those
    // builders do: any of them would make the image Railway deploys another than the one `api-image` builds from the Dockerfile, and nothing in a pull request would see it.
    const present = ['railway.json', 'railway.toml', 'nixpacks.toml', 'railpack.json'].filter((name) => existsSync(join(ROOT, name)));
    expect(present).toEqual([]);
  });
});
