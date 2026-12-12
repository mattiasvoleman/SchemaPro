import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * What the API image declares, and the step of ci.yml that reads it (g654 L-2).
 *
 * The step "Check what the image declares" of the job api-image reads `docker image inspect`: the user is set and is not root, and the command is the one the Dockerfile ends with. The expected command
 * is written in the step, so that this holds the step to the Dockerfile: change CMD and the step says no until it is changed too, and drop the step's comparison and this says so.
 *
 * It reads files and imports nothing from src/, so no Stryker slice runs it.
 */
const ROOT = join(__dirname, '..');
const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const job = ci.split(/^  api-image:\n/m)[1]?.split(/^  (?=[A-Za-z0-9_-]+:\s*$)/m)[0] ?? '';
const step = job.split(/^      - name: Check what the image declares\n/m)[1]?.split(/^      - /m)[0] ?? '';

describe('the API image’s declaration', () => {
  it('has a user that is not root, and the command that starts the compiled gateway, in the Dockerfile', () => {
    const users = [...dockerfile.matchAll(/^USER (\S+)$/gm)].map((match) => match[1]);
    expect(users.length).toBeGreaterThan(0);
    expect(['root', '0']).not.toContain(users[users.length - 1]);
    expect(/^CMD (\[.*\])$/m.exec(dockerfile)?.[1]).toBe('["node", "dist/main.js"]');
  });

  it('is read by a step of the api-image job that fails for a missing or root user and for another command than the Dockerfile’s', () => {
    expect(step).not.toBe('');
    const cmd = /^CMD (\[.*\])$/m.exec(dockerfile)![1]!;
    expect(step).toContain("docker image inspect --format '{{.Config.User}}' schemapro-api:ci");
    expect(step).toContain("docker image inspect --format '{{json .Config.Cmd}}' schemapro-api:ci");
    expect(step).toMatch(/''\|root\|0\|root:\*\|0:\*\) .*exit 1/);
    // The command as `docker image inspect` prints it: the Dockerfile's, without the spaces.
    expect(step).toContain(`if [ "$cmd" != '${JSON.stringify(JSON.parse(cmd))}' ]; then`);
  });
});
