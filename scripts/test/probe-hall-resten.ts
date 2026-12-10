/**
 * Håll resten (spår E:s rest, PR 1, and the review of #669: M1, M3, M4) through Nest's own injection, against Postgres, with the engine on a node:http stub of this probe's own:
 * what Generera does when it is asked to HOLD what is laid and lay only what the posts still lack. In CI (the Database job); probe-hall-resten-motor.ts asks the real engine the same
 * of a larger school, by hand.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@127.0.0.1:5791/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@127.0.0.1:5791/schemapro' \
 *   JWT_SECRET=… JWT_ISSUER=https://ci.invalid/auth/v1 NODE_ENV=test \
 *   npx ts-node --transpile-only scripts/test/probe-hall-resten.ts
 *
 * The engine stub answers /v1/schedule with the lessons each requirement asks for, each on a slot of its own that no fixed lesson has (the members of a block on the same one, each in a room of its own), so that
 * what is asserted is the gateway's: which lessons it holds, what it sends, what it writes and what it refuses. It is what the engine would answer if every week could be laid.
 *
 *   (hr-0)  Håll resten on a grundschema with nothing to hold is a run from the start: nothing is refused, everything is laid, and the run says it held none;
 *   (hr-1)  a post is added: every lesson stands with its id and where it stood, only the new post's lessons are laid, the engine is sent the held lessons as fixed ones and no lesson of a
 *           post that is whole, and the run says how many it held and how many it laid. The run reads the school again before and after its write with the lessons it held: with
 *           the ids missing from either (the review of #669, M4) every held run would be refused as stale;
 *   (hr-2)  what was held is still the machine's: not locked, still generated, and a run from nothing replaces it;
 *   (hr-3)  the lessons of a post that has changed are LET GO and laid again, and counted by why (M3): its teacher (TEACHER_CHANGED), its weeks (OTHER_WEEKS), fewer lessons than there
 *           are (MORE_THAN_ASKED, the later lessons go), and no post at all (NO_POST); every other lesson stands where it stood;
 *   (hr-4)  a parallel block is held whole or not at all (M1): a member that asks for a lesson more lets the block's lessons go (BLOCK_OPEN) and the block is laid whole, with no refusal; a
 *           block the school has locked in part is refused by name before the engine is asked;
 *   (hr-5)  the school changing while the engine solves (a held lesson locked by hand) is refused (409 GENERATE_STALE) and nothing is written;
 *   (hr-6)  the job path: the run stores its start (source HOLD_REST, how many it held and what it let go) on the row, and the row reads back whitelisted.
 *
 * A step that fails prints its FAIL line and the run goes on; the steps share the world and begin from the baseline. The exit code is 1 for any FAIL.
 * A school of its own, planted and dropped by this probe, in the year 2095/96 (slug probe-hall-resten).
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';

const SLUG = 'probe-hall-resten';
const API_KEY = 'probe-key';

// ---------------------------------------------------------------------------
// The engine stub
// ---------------------------------------------------------------------------

interface WireRequirement {
  id: string;
  lessonsPerWeek: number;
  minutesPerLesson: number;
  lessonLengths?: number[];
  lessonTeacherIds?: (string | null)[];
  blockId?: string | null;
}
interface WireFixedLesson {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}
interface WireBody {
  requestId: string;
  requirements: WireRequirement[];
  rooms: Array<{ id: string }>;
  fixedLessons: WireFixedLesson[];
}

const clockOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;

/**
 * Every requirement's lessons, as many as it asked for (the gateway refuses an answer with another number), each on the first slot (Monday to Friday, eight hours from 08:00) that no
 * fixed lesson of the request has and no lesson of this answer has, except that the members of a block share their k-th lesson's slot. No two lessons of the answer meet, so no class,
 * teacher or room clashes whatever the world is.
 */
