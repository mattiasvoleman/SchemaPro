/**
 * Varningarna medan man lägger (D1) mot riktig Postgres OCH den riktiga motorn: för varje varning ett fall där Generera sedan vägrar av
 * samma skäl, och ett där den inte gör det. Varningen ska varken vara tyst eller ropa i onödan, och `refuses` ska vara sann bara där
 * motorn vägrar.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5646/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5646/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8824 AI_ENGINE_API_KEY=<the engine's API_KEY> AI_ENGINE_TIMEOUT_MS=120000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   npx ts-node --transpile-only scripts/test/probe-forlagg-varningar.ts
 *
 * Med en motor ur det här trädet på AI_ENGINE_URL körs också Generera på riktigt. Med PROBE_NO_ENGINE=1 (Database-jobbet i CI har ingen
 * motor; appen kräver ändå en AI_ENGINE_URL för att starta) hålls det gatewayen säger mot databasen ensam: samma fall, samma varningar,
 * utan att Generera frågas.
 *
 * Varje fall är en egen skola (läsåret 2095/96, som börjar en lördag) där varje post är helt lagd för hand, så att motorn bara har
 * låsen och de fästa lektionerna att ta ställning till. Raderna sparas genom tjänsten som sidan gör (en vägran vore ett fel i provet:
 * en varning vägrar aldrig en sparning), varningarna läses ur tavlan OCH ur sparningens svar (samma ord på båda ställen), och
 * Generera körs på riktigt. Ett fall som felar skriver sin FAIL-rad och körningen går vidare. Exitkoden är 1 vid någon FAIL.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

const SLUG = 'probe-forlagg-varningar';
let failures = 0;

/**
 * Whether Generera is asked. The app needs AI_ENGINE_URL and AI_ENGINE_API_KEY to start at all (the CI job gives it a URL nobody
 * answers at), so a run with no engine says so with PROBE_NO_ENGINE=1.
 */
const withEngine = (): boolean => process.env['PROBE_NO_ENGINE'] !== '1' && Boolean(process.env['AI_ENGINE_URL'] && process.env['AI_ENGINE_API_KEY']);

function summarise(error: unknown): string {
  if (error instanceof HttpException) return `${error.name} ${error.getStatus()} ${JSON.stringify(error.getResponse())}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${summarise(error).replace(/\n/g, '\n     ')}`);
  }
}

async function main(): Promise<void> {
  const started = Date.now();
  // Without an engine (the Database job of CI has none) the probe holds what the gateway says; with one, what Generera then does.
  if (!withEngine()) console.log('     (no engine: the warnings are checked against the database alone, and Generera is not asked)');
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  try {
    await sweep(owner);
    process.env['NODE_ENV'] ??= 'test';
    process.env['JWT_SECRET'] ??= 'probe-secret-not-used-by-anything-here';
    process.env['JWT_ISSUER'] ??= 'https://probe.invalid/auth/v1';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      await run(owner, app);
    } finally {
      await app.close();
    }
  } finally {
    await sweep(owner).catch((error: unknown) => console.error(`the probe's schools were not dropped: ${summarise(error)}`));
    await owner.end();
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (failures > 0) {
    console.error(`==> Varningar probe FAILED: ${failures} step(s) in ${seconds} s`);
    process.exitCode = 1;
  } else {
    console.log(`==> Varningar probe passed in ${seconds} s`);
  }
}

async function sweep(owner: Client): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]);
}

// ISO dates of a läsår that starts on a Saturday: its first Monday is two days later.
const dayMs = 86_400_000;
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const START = (() => {
  let ms = Date.parse('2095-08-10T00:00:00.000Z');
  while (new Date(ms).getUTCDay() !== 6) ms += dayMs;
  return ms;
})();
const YEAR_START = iso(START); // a Saturday
const MONDAY_1 = iso(START + 2 * dayMs);
const week = (n: number): string => iso(START + 2 * dayMs + 7 * n * dayMs); // the Monday n weeks after the first
const sunday = (n: number): string => iso(START + 2 * dayMs + 7 * n * dayMs + 6 * dayMs); // that week's Sunday
const YEAR_END = iso(START + 2 * dayMs + 7 * 42 * dayMs + 4 * dayMs);

type Recurrence = 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';
interface Row {
  dayOfWeek: number;
  startTime: string;
  minutes: number;
  roomId: string | null;
  recurrence: Recurrence;
}

/** What a case says: the warnings it expects (post, code, refuses), what Generera does, and for a refusal a code that names the cause. */
interface Case {
  name: string;
  lunch?: boolean;
  build: (w: World) => Promise<void>;
  warns: Array<[post: string, code: string, refuses: boolean]>;
  generera: 'SOLVES' | 'REFUSES';
  /** The school's own hours were written after the rows were laid, so the saves said what the week said before them. */
  hoursAfterLay?: boolean;
  /** How many warnings about a class and a weekday with no row (the board's `classWarnings`) the case expects: the class's own hours alone leave it nowhere to eat. Absent: none. */
  classWarns?: number;
  /** A refusal of the engine's that must be among the answer's lines: the same cause as the warning says. */
  because?: RegExp;
}

interface World {
  school: string;
  year: string;
  admin: AuthenticatedUser;
  reader: AuthenticatedUser;
  one: <T extends object>(sql: string, params?: unknown[]) => Promise<T>;
  query: (sql: string, params?: unknown[]) => Promise<void>;
  group: (name: string) => Promise<string>;
  teacher: (name: string) => Promise<string>;
  roomType: (name: string) => Promise<string>;
  room: (name: string, type: string) => Promise<string>;
  subject: (name: string, type: string) => Promise<string>;
  post: (key: string, group: string, subject: string, teacher: string, options?: { lessons?: number; minutes?: number; recurrence?: Recurrence; startDate?: string; endDate?: string }) => Promise<string>;
  lay: (key: string, rows: Array<Partial<Row> & { dayOfWeek: number; startTime: string; minutes: number }>) => Promise<void>;
  cap: (teacher: string, minutes: number) => Promise<void>;
  limits: (teacher: string, limits: { days?: number; stretch?: [number, number] }) => Promise<void>;
  kept: (lesson: { group: string; subject: string; teacher: string; room: string; dayOfWeek: number; start: string; end: string }) => Promise<void>;
  meal: (group: string, dayOfWeek: number, start: string, end: string) => Promise<void>;
  posts: Map<string, string>;
  /** A service of the app, for the cases that write what the harness has no helper for (a block). */
  resolve: <T>(token: abstract new (...args: never[]) => T) => T;
  /** The warnings each lay answered with, by post key. */
  answered: Map<string, Array<{ code: string; refuses: boolean; params?: unknown }>>;
}

