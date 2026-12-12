/**
 * Att lägga (E4) through Generera, against Postgres, with the REAL engine on the wire: the tray's figure is the one Generera sends.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5781/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5781/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8921 AI_ENGINE_API_KEY=<the engine's API_KEY, 32 characters or more> AI_ENGINE_TIMEOUT_MS=120000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   npx ts-node --transpile-only scripts/test/probe-att-lagga-motor.ts
 *
 * Needs an engine listening at AI_ENGINE_URL. Not in CI (the Database job has no engine); scripts/test/probe-att-lagga.ts holds what the tray counts
 * against the database alone, and this shows that it is what the real Generera places:
 *
 *   am-a  a school with three posts and one lesson laid by hand: the tray says how many lessons each post has left, Generera places exactly that many
 *         for each post (the engine's own answer, per post), and the tray is then empty: every lesson of every post stands on the grundschema;
 *   am-b  one generated lesson taken away: the tray has that one brick again, and nothing else;
 *   am-c  a brick laid by hand (Lägg) stays through Generera and the engine places only what is left: nothing is laid twice;
 *   am-d  a lesson cut and changed from a week stands through the next Generera and Håll resten, and no week gets a lesson too many (E6-3);
 *   am-e  so does a parallel block's card cut and moved from a week, with the block's other card (E6-5).
 *
 * A step that fails prints its FAIL line and the run goes on. The exit code is 1 for any FAIL. A school of its own, in the year 2095/96.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

const SLUG = 'probe-att-lagga-motor';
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

async function main(): Promise<void> {
  const started = Date.now();
  if (!process.env['AI_ENGINE_URL'] || !process.env['AI_ENGINE_API_KEY']) {
    console.error('AI_ENGINE_URL and AI_ENGINE_API_KEY name the real engine this probe asks.');
    process.exit(2);
  }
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
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      await run(owner, app);
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error: unknown) => console.error(`the probe's school was not dropped: ${summarise(error)}`));
    await owner.end();
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (failures > 0) {
    console.error(`==> Att lägga probe (the real engine) FAILED: ${failures} step(s) in ${seconds} s`);
    process.exitCode = 1;
  } else {
    console.log(`==> Att lägga probe (the real engine) passed in ${seconds} s`);
  }
}

async function run(owner: Client, app: import('@nestjs/common').INestApplicationContext): Promise<void> {
  const { Role } = await import('../../src/auth/enums/role.enum');
  const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
  const { BoardTrayService } = await import('../../src/board-tray/board-tray.service');
  const { LessonSplitService } = await import('../../src/calendar/lesson-split.service');
  const { BlockCardSplitService } = await import('../../src/calendar/block-card-split.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const proxy = resolve(OptimizationProxyService);
  const tray = resolve(BoardTrayService);
  const splits = resolve(LessonSplitService);
  const cards = resolve(BlockCardSplitService);

  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;

  const s = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('Probe att lägga', $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
  const year = (
    await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'Probe 2095/96', '2095-08-15', '2096-06-10', true, 'NIOARIG', now()) RETURNING id`,
      [s],
    )
  ).id;
  const g7a = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'AL 7A', 'CLASS', 7, now()) RETURNING id`, [s, year])).id;
  const person = async (label: string, role: string, adminProfile?: string, groupId?: string) => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Lagga', $4, $5, $6, true, $7, now()) RETURNING id`,
      [s, `${SLUG}-${label}@example.invalid`, label, role, adminProfile ?? null, authId, groupId ?? null],
    );
    return { id: row.id, authId };
  };
  const adminRow = await person('admin', 'SCHOOL_ADMIN', 'SCHEMALAGGARE');
  const tMatte = await person('t-matte', 'TEACHER');
  const tSvenska = await person('t-svenska', 'TEACHER');
  const tKemi = await person('t-kemi', 'TEACHER');
  for (const label of ['p1', 'p2', 'p3']) await person(label, 'STUDENT', undefined, g7a);
  const admin = { authId: adminRow.authId, userId: adminRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'SCHEMALAGGARE', channel: 'WEB', hrRead: false } as AuthenticatedUser;
  const roomType = (await one<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'AL Klassrum', now()) RETURNING id`, [s])).id;
  for (const name of ['AL Klassrum 1', 'AL Klassrum 2']) await owner.query(`INSERT INTO "Rooms" ("schoolId", name, capacity, "roomTypeId", "updatedAt") VALUES ($1, $2, 30, $3, now())`, [s, name, roomType]);
  const subject = async (name: string) => (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "requiredRoomTypeId", "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, name, roomType])).id;
  const matte = await subject('AL Matematik');
  const svenska = await subject('AL Svenska');
  const kemi = await subject('AL Kemi');
  const post = async (subjectId: string, teacherId: string, lessons: number, minutes: number) =>
    (
      await one<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
        [s, year, subjectId, g7a, teacherId, lessons, minutes],
      )
    ).id;
  const pMatte = await post(matte, tMatte.id, 3, 60);
  const pSvenska = await post(svenska, tSvenska.id, 2, 45);
  const pKemi = await post(kemi, tKemi.id, 2, 60);
  await owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 7, 9, NULL, '08:00', '15:00', now())`, [s]);
  // One Matematik lesson laid by hand and locked: Monday 09:00-10:00.
  await owner.query(
    `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, 1, '09:00', '10:00', true, false, now())`,
    [s, year, matte, g7a, tMatte.id],
  );

  const left = async (): Promise<Map<string, number>> => {
    const response = await tray.trayOfYear(year, undefined, admin);
    const counts = new Map<string, number>([[pMatte, 0], [pSvenska, 0], [pKemi, 0]]);
    for (const brick of response.bricks) counts.set(brick.postId, (counts.get(brick.postId) ?? 0) + 1);
    return counts;
  };
  const generatedOf = async (subjectId: string): Promise<number> =>
    Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2 AND "isGenerated" = true`, [year, subjectId])).n);

  await check('(am-a) the tray says how many lessons each post has left; Generera places exactly that many for each; the tray is then empty', async () => {
    const before = await left();
    assert.deepEqual([before.get(pMatte), before.get(pSvenska), before.get(pKemi)], [2, 2, 2], 'Matematik has one lesson of three laid by hand');
    await proxy.triggerScheduling(year, admin);
    assert.deepEqual([await generatedOf(matte), await generatedOf(svenska), await generatedOf(kemi)], [2, 2, 2], 'the engine placed what the tray said');
    const after = await left();
    assert.deepEqual([...after.values()], [0, 0, 0]);
    const response = await tray.trayOfYear(year, undefined, admin);
    assert.deepEqual(response.tally, { lessons: 7, laid: 7, placedByRow: 0, left: 0 });
  });

  await check('(am-b) a generated lesson taken away is one brick again, and nothing else', async () => {
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = (SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2 AND "isGenerated" = true ORDER BY id LIMIT 1)`, [year, svenska]);
    const counts = await left();
    assert.deepEqual([counts.get(pMatte), counts.get(pSvenska), counts.get(pKemi)], [0, 1, 0]);
  });

  await check('(am-c) a brick laid by hand stays through Generera, and the post is not laid twice: the engine places only what is left', async () => {
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isGenerated" = true`, [year]);
    const before = await left();
    assert.deepEqual([before.get(pMatte), before.get(pSvenska), before.get(pKemi)], [2, 2, 2]);
    const brick = (await tray.trayOfYear(year, undefined, admin)).bricks.find((entry) => entry.postId === pKemi)!;
    const room = (await one<{ id: string }>(`SELECT id FROM "Rooms" WHERE "schoolId" = $1 ORDER BY name LIMIT 1`, [s])).id;
    const laid = await tray.lay({ academicYearId: year, postId: pKemi, teacherId: tKemi.id, minutes: 60, partKey: brick.partKey, dayOfWeek: 2, startTime: '10:00', roomId: room } as never, admin);
    const laidId = (laid.lesson as { id: string }).id;
    assert.equal((await left()).get(pKemi), 1, 'one Kemi brick is left on the tray');
    await proxy.triggerScheduling(year, admin);
    assert.equal(await generatedOf(kemi), 1, 'the engine placed the one that was left, and no more');
    const kept = await one<{ locked: boolean; generated: boolean; day: number; start: string; room: string | null }>(
      `SELECT "isLocked" AS locked, "isGenerated" AS generated, "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, "roomId" AS room FROM "MasterLessons" WHERE id = $1`,
      [laidId],
    );
    assert.deepEqual(kept, { locked: true, generated: false, day: 2, start: '10:00', room }, 'the laid lesson is as it was laid');
    assert.equal(Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2`, [year, kemi])).n), 2, 'Kemi has its two lessons, not three');
    assert.deepEqual([...(await left()).values()], [0, 0, 0]);
  });

  await check('(am-d) a lesson Generera laid, cut and its teacher changed from a week, stands through the next Generera and through Håll resten: the part is locked, neither half is Generera\'s, and no week gets a lesson too many (E6-3, g684 F3)', async () => {
    const tExtra = await person('t-extra', 'TEACHER');
    const from = '2095-11-07'; // a Monday
    const lessonId = (await one<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2 AND "isGenerated" = true AND NOT "isLocked" ORDER BY id LIMIT 1`, [year, svenska])).id;
    const cut = await splits.split(lessonId, { from, change: { teacherId: tExtra.id } } as never, admin);
    const part = cut.middle.id;
    // The subject's lessons that run on their day of the week that begins `monday`: two, in every week, however it is cut.
    const running = async (monday: string): Promise<number> =>
      Number((await one<{ n: string }>(
        `SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2 AND NOT "isParked"
           AND ("startDate" IS NULL OR "startDate" <= $3::date + ("dayOfWeek" - 1)) AND ("endDate" IS NULL OR "endDate" >= $3::date + ("dayOfWeek" - 1))`,
        [year, svenska, monday],
      )).n);
    const halves = async () =>
      (await owner.query<{ id: string; teacherId: string; isLocked: boolean; isGenerated: boolean }>(
        `SELECT id, "teacherId", "isLocked", "isGenerated" FROM "MasterLessons" WHERE id = ANY($1) ORDER BY id`,
        [[lessonId, part]],
      )).rows;
    const asCut = await halves();
    assert.deepEqual(asCut.map((row) => [row.id === part, row.isLocked, row.isGenerated, row.teacherId]).sort(), [[false, false, false, tSvenska.id], [true, true, false, tExtra.id]]);
    assert.deepEqual([await running('2095-09-05'), await running('2096-01-09')], [2, 2]);
    for (const startFrom of [undefined, { source: 'HOLD_REST' as const }]) {
      await proxy.triggerScheduling(year, admin, undefined, undefined, startFrom as never);
      assert.deepEqual(await halves(), asCut, `${startFrom ? 'Håll resten' : 'Generera'} left both halves as they were`);
      assert.deepEqual([await running('2095-09-05'), await running('2096-01-09')], [2, 2], `${startFrom ? 'Håll resten' : 'Generera'}: no week has a lesson too many`);
    }
  });

  await check('(am-e) a language choice Generera laid, one card cut and moved from a week, stands through the next Generera and through Håll resten: the block is locked whole, the cards are not laid again and no week gets a lesson too many (E6-5)', async () => {
    const g7b = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'AL 7B', 'CLASS', 7, now()) RETURNING id`, [s, year])).id;
    for (const label of ['p4', 'p5', 'p6']) await person(label, 'STUDENT', undefined, g7b);
    const [tSpa, tFra] = [await person('t-spa', 'TEACHER'), await person('t-fra', 'TEACHER')];
    const spanska = await subject('AL Spanska');
    const franska = await subject('AL Franska');
    const block = (await one<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'AL Språkval', now()) RETURNING id`, [s, year])).id;
    for (const [subjectId, teacherId, groupId] of [[spanska, tSpa.id, g7a], [franska, tFra.id, g7b]]) {
      await owner.query(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 2, 60, 'ALL_WEEKS'::"LessonRecurrence", $6, now())`,
        [s, year, subjectId, groupId, teacherId, block],
      );
    }
    await proxy.triggerScheduling(year, admin);
    const ofBlock = async () =>
      (await owner.query<{ id: string; subject: string; day: number; start: string; from: string | null; until: string | null; locked: boolean; generated: boolean }>(
        `SELECT id, "subjectId" AS subject, "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, to_char("startDate", 'YYYY-MM-DD') AS "from", to_char("endDate", 'YYYY-MM-DD') AS until, "isLocked" AS locked, "isGenerated" AS generated
           FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = ANY($2) AND NOT "isParked" ORDER BY "dayOfWeek", "startTime", "startDate" NULLS FIRST, "subjectId"`,
        [year, [spanska, franska]],
      )).rows;
    const laid = await ofBlock();
    assert.equal(laid.length, 4, 'two cards of two lessons');
    assert.deepEqual([laid[0]!.day, laid[0]!.start], [laid[1]!.day, laid[1]!.start], 'the engine laid the block\'s lessons together');
    const card = laid.slice(0, 2).map((row) => row.id);
    // A free time for both teachers and both classes: the first of the week's afternoons that the judge says yes to.
    let moved = false;
    for (const [day, start] of [[5, '14:00'], [4, '14:00'], [3, '14:00'], [2, '14:00'], [1, '14:00'], [5, '13:00'], [4, '13:00'], [3, '13:00']] as const) {
      if (laid.some((row) => row.day === day && row.start === start)) continue;
      try {
        await cards.split({ lessonIds: card, from: '2095-11-07', dayOfWeek: day, startTime: start, endTime: `${Number(start.slice(0, 2)) + 1}:00` }, admin);
        moved = true;
        break;
      } catch (error) {
        if ((error as { getStatus?: () => number }).getStatus?.() !== 409) throw error;
      }
    }
    assert.ok(moved, 'a free time was found');
    const asCut = await ofBlock();
    assert.equal(asCut.length, 6, 'one card was cut in two');
    assert.ok(asCut.every((row) => row.locked), 'the block is locked whole');
    // Each subject's lessons that run on their day of the week that begins `monday`: two of each, in every week.
    const running = async (monday: string): Promise<number> =>
      Number((await one<{ n: string }>(
        `SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = ANY($2) AND NOT "isParked"
           AND ("startDate" IS NULL OR "startDate" <= $3::date + ("dayOfWeek" - 1)) AND ("endDate" IS NULL OR "endDate" >= $3::date + ("dayOfWeek" - 1))`,
        [year, [spanska, franska], monday],
      )).n);
    assert.deepEqual([await running('2095-09-05'), await running('2096-01-09')], [4, 4]);
    for (const startFrom of [undefined, { source: 'HOLD_REST' as const }]) {
      await proxy.triggerScheduling(year, admin, undefined, undefined, startFrom as never);
      assert.deepEqual(await ofBlock(), asCut, `${startFrom ? 'Håll resten' : 'Generera'} left the block as it was`);
      assert.deepEqual([await running('2095-09-05'), await running('2096-01-09')], [4, 4]);
    }
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
