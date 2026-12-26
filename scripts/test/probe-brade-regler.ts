/**
 * Brädet håller rasterna och dagstaket (L2a), mot Postgres som API-rollen: maskinens förslag lägger aldrig en lektion på en rast och går aldrig över "Max lektioner per dag",
 * en egen ändring går igenom med en varning, ett bräde som redan bryter låses inte, och Kontroll före publicering visar båda. Ingen motor behövs.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5471/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5471/schemapro' \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   npx ts-node --transpile-only scripts/test/probe-brade-regler.ts
 *
 * Skolan: 7A, rasten "Förmiddagsrast" 09:42-09:58 alla dagar (som motorn avrundas den utåt till 09:40-10:00), ramtid 08:00-15:00, ingen lunchregel och högst 2 lektioner per dag.
 * 7A har två lektioner på måndagen (08:00 och 10:00, dagen är full) och en på tisdagen 08:00. Inga lektioner har sal: provet handlar inte om salar.
 *
 *   (br-1)  Möjliga tider stänger måndagens lediga tider som DAY_CAP och tisdagens tider över rasten som RAST, och lämnar tisdag 10:00 öppen;
 *   (br-2)  en handflytt till rasten och till den fulla dagen går igenom och säger LESSON_ON_RAST respektive DAY_CAP_PASSED; att flytta en lektion inom den fulla dagen säger ingenting;
 *   (br-3)  Gör plats och byten (ett drag som inte är personens eget) till den fulla dagen eller rasten nekas som SWAP_BREAKS_BOARD_RULE, och ingenting skrivs;
 *   (br-4)  Flera på en gång räknar taket på den färdiga veckan: en lektion till den fulla dagen sägs till om, två lektioner som byter dag sägs inte till om;
 *   (br-5)  Lägg det som går lägger sju av åtta brickor, ingen på rasten och aldrig tre på en dag, säger att dagstaket stängde för den åttonde, och Ta in skriver just de sju;
 *   (br-6)  Att lägga för hand på rasten på en full dag går och säger båda;
 *   (br-7)  Kontroll före publicering har PUB_RAST och PUB_DAY_CAP med lektionen, gruppen och rastens egen klocka.
 *
 * Ett steg som faller skriver sin FAIL-rad och körningen går vidare. Utgångskoden är 1 för varje FAIL. En egen skola, i läsåret 2095/96.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

const SLUG = 'probe-brade-regler';
// The app will not start without an engine's address; nothing here asks one.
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
    } finally {
      await app.close();
    }
  } finally {
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error: unknown) => console.error(`the probe's school was not dropped: ${summarise(error)}`));
    await owner.end();
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (failures > 0) {
    console.error(`==> Brädets raster och dagstak probe FAILED: ${failures} step(s) in ${seconds} s`);
    process.exitCode = 1;
  } else {
    console.log(`==> Brädets raster och dagstak probe passed in ${seconds} s`);
  }
}

async function run(owner: Client, app: import('@nestjs/common').INestApplicationContext): Promise<void> {
  const { Role } = await import('../../src/auth/enums/role.enum');
  const { MasterLessonsService } = await import('../../src/calendar/master-lessons.service');
  const { PossibleTimesService } = await import('../../src/calendar/possible-times.service');
  const { BoardFillService } = await import('../../src/board-fill/board-fill.service');
  const { BoardTrayService } = await import('../../src/board-tray/board-tray.service');
  const { MassEditService } = await import('../../src/calendar/mass-edit.service');
  const { SwapsService } = await import('../../src/swaps/swaps.service');
  const { PublicationsService } = await import('../../src/publication/publications.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const masters = resolve(MasterLessonsService);
  const possible = resolve(PossibleTimesService);
  const fill = resolve(BoardFillService);
  const tray = resolve(BoardTrayService);
  const massEdit = resolve(MassEditService);
  const swaps = resolve(SwapsService);
  const publications = resolve(PublicationsService);
  // A loaded host: the fill's clock is not what this probe asks about.
  fill.budgetMs = 120_000;

  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const all = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

  const s = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('Probe brädets regler', $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
  const year = (
    await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'Probe 2095/96', '2095-08-15', '2096-06-10', true, 'NIOARIG', now()) RETURNING id`,
      [s],
    )
  ).id;
  const g7a = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'BR 7A', 'CLASS', 7, now()) RETURNING id`, [s, year])).id;
  const person = async (label: string, role: string, adminProfile?: string, groupId?: string) => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Brade', $4, $5, $6, true, $7, now()) RETURNING id`,
      [s, `${SLUG}-${label}@example.invalid`, label, role, adminProfile ?? null, authId, groupId ?? null],
    );
    return { id: row.id, authId };
  };
  const adminRow = await person('admin', 'SCHOOL_ADMIN', 'SCHEMALAGGARE');
  const admin = { authId: adminRow.authId, userId: adminRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'SCHEMALAGGARE', channel: 'WEB', hrRead: false } as AuthenticatedUser;
  await person('pupil', 'STUDENT', undefined, g7a);
  const teachers = [await person('t1', 'TEACHER'), await person('t2', 'TEACHER'), await person('t3', 'TEACHER'), await person('t4', 'TEACHER')];
  const subject = async (name: string) => (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [s, name])).id;
  const matte = await subject('BR Matematik');
  const svenska = await subject('BR Svenska');
  const engelska = await subject('BR Engelska');
  const idrott = await subject('BR Idrott');
  await owner.query(`INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 7, 9, NULL, '08:00', '15:00', now())`, [s]);
  await owner.query(`INSERT INTO "Rasts" ("schoolId", name, "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 'Förmiddagsrast', 7, 9, NULL, '09:42', '09:58', now())`, [s]);
  await owner.query(
    `INSERT INTO "LunchSettings" ("schoolId", "lunchEnabled", "lunchStartTime", "lunchEndTime", "lunchMinutes", "maxLessonsPerDayPerGroup", "updatedAt") VALUES ($1, false, '11:00', '12:30', 30, 2, now())`,
    [s],
  );
  const lay = async (subjectId: string, teacherId: string, day: number, from: string, to: string) =>
    (
      await one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, false, now()) RETURNING id`,
        [s, year, subjectId, g7a, teacherId, day, from, to],
      )
    ).id;
  const ma = await lay(matte, teachers[0]!.id, 1, '08:00', '09:00');
  const sv = await lay(svenska, teachers[1]!.id, 1, '10:00', '11:00');
  const en = await lay(engelska, teachers[2]!.id, 2, '08:00', '09:00');

  const slotOf = async (id: string) => one<{ day: number; start: string; end: string }>(`SELECT "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, to_char("endTime", 'HH24:MI') AS end FROM "MasterLessons" WHERE id = $1`, [id]);
  const codesOf = (warnings: ReadonlyArray<{ code?: string }> | undefined): string[] => (warnings ?? []).map((warning) => warning.code ?? '').filter((code) => code === 'LESSON_ON_RAST' || code === 'DAY_CAP_PASSED').sort();
  const paramsOf = (warnings: ReadonlyArray<{ code?: string; params?: unknown }> | undefined, code: string): unknown => (warnings ?? []).find((warning) => warning.code === code)?.params;
  const refusedFor = async (promise: Promise<unknown>): Promise<{ code: string; text: string }> => {
    try {
      await promise;
    } catch (error) {
      const body = error instanceof HttpException ? (error.getResponse() as Record<string, unknown>) : {};
      return { code: String(body['code'] ?? ''), text: JSON.stringify(body) };
    }
    return { code: '', text: '' };
  };

  await check('(br-1) Möjliga tider shuts Monday\'s free times as DAY_CAP and Tuesday\'s times on the rast as RAST, and leaves Tuesday 10:00 open', async () => {
    const times = await possible.possibleTimes({ lessonId: en, days: [1, 2], from: '08:00', to: '14:00', stepMinutes: 30 } as never, admin);
    const at = (day: number, clock: number): string => {
      const found = times.days.find((entry) => entry.dayOfWeek === day)!.runs.find((entry) => entry.fromMinutes <= clock && clock <= entry.toMinutes);
      return found ? `${found.kind}${found.code ? `:${found.code}` : ''}` : 'NOTHING';
    };
    assert.equal(at(1, 11 * 60), 'CLOSED:DAY_CAP', 'Monday holds two lessons already');
    assert.equal(at(1, 13 * 60), 'CLOSED:DAY_CAP');
    assert.equal(at(2, 9 * 60), 'CLOSED:RAST', '09:00-10:00 ends inside the rast');
    assert.equal(at(2, 9 * 60 + 30), 'CLOSED:RAST');
    assert.equal(at(2, 10 * 60).startsWith('CLOSED'), false, `10:00 is free (${at(2, 10 * 60)}): the rast ends there, rounded out to the engine's grid`);
  });

  await check('(br-2) a hand edit onto the rast and onto the full day is let through and says so; a move within the full day says nothing', async () => {
    const onRast = await masters.update(en, { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }, admin);
    assert.deepEqual(codesOf(onRast.warnings), ['LESSON_ON_RAST']);
    assert.deepEqual(paramsOf(onRast.warnings, 'LESSON_ON_RAST'), { className: 'BR 7A', day: 2, rast: 'Förmiddagsrast', start: '09:42', end: '09:58' }, 'the rast is named by its own clock');
    const onFull = await masters.update(en, { dayOfWeek: 1, startTime: '11:00', endTime: '12:00' }, admin);
    assert.deepEqual(codesOf(onFull.warnings), ['DAY_CAP_PASSED']);
    assert.deepEqual(paramsOf(onFull.warnings, 'DAY_CAP_PASSED'), { className: 'BR 7A', day: 1, count: 3, cap: 2 });
    // Monday now holds three: a move within the day brings nothing new, so nothing is said and nothing is locked.
    const within = await masters.update(en, { dayOfWeek: 1, startTime: '13:00', endTime: '14:00' }, admin);
    assert.deepEqual(codesOf(within.warnings), []);
    const back = await masters.update(en, { dayOfWeek: 2, startTime: '08:00', endTime: '09:00' }, admin);
    assert.deepEqual(codesOf(back.warnings), []);
  });

  await check('(br-3) a move that is not the person\'s own (Gör plats, a proposal) to the full day or onto the rast is refused as a rule the board holds, and nothing is written', async () => {
    // Times the lesson has never stood at: a move back to where the last one found it is the person's own change (Ångra) and is warned, not refused.
    for (const [to, rule] of [
      [{ dayOfWeek: 1, startTime: '14:00', endTime: '15:00' }, 'DAY_CAP'],
      [{ dayOfWeek: 2, startTime: '09:15', endTime: '10:15' }, 'RAST'],
    ] as const) {
      const from = await slotOf(en);
      const refused = await refusedFor(swaps.apply({ lessonId: en, moves: [{ lessonId: en, from: { dayOfWeek: from.day, startTime: from.start, endTime: from.end }, to }] } as never, admin));
      assert.equal(refused.code, 'SWAP_BREAKS_BOARD_RULE', `${rule}: ${refused.text || 'was let through'}`);
      assert.match(refused.text, new RegExp(`"rule":"${rule}"`));
      assert.deepEqual(await slotOf(en), from, 'nothing was written');
    }
  });

  await check('(br-4) Flera på en gång counts the maximum over the finished week: one lesson to the full day is told of, two lessons that change days are not', async () => {
    const onto = await massEdit.edit({ items: [{ lessonId: en, patch: { dayOfWeek: 1, startTime: '11:00', endTime: '12:00' } }], dryRun: true } as never, admin);
    assert.equal(onto.going, 1);
    assert.deepEqual(codesOf(onto.lessons[0]!.warnings), ['DAY_CAP_PASSED']);
    const swapped = await massEdit.edit(
      {
        items: [
          // Monday holds three between the first of the two and the second, and two when both are written: no day has been brought past the maximum.
          { lessonId: en, patch: { dayOfWeek: 1, startTime: '13:00', endTime: '14:00' } },
          { lessonId: sv, patch: { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' } },
        ],
        dryRun: true,
      } as never,
      admin,
    );
    assert.equal(swapped.going, 2, JSON.stringify(swapped.lessons));
    assert.deepEqual(swapped.lessons.flatMap((lesson) => codesOf(lesson.warnings)), [], 'neither day holds more than it did');
    const rast = await massEdit.edit({ items: [{ lessonId: en, patch: { dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } }], dryRun: true } as never, admin);
    assert.deepEqual(codesOf(rast.lessons[0]!.warnings), ['LESSON_ON_RAST']);
    assert.deepEqual(await slotOf(en), { day: 2, start: '08:00', end: '09:00' }, 'a dry run writes nothing');
  });

  const post = (
    await one<{ id: string }>(
      `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 8, 60, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
      [s, year, idrott, g7a, teachers[3]!.id],
    )
  ).id;
  const perDay = async () => all<{ day: number; n: number }>(`SELECT "dayOfWeek" AS day, count(*)::int AS n FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isParked" = false GROUP BY 1 ORDER BY 1`, [year]);
  const onTheRast = async () =>
    all<{ start: string }>(`SELECT to_char("startTime", 'HH24:MI') AS start FROM "MasterLessons" WHERE "academicYearId" = $1 AND "isParked" = false AND "startTime" < '10:00' AND "endTime" > '09:40'`, [year]);

  await check('(br-5) Lägg det som går lays seven of the eight bricks, none on the rast and never three on a day, says the day maximum shut the eighth, and Ta in writes those seven', async () => {
    const proposal = await fill.propose({ academicYearId: year, scope: 'SCHOOL' } as never, admin);
    assert.equal(proposal.placed.length, 7, `two a day, three standing: ${JSON.stringify(proposal.left)}`);
    assert.equal(proposal.left.length, 1);
    assert.ok(proposal.left[0]!.stoppedBy?.includes('DAY_CAP'), JSON.stringify(proposal.left[0]));
    for (const entry of proposal.placed) assert.ok(!(entry.startMinutes < 10 * 60 && entry.startMinutes + 60 > 9 * 60 + 40), `placed on the rast: day ${entry.dayOfWeek} at ${entry.startMinutes}`);
    const clock = (value: number): string => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
    await fill.apply({ academicYearId: year, basis: proposal.basis, items: proposal.placed.map((entry) => ({ key: entry.key, dayOfWeek: entry.dayOfWeek, startTime: clock(entry.startMinutes), roomId: entry.roomId })) } as never, admin);
    assert.deepEqual(await perDay(), [1, 2, 3, 4, 5].map((day) => ({ day, n: 2 })));
    assert.deepEqual(await onTheRast(), []);
  });

  await check('(br-6) Att lägga by hand, onto the rast of a full day, goes and says both', async () => {
    const brick = (await tray.trayOfYear(year, undefined, admin)).bricks.find((entry) => entry.postId === post)!;
    const laid = await tray.lay({ academicYearId: year, postId: post, teacherId: teachers[3]!.id, minutes: 60, partKey: brick.partKey, dayOfWeek: 2, startTime: '09:00', roomId: null } as never, admin);
    assert.deepEqual(codesOf(laid.lesson.warnings), ['DAY_CAP_PASSED', 'LESSON_ON_RAST']);
  });

  await check('(br-7) Kontroll before publishing has PUB_RAST and PUB_DAY_CAP with the lesson, the group and the rast\'s own clock', async () => {
    const preview = await publications.preview({ academicYearId: year } as never, admin);
    const rast = preview.gates.find((gate) => gate.code === 'PUB_RAST');
    assert.ok(rast, JSON.stringify(preview.gates.map((gate) => gate.code)));
    assert.equal(rast!.count, 1);
    assert.match(rast!.items[0]!.label, /BR Idrott · BR 7A, .* 09:00 \(Förmiddagsrast 09:42–09:58\)/);
    assert.ok(rast!.items[0]!.masterLessonId && rast!.items[0]!.groupId === g7a, 'the page can link the class\'s week');
    const cap = preview.gates.find((gate) => gate.code === 'PUB_DAY_CAP');
    assert.ok(cap, 'Tuesday holds three');
    assert.equal(cap!.count, 1);
    assert.equal(cap!.items[0]!.groupId, g7a);
    assert.equal((await slotOf(ma)).start, '08:00', 'a check writes nothing');
  });
}

void main().catch((error: unknown) => {
  console.error(summarise(error));
  process.exitCode = 1;
});
