/**
 * Återställ en version skriver lektionerna med mängdsatser (E9) against a real database, as the API role under RLS.
 *
 *   WORLDS=300 SEED=1 SCALE=12 \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-aterstall-skrivningar.ts
 *
 * A restore wrote each lesson that differed with an `update` of its own and each that only the version had with a `create`: 1 500 statements for a year of 60 classes that had
 * moved, some 25 s of the transaction's 60 in round trips alone. It now writes the lessons that differ with one statement and makes the new ones with one for the lessons and one
 * for each kind of child (ScheduleVersionsService.writeOver and makeLessons).
 *
 *   (rd) the same on random worlds, in Direkt and in Utkast: the old way (legacy-restore-writes.ts, a copy of it as it was) and the new one are run on the same world, each in a
 *        transaction that is rolled back, and what they leave is compared row by row: MasterLessons (every column but the id of a new lesson and the clocks, and whether the row was
 *        written after the call) with their extra classes and named pupils, the calendar's rows, teachers, registers and logs, PublicationPendingRemovals, the notices, the safety
 *        version, the change log row, the SS12000 trail and the answer, or the refusal. A world is the version's school edited: lessons moved, handed over, parked, locked,
 *        exempted, given weeks and dates, deleted, added, their extra classes and pupils changed, the whole year made again with other ids, or a room the version holds removed;
 *   (rs) the statements of the real restore do not grow with the lessons: a school of SCALE classes (comma-separated, default 12) whose lessons have all moved is restored with a
 *        few dozen statements (and a notice for each class), and so is one whose version holds only lessons the year no longer has;
 *   (rk) the rows of every school that is not this probe's are the ones they were (and, when they are not, which table of which school moved: others-hold.ts).
 *
 * Its own schools (slug probe-aterstall-skriv-*), swept whole after and before. The rows are in 2096, so every one of them lies ahead of the clock.
 */
import { lessonExclusionOf } from '../../src/calendar/lesson-exclusion';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { lockYearForRegeneration, SCHEDULE_BUSY } from '../../src/optimization/regeneration-lock';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { enterGrundschemaWrite } from '../../src/publication/publish-mode';
import { writeVersionLessonsLegacy } from './legacy-restore-writes';
import { othersHold as othersHoldOf, othersMoved } from './others-hold';

const MARKER = 'probe-aterstall-skriv';
const TZ = 'Europe/Stockholm';
const WORLDS = Number(process.env['WORLDS'] ?? '60');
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
    uuid: (): string => {
      const hex = Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16)).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    },
  };
}
type Rng = ReturnType<typeof rng>;

class RolledBack extends Error {}

const clock = (hour: number) => new Date(Date.UTC(1970, 0, 1, hour, 0));

/** The statements the client sends while `body` runs, counted at the driver. */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[]; seconds: number }> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, 90));
    return query.apply(this, args);
  };
  const started = performance.now();
  try {
    return { result: await body(), sent, seconds: (performance.now() - started) / 1000 };
  } finally {
    prototype.query = query;
  }
}

/** A refusal as the client is answered: a raw statement's key refusal (P2010, 23503 under it) is the one its model call's twin is (http-exception.filter.ts). */
function refusalOf(error: unknown): unknown {
  const known = error as { code?: string; meta?: { driverAdapterError?: { cause?: { originalCode?: string } } }; getStatus?: () => number; getResponse?: () => unknown };
  if (typeof known.getStatus === 'function') return { status: known.getStatus(), response: known.getResponse!() };
  if (known.code === 'P2003' || (known.code === 'P2010' && known.meta?.driverAdapterError?.cause?.originalCode === '23503')) return { refused: 'a key to a row that is not there' };
  throw error;
}

interface World {
  S: string;
  Y: string;
  versionId: string;
  admin: AuthenticatedUser;
  mode: 'DIRECT' | 'DRAFT';
  teachers: string[];
  pupils: string[];
  groups: string[];
  subjects: string[];
  rooms: string[];
}

