import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pristine } from '../../test/utils/pristine-source';
import { loadConfiguration } from '../config/configuration';
import { validateEnv } from '../config/env.validation';
import { DEMO, isDemoAddress } from '../demo-school/demo-guard';
import {
  BACKGROUND_SWITCHES,
  assertOwnProject,
  ownVolumeNames,
  projectIdOf,
  LOGINS,
  PROVMILJO,
  SCHOOLS,
  apiEnvironment,
  apiRoleUrl,
  describeEnvironment,
  loginsWithPasswords,
  newPassword,
  nodeVersionOk,
  ownerUrl,
  parseSupabaseStatus,
  supabaseCliEnvironment,
  webBuildKey,
  webEnvironment,
  envFilesIn,
  isSameProcess,
  parsePidRecord,
  pidRecord,
} from './provmiljo';

/*
 * Q3b, provmiljön: det som skriptet scripts/provmiljo/provmiljo.ts beslutar, utan Docker. Att allt hänger ihop när det körs har prövats för hand mot en riktig Supabase (docs/provmiljo.md);
 * det här håller de beslut som en omskrivning annars tappar: att inget bakgrundsjobb går, att inloggningarna är personer som demoskolans återställning släpper igenom, att portarna ligger
 * där Supabases konfiguration säger, och att ett svar som saknar en nyckel säger vilken.
 */

// The repository's own files, also when a mutation slice runs this spec in Stryker's sandbox: the sandbox's list (stryker.conf.json) holds neither scripts/provmiljo, docs/provmiljo.md,
// .gitignore nor prisma/seed-provskola.ts, and a read of them there ends in ENOENT before the first mutant (the slice that mutates src/operator/provmiljo.ts or src/demo-school/demo-guard.ts).
const ROOT = pristine(join(__dirname, '..', '..'));

const STATUS_JSON = JSON.stringify({
  API_URL: 'http://127.0.0.1:54421',
  DB_URL: 'postgresql://postgres:postgres@127.0.0.1:54422/postgres',
  PUBLISHABLE_KEY: 'sb_publishable_TESTKEY',
  SECRET_KEY: 'sb_secret_TESTKEY',
  ANON_KEY: 'jwt-anon',
  SERVICE_ROLE_KEY: 'jwt-service',
  JWT_SECRET: 'super-secret-jwt-token-with-at-least-32-characters-long',
});

describe('nodeVersionOk', () => {
  it.each([
    ['v22.12.0', true],
    ['22.12.1', true],
    ['v22.11.9', false],
    ['v24.0.0', true],
    ['v20.19.0', false],
    ['inte en version', false],
  ])('%s -> %s', (version, expected) => {
    expect(nodeVersionOk(version)).toBe(expected);
  });
});

