/**
 * What the publication in Utkast does to a cancelled row it adopts, and the guards no probe killed a mutant of (E9, #561) against a real database, as the API role under RLS,
 * through the real services.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-antagande-skyddet.ts
 *
 *   (sa) a register saved after the publication read the rows and before it wrote them: the row has attendance, so it is not rewritten (the choice of rows in rewriteCopies, `live`).
 *        The publication is held before its adoption by an advisory lock the probe holds and a trigger takes, so nothing here depends on luck;
 *   (sb) a publication that has no row to rewrite asks for none: the choice of rows is a statement, sent only for the rows the match marked (`rewrite`);
 *   (sc) what a cancelled row keeps and what it is given: status, cause, note, vikarie, room, log and note to the vikarie stay, the participants are the lesson's;
 *   (sd) PUB_ROWS_KEPT counts exactly the rows that keep the participants they have (attendance of any kind, completed), 0, 1, 20 and 21 of them, and lists twenty;
 *   (se) another school's rows are not touched: two schools with the same lessons on the same times, one publishes;
 *   (sg) two lessons in one publication, so in one chunk: the class one keeps is not taken off its rows because the other loses it;
 *   (sf) what `audienceLessons` says: the rows given the new participants by a PATCH in Direkt, and 0 in Utkast, with propagate: false, and when the lists do not change.
 *
 * Each in schools of its own (slug <marker>-<n>), swept whole after, and before the first. The year is in 2096, so every day of it lies ahead.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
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

const MARKER = 'probe-antagande-skyddet';
const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const BARRIER = 561_001;
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

interface School {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  teacherId: string;
  secondTeacherId: string;
  groupId: string;
  subjectId: string;
  roomId: string;
  otherRoomId: string;
  /** Wednesday 10:00-11:00 of 7A, and Thursday 10:00-11:00. */
  wednesday: string;
  thursday: string;
}

async function givenSchool(owner: PrismaClient, suffix: string): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER', extra: Record<string, unknown> = {}) =>
    owner.user.create({
      data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Skyddet', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra },
    });
  const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const teacher = await person('T1', 'TEACHER');
  const second = await person('T2', 'TEACHER');
  const year = await owner.academicYear.create({
    data: { schoolId: school.id, name: slug, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true },
  });
  const group = await owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
  const subject = await owner.subject.create({ data: { schoolId: school.id, name: `${slug} matte` } });
  const room = await owner.room.create({ data: { schoolId: school.id, name: `${slug} sal 1`, capacity: 30 } });
  const other = await owner.room.create({ data: { schoolId: school.id, name: `${slug} sal 2`, capacity: 30 } });
  const lesson = (dayOfWeek: number, start: string, end: string) =>
    owner.masterLesson.create({
      data: { schoolId: school.id, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: teacher.id, roomId: room.id, dayOfWeek, startTime: time(start), endTime: time(end) },
    });
  const wednesday = await lesson(3, '10:00', '11:00');
  const thursday = await lesson(4, '10:00', '11:00');
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' },
    teacherId: teacher.id,
    secondTeacherId: second.id,
    groupId: group.id,
    subjectId: subject.id,
    roomId: room.id,
    otherRoomId: other.id,
    wednesday: wednesday.id,
    thursday: thursday.id,
  };
}

function servicesOf(api: PrismaService) {
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [randomUUID()], recipientsPerLesson: async () => [[], []], notifyUsers: async () => 1 } as unknown as NotificationsService;
  const calendar = new CalendarService(api);
  const tellingFamilies = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const versions = new ScheduleVersionsService(api, tellingFamilies);
  const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
  return {
    masters: new MasterLessonsService(api, realtime, notifications),
    publications: new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions),
    drafts: new DraftService(api, calendar, versions, realtime),
    reach: new DirectReachService(api),
  };
}