async function run(owner: Client, app: import('@nestjs/common').INestApplicationContext): Promise<void> {
  const { Role } = await import('../../src/auth/enums/role.enum');
  const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
  const { RequirementPlacementsService } = await import('../../src/requirement-placements/requirement-placements.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const proxy = resolve(OptimizationProxyService);
  const placements = resolve(RequirementPlacementsService);
  const { storedOf, conflictView } = await import('../../src/optimization/stored-conflicts');

  let counter = 0;
  async function build(label: string, lunch: boolean): Promise<World> {
    counter += 1;
    const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
    const query = async (sql: string, params: unknown[] = []): Promise<void> => void (await owner.query(sql, params));
    const s = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [`Probe varningar ${label}`, `${SLUG}-${counter}`])).id;
    const year = (
      await one<{ id: string }>(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES ($1, 'Probe 2095/96', $2, $3, true, now()) RETURNING id`,
        [s, YEAR_START, YEAR_END],
      )
    ).id;
    const person = async (name: string, role: string, adminProfile: string | null = null) => {
      const authId = randomUUID();
      const row = await one<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
         VALUES ($1, $2, $3, 'Varning', $4, $5, $6, true, now()) RETURNING id`,
        [s, `${SLUG}-${counter}-${name}@example.invalid`, name, role, adminProfile, authId],
      );
      return { id: row.id, authId };
    };
    const adminRow = await person('admin', 'SCHOOL_ADMIN', 'FULL');
    const readerRow = await person('reader', 'SCHOOL_ADMIN', 'SCHEMALAGGARE');
    const admin = { authId: adminRow.authId, userId: adminRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', channel: 'WEB', hrRead: false } as AuthenticatedUser;
    const reader = { authId: readerRow.authId, userId: readerRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'SCHEMALAGGARE', channel: 'WEB', hrRead: false } as AuthenticatedUser;
    if (lunch) {
      await query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '10:30', '13:00', 30, now())`, [s]);
    }
    const posts = new Map<string, string>();
    const answered = new Map<string, Array<{ code: string; refuses: boolean; params?: unknown }>>();
    const world: World = {
      school: s,
      year,
      admin,
      reader,
      one,
      query,
      posts,
      resolve,
      answered,
      group: async (name) =>
        (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 7, now()) RETURNING id`, [s, year, name])).id,
      teacher: async (name) => (await person(name, 'TEACHER')).id,
      roomType: async (name) => (await one<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [s, name])).id,
      room: async (name, type) => (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, capacity, "roomTypeId", "updatedAt") VALUES ($1, $2, 30, $3, now()) RETURNING id`, [s, name, type])).id,
      subject: async (name, type) => (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "requiredRoomTypeId", "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, name, type])).id,
      post: async (key, group, subject, teacher, options = {}) => {
        const id = (
          await one<{ id: string }>(
            `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "startDate", "endDate", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8::"LessonRecurrence", $9, $10, now()) RETURNING id`,
            [s, year, subject, group, teacher, options.lessons ?? 1, options.minutes ?? 60, options.recurrence ?? 'ALL_WEEKS', options.startDate ?? null, options.endDate ?? null],
          )
        ).id;
        posts.set(key, id);
        return id;
      },
      lay: async (key, rows) => {
        const id = posts.get(key)!;
        const body = rows.map((row) => ({ roomId: null, recurrence: 'ALL_WEEKS' as const, ...row }));
        // A save is never refused for a warning: the answer must be a 200 with every row clean.
        const answer = await placements.replace(id, { placements: body } as never, admin);
        assert.deepEqual(
          answer.verdicts.map((verdict) => verdict.ok),
          body.map(() => true),
          `the rows of ${key} do not hold as laid: ${JSON.stringify(answer.verdicts)}`,
        );
        answered.set(key, answer.warnings.map((warning) => ({ code: warning.code, refuses: warning.refuses, params: warning.params })));
      },
      cap: async (teacher, minutes) => query(`INSERT INTO "TeacherWorkRules" ("schoolId", "userId", "maxTeachingMinutesPerDay", "updatedAt") VALUES ($1, $2, $3, now())`, [s, teacher, minutes]),
      limits: async (teacher, limits) =>
        query(
          `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "maxTeachingDaysPerWeek", "maxConsecutiveTeachingMinutes", "consecutiveBreakMinutes", "updatedAt")
           VALUES ($1, $2, $3, 100, $4, $5, $6, now())`,
          [s, teacher, year, limits.days ?? null, limits.stretch?.[0] ?? null, limits.stretch?.[1] ?? null],
        ),
      kept: async (lesson) =>
        query(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, false, now())`,
          [s, year, lesson.subject, lesson.group, lesson.teacher, lesson.room, lesson.dayOfWeek, lesson.start, lesson.end],
        ),
      meal: async (group, dayOfWeek, start, end) =>
        query(`INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", headcount, "isGenerated", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, 0, false, now())`, [s, year, group, dayOfWeek, start, end]),
    };
    return world;
  }

  /** The classes' rooms and the subjects every case uses, for the cases that need not a kind of room of their own. */
  async function classroomsOf(w: World) {
    const type = await w.roomType('Klassrum');
    const rooms = [await w.room('K1', type), await w.room('K2', type), await w.room('K3', type), await w.room('K4', type)];
    return { type, rooms, subject: await w.subject('Matematik', type), subject2: await w.subject('Svenska', type), subject3: await w.subject('Engelska', type), subject4: await w.subject('Biologi', type) };
  }

  /**
   * A post nobody has laid: the engine has something to place, so it asks the week its rules. With every lesson laid by hand
   * Generera has nothing to do and never looks at them, which would make a "solves" prove nothing.
   */
  async function free(w: World, c: Awaited<ReturnType<typeof classroomsOf>>, group: string, teacher: string, minutes = 60): Promise<void> {
    await w.post('F', group, c.subject3, teacher, { minutes });
  }

  const cases: Case[] = [];

  // ------------------------------------------------------------------ lärarens dag: taket
  const twoHoursMonday = async (w: World, pin: boolean, cap: number) => {
    const c = await classroomsOf(w);
    const { rooms, subject, subject2 } = c;
    const anna = await w.teacher('Anna');
    const g1 = await w.group('7A');
    const g2 = await w.group('7B');
    await free(w, c, await w.group('7C'), anna);
    await w.cap(anna, cap);
    await w.post('A', g1, subject, anna);
    await w.post('B', g2, subject2, anna);
    await w.lay('A', [{ dayOfWeek: 1, startTime: '08:00', minutes: 60, roomId: rooms[0]! }]);
    await w.lay('B', [{ dayOfWeek: 1, startTime: '09:00', minutes: 60, roomId: pin ? null : rooms[1]! }]);
  };
  cases.push(
    { name: 'taket: två lås en timme var, taket 90: varnar, vägras inte (motorn tar låsen som de är)', build: (w) => twoHoursMonday(w, false, 90), warns: [['A', 'TEACHER_DAY_TOO_LONG', false], ['B', 'TEACHER_DAY_TOO_LONG', false]], generera: 'SOLVES' },
    { name: 'taket: ett lås och en fäst lektion, taket 90: varnar att Generera vägrar, och motorn vägrar', build: (w) => twoHoursMonday(w, true, 90), warns: [['A', 'TEACHER_DAY_TOO_LONG', true], ['B', 'TEACHER_DAY_TOO_LONG', true]], generera: 'REFUSES', because: /TEACHER_DAILY_CAP_CANNOT_BE_KEPT/ },
    { name: 'taket: precis vid taket (120) varnar inte, med lås', build: (w) => twoHoursMonday(w, false, 120), warns: [], generera: 'SOLVES' },
    { name: 'taket: precis vid taket (120) varnar inte, med en fäst lektion, och motorn lägger den', build: (w) => twoHoursMonday(w, true, 120), warns: [], generera: 'SOLVES' },
  );

  // ------------------------------------------------------------------ lärarens dag: dagarna
  const threeDays = async (w: World, limit: number, thirdIsPin: boolean, extraPinOnMonday = false) => {
    const c = await classroomsOf(w);
    const { rooms, subject, subject2 } = c;
    const anna = await w.teacher('Anna');
    const [g1, g2, g3] = [await w.group('7A'), await w.group('7B'), await w.group('7C')];
    await free(w, c, await w.group('7E'), anna);
    await w.limits(anna, { days: limit });
    await w.post('A', g1, subject, anna);
    await w.post('B', g2, subject2, anna);
    await w.post('C', g3, subject, anna);
    await w.lay('A', [{ dayOfWeek: 1, startTime: '08:00', minutes: 60, roomId: rooms[0]! }]);
    await w.lay('B', [{ dayOfWeek: 2, startTime: '08:00', minutes: 60, roomId: rooms[1]! }]);
    if (extraPinOnMonday) {
      await w.lay('C', [{ dayOfWeek: 3, startTime: '08:00', minutes: 60, roomId: rooms[2]! }]);
      const g4 = await w.group('7D');
      await w.post('D', g4, subject2, anna);
      await w.lay('D', [{ dayOfWeek: 1, startTime: '10:00', minutes: 60, roomId: null }]);
    } else {
      await w.lay('C', [{ dayOfWeek: 3, startTime: '08:00', minutes: 60, roomId: thirdIsPin ? null : rooms[2]! }]);
    }
  };
  const threeWarned = (refuses: boolean): Case['warns'] => ['A', 'B', 'C'].map((post) => [post, 'TEACHER_WEEK_TOO_MANY_DAYS', refuses] as [string, string, boolean]);
  cases.push(
    { name: 'dagarna: lås tre dagar, gränsen två: varnar, vägras inte', build: (w) => threeDays(w, 2, false), warns: threeWarned(false), generera: 'SOLVES' },
    { name: 'dagarna: lås två dagar och en fäst lektion en tredje, gränsen två: varnar att Generera vägrar, och motorn vägrar', build: (w) => threeDays(w, 2, true), warns: threeWarned(true), generera: 'REFUSES', because: /TEACHER_WORK_DAYS_CANNOT_BE_KEPT/ },
    { name: 'dagarna: gränsen tre varnar inte', build: (w) => threeDays(w, 3, true), warns: [], generera: 'SOLVES' },
    {
      name: 'dagarna: en fäst lektion på en dag som låsen redan har, gränsen två: varnar men vägras inte (P \\ L är tom)',
      build: (w) => threeDays(w, 2, false, true),
      warns: [['A', 'TEACHER_WEEK_TOO_MANY_DAYS', false], ['B', 'TEACHER_WEEK_TOO_MANY_DAYS', false], ['C', 'TEACHER_WEEK_TOO_MANY_DAYS', false], ['D', 'TEACHER_WEEK_TOO_MANY_DAYS', false]],
      generera: 'SOLVES',
    },
  );

  // ------------------------------------------------------------------ lärarens dag: sammanhängande undervisning
  const stretchOf = async (w: World, secondMinutes: number) => {
    const c = await classroomsOf(w);
    const { rooms, subject, subject2 } = c;
    const anna = await w.teacher('Anna');
    const [g1, g2] = [await w.group('7A'), await w.group('7B')];
    await free(w, c, await w.group('7C'), anna);
    await w.limits(anna, { stretch: [180, 30] });
    await w.post('A', g1, subject, anna, { minutes: 120 });
    await w.post('B', g2, subject2, anna, { minutes: secondMinutes });
    await w.lay('A', [{ dayOfWeek: 1, startTime: '08:00', minutes: 120, roomId: rooms[0]! }]);
    await w.lay('B', [{ dayOfWeek: 1, startTime: '10:00', minutes: secondMinutes, roomId: rooms[1]! }]);
  };
  cases.push(
    { name: 'sammanhängande: 240 minuter i följd mot 180: varnar, och vägras aldrig (generatorn håller gränsen som ett önskemål)', build: (w) => stretchOf(w, 120), warns: [['A', 'TEACHER_STRETCH_TOO_LONG', false], ['B', 'TEACHER_STRETCH_TOO_LONG', false]], generera: 'SOLVES' },
    { name: 'sammanhängande: precis 180 varnar inte', build: (w) => stretchOf(w, 60), warns: [], generera: 'SOLVES' },
  );

  // ------------------------------------------------------------------ klassens lunch
  const lunchWeek = async (
    w: World,
    shape: {
      first: [string, number];
      second?: [string, number];
      secondIsPin?: boolean;
      meal?: [string, string];
      recurrences?: [Recurrence, Recurrence];
      /** The school's own hours (E7a PR 5): a reservation of 7A on the weekday, a frame and a serving for the years 7-9, each from and to. */
      hours?: { reservation?: [string, string]; frame?: [string, string]; serving?: [string, string] };
      /** The hours are written after the rows are laid, not before (a row on a closed hour is refused by the judge). */
      hoursAfterLay?: boolean;
      /** A second class, 7B, with a post and no förläggning: the board asks about its hours too (g665 L-1). */
      classWithoutRow?: boolean;
    },
  ) => {
    const c = await classroomsOf(w);
    const { rooms, subject, subject2 } = c;
    const [anna, bo, cy] = [await w.teacher('Anna'), await w.teacher('Bo'), await w.teacher('Cy')];
    const g1 = await w.group('7A');
    // 7A has a lesson left to place, so that the engine looks at the class's lunch; a meal placed by hand comes first.
    await free(w, c, g1, cy, 45);
    if (shape.meal) await w.meal(g1, 2, shape.meal[0], shape.meal[1]);
    // The school's own hours. A class's years are 7 in the school's own numbering (a ten-year läsår), which is 6 in the frames' and the servings': they are stated for the years 6-9. A reservation that lies under a row the
    // judge would refuse the row for, so the case that closes the whole window puts it in after the rows are laid (a class closed after its lessons were placed, which is how a class is closed with lessons in the window).
    const seedHours = async (): Promise<void> => {
      if (shape.hours?.reservation) {
        await w.query(
          `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "studentGroupId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'STUDENT_GROUP', $2, 2, $3::time, $4::time, 'UNAVAILABLE', now())`,
          [w.school, g1, shape.hours.reservation[0], shape.hours.reservation[1]],
        );
      }
      if (shape.hours?.frame) {
        await w.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 6, 9, NULL, $2::time, $3::time, now())`, [w.school, shape.hours.frame[0], shape.hours.frame[1]]);
      }
      if (shape.hours?.serving) {
        await w.query(`INSERT INTO "LunchServings" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 6, 9, NULL, $2::time, $3::time, now())`, [w.school, shape.hours.serving[0], shape.hours.serving[1]]);
      }
    };
    if (shape.classWithoutRow) await w.post('C', await w.group('7B'), subject2, bo, { minutes: 45 });
    if (!shape.hoursAfterLay) await seedHours();
    await w.post('A', g1, subject, anna, { minutes: shape.first[1], recurrence: shape.recurrences?.[0] ?? 'ALL_WEEKS' });
    await w.lay('A', [{ dayOfWeek: 2, startTime: shape.first[0], minutes: shape.first[1], roomId: rooms[0]!, recurrence: shape.recurrences?.[0] ?? 'ALL_WEEKS' }]);
    if (shape.second) {
      await w.post('B', g1, subject2, bo, { minutes: shape.second[1], recurrence: shape.recurrences?.[1] ?? 'ALL_WEEKS' });
      await w.lay('B', [{ dayOfWeek: 2, startTime: shape.second[0], minutes: shape.second[1], roomId: shape.secondIsPin ? null : rooms[1]!, recurrence: shape.recurrences?.[1] ?? 'ALL_WEEKS' }]);
    }
    if (shape.hoursAfterLay) await seedHours();
  };
  const both = (code: string, refuses: boolean): Case['warns'] => [['A', code, refuses], ['B', code, refuses]];
  // Klasser som kommer till skolan genom en grupp (g666 L-1, E5 och E6): 7B har ingen post och ingen lektion på sig själv, men en undervisningsgrupp som 7B:s elever sitter i, eller en halva, har en post. Motorn matar 7B
  // då (`atSchool`: klassens elevers grupper och halvans klass) och vägrar den vid namn när den är stängd tisdagens fönster; tavlan frågar klassen, hur och av vem den än nås.
  const reached = async (w: World, how: 'group' | 'group-of-another-class' | 'half' | 'half-of-an-open-class' | 'named') => {
    const c = await classroomsOf(w);
    const [anna, bo] = [await w.teacher('Anna'), await w.teacher('Bo')];
    const [g1, g2] = [await w.group('7A'), await w.group('7B')];
    // 7B is closed Tuesday 10:30-12:55 (a reservation that alone forbids every start of a break of 30 minutes), except where the case says it is open.
    if (how !== 'half-of-an-open-class') {
      await w.query(
        `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "studentGroupId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'STUDENT_GROUP', $2, 2, '10:30'::time, '12:55'::time, 'UNAVAILABLE', now())`,
        [w.school, g2],
      );
    }
    const teachingGroup = async (name: string, halfOf: string | null) =>
      (await w.one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "halfOfId", "updatedAt") VALUES ($1, $2, $3, 'TEACHING_GROUP', 7, $4, now()) RETURNING id`, [w.school, w.year, name, halfOf])).id;
    const pupil = async (name: string, home: string, groups: string[]) => {
      const row = await w.one<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES ($1, $2, $3, 'Elev', 'STUDENT', $4, true, $5, now()) RETURNING id`,
        [w.school, `${SLUG}-${randomUUID().slice(0, 8)}-${name}@example.invalid`, name, randomUUID(), home],
      );
      for (const group of groups) await w.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [w.school, group, row.id]);
      return row.id;
    };
    await w.post('A', g1, c.subject, anna, { minutes: 60 });
    if (how === 'named') {
      // A lesson Generera keeps names a pupil of 7B one by one (MasterLessonStudents): 7B has no post, no lesson and no group, and the pupil is in the building for the lesson all the same (`classesWithAParticipant`).
      const eva = await pupil('Eva', g2, []);
      await w.kept({ group: g1, subject: c.subject3, teacher: bo, room: c.rooms[2]!, dayOfWeek: 1, start: '08:00', end: '09:00' });
      const lesson = await w.one<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY "createdAt" DESC, id LIMIT 1`, [w.school]);
      await w.query(`INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId") VALUES ($1, $2, $3)`, [w.school, lesson.id, eva]);
    } else if (how === 'group' || how === 'group-of-another-class') {
      const ma = await teachingGroup('Ma7', null);
      await pupil('Eva', how === 'group' ? g2 : g1, [ma]);
      await pupil('Eli', g1, []);
      await w.post('M', ma, c.subject2, bo, { minutes: 60 });
    } else {
      // The half has no pupil in it (the class's halves are made before the pupils are placed in them): the class is its half's all the same.
      const half = await teachingGroup('7B-a', g2);
      await pupil('Eva', g2, []);
      await w.post('H', half, c.subject2, bo, { minutes: 60 });
    }
  };
  // Ett läsår som inte är aktivt (g667): tavlans klassläsning går över läsårets klasslistebas. Nästa år (planerat) har klasserna tomma tills aktiveringen, och en klass nås då genom elevernas klass som aktiveringen ger dem
  // (PROJECTED); förra året, efter aktiveringen, har tomma klasser och elever som sitter i nästa års klasser. Bara tavlans läsning frågas: en klass i ett annat läsår får aldrig en varning här.
  const otherYear = async (w: World, which: 'planned' | 'past') => {
    const c = await classroomsOf(w);
    const [anna, bo] = [await w.teacher('Anna'), await w.teacher('Bo')];
    const [g7a, g7b] = [await w.group('7A'), await w.group('7B')];
    const close = (group: string) =>
      w.query(
        `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "studentGroupId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'STUDENT_GROUP', $2, 2, '10:30'::time, '12:55'::time, 'UNAVAILABLE', now())`,
        [w.school, group],
      );
    const pupil = async (name: string, home: string) =>
      (
        await w.one<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES ($1, $2, $3, 'Elev', 'STUDENT', $4, true, $5, now()) RETURNING id`,
          [w.school, `${SLUG}-${randomUUID().slice(0, 8)}-${name}@example.invalid`, name, randomUUID(), home],
        )
      ).id;
    const [eva, eli] = [await pupil('Eva', g7b), await pupil('Eli', g7a)];
    const y2 = (
      await w.one<{ id: string }>(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "predecessorId", "updatedAt") VALUES ($1, 'Probe 2096/97', '2096-08-15', '2097-06-12', false, $2, now()) RETURNING id`,
        [w.school, w.year],
      )
    ).id;
    const nextClass = async (name: string, predecessor: string) =>
      (
        await w.one<{ id: string }>(
          `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "predecessorId", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 8, $4, now()) RETURNING id`,
          [w.school, y2, name, predecessor],
        )
      ).id;
    const [g8a, g8b] = [await nextClass('8A', g7a), await nextClass('8B', g7b)];
    const teachingGroup = async (name: string, year: string) =>
      (await w.one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'TEACHING_GROUP', 7, now()) RETURNING id`, [w.school, year, name])).id;
    const postOf = (year: string, group: string, subject: string, teacher: string) =>
      w.query(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, 60, now())`,
        [w.school, year, subject, group, teacher],
      );
    const member = (group: string, pupilId: string) => w.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [w.school, group, pupilId]);
    await close(g8b);
    if (which === 'planned') {
      // Next year: 8B is closed, has no post and no pupil yet; Ma8 has a post and Eva (7B now, 8B after the activation) sits in it. The board of next year asks 8B through the class the activation gives Eva.
      const ma8 = await teachingGroup('Ma8', y2);
      await member(ma8, eva);
      await postOf(y2, g8a, c.subject, anna);
      await postOf(y2, ma8, c.subject2, bo);
      w.year = y2;
    } else {
      // Last year after the activation: 7B (closed) is empty, the pupils are in next year's classes, and Ma7 has a post with Eva in it. Next year's 8B is closed too: the board of last year must not ask it.
      await close(g7b);
      const ma7 = await teachingGroup('Ma7', w.year);
      await member(ma7, eva);
      await postOf(w.year, g7a, c.subject, anna);
      await postOf(w.year, ma7, c.subject2, bo);
      await w.query(`UPDATE "AcademicYears" SET "isActive" = false WHERE id = $1`, [w.year]);
      await w.query(`UPDATE "AcademicYears" SET "isActive" = true WHERE id = $1`, [y2]);
      await w.query(`UPDATE "Users" SET "studentGroupId" = $2 WHERE id = $1`, [eva, g8b]);
      await w.query(`UPDATE "Users" SET "studentGroupId" = $2 WHERE id = $1`, [eli, g8a]);
    }
  };
  cases.push(
    { name: 'lunchen: två lås fyller fönstret 10:30-13:00: varnar att Generera vägrar, och motorn säger att lektionerna lämnar ingen rast', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 75], second: ['11:45', 75] }), warns: both('CLASS_HAS_NO_LUNCH', true), generera: 'REFUSES', because: /LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK/ },
    { name: 'lunchen: ett lås och en fäst lektion fyller fönstret: varnar att Generera vägrar, och motorn vägrar', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 75], second: ['11:45', 75], secondIsPin: true }), warns: both('CLASS_HAS_NO_LUNCH', true), generera: 'REFUSES', because: /LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK/ },
    { name: 'lunchen: en start kvar (12:30) varnar inte, och motorn lägger lunchen där', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 120] }), warns: [], generera: 'SOLVES' },
    { name: 'lunchen: en start mindre (12:35 är förbi sista starten) varnar', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 125] }), warns: [['A', 'CLASS_HAS_NO_LUNCH', true]], generera: 'REFUSES', because: /LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK/ },
    { name: 'lunchen: en handlagd måltid efter fönstret räddar dagen: ingen varning, och motorn lägger den', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 75], second: ['11:45', 75], meal: ['13:00', '13:30'] }), warns: [], generera: 'SOLVES' },
    { name: 'lunchen: udda veckors lektion och jämna veckors fyller fönstret tillsammans: måltiden är lika varje vecka, så varnar och motorn vägrar', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 75], second: ['11:45', 75], recurrences: ['ODD_WEEKS', 'EVEN_WEEKS'] }), warns: both('CLASS_HAS_NO_LUNCH', true), generera: 'REFUSES', because: /LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK/ },
    // Klassens egna timmar (E7a PR 5): varningen läser domarens regel, så den ropar inte för en klass motorn inte vägrar och säger vad som är med när den vägrar.
    { name: 'lunchen: en klass stängd hela fönstret (en markering 10:30-13:00) varnar inte för lunchen: motorn kräver ingen lunch av den (EXEMPT) och vägrar raderna på de stängda timmarna, inte för lunchen', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 75], second: ['11:45', 75], hours: { reservation: ['10:30', '13:00'] }, hoursAfterLay: true }), hoursAfterLay: true, warns: [], generera: 'REFUSES', because: /PLACEMENT_CANNOT_STAND/ },
    { name: 'lunchen: klassens stängda timmar och lektionen tar sista starten tillsammans (en markering 11:00-13:00 lämnar bara starten 10:30, lektionen 10:30-11:00 tar den): varnar att Generera vägrar, och motorn vägrar med timmarna med', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 30], hours: { reservation: ['11:00', '13:00'] } }), warns: [['A', 'CLASS_HAS_NO_LUNCH', true]], generera: 'REFUSES', because: /LUNCH_CAUSES_LEAVE_NO_BREAK/ },
    { name: 'lunchen: ramtiden och lektionen tar sista starten tillsammans (en ram till 12:00, lektionen 10:30-11:35): varnar att Generera vägrar, och motorn vägrar', lunch: true, build: (w) => lunchWeek(w, { first: ['10:30', 65], hours: { frame: ['08:00', '12:00'] } }), warns: [['A', 'CLASS_HAS_NO_LUNCH', true]], generera: 'REFUSES', because: /LUNCH_CAUSES_LEAVE_NO_BREAK/ },
    { name: 'lunchen: sittningen och lektionen tar sista starten tillsammans (en sittning 11:00-12:00, lektionen 10:45-11:35): varnar att Generera vägrar, och motorn vägrar', lunch: true, build: (w) => lunchWeek(w, { first: ['10:45', 50], hours: { serving: ['11:00', '12:00'] } }), warns: [['A', 'CLASS_HAS_NO_LUNCH', true]], generera: 'REFUSES', because: /LUNCH_CAUSES_LEAVE_NO_BREAK/ },
    { name: 'lunchen: en ram som ensam lämnar klassen ingenstans att äta (till 10:55: 25 minuter av en rast på 30) ger ingen varning för lektionen: motorn vägrar veckan vad som än läggs, och ingen rad är orsaken', lunch: true, build: (w) => lunchWeek(w, { first: ['08:00', 60], hours: { frame: ['08:00', '10:55'] } }), warns: [], classWarns: 5, generera: 'REFUSES', because: /LUNCH_NO_SERVING_FOR_GROUP/ },
    { name: 'lunchen: en klass utan förläggning i veckan (7B, bara en post) får klassvarningen den också, när en ram ensam lämnar den ingenstans att äta: tio klassvarningar, och motorn vägrar vid namn', lunch: true, build: (w) => lunchWeek(w, { first: ['08:00', 60], classWithoutRow: true, hours: { frame: ['08:00', '10:55'] } }), warns: [], classWarns: 10, generera: 'REFUSES', because: /LUNCH_NO_SERVING_FOR_GROUP/ },
    { name: 'lunchen: en markering som ensam förbjuder varje start (10:30-12:55 på tisdagen) ger ingen varning på en rad men en på klassen och dagen, och motorn vägrar veckan vad som än läggs', lunch: true, build: (w) => lunchWeek(w, { first: ['08:00', 60], hours: { reservation: ['10:30', '12:55'] } }), warns: [], classWarns: 1, generera: 'REFUSES', because: /LUNCH_AVAILABILITY_LEAVES_NO_BREAK/ },
    { name: 'lunchen: en markering som ensam förbjuder varje start (10:30-12:55 på tisdagen) men en måltid skolan lagt för hand efter fönstret (13:00) ger ingen varning: motorn hoppar över en pinnad dag och lägger veckan (g665)', lunch: true, build: (w) => lunchWeek(w, { first: ['08:00', 60], meal: ['13:00', '13:30'], hours: { reservation: ['10:30', '12:55'] } }), warns: [], classWarns: 0, generera: 'SOLVES' },
    { name: 'lunchen: en ram till 10:55 (varje dag) och en måltid skolan lagt på tisdagen (11:00) ger en varning för varje dag utom tisdagen: den dagen är löst av måltiden, och motorn vägrar de andra (g665)', lunch: true, build: (w) => lunchWeek(w, { first: ['08:00', 60], meal: ['11:00', '11:30'], hours: { frame: ['08:00', '10:55'] } }), warns: [], classWarns: 4, generera: 'REFUSES', because: /LUNCH_NO_SERVING_FOR_GROUP/ },
    // Klasser som en grupp för till skolan (g666 L-1, E5 och E6): tavlan frågar dem, och motorn matar dem.
    { name: 'lunchen: en klass som bara är med genom en undervisningsgrupp (7B:s elev sitter i Ma7, som har en post) och är stängd tisdagens fönster får klassvarningen, och motorn vägrar 7B vid namn (E5)', lunch: true, build: (w) => reached(w, 'group'), warns: [], classWarns: 1, generera: 'REFUSES', because: /LUNCH_AVAILABILITY_LEAVES_NO_BREAK/ },
    { name: 'lunchen: en undervisningsgrupp vars elever alla går i en annan klass för inte 7B till skolan: ingen varning för 7B, och motorn lägger veckan (E5)', lunch: true, build: (w) => reached(w, 'group-of-another-class'), warns: [], classWarns: 0, generera: 'SOLVES' },
    { name: 'lunchen: en klass vars halva har en post (halvan har inga elever än) och som är stängd tisdagens fönster får klassvarningen, och motorn vägrar 7B vid namn (E6)', lunch: true, build: (w) => reached(w, 'half'), warns: [], classWarns: 1, generera: 'REFUSES', because: /LUNCH_AVAILABILITY_LEAVES_NO_BREAK/ },
    { name: 'lunchen: en halva som har en post i en klass som är öppen hela dagen ger ingen varning, och motorn lägger veckan (E6)', lunch: true, build: (w) => reached(w, 'half-of-an-open-class'), warns: [], classWarns: 0, generera: 'SOLVES' },
    { name: 'lunchen: en klass som bara är med genom en elev en bevarad lektion namnger (ingen post, ingen grupp) och är stängd tisdagens fönster får klassvarningen, och motorn vägrar 7B vid namn (participants)', lunch: true, build: (w) => reached(w, 'named'), warns: [], classWarns: 1, generera: 'REFUSES', because: /LUNCH_AVAILABILITY_LEAVES_NO_BREAK/ },
    // Ett läsår som inte är aktivt (g667): planerat nästa år (PROJECTED) och förra året efter aktiveringen.
    { name: 'lunchen: nästa läsår (planerat, klasserna tomma): 8B når skolan genom Ma8 vars elev är i 7B nu och i 8B efter aktiveringen, och är stängd tisdagens fönster: klassvarningen, och motorn vägrar 8B vid namn (g667, PROJECTED)', lunch: true, build: (w) => otherYear(w, 'planned'), warns: [], classWarns: 1, generera: 'REFUSES', because: /LUNCH_AVAILABILITY_LEAVES_NO_BREAK/ },
    { name: 'lunchen: förra läsåret efter aktiveringen (eleverna sitter i nästa års klasser): ingen varning för nästa års stängda 8B på förra årets bräde, och motorn lägger veckan (g667)', lunch: true, build: (w) => otherYear(w, 'past'), warns: [], classWarns: 0, generera: 'SOLVES' },
    { name: 'lunchen: lunchen avstängd i skolan varnar inte', lunch: false, build: (w) => lunchWeek(w, { first: ['10:30', 75], second: ['11:45', 75] }), warns: [], generera: 'SOLVES' },
  );

  // Terminer: tre poster som delar läsåret i många perioder. Klassen 7A:s lektioner är höstens och vårens; 7B:s poster delar hösten i två.
  const terms = async (w: World, shape: 'AUTUMN_FILLS' | 'NEVER_MEET') => {
    const c = await classroomsOf(w);
    const { rooms, subject, subject2, subject3, subject4 } = c;
    const [anna, bo, cy, di, ed] = [await w.teacher('Anna'), await w.teacher('Bo'), await w.teacher('Cy'), await w.teacher('Di'), await w.teacher('Ed')];
    const [g1, g2] = [await w.group('7A'), await w.group('7B')];
    await w.post('F', g1, subject3, ed, { minutes: 45 });
    const autumn = { startDate: MONDAY_1, endDate: sunday(17) };
    const spring = { startDate: week(21), endDate: sunday(40) };
    // 7B's two posts cut the autumn in three and the spring in one: the periods are many, and a cause of 7A's spans several.
    await w.post('X', g2, subject, cy, { minutes: 60, startDate: MONDAY_1, endDate: sunday(7) });
    await w.post('Y', g2, subject2, di, { minutes: 60, startDate: week(8), endDate: sunday(17) });
    await w.lay('X', [{ dayOfWeek: 4, startTime: '08:00', minutes: 60, roomId: rooms[3]! }]);
    await w.lay('Y', [{ dayOfWeek: 4, startTime: '08:00', minutes: 60, roomId: rooms[3]! }]);
    if (shape === 'AUTUMN_FILLS') {
      await w.post('A', g1, subject, anna, { minutes: 75, ...autumn });
      await w.post('B', g1, subject2, bo, { minutes: 75, ...autumn });
      await w.lay('A', [{ dayOfWeek: 2, startTime: '10:30', minutes: 75, roomId: rooms[0]! }]);
      await w.lay('B', [{ dayOfWeek: 2, startTime: '11:45', minutes: 75, roomId: rooms[1]! }]);
      // The spring's lesson leaves room: it must not be warned.
      await w.post('C', g1, subject4, anna, { minutes: 60, ...spring });
      await w.lay('C', [{ dayOfWeek: 2, startTime: '10:30', minutes: 60, roomId: rooms[0]! }]);
    } else {
      await w.post('A', g1, subject, anna, { minutes: 75, ...autumn });
      await w.post('B', g1, subject2, bo, { minutes: 75, ...spring });
      await w.lay('A', [{ dayOfWeek: 2, startTime: '10:30', minutes: 75, roomId: rooms[0]! }]);
      await w.lay('B', [{ dayOfWeek: 2, startTime: '11:45', minutes: 75, roomId: rooms[1]! }]);
    }
  };
  cases.push(
    { name: 'terminer: höstens lektioner fyller fönstret i flera perioder: varnar höstens rader en gång vardera, inte vårens, och motorn vägrar', lunch: true, build: (w) => terms(w, 'AUTUMN_FILLS'), warns: [['A', 'CLASS_HAS_NO_LUNCH', true], ['B', 'CLASS_HAS_NO_LUNCH', true]], generera: 'REFUSES', because: /LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK/ },
    { name: 'terminer: höstens och vårens lektioner fyller fönstret tillsammans men möts aldrig: ingen varning, och motorn lägger veckan', lunch: true, build: (w) => terms(w, 'NEVER_MEET'), warns: [], generera: 'SOLVES' },
  );

  // ------------------------------------------------------------------ en sal av rätt slag
  const slojd = async (w: World, shape: { rooms: number; second: 'LOCK' | 'PIN' | 'NONE'; secondStart: string; firstIsPin?: boolean }) => {
    const slojdType = await w.roomType('Slöjdsal');
    const classType = await w.roomType('Klassrum');
    const slojdRooms: string[] = [];
    for (let n = 0; n < shape.rooms; n += 1) slojdRooms.push(await w.room(`Slöjd ${n + 1}`, slojdType));
    await w.room('K1', classType);
    const sloyd = await w.subject('Slöjd', slojdType);
    const [anna, bo] = [await w.teacher('Anna'), await w.teacher('Bo')];
    const [g1, g2] = [await w.group('7A'), await w.group('7B')];
    await w.post('P1', g1, sloyd, anna);
    await w.post('P2', g2, sloyd, bo);
    // The first lesson holds a room of the kind (a lock) or has none (a pin); the second is a pin whose kind has one room.
    await w.lay('P1', [{ dayOfWeek: 1, startTime: '09:00', minutes: 60, roomId: shape.firstIsPin ? null : slojdRooms[0]! }]);
    await w.lay('P2', [{ dayOfWeek: 1, startTime: shape.secondStart, minutes: 60, roomId: null }]);
  };
  cases.push(
    { name: 'sal: ett lås håller slöjdsalen och en fäst lektion vill ha den samma timme: varnar att Generera vägrar, och motorn vägrar', build: (w) => slojd(w, { rooms: 1, second: 'PIN', secondStart: '09:00' }), warns: [['P2', 'NO_ROOM_FREE', true]], generera: 'REFUSES', because: /PLACED_LESSON_IN_THE_WAY_ANY_ROOM/ },
    { name: 'sal: en andra slöjdsal varnar inte, och motorn ger den fästa lektionen den', build: (w) => slojd(w, { rooms: 2, second: 'PIN', secondStart: '09:00' }), warns: [], generera: 'SOLVES' },
    { name: 'sal: en annan timme varnar inte', build: (w) => slojd(w, { rooms: 1, second: 'PIN', secondStart: '10:00' }), warns: [], generera: 'SOLVES' },
    { name: 'sal: två fästa lektioner samma timme och en sal: båda varnas, och motorn vägrar', build: (w) => slojd(w, { rooms: 1, second: 'PIN', secondStart: '09:00', firstIsPin: true }), warns: [['P1', 'NO_ROOM_FREE', true], ['P2', 'NO_ROOM_FREE', true]], generera: 'REFUSES', because: /PLACED_LESSON_IN_THE_WAY_ANY_ROOM/ },
  );

  // ------------------------------------------------------------------ en sal som tar flera lektioner (Placeringsregler, regel 3)
  /** Pupils in a class, so that a shareable room has headcounts to share its capacity by. */
  const pupils = async (w: World, group: string, count: number) => {
    for (let n = 0; n < count; n += 1) {
      await w.query(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
         VALUES ($1, $2, $3, 'Elev', 'STUDENT', $4, true, $5, now())`,
        [w.school, `${SLUG}-${randomUUID()}@example.invalid`, `e${n}`, randomUUID(), group],
      );
    }
  };
  const sharedSlojd = async (w: World, rule: 'OFF' | 'SOFT' | 'HARD') => {
    await w.query(
      `INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "placementSharedMode", "updatedAt")
       VALUES ($1, false, '10:30', '13:00', 30, $2::"PlacementRuleMode", now())`,
      [w.school, rule],
    );
    const slojdType = await w.roomType('Slöjdsal');
    const classType = await w.roomType('Klassrum');
    const slojdRoom = await w.room('Slöjd 1', slojdType);
    await w.room('K1', classType);
    await w.query(`UPDATE "Rooms" SET "canBeShared" = true WHERE id = $1`, [slojdRoom]);
    const slojd = await w.subject('Slöjd', slojdType);
    const other = await w.subject('Matematik', classType);
    const [anna, bo, cy] = [await w.teacher('Anna'), await w.teacher('Bo'), await w.teacher('Cy')];
    const [g1, g2, g3] = [await w.group('7A'), await w.group('7B'), await w.group('7C')];
    for (const group of [g1, g2]) await pupils(w, group, 8);
    await pupils(w, g3, 4);
    await w.post('F', g3, other, cy);
    await w.post('P1', g1, slojd, anna);
    await w.post('P2', g2, slojd, bo);
    await w.lay('P1', [{ dayOfWeek: 1, startTime: '09:00', minutes: 60, roomId: slojdRoom }]);
    await w.lay('P2', [{ dayOfWeek: 1, startTime: '09:00', minutes: 60, roomId: null }]);
  };
  cases.push(
    { name: 'sal: slöjdsalen är delbar och regel 3 är på (SOFT): ett lås och en fäst lektion samma timme får plats i den, ingen varning, och motorn lägger veckan', build: (w) => sharedSlojd(w, 'SOFT'), warns: [], generera: 'SOLVES' },
    { name: 'sal: samma med regel 3 HARD (åtta och åtta elever i en sal för trettio)', build: (w) => sharedSlojd(w, 'HARD'), warns: [], generera: 'SOLVES' },
    { name: 'sal: samma med regel 3 avstängd: salen är en för en, varnar att Generera vägrar, och motorn vägrar', build: (w) => sharedSlojd(w, 'OFF'), warns: [['P2', 'NO_ROOM_FREE', true]], generera: 'REFUSES', because: /PLACED_LESSON_IN_THE_WAY_ANY_ROOM/ },
  );

  // ------------------------------------------------------------------ ett blocks lektion med medlemmens sal är en fäst lektion, aldrig ett lås
  const blockOverCap = async (w: World, cap: number) => {
    const { BlockPlacementsService } = await import('../../src/requirement-placements/block-placements.service');
    const c = await classroomsOf(w);
    const [anna, bo, cy] = [await w.teacher('Anna'), await w.teacher('Bo'), await w.teacher('Cy')];
    const [g1, g2, g3] = [await w.group('7A'), await w.group('7B'), await w.group('7C')];
    for (const group of [g1, g2, g3]) await pupils(w, group, 6);
    await free(w, c, g3, cy, 45);
    await w.cap(anna, cap);
    const blockId = (await w.one<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'Språkval', now()) RETURNING id`, [w.school, w.year])).id;
    const member = async (key: string, group: string, subject: string, teacher: string) => {
      const id = (
        await w.one<{ id: string }>(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "blockId", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 2, 60, $6, now()) RETURNING id`,
          [w.school, w.year, subject, group, teacher, blockId],
        )
      ).id;
      w.posts.set(key, id);
      return id;
    };
    const first = await member('M1', g1, c.subject, anna);
    const second = await member('M2', g2, c.subject2, bo);
    // Two lessons of the block on Monday, each member in a room of its own: Anna teaches two hours that day.
    const rooms = [{ requirementId: first, roomId: c.rooms[0]! }, { requirementId: second, roomId: c.rooms[1]! }];
    await w.resolve(BlockPlacementsService).replace(
      blockId,
      { placements: [{ dayOfWeek: 1, startTime: '08:00', minutes: 60, rooms }, { dayOfWeek: 1, startTime: '09:00', minutes: 60, rooms }] } as never,
      w.admin,
    );
  };
  cases.push(
    {
      name: 'block: två av blockets lektioner med salar en måndag mot lärarens tak på 60: varnar att Generera vägrar (blockets lektion är en fäst lektion, aldrig ett lås), och motorn vägrar av taket',
      build: (w) => blockOverCap(w, 60),
      warns: [['M1', 'TEACHER_DAY_TOO_LONG', true], ['M1', 'TEACHER_DAY_TOO_LONG', true]],
      generera: 'REFUSES',
      because: /TEACHER_DAILY_CAP_CANNOT_BE_KEPT/,
    },
    { name: 'block: samma två lektioner mot taket 120 varnar inte, och motorn lägger veckan', build: (w) => blockOverCap(w, 120), warns: [], generera: 'SOLVES' },
  );

  // ------------------------------------------------------------------ udda och jämna veckor, och lektioner som Generera bevarar
  const oddEven = async (w: World, cap: number) => {
    const c = await classroomsOf(w);
    const { rooms, subject, subject2 } = c;
    const anna = await w.teacher('Anna');
    const [g1, g2] = [await w.group('7A'), await w.group('7B')];
    await free(w, c, await w.group('7C'), anna);
    await w.cap(anna, cap);
    await w.post('A', g1, subject, anna, { minutes: 180, recurrence: 'ODD_WEEKS' });
    await w.post('B', g2, subject2, anna, { minutes: 180, recurrence: 'EVEN_WEEKS' });
    await w.lay('A', [{ dayOfWeek: 1, startTime: '08:00', minutes: 180, roomId: rooms[0]!, recurrence: 'ODD_WEEKS' }]);
    await w.lay('B', [{ dayOfWeek: 1, startTime: '08:00', minutes: 180, roomId: rooms[1]!, recurrence: 'EVEN_WEEKS' }]);
  };
  const keptHour = async (w: World, pin: boolean) => {
    const c = await classroomsOf(w);
    const { rooms, subject, subject2 } = c;
    const anna = await w.teacher('Anna');
    const [g1, g2] = [await w.group('7A'), await w.group('7B')];
    await free(w, c, await w.group('7C'), anna);
    await w.cap(anna, 90);
    // An hour Anna keeps in the grundschema (locked, made by hand), and the row beside it.
    await w.kept({ group: g1, subject, teacher: anna, room: rooms[0]!, dayOfWeek: 1, start: '08:00', end: '09:00' });
    await w.post('B', g2, subject2, anna);
    await w.lay('B', [{ dayOfWeek: 1, startTime: '09:00', minutes: 60, roomId: pin ? null : rooms[1]! }]);
  };
  cases.push(
    { name: 'veckor: tre timmar udda och tre jämna samma måndag är tre timmar i varje vecka: taket 200 varnar inte, och motorn lägger veckan', build: (w) => oddEven(w, 200), warns: [], generera: 'SOLVES' },
    { name: 'veckor: samma timmar mot taket 150 varnar (tre timmar är över), och vägras inte: låsen tas som de är', build: (w) => oddEven(w, 150), warns: [['A', 'TEACHER_DAY_TOO_LONG', false], ['B', 'TEACHER_DAY_TOO_LONG', false]], generera: 'SOLVES' },
    { name: 'bevarat: en timme Generera bevarar och en förläggning med sal över taket: varnar bara raden, och vägras inte', build: (w) => keptHour(w, false), warns: [['B', 'TEACHER_DAY_TOO_LONG', false]], generera: 'SOLVES' },
    { name: 'bevarat: samma med en fäst lektion: varnar att Generera vägrar, och motorn vägrar av taket', build: (w) => keptHour(w, true), warns: [['B', 'TEACHER_DAY_TOO_LONG', true]], generera: 'REFUSES', because: /TEACHER_DAILY_CAP_CANNOT_BE_KEPT/ },
  );

  // ------------------------------------------------------------------ run them
  for (const one of cases) {
    await check(one.name, async () => {
      const w = await build(one.name.slice(0, 40), one.lunch ?? false);
      await one.build(w);
      const board = await placements.boardOfYear(w.year, w.admin);
      const keyOf = (postId: string): string => [...w.posts].find(([, id]) => id === postId)![0];
      const got = board.warnings.map((warning) => [keyOf(warning.requirementId), warning.code, warning.refuses] as [string, string, boolean]).sort();
      const expected = [...one.warns].sort();
      assert.deepEqual(got, expected, `warnings on the board: ${JSON.stringify(board.warnings)}`);
      // The warnings about a class and a weekday with no row: the class's own hours alone leave it nowhere to eat, and the engine refuses the week whatever is laid (g664 L-5).
      assert.equal(board.classWarnings.length, one.classWarns ?? 0, `class warnings on the board: ${JSON.stringify(board.classWarnings)}`);
      assert.ok(board.classWarnings.every((warning) => warning.code === 'CLASS_HOURS_LEAVE_NO_LUNCH' && warning.refuses === (one.generera === 'REFUSES')), `a class warning that refuses is the engine's refusal: ${JSON.stringify(board.classWarnings)}`);
      // A row laid before the class was closed carries the judge's word on the board, so a week the engine refuses for those rows (PLACEMENT_CANNOT_STAND) is not a silent one (g664 L-5).
      if (one.hoursAfterLay) assert.ok(board.placements.every((row) => row.verdict.ok === false && row.verdict.reason === 'AVAILABILITY'), `the rows on closed hours say so: ${JSON.stringify(board.placements.map((row) => row.verdict))}`);
      // The answer to the post's own read says the same words as the board, at its own rows.
      for (const [key, id] of w.posts) {
        const read = await placements.listOfPost(id, w.admin);
        // A block's lesson is the block's row on the board, not a row of the post's own read.
        const onBoard = board.warnings.filter((warning) => warning.requirementId === id && warning.blockId === undefined).map((warning) => [warning.code, warning.refuses, JSON.stringify(warning.params ?? null)]).sort();
        const ofPost = read.warnings.map((warning) => [warning.code, warning.refuses, JSON.stringify(warning.params ?? null)]).sort();
        assert.deepEqual(ofPost, onBoard, `the read of ${key} and the board say different things`);
        for (const warning of read.warnings) assert.ok(read.placements.some((row) => row.id === warning.rowId), `a warning of ${key} names a row the answer does not have`);
      }
      // Every warning is the same on the save's answer as on the board, for the last post laid.
      // (Not for a case whose hours were written after the rows were laid: the saves said what the week said then.)
      for (const [key, laid] of w.answered) {
        if (one.hoursAfterLay) continue;
        const here = board.warnings.filter((warning) => warning.requirementId === w.posts.get(key)!).map((warning) => warning.code);
        assert.ok(laid.length <= here.length, `the save of ${key} said ${laid.length} warnings and the board ${here.length}`);
      }
      // A reader without HR-läs gets the days and the stretch without their figures, and the others the same.
      const forReader = await placements.boardOfYear(w.year, w.reader);
      for (const warning of forReader.warnings) {
        if (warning.code.endsWith('_HIDDEN')) assert.equal(warning.params, undefined, 'a hidden warning carries no figure');
        assert.ok(!['TEACHER_WEEK_TOO_MANY_DAYS', 'TEACHER_STRETCH_TOO_LONG'].includes(warning.code), `a reader without HR-läs read ${warning.code}`);
      }
      assert.equal(forReader.warnings.length, board.warnings.length, 'the reader without HR-läs is told as many things');
      // The week is what Generera is then asked about.
      if (!withEngine()) return;
      // A school the engine refuses by name before any search (a setting that leaves a class nowhere to eat) is a 400 with the engine's code: a refusal as well.
      let answer: { status: string; conflicts?: { conflicts?: unknown[]; summaryCode?: string } | null };
      let byName = '';
      try {
        answer = await proxy.triggerScheduling(w.year, w.admin);
      } catch (error) {
        const response = error instanceof HttpException && error.getStatus() === 400 ? (error.getResponse() as { code?: string }) : null;
        if (response?.code === undefined) throw error;
        answer = { status: 'REFUSED_BY_NAME' };
        byName = response.code;
      }
      const lines = ((answer.conflicts?.conflicts ?? []) as Parameters<typeof storedOf>[0][]).map((detail) => conflictView(storedOf(detail)));
      const said = `${answer.status} ${answer.conflicts?.summaryCode ?? ''} ${lines.map((line) => line.code).join(',')}${byName}`;
      if (one.generera === 'SOLVES') assert.ok(['OPTIMAL', 'FEASIBLE'].includes(answer.status), `Generera should solve this week: ${said}`);
      else {
        assert.ok(!['OPTIMAL', 'FEASIBLE'].includes(answer.status), `Generera should refuse this week and solved it: ${answer.status}`);
        if (one.because) assert.ok(one.because.test(said), `Generera refused, but not for this cause: ${said}`);
      }
      console.log(`     (Generera: ${said.trim()})`);
    });
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (error: unknown) => {
    console.error(`FAIL ${summarise(error)}`);
    process.exit(1);
  },
);
