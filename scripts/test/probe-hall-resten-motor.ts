/**
 * Håll resten (spår E:s rest, PR 1) through Nest's own injection, against Postgres, with the REAL engine on the wire: a school of three
 * classes laid by Generera, and then what Generera does when it is asked to HOLD what is laid and lay only what the posts still lack.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5791/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5791/schemapro' \
 *   AI_ENGINE_URL=http://127.0.0.1:8941 AI_ENGINE_API_KEY=<the engine's API_KEY> AI_ENGINE_TIMEOUT_MS=240000 \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   npx ts-node --transpile-only scripts/test/probe-hall-resten-motor.ts
 *
 * Needs an engine of this tree at AI_ENGINE_URL, so it is run by hand (the Database job has no engine). Its sibling probe-hall-resten.ts asks the gateway the same in CI, with an engine
 * stub of its own, and also holds what the gateway lets go of (M3) and the blocks (M1); this shows that what the stub is given is what the real Generera does with a school's week.
 *
 *   (hr-0)  Håll resten on a grundschema with nothing to hold (nothing is laid yet) is a run from the start: nothing is refused, the whole week is laid and the run says it held none;
 *   (hr-1)  a post is added and Generera is asked to HOLD THE REST: every lesson of the baseline stands with its id and where it stood, only the new post's
 *           lessons are laid, around them, with no clash, and the run says how many it held and how many it laid;
 *   (hr-2)  what was held is still the machine's: not locked, still generated, so that the next run from nothing replaces it as it always did;
 *   (hr-3)  a held lesson the week no longer has room for (its teacher is unavailable then) stays where it is, as a lock does: the board shows the clash, and a
 *           start from the schedule moves the lesson instead;
 *   (hr-5)  the job path: the run stores its start (source HOLD_REST, how many it held) on the row, and reads it back whitelisted.
 *
 * A step that fails prints its FAIL line and the run goes on; the steps share the world. The exit code is 1 for any FAIL.
 * A school of its own, planted and dropped by this probe, in the year 2095/96.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

const SLUG = 'probe-hall-resten-motor';

let failures = 0;
const timings: { label: string; ms: number }[] = [];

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
    await sweep(owner);
    process.env['NODE_ENV'] ??= 'test';
    process.env['JWT_SECRET'] ??= 'probe-secret-not-used-by-anything-here';
    process.env['JWT_ISSUER'] ??= 'https://probe.invalid/auth/v1';
    const { EnvironmentVariables } = await import('../../src/config/env.validation');
    for (const name of Object.keys(new EnvironmentVariables()).filter((key) => key.endsWith('_BACKGROUND'))) {
      process.env[name] = 'off';
    }
    // AppModule first, as main.ts reads it (see probe-forlagda-poster.ts).
    const { NestFactory } = await import('@nestjs/core');
    const { AppModule } = await import('../../src/app.module');
    const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
    try {
      await run(owner, app);
    } finally {
      await app.close();
    }
  } finally {
    await sweep(owner).catch((error: unknown) => console.error(`the probe's school was not dropped: ${summarise(error)}`));
    await owner.end();
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  console.log('\nTimes (wall clock of the whole call: fetch, engine, write):');
  for (const { label, ms } of timings) console.log(`  ${label.padEnd(64)} ${(ms / 1000).toFixed(1).padStart(7)} s`);
  if (failures > 0) {
    console.error(`==> Håll-resten probe FAILED: ${failures} step(s) in ${seconds} s`);
    process.exitCode = 1;
  } else {
    console.log(`==> Håll-resten probe passed in ${seconds} s`);
  }
}

async function sweep(owner: Client): Promise<void> {
  await owner.query(`DROP TABLE IF EXISTS probe_hall_resten_motor_baseline`);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
}

async function run(owner: Client, app: import('@nestjs/common').INestApplicationContext): Promise<void> {
  const { Role } = await import('../../src/auth/enums/role.enum');
  const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
  const { OptimizationJobsService } = await import('../../src/optimization/optimization-jobs.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const proxy = resolve(OptimizationProxyService);
  const jobs = resolve(OptimizationJobsService);

  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const all = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

  // ---------------------------------------------------------------------------------------------------------------------
  // The school: three classes, six subjects, eleven teachers, classrooms and a gym
  // ---------------------------------------------------------------------------------------------------------------------
  const s = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('Probe håll resten', $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
  const year = (
    await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES ($1, 'Probe 2095/96', '2095-08-15', '2096-06-10', true, now()) RETURNING id`,
      [s],
    )
  ).id;
  const classNames = [['HR 7A', 7], ['HR 7B', 7], ['HR 8A', 8]] as const;
  const group = async (yearId: string, name: string, grade: number) =>
    (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', $4, now()) RETURNING id`, [s, yearId, name, grade])).id;
  const groups: { id: string; name: string; grade: number }[] = [];
  for (const [name, grade] of classNames) groups.push({ id: await group(year, name, grade), name, grade });

  const person = async (label: string, role: string, extra: { adminProfile?: string; groupId?: string } = {}) => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Håll', $4, $5, $6, true, $7, now()) RETURNING id`,
      [s, `${SLUG}-${label}@example.invalid`, label, role, extra.adminProfile ?? null, authId, extra.groupId ?? null],
    );
    return { id: row.id, authId };
  };
  const adminRow = await person('admin', 'SCHOOL_ADMIN', { adminProfile: 'SCHEMALAGGARE' });
  const teachers: string[] = [];
  for (let index = 0; index < 11; index += 1) teachers.push((await person(`t${String(index).padStart(2, '0')}`, 'TEACHER')).id);
  for (const [index, entry] of groups.entries()) {
    await person(`p${index}a`, 'STUDENT', { groupId: entry.id });
    await person(`p${index}b`, 'STUDENT', { groupId: entry.id });
  }
  const admin: AuthenticatedUser = {
    authId: adminRow.authId,
    userId: adminRow.id,
    schoolId: s,
    role: Role.SCHOOL_ADMIN,
    adminProfile: 'SCHEMALAGGARE',
    channel: 'WEB',
    hrRead: false,
  } as AuthenticatedUser;

  const roomType = async (name: string) => (await one<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [s, name])).id;
  const gymType = await roomType('HR Gymnastiksal');
  const classType = await roomType('HR Klassrum');
  const room = async (name: string, typeId: string) =>
    (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, capacity, "roomTypeId", "updatedAt") VALUES ($1, $2, 30, $3, now()) RETURNING id`, [s, name, typeId])).id;
  await room('HR Gympasal', gymType);
  for (let index = 1; index <= 4; index += 1) await room(`HR Klassrum ${index}`, classType);
  await owner.query(
    `INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 7, 9, NULL, '08:00', '16:00', now())`,
    [s],
  );
  const subjectSpecs: [string, number, string][] = [
    ['Matematik', 4, classType],
    ['Svenska', 4, classType],
    ['Engelska', 3, classType],
    ['Idrott', 3, gymType],
    ['Bild', 2, classType],
    ['Musik', 2, classType],
  ];
  const subjects: { id: string; name: string; lessons: number }[] = [];
  for (const [name, lessons, typeId] of subjectSpecs) {
    subjects.push({
      id: (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "requiredRoomTypeId", "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, `HR ${name}`, typeId])).id,
      name,
      lessons,
    });
  }
  const extraSubject = (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "requiredRoomTypeId", "updatedAt") VALUES ($1, 'HR Tillval', $2, now()) RETURNING id`, [s, classType])).id;
  const teacherOf = (subjectIndex: number, grade: number): string => teachers[(subjectIndex * 2 + (grade - 7)) % 10]!;
  const post = async (groupId: string, subjectId: string, teacherId: string, lessons: number) =>
    (
      await one<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, 60, 'ALL_WEEKS', now()) RETURNING id`,
        [s, year, subjectId, groupId, teacherId, lessons],
      )
    ).id;
  for (const entry of groups) {
    for (const [subjectIndex, subject] of subjects.entries()) await post(entry.id, subject.id, teacherOf(subjectIndex, entry.grade), subject.lessons);
  }
  const demand = groups.length * subjects.reduce((sum, subject) => sum + subject.lessons, 0);

  interface MasterRow {
    id: string;
    groupId: string;
    subjectId: string;
    teacherId: string | null;
    roomId: string | null;
    day: number;
    start: string;
    end: string;
    isGenerated: boolean;
    isLocked: boolean;
  }
  const masters = (): Promise<MasterRow[]> =>
    all<MasterRow>(
      `SELECT id, "studentGroupId" AS "groupId", "subjectId", "teacherId", "roomId", "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, to_char("endTime", 'HH24:MI') AS "end", "isGenerated", "isLocked"
         FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY "studentGroupId", "subjectId", "dayOfWeek", "startTime"`,
      [year],
    );
  const clashes = (rows: MasterRow[]): string[] => {
    const found: string[] = [];
    for (const [i, a] of rows.entries()) {
      for (const b of rows.slice(i + 1)) {
        if (a.day !== b.day || !(a.start < b.end && b.start < a.end)) continue;
        if (a.groupId === b.groupId) found.push(`class ${a.groupId} d${a.day} ${a.start}`);
        if (a.teacherId !== null && a.teacherId === b.teacherId) found.push(`teacher ${a.teacherId} d${a.day} ${a.start}`);
        if (a.roomId !== null && a.roomId === b.roomId) found.push(`room ${a.roomId} d${a.day} ${a.start}`);
      }
    }
    return found;
  };
  const OK = ['OPTIMAL', 'FEASIBLE'];
  const timed = async <T>(label: string, work: () => Promise<T>): Promise<T> => {
    const at = Date.now();
    try {
      return await work();
    } finally {
      timings.push({ label, ms: Date.now() - at });
    }
  };
  let baseline: MasterRow[] = [];

  await check(`(hr-0) Håll resten on a grundschema with nothing to hold is a run from the start: nothing is refused, ${demand} lessons are laid for ${groups.length} classes (the machine\'s), and the run says it held none`, async () => {
    const answer = await timed('baseline: Håll resten with nothing to hold', () => proxy.triggerScheduling(year, admin, null, null, { source: 'HOLD_REST' }));
    assert.ok(OK.includes(answer.status), `Generera answered ${answer.status} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    baseline = await masters();
    assert.equal(baseline.length, demand, `${baseline.length} lessons written for a demand of ${demand}`);
    assert.deepEqual(clashes(baseline), [], 'the baseline has a clash');
    assert.ok(baseline.every((row) => row.isGenerated && !row.isLocked), 'a lesson of the baseline is not the machine\'s');
    assert.deepEqual(answer.startedFrom && { source: answer.startedFrom.source, held: answer.startedFrom.held, moved: answer.startedFrom.moved, laid: answer.startedFrom.laid }, { source: 'HOLD_REST', held: 0, moved: 0, laid: demand });
    await owner.query(`DROP TABLE IF EXISTS probe_hall_resten_motor_baseline; CREATE TABLE probe_hall_resten_motor_baseline AS SELECT * FROM "MasterLessons" WHERE "academicYearId" = '${year}'`);
  });
  if (baseline.length === 0) return;

  // A post the grundschema has no lesson for: two lessons a week for 7A, by a teacher who teaches nothing else.
  const extraTeacher = (await person('tx', 'TEACHER')).id;
  await post(groups[0]!.id, extraSubject, extraTeacher, 2);

  await check('(hr-1) a new post and Håll resten: every lesson stands with its id where it stood, only the new post is laid, around them', async () => {
    const answer = await timed('hold the rest, one new post', () => proxy.triggerScheduling(year, admin, null, null, { source: 'HOLD_REST' }));
    assert.ok(OK.includes(answer.status), `Generera answered ${answer.status} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    const after = await masters();
    assert.equal(after.length, demand + 2, `${after.length} lessons for ${demand} held and 2 new`);
    assert.deepEqual(clashes(after), [], 'a clash in the answer');
    const byId = new Map(after.map((row) => [row.id, row]));
    for (const row of baseline) {
      const kept = byId.get(row.id);
      assert.ok(kept, `a held lesson is gone (${row.groupId} ${row.day} ${row.start})`);
      assert.deepEqual([kept.groupId, kept.subjectId, kept.teacherId, kept.roomId, kept.day, kept.start, kept.end], [row.groupId, row.subjectId, row.teacherId, row.roomId, row.day, row.start, row.end], 'a held lesson moved or changed');
    }
    const laid = after.filter((row) => !baseline.some((old) => old.id === row.id));
    assert.equal(laid.length, 2);
    assert.ok(laid.every((row) => row.subjectId === extraSubject && row.groupId === groups[0]!.id), 'the lessons laid are not the new post\'s');
    assert.deepEqual(answer.startedFrom && { source: answer.startedFrom.source, engine: answer.startedFrom.engine, offered: answer.startedFrom.offered, used: answer.startedFrom.used, held: answer.startedFrom.held, moved: answer.startedFrom.moved, laid: answer.startedFrom.laid }, {
      source: 'HOLD_REST',
      engine: 'USED',
      offered: demand,
      used: demand,
      held: demand,
      moved: 0,
      laid: 2,
    });
    console.log(`     (${demand} held, 2 laid)`);
  });

  await check('(hr-2) what was held is still the machine\'s: not locked, still generated, and a run from nothing replaces it again', async () => {
    const rows = await masters();
    assert.ok(rows.every((row) => row.isGenerated && !row.isLocked), 'a lesson was locked or taken over');
    const answer = await timed('from nothing again', () => proxy.triggerScheduling(year, admin));
    assert.ok(OK.includes(answer.status), `Generera answered ${answer.status}`);
    const again = await masters();
    assert.equal(again.length, demand + 2);
    const before = new Set(rows.map((row) => row.id));
    assert.ok(again.every((row) => !before.has(row.id)), 'a run from nothing kept a lesson it should replace');
  });

  await check('(hr-3) a held lesson the week no longer has room for stays where it is, as a lock does (the board shows the clash); a start from the schedule moves it', async () => {
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await owner.query(`INSERT INTO "MasterLessons" SELECT * FROM probe_hall_resten_motor_baseline`);
    const rows = await masters();
    const victim = rows[0]!;
    await owner.query(
      `INSERT INTO "AvailabilityConstraints" ("schoolId", "resourceType", "userId", "dayOfWeek", "startTime", "endTime", type, "updatedAt") VALUES ($1, 'TEACHER', $2, $3, '08:00', '16:00', 'UNAVAILABLE', now())`,
      [s, victim.teacherId, victim.day],
    );
    const held = await timed('hold the rest, a lesson that no longer fits', () => proxy.triggerScheduling(year, admin, null, null, { source: 'HOLD_REST' }));
    assert.ok(OK.includes(held.status), `Generera answered ${held.status} ${JSON.stringify(held.conflicts?.summary ?? '')}`);
    const after = await masters();
    const still = after.find((row) => row.id === victim.id);
    assert.ok(still, 'the held lesson is gone');
    assert.deepEqual([still.day, still.start, still.end], [victim.day, victim.start, victim.end], 'a held lesson moved');
    assert.equal(held.startedFrom?.moved, 0);
    assert.equal(held.startedFrom?.held, demand);
    // The same week started from its schedule: the lesson the teacher cannot give any more is moved.
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await owner.query(`INSERT INTO "MasterLessons" SELECT * FROM probe_hall_resten_motor_baseline`);
    const started = await timed('start from the schedule, the same week', () => proxy.triggerScheduling(year, admin, null, null, { source: 'CURRENT' }));
    assert.ok(OK.includes(started.status), `started from the schedule: ${started.status}`);
    assert.ok(started.startedFrom!.moved! >= 1, 'a start from the schedule did not move the lesson');
    await owner.query(`DELETE FROM "AvailabilityConstraints" WHERE "schoolId" = $1`, [s]);
    console.log(`     (held: ${held.startedFrom?.held} held, ${held.startedFrom?.moved} moved; from the schedule: ${started.startedFrom?.moved} moved)`);
  });

  await check('(hr-5) the job path: the run stores its start on the row (source HOLD_REST, how many it held), and the row reads back whitelisted', async () => {
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await owner.query(`INSERT INTO "MasterLessons" SELECT * FROM probe_hall_resten_motor_baseline`);
    const { jobId } = await jobs.start(year, admin, undefined, undefined, { source: 'HOLD_REST' });
    let view = await jobs.get(jobId, admin);
    for (let waited = 0; (view.status === 'PENDING' || view.status === 'RUNNING') && waited < 300; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      view = await jobs.get(jobId, admin);
    }
    assert.equal(view.status, 'SUCCEEDED', `the run ended ${view.status} ${view.error ?? ''}`);
    assert.ok(view.startedFrom, 'the row says nothing of its start');
    assert.equal(view.startedFrom!.source, 'HOLD_REST');
    assert.equal(view.startedFrom!.held, demand);
    assert.equal(view.startedFrom!.laid, 2);
    const raw = await one<{ startedFrom: Record<string, unknown> }>(`SELECT "startedFrom" FROM "OptimizationJobs" WHERE id = $1`, [jobId]);
    assert.deepEqual(Object.keys(raw.startedFrom).sort(), ['dropped', 'engine', 'held', 'laid', 'moved', 'offered', 'source', 'used', 'versionName']);
  });

  await check('(hr-6) a post whose teacher was changed (the review of #669, M3): its lessons are let go and laid again by the real engine, counted by why; every other lesson stands where it stood', async () => {
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await owner.query(`INSERT INTO "MasterLessons" SELECT * FROM probe_hall_resten_motor_baseline`);
    const target = { groupId: groups[0]!.id, subjectId: subjects[0]!.id };
    const mine = (rows: MasterRow[]) => rows.filter((row) => row.groupId === target.groupId && row.subjectId === target.subjectId);
    const letGo = mine(await masters()).length;
    assert.ok(letGo >= 2, 'the post has no lessons to let go');
    const newTeacher = (await person('tn', 'TEACHER')).id;
    await owner.query(`UPDATE "TeachingRequirements" SET "teacherId" = $3 WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "subjectId" = $4`, [year, target.groupId, newTeacher, target.subjectId]);
    const answer = await timed('hold the rest, a post with a new teacher', () => proxy.triggerScheduling(year, admin, null, null, { source: 'HOLD_REST' }));
    assert.ok(OK.includes(answer.status), `Generera answered ${answer.status} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    const after = await masters();
    assert.deepEqual(clashes(after), [], 'a clash in the answer');
    assert.deepEqual(answer.startedFrom!.dropped, { TEACHER_CHANGED: letGo });
    assert.ok(mine(after).every((row) => row.teacherId === newTeacher), "the post's lessons are not the new teacher's");
    assert.equal(mine(after).length, letGo);
    const byId = new Map(after.map((row) => [row.id, row]));
    for (const row of baseline.filter((old) => !(old.groupId === target.groupId && old.subjectId === target.subjectId))) {
      const kept = byId.get(row.id);
      assert.ok(kept, `a lesson of another post is gone (${row.groupId} ${row.day} ${row.start})`);
      assert.deepEqual([kept.day, kept.start, kept.end, kept.teacherId], [row.day, row.start, row.end, row.teacherId], 'a lesson of another post moved');
    }
    console.log(`     (${answer.startedFrom!.held} held, ${letGo} let go, ${answer.startedFrom!.laid} laid)`);
  });
}

main().then(
  () => {
    process.exit(process.exitCode ?? 0);
  },
  (error: unknown) => {
    console.error(`FAIL ${summarise(error)}`);
    process.exit(1);
  },
);
