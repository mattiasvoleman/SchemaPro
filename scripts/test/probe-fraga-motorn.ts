/**
 * Fråga motorn (E7b), mot Postgres och med den RIKTIGA motorn när en finns: de brickor som frågas om läggs av motorn med resten av veckan stilla, bevisas omöjliga med de lektioner som står
 * i vägen namngivna, eller lämnas ouppgjorda, och ingenting skrivs av frågan.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8971 AI_ENGINE_API_KEY=<motorns API_KEY, 32 tecken eller fler> AI_ENGINE_TIMEOUT_MS=120000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-fraga-motorn.ts
 *
 * Utan AI_ENGINE_URL (eller med PROBE_NO_ENGINE=1) körs bara det som behöver databasen (det är så CI kör det: Database-jobbet har ingen motor) och stegen som frågar motorn hoppas över.
 * (fm-i): en motor som lägger det största en fråga får fråga om (`FILL_ASK_MAX_BRICKS`, en falsk motor som lägger brickorna där de stod) hinner domen i sin transaktion vid 20 ms för varje sats; utan motor, och satserna räknade.
 *
 * Skolan är högstadiet i scripts/fixtures/hogstadium-week.ts (klasserna A och B), vars lektioner är genererade och olåsta. En egen skola, som rivs.
 *
 *   (fm-a) motorn: fyra lektioner ur en klass tas ut; frågan lägger dem alla, ingen annan lektion rörs och ingenting skrivs; det som domaren släpper igenom tas in med Ta in, och inget krockar;
 *   (fm-b) motorn: en bricka vars lärare är stängd utom en timme som en annan lektion upptar är bevisat omöjlig, och beviset namnger den lektionen;
 *   (fm-c) två frågor samtidigt för en skola: den andra nekas, `BOARD_FILL_ASK_BUSY`;
 *   (fm-d) fler brickor än en fråga rymmer (`FILL_ASK_MAX_BRICKS`) nekas före motorn, `BOARD_FILL_ASK_TOO_MANY`;
 *   (fm-e) motorn: en lektion som står och som veckan inte har en plats av dess längd för hålls som ett lås (`stats.fixed`), och frågan om resten läggs ändå, utan att något skrivs;
 *   (fm-h) en lektion som måste hållas som lås och som tar en klass enda lunchrast nekas före motorn, `BOARD_FILL_ASK_CANNOT_HOLD` med klass, dag och lektioner;
 *   (fm-f) medan Generera pågår nekas frågan, `BOARD_FILL_ASK_BUSY` med skälet GENERATE;
 *   (fm-g) motorn: det påfyllningen lade hålls där den lade det (`hold`), frågan om resten lägger resten bredvid, och båda tas in tillsammans utan att något krockar.
 *
 * (fm-j): det som hålls hålls där ett förslag lade det, i grundschemat det läste: har schemat rört sig sedan förslaget nekas frågan före motorn, `BOARD_FILL_STALE` (utan motor).
 *
 * Ett steg som faller skriver sin FAIL-rad och körningen går vidare. Utgångskoden är 1 för varje FAIL.
 */
import { strict as assert } from 'node:assert';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { FILL_ASK_MAX_BRICKS } from '../../src/board-fill/ask-engine.service';
import { seedHogstadium } from '../fixtures/hogstadium-week';

const SLUG = 'probe-fraga-motorn';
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

