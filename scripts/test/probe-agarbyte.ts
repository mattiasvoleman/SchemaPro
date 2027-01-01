/**
 * Ägarbytet's rows (V2b1, 20270413090000) against a real database, as the API role under RLS, through the real services: a post that changed teacher at a
 * date, with its lessons cut in two, read with the rows and without them.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-agarbyte.ts
 *
 * The world: Matematik 7A has two lessons a week, one the lead's and one a share. The share was Alf's until 2 November and is Bea's from it, so its Friday
 * lesson is two rows with the dates on them; at the same time on Fridays from that day Alf has Kemi 7B. The lead's lesson is not in the grundschema, so one
 * lesson of the post is left, and whose it is depends on who the Friday lesson is counted as.
 *
 *   (ag-a) the schemaläggare writes the run, the post's row and its share through the API's role (the write arms, the keys and the checks through the adapter);
 *   (ag-b) the load report names Alf up to the day before and Bea from it, and the two are what the share's teacher was charged for the whole year without the rows;
 *   (ag-c) Att lägga's one brick for the post is the lead's; without the rows it is Bea's, whose lesson already stands: the half before the date is nobody's
 *          the post names then, and answers the lead's;
 *   (ag-d) Generera sends that one lesson with the lead, and without the rows with Bea; the fixed lessons keep the teachers on their rows, so Alf is on the
 *          Friday before the date and on Kemi 7B from it;
 *   (ag-e) Håll resten holds both halves, and without the rows lets the earlier one go;
 *   (ag-f) Kemi 7B, handed from Alf to Bea on the same date, split into halves by term: the history goes on to the new posts, and each is charged the hours they were.
 *
 * It works in a school of its own (slug `probe-agarbyte`) and drops it.
 */
import { strict as assert } from 'node:assert';
import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PrismaService } from '../../src/database/prisma.service';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { TermHalvesService } from '../../src/resources/term-halves.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { plant, type World } from './probe-domaren';

const SLUG = 'probe-agarbyte';
const FROM = '2026-11-02';
const UNTIL = '2026-11-01';

