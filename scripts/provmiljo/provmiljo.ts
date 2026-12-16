/**
 * Provmiljön (Q3b): en lokal miljö där en människa kan lägga en årskurs och en hel skola på brädet, utan oss. docs/provmiljo.md säger hur den används;
 * docs/provplan-forsta-schemat.md är provet som körs i den.
 *
 *   npm run provmiljo -- up                 starta allt, gör skolorna och inloggningarna, och skriv var man loggar in (första gången några minuter)
 *   npm run provmiljo -- up --bygg          bygg om motorns avbild, gatewayen och webben även om de verkar vara byggda
 *   npm run provmiljo -- status             vad som körs, och inloggningarna
 *   npm run provmiljo -- startlage          ställ demoskolan och Provskolan i startläget för provet (inget på brädet, ingen ramtid, ingen rast)
 *   npm run provmiljo -- down               stäng allt (databasen sparas)
 *   npm run provmiljo -- down --rensa       stäng allt och radera databasen, inloggningarna och det som sparats
 *
 * Vad som körs, allt på den här datorn: Supabase i Docker (databasen, inloggningen, PostgREST: scripts/provmiljo/supabase/config.toml, portar 54421–54422), motorn i Docker (8000),
 * gatewayen (4000) och webben (3000) som processer i bakgrunden, med loggar i .provmiljo/loggar. Databasen får Prismas migreringar som tabellägaren, API-rollen som
 * docs/DEPLOYMENT.md §3 säger, demoskolan (prisma/seed.ts), Provskolan (prisma/seed-provskola.ts) och en inloggning för schemaläggaren i var och en. Inga bakgrundsjobb går, och
 * varken mejl eller push är inställda. Miljön är aldrig produktionens: skriptet läser databasens adress ur den lokala Supabase och ur inget annat.
 *
 * Provad på macOS. På Windows: kör det i WSL 2 med Docker Desktop.
 */
import { spawn, spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import {
  LOGINS,
  PROVMILJO,
  SCHOOLS,
  SUPABASE_PROJECT_LABEL,
  apiEnvironment,
  assertOwnProject,
  describeEnvironment,
  envFilesIn,
  isSameProcess,
  loginsWithPasswords,
  nodeVersionOk,
  ownVolumeNames,
  ownerUrl,
  parsePidRecord,
  parseSupabaseStatus,
  pidRecord,
  supabaseCliEnvironment,
  webBuildKey,
  webEnvironment,
  type SavedLogin,
  type SchoolKey,
  type SupabaseStatus,
} from '../../src/operator/provmiljo';

const ROOT = resolve(__dirname, '..', '..');
const SUPABASE_DIR = join(ROOT, 'scripts', 'provmiljo');
const STATE = join(ROOT, '.provmiljo');
const LOGS = join(STATE, 'loggar');
const LOGINS_FILE = join(STATE, 'inloggningar.json');
const WEB_BUILD_FILE = join(STATE, 'webbygge.txt');
const NODE = process.execPath;

class Stop extends Error {}

function say(text = ''): void {
  console.log(text);
}

function fail(text: string): never {
  throw new Stop(text);
}

interface RunOptions extends SpawnSyncOptions {
  /** Tyst: svaret hämtas, inget skrivs. */
  capture?: boolean;
}

function run(command: string, args: readonly string[], options: RunOptions = {}): { status: number; stdout: string; stderr: string } {
  const { capture, ...rest } = options;
  const result = spawnSync(command, [...args], { cwd: ROOT, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit', ...rest });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { status: 127, stdout: '', stderr: `${command}: hittas inte` };
    return { status: 1, stdout: '', stderr: String(result.error) };
  }
  return { status: result.status ?? 1, stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
}

/**
 * Utan användningsstatistik (DO_NOT_TRACK): ingenting härifrån ska skickas av oss, och inte heller av verktygen vi kör. Körs från Supabase-mappen och utan någon `SUPABASE_*` i miljön:
 * CLI:n (2.115) läser `.env*` i projektmappen och i `supabase/` under den, och låter `SUPABASE_PROJECT_ID` därifrån och ur miljön gå före `project_id` i config.toml (`supabaseCliEnvironment`). Anropets egna val går först i objektet, så att inget anrop kan ändra mapp eller miljö.
 */
const supabase = (args: readonly string[], options: RunOptions = {}) =>
  run('supabase', [...args, '--workdir', SUPABASE_DIR], { ...options, cwd: SUPABASE_DIR, env: supabaseCliEnvironment(process.env) });

/**
 * Före varje kommando: konfigurationen som Supabase startas, stoppas och raderas med har miljöns eget projekt-id och inget annat. Datorn kan ha någons egna lokala Supabase med egna
 * volymer; ett annat id här än `rastra-provmiljo` vore att starta mot deras databas, så skriptet vägrar.
 */
function guardProject(): void {
  try {
    assertOwnProject(readFileSync(join(SUPABASE_DIR, 'supabase', 'config.toml'), 'utf8'));
    // En `.env` i de mappar CLI:n läser kan byta projekt-id under vakten (`SUPABASE_PROJECT_ID`): inga får finnas.
    for (const directory of [SUPABASE_DIR, join(SUPABASE_DIR, 'supabase')]) {
      const found = envFilesIn(readdirSync(directory));
      if (found.length > 0) throw new Error(`${join(directory, found[0]!)} finns, och Supabase CLI läser den. Ta bort den: miljön startas bara med projekt-id i config.toml.`);
    }
  } catch (error) {
    fail((error as Error).message);
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });
}

async function waitFor(what: string, test: () => Promise<boolean>, seconds: number): Promise<void> {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (await test().catch(() => false)) return;
    await new Promise((resume) => setTimeout(resume, 1000));
  }
  fail(`${what} svarade inte inom ${seconds} sekunder. Loggarna ligger i ${LOGS}.`);
}

const answers = (url: string, wanted: (status: number) => boolean = (status) => status === 200) => async (): Promise<boolean> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
  return wanted(response.status);
};