/** The statements the client sends while `body` runs, counted at the driver. */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[] }> {
  const sent: string[] = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim());
    return query.apply(this, args);
  };
  try {
    return { result: await body(), sent };
  } finally {
    prototype.query = query;
  }
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const holder = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
  await holder.connect();

  const sweep = async () => {
    await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS skyddet_barrier ON "CalendarLessons"`);
    await owner.$executeRawUnsafe(`DROP FUNCTION IF EXISTS public.skyddet_barrier()`);
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };
  type Svc = ReturnType<typeof servicesOf>;
  const inSchool = async (suffix: string, body: (s: School, svc: Svc) => Promise<void>) => {
    await body(await givenSchool(owner, suffix), servicesOf(api));
  };
  /** The school as a Utkast school with the grundschema published once. */
  const drafted = async (s: School, svc: Svc) => {
    await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
    await svc.reach.acknowledge(s.admin);
    await svc.drafts.switchMode('DRAFT', s.admin);
  };
  const publishDraft = (s: School, svc: Svc) => svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
  const rowsOf = (masterLessonId: string) => owner.calendarLesson.findMany({ where: { masterLessonId }, select: { id: true, date: true }, orderBy: [{ date: 'asc' }, { id: 'asc' }] });
  const secondClass = async (s: School, key: string) => {
    const group = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-${key} 7B`, kind: 'CLASS', gradeLevel: 7 } });
    const pupil = await owner.user.create({
      data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: key, email: `elev-${MARKER}-${key}@probe.example.com`, studentGroupId: group.id },
    });
    return { groupId: group.id, pupilId: pupil.id };
  };
  /** A pupil of the lesson's own class: the one whose register is saved. */
  const ownPupil = (s: School, key: string) =>
    owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Egen', lastName: key, email: `egen-${MARKER}-${key}@probe.example.com`, studentGroupId: s.groupId } });
  const cancel = (id: string, note: string | null = null) => owner.calendarLesson.update({ where: { id }, data: { status: 'CANCELLED', cancelCause: 'MANUAL', note } });
  const makeAgain = async (id: string, audience: { groupIds?: string[]; pupilIds?: string[] }) => {
    const old = await owner.masterLesson.findUniqueOrThrow({ where: { id } });
    // Laid and taken away in ONE transaction: the state at COMMIT is what the database judges (D1, 20270331090000).
    const created = await owner.$transaction(async (tx) => {
      const made = await tx.masterLesson.create({
      data: {
        schoolId: old.schoolId,
        academicYearId: old.academicYearId,
        subjectId: old.subjectId,
        studentGroupId: old.studentGroupId,
        teacherId: old.teacherId,
        roomId: old.roomId,
        dayOfWeek: old.dayOfWeek,
        startTime: old.startTime,
        endTime: old.endTime,
        extraGroups: { create: (audience.groupIds ?? []).map((studentGroupId) => ({ studentGroupId })) },
        participants: { create: (audience.pupilIds ?? []).map((studentId) => ({ studentId })) },
      },
      });
      await tx.masterLesson.delete({ where: { id } });
      return made;
    });
    return created.id;
  };
  const groupsOn = async (rowId: string) => (await owner.calendarLessonGroup.findMany({ where: { calendarLessonId: rowId }, select: { studentGroupId: true } })).map((row) => row.studentGroupId);
  const pupilsOn = async (rowId: string) => (await owner.calendarLessonStudent.findMany({ where: { calendarLessonId: rowId }, select: { studentId: true } })).map((row) => row.studentId);
  const waitingForBarrier = async () => {
    for (let i = 0; i < 600; i += 1) {
      const [row] = await owner.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'`);
      if (Number(row!.n) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('the publication never reached the barrier');
  };

  await sweep();
  try {
    await check('(sa) a register saved after the publication read the rows and before it wrote them: the row has attendance and keeps the participants it had', async () => {
      await inSchool('a', async (s, svc) => {
        const other = await secondClass(s, 'sa');
        const own = await ownPupil(s, 'sa');
        await drafted(s, svc);
        const rows = await rowsOf(s.wednesday);
        const [saved, barrier, plain] = [rows[3]!, rows[5]!, rows[7]!];
        // A cancelled row that has its attendance already when the publication reads: kept at the read, on a later day than the one that gets its attendance meanwhile (so the order of the days is not the order they are counted in).
        const known = rows[6]!;
        for (const row of [saved, barrier, plain, known]) await cancel(row.id);
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: known.id, studentId: own.id, status: 'PRESENT' } });
        await owner.calendarLesson.update({ where: { id: barrier.id }, data: { note: 'skyddet-barrier' } });
        await makeAgain(s.wednesday, { groupIds: [other.groupId] });
        // The publication is held at the adoption of the row that carries the marker: it has read every row by then.
        await owner.$executeRawUnsafe(`CREATE FUNCTION public.skyddet_barrier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${BARRIER}); RETURN NEW; END $$`);
        await owner.$executeRawUnsafe(
          `CREATE TRIGGER skyddet_barrier BEFORE UPDATE OF "masterLessonId" ON "CalendarLessons" FOR EACH ROW WHEN (NEW."note" = 'skyddet-barrier' AND NEW."schoolId" = '${s.schoolId}') EXECUTE FUNCTION public.skyddet_barrier()`,
        );
        await holder.query(`SELECT pg_advisory_lock(${BARRIER})`);
        let failure: unknown = null;
        const published = publishDraft(s, svc).catch((error) => {
          failure = error;
          return null;
        });
        try {
          await waitingForBarrier();
          await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: saved.id, studentId: own.id, status: 'PRESENT' } });
        } finally {
          await holder.query(`SELECT pg_advisory_unlock(${BARRIER})`);
        }
        const outcome = await published;
        assert.equal(failure, null, `the publication went through: ${String(failure)}`);
        assert.deepEqual(await groupsOn(barrier.id), [other.groupId], 'a cancelled row without attendance is given the lesson\'s class');
        assert.deepEqual(await groupsOn(plain.id), [other.groupId]);
        assert.deepEqual(await groupsOn(saved.id), [], 'the row that was given attendance meanwhile keeps the participants it had (without the choice of rows it was rewritten)');
        assert.deepEqual(await groupsOn(known.id), [], 'and so does the row that had its attendance at the read');
        // And the publication says so (g561 L-6): the row that was given attendance meanwhile is counted with the one that had it at the read, each once and in the order of their days
        // (the late one is the earlier day); the two rewritten rows are not.
        const kept = outcome!.gates.find((gate) => gate.code === 'PUB_ROWS_KEPT');
        assert.ok(kept, 'the rows that keep their participants are said: PUB_ROWS_KEPT');
        assert.equal(kept.count, 2);
        assert.deepEqual(
          kept.items.map((item) => (item as { calendarLessonId?: string }).calendarLessonId),
          [saved.id, known.id],
        );
      });
    });

    await check('(sb) a publication with no row to rewrite asks for none, and one with rows asks once for them', async () => {
      await inSchool('b', async (s, svc) => {
        const other = await secondClass(s, 'sb');
        await drafted(s, svc);
        // The same lesson made again with the same audience: every row is adopted as it is, and some of them are cancelled.
        const rows = await rowsOf(s.wednesday);
        for (const row of rows.slice(0, 5)) await cancel(row.id);
        const again = await makeAgain(s.wednesday, {});
        const choice = (sent: string[]) => sent.filter((text) => /^SELECT c\."id" FROM "CalendarLessons" c WHERE c\."id" = ANY\(.*AttendanceRecords/.test(text));
        const quiet = await statementsDuring(() => publishDraft(s, svc));
        assert.equal(quiet.result.draft!.adopted, rows.length, 'every row is adopted');
        assert.equal(choice(quiet.sent).length, 0, 'no row is to be rewritten, and the choice of rows is not asked');
        // And now the lesson is given a class: its cancelled rows are rewritten, and the choice is asked once (five rows are one chunk).
        const again2 = await makeAgain(again, { groupIds: [other.groupId] });
        const loud = await statementsDuring(() => publishDraft(s, svc));
        assert.equal(loud.result.draft!.adopted, 5, 'the five cancelled rows are adopted (the others are taken and laid again)');
        assert.equal(choice(loud.sent).length, 1, 'the choice of rows is asked once for the five');
        assert.equal((await rowsOf(again2)).length, rows.length);
      });
    });

    await check('(sc) a cancelled row keeps status, cause, note, vikarie, room, log and the note to the vikarie, and is given the lesson\'s participants', async () => {
      await inSchool('c', async (s, svc) => {
        const other = await secondClass(s, 'sc');
        await drafted(s, svc);
        const rows = await rowsOf(s.wednesday);
        const row = rows[4]!;
        await owner.calendarLesson.update({ where: { id: row.id }, data: { status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE', note: 'Sjuk', roomId: s.otherRoomId } });
        await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'LEAD' } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: s.secondTeacherId, role: 'SUBSTITUTE' } });
        await owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, topic: 'Bråk', homework: 'Läxa 1' } });
        await owner.lessonSubstituteNote.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, body: 'Till vikarien' } });
        const again = await makeAgain(s.wednesday, { groupIds: [other.groupId], pupilIds: [other.pupilId] });

        await publishDraft(s, svc);
        const kept = await owner.calendarLesson.findUniqueOrThrow({
          where: { id: row.id },
          select: { status: true, cancelCause: true, note: true, roomId: true, masterLessonId: true, teachers: { select: { role: true, teacherId: true } }, lessonLogs: { select: { topic: true } }, substituteNotes: { select: { body: true } } },
        });
        assert.deepEqual([kept.status, kept.cancelCause, kept.note, kept.roomId, kept.masterLessonId], ['CANCELLED', 'TEACHER_UNAVAILABLE', 'Sjuk', s.otherRoomId, again]);
        assert.deepEqual(kept.teachers.map((t) => [t.role, t.teacherId]), [['SUBSTITUTE', s.secondTeacherId]], 'the vikarie stays');
        assert.deepEqual([kept.lessonLogs.length, kept.substituteNotes.length], [1, 1], 'the log and the note to the vikarie stay');
        assert.deepEqual(await groupsOn(row.id), [other.groupId]);
        assert.deepEqual(await pupilsOn(row.id), [other.pupilId]);
      });
    });

    await check('(sd) PUB_ROWS_KEPT counts exactly the rows that keep their participants: attendance of any kind and a completed row, 0, 1, 20 and 21 of them, and lists twenty', async () => {
      await inSchool('d', async (s, svc) => {
        const other = await secondClass(s, 'sd');
        const own = await ownPupil(s, 'sd');
        await drafted(s, svc);
        const rows = await rowsOf(s.wednesday);
        // Three cancelled rows without attendance (rewritten, not counted); one with attendance, one with a mark that is UNKNOWN, one completed, one planned with attendance (kept).
        for (const index of [0, 1, 2, 3, 4]) await cancel(rows[index]!.id);
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: rows[3]!.id, studentId: own.id, status: 'PRESENT' } });
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: rows[4]!.id, studentId: own.id, status: 'UNKNOWN' } });
        await owner.calendarLesson.update({ where: { id: rows[5]!.id }, data: { status: 'COMPLETED' } });
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: rows[6]!.id, studentId: own.id, status: 'PRESENT' } });
        await makeAgain(s.wednesday, { groupIds: [other.groupId] });

        const outcome = await publishDraft(s, svc);
        const finding = outcome.gates.find((gate) => gate.code === 'PUB_ROWS_KEPT')!;
        assert.equal(finding.count, 4, 'attendance on a cancelled row, a mark that is UNKNOWN, a completed row and a planned row with attendance');
        assert.deepEqual(
          finding.items.map((item) => (item as { calendarLessonId?: string }).calendarLessonId).sort(),
          [rows[3]!.id, rows[4]!.id, rows[5]!.id, rows[6]!.id].sort(),
        );
        for (const index of [0, 1, 2]) assert.deepEqual(await groupsOn(rows[index]!.id), [other.groupId], 'a cancelled row without attendance is rewritten, and is not counted');
        for (const index of [3, 4, 5, 6]) assert.deepEqual(await groupsOn(rows[index]!.id), [], 'a row that has happened keeps what it has');
      });
      await inSchool('d0', async (s, svc) => {
        const other = await secondClass(s, 'sd0');
        await drafted(s, svc);
        await makeAgain(s.wednesday, { groupIds: [other.groupId] });
        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.gates.find((gate) => gate.code === 'PUB_ROWS_KEPT'), undefined, 'no row keeps its participants: no finding');
      });
      for (const [suffix, many] of [['d1', 1], ['d20', 20], ['d21', 21]] as const) {
        await inSchool(suffix, async (s, svc) => {
          const other = await secondClass(s, `sd${many}`);
          const own = await ownPupil(s, `sd${many}`);
          await drafted(s, svc);
          const rows = await rowsOf(s.wednesday);
          for (const row of rows.slice(0, many)) await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, studentId: own.id, status: 'PRESENT' } });
          await makeAgain(s.wednesday, { groupIds: [other.groupId] });
          const outcome = await publishDraft(s, svc);
          const finding = outcome.gates.find((gate) => gate.code === 'PUB_ROWS_KEPT')!;
          assert.equal(finding.count, many);
          assert.equal(finding.items.length, Math.min(many, 20), 'twenty are listed at most');
        });
      }
    });

    await check('(se) another school\'s rows are not touched: two schools with the same lessons on the same times, one publishes', async () => {
      const a = await givenSchool(owner, 'e-a');
      const b = await givenSchool(owner, 'e-b');
      const svcA = servicesOf(api);
      const otherA = await secondClass(a, 'se-a');
      const otherB = await secondClass(b, 'se-b');
      await drafted(a, svcA);
      await drafted(b, svcA);
      const rowsA = await rowsOf(a.wednesday);
      const rowsB = await rowsOf(b.wednesday);
      for (const row of rowsA.slice(0, 4)) await cancel(row.id);
      for (const row of rowsB.slice(0, 4)) await cancel(row.id);
      await makeAgain(a.wednesday, { groupIds: [otherA.groupId] });
      const againB = await makeAgain(b.wednesday, { groupIds: [otherB.groupId] });
      const stamp = (rowId: string) => owner.calendarLesson.findUniqueOrThrow({ where: { id: rowId }, select: { updatedAt: true, masterLessonId: true } });
      const beforeB = await Promise.all(rowsB.slice(0, 4).map((row) => stamp(row.id)));

      await publishDraft(a, svcA);
      for (const row of rowsA.slice(0, 4)) assert.deepEqual(await groupsOn(row.id), [otherA.groupId], 'the school that published has its rows rewritten');
      for (const [index, row] of rowsB.slice(0, 4).entries()) {
        assert.deepEqual(await groupsOn(row.id), [], 'the other school\'s rows carry what they carried');
        assert.deepEqual(await stamp(row.id), beforeB[index], 'and are not written at all');
      }
      assert.equal((await rowsOf(againB)).length, 0, 'the other school\'s lesson has laid out nothing');
      assert.equal(await owner.publicationPendingRemoval.count({ where: { schoolId: b.schoolId } }), rowsB.length, 'and its rows are still recorded');
    });

    await check('(sf) audienceLessons: the rows a PATCH in Direkt gave the new participants, and 0 when the lists do not change, with propagate: false, and in Utkast', async () => {
      await inSchool('f', async (s, svc) => {
        const other = await secondClass(s, 'sf');
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
        await svc.reach.acknowledge(s.admin);
        const rows = await rowsOf(s.wednesday);
        await cancel(rows[2]!.id);
        const own = await ownPupil(s, 'sf');
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: rows[3]!.id, studentId: own.id, status: 'PRESENT' } });
        const quiet = await svc.masters.update(s.wednesday, { extraGroupIds: [], studentIds: [] }, s.admin);
        assert.equal(quiet.audienceLessons, 0, 'lists that do not change');
        const held = await svc.masters.update(s.wednesday, { extraGroupIds: [other.groupId], propagate: false }, s.admin);
        assert.equal(held.audienceLessons, 0, 'propagate: false writes no row');
        assert.deepEqual(await groupsOn(rows[0]!.id), []);
        const back = await svc.masters.update(s.wednesday, { extraGroupIds: [] }, s.admin);
        assert.equal(back.audienceLessons, 0, 'the rows already bear what the lesson now has');
        const given = await svc.masters.update(s.wednesday, { extraGroupIds: [other.groupId] }, s.admin);
        assert.equal(given.audienceLessons, rows.length - 1, 'every upcoming row but the one with attendance, the cancelled one among them');
        assert.deepEqual(await groupsOn(rows[2]!.id), [other.groupId], 'the cancelled row is given it');
        assert.deepEqual(await groupsOn(rows[3]!.id), [], 'the row with attendance is not');
        const again = await svc.masters.update(s.wednesday, { extraGroupIds: [other.groupId] }, s.admin);
        assert.equal(again.audienceLessons, 0, 'a list that is the same is not written again');
        await svc.drafts.switchMode('DRAFT', s.admin);
        const draft = await svc.masters.update(s.wednesday, { extraGroupIds: [] }, s.admin);
        assert.equal(draft.audienceLessons, 0, 'in Utkast the publication writes the rows, not the PATCH');
        assert.deepEqual(await groupsOn(rows[0]!.id), [other.groupId], 'and the rows stand as they were until it does');
      });
    });

    await check('(sg) two lessons made again in one publication, so in one chunk: a class one of them keeps is not taken off its rows because the other lesson loses it', async () => {
      await inSchool('g', async (s, svc) => {
        const x = await secondClass(s, 'sg-x');
        const y = await secondClass(s, 'sg-y');
        // Wednesday has x and y and is made again with y only; Thursday has y and is made again with none: the rows of Wednesday lose x and keep y, the rows of Thursday lose y.
        for (const group of [x, y]) await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: group.groupId } });
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.thursday, studentGroupId: y.groupId } });
        await drafted(s, svc);
        const wednesdayRows = (await rowsOf(s.wednesday)).slice(0, 3);
        const thursdayRows = (await rowsOf(s.thursday)).slice(0, 3);
        for (const row of [...wednesdayRows, ...thursdayRows]) await cancel(row.id);
        await makeAgain(s.wednesday, { groupIds: [y.groupId] });
        await makeAgain(s.thursday, {});
        await publishDraft(s, svc);
        for (const row of wednesdayRows) assert.deepEqual(await groupsOn(row.id), [y.groupId], 'the lesson that kept class y: its rows lose x and keep y (a delete that joins the rows and the classes apart takes y too)');
        for (const row of thursdayRows) assert.deepEqual(await groupsOn(row.id), [], 'the lesson that lost y: its rows lose it');
      });
    });
  } finally {
    await holder.end().catch(() => undefined);
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nantagande-skyddet probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