function answerOf(body: WireBody) {
  const key = (day: number, minutes: number) => `${day}|${minutes}`;
  const taken = new Set(body.fixedLessons.map((lesson) => key(lesson.dayOfWeek, Number(lesson.startTime.slice(0, 2)) * 60 + Number(lesson.startTime.slice(3, 5)))));
  const slots = Array.from({ length: 40 }, (_, index) => ({ day: (index % 5) + 1, minutes: 8 * 60 + Math.floor(index / 5) * 60 }));
  const slotOfBlock = new Map<string, { day: number; minutes: number }>();
  const nextFree = () => {
    const slot = slots.find((candidate) => !taken.has(key(candidate.day, candidate.minutes)));
    if (!slot) throw new Error('the stub engine has no slot left');
    taken.add(key(slot.day, slot.minutes));
    return slot;
  };
  const lessons: Array<{ requirementId: string; roomId: string | null; dayOfWeek: number; startTime: string; endTime: string; teacherId?: string | null }> = [];
  // The members of a block share a slot, so the rooms of one slot are kept apart: the posts come in no particular order (the gateway reads them without ORDER BY), and by position alone two
  // members could get one room, which the database refuses at commit (ML409).
  const roomsOfSlot = new Map<string, number>();
  for (const requirement of body.requirements) {
    const lengths = requirement.lessonLengths && requirement.lessonLengths.length > 0 ? requirement.lessonLengths : Array.from({ length: requirement.lessonsPerWeek }, () => requirement.minutesPerLesson);
    for (const [k, minutes] of lengths.entries()) {
      const blockKey = requirement.blockId ? `${requirement.blockId}:${k}` : null;
      let slot = blockKey ? slotOfBlock.get(blockKey) : undefined;
      if (!slot) {
        slot = nextFree();
        if (blockKey) slotOfBlock.set(blockKey, slot);
      }
      const inSlot = roomsOfSlot.get(key(slot.day, slot.minutes)) ?? 0;
      // More lessons at one time than rooms would wrap round to a room already given: a double booking the database refuses at commit, and not the gateway's to answer for. Said here, by name.
      if (body.rooms.length > 0 && inSlot >= body.rooms.length) throw new Error(`the stub engine has ${inSlot + 1} lessons at one time and only ${body.rooms.length} rooms`);
      roomsOfSlot.set(key(slot.day, slot.minutes), inSlot + 1);
      lessons.push({
        requirementId: requirement.id,
        roomId: body.rooms[inSlot % Math.max(body.rooms.length, 1)]?.id ?? null,
        dayOfWeek: slot.day,
        startTime: clockOf(slot.minutes),
        endTime: clockOf(slot.minutes + minutes),
        ...(requirement.lessonTeacherIds ? { teacherId: requirement.lessonTeacherIds[k] } : {}),
      });
    }
  }
  return { requestId: body.requestId, status: 'OPTIMAL', lessons, lunches: [], conflicts: null };
}

class EngineStub {
  readonly bodies: WireBody[] = [];
  /** Awaited between the request and the answer: a step that changes the school while the engine "solves" sets it. */
  whileSolving: (() => Promise<void>) | null = null;
  private server: Server | undefined;

  async listen(): Promise<string> {
    this.server = createServer((request, response) => void this.handle(request, response));
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) return;
    // The gateway's HTTP client keeps sockets alive; close() alone would wait for them.
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const send = (status: number, payload: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(payload));
    };
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as WireBody;
      if (request.method !== 'POST' || request.url !== '/v1/schedule') return send(404, { code: 'HTTP_404', message: 'Not found.' });
      if (request.headers['x-api-key'] !== API_KEY) return send(401, { code: 'HTTP_401', message: 'Invalid API key.' });
      this.bodies.push(body);
      if (this.whileSolving) await this.whileSolving();
      return send(200, answerOf(body));
    } catch (error) {
      return send(500, { code: 'STUB', message: String(error) });
    }
  }
}

// ---------------------------------------------------------------------------
// The checks' own bookkeeping
// ---------------------------------------------------------------------------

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
  const engine = new EngineStub();
  try {
    await sweep(owner);
    // The environment the application validates when its config module is READ, so before the import below.
    process.env['AI_ENGINE_URL'] = await engine.listen();
    process.env['AI_ENGINE_API_KEY'] = API_KEY;
    process.env['AI_ENGINE_TIMEOUT_MS'] = '15000';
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
      await run(owner, app, engine);
    } finally {
      await app.close();
    }
  } finally {
    await sweep(owner).catch((error: unknown) => console.error(`the probe's school was not dropped: ${summarise(error)}`));
    await engine.close();
    await owner.end();
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (failures > 0) {
    console.error(`==> Håll-resten probe FAILED: ${failures} step(s) in ${seconds} s`);
    process.exitCode = 1;
  } else {
    console.log(`==> Håll-resten probe passed in ${seconds} s`);
  }
}

