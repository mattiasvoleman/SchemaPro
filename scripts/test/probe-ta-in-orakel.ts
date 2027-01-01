/**
 * Ta in med och utan skrivsatsen (E7a, Väg A): samma Ta in i hundratals slumpade skolor, två gånger, och det som skrivs och det som vägras jämförs. Väg A läser det som är lika för alla lektioner en gång
 * (src/calendar/write-batch.ts) och får aldrig ändra domarens svar; det här är beviset, inte kommentaren i filen.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 TS_NODE_TRANSPILE_ONLY=1 TZ=UTC PROBE_SCHOOLS=500 PROBE_FIRST=1 PROBE_SHARD=a \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-ta-in-orakel.ts
 *
 * Varje skola är högstadiet i scripts/fixtures/hogstadium-week.ts (en till tre klasser) med ett slumpat urval av det som gör att domaren svarar olika: lektioner som tagits bort eller parkerats (parkerade
 * som står för två klasser), en lärare eller en sal som är stängd, ett lunchfönster, en lärare med tak på posten (läslogg), och "får flytta". Förslaget görs av den riktiga fyllningen. Sedan läggs det in:
 *
 *   as-proposed        förslaget som det är,
 *   reversed           i omvänd ordning (den lektion som lades sist läggs först),
 *   every-other        varannan lektion,
 *   own-clash          en lektion flyttas till en tidigare lektions plats i samma Ta in (samma klass eller lärare): det som Ta ins egna skrivningar gör omöjligt för nästa,
 *   own-room-clash     samma sal och tid som en tidigare lektion i samma Ta in,
 *   colleague-before   en kollega stänger en lärare efter att förslaget gjorts och innan Ta in: nej från domaren mitt i Ta in.
 *
 * Varje Ta in körs i två transaktioner som båda rullas tillbaka (ett undantag kastas efter att allt skrivits, så att skolan är som den var för nästa körning): med skrivsatsen och utan (beginBatch
 * ersatt av en som inte registrerar något, vilket är handredigeringens väg). Det som jämförs, med id:n som skapats i körningen omdöpta efter ordning:
 *
 *   - varje rad i läsårets lektioner efter Ta in (utom id, tidsstämplar),
 *   - skolans rader i varje annan tabell vid slutet av Ta in (antal per tabell: versioner, ändringslogg, läslogg, meddelanden),
 *   - varje anrop till createIn och updateIn: varningarna de gav och nejet de kastade,
 *   - vad familjerna skulle sägas (told) och hur många,
 *   - nejet som Ta in som helhet kastade (status, kod, parametrar).
 *
 * Och en kollega som ändrar något MEDAN Ta in pågår (colleague-during, vid lektion k): den stänger en sal eller en lärare, eller sätter på lunchregeln, och lägger inte lektioner (en handredigering
 * väntar på årets lås). Den väg med skrivsatsen svarar som ett Ta in som kom före kollegans ändring (P0), som dagens väg med ändringen vid samma lektion (PC) eller som dagens väg med ändringen vid en annan lektion (skrivsatsen läser en resurs första gången en lektion behöver den, så en ändring når dess lektioner från den lektion som läser efter den); svarar den som inget av dem redovisas det som fel.
 *
 * Skriver en rad per skola och en sammanfattning sist med satser per lektion på båda vägarna. Utgångskoden är 1 om något skiljer.
 */
import { strict as assert } from 'node:assert';
import 'reflect-metadata';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { BoardFillService, type FillProposal } from '../../src/board-fill/board-fill.service';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';
import { rostersOfYear } from '../../src/year-rollover/projected-rosters';
import { seedHogstadium } from '../fixtures/hogstadium-week';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const writeBatch = require('../../src/calendar/write-batch') as typeof import('../../src/calendar/write-batch');

const SHARD = process.env['PROBE_SHARD'] ?? 'a';
const SLUG = `probe-ta-in-orakel-${SHARD}`;
const SCHOOLS = Number(process.env['PROBE_SCHOOLS'] ?? 20);
const FIRST = Number(process.env['PROBE_FIRST'] ?? 1);
const OUT = process.env['PROBE_OUT'] ?? `/private/tmp/claude-501/e7a-engine/orakel-${SHARD}`;
const COLLEAGUE = process.env['PROBE_COLLEAGUE'] !== '0';
/** The share of the schools in which a colleague changes something while Ta in is under way (each costs the plain road run again at the lessons the batch's answer is not found at). */
const COLLEAGUE_SHARE = Number(process.env['PROBE_COLLEAGUE_SHARE'] ?? 0.1);
const KEEP_SCHOOL = process.env['PROBE_KEEP'] === '1';

