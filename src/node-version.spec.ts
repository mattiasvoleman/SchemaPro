import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NODE_MINIMUM } from './operator/provmiljo';

/**
 * ONE NODE (W4): the API's image, every job of the workflows and package.json's engines say the same major. A gate that runs another release than the image proves another runtime than the one
 * that ships, and from jest 30 on the API's own tests get slower with every file on a Node before 24 (docs/verification-baseline.md), so a job left behind is a job that grows until it is cut off.
 */
const ROOT = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const engines = (path: string): string | undefined => (JSON.parse(read(path)) as { engines?: { node?: string } }).engines?.node;

describe('the Node that everything runs', () => {
  const images = [...read('Dockerfile').matchAll(/^FROM (\S+) AS (\S+)$/gm)].map((match) => match[1]!);
  const major = /^node:(\d+)-bookworm-slim@sha256:[0-9a-f]{64}$/.exec(images[0] ?? '')?.[1];

  it('is one pinned image in both stages of the Dockerfile, with its Debian named', () => {
    expect(images).toHaveLength(2);
    expect(images[1]).toBe(images[0]);
    expect(major).toBeDefined();
  });

  it.each(['.github/workflows/ci.yml', '.github/workflows/quality-gates.yml'])('has the major of the image in every job of %s', (path) => {
    const text = read(path);
    const versions = [...text.matchAll(/^\s+node-version:\s*(\S+)\s*$/gm)].map((match) => match[1]);
    // A setup-node with no version, or with a file or a matrix in its place, takes whatever Node the runner has.
    expect(versions).toHaveLength([...text.matchAll(/^\s+(?:- )?uses: actions\/setup-node@/gm)].length);
    expect(versions.length).toBeGreaterThan(0);
    expect([...new Set(versions)]).toEqual([major]);
  });

  it('is the lowest that package.json, its lock and the test environment ask for', () => {
    expect(engines('package.json')).toBe(`>=${major}.0.0`);
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { engines?: { node?: string } }> };
    expect(lock.packages['']!.engines?.node).toBe(engines('package.json'));
    expect(NODE_MINIMUM.join('.')).toBe(`${major}.0`);
  });
});
