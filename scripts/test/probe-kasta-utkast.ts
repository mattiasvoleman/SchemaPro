/**
 * Kasta utkast skriver tillbaka det publicerade med mängdsatser (E9, "Kasta utkast går inte efter en Generera") against a real database, as the API role under RLS.
 *
 *   WORLDS=500 SEED=1 SCALE=12 \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-kasta-utkast.ts
 *
 * `DraftService.discard` used to put the published snapshot's lessons back with an upsert, two deletes and up to two inserts for each lesson and an UPDATE for each calendar row
 * recorded for a lesson the draft had deleted: 12 classes that had been made again were 7 716 statements and ran out the transaction's 60 s. It now sends a fixed number
 * (draft-discard.ts).
 *
 *   (kd) the same on random worlds: the old way (legacy-draft-discard.ts, a copy of it as it was) and the new one are run on the same world, each in a transaction that is rolled
 *        back, and what they leave is compared row by row: MasterLessons (every column but the clocks, and whether the row was written after the call), their extra groups and named
 *        pupils, CalendarLessons (the lesson a row belongs to, whether it was written), PublicationPendingRemovals, the safety version and the change log row (but for its id),
 *        and the SS12000 trail (every row of Ss12000EntityVersions and Ss12000Tombstones, and whether it was written in the transaction), and the answer. A world is a school
 *        of 18 to 30 weekly lessons (extra groups, named pupils, exemptions, a parked one, a locked one, a placed one, a recurrence, a lesson with a teacher or none), published
 *        and put in Utkast, and a draft made of it: some lessons deleted (their calendar rows are recorded for the next publication), some changed (day, clock, room, teacher,
 *        parked, exemption), some added, their extra groups and pupils changed, and now and then the whole draft made again with other ids (every row recorded);
 *   (ks) the number of statements of the real `DraftService.discard` does not depend on the number of lessons: a school of SCALE classes (comma-separated, default 12) made again
 *        (every published row recorded) is put back in a few dozen statements and two for each 500 recorded rows, all its rows relinked, nothing left pending;
 *   (kc) the rows of every school that is not this probe's are the ones they were: a probe that commits touches its own schools' rows only, and says so (and, when it did not,
 *        which table of which school moved: others-hold.ts).
 *
 * Its own schools (slug probe-kasta-*), swept whole after and before. The rows are in 2096, so every one of them lies ahead of the clock.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { loadavg } from 'node:os';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { todayInZone } from '../../src/common/utils/time';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { putPublishedMastersBack } from '../../src/publication/draft-discard';
import { DraftService } from '../../src/publication/draft.service';
import { effectiveSegments } from '../../src/publication/publication-validity';
import { enterGrundschemaWrite, enterPublication } from '../../src/publication/publish-mode';
import { readPublishedMasters, snapshotFor, snapshotRanges } from '../../src/publication/published-grundschema';
import { putPublishedMastersBackLegacy } from './legacy-draft-discard';
import { othersHold as othersHoldOf, othersMoved } from './others-hold';

const MARKER = 'probe-kasta';
const TZ = 'Europe/Stockholm';
const WORLDS = Number(process.env['WORLDS'] ?? '150');
const SEED = Number(process.env['SEED'] ?? '1');
const SCALE = (process.env['SCALE'] ?? '12').split(',').filter(Boolean).map(Number);
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

/** mulberry32: the worlds are the same for the same seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    /** A uuid that is the same for the same draws: a row two runs of one world must both create has one id. */
    uuid: (): string => {
      const hex = Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16)).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    },
  };
}
type Rng = ReturnType<typeof rng>;

class RolledBack extends Error {}

const clock = (hour: number) => new Date(Date.UTC(1970, 0, 1, hour, 0));