function readStatus(): SupabaseStatus | null {
  const result = supabase(['status', '-o', 'json'], { capture: true });
  if (result.status !== 0) return null;
  try {
    return parseSupabaseStatus(result.stdout);
  } catch {
    return null;
  }
}

function pidFile(name: string): string {
  return join(STATE, `${name}.pid`);
}

/** När processen startade, eller null om den inte finns. */
function startTimeOf(pid: number): string | null {
  const text = run('ps', ['-o', 'lstart=', '-p', String(pid)], { capture: true });
  return text.status === 0 && text.stdout.trim() !== '' ? text.stdout.trim() : null;
}

/** Processen vi startade, och ingen annan: ett id i en fil från före en omstart kan vara någon annans process nu (pidRecord). */
function pidOf(name: string): number | null {
  try {
    const record = parsePidRecord(readFileSync(pidFile(name), 'utf8'));
    if (record === null) return null;
    process.kill(record.pid, 0);
    return isSameProcess(record, startTimeOf(record.pid)) ? record.pid : null;
  } catch {
    return null;
  }
}

/** Stänger processen och väntar tills den är borta: gatewayen stänger i ordning på SIGTERM, och en ny som startades genast fann porten upptagen medan den gamla ännu svarade. */
async function stopProcess(name: string): Promise<boolean> {
  const pid = pidOf(name);
  rmSync(pidFile(name), { force: true });
  if (pid === null) return false;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return false;
  }
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resume) => setTimeout(resume, 100));
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // borta under tiden
  }
  return true;
}

function newestModification(directory: string): number {
  let newest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(directory, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestModification(path) : statSync(path).mtimeMs);
  }
  return newest;
}