async function sweep(owner: Client): Promise<void> {
  await owner.query(`DROP TABLE IF EXISTS probe_hall_resten_baseline, probe_hall_resten_posts`);
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
}

async function run(owner: Client, app: import('@nestjs/common').INestApplicationContext, engine: EngineStub): Promise<void> {
  const { Role } = await import('../../src/auth/enums/role.enum');
  const { OptimizationProxyService } = await import('../../src/optimization/optimization-proxy.service');
  const { OptimizationJobsService } = await import('../../src/optimization/optimization-jobs.service');
  const resolve = <T>(token: abstract new (...args: never[]) => T): T => app.get<T>(token as never, { strict: false });
  const proxy = resolve(OptimizationProxyService);
  const jobs = resolve(OptimizationJobsService);

  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const all = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

  // ---------------------------------------------------------------------------------------------------------------------
  // The school: two classes, four subjects and a block of two, teachers, rooms
  // ---------------------------------------------------------------------------------------------------------------------
  const s = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('Probe håll resten', $1, 'Europe/Stockholm', now()) RETURNING id`, [SLUG])).id;
  const year = (
    await one<{ id: string }>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt") VALUES ($1, 'Probe 2095/96', '2095-08-15', '2096-06-10', true, now()) RETURNING id`,
      [s],
    )
  ).id;
  const group = async (name: string, grade: number) =>
    (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', $4, now()) RETURNING id`, [s, year, name, grade])).id;
  const groups = [
    { id: await group('HR 7A', 7), name: 'HR 7A' },
    { id: await group('HR 7B', 7), name: 'HR 7B' },
  ];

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
  for (let index = 0; index < 8; index += 1) teachers.push((await person(`t${String(index).padStart(2, '0')}`, 'TEACHER')).id);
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

  const roomType = (await one<{ id: string }>(`INSERT INTO "RoomTypes" ("schoolId", name, "updatedAt") VALUES ($1, 'HR Klassrum', now()) RETURNING id`, [s])).id;
  for (let index = 1; index <= 4; index += 1) {
    await owner.query(`INSERT INTO "Rooms" ("schoolId", name, capacity, "roomTypeId", "updatedAt") VALUES ($1, $2, 30, $3, now())`, [s, `HR Klassrum ${index}`, roomType]);
  }
  await owner.query(
    `INSERT INTO "FrameTimes" ("schoolId", "minGradeLevel", "maxGradeLevel", "dayOfWeek", "startTime", "endTime", "updatedAt") VALUES ($1, 7, 9, NULL, '08:00', '16:00', now())`,
    [s],
  );
  const subject = async (name: string) =>
    (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "requiredRoomTypeId", "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [s, `HR ${name}`, roomType])).id;
  const subjectSpecs: [string, number][] = [['Matematik', 4], ['Svenska', 4], ['Engelska', 3], ['Bild', 2]];
  const subjects: { id: string; name: string; lessons: number }[] = [];
  for (const [name, lessons] of subjectSpecs) subjects.push({ id: await subject(name), name, lessons });
  const extraSubject = await subject('Tillval');
  const postRow = async (groupId: string, subjectId: string, teacherId: string, lessons: number, blockId: string | null = null) =>
    (
      await one<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, 60, 'ALL_WEEKS', $7, now()) RETURNING id`,
        [s, year, subjectId, groupId, teacherId, lessons, blockId],
      )
    ).id;
  const posts = new Map<string, string>();
  for (const [g, entry] of groups.entries()) {
    for (const [index, entry2] of subjects.entries()) posts.set(`${entry.name}:${entry2.name}`, await postRow(entry.id, entry2.id, teachers[(index + g) % 6]!, entry2.lessons));
  }
  // The block: Språkval, one post for each class, two lessons each, which the engine lays at the same times.
  const blockId = (await one<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'HR Språkval 7', now()) RETURNING id`, [s, year])).id;
  const franska = await subject('Franska');
  const tyska = await subject('Tyska');
  const blockPosts = [await postRow(groups[0]!.id, franska, teachers[6]!, 2, blockId), await postRow(groups[1]!.id, tyska, teachers[7]!, 2, blockId)];
  const demand = groups.length * subjects.reduce((sum, entry) => sum + entry.lessons, 0) + 4;

  interface MasterRow {
    id: string;
    groupId: string;
    subjectId: string;
    teacherId: string | null;
    day: number;
    start: string;
    end: string;
    recurrence: string;
    isGenerated: boolean;
    isLocked: boolean;
  }
  const masters = (): Promise<MasterRow[]> =>
    all<MasterRow>(
      `SELECT id, "studentGroupId" AS "groupId", "subjectId", "teacherId", "dayOfWeek" AS day, to_char("startTime", 'HH24:MI') AS start, to_char("endTime", 'HH24:MI') AS "end", recurrence, "isGenerated", "isLocked"
         FROM "MasterLessons" WHERE "academicYearId" = $1 ORDER BY "studentGroupId", "subjectId", "dayOfWeek", "startTime"`,
      [year],
    );
  const place = (row: MasterRow): string => `${row.groupId} ${row.subjectId} ${row.teacherId} ${row.day} ${row.start}-${row.end} ${row.recurrence}`;
  const OK = ['OPTIMAL', 'FEASIBLE'];
  const hold = () => proxy.triggerScheduling(year, admin, null, null, { source: 'HOLD_REST' });
  let baseline: MasterRow[] = [];
  const idsOf = (rows: MasterRow[]): Set<string> => new Set(rows.map((row) => row.id));
  const countOf = (rows: MasterRow[], groupId: string, subjectId: string): number => rows.filter((row) => row.groupId === groupId && row.subjectId === subjectId).length;
  /** Every step begins from the baseline: the lessons as the first run laid them, and the posts as they were. */
  const reset = async () => {
    engine.whileSolving = null;
    await owner.query(`DELETE FROM "MasterLessons" WHERE "academicYearId" = $1`, [year]);
    await owner.query(`DELETE FROM "TeachingRequirements" WHERE "academicYearId" = $1`, [year]);
    await owner.query(`INSERT INTO "TeachingRequirements" SELECT * FROM probe_hall_resten_posts`);
    await owner.query(`INSERT INTO "MasterLessons" SELECT * FROM probe_hall_resten_baseline`);
  };
  /** What the last request to the engine held and asked: the requirements it sent with how many lessons each, and the fixed lessons. */
  const lastRequest = (): { sent: number; fixed: number } => {
    const body = engine.bodies.at(-1)!;
    return { sent: body.requirements.reduce((sum, requirement) => sum + (requirement.lessonLengths?.length || requirement.lessonsPerWeek), 0), fixed: body.fixedLessons.length };
  };

  await check(`(hr-0) Håll resten on a grundschema with nothing to hold is a run from the start: nothing is refused, ${demand} lessons are laid (the machine's), and the run says it held none`, async () => {
    const answer = await hold();
    assert.ok(OK.includes(answer.status), `Generera answered ${answer.status} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    baseline = await masters();
    assert.equal(baseline.length, demand, `${baseline.length} lessons written for a demand of ${demand}`);
    assert.ok(baseline.every((row) => row.isGenerated && !row.isLocked), "a lesson of the baseline is not the machine's");
    assert.deepEqual(answer.startedFrom && { source: answer.startedFrom.source, held: answer.startedFrom.held, moved: answer.startedFrom.moved, laid: answer.startedFrom.laid, dropped: answer.startedFrom.dropped }, {
      source: 'HOLD_REST',
      held: 0,
      moved: 0,
      laid: demand,
      dropped: {},
    });
    await owner.query(`CREATE TABLE probe_hall_resten_baseline AS SELECT * FROM "MasterLessons" WHERE "academicYearId" = '${year}'`);
    await owner.query(`CREATE TABLE probe_hall_resten_posts AS SELECT * FROM "TeachingRequirements" WHERE "academicYearId" = '${year}'`);
  });
  if (baseline.length === 0) return;

  await check('(hr-1) a new post: every lesson stands with its id where it stood, only the new post is laid, and the engine is sent the held lessons as fixed ones', async () => {
    await reset();
    const extraTeacher = (await person('tx', 'TEACHER')).id;
    await postRow(groups[0]!.id, extraSubject, extraTeacher, 2);
    const answer = await hold();
    assert.ok(OK.includes(answer.status), `Generera answered ${answer.status} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    const after = await masters();
    assert.equal(after.length, demand + 2);
    const byId = new Map(after.map((row) => [row.id, row]));
    for (const row of baseline) {
      const kept = byId.get(row.id);
      assert.ok(kept, `a held lesson is gone (${place(row)})`);
      assert.equal(place(kept), place(row), 'a held lesson moved or changed');
    }
    const laid = after.filter((row) => !idsOf(baseline).has(row.id));
    assert.equal(laid.length, 2);
    assert.ok(laid.every((row) => row.subjectId === extraSubject && row.groupId === groups[0]!.id), "the lessons laid are not the new post's");
    // What the engine was asked: the new post's two lessons, around every held lesson as a fixed one.
    assert.deepEqual(lastRequest(), { sent: 2, fixed: demand });
    assert.deepEqual(answer.startedFrom && { source: answer.startedFrom.source, offered: answer.startedFrom.offered, used: answer.startedFrom.used, held: answer.startedFrom.held, moved: answer.startedFrom.moved, laid: answer.startedFrom.laid, dropped: answer.startedFrom.dropped }, {
      source: 'HOLD_REST',
      offered: demand,
      used: demand,
      held: demand,
      moved: 0,
      laid: 2,
      dropped: {},
    });
  });

  await check("(hr-2) what was held is still the machine's: not locked, still generated, and a run from nothing replaces it", async () => {
    const rows = await masters();
    assert.ok(rows.every((row) => row.isGenerated && !row.isLocked), 'a lesson was locked or taken over');
    const answer = await proxy.triggerScheduling(year, admin);
    assert.ok(OK.includes(answer.status), `Generera answered ${answer.status}`);
    const again = await masters();
    assert.equal(again.length, demand + 2);
    const before = idsOf(rows);
    assert.ok(again.every((row) => !before.has(row.id)), 'a run from nothing kept a lesson it should replace');
  });

  await check("(hr-3) a post that has changed has its lessons let go and laid again, counted by why: the teacher, the weeks, fewer lessons, no post; every other lesson stands", async () => {
    const mathA = { group: groups[0]!.id, subject: subjects[0]!.id, post: posts.get('HR 7A:Matematik')! };
    const svenskaA = { group: groups[0]!.id, subject: subjects[1]!.id, post: posts.get('HR 7A:Svenska')! };
    const engelskaB = { group: groups[1]!.id, subject: subjects[2]!.id, post: posts.get('HR 7B:Engelska')! };
    const bildB = { group: groups[1]!.id, subject: subjects[3]!.id, post: posts.get('HR 7B:Bild')! };

    // The teacher: HR 7A Matematik gets another teacher, and its four lessons are let go.
    await reset();
    const newTeacher = (await person('t-new', 'TEACHER')).id;
    await owner.query(`UPDATE "TeachingRequirements" SET "teacherId" = $2 WHERE id = $1`, [mathA.post, newTeacher]);
    let answer = await hold();
    assert.ok(OK.includes(answer.status), `teacher: ${answer.status}`);
    let after = await masters();
    assert.equal(after.length, demand);
    assert.deepEqual(answer.startedFrom!.dropped, { TEACHER_CHANGED: 4 });
    assert.deepEqual([answer.startedFrom!.offered, answer.startedFrom!.used, answer.startedFrom!.held, answer.startedFrom!.laid], [demand, demand - 4, demand - 4, 4]);
    assert.equal(after.filter((row) => row.groupId === mathA.group && row.subjectId === mathA.subject && row.teacherId === newTeacher).length, 4, "the post's lessons have not the new teacher");
    const kept = baseline.filter((row) => !(row.groupId === mathA.group && row.subjectId === mathA.subject));
    for (const row of kept) assert.ok(after.some((now) => now.id === row.id && place(now) === place(row)), `a lesson of a post that did not change moved or went (${place(row)})`);
    assert.deepEqual(lastRequest(), { sent: 4, fixed: demand - 4 });

    // The weeks: HR 7A Svenska now runs odd weeks only, and its lessons (every week) answer it no more.
    await reset();
    await owner.query(`UPDATE "TeachingRequirements" SET recurrence = 'ODD_WEEKS' WHERE id = $1`, [svenskaA.post]);
    answer = await hold();
    assert.ok(OK.includes(answer.status), `weeks: ${answer.status}`);
    after = await masters();
    assert.deepEqual(answer.startedFrom!.dropped, { OTHER_WEEKS: 4 });
    assert.deepEqual(
      after.filter((row) => row.groupId === svenskaA.group && row.subjectId === svenskaA.subject).map((row) => row.recurrence),
      ['ODD_WEEKS', 'ODD_WEEKS', 'ODD_WEEKS', 'ODD_WEEKS'],
      "the post's lessons are not laid for its weeks",
    );

    // Fewer lessons than there are: HR 7B Engelska asks for two, there are three, and the latest of them goes.
    await reset();
    await owner.query(`UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 2 WHERE id = $1`, [engelskaB.post]);
    answer = await hold();
    assert.ok(OK.includes(answer.status), `count: ${answer.status}`);
    after = await masters();
    assert.deepEqual(answer.startedFrom!.dropped, { MORE_THAN_ASKED: 1 });
    assert.equal(countOf(after, engelskaB.group, engelskaB.subject), 2);
    const earliest = [...baseline.filter((row) => row.groupId === engelskaB.group && row.subjectId === engelskaB.subject)].sort((a, b) => a.day - b.day || (a.start < b.start ? -1 : 1) || (a.id < b.id ? -1 : 1));
    assert.deepEqual(new Set(after.filter((row) => row.groupId === engelskaB.group && row.subjectId === engelskaB.subject).map((row) => row.id)), new Set(earliest.slice(0, 2).map((row) => row.id)), 'the lessons held are not the earliest two');

    // No post: HR 7B Bild is removed, and its lessons are let go and not laid again.
    await reset();
    await owner.query(`DELETE FROM "TeachingRequirements" WHERE id = $1`, [bildB.post]);
    answer = await hold();
    assert.ok(OK.includes(answer.status), `no post: ${answer.status}`);
    after = await masters();
    assert.deepEqual(answer.startedFrom!.dropped, { NO_POST: 2 });
    assert.equal(after.length, demand - 2);
    assert.equal(countOf(after, bildB.group, bildB.subject), 0);
    assert.equal(answer.startedFrom!.laid, 0);
  });

  await check("(hr-3b) a post whose length or period has changed has its lessons let go too, and a post with a period holds the lessons Generera wrote for it (the second review of #669)", async () => {
    const bildB = { group: groups[1]!.id, subject: subjects[3]!.id, post: posts.get('HR 7B:Bild')! };
    const ofBild = () => masters().then((rows) => rows.filter((row) => row.groupId === bildB.group && row.subjectId === bildB.subject));
    const windows = () =>
      all<{ from: string | null; until: string | null }>(
        `SELECT to_char("startDate", 'YYYY-MM-DD') AS "from", to_char("endDate", 'YYYY-MM-DD') AS "until" FROM "MasterLessons" WHERE "academicYearId" = $1 AND "studentGroupId" = $2 AND "subjectId" = $3 ORDER BY id`,
        [year, bildB.group, bildB.subject],
      );

    // The length: 60 to 45, and the two lessons of 60 are let go and laid at 45.
    await reset();
    await owner.query(`UPDATE "TeachingRequirements" SET "minutesPerLesson" = 45 WHERE id = $1`, [bildB.post]);
    let answer = await hold();
    assert.ok(OK.includes(answer.status), `length: ${answer.status}`);
    assert.deepEqual(answer.startedFrom!.dropped, { OTHER_LENGTH: 2 });
    const minutes = (row: MasterRow) => (Number(row.end.slice(0, 2)) - Number(row.start.slice(0, 2))) * 60 + Number(row.end.slice(3)) - Number(row.start.slice(3));
    assert.deepEqual((await ofBild()).map(minutes), [45, 45], "the post's lessons have not its length");

    // The period: the post is narrowed to the spring, and the lessons that run all year are let go and laid for the spring.
    await reset();
    await owner.query(`UPDATE "TeachingRequirements" SET "startDate" = '2096-01-09', "endDate" = '2096-06-08' WHERE id = $1`, [bildB.post]);
    answer = await hold();
    assert.ok(OK.includes(answer.status), `period: ${answer.status}`);
    assert.deepEqual(answer.startedFrom!.dropped, { OTHER_WEEKS: 2 });
    const spring = { from: '2096-01-09', until: '2096-06-08' };
    assert.deepEqual(await windows(), [spring, spring], "the post's lessons are not laid for its period");

    // The next run holds them: what Generera wrote for the period is inside it.
    const written = idsOf(await ofBild());
    answer = await hold();
    assert.ok(OK.includes(answer.status), `the period again: ${answer.status}`);
    assert.deepEqual(answer.startedFrom!.dropped, {});
    assert.equal(answer.startedFrom!.held, demand);
    assert.deepEqual(idsOf(await ofBild()), written, 'a lesson of the period was laid again');
  });

  await check('(hr-4) a block is held whole or not at all: a member that asks for a lesson more lets the block go and it is laid whole, with no refusal; a block the school locked in part is refused', async () => {
    const blockLessons = () => masters().then((rows) => rows.filter((row) => [franska, tyska].includes(row.subjectId)));
    await reset();
    // Whole: nothing changed, nothing is laid, the block's four lessons are held.
    let answer = await hold();
    assert.ok(OK.includes(answer.status), `whole: ${answer.status}`);
    assert.deepEqual(answer.startedFrom!.dropped, {});
    assert.equal(answer.startedFrom!.held, demand);

    // One member asks for a lesson more: the block cannot be held around the lessons that stand, and they are the machine's own.
    await reset();
    await owner.query(`UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 3 WHERE id = ANY($1)`, [blockPosts]);
    answer = await hold();
    assert.ok(OK.includes(answer.status), `open: ${answer.status} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    assert.deepEqual(answer.startedFrom!.dropped, { BLOCK_OPEN: 4 });
    const block = await blockLessons();
    assert.equal(block.length, 6, 'the block is not laid whole');
    // Parallel: the members' lessons stand on the same times.
    const times = (subjectId: string) => block.filter((row) => row.subjectId === subjectId).map((row) => `${row.day} ${row.start}`).sort();
    assert.deepEqual(times(franska), times(tyska), 'the members of the block are not on the same times');
    assert.equal((await masters()).length, demand + 2);
    assert.deepEqual(lastRequest(), { sent: 6, fixed: demand - 4 });

    // A lock of the school's own in a block that is not whole is not the machine's to let go of: refused by name, before the engine is asked, and nothing is written.
    await reset();
    await owner.query(`UPDATE "TeachingRequirements" SET "lessonsPerWeek" = 3 WHERE id = ANY($1)`, [blockPosts]);
    const lock = (await masters()).find((row) => row.subjectId === tyska)!;
    await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = $1`, [lock.id]);
    const calls = engine.bodies.length;
    const refused = await hold();
    assert.equal(refused.status, 'INFEASIBLE');
    assert.equal(refused.conflicts?.summaryCode, 'BLOCK_PARTLY_LOCKED_SUMMARY');
    assert.equal(engine.bodies.length, calls, 'the engine was asked');
    assert.equal((await masters()).length, demand, 'a refusal wrote');
  });

  await check('(hr-4b) two blocks on the same times (HT and VT): a member with another teacher lets the pair go, and the pair is laid whole, with no refusal and no lock the school did not make (the review of #669, g669b)', async () => {
    await reset();
    const textil = await subject('Textil');
    const tra = await subject('Trä');
    const [t1, t2, t3] = [(await person('s1', 'TEACHER')).id, (await person('s2', 'TEACHER')).id, (await person('s3', 'TEACHER')).id];
    const block = async (name: string, sameTimesAsBlockId: string | null) =>
      (await one<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "sameTimesAsBlockId", "updatedAt") VALUES ($1, $2, $3, $4, now()) RETURNING id`, [s, year, name, sameTimesAsBlockId])).id;
    const autumn = await block('HR Slöjd HT', null);
    const spring = await block('HR Slöjd VT', autumn);
    // The two blocks never run in the same week: odd weeks and even weeks.
    const slojd = async (groupId: string, subjectId: string, teacherId: string, blockId: string, recurrence: 'ODD_WEEKS' | 'EVEN_WEEKS') =>
      (
        await one<{ id: string }>(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 2, 60, $6::"LessonRecurrence", $7, now()) RETURNING id`,
          [s, year, subjectId, groupId, teacherId, recurrence, blockId],
        )
      ).id;
    await slojd(groups[0]!.id, textil, t1, autumn, 'ODD_WEEKS');
    await slojd(groups[1]!.id, tra, t2, autumn, 'ODD_WEEKS');
    const springTra = await slojd(groups[0]!.id, tra, t2, spring, 'EVEN_WEEKS');
    await slojd(groups[1]!.id, textil, t1, spring, 'EVEN_WEEKS');
    const pairOf = async () => (await masters()).filter((row) => [textil, tra].includes(row.subjectId));
    let answer = await hold();
    assert.ok(OK.includes(answer.status), `laid: ${answer.status} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    assert.equal((await pairOf()).length, 8, 'the pair is not laid');
    assert.equal((await masters()).length, demand + 8);

    // One member of the spring's block has another teacher: its lessons go, the spring's block is not whole, and the autumn's block, on whose times it stands, stands all placed beside it:
    // the judgement of the blocks says a pair locked apart, which is a refusal for what the school locked and the school locked nothing.
    await owner.query(`UPDATE "TeachingRequirements" SET "teacherId" = $2 WHERE id = $1`, [springTra, t3]);
    answer = await hold();
    assert.ok(OK.includes(answer.status), `the pair was refused: ${answer.status} ${answer.conflicts?.summaryCode ?? ''} ${JSON.stringify(answer.conflicts?.summary ?? '')}`);
    assert.deepEqual(answer.startedFrom!.dropped, { TEACHER_CHANGED: 2, BLOCK_OPEN: 6 });
    const pair = await pairOf();
    assert.equal(pair.length, 8, 'the pair is not laid whole');
    assert.equal((await masters()).length, demand + 8);
    // The spring's lessons stand on the autumn's times, subject by subject, and the new teacher has the lessons of the post.
    const times = (rows: MasterRow[], groupId: string, subjectId: string) => rows.filter((row) => row.groupId === groupId && row.subjectId === subjectId).map((row) => `${row.day} ${row.start}`).sort();
    assert.deepEqual(times(pair, groups[0]!.id, textil), times(pair, groups[1]!.id, textil), 'textil of the two blocks is not on the same times');
    assert.deepEqual(times(pair, groups[1]!.id, tra), times(pair, groups[0]!.id, tra), 'trä of the two blocks is not on the same times');
    assert.ok(pair.filter((row) => row.groupId === groups[0]!.id && row.subjectId === tra).every((row) => row.teacherId === t3));
  });

  await check('(hr-5) the school changing while the engine solves is refused as stale, and nothing is written', async () => {
    await reset();
    const extraTeacher = (await person('ty', 'TEACHER')).id;
    await postRow(groups[0]!.id, extraSubject, extraTeacher, 1);
    const held = baseline.find((row) => row.subjectId === subjects[0]!.id)!;
    engine.whileSolving = async () => {
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE id = $1`, [held.id]);
    };
    const before = await masters();
    let error: unknown;
    try {
      await hold();
    } catch (thrown) {
      error = thrown;
    }
    engine.whileSolving = null;
    assert.ok(error instanceof HttpException, `not refused: ${summarise(error)}`);
    assert.equal((error as HttpException).getStatus(), 409);
    assert.equal(((error as HttpException).getResponse() as { code?: string }).code, 'GENERATE_STALE');
    const after = await masters();
    assert.deepEqual(
      after.map((row) => row.id).sort(),
      before.map((row) => row.id).sort(),
      'a run that was refused changed the lessons',
    );
  });

  await check('(hr-6) the job path: the run stores its start on the row (source HOLD_REST, how many it held, what it let go), and the row reads back whitelisted', async () => {
    await reset();
    const newTeacher = (await person('t-job', 'TEACHER')).id;
    await owner.query(`UPDATE "TeachingRequirements" SET "teacherId" = $2 WHERE id = $1`, [posts.get('HR 7A:Bild')!, newTeacher]);
    const { jobId } = await jobs.start(year, admin, undefined, undefined, { source: 'HOLD_REST' });
    let view = await jobs.get(jobId, admin);
    for (let waited = 0; (view.status === 'PENDING' || view.status === 'RUNNING') && waited < 60; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      view = await jobs.get(jobId, admin);
    }
    assert.equal(view.status, 'SUCCEEDED', `the run ended ${view.status} ${view.error ?? ''}`);
    assert.ok(view.startedFrom, 'the row says nothing of its start');
    assert.equal(view.startedFrom!.source, 'HOLD_REST');
    assert.equal(view.startedFrom!.held, demand - 2);
    assert.equal(view.startedFrom!.laid, 2);
    assert.deepEqual(view.startedFrom!.dropped, { TEACHER_CHANGED: 2 });
    const raw = await one<{ startedFrom: Record<string, unknown> }>(`SELECT "startedFrom" FROM "OptimizationJobs" WHERE id = $1`, [jobId]);
    assert.deepEqual(Object.keys(raw.startedFrom).sort(), ['dropped', 'engine', 'held', 'laid', 'moved', 'offered', 'source', 'used', 'versionName']);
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