describe('parseSupabaseStatus', () => {
  it('reads the keys the environment uses, and takes the new ones before the old', () => {
    expect(parseSupabaseStatus(STATUS_JSON)).toEqual({
      apiUrl: 'http://127.0.0.1:54421',
      dbUrl: 'postgresql://postgres:postgres@127.0.0.1:54422/postgres',
      publishableKey: 'sb_publishable_TESTKEY',
      secretKey: 'sb_secret_TESTKEY',
      jwtSecret: 'super-secret-jwt-token-with-at-least-32-characters-long',
    });
  });

  it('falls back to the older names, and reads the JSON when the CLI writes a line before it', () => {
    const old = JSON.stringify({ API_URL: 'http://a', DB_URL: 'postgresql://b', ANON_KEY: 'anon', SERVICE_ROLE_KEY: 'service', JWT_SECRET: 's'.repeat(32) });
    const parsed = parseSupabaseStatus(`A new version of Supabase CLI is available\n${old}\n`);
    expect(parsed.publishableKey).toBe('anon');
    expect(parsed.secretKey).toBe('service');
  });

  it('names the key a status lacks and never prints a key it has', () => {
    const without = JSON.stringify({ API_URL: 'http://a', DB_URL: 'postgresql://b', JWT_SECRET: 'hemlig-hemlig-hemlig-hemlig-hemlig' });
    let message = '';
    try {
      parseSupabaseStatus(without);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('PUBLISHABLE_KEY eller ANON_KEY');
    expect(message).not.toContain('hemlig');
  });

  it('says what to do when Supabase does not answer with JSON', () => {
    expect(() => parseSupabaseStatus('supabase start is not running.')).toThrow(/provmiljo -- up/);
  });
});

describe('the connections', () => {
  const status = parseSupabaseStatus(STATUS_JSON);

  it('the owner connection is the database Supabase made, with the schema the Prisma CLI asks for', () => {
    expect(ownerUrl(status)).toBe('postgresql://postgres:postgres@127.0.0.1:54422/postgres?schema=public');
  });

  it('the API connects as the least-privilege role of docs/DEPLOYMENT.md §3 and never as the owner', () => {
    const url = new URL(apiRoleUrl(status));
    expect(url.username).toBe('app_authenticated');
    expect(url.password).toBe(PROVMILJO.apiRole.password);
    expect(url.port).toBe(String(PROVMILJO.ports.supabaseDb));
    expect(url.searchParams.get('connection_limit')).toBe('10');
    expect(apiRoleUrl(status)).not.toContain('postgres:postgres');
  });
});

describe('the gateway and the web', () => {
  const status = parseSupabaseStatus(STATUS_JSON);
  const api = apiEnvironment(status);

  it('has no background job on: nothing in the environment changes unless a person changes it', () => {
    for (const name of BACKGROUND_SWITCHES) expect(api[name]).toBe('off');
    expect(api['PUSH_NOTIFICATIONS']).toBe('off');
  });

  it('holds every background switch the gateway reads', () => {
    const configuration = readFileSync(join(ROOT, 'src', 'config', 'env.validation.ts'), 'utf8');
    const read = [...configuration.matchAll(/^\s+([A-Z0-9_]+_BACKGROUND)\b/gm)].map((match) => match[1]);
    expect([...BACKGROUND_SWITCHES].sort()).toEqual([...new Set(read)].sort());
  });

  it('blanks every variable that could send anything out of the computer, whatever the shell or the repository\'s .env holds', () => {
    for (const name of ['RESEND_API_KEY', 'REDIS_URL', 'EXPO_ACCESS_TOKEN', 'EXPO_PUSH_API_URL']) expect(api[name]).toBe('');
  });

  it('is an environment the gateway itself accepts, and reads as: no mail, no push, no Redis, the engine and the sign-in of the local Supabase', () => {
    const validated = validateEnv({ ...api });
    expect(validated.PUSH_NOTIFICATIONS).toBe('off');
    expect(loadConfiguration(validated).throttle.redisUrl).toBeUndefined();
    expect(loadConfiguration(validated).jwt.jwksUri).toBe('http://127.0.0.1:54421/auth/v1/.well-known/jwks.json');
  });

  it('trusts the local sign-in, talks to the engine with the key the engine is started with, and allows the web and nothing else', () => {
    expect(api['JWT_ISSUER']).toBe('http://127.0.0.1:54421/auth/v1');
    expect(api['AI_ENGINE_API_KEY']).toBe(PROVMILJO.engineKey);
    expect(PROVMILJO.engineKey.length).toBeGreaterThanOrEqual(32);
    expect(api['AI_ENGINE_URL']).toBe(`http://127.0.0.1:${PROVMILJO.ports.engine}`);
    expect(api['CORS_ORIGINS']).toBe(`http://localhost:${PROVMILJO.ports.web}`);
    expect(api['SUPABASE_SERVICE_ROLE_KEY']).toBe('sb_secret_TESTKEY');
  });

  it('gives the web what it bakes in, and a build key that changes when any of it does', () => {
    const web = webEnvironment(status);
    expect(web).toEqual({
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54421',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_TESTKEY',
      NEXT_PUBLIC_API_BASE_URL: 'http://localhost:4000',
    });
    expect(webBuildKey(web)).toBe(webBuildKey({ ...web }));
    expect(webBuildKey(web)).not.toBe(webBuildKey({ ...web, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'annan' }));
  });
});

describe('the supabase configuration the script starts', () => {
  const config = readFileSync(join(ROOT, 'scripts', 'provmiljo', 'supabase', 'config.toml'), 'utf8');
  /** The text of one table of the file, up to the next table's header. */
  const table = (name: string): string => config.split(/^\[/m).find((part) => part.startsWith(`${name}]`)) ?? '';

  it('stands on the ports the script says, none of them Supabase\'s own', () => {
    expect(table('api')).toMatch(new RegExp(`^port = ${PROVMILJO.ports.supabaseApi}$`, 'm'));
    expect(table('db')).toMatch(new RegExp(`^port = ${PROVMILJO.ports.supabaseDb}$`, 'm'));
    expect(config).toContain(`project_id = "${PROVMILJO.supabaseProject}"`);
    for (const port of [PROVMILJO.ports.supabaseApi, PROVMILJO.ports.supabaseDb]) expect(port < 54321 || port > 54329).toBe(true);
  });

  it('turns on the sign-in hook Rastra\'s migration defines, and no sign-up', () => {
    expect(table('auth.hook.custom_access_token')).toMatch(/^enabled = true$/m);
    expect(config).toContain('pg-functions://postgres/sign_in/custom_access_token_hook');
    expect(readFileSync(join(ROOT, 'prisma', 'migrations', '20261020090000_en_skola_kan_logga_in_med_skolkonto', 'migration.sql'), 'utf8')).toContain('CREATE FUNCTION sign_in.custom_access_token_hook');
    expect(table('auth')).toMatch(/^enable_signup = false$/m);
    // The e-mail provider is what a password sign-in is: off, nobody can sign in at all (GOTRUE_EXTERNAL_EMAIL_ENABLED).
    expect(table('auth.email')).toMatch(/^enable_signup = true$/m);
  });

  it('migrates nothing itself: the migrations are Prisma\'s, run as the table owner', () => {
    expect(table('db.migrations')).toMatch(/^enabled = false$/m);
    expect(table('db.seed')).toMatch(/^enabled = false$/m);
  });
});

describe('the logins', () => {
  it('is one schedule administrator in each of the two schools, at the seeds\' own reserved domains', () => {
    expect(LOGINS.map((login) => login.school).sort()).toEqual(['demo', 'provskolan']);
    for (const login of LOGINS) expect(login.email).toBe(`schemalaggare@${SCHOOLS[login.school].domain}`);
  });

  it('are addresses the demo school\'s reset takes for its own: a person it would otherwise refuse the school for', () => {
    expect(SCHOOLS.demo.slug).toBe(DEMO.slug);
    expect(SCHOOLS.demo.domain).toBe(DEMO.domain);
    for (const login of LOGINS) expect(isDemoAddress(login.email, SCHOOLS[login.school].domain)).toBe(true);
  });

  it('names the school Provskolan as its seed does', () => {
    const seed = readFileSync(join(ROOT, 'prisma', 'seed-provskola.ts'), 'utf8');
    expect(seed).toContain(`slug: '${SCHOOLS.provskolan.slug}'`);
    expect(seed).toContain(`domain: '${SCHOOLS.provskolan.domain}'`);
  });
});

describe('the passwords', () => {
  it('are three groups of four characters, none of them that is read as another', () => {
    for (let n = 0; n < 200; n += 1) expect(newPassword((bytes) => randomBytes(bytes))).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{4}-[a-km-zA-HJ-NP-Z2-9]{4}-[a-km-zA-HJ-NP-Z2-9]{4}$/);
  });

  it('is drawn from the bytes it is given, and differs from one draw to the next', () => {
    const fixed = (bytes: number) => new Uint8Array(bytes).fill(3);
    expect(newPassword(fixed)).toBe(newPassword(fixed));
    const drawn = new Set(Array.from({ length: 50 }, () => newPassword((bytes) => randomBytes(bytes))));
    expect(drawn.size).toBe(50);
  });

  it('keeps a saved password, makes one for a login without, and drops a login that is no more', () => {
    const saved = [
      { school: 'demo' as const, email: LOGINS[0]!.email, password: 'abcd-efgh-jkmn' },
      { school: 'demo' as const, email: 'gammal@demo-skola.example.com', password: 'xxxx-xxxx-xxxx' },
    ];
    const result = loginsWithPasswords(saved, (bytes) => new Uint8Array(bytes).fill(7));
    expect(result.map((login) => login.email)).toEqual(LOGINS.map((login) => login.email));
    expect(result[0]!.password).toBe('abcd-efgh-jkmn');
    expect(result[1]!.password).toMatch(/^\S{4}-\S{4}-\S{4}$/);
    expect(result.some((login) => login.email.startsWith('gammal'))).toBe(false);
  });

  it('replaces a saved password that is too short to be one of ours', () => {
    const result = loginsWithPasswords([{ school: 'demo', email: LOGINS[0]!.email, password: 'kort' }], (bytes) => new Uint8Array(bytes).fill(1));
    expect(result[0]!.password).not.toBe('kort');
  });
});

describe('describeEnvironment', () => {
  const lines = describeEnvironment(LOGINS.map((login, n) => ({ school: login.school, email: login.email, password: `lösen-${n}` })));
  const text = lines.join('\n');

  it('says where the web is and each login with its password, and how to put the schools in their start state and close the environment', () => {
    expect(text).toContain(`http://localhost:${PROVMILJO.ports.web}`);
    for (const [n, login] of LOGINS.entries()) expect(text).toContain(`${login.email}   lösenord lösen-${n}`);
    expect(text).toContain('npm run provmiljo -- startlage');
    expect(text).toContain('npm run provmiljo -- down');
    expect(text).toContain('docs/provplan-forsta-schemat.md');
  });

  it('names no key of Supabase and no address of the database', () => {
    expect(text).not.toMatch(/sb_(secret|publishable)|postgres:|54422/);
  });
});

describe('the pid files', () => {
  it('hold the process id and when the process started, and are read back as they were written', () => {
    expect(pidRecord(4242, 'Wed Dec 16 10:04:05 2026\n')).toBe('4242 Wed Dec 16 10:04:05 2026');
    expect(parsePidRecord('4242 Wed Dec 16 10:04:05 2026\n')).toEqual({ pid: 4242, startedAt: 'Wed Dec 16 10:04:05 2026' });
    expect(parsePidRecord(pidRecord(7, 'x y z'))).toEqual({ pid: 7, startedAt: 'x y z' });
  });

  it('read an old file with only an id, an empty one and a bad id as no process of ours', () => {
    for (const text of ['4242', '4242\n', '', 'abc def', '0 Wed', '-5 Wed', '1.5 Wed']) expect(parsePidRecord(text)).toBeNull();
  });

  it('count a process as ours only when it started when the file was written: an id that has gone to another process after a restart is not', () => {
    const record = { startedAt: 'Wed Dec 16 10:04:05 2026' };
    expect(isSameProcess(record, ' Wed Dec 16 10:04:05 2026  ')).toBe(true);
    expect(isSameProcess(record, 'Thu Dec 17 08:00:00 2026')).toBe(false);
    expect(isSameProcess(record, null)).toBe(false);
  });
});

describe('the command', () => {
  it('is an npm script that runs the script, which is there', () => {
    const scripts = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['provmiljo']).toBe('ts-node --transpile-only scripts/provmiljo/provmiljo.ts');
    expect(() => readFileSync(join(ROOT, 'scripts', 'provmiljo', 'provmiljo.ts'), 'utf8')).not.toThrow();
  });

  it('keeps its logins, logs and Supabase\'s working files out of git', () => {
    const ignored = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    expect(ignored).toContain('.provmiljo/');
    expect(ignored).toContain('scripts/provmiljo/supabase/.temp/');
  });
});