const refusal = async (promise: Promise<unknown>): Promise<{ status: number; code?: string; body?: Record<string, unknown> }> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as Record<string, unknown>;
      return { status: error.getStatus(), code: body['code'] as string | undefined, body };
    }
    throw error;
  }
  return { status: 200, code: 'NOT_REFUSED' };
};
const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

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
    const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      const ask = app.get(AskEngineService, { strict: false });
      const fill = app.get(BoardFillService, { strict: false });
      const proxy = app.get(OptimizationProxyService, { strict: false });
      const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
      const school = async (suffix: string) => {
        const seeded = await seedHogstadium(owner, { slug: `${SLUG}-${suffix}`, letters: 'AB', pupils: 8 });
        const admin = { authId: seeded.adminAuth, role: Role.SCHOOL_ADMIN, userId: seeded.admin, schoolId: seeded.school, channel: 'WEB', adminProfile: 'FULL' as never, hrRead: false } as AuthenticatedUser;
        return { seeded, admin };
      };
      /** The lessons of a class that no block holds, as rows, for taking out. */
      const freeLessonsOf = async (year: string, classId: string) =>
        q<{ id: string; day: number; start: string; end: string; teacherId: string | null; subjectId: string }>(
          `SELECT l.id, l."dayOfWeek" AS day, l."startTime"::text AS start, l."endTime"::text AS "end", l."teacherId", l."subjectId" FROM "MasterLessons" l
            WHERE l."academicYearId" = $1 AND l."studentGroupId" = $2 AND NOT l."isParked" AND NOT l."fromPlacement" AND NOT l."isLocked"
              AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
            ORDER BY l."dayOfWeek", l."startTime"`,
          [year, classId],
        );
      const snapshot = async (year: string) => q<object>(`SELECT id, "dayOfWeek", "startTime"::text, "endTime"::text, "roomId", "isLocked", "teacherId" FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY id`, [year]);

      await check('(fm-a) frågan lägger de fyra lektionerna som togs ut, rör ingen annan och skriver ingenting; det judgen släpper igenom tas in och inget krockar', true, async () => {
        const { seeded, admin } = await school('a');
        const first = seeded.classes[0]!.id;
        const taken = (await freeLessonsOf(seeded.year, first)).slice(0, 4);
        assert.equal(taken.length, 4);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken.map((row) => row.id)]);
        const before = await snapshot(seeded.year);
        const started = Date.now();
        const answer = await ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first }, admin);
        console.log(`        (fm-a) ${Date.now() - started} ms; status ${answer.status}, engine ${answer.stats.engineMs} ms, held ${answer.stats.held}, asked ${answer.asked}, placed ${answer.placed.length}, refused ${answer.refused.length}`);
        assert.equal(answer.outcome, 'LAID', JSON.stringify({ status: answer.status, blockers: answer.blockers, conflicts: answer.conflicts.slice(0, 2) }));
        assert.equal(answer.answeredBy, 'ENGINE');
        assert.equal(answer.asked, 4);
        assert.equal(answer.placed.length + answer.refused.length, 4, 'every brick is laid or refused by the judge');
        assert.deepEqual(answer.moved, []);
        assert.deepEqual(await snapshot(seeded.year), before, 'a question writes nothing and moves nothing');
        const items = answer.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId }));
        const applied = await fill.apply({ academicYearId: seeded.year, basis: answer.basis, items: items as never }, admin);
        assert.equal(applied.laid.length, answer.placed.length);
        const clashes = await q<{ n: string }>(
          `SELECT count(*) AS n FROM "MasterLessons" a JOIN "MasterLessons" b ON a.id < b.id AND a."academicYearId" = b."academicYearId" AND a."dayOfWeek" = b."dayOfWeek" AND a."startTime" < b."endTime" AND b."startTime" < a."endTime"
            AND (a."studentGroupId" = b."studentGroupId" OR (a."teacherId" IS NOT NULL AND a."teacherId" = b."teacherId") OR (a."roomId" IS NOT NULL AND a."roomId" = b."roomId"))
           WHERE a."academicYearId" = $1 AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = a."academicYearId" AND r."studentGroupId" = a."studentGroupId" AND r."subjectId" = a."subjectId" AND r."blockId" IS NOT NULL)`,
          [seeded.year],
        );
        assert.equal(Number(clashes[0]!.n), 0, 'neither a lesson laid nor one that stood clashes');
      });

      await check('(fm-b) en bricka vars lärare är stängd utom en timme som en annan lektion upptar är bevisat omöjlig, och beviset namnger lektionen', true, async () => {
        const { seeded, admin } = await school('b');
        const first = seeded.classes[0]!.id;
        const lessons = await freeLessonsOf(seeded.year, first);
        const minutes = (clockText: string): number => Number(clockText.slice(0, 2)) * 60 + Number(clockText.slice(3, 5));
        let pair: { brick: (typeof lessons)[number]; blocker: (typeof lessons)[number] } | null = null;
        for (const brick of lessons) {
          if (brick.teacherId === null) continue;
          for (const blocker of lessons) {
            if (blocker.id === brick.id || blocker.teacherId === brick.teacherId) continue;
            if (minutes(blocker.end) - minutes(blocker.start) !== minutes(brick.end) - minutes(brick.start)) continue;
            const [busy] = await q<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "teacherId" = $2 AND "dayOfWeek" = $3 AND "startTime" < $5::time AND "endTime" > $4::time AND id <> $6`, [seeded.year, brick.teacherId, blocker.day, blocker.start, blocker.end, brick.id]);
            if (Number(busy!.n) === 0) {
              pair = { brick, blocker };
              break;
            }
          }
          if (pair) break;
        }
        assert.ok(pair, 'the fixture has a lesson whose teacher is free in the hour of another lesson of the class');
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [pair.brick.id]);
        // The teacher is closed all week but for the hour of the lesson in the way and the hours of the teacher's own other lessons, which stand held: closing those would make the week
        // impossible by a lesson of another class, and the proof would name that one and not the lesson the question is about.
        const own = await q<{ day: number; start: string; end: string }>(`SELECT "dayOfWeek" AS day, "startTime"::text AS start, "endTime"::text AS "end" FROM "MasterLessons" WHERE "academicYearId" = $1 AND ("teacherId" = $2 OR "coTeacherId" = $2)`, [seeded.year, pair.brick.teacherId]);
        for (const day of [1, 2, 3, 4, 5]) {
          const open = [...own.filter((row) => row.day === day), ...(day === pair.blocker.day ? [{ day, start: pair.blocker.start, end: pair.blocker.end }] : [])]
            .map((row) => [minutes(row.start), minutes(row.end)] as const)
            .sort((a, b) => a[0] - b[0]);
          let cursor = 7 * 60;
          const closed: Array<[number, number]> = [];
          for (const [from, to] of open) {
            if (from > cursor) closed.push([cursor, from]);
            cursor = Math.max(cursor, to);
          }
          if (cursor < 18 * 60) closed.push([cursor, 18 * 60]);
          for (const [from, to] of closed) await owner.query(`INSERT INTO "AvailabilityConstraints" ("schoolId","resourceType","userId","dayOfWeek","startTime","endTime",type,"updatedAt") VALUES ($1,'TEACHER',$2,$3,$4::time,$5::time,'UNAVAILABLE',now())`, [seeded.school, pair.brick.teacherId, day, clock(from), clock(to)]);
        }
        const before = await snapshot(seeded.year);
        const answer = await ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first }, admin);
        console.log(`        (fm-b) status ${answer.status}, engine ${answer.stats.engineMs} ms, blockers ${answer.blockers.length}, other lines ${answer.conflicts.length}`);
        assert.equal(answer.outcome, 'IMPOSSIBLE', `placed ${answer.placed.length}`);
        assert.ok(answer.blockers.some((entry) => entry.lessonId === pair!.blocker.id), `the proof names the lesson in the way: ${JSON.stringify(answer.blockers)}`);
        assert.equal(answer.placed.length, 0);
        assert.deepEqual(await snapshot(seeded.year), before, 'nothing written');
      });

      await check('(fm-g) det påfyllningen lade hålls där den lade det: frågan om resten lägger resten bredvid, och båda tas in tillsammans utan att något krockar', true, async () => {
        const { seeded, admin } = await school('g');
        const first = seeded.classes[0]!.id;
        const taken = (await freeLessonsOf(seeded.year, first)).slice(0, 4);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken.map((row) => row.id)]);
        const proposal = await fill.propose({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first }, admin);
        assert.ok(proposal.placed.length >= 2, `the fill lays at least two of the four: ${proposal.placed.length}`);
        const held = proposal.placed.slice(0, 2);
        const before = await snapshot(seeded.year);
        const answer = await ask.ask(
          { academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first, hold: held.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId })), basis: proposal.basis },
          admin,
        );
        assert.equal(answer.outcome, 'LAID', JSON.stringify({ status: answer.status, blockers: answer.blockers }));
        assert.deepEqual(answer.holding.sort(), held.map((entry) => entry.key).sort());
        assert.equal(answer.placed.length + answer.refused.length, proposal.asked - 2, 'the engine is asked about the bricks that are not held');
        assert.ok(answer.placed.every((entry) => !held.some((other) => other.key === entry.key)), 'a held brick is not laid again');
        assert.deepEqual(await snapshot(seeded.year), before, 'nothing written');
        const items = [...held, ...answer.placed].map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId }));
        const applied = await fill.apply({ academicYearId: seeded.year, basis: answer.basis, items: items as never }, admin);
        assert.equal(applied.laid.length, items.length);
        const clashes = await q<{ n: string }>(
          `SELECT count(*) AS n FROM "MasterLessons" a JOIN "MasterLessons" b ON a.id < b.id AND a."academicYearId" = b."academicYearId" AND a."dayOfWeek" = b."dayOfWeek" AND a."startTime" < b."endTime" AND b."startTime" < a."endTime"
            AND (a."studentGroupId" = b."studentGroupId" OR (a."teacherId" IS NOT NULL AND a."teacherId" = b."teacherId") OR (a."roomId" IS NOT NULL AND a."roomId" = b."roomId"))
           WHERE a."academicYearId" = $1 AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = a."academicYearId" AND r."studentGroupId" = a."studentGroupId" AND r."subjectId" = a."subjectId" AND r."blockId" IS NOT NULL)`,
          [seeded.year],
        );
        assert.equal(Number(clashes[0]!.n), 0, 'what the fill laid and what the engine laid do not clash');
      });

      await check('(fm-c) två frågor samtidigt för en skola: den andra nekas som upptagen', true, async () => {
        const { seeded, admin } = await school('c');
        const first = seeded.classes[0]!.id;
        const taken = (await freeLessonsOf(seeded.year, first)).slice(0, 2);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken.map((row) => row.id)]);
        const dto = { academicYearId: seeded.year, scope: 'CLASS' as const, studentGroupId: first };
        const [one, two] = await Promise.all([refusal(ask.ask(dto, admin)), refusal(ask.ask(dto, admin))]);
        const busy = [one, two].filter((entry) => entry.code === 'BOARD_FILL_ASK_BUSY');
        assert.equal(busy.length, 1, JSON.stringify([one, two]));
        assert.equal(busy[0]!.status, 409);
        assert.deepEqual((busy[0]!.body?.['params'] as Record<string, unknown>)['reason'], 'ANOTHER_QUESTION');
        // The one that ran is let go of: a question after it is asked.
        assert.equal((await refusal(ask.ask(dto, admin))).code, 'NOT_REFUSED');
      });

      await check('(fm-d) fler brickor än en fråga rymmer nekas före motorn, med talen som platta värden', false, async () => {
        const { seeded, admin } = await school('d');
        const all: Array<{ id: string }> = [];
        for (const cls of seeded.classes) all.push(...(await freeLessonsOf(seeded.year, cls.id)));
        const over = FILL_ASK_MAX_BRICKS + 1;
        assert.ok(all.length > over, `the fixture has more lessons than a question holds to take out: ${all.length}`);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [all.slice(0, over).map((row) => row.id)]);
        const refused = await refusal(ask.ask({ academicYearId: seeded.year, scope: 'SCHOOL' }, admin));
        assert.deepEqual([refused.status, refused.code], [400, 'BOARD_FILL_ASK_TOO_MANY']);
        assert.deepEqual(refused.body?.['params'], { asked: over, max: FILL_ASK_MAX_BRICKS });
      });

      await check('(fm-e) motorn: en lektion som står och som veckan inte har en plats av dess längd för hålls som ett lås, och frågan om resten läggs ändå', true, async () => {
        const { seeded, admin } = await school('e');
        const first = seeded.classes[0]!.id;
        const lessons = await freeLessonsOf(seeded.year, first);
        // One lesson is made 45 minutes where its post asks for 60 (the post has no place of that length), and another is taken out so that there is a brick to ask about.
        await owner.query(`UPDATE "MasterLessons" SET "endTime" = "startTime" + interval '45 minutes' WHERE id = $1`, [lessons[0]!.id]);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [lessons[1]!.id]);
        const before = await snapshot(seeded.year);
        const answer = await ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first }, admin);
        assert.equal(answer.outcome, 'LAID', JSON.stringify({ status: answer.status, stats: answer.stats }));
        assert.ok(answer.stats.fixed >= 1, JSON.stringify(answer.stats));
        assert.ok((answer.stats.fixedBy['NO_PLACE'] ?? 0) >= 1, JSON.stringify(answer.stats));
        assert.equal(answer.placed.length + answer.refused.length, 1, 'the brick that was taken out is laid or refused by the judge, and no other lesson is asked');
        assert.deepEqual(answer.moved, []);
        // Nothing is written, and the lesson that was kept is where it stood.
        assert.deepEqual(await snapshot(seeded.year), before);
      });

      await check('(fm-h) en lektion som måste hållas som lås och tar en klass enda rast nekas före motorn, med klass, dag och lektioner', false, async () => {
        const { seeded, admin } = await school('h');
        const first = seeded.classes[0]!;
        await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '11:00', '12:30', 30, now())`, [seeded.school]);
        const lessons = await freeLessonsOf(seeded.year, first.id);
        // The class's own lessons of that Monday morning make room first: a lesson moved to 11:00 or 12:00 would stand on the class's other lesson of the hour, a class held twice at one hour (D1).
        await owner.query(
          `DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "dayOfWeek" = 1 AND "startTime" < '12:45' AND '11:00' < "endTime" AND id <> ALL($3::uuid[])`,
          [seeded.year, first.id, [lessons[0]!.id, lessons[1]!.id]],
        );
        // A hand-made lock 11:00-12:00, and a lesson that stands 12:00-12:45 where its post asks for 60 (kept as a lock): between them the class has no break in the window.
        await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 1, "startTime" = '11:00', "endTime" = '12:00', "isLocked" = true, "isGenerated" = false WHERE id = $1`, [lessons[0]!.id]);
        await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 1, "startTime" = '12:00', "endTime" = '12:45' WHERE id = $1`, [lessons[1]!.id]);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [lessons[2]!.id]);
        const before = await snapshot(seeded.year);
        const refused = await refusal(ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first.id }, admin));
        assert.deepEqual([refused.status, refused.code], [409, 'BOARD_FILL_ASK_CANNOT_HOLD'], JSON.stringify(refused.body));
        const params = refused.body?.['params'] as Record<string, unknown>;
        assert.equal(params['reason'], 'LUNCH', JSON.stringify(params));
        assert.equal(params['dayOfWeek'], 1);
        assert.ok(String(params['className']).length > 0 && String(params['named']).includes('12:00–12:45'), JSON.stringify(params));
        assert.deepEqual(await snapshot(seeded.year), before);
      });

      await check('(fm-j) en fråga som håller det ett förslag lade nekas före motorn när schemat har rört sig sedan förslaget: det hållna är platser i en annan vecka', false, async () => {
        const { seeded, admin } = await school('j');
        const first = seeded.classes[0]!.id;
        const taken = (await freeLessonsOf(seeded.year, first)).slice(0, 3);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken.map((row) => row.id)]);
        const proposal = await fill.propose({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first }, admin);
        assert.ok(proposal.placed.length >= 1, 'the fill lays at least one of the three');
        const hold = proposal.placed.slice(0, 1).map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId }));
        // Somebody edits a lesson of the class after the proposal: the places the proposal named are places of a week that is gone.
        await owner.query(`UPDATE "MasterLessons" SET "updatedAt" = now() + interval '1 second' WHERE id = (SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 ORDER BY id LIMIT 1)`, [seeded.year, first]);
        const before = await snapshot(seeded.year);
        const refused = await refusal(ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first, hold, basis: proposal.basis }, admin));
        assert.deepEqual([refused.status, refused.code], [409, 'BOARD_FILL_STALE'], JSON.stringify(refused.body));
        assert.deepEqual(await snapshot(seeded.year), before);
      });

      await check('(fm-f) medan Generera pågår nekas frågan, med skälet GENERATE', false, async () => {
        const { seeded, admin } = await school('f');
        const first = seeded.classes[0]!.id;
        const [lesson] = await freeLessonsOf(seeded.year, first);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [lesson!.id]);
        const [job] = await q<{ id: string }>(`INSERT INTO "OptimizationJobs" ("schoolId", "academicYearId", status) VALUES ($1, $2, 'RUNNING') RETURNING id`, [seeded.school, seeded.year]);
        try {
          const refused = await refusal(ask.ask({ academicYearId: seeded.year, scope: 'CLASS', studentGroupId: first }, admin));
          assert.deepEqual([refused.status, refused.code], [409, 'BOARD_FILL_ASK_BUSY']);
          assert.equal((refused.body?.['params'] as Record<string, unknown>)['reason'], 'GENERATE');
        } finally {
          await owner.query(`DELETE FROM "OptimizationJobs" WHERE id = $1`, [job!.id]);
        }
      });

      await check('(fm-i) en fråga om det största Ta in tar emot, som motorn lägger helt, hinner domen i sin transaktion när varje sats tar 20 ms', false, async () => {
        const { seeded, admin } = await school('i');
        const rows: Array<{ id: string; groupId: string; subjectId: string; day: number; start: string; end: string; roomId: string | null }> = [];
        for (const cls of seeded.classes) {
          rows.push(
            ...(await q<(typeof rows)[number]>(
              `SELECT l.id, l."studentGroupId" AS "groupId", l."subjectId", l."dayOfWeek" AS day, l."startTime"::text AS start, l."endTime"::text AS "end", l."roomId" FROM "MasterLessons" l
                WHERE l."academicYearId" = $1 AND l."studentGroupId" = $2 AND NOT l."isParked" AND NOT l."isLocked"
                  AND NOT EXISTS (SELECT 1 FROM "TeachingRequirements" r WHERE r."academicYearId" = l."academicYearId" AND r."studentGroupId" = l."studentGroupId" AND r."subjectId" = l."subjectId" AND r."blockId" IS NOT NULL)
                ORDER BY l."dayOfWeek", l."startTime"`,
              [seeded.year, cls.id],
            )),
          );
        }
        assert.ok(rows.length >= FILL_ASK_MAX_BRICKS, `the fixture has the most a question may ask about to take out: ${rows.length}`);
        const taken = rows.slice(0, FILL_ASK_MAX_BRICKS);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [taken.map((row) => row.id)]);
        const posts = await q<{ id: string; groupId: string; subjectId: string }>(`SELECT id, "studentGroupId" AS "groupId", "subjectId" FROM "TeachingRequirements" WHERE "academicYearId" = $1`, [seeded.year]);
        const stood = new Map<string, typeof taken>();
        for (const row of taken) stood.set(`${row.groupId}|${row.subjectId}`, [...(stood.get(`${row.groupId}|${row.subjectId}`) ?? []), row]);
        // The engine, faked: every lesson that is held where it is held, every brick put back where it stood. The question is about the judge's transaction, whatever the engine says.
        const original = proxy.callAiEngine.bind(proxy);
        (proxy as unknown as { callAiEngine: unknown }).callAiEngine = async (_path: string, payload: { requirements: Array<Record<string, unknown>> }, maps: { requirementAnonMap: Map<string, string>; roomAnonMap: Map<string, string> }) => {
          const lessons: Array<Record<string, unknown>> = [];
          for (const requirement of payload.requirements) {
            const pins = (requirement['pinnedLessons'] as Array<{ dayOfWeek: number; startTime: string; endTime: string; roomId?: string } | null> | undefined) ?? [];
            const real = [...maps.requirementAnonMap].find(([, anon]) => anon === requirement['id'])?.[0];
            const post = posts.find((entry) => entry.id === real)!;
            const open = [...(stood.get(`${post.groupId}|${post.subjectId}`) ?? [])];
            for (let place = 0; place < Number(requirement['lessonsPerWeek']); place += 1) {
              const pin = pins[place] ?? null;
              if (pin) lessons.push({ requirementId: requirement['id'], dayOfWeek: pin.dayOfWeek, startTime: pin.startTime, endTime: pin.endTime, roomId: pin.roomId ?? null });
              else {
                const row = open.shift()!;
                lessons.push({ requirementId: requirement['id'], dayOfWeek: row.day, startTime: row.start, endTime: row.end, roomId: row.roomId ? (maps.roomAnonMap.get(row.roomId) ?? null) : null });
              }
            }
          }
          return { requestId: 'fake', status: 'OPTIMAL', lessons };
        };
        // 20 ms before every statement the API role sends (the production database is 17 ms away: every limit must hold at 20), counted from the engine's answer on.
        const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
        const query = prototype.query;
        let sent = 0;
        let counting = false;
        prototype.query = function (this: { user?: string }, ...args: unknown[]) {
          if (this.user !== 'app_authenticated') return query.apply(this, args);
          if (counting) sent += 1;
          return new Promise((resolve, reject) => setTimeout(() => (query as (...a: unknown[]) => Promise<unknown>).apply(this, args).then(resolve, reject), 20));
        };
        const wrapped = proxy.callAiEngine;
        (proxy as unknown as { callAiEngine: unknown }).callAiEngine = async (...args: unknown[]) => {
          const answer = await (wrapped as (...a: unknown[]) => Promise<unknown>)(...args);
          counting = true;
          return answer;
        };
        const began = Date.now();
        try {
          const answer = await ask.ask({ academicYearId: seeded.year, scope: 'SCHOOL' }, admin);
          console.log(`        (fm-i) ${FILL_ASK_MAX_BRICKS} bricks: ${answer.outcome}, placed ${answer.placed.length}, refused ${answer.refused.length}; the judge sent ${sent} statements (${((sent - 60) / FILL_ASK_MAX_BRICKS).toFixed(1)} for each brick); ${Date.now() - began} ms at 20 ms a statement`);
          assert.equal(answer.outcome, 'LAID');
          assert.equal(answer.placed.length + answer.refused.length, FILL_ASK_MAX_BRICKS);
          // The judge begins a batch (write-batch.ts: judgeLaid) that reads what no brick can change once for each weekday: 91 statements for 80 bricks, where the judge that asked for every brick
          // sent 786 (some nine for each). A bound of twelve for each brick (960 here) let the batch go without anything failing; two for each brick (220) is what it must still keep.
          assert.ok(sent <= 60 + 2 * FILL_ASK_MAX_BRICKS, `the judge's statements are some sixty and a few for each weekday, not nine for each brick (the batch of the judge is not working): ${sent}`);
        } finally {
          prototype.query = query;
          (proxy as unknown as { callAiEngine: unknown }).callAiEngine = original;
        }
      });
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]).catch((error) => console.error('sweep:', error));
    await owner.end();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nfraga-motorn probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
