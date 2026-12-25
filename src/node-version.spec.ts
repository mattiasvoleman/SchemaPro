import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * ONE NODE (W4): the API's image, every job of the workflows, the web on Vercel, the app's builds at EAS and package.json's engines say the same major. A gate that runs another release than what
 * ships proves another runtime, and from jest 30 on the API's own tests get slower with every file on a Node before 24 (docs/verification-baseline.md), so a job left behind is a job that grows
 * until it is cut off.
 *
 * It reads files and imports nothing from src/, so no Stryker slice runs it: the workflows are not in Stryker's sandbox.
 */
const ROOT = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const json = <T>(path: string): T => JSON.parse(read(path)) as T;
interface Package {
  engines?: { node?: string };
}
const engines = (path: string): string | undefined => json<Package>(path).engines?.node;
const lockEngines = (path: string): string | undefined => json<{ packages: Record<string, Package> }>(path).packages['']!.engines?.node;

const WORKFLOWS = readdirSync(join(ROOT, '.github/workflows'))
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => `.github/workflows/${name}`);
/** Each job of each workflow, with its text. */
const JOBS = WORKFLOWS.flatMap((path) =>
  (read(path).split(/^jobs:\n/m)[1] ?? '').split(/^  (?=[A-Za-z0-9_-]+:\s*$)/m).slice(1).map((text) => [`${path} ${text.split(':')[0]!}`, text.replace(/^\s*#.*$/gm, '')] as const),
);

describe('the Node that everything runs', () => {
  const dockerfile = read('Dockerfile');
  // Every stage, named or not, in either case: the last one is the image that ships.
  const images = [...dockerfile.matchAll(/^\s*FROM\s+(\S+)/gim)].map((match) => match[1]!);
  const major = /^node:(\d+)-bookworm-slim@sha256:[0-9a-f]{64}$/.exec(images[0] ?? '')?.[1];
  const version = /^# Pinned \S+ → node ([\d.]+),/m.exec(dockerfile)?.[1];

  it('is one pinned image in both stages of the Dockerfile, with its Debian named', () => {
    expect(images).toHaveLength(2);
    expect(images[1]).toBe(images[0]);
    expect(major).toBeDefined();
    expect(version?.split('.')[0]).toBe(major);
  });

  it.each(JOBS)('has the major of the image in %s', (_job, text) => {
    const setups = [...text.matchAll(/^\s+(?:- )?uses: actions\/setup-node@/gm)];
    const versions = [...text.matchAll(/^\s+node-version:\s*(\S+)\s*$/gm)].map((match) => match[1]);
    // A setup-node with no version, or with a file or a matrix in its place, takes whatever Node the runner has.
    expect(versions).toHaveLength(setups.length);
    expect(versions.filter((each) => each !== major)).toEqual([]);
    // So does a job that starts node or npm with no setup-node at all. (`docker run … node` is a word inside another command, and the image's Node.)
    if (/(?:^\s*(?:- )?(?:run: )?|[;&|(]\s*)(?:node|npm|npx) /m.test(text)) expect(setups.length).toBeGreaterThan(0);
    // A job's own container or a service would be another Node that setup-node says nothing about.
    expect([...text.matchAll(/^\s+(?:container|image):\s*['"]?(node:\S+)/gm)]).toEqual([]);
  });

  it('is what the nightly support check has a date for', () => {
    expect(read('scripts/ci/pinned-runtimes.py')).toContain(`("node", ${major}): datetime.date(`);
  });

  it('is the lowest that package.json, its lock and the test environment ask for', () => {
    expect(engines('package.json')).toBe(`>=${major}.0.0`);
    expect(lockEngines('package-lock.json')).toBe(engines('package.json'));
    expect(read('src/operator/provmiljo.ts')).toContain(`NODE_MINIMUM = [${major}, 0] as const`);
  });

  it('is the one major Vercel may build and run the web on: an open range there means the newest it has', () => {
    expect(engines('web/package.json')).toBe(`${major}.x`);
    expect(lockEngines('web/package-lock.json')).toBe(engines('web/package.json'));
  });

  it('is the version EAS builds the apps with, in every profile that is not made from another', () => {
    const profiles = Object.entries(json<{ build: Record<string, { extends?: string; node?: string }> }>('mobile/eas.json').build);
    expect(profiles.filter(([, profile]) => !profile.extends).map(([name, profile]) => [name, profile.node])).toEqual(
      ['rastra-development', 'rastra-preview', 'rastra-production'].map((name) => [name, version]),
    );
    expect(profiles.filter(([, profile]) => profile.extends && profile.node)).toEqual([]);
  });
});
