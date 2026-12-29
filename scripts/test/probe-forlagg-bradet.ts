/**
 * FÖRLÄGGNINGARNA PÅ BRÄDET (L2e) mot Postgres och mot den RIKTIGA motorn: det brädet kallar ledigt tar Generera, och det brädet stänger som Förlagd lektion vägrar Generera.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5673/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5673/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8913 AI_ENGINE_API_KEY=<motorns API_KEY> AI_ENGINE_TIMEOUT_MS=90000 \
 *   JWT_SECRET=x JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   npx ts-node --transpile-only scripts/test/probe-forlagg-bradet.ts
 *
 * Inte i CI: databasjobbet har ingen motor. Motorn (optimization-engine i det här trädet) startas med uvicorn.
 *
 * Skolan har en förläggning av vart slag: med sal (ett lås för motorn), utan sal (en nål) och ett parallellt block (en nål per medlem). Tre lektioner lagda för hand flyttas, en i taget: till varje
 * start som Möjliga tider kallar ledig (i halvtimmessteg), och till varje start den stänger med koden PLACEMENT. Varje gång byggs gatewayens egen förfrågan (prepareSchedule) och motorn svarar:
 * en ledig tid ska gå att lösa, en tid brädet stänger för en förläggning ska den vägra. Sedan det övriga: en handflytt dit går och säger LESSON_ON_PLACEMENT, Kontroll nämner den, och en skola utan
 * förläggningar stänger ingen tid med PLACEMENT och har ingen sådan rad.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import 'reflect-metadata';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PossibleTimes } from '../../src/calendar/possible-times.service';

const SLUG = 'probe-forlagg-bradet';
const YEAR_START = '2095-08-20';
const YEAR_END = '2096-06-10';
let failures = 0;

const summarise = (error: unknown): string => (error instanceof Error ? (error.stack ?? error.message) : String(error));
async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL ${name}\n${summarise(error)}`);
  }
}

async function main(): Promise<void> {
  if (!process.env['AI_ENGINE_URL'] || !process.env['AI_ENGINE_API_KEY']) {
    console.error('AI_ENGINE_URL och AI_ENGINE_API_KEY pekar ut den riktiga motorn som provet frågar.');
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
    await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]).catch((error: unknown) => console.error(`provets skola togs inte bort: ${summarise(error)}`));
    await owner.end();
  }
  if (failures > 0) {
    console.error(`==> Förläggningar på brädet mot riktig motor FAILED: ${failures} steg`);
    process.exitCode = 1;
  } else console.log('==> Förläggningar på brädet mot riktig motor passed');
}

async function run(owner: Client, app: import('@nestjs/common').INestApplicationContext): Promise<void> {
  const { Role } = await import('../../src/auth/enums/role.enum');
  const { PrismaService } = await import('../../src/database/prisma.service');
  const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
  const { MasterLessonsService } = await import('../../src/calendar/master-lessons.service');
  const { PossibleTimesService } = await import('../../src/calendar/possible-times.service');
  const { PublicationsService } = await import('../../src/publication/publications.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const prisma = resolve(PrismaService);
  const proxy = resolve(OptimizationProxyService);
  const masters = resolve(MasterLessonsService);
  const possible = resolve(PossibleTimesService);
  const publications = resolve(PublicationsService);

  const id = async (sql: string, params: unknown[] = []): Promise<string> => (await owner.query<{ id: string }>(sql, params)).rows[0]!.id;
  const s = await id(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('Probe förläggningar på brädet', $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG]);
  const year = await id(`INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES ($1, 'PB 2095/96', $2, $3, true, now()) RETURNING id`, [s, YEAR_START, YEAR_END]);
  let counter = 0;
  const person = async (label: string, role: string, extra: { groupId?: string; adminProfile?: string } = {}) => {
    counter += 1;
    const authId = randomUUID();
    const userId = await id(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Bradet', $4, $5, $6, true, $7, now()) RETURNING id`,
      [s, `${SLUG}-${label}-${counter}@example.invalid`, label, role, extra.adminProfile ?? null, authId, extra.groupId ?? null],
    );
    return { id: userId, authId };
  };
  const adminRow = await person('admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const admin = { authId: adminRow.authId, userId: adminRow.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', channel: 'WEB', hrRead: false } as AuthenticatedUser;
  const group = (name: string, kind: string, grade: number) => id(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, $4::"StudentGroupKind", $5, now()) RETURNING id`, [s, year, name, kind, grade]);
  const g7a = await group('PB 7A', 'CLASS', 7);
  const g7b = await group('PB 7B', 'CLASS', 7);
  const spa = await group('PB Spanska', 'TEACHING_GROUP', 7);
  const ty = await group('PB Tyska', 'TEACHING_GROUP', 7);
  const p1 = await person('p1', 'STUDENT', { groupId: g7a });
  const p2 = await person('p2', 'STUDENT', { groupId: g7a });
  const p3 = await person('p3', 'STUDENT', { groupId: g7b });
  for (const [pupil, teaching] of [[p1.id, spa], [p2.id, ty], [p3.id, spa]] as const) {
    await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentId", "studentGroupId") VALUES ($1, $2, $3)`, [s, pupil, teaching]);
  }
  const teachers = await Promise.all(['t1', 't2', 't3', 't4', 't5'].map(async (label) => (await person(label, 'TEACHER')).id));
  const [t1, t2, t3, t4, t5] = teachers as [string, string, string, string, string];
  const subject = (name: string) => id(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [s, name]);
  const [ma, sv, bild, sprak] = [await subject('PB Matematik'), await subject('PB Svenska'), await subject('PB Bild'), await subject('PB Språk')];
  const room = (name: string) => id(`INSERT INTO "Rooms" ("schoolId", name, capacity, "updatedAt") VALUES ($1, $2, 30, now()) RETURNING id`, [s, name]);
  const r1 = await room('PB sal 1');
  const r2 = await room('PB sal 2');
  const block = await id(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'PB Språkblock', now()) RETURNING id`, [s, year]);
  const post = (groupId: string, subjectId: string, teacherId: string, lessons: number, blockId: string | null = null) =>
    id(
      `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 60, 'ALL_WEEKS'::"LessonRecurrence", $7, now()) RETURNING id`,
      [s, year, subjectId, groupId, teacherId, lessons, blockId],
    );
  const maths = await post(g7a, ma, t1, 2);
  const spanish = await post(spa, sprak, t4, 1, block);
  await post(ty, sprak, t5, 1, block);
  await post(g7a, sv, t2, 1);
  await post(g7b, ma, t1, 1);
  await post(g7b, bild, t3, 1);

  const place = async () => {
    await owner.query(`INSERT INTO "TeachingRequirementPlacements" ("schoolId", "requirementId", "dayOfWeek", "startTime", minutes, "roomId", "updatedAt") VALUES ($1, $2, 1, '08:00', 60, $3, now()), ($1, $2, 2, '10:00', 60, NULL, now())`, [s, maths, r1]);
    const blockRow = await id(`INSERT INTO "TeachingBlockPlacements" ("schoolId", "blockId", "academicYearId", "dayOfWeek", "startTime", minutes, "updatedAt") VALUES ($1, $2, $3, 3, '10:00', 60, now()) RETURNING id`, [s, block, year]);
    await owner.query(`INSERT INTO "TeachingBlockPlacementRooms" ("schoolId", "placementId", "requirementId", "roomId", "updatedAt") VALUES ($1, $2, $3, $4, now())`, [s, blockRow, spanish, r2]);
  };
  const clearPlaced = async () => {
    await owner.query(`DELETE FROM "TeachingRequirementPlacements" WHERE "schoolId" = $1`, [s]);
    await owner.query(`DELETE FROM "TeachingBlockPlacements" WHERE "schoolId" = $1`, [s]);
  };

  // The lessons a person has laid by hand (kept by Generera), each where nothing is placed: Thursday and Friday afternoons.
  const lesson = (groupId: string, subjectId: string, teacherId: string, day: number, start: string, end: string, roomId: string | null) =>
    id(
      `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "isLocked", "isGenerated", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, false, now()) RETURNING id`,
      [s, year, subjectId, groupId, teacherId, roomId, day, start, end],
    );
  const moving = [
    { name: 'svenska 7A', id: await lesson(g7a, sv, t2, 4, '13:00', '14:00', null), day: 4, start: '13:00', end: '14:00' },
    { name: 'matematik 7B', id: await lesson(g7b, ma, t1, 4, '14:00', '15:00', null), day: 4, start: '14:00', end: '15:00' },
    { name: 'bild 7B i sal 1', id: await lesson(g7b, bild, t3, 5, '13:00', '14:00', r1), day: 5, start: '13:00', end: '14:00' },
  ];
  await place();

  const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  /** A move as the board makes it: the day and clock, and the room it gives when the time is "another room" (a CHANGE run). */
  const moveTo = (lessonId: string, day: number, start: string, end: string, roomId: string | null) =>
    owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = $2, "startTime" = $3, "endTime" = $4, "roomId" = $5 WHERE id = $1`, [lessonId, day, start, end, roomId]);
  const engine = async (): Promise<{ status: string; codes: string[] }> => {
    const prepared = await prisma.withRls(admin, (tx) => proxy.prepareSchedule(tx as never, year, admin));
    // A week the gateway itself refuses is refused before the engine: the code it gives is the answer.
    if (!prepared.ready) return { status: 'REFUSED', codes: [String(prepared.refusalCode), ...(prepared.refusal.conflicts?.conflicts.map((line) => `${line.code} ${JSON.stringify(line.params)}`) ?? [])] };
    const payload = { ...prepared.payload, ...(prepared.storedRules ? { rules: prepared.storedRules } : {}) };
    const response = await proxy.callAiEngine<{ status: string; conflicts: { conflicts: Array<{ code: string }> } | null }>('/v1/schedule', payload, prepared.anonMaps);
    return { status: response.status, codes: response.conflicts?.conflicts.map((line) => line.code) ?? [] };
  };
  const solves = (answer: { status: string }) => answer.status === 'OPTIMAL' || answer.status === 'FEASIBLE';
  /** The starts of an answer, in half-hour steps, of one kind: the free ones, or the ones closed for a förläggning. */
  type Start = { day: number; start: number; rooms?: ReadonlyArray<{ lessonId: string; roomId: string | null }> };
  const startsOf = (answer: PossibleTimes, pick: (run: { kind: string; code?: string }) => boolean): Start[] =>
    answer.days.flatMap((day) =>
      day.runs.filter(pick).flatMap((run) => {
        const found: Start[] = [];
        for (let start = run.fromMinutes; start <= run.toMinutes; start += answer.stepMinutes) if (start % 30 === 0) found.push({ day: day.dayOfWeek, start, ...(run.rooms ? { rooms: run.rooms } : {}) });
        return found;
      }),
    );
  const timesOf = (lessonId: string) => possible.possibleTimes({ lessonId, from: '08:00', to: '16:00', stepMinutes: 30 } as never, admin);

  await check('(fb-0) the school solves as it stands', async () => {
    const answer = await engine();
    assert.ok(solves(answer), `${answer.status} ${answer.codes.join()}`);
  });

  for (const [index, mine] of moving.entries()) {
    await check(`(fb-${index + 1}) ${mine.name}: every free start the board offers the engine takes, and every start it shuts for a förläggning the engine refuses`, async () => {
      const answer = await timesOf(mine.id);
      const own = (await owner.query<{ roomId: string | null }>(`SELECT "roomId" FROM "MasterLessons" WHERE id = $1`, [mine.id])).rows[0]!.roomId;
      const free = startsOf(answer, (run) => run.kind === 'FREE' || run.kind === 'CHANGE');
      const shut = startsOf(answer, (run) => run.kind === 'CLOSED' && run.code === 'PLACEMENT');
      assert.ok(free.length >= 20, `only ${free.length} free starts`);
      assert.ok(shut.length >= 1, 'no start is shut for a förläggning: the probe proves nothing');
      const refusedFree: string[] = [];
      const tookShut: string[] = [];
      try {
        for (const [list, expected, bad] of [[free, true, refusedFree], [shut, false, tookShut]] as const) {
          for (const slot of list) {
            const given = slot.rooms?.find((entry) => entry.lessonId === mine.id);
            await moveTo(mine.id, slot.day, clockOf(slot.start), clockOf(slot.start + 60), given ? given.roomId : own);
            const solved = await engine();
            if (solves(solved) !== expected) bad.push(`d${slot.day} ${clockOf(slot.start)} -> ${solved.status} ${solved.codes.join()}`);
          }
        }
      } finally {
        await moveTo(mine.id, mine.day, mine.start, mine.end, own);
      }
      console.log(`     ${mine.name}: ${free.length} free (${free.filter((slot) => slot.rooms).length} with another room) and ${shut.length} shut starts asked of the engine`);
      assert.deepEqual({ refusedFree, tookShut }, { refusedFree: [], tookShut: [] });
    });
  }

  await check('(fb-4) a move onto a förläggning goes, says LESSON_ON_PLACEMENT with the post, and Kontroll names it', async () => {
    const before = await publications.preview({ academicYearId: year } as never, admin);
    assert.ok(!before.gates.some((gate) => gate.code === 'PUB_PLACEMENT_CLASHES'), 'nothing meets a förläggning yet');
    const moved = await masters.update(moving[1]!.id, { dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }, admin);
    const said = (moved.warnings ?? []).filter((warning) => warning.code === 'LESSON_ON_PLACEMENT');
    assert.equal(said.length, 1, JSON.stringify(moved.warnings));
    const params = said[0]!.params as Record<string, unknown>;
    assert.deepEqual(
      { resource: params['resource'], className: params['className'], postId: params['postId'], day: params['day'], start: params['start'] },
      { resource: 'TEACHER', className: 'PB 7A', postId: maths, day: 1, start: '08:00' },
    );
    const after = await publications.preview({ academicYearId: year } as never, admin);
    const gate = after.gates.find((entry) => entry.code === 'PUB_PLACEMENT_CLASHES');
    assert.ok(gate, JSON.stringify(after.gates.map((entry) => entry.code)));
    assert.equal(gate!.severity, 'INFO');
    assert.match(gate!.items[0]!.label, /PB Matematik · PB 7B, mån 08:00–09:00 och förlagd PB Matematik · PB 7A, mån 08:00–09:00/);
    assert.ok(!solves(await engine()), 'and Generera refuses it');
    await masters.update(moving[1]!.id, { dayOfWeek: 4, startTime: '14:00', endTime: '15:00' }, admin);
  });

  await check('(fb-5) a school without förläggningar is shut for none and has no such row', async () => {
    await clearPlaced();
    for (const mine of moving) {
      const answer = await timesOf(mine.id);
      assert.deepEqual(startsOf(answer, (run) => run.code === 'PLACEMENT'), []);
    }
    const preview = await publications.preview({ academicYearId: year } as never, admin);
    assert.ok(!preview.gates.some((gate) => gate.code === 'PUB_PLACEMENT_CLASHES'));
    const moved = await masters.update(moving[1]!.id, { dayOfWeek: 1, startTime: '08:00', endTime: '09:00' }, admin);
    assert.ok(!(moved.warnings ?? []).some((warning) => warning.code === 'LESSON_ON_PLACEMENT'));
    await masters.update(moving[1]!.id, { dayOfWeek: 4, startTime: '14:00', endTime: '15:00' }, admin);
  });
}

void main();