function savedLogins(): SavedLogin[] {
  try {
    const parsed = JSON.parse(readFileSync(LOGINS_FILE, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as SavedLogin[]) : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Före allt: det som måste finnas på datorn
// ---------------------------------------------------------------------------------------------------------------------------------------------------

async function preflight(): Promise<void> {
  const missing: string[] = [];
  if (!nodeVersionOk(process.version)) missing.push(`Node 22.12 eller senare (här är det ${process.version}).`);
  if (!existsSync(join(ROOT, 'node_modules', 'prisma')) || !existsSync(join(ROOT, 'node_modules', 'ts-node'))) missing.push('Rastras paket: kör `npm ci` i repots rot.');
  if (!existsSync(join(ROOT, 'web', 'node_modules', 'next'))) missing.push('Webbens paket: kör `npm ci --prefix web`.');
  if (run('docker', ['info'], { capture: true }).status !== 0) missing.push('Docker, igång (Docker Desktop eller en motor som svarar på `docker info`).');
  if (run('supabase', ['--version'], { capture: true }).status !== 0) missing.push('Supabase CLI (`brew install supabase/tap/supabase`, eller https://supabase.com/docs/guides/local-development/cli/getting-started).');
  if (missing.length > 0) fail(`Det här saknas på datorn:\n  - ${missing.join('\n  - ')}`);

  const busy: string[] = [];
  const ours = (name: string) => pidOf(name) !== null;
  for (const [name, port] of [['web', PROVMILJO.ports.web], ['api', PROVMILJO.ports.api]] as const) {
    if (!ours(name) && !(await portFree(port))) busy.push(`${port} (${name === 'web' ? 'webben' : 'gatewayen'})`);
  }
  const engineRunning = run('docker', ['ps', '-q', '--filter', `name=^${PROVMILJO.solverContainer}$`], { capture: true }).stdout.trim() !== '';
  if (!engineRunning && !(await portFree(PROVMILJO.ports.engine))) busy.push(`${PROVMILJO.ports.engine} (motorn)`);
  if (readStatus() === null) {
    for (const port of [PROVMILJO.ports.supabaseApi, PROVMILJO.ports.supabaseDb]) if (!(await portFree(port))) busy.push(`${port} (Supabase)`);
  }
  if (busy.length > 0) fail(`Porten används av något annat: ${busy.join(', ')}. Stäng det, eller en annan körning av miljön (\`npm run provmiljo -- down\`).`);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Databasen och inloggningen
// ---------------------------------------------------------------------------------------------------------------------------------------------------

function startSupabase(): SupabaseStatus {
  let status = readStatus();
  if (status === null) {
    say('Supabase (databasen och inloggningen) startas. Första gången hämtar Docker avbilderna, och det tar en stund.');
    const started = supabase(['start']);
    if (started.status !== 0) {
      fail(
        'Supabase startade inte. Om felet säger "all predefined address pools have been fully subnetted" har Docker slut på nätverksadresser av gamla projekt: ta bort ett nätverk du vet att ingen använder med `docker network rm <namn>` (se `docker network ls`) eller utvidga Dockers `default-address-pools`, och kör om. Miljön tar aldrig bort något åt dig.',
      );
    }
    status = readStatus();
  }
  if (status === null) fail('Supabase körs men svarar inte på `supabase status`.');
  return status;
}

async function withOwner<T>(status: SupabaseStatus, body: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: status.dbUrl });
  await client.connect();
  try {
    return await body(client);
  } finally {
    await client.end();
  }
}

/** API-rollen som docs/DEPLOYMENT.md §3 säger; migreringarna ger den sina rättigheter och misslyckas utan den. */
async function ensureApiRole(client: Client): Promise<void> {
  const { name, password } = PROVMILJO.apiRole;
  await client.query(
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${name}') THEN
         CREATE ROLE "${name}" LOGIN PASSWORD '${password}' IN ROLE authenticated INHERIT;
       END IF;
     END $$`,
  );
}

function prisma(args: readonly string[], status: SupabaseStatus, environment: Record<string, string> = {}): number {
  const url = ownerUrl(status);
  return run(NODE, [join(ROOT, 'node_modules', 'prisma', 'build', 'index.js'), ...args], { env: { ...process.env, DIRECT_URL: url, DATABASE_URL: url, ...environment } }).status;
}

function tsScript(file: string, args: readonly string[], status: SupabaseStatus): number {
  const url = ownerUrl(status);
  return run(NODE, [join(ROOT, 'node_modules', 'ts-node', 'dist', 'bin.js'), '--transpile-only', file, ...args], { env: { ...process.env, DIRECT_URL: url, DATABASE_URL: url } }).status;
}

async function schoolIdOf(client: Client, key: SchoolKey): Promise<string | null> {
  const result = await client.query<{ id: string }>('SELECT "id" FROM "Schools" WHERE "slug" = $1', [SCHOOLS[key].slug]);
  return result.rows[0]?.id ?? null;
}

async function gotrue(status: SupabaseStatus, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`${status.apiUrl}/auth/v1${path}`, {
    method,
    headers: { apikey: status.secretKey, authorization: `Bearer ${status.secretKey}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, json };
}

/** Användaren i Supabase med sitt lösenord, och personen i skolan med profilen schemaläggare och länken `authId`: den enda länken (docs/DEPLOYMENT.md §7). */
async function ensureLogins(status: SupabaseStatus, client: Client, logins: readonly SavedLogin[]): Promise<void> {
  for (const login of logins) {
    const spec = LOGINS.find((candidate) => candidate.email === login.email)!;
    const schoolId = await schoolIdOf(client, login.school);
    if (schoolId === null) fail(`Skolan ${SCHOOLS[login.school].name} finns inte i databasen, så ${login.email} kan inte länkas.`);

    const listed = await gotrue(status, 'GET', '/admin/users?per_page=200');
    const users = (listed.json['users'] as Array<{ id: string; email: string }> | undefined) ?? [];
    let authId = users.find((user) => user.email === login.email)?.id;
    if (authId === undefined) {
      const created = await gotrue(status, 'POST', '/admin/users', { email: login.email, password: login.password, email_confirm: true });
      authId = created.json['id'] as string | undefined;
      if (created.status >= 300 || authId === undefined) fail(`Inloggningen ${login.email} gick inte att göra i Supabase (${created.status}).`);
    } else {
      const updated = await gotrue(status, 'PUT', `/admin/users/${authId}`, { password: login.password, email_confirm: true });
      if (updated.status >= 300) fail(`Lösenordet för ${login.email} gick inte att sätta i Supabase (${updated.status}).`);
    }

    const existing = await client.query('SELECT 1 FROM "Users" WHERE "schoolId" = $1 AND lower("email") = lower($2)', [schoolId, login.email]);
    if (existing.rowCount === 0) {
      await client.query(
        `INSERT INTO "Users" ("schoolId", "authId", "role", "adminProfile", "firstName", "lastName", "email", "isActive", "invitedAt", "updatedAt")
         VALUES ($1, $2, 'SCHOOL_ADMIN', 'SCHEMALAGGARE', $3, $4, $5, true, now(), now())`,
        [schoolId, authId, spec.firstName, spec.lastName, login.email],
      );
    } else {
      await client.query(`UPDATE "Users" SET "authId" = $3, "invitedAt" = coalesce("invitedAt", now()), "isActive" = true, "updatedAt" = now() WHERE "schoolId" = $1 AND lower("email") = lower($2)`, [
        schoolId,
        login.email,
        authId,
      ]);
    }
  }
}

function saveLogins(logins: readonly SavedLogin[]): void {
  mkdirSync(STATE, { recursive: true });
  writeFileSync(LOGINS_FILE, `${JSON.stringify(logins, null, 2)}\n`, { mode: 0o600 });
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Motorn, gatewayen och webben
// ---------------------------------------------------------------------------------------------------------------------------------------------------

async function startEngine(rebuild: boolean): Promise<void> {
  const haveImage = run('docker', ['image', 'inspect', PROVMILJO.solverImage], { capture: true }).status === 0;
  if (!haveImage || rebuild) {
    say('Motorn byggs som en Docker-avbild (första gången några minuter).');
    if (run('docker', ['build', '-q', '-t', PROVMILJO.solverImage, join(ROOT, 'optimization-engine')], { stdio: ['ignore', 'ignore', 'inherit'] }).status !== 0) fail('Motorn gick inte att bygga.');
  }
  run('docker', ['rm', '-f', PROVMILJO.solverContainer], { capture: true });
  const started = run(
    'docker',
    [
      'run', '-d', '--name', PROVMILJO.solverContainer,
      '-p', `127.0.0.1:${PROVMILJO.ports.engine}:8000`,
      '-e', 'APP_ENV=production',
      '-e', `API_KEY=${PROVMILJO.engineKey}`,
      '-e', `ALLOWED_ORIGINS=http://localhost:${PROVMILJO.ports.api}`,
      '-e', `SOLVER_MAX_TIME_SECONDS=${PROVMILJO.solverMaxSeconds}`,
      PROVMILJO.solverImage,
    ],
    { capture: true },
  );
  if (started.status !== 0) fail(`Motorn startade inte: ${started.stderr.trim()}`);
  await waitFor('Motorn', answers(`http://127.0.0.1:${PROVMILJO.ports.engine}/health`), 60);
}

function spawnDetached(name: string, command: string, args: readonly string[], cwd: string, environment: Record<string, string>): void {
  mkdirSync(LOGS, { recursive: true });
  const log = openSync(join(LOGS, `${name}.log`), 'w');
  const child = spawn(command, [...args], { cwd, env: { ...process.env, ...environment }, detached: true, stdio: ['ignore', log, log] });
  child.unref();
  closeSync(log);
  if (child.pid === undefined) fail(`${name} startade inte.`);
  const startedAt = startTimeOf(child.pid);
  if (startedAt === null) fail(`${name} startade inte.`);
  writeFileSync(pidFile(name), pidRecord(child.pid, startedAt));
}

async function startApi(status: SupabaseStatus, rebuild: boolean): Promise<void> {
  await stopProcess('api');
  const entry = join(ROOT, 'dist', 'main.js');
  const sources = Math.max(newestModification(join(ROOT, 'src')), statSync(join(ROOT, 'prisma', 'schema.prisma')).mtimeMs);
  if (rebuild || !existsSync(entry) || statSync(entry).mtimeMs < sources) {
    say('Gatewayen byggs.');
    mkdirSync(LOGS, { recursive: true });
    const log = openSync(join(LOGS, 'bygge-gateway.log'), 'w');
    const built = spawnSync(NODE, [join(ROOT, 'node_modules', '@nestjs', 'cli', 'bin', 'nest.js'), 'build'], { cwd: ROOT, stdio: ['ignore', log, log] });
    closeSync(log);
    if (built.status !== 0) fail(`Gatewayen gick inte att bygga. Se ${join(LOGS, 'bygge-gateway.log')}.`);
  }
  spawnDetached('api', NODE, [entry], ROOT, apiEnvironment(status));
  await waitFor('Gatewayen', async () => {
    const response = await fetch(`http://127.0.0.1:${PROVMILJO.ports.api}/health/ready`, { signal: AbortSignal.timeout(3000) });
    return response.status === 200;
  }, 90);
}

async function startWeb(status: SupabaseStatus, rebuild: boolean): Promise<void> {
  await stopProcess('web');
  const environment = webEnvironment(status);
  const key = webBuildKey(environment);
  const built = existsSync(join(ROOT, 'web', '.next', 'BUILD_ID')) && existsSync(WEB_BUILD_FILE) && readFileSync(WEB_BUILD_FILE, 'utf8') === key;
  const next = join(ROOT, 'web', 'node_modules', 'next', 'dist', 'bin', 'next');
  if (rebuild || !built) {
    say('Webben byggs (värdena för Supabase och gatewayen bakas in).');
    mkdirSync(LOGS, { recursive: true });
    const log = openSync(join(LOGS, 'bygge-webb.log'), 'w');
    const result = spawnSync(NODE, [next, 'build'], { cwd: join(ROOT, 'web'), env: { ...process.env, ...environment, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', log, log] });
    closeSync(log);
    if (result.status !== 0) fail(`Webben gick inte att bygga. Se ${join(LOGS, 'bygge-webb.log')}.`);
    mkdirSync(STATE, { recursive: true });
    writeFileSync(WEB_BUILD_FILE, key);
  }
  spawnDetached('web', NODE, [next, 'start', '-p', String(PROVMILJO.ports.web), '-H', '127.0.0.1'], join(ROOT, 'web'), { ...environment, NEXT_TELEMETRY_DISABLED: '1' });
  await waitFor('Webben', answers(`http://127.0.0.1:${PROVMILJO.ports.web}/sv/login`), 60);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// Kommandona
// ---------------------------------------------------------------------------------------------------------------------------------------------------

async function up(flags: ReadonlySet<string>): Promise<void> {
  const rebuild = flags.has('--bygg');
  await preflight();
  const status = startSupabase();
  say('Databasen: rollen, migreringarna och skolorna.');
  await withOwner(status, ensureApiRole);
  if (prisma(['migrate', 'deploy'], status) !== 0) fail('Migreringarna gick inte att köra.');
  if (prisma(['generate'], status) !== 0) fail('Prismas klient gick inte att göra.');
  const have = await withOwner(status, async (client) => ({ demo: (await schoolIdOf(client, 'demo')) !== null, provskolan: (await schoolIdOf(client, 'provskolan')) !== null }));
  if (!have.demo && tsScript('prisma/seed.ts', [], status) !== 0) fail('Demoskolan gick inte att göra.');
  if (!have.provskolan && tsScript('prisma/seed-provskola.ts', ['--group-years'], status) !== 0) fail('Provskolan gick inte att göra.');
  const logins = loginsWithPasswords(savedLogins(), (bytes) => randomBytes(bytes));
  await withOwner(status, (client) => ensureLogins(status, client, logins));
  saveLogins(logins);

  await startEngine(rebuild);
  await startApi(status, rebuild);
  await startWeb(status, rebuild);
  describeEnvironment(logins).forEach((line) => say(line));
}

async function startlage(): Promise<void> {
  const status = readStatus();
  if (status === null) fail('Miljön körs inte. Starta den med `npm run provmiljo -- up`.');
  say('Demoskolan ställs i startläget (den görs om, utan lektioner, ramtider och raster).');
  if (tsScript('prisma/demo-reset.ts', ['--yes'], status) !== 0) fail('Demoskolan gick inte att återställa.');
  say('Provskolan ställs i startläget (den görs om).');
  if (tsScript('prisma/seed-provskola.ts', ['--reset', '--group-years'], status) !== 0) fail('Provskolan gick inte att göra om.');
  const logins = loginsWithPasswords(savedLogins(), (bytes) => randomBytes(bytes));
  await withOwner(status, (client) => ensureLogins(status, client, logins));
  saveLogins(logins);
  say('Klart. Skolorna är i startläget, och du är utloggad ur webben: logga in igen.');
  describeEnvironment(logins).forEach((line) => say(line));
}

async function statusCommand(): Promise<void> {
  const status = readStatus();
  const engine = run('docker', ['ps', '-q', '--filter', `name=^${PROVMILJO.solverContainer}$`], { capture: true }).stdout.trim() !== '';
  const lines: Array<[string, boolean]> = [
    ['Supabase (databasen och inloggningen)', status !== null],
    ['Motorn', engine],
    ['Gatewayen', pidOf('api') !== null],
    ['Webben', pidOf('web') !== null],
  ];
  for (const [name, running] of lines) say(`${running ? 'körs  ' : 'körs inte'}  ${name}`);
  const logins = savedLogins();
  if (logins.length > 0 && lines.every(([, running]) => running)) describeEnvironment(logins).forEach((line) => say(line));
  else if (!lines.every(([, running]) => running)) say('\nStarta det som inte körs med `npm run provmiljo -- up`.');
}

async function down(flags: ReadonlySet<string>): Promise<void> {
  const wipe = flags.has('--rensa');
  say(`Webben ${(await stopProcess('web')) ? 'stängdes' : 'körde inte'}.`);
  say(`Gatewayen ${(await stopProcess('api')) ? 'stängdes' : 'körde inte'}.`);
  run('docker', ['rm', '-f', PROVMILJO.solverContainer], { capture: true });
  say('Motorn stängdes.');
  const stopped = supabase(['stop', '--project-id', PROVMILJO.supabaseProject]);
  if (stopped.status !== 0) say('Supabase gick inte att stänga (körde det inte?).');
  if (wipe) {
    // Bara miljöns egna volymer, vid namn: de med projektets etikett, och bara om varje namn är projektets (ownVolumeNames). Inget globalt kommando.
    const listed = run('docker', ['volume', 'ls', '-q', '--filter', `label=${SUPABASE_PROJECT_LABEL}=${PROVMILJO.supabaseProject}`], { capture: true });
    if (listed.status !== 0) fail('Docker listade inte volymerna, så ingenting raderades.');
    let volumes: string[];
    try {
      volumes = ownVolumeNames(listed.stdout.split('\n'));
    } catch (error) {
      fail((error as Error).message);
    }
    for (const volume of volumes) {
      if (run('docker', ['volume', 'rm', volume], { capture: true }).status !== 0) fail(`Volymen ${volume} gick inte att radera.`);
      say(`Volymen ${volume} raderades.`);
    }
    rmSync(STATE, { recursive: true, force: true });
    say('Databasen, inloggningarna och det som sparats är raderade.');
  } else {
    say('Databasen och inloggningarna finns kvar till nästa `up`. `down --rensa` raderar dem.');
  }
}

async function main(): Promise<void> {
  const [command = 'hjalp', ...rest] = process.argv.slice(2);
  const flags = new Set(rest);
  if (['up', 'startlage', 'status', 'down'].includes(command)) guardProject();
  switch (command) {
    case 'up':
      return up(flags);
    case 'startlage':
      return startlage();
    case 'status':
      return statusCommand();
    case 'down':
      return down(flags);
    default:
      say('npm run provmiljo -- up [--bygg] | status | startlage | down [--rensa]   (docs/provmiljo.md)');
      if (command !== 'hjalp' && command !== '--help') process.exitCode = 2;
  }
}

main().catch((error: unknown) => {
  if (error instanceof Stop) {
    console.error(`\n${error.message}`);
  } else {
    console.error(error);
  }
  process.exit(1);
});
