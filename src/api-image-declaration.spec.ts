import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * What the API image declares, and the step of ci.yml that reads it (g654 L-2).
 *
 * The step "Check what the image declares" of the job api-image reads `docker image inspect`: the user is set and is not root, and the command is the one the Dockerfile ends with. The expected command
 * is written in the step, so that this holds the step to the Dockerfile: change CMD and the step says no until it is changed too, and drop the step's comparison and this says so.
 *
 * The step's own script is run here, with a `docker` that answers what the image would: a user spelled in every way root can be (none, root, 0, 00, 0000, with a group or without) is refused,
 * a named or numeric user of another kind is not, and the command is compared as it is printed. So is the entrypoint (g739 F9): the runtime stage inherits the node image's
 * `docker-entrypoint.sh`, which runs the command, and the step holds it to exactly that, so a `FROM` that moves to an image with another entrypoint is a change made on purpose, in the step as
 * well. The Dockerfile is held to naming no ENTRYPOINT of its own, which `docker image inspect` would show as another value and the step now refuses.
 *
 * It reads files and imports nothing from src/, so no Stryker slice runs it.
 */
const ROOT = join(__dirname, '..');
const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const job = ci.split(/^  api-image:\n/m)[1]?.split(/^  (?=[A-Za-z0-9_-]+:\s*$)/m)[0] ?? '';
const step = job.split(/^      - name: Check what the image declares\n/m)[1]?.split(/^      - /m)[0] ?? '';
/** The step's `run: |` script, as the shell gets it (the ten spaces of the YAML block taken off). */
const script = (step.split(/^        run: \|\n/m)[1] ?? '')
  .split('\n')
  .filter((line, index, all) => line.startsWith('          ') || (line === '' && index < all.length - 1))
  .map((line) => line.slice(10))
  .join('\n');

/** Runs the step's script with a `docker` that answers `docker image inspect --format <what>` from these three values. */
const runStep = (image: { user: string; cmd: string; entrypoint?: string }) => {
  const dir = mkdtempSync(join(tmpdir(), 'api-image-declaration-'));
  try {
    writeFileSync(
      join(dir, 'docker'),
      [
        '#!/bin/sh',
        'case "$4" in',
        "  '{{.Config.User}}') printf '%s' \"$FAKE_USER\" ;;",
        "  '{{json .Config.Cmd}}') printf '%s' \"$FAKE_CMD\" ;;",
        "  '{{json .Config.Entrypoint}}') printf '%s' \"$FAKE_ENTRYPOINT\" ;;",
        '  *) echo "unexpected: $*" >&2; exit 64 ;;',
        'esac',
      ].join('\n'),
    );
    chmodSync(join(dir, 'docker'), 0o755);
    const result = spawnSync('bash', ['-e', '-c', script], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        FAKE_USER: image.user,
        FAKE_CMD: image.cmd,
        FAKE_ENTRYPOINT: image.entrypoint ?? '["docker-entrypoint.sh"]',
      },
    });
    return { code: result.status, out: result.stdout + result.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const START = '["node","dist/main.js"]';

describe('the API image’s declaration', () => {
  it('has a user that is not root, and the command that starts the compiled gateway, in the Dockerfile', () => {
    // Instructions are case-insensitive in a Dockerfile, and the user is root as `root`, `0`, `00`, `+0` and any of them with a group.
    const users = [...dockerfile.matchAll(/^USER\s+(\S+)\s*$/gim)].map((match) => match[1]!);
    expect(users.length).toBeGreaterThan(0);
    const uid = users[users.length - 1]!.split(':')[0]!.replace(/^[+-]/, '');
    expect(uid).not.toMatch(/^(root|0*)$/);
    expect(/^CMD (\[.*\])$/m.exec(dockerfile)?.[1]).toBe('["node", "dist/main.js"]');
  });

  it('is read by a step of the api-image job that fails for a missing or root user and for another command than the Dockerfile’s', () => {
    expect(step).not.toBe('');
    const cmd = /^CMD (\[.*\])$/m.exec(dockerfile)![1]!;
    expect(step).toContain("docker image inspect --format '{{.Config.User}}' schemapro-api:ci");
    expect(step).toContain("docker image inspect --format '{{json .Config.Cmd}}' schemapro-api:ci");
    expect(step).toContain('uid="${user%%:*}"');
    expect(step).toContain('case "$uid" in');
    // The command as `docker image inspect` prints it: the Dockerfile's, without the spaces.
    expect(step).toContain(`if [ "$cmd" != '${JSON.stringify(JSON.parse(cmd))}' ]; then`);
  });

  it('finds the step’s script: it starts with the read of the user and holds the three reads', () => {
    expect(script.split('\n')[0]).toMatch(/^user="\$\(docker image inspect/);
    expect(script.match(/docker image inspect/g)).toHaveLength(3);
  });

  it.each([
    ['a named user', 'appuser'],
    ['a named user with a group', 'appuser:appgroup'],
    ['a numeric user', '1000'],
    ['a numeric user with a group', '1000:1000'],
    ['a user whose name starts with zero', '0day'],
  ])('lets %s through when the command is the compiled gateway’s', (_what, user) => {
    const answered = runStep({ user, cmd: START });
    expect(answered.out).toContain(`user: ${user}`);
    expect(answered.code).toBe(0);
  });

  it.each([
    ['no user at all', ''],
    ['root', 'root'],
    ['root with a group', 'root:root'],
    ['uid 0', '0'],
    ['uid 00', '00'],
    ['uid 0000', '0000'],
    ['uid 0 with a group', '0:0'],
    ['uid 0000 with a group', '0000:1000'],
    ['uid +0, which Docker reads as 0', '+0'],
    ['uid -0', '-0'],
    ['uid +00 with a group', '+00:1000'],
  ])('refuses %s, and says why', (_what, user) => {
    const answered = runStep({ user, cmd: START });
    expect(answered.code).toBe(1);
    expect(answered.out).toContain('the image declares no user but root');
  });

  it('refuses another command than the compiled gateway’s, and one that only looks like it', () => {
    for (const cmd of ['["node","dist/other.js"]', '["node", "dist/main.js"]', 'null', '["sh","-c","node dist/main.js"]']) {
      const answered = runStep({ user: 'appuser', cmd });
      expect([cmd, answered.code]).toEqual([cmd, 1]);
      expect(answered.out).toContain('the image starts with');
    }
  });

  it('prints the entrypoint it finds, and takes the node image’s', () => {
    const answered = runStep({ user: 'appuser', cmd: START, entrypoint: '["docker-entrypoint.sh"]' });
    expect(answered.code).toBe(0);
    expect(answered.out).toContain('entrypoint: ["docker-entrypoint.sh"]');
  });

  it('refuses another entrypoint than the node image’s, and one that only looks like it, and says what it found (g739 F9)', () => {
    for (const entrypoint of ['null', '["sh","-c"]', '["docker-entrypoint.sh", "x"]', '["/usr/local/bin/docker-entrypoint.sh"]', '["docker-entrypoint.sh","node"]']) {
      const answered = runStep({ user: 'appuser', cmd: START, entrypoint });
      expect([entrypoint, answered.code]).toEqual([entrypoint, 1]);
      expect(answered.out).toContain(`the image's entrypoint is ${entrypoint}`);
    }
  });

  it('names no ENTRYPOINT of its own in the Dockerfile: the node image’s runs the command, and one more would start in front of it unread', () => {
    expect(dockerfile).not.toMatch(/^\s*ENTRYPOINT\b/im);
  });
});
