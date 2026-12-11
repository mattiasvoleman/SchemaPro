/**
 * Förläggningarna håller växlingstiden (E12b), mot Postgres och, för det sista steget, med den RIKTIGA motorn: en skola vars ramtid har 5 minuter mellan lektionerna.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5599/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5599/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8941 AI_ENGINE_API_KEY=<motorns API_KEY> AI_ENGINE_TIMEOUT_MS=120000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   node_modules/.bin/ts-node --transpile-only scripts/test/probe-forlagg-vaxlingstid.ts
 *
 * Utan motor (PROBE_NO_ENGINE=1, eller utan AI_ENGINE_URL) hoppas (fv-d) över; de andra går att köra i Database-jobbet.
 *
 *   (fv-a) en förläggning som sparas: en NY rad som står närmare en lektion Generera behåller än ramtidens minuter nekas som CHANGEOVER (vems minuter, hur många, vilken lektion), fem minuter ifrån går;
 *          en rad posten redan har får stå (med en varning i svaret), men en ÄNDRAD (en annan sal) nekas; en ny rad hos en annan post intill en sparad rad nekas;
 *   (fv-b) samma för ett blocks lektion, per medlem: bara den medlem vars rad ändrats nekas;
 *   (fv-c) Skriv in förläggningarna lämnar raden som står för tätt, nämner den som CHANGEOVER, och rör inte lektionen som redan skrevs av den;
 *   (fv-d) motorn: varningens `refuses` är samma som vad Generera gör. Två lås intill varandra: varnar utan att vägra, och motorn lägger veckan; en rad utan sal intill ett lås: varnar att Generera
 *          vägrar, och motorn vägrar (PLACED_LESSON_IN_THE_WAY); ett blocks lektion med salar för alla medlemmar intill ett lås: ett block är alltid fästen, så varnar att Generera vägrar,
 *          och motorn vägrar.
 *
 * Ett steg som faller skriver sin FAIL-rad och körningen går vidare. Utgångskoden är 1 för varje FAIL. En egen skola, planterad och borttagen av provet.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

const SLUG = 'probe-forlagg-vaxlingstid';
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

/** The body of the 409 a refused save answers with. */
async function refusalOf(work: Promise<unknown>): Promise<{ code?: string; params: Record<string, unknown> }> {
  try {
    await work;
  } catch (error) {
    assert.ok(error instanceof HttpException, `expected an HttpException, got ${summarise(error)}`);
    assert.equal(error.getStatus(), 409);
    const body = error.getResponse() as { code?: string; params?: Record<string, unknown> };
    return { ...(body.code ? { code: body.code } : {}), params: body.params ?? {} };
  }
  throw new assert.AssertionError({ message: 'the call was not refused' });
}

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
    const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
    const { RequirementPlacementsService } = await import('../../src/requirement-placements/requirement-placements.service');
    const { BlockPlacementsService } = await import('../../src/requirement-placements/block-placements.service');
    const { PlacementWriteInService } = await import('../../src/requirement-placements/placement-write-in.service');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      const get = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
      const proxy = get(OptimizationProxyService);
      const placements = get(RequirementPlacementsService);
      const blocks = get(BlockPlacementsService);
      const writeIn = get(PlacementWriteInService);
      const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
      const all = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

      // ---- the school: åk 7 (NIOARIG, so the ramtid for åk 7-9 reads them), ramtid with 5 minutes, six classes, five teachers, ten rooms
      const school = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('Probe förläggning och växlingstid', $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
      const year = (
        await one<{ id: string }>(
          `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'Probe 2095/96', '2095-08-20', '2096-06-10', true, 'NIOARIG', now()) RETURNING id`,
          [school],
        )
      ).id;
      let counter = 0;
      const person = async (label: string, role: string, groupId?: string) => {
        counter += 1;
        const authId = randomUUID();
        const row = await one<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
           VALUES ($1, $2, $3, 'Vaxling', $4, $5, $6, true, $7, now()) RETURNING id`,
          [school, `${SLUG}-${label}-${counter}@example.invalid`, label, role, role === 'SCHOOL_ADMIN' ? 'FULL' : null, authId, groupId ?? null],
        );
        return { id: row.id, authId };
      };
      const adminRow = await person('admin', 'SCHOOL_ADMIN');
      const admin = { authId: adminRow.authId, userId: adminRow.id, schoolId: school, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', channel: 'WEB', hrRead: false } as AuthenticatedUser;
      const roomType = (await one<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'FV Klassrum', now()) RETURNING id`, [school])).id;
      const rooms: string[] = [];
      for (let i = 1; i <= 10; i++) rooms.push((await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, capacity, "roomTypeId", "updatedAt") VALUES ($1, $2, 30, $3, now()) RETURNING id`, [school, `FV sal ${i}`, roomType])).id);
      const room = (n: number): string => rooms[n - 1]!;
      const group = async (name: string) => {
        const id = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 7, now()) RETURNING id`, [school, year, name])).id;
        await person(`elev-${name}`, 'STUDENT', id);
        return id;
      };
      const subject = async (name: string) => (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "requiredRoomTypeId", "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [school, name, roomType])).id;
      const [g7a, g7b, g7c, g7d, g7e, g7f] = [await group('FV 7A'), await group('FV 7B'), await group('FV 7C'), await group('FV 7D'), await group('FV 7E'), await group('FV 7F')];
      const [t1, t2, t3, t4, t5] = [(await person('t1', 'TEACHER')).id, (await person('t2', 'TEACHER')).id, (await person('t3', 'TEACHER')).id, (await person('t4', 'TEACHER')).id, (await person('t5', 'TEACHER')).id];
      const [sMa, sSv, sEn, sNo, sSo, sSpa, sTy] = [await subject('FV Matematik'), await subject('FV Svenska'), await subject('FV Engelska'), await subject('FV NO'), await subject('FV Samhällskunskap'), await subject('FV Spanska'), await subject('FV Tyska')];
      await owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "startTime", "endTime", "changeoverMinutes", "updatedAt") VALUES ($1, 7, 9, '08:00', '16:00', 5, now())`, [school]);
      const post = async (groupId: string, subjectId: string, teacherId: string, lessons: number, lengths: number[] = [], blockId: string | null = null) =>
        (
          await one<{ id: string }>(
            `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", "lessonLengths", "blockId", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, 60, $7, $8, now()) RETURNING id`,
            [school, year, subjectId, groupId, teacherId, lessons, lengths, blockId],
          )
        ).id;
      const p1 = await post(g7a, sMa, t1, 2, [60, 55]); // t1 teaches 7A, one lesson of 60 and one of 55 minutes
      const p2 = await post(g7b, sSv, t1, 2); // and 7B
      const p3 = await post(g7c, sEn, t2, 2);
      const p4 = await post(g7d, sNo, t3, 1);
      const blockId = (await one<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'FV Språkval', now()) RETURNING id`, [school, year])).id;
      const m1 = await post(g7e, sSpa, t4, 1, [], blockId);
      const m2 = await post(g7f, sTy, t5, 1, [], blockId);
      // Two locks the school made by hand: t1's lesson with 7D on Tuesday 11:00-12:00 (K1), t4's with 7C on Wednesday 11:00-12:00 (K2).
      const lock = (groupId: string, subjectId: string, teacherId: string, roomId: string, day: number) =>
        owner.query(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, '11:00', '12:00', true, false, now())`,
          [school, year, subjectId, groupId, teacherId, roomId, day],
        );
      await lock(g7d, sSo, t1, room(9), 2);
      await lock(g7c, sSo, t4, room(9), 3);

      const slot = (dayOfWeek: number, startTime: string, minutes: number, roomId?: string) => ({ dayOfWeek, startTime, minutes, recurrence: 'ALL_WEEKS' as const, ...(roomId ? { roomId } : {}) });
      const save = (requirementId: string, list: ReturnType<typeof slot>[]) => placements.replace(requirementId, { placements: list } as never, admin);
      const bslot = (dayOfWeek: number, startTime: string, minutes: number, roomOf: Record<string, string> = {}) => ({ dayOfWeek, startTime, minutes, rooms: Object.entries(roomOf).map(([requirementId, roomId]) => ({ requirementId, roomId })) });
      const bsave = (list: ReturnType<typeof bslot>[]) => blocks.replace(blockId, { placements: list } as never, admin);
      const insertRow = async (requirementId: string, day: number, start: string, minutes: number, roomId: string | null) =>
        (
          await one<{ id: string }>(
            `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", "minutes", "roomId", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, now()) RETURNING id`,
            [school, requirementId, day, start, minutes, roomId],
          )
        ).id;
      const insertBlockRow = async (day: number, start: string, minutes: number, roomOf: Record<string, string>) => {
        const id = (await one<{ id: string }>(`INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", "minutes", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, now()) RETURNING id`, [school, blockId, year, day, start, minutes])).id;
        for (const [requirementId, roomId] of Object.entries(roomOf)) await owner.query(`INSERT INTO "TeachingBlockPlacementRooms" ("schoolId", "placementId", "requirementId", "roomId", "updatedAt") VALUES ($1, $2, $3, $4, now())`, [school, id, requirementId, roomId]);
        return id;
      };
      const clear = async () => {
        await owner.query(`DELETE FROM "TeachingRequirementPlacements" WHERE "schoolId" = $1`, [school]);
        await owner.query(`DELETE FROM "TeachingBlockPlacements" WHERE "schoolId" = $1`, [school]);
        await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND ("fromPlacement" OR "isGenerated")`, [year]);
      };
      const changeover = <W extends { code: string; refuses: boolean }>(found: readonly W[], refuses: boolean): W[] => found.filter((warning) => warning.code === 'CHANGEOVER' && warning.refuses === refuses);

      await check('(fv-a) en förläggning: ny rad nekas som CHANGEOVER, en sparad får stå med en varning, en ändrad nekas', false, async () => {
        const refused = await refusalOf(save(p1, [slot(2, '10:00', 60, room(1))]));
        assert.equal(refused.code, 'REQUIREMENT_PLACEMENT_REFUSED');
        assert.deepEqual(
          { reason: refused.params['reason'], resource: refused.params['resource'], minutes: refused.params['minutes'], className: refused.params['className'], start: refused.params['start'] },
          { reason: 'CHANGEOVER', resource: 'TEACHER', minutes: 5, className: 'FV 7D', start: '11:00' },
        );
        assert.equal((await all(`SELECT 1 FROM "TeachingRequirementPlacements" WHERE "requirementId" = $1`, [p1])).length, 0, 'a refused save writes nothing');
        await save(p1, [slot(2, '09:55', 60, room(1))]); // five minutes ahead of the lock: held
        await clear();
        await insertRow(p1, 2, '10:00', 60, room(1)); // saved before the rule: stands too close
        const week = await placements.boardOfYear(year, admin);
        assert.deepEqual(changeover(week.warnings, false).map((warning) => warning.requirementId), [p1], 'the week warns of the saved row, with Generera not refusing for it (it has a room and the lock is a lock)');
        const again = await save(p1, [slot(2, '10:00', 60, room(1))]);
        assert.deepEqual(again.verdicts, [{ index: 0, ok: true }]);
        assert.equal(changeover(again.warnings ?? [], false).length, 1, 'the save answers with the warning');
        const withAnother = await save(p1, [slot(2, '10:00', 60, room(1)), slot(4, '09:00', 55, room(1))]);
        assert.equal(withAnother.placements.length, 2, 'a new row far from everything is saved beside the one that stands');
        await clear();
        await insertRow(p1, 2, '10:00', 60, room(1));
        const changed = await refusalOf(save(p1, [slot(2, '10:00', 60, room(2))]));
        assert.equal(changed.params['reason'], 'CHANGEOVER', 'another room is a changed row');
        await save(p1, [slot(2, '10:00', 55, room(1))]); // shorter: five minutes ahead of the lock now
        await clear();
        await insertRow(p1, 2, '10:00', 60, room(1));
        const next = await refusalOf(save(p2, [slot(2, '09:00', 60, room(3))])); // a new row of another post of t1, ending where the saved row starts
        assert.deepEqual([next.params['reason'], next.params['otherKind']], ['CHANGEOVER', 'PLACEMENT']);
        await clear();
      });

      await check('(fv-b) ett blocks lektion: bara den medlems rad som ändrats nekas', false, async () => {
        const refused = await refusalOf(bsave([bslot(3, '10:00', 60, { [m1]: room(5), [m2]: room(6) })]));
        assert.equal(refused.code, 'BLOCK_PLACEMENT_REFUSED');
        assert.deepEqual([refused.params['requirementId'], refused.params['reason'], refused.params['minutes']], [m1, 'CHANGEOVER', 5]);
        await bsave([bslot(3, '09:55', 60, { [m1]: room(5), [m2]: room(6) })]);
        await clear();
        await insertBlockRow(3, '10:00', 60, { [m1]: room(5), [m2]: room(6) });
        await bsave([bslot(3, '10:00', 60, { [m1]: room(5), [m2]: room(6) })]); // unchanged: stands
        await bsave([bslot(3, '10:00', 60, { [m1]: room(5), [m2]: room(7) })]); // the other member's room: not the member that stands too close
        const changed = await refusalOf(bsave([bslot(3, '10:00', 60, { [m1]: room(7), [m2]: room(6) })]));
        assert.equal(changed.params['requirementId'], m1);
        await clear();
      });

      await check('(fv-c) Skriv in förläggningarna lämnar raden som står för tätt och rör inte lektionen som redan skrevs av den', false, async () => {
        const ok = await insertRow(p3, 1, '09:00', 60, room(1));
        await insertRow(p1, 2, '10:00', 60, room(2)); // too close to the lock
        await insertRow(p4, 4, '09:00', 60, null); // no room: left as always
        const preview = await writeIn.preview(year, admin);
        assert.deepEqual(preview.notWritten.map((left) => [left.reason, left.verdict?.reason ?? null]).sort(), [['NO_ROOM', null], ['REFUSED', 'CHANGEOVER']]);
        const wrote = await writeIn.write(year, admin);
        assert.equal(wrote.lessonsWritten, 1);
        const before = await all<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "fromPlacement"`, [year]);
        assert.equal(before.length, 1);
        // A lock next to the lesson that was written (t2's, after 08:00-09:00 on Monday): its row now stands too close, and its lesson stays.
        await owner.query(`UPDATE "TeachingRequirementPlacements" SET "startTime" = '08:00' WHERE id = $1`, [ok]);
        assert.equal((await writeIn.write(year, admin)).lessonsWritten, 1, 'the row moved to 08:00 is written again (replaced)');
        const written = await all<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "fromPlacement" AND "studentGroupId" = $2`, [year, g7c]);
        await owner.query(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, 1, '09:00', '10:00', true, false, now())`,
          [school, year, sSo, g7d, t2, room(9)],
        );
        const left = await writeIn.write(year, admin);
        assert.equal(left.lessonsWritten, 0);
        assert.ok(left.notWritten.some((row) => row.verdict?.reason === 'CHANGEOVER'), 'the row that now stands too close is named');
        const after = await all<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "fromPlacement" AND "studentGroupId" = $2`, [year, g7c]);
        assert.deepEqual(after.map((row) => row.id), written.map((row) => row.id), 'the lesson the row wrote stays, with its id');
        await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isGenerated" = false AND "dayOfWeek" = 1 AND "startTime" = '09:00'`, [year]);
        await clear();
      });

      await check('(fv-d) motorn: varningens `refuses` är vad Generera gör', true, async () => {
        const generate = async () => {
          const answer = await proxy.triggerScheduling(year, admin);
          return { status: answer.status, codes: (answer.conflicts?.conflicts ?? []).map((line) => line.code) };
        };
        const warned = async () => (await placements.boardOfYear(year, admin)).warnings.filter((warning) => warning.code === 'CHANGEOVER').map((warning) => warning.refuses);

        // Two locks side by side (a row with a room beside a lock the school made): warned, not refused, and the engine takes them as they stand.
        await clear();
        await insertRow(p1, 2, '10:00', 60, room(1));
        assert.deepEqual(await warned(), [false]);
        const locks = await generate();
        assert.ok(['OPTIMAL', 'FEASIBLE'].includes(locks.status), `two locks side by side: ${JSON.stringify(locks)}`);

        // A row with no room is a pin: it is held to the minutes, before and after a lock.
        for (const start of ['10:00', '12:00']) {
          await clear();
          await insertRow(p1, 2, start, 60, null);
          assert.deepEqual(await warned(), [true], `a pin at ${start} is warned of as refused`);
          const pin = await generate();
          assert.equal(pin.status, 'INFEASIBLE', `a pin at ${start}`);
          assert.ok(pin.codes.includes('PLACED_LESSON_IN_THE_WAY_ANY_ROOM'));
        }

        // Every lesson of a block is a pin, with a room for every member or not (placed-lessons.ts pinnedRowsOf).
        for (const rooms of [{ [m1]: room(5), [m2]: room(6) }, {}]) {
          await clear();
          await insertBlockRow(3, '10:00', 60, rooms);
          assert.deepEqual(await warned(), [true], `a block's lesson with ${Object.keys(rooms).length} rooms is warned of as refused`);
          const lesson = await generate();
          assert.equal(lesson.status, 'INFEASIBLE', `a block's lesson with ${Object.keys(rooms).length} rooms`);
        }

        // ... and a post's row with a room beside a block's lesson with rooms is refused too: one of the two is a pin.
        await clear();
        const p6 = await post(g7e, sNo, t3, 1);
        await insertBlockRow(4, '08:00', 60, { [m1]: room(5), [m2]: room(6) });
        await insertRow(p6, 4, '09:00', 60, room(7));
        assert.deepEqual(await warned(), [true, true]);
        assert.equal((await generate()).status, 'INFEASIBLE');
        await clear();
      });
    } finally {
      await app.close();
      await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
    }
  } finally {
    await owner.end();
  }
  if (failures > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
