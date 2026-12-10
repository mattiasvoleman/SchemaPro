/**
 * Växlingstiden (F1), mot Postgres och med den RIKTIGA motorn: en skola vars ramtid har 5 minuter mellan lektionerna lägger sitt schema med brickorna, och det brädet lade går att ge motorn tillbaka.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5599/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5599/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8941 AI_ENGINE_API_KEY=<motorns API_KEY> AI_ENGINE_TIMEOUT_MS=120000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-vaxlingstid.ts
 *
 * Utan motor (PROBE_NO_ENGINE=1, eller utan AI_ENGINE_URL) hoppas steget som frågar motorn över. Inte i CI (Database-jobbet har ingen motor).
 *
 *   (vx-a) *Lägg det som går* lägger skolans klassveckor och *Ta in* tar dem in: ingen lärare eller klass har två lektioner närmare än 5 minuter (en sal har ingen växlingstid: motorn lägger inget kring en sal), och ingen överlappar;
 *   (vx-b) en handflytt som lägger en lärares lektion rygg i rygg med en annan nekas, MASTER_LESSON_REFUSED med skälet CHANGEOVER, vems minuter och hur många, och inget skrivs;
 *   (vx-c) motorn: veckan som brädet lade räknas som genererad (olåst, så att den går som `pinnedLessons`; brickornas egna lås jämför motorn inte sinsemellan), fyra
 *          lektioner tas ut och *Fråga motorn* lägger dem igen: inte "bevisat omöjligt". Motorn håller alltså samma regel mellan de lektioner brädet lade.
 *
 * Ett steg som faller skriver sin FAIL-rad och körningen går vidare. Utgångskoden är 1 för varje FAIL.
 */
import { strict as assert } from 'node:assert';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { seedHogstadium } from '../fixtures/hogstadium-week';

const SLUG = 'probe-vaxlingstid';
const CORRIDOR = 5;
const ENGINE = process.env['PROBE_NO_ENGINE'] !== '1' && Boolean(process.env['AI_ENGINE_URL'] && process.env['AI_ENGINE_API_KEY']);
process.env['AI_ENGINE_URL'] ??= 'http://127.0.0.1:1';
process.env['AI_ENGINE_API_KEY'] ??= 'test-key-not-used-by-this-probe';
let failures = 0;

function summarise(error: unknown): string {
  if (error instanceof HttpException) return `${error.name} ${error.getStatus()} ${JSON.stringify(error.getResponse())}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

async function check(label: string, needsEngine: boolean, body: () => Promise<void>): Promise<void> {
  if (needsEngine && !ENGINE) {
    console.log(`skip ${label} (ingen motor)`);
    return;
  }
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${summarise(error).replace(/\n/g, '\n     ')}`);
  }
}

