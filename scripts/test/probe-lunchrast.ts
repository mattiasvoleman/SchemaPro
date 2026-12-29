/**
 * Klassens lunchrast i elevrymden, mot Postgres, och med den RIKTIGA motorn när en finns: de vägar som sa ja till en lektion som tog en klass enda rast, och Generera som
 * sedan vägrade.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8971 AI_ENGINE_API_KEY=<motorns API_KEY, 32 tecken eller fler> AI_ENGINE_TIMEOUT_MS=120000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   npx ts-node --transpile-only scripts/test/probe-lunchrast-motor.ts
 *
 * Utan AI_ENGINE_URL (eller med PROBE_NO_ENGINE=1) körs bara det som behöver databasen (det är så CI kör det: Database-jobbet har ingen motor) och stegen som frågar Generera hoppas över. Med en motor
 * på AI_ENGINE_URL frågas den också. src/common/class-lunch.spec.ts håller aritmetiken mot motorns egen kontroll på 2 500 världar, och det här visar att varje väg frågar den.
 *
 * Skolan: två klasser, 7A och 7B, med varsin låst lektion i matematik måndag 11:00-12:00, skolans lunch 11:00-12:30 om 30 minuter (så 12:00-12:30 är varje klass enda rast),
 * en nivågrupp N med en elev ur vardera klassen och en lektion i kemi som motorn har kvar att lägga (utan den frågar Generera inget av lunchen).
 *
 *   (lr-1)  världen är en Generera tar: motorn lägger kemin och klassernas luncher;
 *   (lr-2)  en handflytt av nivågruppens lektion till måndag 12:00-13:00 NEKAS som LUNCH med klassens namn (före: sades ja), och med Lägg ändå sägs ja, lektionen blir
 *           låst, och Generera nekar veckan med LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK (motorn är facit: undantaget hjälper inte);
 *   (lr-3)  Möjliga tider stänger starten måndag 12:00 för nivågruppen med skälet LUNCH;
 *   (lr-4)  Lägg det som går lägger nivågruppens bricka på en tid som lämnar båda klasserna rast, aldrig 12:00 måndag, och Ta in följs av en Generera motorn tar;
 *   (lr-5)  en måltid skolan lagt för hand för 7A kl 12:00 hindrar nivågruppens lektion från att ligga på den, i elevrymden;
 *   (lr-6)  Att lägga: en bricka av nivågruppen lagd för hand på den enda rasten nekas som LUNCH, och läggs där rasten finns kvar;
 *   (lr-7)  Flera på en gång: en ändring av nivågruppens lektion till den enda rasten är en fråga som säger att den inte går, och ingenting skrivs;
 *   (lr-8)  Byt plats och Gör plats (byttets apply): ett drag av en lektion till den enda rasten nekas som en regel schemat håller (SWAP_BREAKS_BOARD_RULE, LUNCH);
 *   (lr-9)  KLASSENS EGNA TIMMAR OCH RAMTID (E7a PR 3), tisdag: 7A har ett lås 11:00-11:30 och rasten 11:00-12:30 om 30 minuter har två starter kvar utan ramtid (11:30 och 12:00). En ramtid för åk 7 som
 *           stänger 12:00 tar 12:00: nivågruppens lektion 11:30-12:00 tar då den sista starten och NEKAS som LUNCH, med `also: declared`; utan ramtiden sades ja, och Möjliga tider stänger starten 11:30;
 *   (lr-10) detsamma med en reservation av 7A 12:00-12:30 (`also: closed`); en reservation av en årskurs, en med datum, en för en lärare och en som bara är önskad tar inget av rasten, för motorn läser dem inte för lunchen, och lektionen går;
 *   (lr-11) en klass som sina egna timmar ensamma lämnar utan start (en ramtid som stänger 11:25) nekas vad som än läggs: ingen landning skylls ("låt stå"), och en reservation av 7A över hela fönstret gör
 *           dagen undantagen: lektionen går också när den tar alla starter, i en tid som annars nekas;
 *   (lr-12) en rad utan veckodag är varje skoldags: en reservation av 7A 12:00-12:30 utan dag nekar tisdagens lektion som en med dag;
 *   (lr-13) SERVERING (E7a PR 4), tisdag: en sittning 11:00-12:00 för åk 7-9 tillåter bara starterna 11:00-11:30, och nivågruppens lektion 11:30-12:00 tar den sista och NEKAS som LUNCH med `also: served`
 *           (utan sittningen sades ja); Möjliga tider stänger starten 11:30. En sittning av en annan årskurs eller en annan veckodag tar ingenting, en för kort för rasten räknas inte när klassen har en annan,
 *           och en klass vars sittning inte rymmer rasten alls får ingen skuld på lektionen ("låt stå");
 *   (lr-14) en sittning för veckodagen ersätter varje-dag-sittningen den dagen: tisdagens 11:00-11:40 gäller i stället för "alla dagar 12:00-12:30", så att lektionen som annars hade 12:00 kvar nekas.
 *   (lr-16) Flera på en gång säger till om rasten som den står när HELA ändringen är gjord, inte om en som saknas mellan två av dess lektioner;
 *   (lr-17) de vägar ingen domare går säger till: ett byte av två markerade, en återställd version, en ångrad massradering och Skriv in förläggningarna svarar med LUNCH_BREAK_TAKEN för dagen rasten försvann,
 *           och ingen av dem skyller på en dag som redan saknade den;
 *   (lr-19) rast som går i egna veckor sägs till om även när klassen redan saknade rast andra veckor;
 *   (lr-15) de två läsarna av världen, den i minnet (byten) och den ur databasen (domaren, påfyllningen, publiceringen), svarar lika över slumpade skolor med datum och udda och jämna veckor
 *           (probe-lunch-lasare.ts).
 *
 * Ett steg som faller skriver sin FAIL-rad och körningen går vidare. Utgångskoden är 1 för varje FAIL. En egen skola, i läsåret 2095/96.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

const SLUG = 'probe-lunchrast';
/** Whether a real engine is there to be asked: the steps that run Generera are skipped without one. */
const ENGINE = process.env['PROBE_NO_ENGINE'] !== '1' && Boolean(process.env['AI_ENGINE_URL'] && process.env['AI_ENGINE_API_KEY']);
// The app will not start without an engine's address; one that is never asked is a address nothing listens on.
process.env['AI_ENGINE_URL'] ??= 'http://127.0.0.1:1';
process.env['AI_ENGINE_API_KEY'] ??= 'test-key-not-used-by-this-probe';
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
      const { PrismaService } = await import('../../src/database/prisma.service');
      const { readersAgree } = await import('./probe-lunch-lasare');
      await check('(lr-15) the reader that holds the world in memory and the one that reads a weekday from the database answer alike, over random schools with dates and odd and even weeks (L1b)', async () => {
        await readersAgree(owner, app.get(PrismaService));
      });
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error: unknown) => console.error(`the probe's school was not dropped: ${summarise(error)}`));
    await owner.end();
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (failures > 0) {
    console.error(`==> Lunchrast probe (the real engine) FAILED: ${failures} step(s) in ${seconds} s`);
    process.exitCode = 1;
  } else {
    console.log(`==> Lunchrast probe (the real engine) passed in ${seconds} s`);
  }
}

