/**
 * How long one request holds the API's event loop (docs/DEPLOYMENT.md §5.5): a school of 2 000 pupils built through the import routes themselves, and then each long write, over HTTP against
 * the built API in a process of its own, with scripts/bench/loop-stall-meter.cjs preloaded in it. The engine is this script's own, which lays the posts greedily.
 *
 *   createdb -T <migrated template> slingan
 *   npm run build
 *   STALL_LOG=/tmp/stalls.jsonl DATABASE_URL=<app_authenticated on slingan> JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *     AI_ENGINE_URL=http://127.0.0.1:4490 AI_ENGINE_API_KEY=test-key PORT=4400 node -r ./scripts/bench/loop-stall-meter.cjs dist/main.js &
 *   STALL_LOG=/tmp/stalls.jsonl PROBE_OWNER_URL=<owner on slingan> JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 \
 *     node_modules/.bin/ts-node --transpile-only scripts/bench/loop-stalls.ts
 *
 * PHASES picks the parts (imports,update,week,exchange,rollover,restore,ss12000; all of them when unset) and BENCH_OUT takes a line of JSON for each request. The ss12000 part needs BENCH_TLS_DIR
 * (a directory this script writes a test CA and certificate into, BENCH_TLS_ONLY=1 to write them and stop), and on the API INTEGRATION_SECRETS_KEY, SS12000_ALLOW_INSECURE_LOCAL=1 and
 * NODE_EXTRA_CA_CERTS=<that directory>/ca.crt. STATEMENT_COUNT_FILE, set for both processes, adds how many statements each request sent; STATEMENT_LOG on the API then says which.
 *
 * One line a request: its status, its time and the longest stretch with no turn of the loop while it ran. API_PID (with PROFILE_DIR on the API) takes a V8 profile of each request whose label matches
 * PROFILE_LABELS; scripts/bench/loop-stall-profile.py says what its longest stretch was made of.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../../src/database/pool-config';
import { MockSs12000Provider, s1Adult, s1Duty, s1Group, s1Organisation, s1Pupil } from '../../test/utils/ss12000-mock-provider';
import { makeTestTls, type TestTls } from '../../test/utils/test-tls';

const API = process.env['BENCH_API_URL'] ?? 'http://127.0.0.1:4400';
const ENGINE_PORT = Number(process.env['ENGINE_PORT'] ?? 4490);
const STALL_LOG = must('STALL_LOG');
const OUT = process.env['BENCH_OUT'];

function must(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** The school: 80 classes of 25 in years F–9, teaching groups in years 6–9, about 200 teachers, and the posts of a week. Invented, and the same every time. */
const CLASSES = 80;
const PUPILS = 2000;
const TEACHERS = 200;
const YEARS = ['F', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const classNames = Array.from({ length: CLASSES }, (_, i) => `${YEARS[Math.floor(i / 8)]}${'ABCDEFGH'[i % 8]}`);
const gradeOf = (name: string): number => (name.startsWith('F') ? 0 : Number(name[0]));
const languageGroups = [6, 7, 8, 9].flatMap((year) => ['Spanska', 'Franska', 'Tyska'].flatMap((language) => [1, 2].map((part) => ({ name: `${language} ${year}:${part}`, year }))));
const ROOM_TYPES = ['Klassrum', 'Idrottshall', 'Musiksal', 'NO-sal', 'Slöjdsal', 'Bildsal', 'Hemkunskapssal'];
const SUBJECTS: Array<[name: string, code: string, roomType: string, lessons: number, minutes: number, fromYear: number]> = [
  ['Svenska', 'SV', 'Klassrum', 4, 60, 0],
  ['Matematik', 'MA', 'Klassrum', 4, 60, 0],
  ['Engelska', 'EN', 'Klassrum', 3, 50, 1],
  ['Idrott och hälsa', 'IDH', 'Idrottshall', 2, 60, 0],
  ['Bild', 'BL', 'Bildsal', 1, 60, 1],
  ['Musik', 'MU', 'Musiksal', 1, 40, 0],
  ['Slöjd', 'SL', 'Slöjdsal', 2, 80, 3],
  ['Biologi', 'BI', 'NO-sal', 1, 50, 4],
  ['Fysik', 'FY', 'NO-sal', 1, 50, 4],
  ['Kemi', 'KE', 'NO-sal', 1, 50, 4],
  ['Historia', 'HI', 'Klassrum', 1, 50, 4],
  ['Samhällskunskap', 'SH', 'Klassrum', 1, 50, 4],
  ['Geografi', 'GE', 'Klassrum', 1, 50, 4],
  ['Religionskunskap', 'RE', 'Klassrum', 1, 40, 4],
  ['Hemkunskap', 'HKK', 'Hemkunskapssal', 1, 80, 7],
];
const teacherEmail = (i: number): string => `larare${i}@bench.example`;
const pupilEmail = (i: number): string => `elev${i}@bench.example`;

function chunks<T>(rows: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
}

function imports(academicYearId: string): Array<{ label: string; path: string; body: unknown }> {
  const teachers = Array.from({ length: TEACHERS }, (_, i) => ({ firstName: `Lärare${i}`, lastName: 'Bänk', email: teacherEmail(i), employmentPercent: 100, signature: `L${i}` }));
  const students = Array.from({ length: PUPILS }, (_, i) => ({ firstName: `Elev${i}`, lastName: 'Bänk', email: pupilEmail(i), className: classNames[i % CLASSES]! }));
  const guardians = Array.from({ length: 3000 }, (_, i) => ({ firstName: `Vårdnadshavare${i}`, lastName: 'Bänk', email: `vh${i}@bench.example`, studentEmail: pupilEmail(i % PUPILS) }));
  const members = students.flatMap((student, i) => {
    const year = gradeOf(student.className);
    if (year < 6) return [];
    const group = languageGroups.filter((g) => g.year === year)[i % 6]!;
    return [{ groupName: group.name, email: student.email }];
  });
  let teacher = 0;
  const next = (): string => teacherEmail(teacher++ % TEACHERS);
  const requirements = [
    ...classNames.flatMap((groupName) => {
      const year = gradeOf(groupName);
      return SUBJECTS.filter(([, , , , , from]) => year >= from).map(([name, , , lessons, minutes]) => ({
        groupName,
        subject: name,
        lessonsPerWeek: year < 4 && lessons > 2 ? lessons + 1 : lessons,
        minutesPerLesson: minutes,
        teacherEmail: next(),
        recurrence: 'ALL_WEEKS',
      }));
    }),
    ...languageGroups.map((group) => ({ groupName: group.name, subject: 'Moderna språk', lessonsPerWeek: 2, minutesPerLesson: 60, teacherEmail: next(), recurrence: 'ALL_WEEKS' })),
  ];
  return [
    { label: 'salstyper', path: 'room-types', body: { rows: ROOM_TYPES.map((name) => ({ name })) } },
    {
      label: 'ämnen',
      path: 'subjects',
      body: { rows: [...SUBJECTS.map(([name, code, roomType]) => ({ name, code, roomType })), { name: 'Moderna språk', code: 'M2', roomType: 'Klassrum' }] },
    },
    {
      label: 'salar',
      path: 'rooms',
      body: {
        rows: ROOM_TYPES.flatMap((type, t) =>
          Array.from({ length: t === 0 ? 100 : 8 }, (_, i) => ({ name: `${type} ${i + 1}`, roomType: type, capacity: 32 })),
        ),
      },
    },
    {
      label: 'grupper',
      path: 'groups',
      body: {
        academicYearId,
        rows: [
          ...classNames.map((name) => ({ name, gradeLevel: gradeOf(name), kind: 'CLASS' })),
          ...languageGroups.map((group) => ({ name: group.name, gradeLevel: group.year, kind: 'TEACHING_GROUP' })),
        ],
      },
    },
    { label: `lärare (${teachers.length})`, path: 'teachers', body: { rows: teachers } },
    ...chunks(students, 500).map((rows, i) => ({ label: `elever ${i + 1}/4 (${rows.length})`, path: 'students', body: { academicYearId, rows } })),
    ...chunks(guardians, 500).map((rows, i) => ({ label: `vårdnadshavare ${i + 1}/6 (${rows.length})`, path: 'guardians', body: { rows } })),
    ...chunks(members, 2000).map((rows, i) => ({ label: `gruppmedlemmar ${i + 1} (${rows.length})`, path: 'group-members', body: { academicYearId, rows } })),
    ...chunks(requirements, 1000).map((rows, i) => ({ label: `timplan ${i + 1} (${rows.length})`, path: 'requirements', body: { academicYearId, rows } })),
    {
      label: 'behörigheter',
      path: 'teacher-qualifications',
      body: {
        rows: Array.from({ length: TEACHERS * 10 }, (_, i) => ({ teacherEmail: teacherEmail(i % TEACHERS), subject: SUBJECTS[Math.floor(i / TEACHERS)]![0], minGrade: 0, maxGrade: 9, kind: 'LEGITIMATION' })),
      },
    },
  ];
}

/** The engine: each post's lessons on the first free start of the emptiest day of its group, with any free room. It says FEASIBLE and places them all, which is all the write asks. */
let weeks = 0;
function layWeek(request: {
  requestId: string;
  requirements: Array<{ id: string; studentGroupId: string; teacherId: string | null; lessonsPerWeek: number; minutesPerLesson: number; lessonLengths?: number[] }>;
  rooms: Array<{ id: string }>;
  groupConflicts: Array<[string, string]>;
}): unknown {
  const clashing = new Map<string, Set<string>>();
  for (const [a, b] of request.groupConflicts) {
    clashing.set(a, (clashing.get(a) ?? new Set()).add(b));
    clashing.set(b, (clashing.get(b) ?? new Set()).add(a));
  }
  const busy = new Map<string, Array<[number, number]>>();
  const free = (key: string, from: number, to: number): boolean => !(busy.get(key) ?? []).some(([a, b]) => from < b && a < to);
  const take = (key: string, from: number, to: number): void => void busy.set(key, [...(busy.get(key) ?? []), [from, to]]);
  const clock = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00`;
  const load = new Map<string, number[]>();
  const lessons: unknown[] = [];
  let room = 0;
  for (const post of request.requirements) {
    const lengths = post.lessonLengths ?? Array.from({ length: post.lessonsPerWeek }, () => post.minutesPerLesson);
    for (const minutes of lengths) {
      const days = load.get(post.studentGroupId) ?? [0, 0, 0, 0, 0];
      // Every second week starts its days from Wednesday, so that a new run moves the lessons and a version before it has something to put back.
      const order = [0, 1, 2, 3, 4].map((day) => (day + (weeks % 2) * 2) % 5).sort((a, b) => days[a]! - days[b]!);
      let placed = false;
      for (const day of order) {
        for (let start = 8 * 60; !placed && start + minutes <= 18 * 60; start += 5) {
          const from = day * 1440 + start;
          const to = from + minutes;
          const groups = [post.studentGroupId, ...(clashing.get(post.studentGroupId) ?? [])];
          if (groups.some((group) => !free(`g${group}`, from, to))) continue;
          if (post.teacherId !== null && !free(`t${post.teacherId}`, from, to)) continue;
          let roomId: string | null = null;
          for (let k = 0; k < request.rooms.length && roomId === null; k += 1) {
            const candidate = request.rooms[(room + k) % request.rooms.length]!.id;
            if (free(`r${candidate}`, from, to)) roomId = candidate;
          }
          room += 1;
          take(`g${post.studentGroupId}`, from, to);
          if (post.teacherId !== null) take(`t${post.teacherId}`, from, to);
          if (roomId !== null) take(`r${roomId}`, from, to);
          days[day]! += 1;
          load.set(post.studentGroupId, days);
          lessons.push({ requirementId: post.id, roomId, dayOfWeek: day + 1, startTime: clock(start), endTime: clock(start + minutes) });
          placed = true;
        }
        if (placed) break;
      }
      if (!placed) throw new Error('the bench engine found no start for a lesson');
    }
  }
  weeks += 1;
  return { requestId: request.requestId, status: 'FEASIBLE', lessons, lunches: [], conflicts: null };
}

function engine(): Promise<() => void> {
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      if (request.method !== 'POST' || !request.url?.startsWith('/v1/schedule')) {
        response.writeHead(404).end();
        return;
      }
      try {
        const answer = JSON.stringify(layWeek(JSON.parse(Buffer.concat(parts).toString('utf8')) as Parameters<typeof layWeek>[0]));
        response.writeHead(200, { 'content-type': 'application/json' }).end(answer);
      } catch (error) {
        console.error(error);
        response.writeHead(500).end();
      }
    });
  });
  return new Promise((resolve) => server.listen(ENGINE_PORT, '127.0.0.1', () => resolve(() => void server.close())));
}

function token(sub: string): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const input = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub, role: 'authenticated', aud: 'authenticated', iss: must('JWT_ISSUER'), iat: now, exp: now + 3600 })}`;
  return `${input}.${createHmac('sha256', must('JWT_SECRET')).update(input).digest('base64url')}`;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type Step = { label: string; path: string; body: any };
/** The same files with other values, for the roads that change what is there: every pupil to the next class, every post another number of lessons, every qualification another kind. */
function changed(step: Step): Step | null {
  const rows = step.body.rows as any[];
  const with_ = (next: (row: any, i: number) => any): Step => ({ ...step, label: step.label, body: { ...step.body, rows: rows.map(next) } });
  if (step.path === 'students') return with_((row) => ({ ...row, className: classNames[(classNames.indexOf(row.className) + 1) % CLASSES] }));
  if (step.path === 'teachers') return with_((row) => ({ ...row, employmentPercent: 80 }));
  if (step.path === 'requirements') return with_((row) => ({ ...row, lessonsPerWeek: row.lessonsPerWeek === 1 ? 2 : row.lessonsPerWeek - 1 }));
  if (step.path === 'teacher-qualifications') return with_((row) => ({ ...row, kind: 'BEHORIG' }));
  if (step.path === 'rooms') return with_((row) => ({ ...row, capacity: 30 }));
  return null;
}

/** The statements the API has sent so far, where the meter counts them (STATEMENT_COUNT_FILE, the same variable as the API's). */
const sentSoFar = (): number | undefined => {
  const file = process.env['STATEMENT_COUNT_FILE'];
  return file ? Number(readFileSync(file, 'utf8')) : undefined;
};

/** The stretches the meter saw between two moments, as one line of the table. */
function report(label: string, path: string, status: number, t0: number, t1: number, statements?: number): void {
  const stalls = readFileSync(STALL_LOG, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { at: number; gap: number })
    .filter((stall) => stall.at >= t0 && stall.at <= t1 + 100);
  const longest = stalls.reduce((max, stall) => Math.max(max, stall.gap), 0);
  const over = stalls.filter((stall) => stall.gap > 100).length;
  if (OUT) appendFileSync(OUT, `${JSON.stringify({ label, path, status, ms: t1 - t0, t0, t1, longest, over, ...(statements === undefined ? {} : { statements }) })}\n`);
  console.log(`${label.padEnd(44)} ${String(status).padEnd(4)} ${String(t1 - t0).padStart(7)} ms   längsta stopp ${String(longest).padStart(5)} ms   över 100 ms: ${over}`);
}

let profiles = 0;
/** The API's pid when this label is to be profiled. */
function profiledPid(label: string): number | null {
  const pid = process.env['API_PID'];
  return pid && new RegExp(process.env['PROFILE_LABELS'] ?? '.').test(label) ? Number(pid) : null;
}

export async function measured(bearer: string, label: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const profiled = profiledPid(label);
  if (profiled) {
    process.kill(profiled, 'SIGWINCH');
    await wait(300);
  }
  await wait(150);
  let sentBefore = sentSoFar();
  let t0 = Date.now();
  const ask = () =>
    fetch(`${API}/api/v1/${path}`, {
      method,
      headers: { authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  let response = await ask();
  // The limits are the login's (CallerThrottlerGuard), and the import routes' is ten a minute: wait as long as the answer says, and time the request that is let through.
  while (response.status === 429) {
    await response.text();
    await wait((Number(response.headers.get('retry-after')) || 60) * 1000);
    // The refused request ran the login's lookup: its statements are not this request's.
    sentBefore = sentSoFar();
    t0 = Date.now();
    response = await ask();
  }
  const text = await response.text();
  const t1 = Date.now();
  await wait(150);
  if (profiled) {
    process.kill(profiled, 'SIGWINCH');
    await wait(1500);
    console.log(`    profil ${++profiles}: ${label}`);
  }
  report(label, path, response.status, t0, t1, sentBefore === undefined ? undefined : sentSoFar()! - sentBefore);
  const parsed = text ? JSON.parse(text) : null;
  if (response.status >= 300) console.log('   ', text.slice(0, 600));
  return { status: response.status, body: parsed };
}

const ORG = 'aaaaaaaa-5500-4000-8000-000000000001';
const externalId = (kind: string, i: number): string => `${kind.repeat(8)}-5500-4000-8000-${(i + 1).toString(16).padStart(12, '0')}`;

/** A source with the same school: its pupils with their guardians, its teachers with their duties, its classes and teaching groups. */
function sourceWorld(): MockSs12000Provider['world'] {
  const pupil = (i: number): string => externalId('b', i);
  const guardian = (i: number): string => externalId('c', i);
  const staff = (i: number): string => externalId('d', i);
  const pupils = Array.from({ length: PUPILS }, (_, i) =>
    s1Pupil(pupil(i), `Elev${i}`, 'Bänk', `elev${i}@kalla.example`, ORG, {
      schoolYear: Math.max(1, gradeOf(classNames[i % CLASSES]!)),
      responsibles: [{ id: guardian(i) }, ...(i < PUPILS / 2 ? [{ id: guardian(PUPILS + i) }] : [])],
    }),
  );
  const guardians = Array.from({ length: PUPILS + PUPILS / 2 }, (_, i) => s1Adult(guardian(i), `Vårdnadshavare${i}`, 'Bänk', `vh${i}@kalla.example`, 'Privat'));
  const teachers = Array.from({ length: TEACHERS }, (_, i) => s1Adult(staff(i), `Lärare${i}`, 'Bänk', `larare${i}@kalla.example`, 'Skola personal'));
  const classes = classNames.map((name, c) => s1Group(externalId('e', c), name, 'Klass', ORG, pupils.map((_, i) => i).filter((i) => i % CLASSES === c).map(pupil)));
  const teaching = languageGroups.map((group, g) =>
    s1Group(externalId('f', g), group.name, 'Undervisning', ORG, Array.from({ length: PUPILS }, (_, i) => i).filter((i) => gradeOf(classNames[i % CLASSES]!) === group.year && i % 6 === g % 6).map(pupil)),
  );
  return {
    organisations: [s1Organisation(ORG, 'Bänkskolans källa', '55000002')],
    persons: [...pupils, ...guardians, ...teachers],
    groups: [...classes, ...teaching],
    duties: Array.from({ length: TEACHERS }, (_, i) => s1Duty(externalId('9', i), staff(i), ORG)),
    deleted: { persons: [], groups: [], duties: [] },
  };
}

function tlsFiles(dir: string): TestTls {
  const file = (name: string): string => `${dir}/${name}`;
  if (!existsSync(file('ca.crt'))) {
    mkdirSync(dir, { recursive: true });
    const made = makeTestTls();
    writeFileSync(file('ca.crt'), made.ca);
    writeFileSync(file('server.crt'), made.serverCert);
    writeFileSync(file('server.key'), made.serverKey);
  }
  const read = (name: string): string => readFileSync(file(name), 'utf8');
  return { ca: read('ca.crt'), serverCert: read('server.crt'), serverKey: read('server.key'), clientCert: '', clientKey: '', otherCa: '' };
}

/** A first synchronisation of a school of 2 000 pupils into an empty school: the run that reads and compares, and the apply. */
async function ss12000Phase(prisma: PrismaClient): Promise<void> {
  const school = await prisma.school.create({ data: { name: 'Källskolan', slug: `bench-kalla-${randomUUID().slice(0, 8)}` } });
  const authId = randomUUID();
  await prisma.user.create({ data: { schoolId: school.id, authId, role: 'SCHOOL_ADMIN', adminProfile: 'FULL', firstName: 'Bänk', lastName: 'Admin', email: 'kalla-admin@bench.example' } });
  await prisma.academicYear.create({ data: { schoolId: school.id, name: '2026/27', startDate: new Date('2026-08-17'), endDate: new Date('2027-06-11'), isActive: true } });
  const bearer = token(authId);
  const provider = new MockSs12000Provider(tlsFiles(must('BENCH_TLS_DIR')), { id: 'bench', secret: 'bench-secret' });
  provider.world = sourceWorld();
  await provider.start();
  try {
    const source = { name: 'Bänk', baseUrl: provider.baseUrl, authKind: 'OAUTH2_CLIENT_CREDENTIALS', tokenUrl: provider.tokenUrl, clientId: 'bench' };
    await measured(bearer, 'ss12000 källan', 'PUT', 'ss12000-source', source);
    await measured(bearer, 'ss12000 hemligheten', 'PUT', 'ss12000-source/secrets/CLIENT_SECRET', { value: 'bench-secret' });
    await measured(bearer, 'ss12000 skolenheten', 'PUT', 'ss12000-source', { ...source, organisationIds: [ORG] });
    const profiled = profiledPid('ss12000 körningen');
    if (profiled) {
      process.kill(profiled, 'SIGWINCH');
      await wait(300);
    }
    const t0 = Date.now();
    const started = await measured(bearer, 'ss12000 starta körningen', 'POST', 'ss12000-sync/runs', { mode: 'FULL' });
    let run: { status: string; statusCode?: string | null; basisHash?: string } = { status: 'RUNNING' };
    for (let i = 0; i < 1200 && run.status === 'RUNNING'; i += 1) {
      // 100 a minute: under the global limit of 120 a login.
      await wait(600);
      const response = await fetch(`${API}/api/v1/ss12000-sync/runs/${started.body.runId}`, { headers: { authorization: `Bearer ${bearer}` } });
      run = (await response.json()) as typeof run;
    }
    report(`ss12000 körningen (${run.status} ${run.statusCode ?? ''})`, 'ss12000-sync/runs', 200, t0, Date.now());
    if (profiled) {
      process.kill(profiled, 'SIGWINCH');
      await wait(1500);
      console.log(`    profil ${++profiles}: ss12000 körningen`);
    }
    if (run.status === 'DIFF_READY') await measured(bearer, 'ss12000 tillämpa', 'POST', `ss12000-sync/runs/${started.body.runId}/apply`, { basisHash: run.basisHash });
  } finally {
    await provider.stop();
  }
}

async function main(): Promise<void> {
  if (process.env['BENCH_TLS_ONLY']) return void tlsFiles(must('BENCH_TLS_DIR'));
  const prisma = new PrismaClient({ adapter: createPgAdapter(must('PROBE_OWNER_URL')) });
  const school = await prisma.school.create({ data: { name: 'Bänkskolan', slug: `bench-slingan-${randomUUID().slice(0, 8)}` } });
  const authId = randomUUID();
  await prisma.user.create({ data: { schoolId: school.id, authId, role: 'SCHOOL_ADMIN', adminProfile: 'FULL', firstName: 'Bänk', lastName: 'Admin', email: 'admin@bench.example' } });
  const year = await prisma.academicYear.create({ data: { schoolId: school.id, name: '2026/27', startDate: new Date('2026-08-17'), endDate: new Date('2027-06-11'), isActive: true } });
  const stop = await engine();
  const bearer = token(authId);
  const state = { schoolId: school.id, academicYearId: year.id, authId };
  if (process.env['BENCH_STATE']) writeFileSync(process.env['BENCH_STATE'], JSON.stringify(state));

  const phases = new Set((process.env['PHASES'] ?? 'imports,update,week,exchange,rollover,restore,ss12000').split(','));
  try {
    for (const step of phases.has('imports') ? imports(year.id) : []) {
      const answer = await measured(bearer, `import ${step.label}`, 'POST', `import/${step.path}`, step.body);
      if (answer.status < 300) console.log('   ', JSON.stringify(answer.body).slice(0, 200));
    }
    if (phases.has('update')) {
      for (const step of imports(year.id)) await measured(bearer, `import igen ${step.label}`, 'POST', `import/${step.path}`, step.body);
      for (const step of imports(year.id).map(changed)) {
        if (!step) continue;
        const answer = await measured(bearer, `import ändrad ${step.label}`, 'POST', `import/${step.path}`, step.body);
        if (answer.status < 300) console.log('   ', JSON.stringify(answer.body).slice(0, 160));
      }
      // And back, so that the week that is laid below is the first files' own.
      for (const step of imports(year.id)) if (step.path === 'students' || step.path === 'requirements') await measured(bearer, `import tillbaka ${step.label}`, 'POST', `import/${step.path}`, step.body);
    }

    const academicYearId = year.id;
    if (phases.has('week')) {
      await measured(bearer, 'generera (skriv in veckan)', 'POST', 'optimization/trigger', { academicYearId });
      const saved = await measured(bearer, 'spara version', 'POST', 'schedule-versions', { academicYearId, name: 'Bänkversion' });
      await measured(bearer, 'generera igen (skriv över)', 'POST', 'optimization/trigger', { academicYearId });
      // The road of the web's Publicera: the dry run and the publication, in Direkt, then the switch to Utkast and both again there, with a week that Generera has moved, and back.
      await measured(bearer, 'publicering förhandsgranska, Direkt', 'POST', 'publications/preview', { academicYearId });
      await measured(bearer, 'publicering publicera, Direkt', 'POST', 'publications', { academicYearId, acknowledgeWarnings: true });
      await measured(bearer, 'publiceringens fråga i Direkt', 'GET', `publication-settings/direct-reach?academicYearId=${academicYearId}`);
      await measured(bearer, 'svara på Direkt-frågan', 'POST', 'publication-settings/direct-reach/acknowledge', { academicYearId });
      await measured(bearer, 'byt till Utkast', 'POST', 'publication-settings/mode', { publishMode: 'DRAFT' });
      await measured(bearer, 'generera i Utkast', 'POST', 'optimization/trigger', { academicYearId });
      await measured(bearer, 'publicering förhandsgranska, Utkast', 'POST', 'publications/preview', { academicYearId });
      await measured(bearer, 'publicering publicera, Utkast', 'POST', 'publications', { academicYearId, acknowledgeWarnings: true });
      await measured(bearer, 'byt till Direkt', 'POST', 'publication-settings/mode', { publishMode: 'DIRECT' });

      if (phases.has('exchange')) {
        for (const format of ['TABLE_XLSX', 'TABLE_CSV']) {
          const file = await measured(bearer, `schemautbyte exportera ${format}`, 'POST', 'schedule-exchange/export', { academicYearId, format });
          if (file.status >= 300) continue;
          const upload = { academicYearId, format, files: [{ name: file.body.filename, contentBase64: file.body.contentBase64 }] };
          await measured(bearer, `schemautbyte förhandsgranska ${format}`, 'POST', 'schedule-exchange/import/preview', upload);
          await measured(bearer, `schemautbyte som version ${format}`, 'POST', 'schedule-exchange/import/as-version', upload);
          // The lessons go (the owner's own hand, as no route empties a year), so that taking the file in makes them all again: the long write of the road.
          await prisma.$executeRawUnsafe(`DELETE FROM "CalendarLessons" WHERE "schoolId" = '${school.id}'`);
          await prisma.$executeRawUnsafe(`DELETE FROM "MasterLessons" WHERE "schoolId" = '${school.id}'`);
          const again = await measured(bearer, `schemautbyte förhandsgranska, tomt bräde ${format}`, 'POST', 'schedule-exchange/import/preview', upload);
          if (again.status < 300) {
            const applied = await measured(bearer, `schemautbyte ta in ${format}`, 'POST', 'schedule-exchange/import/apply', { ...upload, fingerprint: again.body.fingerprint });
            if (applied.status < 300) console.log('   ', JSON.stringify(applied.body).slice(0, 200));
          }
        }
        await measured(bearer, 'publicering igen, efter schemautbytet', 'POST', 'publications', { academicYearId, acknowledgeWarnings: true });
      }

      if (phases.has('rollover')) {
        const next = { name: '2027/28', startDate: '2027-08-16', endDate: '2028-06-09', graduatingGradeLevel: 9, carryTeachingGroups: true, carryTeachingGroupMembers: true, keepTeachers: true, carryClassRules: true, carryStaffing: true };
        const preview = await measured(bearer, 'läsårsskifte, förhandsgranska', 'POST', `academic-years/${academicYearId}/rollover/preview`, next);
        if (preview.status < 300) {
          const made = await measured(bearer, 'läsårsskifte, genomför', 'POST', `academic-years/${academicYearId}/rollover`, { ...next, planHash: preview.body.planHash });
          if (made.status < 300) {
            const nextId = (await prisma.academicYear.findFirstOrThrow({ where: { schoolId: school.id, name: '2027/28' } })).id;
            for (const [name, path] of [['tjänsterna', 'staffing-rollover'], ['aktivering', 'activation']] as const) {
              // Activation waits for the year before to have ended: its end is moved to before today (the owner's hand).
              if (path === 'activation') await prisma.academicYear.update({ where: { id: academicYearId }, data: { endDate: new Date(Date.now() - 2 * 86_400_000) } });
              const plan = await measured(bearer, `${name}, förhandsgranska`, 'POST', `academic-years/${nextId}/${path}/preview`, {});
              if (plan.status < 300) await measured(bearer, `${name}, genomför`, 'POST', `academic-years/${nextId}/${path}`, { planHash: plan.body.planHash });
            }
          }
        }
      }

      // The restore last (PR #799 rewrites its services). The year is the first one still, whose week is the second run's; the version is the first's.
      if (phases.has('restore') && saved.status < 300) {
        await measured(bearer, 'återställning, kontrollen före', 'GET', `schedule-versions/${saved.body.id}/restore-check`);
        await measured(bearer, 'återställ version', 'POST', `schedule-versions/${saved.body.id}/restore`, {});
      }
    }
    if (phases.has('ss12000')) await ss12000Phase(prisma);
  } finally {
    stop();
    await prisma.$disconnect();
  }
}

if (require.main === module) void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
