/**
 * Vad det kostar att spara motorns svar före skrivningen (E9, omgång 15, beslutet ~06:55; OptimizationJobs.answer): storleken på svaret, den korta transaktionen som sparar det, och vad
 * "Skriv in det" kostar för en lektionsmängd av en skolas storlek, mot en riktig databas som API-rollen genom de riktiga tjänsterna med motorn ersatt vid HttpService.
 *
 *   CLASSES=60 LATENCY_MS=17 \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5472/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5472/schemapro' \
 *   npx ts-node --transpile-only scripts/bench/motorns-svar-measure.ts
 *
 * Skolan: `CLASSES` klasser med 25 lektioner i veckan var (fem ämnen om fem lektioner, en egen lärare per klass så att ingenting krockar och inga rum, ty det som mäts är svaret och dess
 * sparande och inte lösningen). Motorn svarar direkt med exakt det som begärts. `LATENCY_MS` håller varje sats så länge som en anslutning till en databas på annan maskin gör (Railway: 17 ms);
 * utan den mäts databasen som den står.
 *
 * Tre körningar av samma skola: (1) som den är, med svaret sparat före skrivningen; (2) utan att svaret sparas (proxyns `keepAnswer` ersatt av en tom); (3) skrivningen dödad sist före att svaret
 * tas bort och sedan "Skriv in det". Skriver ut storleken i byte (`octet_length("answer"::text)`, det som kontrollen på 2 MiB mäter), satserna och tiden för att spara svaret, tillägget till
 * skrivningen, och tiden för hela körningen i de tre fallen. Dess egen skola (slug bench-motorns-svar), borttagen före och efter.
 */
import { randomUUID } from 'node:crypto';
import { loadavg } from 'node:os';
import { AxiosError } from 'axios';
import { Client } from 'pg';
import { from } from 'rxjs';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { PrismaService } from '../../src/database/prisma.service';
import type { NotificationsService } from '../../src/notifications/notifications.service';
import { OptimizationJobsService } from '../../src/optimization/optimization-jobs.service';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { ScheduleCandidatesService } from '../../src/optimization/schedule-candidates.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';

