/**
 * Klassens lunchrast och samtidiga ändringar (g557 L-3), mot Postgres som API-rollen.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=8' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-lunchdagen.ts
 *
 * Årslåset som en handredigering tar är DELAT, så två handredigeringar går bredvid varandra. Två lektioner som var för sig lämnar en klass dess enda rast kunde därför ta den tillsammans
 * (12 av 12 rundor): båda skrevs, och Generera vägrade veckan. En landning i lunchfönstret (eller på en måltid skolan lagt) tar nu ett rådgivande lås per läsår och veckodag, efter årslåset,
 * och den som kommer sist läser låsen med den förstas lektion bland dem.
 *
 * Skolan: klassen 7A med en låst lektion måndag 11:00-11:30, lunchfönstret 11:00-12:30 om 30 minuter, och två lektioner X och Y (olika lärare, handlagda, olåsta) tisdag 08:00 och 09:00.
 * X till måndag 11:30-12:00 lämnar rasten 12:00-12:30, Y till måndag 12:00-12:30 lämnar 11:30-12:00, båda tillsammans lämnar ingen.
 *
 *   (ld-1)  X och Y flyttas samtidigt, 25 rundor: i varje runda skrivs exakt en, den andra nekas som LUNCH med klassen och dagen, och ingen transaktion får ett dödläge;
 *   (ld-2)  en ny lektion (POST) och en flytt (PATCH) samtidigt, 25 rundor: exakt en;
 *   (ld-3)  samma lektion flyttas av två samtidigt, 25 rundor: ingen väntar för evigt och ingen får dödläge;
 *   (ld-4)  Flera på en gång (exklusivt årslås) mot en flytt samtidigt, 25 rundor: ingen får dödläge, och aldrig båda i fönstret;
 *   (ld-5)  utanför fönstret tas inget lås: en landning kl. 08:00 går på direkten medan veckodagens lås hålls av en annan transaktion, och en landning i fönstret väntar på det;
 *   (ld-6)  kostnaden: satserna och tiden för en flytt in i fönstret mot en flytt utanför, 25 var;
 *   (ld-11) ett korts flytt in i fönstret och en handredigering av en lektion i blockets andra kort, och (ld-12) ett byte som lägger en bricka från brickan och en handredigering av samma lektion: inget dödläge, för raderna hålls före veckodagen i varje väg (g568b);
 *   (ld-7)  förläggningar läses lika på de tre vägarna (g557 L-1, L-7, g568 M-5): raden med sal är ett lås på alla tre där den står, vare sig en lektion är skriven ur den, parkerad eller flyttad; en
 *           lektion kvar efter en borttagen eller flyttad rad är inget lås för domaren, för Möjliga tider (minnet) och för motorns begäran.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

const SLUG = 'probe-lunchdagen';
process.env['AI_ENGINE_URL'] ??= 'http://127.0.0.1:1';
process.env['AI_ENGINE_API_KEY'] ??= 'test-key-not-used-by-this-probe';
const ROUNDS = Number(process.env['PROBE_ROUNDS'] ?? 25);
let failures = 0;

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
const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

type Outcome = { ok: true } | { ok: false; code: string; deadlock: boolean; text: string };
const outcomeOf = async (promise: Promise<unknown>): Promise<Outcome> => {
  try {
    await promise;
    return { ok: true };
  } catch (error) {
    const body = error instanceof HttpException ? (error.getResponse() as Record<string, unknown>) : {};
    const text = summarise(error);
    // A deadlock reaches the API's caller as 409 WRITE_CONFLICT when the road maps it (Byt plats, a card's move): the code says it, the text of that answer does not (g568b).
    return { ok: false, code: String(body['code'] ?? ''), deadlock: /deadlock|40P01/i.test(text) || body['code'] === 'WRITE_CONFLICT', text };
  }
};

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  try {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
    process.env['NODE_ENV'] ??= 'test';
    process.env['JWT_SECRET'] ??= 'probe-secret-not-used-by-anything-here';
    process.env['JWT_ISSUER'] ??= 'https://probe.invalid/auth/v1';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) process.env[name] = 'off';
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const { Role } = await import('../../src/auth/enums/role.enum');
    const { MasterLessonsService } = await import('../../src/calendar/master-lessons.service');
    const { MassEditService } = await import('../../src/calendar/mass-edit.service');
    const { PossibleTimesService } = await import('../../src/calendar/possible-times.service');
    const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
    const { PrismaService } = await import('../../src/database/prisma.service');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      const masters = app.get(MasterLessonsService, { strict: false });
      const massEdit = app.get(MassEditService, { strict: false });
      const possible = app.get(PossibleTimesService, { strict: false });
      const proxy = app.get(OptimizationProxyService, { strict: false });
      const prisma = app.get(PrismaService, { strict: false });
      // Whose statements a count is of: the application's connections (the role DATABASE_URL signs in as) and not the probe's own (the owner's, a holder's): a statement the probe
      // sends itself while it counts is not the application's cost (ld-6, ld-9, ld-13). Another connection of the application's is still counted, as the whole call's cost is.
      const applicationRole = decodeURIComponent(new URL(process.env['DATABASE_URL'] ?? '').username);
      const theApplications = (client: Client): boolean => (client as unknown as { user?: string }).user === applicationRole;
      const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;

      const school = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('Probe lunchdagen', $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
      const year = (await one<{ id: string }>(`INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'Probe 2095/96', '2095-08-15', '2096-06-10', true, 'NIOARIG', now()) RETURNING id`, [school])).id;
      const klass = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'LD 7A', 'CLASS', 7, now()) RETURNING id`, [school, year])).id;
      const person = async (label: string, role: string, adminProfile?: string, groupId?: string) => {
        const authId = randomUUID();
        const row = await one<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt") VALUES ($1, $2, $3, 'Lunch', $4, $5, $6, true, $7, now()) RETURNING id`,
          [school, `${SLUG}-${label}@example.invalid`, label, role, adminProfile ?? null, authId, groupId ?? null],
        );
        return { id: row.id, authId };
      };
      const adminRow = await person('admin', 'SCHOOL_ADMIN', 'FULL');
      const [tA, tX, tY, tZ] = [await person('ta', 'TEACHER'), await person('tx', 'TEACHER'), await person('ty', 'TEACHER'), await person('tz', 'TEACHER')];
      await person('pupil', 'STUDENT', undefined, klass);
      const admin = { authId: adminRow.authId, userId: adminRow.id, schoolId: school, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', channel: 'WEB', hrRead: false } as AuthenticatedUser;
      const subject = async (name: string) => (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [school, name])).id;
      const [sA, sX, sY, sZ] = [await subject('LD Matte'), await subject('LD Svenska'), await subject('LD Engelska'), await subject('LD Bild')];
      await owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 7, 9, NULL, '08:00', '16:00', now())`, [school]);
      await owner.query(`INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '11:00', '12:30', 30, now())`, [school]);
      const lesson = async (subjectId: string, teacherId: string, day: number, start: string, end: string, locked: boolean) =>
        (
          await one<{ id: string }>(
            `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, $9, false, now()) RETURNING id`,
            [school, year, subjectId, klass, teacherId, day, start, end, locked],
          )
        ).id;
      const lockA = await lesson(sA, tA.id, 1, '11:00', '11:30', true);
      const x = await lesson(sX, tX.id, 2, '08:00', '08:30', false);
      const y = await lesson(sY, tY.id, 2, '09:00', '09:30', false);
      const lessonTime = async (id: string) => one<{ day: number; start: string; locked: boolean }>(`SELECT "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, "isLocked" AS locked FROM "MasterLessons" WHERE id = $1`, [id]);
      const reset = async () => {
        await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND id NOT IN ($2, $3) AND "isLocked" = false`, [year, x, y]);
        await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 2, "startTime" = '08:00', "endTime" = '08:30', "isLocked" = false WHERE id = $1`, [x]);
        await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 2, "startTime" = '09:00', "endTime" = '09:30', "isLocked" = false WHERE id = $1`, [y]);
      };
      const moveX = () => masters.update(x, { dayOfWeek: 1, startTime: '11:30', endTime: '12:00' }, admin);
      const moveY = () => masters.update(y, { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' }, admin);
      const inWindow = async (): Promise<number> => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "dayOfWeek" = 1 AND "startTime" >= '11:30' AND "startTime" < '12:30'`, [year])).n);
      const noLunchRefusal = (outcome: Outcome) => !outcome.ok && outcome.code === 'MASTER_LESSON_REFUSED';

      await check(`(ld-1) X and Y moved at once, ${ROUNDS} rounds: exactly one is written, the other is refused as LUNCH, and no deadlock`, async () => {
        const wrote: number[] = [];
        for (let round = 0; round < ROUNDS; round += 1) {
          await reset();
          const [a, b] = await Promise.all([outcomeOf(moveX()), outcomeOf(moveY())]);
          for (const outcome of [a, b]) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock in round ${round}: ${!outcome.ok ? outcome.text : ''}`);
          const written = [a, b].filter((outcome) => outcome.ok).length;
          wrote.push(written);
          assert.equal(written, 1, `round ${round}: both were written, or none (${JSON.stringify([a, b].map((o) => (o.ok ? 'ok' : o.code)))})`);
          assert.ok([a, b].some(noLunchRefusal), `round ${round}: the one that was not written is refused as a rule`);
          assert.equal(await inWindow(), 1, `round ${round}: one lesson lies in the window, not two`);
        }
        console.log(`        (ld-1) ${ROUNDS} rounds: one written in each (${wrote.filter((count) => count === 1).length} of ${ROUNDS})`);
      });

      await check(`(ld-2) a new lesson (POST) and a move (PATCH) at once, ${ROUNDS} rounds: exactly one`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await reset();
          const create = () => masters.create({ academicYearId: year, subjectId: sZ, studentGroupId: klass, teacherId: tZ.id, dayOfWeek: 1, startTime: '12:00', endTime: '12:30' } as never, admin);
          const [a, b] = await Promise.all([outcomeOf(moveX()), outcomeOf(create())]);
          for (const outcome of [a, b]) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock in round ${round}`);
          assert.equal([a, b].filter((outcome) => outcome.ok).length, 1, `round ${round}: ${JSON.stringify([a, b].map((o) => (o.ok ? 'ok' : o.code)))}`);
          assert.equal(await inWindow(), 1);
        }
      });

      await check(`(ld-3) one lesson moved by two at once, ${ROUNDS} rounds: nobody waits for ever and nobody is deadlocked`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await reset();
          const began = Date.now();
          const [a, b] = await Promise.all([outcomeOf(moveX()), outcomeOf(masters.update(x, { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' }, admin))]);
          for (const outcome of [a, b]) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock in round ${round}: ${!outcome.ok ? outcome.text : ''}`);
          assert.ok(Date.now() - began < 15_000, `round ${round} took ${Date.now() - began} ms`);
          assert.ok([a, b].some((outcome) => outcome.ok), `round ${round}: one of the two is written`);
          assert.equal(await inWindow(), 1);
        }
      });

      await check(`(ld-4) Flera på en gång (the exclusive year lock) against a move at once, ${ROUNDS} rounds: no deadlock, and never both in the window`, async () => {
        for (let round = 0; round < ROUNDS; round += 1) {
          await reset();
          const edit = () => massEdit.edit({ items: [{ lessonId: y, patch: { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' } }], dryRun: false } as never, admin);
          const [a, b] = await Promise.all([outcomeOf(moveX()), outcomeOf(edit())]);
          for (const outcome of [a, b]) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock in round ${round}: ${!outcome.ok ? outcome.text : ''}`);
          assert.ok((await inWindow()) <= 1, `round ${round}: two lessons in the window`);
        }
      });

      await check('(ld-5) outside the window nothing is locked: a landing at 08:00 goes at once while the weekday\'s lock is held, and a landing in the window waits for it', async () => {
        await reset();
        const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
        await holder.connect();
        try {
          await holder.query('BEGIN');
          await holder.query(`SELECT pg_advisory_xact_lock(hashtext('grundschema-lunch-day'), hashtext($1::uuid::text || ':' || $2::text))`, [year, 1]);
          const outside = Date.now();
          await masters.update(x, { dayOfWeek: 1, startTime: '08:00', endTime: '08:30' }, admin);
          const outsideMs = Date.now() - outside;
          assert.ok(outsideMs < 1_000, `the landing outside the window waited ${outsideMs} ms`);
          let answeredAt: number | null = null;
          const waiting = outcomeOf(masters.update(y, { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' }, admin)).then((outcome) => {
            answeredAt = Date.now();
            return outcome;
          });
          await new Promise((resolve) => setTimeout(resolve, 1_200));
          assert.equal(answeredAt, null, 'the landing in the window is still waiting for the weekday\'s lock after 1.2 s');
          await holder.query('COMMIT');
          const result = await waiting;
          assert.ok(result.ok, `and then it was written: ${!result.ok ? result.text : ''}`);
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
        }
      });

      await check('(ld-7) a förläggning with a room is a lock on all three roads where the row stands, whatever the lesson written from it does, and a lesson whose row is gone or moved is none to the engine (g557 L-1, L-7, g568 M-5; L1)', async () => {
        await reset();
        const roomType = (await one<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'LD Klassrum', now()) RETURNING id`, [school])).id;
        const room = (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, capacity, "roomTypeId", "updatedAt") VALUES ($1, 'LD Sal 1', 30, $2, now()) RETURNING id`, [school, roomType])).id;
        // The post Bild (7A, Z), one lesson of 30 minutes, and the lesson Generera wrote from its förläggning: Monday 12:00-12:30, locked, with a room. The row is added and taken away.
        const post = (
          await one<{ id: string }>(
            `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, 30, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
            [school, year, sZ, klass, tZ.id],
          )
        ).id;
        const written = (
          await one<{ id: string }>(
            `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "roomId", "isLocked", "isGenerated", "fromPlacement", "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, '12:00', '12:30', $6, true, true, true, now()) RETURNING id`,
            [school, year, sZ, klass, tZ.id, room],
          )
        ).id;
        const row = async (present: boolean, start = '12:00'): Promise<void> => {
          await owner.query(`DELETE FROM "TeachingRequirementPlacements" WHERE "requirementId" = $1`, [post]);
          if (present) await owner.query(`INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", "minutes", "roomId", "updatedAt") VALUES ($1, $2, 1, $4::time, 30, $3, now())`, [school, post, room, start]);
        };
        // The lesson written from the row: where it stands, whether it is parked, or taken away.
        const lessonAt = (start: string, parked = false) =>
          owner.query(`UPDATE "MasterLessons" SET "startTime" = $2::time, "endTime" = $2::time + interval '30 minutes', "isParked" = $3 WHERE id = $1`, [written, start, parked]);
        // The three roads' answers to "does X at Monday 11:30-12:00 leave 7A its break" (7A's lock 11:00-11:30 and the lesson from the förläggning 12:00-12:30 stand).
        // 'warned' (L1): the move goes through, since Generera would not be refused, and says that the week as it stands leaves 7A no break.
        const judgeSays = async (): Promise<'refused' | 'warned' | 'ok'> => {
          await reset();
          let warned = false;
          const outcome = await outcomeOf(moveX().then((answer) => void (warned = answer.warnings.some((warning) => warning.code === 'LUNCH_BREAK_TAKEN'))));
          await reset();
          if (outcome.ok) return warned ? 'warned' : 'ok';
          if (outcome.code !== 'MASTER_LESSON_REFUSED') throw new Error(outcome.text);
          return 'refused';
        };
        const worldSays = async (): Promise<'refused' | 'ok'> => {
          const times = await possible.possibleTimes({ lessonId: x, days: [1], from: '11:00', to: '13:00', stepMinutes: 30 } as never, admin);
          // The run that holds the start 11:30: free, or closed (the nine best options say nothing of a start that is free but not among them).
          const run = times.days.find((day) => day.dayOfWeek === 1)?.runs.find((entry) => entry.fromMinutes <= 11 * 60 + 30 && 11 * 60 + 30 <= entry.toMinutes);
          return run !== undefined && (run.kind === 'FREE' || run.kind === 'CHANGE') ? 'ok' : 'refused';
        };
        // The engine's request, built from the rows: is the lesson one of the fixed lessons it is given?
        const engineSays = async (): Promise<'refused' | 'ok'> => {
          const prepared = await prisma.withRls(admin, (tx) => proxy.prepareSchedule(tx, year, admin, {}));
          assert.ok(prepared.ready, 'the week is one Generera builds');
          const locks = prepared.payload.fixedLessons.filter((lock) => lock.dayOfWeek === 1 && lock.startTime.startsWith('12:00'));
          return locks.length > 0 ? 'refused' : 'ok';
        };
        await row(true);
        assert.deepEqual([await judgeSays(), await worldSays(), await engineSays()], ['refused', 'refused', 'refused'], 'with the row behind it the lesson is a lock on all three roads: the break X would take is 7A\'s last');
        await row(false);
        // With no row it is no lock to the engine. It is a lesson on the board all the same, and publishes: a proposal does not take the break from it, and a person's own move is told (L1).
        assert.deepEqual([await judgeSays(), await worldSays(), await engineSays()], ['warned', 'refused', 'ok'], 'with no row behind it the lesson is no lock to the engine, and takes its time in the week as it stands');
        // The row is moved after the lesson was written: the engine is sent the row, so the lesson left at 12:00 is nothing and X may take 11:30.
        await row(true, '13:00');
        assert.deepEqual([await judgeSays(), await worldSays(), await engineSays()], ['warned', 'refused', 'ok'], 'the row stands at 13:00: the lesson left at 12:00 is no lock, and stands on the board');
        // Taken off the board, it takes nothing from anyone.
        await lessonAt('12:00', true);
        assert.deepEqual([await judgeSays(), await worldSays(), await engineSays()], ['ok', 'ok', 'ok'], 'the row stands at 13:00 and the lesson is on the tray: X may take the break');
        await lessonAt('12:00');
        // And the lesson is moved, or parked, while the row stays at 12:00: the row is the lock all the same.
        await row(true);
        await lessonAt('13:00');
        assert.deepEqual([await judgeSays(), await worldSays(), await engineSays()], ['refused', 'refused', 'refused'], 'the lesson stands elsewhere and the row at 12:00 is the lock');
        await lessonAt('12:00', true);
        assert.deepEqual([await judgeSays(), await worldSays(), await engineSays()], ['refused', 'refused', 'refused'], 'the lesson is on the tray and the row at 12:00 is the lock');
        // A förläggning that is not written in yet is the same lock.
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [written]);
        assert.deepEqual([await judgeSays(), await worldSays(), await engineSays()], ['refused', 'refused', 'refused'], 'no lesson is written from the row, which is the lock all the same');
        await owner.query(`DELETE FROM "TeachingRequirementPlacements" WHERE "requirementId" = $1`, [post]);
      });

      await check('(ld-8) the weekday\'s lock is ONE statement and puts the caller\'s lock_timeout back, whatever it was; a shorter one does not shorten the wait (g568)', async () => {
        const { lockLunchDays } = await import('../../src/optimization/regeneration-lock');
        const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
        const real = prototype.query;
        for (const prior of ['0', '1s', '30s']) {
          // Counted on the transaction's own connection: `Client.prototype.query` is the whole process's, and a statement of ANOTHER connection that is sent while the lock is
          // taken is not the lock's (and a weekday lock sent from another connection is not the transaction's either). The transaction's connection is the one the database
          // numbers `pg_backend_pid()`, which is the client's `processID`; it is read before the patch is installed, so that it is not counted.
          const seen: Array<{ pid: number; text: string }> = [];
          const [used, after] = await prisma.withRls(admin, async (tx: any) => {
            await tx.$executeRawUnsafe(`SELECT set_config('lock_timeout', '${prior}', true)`);
            const own = Number(((await tx.$queryRawUnsafe(`SELECT pg_backend_pid() AS pid`)) as Array<{ pid: number }>)[0]!.pid);
            prototype.query = function (this: Client, ...args: unknown[]) {
              const first = args[0] as unknown;
              const text = typeof first === 'string' ? first : typeof first === 'object' && first !== null && 'text' in first ? String((first as { text: unknown }).text) : '';
              seen.push({ pid: (this as unknown as { processID: number }).processID, text });
              return real.apply(this, args);
            };
            try {
              await lockLunchDays(tx, year, [3, 1, 3]);
            } finally {
              prototype.query = real;
            }
            const mine = seen.filter((statement) => statement.pid === own);
            assert.ok(
              mine.some((statement) => /grundschema-lunch-day/.test(statement.text)),
              `with lock_timeout ${prior}: the weekday lock was not sent on the transaction's connection`,
            );
            const row = (await tx.$queryRawUnsafe(`SELECT current_setting('lock_timeout') AS v`)) as Array<{ v: string }>;
            return [mine.length, row[0]!.v];
          });
          assert.equal(used, 1, `with lock_timeout ${prior}: ${used} statements for two weekdays`);
          assert.equal(after, prior, `lock_timeout is ${after} after the lock, the caller had ${prior}`);
        }
        // the caller had 1 s, the holder lets go after 2.5 s: the wait is 5 s, not the caller's 1 s
        const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
        await holder.connect();
        try {
          await holder.query('BEGIN');
          await holder.query(`SELECT pg_advisory_xact_lock(hashtext('grundschema-lunch-day'), hashtext($1::uuid::text || ':' || $2::text))`, [year, 1]);
          setTimeout(() => void holder.query('COMMIT'), 2_500);
          const began = Date.now();
          await prisma.withRls(admin, async (tx: any) => {
            await tx.$executeRawUnsafe(`SELECT set_config('lock_timeout', '1s', true)`);
            await lockLunchDays(tx, year, [1]);
          });
          assert.ok(Date.now() - began >= 2_000, 'it waited for the holder');
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
        }
      });

      await check('(ld-9) a question (dryRun) takes no weekday lock, and a change of many lessons that writes sends none either (the year\'s lock is exclusive): no wait behind a held lock, no deadlock between two questions that name the weekdays the other way round (g568)', async () => {
        await reset();
        const holder = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
        await holder.connect();
        const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
        const real = prototype.query;
        try {
          await holder.query('BEGIN');
          for (const day of [1, 2]) await holder.query(`SELECT pg_advisory_xact_lock(hashtext('grundschema-lunch-day'), hashtext($1::uuid::text || ':' || $2::text))`, [year, day]);
          const began = Date.now();
          const question = await massEdit.edit({ items: [{ lessonId: x, patch: { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' } }], dryRun: true } as never, admin);
          assert.ok(Date.now() - began < 2_000, `the question waited ${Date.now() - began} ms for a lock it has no use for`);
          assert.ok(question, 'the question was answered');
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
        }
        // a change that writes holds the year\'s lock exclusive: nobody writes beside it, so no weekday lock is sent
        let lunchLocks = 0;
        prototype.query = function (this: Client, ...args: unknown[]) {
          const first = args[0] as unknown;
          const text = typeof first === 'string' ? first : typeof first === 'object' && first !== null && 'text' in first ? String((first as { text: unknown }).text) : '';
          if (theApplications(this) && /grundschema-lunch-day/.test(text)) lunchLocks += 1;
          return real.apply(this, args);
        };
        try {
          await reset();
          await massEdit.edit({ items: [{ lessonId: x, patch: { dayOfWeek: 1, startTime: '11:30', endTime: '12:00' } }], dryRun: false } as never, admin);
        } finally {
          prototype.query = real;
        }
        assert.equal(lunchLocks, 0, `${lunchLocks} weekday locks were sent by a change that holds the year exclusively`);
        // two questions over DISJOINT lessons that name the same two weekdays the other way round: only the weekday locks can make them wait for each other
        const teacherX3 = await person('tx3', 'TEACHER');
        const teacherY3 = await person('ty3', 'TEACHER');
        const [subjectX3, subjectY3] = [await subject('LD Gymnastik'), await subject('LD Slöjd')];
        const placeOf3 = async (subjectId: string, teacherId: string, start: string, end: string): Promise<string> =>
          (
            await one<{ id: string }>(
              `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt") VALUES ($1, $2, $3, $4, $5, 5, $6::time, $7::time, true, false, now()) RETURNING id`,
              [school, year, subjectId, klass, teacherId, start, end],
            )
          ).id;
        const [x3, y3] = [await placeOf3(subjectX3, teacherX3.id, '08:00', '08:30'), await placeOf3(subjectY3, teacherY3.id, '09:00', '09:30')];
        for (let round = 0; round < ROUNDS; round += 1) {
          await reset();
          await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 5, "startTime" = '08:00', "endTime" = '08:30' WHERE id = $1`, [x3]);
          await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 5, "startTime" = '09:00', "endTime" = '09:30' WHERE id = $1`, [y3]);
          const first = () => massEdit.edit({ items: [{ lessonId: x, patch: { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' } }, { lessonId: y, patch: { dayOfWeek: 2, startTime: '11:30', endTime: '12:00' } }], dryRun: true } as never, admin);
          const second = () => massEdit.edit({ items: [{ lessonId: y3, patch: { dayOfWeek: 2, startTime: '12:00', endTime: '12:30' } }, { lessonId: x3, patch: { dayOfWeek: 1, startTime: '11:30', endTime: '12:00' } }], dryRun: true } as never, admin);
          const [a, b] = await Promise.all([outcomeOf(round % 2 === 0 ? first() : second()), outcomeOf(round % 2 === 0 ? second() : first())]);
          for (const outcome of [a, b]) assert.ok(outcome.ok, `round ${round}: a question was refused: ${!outcome.ok ? outcome.text : ''}`);
        }
      });

      await check(`(ld-10) Byt plats takes the weekday's lock too: a swap and a move at once, ${ROUNDS} rounds in each start order, write exactly one, and a swap of a lesson against a move of the same lesson meets no deadlock (g568)`, async () => {
        const { SwapsService } = await import('../../src/swaps/swaps.service');
        const swaps = app.get(SwapsService, { strict: false });
        const classC = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'LD 7C', 'CLASS', 7, now()) RETURNING id`, [school, year])).id;
        const teacherC = await person('tc', 'TEACHER');
        const subjectC = await subject('LD Idrott');
        // M1: 7C's locked lesson Monday 12:00-12:30 (locked so that reset() keeps it), the one X changes places with. X to Monday 12:00 leaves 7A 11:30-12:00 (alone: fine); Y to Monday 11:30 leaves 12:00-12:30 (alone: fine); both leave nothing.
        const m1 = (
          await one<{ id: string }>(
            `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, '12:00', '12:30', true, false, now()) RETURNING id`,
            [school, year, subjectC, classC, teacherC.id],
          )
        ).id;
        // (ld-7) leaves the lesson it wrote from a förläggning behind (locked, 7A, Monday 12:00): it is no part of this check
        await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "fromPlacement" = true`, [year]);
        const inWindowOf7A = async (): Promise<number> => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "dayOfWeek" = 1 AND "startTime" >= '11:30' AND "startTime" < '12:30'`, [year, klass])).n);
        const resetSwap = async () => {
          await reset();
          await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 1, "startTime" = '12:00', "endTime" = '12:30', "isLocked" = true WHERE id = $1`, [m1]);
        };
        const swapXM1 = () =>
          swaps.apply(
            {
              lessonId: x,
              alsoPicked: [m1],
              moves: [
                { lessonId: x, from: { dayOfWeek: 2, startTime: '08:00', endTime: '08:30' }, to: { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' } },
                { lessonId: m1, from: { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' }, to: { dayOfWeek: 2, startTime: '08:00', endTime: '08:30' } },
              ],
            } as never,
            admin,
          );
        const moveYEarly = () => masters.update(y, { dayOfWeek: 1, startTime: '11:30', endTime: '12:00' }, admin);
        for (const order of ['swap first', 'move first'] as const) {
          for (let round = 0; round < ROUNDS; round += 1) {
            await resetSwap();
            const [a, b] = order === 'swap first' ? [outcomeOf(swapXM1()), outcomeOf(moveYEarly())] : [outcomeOf(moveYEarly()), outcomeOf(swapXM1())];
            const [oa, ob] = await Promise.all([a, b]);
            for (const outcome of [oa, ob]) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock in round ${round} (${order}): ${!outcome.ok ? outcome.text : ''}`);
            assert.equal([oa, ob].filter((outcome) => outcome.ok).length, 1, `${order}, round ${round}: ${JSON.stringify([oa, ob].map((o) => (o.ok ? 'ok' : o.code)))} (7A is left with no break when both are written)`);
            assert.equal(await inWindowOf7A(), 1, `${order}, round ${round}: two lessons of 7A lie in the window`);
          }
        }
        // The same lesson in both: the swap holds its rows and then asks for the weekday's lock; a move of one of them takes the weekday's lock first and reaches the row last, unless it holds the row
        // before the lock (the move is slowed before its UPDATE so that the swap has its rows by then).
        const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
        const real = prototype.query;
        const { AsyncLocalStorage } = await import('node:async_hooks');
        const tagged = new AsyncLocalStorage<string>();
        prototype.query = function (this: Client, ...args: unknown[]) {
          const first = args[0] as unknown;
          const text = typeof first === 'string' ? first : typeof first === 'object' && first !== null && 'text' in first ? String((first as { text: unknown }).text) : '';
          if (tagged.getStore() === 'move' && /^\s*UPDATE "public"\."MasterLessons"/.test(text)) return new Promise((resolve) => setTimeout(resolve, 400)).then(() => real.apply(this, args));
          return real.apply(this, args);
        };
        try {
          for (let round = 0; round < Math.min(ROUNDS, 8); round += 1) {
            await resetSwap();
            const move = outcomeOf(tagged.run('move', () => masters.update(x, { dayOfWeek: 1, startTime: '11:30', endTime: '12:00' }, admin)));
            await new Promise((resolve) => setTimeout(resolve, 120));
            const swap = outcomeOf(swapXM1());
            const [om, os] = await Promise.all([move, swap]);
            for (const outcome of [om, os]) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock in round ${round}: ${!outcome.ok ? outcome.text : ''}`);
          }
        } finally {
          prototype.query = real;
        }
      });

      // Two writers that each hold a row and ask for the weekday's lock, and a third that holds the weekday's lock and writes the row after it, deadlock. The year, the rows, the weekday, in every road
      // (g568b): the card holds the whole block with its own lessons before its weekday, and a swap that lays a lesson from the tray holds that lesson with the moves'. `gated` starts the hand edit
      // when the other holds the weekday's lock and holds that one's first write back, so that the two meet in every round and not by luck.
      const { AsyncLocalStorage } = await import('node:async_hooks');
      const { BoardTrayService } = await import('../../src/board-tray/board-tray.service');
      const { SwapsService: SwapsForOrder } = await import('../../src/swaps/swaps.service');
      const metClient = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const textOfCall = (args: unknown[]): string => {
        const first = args[0] as unknown;
        return typeof first === 'string' ? first : typeof first === 'object' && first !== null && 'text' in first ? String((first as { text: unknown }).text) : '';
      };
      const gated = async (holder: () => Promise<unknown>, editor: () => Promise<unknown>, rounds: number, reset: () => Promise<void>): Promise<Outcome[]> => {
        const tags = new AsyncLocalStorage<string>();
        const real = metClient.query;
        const seen: Outcome[] = [];
        try {
          for (let round = 0; round < rounds; round += 1) {
            await reset();
            let open!: () => void;
            const holds = new Promise<void>((resolve) => (open = resolve));
            let slowed = false;
            metClient.query = function (this: Client, ...args: unknown[]) {
              const text = textOfCall(args);
              const who = tags.getStore();
              if (who === 'holder' && /grundschema-lunch-day/.test(text)) return (real.apply(this, args) as Promise<unknown>).then((value) => (open(), value));
              if (who === 'holder' && !slowed && /^\s*UPDATE "public"\."MasterLessons"/.test(text)) {
                slowed = true;
                return new Promise((resolve) => setTimeout(resolve, 600)).then(() => real.apply(this, args));
              }
              if (who === 'editor' && /grundschema-lunch-day/.test(text)) return Promise.race([holds, new Promise((resolve) => setTimeout(resolve, 4_000))]).then(() => real.apply(this, args));
              return real.apply(this, args);
            };
            const [a, b] = await Promise.all([outcomeOf(tags.run('holder', holder)), outcomeOf(tags.run('editor', editor))]);
            seen.push(a, b);
          }
        } finally {
          metClient.query = real;
        }
        return seen;
      };

      await check(`(ld-11) a block card moved into the window and a hand edit of a lesson of the block's OTHER card, and of a lesson of the card itself, ${Math.min(ROUNDS, 8)} rounds each that meet: no deadlock (the rows before the weekday's lock in every road; g568b)`, async () => {
        const classB = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'LD 7B', 'CLASS', 7, now()) RETURNING id`, [school, year])).id;
        const [tBa, tBb] = [await person('tba', 'TEACHER'), await person('tbb', 'TEACHER')];
        const [sBa, sBb] = [await subject('LD Block A'), await subject('LD Block B')];
        const block = (await one<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'LD block', now()) RETURNING id`, [school, year])).id;
        for (const [groupId, subjectId, teacherId] of [[klass, sBa, tBa.id], [classB, sBb, tBb.id]] as const) {
          await owner.query(`INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, 30, 'ALL_WEEKS'::"LessonRecurrence", $6, now())`, [school, year, subjectId, groupId, teacherId, block]);
        }
        const at = async (groupId: string, subjectId: string, teacherId: string, day: number): Promise<string> =>
          (
            await one<{ id: string }>(
              `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, '10:00', '10:30', false, false, now()) RETURNING id`,
              [school, year, subjectId, groupId, teacherId, day],
            )
          ).id;
        const [cardA, cardB, otherA, otherB] = [await at(klass, sBa, tBa.id, 4), await at(classB, sBb, tBb.id, 4), await at(klass, sBa, tBa.id, 5), await at(classB, sBb, tBb.id, 5)];
        const home = async () => {
          // the school as this check wants it: what the checks before it left is taken away, 7A's lock, X and Y stand where they began
          await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND id <> ALL($2::uuid[])`, [year, [lockA, x, y, cardA, cardB, otherA, otherB]]);
          await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 2, "startTime" = '08:00', "endTime" = '08:30', "isLocked" = false WHERE id = $1`, [x]);
          await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 2, "startTime" = '09:00', "endTime" = '09:30', "isLocked" = false WHERE id = $1`, [y]);
          for (const [id, day] of [[cardA, 4], [cardB, 4], [otherA, 5], [otherB, 5]] as const) await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = '10:00', "endTime" = '10:30', "isLocked" = false, "isGenerated" = false WHERE id = $1`, [id, day]);
        };
        const seen = await gated(
          () => masters.moveBlockCard({ lessonIds: [cardA, cardB], dayOfWeek: 1, startTime: '11:30', endTime: '12:00' } as never, admin),
          () => masters.update(otherA, { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' }, admin),
          Math.min(ROUNDS, 8),
          home,
        );
        if (process.env['PROBE_DEBUG']) console.log('     (ld-11) outcomes', JSON.stringify(seen.map((o) => (o.ok ? 'ok' : o.deadlock ? '40P01' : o.text.slice(0, 330)))));
        for (const outcome of seen) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock: ${!outcome.ok ? outcome.text : ''}`);
        // The other way round: a hand edit of a lesson of the card itself holds its row, then the weekday's lock; the card holds its lessons' rows first and asks for the weekday's lock after them. The edit
        // that holds the weekday's lock first (gated) is the one that must have held its row before it: otherwise it writes the row last, and the two wait for each other.
        const again = await gated(
          () => masters.update(cardA, { dayOfWeek: 1, startTime: '12:00', endTime: '12:30' }, admin),
          () => masters.moveBlockCard({ lessonIds: [cardA, cardB], dayOfWeek: 1, startTime: '11:30', endTime: '12:00' } as never, admin),
          Math.min(ROUNDS, 8),
          home,
        );
        for (const outcome of again) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock (the edit of the card's own lesson): ${!outcome.ok ? outcome.text : ''}`);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [[cardA, cardB, otherA, otherB]]);
      });

      await check(`(ld-12) a swap that lays a lesson from the tray and a hand edit of that lesson (Sätt tillbaka), ${Math.min(ROUNDS, 8)} rounds that meet: no deadlock (the swap holds the lesson with the moves' before the weekday's lock; g568b)`, async () => {
        const teacherP = await person('tp', 'TEACHER');
        const subjectP = await subject('LD Bricka');
        const post = (
          await one<{ id: string }>(
            `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, 30, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
            [school, year, subjectP, klass, teacherP.id],
          )
        ).id;
        const brick = (
          await one<{ id: string }>(
            `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "isParked", "updatedAt") VALUES ($1, $2, $3, $4, $5, 3, '14:00', '14:30', false, false, true, now()) RETURNING id`,
            [school, year, subjectP, klass, teacherP.id],
          )
        ).id;
        const trays = app.get(BoardTrayService, { strict: false });
        const swapsService = app.get(SwapsForOrder, { strict: false });
        const home = async () => {
          await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND id <> ALL($2::uuid[])`, [year, [lockA, x, y, brick]]);
          await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 2, "startTime" = '08:00', "endTime" = '08:30', "isLocked" = false WHERE id = $1`, [x]);
          await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 3, "startTime" = '14:00', "endTime" = '14:30', "isParked" = true, "isLocked" = false WHERE id = $1`, [brick]);
        };
        const layWithSwap = async () => {
          const tray = await trays.trayOfYear(year, klass, admin);
          const part = tray.bricks.find((entry: { postId: string }) => entry.postId === post);
          assert.ok(part, 'the brick is on the tray');
          return swapsService.apply(
            {
              forBrick: true,
              moves: [{ lessonId: x, from: { dayOfWeek: 2, startTime: '08:00', endTime: '08:30' }, to: { dayOfWeek: 2, startTime: '14:00', endTime: '14:30' } }],
              lay: { academicYearId: year, postId: post, teacherId: part.teacherId ?? null, minutes: part.minutes, partKey: part.partKey, lessonId: part.lessonId ?? undefined, dayOfWeek: 1, startTime: '11:30' },
            } as never,
            admin,
          );
        };
        const seen = await gated(layWithSwap, () => masters.update(brick, { isParked: false, dayOfWeek: 1, startTime: '12:00', endTime: '12:30' }, admin), Math.min(ROUNDS, 8), home);
        for (const outcome of seen) assert.ok(!(!outcome.ok && outcome.deadlock), `a deadlock: ${!outcome.ok ? outcome.text : ''}`);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [brick]);
        await owner.query(`DELETE FROM "TeachingRequirements" WHERE id = $1`, [post]);
      });

      // E7a, lunchdomaren och datum: a lesson with dates is a lock in the periods it runs in, so a landing of a lesson with dates meets the same weekday's lock as any other landing (the order is the year's lock, the
      // rows, the weekday's lock: regeneration-lock.ts), and two landings that leave a class no break only in the weeks they share are both written when they share none. A change of the dates alone (L-7) is a
      // landing in place. WRITE_CONFLICT counts as a deadlock (outcomeOf): a road that maps a deadlock to it must not be able to meet one here (g568b M-2).
      await check(`(ld-13) lessons with dates: a dated landing against another landing, dated or not, and against a change of the dates alone, ${Math.min(ROUNDS, 10)} rounds in each start order: no deadlock, and a class is never left without a break in the weeks two landings share`, async () => {
        const rounds = Math.min(ROUNDS, 10);
        const teacherZ = await person('tz13', 'TEACHER');
        const subjectZ = await subject('LD Dated');
        // Z: 7A's locked lesson Monday 12:00-12:30 in the autumn's first weeks only. X to Monday 11:30-12:00 in later weeks is alone with 7A's lock 11:00-11:30 (the break is 12:00-12:30); once Z runs into
        // those weeks too, X's landing and Z's new dates leave 7A nothing there, and the two changes are asked against each other.
        const z = (
          await one<{ id: string }>(
            `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "startDate", "endDate", "updatedAt") VALUES ($1, $2, $3, $4, $5, 1, '12:00', '12:30', true, false, '2095-09-04', '2095-10-02', now()) RETURNING id`,
            [school, year, subjectZ, klass, teacherZ.id],
          )
        ).id;
        const resetDated = async () => {
          await reset();
          await owner.query(`UPDATE "MasterLessons" SET "startDate" = NULL, "endDate" = NULL WHERE id IN ($1, $2)`, [x, y]);
          await owner.query(`UPDATE "MasterLessons" SET "startDate" = '2095-09-04', "endDate" = '2095-10-02', "startTime" = '12:00', "endTime" = '12:30' WHERE id = $1`, [z]);
        };
        const moveXTo = (weeks: object) => masters.update(x, { dayOfWeek: 1, startTime: '11:30', endTime: '12:00', ...weeks } as never, admin);
        const moveYTo = (weeks: object) => masters.update(y, { dayOfWeek: 1, startTime: '12:00', endTime: '12:30', ...weeks } as never, admin);
        const extendZ = () => masters.update(z, { startDate: '2095-09-04', endDate: '2095-12-17' } as never, admin);
        const dated = (startDate: string, endDate: string) => ({ startDate, endDate });
        // Where Z is Monday 12:00 in its own weeks (2095-09-04 to 2095-10-02), X's landing has 11:30 and leaves nothing in the weeks it shares with Z: Z's weeks are not touched by the pairs without Z.
        const pairs: Array<{ name: string; first: () => Promise<unknown>; second: () => Promise<unknown>; written: number; withZ: boolean }> = [
          { name: 'dated X, undated Y', first: () => moveXTo(dated('2095-09-04', '2095-12-17')), second: () => moveYTo({}), written: 1, withZ: false },
          { name: 'dated X, dated Y, weeks that meet', first: () => moveXTo(dated('2095-09-04', '2095-12-17')), second: () => moveYTo(dated('2095-11-06', '2096-02-02')), written: 1, withZ: false },
          { name: 'dated X, dated Y, weeks that do not meet', first: () => moveXTo(dated('2095-09-04', '2095-10-15')), second: () => moveYTo(dated('2095-10-30', '2095-12-17')), written: 2, withZ: false },
          { name: 'dated X against a change of the dates of Z alone', first: () => moveXTo(dated('2095-11-06', '2095-12-17')), second: extendZ, written: 1, withZ: true },
        ];
        for (const pair of pairs) {
          for (const order of ['first then second', 'second then first'] as const) {
            for (let round = 0; round < rounds; round += 1) {
              await resetDated();
              // The pairs without Z hold Z away from the window: it is the autumn's first weeks, which none of them reaches before 2095-09-04, and its own 12:00 is moved out of the way.
              if (!pair.withZ) await owner.query(`UPDATE "MasterLessons" SET "startTime" = '15:00', "endTime" = '15:30' WHERE id = $1`, [z]);
              const run = order === 'first then second' ? [pair.first, pair.second] : [pair.second, pair.first];
              const outcomes = await Promise.all(run.map((go) => outcomeOf(go())));
              for (const outcome of outcomes) assert.ok(!(!outcome.ok && outcome.deadlock), `${pair.name}, ${order}, round ${round}: a deadlock or a write conflict: ${!outcome.ok ? outcome.text : ''}`);
              assert.equal(outcomes.filter((outcome) => outcome.ok).length, pair.written, `${pair.name}, ${order}, round ${round}: ${JSON.stringify(outcomes.map((o) => (o.ok ? 'ok' : o.code)))}`);
              if (pair.written === 1) assert.ok(outcomes.some(noLunchRefusal), `${pair.name}, ${order}, round ${round}: the one that was not written is refused as a rule (${JSON.stringify(outcomes.map((o) => (o.ok ? 'ok' : o.code)))})`);
            }
          }
        }
        // What a dated landing costs beside an undated one: the läsår's days and the other weekdays' dates are read once for the call.
        const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
        const real = prototype.query;
        const count = async (weeks: object, zDated: boolean, outside = false, xHasWeeks = false): Promise<number> => {
          await resetDated();
          // Z stands away from the window (15:00); with dates of its own it is a dated lock of the weekday the judge reads, without it nothing on the weekday is dated but the landing.
          await owner.query(`UPDATE "MasterLessons" SET "startTime" = '15:00', "endTime" = '15:30', "startDate" = $2::date, "endDate" = $3::date WHERE id = $1`, [z, zDated ? '2095-09-04' : null, zDated ? '2095-10-02' : null]);
          // X already has the weeks it is moved with: it moves nothing of the periods.
          if (xHasWeeks) await owner.query(`UPDATE "MasterLessons" SET "startDate" = '2095-09-04', "endDate" = '2095-12-17' WHERE id = $1`, [x]);
          let sent = 0;
          prototype.query = function (this: Client, ...args: unknown[]) {
            if (theApplications(this)) sent += 1;
            return real.apply(this, args);
          };
          try {
            await (outside ? masters.update(x, { dayOfWeek: 1, startTime: '08:00', endTime: '08:30', ...weeks } as never, admin) : moveXTo(weeks));
          } finally {
            prototype.query = real;
          }
          return sent;
        };
        const measured = async (weeks: object, zDated: boolean, outside = false, xHasWeeks = false): Promise<number> => median([await count(weeks, zDated, outside, xHasWeeks), await count(weeks, zDated, outside, xHasWeeks), await count(weeks, zDated, outside, xHasWeeks)]);
        const long = dated('2095-09-04', '2095-12-17');
        const [undatedSent, datedSent, datedWithZ] = [await measured({}, false), await measured(long, false), await measured(long, true)];
        console.log(`        (ld-13) a move into the window sends ${undatedSent} statements; the same move with dates ${datedSent} (nothing else on the weekday dated) and ${datedWithZ} (a dated lock on the weekday too)`);
        assert.ok(datedSent - undatedSent <= 8, `a dated landing costs ${datedSent - undatedSent} statements more than an undated one`);
        // A landing with weeks of its own is asked wherever it lies (it can move the periods for another class), so one at 08:00 reads the weekday, the cut and the läsår too.
        const [outsideUndated, outsideDated] = [await measured({}, false, true), await measured(long, false, true)];
        const outsideKept = await measured(long, false, true, true);
        console.log(`        (ld-13) a move to 08:00 sends ${outsideUndated} statements; given dates ${outsideDated}; of a lesson that has them already ${outsideKept}`);
        assert.ok(outsideKept - outsideUndated <= 2, `a lesson that keeps its weeks costs ${outsideKept - outsideUndated} statements more outside the window`);
        assert.ok(outsideDated - outsideUndated <= 16, `a dated landing outside the window costs ${outsideDated - outsideUndated} statements more than an undated one`);
        await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [z]);
      });

      await check(`(ld-6) the cost: statements and time of a move into the window against one outside it, ${ROUNDS} each`, async () => {
        const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
        const real = prototype.query;
        const run = async (day: number, start: string, end: string): Promise<{ statements: number; ms: number }> => {
          let sent = 0;
          prototype.query = function (this: Client, ...args: unknown[]) {
            if (theApplications(this)) sent += 1;
            return real.apply(this, args);
          };
          const began = Date.now();
          try {
            await masters.update(x, { dayOfWeek: day, startTime: start, endTime: end }, admin);
          } finally {
            prototype.query = real;
          }
          return { statements: sent, ms: Date.now() - began };
        };
        const outside: Array<{ statements: number; ms: number }> = [];
        const inside: Array<{ statements: number; ms: number }> = [];
        for (let round = 0; round < ROUNDS; round += 1) {
          await reset();
          outside.push(await run(3, '08:00', '08:30'));
          await reset();
          inside.push(await run(1, '11:30', '12:00'));
        }
        console.log(`        (ld-6) outside the window: ${median(outside.map((r) => r.statements))} statements, median ${median(outside.map((r) => r.ms))} ms; in it: ${median(inside.map((r) => r.statements))} statements, median ${median(inside.map((r) => r.ms))} ms`);
      });
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error: unknown) => console.error(`the probe's school was not dropped: ${summarise(error)}`));
    await owner.end();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nlunchdagen probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
