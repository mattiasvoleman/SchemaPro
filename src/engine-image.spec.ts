import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * The engine's image, and the job of ci.yml that builds it, starts it and solves in it (W1f). Nothing else on a pull request builds optimization-engine/Dockerfile. The job's steps
 * state what they expect of the image, so that this holds them to the Dockerfile: change CMD and the step says no until it is changed too, and drop a comparison and this says so.
 * The step that reads what the image declares is run here, with a `docker` that answers what the image would (as api-image-declaration.spec.ts does for the API's).
 *
 * It reads files and imports nothing from src/, so no Stryker slice runs it.
 */
const ROOT = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const dockerfile = read('optimization-engine/Dockerfile');
const ci = read('.github/workflows/ci.yml');
const job = ci.split(/^  solver-image:\n/m)[1]?.split(/^  (?=[A-Za-z0-9_-]+:\s*$)/m)[0] ?? '';
const stepNamed = (name: string): string => job.split(`      - name: ${name}\n`)[1]?.split(/^      - /m)[0] ?? '';
/** A step's `run: |` script, as the shell gets it (the ten spaces of the YAML block taken off). */
const scriptOf = (step: string): string =>
  (step.split(/^        run: \|\n/m)[1] ?? '')
    .split('\n')
    .filter((line) => line.startsWith('          '))
    .map((line) => line.slice(10))
    .join('\n');
/** The Dockerfile's exec-form CMD as `docker image inspect` prints it: its lines joined, and no spaces between the items. */
const CMD = JSON.stringify(JSON.parse(/^CMD (\[.*\])$/m.exec(dockerfile.replace(/\\\n\s*/g, ''))?.[1] ?? 'null'));

const declaration = scriptOf(stepNamed('Check what the image declares'));
const runStep = (image: { user: string; cmd: string; entrypoint: string }) => {
  const dir = mkdtempSync(join(tmpdir(), 'engine-image-'));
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
    const result = spawnSync('bash', ['-e', '-c', declaration], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, FAKE_USER: image.user, FAKE_CMD: image.cmd, FAKE_ENTRYPOINT: image.entrypoint },
    });
    return { code: result.status, out: result.stdout + result.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe('the job that builds the engine’s image', () => {
  it('is named in the Solver family, and builds the engine’s folder as Railway does, pushing nothing', () => {
    // The merge check counts jobs by the families' prefixes; another name leaves this one unseen.
    expect(job).toMatch(/^ {4}name: Solver — the image Railway builds$/m);
    expect(job).toMatch(/^ {8}run: docker build --tag schemapro-solver:ci optimization-engine$/m);
    expect(job).not.toMatch(/docker push|--push|build-push-action|push:\s*true|docker login/);
  });

  it('hides no verdict: only the log of a failure and the stopping of the container are conditional or forgiven', () => {
    expect(job).not.toContain('continue-on-error');
    const rest = job.replace(stepNamed('The engine\'s log, when something fell'), '').replace(stepNamed('Stop the container'), '');
    expect(rest).not.toMatch(/^\s+(?:- )?if:/m);
    expect(rest).not.toMatch(/\|\|\s*(?:true|:|exit 0)\s*$/m);
    expect(stepNamed('The engine\'s log, when something fell')).toContain('if: failure()\n        run: docker logs engine');
    expect(stepNamed('Stop the container')).toContain('if: always()\n        run: docker rm --force engine');
  });

  it('starts the image with its own command, on a port that is not the one it falls back to, and runs the check against it', () => {
    const start = scriptOf(stepNamed('Start it and solve a small week'));
    // Nothing after the image's name: the command is the image's own.
    expect(start).toMatch(/^\s*schemapro-solver:ci\npython3 optimization-engine\/tests\/image_smoke\.py 8123 "\$key"$/m);
    const port = /--env PORT=(\d+)/.exec(start)?.[1];
    expect(port).toBe('8123');
    expect(dockerfile).not.toContain(`\${PORT:-${port}}`);
    expect(start).toContain(`--publish 127.0.0.1:${port}:${port}`);
    expect(start).toContain('--env API_KEY="$key"');
  });

  it('starts the image as it is: no other user, files or program laid over it', () => {
    const start = scriptOf(stepNamed('Start it and solve a small week'));
    expect(start).toContain('docker run --detach');
    // The short forms too, alone or in a cluster (-v/path, -u0, -dv).
    expect(start).not.toMatch(/(?:^|\s)(?:-[a-zA-Z]*[uv]|--(?:user|volume|volumes-from|mount|entrypoint)\b)/);
    // Nowhere else in the job either; only the version step names an entrypoint, which is how it asks the image for its Python.
    expect(job.replace(/^\s*#.*$/gm, '')).not.toMatch(/(?:^|\s)(?:-v|--(?:user|volume|volumes-from|mount))(?=[\s=]|$)/m);
  });

  it('lets the start step fail on the check’s own exit: nothing in it turns that off', () => {
    expect(scriptOf(stepNamed('Start it and solve a small week'))).not.toMatch(/\bset\s+(?:\+[a-zA-Z]*e|\+o\s+errexit)/);
  });

  it('reads the log before the container is removed', () => {
    const at = (name: string): number => job.indexOf(`      - name: ${name}\n`);
    expect(at('Start it and solve a small week')).toBeGreaterThan(-1);
    expect(at('The engine\'s log, when something fell')).toBeGreaterThan(at('Start it and solve a small week'));
    expect(at('Stop the container')).toBeGreaterThan(at('The engine\'s log, when something fell'));
  });

  it('builds both stages on one pinned digest, as the Dockerfile’s comment asks', () => {
    const froms = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map((match) => match[1]!);
    expect(froms).toHaveLength(2);
    expect(froms[0]).toMatch(/^python:3\.\d+-slim@sha256:[0-9a-f]{64}$/);
    expect(froms[1]).toBe(froms[0]);
  });

  it('runs the Python the engine is tested on: the same minor in every setup-python step', () => {
    const image = /^FROM python:(3\.\d+)-slim@/m.exec(dockerfile)?.[1];
    const workflows = readdirSync(join(ROOT, '.github/workflows')).filter((name) => /\.ya?ml$/.test(name));
    const tested = workflows.flatMap((name) => {
      const text = read(`.github/workflows/${name}`);
      const versions = [...text.matchAll(/^ +python-version: '([^']+)'$/gm)].map((match) => match[1]!);
      // A step without a version, or with one written in another way, is not missed.
      expect(versions).toHaveLength(text.match(/uses:\s*['"]?actions\/setup-python@/g)?.length ?? 0);
      return versions;
    });
    expect(read('.github/workflows/ci.yml')).toContain('uses: actions/setup-python@');
    expect([...new Set(tested)]).toEqual([image]);
  });

  it('is what Railway builds: no file in the engine’s folder that configures the build in another way', () => {
    const present = ['railway.json', 'railway.toml', 'nixpacks.toml', 'railpack.json'].filter((name) => existsSync(join(ROOT, 'optimization-engine', name)));
    expect(present).toEqual([]);
  });

  it('solves the week the engine’s own tests solve, through the gateway’s door', () => {
    const smoke = read('optimization-engine/tests/image_smoke.py');
    expect(read('optimization-engine/tests/test_optimize.py')).toContain('from tests.sample_week import sample_week as _sample_payload');
    expect(smoke).toContain('from sample_week import sample_week');
    expect(smoke).toContain('"POST", "/v1/schedule"');
  });

  it('expects of the image what the Dockerfile says: a user that is not root, its CMD, and no entrypoint', () => {
    const users = [...dockerfile.matchAll(/^USER\s+(\S+)\s*$/gim)].map((match) => match[1]!);
    expect(users.length).toBeGreaterThan(0);
    expect(users[users.length - 1]!.split(':')[0]!.replace(/^[+-]/, '')).not.toMatch(/^(root|0*)$/);
    expect(dockerfile).not.toMatch(/^\s*ENTRYPOINT\b/im);
    expect(CMD).toContain('exec uvicorn app.main:app');
    expect(declaration).toContain(`if [ "$cmd" != '${CMD}' ]; then`);

    const answered = runStep({ user: 'appuser', cmd: CMD, entrypoint: 'null' });
    expect(answered.out).toContain('user: appuser');
    expect(answered.code).toBe(0);
  });

  it.each(['', 'root', 'root:root', '0', '00', '0:0', '+0', '-0'])('refuses the user %j', (user) => {
    const answered = runStep({ user, cmd: CMD, entrypoint: 'null' });
    expect(answered.code).toBe(1);
    expect(answered.out).toContain('the image declares no user but root');
  });

  it('refuses another command, and any entrypoint', () => {
    expect(runStep({ user: 'appuser', cmd: '["python3"]', entrypoint: 'null' }).out).toContain('the image starts with');
    expect(runStep({ user: 'appuser', cmd: '["python3"]', entrypoint: 'null' }).code).toBe(1);
    const entry = runStep({ user: 'appuser', cmd: CMD, entrypoint: '["docker-entrypoint.sh"]' });
    expect(entry.code).toBe(1);
    expect(entry.out).toContain("the image's entrypoint is");
  });
});

describe('the note the nightly check reads (scripts/ci/pinned-runtimes.py)', () => {
  it.each([
    ['Dockerfile', 'node'],
    ['optimization-engine/Dockerfile', 'python'],
  ])('%s says once which %s its digest is', (path, runtime) => {
    expect(read(path).match(new RegExp(`^# Pinned \\d{4}-\\d{2}-\\d{2} → ${runtime} \\d+\\.\\d+\\.\\d+`, 'gm'))).toHaveLength(1);
  });
});