/** Pairs of one day that share a teacher or a class (a room has no corridor) and stand closer than the corridor, or overlap: the count of what the engine would refuse. */
const tooClose = `
  SELECT count(*)::int AS n FROM "MasterLessons" a JOIN "MasterLessons" b
    ON a."academicYearId" = b."academicYearId" AND a."dayOfWeek" = b."dayOfWeek" AND a.id < b.id
   AND (a."teacherId" = b."teacherId" OR a."studentGroupId" = b."studentGroupId")
 WHERE a."academicYearId" = $1 AND NOT a."isParked" AND NOT b."isParked"
   AND a."startTime" < (b."endTime" + make_interval(mins => $2)) AND b."startTime" < (a."endTime" + make_interval(mins => $2))`;

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  try {
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]);
    process.env['NODE_ENV'] ??= 'test';
    process.env['JWT_SECRET'] ??= 'probe-secret-not-used-by-anything-here';
    process.env['JWT_ISSUER'] ??= 'https://probe.invalid/auth/v1';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const { Role } = await import('../../src/auth/enums/role.enum');
    const { AskEngineService } = await import('../../src/board-fill/ask-engine.service');
    const { BoardFillService } = await import('../../src/board-fill/board-fill.service');
    const { MasterLessonsService } = await import('../../src/calendar/master-lessons.service');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      const ask = app.get(AskEngineService, { strict: false });
      const fill = app.get(BoardFillService, { strict: false });
      const masters = app.get(MasterLessonsService, { strict: false });
      fill.budgetMs = 120_000;
      const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
      const seeded = await seedHogstadium(owner, { slug: SLUG, letters: 'AB', pupils: 8 });
      const admin = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false } as AuthenticatedUser;
      await owner.query(`UPDATE "FrameTimes" SET "changeoverMinutes" = $2 WHERE "schoolId" = $1`, [seeded.school, CORRIDOR]);
      // Ämnets "högst så många pass per dag" håller brickorna inte (ett annat hål än växlingstiden): utan den regeln säger motorns svar i (vx-c) något om korridoren och inget annat.
      await owner.query(`UPDATE "Subjects" SET "maxLessonsPerDay" = NULL WHERE "schoolId" = $1`, [seeded.school]);
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [seeded.year]);
      const posts = await q<{ studentGroupId: string }>(`SELECT DISTINCT "studentGroupId" FROM "TeachingRequirements" WHERE "academicYearId" = $1 ORDER BY 1`, [seeded.year]);

      await check('(vx-a) brickorna lägger veckan utan att något står närmare än växlingstiden', false, async () => {
        let laid = 0;
        for (const post of posts) {
          const proposal = await fill.propose({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: post.studentGroupId }, admin);
          if (proposal.placed.length === 0) continue;
          await fill.apply({ academicYearId: seeded.year, basis: proposal.basis, items: proposal.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), ...(entry.roomId ? { roomId: entry.roomId } : {}) })) }, admin);
          laid += proposal.placed.length;
        }
        const [{ n } = { n: -1 }] = await q<{ n: number }>(tooClose, [seeded.year, CORRIDOR]);
        console.log(`        (vx-a) ${laid} lektioner lagda i ${posts.length} omgångar; par närmare än ${CORRIDOR} minuter: ${n}`);
        assert.ok(laid >= 40, `only ${laid} lessons laid`);
        assert.equal(n, 0, 'two lessons of one teacher or class stand closer than the corridor');
      });

      await check('(vx-b) en handflytt rygg i rygg med lärarens andra lektion nekas som CHANGEOVER och inget skrivs', false, async () => {
        const lessons = await q<{ id: string; day: number; start: string; end: string; teacherId: string; studentGroupId: string }>(
          `SELECT id, "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, to_char("endTime", 'HH24:MI') AS "end", "teacherId", "studentGroupId" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" IS NOT NULL ORDER BY "dayOfWeek", "startTime"`,
          [seeded.year],
        );
        const before = await q<object>(`SELECT id, "startTime"::text FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [seeded.year]);
        let refused: Record<string, unknown> | null = null;
        let tried = 0;
        for (const first of lessons) {
          for (const second of lessons) {
            if (refused || tried > 60) break;
            if (first.id === second.id || first.teacherId !== second.teacherId || first.studentGroupId === second.studentGroupId) continue;
            // `second` begins where `first` ends, on first's day: back to back for the teacher, whatever the room and the class.
            const minutes = minutesOf(second.end) - minutesOf(second.start);
            tried += 1;
            try {
              await masters.update(second.id, { dayOfWeek: first.day, startTime: first.end, endTime: clock(minutesOf(first.end) + minutes) }, admin);
              await masters.update(second.id, { dayOfWeek: second.day, startTime: second.start, endTime: second.end }, admin);
            } catch (error) {
              if (!(error instanceof HttpException)) throw error;
              const body = error.getResponse() as Record<string, unknown>;
              const params = (body['params'] ?? {}) as Record<string, unknown>;
              if (body['code'] === 'MASTER_LESSON_REFUSED' && params['reasons'] === 'CHANGEOVER' && params['resource'] === 'TEACHER') refused = body;
            }
          }
        }
        assert.ok(refused, `no back-to-back move was refused as CHANGEOVER alone for the teacher, ${tried} tried`);
        const params = refused['params'] as Record<string, unknown>;
        console.log(`        (vx-b) ${tried} prövade: ${String(refused['message'])}`);
        assert.equal(params['minutes'], CORRIDOR);
        const after = await q<object>(`SELECT id, "startTime"::text FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [seeded.year]);
        assert.deepEqual(after, before, 'nothing moved that was not refused and nothing was left moved');
      });

      await check('(vx-c) motorn håller brädets vecka som pins och lägger tillbaka fyra lektioner: inte "bevisat omöjligt"', true, async () => {
        await owner.query(`UPDATE "MasterLessons" SET "fromPlacement" = false, "isLocked" = false, "isGenerated" = true WHERE "academicYearId" = $1`, [seeded.year]);
        const first = seeded.classes[0]!.id;
        const taken = await q<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 ORDER BY "dayOfWeek", "startTime" LIMIT 4`, [seeded.year, first]);
        assert.equal(taken.length, 4);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken.map((row) => row.id)]);
        const started = Date.now();
        const answer = await ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first }, admin);
        console.log(`        (vx-c) ${Date.now() - started} ms; outcome ${answer.outcome}, status ${answer.status}, held ${answer.stats.held}, asked ${answer.asked}, placed ${answer.placed.length}, refused ${answer.refused.length}`);
        assert.equal(answer.outcome, 'LAID', JSON.stringify({ status: answer.status, conflicts: answer.conflicts.slice(0, 2) }));
        const [{ n: standing } = { n: -1 }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND NOT "isParked"`, [seeded.year]);
        assert.ok(answer.stats.held >= standing, `only ${answer.stats.held} of ${standing} standing lessons went as pins`);
        // The four taken out and any brick the fill left are asked together, and every one of them is laid.
        assert.ok(answer.asked >= 4, `asked only ${answer.asked}`);
        assert.equal(answer.placed.length, answer.asked, `the judge laid ${answer.placed.length} of ${answer.asked}, refused ${JSON.stringify(answer.refused.slice(0, 2))}`);
      });
    } finally {
      await app.close();
      await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]);
    }
  } finally {
    await owner.end();
  }
  if (failures > 0) process.exit(1);
}

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const minutesOf = (text: string): number => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