const classes = Number(process.env['CLASSES'] ?? '60');
const latencyMs = Number(process.env['LATENCY_MS'] ?? '0');
const SLUG = 'bench-motorns-svar';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface EngineBody {
  requestId: string;
  requirements: Array<{ id: string; studentGroupId: string; lessonsPerWeek: number; minutesPerLesson: number }>;
}
/** A row of the day by the length of the lesson (five lengths, five rows), so that nothing of a class meets anything else of it. */
const ROW_OF: Record<number, string> = { 40: '08:00:00', 45: '09:00:00', 50: '10:00:00', 55: '13:00:00', 60: '14:00:00' };
const clockPlus = (clock: string, minutes: number): string => {
  const [h, m] = clock.split(':').map(Number);
  const total = h! * 60 + m! + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}:00`;
};
const engineHttp = {
  post: (_url: string, body: EngineBody) => {
    const lessons = body.requirements.flatMap((requirement) =>
      Array.from({ length: requirement.lessonsPerWeek }, (_, k) => ({
        requirementId: requirement.id,
        roomId: null,
        dayOfWeek: k + 1,
        startTime: ROW_OF[requirement.minutesPerLesson]!,
        endTime: clockPlus(ROW_OF[requirement.minutesPerLesson]!, requirement.minutesPerLesson),
      })),
    );
    const groups = [...new Set(body.requirements.map((requirement) => requirement.studentGroupId))];
    return from(
      Promise.resolve({
        data: {
          requestId: body.requestId,
          status: 'OPTIMAL',
          lessons,
          lunches: groups.map((studentGroupId) => ({ studentGroupId, dayOfWeek: 1, startTime: '11:30:00', endTime: '12:00:00' })),
          conflicts: null,
        },
      }),
    );
  },
};

// The statements the client sends, each held `latencyMs` before it goes, and counted and timed while a phase is open.
const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => Promise<unknown> };
const realQuery = prototype.query;
let phase: { sent: Array<{ text: string; ms: number }> } | null = null;
let killAt: { match: RegExp; end: (pid: number) => Promise<void>; done: boolean } | null = null;
const textOf = (args: unknown[]): string => (typeof args[0] === 'string' ? args[0] : ((args[0] as { text?: string } | undefined)?.text ?? ''));
prototype.query = async function (this: Client & { processID?: number }, ...args: unknown[]) {
  const text = textOf(args);
  if (killAt && !killAt.done && killAt.match.test(text) && typeof this.processID === 'number') {
    killAt.done = true;
    await killAt.end(this.processID);
  }
  if (latencyMs > 0) await sleep(latencyMs);
  const began = performance.now();
  try {
    return await realQuery.apply(this, args);
  } finally {
    phase?.sent.push({ text: text.replace(/\s+/g, ' ').trim().slice(0, 100), ms: performance.now() - began });
  }
};

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const sweep = () => owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
  await sweep();
  try {
    const s = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
    const year = (
      await one<{ id: string }>(`INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES ($1, 'bench 2095/96', '2095-08-15', '2096-06-10', true, now()) RETURNING id`, [s])
    ).id;
    const authId = randomUUID();
    const adminRow = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES ($1, 'bench-admin@example.invalid', 'Admin', 'Bench', 'SCHOOL_ADMIN', 'FULL', $2, true, now()) RETURNING id`,
      [s, authId],
    );
    await owner.query(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") SELECT $1, $2, 'K' || g, 'CLASS', 4 + (g % 6), now() FROM generate_series(1, $3) g`, [s, year, classes]);
    await owner.query(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") SELECT $1, 'Ä' || g, now() FROM generate_series(1, 5) g`, [s]);
    await owner.query(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") SELECT $1, 'bench-t' || g || '@example.invalid', 'L' || g, 'Bench', 'TEACHER', gen_random_uuid(), true, now() FROM generate_series(1, $2) g`,
      [s, classes],
    );
    // Five subjects of five lessons a week, of five lengths: 25 lessons a class, a teacher of its own.
    await owner.query(
      `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "updatedAt")
       SELECT $1, $2, sub.id, g.id, t.id, 5, 40 + 5 * (substr(sub.name, 2)::int - 1), now()
         FROM "StudentGroups" g
         JOIN "Subjects" sub ON sub."schoolId" = $1
         JOIN "Users" t ON t."schoolId" = $1 AND t."firstName" = 'L' || substr(g.name, 2)
        WHERE g."schoolId" = $1`,
      [s, year],
    );
    await owner.query('ANALYZE');
    const admin = { authId, userId: adminRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' } as AuthenticatedUser;

    const proxy = new OptimizationProxyService(api, engineHttp as never, { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 600_000 }) } as never);
    const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined } as unknown as RealtimeService;
    const silent = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => undefined } as unknown as NotificationsService;
    const candidates = new ScheduleCandidatesService(
      api,
      proxy,
      new ScheduleVersionsService(api, silent as never),
      realtime,
      { get: (key: string) => (key === 'candidates' ? { maxSeconds: 30, runsMax: 2, solverWorkers: 4, background: false } : undefined) } as never,
    );
    const jobs = new OptimizationJobsService(proxy, api);
    const finished = async (jobId: string) => {
      for (;;) {
        const job = await jobs.get(jobId, admin);
        if (job.status !== 'PENDING' && job.status !== 'RUNNING') return job;
        await sleep(50);
      }
    };

    const internals = proxy as unknown as { keepAnswer: (...args: unknown[]) => Promise<void> };
    const realKeep = internals.keepAnswer.bind(proxy);
    let keptBytes = 0;
    let keep: { ms: number; statements: number; stored: number } | null = null;
    internals.keepAnswer = async (...args: unknown[]) => {
      const before = phase;
      phase = { sent: [] };
      const began = performance.now();
      await realKeep(...args);
      keep = { ms: performance.now() - began, statements: phase.sent.length, stored: phase.sent.filter((entry) => /UPDATE "OptimizationJobs" SET "answer"/.test(entry.text)).reduce((sum, entry) => sum + entry.ms, 0) };
      phase = before;
      keptBytes = Number((await owner.query<{ n: string }>(`SELECT octet_length("answer"::text) AS n FROM "OptimizationJobs" WHERE "schoolId" = $1 AND "answer" IS NOT NULL`, [s])).rows[0]?.n ?? 0);
    };

    const timed = async <T>(work: () => Promise<T>): Promise<{ result: T; ms: number; sent: Array<{ text: string; ms: number }> }> => {
      phase = { sent: [] };
      const began = performance.now();
      const result = await work();
      const ms = performance.now() - began;
      const sent = phase.sent;
      phase = null;
      return { result, ms, sent };
    };
    const lessonCount = async () => Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "schoolId" = $1`, [s])).rows[0]!.n);
    const clearMs = (sent: Array<{ text: string; ms: number }>) => sent.filter((entry) => /"answer" = NULL, "answerStoredAt" = NULL/.test(entry.text)).reduce((sum, entry) => sum + entry.ms, 0);

    console.log(`  ${classes} classes, ${classes * 25} lessons a week, ${latencyMs} ms held per statement, load ${loadavg()[0]!.toFixed(1)}`);

    // (1) as it is
    const withKeep = await timed(async () => finished((await jobs.start(year, admin)).jobId));
    console.log(`  (1) run, answer kept first: ${(withKeep.ms / 1000).toFixed(1)} s, ${withKeep.result.status}, ${await lessonCount()} lessons`);
    const kept = keep as unknown as { ms: number; statements: number; stored: number };
    console.log(
      `      the answer: ${keptBytes} bytes (${((keptBytes / 2097152) * 100).toFixed(1)} % of the 2 MiB limit); stored in ${kept.statements} statements, ${kept.ms.toFixed(0)} ms in all, the UPDATE of the row ${kept.stored.toFixed(0)} ms; ` +
        `the write's own clearing of it ${clearMs(withKeep.sent).toFixed(0)} ms`,
    );

    // (2) without keeping
    internals.keepAnswer = async () => undefined;
    const without = await timed(async () => finished((await jobs.start(year, admin)).jobId));
    console.log(`  (2) run, no answer kept: ${(without.ms / 1000).toFixed(1)} s, ${without.result.status}; the answer kept costs ${(withKeep.ms - without.ms).toFixed(0)} ms of the run (one measurement each: host noise is of that order)`);

    // (3) the write killed last, then "Skriv in det"
    internals.keepAnswer = async (...args: unknown[]) => {
      await realKeep(...args);
    };
    killAt = {
      match: /UPDATE "OptimizationJobs" SET "answer" = NULL, "answerStoredAt" = NULL WHERE "id"/,
      done: false,
      end: async (pid) => {
        await owner.query(`SELECT pg_terminate_backend($1)`, [pid]);
        for (let tries = 0; tries < 1000; tries++) {
          if ((await owner.query(`SELECT 1 FROM pg_stat_activity WHERE pid = $1`, [pid])).rowCount === 0) return;
          await sleep(10);
        }
      },
    };
    const killed = await finished((await jobs.start(year, admin)).jobId);
    killAt = null;
    console.log(`  (3) write killed before it cleared the answer: ${killed.status} ${killed.errorCode}, ${await lessonCount()} lessons stand (the week before the run)`);
    const applied = await timed(() => candidates.applyKeptAnswer(killed.id, admin));
    console.log(`      "Skriv in det": ${(applied.ms / 1000).toFixed(1)} s, ${applied.result.lessonsCreated} lessons written, ${await lessonCount()} stand, ${applied.sent.length} statements`);
    void AxiosError;
  } finally {
    prototype.query = realQuery;
    await sweep().catch(() => undefined);
    await owner.end();
    await api.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