type SetWrites = { writeVersionLessons: unknown; replaceWithVersion: (...args: unknown[]) => Promise<unknown> };

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as never);
  const versions = new ScheduleVersionsService(api, notifications);
  const legacy = new ScheduleVersionsService(api, notifications);
  (legacy as unknown as SetWrites).writeVersionLessons = writeVersionLessonsLegacy;
  const drafts = new DraftService(api, new CalendarService(api), versions, { notifyMasterTimetableChanged: () => undefined } as never);
  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  const othersHold = () =>
    othersHoldOf(owner, MARKER, [
      { table: 'MasterLessons', key: `x."id"::text` },
      { table: 'CalendarLessons', key: `x."id"::text` },
      { table: 'ScheduleVersions', key: `x."id"::text` },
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

  const addDays = (date: string, days: number): string => {
    const d = new Date(`${date}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  /** A school of 20 to 32 weekly lessons of every kind, with six weeks of rows, pupils in its classes, and a version of it; in Direkt, or in Utkast with the rows published. */
  async function build(mode: 'DIRECT' | 'DRAFT', seed: number): Promise<World> {
    const slug = `${MARKER}-${mode.toLowerCase()}`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: TZ } });
    const S = school.id;
    const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT') =>
      owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: key, lastName: 'Skriv', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
    const adminRow = await person('Admin', 'SCHOOL_ADMIN');
    const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    const teachers = (await Promise.all(['T1', 'T2', 'T3', 'T4', 'T5'].map((key) => person(key, 'TEACHER')))).map((user) => user.id);
    const pupils = (await Promise.all(['E1', 'E2', 'E3', 'E4', 'E5', 'E6'].map((key) => person(key, 'STUDENT')))).map((user) => user.id);
    const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: new Date('2096-08-13'), endDate: new Date('2097-06-11'), gradeNumbering: 'NIOARIG', isActive: true } });
    const Y = year.id;
    const groups = await Promise.all(
      [1, 2, 3, 4].map(async (n) => (await owner.studentGroup.create({ data: { schoolId: S, academicYearId: Y, name: `${slug} ${n}`, kind: n === 4 ? 'TEACHING_GROUP' : 'CLASS', ...(n === 4 ? {} : { gradeLevel: 6 + n }) } })).id),
    );
    for (const [index, pupil] of pupils.entries()) await owner.user.update({ where: { id: pupil }, data: { studentGroupId: groups[index % 3]! } });
    const subjects = await Promise.all([1, 2, 3].map(async (n) => (await owner.subject.create({ data: { schoolId: S, name: `${slug} ämne ${n}` } })).id));
    const rooms = await Promise.all([1, 2, 3, 4].map(async (n) => (await owner.room.create({ data: { schoolId: S, name: `${slug} sal ${n}`, capacity: 30 } })).id));

    const r = rng(seed);
    // A teacher, a room and a class are held once at a time (the rule of D1, 20270331090000), and the version saved of this world is written back by the restore under it: a lesson takes
    // only what is free at its hour, and goes without the rest.
    const held = new Set<string>();
    for (let count = r.int(20, 32); count > 0; count -= 1) {
      const dayOfWeek = r.int(1, 5);
      const hour = r.int(8, 15);
      const masterId = randomUUID();
      const free = (kind: string, id: string | null): string | null => (id !== null && !held.has(`${kind}:${id}:${dayOfWeek}:${hour}`) ? id : null);
      const teacherId = free('T', r.chance(0.9) ? r.pick(teachers) : null);
      const roomId = free('R', r.chance(0.8) ? r.pick(rooms.slice(0, 3)) : null);
      const groupId = r.pick(groups.slice(0, 3));
      const subjectId = r.pick(subjects);
      const coTeacherId = free('T', r.chance(0.15) ? r.pick(teachers) : null);
      if (free('G', groupId) === null) continue;
      await owner.masterLesson.create({
        data: {
          id: masterId, schoolId: S, academicYearId: Y, subjectId, studentGroupId: groupId, teacherId, roomId, coTeacherId, dayOfWeek,
          startTime: clock(hour), endTime: clock(hour + 1), recurrence: r.chance(0.8) ? 'ALL_WEEKS' : r.pick(['ODD_WEEKS', 'EVEN_WEEKS'] as const),
          startDate: r.chance(0.1) ? new Date('2096-09-03') : null, endDate: r.chance(0.1) ? new Date('2097-03-01') : null,
          isLocked: r.chance(0.1), isGenerated: r.chance(0.5), isParked: r.chance(0.06), fromPlacement: r.chance(0.05), exemptFrom: (r.chance(0.15) ? r.pick([['LUNCH'], ['FRAME'], ['FRAME', 'LUNCH']]) : []) as never,
        },
      });
      const extraGroup = r.chance(0.2) && free('G', groups[3]!) !== null;
      if (extraGroup) await owner.masterLessonGroup.create({ data: { schoolId: S, masterLessonId: masterId, studentGroupId: groups[3]! } });
      for (const [kind, id] of [['T', teacherId], ['T', coTeacherId], ['R', roomId], ['G', groupId], ['G', extraGroup ? groups[3]! : null]] as const) if (id !== null) held.add(`${kind}:${id}:${dayOfWeek}:${hour}`);
      if (r.chance(0.15)) await owner.masterLessonStudent.createMany({ data: pupils.slice(0, r.int(1, 3)).map((studentId) => ({ schoolId: S, masterLessonId: masterId, studentId })) });
      for (let week = 0; week < 6; week += 1) {
        const date = addDays('2096-08-13', 7 * week + (dayOfWeek - 1));
        const startsAt = new Date(`${date}T${String(hour - 2).padStart(2, '0')}:00:00.000Z`);
        const row = await owner.calendarLesson.create({
          data: { schoolId: S, masterLessonId: masterId, subjectId, studentGroupId: groupId, roomId, date: new Date(`${date}T00:00:00.000Z`), startsAt, endsAt: new Date(startsAt.getTime() + 3600_000), status: 'SCHEDULED' },
        });
        if (teacherId) await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: row.id, teacherId, role: 'LEAD' } });
        if (r.chance(0.08)) await owner.attendanceRecord.create({ data: { schoolId: S, calendarLessonId: row.id, studentId: pupils[0]!, status: 'PRESENT' } });
        if (r.chance(0.08)) await owner.lessonLog.create({ data: { schoolId: S, calendarLessonId: row.id, topic: 'tema' } });
      }
    }
    // Pupils moved for the day between two lessons of two classes that overlap (Elevens lektion för dagen): CalendarLessons_pupil_moves_lapse lets a move go when the restore moves a row off the other lesson's hours.
    const overlapping = await owner.$queryRaw<Array<{ a: string; b: string }>>`
      SELECT a."id" AS a, b."id" AS b FROM "CalendarLessons" a JOIN "CalendarLessons" b ON a."schoolId" = b."schoolId" AND a."startsAt" = b."startsAt" AND a."id" <> b."id" AND a."studentGroupId" <> b."studentGroupId"
       WHERE a."schoolId" = ${S}::uuid ORDER BY a."id" LIMIT 40`;
    // A pupil is moved to a lesson once (the table's key), so a pair drawn twice for one pupil is left out.
    const moved = overlapping.filter(() => r.chance(0.6)).map((pair) => ({ schoolId: S, studentId: r.pick(pupils), fromLessonId: pair.a, toLessonId: pair.b }));
    await owner.lessonPupilMove.createMany({ data: moved, skipDuplicates: true });
    await new DirectReachService(api).acknowledge(admin);
    const version = await versions.create(Y, 'utgångsläget', admin);
    if (mode === 'DRAFT') await drafts.switchMode('DRAFT', admin);
    return { S, Y, versionId: version.id, admin, mode, teachers, pupils, groups, subjects, rooms };
  }

  /** What was done to the year since the version: the same draws, the same ids, for the old way and the new. */
  async function edit(tx: PrismaClient, w: World, r: Rng): Promise<string> {
    await enterGrundschemaWrite(tx, w.S);
    const masters = await tx.masterLesson.findMany({ where: { academicYearId: w.Y }, orderBy: { id: 'asc' } });
    const hours = (from: number) => ({ startTime: clock(from), endTime: clock(from + 1) });
    if (r.chance(0.15)) {
      // The year made again with other ids: some lessons the same as the version's (paired by content), some in other places, some of other subjects (not paired).
      await tx.masterLesson.deleteMany({ where: { academicYearId: w.Y } });
      for (const master of masters) {
        const moved = r.chance(0.5);
        const hour = r.int(8, 15);
        await tx.masterLesson.create({
          data: {
            id: r.uuid(), schoolId: w.S, academicYearId: w.Y, subjectId: r.chance(0.2) ? r.pick(w.subjects) : master.subjectId, studentGroupId: master.studentGroupId,
            teacherId: moved && r.chance(0.5) ? r.pick(w.teachers) : master.teacherId, roomId: master.roomId, dayOfWeek: moved ? r.int(1, 5) : master.dayOfWeek,
            ...(moved ? hours(hour) : { startTime: master.startTime, endTime: master.endTime }), isGenerated: true,
          },
        });
      }
      return 'made again';
    }
    for (const master of masters) {
      if (r.chance(0.1)) {
        await tx.masterLesson.delete({ where: { id: master.id } });
        continue;
      }
      if (r.chance(0.5)) {
        const hour = r.int(8, 15);
        await tx.$executeRaw`SELECT set_config('app.keep_exemptions', 'on', true)`;
        await tx.masterLesson.update({
          where: { id: master.id },
          data: {
            ...(r.chance(0.3) ? { teacherId: r.chance(0.8) ? r.pick(w.teachers) : null } : {}), ...(r.chance(0.2) ? { coTeacherId: r.chance(0.5) ? r.pick(w.teachers) : null } : {}),
            ...(r.chance(0.3) ? { roomId: r.chance(0.7) ? r.pick(w.rooms) : null } : {}), ...(r.chance(0.3) ? { dayOfWeek: r.int(1, 5) } : {}), ...(r.chance(0.3) ? hours(hour) : {}),
            ...(r.chance(0.1) ? { endTime: clock(17) } : {}), ...(r.chance(0.1) ? { isParked: !master.isParked } : {}), ...(r.chance(0.15) ? { recurrence: r.pick(['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const) } : {}),
            ...(r.chance(0.12) ? { startDate: r.chance(0.5) ? new Date('2096-10-01') : null } : {}), ...(r.chance(0.12) ? { endDate: r.chance(0.5) ? new Date('2097-02-01') : null } : {}),
            ...(r.chance(0.15) ? { isLocked: !master.isLocked } : {}), ...(r.chance(0.1) ? { isGenerated: !master.isGenerated } : {}), ...(r.chance(0.1) ? { fromPlacement: !master.fromPlacement } : {}),
            ...(r.chance(0.2) ? { exemptFrom: r.pick([[], ['LUNCH'], ['FRAME', 'LUNCH'], ['FRAME']]) as never } : {}),
          },
        });
        await tx.$executeRaw`SELECT set_config('app.keep_exemptions', 'off', true)`;
      }
      if (r.chance(0.08)) {
        await tx.masterLessonGroup.deleteMany({ where: { masterLessonId: master.id } });
        if (r.chance(0.6)) await tx.masterLessonGroup.create({ data: { schoolId: w.S, masterLessonId: master.id, studentGroupId: r.pick(w.groups) } });
      }
      if (r.chance(0.05)) {
        await tx.masterLessonStudent.deleteMany({ where: { masterLessonId: master.id } });
        if (r.chance(0.6)) await tx.masterLessonStudent.createMany({ data: w.pupils.slice(0, r.int(1, 3)).map((studentId) => ({ schoolId: w.S, masterLessonId: master.id, studentId })) });
      }
    }
    for (let added = r.int(0, 3); added > 0; added -= 1) {
      await tx.masterLesson.create({ data: { id: r.uuid(), schoolId: w.S, academicYearId: w.Y, subjectId: r.pick(w.subjects), studentGroupId: r.pick(w.groups.slice(0, 3)), teacherId: r.pick(w.teachers), dayOfWeek: r.int(1, 5), ...hours(r.int(8, 15)) } });
    }
    // In Direkt the calendar follows a hand edit: the rows of a lesson stand on its day and hours, so that the restore has rows to move and families to tell.
    if (w.mode === 'DIRECT') {
      await tx.$executeRaw`
        UPDATE "CalendarLessons" c SET "date" = c."date" + (m."dayOfWeek" - extract(isodow FROM c."date")::int),
               "startsAt" = ((c."date" + (m."dayOfWeek" - extract(isodow FROM c."date")::int)) + m."startTime") AT TIME ZONE 'Europe/Stockholm',
               "endsAt" = ((c."date" + (m."dayOfWeek" - extract(isodow FROM c."date")::int)) + m."endTime") AT TIME ZONE 'Europe/Stockholm'
          FROM "MasterLessons" m WHERE c."masterLessonId" = m."id" AND m."academicYearId" = ${w.Y}::uuid AND m."endTime" > m."startTime"`;
    }
    if (r.chance(0.08)) {
      // A room the version holds is removed: the restore is refused, whole, by the key.
      await tx.room.delete({ where: { id: w.rooms[r.int(0, 2)]! } });
      return 'a room removed';
    }
    return 'edited';
  }

  /** What the school holds after a restore: every table it writes or that follows from it, with a new lesson's random id said as `new`, and no clocks. */
  async function dump(tx: PrismaClient, w: World, since: Date, known: ReadonlySet<string>): Promise<Record<string, unknown>> {
    const at = since.toISOString();
    await tx.$executeRaw`SELECT set_config('app.service_school_id', ${w.S}, true)`;
    const named = (id: string | null) => (id === null || known.has(id) ? id : 'new');
    // The lists inside a lesson of the version come in the order the read finds them (the unique key on (lesson, class) and (lesson, pupil) when the planner takes the index, the heap's when it does not), and
    // which of the two it takes follows the statistics an autovacuum has just made: compared as sets, as the lessons are.
    const sortedIds = (lesson: unknown, key: string): unknown[] => [...((lesson as Record<string, unknown[]>)[key] ?? [])].sort();
    const sorted = <T>(rows: T[]) => rows.map((row) => JSON.stringify(row)).sort().map((row) => JSON.parse(row) as T);
    const masters = await tx.$queryRaw<Array<Record<string, unknown> & { id: string }>>`
      SELECT m."id", m."subjectId", m."studentGroupId", m."teacherId", m."coTeacherId", m."roomId", m."dayOfWeek", m."startTime"::text AS "startTime", m."endTime"::text AS "endTime", m."isLocked",
             m."isGenerated", m."fromPlacement", m."exemptFrom", m."isParked", m."recurrence"::text AS "recurrence", m."startDate"::text AS "startDate", m."endDate"::text AS "endDate",
             (m."updatedAt" >= ${at}::timestamptz) AS "written",
             (SELECT coalesce(array_agg(g."studentGroupId"::text ORDER BY g."studentGroupId"), '{}') FROM "MasterLessonGroups" g WHERE g."masterLessonId" = m."id" AND g."schoolId" = m."schoolId") AS "groups",
             (SELECT coalesce(array_agg(s."studentId"::text ORDER BY s."studentId"), '{}') FROM "MasterLessonStudents" s WHERE s."masterLessonId" = m."id" AND s."schoolId" = m."schoolId") AS "pupils"
        FROM "MasterLessons" m WHERE m."schoolId" = ${w.S}::uuid`;
    const rows = async (query: Promise<Array<Record<string, unknown>>>, ids: string[] = []) => sorted((await query).map((row) => ({ ...row, ...Object.fromEntries(ids.map((key) => [key, named(row[key] as string | null)])) })));
    return JSON.parse(
      JSON.stringify({
        masters: sorted(masters.map((row) => ({ ...row, id: named(row.id) }))),
        calendar: await rows(tx.$queryRaw`SELECT "id", "masterLessonId", "date"::text AS "date", "startsAt", "endsAt", "status"::text AS "status", "roomId", ("updatedAt" >= ${at}::timestamptz) AS "written" FROM "CalendarLessons" WHERE "schoolId" = ${w.S}::uuid`, ['masterLessonId']),
        children: await rows(tx.$queryRaw`SELECT 'register' AS t, "calendarLessonId", "studentId"::text AS k, "status"::text AS v FROM "AttendanceRecords" WHERE "schoolId" = ${w.S}::uuid UNION ALL SELECT 'log', "calendarLessonId", "topic", "homework" FROM "LessonLogs" WHERE "schoolId" = ${w.S}::uuid UNION ALL SELECT 'teacher', "calendarLessonId", "teacherId"::text, "role"::text FROM "CalendarLessonTeachers" WHERE "schoolId" = ${w.S}::uuid`),
        moves: await rows(tx.$queryRaw`SELECT "studentId"::text AS s, "fromLessonId"::text AS f, "toLessonId"::text AS t FROM "LessonPupilMoves" WHERE "schoolId" = ${w.S}::uuid`),
        pending: await rows(tx.$queryRaw`SELECT "calendarLessonId", "masterLessonId", "reconcilable" FROM "PublicationPendingRemovals" WHERE "schoolId" = ${w.S}::uuid`),
        notices: await rows(tx.$queryRaw`SELECT "userId", "type"::text AS "type", "meta"::text AS "meta" FROM "Notifications" WHERE "schoolId" = ${w.S}::uuid AND "createdAt" >= ${at}::timestamptz`),
        // The safety version's lessons as a set: the snapshot reads them in the order of their day and hour, and two of the same come in the order the table holds them.
        safety: (await tx.$queryRaw<Array<{ name: string; lessonCount: number; lessons: unknown[] }>>`SELECT "name", "lessonCount", "lessons" FROM "ScheduleVersions" WHERE "schoolId" = ${w.S}::uuid AND "createdAt" >= ${at}::timestamptz`)
          .map((version) => ({ ...version, lessons: sorted(version.lessons.map((lesson) => ({ ...(lesson as Record<string, unknown>), extraGroupIds: sortedIds(lesson, 'extraGroupIds'), studentIds: sortedIds(lesson, 'studentIds') }))) })),
        log: await rows(tx.$queryRaw`SELECT "action"::text AS "action", ("after" - 'safetyVersionId')::text AS "after" FROM "ScheduleChangeLogs" WHERE "schoolId" = ${w.S}::uuid AND "createdAt" >= ${at}::timestamptz`),
        ssVersions: await rows(tx.$queryRaw`SELECT resource, "entityId", ("xid" = pg_current_xact_id()) AS "touched" FROM "Ss12000EntityVersions" WHERE "schoolId" = ${w.S}::uuid`, ['entityId']),
        ssTombstones: await rows(tx.$queryRaw`SELECT resource, "emittedId", ("xid" = pg_current_xact_id()) AS "touched" FROM "Ss12000Tombstones" WHERE "schoolId" = ${w.S}::uuid`, ['emittedId']),
      }),
    );
  }

  const run = async (w: World, seed: number, service: ScheduleVersionsService) => {
    let outcome: { kind: string; answer: unknown; after: Record<string, unknown> | null; statements: number } | undefined;
    let kind = '';
    try {
      await api.withRls(w.admin, async (tx) => {
        kind = await edit(tx, w, rng(seed));
        const known = new Set((await tx.masterLesson.findMany({ where: { schoolId: w.S }, select: { id: true } })).map((row) => row.id));
        const version = await tx.scheduleVersion.findUniqueOrThrow({ where: { id: w.versionId }, select: { id: true, schoolId: true, academicYearId: true, name: true, lessons: true } });
        const since = new Date();
        const restored = await statementsDuring(async () => {
          await enterGrundschemaWrite(tx, w.S);
          await lockYearForRegeneration(tx, w.Y, SCHEDULE_BUSY);
          return (service as unknown as SetWrites).replaceWithVersion.call(service, tx, version, w.admin, w.mode, { confirmHandChanged: 1_000_000 });
        });
        // The restore under the rule of D1 (20270331090000): the deferred triggers are asked now, as at COMMIT, though this transaction is rolled back.
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        const answer = { ...(restored.result as Record<string, unknown>), safetyVersionId: 'a safety version' };
        outcome = { kind, answer, after: await dump(tx, w, since, known), statements: restored.sent.length };
        throw new RolledBack();
      });
    } catch (error) {
      // The version is a valid timetable, so a restore of it that the rule of D1 refuses is the restore's fault: both ways refusing alike must not pass as "the same answer".
      if (lessonExclusionOf(error) !== null) throw error;
      if (!(error instanceof RolledBack)) outcome = { kind, answer: refusalOf(error), after: null, statements: 0 };
    }
    return outcome!;
  };

  try {
    for (const mode of ['DIRECT', 'DRAFT'] as const) {
      const w = await build(mode, SEED * 31 + (mode === 'DIRECT' ? 1 : 2));
      await check(`(rd) ${mode}: ${WORLDS} random worlds: the same rows, the same trail, the same notices and the same answer or refusal, restored the old way and the new`, async () => {
        const kinds = new Map<string, number>();
        let written = 0;
        let made = 0;
        let refused = 0;
        let traced = 0;
        let told = 0;
        let movesKept = 0;
        for (let index = 0; index < WORLDS; index += 1) {
          const seed = SEED * 100_000 + index;
          const old = await run(w, seed, legacy);
          const now = await run(w, seed, versions);
          assert.equal(now.kind, old.kind, `seed ${seed}: the same world`);
          assert.deepEqual(now.answer, old.answer, `seed ${seed} (${now.kind}): the answer`);
          if (old.after) {
            for (const table of Object.keys(old.after)) assert.deepEqual(now.after![table], old.after[table], `seed ${seed} (${now.kind}): ${table}`);
            const after = now.after as { masters: Array<{ id: string; written: boolean }>; ssVersions: Array<{ touched: boolean }>; notices: unknown[]; safety: unknown[]; log: unknown[] };
            assert.equal(after.safety.length, 1, `seed ${seed}: the safety version is read`);
            assert.equal(after.log.length, 1, `seed ${seed}: the change log row is read`);
            written += after.masters.filter((row) => row.id !== 'new' && row.written).length;
            made += after.masters.filter((row) => row.id === 'new').length;
            traced += after.ssVersions.filter((row) => row.touched).length;
            told += after.notices.length;
            movesKept += (after as unknown as { moves: unknown[] }).moves.length;
          } else {
            refused += 1;
          }
          kinds.set(now.kind, (kinds.get(now.kind) ?? 0) + 1);
        }
        console.log(`        (rd) ${mode}: ${[...kinds].map(([kind, n]) => `${n} ${kind}`).join(', ')}; ${written} lessons written over and ${made} made in all, ${refused} refused, ${traced} SS12000 versions touched, ${told} notices`);
        assert.ok(written > WORLDS, `the worlds write lessons over (${written}): the comparison is of something`);
        assert.ok(made > WORLDS / 2, `and make lessons only the version has (${made})`);
        // The SS12000 trail follows Direkt alone (the activities are the published ones), and so do the notices.
        if (mode === 'DIRECT') assert.ok(traced > WORLDS && told > 0, `the trail and the notices are read (${traced}, ${told})`);
        // A pupil's move for the day stands on two published rows: the restore moves a row, and the move is let go or kept as it was in the old way (CalendarLessons_pupil_moves_lapse).
        if (mode === 'DIRECT') assert.ok(movesKept > 0, `the worlds hold pupils' moves that the restore leaves (${movesKept}): the comparison is of something`);
      });
    }

    // ---- (rs): the real service, a school of K classes
    for (const K of SCALE) {
      for (const made of [false, true]) {
        await check(`(rs) K=${K}, ${made ? 'the year emptied (every lesson of the version made)' : 'every lesson moved'}: the real restore sends a fixed number of statements`, async () => {
          const slug = `${MARKER}-k${K}${made ? 'm' : ''}`;
          const sql = (text: string) => owner.$executeRawUnsafe(text);
          const school = await owner.school.create({ data: { name: slug, slug, timezone: TZ } });
          const T = school.id;
          const adminRow = await owner.user.create({ data: { schoolId: T, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'Admin', lastName: 'K', email: `admin-${slug}@probe.example.com`, adminProfile: 'FULL' } });
          const year = await owner.academicYear.create({ data: { schoolId: T, name: slug, startDate: new Date('2096-08-13'), endDate: new Date('2097-06-11'), gradeNumbering: 'NIOARIG', isActive: true } });
          const U = year.id;
          await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${T}','${U}','K'||g,'CLASS',1+((g-1)%9),now() FROM generate_series(1,${K}) g`);
          await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") SELECT gen_random_uuid(),'${T}','Ä'||g,now() FROM generate_series(1,10) g`);
          await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${T}',gen_random_uuid(),'TEACHER','L'||g,'K','l'||g||'-${slug}@probe.example.com',now() FROM generate_series(1,${2 * K}) g`);
          await sql(`
            INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
            SELECT gen_random_uuid(),'${T}','${U}', (SELECT "id" FROM "Subjects" WHERE "schoolId"='${T}' AND "name"='Ä'||(1+((k.n + d + h) % 10))), k."id",
                   (SELECT "id" FROM "Users" WHERE "schoolId"='${T}' AND "role"='TEACHER' AND "firstName"='L'||(1+((k.n + d*5 + h) % ${2 * K}))), d, make_time(7+h,0,0), make_time(8+h,0,0), now()
              FROM (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${T}') k, generate_series(1,5) d, generate_series(1,5) h`);
          await sql(`
            INSERT INTO "CalendarLessons" ("id","schoolId","masterLessonId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
            SELECT gen_random_uuid(),'${T}',m."id",m."subjectId",m."studentGroupId",d::date, ((d::date + m."startTime") AT TIME ZONE '${TZ}'), ((d::date + m."endTime") AT TIME ZONE '${TZ}'), 'SCHEDULED', now()
              FROM "MasterLessons" m, generate_series('2096-08-13'::date, '2097-06-11'::date, '1 day') d WHERE m."schoolId"='${T}' AND extract(isodow FROM d) = m."dayOfWeek"`);
          const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: T, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
          await new DirectReachService(api).acknowledge(admin);
          const version = await versions.create(U, 'före', admin);
          if (made) {
            await sql(`DELETE FROM "CalendarLessons" WHERE "schoolId"='${T}'`);
            await sql(`DELETE FROM "MasterLessons" WHERE "schoolId"='${T}'`);
          } else {
            await sql(`UPDATE "CalendarLessons" SET "startsAt" = "startsAt" + interval '1 hour', "endsAt" = "endsAt" + interval '1 hour' WHERE "schoolId"='${T}'`);
            await sql(`UPDATE "MasterLessons" SET "startTime" = "startTime" + interval '1 hour', "endTime" = "endTime" + interval '1 hour' WHERE "schoolId"='${T}'`);
          }
          const restored = await statementsDuring(() => versions.restore(version.id, admin, { confirmHandChanged: 1_000_000 }));
          const writes = restored.sent.filter((text) => /^(UPDATE|INSERT INTO) ("public"\.)?"MasterLessons"/.test(text)).length;
          console.log(`        (rs) K=${K}: ${restored.result.restoredLessons} lessons, ${restored.sent.length} statements (${writes} that write lessons), ${restored.seconds.toFixed(1)} s here (${(restored.sent.length * 0.017).toFixed(1)} s at 17 ms for the statements alone)`);
          assert.equal(restored.result.restoredLessons, 25 * K);
          assert.equal(writes, 1, 'the lessons are written by one statement');
          // A few dozen, and a notice or two for each class the restore reaches: not one for each lesson.
          assert.ok(restored.sent.length <= 60 + 2 * K, `a fixed number of statements and some for each class: ${restored.sent.length} (at most ${60 + 2 * K})`);
          const [held] = await owner.$queryRawUnsafe<Array<{ n: bigint; moved: bigint }>>(`SELECT count(*) AS n, count(*) FILTER (WHERE "startTime" < '08:00') AS moved FROM "MasterLessons" WHERE "schoolId" = '${T}'`);
          assert.deepEqual([Number(held!.n), Number(held!.moved)], [25 * K, 0], 'the lessons are the version’s');
          await owner.school.delete({ where: { id: T } });
        });
      }
    }
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    const moved = othersMoved(othersBefore, await othersHold());
    if (moved.length > 0) {
      failures += 1;
      console.error(`FAIL (rk) the rows of the schools that are not this probe's changed while it ran:\n     ${moved.join('\n     ')}`);
    } else {
      console.log("ok   (rk) the rows of the schools that are not this probe's are the ones they were");
    }
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nåterställningens skrivningar: probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