/** The statements the client sends while `body` runs, counted at the driver, with how long each took. */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[]; seconds: number; took: Array<{ text: string; ms: number }> }> {
  const sent: string[] = [];
  const took: Array<{ text: string; ms: number }> = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    const short = String(text).replace(/\s+/g, ' ').trim().slice(0, 90);
    sent.push(short);
    const started = performance.now();
    const answer = query.apply(this, args);
    if (answer instanceof Promise) {
      const finish = () => took.push({ text: short, ms: performance.now() - started });
      void answer.then(finish, finish);
    }
    return answer;
  };
  const started = performance.now();
  try {
    return { result: await body(), sent, seconds: (performance.now() - started) / 1000, took };
  } finally {
    prototype.query = query;
  }
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as never);
  const versions = new ScheduleVersionsService(api, notifications);
  const drafts = new DraftService(api, new CalendarService(api), versions, { notifyMasterTimetableChanged: () => undefined } as never);
  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  /** What the other schools hold of the tables this probe writes: a probe that commits may touch its own schools' rows only, and says so. */
  const othersHold = () =>
    othersHoldOf(owner, MARKER, [
      { table: 'MasterLessons', key: `x."id"::text` },
      { table: 'MasterLessonGroups', key: `x."id"::text` },
      { table: 'MasterLessonStudents', key: `x."id"::text` },
      { table: 'CalendarLessons', key: `x."id"::text || ' of lesson ' || coalesce(x."masterLessonId"::text, 'none')` },
      { table: 'PublicationPendingRemovals', key: `x."calendarLessonId"::text` },
    ]);
  const othersBefore = await othersHold();
  let failures = 0;
  const check = async (label: string, body: () => Promise<void>) => {
    try {
      await body();
      console.log(`ok   ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  };

  try {
    // ---- the school of the random worlds
    const slug = `${MARKER}-w`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: TZ } });
    const S = school.id;
    const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT') =>
      owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: key, lastName: 'Kasta', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
    const admin = await person('Admin', 'SCHOOL_ADMIN');
    const teachers = (await Promise.all(['T1', 'T2', 'T3', 'T4', 'T5'].map((key) => person(key, 'TEACHER')))).map((user) => user.id);
    const pupils = (await Promise.all(['E1', 'E2', 'E3', 'E4', 'E5', 'E6'].map((key) => person(key, 'STUDENT')))).map((user) => user.id);
    const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: new Date('2096-08-13'), endDate: new Date('2097-06-11'), gradeNumbering: 'NIOARIG', isActive: true } });
    const Y = year.id;
    const groups = await Promise.all(
      [1, 2, 3, 4].map(async (n) => (await owner.studentGroup.create({ data: { schoolId: S, academicYearId: Y, name: `${slug} ${n}`, kind: n === 4 ? 'TEACHING_GROUP' : 'CLASS', ...(n === 4 ? {} : { gradeLevel: 6 + n }) } })).id),
    );
    const subjects = await Promise.all([1, 2, 3].map(async (n) => (await owner.subject.create({ data: { schoolId: S, name: `${slug} ämne ${n}` } })).id));
    const rooms = await Promise.all([1, 2, 3].map(async (n) => (await owner.room.create({ data: { schoolId: S, name: `${slug} sal ${n}`, capacity: 30 } })).id));
    const adminUser: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };

    const addDays = (date: string, days: number): string => {
      const d = new Date(`${date}T00:00:00.000Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };

    // 18 to 30 weekly lessons of every kind, and their calendar rows for six weeks (the rows of a published year, recorded when a lesson goes in Utkast).
    const built = rng(SEED);
    const lessonCount = built.int(18, 30);
    // A teacher, a room and a class are held once at a time (the trigger of 20270331090000, D1): a lesson takes only what is free at its hour, and goes without the rest.
    const held = new Set<string>();
    for (let index = 0; index < lessonCount; index += 1) {
      const dayOfWeek = built.int(1, 5);
      const hour = built.int(8, 15);
      const masterId = randomUUID();
      const exemptFrom = built.chance(0.12) ? built.pick([['LUNCH'], ['FRAME'], ['FRAME', 'LUNCH']]) : [];
      const recurrence = built.chance(0.8) ? ('ALL_WEEKS' as const) : built.pick(['ODD_WEEKS', 'EVEN_WEEKS'] as const);
      const free = (kind: string, id: string | null): string | null => (id !== null && !held.has(`${kind}:${id}:${dayOfWeek}:${hour}`) ? id : null);
      const teacherId = free('T', built.chance(0.9) ? built.pick(teachers) : null);
      const roomId = free('R', built.chance(0.8) ? built.pick(rooms) : null);
      const subjectId = built.pick(subjects);
      const studentGroupId = built.pick(groups.slice(0, 3));
      const coTeacherId = free('T', built.chance(0.15) ? built.pick(teachers) : null);
      if (free('G', studentGroupId) === null) continue;
      const extraGroup = built.chance(0.25) && free('G', groups[3]!) !== null;
      for (const [kind, id] of [['T', teacherId], ['T', coTeacherId], ['R', roomId], ['G', studentGroupId], ['G', extraGroup ? groups[3]! : null]] as const) if (id !== null) held.add(`${kind}:${id}:${dayOfWeek}:${hour}`);
      await owner.masterLesson.create({
        data: {
          id: masterId, schoolId: S, academicYearId: Y, subjectId, studentGroupId, teacherId, roomId,
          coTeacherId, dayOfWeek, startTime: clock(hour), endTime: clock(hour + 1), recurrence,
          startDate: built.chance(0.1) ? new Date('2096-09-03') : null, endDate: built.chance(0.1) ? new Date('2097-03-01') : null,
          isLocked: built.chance(0.1), isGenerated: built.chance(0.5), isParked: built.chance(0.06), fromPlacement: built.chance(0.05), exemptFrom: exemptFrom as never,
        },
      });
      if (extraGroup) await owner.masterLessonGroup.create({ data: { schoolId: S, masterLessonId: masterId, studentGroupId: groups[3]! } });
      if (built.chance(0.15)) await owner.masterLessonStudent.createMany({ data: pupils.slice(0, built.int(1, 3)).map((studentId) => ({ schoolId: S, masterLessonId: masterId, studentId })) });
      for (let week = 0; week < 6; week += 1) {
        const date = addDays('2096-08-13', 7 * week + (dayOfWeek - 1));
        const startsAt = new Date(`${date}T${String(hour - 2).padStart(2, '0')}:00:00.000Z`);
        const row = await owner.calendarLesson.create({
          data: { schoolId: S, masterLessonId: masterId, subjectId: subjects[0]!, studentGroupId: groups[0]!, roomId, date: new Date(`${date}T00:00:00.000Z`), startsAt, endsAt: new Date(startsAt.getTime() + 3600_000), status: 'SCHEDULED' },
        });
        if (teacherId) await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: row.id, teacherId, role: 'LEAD' } });
        // what hangs on a published row, and must be where it was when the row is relinked: a register on some rows, a log on some
        if (built.chance(0.2)) await owner.attendanceRecord.create({ data: { schoolId: S, calendarLessonId: row.id, studentId: pupils[0]!, status: 'PRESENT' } });
        if (built.chance(0.2)) await owner.lessonLog.create({ data: { schoolId: S, calendarLessonId: row.id, topic: 'tema' } });
      }
    }
    // The school goes to Utkast: the BASELINE publication is the snapshot every world puts back.
    await new DirectReachService(api).acknowledge(adminUser);
    await drafts.switchMode('DRAFT', adminUser);

    /** The draft: what some admin did to the lessons since the publication. The same draws, the same ids, for the old way and the new. */
    async function makeDraft(tx: PrismaClient, r: Rng): Promise<void> {
      await enterGrundschemaWrite(tx, S);
      const masters = await tx.masterLesson.findMany({ where: { academicYearId: Y }, orderBy: { id: 'asc' } });
      const randomFields = () => ({
        subjectId: r.pick(subjects), studentGroupId: r.pick(groups.slice(0, 3)), teacherId: r.chance(0.85) ? r.pick(teachers) : null, roomId: r.chance(0.8) ? r.pick(rooms) : null,
        dayOfWeek: r.int(1, 5), startTime: clock(r.int(8, 15)),
      });
      if (r.chance(0.2)) {
        // Generera again: every lesson is a new one, under a new id, and every calendar row the old ones had is recorded.
        await tx.masterLesson.deleteMany({ where: { academicYearId: Y } });
        const made = masters.map(() => ({ id: r.uuid(), ...randomFields() }));
        await tx.masterLesson.createMany({
          data: made.map((entry) => ({ schoolId: S, academicYearId: Y, ...entry, endTime: new Date(entry.startTime.getTime() + 3600_000), isGenerated: true })),
        });
        return;
      }
      for (const master of masters) {
        if (r.chance(0.15)) {
          await tx.masterLesson.delete({ where: { id: master.id } });
          continue;
        }
        if (master.exemptFrom.length > 0 && r.chance(0.4)) {
          // An edit that moves the lesson and keeps its exemption on purpose (the writer says so): the draft then holds the published exemption on another time, which
          // the trigger would end on the way back unless the discard says it is its own write too.
          const fields = randomFields();
          await tx.$executeRaw`SELECT set_config('app.keep_exemptions', 'on', true)`;
          await tx.masterLesson.update({ where: { id: master.id }, data: { dayOfWeek: fields.dayOfWeek, startTime: fields.startTime, endTime: new Date(fields.startTime.getTime() + 3600_000) } });
          await tx.$executeRaw`SELECT set_config('app.keep_exemptions', 'off', true)`;
          continue;
        }
        if (r.chance(0.3)) {
          const fields = randomFields();
          await tx.masterLesson.update({
            where: { id: master.id },
            data: { ...(r.chance(0.5) ? { teacherId: fields.teacherId } : {}), ...(r.chance(0.5) ? { roomId: fields.roomId } : {}), ...(r.chance(0.4) ? { dayOfWeek: fields.dayOfWeek } : {}), ...(r.chance(0.4) ? { startTime: fields.startTime, endTime: new Date(fields.startTime.getTime() + 3600_000) } : {}), ...(r.chance(0.2) ? { isParked: !master.isParked } : {}), ...(r.chance(0.2) ? { exemptFrom: r.pick([[], ['LUNCH'], ['FRAME', 'LUNCH']]) as never } : {}) },
          });
        }
        if (r.chance(0.2)) {
          await tx.masterLessonGroup.deleteMany({ where: { masterLessonId: master.id } });
          if (r.chance(0.6)) await tx.masterLessonGroup.create({ data: { schoolId: S, masterLessonId: master.id, studentGroupId: r.pick(groups) } });
        }
        if (r.chance(0.15)) {
          await tx.masterLessonStudent.deleteMany({ where: { masterLessonId: master.id } });
          if (r.chance(0.6)) await tx.masterLessonStudent.createMany({ data: pupils.slice(0, r.int(1, 3)).map((studentId) => ({ schoolId: S, masterLessonId: master.id, studentId })) });
        }
      }
      for (let added = r.int(0, 3); added > 0; added -= 1) {
        const id = r.uuid();
        const fields = randomFields();
        await tx.masterLesson.create({ data: { id, schoolId: S, academicYearId: Y, ...fields, endTime: new Date(fields.startTime.getTime() + 3600_000) } });
        if (r.chance(0.4)) await tx.masterLessonGroup.create({ data: { schoolId: S, masterLessonId: id, studentGroupId: groups[3]! } });
      }
    }

    /** What the school holds after a run: every row of the tables the discard writes or that follow from them, but for ids made by the database and clocks. */
    async function dump(tx: PrismaClient, since: Date): Promise<unknown> {
      const at = since.toISOString();
      // The SS12000 trail is the service's to read (its two tables have a policy for the service reader only): an admin's claims see no row of it, and a comparison of
      // nothing with nothing proves nothing. The transaction says it is reading for its school, as the SS12000 service does (app.service_school_id).
      await tx.$executeRaw`SELECT set_config('app.service_school_id', ${S}, true)`;
      return JSON.parse(
        JSON.stringify({
          masters: await tx.$queryRaw`SELECT "id", "subjectId", "studentGroupId", "teacherId", "coTeacherId", "roomId", "dayOfWeek", "startTime"::text AS "startTime", "endTime"::text AS "endTime", "isLocked", "isGenerated", "fromPlacement", "exemptFrom", "isParked", "recurrence"::text AS "recurrence", "startDate"::text AS "startDate", "endDate"::text AS "endDate", ("updatedAt" >= ${at}::timestamptz) AS "written" FROM "MasterLessons" WHERE "schoolId" = ${S}::uuid ORDER BY "id"`,
          groups: await tx.$queryRaw`SELECT "masterLessonId", "studentGroupId" FROM "MasterLessonGroups" WHERE "schoolId" = ${S}::uuid ORDER BY "masterLessonId", "studentGroupId"`,
          students: await tx.$queryRaw`SELECT "masterLessonId", "studentId" FROM "MasterLessonStudents" WHERE "schoolId" = ${S}::uuid ORDER BY "masterLessonId", "studentId"`,
          calendar: await tx.$queryRaw`SELECT "id", "masterLessonId", "date"::text AS "date", "status"::text AS "status", "roomId", ("updatedAt" >= ${at}::timestamptz) AS "written" FROM "CalendarLessons" WHERE "schoolId" = ${S}::uuid ORDER BY "id"`,
          children: await tx.$queryRaw`SELECT 'register' AS t, "calendarLessonId", "studentId"::text AS k, "status"::text AS v FROM "AttendanceRecords" WHERE "schoolId" = ${S}::uuid UNION ALL SELECT 'log', "calendarLessonId", "topic", "homework" FROM "LessonLogs" WHERE "schoolId" = ${S}::uuid UNION ALL SELECT 'teacher', "calendarLessonId", "teacherId"::text, "role"::text FROM "CalendarLessonTeachers" WHERE "schoolId" = ${S}::uuid ORDER BY 1, 2, 3`,
          pending: await tx.$queryRaw`SELECT "calendarLessonId", "masterLessonId", "academicYearId", "reconcilable" FROM "PublicationPendingRemovals" WHERE "schoolId" = ${S}::uuid ORDER BY "calendarLessonId"`,
          versions: await tx.$queryRaw`SELECT "name", "lessonCount", "lessons" FROM "ScheduleVersions" WHERE "schoolId" = ${S}::uuid AND "createdAt" = now() ORDER BY "name"`,
          log: await tx.$queryRaw`SELECT "action"::text AS "action", ("after" - 'safetyVersionId') AS "after" FROM "ScheduleChangeLogs" WHERE "schoolId" = ${S}::uuid AND "createdAt" = now() ORDER BY "action"`,
          ssVersions: await tx.$queryRaw`SELECT resource, "entityId", ("xid" = pg_current_xact_id()) AS "touched" FROM "Ss12000EntityVersions" WHERE "schoolId" = ${S}::uuid ORDER BY resource, "entityId"`,
          ssTombstones: await tx.$queryRaw`SELECT resource, "emittedId", ("xid" = pg_current_xact_id()) AS "touched" FROM "Ss12000Tombstones" WHERE "schoolId" = ${S}::uuid ORDER BY resource, "emittedId"`,
        }),
      );
    }

    /** The steps of `DraftService.discard` around the part that is under test, with `putBack` as that part. */
    async function discardWith(
      tx: PrismaClient,
      putBack: typeof putPublishedMastersBack,
      own: { schoolId: string; yearId: string; user: AuthenticatedUser } = { schoolId: S, yearId: Y, user: adminUser },
    ): Promise<{ restored: number; removed: number }> {
      const mode = await enterPublication(tx, own.schoolId);
      assert.equal(mode, 'DRAFT');
      const today = todayInZone(TZ).toISOString().slice(0, 10);
      const publicationId = snapshotFor(effectiveSegments(await snapshotRanges(tx, own.yearId)), today);
      assert.ok(publicationId, 'the school has a publication');
      const safety = await versions.snapshotInTransaction(tx, own.yearId, 'Före kasserat utkast', own.user);
      const published = await readPublishedMasters(tx, publicationId);
      const { removed } = await putBack(tx, { schoolId: own.schoolId, academicYearId: own.yearId, published });
      await tx.scheduleChangeLog.create({
        data: { schoolId: own.schoolId, academicYearId: own.yearId, actorId: own.user.userId ?? null, action: 'RESTORE', after: { discardedDraft: true, publicationId, restoredLessons: published.length, safetyVersionId: safety.id } },
      });
      return { restored: published.length, removed };
    }

    const runWorld = async (seed: number, putBack: typeof putPublishedMastersBack) => {
      let outcome: { answer: unknown; after: unknown; statements: number } | undefined;
      try {
        await api.withRls(adminUser, async (tx) => {
          await makeDraft(tx, rng(seed));
          const since = new Date();
          const run = await statementsDuring(() => discardWith(tx, putBack));
          outcome = { answer: run.result, after: await dump(tx, since), statements: run.sent.length };
          throw new RolledBack();
        });
      } catch (error) {
        if (!(error instanceof RolledBack)) throw error;
      }
      return outcome!;
    };

    await check(`(kd) ${WORLDS} random worlds: the same rows, the same trail and the same answer, put back the old way and the new`, async () => {
      let reached = 0;
      let traced = 0;
      let kept = 0;
      let recorded = 0;
      let relinked = 0;
      for (let index = 0; index < WORLDS; index += 1) {
        const seed = SEED * 100_000 + index;
        const old = await runWorld(seed, putPublishedMastersBackLegacy);
        const now = await runWorld(seed, putPublishedMastersBack);
        assert.deepEqual(now.answer, old.answer, `seed ${seed}: the answer`);
        assert.deepEqual(now.after, old.after, `seed ${seed}: the school's rows and trail`);
        const after = now.after as { masters: unknown[]; pending: unknown[]; calendar: Array<{ masterLessonId: string | null; written: boolean }>; ssVersions: unknown[]; ssTombstones: unknown[] };
        traced += after.ssVersions.length + after.ssTombstones.length;
        kept += (after as unknown as { children: unknown[] }).children.length;
        reached += after.masters.length > 0 ? 1 : 0;
        recorded += after.pending.length;
        relinked += after.calendar.filter((row) => row.written).length;
      }
      assert.ok(reached === WORLDS, 'every world has lessons to compare');
      assert.ok(relinked > WORLDS, `the worlds relink calendar rows (${relinked} in all): the comparison is of something`);
      assert.ok(kept > WORLDS, `registers, logs and teachers of the rows are compared (${kept} in all)`);
      assert.ok(traced > WORLDS, `the SS12000 trail is read (${traced} rows of versions and tombstones in all): the comparison of it is of something`);
      console.log(`        (kd) ${WORLDS} worlds; ${relinked} calendar rows relinked in all; ${recorded} still recorded after (other years' lessons: none)`);
    });

    // ---- (ks): the real service, a school of K classes made again
    for (const K of SCALE) {
      await check(`(ks) K=${K}: the real DraftService.discard of a school made again is a fixed number of statements, and puts every row back`, async () => {
        const slugK = `${MARKER}-k${K}`;
        const sql = (text: string) => owner.$executeRawUnsafe(text);
        const schoolK = await owner.school.create({ data: { name: slugK, slug: slugK, timezone: TZ } });
        const T = schoolK.id;
        const adminK = await owner.user.create({ data: { schoolId: T, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'Admin', lastName: 'K', email: `admin-${slugK}@probe.example.com`, adminProfile: 'FULL' } });
        const yearK = await owner.academicYear.create({ data: { schoolId: T, name: slugK, startDate: new Date('2096-08-13'), endDate: new Date('2097-06-11'), gradeNumbering: 'NIOARIG', isActive: true } });
        const U = yearK.id;
        await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${T}','${U}','K'||g,'CLASS',1+((g-1)%9),now() FROM generate_series(1,${K}) g`);
        await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") SELECT gen_random_uuid(),'${T}','Ä'||g,now() FROM generate_series(1,10) g`);
        await sql(`INSERT INTO "Rooms" ("id","schoolId","name","updatedAt") SELECT gen_random_uuid(),'${T}','S'||g,now() FROM generate_series(1,${K}) g`);
        await sql(
          `INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${T}',gen_random_uuid(),'TEACHER','L'||g,'K','l'||g||'-${slugK}@probe.example.com',now() FROM generate_series(1,${2 * K}) g`,
        );
        // 25 lessons a week for each class (5 days x 5 hours) and a calendar row for each of the 43 weeks.
        await sql(`
          INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","roomId","dayOfWeek","startTime","endTime","updatedAt")
          SELECT gen_random_uuid(),'${T}','${U}',
                 (SELECT "id" FROM "Subjects" WHERE "schoolId"='${T}' AND "name"='Ä'||(1+((k.n + d + h) % 10))), k."id",
                 (SELECT "id" FROM "Users" WHERE "schoolId"='${T}' AND "role"='TEACHER' AND "firstName"='L'||(1+((k.n*5 + d*5 + h) % ${2 * K}))),
                 (SELECT "id" FROM "Rooms" WHERE "schoolId"='${T}' AND "name"='S'||k.n), d, make_time(7+h,0,0), make_time(8+h,0,0), now()
            FROM (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${T}') k, generate_series(1,5) d, generate_series(1,5) h`);
        await sql(`
          INSERT INTO "CalendarLessons" ("id","schoolId","masterLessonId","subjectId","studentGroupId","roomId","date","startsAt","endsAt","status","updatedAt")
          SELECT gen_random_uuid(),'${T}',m."id",m."subjectId",m."studentGroupId",m."roomId",d::date,
                 ((d::date + m."startTime") AT TIME ZONE 'Europe/Stockholm'), ((d::date + m."endTime") AT TIME ZONE 'Europe/Stockholm'), 'SCHEDULED', now()
            FROM "MasterLessons" m, generate_series('2096-08-13'::date, '2097-06-11'::date, '1 day') d
           WHERE m."schoolId"='${T}' AND extract(isodow FROM d) = m."dayOfWeek"`);
        const adminKUser: AuthenticatedUser = { authId: adminK.authId, userId: adminK.id, schoolId: T, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
        await new DirectReachService(api).acknowledge(adminKUser);
        await drafts.switchMode('DRAFT', adminKUser);
        const masters = 25 * K;
        // Generera again: every lesson a new one under a new id, and every calendar row recorded for the next publication.
        await owner.$transaction(
          async (tx) => {
            await tx.$executeRawUnsafe(`CREATE TEMP TABLE scale_map ON COMMIT DROP AS SELECT "id" AS "old", gen_random_uuid() AS "new" FROM "MasterLessons" WHERE "schoolId"='${T}'`);
            await tx.$executeRawUnsafe(`INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","roomId","dayOfWeek","startTime","endTime","updatedAt")
              SELECT x."new",m."schoolId",m."academicYearId",m."subjectId",m."studentGroupId",m."teacherId",m."roomId",m."dayOfWeek",m."startTime",m."endTime",now() FROM "MasterLessons" m JOIN scale_map x ON x."old"=m."id"`);
            await tx.$executeRawUnsafe(`DELETE FROM "MasterLessons" WHERE "id" IN (SELECT "old" FROM scale_map)`);
          },
          { timeout: 600_000 },
        );
        const [recordedBefore] = await owner.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "PublicationPendingRemovals" WHERE "schoolId" = '${T}'`);
        assert.ok(Number(recordedBefore!.n) > 40 * masters, `every published row is recorded (${recordedBefore!.n})`);
        let legacy = '';
        if (process.env['LEGACY'] && K <= 12) {
          // What the old way sends for the same school, in a transaction rolled back (given the time it takes: LEGACY=1 for a K that is not large).
          let sentLegacy = 0;
          const startedLegacy = performance.now();
          try {
            await api.withRls(
              adminKUser,
              async (tx) => {
                sentLegacy = (await statementsDuring(() => discardWith(tx, putPublishedMastersBackLegacy, { schoolId: T, yearId: U, user: adminKUser }))).sent.length;
                throw new RolledBack();
              },
              { timeoutMs: 1_800_000 },
            );
          } catch (error) {
            if (!(error instanceof RolledBack)) throw error;
          }
          legacy = `; the old way: ${sentLegacy} statements (${(sentLegacy * 0.017).toFixed(0)} s at 17 ms, ${(sentLegacy * 0.02).toFixed(0)} s at 20 ms; ${((performance.now() - startedLegacy) / 1000).toFixed(0)} s here)`;
        }
        const run = await statementsDuring(() => drafts.discard(U, adminKUser));
        console.log(`        (ks) K=${K}: ${run.result.restored} lessons put back, ${recordedBefore!.n} rows recorded, ${run.sent.length} statements, ${run.seconds.toFixed(1)} s here at load ${loadavg().map((n) => n.toFixed(0)).join('/')} (${(run.sent.length * 0.017).toFixed(1)} s at 17 ms, ${(run.sent.length * 0.02).toFixed(1)} s at 20 ms for the statements alone)${legacy}`);
        if (process.env['SLOW']) {
          const slowest = [...run.took].sort((a, b) => b.ms - a.ms).slice(0, 8).map((entry) => `${(entry.ms / 1000).toFixed(1)} s  ${entry.text}`);
          console.log(`        (ks) K=${K}: the slowest statements:\n          ${slowest.join('\n          ')}`);
        }
        assert.equal(run.result.restored, masters);
        // Thirty-odd statements and, for the recorded rows, a relink and a delete of the records for each 500 of them (the SS12000 triggers of the calendar are quadratic in the
        // rows of a statement): nothing for each lesson, and 250 times fewer than one for each row.
        const bound = 45 + 2 * Math.ceil(Number(recordedBefore!.n) / 500);
        assert.ok(run.sent.length <= bound, `a fixed number of statements, not one for each lesson or row: ${run.sent.length} (at most ${bound})`);
        const [after] = await owner.$queryRawUnsafe<Array<{ unlinked: bigint; pending: bigint; masters: bigint }>>(
          `SELECT (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId" = '${T}' AND "masterLessonId" IS NULL) AS unlinked,
                  (SELECT count(*) FROM "PublicationPendingRemovals" WHERE "schoolId" = '${T}') AS pending,
                  (SELECT count(*) FROM "MasterLessons" WHERE "schoolId" = '${T}') AS masters`,
        );
        assert.deepEqual([Number(after!.unlinked), Number(after!.pending), Number(after!.masters)], [0, 0, masters], 'every row relinked, nothing pending, the snapshot back');
        await owner.school.delete({ where: { id: T } });
      });
    }
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    // The schools that are not this probe's hold what they held (the probe commits its own schools' rows only).
    const moved = othersMoved(othersBefore, await othersHold());
    if (moved.length > 0) {
      failures += 1;
      console.error(`FAIL (kc) the rows of the schools that are not this probe's changed while it ran:\n     ${moved.join('\n     ')}`);
    } else {
      console.log("ok   (kc) the rows of the schools that are not this probe's are the ones they were");
    }
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nkasta utkast probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