describe('the project guard: the environment starts, stops and deletes under its own Supabase project and no other', () => {
  const config = readFileSync(join(ROOT, 'scripts', 'provmiljo', 'supabase', 'config.toml'), 'utf8');

  it('reads the project id before the first table, and nowhere else', () => {
    expect(projectIdOf('project_id = "rastra-provmiljo"\n[api]\nport = 1\n')).toBe('rastra-provmiljo');
    expect(projectIdOf('# project_id = "x"\nproject_id = "a-b" # kommentar\n')).toBe('a-b');
    expect(projectIdOf('[api]\nproject_id = "x"\n')).toBeNull();
    expect(projectIdOf('')).toBeNull();
  });

  it('accepts the configuration the script starts, and no other project id: not the user\'s own local database, not one that only looks like it', () => {
    expect(() => assertOwnProject(config)).not.toThrow();
    for (const other of ['schemapro-lokal', 'rastra-provmiljo2', 'Rastra-Provmiljo', 'rastra-provmiljo ', '']) {
      expect(() => assertOwnProject(`project_id = "${other}"\n`)).toThrow(/kör bara under "rastra-provmiljo"/);
    }
    expect(() => assertOwnProject('[api]\nport = 1\n')).toThrow(/\(inget\)/);
    expect(PROVMILJO.supabaseProject).toBe('rastra-provmiljo');
  });

  it('deletes the volumes of its own project by name and nothing else: one name that is not its own stops the deletion for all', () => {
    expect(ownVolumeNames(['supabase_db_rastra-provmiljo\n', '', 'supabase_config_rastra-provmiljo'])).toEqual(['supabase_db_rastra-provmiljo', 'supabase_config_rastra-provmiljo']);
    expect(ownVolumeNames([])).toEqual([]);
    for (const foreign of ['supabase_db_schemapro-lokal', 'supabase_db_rastra-provmiljo-2', 'rastra-provmiljo', 'supabase_db_xrastra-provmiljo', 'supabase_db_annat-projekt']) {
      expect(() => ownVolumeNames(['supabase_db_rastra-provmiljo', foreign])).toThrow(/Ingenting raderas/);
    }
  });

  it('keeps every SUPABASE_* variable out of the CLI\'s environment, because the CLI lets SUPABASE_PROJECT_ID go before the project_id the guard has read', () => {
    const env = supabaseCliEnvironment({ PATH: '/usr/bin', SUPABASE_PROJECT_ID: 'schemapro-lokal', supabase_db_password: 'x', SUPABASE_ACCESS_TOKEN: 'y', HOME: '/home/x', LEFT_OUT: undefined });
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/x', DO_NOT_TRACK: '1' });
  });

  it('names the .env files the CLI reads, and not the example', () => {
    expect(envFilesIn(['config.toml', '.env', '.env.local', '.env.production', '.env.example', 'environment.ts', '.envrc', '.temp'])).toEqual(['.env', '.env.local', '.env.production']);
  });

  it('runs the CLI from its own folder with that environment, so the repository\'s .env is not read, and stops by the project id', () => {
    const code = readFileSync(join(ROOT, 'scripts', 'provmiljo', 'provmiljo.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).toContain('cwd: SUPABASE_DIR, env: supabaseCliEnvironment(process.env)');
    expect(code).toContain("supabase(['stop', '--project-id', PROVMILJO.supabaseProject])");
    expect(code).not.toMatch(/supabase\(\['stop'\]\)/);
  });

  it('asks Docker and Supabase for nothing outside a short list, in whatever form the command is written: no prune in an argument list, no --all, no shell', () => {
    // The check above reads `network prune` in one string; the script writes its commands as argument lists (`['network', 'prune', '-f']`), which that pattern does not see.
    const code = readFileSync(join(ROOT, 'scripts', 'provmiljo', 'provmiljo.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const text = readFileSync(join(ROOT, 'docs', 'provmiljo.md'), 'utf8');
    for (const source of [code, text]) {
      expect(source).not.toMatch(/prune/i);
    }
    expect(code).not.toMatch(/'--all'|'-a'|'--force'|--volumes|--no-backup|shell\s*:\s*true|'(?:ba|z|da)?sh'|\$\(|\bexec(?:Sync)?\(/);

    const words = (list: string): string[] => [...list.matchAll(/'([^']*)'/g)].map((word) => word[1]!);
    const calls = (pattern: RegExp): Array<{ list: string; head: string }> => [...code.matchAll(pattern)].map((match) => ({ list: match[1]!.trim(), head: words(match[1]!).slice(0, 2).join(' ') }));
    const docker = calls(/run\(\s*'docker'\s*,\s*\[([^\]]*)\]/g);
    const supabase = calls(/(?:\bsupabase\(|run\(\s*'supabase'\s*,)\s*\[(?!\s*\.\.\.)([^\]]*)\]/g);

    expect(docker.length).toBeGreaterThanOrEqual(8);
    expect(supabase.length).toBeGreaterThanOrEqual(4);
    expect(docker.map((call) => call.head).filter((head) => !['info', 'ps -q', 'image inspect', 'build -q', 'rm -f', 'run -d', 'volume ls', 'volume rm'].includes(head))).toEqual([]);
    expect(supabase.map((call) => call.head).filter((head) => !['status -o', 'start', 'stop --project-id', '--version'].includes(head))).toEqual([]);
    // The three that remove something name what: the engine's container, a volume that `ownVolumeNames` has passed, and the project's own id.
    const exact = (calls: Array<{ list: string; head: string }>, head: string): string[] => [...new Set(calls.filter((call) => call.head === head).map((call) => call.list))];
    expect(exact(docker, 'rm -f')).toEqual(["'rm', '-f', PROVMILJO.solverContainer"]);
    expect(exact(docker, 'volume rm')).toEqual(["'volume', 'rm', volume"]);
    expect(exact(supabase, 'stop --project-id')).toEqual(["'stop', '--project-id', PROVMILJO.supabaseProject"]);
  });

  it('runs no command that tidies Docker as a whole, in the script or in the text: only what it made, by name', () => {
    const code = readFileSync(join(ROOT, 'scripts', 'provmiljo', 'provmiljo.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const text = readFileSync(join(ROOT, 'docs', 'provmiljo.md'), 'utf8');
    for (const source of [code, text]) {
      expect(source).not.toMatch(/(network|volume|system|image|container|builder)\s+prune/);
      expect(source).not.toMatch(/--no-backup/);
    }
    // Everything it removes has a name of its own: the volumes by the project's label and name, the engine's container and image by their names.
    expect(code).toContain("'volume', 'rm', volume");
    expect(code).toContain("'rm', '-f', PROVMILJO.solverContainer");
  });
});