async function run(owner: Client, app: import('@nestjs/common').INestApplicationContext): Promise<void> {
  const { Role } = await import('../../src/auth/enums/role.enum');
  const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
  const { MasterLessonsService } = await import('../../src/calendar/master-lessons.service');
  const { PossibleTimesService } = await import('../../src/calendar/possible-times.service');
  const { BoardFillService } = await import('../../src/board-fill/board-fill.service');
  const { BoardTrayService } = await import('../../src/board-tray/board-tray.service');
  const { MassEditService } = await import('../../src/calendar/mass-edit.service');
  const { SwapsService } = await import('../../src/swaps/swaps.service');
  const { ScheduleVersionsService } = await import('../../src/calendar/schedule-versions.service');
  const { PlacementWriteInService } = await import('../../src/requirement-placements/placement-write-in.service');
  const { PublicationsService } = await import('../../src/publication/publications.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const proxy = resolve(OptimizationProxyService);
  const masters = resolve(MasterLessonsService);
  const possible = resolve(PossibleTimesService);
  const fill = resolve(BoardFillService);
  const tray = resolve(BoardTrayService);
  const massEdit = resolve(MassEditService);
  const swaps = resolve(SwapsService);
  const versions = resolve(ScheduleVersionsService);
  const writeIn = resolve(PlacementWriteInService);
  const publications = resolve(PublicationsService);

  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const all = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

  const s = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('Probe lunchrast', $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
  const year = (
    await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'Probe 2095/96', '2095-08-15', '2096-06-10', true, 'NIOARIG', now()) RETURNING id`,
      [s],
    )
  ).id;
  const group = async (name: string, kind: 'CLASS' | 'TEACHING_GROUP', grade: number | null) =>
    (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, $4::"StudentGroupKind", $5, now()) RETURNING id`, [s, year, name, kind, grade])).id;
  const g7a = await group('LR 7A', 'CLASS', 7);
  const g7b = await group('LR 7B', 'CLASS', 7);
  const gN = await group('LR Nivågrupp', 'TEACHING_GROUP', null);

  const person = async (label: string, role: string, adminProfile?: string, groupId?: string) => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Lunch', $4, $5, $6, true, $7, now()) RETURNING id`,
      [s, `${SLUG}-${label}@example.invalid`, label, role, adminProfile ?? null, authId, groupId ?? null],
    );
    return { id: row.id, authId };
  };
  const adminRow = await person('admin', 'SCHOOL_ADMIN', 'SCHEMALAGGARE');
  const tMatteA = await person('t-matte-a', 'TEACHER');
  const tMatteB = await person('t-matte-b', 'TEACHER');
  const tNiva = await person('t-niva', 'TEACHER');
  const tKemi = await person('t-kemi', 'TEACHER');
  const pupilsA = [await person('a1', 'STUDENT', undefined, g7a), await person('a2', 'STUDENT', undefined, g7a)];
  const pupilsB = [await person('b1', 'STUDENT', undefined, g7b), await person('b2', 'STUDENT', undefined, g7b)];
  // The nivågrupp: one pupil of each class.
  for (const pupil of [pupilsA[0]!, pupilsB[0]!]) await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [s, gN, pupil.id]);
  const admin = { authId: adminRow.authId, userId: adminRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'SCHEMALAGGARE', channel: 'WEB', hrRead: false } as AuthenticatedUser;

  const roomType = (await one<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'LR Klassrum', now()) RETURNING id`, [s])).id;
  for (const name of ['LR Sal 1', 'LR Sal 2', 'LR Sal 3', 'LR Sal 4']) await owner.query(`INSERT INTO "Rooms" ("schoolId", name, capacity, "roomTypeId", "updatedAt") VALUES ($1, $2, 30, $3, now())`, [s, name, roomType]);
  const subject = async (name: string) => (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "requiredRoomTypeId", "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, name, roomType])).id;
  const matte = await subject('LR Matematik');
  const sprak = await subject('LR Språk');
  const kemi = await subject('LR Kemi');
  const post = async (subjectId: string, groupId: string, teacherId: string, lessons: number, minutes: number) =>
    (
      await one<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
        [s, year, subjectId, groupId, teacherId, lessons, minutes],
      )
    ).id;
  await post(matte, g7a, tMatteA.id, 1, 60);
  await post(matte, g7b, tMatteB.id, 1, 60);
  const pSprak = await post(sprak, gN, tNiva.id, 1, 60);
  await post(kemi, g7a, tKemi.id, 1, 60);
  await owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 7, 9, NULL, '08:00', '15:00', now())`, [s]);
  // 12:00-12:30 is each class's one break: 11:00-12:30, 30 minutes, and a locked lesson 11:00-12:00 for each class.
  await owner.query(
    `INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "updatedAt") VALUES ($1, true, '11:00', '12:30', 30, now())`,
    [s],
  );
  const lock = async (subjectId: string, groupId: string, teacherId: string) =>
    (
      await one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 1, '11:00', '12:00', true, false, now()) RETURNING id`,
        [s, year, subjectId, groupId, teacherId],
      )
    ).id;
  await lock(matte, g7a, tMatteA.id);
  await lock(matte, g7b, tMatteB.id);
  const room = (await one<{ id: string }>(`SELECT id FROM "Rooms" WHERE "schoolId" = $1 ORDER BY name LIMIT 1`, [s])).id;
  const nivaLesson = async (day: number, start: string, end: string) =>
    (
      await one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "roomId", "isLocked", "isGenerated", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, $9, false, false, now()) RETURNING id`,
        [s, year, sprak, gN, tNiva.id, day, start, end, room],
      )
    ).id;
  const lessonAt = async (id: string) => one<{ day: number; start: string; locked: boolean; exempt: string[] | null }>(`SELECT "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, "isLocked" AS locked, "exemptFrom"::text[] AS exempt FROM "MasterLessons" WHERE id = $1`, [id]);
  const cleanGenerated = async () => {
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isGenerated" = true`, [year]);
    await owner.query(`DELETE FROM "LunchSittings" WHERE "academicYearId" = $1 AND "isGenerated" = true`, [year]);
  };
  const refusedFor = async (promise: Promise<unknown>): Promise<{ code: string; text: string }> => {
    try {
      await promise;
    } catch (error) {
      const body = error instanceof HttpException ? (error.getResponse() as Record<string, unknown>) : {};
      return { code: String(body['code'] ?? ''), text: JSON.stringify(body) };
    }
    return { code: '', text: '' };
  };

  // The nivågrupp's lesson stands Tuesday 09:00-10:00 and is moved by hand.
  const niva = await nivaLesson(2, '09:00', '10:00');

  if (ENGINE) await check('(lr-1) the world is one Generera takes: the engine lays Kemi and a meal for each class, with every lock where it stands', async () => {
    await proxy.triggerScheduling(year, admin);
    const kemiLessons = Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2 AND "isGenerated" = true`, [year, kemi])).n);
    assert.equal(kemiLessons, 1, 'the one lesson left was laid');
    const meals = await all<{ group: string; start: string }>(`SELECT "studentGroupId" AS "group", to_char("startTime", 'HH24:MI') AS start FROM "LunchSittings" WHERE "academicYearId" = $1 AND "dayOfWeek" = 1 AND "isGenerated" = true`, [year]);
    assert.deepEqual(meals.map((row) => row.start).sort(), ['12:00', '12:00'], 'both classes eat at 12:00 on Monday: the one break they have');
    await cleanGenerated();
  });

  await check('(lr-2) a hand move of the nivågrupp lesson onto the classes\' one break is REFUSED as LUNCH, naming the class; with Lägg ändå it is let through, and Generera then refuses the week', async () => {
    const refused = await refusedFor(masters.update(niva, { dayOfWeek: 1, startTime: '12:00', endTime: '13:00' }, admin));
    assert.equal(refused.code, 'MASTER_LESSON_REFUSED', `the hand edit says no, not ${refused.code || 'yes'}`);
    assert.match(refused.text, /"reason":"LUNCH"/);
    assert.match(refused.text, /noBreak/);
    assert.deepEqual((await lessonAt(niva)).day, 2, 'nothing was written');
    // Lägg ändå: the exemption is the school's to give, and it lets the time through (the engine's refusal below says the week still does not go).
    await masters.update(niva, { dayOfWeek: 1, startTime: '12:00', endTime: '13:00', exempt: ['LUNCH'] }, admin);
    assert.deepEqual(await lessonAt(niva), { day: 1, start: '12:00', locked: true, exempt: ['LUNCH'] });
    if (ENGINE) {
      const generera = await refusedFor(proxy.triggerScheduling(year, admin));
      assert.match(generera.text, /LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK/, 'the engine refuses the week with the exemption too: that is what the sentence said before the choice');
    }
    // Back: the lesson is moved to a time that leaves both classes their break, and Generera takes the week again.
    await masters.update(niva, { dayOfWeek: 1, startTime: '08:00', endTime: '09:00', exempt: [] }, admin);
    if (ENGINE) await proxy.triggerScheduling(year, admin);
    await cleanGenerated();
  });

  await check('(lr-3) Möjliga tider shuts the start Monday 12:00 for the nivågrupp lesson as LUNCH, and leaves 08:00 and 11:00 open', async () => {
    const times = await possible.possibleTimes({ lessonId: niva, days: [1], from: '08:00', to: '15:00', stepMinutes: 30 } as never, admin);
    const day = times.days.find((entry) => entry.dayOfWeek === 1)!;
    const kinds = new Map<number, string>();
    for (const run of day.runs as Array<{ fromMinutes?: number; toMinutes?: number; from?: number; to?: number; kind: string; code?: string }>) {
      const from = run.fromMinutes ?? run.from ?? 0;
      const to = run.toMinutes ?? run.to ?? from;
      for (let at = from; at <= to; at += 30) kinds.set(at, `${run.kind}${run.code ? `:${run.code}` : ''}`);
    }
    assert.equal(kinds.get(12 * 60), 'CLOSED:LUNCH', 'Monday 12:00 is closed by the class\'s lunch');
    assert.notEqual(kinds.get(8 * 60)?.split(':')[0], 'CLOSED');
  });

  await check('(lr-4) Lägg det som går lays the nivågrupp brick where both classes keep their break, never Monday 12:00, and Generera takes the week after Ta in', async () => {
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [niva]);
    await cleanGenerated();
    const proposal = await fill.propose({ academicYearId: year, scope: 'SCHOOL' } as never, admin);
    const placed = proposal.placed.find((entry) => entry.postId === pSprak);
    assert.ok(placed, 'the brick was laid');
    assert.ok(!(placed!.dayOfWeek === 1 && placed!.startMinutes >= 11 * 60 + 35 && placed!.startMinutes < 13 * 60), `not on Monday 12:00: ${placed!.dayOfWeek} ${placed!.startMinutes}`);
    const items = proposal.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: `${String(Math.floor(entry.startMinutes / 60)).padStart(2, '0')}:${String(entry.startMinutes % 60).padStart(2, '0')}`, roomId: entry.roomId }));
    await fill.apply({ academicYearId: year, basis: proposal.basis, items } as never, admin);
    if (ENGINE) await proxy.triggerScheduling(year, admin);
    await cleanGenerated();
  });

  await check('(lr-5) a meal the school placed for 7A at 12:00 holds the nivågrupp lesson off it, in the pupils\' space, with the lessons as they stand', async () => {
    await owner.query(`INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "isGenerated", "updatedAt") VALUES ($1, $2, $3, 1, '12:00', '12:30', false, now())`, [s, year, g7a]);
    const lesson = await nivaLesson(2, '09:00', '10:00');
    const refused = await refusedFor(masters.update(lesson, { dayOfWeek: 1, startTime: '12:15', endTime: '13:00' }, admin));
    assert.equal(refused.code, 'MASTER_LESSON_REFUSED');
    assert.match(refused.text, /"reason":"LUNCH"/);
    assert.match(refused.text, /onMeal|noBreak/);
  });

  await check('(lr-6) Att lägga: a brick of the nivågrupp laid by hand on the one break is refused as LUNCH, and laid where the break stays', async () => {
    await owner.query(`DELETE FROM "LunchSittings" WHERE "academicYearId" = $1 AND "isGenerated" = false`, [year]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2`, [year, sprak]);
    const brick = (await tray.trayOfYear(year, undefined, admin)).bricks.find((entry) => entry.postId === pSprak)!;
    const where = { academicYearId: year, postId: pSprak, teacherId: tNiva.id, minutes: 60, partKey: brick.partKey, dayOfWeek: 1, roomId: room };
    const refused = await refusedFor(tray.lay({ ...where, startTime: '12:00' } as never, admin));
    assert.equal(refused.code, 'MASTER_LESSON_REFUSED');
    assert.match(refused.text, /"reason":"LUNCH"/);
    await tray.lay({ ...where, startTime: '08:00' } as never, admin);
  });

  await check('(lr-7) Flera på en gång: a change of the nivågrupp lesson with another to the one break is a question that says it does not go, and writes nothing', async () => {
    const lessonN = (await one<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2`, [year, sprak])).id;
    const answer = await massEdit.edit({ items: [{ lessonId: lessonN, patch: { dayOfWeek: 1, startTime: '12:00', endTime: '13:00' } }], dryRun: true } as never, admin);
    assert.equal(answer.going, 0, 'the lesson does not go');
    assert.equal(answer.clashing, 1);
    assert.deepEqual(answer.lessons[0]!.reasons, ['LUNCH']);
    assert.equal((await lessonAt(lessonN)).start, '08:00', 'nothing was written');
  });

  await check('(lr-8) Byt plats and Gör plats (the swaps\' apply): one lesson\'s move to the one break is refused as a rule the schedule holds (SWAP_BREAKS_BOARD_RULE, LUNCH)', async () => {
    const lessonN = (await one<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2`, [year, sprak])).id;
    const from = await one<{ day: number; start: string; end: string }>(`SELECT "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, to_char("endTime", 'HH24:MI') AS end FROM "MasterLessons" WHERE id = $1`, [lessonN]);
    const refused = await refusedFor(
      swaps.apply({ lessonId: lessonN, moves: [{ lessonId: lessonN, from: { dayOfWeek: from.day, startTime: from.start, endTime: from.end }, to: { dayOfWeek: 1, startTime: '12:00', endTime: '13:00' } }] } as never, admin),
    );
    assert.equal(refused.code, 'SWAP_BREAKS_BOARD_RULE');
    assert.match(refused.text, /"rule":"LUNCH"/);
    assert.equal((await lessonAt(lessonN)).start, from.start, 'nothing was written');
  });

  // ---- E7a PR 3: klassens egna timmar och ramtid, tisdag ----------------------------------------------------------------------------------------------------------------------------------
  const lessonN = (await one<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "subjectId" = $2`, [year, sprak])).id;
  // A lesson of 30 minutes, the length of the break, so that a start of Möjliga tider is the lesson's own and a ramtid's close is the lunch's and not the lesson's.
  await owner.query(`UPDATE "MasterLessons" SET "endTime" = '08:30' WHERE id = $1`, [lessonN]);
  const frame = async (grades: [number, number], day: number | null, from: string, to: string) =>
    owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, $2, $3, $4, $5::time, $6::time, now())`, [s, grades[0], grades[1], day, from, to]);
  const serving = async (grades: [number, number], day: number | null, from: string, to: string) =>
    owner.query(`INSERT INTO "LunchServings" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, $2, $3, $4, $5::time, $6::time, now())`, [s, grades[0], grades[1], day, from, to]);
  const reservation = async (kind: 'STUDENT_GROUP' | 'GRADE_LEVEL' | 'TEACHER', day: number | null, from: string, to: string, over: { date?: string; type?: 'PREFERRED_FREE' } = {}) =>
    owner.query(
      `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "studentGroupId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "date", "startTime", "endTime", type, "updatedAt")
       VALUES ($1, $2::"ConstraintResource", $3, $4, $5, $6, $7, $8::date, $9::time, $10::time, $11::"ConstraintType", now())`,
      [s, kind, kind === 'TEACHER' ? tNiva.id : null, kind === 'STUDENT_GROUP' ? g7a : null, kind === 'GRADE_LEVEL' ? 7 : null, kind === 'GRADE_LEVEL' ? 7 : null, day, over.date ?? null, from, to, over.type ?? 'UNAVAILABLE'],
    );
  const clearHours = async () => {
    await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1`, [s]);
    await owner.query(`DELETE FROM "FrameTimes" WHERE "schoolId" = $1 AND "dayOfWeek" IS NOT NULL`, [s]);
    await owner.query(`DELETE FROM "LunchServings" WHERE "schoolId" = $1`, [s]);
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "dayOfWeek" = 2 AND "isLocked" = true`, [year]);
  };
  const tuesdayLock = async (from: string, to: string) =>
    owner.query(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 2, $6::time, $7::time, true, false, now())`,
      [s, year, matte, g7a, tMatteA.id, from, to],
    );
  /** The nivågrupp lesson moved to Tuesday, and put back where it was if it went. */
  const moveToTuesday = async (from: string, to: string): Promise<{ code: string; text: string }> => {
    const before = await lessonAt(lessonN);
    const refused = await refusedFor(masters.update(lessonN, { dayOfWeek: 2, startTime: from, endTime: to }, admin));
    if (refused.code === '') await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3::time, "endTime" = $4::time, "isLocked" = false WHERE id = $1`, [lessonN, before.day, before.start, '08:30']);
    return refused;
  };
  const startsOf = async (): Promise<Map<number, string>> => {
    const times = await possible.possibleTimes({ lessonId: lessonN, days: [2], from: '08:00', to: '15:00', stepMinutes: 30 } as never, admin);
    const kinds = new Map<number, string>();
    for (const run of times.days.find((entry) => entry.dayOfWeek === 2)!.runs as Array<{ fromMinutes?: number; toMinutes?: number; from?: number; to?: number; kind: string; code?: string }>) {
      const first = run.fromMinutes ?? run.from ?? 0;
      const last = run.toMinutes ?? run.to ?? first;
      for (let at = first; at <= last; at += 30) kinds.set(at, `${run.kind}${run.code ? `:${run.code}` : ''}`);
    }
    return kinds;
  };

  await check('(lr-9) a ramtid that closes at 12:00 takes the start the locks leave: the nivågrupp lesson Tuesday 11:30-12:00 is REFUSED as LUNCH with `also: declared`, and was let through without it', async () => {
    await clearHours();
    await tuesdayLock('11:00', '11:30');
    assert.equal((await moveToTuesday('11:30', '12:00')).code, '', 'without the ramtid the break 12:00-12:30 is left, and the lesson goes');
    await frame([7, 9], 2, '08:00', '12:00');
    const refused = await moveToTuesday('11:30', '12:00');
    assert.equal(refused.code, 'MASTER_LESSON_REFUSED');
    assert.match(refused.text, /"reason":"LUNCH"/);
    assert.match(refused.text, /"also":"declared"/);
    assert.match(refused.text, /"className":"LR 7A"/);
    assert.equal((await lessonAt(lessonN)).day, 1, 'nothing was written');
    assert.equal((await startsOf()).get(11 * 60 + 30), 'CLOSED:LUNCH', 'Möjliga tider shuts the start');
    assert.notEqual((await startsOf()).get(8 * 60)?.split(':')[0], 'CLOSED');
    await clearHours();
  });

  await check('(lr-10) a reservation of 7A 12:00-12:30 takes it too (`also: closed`), while a reservation of the year range, one with a date, a teacher\'s and one that is only preferred take nothing of the break: the engine does not read them for lunch', async () => {
    await clearHours();
    await tuesdayLock('11:00', '11:30');
    await reservation('STUDENT_GROUP', 2, '12:00', '12:30');
    const refused = await moveToTuesday('11:30', '12:00');
    assert.match(refused.text, /"also":"closed"/);
    assert.equal((await startsOf()).get(11 * 60 + 30), 'CLOSED:LUNCH');
    await clearHours();
    await tuesdayLock('11:00', '11:30');
    await reservation('GRADE_LEVEL', 2, '12:00', '12:30');
    await reservation('STUDENT_GROUP', 2, '12:00', '12:30', { date: '2095-10-03' });
    await reservation('TEACHER', 2, '12:00', '12:30');
    await reservation('STUDENT_GROUP', 2, '12:00', '12:30', { type: 'PREFERRED_FREE' });
    assert.equal((await moveToTuesday('11:30', '12:00')).code, '', 'none of the four narrows the break');
    await clearHours();
  });

  await check('(lr-11) hours that leave a class nowhere to eat blame no landing, and a class closed the whole window is not refused at all', async () => {
    await clearHours();
    // A ramtid that closes at 11:25 leaves no start for a 30-minute break from 11:00: the engine refuses the week whatever lands, and no landing took it.
    await frame([7, 9], 2, '08:00', '11:25');
    assert.doesNotMatch((await moveToTuesday('11:00', '11:20')).text, /"reason":"LUNCH"/, 'no LUNCH refusal for a day the ramtid has already left without a break');
    await clearHours();
    // 7A is not here Tuesday: the whole window is closed for it, 7B takes the lock and the lesson takes every start of 7A\'s, and nothing is refused for 7A.
    await tuesdayLock('11:00', '11:30');
    await reservation('STUDENT_GROUP', 2, '08:00', '18:00');
    // (Its own reservation may refuse the lesson as AVAILABILITY; what is held here is that the lunch is not what refuses it.)
    assert.doesNotMatch((await moveToTuesday('11:30', '12:30')).text, /"reason":"LUNCH"/, 'a class that is not there is owed no break');
    await clearHours();
  });

  await check('(lr-12) a reservation with no weekday is every school day\'s: it refuses Tuesday\'s lesson as one with a weekday does', async () => {
    await clearHours();
    await tuesdayLock('11:00', '11:30');
    await reservation('STUDENT_GROUP', null, '12:00', '12:30');
    assert.match((await moveToTuesday('11:30', '12:00')).text, /"also":"closed"/);
    await clearHours();
  });

  await check('(lr-13) a sitting 11:00-12:00 takes the starts the locks leave: the nivågrupp lesson Tuesday 11:30-12:00 is REFUSED as LUNCH with `also: served`, and a sitting that does not reach the class, or is too short, takes nothing', async () => {
    await clearHours();
    await tuesdayLock('11:00', '11:30');
    assert.equal((await moveToTuesday('11:30', '12:00')).code, '', 'without a sitting the break 12:00-12:30 is left, and the lesson goes');
    await serving([7, 9], null, '11:00', '12:00');
    const refused = await moveToTuesday('11:30', '12:00');
    assert.equal(refused.code, 'MASTER_LESSON_REFUSED');
    assert.match(refused.text, /"reason":"LUNCH"/);
    assert.match(refused.text, /"also":"served"/);
    assert.match(refused.text, /"className":"LR 7A"/);
    assert.equal((await lessonAt(lessonN)).day, 1, 'nothing was written');
    assert.equal((await startsOf()).get(11 * 60 + 30), 'CLOSED:LUNCH', 'Möjliga tider shuts the start');
    // Another stage, another weekday: no sitting reaches the class, and it keeps the school's window.
    await clearHours();
    await tuesdayLock('11:00', '11:30');
    await serving([1, 3], null, '11:00', '12:00');
    await serving([7, 9], 3, '11:00', '12:00');
    assert.equal((await moveToTuesday('11:30', '12:00')).code, '', 'a sitting of other years and one of another weekday take nothing');
    // A sitting too short for the break contributes nothing: with a second one that holds it the class eats there.
    await clearHours();
    await tuesdayLock('11:00', '11:30');
    await serving([7, 9], null, '11:00', '11:20');
    await serving([7, 9], null, '12:00', '12:30');
    assert.equal((await moveToTuesday('11:30', '12:00')).code, '', 'the sitting 12:00-12:30 is left, and the lesson goes');
    // Only the short one: the class has nowhere to eat whatever lands, and no landing is blamed.
    await clearHours();
    await tuesdayLock('11:00', '11:30');
    await serving([7, 9], null, '11:00', '11:20');
    assert.doesNotMatch((await moveToTuesday('11:30', '12:00')).text, /"reason":"LUNCH"/, 'no LUNCH refusal for a class the sittings leave nowhere to eat');
    await clearHours();
  });

  await check('(lr-14) a sitting of the weekday replaces the every-day one that day: "every day 12:00-12:30" and "Tuesday 11:00-11:50" is a Tuesday that eats 11:00-11:20 and nowhere else', async () => {
    await clearHours();
    await tuesdayLock('11:00', '11:15');
    await serving([7, 9], null, '12:00', '12:30');
    assert.equal((await moveToTuesday('11:15', '11:45')).code, '', 'the every-day sitting leaves 12:00');
    await serving([7, 9], 2, '11:00', '11:50');
    const refused = await moveToTuesday('11:15', '11:45');
    assert.match(refused.text, /"also":"served"/, 'the Tuesday sitting is the only one that day, and the lesson takes its last start');
    await clearHours();
  });

  await check('(lr-16) Flera på en gång tells of the break that is gone when the whole change is done, not of one that is gone between two of its lessons (L1b, g784 LÅG 5)', async () => {
    await clearHours();
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "dayOfWeek" IN (2, 3)`, [year]);
    // 7A's Tuesday has its break 11:00-11:30 before a lesson 11:30-12:30 that the generation laid; another such lesson, Wednesday, is moved into that break and the first one away.
    const generated = async (day: number, from: string, to: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, false, true, now()) RETURNING id`,
          [s, year, matte, g7a, tMatteA.id, day, from, to],
        )
      ).id;
    const away = await generated(2, '11:30', '12:30');
    const inward = await generated(3, '11:00', '11:30');
    const into = { lessonId: inward, patch: { dayOfWeek: 2, startTime: '11:00', endTime: '11:30' } };
    const out = { lessonId: away, patch: { dayOfWeek: 3, startTime: '13:00', endTime: '14:00' } };
    const told = (answer: { lessons: ReadonlyArray<{ warnings?: ReadonlyArray<{ code: string }> }> }): string[] => answer.lessons.flatMap((lesson) => (lesson.warnings ?? []).map((warning) => warning.code));
    const alone = await massEdit.edit({ items: [into], dryRun: true } as never, admin);
    assert.deepEqual(told(alone), ['LUNCH_BREAK_TAKEN'], 'moved in alone, the lesson takes the break of the week as it stands');
    const asked = await massEdit.edit({ items: [into, out], dryRun: true } as never, admin);
    assert.deepEqual([asked.going, told(asked)], [2, []], 'with the other lesson gone afterwards the question tells nothing');
    const written = await massEdit.edit({ items: [into, out] } as never, admin);
    assert.deepEqual([written.going, told(written)], [2, []], 'and neither does the write');
    assert.equal((await lessonAt(inward)).day, 2, 'the change was written');
  });

  await check('(lr-17) the ways back and in that no judge goes tell of the break they took: a swap of two marked lessons, a version restored, a removal put back and Skriv in förläggningarna (L1b, g784 LÅG 6)', async () => {
    await clearHours();
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "dayOfWeek" IN (2, 3, 4)`, [year]);
    // 7A's Wednesday has one break, 11:00-11:30, before a lesson 11:30-12:30 that the generation laid.
    const generated = async (day: number, from: string, to: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, false, true, now()) RETURNING id`,
          [s, year, matte, g7a, tMatteA.id, day, from, to],
        )
      ).id;
    await generated(3, '11:30', '12:30');
    const short = await generated(3, '10:30', '11:00');
    const long = await generated(4, '08:00', '09:00');
    const tells = (answer: { warnings?: ReadonlyArray<{ code: string; params: Record<string, string | number> }> }): Array<[string, unknown, unknown]> =>
      (answer.warnings ?? []).map((warning) => [warning.code, warning.params['className'], warning.params['day']]);
    const wednesday: Array<[string, string, number]> = [['LUNCH_BREAK_TAKEN', 'LR 7A', 3]];
    // A version of the week with its break, to restore to after the swap has taken it.
    const withBreak = await versions.create(year, 'Probe med rast', admin);

    // The swap of the two the person marked: the hour long lesson takes the short one's start, 10:30-11:30, and the class has no break left that Wednesday.
    const at = async (id: string) => one<{ day: number; start: string; end: string }>(`SELECT "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, to_char("endTime", 'HH24:MI') AS end FROM "MasterLessons" WHERE id = $1`, [id]);
    const swapped = await swaps.apply(
      {
        lessonId: long,
        alsoPicked: [short],
        moves: [
          { lessonId: long, from: { dayOfWeek: 4, startTime: '08:00', endTime: '09:00' }, to: { dayOfWeek: 3, startTime: '10:30', endTime: '11:30' } },
          { lessonId: short, from: { dayOfWeek: 3, startTime: '10:30', endTime: '11:00' }, to: { dayOfWeek: 4, startTime: '08:00', endTime: '08:30' } },
        ],
      } as never,
      admin,
    );
    assert.deepEqual(tells(swapped), wednesday, 'the apply says what the preview said');
    assert.equal((await at(long)).start, '10:30', 'and the swap was written');
    const without = await versions.create(year, 'Probe utan rast', admin);

    // A version restored: to the week with the break it tells nothing (it takes nothing), and back to the week without it, it tells.
    assert.deepEqual(tells(await versions.restore(withBreak.id, admin)), [], 'a restore that gives the break back tells nothing');
    assert.deepEqual(tells(await versions.restore(without.id, admin)), wednesday, 'a restore that takes it tells');
    assert.deepEqual(tells(await versions.restore(without.id, admin)), [], 'and a restore of a week that lacked it already blames nobody');

    // A removal of the lesson that takes the break gives it back, and the Ångra of the removal takes it again.
    const taking = (await one<{ id: string }>(`SELECT id FROM "MasterLessons" WHERE "academicYearId" = $1 AND "dayOfWeek" = 3 AND "startTime" = '10:30'`, [year])).id;
    const removed = await massEdit.removeMany({ lessonIds: [taking] }, admin);
    const back = await massEdit.createMany({ versionId: removed.versionId, lessonIds: [taking] }, admin);
    assert.deepEqual(tells(back), wednesday, 'the lessons put back take the break, and the answer says so');

    // Skriv in förläggningarna: a förläggning 11:15-12:15 of a post of 7A's own leaves 11:00-11:15 and 12:15-12:30, and no break of 30 minutes.
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1 AND "dayOfWeek" IN (3, 4)`, [year]);
    const bild = await subject('LR Bild');
    const pBild = await post(bild, g7a, tKemi.id, 1, 60);
    await owner.query(
      `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt") VALUES ($1, $2, 3, '11:15', 60, $3, now())`,
      [s, pBild, room],
    );
    const laid = await writeIn.write(year, admin);
    assert.equal(laid.lessonsWritten, 1, 'the förläggning became a lesson');
    assert.deepEqual(tells(laid), wednesday);
  });

  await check('(lr-18) the publication counts what has a date of its own in the range: a meal placed for the spring does not stand for the autumn, and a lesson of the odd weeks takes nothing from one even week (L1b, g784 LÅG 3 and 11)', async () => {
    await clearHours();
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await owner.query(`DELETE FROM "TeachingRequirementPlacements" WHERE "schoolId" = $1`, [s]);
    await owner.query(`DELETE FROM "LunchSittings" WHERE "academicYearId" = $1`, [year]);
    const lay = async (day: number, from: string, to: string, recurrence: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS') =>
      owner.query(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", recurrence, "isLocked", "isGenerated", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7::time, $8::time, $9::"LessonRecurrence", false, true, now())`,
        [s, year, matte, g7a, tMatteA.id, day, from, to, recurrence],
      );
    const named = async (validFrom: string, validTo: string): Promise<string[]> =>
      (await publications.preview({ academicYearId: year, validFrom, validTo } as never, admin)).gates.find((gate) => gate.code === 'PUB_LUNCH_BREAK')?.items.map((item) => item.label) ?? [];
    // Monday: the window filled all year, and a meal the school placed for 7A at 13:00 from 9 January.
    await lay(1, '11:00', '12:30', 'ALL_WEEKS');
    await owner.query(
      `INSERT INTO "LunchSittings" ("schoolId", "academicYearId", "studentGroupId", "dayOfWeek", "startTime", "endTime", "startDate", "isGenerated", "updatedAt") VALUES ($1, $2, $3, 1, '13:00', '13:30', '2096-01-09', false, now())`,
      [s, year, g7a],
    );
    assert.deepEqual(await named('2095-08-15', '2095-12-18'), ['LR 7A, mån'], 'the autumn has no meal of the spring');
    assert.deepEqual(await named('2096-01-09', '2096-06-10'), [], 'the spring has its meal');
    assert.deepEqual(await named('2095-08-15', '2096-06-10'), ['LR 7A, mån'], 'the whole year is asked in both');

    // Tuesday: 11:00-11:45 in the odd weeks and 11:45-12:30 in the even ones. The meal is every week's, so the two are counted together where both are published.
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await owner.query(`DELETE FROM "LunchSittings" WHERE "academicYearId" = $1`, [year]);
    await lay(2, '11:00', '11:45', 'ODD_WEEKS');
    await lay(2, '11:45', '12:30', 'EVEN_WEEKS');
    assert.deepEqual(await named('2095-08-15', '2096-06-10'), ['LR 7A, tis']);
    // 15 August 2095 is the Monday of week 33, an odd week.
    assert.deepEqual(await named('2095-08-15', '2095-08-21'), [], 'one odd week holds the odd lesson alone');
    assert.deepEqual(await named('2095-08-22', '2095-08-28'), [], 'and one even week the even one alone');
    assert.deepEqual(await named('2095-08-15', '2095-08-28'), ['LR 7A, tis'], 'two weeks hold both');

    // A lesson that ends before the range, or starts after it, is not in it.
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await lay(3, '11:00', '12:30', 'ALL_WEEKS');
    await owner.query(`UPDATE "MasterLessons" SET "startDate" = '2095-10-03', "endDate" = '2095-10-28' WHERE "academicYearId" = $1`, [year]);
    assert.deepEqual(await named('2095-08-15', '2095-10-02'), [], 'before the lesson starts');
    assert.deepEqual(await named('2095-10-29', '2096-06-10'), [], 'after it has ended');
    assert.deepEqual(await named('2095-10-26', '2095-11-30'), ['LR 7A, ons'], 'its last Wednesday is in the range');
    // A förläggning with a room is no lesson until one is written from it, and the publication writes none.
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await owner.query(
      `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt")
       SELECT $1, id, 3, '11:15', 60, $2, now() FROM "TeachingRequirements" WHERE "academicYearId" = $3 AND "studentGroupId" = $4 AND "subjectId" = $5`,
      [s, room, year, g7a, matte],
    );
    assert.deepEqual(await named('2095-08-15', '2096-06-10'), [], 'the förläggning alone takes no break of the publication');
    await owner.query(`DELETE FROM "TeachingRequirementPlacements" WHERE "schoolId" = $1`, [s]);
  });

  await check('(lr-19) a break that goes in weeks of its own is told although the class lacked it in other weeks already: a restore whose week lacks it all year, in two periods, or in the weeks between two earlier stretches (L1b, g789 MEDEL 1)', async () => {
    await clearHours();
    const monday: Array<[string, string, number]> = [['LUNCH_BREAK_TAKEN', 'LR 7A', 1]];
    const tells = (answer: { warnings?: ReadonlyArray<{ code: string; params: Record<string, string | number> }> }): Array<[string, unknown, unknown]> =>
      (answer.warnings ?? []).map((warning) => [warning.code, warning.params['className'], warning.params['day']]);
    const lay = (from: string, to: string, startDate: string | null = null, endDate: string | null = null) =>
      owner.query(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate", "isLocked", "isGenerated", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 1, $6::time, $7::time, $8, $9, false, true, now())`,
        [s, year, matte, g7a, tMatteA.id, from, to, startDate, endDate],
      );
    const only = async (make: () => Promise<unknown>) => {
      await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
      await make();
    };
    const window = () => lay('11:00', '12:30');

    // The class lacks the break in the autumn alone; the version restored lacks it all year, one period.
    await only(window);
    const all = await versions.create(year, 'Probe hela året', admin);
    await owner.query(`UPDATE "MasterLessons" SET "endDate" = '2095-10-28' WHERE "academicYearId" = $1`, [year]);
    assert.deepEqual(tells(await versions.restore(all.id, admin)), monday, 'November to June are new');

    // The version restored also has a dated lesson in the spring, so that the läsår has two periods.
    await only(async () => {
      await window();
      await lay('13:00', '14:00', '2096-01-09');
    });
    const two = await versions.create(year, 'Probe två perioder', admin);
    await owner.query(`UPDATE "MasterLessons" SET "endDate" = '2095-10-28' WHERE "academicYearId" = $1 AND "startTime" = '11:00'`, [year]);
    const restored = await versions.restore(two.id, admin);
    assert.deepEqual(tells(restored), monday);
    assert.equal((restored.warnings![0]!.params as Record<string, unknown>)['periodMany'], 1, 'both periods are said, from the first of them');

    // Before, the break was gone November to January and three weeks of March; after, the whole year.
    await only(window);
    const whole = await versions.create(year, 'Probe mellan sträckor', admin);
    await owner.query(`UPDATE "MasterLessons" SET "startDate" = '2095-11-07', "endDate" = '2096-01-27' WHERE "academicYearId" = $1`, [year]);
    await lay('11:00', '12:30', '2096-03-12', '2096-03-30');
    assert.deepEqual(tells(await versions.restore(whole.id, admin)), monday, 'the other weeks are new');
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