/** mulberry32: the same seed gives the same world. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const uptime = (): string => execSync('uptime').toString().trim().replace(/^.*load averages?: /, 'load ');
const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

class Rolled extends Error {
  constructor(readonly captured: Record<string, unknown>) {
    super('the oracle rolls the Ta in back');
  }
}

interface Current {
  year: string;
  school: string;
  knownCalendar: Set<string>;
  log: unknown[];
  calls: number;
  statements: number;
  captured: Record<string, unknown> | null;
  inject: { at: number; run: () => Promise<void> } | null;
}

interface Outcome {
  kind: 'ok' | 'refused' | 'unstable';
  record: Record<string, unknown>;
  statements: number;
  written: number;
  ms: number;
}

function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) return { status: error.getStatus(), body: error.getResponse() };
  const plain = error as { name?: string; message?: string };
  return { name: plain?.name ?? typeof error, message: String(plain?.message ?? error).slice(0, 400) };
}

/** Every uuid renamed by its first appearance: the lessons a run creates have ids of their own, and the same Ta in made twice names them in the same order. */
function renamed(value: unknown): unknown {
  const names = new Map<string, string>();
  const text = JSON.stringify(value, (key, inner) => (/At$/.test(key) ? undefined : inner)).replace(UUID, (id) => {
    if (!names.has(id)) names.set(id, `#${names.size + 1}`);
    return names.get(id)!;
  });
  return JSON.parse(text);
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  await owner.query(`SET lock_timeout = '2s'`);
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined } as never;
  const family = '00000000-0000-4000-8000-000000000001';
  const notifications = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => [family],
    recipientsPerLesson: async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => [family]),
    notifyUsers: async () => 1,
  } as never;
  const masters = new MasterLessonsService(api, realtime, notifications);
  const tray = new BoardTrayService(api, masters);
  const versions = new ScheduleVersionsService(api, notifications as never);
  const possible = new PossibleTimesService(api, masters);
  const fill = new BoardFillService(api, tray, masters, possible, versions);
  fill.budgetMs = 120_000;
  const calendar = new CalendarService(api);
  const publications = new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
  const reach = new DirectReachService(api);

  // The tables that hold a school's rows, which the API role may read: counted at the end of each Ta in.
  const countTables = (
    await owner.query<{ table_name: string }>(
      `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.column_name = 'schoolId' AND c.data_type = 'uuid' AND c.table_name <> 'MasterLessons' AND has_table_privilege('app_authenticated', format('%I.%I', c.table_schema, c.table_name), 'SELECT') ORDER BY 1`,
    )
  ).rows.map((row) => row.table_name);

  // A comparison of two roads is not about the time they are given: a computer that is loaded 60 makes a statement 50 ms and a Ta in of eight lessons on the road of the hand edit (some 65 statements a
  // lesson) longer than the 15 s it is given at 17 ms. Every transaction here is given a quarter of an hour, and the statements Ta in sends are what is compared, not the time it ends in.
  const withRls = api.withRls.bind(api) as (...args: unknown[]) => Promise<unknown>;
  (api as unknown as Record<string, unknown>)['withRls'] = (user: unknown, work: unknown, options?: Record<string, unknown>) => withRls(user, work, options && 'timeoutMs' in options ? { ...options, timeoutMs: 900_000 } : options);

  const current: Current = { year: '', school: '', knownCalendar: new Set(), log: [], calls: 0, statements: 0, captured: null, inject: null };

  // ---- what is watched: the statements the API role sends, the calls the hand edit's write makes, and the end of Ta in (where everything is read and the transaction is rolled back). ----
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const realQuery = prototype.query;
  prototype.query = function (this: { user?: string }, ...args: unknown[]) {
    if (this.user === 'app_authenticated') current.statements += 1;
    return realQuery.apply(this, args);
  };
  const wrap = <T extends object>(target: T, name: string, op: string): void => {
    const original = (target as Record<string, unknown>)[name] as (...args: unknown[]) => Promise<{ warnings?: unknown; noRoom?: unknown }>;
    (target as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      try {
        const result = await original.apply(target, args);
        current.log.push({ op, warnings: result?.warnings ?? null, noRoom: result?.noRoom ?? null });
        return result;
      } catch (error) {
        current.log.push({ op, refused: describeError(error) });
        throw error;
      }
    };
  };
  wrap(masters, 'createIn', 'create');
  wrap(masters, 'updateIn', 'update');
  const writeBrick = tray.writeBrick.bind(tray) as (...args: unknown[]) => Promise<unknown>;
  (tray as unknown as Record<string, unknown>)['writeBrick'] = async (...args: unknown[]) => {
    current.calls += 1;
    if (current.inject && current.calls === current.inject.at) await current.inject.run();
    return writeBrick(...args);
  };
  const tellOnce = masters.tellOnce.bind(masters) as (tx: never, schoolId: string, told: unknown[]) => Promise<unknown>;
  (masters as unknown as Record<string, unknown>)['tellOnce'] = async (tx: { $queryRawUnsafe: (sql: string, ...values: unknown[]) => Promise<Array<Record<string, unknown>>> }, schoolId: string, told: unknown[]) => {
    const people = await tellOnce(tx as never, schoolId, told);
    const lessons = await tx.$queryRawUnsafe(`SELECT to_jsonb(m) AS j FROM "MasterLessons" m WHERE m."academicYearId" = $1::uuid`, current.year);
    // What the transaction wrote in every other table, as the school's rows in each at the end of it (pg_stat_xact_* would say it with the counters of the transactions that ran before it on the connection).
    // One statement for all of them (query_to_xml runs each count as the API role, under row-level security): a statement a table would be a hundred round trips for a run.
    const counted = await tx.$queryRawUnsafe(
      `SELECT t.name AS name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I WHERE "schoolId" = %L::uuid', t.name, $1::text), false, true, '')))[1]::text::int AS n FROM unnest($2::text[]) AS t(name)`,
      current.school,
      countTables,
    );
    const touched: Record<string, number> = Object.fromEntries(counted.map((row) => [String(row['name']), Number(row['n'])]));
    // The published rows of the school (Direkt): the lessons put back or moved move them.
    const calendarRows = await tx.$queryRawUnsafe(`SELECT to_jsonb(c) AS j FROM "CalendarLessons" c WHERE c."schoolId" = $1::uuid`, current.school);
    current.captured = { lessons: lessons.map((row) => row['j']), calendar: calendarRows.map((row) => row['j']), touched, told, people };
    throw new Rolled(current.captured);
  };

  const realBegin = writeBatch.beginBatch;
  const plainBegin = ((_tx: object, options: { exclusive: boolean }) => {
    const unregistered = new writeBatch.WriteBatch();
    unregistered.exclusive = options.exclusive;
    return unregistered;
  }) as typeof writeBatch.beginBatch;

  /** One Ta in, on the road named, rolled back; what it wrote or what refused it. */
  const lay = async (variant: 'plain' | 'batch', dto: Parameters<BoardFillService['apply']>[0], admin: AuthenticatedUser, known: Set<string>, inject: Current['inject'] = null): Promise<Outcome> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      (writeBatch as { beginBatch: typeof writeBatch.beginBatch }).beginBatch = variant === 'batch' ? realBegin : plainBegin;
      current.log = [];
      current.calls = 0;
      current.statements = 0;
      current.captured = null;
      current.inject = inject;
      const started = Date.now();
      let thrown: unknown = null;
      try {
        await fill.apply(dto, admin);
        throw new Error('Ta in returned: the oracle expected to roll it back');
      } catch (error) {
        thrown = error;
      }
      const ms = Date.now() - started;
      current.inject = null;
      const statements = current.statements;
      const log = current.log;
      if (thrown instanceof Rolled) {
        const capturedLessons = thrown.captured['lessons'] as Array<Record<string, unknown>>;
        const capturedCalendar = thrown.captured['calendar'] as Array<Record<string, unknown>>;
        // The ids the run made (lessons and published rows that were not there before): they differ between two runs, and are named by their order of appearance afterwards. Every other id is the school's.
        const fresh = new Set([...capturedLessons.map((row) => String(row['id'])).filter((id) => !known.has(id)), ...capturedCalendar.map((row) => String(row['id'])).filter((id) => !current.knownCalendar.has(id))]);
        const sortKey = (row: unknown): string => JSON.stringify(row, (k, v) => (/At$/.test(k) ? undefined : v)).replace(UUID, (id) => (fresh.has(id) ? 'NEW' : id));
        const lessons = capturedLessons.map((row) => {
          const { id, ...rest } = row;
          return { ...(known.has(String(id)) ? { id } : {}), ...rest };
        });
        lessons.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
        const calendarRows = capturedCalendar.map((row) => {
          const { id, ...rest } = row;
          return { ...(current.knownCalendar.has(String(id)) ? { id } : {}), ...rest };
        });
        calendarRows.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
        const written = log.filter((entry) => (entry as { refused?: unknown }).refused === undefined).length;
        return { kind: 'ok', record: renamed({ log, lessons, calendar: calendarRows, touched: thrown.captured['touched'], told: thrown.captured['told'], people: thrown.captured['people'] }) as Record<string, unknown>, statements, written, ms };
      }
      const description = describeError(thrown);
      // A time that ran out or a wait for the year's lock is the host's, not the road's: asked again.
      const status = Number((description as { status?: number }).status ?? 0);
      if ([408, 409, 503, 504].includes(status) && ['SCHEDULE_BUSY', 'REQUEST_TIMEOUT', 'DATABASE_BUSY', 'BOARD_FILL_TIMED_OUT'].includes(String(((description as { body?: { code?: string } }).body ?? {}).code))) {
        if (attempt < 2) continue;
        return { kind: 'unstable', record: renamed({ error: description }) as Record<string, unknown>, statements, written: 0, ms };
      }
      return { kind: 'refused', record: renamed({ log, error: description }) as Record<string, unknown>, statements, written: log.filter((entry) => (entry as { refused?: unknown }).refused === undefined).length, ms };
    }
    throw new Error('unreachable');
  };

  const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
  const rows: Array<Record<string, unknown>> = [];
  const hostFailed: number[] = [];
  const totals = { fixtureFailures: 0, hostFailures: 0, schools: 0, runs: 0, equal: 0, different: 0, unstable: 0, ok: 0, refused: 0, noProposal: 0, plainStatements: 0, batchStatements: 0, plainLessons: 0, batchLessons: 0, plainMs: 0, batchMs: 0 };
  const refusals: Record<string, number> = {};
  const colleague: Record<string, { p0: number; pc: number; shifted: number; both: number; neither: number; blocked: number }> = {};
  const problems: string[] = [];
  const variantsRun: Record<string, { ok: number; refused: number }> = {};

  try {
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]);
    for (let n = FIRST; n < FIRST + SCHOOLS; n += 1) {
      const seed = 4_100_000 + n;
      const next = random(seed);
      const chance = (p: number): boolean => next() < p;
      const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
      const row: Record<string, unknown> = { school: n, seed };
      const schoolStarted = Date.now();
      const slug = `${SLUG}-${n}`;
      try {
        const letters = pick(['A', 'AB', 'AB', 'ABC']);
        const seeded = await seedHogstadium(owner, { slug, letters, pupils: 6 + Math.floor(next() * 5), seed });
        row['seedMs'] = Date.now() - schoolStarted;
        row['letters'] = letters;
        current.year = seeded.year;
        current.school = seeded.school;
        const admin: AuthenticatedUser = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false };
        const classIds = seeded.classes.map((entry) => entry.id);
        const applied: string[] = [];

        // ---- the world: lessons taken out or parked (the bricks), and what makes the judge answer otherwise. ----
        // A school that publishes in Direkt (a year of three weeks and a half in 2096, published): the lessons that are put back move their published rows with them, and the school has answered the
        // question about reaching families or has not (a Ta in that reaches rows before the answer is refused, DIRECT_REACH_UNANSWERED, and writes nothing).
        const direkt = chance(0.2);
        if (direkt) {
          await owner.query(`UPDATE "AcademicYears" SET "startDate" = '2096-08-13', "endDate" = '2096-09-06' WHERE id = $1`, [seeded.year]);
          await publications.legacyPublish({ academicYearId: seeded.year, fromDate: '2096-08-13' }, admin);
          const answered = chance(0.6);
          if (answered) await reach.acknowledge(admin);
          applied.push(answered ? 'DIREKT' : 'DIREKT_UNANSWERED');
        }
        current.knownCalendar = new Set((await q<{ id: string }>(`SELECT id FROM "CalendarLessons" WHERE "schoolId" = $1`, [seeded.school])).map((r) => r.id));
        const taken = 2 + Math.floor(next() * 7);
        const own = await q<{ id: string; teacherId: string | null; roomId: string | null; studentGroupId: string; dayOfWeek: number; startTime: string; endTime: string }>(
          `SELECT id, "teacherId", "roomId", "studentGroupId", "dayOfWeek", "startTime"::text AS "startTime", "endTime"::text AS "endTime" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = ANY($2::uuid[]) AND NOT "isLocked" ORDER BY md5(id::text || $3::text) LIMIT $4`,
          [seeded.year, classIds, String(seed), taken],
        );
        const parkIds: string[] = [];
        const deleteIds: string[] = [];
        for (const lesson of own) (chance(direkt ? 0.7 : 0.25) ? parkIds : deleteIds).push(lesson.id);
        if (parkIds.length > 0 && seeded.classes.length > 1 && chance(0.4)) {
          // parked lessons that stand for two classes: judged with the other class.
          for (const id of parkIds) await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [seeded.school, id, seeded.classes[1]!.id]).catch(() => undefined);
          applied.push('PARKED_FOR_TWO');
        }
        if (parkIds.length > 0) {
          await owner.query(`UPDATE "MasterLessons" SET "isParked" = true WHERE id = ANY($1::uuid[])`, [parkIds]);
          applied.push(`PARKED:${parkIds.length}`);
        }
        if (deleteIds.length > 0) await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [deleteIds]);
        applied.push(`TAKEN:${own.length}`);
        const teachers = [...new Set(own.flatMap((lesson) => (lesson.teacherId ? [lesson.teacherId] : [])))];
        const rooms = [...new Set(own.flatMap((lesson) => (lesson.roomId ? [lesson.roomId] : [])))];
        const shut = async (kind: 'TEACHER' | 'ROOM', id: string, days: number[], from: string, to: string): Promise<string[]> => {
          const ids: string[] = [];
          for (const day of days) {
            const [made] = await q<{ id: string }>(
              `INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","${kind === 'TEACHER' ? 'userId' : 'roomId'}","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,$2,$3,$4,$5,$6,'UNAVAILABLE',now()) RETURNING id`,
              [seeded.school, kind, id, day, from, to],
            );
            ids.push(made!.id);
          }
          return ids;
        };
        if (direkt) {
          // The teachers' hours are closed where the parked lessons stood, so that the proposal puts every one on another place and its published rows move with it (probe-lagg-det-som-gar.ts (fp-w)).
          for (const lesson of own.filter((entry) => parkIds.includes(entry.id) && entry.teacherId)) await shut('TEACHER', lesson.teacherId!, [lesson.dayOfWeek], lesson.startTime, lesson.endTime);
        }
        if (chance(0.4) && teachers.length > 0) {
          const teacher = pick(teachers);
          const days = chance(0.3) ? [1, 2, 3, 4, 5] : [1 + Math.floor(next() * 5), 1 + Math.floor(next() * 5)];
          await shut('TEACHER', teacher, [...new Set(days)], chance(0.5) ? '07:00' : '10:00', chance(0.5) ? '18:00' : '13:00');
          applied.push('TEACHER_CLOSED');
        }
        if (chance(0.35) && rooms.length > 0) {
          await shut('ROOM', pick(rooms), [...new Set([1 + Math.floor(next() * 5), 1 + Math.floor(next() * 5)])], '08:00', chance(0.5) ? '12:00' : '16:00');
          applied.push('ROOM_CLOSED');
        }
        if (chance(0.3)) {
          const [from, to] = pick([['11:00', '13:00'], ['10:30', '13:30'], ['11:00', '12:30']] as const);
          await owner.query(`DELETE FROM "LunchSettings" WHERE "schoolId" = $1`, [seeded.school]);
          await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, $2, $3, 30, now())`, [seeded.school, from, to]);
          applied.push(`LUNCH:${from}-${to}`);
        }
        if (chance(0.3) && teachers.length > 0) {
          await owner.query(`UPDATE "TeacherEmployments" SET "maxTeachingDaysPerWeek" = $3 WHERE "academicYearId" = $1 AND "userId" = ANY($2::uuid[])`, [seeded.year, teachers, 3 + Math.floor(next() * 2)]);
          applied.push('POST_LIMIT');
        }
        // "Får flytta" (probe-lagg-det-som-gar.ts (fp-s)): a brick whose only free hour is held by one lesson of its class: the proposal moves that lesson and lays the brick in the hour it stood
        // in, so that the Ta in moves a lesson and then lays another where it stood (the store has to have the move before the brick is judged).
        let blocked = false;
        if (chance(0.35)) {
          type Standing = { id: string; day: number; start: string; end: string; teacherId: string | null; subjectId: string };
          const minutesOf = (text: string): number => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
          const first = seeded.classes[0]!.id;
          const standing = await q<Standing>(
            `SELECT id, "dayOfWeek" AS day, "startTime"::text AS start, "endTime"::text AS "end", "teacherId", "subjectId" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND NOT "isParked" AND NOT "fromPlacement" AND NOT "isLocked" AND "exemptFrom" = '{}' ORDER BY "dayOfWeek", "startTime"`,
            [seeded.year, first],
          );
          const inBlock = new Set((await q<{ subjectId: string }>(`SELECT "subjectId" FROM "TeachingRequirements" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "blockId" IS NOT NULL`, [seeded.year, first])).map((r) => r.subjectId));
          let pair: { brick: Standing; blocker: Standing } | null = null;
          for (const brick of standing) {
            if (brick.teacherId === null || inBlock.has(brick.subjectId)) continue;
            for (const blocker of standing) {
              if (blocker.id === brick.id || inBlock.has(blocker.subjectId) || blocker.teacherId === brick.teacherId) continue;
              if (minutesOf(blocker.end) - minutesOf(blocker.start) !== minutesOf(brick.end) - minutesOf(brick.start)) continue;
              const [busy] = await q<{ n: string }>(
                `SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" = $2 AND "dayOfWeek" = $3 AND "startTime" < $5::time AND "endTime" > $4::time AND id <> $6`,
                [seeded.year, brick.teacherId, blocker.day, blocker.start, blocker.end, brick.id],
              );
              if (Number(busy!.n) === 0) {
                pair = { brick, blocker };
                break;
              }
            }
            if (pair) break;
          }
          if (pair) {
            await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [pair.brick.id]);
            for (const day of [1, 2, 3, 4, 5]) {
              const segments: Array<[string, string]> = day === pair.blocker.day ? [['07:00', pair.blocker.start.slice(0, 5)], [pair.blocker.end.slice(0, 5), '18:00']] : [['07:00', '18:00']];
              for (const [from, to] of segments) if (from < to) await shut('TEACHER', pair.brick.teacherId!, [day], from, to);
            }
            blocked = true;
            applied.push('BLOCKED');
          }
        }
        // A weekday of its own (FRAME_DAY): the frame of the school day ends at twelve on one weekday, and a rule on årskurser closes it after twelve: the weekday's facts say so and another weekday's do not.
        let frameDay: number | null = null;
        if (chance(0.3)) {
          frameDay = 1 + Math.floor(next() * 5);
          await owner.query(`INSERT INTO "FrameTimes" ("schoolId","minGradeLevel","maxGradeLevel","dayOfWeek","startTime","endTime","updatedAt") VALUES ($1,0,12,$2,'08:00','12:00',now()) ON CONFLICT DO NOTHING`, [seeded.school, frameDay]);
          // And a rule on årskurser for the same weekday after twelve (the frames are read for every weekday at once; this rule is one of the facts that are read for ONE weekday).
          await owner.query(
            `INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","minGradeLevel","maxGradeLevel","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'GRADE_LEVEL'::"ConstraintResource",0,12,$2,'12:00','18:00','UNAVAILABLE',now())`,
            [seeded.school, frameDay],
          );
          applied.push(`FRAME_DAY:${frameDay}`);
        }
        const mayMove = blocked || chance(0.05);
        if (mayMove) applied.push('MAY_MOVE');
        row['applied'] = applied;

        // ---- the proposal, by the real fill. ----
        const before = await tray.trayOfYear(seeded.year, undefined, admin);
        const byKey = new Map(before.bricks.map((brick) => [`${brick.postId}|${brick.teacherId ?? '-'}|${brick.minutes}|${brick.nth}`, brick]));
        const proposal: FillProposal = await fill.propose({ academicYearId: seeded.year, scope: 'SCHOOL', ...(mayMove ? { mayMove: { max: 6 } } : {}) }, admin);
        const itemOf = (entry: FillProposal['placed'][number]) => ({
          key: entry.key,
          dayOfWeek: entry.dayOfWeek,
          startTime: clock(entry.startMinutes),
          roomId: entry.roomId,
          moves: proposal.moved
            .filter((move) => move.forBrick === entry.key)
            .map((move) => ({ lessonId: move.lessonId, dayOfWeek: move.to.dayOfWeek, startTime: clock(move.to.startMinutes), ...(move.to.roomId !== null && move.to.roomId !== move.from.roomId ? { roomId: move.to.roomId } : {}) })),
        });
        const items = proposal.placed.map(itemOf);
        row['proposedAtMs'] = Date.now() - schoolStarted;
        row['asked'] = proposal.asked;
        row['placed'] = items.length;
        row['moved'] = proposal.moved.length;
        if (items.length === 0) {
          totals.noProposal += 1;
          rows.push(row);
          appendFileSync(`${OUT}/rows.jsonl`, `${JSON.stringify(row)}\n`);
          continue;
        }
        const known = new Set((await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1`, [seeded.year])).map((r) => r.id));
        const base = { academicYearId: seeded.year, basis: proposal.basis };
        const bricks = items.map((item) => byKey.get(item.key));
        const sameOf = (i: number, j: number, on: 'class' | 'teacher' | 'room'): boolean => {
          const a = bricks[i];
          const b = bricks[j];
          if (!a || !b) return false;
          if (on === 'class') return a.studentGroupId === b.studentGroupId;
          if (on === 'teacher') return a.teacherId !== null && a.teacherId === b.teacherId;
          return items[i]!.roomId !== null && items[i]!.roomId === items[j]!.roomId;
        };
        const clashFor = (on: 'class' | 'teacher' | 'room'): typeof items | null => {
          for (let j = items.length - 1; j >= 1; j -= 1) {
            for (let i = 0; i < j; i += 1) {
              if (!sameOf(i, j, on)) continue;
              if (on === 'room' && (sameOf(i, j, 'class') || sameOf(i, j, 'teacher'))) continue;
              const copy = items.map((item) => ({ ...item, moves: [...item.moves] }));
              copy[j] = { ...copy[j]!, dayOfWeek: items[i]!.dayOfWeek, startTime: items[i]!.startTime, roomId: on === 'room' ? items[i]!.roomId : copy[j]!.roomId, moves: [] };
              return copy;
            }
          }
          return null;
        };
        // The proposal as it is, two others of the rest drawn for this school (a school costs some seconds a variant; over the run each is some hundred schools' own), and the weekday's own frame
        // when the school has one.
        const optional = ['reversed', 'every-other', 'own-clash', 'own-room-clash', 'colleague-before', 'self-overlap-move'];
        const wanted = new Set<string>(['as-proposed']);
        while (wanted.size < 2) wanted.add(pick(optional));
        if (frameDay !== null) wanted.add('frame-after');
        const variants: Array<{ name: string; items: typeof items; before?: () => Promise<() => Promise<void>> }> = [{ name: 'as-proposed', items }];
        if (wanted.has('reversed') && items.every((item) => item.moves.length === 0) && items.length > 1) variants.push({ name: 'reversed', items: [...items].reverse() });
        if (wanted.has('every-other') && items.every((item) => item.moves.length === 0) && items.length > 2) variants.push({ name: 'every-other', items: items.filter((_, index) => index % 2 === 0) });
        const clashClass = wanted.has('own-clash') ? (clashFor('class') ?? clashFor('teacher')) : null;
        if (clashClass) variants.push({ name: 'own-clash', items: clashClass });
        const clashRoom = wanted.has('own-room-clash') ? clashFor('room') : null;
        if (clashRoom) variants.push({ name: 'own-room-clash', items: clashRoom });
        // The last brick after the frame of the weekday that ends at twelve: refused by the weekday's own facts, and not by another weekday's.
        if (frameDay !== null && wanted.has('frame-after')) {
          // An hour after twelve that the class, the teacher and the room have free (the clash rule says so, with the lessons that stand), so that the frame is the only thing that refuses it.
          const last = items.length - 1;
          const brick = bricks[last];
          const placed = proposal.placed[last]!;
          const length = placed.endMinutes - placed.startMinutes;
          for (let start = 12 * 60; brick && start + length <= 16 * 60; start += 15) {
            const clashes = await api.withRls(admin, async (tx) =>
              masters.findConflicts(tx, await rostersOfYear(tx, admin, seeded.year), { id: brick.lessonId ?? '00000000-0000-4000-8000-00000000f4a3', academicYearId: seeded.year, studentGroupId: brick.studentGroupId, subjectId: brick.subjectId }, { dayOfWeek: frameDay!, startMinutes: start, endMinutes: start + length, teacherId: brick.teacherId, roomId: items[last]!.roomId }),
            );
            if (clashes.length > 0) continue;
            const copy = items.map((item) => ({ ...item, moves: [...item.moves] }));
            copy[last] = { ...copy[last]!, dayOfWeek: frameDay, startTime: clock(start), moves: [] };
            variants.push({ name: 'frame-after', items: copy });
            break;
          }
        }
        // A lesson that stands is moved a quarter of an hour on its own day, over where it stands itself: judged without itself in the day (the excluded id), whatever the batch keeps of the day.
        if (wanted.has('self-overlap-move')) {
          const movedAlready = new Set(items.flatMap((item) => item.moves.map((move) => move.lessonId)));
          const candidates = await q<{ id: string; classId: string; subjectId: string; day: number; start: string; end: string; teacherId: string | null; roomId: string | null }>(
            `SELECT l.id, l."studentGroupId" AS "classId", l."subjectId", l."dayOfWeek" AS day, l."startTime"::text AS start, l."endTime"::text AS "end", l."teacherId", l."roomId" FROM "MasterLessons" l
              WHERE l."academicYearId" = $1 AND l."studentGroupId" = ANY($2::uuid[]) AND NOT l."isParked" AND NOT l."fromPlacement" AND NOT l."isLocked" AND l."exemptFrom" = '{}' AND l.recurrence = 'ALL_WEEKS'
                AND NOT EXISTS (SELECT 1 FROM "MasterLessonGroups" g WHERE g."masterLessonId" = l.id)
                AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
              ORDER BY md5(l.id::text || $3::text) LIMIT 40`,
            [seeded.year, classIds, String(seed)],
          );
          const minutesOf = (text: string): number => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
          let shift: { id: string; day: number; start: number; roomId: string | null } | null = null;
          for (const lesson of candidates) {
            if (movedAlready.has(lesson.id) || shift) continue;
            const length = minutesOf(lesson.end) - minutesOf(lesson.start);
            for (const delta of [-15, 15, -30, 30, -45, 45]) {
              const start = minutesOf(lesson.start) + delta;
              if (start < 8 * 60 || start + length > 16 * 60) continue;
              const clashes = await api.withRls(admin, async (tx) =>
                masters.findConflicts(tx, await rostersOfYear(tx, admin, seeded.year), { id: lesson.id, academicYearId: seeded.year, studentGroupId: lesson.classId, subjectId: lesson.subjectId }, { dayOfWeek: lesson.day, startMinutes: start, endMinutes: start + length, teacherId: lesson.teacherId, roomId: lesson.roomId }),
              );
              if (clashes.length === 0) {
                shift = { id: lesson.id, day: lesson.day, start, roomId: lesson.roomId };
                break;
              }
            }
          }
          if (shift) {
            const copy = items.map((item) => ({ ...item, moves: [...item.moves] }));
            copy[0] = { ...copy[0]!, moves: [...copy[0]!.moves, { lessonId: shift.id, dayOfWeek: shift.day, startTime: clock(shift.start), ...(shift.roomId ? { roomId: shift.roomId } : {}) }] };
            variants.push({ name: 'self-overlap-move', items: copy });
          }
        }
        const withTeacher = items.findIndex((_, index) => bricks[index]?.teacherId);
        if (withTeacher >= 0 && wanted.has('colleague-before')) {
          const index = items.length - 1 - [...items].reverse().findIndex((_, back) => bricks[items.length - 1 - back]?.teacherId);
          const target = items[index]!;
          const teacherId = bricks[index]!.teacherId!;
          variants.push({
            name: 'colleague-before',
            items,
            before: async () => {
              const [made] = await q<{ id: string }>(
                `INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,'00:00','23:59','UNAVAILABLE',now()) RETURNING id`,
                [seeded.school, teacherId, target.dayOfWeek],
              );
              return async () => void (await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE id = $1`, [made!.id]));
            },
          });
        }

        const record: Record<string, unknown> = {};
        for (const variant of variants) {
          const undo = variant.before ? await variant.before() : null;
          try {
            const dto = { ...base, items: variant.items };
            const plain = await lay('plain', dto, admin, known);
            const batch = await lay('batch', dto, admin, known);
            totals.runs += 1;
            const same = plain.kind === batch.kind && JSON.stringify(plain.record) === JSON.stringify(batch.record);
            const slot = (variantsRun[variant.name] ??= { ok: 0, refused: 0 });
            if (plain.kind === 'unstable' || batch.kind === 'unstable') totals.unstable += 1;
            else if (same) {
              totals.equal += 1;
              (plain.kind === 'ok' ? slot.ok++ : slot.refused++, plain.kind === 'ok' ? totals.ok++ : totals.refused++);
              if (plain.kind === 'refused') {
                const body = (plain.record['error'] as { body?: { code?: string } } | undefined)?.body;
                const code = body?.code ?? String((plain.record['error'] as { message?: string } | undefined)?.message ?? '?').slice(0, 40);
                refusals[code] = (refusals[code] ?? 0) + 1;
              }
              if (variant.name === 'as-proposed' && plain.kind === 'ok') {
                totals.plainStatements += plain.statements;
                totals.batchStatements += batch.statements;
                totals.plainLessons += plain.written;
                totals.batchLessons += batch.written;
                totals.plainMs += plain.ms;
                totals.batchMs += batch.ms;
              }
            } else {
              totals.different += 1;
              const message = `school ${n} (${letters}) variant ${variant.name}: plain ${plain.kind}, batch ${batch.kind} differ`;
              problems.push(message);
              console.error(`  DIFF  ${message}`);
              writeFileSync(`${OUT}/diff-${n}-${variant.name}.json`, JSON.stringify({ dto, plain, batch, applied }, null, 1));
            }
            record[variant.name] = { plain: plain.kind, batch: batch.kind, same, statements: [plain.statements, batch.statements], written: plain.written, ...(plain.kind === 'refused' ? { reason: JSON.stringify((plain.record['error'] as { body?: { params?: unknown } } | undefined)?.body?.params ?? plain.record['error']).slice(0, 160) } : {}) };

            // ---- a colleague who changes something while this Ta in is under way (the proposal as it is, with lessons enough to be in the middle of). ----
            if (COLLEAGUE && variant.name === 'as-proposed' && plain.kind === 'ok' && items.length >= 3 && same && chance(COLLEAGUE_SHARE)) {
              const at = 2 + Math.floor(next() * (items.length - 2));
              const later = items.map((item, index) => ({ item, index })).filter(({ index }) => index >= at - 1);
              const kinds: Array<{ name: string; make: () => Promise<(() => Promise<void>) | null> }> = [];
              const roomed = later.find(({ item }) => item.roomId);
              if (roomed) {
                kinds.push({
                  name: 'room-closed',
                  make: async () => {
                    const ids = await shut('ROOM', roomed.item.roomId!, [1, 2, 3, 4, 5], '00:00', '23:59');
                    return async () => void (await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE id = ANY($1::uuid[])`, [ids]));
                  },
                });
              }
              const teachered = later.find(({ index }) => bricks[index]?.teacherId);
              if (teachered) {
                kinds.push({
                  name: 'teacher-closed',
                  make: async () => {
                    const ids = await shut('TEACHER', bricks[teachered.index]!.teacherId!, [1, 2, 3, 4, 5], '00:00', '23:59');
                    return async () => void (await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE id = ANY($1::uuid[])`, [ids]));
                  },
                });
              }
              kinds.push({
                name: 'lunch-on',
                make: async () => {
                  const had = await q<{ n: string }>(`SELECT count(*) AS n FROM "LunchSettings" WHERE "schoolId" = $1`, [seeded.school]);
                  if (Number(had[0]!.n) > 0) return null;
                  await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '11:00', '13:00', 30, now())`, [seeded.school]);
                  return async () => void (await owner.query(`DELETE FROM "LunchSettings" WHERE "schoolId" = $1`, [seeded.school]));
                },
              });
              const during: Record<string, string> = {};
              for (const kind of kinds) {
                const tally = (colleague[kind.name] ??= { p0: 0, pc: 0, shifted: 0, both: 0, neither: 0, blocked: 0 });
                const dto = { ...base, items };
                const runWith = async (variantName: 'plain' | 'batch', atCall: number = at): Promise<Outcome | 'blocked'> => {
                  let undoChange: (() => Promise<void>) | null = null;
                  let blocked = false;
                  const injected: Current['inject'] = {
                    at: atCall,
                    run: async () => {
                      try {
                        undoChange = await kind.make();
                      } catch {
                        blocked = true;
                      }
                    },
                  };
                  try {
                    const outcome = await lay(variantName, dto, admin, known, injected);
                    return blocked ? 'blocked' : outcome;
                  } finally {
                    if (undoChange) await (undoChange as () => Promise<void>)();
                  }
                };
                const pc = await runWith('plain');
                const bc = await runWith('batch');
                if (pc === 'blocked' || bc === 'blocked') {
                  tally.blocked += 1;
                  during[kind.name] = 'blocked';
                  continue;
                }
                if (pc.kind === 'unstable' || bc.kind === 'unstable') continue;
                // The colleague's own rows are in the school's counts of the table he wrote in (a Ta in made before his change has not got them): left out of the comparison with it.
                const table = kind.name === 'lunch-on' ? 'LunchSettings' : 'AvailabilityConstraints';
                const without = (record: Record<string, unknown>): string => JSON.stringify({ ...record, touched: Object.fromEntries(Object.entries((record['touched'] ?? {}) as Record<string, number>).filter(([name]) => name !== table)) });
                const matchesP0 = bc.kind === plain.kind && without(bc.record) === without(plain.record);
                const matchesPC = bc.kind === pc.kind && JSON.stringify(bc.record) === JSON.stringify(pc.record);
                const p0IsPc = pc.kind === plain.kind && without(pc.record) === without(plain.record);
                if (matchesP0 && matchesPC) {
                  tally.both += 1;
                  during[kind.name] = p0IsPc ? 'no-effect' : 'both';
                } else if (matchesP0) {
                  tally.p0 += 1;
                  during[kind.name] = 'as-if-after';
                } else if (matchesPC) {
                  tally.pc += 1;
                  during[kind.name] = 'as-today';
                } else {
                  // The batch reads a resource's facts the first time a lesson needs them, so a change that is committed during the Ta in reaches the lessons of that resource from the lesson that reads them
                  // after it: the cutover of the plain road, a few lessons later. It must be one the plain road has for some moment of the colleague's commit; the moments are tried, nearest first.
                  let shifted: number | null = null;
                  const order = [...Array.from({ length: items.length - at }, (_, index) => at + 1 + index), ...Array.from({ length: at - 1 }, (_, index) => at - 1 - index)];
                  for (const other of order) {
                    const again = await runWith('plain', other);
                    if (again !== 'blocked' && again.kind !== 'unstable' && again.kind === bc.kind && JSON.stringify(again.record) === JSON.stringify(bc.record)) {
                      shifted = other;
                      break;
                    }
                  }
                  if (shifted !== null) {
                    tally.shifted += 1;
                    during[kind.name] = `as-today-at-${shifted - at > 0 ? '+' : ''}${shifted - at}`;
                    continue;
                  }
                  tally.neither += 1;
                  during[kind.name] = 'NEITHER';
                  const message = `school ${n} colleague ${kind.name} at lesson ${at}: the batch answers as no moment of the colleague's commit would on today's road`;
                  problems.push(message);
                  console.error(`  DIFF  ${message}`);
                  writeFileSync(`${OUT}/colleague-${n}-${kind.name}.json`, JSON.stringify({ dto, at, p0: plain, pc, bc, applied }, null, 1));
                }
              }
              record['colleague-during'] = during;
            }
          } finally {
            if (undo) await undo();
          }
        }
        row['variants'] = record;
        row['ms'] = Date.now() - schoolStarted;
        totals.schools += 1;
      } catch (error) {
        const message = `school ${n}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`;
        row['error'] = message.slice(0, 600);
        if (/could not lay|no slot for a block/.test(message)) {
          // The fixture could not build this world (the seed asks for a week the greedy cannot lay): no school, nothing to compare.
          totals.fixtureFailures += 1;
          console.error(`  FIXTURE school ${n}: ${message.slice(0, 120)}`);
        } else if (/Transaction API error|expired transaction/.test(message)) {
          // The host's: publishing the year (a hundred thousand rows in one transaction) did not end in its 120 s on a loaded computer. Asked again by running the school alone.
          totals.hostFailures += 1;
          hostFailed.push(n);
          console.error(`  HOST school ${n}: ${message.slice(0, 120)}`);
        } else {
          problems.push(message);
          console.error(`  ERROR ${message}`);
        }
      } finally {
        if (!KEEP_SCHOOL) await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slug]).catch(() => undefined);
      }
      rows.push(row);
      appendFileSync(`${OUT}/rows.jsonl`, `${JSON.stringify(row)}\n`);
      if (n % 10 === 0) console.log(`  ${n - FIRST + 1}/${SCHOOLS}: ${totals.runs} runs, ${totals.different} differ, ${problems.length} problems; ${uptime()}`);
    }
  } finally {
    prototype.query = realQuery;
    await owner.end().catch(() => undefined);
    await (api as unknown as { $disconnect?: () => Promise<void> }).$disconnect?.().catch(() => undefined);
  }

  const summary = {
    schools: totals.schools,
    noProposal: totals.noProposal,
    runs: totals.runs,
    equal: totals.equal,
    different: totals.different,
    unstable: totals.unstable,
    fixtureFailures: totals.fixtureFailures,
    hostFailures: totals.hostFailures,
    hostFailed,
    answeredOk: totals.ok,
    refused: totals.refused,
    refusals,
    variantsRun,
    colleague,
    statementsPerLesson: totals.plainLessons > 0 ? { plain: +(totals.plainStatements / totals.plainLessons).toFixed(1), batch: +(totals.batchStatements / totals.batchLessons).toFixed(1) } : null,
    msPerLesson: totals.plainLessons > 0 ? { plain: +(totals.plainMs / totals.plainLessons).toFixed(1), batch: +(totals.batchMs / totals.batchLessons).toFixed(1) } : null,
    problems: problems.slice(0, 20),
    load: uptime(),
  };
  console.log(JSON.stringify(summary, null, 1));
  writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 1));
  assert.equal(problems.length, 0, `${problems.length} problems`);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exit(1);
  },
);
