/**
 * Motorns svar sparas tills det är skrivet (E9, omgång 15, beslutet ~06:55; migreringen 20270326090000), mot en riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna, med
 * motorn ersatt vid HttpService (proxyns enda väg ut):
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-motorns-svar.ts
 *
 * En Generera-körning är tre steg: läsningen, motorns lösning (minuter) och skrivningen av veckan. Svaret fanns bara i processens minne tills skrivningen hade committat; nu sparas det i
 * jobbraden före skrivningen (OptimizationJobs.answer) och skrivningen tar bort det i sin egen transaktion, och en körning som slutar med det kvar är ENGINE_ANSWER_KEPT och kan skrivas in
 * ("Skriv in det", ScheduleCandidatesService.applyKeptAnswer). Varje FAILED-körning har en kod. Skolor av egen slug (`probe-motorns-svar-<bokstav>`), borttagna före och efter.
 *
 *   (ma-a)  nätet under koden: en rad som blir FAILED utan kod (eller med tom) får RUN_FAILED_UNCLASSIFIED, med kod behåller den sin, en annan status rörs inte;
 *   (ma-b)  tabellens kontroller: svaret ett objekt av högst 2 MiB (gränsen på byten), och svaret och tiden båda eller ingen;
 *   (ma-c)  varje väg till FAILED ger en kod, också de som förut gav ingen (motorn onåbar, ett fel av oväntat slag, en lösning utan lektioner); ingen av dem får nätets kod;
 *   (ma-d)  en körning som lyckas lämnar inget svar kvar, och svaret som sparats före skrivningen är det motorn sa, i riktiga id:n och utan ett namn;
 *   (ma-e)  ORAKLET: en skrivning som dödas (backend avslutad av databasen) mitt i, vid insättningen av lektionerna och sist före att svaret tas bort, rullar tillbaka allt och lämnar svaret
 *           i raden; körningen är FAILED med ENGINE_ANSWER_KEPT och orsaken, och "Skriv in det" ger SAMMA rader som en oavbruten körning av en tvillingskola (lektioner, extra klasser, elever
 *           och luncher), körningen blir SUCCEEDED och svaret är borta;
 *   (ma-f)  två klick samtidigt är en skrivning och ett 409 KEPT_ANSWER_GONE, och ett tredje efteråt är ett till;
 *   (ma-g)  en skola som ändrats efter svaret (ett krav): 409 KEPT_ANSWER_STALE med vad som ändrats, ingenting skrivs, svaret kastas, och ett nytt klick är KEPT_ANSWER_GONE;
 *   (ma-o)  en skrivning som nekas för att skolan ändrats medan motorn räknade (GENERATE_STALE) behåller inget svar: det löstes för en skola som inte finns mer;
 *   (ma-h)  den som inte får skriva (en med Expedition, en lärare) får det inte, och svaret ligger kvar;
 *   (ma-i)  jobbvyerna (get, list) tar aldrig med svaret: inget `answer`, ingen lektion, ingen tid för det; bara `answerKept`; och en körning som pågår säger det inte;
 *   (ma-j)  städningen (app.optimization_jobs_sweep): en körning vars lån gått ut med svar kvar blir ENGINE_ANSWER_KEPT och utan ENGINE_RUN_ABANDONED, en utan svar som förut, ett svar
 *           äldre än 24 timmar tas bort och ett yngre står kvar, och antalet som returneras är körningarna den failade;
 *   (ma-k)  en omstart (onModuleDestroy) medan skrivningen pågår: körningen blir ENGINE_ANSWER_KEPT och svaret kan skrivas, en omstart före svaret är ENGINE_RUN_ABANDONED som förut;
 *   (ma-l)  ett svar som motorn inte gav (INFEASIBLE) sparas inte;
 *   (ma-r)  Direkt (g502 L-7): en skola som publicerat och inte svarat nekas vid klicket, före motorn, med ingenting ändrat; efter svaret går körningen och tar de ersatta lektionernas
 *           publicerade rader ur kalendern;
 *   (ma-s)  en publicering som görs medan motorn räknar frågas det om av skrivningen: körningen slutar med svaret kvar och ingenting ändrat, "Skriv in det" nekas tills skolan svarat, och skriver sedan;
 *   (ma-t)  en salsoptimering som byter sal på en publicerad lektion nekas helt (säkerhetsversionen med) före svaret och går efter det;
 *   (ma-u)  ett schemaförslags "Tillämpa" i Direkt nekas helt (kalendern, lektionerna, versionerna och loggen som de var) före svaret och går efter det;
 *   (ma-v)  en skrivning vars COMMIT väntar mer än 5 s på årets lektionslås skriver ingenting: anropet är 409 SCHEDULE_BUSY och inte 500, och körningen som jobb behåller sitt svar (U18, g748).
 *
 * Skrivningen dödas på databasen och inte i en attrapp: statementet som ska dö känns igen på sin text vid pg:s `Client.prototype.query`, backenden avslutas av ägaren och avvaktas bort,
 * och statementet går sedan till en död anslutning (som g623:s prov i probe-schedule-candidates.ts).
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { BadRequestException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AxiosError } from 'axios';
import { Client } from 'pg';
import { from } from 'rxjs';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { OptimizationJobsService, type OptimizationJobView } from '../../src/optimization/optimization-jobs.service';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { RoomOptimizationService } from '../../src/optimization/room-optimization.service';
import { ScheduleCandidatesService } from '../../src/optimization/schedule-candidates.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const MARKER = 'probe-motorns-svar';
type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const slugOf = (letter: string) => `${MARKER}-${letter}`;

function describe(error: unknown): string {
  if (error instanceof HttpException) return `${error.name} ${error.getStatus()} ${JSON.stringify(error.getResponse())}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

function bodyOf(error: unknown): { status: number; code?: string; params?: Record<string, unknown>; message?: string } {
  assert.ok(error instanceof HttpException, `expected an HttpException, got ${describe(error)}`);
  const body = error.getResponse();
  return { status: error.getStatus(), ...(typeof body === 'object' && body !== null ? (body as object) : { message: String(body) }) };
}

async function refusedWith(work: Promise<unknown>, status: number, code: string): Promise<ReturnType<typeof bodyOf>> {
  const outcome = await work.then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  assert.ok(!outcome.ok, `expected ${status} ${code}, the call went through`);
  const body = bodyOf(outcome.error);
  assert.deepEqual([body.status, body.code], [status, code], `expected ${status} ${code}, got ${JSON.stringify(body)}`);
  return body;
}

// ---------------------------------------------------------------------------
// The engine, at HttpService
// ---------------------------------------------------------------------------

interface EngineRequirement {
  id: string;
  studentGroupId: string;
  lessonsPerWeek: number;
  minutesPerLesson: number;
}
interface EngineBody {
  requestId: string;
  requirements: EngineRequirement[];
  rooms: Array<{ id: string; capacity: number | null }>;
  previousLessons?: Array<{ requirementId: string; dayOfWeek: number; startTime: string }>;
}
interface EngineAnswer {
  requestId: string;
  status: 'OPTIMAL' | 'FEASIBLE' | 'INFEASIBLE' | 'TIMEOUT';
  lessons: Array<{ requirementId: string; roomId: string | null; dayOfWeek: number; startTime: string; endTime: string }>;
  lunches?: Array<{ studentGroupId: string; dayOfWeek: number; startTime: string; endTime: string }>;
  conflicts?: unknown;
}

/** Every requirement has a row of its own by its length, and a room by its length, so that a placement reads the same through every fetch although each fetch's anonymous ids are new. */
const ROW_OF: Record<number, string> = { 60: '08:00:00', 50: '09:10:00', 45: '10:20:00', 40: '13:00:00' };
function clockPlus(clock: string, minutes: number): string {
  const [h, m] = clock.split(':').map(Number);
  const total = h! * 60 + m! + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}:00`;
}
function placed(body: EngineBody): EngineAnswer {
  const byCapacity = [...body.rooms].sort((a, b) => (a.capacity ?? 0) - (b.capacity ?? 0));
  const lessons: EngineAnswer['lessons'] = [];
  for (const requirement of body.requirements) {
    const minutes = requirement.minutesPerLesson;
    const room = (minutes === 60 || minutes === 45 ? byCapacity[0] : (byCapacity[1] ?? byCapacity[0]))?.id ?? null;
    for (let k = 0; k < requirement.lessonsPerWeek; k++) {
      const start = ROW_OF[minutes] ?? '14:00:00';
      lessons.push({ requirementId: requirement.id, roomId: room, dayOfWeek: k + 1, startTime: start, endTime: clockPlus(start, minutes) });
    }
  }
  const groups = [...new Set(body.requirements.map((requirement) => requirement.studentGroupId))];
  return {
    requestId: body.requestId,
    status: 'OPTIMAL',
    lessons,
    lunches: groups.map((studentGroupId) => ({ studentGroupId, dayOfWeek: 1, startTime: '11:30:00', endTime: '12:00:00' })),
    conflicts: null,
  };
}

type Behaviour = 'places' | 'short' | 'infeasible' | 'unreachable' | 'bug' | 'older-than-start' | { gate: Promise<void>; arrived: () => void };
class EngineStub {
  behaviour: Behaviour = 'places';
  calls = 0;
  readonly http = {
    post: (_url: string, body: EngineBody) => {
      this.calls++;
      const behaviour = this.behaviour;
      return from(
        Promise.resolve()
          .then(async (): Promise<EngineAnswer> => {
            if (behaviour === 'unreachable') throw new AxiosError('connect ECONNREFUSED', 'ECONNREFUSED');
            if (behaviour === 'bug') throw new TypeError('x is not a function');
            // An engine older than `startLessons`: its model forbids the field, and the request is refused whole with a 422 that names it.
            if (behaviour === 'older-than-start' && (body as unknown as { startLessons?: unknown }).startLessons !== undefined) {
              throw new AxiosError('Request failed with status code 422', 'ERR_BAD_REQUEST', undefined, undefined, {
                status: 422,
                statusText: 'Unprocessable Entity',
                headers: {},
                config: {} as never,
                data: { message: 'validation failed', details: { errors: [{ type: 'extra_forbidden', loc: ['body', 'startLessons'] }] } },
              });
            }
            if (typeof behaviour === 'object') {
              behaviour.arrived();
              await behaviour.gate;
            }
            if (behaviour === 'infeasible') return { requestId: body.requestId, status: 'INFEASIBLE', lessons: [], conflicts: null };
            if (behaviour === 'short') {
              const answer = placed(body);
              answer.lessons.pop();
              return answer;
            }
            return placed(body);
          })
          .then((data) => ({ data })),
      );
    },
  };
}

// ---------------------------------------------------------------------------
// A fault at the database: the backend of a statement is ended before the statement
// ---------------------------------------------------------------------------

const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
const realQuery = prototype.query;
let fault: { match: RegExp; fired: number; end: (pid: number) => Promise<void> } | null = null;

function statementText(args: unknown[]): string {
  const first = args[0];
  return typeof first === 'string' ? first : ((first as { text?: string } | undefined)?.text ?? '');
}
prototype.query = function (this: Client & { processID?: number }, ...args: unknown[]) {
  const armed = fault;
  if (armed && armed.fired === 0 && armed.match.test(statementText(args)) && typeof this.processID === 'number') {
    armed.fired++;
    const pid = this.processID;
    return armed.end(pid).then(() => realQuery.apply(this, args));
  }
  return realQuery.apply(this, args);
};

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

interface World {
  school: string;
  year: string;
  admin: AuthenticatedUser;
  expedition: AuthenticatedUser;
  teacher: AuthenticatedUser;
  /** The four requirements, by the lessons a week they ask for. */
  requirements: string[];
  pupils: string[];
}

export async function motornsSvarChecks(owner: Client, api: PrismaService, check: Check): Promise<void> {
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const all = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
  const sweepSchools = () => owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]);
  await sweepSchools();

  /**
   * A school of its own: one year (2095/96, so every dated lesson lies ahead), two classes, three subjects, two rooms, two teachers, three pupils, a full administrator and an
   * Expedition one, and four requirements of nine lessons a week, and one lesson by hand on a Friday that Generera leaves where it is. The lesson by hand is 7B's Svenska read with 7A too, so it answers one of 7A's two Svenska and eight are generated. Every twin is planted from this,
   * so that two of them are the same school and an engine that places by the request gives the same week to both.
   */
  const plant = async (letter: string, mode: 'DIRECT' | 'DRAFT' = 'DIRECT'): Promise<World> => {
    const s = (
      await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [`${MARKER} ${letter}`, slugOf(letter)])
    ).id;
    if (mode === 'DRAFT') await owner.query(`INSERT INTO "PublicationSettings" ("schoolId", "publishMode") VALUES ($1, 'DRAFT')`, [s]);
    const year = (
      await one<{ id: string }>(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES ($1, 'MSV 2095/96', '2095-08-15', '2096-06-10', true, now()) RETURNING id`,
        [s],
      )
    ).id;
    const group = async (name: string) =>
      (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 7, now()) RETURNING id`, [s, year, name])).id;
    const g7a = await group('MSV 7A');
    const g7b = await group('MSV 7B');
    const person = async (label: string, role: string, extra: { groupId?: string; adminProfile?: string } = {}) => {
      const authId = randomUUID();
      const row = await one<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
         VALUES ($1, $2, $3, 'MSVsvar', $4, $5, $6, true, $7, now()) RETURNING id`,
        [s, `${MARKER}-${letter}-${label}@example.invalid`, `MSV${label}`, role, extra.adminProfile ?? null, authId, extra.groupId ?? null],
      );
      return { id: row.id, authId };
    };
    const adminRow = await person('admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
    const expeditionRow = await person('expedition', 'SCHOOL_ADMIN', { adminProfile: 'EXPEDITION' });
    const t1 = await person('t1', 'TEACHER');
    const t2 = await person('t2', 'TEACHER');
    const pupils = [await person('p1', 'STUDENT', { groupId: g7a }), await person('p2', 'STUDENT', { groupId: g7a }), await person('p3', 'STUDENT', { groupId: g7b })];
    const subject = async (name: string) => (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [s, name])).id;
    const ma = await subject('MSV Matematik');
    const sv = await subject('MSV Svenska');
    const en = await subject('MSV Engelska');
    const room = async (name: string, capacity: number) =>
      (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, capacity, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, name, capacity])).id;
    const salA = await room('MSV sal 30', 30);
    await room('MSV sal 32', 32);
    const requirement = async (groupId: string, subjectId: string, teacherId: string, lessons: number, minutes: number) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING id`,
          [s, year, subjectId, groupId, teacherId, lessons, minutes],
        )
      ).id;
    const requirements = [
      await requirement(g7a, ma, t1.id, 3, 60),
      await requirement(g7a, sv, t2.id, 2, 50),
      await requirement(g7b, ma, t1.id, 2, 45),
      await requirement(g7b, en, t2.id, 2, 40),
    ];
    // A lesson by hand, on a Friday no requirement is placed on.
    const byHand = await one<{ id: string }>(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isGenerated", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 5, '14:00', '15:00', false, now()) RETURNING id`,
      [s, year, sv, g7b, t1.id, salA],
    );
    // With an extra class and a pupil named on it: what the write leaves alone, which the twins are compared by as well.
    await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [s, byHand.id, g7a]);
    await owner.query(`INSERT INTO "MasterLessonStudents" ("schoolId", "masterLessonId", "studentId") VALUES ($1, $2, $3)`, [s, byHand.id, pupils[0]!.id]);
    const admin = { authId: adminRow.authId, userId: adminRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' } as AuthenticatedUser;
    const expedition = { authId: expeditionRow.authId, userId: expeditionRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'EXPEDITION' } as AuthenticatedUser;
    const teacher = { authId: t1.authId, userId: t1.id, schoolId: s, role: Role.TEACHER } as AuthenticatedUser;
    return { school: s, year, admin, expedition, teacher, requirements, pupils: pupils.map((pupil) => pupil.id) };
  };

  const engine = new EngineStub();
  // Förlagda poster are judged by the hand edit's clash rule (MasterLessonsService), which the proxy is built with when a week has one.
  const masters = new MasterLessonsService(api, { notifyMasterTimetableChanged: () => undefined } as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never);
  const proxy = new OptimizationProxyService(api, engine.http as never, { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 120_000 }) } as never, masters);
  const notices: string[] = [];
  const realtime = {
    notifyMasterTimetableChanged: (schoolId: string) => notices.push(schoolId),
    notifyLessonChanged: async () => undefined,
  } as unknown as RealtimeService;
  const silent = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => undefined } as unknown as NotificationsService;
  const versions = new ScheduleVersionsService(api, silent as never);
  const configOf = { get: (key: string) => (key === 'candidates' ? { maxSeconds: 30, runsMax: 2, solverWorkers: 4, background: false } : undefined) } as never;
  const candidates = new ScheduleCandidatesService(api, proxy, versions, realtime, configOf);
  const jobs = new OptimizationJobsService(proxy, api);

  /** A run, started and waited for to its end (no run waits on a clock: the job's own state is read until it is no longer going). */
  const finished = async (jobId: string, user: AuthenticatedUser): Promise<OptimizationJobView> => {
    for (let tries = 0; ; tries++) {
      const job = await jobs.get(jobId, user);
      if (job.status !== 'PENDING' && job.status !== 'RUNNING') return job;
      assert.ok(tries < 3000, 'the run never ended');
      await sleep(20);
    }
  };
  const run = async (w: World): Promise<OptimizationJobView> => finished((await jobs.start(w.year, w.admin)).jobId, w.admin);
  const rowOf = (jobId: string) =>
    one<{ status: string; errorCode: string | null; errorParams: { cause?: string } | null; error: string | null; kept: boolean; storedAt: Date | null; answerText: string | null }>(
      `SELECT status::text AS status, "errorCode", "errorParams", error, "answer" IS NOT NULL AS kept, "answerStoredAt" AS "storedAt", "answer"::text AS "answerText" FROM "OptimizationJobs" WHERE id = $1`,
      [jobId],
    );

  /** The week of a school as its rows say it, with every id taken out and the names put in: what a twin is compared by. */
  const weekOf = async (school: string): Promise<Record<string, unknown[]>> => {
    const plain = (alias: string) => `(SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(${alias})) AS e(k, v) WHERE k !~ 'Id$' AND k NOT IN ('id', 'createdAt', 'updatedAt'))`;
    const rows = async (sql: string) => (await all<{ row: unknown }>(sql, [school])).map((r) => r.row);
    return {
      lessons: await rows(
        `SELECT jsonb_build_object('class', g.name, 'subject', s.name, 'teacher', t."firstName", 'room', r.name, 'row', ${plain('m')})::text AS row
           FROM "MasterLessons" m JOIN "StudentGroups" g ON g.id = m."studentGroupId" JOIN "Subjects" s ON s.id = m."subjectId"
           LEFT JOIN "Users" t ON t.id = m."teacherId" LEFT JOIN "Rooms" r ON r.id = m."roomId" WHERE m."schoolId" = $1 ORDER BY 1`,
      ),
      extraClasses: await rows(
        `SELECT jsonb_build_object('lesson', m."dayOfWeek"::text || m."startTime"::text || g.name, 'class', x.name)::text AS row
           FROM "MasterLessonGroups" l JOIN "MasterLessons" m ON m.id = l."masterLessonId" JOIN "StudentGroups" g ON g.id = m."studentGroupId" JOIN "StudentGroups" x ON x.id = l."studentGroupId"
          WHERE l."schoolId" = $1 ORDER BY 1`,
      ),
      pupilsNamed: await rows(
        `SELECT jsonb_build_object('lesson', m."dayOfWeek"::text || m."startTime"::text, 'pupil', u."firstName")::text AS row
           FROM "MasterLessonStudents" l JOIN "MasterLessons" m ON m.id = l."masterLessonId" JOIN "Users" u ON u.id = l."studentId" WHERE l."schoolId" = $1 ORDER BY 1`,
      ),
      lunches: await rows(`SELECT jsonb_build_object('class', g.name, 'row', ${plain('l')})::text AS row FROM "LunchSittings" l JOIN "StudentGroups" g ON g.id = l."studentGroupId" WHERE l."schoolId" = $1 ORDER BY 1`),
    };
  };

  // -------------------------------------------------------------------------------------------------
  // The net under the code, the table's checks
  // -------------------------------------------------------------------------------------------------

  const base = await plant('e');

  await check('(ma-a) a row that becomes FAILED with no code is given RUN_FAILED_UNCLASSIFIED; one with a code, and every other status, is left as it is', async () => {
    const insert = async (status: string, code: string | null) =>
      (
        await one<{ id: string; code: string | null }>(
          `INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode") VALUES ($1, $2, $3::"OptimizationJobStatus", $4) RETURNING id, "errorCode" AS code`,
          [base.school, base.year, status, code],
        )
      );
    assert.equal((await insert('FAILED', null)).code, 'RUN_FAILED_UNCLASSIFIED');
    assert.equal((await insert('FAILED', '')).code, 'RUN_FAILED_UNCLASSIFIED');
    assert.equal((await insert('FAILED', 'GENERATE_STALE')).code, 'GENERATE_STALE');
    assert.equal((await insert('SUCCEEDED', null)).code, null);
    // An UPDATE to FAILED: a run that was going and ends with no code, and one that ends with a code.
    const going = await one<{ id: string }>(`INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status) VALUES ($1, $2, 'SUCCEEDED') RETURNING id`, [base.school, base.year]);
    assert.equal((await one<{ code: string | null }>(`UPDATE "OptimizationJobs" SET status = 'FAILED' WHERE id = $1 RETURNING "errorCode" AS code`, [going.id])).code, 'RUN_FAILED_UNCLASSIFIED');
    assert.equal((await one<{ code: string | null }>(`UPDATE "OptimizationJobs" SET "errorCode" = NULL WHERE id = $1 RETURNING "errorCode" AS code`, [going.id])).code, 'RUN_FAILED_UNCLASSIFIED');
    assert.equal((await one<{ code: string | null }>(`UPDATE "OptimizationJobs" SET "errorCode" = 'X_CODE' WHERE id = $1 RETURNING "errorCode" AS code`, [going.id])).code, 'X_CODE');
    await owner.query(`DELETE FROM "OptimizationJobs" WHERE "schoolId" = $1`, [base.school]);
  });

  await check('(ma-b) the answer is an object of at most 2 MiB (to the byte) and is stored with its time, both or neither', async () => {
    const insert = (answer: string | null, storedAt: string | null) =>
      owner.query(
        `INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "errorCode", answer, "answerStoredAt")
         VALUES ($1, $2, 'FAILED', 'ENGINE_ANSWER_KEPT', $3::jsonb, $4::timestamptz)`,
        [base.school, base.year, answer, storedAt],
      );
    const refused = async (what: string, work: Promise<unknown>) => {
      const outcome = await work.then(
        () => 'passed',
        (error: { code?: string }) => error.code ?? 'error',
      );
      assert.equal(outcome, '23514', `${what}: expected a check violation, got ${outcome}`);
    };
    await insert('{}', '2095-01-01T00:00:00Z');
    await insert(null, null);
    await refused('an array', insert('[]', '2095-01-01T00:00:00Z'));
    await refused('a string', insert('"x"', '2095-01-01T00:00:00Z'));
    await refused('an answer with no time', insert('{}', null));
    await refused('a time with no answer', insert(null, '2095-01-01T00:00:00Z'));
    // jsonb renders {"pad": "xxx"}: eleven characters round the padding.
    const limit = 2 * 1024 * 1024;
    const pad = (n: number) => JSON.stringify({ pad: 'x'.repeat(n) });
    await insert(pad(limit - 11), '2095-01-01T00:00:00Z');
    await refused('one byte over 2 MiB', insert(pad(limit - 10), '2095-01-01T00:00:00Z'));
    await owner.query(`DELETE FROM "OptimizationJobs" WHERE "schoolId" = $1`, [base.school]);
  });

  // -------------------------------------------------------------------------------------------------
  // Every failure has a code
  // -------------------------------------------------------------------------------------------------

  await check('(ma-c) every way a run fails ends with a code, and none with the net\'s: the engine out of reach or failing, a refusal with no code, an error nobody foresaw, a solve with no lessons', async () => {
    const w = await plant('c');
    const failing = async (what: () => Promise<OptimizationJobView>): Promise<OptimizationJobView> => {
      const job = await what();
      assert.equal(job.status, 'FAILED', JSON.stringify(job));
      assert.ok(typeof job.errorCode === 'string' && job.errorCode !== '', `a run ended FAILED with no code: ${JSON.stringify(job)}`);
      assert.notEqual(job.errorCode, 'RUN_FAILED_UNCLASSIFIED', `the net caught a run the API should have given a code: ${JSON.stringify(job)}`);
      assert.equal((await rowOf(job.id)).kept, false, 'a run that never reached the engine\'s answer kept one');
      return job;
    };
    // The engine out of reach, and one that throws: the proxy says either as the engine's 503, with a sentence and (before E9) no code.
    engine.behaviour = 'unreachable';
    assert.equal((await failing(() => run(w))).errorCode, 'ENGINE_NOT_REACHED');
    engine.behaviour = 'bug';
    assert.equal((await failing(() => run(w))).errorCode, 'ENGINE_UNAVAILABLE');
    engine.behaviour = 'places';
    // A refusal with a sentence and no code, and an error nobody foresaw, met before the engine is asked.
    const real = proxy.prepareSchedule.bind(proxy);
    try {
      (proxy as unknown as { prepareSchedule: unknown }).prepareSchedule = async () => {
        throw new BadRequestException('Not a thing the gateway thought of.');
      };
      assert.equal((await failing(() => run(w))).errorCode, 'GENERATE_REFUSED');
      (proxy as unknown as { prepareSchedule: unknown }).prepareSchedule = async () => {
        throw new TypeError('x is not a function');
      };
      const unexpected = await failing(() => run(w));
      assert.equal(unexpected.errorCode, 'GENERATE_FAILED_UNEXPECTED');
      assert.equal(unexpected.error, 'x is not a function');
    } finally {
      (proxy as unknown as { prepareSchedule: unknown }).prepareSchedule = real;
    }
    // A solve with no lessons: whatever the run ends as, it never ends without a code.
    engine.behaviour = 'infeasible';
    const infeasible = await run(w);
    engine.behaviour = 'places';
    if (infeasible.status === 'FAILED') assert.ok(typeof infeasible.errorCode === 'string' && infeasible.errorCode !== 'RUN_FAILED_UNCLASSIFIED', JSON.stringify(infeasible));
    // The database holds no FAILED run of any of the schools of this probe without a code, nor one the net had to give.
    const loose = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM "OptimizationJobs" j JOIN "Schools" s ON s.id = j."schoolId"
        WHERE s.slug LIKE $1 AND j.status = 'FAILED' AND (j."errorCode" IS NULL OR j."errorCode" IN ('', 'RUN_FAILED_UNCLASSIFIED'))`,
      [`${MARKER}-%`],
    );
    assert.equal(loose.n, 0);
  });

  // -------------------------------------------------------------------------------------------------
  // A run that goes through leaves nothing; the answer kept is the engine's, in real ids, and has no name
  // -------------------------------------------------------------------------------------------------

  await check('(ma-d) a run that writes its week leaves no answer in its row, and the answer stored before the write is the engine\'s, in real ids, with no name in it', async () => {
    const w = await plant('d');
    // The answer is read at the moment the write begins: the statement that deletes the generated lessons is the write's first.
    const stored: { text: string | null } = { text: null };
    fault = {
      match: /DELETE FROM "public"\."MasterLessons"/,
      fired: 0,
      end: async () => {
        const rows = await all<{ answerText: string | null }>(`SELECT "answer"::text AS "answerText" FROM "OptimizationJobs" WHERE "schoolId" = $1`, [w.school]);
        stored.text = rows[0]?.answerText ?? null;
      },
    };
    const job = await run(w);
    fault = null;
    const row = await rowOf(job.id);
    assert.deepEqual([row.status, row.errorCode, row.kept, row.storedAt], ['SUCCEEDED', null, false, null], JSON.stringify(row));
    const storedBeforeTheWrite = stored.text;
    assert.ok(storedBeforeTheWrite !== null, 'the answer was not in the row when the write began');
    const answer = JSON.parse(storedBeforeTheWrite) as {
      version: number;
      academicYearId: string;
      mode: string;
      solverStatus: string;
      lessons: Array<{ requirementId: string; roomId: string | null; dayOfWeek: number; startTime: string; endTime: string }>;
      lunches: unknown[] | null;
      basis: string;
      basisParts: Record<string, string>;
    };
    assert.equal(answer.version, 1);
    assert.equal(answer.academicYearId, w.year);
    assert.equal(answer.lessons.length, 8, 'eight: the hand lesson read with 7A answers one of 7A Svenska');
    // Of the four posts (7A Matematik 3, 7A Svenska 2, 7B Matematik 2, 7B Engelska 2) only 7A Svenska is asked for one less: the lesson by hand is 7B Svenska, which 7A sits too.
    assert.deepEqual(w.requirements.map((id) => answer.lessons.filter((lesson) => lesson.requirementId === id).length), [3, 1, 2, 2]);
    const asks = new Map(w.requirements.map((id) => [id, 0] as const));
    for (const lesson of answer.lessons) assert.ok(asks.has(lesson.requirementId), `a lesson names a requirement that is not the school's: ${lesson.requirementId}`);
    assert.ok(typeof answer.basis === 'string' && answer.basis.length > 0);
    assert.ok(Object.keys(answer.basisParts).length > 0);
    // Nothing a person is called, nothing a school names: ids, days and clocks.
    for (const word of ['MSV', 'example.invalid', 'Matematik', 'Svenska', 'sal 3']) assert.ok(!storedBeforeTheWrite.includes(word), `the stored answer holds "${word}"`);
  });

  // -------------------------------------------------------------------------------------------------
  // The oracle: a write killed in the middle, then "Skriv in det", against a twin that was never interrupted
  // -------------------------------------------------------------------------------------------------

  const twin = await plant('b');
  const uninterrupted = await run(twin);
  assert.equal(uninterrupted.status, 'SUCCEEDED', `the twin's run: ${JSON.stringify(uninterrupted)}`);
  const facit = await weekOf(twin.school);
  assert.equal((facit['lessons'] ?? []).length, 9, 'eight generated lessons and the one by hand');
  assert.equal((facit['extraClasses'] ?? []).length + (facit['pupilsNamed'] ?? []).length, 2, 'the lesson by hand keeps its extra class and its named pupil');

  /** A run whose write is ended at the database by the first statement `match` names; the world, the run and what is left in its row. */
  const interrupted = async (letter: string, match: RegExp, mark: string, mode: 'DIRECT' | 'DRAFT' = 'DIRECT') => {
    const w = await plant(letter, mode);
    fault = {
      match,
      fired: 0,
      end: async (pid) => {
        await owner.query(`SELECT pg_terminate_backend($1)`, [pid]);
        for (let tries = 0; ; tries++) {
          const { rowCount } = await owner.query(`SELECT 1 FROM pg_stat_activity WHERE pid = $1`, [pid]);
          if (rowCount === 0) return;
          assert.ok(tries < 1000, `backend ${pid} did not go`);
          await sleep(10);
        }
      },
    };
    const job = await run(w);
    const fired = (fault as { fired: number } | null)?.fired ?? 0;
    fault = null;
    assert.equal(fired, 1, `${mark}: the write never reached the statement that was to end it`);
    return { w, job, row: await rowOf(job.id) };
  };

  for (const [letter, label, match] of [
    ['a', 'at the first of the write\'s statements (the generated lessons deleted)', /DELETE FROM "public"\."MasterLessons"/],
    ['f', 'in the middle (the new lessons being inserted)', /INSERT INTO "public"\."MasterLessons"/],
    ['g', 'last, before the answer is taken away', /UPDATE "OptimizationJobs" SET "answer" = NULL, "answerStoredAt" = NULL WHERE "id"/],
  ] as const) {
    await check(`(ma-e${letter}) a write ended by the database ${label} leaves the answer in the row, and "Skriv in det" gives the rows of a run nobody interrupted`, async () => {
      const { w, job, row } = await interrupted(letter, match, label);
      assert.equal(job.status, 'FAILED', JSON.stringify(job));
      assert.equal(job.errorCode, 'ENGINE_ANSWER_KEPT', JSON.stringify(job));
      assert.equal(job.answerKept, true);
      assert.ok(row.kept && row.storedAt !== null, JSON.stringify(row));
      assert.ok(typeof row.errorParams?.cause === 'string' && row.errorParams.cause !== '', `the cause of the write's failure is told: ${JSON.stringify(row.errorParams)}`);
      // Rolled back whole: the week is what it was before the run (the lesson by hand, no generated one), with no sitting.
      const before = await weekOf(w.school);
      assert.equal((before['lessons'] ?? []).length, 1, 'the interrupted write left lessons behind');
      assert.equal((before['lunches'] ?? []).length, 0);
      assert.equal((before['extraClasses'] ?? []).length + (before['pupilsNamed'] ?? []).length, 2, 'the lesson by hand lost its extra class or its named pupil');

      const written = await candidates.applyKeptAnswer(job.id, w.admin);
      assert.equal(written.lessonsCreated, 8);
      assert.deepEqual(await weekOf(w.school), facit, 'the answer written is not the week the uninterrupted run wrote');
      const after = await rowOf(job.id);
      assert.deepEqual([after.status, after.errorCode, after.kept, after.storedAt], ['SUCCEEDED', null, false, null], JSON.stringify(after));
      assert.equal((await jobs.get(job.id, w.admin)).answerKept, false);
      // The change log and the safety version are the apply's own.
      const logged = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ScheduleVersions" WHERE "schoolId" = $1 AND name = 'Före körningens sparade svar'`, [w.school]);
      assert.equal(logged.n, 1, 'no safety version before the written answer');
    });
  }

  await check('(ma-f) two clicks at once are one write and a 409 KEPT_ANSWER_GONE, and a third is another', async () => {
    const { w, job } = await interrupted('h', /INSERT INTO "public"\."MasterLessons"/, 'two clicks');
    const outcomes = await Promise.allSettled([candidates.applyKeptAnswer(job.id, w.admin), candidates.applyKeptAnswer(job.id, w.admin)]);
    const wrote = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const refused = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    assert.equal(wrote.length, 1, `two writes: ${JSON.stringify(outcomes.map((outcome) => outcome.status))}`);
    assert.equal(refused.length, 1);
    const body = bodyOf(refused[0]!.reason);
    assert.deepEqual([body.status, body.code], [409, 'KEPT_ANSWER_GONE'], JSON.stringify(body));
    assert.deepEqual(await weekOf(w.school), facit, 'two clicks wrote a week that is not the twin\'s');
    const lessons = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "MasterLessons" WHERE "schoolId" = $1`, [w.school]);
    assert.equal(lessons.n, 9);
    await refusedWith(candidates.applyKeptAnswer(job.id, w.admin), 409, 'KEPT_ANSWER_GONE');
  });

  await check('(ma-g) a school that has changed since the engine answered is told so, nothing is written, and the answer is thrown away', async () => {
    const { w, job } = await interrupted('i', /INSERT INTO "public"\."MasterLessons"/, 'a school that changed');
    await owner.query(`UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 4 WHERE id = $1`, [w.requirements[3]]);
    const body = await refusedWith(candidates.applyKeptAnswer(job.id, w.admin), 409, 'KEPT_ANSWER_STALE');
    assert.ok(body.params && Object.keys(body.params).length > 0, `what changed is told: ${JSON.stringify(body)}`);
    const week = await weekOf(w.school);
    assert.equal((week['lessons'] ?? []).length, 1, 'a stale answer was written');
    const row = await rowOf(job.id);
    assert.deepEqual([row.status, row.errorCode, row.kept, row.storedAt], ['FAILED', 'ENGINE_ANSWER_KEPT', false, null], JSON.stringify(row));
    assert.equal((await jobs.get(job.id, w.admin)).answerKept, false);
    await refusedWith(candidates.applyKeptAnswer(job.id, w.admin), 409, 'KEPT_ANSWER_GONE');
  });

  await check('(ma-g2) a change the write\'s own guard does not look at (a room\'s seats) is told by the basis, which names the part', async () => {
    const { w, job } = await interrupted('s', /INSERT INTO "public"\."MasterLessons"/, 'a room that changed');
    await owner.query(`UPDATE "Rooms" SET capacity = 28 WHERE "schoolId" = $1 AND name = 'MSV sal 30'`, [w.school]);
    const body = await refusedWith(candidates.applyKeptAnswer(job.id, w.admin), 409, 'KEPT_ANSWER_STALE');
    assert.ok(JSON.stringify(body.params).includes('rooms'), `the part that changed is named: ${JSON.stringify(body)}`);
    assert.equal(((await weekOf(w.school))['lessons'] ?? []).length, 1, 'a stale answer was written');
    assert.equal((await rowOf(job.id)).kept, false);
  });

  await check('(ma-n) an answer the write\'s own guard would refuse (a lesson too few) is not kept: nothing could be written from it, and the run says what it was', async () => {
    const w = await plant('t');
    engine.behaviour = 'short';
    const job = await run(w);
    engine.behaviour = 'places';
    assert.equal(job.status, 'FAILED', JSON.stringify(job));
    assert.ok(typeof job.errorCode === 'string' && job.errorCode !== 'ENGINE_ANSWER_KEPT' && job.errorCode !== 'RUN_FAILED_UNCLASSIFIED', JSON.stringify(job));
    assert.equal((await rowOf(job.id)).kept, false);
    assert.equal(((await weekOf(w.school))['lessons'] ?? []).length, 1);
  });

  await check('(ma-o) a write refused because the school changed while the engine solved (a generated lesson added to the draft) ends GENERATE_STALE and keeps no answer: it was solved for a school that is gone', async () => {
    const w = await plant('u');
    let arrive!: () => void;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    engine.behaviour = { gate, arrived: arrive };
    const started = await jobs.start(w.year, w.admin);
    await arrived;
    engine.behaviour = 'places';
    await owner.query(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isGenerated", "updatedAt")
       SELECT $1, $2, (SELECT id FROM "Subjects" WHERE "schoolId" = $1 ORDER BY name LIMIT 1), (SELECT id FROM "StudentGroups" WHERE "schoolId" = $1 ORDER BY name LIMIT 1), (SELECT id FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' ORDER BY "firstName" LIMIT 1), 4, '12:00', '13:00', true, now()`,
      [w.school, w.year],
    );
    open();
    const job = await finished(started.jobId, w.admin);
    assert.deepEqual([job.status, job.errorCode, job.answerKept], ['FAILED', 'GENERATE_STALE', false], JSON.stringify(job));
    const row = await rowOf(job.id);
    assert.deepEqual([row.kept, row.storedAt], [false, null]);
  });

  await check('(ma-h) one who may not generate cannot write the answer, and it stays', async () => {
    const { w, job } = await interrupted('j', /INSERT INTO "public"\."MasterLessons"/, 'who may write');
    const refusal = async (user: AuthenticatedUser) =>
      candidates.applyKeptAnswer(job.id, user).then(
        () => null,
        (error: unknown) => error,
      );
    for (const [who, user] of [['Expedition', w.expedition], ['a teacher', w.teacher]] as const) {
      const error = await refusal(user);
      assert.ok(error !== null, `${who} wrote the answer`);
      const row = await rowOf(job.id);
      assert.ok(row.kept && row.status === 'FAILED', `${who} touched the answer: ${describe(error)} ${JSON.stringify(row)}`);
      const week = await weekOf(w.school);
      assert.equal((week['lessons'] ?? []).length, 1, `${who} wrote lessons: ${describe(error)}`);
    }
    // Neither reads the row: a teacher has no arm on the table at all.
    const seenByTeacher = await api.withRls(w.teacher, (tx) => tx.optimizationJob.count({ where: { id: job.id } }));
    assert.equal(seenByTeacher, 0, 'a teacher can read the run');
    // The administrator still can.
    const written = await candidates.applyKeptAnswer(job.id, w.admin);
    assert.equal(written.lessonsCreated, 8);
  });

  await check('(ma-i) no view of a run gives out the answer: not in get, not in list, not by any lesson, and a run still going says nothing of it', async () => {
    const { w, job } = await interrupted('k', /INSERT INTO "public"\."MasterLessons"/, 'the views');
    const row = await rowOf(job.id);
    const keptLessons = (JSON.parse(row.answerText as string) as { lessons: Array<{ requirementId: string }> }).lessons;
    const views = [await jobs.get(job.id, w.admin), ...(await jobs.list(w.year, w.admin))];
    for (const view of views) {
      const text = JSON.stringify(view);
      assert.ok(!('answer' in view) && !('answerStoredAt' in view), `a view carries the column: ${Object.keys(view).join(',')}`);
      for (const lesson of keptLessons) assert.ok(!text.includes(lesson.requirementId), 'a view names a requirement of the kept answer');
      assert.ok(!text.includes('basisParts'));
    }
    const mine = views.find((view) => view.id === job.id)!;
    assert.equal(mine.answerKept, true);
    // The generated rows of the table never leave through a plain read either: the delegate selects named columns only (JOB_SELECT).
    const selects = await all<{ n: number }>(`SELECT 1 AS n FROM pg_proc WHERE proname = 'optimization_jobs_sweep'`);
    assert.equal(selects.length, 1);
    // A run that has not ended says nothing, whatever the row holds.
    const going = await one<{ id: string }>(
      `INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "leaseUntil", answer, "answerStoredAt")
       VALUES ($1, $2, 'RUNNING', now() + interval '10 minutes', '{}'::jsonb, now()) RETURNING id`,
      [w.school, w.year],
    );
    assert.equal((await jobs.get(going.id, w.admin)).answerKept, false);
    await owner.query(`DELETE FROM "OptimizationJobs" WHERE id = $1`, [going.id]);
  });

  // -------------------------------------------------------------------------------------------------
  // The sweep
  // -------------------------------------------------------------------------------------------------

  await check('(ma-j) the sweep gives a lapsed run with an answer ENGINE_ANSWER_KEPT and one without ENGINE_RUN_ABANDONED, and takes an answer older than 24 hours away', async () => {
    const w = await plant('l');
    const insert = async (opts: { lapsed: boolean; answer: boolean; ageHours?: number; status?: string }) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "heartbeatAt", "leaseUntil", answer, "answerStoredAt", "errorCode")
           VALUES ($1, $2, $3::"OptimizationJobStatus", now() - interval '20 minutes', now() + ($4 || ' minutes')::interval, CASE WHEN $5 THEN '{"version":1}'::jsonb END, CASE WHEN $5 THEN now() - ($6 || ' hours')::interval END,
                   CASE WHEN $3 = 'FAILED' THEN 'ENGINE_ANSWER_KEPT' END) RETURNING id`,
          [w.school, w.year, opts.status ?? 'RUNNING', opts.lapsed ? '-5' : '35', opts.answer, String(opts.ageHours ?? 0)],
        )
      ).id;
    // Only one run of a year may be active: the rows of a lapsed run are of schools of their own, so the index is not in the way.
    const lapsedWithAnswer = await insert({ lapsed: true, answer: true });
    const w2 = await plant('m');
    const lapsedWithout = (
      await one<{ id: string }>(`INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status, "heartbeatAt", "leaseUntil") VALUES ($1, $2, 'RUNNING', now() - interval '20 minutes', now() - interval '5 minutes') RETURNING id`, [w2.school, w2.year])
    ).id;
    const old = await insert({ lapsed: false, answer: true, ageHours: 25, status: 'FAILED' });
    const young = await insert({ lapsed: false, answer: true, ageHours: 23, status: 'FAILED' });
    const changed = await jobs.sweep();
    // The function is the whole database's: the runs of other schools that lapsed are counted too, so the count is read as at least these two, and each row is read.
    assert.ok(changed >= 2, `the count is the runs the sweep failed (at least the two planted), and not the answers it took away: ${changed}`);
    const a = await rowOf(lapsedWithAnswer);
    assert.deepEqual([a.status, a.errorCode, a.kept], ['FAILED', 'ENGINE_ANSWER_KEPT', true], JSON.stringify(a));
    const b = await rowOf(lapsedWithout);
    assert.deepEqual([b.status, b.errorCode, b.kept], ['FAILED', 'ENGINE_RUN_ABANDONED', false], JSON.stringify(b));
    assert.equal((await rowOf(old)).kept, false, 'an answer older than 24 hours was kept');
    assert.equal((await rowOf(old)).storedAt, null);
    assert.equal((await rowOf(young)).kept, true, 'an answer younger than 24 hours was taken away');
    // A second pass finds nothing more to do.
    assert.equal(await jobs.sweep(), 0);
  });

  // -------------------------------------------------------------------------------------------------
  // A restart
  // -------------------------------------------------------------------------------------------------

  await check('(ma-k) a restart while the write is going leaves the run ENGINE_ANSWER_KEPT with its answer, a restart while the engine is solving ENGINE_RUN_ABANDONED, as before', async () => {
    // While the engine is solving: the answer is not there yet.
    const solving = await plant('n');
    let arrive!: () => void;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    engine.behaviour = { gate, arrived: arrive };
    const first = await jobs.start(solving.year, solving.admin);
    await arrived;
    await jobs.onModuleDestroy();
    const abandoned = await rowOf(first.jobId);
    assert.deepEqual([abandoned.status, abandoned.errorCode, abandoned.kept], ['FAILED', 'ENGINE_RUN_ABANDONED', false], JSON.stringify(abandoned));
    engine.behaviour = 'places';
    open();
    await sleep(300);

    // While the write is going: held at its first statement, the process "stops", and the write never comes back.
    const writing = await plant('o');
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const atWrite = new Promise<void>((resolve) => (reached = resolve));
    fault = {
      match: /DELETE FROM "public"\."MasterLessons"/,
      fired: 0,
      end: async (pid) => {
        reached();
        await held;
        await owner.query(`SELECT pg_terminate_backend($1)`, [pid]);
        for (let tries = 0; tries < 1000; tries++) {
          const { rowCount } = await owner.query(`SELECT 1 FROM pg_stat_activity WHERE pid = $1`, [pid]);
          if (rowCount === 0) return;
          await sleep(10);
        }
      },
    };
    const second = await jobs.start(writing.year, writing.admin);
    await atWrite;
    await jobs.onModuleDestroy();
    const kept = await rowOf(second.jobId);
    assert.deepEqual([kept.status, kept.errorCode, kept.kept], ['FAILED', 'ENGINE_ANSWER_KEPT', true], JSON.stringify(kept));
    release();
    await sleep(500);
    fault = null;
    const stillKept = await rowOf(second.jobId);
    assert.deepEqual([stillKept.status, stillKept.errorCode, stillKept.kept], ['FAILED', 'ENGINE_ANSWER_KEPT', true], `the dead write's own ending: ${JSON.stringify(stillKept)}`);
    const written = await candidates.applyKeptAnswer(second.jobId, writing.admin);
    assert.equal(written.lessonsCreated, 8);
    assert.deepEqual(await weekOf(writing.school), facit);
  });

  await check('(ma-l) a solve the engine found no week for (INFEASIBLE) keeps no answer: there is nothing there to write', async () => {
    const w = await plant('p');
    engine.behaviour = 'infeasible';
    const job = await run(w);
    engine.behaviour = 'places';
    assert.deepEqual([job.status, job.solverStatus, job.answerKept], ['SUCCEEDED', 'INFEASIBLE', false], JSON.stringify(job));
    const row = await rowOf(job.id);
    assert.deepEqual([row.kept, row.storedAt], [false, null]);
  });

  await check('(ma-m) in Utkast too: the answer written is the week an uninterrupted run wrote, and a school that has changed its mode since is told so and keeps the answer', async () => {
    const draftTwin = await plant('q', 'DRAFT');
    const done = await run(draftTwin);
    assert.equal(done.status, 'SUCCEEDED', JSON.stringify(done));
    const draftFacit = await weekOf(draftTwin.school);
    assert.equal((draftFacit['lessons'] ?? []).length, 9);
    const { w, job } = await interrupted('r', /INSERT INTO "public"\."MasterLessons"/, 'in Utkast', 'DRAFT');
    assert.equal(job.errorCode, 'ENGINE_ANSWER_KEPT', JSON.stringify(job));
    // The school goes back to Direkt before the click: the answer was solved for a week that stays in Utkast.
    await owner.query(`UPDATE "PublicationSettings" SET "publishMode" = 'DIRECT' WHERE "schoolId" = $1`, [w.school]);
    await refusedWith(candidates.applyKeptAnswer(job.id, w.admin), 409, 'PUBLISH_MODE_CHANGED');
    assert.equal((await rowOf(job.id)).kept, true);
    assert.equal(((await weekOf(w.school))['lessons'] ?? []).length, 1);
    await owner.query(`UPDATE "PublicationSettings" SET "publishMode" = 'DRAFT' WHERE "schoolId" = $1`, [w.school]);
    const written = await candidates.applyKeptAnswer(job.id, w.admin);
    assert.equal(written.lessonsCreated, 8);
    assert.deepEqual(await weekOf(w.school), draftFacit, 'Utkast: the answer written is not the week the uninterrupted run wrote');
  });

  // -------------------------------------------------------------------------------------------------
  // The row a run leaves (g635 F1, g635b): a run written from its kept answer leaves the row an uninterrupted run of a twin school leaves, column by column
  // -------------------------------------------------------------------------------------------------

  /** A twin school, its run (an uninterrupted one, or one whose write is ended and then written by "Skriv in det"), and the run's row and the view of it with the school's own ids named. */
  const rowTwin = async (letter: string, interrupt: boolean, setup: { world?: (w: World) => Promise<void>; start?: (w: World) => Promise<{ source: 'CURRENT' | 'VERSION'; versionId?: string }>; engine?: Behaviour }) => {
    const w = await plant(letter);
    await setup.world?.(w);
    let startFrom: { source: 'CURRENT' | 'VERSION'; versionId?: string } | undefined;
    if (setup.start) {
      assert.equal((await run(w)).status, 'SUCCEEDED', 'the run before the one asked to start from it');
      startFrom = await setup.start(w);
    }
    if (setup.engine) engine.behaviour = setup.engine;
    if (interrupt) {
      fault = {
        match: /INSERT INTO "public"\."MasterLessons"/,
        fired: 0,
        end: async (pid) => {
          await owner.query(`SELECT pg_terminate_backend($1)`, [pid]);
          for (let tries = 0; ; tries++) {
            const { rowCount } = await owner.query(`SELECT 1 FROM pg_stat_activity WHERE pid = $1`, [pid]);
            if (rowCount === 0) return;
            assert.ok(tries < 1000, `backend ${pid} did not go`);
            await sleep(10);
          }
        },
      };
    }
    const job = await finished((await jobs.start(w.year, w.admin, undefined, undefined, startFrom as never)).jobId, w.admin);
    engine.behaviour = 'places';
    if (interrupt) {
      assert.equal((fault as { fired: number } | null)?.fired, 1, 'the write was not ended');
      fault = null;
      assert.equal(job.errorCode, 'ENGINE_ANSWER_KEPT', JSON.stringify(job));
      await candidates.applyKeptAnswer(job.id, w.admin);
    } else {
      assert.equal(job.status, 'SUCCEEDED', JSON.stringify(job));
    }
    const named = new Map((await all<{ id: string; firstName: string }>(`SELECT id, "firstName" FROM "Users" WHERE "schoolId" = $1`, [w.school])).map((user) => [user.id, `<${user.firstName}>`]));
    const plain = (value: unknown, drop: readonly string[]): unknown => {
      let text = JSON.stringify(value, (key, v) => (drop.includes(key) ? undefined : v));
      for (const [id, name] of named) text = text.split(id).join(name);
      return JSON.parse(text);
    };
    const stored = await one<{ r: Record<string, unknown>; finished: boolean }>(
      `SELECT to_jsonb(j) - ARRAY['id','schoolId','academicYearId','actorId','createdAt','claimedBy','heartbeatAt','leaseUntil','finishedAt'] AS r, ("finishedAt" IS NOT NULL) AS finished FROM "OptimizationJobs" j WHERE id = $1`,
      [job.id],
    );
    assert.equal(stored.finished, true, 'the run has no finishedAt');
    return { w, row: plain(stored.r, []), view: plain(await jobs.get(job.id, w.admin), ['id', 'createdAt', 'finishedAt']), week: await weekOf(w.school) };
  };
  const sameRow = async (label: string, setup: Parameters<typeof rowTwin>[2], more?: (facit: Awaited<ReturnType<typeof rowTwin>>) => void) => {
    const facit = await rowTwin(`${label}u`, false, setup);
    const kept = await rowTwin(`${label}k`, true, setup);
    assert.deepEqual(kept.row, facit.row, `${label}: the row of a run written from its kept answer is not the row of an uninterrupted run`);
    assert.deepEqual(kept.view, facit.view, `${label}: the view of a run written from its kept answer is not the view of an uninterrupted run`);
    assert.deepEqual(kept.week, facit.week, `${label}: the weeks differ`);
    more?.(facit);
  };
  const teachersOf = async (w: World) => all<{ id: string }>(`SELECT id FROM "Users" WHERE "schoolId" = $1 AND role = 'TEACHER' ORDER BY "firstName"`, [w.school]);

  await check('(ma-p) a run written from its kept answer leaves the row an uninterrupted run leaves: the same columns, the same view', async () => {
    await sameRow('pa', {}, (facit) => {
      const row = facit.row as { conflicts: unknown; notes: unknown; startedFrom: unknown };
      assert.deepEqual([row.conflicts, row.notes, row.startedFrom], [[], null, null]);
    });
  });
  await check('(ma-p2) the wishes the written week does not keep (a free day, a limit on teaching in a row) are said as the uninterrupted run says them', async () => {
    await sameRow(
      'pb',
      {
        world: async (w) => {
          const [t1, t2] = await teachersOf(w);
          await owner.query(`INSERT INTO "TeacherWorkRules" ("schoolId", "userId", "preferredFreeDayOfWeek", "updatedAt") VALUES ($1, $2, 1, now()), ($1, $3, 5, now())`, [w.school, t1!.id, t2!.id]);
          await owner.query(
            `INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "generatorKeepsConsecutiveTeaching", "updatedAt") VALUES ($1, false, '11:00', '13:00', 30, true, now())`,
            [w.school],
          );
          await owner.query(
            `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "maxConsecutiveTeachingMinutes", "consecutiveBreakMinutes", "updatedAt") VALUES ($1, $2, $3, 100, 30, 5, now()), ($1, $4, $3, 100, 40, 10, now())`,
            [w.school, t1!.id, w.year, t2!.id],
          );
          // A lesson by hand of the second teacher on the day she wishes free: the generator cannot move it, and the timetable the write leaves holds it (the kept half of the timetable the wishes are read against).
          await owner.query(
            `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isGenerated", "updatedAt")
             SELECT $1, $2, (SELECT id FROM "Subjects" WHERE "schoolId" = $1 ORDER BY name LIMIT 1), (SELECT id FROM "StudentGroups" WHERE "schoolId" = $1 ORDER BY name LIMIT 1), $3, 5, '10:00', '11:00', false, now()`,
            [w.school, w.year, t2!.id],
          );
        },
      },
      (facit) => {
        const notes = (facit.row as { notes: Array<{ code: string }> | null }).notes ?? [];
        assert.deepEqual(
          notes.map((note) => note.code).sort(),
          ['TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT', 'TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT', 'TEACHER_FREE_DAY_WISH_NOT_KEPT', 'TEACHER_FREE_DAY_WISH_NOT_KEPT'],
        );
      },
    );
  });
  await check('(ma-p3) a run that started from the school\'s schedule says what it did with it, as the uninterrupted run does: the source, the saved version\'s name, the counts', async () => {
    await sameRow('pc', { start: async () => ({ source: 'CURRENT' }) }, (facit) => {
      assert.deepEqual((facit.row as { startedFrom: unknown }).startedFrom, { source: 'CURRENT', versionName: null, engine: 'USED', offered: 8, used: 8, held: 8, moved: 0, laid: 0, dropped: {} });
    });
    await sameRow(
      'pd',
      { start: async (w) => ({ source: 'VERSION', versionId: (await versions.create(w.year, 'Höstterminens schema', w.admin)).id }) },
      (facit) => assert.equal((facit.row as { startedFrom: { versionName: string } }).startedFrom.versionName, 'Höstterminens schema'),
    );
  });
  await check('(ma-p5) an engine older than the start it was asked to take lays the week from nothing, and the run says so, as the uninterrupted run does', async () => {
    await sameRow('pf', { start: async () => ({ source: 'CURRENT' }), engine: 'older-than-start' }, (facit) => {
      const start = (facit.row as { startedFrom: { engine: string; used: number; held: number | null } }).startedFrom;
      assert.deepEqual([start.engine, start.used, start.held], ['OLDER', 0, null]);
    });
  });
  await check('(ma-q) a week with a förläggning written as the run\'s own locked lesson: the run says it generated the lessons the engine placed, as the uninterrupted run does, though the write created one more', async () => {
    await sameRow(
      'pg',
      {
        world: async (w) => {
          const room = await one<{ id: string }>(`SELECT id FROM "Rooms" WHERE "schoolId" = $1 ORDER BY capacity, name LIMIT 1`, [w.school]);
          await owner.query(
            `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt") VALUES ($1, $2, 4, '10:00', 60, $3, now())`,
            [w.school, w.requirements[0], room.id],
          );
        },
      },
      (facit) => assert.equal((facit.row as { lessonsGenerated: number }).lessonsGenerated, 7, 'seven placed by the engine, the eighth is the förläggning'),
    );
  });
  await check('(ma-p4) a wish changed since the engine answered is a school that changed: the answer is refused, so its notes cannot be read against another school\'s wishes', async () => {
    const wishWorld = async (w: World) => {
      const [t1] = await teachersOf(w);
      await owner.query(`INSERT INTO "TeacherWorkRules" ("schoolId", "userId", "preferredFreeDayOfWeek", "updatedAt") VALUES ($1, $2, 1, now())`, [w.school, t1!.id]);
    };
    const { w, job } = await (async () => {
      const w = await plant('pe');
      await wishWorld(w);
      fault = {
        match: /INSERT INTO "public"\."MasterLessons"/,
        fired: 0,
        end: async (pid) => {
          await owner.query(`SELECT pg_terminate_backend($1)`, [pid]);
          for (let tries = 0; ; tries++) {
            const { rowCount } = await owner.query(`SELECT 1 FROM pg_stat_activity WHERE pid = $1`, [pid]);
            if (rowCount === 0) return;
            assert.ok(tries < 1000, `backend ${pid} did not go`);
            await sleep(10);
          }
        },
      };
      const job = await run(w);
      fault = null;
      assert.equal(job.errorCode, 'ENGINE_ANSWER_KEPT', JSON.stringify(job));
      return { w, job };
    })();
    await owner.query(`UPDATE "TeacherWorkRules" SET "preferredFreeDayOfWeek" = 2 WHERE "schoolId" = $1`, [w.school]);
    await refusedWith(candidates.applyKeptAnswer(job.id, w.admin), 409, 'KEPT_ANSWER_STALE');
    assert.equal((await rowOf(job.id)).kept, false);
  });

  // -------------------------------------------------------------------------------------------------
  // Direkt (g502 L-7): a Generera, "Skriv in det" and a salsoptimering reach published lessons, and the school is asked first
  // -------------------------------------------------------------------------------------------------

  const publications = new PublicationsService(api, new CalendarService(api), new TimplanCoverageService(api), new StaffingLoadService(api), silent, realtime, versions);
  const reach = new DirectReachService(api);
  const publish = (w: World) => publications.legacyPublish({ academicYearId: w.year, fromDate: '2095-08-15' }, w.admin);
  const calendarRows = async (w: World) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "CalendarLessons" WHERE "schoolId" = $1`, [w.school])).n;
  const lessonIds = async (w: World) => (await all<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "schoolId" = $1 ORDER BY id`, [w.school])).map((row) => row.id);
  const jobsMade = async (w: World) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "OptimizationJobs" WHERE "schoolId" = $1`, [w.school])).n;
  const PERIOD = { validFrom: '2095-08-15', validTo: '2096-06-10' };

  await check('(ma-r) Direkt: a school that has published and not answered is refused at the click, before the engine, with nothing changed; after the answer the run goes and takes the published lessons it replaces off the calendar', async () => {
    const w = await plant('v');
    assert.equal((await run(w)).status, 'SUCCEEDED');
    await publish(w);
    const [rows, masters, made, calls] = [await calendarRows(w), await lessonIds(w), await jobsMade(w), engine.calls];
    assert.ok(rows > 0, 'the publication wrote calendar rows');
    const refusal = await refusedWith(jobs.start(w.year, w.admin), 409, 'DIRECT_REACH_UNANSWERED');
    assert.deepEqual(refusal.params, PERIOD);
    assert.deepEqual([await calendarRows(w), await lessonIds(w), await jobsMade(w), engine.calls], [rows, masters, made, calls]);
    await reach.acknowledge(w.admin, w.year);
    assert.equal((await run(w)).status, 'SUCCEEDED');
    assert.ok((await calendarRows(w)) < rows, 'the published lessons of the replaced ones are gone');
  });

  await check('(ma-s) a publication made while the engine solves is asked about by the write: the run keeps its answer with nothing changed, "Skriv in det" is refused until the school has answered, and then writes', async () => {
    const w = await plant('w');
    assert.equal((await run(w)).status, 'SUCCEEDED');
    let arrive!: () => void;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    engine.behaviour = { gate, arrived: arrive };
    const started = await jobs.start(w.year, w.admin);
    await arrived;
    engine.behaviour = 'places';
    await publish(w);
    const [rows, masters] = [await calendarRows(w), await lessonIds(w)];
    open();
    const job = await finished(started.jobId, w.admin);
    assert.deepEqual([job.status, job.errorCode, job.errorParams?.['cause'], job.answerKept], ['FAILED', 'ENGINE_ANSWER_KEPT', 'DIRECT_REACH_UNANSWERED', true], JSON.stringify(job));
    assert.deepEqual([await calendarRows(w), await lessonIds(w)], [rows, masters]);
    await refusedWith(candidates.applyKeptAnswer(job.id, w.admin), 409, 'DIRECT_REACH_UNANSWERED');
    assert.equal((await rowOf(job.id)).kept, true, 'the answer is still there to be written');
    assert.deepEqual([await calendarRows(w), await lessonIds(w)], [rows, masters]);
    await reach.acknowledge(w.admin, w.year);
    assert.equal((await candidates.applyKeptAnswer(job.id, w.admin)).lessonsCreated, 8);
    assert.ok((await calendarRows(w)) < rows);
  });

  await check('(ma-t) a salsoptimering that gives a published lesson another room is refused whole before the school has answered, the safety version with it, and goes after', async () => {
    const w = await plant('y');
    assert.equal((await run(w)).status, 'SUCCEEDED');
    await publish(w);
    // The rooms' engine says nothing moves: what is applied is the move below, against the basis the proposal is read on.
    const walking = { before: { roomChanges: 0, floorChanges: 0, buildingChanges: 0 }, after: { roomChanges: 0, floorChanges: 0, buildingChanges: 0 } };
    const still = {
      post: (_url: string, body: { requestId: string }) =>
        from(Promise.resolve({ data: { requestId: body.requestId, status: 'OPTIMAL', changes: [], teachers: walking, groups: walking, missedWishes: { before: 0, after: 0 }, walkers: [], frozenLessonIds: [] } })),
    };
    const roomProxy = new OptimizationProxyService(api, still as never, { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 120_000 }) } as never, masters);
    // The real notices, so that what the families are told is counted in the database.
    const rooms = new RoomOptimizationService(api, roomProxy, versions, realtime, new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: () => undefined } as never));
    const moved = await one<{ id: string; from: string; to: string }>(
      `SELECT m.id, m."roomId" AS "from", r.id AS "to" FROM "MasterLessons" m JOIN "Rooms" r ON r."schoolId" = m."schoolId" AND r.name = 'MSV sal 32'
        WHERE m."schoolId" = $1 AND m."startTime" = '08:00' AND m."dayOfWeek" = 1 AND m."roomId" <> r.id ORDER BY m.id LIMIT 1`,
      [w.school],
    );
    // A second lesson of the same class, in another slot, that goes to the same room: a person whose two lessons move is told once.
    const second = await one<{ id: string; from: string }>(
      `SELECT m2.id, m2."roomId" AS "from" FROM "MasterLessons" m2 JOIN "MasterLessons" m ON m.id = $1
        WHERE m2."studentGroupId" = m."studentGroupId" AND m2.id <> m.id AND m2."roomId" IS NOT NULL AND m2."roomId" <> $2
          AND NOT (m2."dayOfWeek" = m."dayOfWeek" AND m2."startTime" < m."endTime" AND m2."endTime" > m."startTime")
          AND NOT EXISTS (SELECT 1 FROM "MasterLessons" x WHERE x."roomId" = $2 AND x."dayOfWeek" = m2."dayOfWeek" AND x."startTime" < m2."endTime" AND x."endTime" > m2."startTime")
        ORDER BY m2.id LIMIT 1`,
      [moved.id, moved.to],
    );
    assert.ok(second, 'the class has a second lesson that can go to the same room');
    const { basis } = await rooms.propose({ academicYearId: w.year, walkers: 'TEACHERS' } as never, w.admin);
    const body = {
      academicYearId: w.year,
      basis,
      changes: [
        { lessonId: moved.id, fromRoomId: moved.from, toRoomId: moved.to },
        { lessonId: second.id, fromRoomId: second.from, toRoomId: moved.to },
      ],
    };
    const state = async () => [
      (await one<{ room: string }>(`SELECT "roomId" AS room FROM "MasterLessons" WHERE id = $1`, [moved.id])).room,
      (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "CalendarLessons" WHERE "masterLessonId" = $1 AND "roomId" = $2`, [moved.id, moved.to])).n,
      (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ScheduleVersions" WHERE "schoolId" = $1`, [w.school])).n,
    ];
    // The families: the lessons' teachers are told too (teacher-notices.ts) and are not counted here.
    const told = async () =>
      (await all<{ userId: string }>(`SELECT n."userId" FROM "Notifications" n JOIN "Users" u ON u.id = n."userId" WHERE n."schoolId" = $1 AND n.type = 'SCHEDULE_CHANGED' AND u.role <> 'TEACHER'`, [w.school])).map((row) => row.userId).sort();
    const inTheLesson = (
      await all<{ id: string }>(`SELECT u.id FROM "Users" u JOIN "MasterLessons" m ON m."studentGroupId" = u."studentGroupId" WHERE m.id = $1 AND u.role = 'STUDENT'`, [moved.id])
    ).map((row) => row.id);
    // One guardian of every pupil of the class: told once, and not once per pupil or per lesson.
    const guardian = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES ($1, $2, 'MSVguardian', 'MSVsvar', 'GUARDIAN', $3, true, now()) RETURNING id`,
      [w.school, `${MARKER}-y-guardian@example.invalid`, randomUUID()],
    );
    for (const pupil of inTheLesson) await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [w.school, guardian.id, pupil]);
    const before = await state();
    const toldBefore = await told();
    await refusedWith(rooms.apply(body, w.admin), 409, 'DIRECT_REACH_UNANSWERED');
    assert.deepEqual(await state(), before, 'the room, the calendar and the versions are as they were');
    assert.deepEqual(await told(), toldBefore, 'a no tells nobody');
    await reach.acknowledge(w.admin, w.year);
    const done = await rooms.apply(body, w.admin);
    assert.ok(done.calendarUpdated > 0, 'published lessons took the new room');
    assert.ok(inTheLesson.length > 0);
    assert.deepEqual(await told(), [...toldBefore, ...inTheLesson, guardian.id].sort(), 'after the answer the pupils of the moved lessons and their guardian are told, once each, though two of their lessons moved');
  });

  await check('(ma-u) a schemaförslag applied in Direkt before the school has answered is refused whole (calendar, lessons, versions and log as they were), and goes after', async () => {
    const w = await plant('z');
    assert.equal((await run(w)).status, 'SUCCEEDED');
    await publish(w);
    const { runId } = await candidates.start({ academicYearId: w.year, count: 2 }, w.admin);
    for (let tries = 0; candidates.running.includes(runId); tries++) {
      assert.ok(tries < 6000, 'the candidate run never ended');
      await sleep(20);
    }
    const chosen = (await all<{ id: string }>(`SELECT id FROM "ScheduleCandidates" WHERE "runId" = $1 AND "solverStatus" IN ('OPTIMAL', 'FEASIBLE') ORDER BY ordinal`, [runId]))[0];
    assert.ok(chosen, 'the run made a candidate that can be applied');
    const state = async () => [
      await calendarRows(w),
      (await lessonIds(w)).join(','),
      (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ScheduleVersions" WHERE "schoolId" = $1`, [w.school])).n,
      (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ScheduleChangeLogs" WHERE "schoolId" = $1`, [w.school])).n,
      (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "ScheduleCandidateRuns" WHERE "schoolId" = $1 AND ("appliedAt" IS NOT NULL OR status = 'CANCELLING')`, [w.school])).n,
    ];
    const before = await state();
    const refusal = await refusedWith(candidates.apply(chosen.id, 'DIRECT', w.admin), 409, 'DIRECT_REACH_UNANSWERED');
    assert.deepEqual(refusal.params, PERIOD);
    assert.deepEqual(await state(), before, 'a no leaves nothing behind');
    await reach.acknowledge(w.admin, w.year);
    assert.ok((await candidates.apply(chosen.id, 'DIRECT', w.admin)).lessonsCreated > 0);
    assert.ok((await calendarRows(w)) < (before[0] as number), 'the published lessons it replaces are gone');
  });

  await check('(ma-v) a write whose COMMIT waits past the 5 s for the year\'s lessons lock writes nothing: the call is 409 SCHEDULE_BUSY and not a 500, and a run as a job keeps its answer', async () => {
    const w = await plant('vv');
    const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
    await holder.connect();
    try {
      // What somebody confirming lessons of the year holds: the rule against a double booking takes it at COMMIT (ML409).
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended('MasterLessons:' || $1::text, 0))`, [w.year]);
      await refusedWith(proxy.triggerScheduling(w.year, w.admin), 409, 'SCHEDULE_BUSY');
      assert.equal((await weekOf(w.school))['lessons']!.length, 1, 'the refused call wrote');
      const job = await run(w);
      assert.deepEqual([job.status, job.errorCode, job.errorParams?.['cause'], job.answerKept], ['FAILED', 'ENGINE_ANSWER_KEPT', 'SCHEDULE_BUSY', true], JSON.stringify(job));
      await holder.query('ROLLBACK');
      assert.equal((await candidates.applyKeptAnswer(job.id, w.admin)).lessonsCreated, 8);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
  });

  await sweepSchools();
  void Prisma;
}

// ---------------------------------------------------------------------------
// Alone
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  let failed = false;
  try {
    await motornsSvarChecks(owner, api, async (name, body) => {
      try {
        await body();
        console.log(`  ok  ${name}`);
      } catch (error) {
        failed = true;
        console.error(`  FAIL  ${name}`);
        throw error;
      }
    });
  } finally {
    prototype.query = realQuery;
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]).catch(() => undefined);
    await owner.end();
    await api.$disconnect();
  }
  if (failed) process.exit(1);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
