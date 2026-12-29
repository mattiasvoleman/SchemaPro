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
 *   (br-7)  Kontroll före publicering har PUB_RAST och PUB_DAY_CAP med lektionen, gruppen och rastens egen klocka;
 *   (br-8)  över slumpade veckor (extraklasser, datum, udda och jämna veckor, undanlagda lektioner och förläggningar med sal) och slumpade förslag räknar brädets minne samma dagar över taket som
 *           databasen gör om förslaget skrivs: det är därför domaren inte räknar taket i ett förslag (board-fill.service.ts, OF_A_PROPOSAL);
 *   (br-9)  Ta in med en flytt från en full dag: brickans enda tid ligger på en dag med två lektioner, förslaget flyttar den ena till en annan dag, och Ta in skriver båda utan att taket passeras.
 *   (br-10) ämnesfördelningen och lärarens dag (L2b): Möjliga tider stänger tider som DISTRIBUTION, TEACHER_DAYS (med en förläggning med sal räknad som en undervisningsdag) och TEACHER_DAY_MINUTES,
 *           byten dit nekas som SWAP_BREAKS_BOARD_RULE med regelns namn och ingenting skrivs, Lägg det som går lägger brickan på den enda dag reglerna lämnar, Ta in på en annan dag är inaktuell
 *           (409) och skriver ingenting, och Ta in på den föreslagna skriver.
 *   (br-11) två förslag i samma ögonblick kan inte tillsammans gå över lärarens dagar: två byten, och körningens bricka bredvid ett byte, åtta omgångar var. Var för sig håller de tre dagar,
 *           tillsammans vore det fyra: veckoreglerna har ett lås per läsår (lockWeekRules), så exakt ett skrivs, det andra nekas, och läsloggen har en rad för tjänsten som nejet lästes ur.
 *   (br-12) en återställd version som lägger en lektion på rasten och för en dag över taket säger båda i svaret och nekas inte; en återställning som inte för in något nytt säger ingenting.
 *   (br-10) (L2d) also: a hand edit's warning counts a förläggning no lesson stands for, and Kontroll has PUB_DISTRIBUTION and PUB_TEACHER_DAY, the read of the post recorded only for a reader with HR-läs
 *   (br-14) lärarens lunch och dygnsvila (L2d): Möjliga tider och ett byte stänger tider som TEACHER_LUNCH och TEACHER_DAILY_REST, en egen ändring varnar och Kontroll listar dem.
 *   (br-13) rasten som kräver en lektion före (L2c): med kravet på rasten stänger Möjliga tider och ett byte tider som RAST_BEFORE, en egen ändring och Flera på en gång varnar och Kontroll
 *           listar dagen, Lägg det som går lämnar en bricka som bara har tid efter rasten, och Ta in efter rasten på en tom dag är inaktuell (409) och skriver ingenting.
 *   (br-15) alla förläggningar räknas (L2e): de rader läsningen ger är de motorns förfrågan byggs av, med sal, utan sal och blockens, delade poster och datum; varje inskriven lektion räknas av
 *           sin rad, också en flyttad och en parkerad, men inte en överlämnad; dagstaket stänger en dag som bara förläggningar utan sal fyller, en lektion som blivit kvar när förläggningen
 *           flyttats räknas på sin dag och raden på sin, och lunchregeln nekar en ändring som tar den sista rasten bredvid en förläggning utan sal.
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
  const { ScheduleVersionsService } = await import('../../src/calendar/schedule-versions.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const masters = resolve(MasterLessonsService);
  const possible = resolve(PossibleTimesService);
  const fill = resolve(BoardFillService);
  const tray = resolve(BoardTrayService);
  const massEdit = resolve(MassEditService);
  const swaps = resolve(SwapsService);
  const publications = resolve(PublicationsService);
  const versions = resolve(ScheduleVersionsService);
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

  await check('(br-12) a restored version that lays a lesson on the rast and brings a day past the maximum says both and is not refused; one that brings nothing new says nothing', async () => {
    const save = async (name: string) => (await versions.create(year, name, admin)).id;
    const clean = await save('BR ren vecka');
    await masters.update(en, { dayOfWeek: 1, startTime: '09:00', endTime: '10:00' }, admin);
    const breaking = await save('BR över taket och på rasten');
    // Back to the clean week: what the week before broke, and the restored one does not, is not said.
    assert.deepEqual(codesOf((await versions.restore(clean, admin)).warnings), []);
    const said = await versions.restore(breaking, admin);
    assert.deepEqual(codesOf(said.warnings), ['DAY_CAP_PASSED', 'LESSON_ON_RAST']);
    assert.deepEqual(paramsOf(said.warnings, 'LESSON_ON_RAST'), { className: 'BR 7A', day: 1, rast: 'Förmiddagsrast', start: '09:42', end: '09:58' });
    assert.deepEqual(paramsOf(said.warnings, 'DAY_CAP_PASSED'), { className: 'BR 7A', day: 1, count: 3, cap: 2 });
    assert.equal((await slotOf(en)).start, '09:00', 'the version is restored all the same');
    // The same week again brings nothing in.
    assert.deepEqual(codesOf((await versions.restore(breaking, admin)).warnings), []);
    assert.deepEqual(codesOf((await versions.restore(clean, admin)).warnings), []);
    assert.equal((await slotOf(en)).day, 2);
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

  await check('(br-8) over random weeks and random proposals the board counts the days past the maximum as the database does with the proposal written', async () => {
    const found = await agreement(owner, app, { schoolId: s, admin, subjectId: matte, teacher: teachers[0]!.id });
    console.log(`     ${found.trials} proposals over ${found.lessons} lessons and ${found.placements} förläggningar: ${found.brought} days brought past the maximum, on both sides alike`);
    assert.ok(found.brought >= 40, `the proposals reach the maximum often enough to say something (${found.brought} days)`);
  });

  await check('(br-9) a Ta in that moves a lesson off a full day writes the move and the brick, and no day holds more than the maximum', async () => {
    const g7b = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'BR 7B', 'CLASS', 7, now()) RETURNING id`, [s, year])).id;
    await person('pupil7b', 'STUDENT', undefined, g7b);
    const [first, second, third] = [await person('t5', 'TEACHER'), await person('t6', 'TEACHER'), await person('t7', 'TEACHER')];
    const full = async (subjectId: string, teacherId: string, from: string, to: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 1, $6, $7, false, false, now()) RETURNING id`,
          [s, year, subjectId, g7b, teacherId, from, to],
        )
      ).id;
    const movable = await full(matte, first!.id, '08:00', '09:00');
    await full(svenska, second!.id, '10:00', '11:00');
    const post7b = (
      await one<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 1, 60, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
        [s, year, engelska, g7b, third!.id],
      )
    ).id;
    // The teacher of the brick can Monday 08:00-09:00 and no other time, so the brick goes on the full day or nowhere.
    for (const day of [1, 2, 3, 4, 5]) {
      await owner.query(
        `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'TEACHER', $2, $3, $4, '23:00', 'UNAVAILABLE', now())`,
        [s, third!.id, day, day === 1 ? '09:00' : '00:00'],
      );
    }
    const brick = (await tray.trayOfYear(year, undefined, admin)).bricks.find((entry) => entry.postId === post7b)!;
    const proposal = await fill.propose({ academicYearId: year, scope: 'BRICKS', bricks: [{ postId: post7b, teacherId: third!.id, minutes: 60, nth: brick.nth }], mayMove: { max: 1 } } as never, admin);
    assert.equal(proposal.placed.length, 1, JSON.stringify(proposal.left));
    assert.deepEqual(proposal.moved.map((entry) => [entry.lessonId, entry.to.dayOfWeek !== 1]), [[movable, true]], 'the lesson at the brick\'s time leaves the day');
    const clock = (value: number): string => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
    const applied = await fill.apply(
      {
        academicYearId: year,
        basis: proposal.basis,
        items: proposal.placed.map((entry) => ({
          key: entry.key,
          dayOfWeek: entry.dayOfWeek,
          startTime: clock(entry.startMinutes),
          roomId: entry.roomId,
          moves: proposal.moved.filter((move) => move.forBrick === entry.key).map((move) => ({ lessonId: move.lessonId, dayOfWeek: move.to.dayOfWeek, startTime: clock(move.to.startMinutes), roomId: move.to.roomId })),
        })),
      } as never,
      admin,
    );
    assert.deepEqual(applied.moved, [movable]);
    const days = await all<{ day: number; n: number }>(`SELECT "dayOfWeek" AS day, count(*)::int AS n FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "isParked" = false GROUP BY 1 ORDER BY 1`, [g7b]);
    assert.deepEqual(days.map((entry) => entry.n).sort(), [1, 2], JSON.stringify(days));
    assert.equal(days.find((entry) => entry.day === 1)!.n, 2, 'Monday holds two, as before: one left and the brick came');
  });

  await check('(br-10) a post’s distribution and a teacher’s day are held by what the board proposes: Möjliga tider, a swap, the fill and Ta in', async () => {
    const group = async (name: string) => (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 7, now()) RETURNING id`, [s, year, name])).id;
    const g7c = await group('BR 7C');
    const g7d = await group('BR 7D');
    await person('pupil7c', 'STUDENT', undefined, g7c);
    await person('pupil7d', 'STUDENT', undefined, g7d);
    const t8 = await person('t8', 'TEACHER');
    const slojd = await subject('BR Slöjd');
    const bild = await subject('BR Bild');
    // At most one lesson of slöjd a day; t8 teaches at most 150 minutes a day and on at most three days a week.
    await owner.query(`UPDATE "Subjects" SET "maxLessonsPerDay" = 1 WHERE id = $1`, [slojd]);
    await owner.query(`INSERT INTO "TeacherWorkRules" ("schoolId", "userId", "maxTeachingMinutesPerDay", "updatedAt") VALUES ($1, $2, 150, now())`, [s, t8.id]);
    await owner.query(`INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "maxTeachingDaysPerWeek", "updatedAt") VALUES ($1, $2, $3, 100, 3, now())`, [s, t8.id, year]);
    const stands = async (subjectId: string, groupId: string, day: number, from: string, to: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, false, now()) RETURNING id`,
          [s, year, subjectId, groupId, t8.id, day, from, to],
        )
      ).id;
    await stands(slojd, g7c, 1, '08:00', '09:00');
    await stands(bild, g7c, 2, '08:00', '09:00');
    const tuesday = await stands(slojd, g7c, 2, '10:00', '11:00');
    const monday = await stands(bild, g7d, 1, '10:00', '11:00');
    const postOf = async (subjectId: string, groupId: string, perWeek: number) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, 60, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
          [s, year, subjectId, groupId, t8.id, perWeek],
        )
      ).id;
    const slojdPost = await postOf(slojd, g7c, 3);
    // A förläggning with a room on Thursday, written as no lesson: t8 teaches there too.
    const bildPost = await postOf(bild, g7d, 2);
    const room = (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, 'BR-bildsal', now()) RETURNING id`, [s])).id;
    await owner.query(`INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt") VALUES ($1, $2, 4, '13:00', 60, $3, now())`, [s, bildPost, room]);

    const kindAt = async (lessonId: string, day: number, at: number): Promise<string> => {
      const times = await possible.possibleTimes({ lessonId, days: [day], from: '08:00', to: '15:00', stepMinutes: 30 } as never, admin);
      const found = times.days.find((entry) => entry.dayOfWeek === day)!.runs.find((entry) => entry.fromMinutes <= at && at <= entry.toMinutes);
      return found ? `${found.kind}${found.code ? `:${found.code}` : ''}` : 'NOTHING';
    };
    assert.equal(await kindAt(tuesday, 1, 13 * 60), 'CLOSED:DISTRIBUTION', 'Monday has its slöjd');
    assert.equal(await kindAt(tuesday, 3, 8 * 60), 'CLOSED:TEACHER_DAYS', 'Wednesday would be a fourth day, the förläggning’s Thursday counted');
    assert.equal((await kindAt(tuesday, 4, 8 * 60)).startsWith('CLOSED'), false, 'Thursday is a day t8 teaches already');
    assert.equal(await kindAt(monday, 2, 13 * 60), 'CLOSED:TEACHER_DAY_MINUTES', 'Tuesday would hold 180 minutes');

    const swapTo = async (lessonId: string, to: { dayOfWeek: number; startTime: string; endTime: string }) => {
      const from = await slotOf(lessonId);
      return refusedFor(swaps.apply({ lessonId, moves: [{ lessonId, from: { dayOfWeek: from.day, startTime: from.start, endTime: from.end }, to }] } as never, admin));
    };
    for (const [lessonId, to, rule] of [
      [tuesday, { dayOfWeek: 1, startTime: '13:00', endTime: '14:00' }, 'DISTRIBUTION'],
      [tuesday, { dayOfWeek: 3, startTime: '08:00', endTime: '09:00' }, 'TEACHER_DAYS'],
      [monday, { dayOfWeek: 2, startTime: '13:00', endTime: '14:00' }, 'TEACHER_DAY_MINUTES'],
    ] as const) {
      const stood = await slotOf(lessonId);
      const refused = await swapTo(lessonId, to);
      assert.equal(refused.code, 'SWAP_BREAKS_BOARD_RULE', `${rule}: ${refused.text || 'was let through'}`);
      assert.match(refused.text, new RegExp(`"rule":"${rule}"`));
      assert.deepEqual(await slotOf(lessonId), stood, 'nothing was written');
    }

    // A hand edit's warning counts the förläggning too (L2d): with its Thursday, Wednesday is a fourth day. Monday, Tuesday and Wednesday alone are three, within the post's.
    const weekCodes = (warnings: ReadonlyArray<{ code?: string }> | undefined) => (warnings ?? []).map((warning) => warning.code ?? '').filter((code) => /^(TEACHER|DISTRIBUTION)_/.test(code));
    assert.deepEqual(weekCodes((await masters.update(tuesday, { dayOfWeek: 3, startTime: '08:00', endTime: '09:00' }, admin)).warnings), ['TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN']);
    assert.deepEqual(weekCodes((await masters.update(tuesday, { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' }, admin)).warnings), []);

    const brick = (await tray.trayOfYear(year, undefined, admin)).bricks.find((entry) => entry.postId === slojdPost)!;
    const proposal = await fill.propose({ academicYearId: year, scope: 'BRICKS', bricks: [{ postId: slojdPost, teacherId: t8.id, minutes: 60, nth: brick.nth }] } as never, admin);
    assert.equal(proposal.placed.length, 1, JSON.stringify(proposal.left));
    assert.equal(proposal.placed[0]!.dayOfWeek, 4, 'Monday and Tuesday have their slöjd, Wednesday and Friday would be a fourth day');
    const clockOf = (value: number): string => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
    const lessonsOfPost = async () => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2`, [g7c, slojd])).n;
    const item = (day: number, at: string) => ({ academicYearId: year, basis: proposal.basis, items: [{ key: proposal.placed[0]!.key, dayOfWeek: day, startTime: at, roomId: null }] }) as never;
    const stale = await refusedFor(fill.apply(item(3, '08:00'), admin));
    assert.equal(stale.code, 'BOARD_FILL_STALE', stale.text || 'was let through');
    assert.equal(await lessonsOfPost(), 2, 'nothing was written');
    await fill.apply(item(4, clockOf(proposal.placed[0]!.startMinutes)), admin);
    assert.equal(await lessonsOfPost(), 3);

    // Kontroll (L2d): Monday gets the second slöjd and t8's third lesson of it, and a lesson on Wednesday makes four days. Both rows name them, without a figure of the post, and
    // the read of the post is recorded though the dry run is rolled back.
    await masters.update(tuesday, { dayOfWeek: 1, startTime: '13:00', endTime: '14:00' }, admin);
    const wednesday = await stands(bild, g7d, 3, '08:00', '09:00');
    // Another administrator previews: the log keeps one read of a kind about a person by the same reader in a quarter of an hour, and the edits above have made this one's.
    const otherRow = await person('admin2', 'SCHOOL_ADMIN', 'SCHEMALAGGARE');
    const other = { ...admin, authId: otherRow.authId, userId: otherRow.id } as AuthenticatedUser;
    const reads = async () => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "PersonalDataAccess" WHERE "actorId" = $1 AND kind = 'EMPLOYMENT' AND $2::uuid = ANY("subjectIds")`, [otherRow.id, t8.id])).n;
    assert.equal(await reads(), 0);
    const preview = await publications.preview({ academicYearId: year } as never, other);
    const row = (code: string) => preview.gates.find((entry) => entry.code === code);
    const distribution = row('PUB_DISTRIBUTION');
    assert.equal(distribution?.severity, 'INFO', JSON.stringify(preview.gates.map((entry) => entry.code)));
    assert.deepEqual(distribution!.items.filter((entry) => entry.groupId === g7c).map((entry) => entry.label), ['BR Slöjd · BR 7C, mån: 2 lektioner (högst 1)']);
    const mine = (from: typeof preview) => from.gates.find((entry) => entry.code === 'PUB_TEACHER_DAY')?.items.filter((entry) => entry.teacherId === t8.id).map((entry) => [entry.label, entry.post ?? false]);
    // A reader without HR-läs: the line read from the post names nobody, and carries no id.
    const lines = row('PUB_TEACHER_DAY')!.items;
    assert.deepEqual(mine(preview), [['t8 Brade, mån: över arbetstidsregelns tak för undervisning per dag', false]]);
    assert.ok(lines.some((entry) => entry.post === true && entry.teacherId === undefined && entry.label.startsWith('En lärare: fler undervisningsdagar')), JSON.stringify(lines));
    assert.ok(!JSON.stringify(lines.filter((entry) => entry.post)).includes('t8'), JSON.stringify(lines));
    assert.equal(await reads(), 0, 'nothing was read of anyone: no line named a teacher for their post');
    // And one with HR-läs is told whose it is, which is a read of t8's post, recorded though the dry run is rolled back.
    assert.deepEqual(mine(await publications.preview({ academicYearId: year } as never, { ...other, hrRead: true } as AuthenticatedUser)), [
      ['t8 Brade, mån: över arbetstidsregelns tak för undervisning per dag', false],
      ['t8 Brade: fler undervisningsdagar i veckan än tjänsten tillåter', true],
    ]);
    assert.equal(await reads(), 1, 'the preview that named t8 was recorded');
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [wednesday]);
    await masters.update(tuesday, { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' }, admin);
  });

  await check('(br-11) two proposals at the same moment cannot pass a teacher’s days together, a swap beside a swap and a run’s brick beside a swap, and the refusal is a recorded read', async () => {
    const group = async (name: string) => (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 7, now()) RETURNING id`, [s, year, name])).id;
    const g7e = await group('BR 7E');
    const g7f = await group('BR 7F');
    await person('pupil7e', 'STUDENT', undefined, g7e);
    await person('pupil7f', 'STUDENT', undefined, g7f);
    const t9 = await person('t9', 'TEACHER');
    // t9 teaches on at most three days a week, and teaches on Monday and Tuesday: one new day is within it, two are not.
    await owner.query(`INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "maxTeachingDaysPerWeek", "updatedAt") VALUES ($1, $2, $3, 100, 3, now())`, [s, t9.id, year]);
    const stands = async (name: string, groupId: string, day: number, from: string, to: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, false, now()) RETURNING id`,
          [s, year, await subject(name), groupId, t9.id, day, from, to],
        )
      ).id;
    await stands('BR Hemkunskap', g7e, 1, '08:00', '09:00');
    const first = await stands('BR Musik', g7e, 1, '10:00', '11:00');
    await stands('BR Teknik', g7f, 2, '08:00', '09:00');
    const second = await stands('BR Franska', g7e, 2, '10:00', '11:00');
    const kemi = await subject('BR Kemi');
    const post = (
      await one<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 1, 60, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
        [s, year, kemi, g7f, t9.id],
      )
    ).id;
    const reset = async () => {
      await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 1, "startTime" = '10:00', "endTime" = '11:00', "isLocked" = false WHERE id = $1`, [first]);
      await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 2, "startTime" = '10:00', "endTime" = '11:00', "isLocked" = false WHERE id = $1`, [second]);
      await owner.query(`DELETE FROM "MasterLessons" WHERE "studentGroupId" = $1 AND "subjectId" = $2`, [g7f, kemi]);
    };
    const days = async () => (await one<{ n: number }>(`SELECT count(DISTINCT "dayOfWeek")::int AS n FROM "MasterLessons" WHERE "teacherId" = $1 AND NOT "isParked"`, [t9.id])).n;
    const move = (lessonId: string, fromDay: number, toDay: number) =>
      swaps.apply({ lessonId, moves: [{ lessonId, from: { dayOfWeek: fromDay, startTime: '10:00', endTime: '11:00' }, to: { dayOfWeek: toDay, startTime: '10:00', endTime: '11:00' } }] } as never, admin);
    /** The two asked at once: exactly one is written, the other is refused at the days, and the week holds three. */
    const atOnce = async (round: string, both: ReadonlyArray<() => Promise<unknown>>) => {
      const outcomes = await Promise.all(both.map((ask) => refusedFor(ask())));
      const refused = outcomes.filter((outcome) => outcome.text !== '');
      assert.equal(refused.length, 1, `${round}: ${refused.length === 0 ? 'both were written' : refused.map((outcome) => outcome.text).join(' and ')}`);
      assert.match(refused[0]!.text, /TEACHER_DAYS/, round);
      assert.equal(await days(), 3, round);
    };

    for (let round = 1; round <= 8; round += 1) {
      await reset();
      await atOnce(`two swaps, round ${round}`, [() => move(first, 1, 3), () => move(second, 2, 4)]);
    }
    for (let round = 1; round <= 8; round += 1) {
      await reset();
      const brick = (await tray.trayOfYear(year, undefined, admin)).bricks.find((entry) => entry.postId === post)!;
      const lay = () =>
        tray.lay(
          { academicYearId: year, postId: post, teacherId: t9.id, minutes: 60, partKey: brick.partKey, dayOfWeek: 4, startTime: '13:00', roomId: null } as never,
          admin,
          { frozen: new Set<string>(), versionId: randomUUID(), record: async () => undefined },
        );
      await atOnce(`a run’s brick and a swap, round ${round}`, [lay, () => move(first, 1, 3)]);
    }
    const reads = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "PersonalDataAccess" WHERE "schoolId" = $1 AND kind = 'EMPLOYMENT' AND $2::uuid = ANY("subjectIds")`, [s, t9.id])).n;
    assert.ok(reads >= 1, 'no read of t9’s post was recorded');
  });

  await check('(br-14) a teacher’s lunch and daily rest (L2d) are held by what the board proposes, warned on a person’s own change, and listed by Kontroll', async () => {
    const group = async (name: string) => (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 7, now()) RETURNING id`, [s, year, name])).id;
    const [g7h, g7i] = [await group('BR 7H'), await group('BR 7I')];
    const t15 = await person('t15', 'TEACHER');
    const [kemi, historia] = [await subject('BR Kemi'), await subject('BR Historia')];
    // Half an hour of lunch between 11:00 and 13:00, and eighteen hours between two school days: after 15:00 the next day starts 09:00 at the earliest.
    await owner.query(`INSERT INTO "TeacherWorkRules" ("schoolId", "userId", "lunchMinutes", "lunchStartTime", "lunchEndTime", "minDailyRestMinutes", "updatedAt") VALUES ($1, $2, 30, '11:00', '13:00', 1080, now())`, [s, t15.id]);
    const stands = async (subjectId: string, groupId: string, day: number, from: string, to: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, false, now()) RETURNING id`,
          [s, year, subjectId, groupId, t15.id, day, from, to],
        )
      ).id;
    await stands(kemi, g7h, 1, '11:00', '12:00');
    const monday = await stands(historia, g7i, 1, '14:00', '15:00');
    await stands(kemi, g7h, 2, '14:00', '15:00');
    const wednesday = await stands(historia, g7i, 3, '10:00', '11:00');

    const kindAt = async (lessonId: string, day: number, at: number): Promise<string> => {
      const times = await possible.possibleTimes({ lessonId, days: [day], from: '08:00', to: '15:00', stepMinutes: 30 } as never, admin);
      const found = times.days.find((entry) => entry.dayOfWeek === day)!.runs.find((entry) => entry.fromMinutes <= at && at <= entry.toMinutes);
      return found ? `${found.kind}${found.code ? `:${found.code}` : ''}` : 'NOTHING';
    };
    assert.equal(await kindAt(monday, 1, 12 * 60), 'CLOSED:TEACHER_LUNCH', 'the window would be taught through');
    assert.equal((await kindAt(monday, 1, 13 * 60)).startsWith('CLOSED'), false, 'after the window');
    assert.equal(await kindAt(wednesday, 3, 8 * 60), 'CLOSED:TEACHER_DAILY_REST', 'seventeen hours after Tuesday');

    for (const [lessonId, to, rule] of [
      [monday, { dayOfWeek: 1, startTime: '12:00', endTime: '13:00' }, 'TEACHER_LUNCH'],
      [wednesday, { dayOfWeek: 3, startTime: '08:00', endTime: '09:00' }, 'TEACHER_DAILY_REST'],
    ] as const) {
      const stood = await slotOf(lessonId);
      const refused = await refusedFor(swaps.apply({ lessonId, moves: [{ lessonId, from: { dayOfWeek: stood.day, startTime: stood.start, endTime: stood.end }, to }] } as never, admin));
      assert.equal(refused.code, 'SWAP_BREAKS_BOARD_RULE', `${rule}: ${refused.text || 'was let through'}`);
      assert.match(refused.text, new RegExp(`"rule":"${rule}"`));
      assert.deepEqual(await slotOf(lessonId), stood, 'nothing was written');
    }

    const lunch = paramsOf((await masters.update(monday, { dayOfWeek: 1, startTime: '12:00', endTime: '13:00' }, admin)).warnings, 'TEACHER_LUNCH_TAKEN') as { day: number; minutes: number } | undefined;
    assert.deepEqual([lunch?.day, lunch?.minutes], [1, 30]);
    const rest = paramsOf((await masters.update(wednesday, { dayOfWeek: 3, startTime: '08:00', endTime: '09:00' }, admin)).warnings, 'TEACHER_REST_TOO_SHORT') as { day: number; minutes: number } | undefined;
    assert.deepEqual([rest?.day, rest?.minutes], [2, 1080]);

    const preview = await publications.preview({ academicYearId: year } as never, admin);
    const mine = preview.gates.find((entry) => entry.code === 'PUB_TEACHER_DAY')?.items.filter((entry) => entry.teacherId === t15.id).map((entry) => [entry.label, entry.post ?? false]);
    assert.deepEqual(mine, [
      ['t15 Brade, mån: ingen lunch på 30 minuter inom arbetstidsregelns fönster', false],
      ['t15 Brade: för kort vila mellan tis och ons (1080 minuter krävs)', false],
    ]);
  });

  await check('(br-13) a rast that asks for a lesson before it is held by what the board proposes, warned on a person’s own change, and listed by Kontroll', async () => {
    // The last step: the tick stands on the rast for every class of the school from here on.
    await owner.query(`UPDATE "Rasts" SET "requiresLessonBefore" = true WHERE "schoolId" = $1`, [s]);
    const g7e = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'BR 7G', 'CLASS', 7, now()) RETURNING id`, [s, year])).id;
    await person('pupil7g', 'STUDENT', undefined, g7e);
    const [t9, t10] = [await person('t12', 'TEACHER'), await person('t13', 'TEACHER')];
    const [hemkunskap, musik, teknik, media] = [await subject('BR Biologi'), await subject('BR Fysik'), await subject('BR Geografi'), await subject('BR Media')];
    const stands = async (subjectId: string, teacherId: string, from: string, to: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 1, $6, $7, false, false, now()) RETURNING id`,
          [s, year, subjectId, g7e, teacherId, from, to],
        )
      ).id;
    // Monday: one lesson before the break and one after it. The other days are empty.
    const before = await stands(hemkunskap, t9.id, '08:00', '09:00');
    const after = await stands(musik, t10.id, '10:00', '11:00');

    const kindAt = async (lessonId: string, day: number, at: number): Promise<string> => {
      const times = await possible.possibleTimes({ lessonId, days: [day], from: '08:00', to: '15:00', stepMinutes: 30 } as never, admin);
      const found = times.days.find((entry) => entry.dayOfWeek === day)!.runs.find((entry) => entry.fromMinutes <= at && at <= entry.toMinutes);
      return found ? `${found.kind}${found.code ? `:${found.code}` : ''}` : 'NOTHING';
    };
    assert.equal(await kindAt(after, 2, 13 * 60), 'CLOSED:RAST_BEFORE', 'Tuesday has no lesson before the break');
    assert.equal((await kindAt(after, 2, 8 * 60)).startsWith('CLOSED'), false, 'before the break it is the lesson asked for');
    assert.equal(await kindAt(before, 3, 8 * 60), 'CLOSED:RAST_BEFORE', 'Monday would keep the lesson after the break and none before it');

    const stood = await slotOf(after);
    const refused = await refusedFor(swaps.apply({ lessonId: after, moves: [{ lessonId: after, from: { dayOfWeek: stood.day, startTime: stood.start, endTime: stood.end }, to: { dayOfWeek: 2, startTime: '13:00', endTime: '14:00' } }] } as never, admin));
    assert.equal(refused.code, 'SWAP_BREAKS_BOARD_RULE', refused.text || 'was let through');
    assert.match(refused.text, /"rule":"RAST_BEFORE"/);
    assert.deepEqual(await slotOf(after), stood, 'nothing was written');

    const warned = (warnings: ReadonlyArray<{ code?: string; params?: unknown }> | undefined) => paramsOf(warnings, 'NO_LESSON_BEFORE_RAST');
    const dryRun = await massEdit.edit({ items: [{ lessonId: after, patch: { dayOfWeek: 2, startTime: '13:00', endTime: '14:00' } }], dryRun: true } as never, admin);
    assert.deepEqual(warned(dryRun.lessons[0]!.warnings), { className: 'BR 7G', day: 2, rast: 'Förmiddagsrast' });
    const together = await massEdit.edit(
      {
        items: [
          { lessonId: before, patch: { dayOfWeek: 2, startTime: '08:00', endTime: '09:00' } },
          { lessonId: after, patch: { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' } },
        ],
        dryRun: true,
      } as never,
      admin,
    );
    assert.deepEqual(together.lessons.map((lesson) => warned(lesson.warnings)), [undefined, undefined], 'the finished week has a lesson before the break');

    const moved = await masters.update(after, { dayOfWeek: 2, startTime: '13:00', endTime: '14:00' }, admin);
    assert.deepEqual(warned(moved.warnings), { className: 'BR 7G', day: 2, rast: 'Förmiddagsrast' });
    const preview = await publications.preview({ academicYearId: year } as never, admin);
    const gate = preview.gates.find((entry) => entry.code === 'PUB_RAST_BEFORE');
    assert.ok(gate, JSON.stringify(preview.gates.map((entry) => entry.code)));
    const mine = gate!.items.filter((entry) => entry.groupId === g7e);
    assert.equal(mine.length, 1, JSON.stringify(gate!.items));
    assert.match(mine[0]!.label, /^BR 7G, .*: ingen lektion före Förmiddagsrast$/);
    const back = await masters.update(after, { dayOfWeek: 1, startTime: '10:00', endTime: '11:00' }, admin);
    assert.equal(warned(back.warnings), undefined);

    // A lift to the tray takes a lesson away and lands nowhere, and a change of weeks moves nothing: both are asked. Each is put back before the next.
    const MONDAY = { className: 'BR 7G', day: 1, rast: 'Förmiddagsrast' };
    const away = await masters.update(before, { isParked: true }, admin);
    assert.deepEqual(warned(away.warnings), MONDAY, 'a lone lift of the lesson before the break');
    const home = await masters.update(before, { isParked: false, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }, admin);
    assert.equal(warned(home.warnings), undefined, 'a lesson off the tray brings no day to lack it');
    const odd = await masters.update(before, { recurrence: 'ODD_WEEKS' }, admin);
    assert.deepEqual(warned(odd.warnings), MONDAY, 'the even weeks lack it');
    assert.equal(warned((await masters.update(before, { recurrence: 'ALL_WEEKS' }, admin)).warnings), undefined);
    const lift = { lessonId: before, patch: { isParked: true } };
    const lone = await massEdit.edit({ items: [lift], dryRun: true } as never, admin);
    assert.deepEqual(warned(lone.lessons[0]!.warnings), MONDAY, 'Flera på en gång, one lift alone');
    // Monday holds the lesson after the break alone, and the lesson before it stands on Tuesday. Lifting Monday's leaves the day empty, and it is not counted as arriving there.
    await masters.update(before, { dayOfWeek: 2 }, admin);
    const emptied = await massEdit.edit({ items: [{ lessonId: after, patch: { isParked: true } }, { lessonId: before, patch: { startTime: '08:10', endTime: '09:10' } }], dryRun: true } as never, admin);
    assert.deepEqual(emptied.lessons.map((lesson) => warned(lesson.warnings)), [undefined, undefined], 'an emptied day is told nothing of');
    await masters.update(before, { dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }, admin);

    // Two classes lose the rast on the same day: Flera på en gång says one warning for each. A day's warnings stand on its first lesson of the request, as the lunch's do, and each names its class.
    const g7k = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, 'BR 7K', 'CLASS', 7, now()) RETURNING id`, [s, year])).id;
    await person('pupil7k', 'STUDENT', undefined, g7k);
    const t16 = await person('t16', 'TEACHER');
    const insertOfK = async (from: string, to: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 1, $6, $7, false, false, now()) RETURNING id`,
          [s, year, hemkunskap, g7k, t16.id, from, to],
        )
      ).id;
    const beforeK = await insertOfK('08:00', '09:00');
    const afterK = await insertOfK('10:00', '11:00');
    const both = await massEdit.edit({ items: [lift, { lessonId: beforeK, patch: { isParked: true } }], dryRun: true } as never, admin);
    assert.deepEqual(
      both.lessons.flatMap((lesson) => (lesson.warnings ?? []).filter((warning) => warning.code === 'NO_LESSON_BEFORE_RAST').map((warning) => warning.params)),
      [MONDAY, { ...MONDAY, className: 'BR 7K' }],
    );
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = ANY($1::uuid[])`, [[beforeK, afterK]]);

    // Each post in a subject the class has no lesson of: a standing lesson would be counted as the post's own, and leave no brick.
    const postOf = async (subjectId: string, teacherId: string) =>
      (
        await one<{ id: string }>(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 1, 60, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
          [s, year, subjectId, g7e, teacherId],
        )
      ).id;
    const brickOf = async (postId: string) => (await tray.trayOfYear(year, undefined, admin)).bricks.find((entry) => entry.postId === postId)!;
    // A teacher who can Wednesday from 10:00 and no other time: the brick has times after the break only, on a day with nothing before it.
    const t11 = await person('t14', 'TEACHER');
    for (const day of [1, 2, 3, 4, 5]) {
      await owner.query(
        `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'TEACHER', $2, $3, '00:00', $4, 'UNAVAILABLE', now())`,
        [s, t11.id, day, day === 3 ? '10:00' : '23:00'],
      );
    }
    const late = await postOf(teknik, t11.id);
    const lateBrick = await brickOf(late);
    const none = await fill.propose({ academicYearId: year, scope: 'BRICKS', bricks: [{ postId: late, teacherId: t11.id, minutes: 60, nth: lateBrick.nth }] } as never, admin);
    assert.equal(none.placed.length, 0, JSON.stringify(none.placed));
    assert.ok(none.left[0]!.stoppedBy?.includes('RAST_BEFORE'), JSON.stringify(none.left[0]));
    // By hand the same time goes, and says so. Taken away again, so that the class stands as it did.
    const byHand = await tray.lay({ academicYearId: year, postId: late, teacherId: t11.id, minutes: 60, partKey: lateBrick.partKey, dayOfWeek: 3, startTime: '13:00', roomId: null } as never, admin);
    assert.deepEqual(warned(byHand.lesson.warnings), { className: 'BR 7G', day: 3, rast: 'Förmiddagsrast' });
    await owner.query(`DELETE FROM "MasterLessons" WHERE id = $1`, [byHand.lesson.id]);

    const free = await postOf(media, t9.id);
    const freeBrick = await brickOf(free);
    const proposal = await fill.propose({ academicYearId: year, scope: 'BRICKS', bricks: [{ postId: free, teacherId: t9.id, minutes: 60, nth: freeBrick.nth }] } as never, admin);
    assert.equal(proposal.placed.length, 1, JSON.stringify(proposal.left));
    assert.ok(proposal.placed[0]!.startMinutes + 60 <= 9 * 60 + 40, `an empty day takes it before the break: ${JSON.stringify(proposal.placed[0])}`);
    const clockOf = (value: number): string => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
    const item = (day: number, at: string) => ({ academicYearId: year, basis: proposal.basis, items: [{ key: proposal.placed[0]!.key, dayOfWeek: day, startTime: at, roomId: null }] }) as never;
    const count = async () => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "MasterLessons" WHERE "studentGroupId" = $1`, [g7e])).n;
    const stale = await refusedFor(fill.apply(item(4, '13:00'), admin));
    assert.equal(stale.code, 'BOARD_FILL_STALE', stale.text || 'was let through');
    assert.equal(await count(), 2, 'nothing was written');
    await fill.apply(item(proposal.placed[0]!.dayOfWeek, clockOf(proposal.placed[0]!.startMinutes)), admin);
    assert.equal(await count(), 3);
  });

  await check('(br-15) every förläggning counts where its row says, with a room or without and a block’s, as the engine is sent them, and the lesson written from it is not counted beside it', async () => {
    await owner.query(`UPDATE "Rasts" SET "requiresLessonBefore" = false WHERE "schoolId" = $1`, [s]);
    await everyRow(owner, app, { schoolId: s, admin, person, subject, masters, possible, slotOf, codesOf, paramsOf, refusedFor });
  });
}

/** (br-15), in a läsår of its own. */
async function everyRow(
  owner: Client,
  app: import('@nestjs/common').INestApplicationContext,
  given: {
    schoolId: string;
    admin: AuthenticatedUser;
    person: (label: string, role: string, adminProfile?: string, groupId?: string) => Promise<{ id: string }>;
    subject: (name: string) => Promise<string>;
    masters: import('../../src/calendar/master-lessons.service').MasterLessonsService;
    possible: import('../../src/calendar/possible-times.service').PossibleTimesService;
    slotOf: (id: string) => Promise<{ day: number; start: string; end: string }>;
    codesOf: (warnings: ReadonlyArray<{ code?: string }> | undefined) => string[];
    paramsOf: (warnings: ReadonlyArray<{ code?: string; params?: unknown }> | undefined, code: string) => unknown;
    refusedFor: (promise: Promise<unknown>) => Promise<{ code: string; text: string }>;
  },
): Promise<void> {
  const { PrismaService } = await import('../../src/database/prisma.service');
  const { readLunchYear } = await import('../../src/common/lunch-year-reads');
  const { placedLessonRowsOf, blockPlacedLessonRowsOf } = await import('../../src/optimization/placed-lessons');
  const { BoardTrayService } = await import('../../src/board-tray/board-tray.service');
  const prisma = app.get(PrismaService, { strict: false });
  const { schoolId: s, admin, person, subject, masters, possible, slotOf, codesOf, paramsOf, refusedFor } = given;
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const id = async (sql: string, params: unknown[]): Promise<string> => (await one<{ id: string }>(`${sql} RETURNING id`, params)).id;

  const year = await id(`INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'Probe 2093/94', '2093-08-17', '2094-06-04', false, 'NIOARIG', now())`, [s]);
  const group = (name: string, kind: string) => id(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, $4, 7, now())`, [s, year, name, kind]);
  const [a, b, spa, ty] = [await group('L2E 7A', 'CLASS'), await group('L2E 7B', 'CLASS'), await group('L2E Spanska', 'TEACHING_GROUP'), await group('L2E Tyska', 'TEACHING_GROUP')];
  await person('l2e-pupil-a', 'STUDENT', undefined, a);
  await person('l2e-pupil-b', 'STUDENT', undefined, b);
  const [e1, e2, e3, e4, e5] = [(await person('e1', 'TEACHER')).id, (await person('e2', 'TEACHER')).id, (await person('e3', 'TEACHER')).id, (await person('e4', 'TEACHER')).id, (await person('e5', 'TEACHER')).id];
  const [ma, sv, spanska, tyska, biologi, kemi] = [await subject('L2E Matematik'), await subject('L2E Svenska'), await subject('L2E Spanska'), await subject('L2E Tyska'), await subject('L2E Biologi'), await subject('L2E Kemi')];
  const room = await id(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, 'L2E-sal', now())`, [s]);
  const block = await id(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'L2E Språk', now())`, [s, year]);
  const post = (groupId: string, subjectId: string, teacherId: string, lessons: number, over: { co?: string; term?: [string, string]; block?: string } = {}) =>
    id(
      `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "startDate", "endDate", "blockId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, 60, 'ALL_WEEKS'::"LessonRecurrence", $8, $9, $10, now())`,
      [s, year, subjectId, groupId, teacherId, over.co ?? null, lessons, over.term?.[0] ?? null, over.term?.[1] ?? null, over.block ?? null],
    );
  const maths = await post(a, ma, e1, 4);
  const swedish = await post(a, sv, e2, 1, { co: e3, term: ['2093-08-17', '2093-12-18'] });
  const shared = await post(b, ma, e1, 4);
  await owner.query(`INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", lessons, minutes, "updatedAt") VALUES ($1, $2, $3, 1, 60, now())`, [s, shared, e4]);
  const spanish = await post(spa, spanska, e2, 1, { block });
  await post(ty, tyska, e3, 1, { block });
  await post(b, biologi, e4, 1);
  const row = (requirementId: string, day: number, at: string, over: { room?: string | null; teacher?: string; recurrence?: string } = {}) =>
    id(
      `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "teacherId", recurrence, "updatedAt") VALUES ($1, $2, $3, $4, 60, $5, $6, $7::"LessonRecurrence", now())`,
      [s, requirementId, day, at, over.room ?? null, over.teacher ?? null, over.recurrence ?? 'ALL_WEEKS'],
    );
  const r1 = await row(maths, 1, '08:00', { room });
  const r2 = await row(maths, 2, '10:00');
  // An odd and an even row are a pair, which the table takes only together.
  await owner.query(
    `INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", recurrence, "updatedAt")
     VALUES ($1, $2, 4, '13:00', 60, $3, 'ODD_WEEKS', now()), ($1, $2, 4, '14:00', 60, $3, 'EVEN_WEEKS', now())`,
    [s, maths, room],
  );
  const r4 = await row(swedish, 2, '13:00');
  await row(shared, 1, '10:00', { room, teacher: e1 });
  const r6 = await row(shared, 2, '08:00', { teacher: e4 });
  await row(shared, 5, '11:00', { teacher: e1 });
  const blockRow = await id(`INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", minutes, "updatedAt") VALUES ($1, $2, $3, 3, '10:00', 60, now())`, [s, block, year]);
  await owner.query(`INSERT INTO "TeachingBlockPlacementRooms" ("schoolId", "placementId", "requirementId", "roomId", "updatedAt") VALUES ($1, $2, $3, $4, now())`, [s, blockRow, spanish, room]);

  const lesson = async (groupId: string, subjectId: string, teacherId: string, day: number, from: string, to: string, over: { written?: boolean; parked?: boolean; co?: string; term?: [string, string]; extra?: string } = {}) => {
    const lessonId = await id(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate", "isLocked", "isGenerated", "fromPlacement", "isParked", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, $12, $13, now())`,
      [s, year, subjectId, groupId, teacherId, over.co ?? null, day, from, to, over.term?.[0] ?? null, over.term?.[1] ?? null, over.written ?? false, over.parked ?? false],
    );
    if (over.extra) await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [s, lessonId, over.extra]);
    return lessonId;
  };
  const asItsRow = await lesson(a, ma, e1, 1, '08:00', '09:00', { written: true });
  // Its förläggning was moved after it was written: it stands on Friday, the row on Tuesday.
  const behind = await lesson(a, ma, e1, 5, '14:00', '15:00', { written: true });
  const onTray = await lesson(a, sv, e2, 2, '13:00', '14:00', { written: true, parked: true, co: e3, term: ['2093-08-17', '2093-12-18'] });
  const shares = await lesson(b, ma, e4, 2, '08:00', '09:00', { written: true });
  const ofBlock = await lesson(spa, spanska, e2, 3, '10:00', '11:00', { written: true });
  await lesson(a, ma, e1, 4, '08:00', '09:00', { written: true, extra: b });
  await lesson(b, biologi, e4, 3, '13:00', '14:00', { written: true });
  // Written from a förläggning and since taken over by a person: a lock of its own, counted by no row (the odd weeks' förläggning is left without a lesson).
  await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = false WHERE id = $1`, [await lesson(a, ma, e1, 1, '13:00', '14:00', { written: true })]);

  const read = await prisma.withRls(admin, async (tx) => ({
    year: await readLunchYear(tx, { academicYearId: year, schoolId: s }),
    single: await tx.teachingRequirementPlacement.findMany({ where: { requirement: { academicYearId: year } } }),
    blocks: await tx.teachingBlockPlacement.findMany({ where: { academicYearId: year }, include: { block: { select: { sameTimesAsBlockId: true } }, rooms: true } }),
    posts: await tx.teachingRequirement.findMany({ where: { academicYearId: year }, include: { shares: true } }),
  }));
  // The engine's own builders over the same rows: what the run sends as locks and pins (placed-lessons.ts).
  const sent = [
    ...placedLessonRowsOf(read.single as never, new Map(read.posts.map((entry) => [entry.id, entry])) as never),
    ...blockPlacedLessonRowsOf(read.blocks as never, read.posts as never),
  ];
  const minute = (value: Date): number => value.getUTCHours() * 60 + value.getUTCMinutes();
  const clock = (value: number): string => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
  const text = (value: Date | null): string => (value === null ? '' : value.toISOString().slice(0, 10));
  const said = (parts: ReadonlyArray<string | number | null | undefined>): string => parts.map((part) => part ?? '').join('|');
  assert.deepEqual(
    read.year.placements.map((entry) => said([entry.dayOfWeek, entry.startMinutes, entry.endMinutes, entry.window?.recurrence ?? 'ALL_WEEKS', entry.window?.startDate, entry.window?.endDate, entry.groupIds.join(), entry.subjectId, entry.teacherId, entry.coTeacherId, entry.roomId])).sort(),
    sent.map((entry) => said([entry.dayOfWeek, minute(entry.startTime), minute(entry.endTime), entry.recurrence, text(entry.startDate), text(entry.endDate), entry.studentGroupId, entry.subjectId, entry.teacherId, entry.coTeacherId, entry.roomId])).sort(),
    'the lessons the rules read are the lessons the engine is sent',
  );
  assert.equal(read.year.placements.length, 10);
  assert.deepEqual(
    Object.fromEntries(read.year.countedByRow),
    { [asItsRow]: `row:${r1}`, [behind]: `row:${r2}`, [onTray]: `row:${r4}`, [shares]: `row:${r6}`, [ofBlock]: `row:${blockRow}:${spanish}` },
    'and each written lesson is counted by its row: not the one with an extra class, nor the one whose post has no row',
  );
  // A shared post's teacher, a block's row and a term post's dates read alike on both sides: only the moved lesson and the one on the tray are apart from their rows.
  assert.deepEqual([...read.year.apart].sort(), [behind, onTray].sort());

  // The cards the board draws (L2e): every förläggning but those a lesson on the board stands for just as it says. The moved one stands where the row now says; the one of the lesson on the tray is as one never written.
  const tray = app.get(BoardTrayService, { strict: false });
  const cards = async (who: AuthenticatedUser, groupId?: string) => (await tray.trayOfYear(year, groupId, who)).placed?.map((card) => [card.dayOfWeek, clock(card.startMinutes), card.studentGroupId, card.moved]);
  assert.deepEqual(await cards(admin), [
    [1, '10:00', b, false],
    [2, '10:00', a, true],
    [2, '13:00', a, false],
    [3, '10:00', ty, false],
    [4, '13:00', a, false],
    [4, '14:00', a, false],
    [5, '11:00', b, false],
  ]);
  // A class asked for does not narrow them: the board draws them in every view.
  assert.deepEqual(await cards(admin, b), await cards(admin));
  // The rows are a school administrator's: anyone else's read finds none, and so no card.
  const teacher = (await person('l2e-reader', 'TEACHER')) as { id: string; authId: string };
  assert.equal(await cards({ authId: teacher.authId, userId: teacher.id, schoolId: s, role: 'TEACHER', channel: 'WEB', hrRead: false } as never), undefined);

  // Tuesday of 7A holds two förläggningar with no room: the day maximum (2) is full, for the board and for a hand edit.
  const hand = await lesson(a, kemi, e5, 3, '14:00', '15:00');
  const kindAt = async (lessonId: string, day: number, at: number): Promise<string> => {
    const times = await possible.possibleTimes({ lessonId, days: [day], from: '08:00', to: '15:00', stepMinutes: 30 } as never, admin);
    const found = times.days.find((entry) => entry.dayOfWeek === day)!.runs.find((entry) => entry.fromMinutes <= at && at <= entry.toMinutes);
    return found ? `${found.kind}${found.code ? `:${found.code}` : ''}` : 'NOTHING';
  };
  assert.equal(await kindAt(hand, 2, 14 * 60), 'CLOSED:DAY_CAP');
  const full = await masters.update(hand, { dayOfWeek: 2, startTime: '14:00', endTime: '15:00' }, admin);
  assert.deepEqual(codesOf(full.warnings), ['DAY_CAP_PASSED']);
  assert.deepEqual(paramsOf(full.warnings, 'DAY_CAP_PASSED'), { className: 'L2E 7A', day: 2, count: 3, cap: 2 });
  await masters.update(hand, { dayOfWeek: 3, startTime: '14:00', endTime: '15:00' }, admin);
  // Friday holds the lesson left behind by its förläggning: the board holds it there and the next Generera lays its förläggning on Tuesday. Both days count it, so a second lesson by hand
  // fills Friday's maximum beside the first.
  await lesson(a, kemi, e5, 5, '08:00', '09:00');
  assert.equal(await kindAt(hand, 5, 13 * 60), 'CLOSED:DAY_CAP');
  const past = await masters.update(hand, { dayOfWeek: 5, startTime: '13:00', endTime: '14:00' }, admin);
  assert.deepEqual(codesOf(past.warnings), ['DAY_CAP_PASSED']);
  assert.deepEqual(paramsOf(past.warnings, 'DAY_CAP_PASSED'), { className: 'L2E 7A', day: 5, count: 3, cap: 2 });
  await masters.update(hand, { dayOfWeek: 3, startTime: '14:00', endTime: '15:00' }, admin);

  // 7B's Friday holds a förläggning with no room 11:00-12:00: a lesson 12:00-13:00 takes the only break, and the edit is refused as Generera would be.
  await owner.query(`UPDATE "LunchSettings" SET "lunchEnabled" = true WHERE "schoolId" = $1`, [s]);
  try {
    const other = await lesson(b, kemi, e5, 4, '14:00', '15:00');
    const refused = await refusedFor(masters.update(other, { dayOfWeek: 5, startTime: '12:00', endTime: '13:00' }, admin));
    assert.equal(refused.code, 'MASTER_LESSON_REFUSED', refused.text || 'was let through');
    assert.match(refused.text, /"reason":"LUNCH"/);
    assert.equal((await slotOf(other)).day, 4, 'nothing was written');
    assert.equal(await kindAt(other, 5, 12 * 60), 'CLOSED:LUNCH', await kindAt(other, 5, 12 * 60));
  } finally {
    await owner.query(`UPDATE "LunchSettings" SET "lunchEnabled" = false WHERE "schoolId" = $1`, [s]);
  }

  // A parked written lesson put back on a day the board already holds two lessons of. Its förläggning fills the day in the week Generera lays, before and after: only the week on the board has one more.
  const c = await group('L2E 7C', 'CLASS');
  await person('l2e-pupil-c', 'STUDENT', undefined, c);
  const e6 = (await person('e6', 'TEACHER')).id;
  const [fysik, teknik] = [await subject('L2E Fysik'), await subject('L2E Teknik')];
  await row(await post(c, fysik, e6, 1), 1, '08:00');
  const back = await lesson(c, fysik, e6, 1, '08:00', '09:00', { written: true });
  await lesson(c, teknik, e6, 1, '10:00', '11:00');
  await lesson(c, teknik, e6, 1, '13:00', '14:00');
  assert.deepEqual(codesOf((await masters.update(back, { isParked: true }, admin)).warnings), []);
  const putBack = await masters.update(back, { isParked: false, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }, admin);
  assert.deepEqual(codesOf(putBack.warnings), ['DAY_CAP_PASSED']);
  assert.deepEqual(paramsOf(putBack.warnings, 'DAY_CAP_PASSED'), { className: 'L2E 7C', day: 1, count: 3, cap: 2 });

  // A restored version puts a written lesson on the rast while its förläggning stands before it: only the week on the board has a lesson there. The lesson is moved with SQL, as no hand may.
  const { ScheduleVersionsService } = await import('../../src/calendar/schedule-versions.service');
  const versions = app.get(ScheduleVersionsService, { strict: false });
  const d = await group('L2E 7D', 'CLASS');
  await person('l2e-pupil-d', 'STUDENT', undefined, d);
  await row(await post(d, fysik, e6, 1), 2, '08:00');
  const over = await lesson(d, fysik, e6, 2, '09:00', '10:00', { written: true });
  const onRast = (await versions.create(year, 'L2E på rasten', admin)).id;
  await owner.query(`UPDATE "MasterLessons" SET "startTime" = '08:00', "endTime" = '09:00' WHERE id = $1`, [over]);
  const restored = await versions.restore(onRast, admin);
  assert.equal((await slotOf(over)).start, '09:00');
  assert.deepEqual(codesOf(restored.warnings).filter((code) => code === 'LESSON_ON_RAST'), ['LESSON_ON_RAST']);
}

/** A seeded generator, so that a difference is the code's and never the data's. */
function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const RECURRENCES = ['ALL_WEEKS', 'ALL_WEEKS', 'ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const;
const TERMS: ReadonlyArray<readonly [string | null, string | null]> = [
  [null, null],
  [null, null],
  [null, null],
  ['2097-08-19', '2097-10-11'],
  ['2097-10-14', '2097-12-20'],
  ['2098-01-13', '2098-06-06'],
  ['2097-09-02', '2097-09-06'],
];
const clock = (value: number): string => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
const time = (value: number): Date => new Date(`1970-01-01T${clock(value)}:00.000Z`);
const date = (value: string | null): Date | null => (value === null ? null : new Date(`${value}T00:00:00.000Z`));

/** The rows of a random week in a year of its own, then random proposals against it: the board's count beside the database's. */
async function agreement(
  owner: Client,
  app: import('@nestjs/common').INestApplicationContext,
  given: { schoolId: string; admin: AuthenticatedUser; subjectId: string; teacher: string },
): Promise<{ trials: number; lessons: number; placements: number; brought: number }> {
  const { PrismaService } = await import('../../src/database/prisma.service');
  const { readSwapData } = await import('../../src/swaps/swap-snapshot');
  const { SwapContext } = await import('../../src/swaps/swap-context');
  const { dayCapBrought, readCapDays } = await import('../../src/calendar/day-rules-judge');
  const { ConflictReads } = await import('../../src/calendar/conflict-reads');
  const prisma = app.get(PrismaService, { strict: false });
  const { schoolId: s, admin, subjectId, teacher } = given;
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const year = (
    await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'Probe 2097/98', '2097-08-19', '2098-06-06', false, 'NIOARIG', now()) RETURNING id`,
      [s],
    )
  ).id;
  const group = async (name: string, kind: string, grade: number) =>
    (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, $4, $5, now()) RETURNING id`, [s, year, name, kind, grade])).id;
  const groups = [await group('BR 8A', 'CLASS', 8), await group('BR 8B', 'CLASS', 8), await group('BR Språk', 'TEACHING_GROUP', 8)];
  const room = (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, 'BR-sal', now()) RETURNING id`, [s])).id;

  const next = random(4);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const lessonIds: Array<{ id: string; free: boolean }> = [];
  // No lesson has a teacher or a room, and a group holds one lesson at a time: the database's own lock against double bookings is not what is asked here.
  const busy = new Set<string>();
  const insert = async (groupId: string, day: number, start: number, over: { term?: readonly [string | null, string | null]; recurrence?: string; parked?: boolean; fromPlacement?: boolean; extra?: string } = {}) => {
    const cells = [groupId, ...(over.extra ? [over.extra] : [])].map((id) => `${id}|${day}|${start}`);
    if (!over.parked && cells.some((cell) => busy.has(cell))) return;
    if (!over.parked) cells.forEach((cell) => busy.add(cell));
    const [from, to] = over.term ?? [null, null];
    const id = (
      await one<{ id: string }>(
        `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "dayOfWeek", "startTime", "endTime", "startDate", "endDate", recurrence, "isParked", "fromPlacement", "isLocked", "isGenerated", "updatedAt")
         VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8, $9, $10::"LessonRecurrence", $11, $12, false, $12, now()) RETURNING id`,
        [s, year, subjectId, groupId, day, clock(start), clock(start + 60), from, to, over.recurrence ?? 'ALL_WEEKS', over.parked ?? false, over.fromPlacement ?? false],
      )
    ).id;
    if (over.extra) await owner.query(`INSERT INTO "MasterLessonGroups" ("schoolId", "masterLessonId", "studentGroupId") VALUES ($1, $2, $3)`, [s, id, over.extra]);
    lessonIds.push({ id, free: !over.parked && !over.fromPlacement });
  };
  for (let index = 0; index < 24; index += 1) {
    const groupId = pick(groups);
    const extra = next() < 0.2 ? pick(groups.filter((other) => other !== groupId)) : undefined;
    await insert(groupId, 1 + Math.floor(next() * 3), 480 + 60 * Math.floor(next() * 6), { term: pick(TERMS), recurrence: pick(RECURRENCES), parked: next() < 0.1, ...(extra ? { extra } : {}) });
  }
  // Förläggningar with a room, one post of the whole year and one of a term, and a lesson written from one of them: the two are one lesson of the day.
  const post = async (groupId: string, term: readonly [string | null, string | null]) =>
    (
      await one<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "startDate", "endDate", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 6, 60, 'ALL_WEEKS'::"LessonRecurrence", $6, $7, now()) RETURNING id`,
        [s, year, subjectId, groupId, teacher, term[0], term[1]],
      )
    ).id;
  const placed = async (requirementId: string, day: number, start: number, inRoom: string | null = room) =>
    owner.query(`INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt") VALUES ($1, $2, $3, $4, 60, $5, now())`, [s, requirementId, day, clock(start), inRoom]);
  const whole = await post(groups[0]!, [null, null]);
  const autumn = await post(groups[1]!, ['2097-08-19', '2097-12-20']);
  for (const [requirementId, day, start] of [[whole, 1, 840], [whole, 2, 840], [whole, 3, 840], [autumn, 1, 900], [autumn, 2, 900]] as const) await placed(requirementId, day, start);
  // And without a room (L2e): the engine holds those where they say too.
  for (const [requirementId, day, start] of [[whole, 3, 960], [autumn, 3, 900]] as const) await placed(requirementId, day, start, null);
  await insert(groups[0]!, 1, 840, { fromPlacement: true });
  // Written from the förläggning of Tuesday before it was moved: it stands on Wednesday, and its row counts on Tuesday.
  await insert(groups[0]!, 3, 780, { fromPlacement: true });

  const cap = 2;
  const world = { academicYearId: year, schoolId: s };
  const weekdays = [1, 2, 3, 4, 5];
  const data = await prisma.withRls(admin, (tx) => readSwapData(tx, admin, year));
  assert.equal(data.maxLessonsPerDay, cap);
  assert.equal(data.placementLocks.length, 7, 'the förläggningar are read, with a room and without');
  assert.equal(data.countedByRow?.size, 2, 'and the two written lessons are counted by their rows');
  const TRIALS = 150;
  let brought = 0;
  const differences: string[] = [];
  for (let trial = 0; trial < TRIALS; trial += 1) {
    const movable = lessonIds.filter((lesson) => lesson.free).map((lesson) => lesson.id);
    const moves = [...new Set(Array.from({ length: Math.floor(next() * 3) }, () => pick(movable)))].map((id) => ({ id, to: slot(next) }));
    const bricks = Array.from({ length: 1 + Math.floor(next() * 3) }, (_, index) => {
      const groupId = pick(groups);
      const extra = next() < 0.2 ? [pick(groups.filter((other) => other !== groupId))] : [];
      const [startDate, endDate] = pick(TERMS);
      return { id: `brick-${index}`, groupId, extra, to: slot(next), startDate, endDate, recurrence: pick(RECURRENCES) };
    });
    const unplaced = bricks.map((brick) => ({
      id: brick.id,
      subjectId,
      subjectName: '',
      studentGroupId: brick.groupId,
      groupName: '',
      teacherId: null,
      coTeacherId: null,
      roomId: null,
      dayOfWeek: 1,
      startMinutes: 0,
      endMinutes: 60,
      recurrence: brick.recurrence,
      startDate: brick.startDate,
      endDate: brick.endDate,
      isLocked: false,
      isGenerated: false,
      extraGroupIds: brick.extra,
      studentIds: [],
    }));
    const context = new SwapContext(data, { unplaced });
    const landings = [
      ...moves.map((move) => ({ lesson: context.lessonById.get(move.id)!, to: move.to })),
      ...bricks.map((brick, index) => ({ lesson: unplaced[index]!, to: brick.to })),
    ];
    const board = context
      .dayCapPassedBy(landings, new Set([...moves.map((move) => move.id), ...bricks.map((brick) => brick.id)]))
      .map((entry) => `${context.groupName(entry.groupId)}|${entry.dayOfWeek}|${entry.count}`)
      .sort();

    // The same proposal written, read and rolled back.
    const rolledBack = new Error('rolled back');
    let database: string[] = [];
    await prisma
      .withRls(admin, async (tx) => {
        const before = await readCapDays(tx, world, weekdays, new ConflictReads());
        for (const move of moves) await tx.masterLesson.update({ where: { id: move.id }, data: { dayOfWeek: move.to.dayOfWeek, startTime: time(move.to.startMinutes), endTime: time(move.to.endMinutes) } });
        for (const brick of bricks) {
          const written = await tx.masterLesson.create({
            data: {
              schoolId: s,
              academicYearId: year,
              subjectId,
              studentGroupId: brick.groupId,
              dayOfWeek: brick.to.dayOfWeek,
              startTime: time(brick.to.startMinutes),
              endTime: time(brick.to.endMinutes),
              startDate: date(brick.startDate),
              endDate: date(brick.endDate),
              recurrence: brick.recurrence,
            },
          });
          for (const studentGroupId of brick.extra) await tx.masterLessonGroup.create({ data: { schoolId: s, masterLessonId: written.id, studentGroupId } });
        }
        const after = await readCapDays(tx, world, weekdays, new ConflictReads());
        const warnings = await dayCapBrought(tx, world, new ConflictReads(), before, after, cap);
        database = warnings.map((warning) => `${String(warning.params['className'])}|${String(warning.params['day'])}|${String(warning.params['count'])}`).sort();
        throw rolledBack;
      })
      .catch((error: unknown) => {
        if (error !== rolledBack) throw error;
      });
    brought += database.length;
    if (board.join() !== database.join()) differences.push(`trial ${trial}: board ${board.join(' ') || '-'} database ${database.join(' ') || '-'} moves ${JSON.stringify(moves)} bricks ${JSON.stringify(bricks)}`);
  }
  assert.deepEqual(differences.slice(0, 3), [], `${differences.length} of ${TRIALS} proposals differ`);
  return { trials: TRIALS, lessons: lessonIds.length, placements: data.placementLocks.length, brought };
}

/** A place on one of the three days the random weeks use, on the hour. */
function slot(next: () => number): { dayOfWeek: number; startMinutes: number; endMinutes: number } {
  const startMinutes = 480 + 60 * Math.floor(next() * 6);
  return { dayOfWeek: 1 + Math.floor(next() * 3), startMinutes, endMinutes: startMinutes + 60 };
}

void main().catch((error: unknown) => {
  console.error(summarise(error));
  process.exitCode = 1;
});