const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '7B', grade: 7 }],
  teachers: ['Lead', 'Alf', 'Bea'],
  rooms: ['R1', 'R2'],
  subjects: ['Matematik', 'Kemi'],
  lessons: [
    { key: 'before', class: '7A', subject: 'Matematik', teacher: 'Alf', room: 'R1', day: 5, start: '09:00', minutes: 60, endDate: UNTIL },
    { key: 'after', class: '7A', subject: 'Matematik', teacher: 'Bea', room: 'R1', day: 5, start: '09:00', minutes: 60, startDate: FROM },
    { key: 'other', class: '7B', subject: 'Kemi', teacher: 'Alf', room: 'R2', day: 5, start: '09:00', minutes: 60, startDate: FROM },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

export async function agarbyteChecks(owner: Client, api: PrismaService, check: Check): Promise<void> {
  const realtime = { notifyMasterTimetableChanged: () => undefined };
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined };
  const masters = new MasterLessonsService(api, realtime as never, notifications as never);
  const tray = new BoardTrayService(api, masters);
  const load = new StaffingLoadService(api);
  const config = { getOrThrow: () => ({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', timeoutMs: 1000 }), get: () => undefined } as unknown as ConfigService;
  const http = { post: () => Promise.reject(new Error('the preparation wakes no engine')) } as unknown as HttpService;
  const proxy = new OptimizationProxyService(api, http, config, undefined);
  const cleanup = () => owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [SLUG]);
  await cleanup();
  try {
    const w = await plant(owner, SLUG, WORLD);
    const [lead, alf, bea] = ['Lead', 'Alf', 'Bea'].map((key) => w.teacherId.get(key)!) as [string, string, string];
    const post = (
      await owner.query<{ id: string }>(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 2, 60, 'ALL_WEEKS'::"LessonRecurrence", now()) RETURNING id`,
        [w.school, w.year, w.subjectId.get('Matematik'), w.classId.get('7A'), lead],
      )
    ).rows[0]!.id;
    await owner.query(`INSERT INTO "TeachingRequirementShares" ("schoolId", "requirementId", "teacherId", "lessons", "minutes", "updatedAt") VALUES ($1, $2, $3, 1, 60, now())`, [w.school, post, bea]);
    await owner.query(`UPDATE "MasterLessons" SET "isLocked" = true WHERE "academicYearId" = $1`, [w.year]);
    const [before, after] = ['before', 'after'].map((key) => w.lessonId.get(key)!) as [string, string];

    const writeRows = () =>
      api.withRls(w.caller, async (tx) => {
        const run = await tx.teacherHandover.create({
          data: { schoolId: w.school, academicYearId: w.year, fromTeacherId: alf, toTeacherId: bea, fromDate: new Date(FROM), status: 'DONE', finishedAt: new Date() },
        });
        const row = await tx.teacherHandoverPost.create({
          data: { schoolId: w.school, handoverId: run.id, requirementId: post, fromDate: new Date(FROM), fromTeacherId: alf, toTeacherId: bea, beforeTeacherId: lead },
        });
        await tx.teacherHandoverPostShare.create({ data: { schoolId: w.school, handoverPostId: row.id, teacherId: alf, lessons: 1, minutes: 60 } });
        return run.id;
      });
    const dropRows = () => owner.query(`DELETE FROM "TeacherHandovers" WHERE "schoolId" = $1`, [w.school]);

    const reportOf = async () => {
      const report = await load.load(w.year, undefined, w.caller);
      return new Map(report.teachers.map((teacher) => [teacher.userId, teacher]));
    };
    const bricksOf = async () => (await tray.trayOfYear(w.year, undefined, w.caller)).bricks.filter((brick) => brick.postId === post).map((brick) => brick.teacherId);
    const prepared = async () => {
      const made = await api.withRls(w.caller, (tx) => proxy.prepareSchedule(tx, w.year, w.caller, { requestId: 'probe-agarbyte' }));
      assert.ok(made.ready, 'the week is ready to send');
      return made.payload;
    };
    const held = async () => {
      const choose = (OptimizationProxyService.prototype as unknown as { chooseHeld(tx: unknown, academicYearId: string): Promise<{ held: string[] }> }).chooseHeld;
      return new Set((await api.withRls(w.caller, (tx) => choose.call(proxy, tx, w.year))).held);
    };

    const plainReport = await reportOf();
    const plainBricks = await bricksOf();
    const plainPayload = await prepared();
    await writeRows();

    await check('(ag-a) the schemaläggare wrote the run, the post’s row and its share through the API’s role', async () => {
      const counted = (await owner.query<{ posts: string; shares: string }>(
        `SELECT (SELECT count(*) FROM "TeacherHandoverPosts" WHERE "schoolId" = $1) AS posts, (SELECT count(*) FROM "TeacherHandoverPostShares" WHERE "schoolId" = $1) AS shares`,
        [w.school],
      )).rows[0]!;
      assert.deepEqual([counted.posts, counted.shares], ['1', '1']);
    });

    await check('(ag-b) the load report names Alf up to the day before and Bea from it, and the two are the share of the whole year', async () => {
      const report = await reportOf();
      const share = (userId: string) => report.get(userId)!.assignments.filter((assignment) => assignment.requirementId === post);
      assert.deepEqual(share(alf).map((assignment) => [assignment.startDate, assignment.endDate]), [[null, UNTIL]]);
      assert.deepEqual(share(bea).map((assignment) => [assignment.startDate, assignment.endDate]), [[FROM, null]]);
      // Alf's Kemi lesson is no post's here: the hours are the share's alone.
      const hours = (teachers: typeof report, userId: string) => teachers.get(userId)?.annual.assignedHoursPerYear ?? 0;
      const whole = hours(plainReport, bea);
      assert.ok(whole > 0, 'Bea is charged for the share without the rows');
      assert.ok(Math.abs(hours(report, alf) + hours(report, bea) - whole) < 0.2, `${hours(report, alf)} + ${hours(report, bea)} is not ${whole}`);
      assert.equal(hours(report, lead), hours(plainReport, lead), 'the lead did not change');
    });

    await check('(ag-c) Att lägga’s one brick is the lead’s with the rows, and Bea’s without', async () => {
      assert.deepEqual(plainBricks, [bea]);
      assert.deepEqual(await bricksOf(), [lead]);
    });

    await check('(ag-d) Generera sends the one lesson with the lead, and with Bea without the rows; the fixed lessons keep their rows’ teachers', async () => {
      // The engine is handed anonymous ids, new for each preparation, so they are compared within one payload. Bea is the Friday teacher with one lesson.
      const read = (payload: Awaited<ReturnType<typeof prepared>>) => {
        const fixed = payload.fixedLessons!;
        assert.equal(fixed.length, 3);
        const count = (teacherId: string | null) => fixed.filter((lesson) => lesson.teacherId === teacherId).length;
        const beas = fixed.find((lesson) => count(lesson.teacherId) === 1)!;
        const alfs = fixed.filter((lesson) => count(lesson.teacherId) === 2);
        assert.equal(alfs.length, 2, 'Alf has two Friday lessons: the Matematik before the date and the Kemi from it');
        assert.equal(new Set(alfs.map((lesson) => lesson.studentGroupId)).size, 2);
        assert.equal(payload.requirements.length, 1, 'one lesson of the post is left, with the rows and without');
        assert.equal(payload.requirements[0]!.lessonsPerWeek, 1);
        return { sent: payload.requirements[0]!.teacherId, bea: beas.teacherId };
      };
      const without = read(plainPayload);
      assert.equal(without.sent, without.bea, 'without the rows the lesson sent is Bea’s, whose lesson stands');
      const withRows = read(await prepared());
      assert.notEqual(withRows.sent, withRows.bea, 'with the rows it is the lead’s');
    });

    await check('(ag-e) Håll resten holds both halves with the rows, and lets the earlier one go without', async () => {
      await owner.query(`UPDATE "MasterLessons" SET "isLocked" = false, "isGenerated" = true WHERE "academicYearId" = $1`, [w.year]);
      const withRows = await held();
      assert.ok(withRows.has(before) && withRows.has(after), 'both halves are held');
      await dropRows();
      const without = await held();
      assert.ok(!without.has(before), 'the half before the date is nobody’s the post names');
    });

    await check('(ag-f) a handed-over post split into halves by term keeps its history: the same hours for each teacher, over the new posts', async () => {
      const kemi = w.subjectId.get('Kemi')!;
      const source = (
        await owner.query<{ id: string }>(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 2, 60, 'ALL_WEEKS'::"LessonRecurrence", date_trunc('milliseconds', now())) RETURNING id`,
          // Stamped as Prisma stamps it: the split removes the post only as it read it, to the millisecond.
          [w.school, w.year, kemi, w.classId.get('7B'), bea],
        )
      ).rows[0]!.id;
      await api.withRls(w.caller, async (tx) => {
        const run = await tx.teacherHandover.create({
          data: { schoolId: w.school, academicYearId: w.year, fromTeacherId: alf, toTeacherId: bea, fromDate: new Date(FROM), status: 'DONE', finishedAt: new Date() },
        });
        await tx.teacherHandoverPost.create({
          data: { schoolId: w.school, handoverId: run.id, requirementId: source, fromDate: new Date(FROM), fromTeacherId: alf, toTeacherId: bea, beforeTeacherId: alf },
        });
      });
      const hoursFor = async (ids: ReadonlySet<string>) => {
        const report = await reportOf();
        return [alf, bea].map((userId) => (report.get(userId)?.assignments ?? []).filter((assignment) => ids.has(assignment.requirementId)).reduce((sum, assignment) => sum + assignment.hoursPerYear, 0));
      };
      const [alfBefore, beaBefore] = (await hoursFor(new Set([source]))) as [number, number];
      assert.ok(alfBefore > 0 && beaBefore > 0, `both had a part of the post: ${alfBefore} and ${beaBefore}`);

      const made = await new TermHalvesService(api).split(source, { subjects: [{ subjectId: kemi, teacherId: bea }], springStartDate: '2027-01-11' }, w.caller);
      const posts = new Set(made.requirements.map((requirement) => requirement.id));
      assert.equal(posts.size, 2);
      const [alfAfter, beaAfter] = (await hoursFor(posts)) as [number, number];
      assert.ok(Math.abs(alfAfter - alfBefore) < 0.2 && Math.abs(beaAfter - beaBefore) < 0.2, `Alf ${alfBefore} → ${alfAfter}, Bea ${beaBefore} → ${beaAfter}`);
      const carried = (await owner.query<{ posts: string }>(`SELECT count(*) AS posts FROM "TeacherHandoverPosts" WHERE "requirementId" = ANY($1)`, [[...posts]])).rows[0]!.posts;
      assert.equal(carried, '2');
    });
  } finally {
    await cleanup();
  }
}

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.$connect();
  let failed = 0;
  const check: Check = async (label, body) => {
    try {
      await body();
      console.log(`ok    ${label}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL  ${label}\n${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  };
  try {
    await agarbyteChecks(owner, api, check);
  } finally {
    await owner.end();
    await api.$disconnect();
  }
  if (failed > 0) process.exit(1);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
