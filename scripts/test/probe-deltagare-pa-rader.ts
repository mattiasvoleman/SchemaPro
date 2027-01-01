/**
 * En ändring av vem lektionen gäller når de publicerade raderna (E9, beslutet ~16:45) against a real database, as the API role under RLS, through the real services.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-deltagare-pa-rader.ts
 *
 * A calendar row carries its own copy of who else attends it (CalendarLessonGroups, CalendarLessonStudents), written when the row is laid out and rewritten by nothing:
 * a hand edit that gave a lesson an extra class left every published row without the class (43 rows, 0 copies, still so after a second publication), and the
 * class's pupils did not see the lesson, because row security and every reader that goes by the row take the classes from the copy. Now the copy is carried to the
 * upcoming planned rows that still bear the old one (lesson-audience.ts): in the edit's own transaction in Direkt, at the publication in Utkast.
 *
 *   (da) Direkt: an extra class given to a lesson is on every upcoming row, and the class's pupil sees the lesson (row security); a vikarie, a room and a note stay;
 *   (db) Direkt: a class taken off is gone from the rows, and the pupil no longer sees the lesson;
 *   (dc) Direkt: a named pupil given and taken off, and a pupil moved to the lesson for the day (an arrival, moveId) keeps the arrival and the move through both;
 *   (dc2)-(dc4) a pupil moved to the lesson and named by it too: the pupil stays when the move is taken away (the arrival becomes a copy); named off again, the row is the
 *        move's again; named first and moved after cannot happen (the unique key);
 *   (dd) Direkt: a row with attendance, a row in the past and a row whose copy (its classes, or its pupils) somebody changed are not written;
 *   (dn) Direkt: a cancelled upcoming row carries the new copy too (it is the lesson's row for its day), a cancelled row with attendance does not;
 *   (de) Direkt: the school that has not answered the question of Direkt is asked first, and a refusal leaves everything as it was; `propagate: false` writes nothing;
 *   (df) Direkt: everybody the lesson had and everybody it has is told, once each (the sum of before and after, beslutet ~17:40);
 *   (dk) Direkt: an edit that moves nothing (a lock, a list as it was) asks nothing, writes no row, resets no room and tells nobody;
 *   (dk2) Direkt: an edit that moves nothing still carries a row that has come apart from the lesson (an hour late), asks the school first and tells the class, counts that
 *         row only and leaves a room somebody gave another row alone; once the rows agree it asks nothing;
 *   (dk3) Direkt: a row a klasslärare moved for its day (a published OCCASION_MOVE) is no drift: an edit that moves nothing leaves its clock and tells nobody;
 *   (dl) Direkt: two edits of the classes at once leave every row with the second's (the lists are read again under the lesson's row lock);
 *   (dg) Direkt: an attendance registered while the edit waits for the rows is not written over (the rows are held, and the choice is made again after the lock);
 *   (dh) Utkast: a hand edit changes nothing in the calendar until the publication, which writes the copy, tells those who come and those who leave, and leaves a
 *        second publication with nothing to do; a pupil who has been deleted does not make the rows look hand-changed;
 *   (dm) Utkast: a row with attendance and a row in the past keep their participants through a publication that changes the audience (beslutet ~17:40, punkt 6);
 *   (di) the SS12000 flow sees a changed event and a changed activity and no tombstone;
 *   (dj) a restore (Direkt) that gives a lesson another audience leaves no row with the old copy: the lesson is replaced, not carried (lessonKey).
 *
 * Each in a school of its own (slug <marker>-<n>), swept whole after, and before the first. The year is in 2096, so every day of it lies ahead.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { rewriteAudience } from '../../src/calendar/lesson-audience';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { movedFromAfter } from '../../src/calendar/moved-from';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

type Owner = PrismaClient;

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
}

let failures = 0;
async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
}

/** One statement the client sent: its whole text (white space folded), the backend that took it, and when (ms after the window opened). */
interface SentStatement {
  text: string;
  backend: number | null;
  at: number;
}

/** The statements the client sends while `body` runs, counted at the driver: every connection of the process, so a task that outlives its caller (an after-commit hook) is counted too. */
async function statementsDuring(body: () => Promise<unknown>): Promise<SentStatement[]> {
  const sent: SentStatement[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  const opened = performance.now();
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push({ text: String(text).replace(/\s+/g, ' ').trim(), backend: (this as unknown as { processID?: number }).processID ?? null, at: Math.round(performance.now() - opened) });
    return query.apply(this, args);
  };
  try {
    await body();
  } finally {
    prototype.query = query;
  }
  return sent;
}

/** A statement as a person can tell it from the others: the start and the end of it (Prisma's reads begin alike and differ in the WHERE), with where and when it was sent. */
function describeStatement(statement: SentStatement): string {
  const shown = statement.text.length > 170 ? `${statement.text.slice(0, 100)} ... ${statement.text.slice(-60)}` : statement.text;
  return `${statement.at} ms, backend ${statement.backend}: ${shown}`;
}

const MARKER = 'probe-deltagare';
const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

interface School {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  /** Wednesday 10:00-11:00 of 7A, with T1: the lesson the rows are about. */
  wednesday: string;
  teacherId: string;
  secondTeacherId: string;
  groupId: string;
  subjectId: string;
  roomId: string;
  /** 7B and 7C, each with a pupil; and a pupil of 7A. */
  b: { groupId: string; pupilId: string; pupilUser: AuthenticatedUser };
  c: { groupId: string; pupilId: string };
  a: { pupilId: string };
}

async function givenSchool(owner: Owner, suffix: string): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
    owner.user.create({
      data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Deltagare', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra },
    });
  const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const teacher = await person('T1', 'TEACHER');
  const second = await person('T2', 'TEACHER');
  const year = await owner.academicYear.create({
    data: { schoolId: school.id, name: slug, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true },
  });
  const klass = (key: string) => owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name: `${slug} ${key}`, kind: 'CLASS', gradeLevel: 7 } });
  const groupA = await klass('7A');
  const groupB = await klass('7B');
  const groupC = await klass('7C');
  const pupilA = await person('A1', 'STUDENT', { studentGroupId: groupA.id });
  const pupilB = await person('B1', 'STUDENT', { studentGroupId: groupB.id });
  const pupilC = await person('C1', 'STUDENT', { studentGroupId: groupC.id });
  const subject = await owner.subject.create({ data: { schoolId: school.id, name: `${slug} matte` } });
  const room = await owner.room.create({ data: { schoolId: school.id, name: `${slug} sal 1`, capacity: 30 } });
  const wednesday = await owner.masterLesson.create({
    data: { schoolId: school.id, academicYearId: year.id, subjectId: subject.id, studentGroupId: groupA.id, teacherId: teacher.id, roomId: room.id, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00') },
  });
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' },
    wednesday: wednesday.id,
    teacherId: teacher.id,
    secondTeacherId: second.id,
    groupId: groupA.id,
    subjectId: subject.id,
    roomId: room.id,
    b: { groupId: groupB.id, pupilId: pupilB.id, pupilUser: { authId: pupilB.authId, userId: pupilB.id, schoolId: school.id, role: Role.STUDENT, hrRead: false, channel: 'OTHER' } },
    c: { groupId: groupC.id, pupilId: pupilC.id },
    a: { pupilId: pupilA.id },
  };
}

