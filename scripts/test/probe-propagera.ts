/**
 * propagateTemplateChange skriver raderna som mängduttalanden (E9, satserna per rad) against a real database, as the API role under RLS.
 *
 *   WORLDS=40 SEED=1 \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-propagera.ts
 *
 * The function used to write a lesson's rows one at a time: an UPDATE for each row and, for a new teacher, a delete and an insert more (43 rows were 129 statements; a
 * bulk change of twenty lessons was 3 121, 15.6 s at 5 ms a statement). It now decides row by row in memory, by the same rules, and writes the rows together.
 *
 * The copy is the loop as it was, with the same rules written row by row: it shows that the set statements do what the loop does, not that the rule is right. A rule
 * written wrong in both passes here; what the calendar is to hold after a change of co-teacher is said by probe-medlarare.
 *
 *   (pa) the same on random worlds: the old function (legacy-propagate-template.ts, a copy of it as it was) and the new one are run on the same world, each in a
 *        transaction that is rolled back, and the WHOLE tables of the school are compared row by row after each (CalendarLessons, CalendarLessonTeachers), with what the
 *        function answers (moved, removed, cancelled, the ids, the day operations a removed row carried: in 'publish' as the old function says them, in 'update' (Direkt, g641 L-6)
 *        the rows it took that carried one, against a reading of the school before the run). A world is a lesson of 4-14 weekly rows, of which some have a
 *        vikarie, a room for the day, a note, a log, attendance, a cancellation, a clock that has come apart, a LEAD that is not the template's or none, a co-teacher, and
 *        some a klasslärare has moved for their day (a published OCCASION_MOVE), some are in the past; and a change: another day, another clock, another room, another teacher, another weeks, in 'update' (a slot that moved, and an edit that
 *        moved nothing: `onlyDrift`) and in 'publish' (a range, lov, closures of the teacher and the room);
 *   (pb) the statements do not depend on the number of rows: the same change of a lesson of 6 rows and of 120 rows sends the same statements, in 'update' and in 'publish',
 *        with and without a new teacher, and the old function sends one for each row; and in the branches that write, take or count rows in their own ways: a lesson narrowed
 *        to odd weeks (the stale rows are taken), an edit that moves nothing and finds every row's clock come apart (onlyDrift), every row's teacher closed (written
 *        CANCELLED), and every row on a lov (taken).
 *
 *   (pl) the rows are held in id order before they are written (g558 L-3): the function and `lockLessons` (the way a vikarie's decision, an absence or a request holds the
 *        rows of a lesson: one FOR UPDATE for each, in id order) run in two real transactions on the 120 rows of a lesson, the second started 0 to 45 ms after the first, 40
 *        rounds each (ROUNDS): never a deadlock (40P01, a 409 WRITE_CONFLICT). The old function wrote in the order it read the rows in and met one in most rounds where they crossed;
 *        whether they cross here is luck, so the old function is not run here and (pl2) is the control that has none;
 *   (pv) a row removed between the read and the write (g558 L-4): the rows are read, another connection commits the removal of one, and the function goes on. It is left out
 *        of what is written and counted, in 'update' and in 'publish', and a lead is written for none of its siblings' neighbours; and a raw refusal of a unique key in that
 *        window (23505, P2010) is the 409 a model call's P2002 is.
 *
 * Its own school (slug probe-propagera-*), swept whole after and before. The rows are in 2096, so every one of them lies ahead of the clock of the transaction.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { isWriteConflict, rawKeyRefusal, rethrowPrismaError } from '../../src/common/utils/prisma-errors';
import { zonedTimeToUtc } from '../../src/common/utils/time';
import { lockLessons } from '../../src/cover/cover-decisions';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { breakDaysOf, closuresByDateOf, type PublishClosure, type PublishDaysContext } from '../../src/calendar/publish-days';
import { propagateTemplateChange, type PropagateOptions, type TemplateAfter, type TemplateBefore } from '../../src/calendar/propagate-template';
import { movedFromAfter } from '../../src/calendar/moved-from';
import { propagateTemplateChangeLegacy } from './legacy-propagate-template';

const MARKER = 'probe-propagera';
const TZ = 'Europe/Stockholm';
const WORLDS = Number(process.env['WORLDS'] ?? '150');
const SEED = Number(process.env['SEED'] ?? '1');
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
  };
}

class RolledBack extends Error {}

/** The statements the client sends while `body` runs, counted at the driver. */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[] }> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, 80));
    return query.apply(this, args);
  };
  try {
    return { result: await body(), sent };
  } finally {
    prototype.query = query;
  }
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  let failures = 0;
  /** ONLY=pl runs the checks whose label starts (pl); the others are for a run that wants the whole. */
  const only = process.env['ONLY'];
  const check = async (label: string, body: () => Promise<void>) => {
    if (only && !label.startsWith(`(${only})`)) return;
    try {
      await body();
      console.log(`ok   ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  };

  try {
    const slug = `${MARKER}-a`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: TZ } });
    const S = school.id;
    const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT') =>
      owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: key, lastName: 'Propagera', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
    const admin = await person('Admin', 'SCHOOL_ADMIN');
    const teachers = [await person('T1', 'TEACHER'), await person('T2', 'TEACHER'), await person('T3', 'TEACHER'), await person('T4', 'TEACHER')].map((user) => user.id);
    const pupil = await person('E1', 'STUDENT');
    const year = await owner.academicYear.create({
      data: { schoolId: S, name: slug, startDate: new Date('2096-08-13'), endDate: new Date('2097-06-11'), gradeNumbering: 'NIOARIG', isActive: true },
    });
    const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
    const subject = await owner.subject.create({ data: { schoolId: S, name: `${slug} matte` } });
    const rooms = [
      (await owner.room.create({ data: { schoolId: S, name: `${slug} sal 1`, capacity: 30 } })).id,
      (await owner.room.create({ data: { schoolId: S, name: `${slug} sal 2`, capacity: 30 } })).id,
      (await owner.room.create({ data: { schoolId: S, name: `${slug} sal 3`, capacity: 30 } })).id,
    ];
    const master = await owner.masterLesson.create({
      data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: teachers[0]!, dayOfWeek: 1, startTime: new Date('1970-01-01T08:00:00Z'), endTime: new Date('1970-01-01T09:00:00Z') },
    });
    const adminUser: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };

    const addDays = (date: string, days: number): string => {
      const d = new Date(`${date}T00:00:00.000Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    };
    const clock = (hour: number) => new Date(Date.UTC(1970, 0, 1, hour, 0));

    interface World {
      before: TemplateBefore & { roomId: string | null };
      after: TemplateAfter;
      options: PropagateOptions;
      rows: number;
      description: string;
    }

    /** One lesson's rows and what hangs on them, written by the owner, and a change to it. */
    async function buildWorld(seed: number): Promise<World> {
      const r = rng(seed);
      await owner.classTeacherChange.deleteMany({ where: { schoolId: S } });
      await owner.calendarLesson.deleteMany({ where: { schoolId: S } });
      const dayOfWeek = r.int(1, 5);
      const startHour = r.int(8, 14);
      const roomOf = (): string | null => (r.chance(0.2) ? null : r.pick(rooms));
      const before = { id: master.id, dayOfWeek, teacherId: r.chance(0.1) ? null : r.pick(teachers), roomId: roomOf(), coTeacherId: r.chance(0.5) ? r.pick(teachers) : null };
      const weeks = r.int(4, 14);
      const mode = r.pick(['update', 'update-nothing-moved', 'publish'] as const);
      const same = mode === 'update-nothing-moved';
      const teacherId = same || r.chance(0.3) ? before.teacherId : r.chance(0.15) ? null : r.pick(teachers);
      // Who teaches beside after the change: often as before; now and then the lead's old or new teacher, as a swap or a promotion names them.
      const coTeacherId = r.chance(0.4) ? before.coTeacherId : r.chance(0.2) ? null : r.chance(0.3) ? before.teacherId : r.pick(teachers);
      const rows: Array<{ id: string; date: string; startsAt: Date; endsAt: Date }> = [];
      const lessons: Array<Record<string, unknown>> = [];
      const assignments: Array<Record<string, unknown>> = [];
      for (let week = 0; week < weeks; week += 1) {
        const past = r.chance(0.08);
        const date = past ? addDays('2020-09-02', 7 * week) : addDays('2096-08-13', 7 * week + (dayOfWeek - 1));
        const drift = r.chance(0.15) ? 1 : 0;
        const startsAt = zonedTimeToUtc(date, `${String(startHour + drift).padStart(2, '0')}:00`, TZ);
        const endsAt = zonedTimeToUtc(date, `${String(startHour + 1 + drift).padStart(2, '0')}:00`, TZ);
        const id = randomUUID();
        rows.push({ id, date, startsAt, endsAt });
        lessons.push({
          id,
          schoolId: S,
          masterLessonId: master.id,
          subjectId: subject.id,
          studentGroupId: group.id,
          roomId: r.chance(0.15) ? r.pick(rooms) : before.roomId,
          date: new Date(`${date}T00:00:00.000Z`),
          startsAt,
          endsAt,
          status: r.chance(0.08) ? 'CANCELLED' : 'SCHEDULED',
          note: r.chance(0.1) ? 'Prov i dag' : null,
          updatedAt: new Date(),
        });
        const kind = r.next();
        if (kind < 0.12) assignments.push({ schoolId: S, calendarLessonId: id, teacherId: r.pick(teachers), role: 'SUBSTITUTE' });
        else if (kind < 0.2) assignments.push({ schoolId: S, calendarLessonId: id, teacherId: r.pick(teachers), role: 'LEAD' });
        else if (kind < 0.28) {
          // no LEAD at all
        } else if (before.teacherId) assignments.push({ schoolId: S, calendarLessonId: id, teacherId: before.teacherId, role: 'LEAD' });
        if (before.coTeacherId && r.chance(0.6)) {
          if (!assignments.some((entry) => entry['calendarLessonId'] === id && entry['teacherId'] === before.coTeacherId)) assignments.push({ schoolId: S, calendarLessonId: id, teacherId: before.coTeacherId, role: 'ASSISTANT' });
        } else if (r.chance(0.25)) {
          // Often the very teacher the lesson is about to get: a lead written beside them would be the same teacher twice on the row.
          const co = r.chance(0.5) && teacherId ? teacherId : r.pick(teachers);
          if (!assignments.some((entry) => entry['calendarLessonId'] === id && entry['teacherId'] === co)) assignments.push({ schoolId: S, calendarLessonId: id, teacherId: co, role: 'ASSISTANT' });
        }
      }
      await owner.calendarLesson.createMany({ data: lessons as never });
      await owner.calendarLessonTeacher.createMany({ data: assignments as never });
      for (const row of rows) {
        // A row a klasslärare has moved for its day (a published OCCASION_MOVE: the day's lesson on another clock, or on another day), which an edit that moves nothing must
        // leave (g551 patch 01) and which carries a day operation when it is removed (patch 03).
        if (!row.date.startsWith('2020') && r.chance(0.12)) {
          const toNextDay = r.chance(0.4);
          const startsAt = new Date(row.startsAt.getTime() + (toNextDay ? 24 : 3) * 3600_000);
          const endsAt = new Date(row.endsAt.getTime() + (toNextDay ? 24 : 3) * 3600_000);
          const date = toNextDay ? addDays(row.date, 1) : row.date;
          await owner.calendarLesson.update({ where: { id: row.id }, data: { date: new Date(`${date}T00:00:00.000Z`), startsAt, endsAt, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), { startsAt, endsAt }) } });
          await owner.classTeacherChange.create({
            data: { schoolId: S, academicYearId: year.id, studentGroupId: group.id, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id, date: new Date(`${row.date}T00:00:00.000Z`), targetDate: new Date(`${date}T00:00:00.000Z`), targetStart: new Date('1970-01-01T13:00:00Z'), targetEnd: new Date('1970-01-01T14:00:00Z'), baseVersion: 'x', baseSnapshot: {}, publishedAt: new Date() },
          });
        }
        // A row given another room for its day (A4b): the mark the two must take off or leave alike.
        if (r.chance(0.2)) await owner.calendarLesson.update({ where: { id: row.id }, data: { roomChangedFromId: r.pick(rooms) } });
        if (r.chance(0.06)) await owner.attendanceRecord.create({ data: { schoolId: S, calendarLessonId: row.id, studentId: pupil.id, status: 'PRESENT' } });
        if (r.chance(0.08)) await owner.lessonLog.create({ data: { schoolId: S, calendarLessonId: row.id, topic: 'Bråk' } });
      }

      // The change.
      const recurrence = same || r.chance(0.8) ? ('ALL_WEEKS' as const) : r.pick(['ODD_WEEKS', 'EVEN_WEEKS'] as const);
      const lastDate = rows[rows.length - 1]!.date;
      const after: TemplateAfter = {
        dayOfWeek: same ? dayOfWeek : r.chance(0.5) ? dayOfWeek : r.int(1, 5),
        startTime: clock(same ? startHour : r.chance(0.4) ? startHour : r.int(8, 15)),
        endTime: clock(0),
        roomId: same || r.chance(0.3) ? before.roomId : roomOf(),
        teacherId,
        // A change that moves nothing can still be a new co-teacher.
        coTeacherId,
        studentGroupId: group.id,
        recurrence,
        startDate: null,
        endDate: r.chance(0.1) ? new Date(`${addDays(lastDate, -7 * r.int(0, 3))}T00:00:00.000Z`) : null,
      };
      after.endTime = clock(after.startTime.getUTCHours() + 1);
      // Mostly before the series (every row ahead), now and then in the middle of it (the rows behind the clock cannot stand where they would land).
      const options: PropagateOptions = { timezone: TZ, schoolId: S, now: new Date(`${r.chance(0.8) ? '2096-08-01' : addDays('2096-08-13', 7 * r.int(0, weeks))}T07:00:00.000Z`) };
      if (mode === 'publish') {
        options.mode = 'publish';
        const fromWeek = r.int(0, weeks - 1);
        options.range = { from: addDays('2096-08-13', 7 * fromWeek), to: addDays('2096-08-13', 7 * r.int(fromWeek, weeks) + 6) };
        const closures: PublishClosure[] = [];
        for (const row of rows) {
          if (!r.chance(0.12)) continue;
          const resource = r.pick(['TEACHER', 'ROOM'] as const);
          closures.push({
            resourceType: resource,
            userId: resource === 'TEACHER' ? (r.chance(0.7) ? teacherId : r.pick(teachers)) : null,
            roomId: resource === 'ROOM' ? (r.chance(0.7) ? after.roomId : r.pick(rooms)) : null,
            studentGroupId: null,
            minGradeLevel: null,
            maxGradeLevel: null,
            date: new Date(`${addDays(row.date, after.dayOfWeek - dayOfWeek)}T00:00:00.000Z`),
            startTime: clock(0),
            endTime: clock(23),
          });
        }
        const breaks = r.chance(0.3)
          ? [{ startDate: new Date(`${addDays('2096-08-13', 7 * r.int(1, 3))}T00:00:00.000Z`), endDate: new Date(`${addDays('2096-08-13', 7 * r.int(3, 5))}T00:00:00.000Z`), minGradeLevel: null, maxGradeLevel: null }]
          : [];
        options.landing = { breakDays: breakDaysOf(breaks, '2096-08-01', '2097-06-30'), closuresByDate: closuresByDateOf(closures), gradeOfGroup: new Map([[group.id, 7]]), timezone: TZ } satisfies PublishDaysContext;
      } else {
        options.academicYearId = year.id;
        if (same) options.onlyDrift = true;
      }
      return { before, after, options, rows: rows.length, description: `seed ${seed}: ${mode}, ${rows.length} rows` };
    }

    /** The whole tables of the school, and what the function answered, after one run: rolled back. */
    const runIn = async (fn: typeof propagateTemplateChange, world: World) => {
      let outcome: unknown;
      try {
        await api.withRls(adminUser, async (tx) => {
          // What the school held before: the rows' own fields, who is a vikarie on them, which have a log, and which a klasslärare has moved for their day (`dayMoved`; a published
          // OCCASION_MOVE). A plain read, apart from the function, for the oracle of (pa) to say what a row that is taken carried. `others` counts the rest of what a row can carry
          // (a pupil moved, a decision about an absence, a request for a vikarie): the world makes none, and the oracle says false for them only while that holds.
          const held = {
            lessons: await tx.$queryRaw<Array<{ id: string; date: string; roomId: string | null; note: string | null }>>`
              SELECT "id", "date"::text AS "date", "roomId", "note" FROM "CalendarLessons" WHERE "schoolId" = ${S}::uuid ORDER BY "id"`,
            substitutes: (await tx.$queryRaw<Array<{ id: string }>>`
              SELECT DISTINCT "calendarLessonId" AS "id" FROM "CalendarLessonTeachers" WHERE "schoolId" = ${S}::uuid AND "role" = 'SUBSTITUTE'`).map((row) => row.id),
            logged: (await tx.$queryRaw<Array<{ id: string }>>`
              SELECT DISTINCT "calendarLessonId" AS "id" FROM "LessonLogs" WHERE "schoolId" = ${S}::uuid`).map((row) => row.id),
            dayMoved: (await tx.$queryRaw<Array<{ id: string }>>`
              SELECT DISTINCT "calendarLessonId" AS "id" FROM "ClassTeacherChanges"
               WHERE "schoolId" = ${S}::uuid AND "kind" = 'OCCASION_MOVE' AND "status" = 'PUBLISHED' AND "calendarLessonId" IS NOT NULL`).map((row) => row.id),
            others: Number(
              (
                await tx.$queryRaw<Array<{ n: bigint }>>`
                  SELECT (SELECT count(*) FROM "LessonPupilMoves" WHERE "schoolId" = ${S}::uuid)
                       + (SELECT count(*) FROM "TeacherAbsenceCovers" WHERE "schoolId" = ${S}::uuid)
                       + (SELECT count(*) FROM "CoverRequestLessons" WHERE "schoolId" = ${S}::uuid) AS "n"`
              )[0]!.n,
            ),
          };
          const result = await fn(tx, world.before, world.after, world.options);
          const lessons = await tx.$queryRaw<Array<Record<string, unknown>>>`
            SELECT "id", "masterLessonId", "roomId", "date"::text AS "date", "startsAt", "endsAt", "status"::text AS "status", "note", "cancelCause"::text AS "cancelCause",
                   "movedFromDate"::text AS "movedFromDate", "movedFromStartsAt", "movedFromEndsAt", "movedFromRoomId", "roomChangedFromId"
              FROM "CalendarLessons" WHERE "schoolId" = ${S}::uuid ORDER BY "id"`;
          const teachersOf = await tx.$queryRaw<Array<Record<string, unknown>>>`
            SELECT "calendarLessonId", "teacherId", "role"::text AS "role" FROM "CalendarLessonTeachers" WHERE "schoolId" = ${S}::uuid ORDER BY "calendarLessonId", "teacherId", "role"`;
          outcome = {
            held,
            answered: {
              moved: result.moved,
              removed: result.removed,
              cancelled: result.cancelled,
              movedIds: [...result.movedIds].sort(),
              lostDayOperations: [...result.lostDayOperations].sort((a, b) => a.calendarLessonId.localeCompare(b.calendarLessonId)),
            },
            lessons,
            teachers: teachersOf,
          };
          throw new RolledBack();
        });
      } catch (error) {
        if (!(error instanceof RolledBack)) throw error;
      }
      return JSON.parse(JSON.stringify(outcome)) as {
        held: { lessons: Array<{ id: string; date: string; roomId: string | null; note: string | null }>; substitutes: string[]; logged: string[]; dayMoved: string[]; others: number };
        answered: unknown;
        lessons: unknown[];
        teachers: unknown[];
      };
    };

    await check(`(pa) ${WORLDS} random worlds: the same tables, row by row, and the same answers, from the old function and the new`, async () => {
      let changed = 0;
      let written = 0;
      let named = 0;
      for (let index = 0; index < WORLDS; index += 1) {
        const world = await buildWorld(SEED * 1000 + index);
        const old = await runIn(propagateTemplateChangeLegacy, world);
        const now = await runIn(propagateTemplateChange, world);
        if (world.options.mode === 'publish') {
          assert.deepEqual(now.answered, old.answered, `${world.description}: what the function answered`);
        } else {
          // Direkt (g641 L-6): the old function answered nothing of the rows it took; this one names those that carried a day operation of their own fields (a vikarie, a room for
          // the day, a note, a lesson log) or a day a klasslärare moved, so that the edit can say what it took (`removedWithDayWork`). Everything else it answers is the old
          // function's, and what it names is read here from what the school held before: the rows that stand no more, each with its facts. The world has no pupil moved, no
          // decision about an absence, no request for a vikarie and no note to a vikarie (`others` says so).
          const { lostDayOperations: said, ...answeredNow } = now.answered as { lostDayOperations: unknown[] } & Record<string, unknown>;
          const { lostDayOperations: saidBefore, ...answeredOld } = old.answered as { lostDayOperations: unknown[] } & Record<string, unknown>;
          assert.deepEqual(answeredNow, answeredOld, `${world.description}: what the function answered, but for what the rows it took carried`);
          assert.deepEqual(saidBefore, [], `${world.description}: the old function says nothing of what the rows it took carried`);
          const standing = new Set(now.lessons.map((row) => (row as { id: string }).id));
          const substitutes = new Set(now.held.substitutes);
          const logged = new Set(now.held.logged);
          const dayMoved = new Set(now.held.dayMoved);
          assert.equal(now.held.others, 0, `${world.description}: the world holds a pupil moved, an absence decided or a request for a vikarie, which the oracle does not model`);
          const carried = now.held.lessons
            .filter((row) => !standing.has(row.id))
            .map((row) => ({
              calendarLessonId: row.id,
              date: row.date,
              substitute: substitutes.has(row.id),
              roomChanged: row.roomId !== (world.before.roomId ?? null),
              note: row.note !== null && row.note !== '',
              lessonLog: logged.has(row.id),
              pupilMove: false,
              absenceCover: false,
              coverRequest: false,
              dayMoved: dayMoved.has(row.id),
            }))
            .filter((row) => row.substitute || row.roomChanged || row.note || row.lessonLog || row.dayMoved)
            .sort((a, b) => a.calendarLessonId.localeCompare(b.calendarLessonId));
          assert.deepEqual(said, carried, `${world.description}: the rows Direkt took that carried a day operation, as the rows held before say`);
          named += carried.length;
        }
        assert.deepEqual(now.lessons, old.lessons, `${world.description}: CalendarLessons`);
        assert.deepEqual(now.teachers, old.teachers, `${world.description}: CalendarLessonTeachers`);
        const answered = now.answered as { moved: number; removed: number };
        if (answered.moved + answered.removed > 0) changed += 1;
        written += answered.moved;
      }
      assert.ok(changed >= WORLDS * 0.6, `most worlds carry rows (${changed} of ${WORLDS}): the comparison is of something`);
      // Direkt names the rows it took that carried something in some of the worlds: the comparison above is of something (a world has a note on one row in ten).
      assert.ok(named > 0, `no world took a row that carried a day operation in 'update': the oracle of what Direkt names compared nothing`);
      console.log(`        (pa) ${changed} of ${WORLDS} worlds carried rows; ${written} rows written in all; ${named} taken rows that carried a day operation named in 'update'`);
    });

    await check("(pe) the rows are stamped with the API's clock at the write, as Prisma's update did, and not with the instant the transaction began: the calendar feed's version, and every event's SEQUENCE, is made from updatedAt", async () => {
      await owner.calendarLesson.deleteMany({ where: { schoolId: S } });
      const lessons = Array.from({ length: 4 }, (_, week) => {
        const date = addDays('2096-08-14', 7 * week);
        return { id: randomUUID(), schoolId: S, masterLessonId: master.id, subjectId: subject.id, studentGroupId: group.id, roomId: rooms[0]!, date: new Date(`${date}T00:00:00.000Z`), startsAt: zonedTimeToUtc(date, '08:00', TZ), endsAt: zonedTimeToUtc(date, '09:00', TZ), status: 'SCHEDULED', updatedAt: new Date('2096-01-01T00:00:00.000Z') };
      });
      await owner.calendarLesson.createMany({ data: lessons as never });
      await owner.calendarLessonTeacher.createMany({ data: lessons.map((lesson) => ({ schoolId: S, calendarLessonId: lesson.id, teacherId: teachers[0]!, role: 'LEAD' })) as never });
      const before: TemplateBefore = { id: master.id, dayOfWeek: 2, teacherId: teachers[0]!, roomId: rooms[0]! };
      const after: TemplateAfter = { dayOfWeek: 3, startTime: clock(10), endTime: clock(11), roomId: rooms[1]!, teacherId: teachers[1]!, coTeacherId: null, studentGroupId: group.id, recurrence: 'ALL_WEEKS', startDate: null, endDate: null };
      const landing: PublishDaysContext = { breakDays: breakDaysOf([], '2096-08-01', '2099-06-30'), closuresByDate: closuresByDateOf([]), gradeOfGroup: new Map([[group.id, 7]]), timezone: TZ };
      for (const [name, fn] of [['new', propagateTemplateChange], ['old', propagateTemplateChangeLegacy]] as const) {
        for (const options of [{ timezone: TZ, schoolId: S, now: new Date('2096-08-01T00:00:00.000Z') }, { timezone: TZ, schoolId: S, now: new Date('2096-08-01T00:00:00.000Z'), mode: 'publish' as const, landing }] as PropagateOptions[]) {
          try {
            await api.withRls(adminUser, async (tx) => {
              // The transaction has been open a while when the rows are written: the judge, the locks and the reads of a real edit, a mass edit much longer.
              await tx.$executeRaw`SELECT pg_sleep(1.2)`;
              const calledAt = Date.now();
              await fn(tx, before, after, options);
              const stamped = await tx.$queryRaw<Array<{ updatedAt: Date }>>`SELECT "updatedAt" FROM "CalendarLessons" WHERE "masterLessonId" = ${master.id}::uuid`;
              assert.equal(stamped.length, 4);
              for (const row of stamped) assert.ok(row.updatedAt.getTime() >= calledAt, `${name} ${options.mode ?? 'update'}: updatedAt is ${calledAt - row.updatedAt.getTime()} ms before the call: the transaction's start, not the write`);
              throw new RolledBack();
            });
          } catch (error) {
            if (!(error instanceof RolledBack)) throw error;
          }
        }
      }
    });

    await check('(pb) the statements do not depend on the number of rows: the same change of 6 rows and of 120 rows sends the same statements (the old function sent one for each row)', async () => {
      const manyWeeks = 120;
      const build = async (weeks: number) => {
        await owner.calendarLesson.deleteMany({ where: { schoolId: S } });
        const lessons = Array.from({ length: weeks }, (_, week) => {
          const date = addDays('2096-08-14', 7 * week);
          return { id: randomUUID(), schoolId: S, masterLessonId: master.id, subjectId: subject.id, studentGroupId: group.id, roomId: rooms[0]!, date: new Date(`${date}T00:00:00.000Z`), startsAt: zonedTimeToUtc(date, '08:00', TZ), endsAt: zonedTimeToUtc(date, '09:00', TZ), status: 'SCHEDULED', updatedAt: new Date() };
        });
        await owner.calendarLesson.createMany({ data: lessons as never });
        await owner.calendarLessonTeacher.createMany({ data: lessons.map((lesson) => ({ schoolId: S, calendarLessonId: lesson.id, teacherId: teachers[0]!, role: 'LEAD' })) as never });
      };
      const before: TemplateBefore = { id: master.id, dayOfWeek: 2, teacherId: teachers[0]!, roomId: rooms[0]! };
      const after: TemplateAfter = { dayOfWeek: 3, startTime: clock(10), endTime: clock(11), roomId: rooms[1]!, teacherId: teachers[1]!, coTeacherId: null, studentGroupId: group.id, recurrence: 'ALL_WEEKS', startDate: null, endDate: null };
      const base: PropagateOptions = { timezone: TZ, schoolId: S, now: new Date('2096-08-01T00:00:00.000Z') };
      const landing: PublishDaysContext = { breakDays: breakDaysOf([], '2096-08-01', '2099-06-30'), closuresByDate: closuresByDateOf([]), gradeOfGroup: new Map([[group.id, 7]]), timezone: TZ };
      // The rows are Tuesdays 08:00 from 2096-08-14, and a move to Wednesday lands each of them a day later.
      const landingDates = Array.from({ length: manyWeeks }, (_, week) => addDays('2096-08-14', 7 * week + 1));
      const teacherClosed: PublishDaysContext = {
        ...landing,
        closuresByDate: closuresByDateOf(landingDates.map((date): PublishClosure => ({ resourceType: 'TEACHER', userId: teachers[1]!, roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, date: new Date(`${date}T00:00:00.000Z`), startTime: clock(0), endTime: clock(23) }))),
      };
      const allLov: PublishDaysContext = { ...landing, breakDays: breakDaysOf([{ startDate: new Date('2096-08-14T00:00:00.000Z'), endDate: new Date('2099-06-30T00:00:00.000Z'), minGradeLevel: null, maxGradeLevel: null }], '2096-08-01', '2099-06-30') };
      const sameSlot: TemplateAfter = { ...after, dayOfWeek: 2, startTime: clock(8), endTime: clock(9), roomId: rooms[0]!, teacherId: teachers[0]! };
      // [name, options, change, whether the old function sent a statement for each row]
      const kinds: Array<[string, PropagateOptions, TemplateAfter, boolean]> = [
        ['update, a new teacher and room', { ...base }, after, true],
        ['update, a new room only', { ...base }, { ...after, teacherId: before.teacherId }, true],
        ['publish, a new teacher', { ...base, mode: 'publish', landing }, after, true],
        ['update, narrowed to odd weeks (half of the rows stand no more and are taken)', { ...base }, { ...sameSlot, recurrence: 'ODD_WEEKS' }, true],
        ["update, an edit that moves nothing and finds every row's clock come apart (onlyDrift)", { ...base, onlyDrift: true }, { ...sameSlot, startTime: clock(9), endTime: clock(10) }, true],
        ["publish, every row's teacher is closed on its day (every row written CANCELLED)", { ...base, mode: 'publish', landing: teacherClosed }, after, true],
        ['publish, every row lands on a lov (every row is taken)', { ...base, mode: 'publish', landing: allLov }, after, false],
      ];
      for (const [name, options, change, oldGrows] of kinds) {
        const counts: Record<string, number> = {};
        for (const [weeks, label] of [[6, 'few'], [manyWeeks, 'many']] as const) {
          await build(weeks);
          for (const [fn, who] of [[propagateTemplateChange, 'new'], [propagateTemplateChangeLegacy, 'old']] as const) {
            let sent: string[] = [];
            try {
              await api.withRls(adminUser, async (tx) => {
                sent = (await statementsDuring(() => fn(tx, before, change, options))).sent;
                throw new RolledBack();
              });
            } catch (error) {
              if (!(error instanceof RolledBack)) throw error;
            }
            counts[`${who} ${label}`] = sent.length;
          }
        }
        console.log(`        (pb) ${name}: ${JSON.stringify(counts)}`);
        assert.equal(counts['new few'], counts['new many'], `${name}: the new function sends as many statements for 120 rows as for 6`);
        assert.ok(counts['new many']! <= 12, `${name}: and a handful (${counts['new many']})`);
        if (oldGrows) assert.ok(counts['old many']! > counts['old few']! + 40, `${name}: the old one sent one for each row (${counts['old few']} and ${counts['old many']})`);
      }
    });

    // ---- (pl), (pv): the rows are held first.
    /** A lesson of `weeks` Tuesday rows, each with its LEAD, in 2096. */
    const buildRows = async (weeks: number): Promise<string[]> => {
      await owner.calendarLesson.deleteMany({ where: { schoolId: S } });
      const lessons = Array.from({ length: weeks }, (_, week) => {
        const date = addDays('2096-08-14', 7 * week);
        return { id: randomUUID(), schoolId: S, masterLessonId: master.id, subjectId: subject.id, studentGroupId: group.id, roomId: rooms[0]!, date: new Date(`${date}T00:00:00.000Z`), startsAt: zonedTimeToUtc(date, '08:00', TZ), endsAt: zonedTimeToUtc(date, '09:00', TZ), status: 'SCHEDULED', updatedAt: new Date() };
      });
      await owner.calendarLesson.createMany({ data: lessons as never });
      await owner.calendarLessonTeacher.createMany({ data: lessons.map((lesson) => ({ schoolId: S, calendarLessonId: lesson.id, teacherId: teachers[0]!, role: 'LEAD' })) as never });
      return lessons.map((lesson) => lesson.id);
    };
    const moveFromTuesday: { before: TemplateBefore; after: TemplateAfter } = {
      before: { id: master.id, dayOfWeek: 2, teacherId: teachers[0]!, roomId: rooms[0]! },
      after: { dayOfWeek: 3, startTime: clock(10), endTime: clock(11), roomId: rooms[1]!, teacherId: teachers[1]!, coTeacherId: null, studentGroupId: group.id, recurrence: 'ALL_WEEKS', startDate: null, endDate: null },
    };
    const landingContext: PublishDaysContext = { breakDays: breakDaysOf([], '2096-08-01', '2099-06-30'), closuresByDate: closuresByDateOf([]), gradeOfGroup: new Map([[group.id, 7]]), timezone: TZ };
    const baseOptions: PropagateOptions = { timezone: TZ, schoolId: S, now: new Date('2096-08-01T00:00:00.000Z') };
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    await check('(pl) the function and lockLessons on the same 120 rows, in two real transactions 0 to 45 ms apart: never a deadlock, in any round ((pl2) is the proof that the old function met one)', async () => {
      const rows = await buildRows(120);
      const ROUNDS = Number(process.env['ROUNDS'] ?? '40');
      const race = async (fn: typeof propagateTemplateChange, mode: 'update' | 'publish', seed: number): Promise<{ deadlocks: number }> => {
        const r = rng(seed);
        let deadlocks = 0;
        for (let round = 0; round < ROUNDS; round += 1) {
          const settle = async (promise: Promise<unknown>): Promise<'ok' | 'deadlock'> => {
            try {
              await promise;
            } catch (error) {
              if (error instanceof RolledBack) return 'ok';
              if (isWriteConflict(error)) return 'deadlock';
              throw error;
            }
            return 'ok';
          };
          // The holder takes every row the way a vikarie's decision or an absence does (lockLessons: a FOR UPDATE for each, in id order) and keeps them a moment.
          const holder = api.withRls(adminUser, async (tx) => {
            await lockLessons(tx, rows);
            await tx.$executeRaw`SELECT pg_sleep(0.03)`;
            throw new RolledBack();
          });
          await sleep(r.int(0, 45));
          const editor = api.withRls(adminUser, async (tx) => {
            await fn(tx, moveFromTuesday.before, moveFromTuesday.after, mode === 'publish' ? { ...baseOptions, mode: 'publish', landing: landingContext } : baseOptions);
            throw new RolledBack();
          });
          const outcomes = await Promise.all([settle(editor), settle(holder)]);
          if (outcomes.includes('deadlock')) deadlocks += 1;
        }
        return { deadlocks };
      };
      for (const mode of ['update', 'publish'] as const) {
        // Not run against the old function: whether IT meets a deadlock here is luck (a fast runner ends the holder before the editor comes in), and its 360 statements
        // ran out of the 15 s a transaction has on a machine with a load of 25. (pl2) is that control, with no luck in it.
        const now = await race(propagateTemplateChange, mode, 7);
        console.log(`        (pl) ${mode}: deadlocks in ${ROUNDS} rounds: ${now.deadlocks}`);
        assert.equal(now.deadlocks, 0, `${mode}: this function met lockLessons in ${now.deadlocks} deadlock(s) in ${ROUNDS} rounds`);
      }
    });

    // (pl2): (pl) again, with no luck in it. (pl) is a race of two transactions 0 to 45 ms apart and says it has met a deadlock when the OLD function has, at least once in ROUNDS rounds; how often
    // that is depends on how fast the runner is (a fast one finishes the holder's 120 statements before the editor comes in, a slow one never lets them meet in the middle), and a proof that
    // wants a race to happen is a proof that sometimes does not. Here the cycle is built: the old function takes the rows as it reads them, row by row, and is given them HIGHEST id first;
    // the holder takes the LOWEST id and waits until another backend is blocked on it (pg_stat_activity, wait_event_type 'Lock'), and only
    // then asks for the rest, which the old writer already holds: 40P01.
    // The order is said in the query, not left to the heap: the old function reads with no ORDER BY, and a plan that took the rows by their dates (which rise with the ids) gave it the lowest
    // first, so that it queued and the control failed (CI 2026-12-11). The writer that holds the rows in id order first (this one) is blocked on the lowest id holding nothing, and the holder
    // goes through. (pl) lost its control to a transaction of 15 s on a machine with a load of 25: the old function sends 360 statements for 120 rows.
    await check('(pl2) the same without the luck: the holder takes the lowest id and waits for the editor to be blocked on it; the old function holds the rest by then and the cycle closes, this one holds nothing and queues', async () => {
      const heapDescending = async (rowsCount: number): Promise<string[]> => {
        await owner.calendarLesson.deleteMany({ where: { schoolId: S } });
        const ids = Array.from({ length: rowsCount }, () => randomUUID()).sort();
        const lessons = ids.map((id, index) => {
          const date = addDays('2096-08-14', 7 * index);
          return { id, schoolId: S, masterLessonId: master.id, subjectId: subject.id, studentGroupId: group.id, roomId: rooms[0]!, date: new Date(`${date}T00:00:00.000Z`), startsAt: zonedTimeToUtc(date, '08:00', TZ), endsAt: zonedTimeToUtc(date, '09:00', TZ), status: 'SCHEDULED', updatedAt: new Date() };
        });
        await owner.calendarLesson.createMany({ data: [...lessons].reverse() as never });
        await owner.calendarLessonTeacher.createMany({ data: [...ids].reverse().map((id) => ({ schoolId: S, calendarLessonId: id, teacherId: teachers[0]!, role: 'LEAD' })) as never });
        return ids;
      };
      /** The client the old function is given: its reads of the lessons come highest id first, whatever the plan. */
      const highestFirst = (tx: PrismaClient): PrismaClient =>
        new Proxy(tx, {
          get(target, property) {
            if (property === 'calendarLesson') {
              return new Proxy(target.calendarLesson, {
                get(model, name) {
                  const value = Reflect.get(model, name) as unknown;
                  if (name === 'findMany') {
                    return (args: Record<string, unknown>) => (value as (a: unknown) => Promise<unknown>).call(model, { ...args, orderBy: { id: 'desc' } });
                  }
                  return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(model) : value;
                },
              });
            }
            const value = Reflect.get(target, property) as unknown;
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        }) as PrismaClient;
      const someoneWaits = async (): Promise<boolean> => {
        for (let attempt = 0; attempt < 400; attempt += 1) {
          const [{ n }] = await owner.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;
          if (Number(n) > 0) return true;
          await sleep(25);
        }
        return false;
      };
      const outcome = async (fn: typeof propagateTemplateChange, mode: 'update' | 'publish', rowsCount: number): Promise<'deadlock' | 'queued'> => {
        const ids = await heapDescending(rowsCount);
        let lowestHeld: () => void = () => undefined;
        const holderHasTheLowest = new Promise<void>((resolve) => (lowestHeld = resolve));
        let rest: () => void = () => undefined;
        const editorIsBlocked = new Promise<void>((resolve) => (rest = resolve));
        const holder = api.withRls(adminUser, async (tx) => {
          await lockLessons(tx, [ids[0]!]);
          lowestHeld();
          await editorIsBlocked;
          await lockLessons(tx, ids.slice(1));
          throw new RolledBack();
        });
        await holderHasTheLowest;
        const editor = api.withRls(adminUser, async (tx) => {
          const client = fn === propagateTemplateChangeLegacy ? highestFirst(tx) : tx;
          await fn(client, moveFromTuesday.before, moveFromTuesday.after, mode === 'publish' ? { ...baseOptions, mode: 'publish', landing: landingContext } : baseOptions);
          throw new RolledBack();
        });
        assert.ok(await someoneWaits(), `${mode}: the editor was never blocked on the row the holder has: the proof did not begin`);
        rest();
        const settled = await Promise.all([editor, holder].map((promise) => promise.then(() => 'ok', (error: unknown) => (error instanceof RolledBack ? 'ok' : isWriteConflict(error) ? 'deadlock' : `error: ${String(error)}`))));
        const failure = settled.find((answer) => answer.startsWith('error'));
        if (failure) assert.fail(`${mode}: ${failure}`);
        return settled.includes('deadlock') ? 'deadlock' : 'queued';
      };
      for (const mode of ['update', 'publish'] as const) {
        // The control takes few rows (it sends three statements for each row it takes before it meets the holder's, and 120 rows are 360 statements in a transaction of 15 s); this function takes 120,
        // as many as the plan of a set statement needs before it stops going in id order of its own accord (12 rows it still does: it queued there before the rows were held).
        assert.equal(await outcome(propagateTemplateChangeLegacy, mode, 24), 'deadlock', `${mode}: the old function, holding the highest id first, did not close the cycle: the proof proves nothing`);
        assert.equal(await outcome(propagateTemplateChange, mode, 120), 'queued', `${mode}: this function met lockLessons in a deadlock with the rows laid out so that every unordered writer would`);
      }
    });

    /** A client whose first read of the lessons is followed by `afterTheRead`, which another connection commits before the function goes on. */
    const withAnotherWriterAfterTheRead = (tx: PrismaClient, afterTheRead: () => Promise<void>): PrismaClient =>
      new Proxy(tx, {
        get(target, property) {
          if (property === 'calendarLesson') {
            return new Proxy(target.calendarLesson, {
              get(model, name) {
                const value = Reflect.get(model, name) as unknown;
                if (name === 'findMany') {
                  return async (...args: unknown[]) => {
                    const rows = await (value as (...a: unknown[]) => Promise<unknown>).apply(model, args);
                    await afterTheRead();
                    return rows;
                  };
                }
                return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(model) : value;
              },
            });
          }
          const value = Reflect.get(target, property) as unknown;
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      }) as PrismaClient;

    await check('(pv) a row removed between the read and the write is left out of what is written and counted, in update and in publish; a raw unique-key refusal in that window is a 409', async () => {
      for (const mode of ['update', 'publish'] as const) {
        const rows = await buildRows(8);
        const victim = rows[3]!;
        const options: PropagateOptions = mode === 'publish' ? { ...baseOptions, mode: 'publish', landing: landingContext } : baseOptions;
        try {
          await api.withRls(adminUser, async (tx) => {
            const seen = withAnotherWriterAfterTheRead(tx, async () => {
              await owner.calendarLesson.delete({ where: { id: victim } });
            });
            const result = await propagateTemplateChange(seen, moveFromTuesday.before, moveFromTuesday.after, options);
            assert.equal(result.moved, 7, `${mode}: the removed row is not counted as moved`);
            assert.equal(result.removed, 0, `${mode}: and not as taken`);
            if (mode === 'publish') assert.ok(!result.movedIds.includes(victim) && result.movedIds.length === 7, `${mode}: nor named among the rows moved`);
            const left = await tx.$queryRaw<Array<{ id: string; date: string; lead: string | null }>>`
              SELECT c."id", c."date"::text AS "date", (SELECT t."teacherId" FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id" AND t."role" = 'LEAD') AS "lead"
                FROM "CalendarLessons" c WHERE c."schoolId" = ${S}::uuid ORDER BY c."date"`;
            assert.equal(left.length, 7, `${mode}: seven rows are left`);
            assert.ok(left.every((row) => row.id !== victim), `${mode}: the removed one is not written back`);
            assert.deepEqual(left.map((row) => row.date), [0, 1, 2, 4, 5, 6, 7].map((week) => addDays('2096-08-15', 7 * week)), `${mode}: the others moved a day`);
            assert.ok(left.every((row) => row.lead === teachers[1]), `${mode}: and have the new lead`);
            throw new RolledBack();
          });
        } catch (error) {
          if (!(error instanceof RolledBack)) throw error;
        }
      }

      // 'publish' writes the new lead as it judged it from the rows it read; a vikarie the new teacher became on a row since is a unique key (23505) the INSERT meets, as a
      // raw refusal (P2010), and the answer is the 409 a model call's P2002 gets (the publication's own lock keeps the writers of a vikarie out of this window; this is the net).
      const rows = await buildRows(4);
      let refused: unknown;
      try {
        await api.withRls(adminUser, async (tx) => {
          const seen = withAnotherWriterAfterTheRead(tx, async () => {
            await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: rows[1]! } });
            await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: rows[1]!, teacherId: teachers[1]!, role: 'ASSISTANT' } });
          });
          await propagateTemplateChange(seen, moveFromTuesday.before, moveFromTuesday.after, { ...baseOptions, mode: 'publish', landing: landingContext });
          throw new RolledBack();
        });
      } catch (error) {
        refused = error;
      }
      assert.ok(refused instanceof Error && !(refused instanceof RolledBack), 'the new teacher on the row since the read is refused by the unique key');
      assert.equal(rawKeyRefusal(refused), 'UNIQUE', 'as a raw statement\'s 23505');
      assert.throws(() => rethrowPrismaError(refused), ConflictException, 'and answered as a conflict, not a 500');
    });
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\npropagera probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