/** The real notice service: what the school is told is read back from the inbox rows (nothing is sent beyond them). */
function servicesOf(api: PrismaService) {
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const telling = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const calendar = new CalendarService(api);
  const versions = new ScheduleVersionsService(api, telling);
  const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
  return {
    versions,
    masters: new MasterLessonsService(api, realtime, telling),
    publications: new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), telling, realtime, versions),
    drafts: new DraftService(api, calendar, versions, realtime),
    reach: new DirectReachService(api),
  };
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };
  type Svc = ReturnType<typeof servicesOf>;
  const inSchool = async (suffix: string, body: (s: School, svc: Svc) => Promise<void>) => {
    await body(await givenSchool(owner, suffix), servicesOf(api));
  };

  /** The grundschema published in Direkt, and the school's answer to the question of Direkt given. */
  const published = async (s: School, svc: Svc, answered = true) => {
    await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
    if (answered) await svc.reach.acknowledge(s.admin);
  };
  /** Waits (at most two seconds) until no connection of the API's role is in a transaction, which is when what a call started on its own, after it had returned, is over. */
  const apiRole = decodeURIComponent(new URL(previous ?? 'postgresql://app_authenticated@localhost/x').username);
  const settled = async () => {
    for (let tries = 0; tries < 200; tries++) {
      const [{ busy }] = await owner.$queryRaw<Array<{ busy: number }>>`SELECT count(*)::int AS "busy" FROM pg_stat_activity WHERE usename = ${apiRole} AND pid <> pg_backend_pid() AND state <> 'idle'`;
      if (busy === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  /** The same, and the school switched to Utkast. */
  const drafted = async (s: School, svc: Svc) => {
    await published(s, svc);
    await svc.drafts.switchMode('DRAFT', s.admin);
  };
  const publishDraft = (s: School, svc: Svc) => svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
  const rowsOf = (s: School, masterLessonId = s.wednesday) =>
    owner.calendarLesson.findMany({ where: { masterLessonId }, select: { id: true, date: true, startsAt: true, roomId: true, note: true, teachers: { select: { role: true, teacherId: true } } }, orderBy: [{ date: 'asc' }, { id: 'asc' }] });
  const groupCopies = async (rowIds: string[]) =>
    (await owner.calendarLessonGroup.findMany({ where: { calendarLessonId: { in: rowIds } }, select: { studentGroupId: true, calendarLessonId: true } }));
  const pupilCopies = async (rowIds: string[]) =>
    (await owner.calendarLessonStudent.findMany({ where: { calendarLessonId: { in: rowIds } }, select: { studentId: true, calendarLessonId: true, moveId: true } }));
  /** A vikarie on one published row, as assigning one leaves it: the lead's row is replaced by the vikarie's. */
  const substitute = async (rowId: string, s: School) => {
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: rowId, role: 'LEAD' } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: rowId, teacherId: s.secondTeacherId, role: 'SUBSTITUTE' } });
  };
  /** What a pupil sees of the lesson, as the pupil: through row security. */
  const seenBy = (pupil: AuthenticatedUser, s: School) =>
    api.withRls(pupil, (tx) => tx.calendarLesson.count({ where: { masterLessonId: s.wednesday } }));
  /** The families' notices: the lesson's teachers are told of the change too (teacher-notices.ts), and counted by `taughtNoticesOf`. */
  const noticesOf = async (s: School) => {
    const rows = await owner.notification.findMany({ where: { schoolId: s.schoolId, type: 'SCHEDULE_CHANGED', user: { role: { not: 'TEACHER' } } }, select: { userId: true } });
    return rows.map((row) => row.userId).sort();
  };

  await sweep();
  try {
    await check('(da) an extra class given to a lesson is on every upcoming row, and the class\'s pupil sees the lesson; a vikarie, a room and a note stay', async () => {
      await inSchool('a', async (s, svc) => {
        await published(s, svc);
        const before = await rowsOf(s);
        assert.ok(before.length > 30);
        await substitute(before[3]!.id, s);
        await owner.calendarLesson.update({ where: { id: before[5]!.id }, data: { note: 'Prov i dag' } });
        assert.equal(await seenBy(s.b.pupilUser, s), 0, 'the class has no part in the lesson');

        const answer = await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin);

        const rows = await rowsOf(s);
        assert.equal(answer.audienceLessons, rows.length, 'the answer says how many published lessons were given the new participants (additive)');
        assert.deepEqual(rows.map((row) => row.id), before.map((row) => row.id), 'the same rows: nothing was laid out again');
        const copies = await groupCopies(rows.map((row) => row.id));
        assert.equal(copies.filter((copy) => copy.studentGroupId === s.b.groupId).length, rows.length, 'every upcoming row carries the class (before: 0 of ' + rows.length + ')');
        assert.equal(await seenBy(s.b.pupilUser, s), rows.length, 'and the class\'s pupil sees the lesson, every time it is held');
        assert.ok(rows.find((row) => row.id === before[3]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'the vikarie is still on the row');
        assert.equal(rows.find((row) => row.id === before[5]!.id)!.note, 'Prov i dag', 'and the note');
        assert.ok(rows.every((row) => row.roomId === s.roomId), 'and the room');
      });
    });

    await check('(db) a class taken off the lesson is gone from the rows, and its pupil no longer sees the lesson', async () => {
      await inSchool('b', async (s, svc) => {
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: s.b.groupId } });
        await published(s, svc);
        const before = await rowsOf(s);
        assert.equal(await seenBy(s.b.pupilUser, s), before.length, 'the class has the lesson');

        await svc.masters.update(s.wednesday, { extraGroupIds: [] }, s.admin);

        assert.deepEqual((await groupCopies((await rowsOf(s)).map((row) => row.id))), [], 'no row carries the class (before: all of them)');
        assert.equal(await seenBy(s.b.pupilUser, s), 0, 'and the pupil does not see the lesson in the calendar (before: every row)');
      });
    });

    await check('(dc) a named pupil given and taken off, and a pupil moved to the lesson for the day keeps the arrival and the move through both', async () => {
      await inSchool('c', async (s, svc) => {
        // A parallel lesson of 7B at the same hour, from which the pupil of 7B is moved to the Wednesday lesson of 7A for one day.
        const parallel = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.b.groupId, teacherId: s.secondTeacherId, roomId: null, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00') },
        });
        await published(s, svc);
        const rows = await rowsOf(s);
        const from = (await rowsOf(s, parallel.id))[4]!;
        const into = rows[4]!;
        assert.equal(from.date.getTime(), into.date.getTime());
        const move = await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: s.b.pupilId, fromLessonId: from.id, toLessonId: into.id } });
        await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: into.id, studentId: s.b.pupilId, moveId: move.id } });

        await svc.masters.update(s.wednesday, { studentIds: [s.c.pupilId] }, s.admin);
        let copies = await pupilCopies(rows.map((row) => row.id));
        assert.equal(copies.filter((copy) => copy.studentId === s.c.pupilId).length, rows.length, 'the named pupil is on every upcoming row');
        assert.deepEqual(copies.filter((copy) => copy.moveId !== null).map((copy) => copy.calendarLessonId), [into.id], 'and the arrival is still the arrival, not a copy');

        await svc.masters.update(s.wednesday, { studentIds: [] }, s.admin);
        copies = await pupilCopies(rows.map((row) => row.id));
        assert.deepEqual(copies.map((copy) => `${copy.calendarLessonId}:${copy.studentId}:${copy.moveId !== null}`), [`${into.id}:${s.b.pupilId}:true`], 'no copy is left: only the arrival, which is the move\'s');
        assert.equal(await owner.lessonPupilMove.count({ where: { id: move.id } }), 1, 'and the move stands (a delete of the arrival would have taken it)');
      });
    });

    // A pupil moved to the lesson for a day and named by the lesson too (beslutet ~17:40, in both orders). The judge refuses to name a pupil whose own class has a parallel
    // lesson at the same hour, so what the lesson's naming does to the row is asked of the rewrite itself, with the audience a PATCH would have carried.
    const movedAndNamed = async (suffix: string, body: (s: School, svc: Svc, rows: Awaited<ReturnType<typeof rowsOf>>, into: { id: string }, moveId: string) => Promise<void>) =>
      inSchool(suffix, async (s, svc) => {
        const parallel = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.b.groupId, teacherId: s.secondTeacherId, roomId: null, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00') },
        });
        await published(s, svc);
        const rows = await rowsOf(s);
        const from = (await rowsOf(s, parallel.id))[4]!;
        const into = rows[4]!;
        const move = await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: s.b.pupilId, fromLessonId: from.id, toLessonId: into.id } });
        await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: into.id, studentId: s.b.pupilId, moveId: move.id } });
        await body(s, svc, rows, into, move.id);
      });
    const rewriteNamed = (s: School, before: string[], after: string[]) =>
      api.withRls(s.admin, (tx) =>
        rewriteAudience(tx, { schoolId: s.schoolId, masterLessonId: s.wednesday, before: { groupIds: [], studentIds: before }, after: { groupIds: [], studentIds: after }, now: new Date() }),
      );
    const rowsOfPupil = async (rows: Array<{ id: string }>, pupilId: string) => (await pupilCopies(rows.map((row) => row.id))).filter((copy) => copy.studentId === pupilId);

    await check('(dc2) moved here first, named by the lesson after: the pupil stays on the row when the move is taken away (the arrival is turned into a copy)', async () => {
      await movedAndNamed('c2', async (s, _svc, rows, into, moveId) => {
        const written = await rewriteNamed(s, [], [s.b.pupilId]);
        assert.equal(written.rows, rows.length);
        const copies = await rowsOfPupil(rows, s.b.pupilId);
        assert.equal(copies.length, rows.length, 'one row for the pupil on every row: a copy, and on the one with the arrival too');
        assert.deepEqual(copies.filter((copy) => copy.moveId !== null), [], 'no row of the pupil is the move\'s now: the arrival is a copy');
        assert.equal(await owner.lessonPupilMove.count({ where: { id: moveId } }), 1, 'and the move stands (the pupil is still hidden from the lesson they were moved from)');
        // The move is taken away (Ångra): its arrival goes with it by the key, and the copy is not an arrival, so it stays. Before: the pupil was gone from the row.
        await owner.lessonPupilMove.delete({ where: { id: moveId } });
        assert.ok((await rowsOfPupil(rows, s.b.pupilId)).some((copy) => copy.calendarLessonId === into.id), 'the pupil is still on the lesson they were moved to, because the lesson names them');
        assert.equal((await rowsOfPupil(rows, s.b.pupilId)).length, rows.length);
      });
    });

    await check('(dc3) moved here, named, and named off again: the row is the move\'s again, and goes with the move', async () => {
      await movedAndNamed('c3', async (s, _svc, rows, into, moveId) => {
        await rewriteNamed(s, [], [s.b.pupilId]);
        const written = await rewriteNamed(s, [s.b.pupilId], []);
        assert.equal(written.rows, rows.length);
        const copies = await rowsOfPupil(rows, s.b.pupilId);
        assert.deepEqual(copies.map((copy) => `${copy.calendarLessonId}:${copy.moveId === moveId}`), [`${into.id}:true`], 'only the arrival is left, the move\'s again (before: the pupil\'s copy was deleted and the move with it)');
        assert.equal(await owner.lessonPupilMove.count({ where: { id: moveId } }), 1, 'and the move stands');
        await owner.lessonPupilMove.delete({ where: { id: moveId } });
        assert.deepEqual(await rowsOfPupil(rows, s.b.pupilId), [], 'taken away, the move takes its arrival with it: the lesson does not name the pupil');
      });
    });

    await check('(dc4) named first, moved here after: the database refuses the arrival (one row of a pupil on a lesson), so the other order cannot happen', async () => {
      await movedAndNamed('c4', async (s, _svc, rows, into, moveId) => {
        // Start again from the lesson naming the pupil and no move.
        await owner.lessonPupilMove.delete({ where: { id: moveId } });
        await rewriteNamed(s, [], [s.b.pupilId]);
        assert.equal((await rowsOfPupil(rows, s.b.pupilId)).length, rows.length);
        const parallelRow = await owner.calendarLesson.findFirstOrThrow({ where: { studentGroupId: s.b.groupId, date: (await rowsOf(s))[4]!.date }, select: { id: true } });
        const refused = await owner
          .$transaction(async (tx) => {
            const move = await tx.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: s.b.pupilId, fromLessonId: parallelRow.id, toLessonId: into.id } });
            await tx.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: into.id, studentId: s.b.pupilId, moveId: move.id } });
          })
          .then(() => null, (error: unknown) => error as { code?: string });
        assert.equal(refused?.code, 'P2002', 'the arrival of a pupil the lesson names is refused by the unique key');
        assert.equal(await owner.lessonPupilMove.count({ where: { studentId: s.b.pupilId } }), 0, 'and the move with it');
      });
    });

    await check('(dd) a row with attendance, a row in the past and a row whose copy somebody changed are not written', async () => {
      await inSchool('d', async (s, svc) => {
        await published(s, svc);
        const rows = await rowsOf(s);
        const [past, attended, changed, changedPupil] = [rows[0]!, rows[1]!, rows[2]!, rows[3]!];
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "date" = '2000-01-05', "startsAt" = '2000-01-05T09:00:00Z', "endsAt" = '2000-01-05T10:00:00Z' WHERE "id" = ${past.id}::uuid`;
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: attended.id, studentId: s.a.pupilId, status: 'PRESENT' } });
        await owner.calendarLessonGroup.create({ data: { schoolId: s.schoolId, calendarLessonId: changed.id, studentGroupId: s.c.groupId } });
        // Another row has its class copy as the grundschema had it and a pupil somebody added to it by hand: the row bears something else than the old, as a whole.
        await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: changedPupil.id, studentId: s.c.pupilId } });

        await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin);

        const copies = await groupCopies(rows.map((row) => row.id));
        const of = (id: string) => copies.filter((copy) => copy.calendarLessonId === id).map((copy) => copy.studentGroupId);
        assert.deepEqual(of(past.id), [], 'a row in the past is not written');
        assert.deepEqual(of(attended.id), [], 'a row with attendance is not written');
        assert.deepEqual(of(changed.id), [s.c.groupId], 'a row whose copy somebody changed keeps it');
        assert.deepEqual(of(changedPupil.id), [], 'and so does a row whose pupils somebody changed, though its classes are as they were');
        assert.equal(copies.filter((copy) => copy.studentGroupId === s.b.groupId).length, rows.length - 4, 'every other row bears the class');
      });
    });

    await check('(dn) a cancelled row carries the new audience too, so the class the lesson was given sees it the day it is reinstated, and the class it was taken from does not', async () => {
      await inSchool('n', async (s, svc) => {
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: s.b.groupId } });
        await published(s, svc);
        const rows = await rowsOf(s);
        const cancelled = rows[5]!;
        const attended = rows[6]!;
        await owner.calendarLesson.update({ where: { id: cancelled.id }, data: { status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE', note: 'Sjuk' } });
        await owner.calendarLesson.update({ where: { id: attended.id }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: attended.id, studentId: s.a.pupilId, status: 'PRESENT' } });

        await svc.masters.update(s.wednesday, { extraGroupIds: [s.c.groupId] }, s.admin);

        const copies = await groupCopies([cancelled.id, attended.id]);
        assert.deepEqual(copies.filter((copy) => copy.calendarLessonId === cancelled.id).map((copy) => copy.studentGroupId), [s.c.groupId], 'the cancelled row has the lesson\'s class now (before: the old one)');
        assert.deepEqual(copies.filter((copy) => copy.calendarLessonId === attended.id).map((copy) => copy.studentGroupId), [s.b.groupId], 'a row with attendance keeps who it had');
        await owner.calendarLesson.update({ where: { id: cancelled.id }, data: { status: 'SCHEDULED', cancelCause: null } });
        const seenRow = (pupil: AuthenticatedUser) => api.withRls(pupil, (tx) => tx.calendarLesson.count({ where: { id: cancelled.id } }));
        assert.equal(await seenRow(s.b.pupilUser), 0, 'reinstated, the class that was taken off does not see the lesson');
      });
    });

    await check('(de) the school that has not answered is asked first and a refusal leaves everything as it was; propagate:false writes nothing', async () => {
      await inSchool('e', async (s, svc) => {
        await published(s, svc, false);
        const rows = await rowsOf(s);
        const refused = await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin).then(
          () => null,
          (error: unknown) => (error as { getResponse?: () => { code?: string } }).getResponse?.(),
        );
        assert.equal(refused?.code, 'DIRECT_REACH_UNANSWERED', 'the edit reaches families, so the school is asked');
        assert.deepEqual(await groupCopies(rows.map((row) => row.id)), [], 'no row was written');
        assert.equal(await owner.masterLessonGroup.count({ where: { masterLessonId: s.wednesday } }), 0, 'and the lesson is as it was: the edit is rolled back whole');
        assert.deepEqual(await noticesOf(s), [], 'nobody was told');

        // The caller's word that the calendar is not to be touched is kept: nothing is asked and nothing is written to the rows.
        await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId], propagate: false }, s.admin);
        assert.equal(await owner.masterLessonGroup.count({ where: { masterLessonId: s.wednesday } }), 1, 'the lesson has the class');
        assert.deepEqual(await groupCopies(rows.map((row) => row.id)), [], 'and no row has it: propagate: false');
      });
    });

    await check('(df) everybody the lesson had and everybody it has is told, once each: those who come, those who leave and those who stay; the pupils of a class that was taken off too', async () => {
      await inSchool('f', async (s, svc) => {
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: s.b.groupId } });
        await owner.masterLessonStudent.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentId: s.b.pupilId } });
        await published(s, svc);
        assert.deepEqual(await noticesOf(s), []);

        // 7B goes and 7C comes. The pupil of 7B is named on the lesson, so stays; the pupil of 7A stays: all three are told, once.
        await svc.masters.update(s.wednesday, { extraGroupIds: [s.c.groupId] }, s.admin);
        assert.deepEqual(await noticesOf(s), [s.a.pupilId, s.b.pupilId, s.c.pupilId].sort(), 'the sum of the lesson\'s people before and after (before: only the one who came)');
        assert.equal(await owner.notification.count({ where: { schoolId: s.schoolId, type: 'SCHEDULE_CHANGED', user: { role: 'TEACHER' } } }), 1, 'and the lesson\'s teacher, once');

        // Nobody else but the lesson's own class: the pupil of 7C goes, and the named pupil of 7B.
        await svc.masters.update(s.wednesday, { extraGroupIds: [], studentIds: [] }, s.admin);
        const told = await noticesOf(s);
        assert.equal(told.filter((id) => id === s.a.pupilId).length, 2, 'the pupil of 7A, the lesson\'s own class, hears of each change');
        assert.equal(told.filter((id) => id === s.b.pupilId).length, 2, 'the pupil of 7B, who leaves, is told it is gone from the week');
        assert.equal(told.filter((id) => id === s.c.pupilId).length, 2, 'and the pupil of 7C');
      });
    });

    await check('(dk) an edit that moves nothing asks nothing, writes no row and tells nobody: a lock, a list that is as it was', async () => {
      await inSchool('k', async (s, svc) => {
        await published(s, svc, false);
        const rows = await rowsOf(s);
        const other = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 2', capacity: 30 } });
        await owner.calendarLesson.update({ where: { id: rows[3]!.id }, data: { roomId: other.id } });
        const result = await svc.masters.update(s.wednesday, { isLocked: true }, s.admin);
        assert.equal(result.propagatedLessons, 0, 'no row was moved (before: every row, 43 of them, and the school was asked first)');
        assert.equal((await rowsOf(s)).find((row) => row.id === rows[3]!.id)!.roomId, other.id, 'the room somebody gave one row for a day is still its room (before: reset to the lesson\'s)');
        const same = await svc.masters.update(s.wednesday, { extraGroupIds: [], studentIds: [], isLocked: false }, s.admin);
        assert.equal(same.propagatedLessons, 0);
        assert.equal(await owner.masterLessonGroup.count({ where: { masterLessonId: s.wednesday } }), 0);
        assert.deepEqual(await noticesOf(s), [], 'and nobody was told that the schedule changed');
      });
    });

    await check('(dk2) an edit that moves nothing still carries a row that has come apart from the lesson, as every edit did before, asks the school first and tells the class; it counts that row only and leaves a room alone', async () => {
      await inSchool('k2', async (s, svc) => {
        await published(s, svc, false);
        const rows = await rowsOf(s);
        const other = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 2', capacity: 30 } });
        await owner.calendarLesson.update({ where: { id: rows[3]!.id }, data: { roomId: other.id } });
        // An earlier edit with propagate: false, or a lesson that was parked while its rows stood: one row an hour late.
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "startsAt" = "startsAt" + interval '1 hour', "endsAt" = "endsAt" + interval '1 hour' WHERE "id" = ${rows[5]!.id}::uuid`;
        const late = (await owner.calendarLesson.findUniqueOrThrow({ where: { id: rows[5]!.id }, select: { startsAt: true } })).startsAt;

        // A lock or an unlock that moves nothing: the row that came apart is reached, so the school is asked, and nothing is written until it has answered.
        for (const patch of [{ isLocked: true }, { isLocked: false }]) {
          const refused = await svc.masters.update(s.wednesday, patch, s.admin).then(
            () => null,
            (error: unknown) => (error as { getResponse?: () => { code?: string } }).getResponse?.(),
          );
          assert.equal(refused?.code, 'DIRECT_REACH_UNANSWERED', `the edit ${JSON.stringify(patch)} reaches a row, so the school is asked`);
        }
        assert.equal((await owner.calendarLesson.findUniqueOrThrow({ where: { id: rows[5]!.id }, select: { startsAt: true } })).startsAt.getTime(), late.getTime(), 'and the row is as it was');

        await svc.reach.acknowledge(s.admin);
        const result = await svc.masters.update(s.wednesday, { isLocked: false }, s.admin);
        assert.equal(result.propagatedLessons, 1, 'only the row that had come apart is counted (before: all of them)');
        const healed = (await owner.calendarLesson.findUniqueOrThrow({ where: { id: rows[5]!.id }, select: { startsAt: true } })).startsAt;
        assert.equal(healed.getTime(), late.getTime() - 3600_000, 'and it is carried back to the lesson\'s clock');
        assert.equal((await rowsOf(s)).find((row) => row.id === rows[3]!.id)!.roomId, other.id, 'the room somebody gave another row for a day is still its room');
        assert.deepEqual(await noticesOf(s), [s.a.pupilId], 'the class is told, once, since a row moved');
        // And now that the rows agree, the same edit asks nothing and writes nothing.
        const again = await svc.masters.update(s.wednesday, { isLocked: false }, s.admin);
        assert.equal(again.propagatedLessons, 0);
        assert.deepEqual(await noticesOf(s), [s.a.pupilId], 'and tells nobody');
      });
    });

    await check('(pc) the statements of a change of the teacher of a published lesson do not depend on its rows: 43 rows send what 6 send (before: three for each row)', async () => {
      await inSchool('pc', async (s, svc) => {
        // The long lesson is the Wednesday 10:00 one (43 rows); a short one ends after six weeks, of class 7C at 11:00 (the vikarie of neither is in the way).
        const short = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.c.groupId, teacherId: s.teacherId, roomId: null, dayOfWeek: 3, startTime: time('11:00'), endTime: time('12:00'), endDate: new Date('2096-09-24T00:00:00.000Z') },
        });
        await published(s, svc);
        const longRows = await rowsOf(s);
        const shortRows = await rowsOf(s, short.id);
        assert.ok(longRows.length > 30 && shortRows.length >= 5 && shortRows.length <= 8, `the lessons have ${longRows.length} and ${shortRows.length} rows`);
        const sentFor = (id: string) => statementsDuring(() => svc.masters.update(id, { teacherId: s.secondTeacherId }, s.admin));
        // A publication checks the external bookings in an after-commit hook (flagExternalClashesAfterCommit): a transaction of its own on another connection, started by setImmediate when
        // the publication has committed and not waited for. The window counts every statement of the process, so a hook that is still running when it opens is counted for the lesson
        // (37 against 36, once, on 2026-11-30: here it ends four milliseconds before published() returns). Each window opens when no connection of the API's role is in a transaction.
        const sentAfterQuiet = async (id: string) => {
          await settled();
          return sentFor(id);
        };
        const sentForMany = await sentAfterQuiet(s.wednesday);
        const sentForFew = await sentAfterQuiet(short.id);
        const [many, few] = [sentForMany.length, sentForFew.length];
        // Every statement of the process is counted: when the two differ, the log says by which (2026-11-30: 37 against 36, once, and nothing said which one it was). What is said is what one
        // window holds more of than the other, by whole text, with the backend that took it and how long after the window opened: a statement of another connection, or one that comes late,
        // is a task that outlived the call that started it, and not something the lesson's rows made.
        if (many !== few) {
          const extra = (of: SentStatement[], than: SentStatement[]) => {
            const left = than.map((statement) => statement.text);
            return of.filter((statement) => {
              const at = left.indexOf(statement.text);
              if (at >= 0) left.splice(at, 1);
              return at < 0;
            });
          };
          console.log(
            `        (pc) only for the long lesson: ${JSON.stringify(extra(sentForMany, sentForFew).map(describeStatement))}; only for the short: ${JSON.stringify(extra(sentForFew, sentForMany).map(describeStatement))}`,
          );
        }
        console.log(`        (pc) a new teacher: ${many} statements for ${longRows.length} rows, ${few} for ${shortRows.length}`);
        assert.equal(many, few, 'as many statements for the long lesson as for the short');
        assert.ok(many <= 80, `and not many (before: ${longRows.length * 3} for the rows alone): ${many}`);
        const lead = await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: { in: longRows.map((row) => row.id) } }, select: { teacherId: true, role: true } });
        assert.ok(lead.length === longRows.length && lead.every((entry) => entry.teacherId === s.secondTeacherId && entry.role === 'LEAD'), 'every row has the new teacher as its lead');
      });
    });

    await check('(dk3) a row a klasslärare has moved for its day is no drift: an edit that moves nothing leaves its clock, and asks and tells nobody', async () => {
      await inSchool('k3', async (s, svc) => {
        await published(s, svc, true);
        const rows = await rowsOf(s);
        const target = (await owner.calendarLesson.findUniqueOrThrow({ where: { id: rows[6]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } }));
        // What moveOccasion writes for a published OCCASION_MOVE: the day's lesson on another clock, and the record of the klasslärare's change.
        const movedStart = new Date(target.startsAt.getTime() + 3 * 3600_000);
        const later = { startsAt: movedStart, endsAt: new Date(target.endsAt.getTime() + 3 * 3600_000) };
        await owner.calendarLesson.update({ where: { id: target.id }, data: { ...later, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: target.id } }), later) } });
        await owner.classTeacherChange.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: target.id,
            date: target.date, targetDate: target.date, targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x', baseSnapshot: {}, publishedAt: new Date(),
          },
        });
        const before = await noticesOf(s);
        const result = await svc.masters.update(s.wednesday, { isLocked: true }, s.admin);
        assert.equal(result.propagatedLessons, 0, 'no row is moved by a lock (before: the row the klasslärare moved was carried back to the lesson\'s clock)');
        assert.equal((await owner.calendarLesson.findUniqueOrThrow({ where: { id: target.id }, select: { startsAt: true } })).startsAt.getTime(), movedStart.getTime(), 'and the day keeps the clock the klasslärare gave it');
        assert.deepEqual(await noticesOf(s), before, 'and the class is told nothing');
        // A row that came apart without such a move is still carried back (the control: (dk2) says it in full).
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "startsAt" = "startsAt" + interval '1 hour', "endsAt" = "endsAt" + interval '1 hour' WHERE "id" = ${rows[8]!.id}::uuid`;
        const again = await svc.masters.update(s.wednesday, { isLocked: false }, s.admin);
        assert.equal(again.propagatedLessons, 1, 'only the row that came apart by itself is carried back');
      });
    });

    // The edit holds the rows FOR UPDATE in a statement of its own and chooses the rows to write in the next, so that an attendance that was registered just before the
    // lock is seen: a single statement chose them before it waited, and wrote over a row that had been given attendance meanwhile. The registration here is held open
    // (its foreign key takes the row FOR KEY SHARE, which the edit's lock waits for) and committed while the edit waits.
    const holder = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
    await holder.connect();
    try {
      await check('(dg) an attendance registered while the edit waits for the rows is not written over', async () => {
        await inSchool('g', async (s, svc) => {
          await published(s, svc);
          const rows = await rowsOf(s);
          const target = rows[7]!;
          await holder.query('BEGIN');
          await holder.query(`INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", "status", "updatedAt") VALUES ($1, $2, $3, 'PRESENT', now())`, [s.schoolId, target.id, s.a.pupilId]);
          let finished: unknown = 'pending';
          const edit = svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin).then(
            (result) => (finished = result),
            (error: unknown) => (finished = error),
          );
          await new Promise((resolve) => setTimeout(resolve, 1500));
          assert.equal(finished, 'pending', 'the edit is waiting for the row the registration holds');
          await holder.query('COMMIT');
          await edit;
          assert.ok(!((finished as unknown) instanceof Error), `the edit went through: ${String(finished)}`);
          const copies = await groupCopies(rows.map((row) => row.id));
          assert.deepEqual(copies.filter((copy) => copy.calendarLessonId === target.id), [], 'the row that was given attendance meanwhile is not written');
          assert.equal(copies.filter((copy) => copy.studentGroupId === s.b.groupId).length, rows.length - 1, 'and every other row is');
        });
      });

      await check('(dl) two edits of the lesson\'s classes at once: the second compares with the list the first left and not the one it read before, so every row ends with the second\'s', async () => {
        await inSchool('l', async (s, svc) => {
          await published(s, svc);
          const rows = await rowsOf(s);
          // A row held by a registration in flight makes the first edit wait for its rows (as in (dg)); the second reads the lesson meanwhile, before the first has committed.
          await holder.query('BEGIN');
          await holder.query(`INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", "status", "updatedAt") VALUES ($1, $2, $3, 'PRESENT', now())`, [s.schoolId, rows[7]!.id, s.a.pupilId]);
          const settle = (promise: Promise<unknown>) => promise.then(() => 'done', (error: unknown) => (error instanceof Error ? error.message : String(error)));
          const first = settle(svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin));
          await new Promise((resolve) => setTimeout(resolve, 600));
          const second = settle(svc.masters.update(s.wednesday, { extraGroupIds: [s.c.groupId] }, s.admin));
          await new Promise((resolve) => setTimeout(resolve, 900));
          await holder.query('COMMIT');
          assert.deepEqual([await first, await second], ['done', 'done']);
          const lesson = await owner.masterLessonGroup.findMany({ where: { masterLessonId: s.wednesday }, select: { studentGroupId: true } });
          assert.deepEqual(lesson.map((group) => group.studentGroupId), [s.c.groupId], 'the lesson has the second\'s class');
          const copies = await groupCopies(rows.map((row) => row.id));
          assert.deepEqual(copies.filter((copy) => copy.studentGroupId === s.b.groupId), [], 'no row has the first\'s class any more (before: every row but one kept it, and the lesson did not name it)');
          assert.equal(copies.filter((copy) => copy.studentGroupId === s.c.groupId).length, rows.length - 1, 'and every row that could be written has the second\'s (the one with attendance is not)');
        });
      });
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end().catch(() => undefined);
    }

    await check('(dh) Utkast: a hand edit changes nothing in the calendar until the publication, which writes the copy, tells those who come, and leaves a second publication nothing to do', async () => {
      await inSchool('h', async (s, svc) => {
        await drafted(s, svc);
        const rows = await rowsOf(s);
        await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin);
        assert.deepEqual(await groupCopies(rows.map((row) => row.id)), [], 'the edit is a draft: no row is written');
        const state = await svc.drafts.state(s.yearId, s.admin);
        assert.equal(state.changed.length, 1);
        assert.deepEqual(await noticesOf(s), []);

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.audience, rows.length, 'the publication writes the copy of every upcoming row');
        assert.deepEqual([outcome.draft!.moved, outcome.draft!.removed, outcome.draft!.adopted], [0, 0, 0]);
        assert.equal((await groupCopies(rows.map((row) => row.id))).filter((copy) => copy.studentGroupId === s.b.groupId).length, rows.length);
        assert.equal(await seenBy(s.b.pupilUser, s), rows.length, 'and the class\'s pupil sees the lesson');
        assert.deepEqual(await noticesOf(s), [s.a.pupilId, s.b.pupilId].sort(), 'the pupil who comes and the pupil who stays are told, once each');

        const again = await publishDraft(s, svc);
        assert.equal(again.draft!.audience, 0, 'a second publication has nothing to write');
        assert.deepEqual(await noticesOf(s), [s.a.pupilId, s.b.pupilId].sort(), 'and tells nobody');
      });
    });

    await check('(dh2) Utkast: a pupil who has been deleted does not make the rows look hand-changed, and those who leave are told', async () => {
      await inSchool('h2', async (s, svc) => {
        await owner.masterLessonStudent.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentId: s.c.pupilId } });
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: s.b.groupId } });
        await drafted(s, svc);
        const rows = await rowsOf(s);
        // The pupil of 7C is deleted: both copies go with it (a cascade), and the publication's snapshot still names the pupil in its array.
        await owner.user.delete({ where: { id: s.c.pupilId } });
        // The draft takes 7B off the lesson.
        await svc.masters.update(s.wednesday, { extraGroupIds: [] }, s.admin);
        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.audience, rows.length, 'every row is written: what the snapshot remembers of the deleted pupil is not held against the rows (before the filter: 0 rows)');
        assert.deepEqual(await groupCopies(rows.map((row) => row.id)), []);
        assert.equal(await seenBy(s.b.pupilUser, s), 0);
        assert.deepEqual(await noticesOf(s), [s.a.pupilId, s.b.pupilId].sort(), 'the pupil of 7B who leaves the lesson is told, once, and so is the one who stays');
      });
    });

    await check('(dh3) Utkast: an edit that is discarded before the publication changes no row, and the next publication has nothing to do', async () => {
      await inSchool('h3', async (s, svc) => {
        await drafted(s, svc);
        const rows = await rowsOf(s);
        await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin);
        await svc.drafts.discard(s.yearId, s.admin);
        assert.deepEqual(await groupCopies(rows.map((row) => row.id)), []);
        const outcome = await publishDraft(s, svc);
        assert.deepEqual([outcome.draft!.audience, outcome.draft!.moved, outcome.draft!.removed, outcome.draft!.adopted], [0, 0, 0, 0]);
      });
    });

    await check('(dm) Utkast: a row with attendance and a row in the past keep their participants through a publication that changes the lesson\'s audience', async () => {
      await inSchool('m', async (s, svc) => {
        await drafted(s, svc);
        const rows = await rowsOf(s);
        const [past, attended] = [rows[0]!, rows[1]!];
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "date" = '2000-01-05', "startsAt" = '2000-01-05T09:00:00Z', "endsAt" = '2000-01-05T10:00:00Z' WHERE "id" = ${past.id}::uuid`;
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: attended.id, studentId: s.a.pupilId, status: 'PRESENT' } });
        await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin);

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.audience, rows.length - 2, 'every row but the two that have happened is written');
        const copies = await groupCopies(rows.map((row) => row.id));
        const of = (id: string) => copies.filter((copy) => copy.calendarLessonId === id).map((copy) => copy.studentGroupId);
        assert.deepEqual(of(past.id), [], 'a row in the past shows who it was for');
        assert.deepEqual(of(attended.id), [], 'and a row with attendance shows who was there');
        assert.equal(copies.filter((copy) => copy.studentGroupId === s.b.groupId).length, rows.length - 2);
      });
    });

    await check('(dd2) a delete of the lesson and an edit of it at once do not end in a deadlock: the delete takes the lesson before its rows, as the edit does', async () => {
      await inSchool('d2', async (s, svc) => {
        await published(s, svc);
        const editor = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
        await editor.connect();
        try {
          // The edit's first two steps: the lesson's row, and then (below) its calendar rows.
          await editor.query('BEGIN');
          await editor.query(`SELECT 1 FROM "MasterLessons" WHERE "id" = $1 FOR NO KEY UPDATE`, [s.wednesday]);
          let finished: unknown = 'pending';
          const removal = svc.masters.remove(s.wednesday, s.admin).then(
            (result) => (finished = result),
            (error: unknown) => (finished = error),
          );
          await new Promise((resolve) => setTimeout(resolve, 1200));
          await editor.query(`UPDATE "CalendarLessons" SET "note" = "note" WHERE "masterLessonId" = $1`, [s.wednesday]);
          await editor.query('COMMIT');
          await removal;
          assert.ok(!(finished instanceof Error), `the delete went through: ${String(finished)}`);
          assert.equal(await owner.masterLesson.count({ where: { id: s.wednesday } }), 0, 'and the lesson is gone');
        } finally {
          await editor.query('ROLLBACK').catch(() => undefined);
          await editor.end().catch(() => undefined);
        }
      });
    });

    await check('(di) the SS12000 flow sees changed events and a changed activity and no tombstone, in Direkt and after a publication in Utkast', async () => {
      const flowOf = async (s: School) => ({
        versions: new Map<string, string>(
          (await owner.$queryRaw<Array<{ resource: string; entityId: string; xid: string }>>`
            SELECT "resource", "entityId", "xid"::text AS "xid" FROM "Ss12000EntityVersions" WHERE "schoolId" = ${s.schoolId}::uuid`)
            .map((row): [string, string] => [`${row.resource}:${row.entityId}`, row.xid]),
        ),
        tombstones: (await owner.$queryRaw<Array<{ resource: string; emittedId: string }>>`
          SELECT "resource", "emittedId" FROM "Ss12000Tombstones" WHERE "schoolId" = ${s.schoolId}::uuid`)
          .map((row) => `${row.resource}:${row.emittedId}`)
          .sort(),
      });
      await inSchool('i', async (s, svc) => {
        await published(s, svc);
        const rows = await rowsOf(s);
        const before = await flowOf(s);
        await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin);
        const after = await flowOf(s);
        assert.deepEqual(after.tombstones, before.tombstones, 'no gravestone: nothing was filed as gone');
        assert.notEqual(after.versions.get(`Activity:${s.wednesday}`), before.versions.get(`Activity:${s.wednesday}`), 'the activity has a new version (it has another class)');
        const events = rows.map((row) => `CalendarEvent:${row.id}`);
        assert.ok(events.every((key) => after.versions.get(key) !== before.versions.get(key)), 'and so has every event of the lesson (it has another class)');
      });
      await inSchool('i2', async (s, svc) => {
        await drafted(s, svc);
        const rows = await rowsOf(s);
        await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin);
        const before = await flowOf(s);
        await publishDraft(s, svc);
        const after = await flowOf(s);
        assert.deepEqual(after.tombstones, before.tombstones, 'no gravestone after a publication either');
        const events = rows.map((row) => `CalendarEvent:${row.id}`);
        assert.ok(events.every((key) => after.versions.get(key) !== before.versions.get(key)), 'every event of the lesson is a changed event');
      });
    });

    await check('(dj) a restore that gives a lesson another audience replaces the lesson: no row is left with the old copy', async () => {
      await inSchool('j', async (s, svc) => {
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: s.c.groupId } });
        const version = await svc.versions.create(s.yearId, '7C på lektionen', s.admin);
        await owner.masterLessonGroup.deleteMany({ where: { masterLessonId: s.wednesday } });
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: s.b.groupId } });
        await published(s, svc);
        const rows = await rowsOf(s);

        const restored = await svc.versions.restore(version.id, s.admin);
        assert.equal(restored.calendar?.removed, rows.length, 'the lesson with the other audience is not the same lesson: its rows are taken');
        assert.deepEqual(await groupCopies(rows.map((row) => row.id)), [], 'and no row of it is left with a copy of 7B');
        const made = await owner.masterLesson.findMany({ where: { academicYearId: s.yearId }, select: { id: true, extraGroups: { select: { studentGroupId: true } } } });
        assert.deepEqual(made.flatMap((lesson) => lesson.extraGroups.map((group) => group.studentGroupId)), [s.c.groupId], 'the lesson is made with the version\'s audience');
      });
    });

    // What an edit that DOES move the lesson does is held too (g551): each of the five things the slot is made of reaches every upcoming row, as it always did.
    await check('(dk4) a new teacher reaches every upcoming row, and a new room too (a room somebody gave a row for a day goes with it, as before)', async () => {
      await inSchool('k4', async (s, svc) => {
        await published(s, svc);
        const rows = await rowsOf(s);
        const other = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 2', capacity: 30 } });
        await owner.calendarLesson.update({ where: { id: rows[3]!.id }, data: { roomId: other.id } });

        const teacher = await svc.masters.update(s.wednesday, { teacherId: s.secondTeacherId }, s.admin);
        assert.equal(teacher.propagatedLessons, rows.length, 'every upcoming row is carried and counted for a new teacher (a lock moves none)');
        const lead = await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: { in: rows.map((row) => row.id) }, role: 'LEAD' }, select: { teacherId: true } });
        assert.ok(lead.length === rows.length && lead.every((entry) => entry.teacherId === s.secondTeacherId), 'and every row has the new teacher');

        const room = await svc.masters.update(s.wednesday, { roomId: other.id }, s.admin);
        assert.equal(room.propagatedLessons, rows.length, 'every upcoming row is carried and counted for a new room');
        assert.ok((await rowsOf(s)).every((row) => row.roomId === other.id), 'and every row has the room');
      });
    });

    await check('(dk6) narrowing the window of a lesson is a move of its weeks: the rows past the new end are taken, and every row left is carried and counted, as before', async () => {
      await inSchool('k6', async (s, svc) => {
        await published(s, svc);
        const rows = await rowsOf(s);
        const lastKept = rows[19]!.date.toISOString().slice(0, 10);

        const result = await svc.masters.update(s.wednesday, { endDate: lastKept }, s.admin);

        assert.equal(result.removedCalendarLessons, rows.length - 20, 'the rows after the new end are taken');
        assert.equal(result.propagatedLessons, 20, 'and the 20 that are left are carried and counted (a window is the weeks of the lesson: a change of it is no edit that moves nothing)');
      });
    });

    await check('(dh4) Utkast: a publication of one period writes the copy only on the rows of that period; the other period keeps what it had until it is published', async () => {
      await inSchool('h4', async (s, svc) => {
        await drafted(s, svc);
        const rows = await rowsOf(s);
        await svc.masters.update(s.wednesday, { extraGroupIds: [s.b.groupId] }, s.admin);

        const outcome = await svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, validFrom: '2097-01-05', validTo: '2097-06-11' }, s.admin);
        const copied = new Set((await groupCopies(rows.map((row) => row.id))).map((copy) => copy.calendarLessonId));
        const inWindow = rows.filter((row) => row.date.toISOString().slice(0, 10) >= '2097-01-05');
        assert.equal(outcome.draft!.audience, inWindow.length, 'the rows of the period are written, and only they');
        assert.equal(copied.size, inWindow.length);
        assert.ok(rows.filter((row) => row.date.toISOString().slice(0, 10) < '2097-01-05').every((row) => !copied.has(row.id)), 'the rows before it keep what they had');

        // The last day of a period is in it: a publication that ends on a lesson day writes that day's row too.
        const lastDay = rows[20]!.date.toISOString().slice(0, 10);
        await svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, validFrom: '2096-08-13', validTo: lastDay }, s.admin);
        const copiedNow = new Set((await groupCopies(rows.map((row) => row.id))).map((copy) => copy.calendarLessonId));
        assert.ok(copiedNow.has(rows[20]!.id), 'the row on the last day of the period is written');
        assert.ok(!copiedNow.has(rows[21]!.id) || rows[21]!.date.toISOString().slice(0, 10) >= '2097-01-05', 'and the next one, outside both periods, is not');
      });
    });

    await check('(dk5) an edit that moves nothing carries a row back by its start alone and by its end alone, takes a row on a week the lesson does not stand on, and leaves the room of the rows it carries', async () => {
      await inSchool('k5', async (s, svc) => {
        await published(s, svc, true);
        await owner.masterLesson.update({ where: { id: s.wednesday }, data: { recurrence: 'ODD_WEEKS' } });
        await svc.masters.update(s.wednesday, { recurrence: 'ODD_WEEKS' }, s.admin);
        const rows = await rowsOf(s);
        assert.ok(rows.length > 10 && rows.length < 30, 'the odd weeks only');
        const other = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 3', capacity: 30 } });
        // The start alone an hour late, the end alone an hour late with a room of its own, and one row moved a week on (an even week).
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "startsAt" = "startsAt" + interval '1 hour' WHERE "id" = ${rows[2]!.id}::uuid`;
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "endsAt" = "endsAt" + interval '1 hour', "roomId" = ${other.id}::uuid WHERE "id" = ${rows[4]!.id}::uuid`;
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "date" = "date" + 7, "startsAt" = "startsAt" + interval '7 days', "endsAt" = "endsAt" + interval '7 days' WHERE "id" = ${rows[6]!.id}::uuid`;

        const result = await svc.masters.update(s.wednesday, { isLocked: true }, s.admin);
        assert.equal(result.propagatedLessons, 2, 'the two rows whose clock came apart are carried back and counted, whichever end differed');
        assert.equal(result.removedCalendarLessons, 1, 'and the row that stands on an even week is taken');
        const after = await rowsOf(s);
        assert.equal(after.length, rows.length - 1);
        assert.equal(after.find((row) => row.id === rows[4]!.id)!.roomId, other.id, 'the row carried back keeps the room it was given for its day');
      });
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
  console.log('\ndeltagare-pa-rader probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
