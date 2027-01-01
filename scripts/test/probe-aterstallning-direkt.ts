/**
 * En återställning i Direkt lämnar inga föräldralösa publicerade lektioner (E9, g520 M-3) against a real database, as the API role under RLS,
 * through the real services.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-aterstallning-direkt.ts
 *
 * A restore deletes the year's master lessons and makes the version's anew, under new ids. CalendarLessons.masterLessonId is ON DELETE SET NULL,
 * and a publication keys on (masterLessonId, date), so in Direkt every published lesson stood on as an orphan after a restore and the next
 * publication laid the same week out again: six lessons became twelve, two on every time. The jest specs hold the pairing of lessons and
 * the order of the writes on a faked client (restore-calendar.spec.ts, schedule-versions.service.spec.ts); what only a database can say is
 * what the calendar looks like afterwards and that a refused restore left everything as it was.
 *
 *   (ra) a restore in Direkt of a version of the published grundschema, then a publication: the school has as many published lessons as the
 *        grundschema gives, and not twice as many (before: 130 became 260, two lessons on every time);
 *   (rb) the same, with the rows looked at: no orphan, the same rows, under the restored lessons;
 *   (rc) a vikarie, a changed room and a note on published lessons the version holds unchanged follow them over: the same rows, the same
 *        vikarie, and the next publication adds nothing;
 *   (rd) a version of an earlier grundschema (the Friday lesson was a Thursday one): the lesson's rows move to Thursday in the calendar at once, as
 *        when the lesson is moved by hand, the vikarie and the note with them, at the hour they had; the school that has not answered the question
 *        of Direkt is asked first, with how many rows move; the next publication adds nothing (g522 M-5);
 *   (re) a lesson the version leaves out, with a vikarie on a row: the school that has not answered is asked the first question, with the numbers;
 *        the school that has is asked the second (rows somebody worked on go); each refusal leaves the lessons, the calendar, the versions and
 *        the log as they were, and the restore that is told how many goes through;
 *   (rk) the second question is asked each time, also of a school that answered the first long ago and one that accepted the last restore:
 *        fewer than the restore takes is refused again with the new number, and rows nobody worked on go with no second question (g522 M-4);
 *   (rl) a room swap and its restore: every Monday row is still there and back in the restored room, the vikarie and the note with it, a room
 *        somebody changed for one day stays (before: half the rows were left and the vikarie was gone) (g522 M-5);
 *   (rn) a version that has the lesson on odd weeks only: the rows of even weeks cannot stand and go, those of odd weeks stay, and hand work on a
 *        row that goes is asked about;
 *   (rn2) the same with another room in the version: the rows that go are no hand work for having stood in the room the lesson leaves (the hand work is read before the lesson is written over);
 *   (ro) a row that lands on a day an avbokning holds is cancelled with the rest, as when a hand edit moves it;
 *   (rm) the rows of a lesson that is moved by a restore end up as the rows of the same lesson moved by a hand edit: the same days, hours, notes and
 *        teachers, and the vikarie stays;
 *   (rj) in two schools a whole day apart in zone: a moved lesson lands at the hour of the school's own clock, and what has happened (held long
 *        ago, with attendance, cancelled) stays on the day it happened and follows its lesson;
 *   (ri) every kind of hand work on a published lesson that goes with it is counted in what the restore says it took: a vikarie, a note on the
 *        row, another room, a lesson log, a note to the substitute, a pupil moved to the lesson for the day, a decision on a teacher's absence;
 *   (rt) the families are told, once each, of what a restore moves or takes (SCHEDULE_CHANGED): the pupils and guardians of the class, nobody of
 *        another, nobody when the restore is refused or changes nothing (g527); the teachers of those lessons are told once each too;
 *   (ru) a pupil moved to a parallel lesson for the day is let go by the database when the lesson moves out of the hour; that is hand work that
 *        goes, and the school is asked as for a vikarie. A lesson that moves within the hour keeps the move and asks nothing (g527);
 *   (rv) a restore of what the school has changes nothing in the SS12000 flow (no event version, no activity, no tombstone: before, every lesson got a new id
 *        as an activity and every event moved to it), and a lesson it moves keeps its activity under its id (C of g534: it was a buried one and a born one), and no other lesson's activity moves;
 *   (rv2) a restore that changes who teaches a lesson it moves gives that lesson's activity a new version under its id, and no other activity moves;
 *   (rz) a Direkt year with no published row also keeps the lessons the version holds unchanged or moved: the flow does not move for them (a lesson that changes weekday
 *        changes no activity, and is no tombstone), and nobody is asked or told (g531 L-1);
 *   (ry) rows with hand work that go and rows that stay and let a pupil's move go are told apart in the question: `handChanged` is both, `lapsed` the second (g531 L-5);
 *   (rw) a lesson that differs from the version in one field, for each field a version carries, is restored to the version's value, whichever way (g518 L-9);
 *   (rx2) a lesson the version moves and gives an exemption keeps it: the lesson is written over in place and the trigger that ends an exemption does not decide;
 *   (rz3) a lesson the version puts in the place of one it leaves out: the rows of the one that goes are taken and it is deleted before the other is written, so that a
 *        rule against two lessons of a class at once (laid for the check) never meets them together (g543 L-2, in Direkt too);
 *   (rf) a lesson that has already happened is not taken: a past row of a lesson the restore takes stays and is an orphan, as when a hand
 *        deletion removes a lesson;
 *   (rg) in utkast the restore writes no calendar row, and a school with nothing published is asked nothing;
 *   (rh) a publication of a later window that is inserting rows under the old lessons while the restore is at its delete of the lessons that go is
 *        waited for: no row of it is stranded (before: every row of the window was an orphan and the next publication doubled it);
 *   (t1) a lesson the version has on the tray, with no row when it was saved and published since: the rows go, they are not moved to the tray's
 *        day and hour; hand work on them is asked about, and after the safety version the next publication lays the lesson out again (S2);
 *   (t2) the same with rows when the version was saved: those go back, and the ones published since go;
 *   (t3) laid, published and put on the tray again before the restore: the rows go;
 *   (t4) a lesson the version has placed and had not published then: its rows follow it to the version's place;
 *   (t5) rows taken and laid again since the save are put back, however new they are;
 *   (t6) a version saved before the weeks were recorded goes by when a row was made;
 *   (t7) the other way round, placed in the version and on the tray now: nothing is moved or taken.
 *   (t8) two lessons on the tray that are alike, one with rows and one with none: a restore that nothing has changed since takes no row (g799);
 *   (t9) the rows of the first and of the last recorded week are kept, and the ones before and after them go;
 *   (t10) a row with a register stays, whichever way the version was saved;
 *   (t11) the pupil whose lessons are taken off the calendar is told once;
 *   (t12) weeks with a gap between them: the gap's rows go;
 *   (t13) a lesson of every other week: its weeks are put back and the weeks between go;
 *   (t14) an occasion a klasslärare has moved, on a row that goes, is hand work;
 *   (t15) a restore is refused while a publication of the year runs (S2b);
 *   (t16) the board's Ångra of a lift from the tray takes the rows laid since, and asks about hand work;
 *   (t17) the same Ångra keeps the rows the lesson had when lifted, and a parking by hand takes none;
 *   (t18)-(t21) lessons alike on the tray: each keeps its own weeks, whichever id is the lower, also when one is deleted and the other laid (g799).
 *   (t22) many lessons laid from the tray: hundreds of rows go at once, the plans of the keys made again before them.
 *
 * Each in a school of its own (slug <marker>-<n>), swept whole after, and before the first. The year is in 2096, so every day of it lies ahead.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { isoWeekNumber } from '../../src/calendar/lesson-recurrence';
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
import { ScheduleVersionCheckService } from '../../src/calendar/schedule-version-check.service';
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

const MARKER = 'probe-aterstallning';
const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);

interface School {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  /** Monday 08:00-09:00 in a room, Wednesday 10:00-11:00 and Friday 13:00-14:00 (T2), all of 7A. */
  monday: string;
  wednesday: string;
  friday: string;
  teacherId: string;
  secondTeacherId: string;
  groupId: string;
  subjectId: string;
  roomId: string;
}

async function givenSchool(owner: Owner, suffix: string, timezone = 'Europe/Stockholm'): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER', extra: Record<string, unknown> = {}) =>
    owner.user.create({
      data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Aterstall', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra },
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
  const lesson = (dayOfWeek: number, start: string, end: string, teacherId: string, roomId: string | null) =>
    owner.masterLesson.create({
      data: { schoolId: school.id, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId, roomId, dayOfWeek, startTime: time(start), endTime: time(end) },
    });
  const monday = await lesson(1, '08:00', '09:00', teacher.id, room.id);
  const wednesday = await lesson(3, '10:00', '11:00', teacher.id, null);
  const friday = await lesson(5, '13:00', '14:00', second.id, null);
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' },
    monday: monday.id,
    wednesday: wednesday.id,
    friday: friday.id,
    teacherId: teacher.id,
    secondTeacherId: second.id,
    groupId: group.id,
    subjectId: subject.id,
    roomId: room.id,
  };
}

function servicesOf(api: PrismaService) {
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [randomUUID()], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => 1 } as unknown as NotificationsService;
  const calendar = new CalendarService(api);
  // The versions service tells the families of a restore for real, through the real roster and the real policies: the inbox rows are written, nothing
  // is sent beyond them (a delivery that wants nothing). The masters' own notices stay the stub they were.
  const tellingFamilies = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const versions = new ScheduleVersionsService(api, tellingFamilies);
  // Built through a loose constructor type: PublicationsService takes the version service as a seventh argument once a publication leaves a
  // version (E9, #520), and the sixth-argument form of before is read the same. Either build of the class takes what it takes and ignores the rest.
  const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
  const masters = new MasterLessonsService(api, realtime, notifications);
  return {
    versions,
    masters,
    asked: new ScheduleVersionCheckService(api, masters),
    publications: new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions),
    drafts: new DraftService(api, calendar, versions, realtime),
    reach: new DirectReachService(api),
  };
}

const refusalOf = async (attempt: Promise<unknown>): Promise<{ code?: string; params?: Record<string, unknown> }> => {
  try {
    await attempt;
  } catch (error) {
    assert.ok(error instanceof HttpException, `not an HttpException: ${String(error)}`);
    assert.equal(error.getStatus(), 409);
    return error.getResponse() as { code?: string; params?: Record<string, unknown> };
  }
  throw new Error('the restore was not refused');
};

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };
  const inSchool = async (suffix: string, body: (s: School, svc: ReturnType<typeof servicesOf>) => Promise<void>, timezone?: string) => {
    await body(await givenSchool(owner, suffix, timezone), servicesOf(api));
  };
  const publish = (s: School, svc: ReturnType<typeof servicesOf>) => svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);

  /** The school's calendar rows: the ones a master lesson of the year holds, and the orphans (rows with no master lesson). */
  const calendarOf = async (s: School) => {
    const rows = await owner.calendarLesson.findMany({
      where: { schoolId: s.schoolId },
      select: { id: true, masterLessonId: true, date: true, roomId: true, note: true, teachers: { select: { role: true, teacherId: true } } },
      orderBy: [{ date: 'asc' }, { startsAt: 'asc' }],
    });
    return { rows, orphans: rows.filter((row) => row.masterLessonId === null) };
  };
  const mastersOf = async (s: School) => (await owner.masterLesson.findMany({ where: { academicYearId: s.yearId }, select: { id: true }, orderBy: { id: 'asc' } })).map((row) => row.id);
  /** What a publication of the grundschema gives: one row per date the lesson's weekday has in the year, for each lesson. */
  const rowsPerWeekday = async (s: School) => {
    const days = await owner.$queryRaw<Array<{ dow: number; n: bigint }>>`
      SELECT EXTRACT(ISODOW FROM d)::int AS dow, count(*) AS n FROM generate_series(${YEAR_START}::date, ${YEAR_END}::date, '1 day') d GROUP BY 1`;
    void s;
    return new Map(days.map((row) => [row.dow, Number(row.n)]));
  };
  const expectedRows = async (s: School) => {
    const perDay = await rowsPerWeekday(s);
    const lessons = await owner.masterLesson.findMany({ where: { academicYearId: s.yearId }, select: { dayOfWeek: true } });
    return lessons.reduce((sum, lesson) => sum + (perDay.get(lesson.dayOfWeek) ?? 0), 0);
  };
  /** A vikarie on one published lesson, as assigning one leaves it: the lead's row is replaced by the vikarie's. Default: the other teacher of the school. */
  const substitute = async (rowId: string, s: School, teacherId: string = s.secondTeacherId) => {
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: rowId, role: 'LEAD' } });
    return owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: rowId, teacherId, role: 'SUBSTITUTE' } });
  };

  /** A lesson of the school's class that is not in the versions made before it: another subject, so nothing a version holds can be it moved. */
  const extraLesson = async (s: School, input: { dayOfWeek: number; start: string; end: string; teacherId?: string }) => {
    const subject = await owner.subject.create({ data: { schoolId: s.schoolId, name: `${MARKER}-extra-${randomUUID().slice(0, 8)}` } });
    return owner.masterLesson.create({
      data: {
        schoolId: s.schoolId,
        academicYearId: s.yearId,
        subjectId: subject.id,
        studentGroupId: s.groupId,
        teacherId: input.teacherId ?? s.teacherId,
        roomId: null,
        dayOfWeek: input.dayOfWeek,
        startTime: time(input.start),
        endTime: time(input.end),
      },
    });
  };
  /** Everything a refused restore must leave as it was. */
  const standing = async (s: School) => ({
    masters: await mastersOf(s),
    calendar: (await calendarOf(s)).rows.map((row) => `${row.id}:${row.masterLessonId}:${row.date.toISOString()}:${row.roomId}:${row.teachers.map((teacher) => `${teacher.role}${teacher.teacherId}`).sort().join('+')}`).sort(),
    versions: await owner.scheduleVersion.count({ where: { academicYearId: s.yearId } }),
    log: await owner.scheduleChangeLog.count({ where: { academicYearId: s.yearId, action: 'RESTORE' } }),
  });
  /** The local clock a row stands at in the school's zone, and its ISO weekday. */
  const clockOf = async (ids: string[], timezone: string) =>
    owner.$queryRaw<Array<{ id: string; starts: string; ends: string; dow: number }>>`
      SELECT "id", (("startsAt" AT TIME ZONE ${timezone})::time)::text AS "starts", (("endsAt" AT TIME ZONE ${timezone})::time)::text AS "ends",
             EXTRACT(ISODOW FROM "date")::int AS "dow" FROM "CalendarLessons" WHERE "id" = ANY(${ids}::uuid[])`;

  await sweep();
  try {
    await check('(ra) a restore in Direkt, then a publication: as many published lessons as the grundschema gives', async () => {
      await inSchool('a', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'efter publiceringen', s.admin);
        const expected = await expectedRows(s);
        assert.equal((await calendarOf(s)).rows.length, expected);
        await svc.versions.restore(version.id, s.admin);
        await publish(s, svc);
        assert.equal((await calendarOf(s)).rows.length, expected, 'the calendar has the lessons the grundschema gives, not those and the restored ones beside them');
      });
    });

    await check('(rb) a restore of the published grundschema, then a publication: the lessons the grundschema gives, once each, no orphan', async () => {
      await inSchool('b', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'efter publiceringen', s.admin);
        const before = await calendarOf(s);
        assert.equal(before.rows.length, await expectedRows(s), 'the first publication wrote what the grundschema gives');
        assert.equal(before.orphans.length, 0);
        const masterIdsBefore = await mastersOf(s);

        const restored = await svc.versions.restore(version.id, s.admin);
        assert.equal(restored.restoredLessons, 3);
        const masterIdsAfter = await mastersOf(s);
        assert.deepEqual(masterIdsAfter, masterIdsBefore, 'the restore kept the lessons the version holds unchanged: they are the lessons the school has, under the ids they have (the activity ids of the SS12000 flow)');
        const mid = await calendarOf(s);
        assert.equal(mid.orphans.length, 0, 'no published lesson is left without its lesson');
        assert.deepEqual(mid.rows.map((row) => row.id).sort(), before.rows.map((row) => row.id).sort(), 'the same rows');
        assert.ok(mid.rows.every((row) => masterIdsAfter.includes(row.masterLessonId!)), 'each stands under a lesson of the restored grundschema');

        await publish(s, svc);
        const after = await calendarOf(s);
        assert.equal(after.rows.length, await expectedRows(s), 'a publication after the restore adds nothing to what the grundschema gives');
        assert.equal(after.orphans.length, 0);
        const perSlot = new Map<string, number>();
        for (const row of after.rows) perSlot.set(`${row.date.toISOString()}`, (perSlot.get(`${row.date.toISOString()}`) ?? 0) + 1);
        assert.ok([...perSlot.values()].every((n) => n === 1), 'one lesson on every day, not two');
        assert.deepEqual(restored.calendar, { kept: before.rows.length, moved: 0, removed: 0, handChanged: 0, lapsed: 0, told: 0 }, 'the restore says every row went with its lesson to the restored one');
      });
    });

    await check('(rc) a vikarie, a changed room and a note on a lesson the version holds unchanged follow it over', async () => {
      await inSchool('c', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'före', s.admin);
        const monday = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.monday);
        const wednesday = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.wednesday);
        await substitute(monday[0]!.id, s);
        const otherRoom = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 2', capacity: 20 } });
        await owner.calendarLesson.update({ where: { id: monday[1]!.id }, data: { roomId: otherRoom.id } });
        await owner.calendarLesson.update({ where: { id: wednesday[0]!.id }, data: { note: 'Prov i dag' } });

        const restored = await svc.versions.restore(version.id, s.admin);
        const after = await calendarOf(s);
        assert.equal(after.orphans.length, 0);
        const byId = new Map(after.rows.map((row) => [row.id, row]));
        assert.ok(byId.get(monday[0]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'the vikarie is still on the lesson');
        assert.equal(byId.get(monday[1]!.id)!.roomId, otherRoom.id, 'the room the lesson was moved to for a day is still its room');
        assert.equal(byId.get(wednesday[0]!.id)!.note, 'Prov i dag');
        const mastersNow = await mastersOf(s);
        assert.ok(byId.get(monday[0]!.id)!.masterLessonId && mastersNow.includes(byId.get(monday[0]!.id)!.masterLessonId!), 'and stands under the restored lesson');
        await publish(s, svc);
        assert.equal((await calendarOf(s)).rows.length, await expectedRows(s), 'the next publication adds nothing');
        assert.deepEqual([restored.calendar?.moved, restored.calendar?.removed, restored.calendar?.handChanged], [0, 0, 0], 'the restore says nothing was moved and nothing taken');
      });
    });

    await check('(rd) a version of an earlier grundschema where the Friday lesson was a Thursday one: its rows move to Thursday, vikarie and note with them, and the next publication adds nothing', async () => {
      await inSchool('d', async (s, svc) => {
        // An earlier grundschema, saved by hand: the Friday lesson was a Thursday.
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
        const earlier = await svc.versions.create(s.yearId, 'när fredagen var en torsdag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
        await publish(s, svc);
        const published = await calendarOf(s);
        const fridays = published.rows.filter((row) => row.masterLessonId === s.friday);
        assert.ok(fridays.length > 0);
        await substitute(fridays[0]!.id, s, s.teacherId);
        await owner.calendarLesson.update({ where: { id: fridays[1]!.id }, data: { note: 'Gäst' } });
        const before = await standing(s);

        // The school has not answered the question of Direkt: a lesson that moves reaches families as one that goes does.
        const refusal = await refusalOf(svc.versions.restore(earlier.id, s.admin));
        assert.equal(refusal.code, 'DIRECT_REACH_UNANSWERED');
        assert.deepEqual(refusal.params, { validFrom: YEAR_START, validTo: YEAR_END, removed: 0, moved: fridays.length, handChanged: 0, lapsed: 0 });
        assert.deepEqual(await standing(s), before, 'a refused restore wrote nothing: not a row, not a lesson, not the safety version');
        await svc.reach.acknowledge(s.admin);

        // No lesson goes, so nothing of the days is lost: no second question.
        const restored = await svc.versions.restore(earlier.id, s.admin);
        const mid = await calendarOf(s);
        assert.equal(mid.orphans.length, 0);
        assert.equal(mid.rows.length, published.rows.length, 'every row is still there');
        assert.deepEqual(mid.rows.map((row) => row.id).sort(), published.rows.map((row) => row.id).sort(), 'the same rows');
        const moved = mid.rows.filter((row) => fridays.some((friday) => friday.id === row.id));
        assert.ok(moved.every((row) => row.date.getUTCDay() === 4), 'the Friday lesson is a Thursday lesson in the calendar too, at once');
        assert.ok(moved.every((row) => row.masterLessonId === s.friday), 'under the lesson they were under: the lesson is written over in place and keeps its id (C of g534)');
        assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } })).dayOfWeek, 4, 'and is a Thursday lesson');
        assert.ok(moved.find((row) => row.id === fridays[0]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'the vikarie came with the lesson');
        assert.equal(moved.find((row) => row.id === fridays[1]!.id)!.note, 'Gäst', 'and the note');
        const clocks = await clockOf(moved.map((row) => row.id), 'Europe/Stockholm');
        assert.ok(clocks.every((clock) => clock.starts === '13:00:00' && clock.dow === 4), 'at the hour it had, on the Thursday');

        await publish(s, svc);
        const after = await calendarOf(s);
        assert.equal(after.rows.length, await expectedRows(s), 'the next publication adds nothing: the calendar is what the grundschema gives');
        assert.equal(after.orphans.length, 0);
        const days = new Set(after.rows.map((row) => row.date.getUTCDay()));
        assert.ok(days.has(4) && !days.has(5), 'a Thursday lesson and no Friday lesson');
        assert.deepEqual(restored.calendar, { kept: published.rows.length - fridays.length, moved: fridays.length, removed: 0, handChanged: 0, lapsed: 0, told: 0 });
      });
    });

    // Two rows of one Friday (what the code before NO TWIN could make): the restore carries both to Thursday and keeps the one that carries most of its day, the note, though its id is the higher (g641 L-6, g645).
    // The restore's weight is the planner's own: the note is read by the statement that reads the rows (moveRows), and nothing else in this probe reads it as a weight.
    for (const [kind, plant] of [
      ['a note', { note: 'Gäst' }],
      ['a room of its own', { room: true }],
    ] as const) {
      await check(`(rd2) a restore that carries two rows of one Friday to Thursday keeps the one with ${kind}, whatever its id`, async () => {
        await inSchool(`d2${'room' in plant ? 'r' : 'n'}`, async (s, svc) => {
          await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
          const earlier = await svc.versions.create(s.yearId, 'när fredagen var en torsdag', s.admin);
          await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
          await publish(s, svc);
          const donorId = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.friday)[2]!.id;
          const donor = await owner.calendarLesson.findUniqueOrThrow({ where: { id: donorId } });
          const heavy = `ffffffff-ffff-4fff-8fff-ffffffffffd${'room' in plant ? 3 : 2}`;
          const room = 'room' in plant ? await owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-d2 sal 2`, capacity: 20 } }) : null;
          await owner.calendarLesson.create({
            data: {
              id: heavy, schoolId: s.schoolId, masterLessonId: s.friday, subjectId: donor.subjectId, studentGroupId: donor.studentGroupId, roomId: room?.id ?? donor.roomId,
              date: donor.date, startsAt: donor.startsAt, endsAt: donor.endsAt, status: 'SCHEDULED', note: 'note' in plant ? plant.note : null,
            },
          });
          await svc.reach.acknowledge(s.admin);
          const restored = await svc.versions.restore(earlier.id, s.admin);
          const thursday = new Date(donor.date.getTime() - 86_400_000);
          const rows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.friday && row.date.getTime() === thursday.getTime());
          assert.equal(rows.length, 1, 'one row stands on the Thursday');
          assert.equal(rows[0]!.id, heavy, `and it is the row with ${kind}, though it has the higher id`);
          assert.equal(restored.calendar?.removed, 1, 'and the other was taken');
        });
      });
    }

    await check('(re) a lesson the version leaves out: the school that has not answered is asked first, then the school is asked about the hand work; a refusal leaves everything as it was', async () => {
      await inSchool('e', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'före', s.admin);
        // The grundschema moves on: a lesson the version does not have, with a vikarie on one of its rows.
        const extra = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        await publish(s, svc);
        const rows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === extra.id);
        assert.ok(rows.length > 0);
        await substitute(rows[0]!.id, s);
        const before = await standing(s);

        const first = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(first.code, 'DIRECT_REACH_UNANSWERED');
        assert.deepEqual(first.params, { validFrom: YEAR_START, validTo: YEAR_END, removed: rows.length, moved: 0, handChanged: 1, lapsed: 0 });
        assert.deepEqual(await standing(s), before, 'the lessons, the calendar, the versions and the log are as they were: nothing was written, not even the safety version');

        await svc.reach.acknowledge(s.admin);
        const second = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(second.code, 'RESTORE_LOSES_HAND_WORK', 'the school has answered that a change reaches families; this is another question');
        assert.deepEqual(second.params, { removed: rows.length, moved: 0, handChanged: 1, lapsed: 0 });
        assert.deepEqual(await standing(s), before, 'and it too leaves everything as it was');

        const restored = await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 1 });
        assert.deepEqual(restored.calendar, { kept: before.calendar.length - rows.length, moved: 0, removed: rows.length, handChanged: 1, lapsed: 0, told: 0 });
        assert.equal((await standing(s)).versions, before.versions + 1, 'now the safety version is there');
        assert.equal((await calendarOf(s)).rows.length, before.calendar.length - rows.length, 'and the lesson the version leaves out has lost its rows');
      });
    });

    await check('(rk) the school that has answered is asked again each time rows somebody worked on go: fewer than it takes is refused, as many goes, and no question without hand work', async () => {
      await inSchool('k', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'före', s.admin);
        await svc.reach.acknowledge(s.admin);

        // Round one: three vikarier on a lesson the version leaves out.
        const first = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        await publish(s, svc);
        const firstRows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === first.id);
        for (const row of firstRows.slice(0, 3)) await substitute(row.id, s);
        const before = await standing(s);
        const refused = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(refused.code, 'RESTORE_LOSES_HAND_WORK', 'the school answered the first question long ago: this one is asked all the same');
        assert.deepEqual(refused.params, { removed: firstRows.length, moved: 0, handChanged: 3, lapsed: 0 });
        const fewer = await refusalOf(svc.versions.restore(version.id, s.admin, { confirmHandChanged: 2 }));
        assert.equal((fewer.params as Record<string, number>)['handChanged'], 3, 'a school that was told two is not let through for three');
        assert.deepEqual(await standing(s), before, 'both left everything as it was');
        const restored = await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 3 });
        assert.equal(restored.calendar?.handChanged, 3);
        assert.equal(restored.calendar?.removed, firstRows.length);

        // Round two, later: the acceptance of round one is not an acceptance of this.
        const second = await extraLesson(s, { dayOfWeek: 3, start: '14:00', end: '15:00' });
        await publish(s, svc);
        const secondRows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === second.id);
        await substitute(secondRows[0]!.id, s);
        const again = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(again.code, 'RESTORE_LOSES_HAND_WORK');
        assert.equal((again.params as Record<string, number>)['handChanged'], 1);
        await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 1 });

        // Round three: rows nobody has worked on go on the answer to the first question alone.
        const third = await extraLesson(s, { dayOfWeek: 4, start: '10:00', end: '11:00' });
        await publish(s, svc);
        const thirdRows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === third.id);
        assert.ok(thirdRows.length > 0);
        const quiet = await svc.versions.restore(version.id, s.admin);
        assert.deepEqual(quiet.calendar?.handChanged, 0);
        assert.equal(quiet.calendar?.removed, thirdRows.length);
      });
    });

    await check('(rl) a room swapped and restored: every row is still there in the restored room, the vikarie with it, a room somebody changed for one day stays', async () => {
      await inSchool('l', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'före rumsbytet', s.admin);
        await svc.reach.acknowledge(s.admin);
        const before = await calendarOf(s);
        const mondays = before.rows.filter((row) => row.masterLessonId === s.monday);
        assert.ok(mondays.every((row) => row.roomId === s.roomId));
        // The room swap, by hand: the published rows follow.
        const otherRoom = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 2', capacity: 20 } });
        const swapped = await svc.masters.update(s.monday, { roomId: otherRoom.id }, s.admin);
        assert.equal(swapped.propagatedLessons, mondays.length);
        // Then the days are run: a vikarie on one row, another room for one day on another, a note on a third.
        const dayRoom = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 3', capacity: 20 } });
        await substitute(mondays[0]!.id, s);
        await owner.calendarLesson.update({ where: { id: mondays[1]!.id }, data: { roomId: dayRoom.id } });
        await owner.calendarLesson.update({ where: { id: mondays[2]!.id }, data: { note: 'Prov' } });
        const swappedState = await calendarOf(s);
        assert.equal(swappedState.rows.length, before.rows.length);

        const restored = await svc.versions.restore(version.id, s.admin);

        const after = await calendarOf(s);
        assert.equal(after.rows.length, before.rows.length, 'no row was lost to the restore: not half of them, all of them');
        assert.equal(after.orphans.length, 0);
        const byId = new Map(after.rows.map((row) => [row.id, row]));
        const roomOf = (id: string) => byId.get(id)!.roomId;
        assert.equal(roomOf(mondays[0]!.id), s.roomId, 'back in the restored room');
        assert.equal(roomOf(mondays[1]!.id), dayRoom.id, 'a room changed for the day is the school’s and stays');
        assert.equal(roomOf(mondays[2]!.id), s.roomId);
        assert.ok(mondays.filter((row) => row.id !== mondays[1]!.id).every((row) => roomOf(row.id) === s.roomId), 'every other Monday row is in the restored room');
        assert.ok(byId.get(mondays[0]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'the vikarie came with the lesson');
        assert.equal(byId.get(mondays[2]!.id)!.note, 'Prov');
        assert.deepEqual(restored.calendar, { kept: before.rows.length - mondays.length, moved: mondays.length - 1, removed: 0, handChanged: 0, lapsed: 0, told: 0 });
        await publish(s, svc);
        assert.equal((await calendarOf(s)).rows.length, await expectedRows(s), 'the next publication adds nothing');
      });
    });

    await check('(rp) the rooms of two sessions of one class and subject at the same hour swapped and restored: every row stays on its day and hour, and the vikarie, the note and the lesson log with it', async () => {
      await inSchool('p', async (s, svc) => {
        // Two sessions at one hour on different days, as a fixed slot grid has them. The ids are given so that the tie between the two ways to pair
        // them is broken the wrong way by the ids: the Wednesday lesson has the lower one, and the version lists the Monday lesson first.
        await owner.masterLesson.deleteMany({ where: { academicYearId: s.yearId } });
        const second = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 2', capacity: 20 } });
        const lesson = (id: string, dayOfWeek: number, roomId: string) =>
          owner.masterLesson.create({
            data: { id, schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, teacherId: s.teacherId, roomId, dayOfWeek, startTime: time('08:00'), endTime: time('09:00') },
          });
        const monday = await lesson('00000000-0000-4000-8000-0000000000b2', 1, s.roomId);
        const wednesday = await lesson('00000000-0000-4000-8000-0000000000a1', 3, second.id);
        await publish(s, svc);
        await svc.reach.acknowledge(s.admin);
        const version = await svc.versions.create(s.yearId, 'före rumsbytet', s.admin);
        // The rooms swapped by hand; the rows follow.
        await svc.masters.update(monday.id, { roomId: second.id }, s.admin);
        await svc.masters.update(wednesday.id, { roomId: s.roomId }, s.admin);
        const before = await calendarOf(s);
        const mondays = before.rows.filter((row) => row.masterLessonId === monday.id);
        const wednesdays = before.rows.filter((row) => row.masterLessonId === wednesday.id);
        assert.ok(mondays.length > 10 && wednesdays.length > 10);
        await substitute(mondays[2]!.id, s, s.secondTeacherId);
        await owner.calendarLesson.update({ where: { id: mondays[3]!.id }, data: { note: 'Prov på måndag' } });
        await owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: mondays[4]!.id, topic: 'Bråk' } });
        const dayOf = new Map(before.rows.map((row) => [row.id, row.date.toISOString()]));

        const restored = await svc.versions.restore(version.id, s.admin);

        const after = await calendarOf(s);
        const byId = new Map(after.rows.map((row) => [row.id, row]));
        assert.equal(after.rows.length, before.rows.length, 'no row lost');
        assert.deepEqual(
          after.rows.filter((row) => byId.get(row.id)!.date.toISOString() !== dayOf.get(row.id)).length,
          0,
          'not one row has changed day: the Monday rows are Monday rows and the Wednesday rows are Wednesday rows (before: every one of them went to the other day)',
        );
        assert.ok(byId.get(mondays[2]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'the vikarie is on the Monday it was for');
        assert.equal(byId.get(mondays[3]!.id)!.note, 'Prov på måndag');
        assert.equal(byId.get(mondays[4]!.id)!.date.getUTCDay(), 1, 'and the lesson log is on its Monday');
        assert.ok(mondays.every((row) => byId.get(row.id)!.roomId === s.roomId), 'the Monday rows are back in the first room');
        assert.ok(wednesdays.every((row) => byId.get(row.id)!.roomId === second.id), 'and the Wednesday rows in the second');
        assert.equal(restored.calendar?.moved, mondays.length + wednesdays.length, 'every row changed room, and that is all that changed');
        await publish(s, svc);
        assert.equal((await calendarOf(s)).rows.length, await expectedRows(s), 'the next publication adds nothing');
      });
    });

    await check('(rn) a version that has the lesson on odd weeks only: the rows of even weeks cannot stand and go, those of odd weeks stay, and hand work on a row that goes is asked about', async () => {
      await inSchool('n', async (s, svc) => {
        await publish(s, svc);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { recurrence: 'ODD_WEEKS' } });
        const odd = await svc.versions.create(s.yearId, 'bara udda veckor', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { recurrence: 'ALL_WEEKS' } });
        const mondays = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.monday);
        const isOdd = (row: { date: Date }) => isoWeekNumber(row.date) % 2 === 1;
        const goes = mondays.filter((row) => !isOdd(row));
        const stays = mondays.filter(isOdd);
        assert.ok(goes.length > 10 && stays.length > 10);
        await substitute(goes[0]!.id, s);
        await substitute(stays[0]!.id, s);
        const before = await standing(s);

        const first = await refusalOf(svc.versions.restore(odd.id, s.admin));
        assert.equal(first.code, 'DIRECT_REACH_UNANSWERED');
        assert.deepEqual(first.params, { validFrom: YEAR_START, validTo: YEAR_END, removed: goes.length, moved: 0, handChanged: 1, lapsed: 0 }, 'the weeks the lesson no longer runs on, and the one vikarie among them');
        await svc.reach.acknowledge(s.admin);
        const second = await refusalOf(svc.versions.restore(odd.id, s.admin));
        assert.equal(second.code, 'RESTORE_LOSES_HAND_WORK');
        assert.deepEqual(await standing(s), before, 'both refusals leave everything as it was');

        const restored = await svc.versions.restore(odd.id, s.admin, { confirmHandChanged: 1 });
        assert.deepEqual(restored.calendar, { kept: before.calendar.length - mondays.length, moved: 0, removed: goes.length, handChanged: 1, lapsed: 0, told: 0 });
        const after = await calendarOf(s);
        assert.equal(after.orphans.length, 0);
        const ids = new Set(after.rows.map((row) => row.id));
        assert.ok(goes.every((row) => !ids.has(row.id)), 'no row of an even week is left');
        assert.ok(stays.every((row) => ids.has(row.id)), 'every row of an odd week is');
        assert.ok(after.rows.find((row) => row.id === stays[0]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'and the vikarie of one of them');
        await publish(s, svc);
        assert.equal((await calendarOf(s)).rows.length, before.calendar.length - goes.length, 'the next publication adds nothing: the lesson has its odd weeks and no more');
      });
    });

    // C of g534: the lesson is written over in place, and its room with it. A row's room is compared with the lesson's to tell hand work (a room set for one day), so the
    // hand work is read BEFORE the write: read after it, every row of a lesson whose room the version changes is "a room somebody set", and a row that goes (a week the
    // lesson no longer runs) is counted as hand work lost, and the school is asked about rows nobody has touched. The unit spec holds the order of the statements; only
    // a database says what the school is asked.
    await check('(rn2) a version that moves the lesson to another room and to odd weeks only: the rows that go in the old room are no hand work, the vikarie on one of them is', async () => {
      await inSchool('n2', async (s, svc) => {
        await publish(s, svc);
        const other = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 2', capacity: 20 } });
        await owner.masterLesson.update({ where: { id: s.monday }, data: { recurrence: 'ODD_WEEKS', roomId: other.id } });
        const version = await svc.versions.create(s.yearId, 'udda veckor i sal 2', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { recurrence: 'ALL_WEEKS', roomId: s.roomId } });
        const mondays = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.monday);
        const isOdd = (row: { date: Date }) => isoWeekNumber(row.date) % 2 === 1;
        const goes = mondays.filter((row) => !isOdd(row));
        const stays = mondays.filter(isOdd);
        assert.ok(goes.length > 10 && stays.length > 10);
        assert.ok(mondays.every((row) => row.roomId === s.roomId), 'every Monday row stands in the lesson\'s room as it is now');
        await substitute(goes[0]!.id, s);
        await svc.reach.acknowledge(s.admin);

        const refusal = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK');
        assert.deepEqual(refusal.params, { removed: goes.length, moved: stays.length, handChanged: 1, lapsed: 0 }, 'one vikarie, not every row of the weeks that go');
        const restored = await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 1 });
        assert.equal(restored.calendar?.handChanged, 1);
        const after = await calendarOf(s);
        assert.ok(after.rows.filter((row) => stays.some((entry) => entry.id === row.id)).every((row) => row.roomId === other.id && row.masterLessonId === s.monday), 'the rows that stay stand in the new room, under the same lesson');
      });
    });

    await check('(ro) a row that lands on a day an avbokning holds is cancelled with the rest, as when a hand edit moves it', async () => {
      await inSchool('o', async (s, svc) => {
        await publish(s, svc);
        // The grundschema the school wants back has the Monday lesson on Tuesday; the calendar still has it on Monday.
        await owner.masterLesson.update({ where: { id: s.monday }, data: { dayOfWeek: 2 } });
        const wanted = await svc.versions.create(s.yearId, 'tisdag', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { dayOfWeek: 1 } });
        const mondays = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.monday);
        const heldDay = new Date(mondays[3]!.date.getTime() + 24 * 3_600_000);
        // An avbokning of the whole school for that Tuesday (the school's lessons of the day are cancelled with it, whenever they land).
        await owner.cancellationBatch.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-o`, cause: 'MANUAL', fromDate: heldDay, toDate: heldDay, scope: 'SCHOOL', createdByUserId: s.admin.userId! },
        });
        await svc.reach.acknowledge(s.admin);
        await svc.versions.restore(wanted.id, s.admin);
        const statuses = await owner.calendarLesson.findMany({ where: { schoolId: s.schoolId, masterLessonId: { not: null } }, select: { id: true, date: true, status: true, masterLessonId: true } });
        const landed = statuses.filter((row) => row.date.getTime() === heldDay.getTime());
        assert.ok(landed.length > 0, 'a row of the moved lesson landed on the day');
        assert.ok(landed.every((row) => row.status === 'CANCELLED'), 'every lesson of the day the avbokning holds is cancelled, the moved one too');
        const elsewhere = statuses.filter((row) => row.date.getTime() !== heldDay.getTime());
        assert.ok(elsewhere.every((row) => row.status === 'SCHEDULED'), 'and no other row is');
      });
    });

    // Two rows of one Friday, the one with something of the day's work ALONE and the higher id: the restore keeps it, as an edit does (g645). planMoves weighs what the row says itself (a vikarie, a
    // note, a room); the rest is asked of the rows that compete (dayWorkOf). A restore that took the other row would ask the school to confirm the loss of hand work it need not cause. (A pupil moved is
    // left out: the move lapses when its row changes day, with whichever row is kept, and the restore asks about that.)
    const KINDS = ['lessonLog', 'substituteNote', 'absenceCover', 'coverRequest'] as const;
    for (const [index, kind] of KINDS.entries()) {
      await check(`(rd3) a restore that carries two rows of one Friday to Thursday keeps the one that carries ${kind} and nothing else, whatever its id`, async () => {
        await inSchool(`d3${index}`, async (s, svc) => {
          await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
          const earlier = await svc.versions.create(s.yearId, 'när fredagen var en torsdag', s.admin);
          await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
          await publish(s, svc);
          const donorId = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.friday)[2]!.id;
          const donor = await owner.calendarLesson.findUniqueOrThrow({ where: { id: donorId } });
          const id = `ffffffff-ffff-4fff-8fff-fffffffffd3${index}`;
          await owner.calendarLesson.create({
            data: { id, schoolId: s.schoolId, masterLessonId: s.friday, subjectId: donor.subjectId, studentGroupId: donor.studentGroupId, roomId: donor.roomId, date: donor.date, startsAt: donor.startsAt, endsAt: donor.endsAt, status: 'SCHEDULED' },
          });
          const absence = () =>
            owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: s.secondTeacherId, startsAt: new Date(donor.date.getTime() + 7 * 3_600_000), endsAt: new Date(donor.date.getTime() + 8 * 3_600_000), wholeDays: false } });
          if (kind === 'lessonLog') await owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: id, topic: 'Bråk' } });
          if (kind === 'substituteNote') await owner.lessonSubstituteNote.create({ data: { schoolId: s.schoolId, calendarLessonId: id, body: 'Nyckeln ligger i lådan' } });
          if (kind === 'absenceCover') {
            await owner.teacherAbsenceCover.create({ data: { schoolId: s.schoolId, absenceId: (await absence()).id, calendarLessonId: id, absentTeacherId: s.secondTeacherId, removedTeachers: [{ teacherId: s.secondTeacherId, role: 'LEAD' }], decision: 'CO_TEACHER' } });
          }
          if (kind === 'coverRequest') {
            const request = await owner.coverRequest.create({ data: { schoolId: s.schoolId, requestedByUserId: s.admin.userId!, status: 'OPEN', expiresAt: new Date(Date.now() + 86_400_000) } });
            await owner.coverRequestLesson.create({ data: { schoolId: s.schoolId, requestId: request.id, absenceId: (await absence()).id, calendarLessonId: id, open: true } });
          }
          await svc.reach.acknowledge(s.admin);
          const restored = await svc.versions.restore(earlier.id, s.admin);
          const thursday = new Date(donor.date.getTime() - 86_400_000);
          const rows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.friday && row.date.getTime() === thursday.getTime());
          assert.equal(rows.length, 1, 'one row stands on the Thursday');
          assert.equal(rows[0]!.id, id, `and it is the row that carries ${kind}, though it has the higher id`);
          assert.equal(restored.calendar?.removed, 1, 'and the bare one was taken');
          assert.equal(restored.calendar?.handChanged, 0, 'which is no hand work');
        });
      });
    }

    await check('(rm) a restore moves the rows of a lesson as a hand edit of the lesson does: the same dates, hours and teachers, and the vikarie stays', async () => {
      const arrange = async (suffix: string) => {
        const s = await givenSchool(owner, suffix);
        const svc = servicesOf(api);
        await publish(s, svc);
        const mondays = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.monday);
        // A vikarie on one row and a note on another.
        await substitute(mondays[0]!.id, s);
        await owner.calendarLesson.update({ where: { id: mondays[1]!.id }, data: { note: 'Gäst' } });
        await svc.reach.acknowledge(s.admin);
        return { s, svc, mondays };
      };
      const shape = async (s: School) =>
        (await calendarOf(s)).rows
          .filter((row) => row.masterLessonId !== null)
          .map((row) => ({
            date: row.date.toISOString(),
            room: row.roomId === s.roomId ? 'R' : row.roomId,
            note: row.note,
            teachers: row.teachers.map((teacher) => `${teacher.role}:${teacher.teacherId === s.teacherId ? 'T1' : teacher.teacherId === s.secondTeacherId ? 'T2' : '?'}`).sort(),
          }))
          .sort((a, b) => a.date.localeCompare(b.date) || a.teachers.join().localeCompare(b.teachers.join()));
      const when = async (s: School) =>
        (await owner.$queryRaw<Array<{ starts: string; ends: string }>>`
          SELECT (("startsAt" AT TIME ZONE 'Europe/Stockholm')::time)::text AS "starts", (("endsAt" AT TIME ZONE 'Europe/Stockholm')::time)::text AS "ends"
            FROM "CalendarLessons" WHERE "schoolId" = ${s.schoolId}::uuid ORDER BY "date", "startsAt", "id"`).map((row) => `${row.starts}-${row.ends}`);
      const target = { dayOfWeek: 2, startTime: '09:30', endTime: '10:30' };

      const byHand = await arrange('m1');
      await byHand.svc.masters.update(byHand.s.monday, { ...target, teacherId: byHand.s.secondTeacherId }, byHand.s.admin);

      const byRestore = await arrange('m2');
      // The version holds the lesson where the hand edit puts it: made by writing it to the table, saving, and putting it back.
      await owner.masterLesson.update({ where: { id: byRestore.s.monday }, data: { dayOfWeek: 2, startTime: time('09:30'), endTime: time('10:30'), teacherId: byRestore.s.secondTeacherId } });
      const wanted = await byRestore.svc.versions.create(byRestore.s.yearId, 'tisdag 9.30', byRestore.s.admin);
      await owner.masterLesson.update({ where: { id: byRestore.s.monday }, data: { dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00'), teacherId: byRestore.s.teacherId } });
      await byRestore.svc.versions.restore(wanted.id, byRestore.s.admin);

      assert.deepEqual(await shape(byRestore.s), await shape(byHand.s), 'the same days, notes, rooms and teachers (the vikarie where it was, the new teacher on the rest)');
      assert.deepEqual(await when(byRestore.s), await when(byHand.s), 'at the same hours');
    });

    for (const [suffix, timezone] of [['j1', 'Pacific/Kiritimati'], ['j2', 'Pacific/Pago_Pago']] as const) {
      await check(`(rj) ${timezone}: a lesson that is moved lands at the hour of the school's own clock, and what has happened follows its lesson and stays where it happened`, async () => {
        await inSchool(
          suffix,
          async (s, svc) => {
            const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Aterstall', email: `elev-${MARKER}-${suffix}@probe.example.com`, studentGroupId: s.groupId } });
            await publish(s, svc);
            // The grundschema the school wants back has the Monday lesson on Tuesday at 09:30; the calendar still has it on Monday.
            await owner.masterLesson.update({ where: { id: s.monday }, data: { dayOfWeek: 2, startTime: time('09:30'), endTime: time('10:30') } });
            const wanted = await svc.versions.create(s.yearId, 'tisdag 9.30', s.admin);
            await owner.masterLesson.update({ where: { id: s.monday }, data: { dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') } });
            const rows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.monday);
            const past = rows[0]!.id;
            const attended = rows[1]!.id;
            const cancelled = rows[2]!.id;
            // The first has been held a long time ago (2000-01-03 was a Monday), one has attendance, one is cancelled: what has happened.
            await owner.$executeRaw`UPDATE "CalendarLessons" SET "date" = '2000-01-03', "startsAt" = '2000-01-03T07:00:00Z', "endsAt" = '2000-01-03T08:00:00Z' WHERE "id" = ${past}::uuid`;
            await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: attended, studentId: pupil.id } });
            await owner.calendarLesson.update({ where: { id: cancelled }, data: { status: 'CANCELLED' } });
            const rowsBefore = new Map((await calendarOf(s)).rows.map((row) => [row.id, row.date.toISOString()]));
            const ahead = rows.slice(3).map((row) => row.id);

            const refusal = await refusalOf(svc.versions.restore(wanted.id, s.admin));
            assert.equal(refusal.code, 'DIRECT_REACH_UNANSWERED');
            assert.equal(refusal.params?.['moved'], ahead.length, 'the refusal says how many rows would move: the ones that have not happened');
            await svc.reach.acknowledge(s.admin);
            const restored = await svc.versions.restore(wanted.id, s.admin);
            assert.equal(restored.calendar?.moved, ahead.length, 'and so does the answer');
            assert.equal(restored.calendar?.removed, 0);

            const after = await calendarOf(s);
            const byId = new Map(after.rows.map((row) => [row.id, row]));
            assert.equal(after.orphans.length, 0, 'what has happened is not an orphan: it follows its lesson');
            for (const id of [past, attended, cancelled]) {
              assert.equal(byId.get(id)!.date.toISOString(), rowsBefore.get(id), 'what has happened stays on the day it happened');
              assert.ok(byId.get(id)!.masterLessonId, 'and belongs to the lesson');
            }
            const clocks = await clockOf(ahead, timezone);
            assert.ok(clocks.every((clock) => clock.starts === '09:30:00' && clock.ends === '10:30:00' && clock.dow === 2), `every row ahead is at 09:30-10:30 on a Tuesday in ${timezone}, not in UTC`);
          },
          timezone,
        );
      });
    }

    await check('(ri) the restore counts each kind of hand work on a row it takes: vikarie, note, room, lesson log, note to the substitute, a pupil moved, a decision on an absence', async () => {
      await inSchool('i', async (s, svc) => {
        // A lesson of another class at the same time, and a pupil of the first class: the pupil can be moved to it for a day.
        const other = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-i 7B`, kind: 'CLASS', gradeLevel: 7 } });
        const parallel = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: other.id, teacherId: s.secondTeacherId, roomId: null, dayOfWeek: 2, startTime: time('08:00'), endTime: time('09:00') },
        });
        const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Aterstall', email: `elev-${MARKER}-i@probe.example.com`, studentGroupId: s.groupId } });
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'före', s.admin);
        // The grundschema moves on: a lesson the version does not have, which the restore takes with its rows.
        const extra = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        await publish(s, svc);
        const rows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === extra.id);
        const parallelRows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === parallel.id);
        assert.ok(rows.length >= 8);
        const sameDay = (row: { date: Date }) => parallelRows.find((entry) => entry.date.getTime() === row.date.getTime())!;
        const otherRoom = await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 3', capacity: 20 } });
        await owner.calendarLesson.update({ where: { id: rows[2]!.id }, data: { roomId: otherRoom.id } });
        await substitute(rows[0]!.id, s);
        await owner.calendarLesson.update({ where: { id: rows[1]!.id }, data: { note: 'Prov' } });
        await owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: rows[3]!.id, topic: 'Bråk' } });
        await owner.lessonSubstituteNote.create({ data: { schoolId: s.schoolId, calendarLessonId: rows[4]!.id, body: 'Nyckeln ligger i lådan' } });
        await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: pupil.id, fromLessonId: rows[5]!.id, toLessonId: sameDay(rows[5]!).id } });
        const absence = await owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: s.teacherId, startsAt: new Date(rows[6]!.date.getTime() + 7 * 3_600_000), endsAt: new Date(rows[6]!.date.getTime() + 8 * 3_600_000), wholeDays: false } });
        await owner.teacherAbsenceCover.create({ data: { schoolId: s.schoolId, absenceId: absence.id, calendarLessonId: rows[6]!.id, absentTeacherId: s.teacherId, removedTeachers: [{ teacherId: s.teacherId, role: 'LEAD' }], decision: 'CO_TEACHER' } });
        await svc.reach.acknowledge(s.admin);

        const refusal = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK');
        assert.deepEqual(refusal.params, { removed: rows.length, moved: 0, handChanged: 7, lapsed: 0 }, 'every row of the lesson goes, and the seven somebody had worked on are said to be that');
        const restored = await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 7 });
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [rows.length, 7]);
      });
    });

    await check('(rs) an open request to colleagues for a row (a vikariefråga) is hand work too: a restore that takes the row says so, and asks', async () => {
      await inSchool('s', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'före', s.admin);
        const extra = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        await publish(s, svc);
        const rows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === extra.id);
        assert.ok(rows.length >= 4);
        const absence = await owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: s.teacherId, startsAt: new Date(rows[0]!.date.getTime() + 7 * 3_600_000), endsAt: new Date(rows[0]!.date.getTime() + 8 * 3_600_000), wholeDays: false } });
        const request = await owner.coverRequest.create({ data: { schoolId: s.schoolId, requestedByUserId: s.admin.userId!, status: 'OPEN', expiresAt: new Date(Date.now() + 86_400_000) } });
        await owner.coverRequestLesson.create({ data: { schoolId: s.schoolId, requestId: request.id, absenceId: absence.id, calendarLessonId: rows[0]!.id, open: true } });
        // A request that is closed is not work in progress: this one does not count.
        const closed = await owner.coverRequest.create({ data: { schoolId: s.schoolId, requestedByUserId: s.admin.userId!, status: 'CLOSED', expiresAt: new Date(Date.now() + 86_400_000), closedAt: new Date() } });
        await owner.coverRequestLesson.create({ data: { schoolId: s.schoolId, requestId: closed.id, absenceId: absence.id, calendarLessonId: rows[1]!.id, open: false } });
        await svc.reach.acknowledge(s.admin);

        const refusal = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK', 'colleagues have been asked about a row that goes: before, the restore said nothing');
        assert.deepEqual(refusal.params, { removed: rows.length, moved: 0, handChanged: 1, lapsed: 0 }, 'the open request counts, the closed one does not');
        const restored = await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 1 });
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [rows.length, 1]);
      });
    });

    await check('(rt) the families are told, once each, of the lessons a restore moves or takes: the pupils and the guardians of the class, nobody else, and nobody when the restore is refused or moves nothing', async () => {
      await inSchool('p', async (s, svc) => {
        const person = (key: string, role: 'STUDENT' | 'GUARDIAN', extra: Record<string, unknown> = {}) =>
          owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role, firstName: key, lastName: 'Notis', email: `${key.toLowerCase()}-${s.schoolId}@probe.example.com`, ...extra } });
        // Two pupils of 7A with a guardian each and one guardian of both (told once), and a pupil of another class with a guardian (not told).
        const [p1, p2] = [await person('P1', 'STUDENT', { studentGroupId: s.groupId }), await person('P2', 'STUDENT', { studentGroupId: s.groupId })];
        const [g1, g2] = [await person('G1', 'GUARDIAN'), await person('G2', 'GUARDIAN')];
        const elsewhere = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-p 7B`, kind: 'CLASS', gradeLevel: 7 } });
        const outsider = await person('P3', 'STUDENT', { studentGroupId: elsewhere.id });
        const outsidersGuardian = await person('G3', 'GUARDIAN');
        // A pupil of 7A who has left, and her guardian: not told.
        const left = await person('P4', 'STUDENT', { studentGroupId: s.groupId, isActive: false });
        const leftsGuardian = await person('G4', 'GUARDIAN');
        for (const [guardianId, studentId] of [[g1.id, p1.id], [g1.id, p2.id], [g2.id, p2.id], [outsidersGuardian.id, outsider.id], [leftsGuardian.id, left.id]] as const) {
          await owner.guardianStudent.create({ data: { schoolId: s.schoolId, guardianId, studentId } });
        }
        // An earlier grundschema where the Friday lesson was a Thursday one.
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
        const earlier = await svc.versions.create(s.yearId, 'när fredagen var en torsdag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
        // And a lesson the earlier one does not have (a Tuesday): the restore takes it with its rows.
        const extra = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        await publish(s, svc);
        const extraSubject = (await owner.subject.findUniqueOrThrow({ where: { id: extra.subjectId }, select: { name: true } })).name;
        const told = () => owner.notification.findMany({ where: { schoolId: s.schoolId, type: 'SCHEDULE_CHANGED' }, select: { userId: true, meta: true } });
        assert.equal((await told()).length, 0, 'publishing in Direkt tells nobody of itself');

        // The school has not answered: the restore is refused, and a refused restore tells nobody.
        await refusalOf(svc.versions.restore(earlier.id, s.admin));
        assert.equal((await told()).length, 0, 'a refusal wrote no notice');
        await svc.reach.acknowledge(s.admin);

        const restored = await svc.versions.restore(earlier.id, s.admin);
        assert.equal(restored.calendar?.told, 4, 'the two pupils of 7A and their two guardians');
        const everyone = await told();
        // The teachers of the lesson that moved and of the one that went, once each; the families are counted by themselves, below.
        const staff = [s.teacherId, s.secondTeacherId];
        assert.deepEqual(everyone.flatMap((row) => (staff.includes(row.userId) ? [row.userId] : [])).sort(), [...staff].sort());
        const rows = everyone.filter((row) => !staff.includes(row.userId));
        assert.deepEqual(rows.map((row) => row.userId).sort(), [p1.id, p2.id, g1.id, g2.id].sort(), 'each person of the class once (g1 has two children in it), and nobody of 7B or who has left');
        for (const row of rows) {
          // The earliest lesson of the week that reaches them: the Tuesday lesson that went, by the place it had. The guardian of two of the class's
          // pupils is also told which of them it concerns (meta.children).
          const children = row.userId === g1.id ? { children: [{ id: p1.id, name: 'P1' }, { id: p2.id, name: 'P2' }] } : {};
          assert.deepEqual(row.meta, { subjectName: extraSubject, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', ...children });
        }

        // A restore that moves and takes nothing says nothing: the version is what the grundschema is now.
        const now = await svc.versions.create(s.yearId, 'som det är nu', s.admin);
        const again = await svc.versions.restore(now.id, s.admin);
        assert.deepEqual([again.calendar?.moved, again.calendar?.removed, again.calendar?.told], [0, 0, 0]);
        assert.equal((await told()).length, 6, 'and wrote no new notice');
      });
    });

    await check('(rt-m) a restore that only MOVES lessons (takes none) tells the pupils and guardians of the moved lesson, once each, by its place now (g531)', async () => {
      await inSchool('rtm', async (s, svc) => {
        const person = (key: string, role: 'STUDENT' | 'GUARDIAN', extra: Record<string, unknown> = {}) =>
          owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role, firstName: key, lastName: 'Notis', email: `${key.toLowerCase()}-rtm-${s.schoolId}@probe.example.com`, ...extra } });
        const pupil = await person('P1', 'STUDENT', { studentGroupId: s.groupId });
        const guardian = await person('G1', 'GUARDIAN');
        await owner.guardianStudent.create({ data: { schoolId: s.schoolId, guardianId: guardian.id, studentId: pupil.id } });
        // An earlier grundschema where the Friday lesson was a Thursday one; no lesson is left out, so nothing is taken, and the Friday lesson's rows move.
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
        const earlier = await svc.versions.create(s.yearId, 'när fredagen var en torsdag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
        await publish(s, svc);
        await svc.reach.acknowledge(s.admin);
        const restored = await svc.versions.restore(earlier.id, s.admin);
        assert.ok((restored.calendar?.moved ?? 0) > 0 && restored.calendar?.removed === 0, `only moves: ${JSON.stringify(restored.calendar)}`);
        assert.equal(restored.calendar?.told, 2, 'the pupil and the guardian');
        const everyone = await owner.notification.findMany({ where: { schoolId: s.schoolId, type: 'SCHEDULE_CHANGED' }, select: { userId: true, meta: true } });
        const taught = everyone.filter((row) => row.userId === s.secondTeacherId);
        assert.equal(taught.length, 1, 'the teacher of the moved lesson, once');
        assert.equal((taught[0]!.meta as { dayOfWeek: number }).dayOfWeek, 4);
        assert.match((taught[0]!.meta as { date: string }).date, /^\d{4}-\d{2}-\d{2}$/, 'the day the teacher’s schedule opens on');
        const rows = everyone.filter((row) => row.userId !== s.secondTeacherId);
        assert.deepEqual(rows.map((row) => row.userId).sort(), [pupil.id, guardian.id].sort());
        for (const row of rows) assert.deepEqual(row.meta, { subjectName: `${MARKER}-rtm matte`, dayOfWeek: 4, startTime: '13:00', endTime: '14:00' });
      });
    });

    for (const [suffix, hours, lapses] of [
      ['q', { start: '08:30', end: '09:30', day: 1 }, false],
      ['r', { start: '08:00', end: '09:00', day: 2 }, true],
    ] as const) {
      await check(`(ru-${suffix}) a pupil moved to a parallel lesson for a day, and the lesson moves ${lapses ? 'to another day: the move lapses, and the school is asked' : 'within the hour: the move stands, and no question'}`, async () => {
        await inSchool(suffix, async (s, svc) => {
          // A lesson of another class at the same hour as Monday's, and a pupil of 7A who is moved to it for one Monday.
          const other = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-${suffix} 7B`, kind: 'CLASS', gradeLevel: 7 } });
          const parallel = await owner.masterLesson.create({
            data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: other.id, teacherId: s.secondTeacherId, roomId: null, dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') },
          });
          const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Aterstall', email: `elev-${MARKER}-${suffix}@probe.example.com`, studentGroupId: s.groupId } });
          // The earlier grundschema has Monday's lesson at the hours of this case.
          await owner.masterLesson.update({ where: { id: s.monday }, data: { dayOfWeek: hours.day, startTime: time(hours.start), endTime: time(hours.end) } });
          const earlier = await svc.versions.create(s.yearId, 'före', s.admin);
          await owner.masterLesson.update({ where: { id: s.monday }, data: { dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') } });
          await publish(s, svc);
          const { rows } = await calendarOf(s);
          const from = rows.filter((row) => row.masterLessonId === s.monday);
          const to = rows.filter((row) => row.masterLessonId === parallel.id);
          const target = to.find((row) => row.date.getTime() === from[3]!.date.getTime())!;
          await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: pupil.id, fromLessonId: from[3]!.id, toLessonId: target.id } });
          await svc.reach.acknowledge(s.admin);

          if (lapses) {
            const refusal = await refusalOf(svc.versions.restore(earlier.id, s.admin));
            assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK', 'the move would be let go by the database: that is asked, as a vikarie would be (before: nothing was asked)');
            assert.deepEqual(refusal.params, { removed: 0, moved: from.length, handChanged: 1, lapsed: 1 });
            assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: s.schoolId } }), 1, 'the refusal left the move');
          }
          const restored = await svc.versions.restore(earlier.id, s.admin, lapses ? { confirmHandChanged: 1 } : {});
          assert.deepEqual([restored.calendar?.handChanged, restored.calendar?.lapsed], lapses ? [1, 1] : [0, 0]);
          assert.equal(restored.calendar?.moved, from.length, 'the lesson moved either way');
          assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: s.schoolId } }), lapses ? 0 : 1, lapses ? 'the move is gone with the overlap' : 'the two lessons still overlap: the move stands');
        });
      });
    }

    // The same two cases with the other lesson moving: the one the pupil was moved TO (g531). The count reads a row's moves from both its keys (fromLessonId and
    // toLessonId); a move whose target lesson moves out of the hour is let go by the database as much as one whose source does.
    for (const [suffix, hours, lapses] of [
      ['s', { start: '08:30', end: '09:30', day: 1 }, false],
      ['t', { start: '08:00', end: '09:00', day: 2 }, true],
    ] as const) {
      await check(`(ru-${suffix}) a pupil moved to a parallel lesson for a day, and the PARALLEL lesson moves ${lapses ? 'to another day: the move lapses, and the school is asked' : 'within the hour: the move stands, and no question'}`, async () => {
        await inSchool(`ru-${suffix}`, async (s, svc) => {
          const other = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-${suffix} 7B`, kind: 'CLASS', gradeLevel: 7 } });
          const parallel = await owner.masterLesson.create({
            data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: other.id, teacherId: s.secondTeacherId, roomId: null, dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') },
          });
          const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Aterstall', email: `elev-${MARKER}-ru-${suffix}@probe.example.com`, studentGroupId: s.groupId } });
          // The earlier grundschema has the PARALLEL lesson (where the pupil arrives) at the hours of this case; Monday's lesson (where the pupil is moved from) stays.
          await owner.masterLesson.update({ where: { id: parallel.id }, data: { dayOfWeek: hours.day, startTime: time(hours.start), endTime: time(hours.end) } });
          const earlier = await svc.versions.create(s.yearId, 'före', s.admin);
          await owner.masterLesson.update({ where: { id: parallel.id }, data: { dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') } });
          await publish(s, svc);
          const { rows } = await calendarOf(s);
          const from = rows.filter((row) => row.masterLessonId === s.monday);
          const to = rows.filter((row) => row.masterLessonId === parallel.id);
          const target = to.find((row) => row.date.getTime() === from[3]!.date.getTime())!;
          await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: pupil.id, fromLessonId: from[3]!.id, toLessonId: target.id } });
          await svc.reach.acknowledge(s.admin);

          if (lapses) {
            const refusal = await refusalOf(svc.versions.restore(earlier.id, s.admin));
            assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK', 'the move would be let go by the database: that is asked, whichever lesson moves');
            assert.deepEqual(refusal.params, { removed: 0, moved: to.length, handChanged: 1, lapsed: 1 });
            assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: s.schoolId } }), 1, 'the refusal left the move');
          }
          const restored = await svc.versions.restore(earlier.id, s.admin, lapses ? { confirmHandChanged: 1 } : {});
          assert.deepEqual([restored.calendar?.handChanged, restored.calendar?.lapsed], lapses ? [1, 1] : [0, 0]);
          assert.equal(restored.calendar?.moved, to.length, 'the parallel lesson moved either way');
          assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: s.schoolId } }), lapses ? 0 : 1, lapses ? 'the move is gone with the overlap' : 'the two lessons still overlap: the move stands');
        });
      });
    }

    await check('(rv) a restore of what the school has changes nothing in the SS12000 flow, and a lesson it moves keeps its activity: no tombstone, no new activity, no activity of an unchanged lesson moves', async () => {
      await inSchool('v', async (s, svc) => {
        await publish(s, svc);
        // What the flow holds of the school: every version (its xid says when it last moved) and every tombstone, whatever the resource.
        const flow = async () => ({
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
        const before = await flow();
        const activities = [...before.versions.keys()].filter((key) => key.startsWith('Activity:'));
        assert.equal(activities.length, 3, 'one activity for each of the three lessons');
        assert.ok([...before.versions.keys()].filter((key) => key.startsWith('CalendarEvent:')).length >= 130, 'and an event for each published row');
        const mastersBefore = await mastersOf(s);

        // A restore of what the school has now: no lesson changes, so nothing in the flow does either (events, activities, tombstones).
        const same = await svc.versions.create(s.yearId, 'som det är', s.admin);
        const restored = await svc.versions.restore(same.id, s.admin);
        assert.deepEqual([restored.calendar?.moved, restored.calendar?.removed, restored.calendar?.kept], [0, 0, (await calendarOf(s)).rows.length], 'the rows stand under the lessons they stood under, and are counted as kept');
        const after = await flow();
        assert.deepEqual(after.tombstones, before.tombstones, 'no activity and no lesson was filed as gone');
        assert.deepEqual([...after.versions].sort(), [...before.versions].sort(), 'and no version moved, none was added: a consumer that reads what changed since it last read is given nothing');
        assert.deepEqual(await mastersOf(s), mastersBefore, 'the lessons are the same lessons, under the same ids');

        // A restore that changes one lesson: that lesson is written over in place, under its id (C of g534; it was deleted and made anew, and its activity filed
        // as gone and born again). Its activity is a changed one, no tombstone, no new activity, its rows' events move, and no other lesson's activity or events do.
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
        const thursday = await svc.versions.create(s.yearId, 'när fredagen var en torsdag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
        await svc.reach.acknowledge(s.admin);
        const mid = await flow();
        await svc.versions.restore(thursday.id, s.admin);
        const end = await flow();
        const changed = new Set([...end.versions].filter(([key, xid]) => mid.versions.get(key) !== xid).map(([key]) => key));
        assert.deepEqual(end.tombstones, mid.tombstones, 'no activity is filed as gone: the changed lesson is a changed activity');
        assert.deepEqual(
          [...end.versions.keys()].filter((key) => key.startsWith('Activity:')).sort(),
          [...mid.versions.keys()].filter((key) => key.startsWith('Activity:')).sort(),
          'and none is born: the lesson keeps its id',
        );
        assert.deepEqual(await mastersOf(s), mastersBefore, 'the lessons are the same lessons, under the same ids, the moved one too');
        // An activity says what and who (subject, class, teachers, weeks), not when: a lesson that changes weekday is the same activity, and its events move.
        assert.deepEqual([...changed].filter((key) => key.startsWith('Activity:')), [], 'a lesson that changes weekday only changes no activity');
        const fridayRows = (await calendarOf(s)).rows.filter((row) => row.date.getUTCDay() === 4).map((row) => `CalendarEvent:${row.id}`);
        assert.ok(fridayRows.length > 0 && fridayRows.every((key) => changed.has(key)), 'the changed lesson\'s events moved');
        const mondays = (await calendarOf(s)).rows.filter((row) => row.date.getUTCDay() === 1).map((row) => `CalendarEvent:${row.id}`);
        assert.ok(mondays.length > 0 && mondays.every((key) => end.versions.get(key) === mid.versions.get(key)), 'but not the Monday lesson\'s: it was held unchanged');
      });
    });

    await check('(rv2) a restore that changes who teaches a lesson it moves gives that lesson\'s activity a new version under the same id, and no other activity moves', async () => {
      await inSchool('v2', async (s, svc) => {
        await publish(s, svc);
        const flow = async () => ({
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
        // The version has the Friday lesson on a Thursday, with the other teacher.
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4, teacherId: s.teacherId } });
        const earlier = await svc.versions.create(s.yearId, 'torsdag hos T1', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5, teacherId: s.secondTeacherId } });
        await svc.reach.acknowledge(s.admin);
        const mid = await flow();
        const activities = [...mid.versions.keys()].filter((key) => key.startsWith('Activity:'));
        const mastersBefore = await mastersOf(s);

        await svc.versions.restore(earlier.id, s.admin);
        const end = await flow();
        assert.deepEqual(end.tombstones, mid.tombstones, 'no activity is filed as gone');
        assert.deepEqual([...end.versions.keys()].filter((key) => key.startsWith('Activity:')).sort(), [...activities].sort(), 'and none is born');
        assert.deepEqual(await mastersOf(s), mastersBefore);
        const moved = [...end.versions].filter(([key, xid]) => mid.versions.get(key) !== xid).map(([key]) => key).filter((key) => key.startsWith('Activity:'));
        assert.deepEqual(moved, [`Activity:${s.friday}`], 'the activity of the lesson whose teacher changed has a new version, and it is the only one');
      });
    });

    await check('(rz) a Direkt year with no published row also keeps the lessons the version holds unchanged: nothing in the SS12000 flow moves, a lesson it moves keeps its id and its activity, and nobody is asked or told (g531 L-1)', async () => {
      await inSchool('x', async (s, svc) => {
        // No publication: the school has lessons and no row. Every version and tombstone of the school, whatever the resource.
        const flow = async () => ({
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
        assert.equal((await calendarOf(s)).rows.length, 0, 'nothing is published');
        const before = await flow();
        const activities = [...before.versions.keys()].filter((key) => key.startsWith('Activity:'));
        assert.equal(activities.length, 3, 'a lesson has an activity from the day it is made');
        const mastersBefore = await mastersOf(s);

        const same = await svc.versions.create(s.yearId, 'som det är', s.admin);
        const restored = await svc.versions.restore(same.id, s.admin);
        assert.deepEqual(restored.calendar, { kept: 0, moved: 0, removed: 0, handChanged: 0, lapsed: 0, told: 0 });
        const after = await flow();
        assert.deepEqual(after.tombstones, before.tombstones, 'no activity was filed as gone (before: three, and three new ones were born)');
        assert.deepEqual([...after.versions].sort(), [...before.versions].sort(), 'and no version moved, none was added');
        assert.deepEqual(await mastersOf(s), mastersBefore, 'the lessons are the same lessons, under the same ids');

        // A lesson that moves is written over in place under its id (C of g534); the other two are not touched. A lesson that changes weekday changes no activity.
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
        const thursday = await svc.versions.create(s.yearId, 'när fredagen var en torsdag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
        const mid = await flow();
        const second = await svc.versions.restore(thursday.id, s.admin);
        assert.deepEqual([second.calendar?.moved, second.calendar?.removed, second.calendar?.told], [0, 0, 0], 'no row to move, nobody to tell');
        const end = await flow();
        assert.deepEqual(end.tombstones, mid.tombstones, 'no activity is filed as gone: the lesson that moved keeps its id');
        assert.ok(activities.every((key) => end.versions.get(key) === mid.versions.get(key)), 'and no activity of a lesson that changed weekday moved');
        assert.deepEqual(await mastersOf(s), mastersBefore, 'the lessons are the same lessons, under the same ids, the moved one too');
        assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } })).dayOfWeek, 4, 'and the Friday lesson is a Thursday one');
      });
    });

    await check('(ry) rows with hand work that go and rows that stay and let a pupil\'s move go are told apart: handChanged is both, lapsed the second (g531 L-5)', async () => {
      await inSchool('y', async (s, svc) => {
        const other = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-y 7B`, kind: 'CLASS', gradeLevel: 7 } });
        const parallel = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: other.id, teacherId: s.secondTeacherId, roomId: null, dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') },
        });
        const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Aterstall', email: `elev-${MARKER}-y@probe.example.com`, studentGroupId: s.groupId } });
        // The version has Monday's lesson on a Tuesday, and no Thursday lesson.
        await owner.masterLesson.update({ where: { id: s.monday }, data: { dayOfWeek: 2 } });
        const earlier = await svc.versions.create(s.yearId, 'före', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { dayOfWeek: 1 } });
        const extra = await extraLesson(s, { dayOfWeek: 4, start: '14:00', end: '15:00' });
        await publish(s, svc);
        const { rows } = await calendarOf(s);
        const from = rows.filter((row) => row.masterLessonId === s.monday);
        const to = rows.filter((row) => row.masterLessonId === parallel.id);
        const gone = rows.filter((row) => row.masterLessonId === extra.id);
        // A pupil moved for one Monday (lapses when Monday's lesson goes to Tuesday), and a vikarie on a row of the Thursday lesson (goes with it).
        const target = to.find((row) => row.date.getTime() === from[3]!.date.getTime())!;
        await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: pupil.id, fromLessonId: from[3]!.id, toLessonId: target.id } });
        await substitute(gone[0]!.id, s);
        await svc.reach.acknowledge(s.admin);

        const refusal = await refusalOf(svc.versions.restore(earlier.id, s.admin));
        assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK');
        assert.deepEqual(refusal.params, { removed: gone.length, moved: from.length, handChanged: 2, lapsed: 1 }, 'two rows were worked on: one goes, one stays and lets a pupil\'s move go');
        const restored = await svc.versions.restore(earlier.id, s.admin, { confirmHandChanged: 2 });
        assert.deepEqual([restored.calendar?.handChanged, restored.calendar?.lapsed, restored.calendar?.removed], [2, 1, gone.length]);
        assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: s.schoolId } }), 0, 'the move is gone with the overlap');
      });
    });

    // g518 L-9: every field a version carries decides whether a lesson is the same one. A lesson the year has that differs from the version in exactly one field
    // is restored to the version's value, whichever way (written again, or made anew): the year after the restore says what the version says, field for field.
    // Before, a field the pairing left out was kept with its old value, unseen.
    {
      const fields: Array<[string, (s: School, id: string) => Promise<void>]> = [
        ['teacherId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { teacherId: s.secondTeacherId } }))],
        ['coTeacherId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { coTeacherId: s.secondTeacherId } }))],
        ['roomId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { roomId: null } }))],
        ['dayOfWeek', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { dayOfWeek: 2 } }))],
        ['startTime', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { startTime: time('08:10') } }))],
        ['endTime', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { endTime: time('09:10') } }))],
        ['isLocked', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isLocked: true } }))],
        ['isGenerated', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isGenerated: true } }))],
        ['fromPlacement', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isLocked: true, fromPlacement: true } }))],
        ['isParked', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isParked: true } }))],
        ['exemptFrom', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isLocked: true, exemptFrom: ['LUNCH'] } }))],
        ['recurrence', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { recurrence: 'ODD_WEEKS' } }))],
        ['startDate', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { startDate: new Date('2096-10-01') } }))],
        ['endDate', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { endDate: new Date('2097-03-01') } }))],
        [
          'extraGroupIds',
          async (s, id) => {
            const other = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-w 7B`, kind: 'CLASS', gradeLevel: 7 } });
            await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: id, studentGroupId: other.id } });
          },
        ],
        [
          'studentIds',
          async (s, id) => {
            const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'W', email: `elev-${MARKER}-w-${randomUUID().slice(0, 6)}@probe.example.com`, studentGroupId: s.groupId } });
            await owner.masterLessonStudent.create({ data: { schoolId: s.schoolId, masterLessonId: id, studentId: pupil.id } });
          },
        ],
        ['subjectId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { subjectId: (await owner.subject.create({ data: { schoolId: s.schoolId, name: `${MARKER}-w-${randomUUID().slice(0, 6)}` } })).id } }))],
        ['studentGroupId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { studentGroupId: (await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-w2-${randomUUID().slice(0, 6)}`, kind: 'CLASS', gradeLevel: 7 } })).id } }))],
      ];
      await check(`(rw) a lesson that differs from the version in one field, for each of the ${fields.length} fields a version carries, is restored to the version's value: the year says what the version says`, async () => {
        await inSchool('w', async (s, svc) => {
          await publish(s, svc);
          await svc.reach.acknowledge(s.admin);
          const wanted = await svc.versions.create(s.yearId, 'som det ska vara', s.admin);
          const canonical = async (id: string) =>
            ((await svc.versions.get(id, s.admin)).lessons as unknown as Array<Record<string, unknown>>)
              .map((lesson) => JSON.stringify(Object.fromEntries(Object.entries(lesson).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))))
              .sort();
          const target = await canonical(wanted.id);
          assert.equal(target.length, 3);
          for (const [field, change] of fields) {
            // The Monday lesson of the year as it stands: a restore that makes a lesson anew gives it another id.
            const monday = await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.yearId, dayOfWeek: 1, isParked: false }, select: { id: true } });
            await change(s, monday.id);
            const changed = await svc.versions.create(s.yearId, `efter ${field}`, s.admin);
            assert.notDeepEqual(await canonical(changed.id), target, `${field}: the change is one the snapshot sees`);
            // Hand work that a change of place takes with it is asked about: the answer is the number the school was shown.
            let restored;
            try {
              restored = await svc.versions.restore(wanted.id, s.admin);
            } catch (error) {
              const refusal = (error as { getResponse?: () => { code?: string; params?: { handChanged?: number } } }).getResponse?.();
              assert.equal(refusal?.code, 'RESTORE_LOSES_HAND_WORK', `${field}: ${String(error)}`);
              restored = await svc.versions.restore(wanted.id, s.admin, { confirmHandChanged: refusal!.params!.handChanged! });
            }
            const after = await svc.versions.create(s.yearId, `efter återställningen av ${field}`, s.admin);
            assert.deepEqual(await canonical(after.id), target, `${field}: the year says what the version says, in every field (the restore said ${JSON.stringify(restored.calendar)})`);
          }
        });
      });
    }

    // (rw) restores a lesson the version has changed the other way round from the year (one field at a time, the year differing). This is the direction the
    // other way: the version HAS the lock, the placement and the exemption and the year has not, and one exemption for another of the same size (g531).
    await check('(rx) the version has the exemption, the lock and the placement and the year has not, and the other way: the year says what the version says, with the same ids', async () => {
      await inSchool('x', async (s, svc) => {
        await publish(s, svc);
        await svc.reach.acknowledge(s.admin);
        const canonical = async (id: string) =>
          ((await svc.versions.get(id, s.admin)).lessons as unknown as Array<Record<string, unknown>>)
            .map((lesson) => JSON.stringify(Object.fromEntries(Object.entries(lesson).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))))
            .sort();
        const same = async (wanted: { id: string }, why: string) => {
          assert.deepEqual(await canonical((await svc.versions.create(s.yearId, `efter ${why}`, s.admin)).id), await canonical(wanted.id), why);
        };
        await owner.masterLesson.update({ where: { id: s.monday }, data: { isLocked: true, exemptFrom: ['LUNCH'], fromPlacement: true, isGenerated: true } });
        const withExemption = await svc.versions.create(s.yearId, 'med undantag', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { isLocked: false, exemptFrom: [], fromPlacement: false, isGenerated: false } });
        const without = await svc.versions.create(s.yearId, 'utan', s.admin);
        const ids = await mastersOf(s);
        await svc.versions.restore(withExemption.id, s.admin);
        await same(withExemption, 'the version has what the year has not');
        await owner.masterLesson.update({ where: { id: s.monday }, data: { exemptFrom: ['FRAME'] } });
        await svc.versions.restore(withExemption.id, s.admin);
        await same(withExemption, 'FRAME in the year, LUNCH in the version');
        await svc.versions.restore(without.id, s.admin);
        await same(without, 'the year has what the version has not');
        assert.deepEqual(await mastersOf(s), ids, 'the same lessons throughout');
      });
    });

    // C of g534: a lesson the version moves is written over in place, an UPDATE, where it was made anew by an INSERT. The trigger that ends an exemption when a lesson
    // changes day (MasterLessons_exemption_ends) fires for an update and never did for an insert, so a restore that does not say it decides the exemptions itself would
    // end the exemption the version gives the lesson.
    await check('(rx2) a lesson the version moves and gives an exemption keeps the exemption: it is written over in place, and the trigger that ends an exemption when a lesson moves does not decide for the restore', async () => {
      await inSchool('x2', async (s, svc) => {
        // The statements say the writer decides (a statement that restates the exemption a lesson has is no change to the trigger, and would end it for the new day).
        const write = (data: Record<string, unknown>) =>
          owner.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT set_config('app.keep_exemptions', 'on', true)`;
            await tx.masterLesson.update({ where: { id: s.friday }, data });
          });
        await write({ isLocked: true, exemptFrom: ['FRAME'] });
        await publish(s, svc);
        await svc.reach.acknowledge(s.admin);
        await write({ dayOfWeek: 4 });
        const earlier = await svc.versions.create(s.yearId, 'torsdag med undantag', s.admin);
        await write({ dayOfWeek: 5 });
        const fridays = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.friday);
        assert.ok(fridays.length > 20);

        const restored = await svc.versions.restore(earlier.id, s.admin);
        const friday = await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } });
        assert.deepEqual([friday.dayOfWeek, friday.exemptFrom, friday.isLocked], [4, ['FRAME'], true], 'the lesson is a Thursday lesson under its own id and stands against the ramtid on purpose, as the version says');
        assert.equal(restored.calendar?.moved, fridays.length);
        const after = await calendarOf(s);
        assert.ok(after.rows.filter((row) => fridays.some((entry) => entry.id === row.id)).every((row) => row.masterLessonId === s.friday && row.date.getUTCDay() === 4), 'and its rows moved with it');
      });
    });

    // g543 L-2 in Direkt too: the rows of a lesson the version leaves out are taken and the lesson deleted BEFORE a lesson is written over or made, so that a lesson the
    // version puts in the place of the one that goes never stands beside it. No rule on MasterLessons says so yet (the phase that is to come makes it DEFERRABLE
    // INITIALLY DEFERRED); this check lays one for its own school and drops it, as (ui) of the Utkast probe does, and a restore that writes first meets it (23P01).
    await check('(rz3) a lesson the version puts in the place of one it leaves out: its rows are taken and it is deleted first, so a rule against two lessons of a class at once never meets them together', async () => {
      await inSchool('z3', async (s, svc) => {
        // The version: the Monday lesson at 09:00-10:00 and no other lesson on that morning. The school: the Monday lesson at 08:00-09:00 and another lesson of the class
        // (another subject) at 09:00-10:00, the one the version leaves out, with its published rows.
        await owner.masterLesson.update({ where: { id: s.monday }, data: { startTime: time('09:00'), endTime: time('10:00') } });
        const version = await svc.versions.create(s.yearId, 'måndagen en timme senare', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { startTime: time('08:00'), endTime: time('09:00') } });
        const leaving = await extraLesson(s, { dayOfWeek: 1, start: '09:00', end: '10:00' });
        await publish(s, svc);
        await svc.reach.acknowledge(s.admin);
        const mondays = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.monday);
        const leavingRows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === leaving.id);
        assert.ok(mondays.length > 5 && leavingRows.length > 5);
        const rule = `g547_${s.schoolId.replace(/-/g, '')}`;
        await owner.$executeRawUnsafe(
          `ALTER TABLE "MasterLessons" ADD CONSTRAINT "${rule}" EXCLUDE USING gist ("studentGroupId" WITH =, "dayOfWeek" WITH =, tsrange(('2000-01-03'::date + "startTime"), ('2000-01-03'::date + "endTime")) WITH &&) WHERE ("schoolId" = '${s.schoolId}' AND NOT "isParked")`,
        );
        let restored: Awaited<ReturnType<typeof svc.versions.restore>>;
        try {
          restored = await svc.versions.restore(version.id, s.admin);
        } finally {
          await owner.$executeRawUnsafe(`ALTER TABLE "MasterLessons" DROP CONSTRAINT "${rule}"`);
        }
        assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.monday } })).startTime.toISOString().slice(11, 16), '09:00', 'the Monday lesson is the one the version has, under its id');
        assert.ok(!(await mastersOf(s)).includes(leaving.id), 'and the lesson the version leaves out is gone');
        const after = await calendarOf(s);
        assert.equal(after.orphans.length, 0, 'with its rows: none is left without a lesson');
        assert.ok(after.rows.filter((row) => mondays.some((entry) => entry.id === row.id)).every((row) => row.masterLessonId === s.monday), 'and the Monday lesson keeps its rows');
        assert.deepEqual([restored.calendar?.moved, restored.calendar?.removed], [mondays.length, leavingRows.length]);
      });
    });

    // THE TRAY (S2): a lesson the version has on the tray. The rows it had when the version was saved are the ones a restore may put back; a row laid since is at a time the
    // lesson has never had, and is taken as the rows of a lesson the version does not have are.
    const rowsUnder = async (s: School, lessonId: string) => (await calendarOf(s)).rows.filter((row) => row.masterLessonId === lessonId);
    const park = (s: School, svc: ReturnType<typeof servicesOf>, lessonId: string) => svc.masters.update(lessonId, { isParked: true }, s.admin);
    const lay = (s: School, svc: ReturnType<typeof servicesOf>, lessonId: string, dayOfWeek: number, startTime: string, endTime: string) =>
      svc.masters.update(lessonId, { isParked: false, dayOfWeek, startTime, endTime }, s.admin);
    const whereAre = async (ids: string[]) => [...new Set((await clockOf(ids, 'Europe/Stockholm')).map((row) => `${row.dow} ${row.starts}`))].sort();

    await check('(t1) on the tray with no row when the version was saved, laid and published since: the restore takes the rows, it does not move them to the tray\'s time', async () => {
      await inSchool('p', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await park(s, svc, s.wednesday);
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        assert.equal((await rowsUnder(s, s.wednesday)).length, 0, 'nothing was published of the lesson on the tray');
        const others = (await calendarOf(s)).rows.length;
        await lay(s, svc, s.wednesday, 2, '13:00', '14:00');
        await publish(s, svc);
        const laid = await rowsUnder(s, s.wednesday);
        assert.ok(laid.length > 0);
        await substitute(laid[0]!.id, s);

        const refusal = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.deepEqual([refusal.code, refusal.params?.['removed'], refusal.params?.['moved'], refusal.params?.['handChanged']], ['RESTORE_LOSES_HAND_WORK', laid.length, 0, 1], 'the vikarie on a row that goes is asked about');
        const restored = await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 1 });
        assert.deepEqual([restored.calendar?.moved, restored.calendar?.removed], [0, laid.length]);
        assert.equal((await rowsUnder(s, s.wednesday)).length, 0, 'the lesson is on the tray with no row, as when the version was saved');
        assert.equal((await calendarOf(s)).rows.length, others, 'and no other row was touched');
        await publish(s, svc);
        assert.equal((await calendarOf(s)).rows.length, others, 'the publication lays nothing out for a lesson on the tray');

        // The version of before the restore: the lesson is laid again, and its rows are the next publication's.
        await svc.versions.restore(restored.safetyVersionId, s.admin);
        assert.equal((await rowsUnder(s, s.wednesday)).length, 0);
        await publish(s, svc);
        assert.deepEqual(await whereAre((await rowsUnder(s, s.wednesday)).map((row) => row.id)), ['2 13:00:00']);
      });
    });

    await check('(t2) on the tray with its published rows when the version was saved: those rows go back, and the ones published since go', async () => {
      await inSchool('p2', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START, toDate: '2096-12-20' }, s.admin);
        await park(s, svc, s.wednesday);
        const had = (await rowsUnder(s, s.wednesday)).map((row) => row.id).sort();
        assert.ok(had.length > 0, 'parking by hand keeps the published rows');
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan med sina rader', s.admin);
        await lay(s, svc, s.wednesday, 4, '14:00', '15:00');
        await publish(s, svc);
        assert.ok((await rowsUnder(s, s.wednesday)).length > had.length, 'the publication since has laid more rows');

        await svc.versions.restore(version.id, s.admin);
        const after = (await rowsUnder(s, s.wednesday)).map((row) => row.id).sort();
        assert.deepEqual(after, had, 'the rows it had when the version was saved, and no other');
        assert.deepEqual(await whereAre(after), ['3 10:00:00'], 'where they stood then');
      });
    });

    await check('(t3) laid, published and put on the tray again before the restore: rows of a time the version\'s tray never had are taken too', async () => {
      await inSchool('p3', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await park(s, svc, s.wednesday);
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await lay(s, svc, s.wednesday, 2, '13:00', '14:00');
        await publish(s, svc);
        await park(s, svc, s.wednesday);
        assert.ok((await rowsUnder(s, s.wednesday)).length > 0);

        await svc.versions.restore(version.id, s.admin);
        assert.equal((await rowsUnder(s, s.wednesday)).length, 0);
      });
    });

    await check('(t4) a lesson the version has placed but had not published: its rows follow it to the version\'s place, as when it is moved by hand', async () => {
      await inSchool('p4', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await publish(s, svc);
        const extra = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        const version = await svc.versions.create(s.yearId, 'lektionen lagd och inte publicerad', s.admin);
        await svc.masters.update(extra.id, { dayOfWeek: 4, startTime: '10:00', endTime: '11:00' }, s.admin);
        await publish(s, svc);
        const published = (await rowsUnder(s, extra.id)).map((row) => row.id).sort();

        const restored = await svc.versions.restore(version.id, s.admin);
        assert.deepEqual([restored.calendar?.moved, restored.calendar?.removed], [published.length, 0]);
        assert.deepEqual(await whereAre(published), ['2 08:00:00']);
      });
    });

    await check('(t5) on the tray with its rows when saved, the rows of half the weeks taken and laid again since: every week it had is put back, however new the row', async () => {
      await inSchool('p5', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await publish(s, svc);
        await park(s, svc, s.wednesday);
        const dates = async () => (await rowsUnder(s, s.wednesday)).map((row) => row.date.toISOString().slice(0, 10)).sort();
        const had = await dates();
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await lay(s, svc, s.wednesday, 4, '14:00', '15:00');
        await svc.masters.update(s.wednesday, { recurrence: 'ODD_WEEKS' }, s.admin);
        assert.ok((await dates()).length < had.length, 'the rows of the even weeks are taken');
        await svc.masters.update(s.wednesday, { recurrence: 'ALL_WEEKS' }, s.admin);
        await publish(s, svc);
        assert.equal((await dates()).length, had.length, 'and laid again by the publication, newer than the version');

        const restored = await svc.versions.restore(version.id, s.admin);
        assert.equal(restored.calendar?.removed, 0);
        assert.deepEqual(await dates(), had, 'the same days as when the version was saved');
        assert.deepEqual(await whereAre((await rowsUnder(s, s.wednesday)).map((row) => row.id)), ['3 10:00:00']);
      });
    });

    await check('(t6) a version saved before the weeks were recorded: the rows made since the save go and the older ones go back', async () => {
      await inSchool('p6', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START, toDate: '2096-12-20' }, s.admin);
        await park(s, svc, s.wednesday);
        const had = (await rowsUnder(s, s.wednesday)).map((row) => row.id).sort();
        const version = await svc.versions.create(s.yearId, 'sparad förr', s.admin);
        // As it was saved before: nothing about the calendar on any lesson.
        await owner.$executeRaw`
          UPDATE "ScheduleVersions" SET "lessons" = (SELECT jsonb_agg(lesson - 'calendarWeeks' ORDER BY position) FROM jsonb_array_elements("lessons") WITH ORDINALITY AS held(lesson, position))
           WHERE "id" = ${version.id}::uuid`;
        await lay(s, svc, s.wednesday, 4, '14:00', '15:00');
        await publish(s, svc);

        await svc.versions.restore(version.id, s.admin);
        assert.deepEqual((await rowsUnder(s, s.wednesday)).map((row) => row.id).sort(), had);
        assert.deepEqual(await whereAre(had), ['3 10:00:00']);
      });
    });

    await check('(t7) the other way round: placed and published in the version, on the tray now: the restore leaves every row as it stood, the vikarie with it, and nothing is moved or taken', async () => {
      await inSchool('p7', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await publish(s, svc);
        const before = await rowsUnder(s, s.wednesday);
        await substitute(before[0]!.id, s);
        const version = await svc.versions.create(s.yearId, 'onsdagen lagd', s.admin);
        await park(s, svc, s.wednesday);
        await publish(s, svc);

        const restored = await svc.versions.restore(version.id, s.admin);
        console.log('     (t7)', JSON.stringify(restored.calendar));
        const after = await rowsUnder(s, s.wednesday);
        assert.deepEqual(after.map((row) => row.id).sort(), before.map((row) => row.id).sort());
        assert.deepEqual(await whereAre(after.map((row) => row.id)), ['3 10:00:00']);
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0]);
      });
    });

    await check('(t8) two lessons on the tray that are alike, one with rows and one with none: a restore of a version that nothing has changed since takes no row, whichever id is the lower', async () => {
      for (const [suffix, head] of [['p8a', '00000000'], ['p8b', 'ffffffff']] as const) {
        await inSchool(suffix, async (s, svc) => {
          await svc.reach.acknowledge(s.admin);
          await publish(s, svc);
          await park(s, svc, s.wednesday);
          await owner.masterLesson.create({
            data: { id: `${head}-${randomUUID().slice(9)}`, schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, teacherId: s.teacherId, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00'), isParked: true },
          });
          const had = (await rowsUnder(s, s.wednesday)).map((row) => row.id).sort();
          assert.ok(had.length > 0);
          const version = await svc.versions.create(s.yearId, 'två lika på brickan', s.admin);
          const restored = await svc.versions.restore(version.id, s.admin);
          assert.equal(restored.calendar?.removed, 0);
          assert.deepEqual((await rowsUnder(s, s.wednesday)).map((row) => row.id).sort(), had);
        });
      }
    });

    await check('(t9) a Monday lesson on the tray: the rows of the first and of the last recorded week are kept, and the ones published before and after those weeks go', async () => {
      await inSchool('p9', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: '2096-10-01', toDate: '2096-10-28' }, s.admin);
        await park(s, svc, s.monday);
        const had = (await rowsUnder(s, s.monday)).map((row) => row.id).sort();
        const version = await svc.versions.create(s.yearId, 'måndagen på brickan', s.admin);
        await lay(s, svc, s.monday, 1, '13:00', '14:00');
        await publish(s, svc);
        assert.ok((await rowsUnder(s, s.monday)).length > had.length + 8, 'published before and after the recorded weeks');
        await svc.versions.restore(version.id, s.admin);
        assert.deepEqual((await rowsUnder(s, s.monday)).map((row) => row.id).sort(), had);
      });
    });

    await check('(t10) a row laid since that has a register, has been held or is cancelled stays, in a version that records the weeks and in one saved before', async () => {
      for (const [suffix, older] of [['pXa', false], ['pXb', true]] as const) {
        await inSchool(suffix, async (s, svc) => {
          await svc.reach.acknowledge(s.admin);
          await park(s, svc, s.wednesday);
          await publish(s, svc);
          const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
          if (older) {
            await owner.$executeRaw`
              UPDATE "ScheduleVersions" SET "lessons" = (SELECT jsonb_agg(lesson - 'calendarWeeks' ORDER BY position) FROM jsonb_array_elements("lessons") WITH ORDINALITY AS held(lesson, position))
               WHERE "id" = ${version.id}::uuid`;
          }
          await lay(s, svc, s.wednesday, 2, '13:00', '14:00');
          await publish(s, svc);
          const [held, past, cancelled] = (await rowsUnder(s, s.wednesday)).map((row) => row.id);
          const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Aterstall', email: `elev-${MARKER}-${suffix}@probe.example.com`, studentGroupId: s.groupId } });
          await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: held!, studentId: pupil.id } });
          // One was held long ago and one is cancelled: neither is in the recorded weeks, and neither is ever taken.
          await owner.$executeRaw`UPDATE "CalendarLessons" SET "date" = '2000-01-04', "startsAt" = '2000-01-04T12:00:00Z', "endsAt" = '2000-01-04T13:00:00Z' WHERE "id" = ${past!}::uuid`;
          await owner.calendarLesson.update({ where: { id: cancelled! }, data: { status: 'CANCELLED' } });
          await svc.versions.restore(version.id, s.admin);
          assert.deepEqual((await rowsUnder(s, s.wednesday)).map((row) => row.id), [past, held, cancelled]);
        });
      }
    });

    await check('(t11) the pupil whose lessons the restore takes off the calendar is told once', async () => {
      await inSchool('pY', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Aterstall', email: `elev-${MARKER}-pY@probe.example.com`, studentGroupId: s.groupId } });
        await park(s, svc, s.wednesday);
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await lay(s, svc, s.wednesday, 2, '13:00', '14:00');
        await publish(s, svc);
        const families = { schoolId: s.schoolId, type: 'SCHEDULE_CHANGED' as const, userId: { notIn: [s.teacherId, s.secondTeacherId] } };
        const before = await owner.notification.count({ where: families });
        const restored = await svc.versions.restore(version.id, s.admin);
        assert.equal(restored.calendar?.told, 1);
        assert.equal((await owner.notification.count({ where: families })) - before, 1);
      });
    });

    await check('(t12) the weeks the calendar had, with a gap between them: the rows of the gap, published since, go', async () => {
      await inSchool('pZ', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        const until = (toDate: string) => svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START, toDate }, s.admin);
        await until('2096-09-30');
        await park(s, svc, s.wednesday);
        await lay(s, svc, s.wednesday, 3, '10:00', '11:00');
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: '2096-11-01', toDate: '2096-11-30' }, s.admin);
        await park(s, svc, s.wednesday);
        const had = (await rowsUnder(s, s.wednesday)).map((row) => row.id).sort();
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan, med en lucka', s.admin);
        await lay(s, svc, s.wednesday, 3, '10:00', '11:00');
        await publish(s, svc);
        assert.ok((await rowsUnder(s, s.wednesday)).length > had.length + 4, 'the gap and the weeks after are published since');
        await svc.versions.restore(version.id, s.admin);
        assert.deepEqual((await rowsUnder(s, s.wednesday)).map((row) => row.id).sort(), had);
      });
    });

    await check('(t13) a lesson of every other week: the weeks it had are put back, and the weeks between, laid for every week since, go', async () => {
      await inSchool('pE', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await svc.masters.update(s.wednesday, { recurrence: 'ODD_WEEKS' }, s.admin);
        await publish(s, svc);
        await park(s, svc, s.wednesday);
        const had = (await rowsUnder(s, s.wednesday)).map((row) => row.id).sort();
        assert.ok(had.length > 18 && had.length < 26, `every other week: ${had.length}`);
        const version = await svc.versions.create(s.yearId, 'udda veckor på brickan', s.admin);
        await svc.masters.update(s.wednesday, { isParked: false, recurrence: 'ALL_WEEKS', dayOfWeek: 2, startTime: '10:00', endTime: '11:00' }, s.admin);
        await publish(s, svc);
        assert.ok((await rowsUnder(s, s.wednesday)).length > had.length + 18, 'the weeks between are published since');
        await svc.versions.restore(version.id, s.admin);
        assert.deepEqual((await rowsUnder(s, s.wednesday)).map((row) => row.id).sort(), had);
      });
    });

    await check('(t14) an occasion a klasslärare has moved, on a row the restore takes, is hand work: the school is asked', async () => {
      await inSchool('pM', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await park(s, svc, s.wednesday);
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await lay(s, svc, s.wednesday, 3, '10:00', '11:00');
        await publish(s, svc);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: (await rowsUnder(s, s.wednesday))[3]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } });
        const later = { startsAt: new Date(row.startsAt.getTime() + 3 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 3 * 3600_000) };
        await owner.calendarLesson.update({ where: { id: row.id }, data: { ...later, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), later) } });
        await owner.classTeacherChange.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
            date: row.date, targetDate: row.date, targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x', baseSnapshot: {}, publishedAt: new Date(),
          },
        });
        const refusal = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK');
        assert.equal(refusal.params?.['handChanged'], 1);
        const restored = await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 1 });
        assert.equal(restored.calendar?.handChanged, 1);
        assert.deepEqual(await rowsUnder(s, s.wednesday), []);
      });
    });

    // The columns on the row say that it was moved, whoever moved it: no record of the move is needed beside it.
    await check('(t14b) a row moved for its date, with no record of a change beside it, is hand work on a row the restore takes', async () => {
      await inSchool('pV', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await park(s, svc, s.wednesday);
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await lay(s, svc, s.wednesday, 3, '10:00', '11:00');
        await publish(s, svc);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: (await rowsUnder(s, s.wednesday))[3]!.id } });
        const later = { startsAt: new Date(row.startsAt.getTime() + 3 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 3 * 3600_000) };
        await owner.calendarLesson.update({ where: { id: row.id }, data: { ...later, ...movedFromAfter(row, later) } });

        const refusal = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK');
        assert.equal(refusal.params?.['handChanged'], 1);
      });
    });

    await check('(t14c) a restore that writes its hour on a row moved for its date gives the row that hour and takes the mark off', async () => {
      await inSchool('pX', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'onsdagen klockan tio', s.admin);
        await svc.masters.update(s.wednesday, { startTime: '11:00', endTime: '12:00' }, s.admin);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: (await rowsUnder(s, s.wednesday))[3]!.id } });
        const later = { startsAt: new Date(row.startsAt.getTime() + 3 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 3 * 3600_000) };
        await owner.calendarLesson.update({ where: { id: row.id }, data: { ...later, ...movedFromAfter(row, later) } });

        await svc.versions.restore(version.id, s.admin);
        const after = await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } });
        assert.equal((await clockOf([row.id], 'Europe/Stockholm'))[0]!.starts, '10:00:00', 'the version’s hour is on the row');
        assert.deepEqual([after.movedFromDate, after.movedFromStartsAt, after.movedFromEndsAt, after.movedFromRoomId], [null, null, null, null]);
      });
    });

    await check('(t15) a publication that runs beside a restore cannot lay rows the restore does not see: the restore is refused while it runs', async () => {
      await inSchool('pC', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await park(s, svc, s.wednesday);
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await lay(s, svc, s.wednesday, 3, '10:00', '11:00');
        // The publication's reading of the grundschema is made, and the restore is asked before its rows are written.
        let beside: unknown;
        const realWithRls = api.withRls.bind(api);
        let armed = true;
        (api as { withRls: typeof api.withRls }).withRls = ((user: AuthenticatedUser, run: (tx: unknown) => Promise<unknown>, options?: unknown) =>
          realWithRls(user, (async (tx: PrismaClient) => {
            if (!armed) return run(tx);
            const masters = tx.masterLesson.findMany.bind(tx.masterLesson);
            const proxied = new Proxy(tx, {
              get: (target, key, receiver) =>
                key === 'masterLesson'
                  ? new Proxy(target.masterLesson, {
                      get: (inner, name, innerReceiver) =>
                        name === 'findMany'
                          ? async (args: { where?: { isParked?: boolean } }) => {
                              const found = await masters(args as never);
                              if (armed && args?.where?.isParked === false) {
                                armed = false;
                                beside = await svc.versions.restore(version.id, s.admin).then(() => 'committed', (error: unknown) => (error as HttpException).getResponse());
                              }
                              return found;
                            }
                          : Reflect.get(inner, name, innerReceiver),
                    })
                  : Reflect.get(target, key, receiver),
            });
            return run(proxied);
          }) as never, options as never)) as typeof api.withRls;
        try {
          await publish(s, svc);
        } finally {
          (api as { withRls: typeof api.withRls }).withRls = realWithRls;
        }
        assert.equal((beside as { code?: string }).code, 'PUBLISH_IN_PROGRESS');
        // After the publication the restore goes through, and takes the rows the publication laid.
        await svc.versions.restore(version.id, s.admin);
        assert.deepEqual(await rowsUnder(s, s.wednesday), []);
      });
    });

    await check('(t16) the board\'s Ångra of a lift from the tray keeps the rows the lesson had when it was lifted: none laid since, the families told, and hand work asked about', async () => {
      await inSchool('pU', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await park(s, svc, s.wednesday);
        await publish(s, svc);
        const lifted = (await lay(s, svc, s.wednesday, 4, '13:00', '14:00')) as { trayWeeks?: Array<{ from: string; to: string }> };
        assert.deepEqual(lifted.trayWeeks, []);
        await publish(s, svc);
        const laid = await rowsUnder(s, s.wednesday);
        assert.ok(laid.length > 30);
        await substitute(laid[5]!.id, s);
        const undo = { isParked: true, dayOfWeek: 3, startTime: '10:00', endTime: '11:00', trayWeeks: lifted.trayWeeks! };
        const refusal = await refusalOf(svc.masters.update(s.wednesday, undo, s.admin));
        assert.equal(refusal.code, 'TRAY_UNDO_LOSES_HAND_WORK');
        assert.deepEqual(refusal.params, { removed: laid.length, handChanged: 1 });
        assert.equal((await rowsUnder(s, s.wednesday)).length, laid.length, 'a refusal takes nothing');
        const notices: Array<{ dayOfWeek?: number; startTime?: string }> = [];
        const inner = svc.masters as unknown as { notifications: { notifyUsers: (tx: unknown, input: { meta: { dayOfWeek?: number; startTime?: string } }) => Promise<number> } };
        const real = inner.notifications.notifyUsers;
        inner.notifications.notifyUsers = async (tx, input) => (notices.push(input.meta), real(tx, input));
        const done = (await svc.masters.update(s.wednesday, { ...undo, confirmHandChanged: 1 }, s.admin)) as { removedCalendarLessons: number; removedWithDayWork: number };
        inner.notifications.notifyUsers = real;
        assert.deepEqual([done.removedCalendarLessons, done.removedWithDayWork], [laid.length, 1]);
        assert.deepEqual(notices.map((meta) => [meta.dayOfWeek, meta.startTime?.slice(0, 5)]), [[4, '13:00'], [4, '13:00']], 'the families, and the lesson\'s teacher, are told by the place the lesson had, not the tray\'s');
        assert.deepEqual(await rowsUnder(s, s.wednesday), []);
      });
    });

    await check('(t17) the board\'s Ångra of a lift keeps the rows the lesson had, at the time it had them, and a parking by hand takes none', async () => {
      await inSchool('pK', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await publish(s, svc);
        await park(s, svc, s.wednesday);
        const had = (await rowsUnder(s, s.wednesday)).map((row) => row.id).sort();
        const lifted = (await lay(s, svc, s.wednesday, 4, '13:00', '14:00')) as { trayWeeks?: Array<{ from: string; to: string }> };
        assert.equal(lifted.trayWeeks?.length, 1);
        await svc.masters.update(s.wednesday, { isParked: true, dayOfWeek: 3, startTime: '10:00', endTime: '11:00', trayWeeks: lifted.trayWeeks! }, s.admin);
        assert.deepEqual((await rowsUnder(s, s.wednesday)).map((row) => row.id).sort(), had);
        assert.deepEqual(await whereAre(had), ['3 10:00:00']);
        await lay(s, svc, s.wednesday, 4, '13:00', '14:00');
        await publish(s, svc);
        const all = (await rowsUnder(s, s.wednesday)).length;
        await park(s, svc, s.wednesday);
        assert.equal((await rowsUnder(s, s.wednesday)).length, all, 'parking by hand takes no row');
      });
    });

    /* The lessons alike on the tray (g799 A4, C, D and the case of one deleted): each keeps the weeks of its own, whichever id is the lower. */
    const alike = (s: School, id: string, parked = true) =>
      owner.masterLesson.create({
        data: { id, schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, teacherId: s.teacherId, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00'), isParked: parked },
      });
    const idsUnder = async (s: School, lessonId: string) => (await rowsUnder(s, lessonId)).map((row) => row.id).sort();
    const bothOrders = [['a', '00000000'], ['b', 'ffffffff']] as const;

    await check('(t18) two alike on the tray, one with rows, both laid after the save: the restore gives the rows back to the one that had them', async () => {
      for (const [tag, head] of bothOrders) {
        await inSchool(`pA4${tag}`, async (s, svc) => {
          await svc.reach.acknowledge(s.admin);
          await publish(s, svc);
          await park(s, svc, s.wednesday);
          const other = `${head}-${randomUUID().slice(9)}`;
          await alike(s, other);
          const had = await idsUnder(s, s.wednesday);
          const version = await svc.versions.create(s.yearId, 'före läggningen', s.admin);
          await lay(s, svc, s.wednesday, 2, '13:00', '14:00');
          await lay(s, svc, other, 4, '10:30', '11:30');
          await svc.versions.restore(version.id, s.admin);
          assert.deepEqual(await idsUnder(s, s.wednesday), had);
          assert.deepEqual(await idsUnder(s, other), []);
        });
      }
    });

    await check('(t19) three alike on the tray in the version and two in the year: the one with rows keeps them', async () => {
      await inSchool('pC3', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await publish(s, svc);
        await park(s, svc, s.wednesday);
        const first = `00000000-${randomUUID().slice(9)}`;
        const second = `11111111-${randomUUID().slice(9)}`;
        await alike(s, first);
        await alike(s, second);
        const had = await idsUnder(s, s.wednesday);
        const version = await svc.versions.create(s.yearId, 'tre på brickan', s.admin);
        await owner.masterLesson.delete({ where: { id: second } });
        await svc.versions.restore(version.id, s.admin);
        assert.deepEqual(await idsUnder(s, s.wednesday), had);
      });
    });

    await check('(t20) two alike on the tray with rows of their own weeks: a restore with nothing changed takes no row of either', async () => {
      for (const [tag, head] of bothOrders) {
        await inSchool(`pD${tag}`, async (s, svc) => {
          await svc.reach.acknowledge(s.admin);
          await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START, toDate: '2096-09-30' }, s.admin);
          await park(s, svc, s.wednesday);
          const other = `${head}-${randomUUID().slice(9)}`;
          await alike(s, other, false);
          await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: '2096-10-01', toDate: '2096-11-30' }, s.admin);
          await park(s, svc, other);
          const had = [await idsUnder(s, s.wednesday), await idsUnder(s, other)];
          assert.ok(had[0]!.length > 0 && had[1]!.length > 0);
          const version = await svc.versions.create(s.yearId, 'två med egna veckor', s.admin);
          const restored = await svc.versions.restore(version.id, s.admin);
          assert.equal(restored.calendar?.removed, 0);
          assert.deepEqual([await idsUnder(s, s.wednesday), await idsUnder(s, other)], had);
        });
      }
    });

    await check('(t21) one with rows and one with none, the first deleted and the other laid and published: the other does not get the weeks of the first, whichever id is the lower', async () => {
      for (const [tag, head] of bothOrders) {
        await inSchool(`pXY${tag}`, async (s, svc) => {
          await svc.reach.acknowledge(s.admin);
          await publish(s, svc);
          await park(s, svc, s.wednesday);
          const other = `${head}-${randomUUID().slice(9)}`;
          await alike(s, other);
          assert.ok((await idsUnder(s, s.wednesday)).length > 0);
          const version = await svc.versions.create(s.yearId, 'x med rader, y utan', s.admin);
          await svc.masters.remove(s.wednesday, s.admin);
          await lay(s, svc, other, 3, '10:00', '11:00');
          await publish(s, svc);
          assert.ok((await idsUnder(s, other)).length > 30);
          await svc.versions.restore(version.id, s.admin);
          assert.deepEqual(await idsUnder(s, other), []);
        });
      }
    });

    await check('(t22) many lessons laid from the tray and published since: the restore takes all their rows, hundreds of them, in one go', async () => {
      await inSchool('pW', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        const many = [s.wednesday];
        for (const [day, start, end] of [[1, '10:00', '11:00'], [2, '10:00', '11:00'], [3, '12:00', '13:00'], [4, '10:00', '11:00'], [5, '10:00', '11:00'], [2, '13:00', '14:00']] as const) {
          many.push((await extraLesson(s, { dayOfWeek: day, start, end })).id);
        }
        for (const id of many) await park(s, svc, id);
        const version = await svc.versions.create(s.yearId, 'allt på brickan', s.admin);
        for (const [index, id] of many.entries()) await lay(s, svc, id, (index % 5) + 1, index < 5 ? '14:00' : '15:00', index < 5 ? '15:00' : '16:00');
        await publish(s, svc);
        const laid = (await Promise.all(many.map((id) => rowsUnder(s, id)))).flat().length;
        assert.ok(laid > 250, `${laid} rows published`);
        const restored = await svc.versions.restore(version.id, s.admin);
        assert.equal(restored.calendar?.removed, laid);
        for (const id of many) assert.deepEqual(await rowsUnder(s, id), []);
      });
    });

    await check('(rf) a lesson that has already happened stays, as an orphan, when the restore takes its lesson; one that begins in an hour does not, and is counted', async () => {
      await inSchool('f', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'före', s.admin);
        const extra = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        await publish(s, svc);
        const rows = (await calendarOf(s)).rows.filter((entry) => entry.masterLessonId === extra.id);
        const row = rows[0]!;
        const soon = rows[1]!;
        // One lesson was held a long time ago, and somebody wrote a note on it; another begins in an hour, and has a vikarie.
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "date" = '2000-01-04', "startsAt" = '2000-01-04T07:00:00Z', "endsAt" = '2000-01-04T08:00:00Z', "note" = 'Hölls' WHERE "id" = ${row.id}::uuid`;
        await owner.$executeRaw`UPDATE "CalendarLessons" SET "date" = (now() + interval '1 hour')::date, "startsAt" = now() + interval '1 hour', "endsAt" = now() + interval '2 hours' WHERE "id" = ${soon.id}::uuid`;
        await substitute(soon.id, s);
        await svc.reach.acknowledge(s.admin);
        const refusal = await refusalOf(svc.versions.restore(version.id, s.admin));
        assert.equal(refusal.code, 'RESTORE_LOSES_HAND_WORK', 'the lesson that begins in an hour goes, and its vikarie with it');
        assert.deepEqual(refusal.params, { removed: rows.length - 1, moved: 0, handChanged: 1, lapsed: 0 }, 'the held lesson is not taken and its note is not counted as lost');
        const restored = await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 1 });
        assert.equal(restored.calendar?.removed, rows.length - 1, 'the rows that had not happened went');
        const after = await calendarOf(s);
        const kept = after.rows.find((entry) => entry.id === row.id);
        assert.ok(kept, 'the held lesson is still in the calendar');
        assert.equal(kept!.masterLessonId, null, 'with no lesson to belong to, as after a hand edit that removes one');
        assert.equal(kept!.note, 'Hölls');
        assert.equal(after.orphans.length, 1, 'and it is the only orphan');
        assert.ok(!after.rows.some((entry) => entry.id === soon.id), 'the one that was to begin in an hour is gone');
      });
    });

    await check('(rr) the Ångra of a Ta in: the lesson was on the tray with its published rows, a Ta in laid it elsewhere, and restoring the version from before puts its rows back', async () => {
      await inSchool('r', async (s, svc) => {
        await publish(s, svc);
        await svc.reach.acknowledge(s.admin);
        const published = (await calendarOf(s)).rows;
        const wednesdays = published.filter((row) => row.masterLessonId === s.wednesday);
        assert.ok(wednesdays.length > 10);
        // The school parks the Wednesday lesson (a lesson on the tray keeps the rows it was published with) and later saves the version a Ta in saves first.
        const parked = await svc.masters.update(s.wednesday, { isParked: true }, s.admin);
        assert.equal(parked.removedCalendarLessons, 0, 'parking by hand takes no row');
        assert.equal((await calendarOf(s)).rows.length, published.length, 'a parked lesson keeps its published rows');
        const beforeFill = await svc.versions.create(s.yearId, 'Före påfyllning', s.admin);
        // The Ta in lays it on Thursday 13:00; its rows move with it, as for a drag.
        await svc.masters.update(s.wednesday, { isParked: false, dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }, s.admin);
        assert.equal((await calendarOf(s)).rows.length, published.length);
        await substitute(wednesdays[1]!.id, s);

        // Ångra: the whole grundschema as the version had it. The lesson that was parked is the lesson that was laid: its rows go back to Wednesday, 10:00, and the
        // vikarie with them (before: the lesson was "replaced", its rows were taken off the calendar and the school was asked about the vikarie).
        const restored = await svc.versions.restore(beforeFill.id, s.admin);
        const after = await calendarOf(s);
        assert.equal(after.rows.length, published.length, 'not one published row was taken');
        assert.equal(after.orphans.length, 0);
        const byId = new Map(after.rows.map((row) => [row.id, row]));
        assert.ok(wednesdays.every((row) => byId.get(row.id)!.date.getUTCDay() === 3), 'back on Wednesday');
        assert.ok(byId.get(wednesdays[1]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'with the vikarie');
        const clocks = await clockOf(wednesdays.map((row) => row.id), 'Europe/Stockholm');
        assert.ok(clocks.every((clock) => clock.starts === '10:00:00'), 'at ten');
        assert.deepEqual([restored.calendar?.removed, restored.calendar?.handChanged], [0, 0]);
        assert.equal(restored.calendar?.moved, wednesdays.length);
      });
    });

    await check('(ru) the question before a restore says when published lessons go, and the answer how many lessons the restore laid that wait for a publication (g799b)', async () => {
      await inSchool('u', async (s, svc) => {
        const takes = async (versionId: string) => (await svc.asked.restoreCheck(versionId, s.admin)).takesCalendarLessons;
        await svc.reach.acknowledge(s.admin);
        const unpublished = await svc.versions.create(s.yearId, 'inget publicerat', s.admin);
        await svc.masters.remove(s.friday, s.admin);
        assert.equal((await svc.versions.restore(unpublished.id, s.admin)).calendar?.unlaid, undefined, 'a year never published: everything waits for the first publication, and nothing is said');

        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'som den är', s.admin);
        assert.equal(await takes(version.id), false, 'the version is what stands');
        const friday = await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.yearId, dayOfWeek: 5 }, select: { id: true } });
        await svc.masters.remove(friday.id, s.admin);
        assert.equal(await takes(version.id), false, 'bringing a lesson back takes nothing');
        const back = await svc.versions.restore(version.id, s.admin);
        assert.deepEqual([back.calendar?.removed, back.calendar?.unlaid], [0, 1]);
        await publish(s, svc);
        assert.equal((await svc.versions.restore(version.id, s.admin)).calendar?.unlaid, undefined, 'published: nothing waits');

        // The safety version of a restore that took rows: taking the restore back lays none.
        const before = await svc.versions.create(s.yearId, 'före tisdagen', s.admin);
        await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, teacherId: s.teacherId, dayOfWeek: 2, startTime: time('09:00'), endTime: time('10:00') },
        });
        await publish(s, svc);
        assert.equal(await takes(before.id), true, 'the Tuesday lesson is not in the version');
        const taken = await svc.versions.restore(before.id, s.admin);
        assert.ok((taken.calendar?.removed ?? 0) > 0);
        assert.equal(taken.calendar?.unlaid, undefined);
        assert.equal((await svc.versions.restore(taken.safetyVersionId, s.admin)).calendar?.unlaid, 1);
      });
      await inSchool('u2', async (s, svc) => {
        const takes = async (versionId: string) => (await svc.asked.restoreCheck(versionId, s.admin)).takesCalendarLessons;
        await svc.reach.acknowledge(s.admin);
        await svc.masters.update(s.wednesday, { isParked: true }, s.admin);
        await publish(s, svc);
        const onTray = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await svc.masters.update(s.wednesday, { isParked: false, dayOfWeek: 2, startTime: '13:00', endTime: '14:00' }, s.admin);
        assert.equal(await takes(onTray.id), false, 'laid since, and no row laid yet');
        await publish(s, svc);
        assert.equal(await takes(onTray.id), true, 'the rows published since the version had it on the tray');
        assert.ok((await svc.versions.restore(onTray.id, s.admin)).calendar!.removed > 0);
      });
      await inSchool('u3', async (s, svc) => {
        const takes = async (versionId: string) => (await svc.asked.restoreCheck(versionId, s.admin)).takesCalendarLessons;
        await svc.reach.acknowledge(s.admin);
        await svc.masters.update(s.wednesday, { endDate: '2096-12-20' }, s.admin);
        const autumn = await svc.versions.create(s.yearId, 'onsdagen till jul', s.admin);
        await svc.masters.update(s.wednesday, { endDate: null }, s.admin);
        await publish(s, svc);
        assert.equal(await takes(autumn.id), true, 'the version ends the lesson earlier');
        assert.ok((await svc.versions.restore(autumn.id, s.admin)).calendar!.removed > 0);
      });
    });

    await check('(rv) a parking that says propagate: false takes no row, whatever weeks it names', async () => {
      await inSchool('v', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await publish(s, svc);
        const ofWednesday = async () => (await calendarOf(s)).rows.filter((row) => row.masterLessonId === s.wednesday).map((row) => row.id);
        const before = await ofWednesday();
        assert.ok(before.length > 0);
        await svc.masters.update(s.wednesday, { isParked: true, trayWeeks: [], propagate: false }, s.admin);
        assert.deepEqual(await ofWednesday(), before);
      });
    });

    await check('(rg) in utkast the restore writes no calendar row; a school with nothing published is asked nothing and carries the restore with nothing in it', async () => {
      await inSchool('g1', async (s, svc) => {
        await publish(s, svc);
        const version = await svc.versions.create(s.yearId, 'före', s.admin);
        const before = (await calendarOf(s)).rows.map((row) => row.id).sort();
        await svc.drafts.switchMode('DRAFT', s.admin);
        const restored = await svc.versions.restore(version.id, s.admin);
        assert.equal(restored.calendar, undefined, 'the draft is replaced and the calendar is left to a publication');
        assert.deepEqual((await calendarOf(s)).rows.map((row) => row.id).sort(), before, 'every published row is where it was');
      });
      await inSchool('g2', async (s, svc) => {
        const version = await svc.versions.create(s.yearId, 'före', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { teacherId: s.secondTeacherId } });
        const restored = await svc.versions.restore(version.id, s.admin);
        assert.equal(restored.restoredLessons, 3);
        // In Direkt the restore is carried to the calendar whether or not there is a published row (g531 L-1): nothing in it to move or take, and the answer says so.
        assert.deepEqual(restored.calendar, { kept: 0, moved: 0, removed: 0, handChanged: 0, lapsed: 0, told: 0 }, 'there was no calendar to carry, and the answer says so');
        assert.equal((await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.yearId, dayOfWeek: 1 } })).teacherId, s.teacherId);
      });
    });
    // A publication in Direkt takes no lock on the year, so it can meet a restore at any point. The restore is held at the start of its delete of the lessons
    // that go (the first write of a lesson since g543 L-2, after the sweep of their rows) by a statement trigger that waits for an advisory lock this probe holds;
    // the trigger is made here and dropped in the finally, and while nobody holds the lock it waits for nothing.
    const STALL = 7770522;
    const holder = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
    await holder.connect();
    try {
      await check('(rh) a publication that meets the restore at its delete of the lessons that go is waited for: nothing stranded, nothing doubled', async () => {
        await inSchool('h', async (s, svc) => {
          // A lesson the version does not have: the restore deletes it (since g543 L-2 before it writes or moves anything; a restore that changes nothing, or only moves lessons, has no delete
          // to meet since C of g534, where a lesson that moved is written over in place and its rows never leave it).
          const version = await svc.versions.create(s.yearId, 'före', s.admin);
          await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
          await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START, toDate: '2096-09-30' }, s.admin);
          await svc.reach.acknowledge(s.admin);
          await owner.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.probe_aterstallning_stall() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${STALL}); RETURN NULL; END $$`);
          await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS probe_aterstallning_stall ON "MasterLessons"`);
          await owner.$executeRawUnsafe(`CREATE TRIGGER probe_aterstallning_stall BEFORE DELETE ON "MasterLessons" FOR EACH STATEMENT EXECUTE FUNCTION public.probe_aterstallning_stall()`);
          await holder.query('SELECT pg_advisory_lock($1)', [STALL]);
          let released = false;
          const release = async () => {
            if (!released) {
              released = true;
              await holder.query('SELECT pg_advisory_unlock($1)', [STALL]);
            }
          };
          try {
            const restore = svc.versions.restore(version.id, s.admin).then(() => 'ok', (error: unknown) => error);
            const until = Date.now() + 15_000;
            for (;;) {
              const waiting = await owner.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = ${STALL}`);
              if (Number(waiting[0]!.n) > 0) break;
              assert.ok(Date.now() < until, 'the restore never reached its delete of the lesson that goes');
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            const publication = svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: '2096-10-01', toDate: '2096-12-31' }, s.admin).then(() => 'ok', (error: unknown) => error);
            await new Promise((resolve) => setTimeout(resolve, 1500));
            await release();
            assert.equal(await restore, 'ok', 'the restore went through');
            await publication;
          } finally {
            await release();
            await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS probe_aterstallning_stall ON "MasterLessons"`);
          }
          assert.equal((await calendarOf(s)).orphans.length, 0, 'no published row is left without its lesson');
          await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
          assert.equal((await calendarOf(s)).rows.length, await expectedRows(s), 'a publication after it gives the lessons the grundschema gives, once each');
        });
      });
      // A vikarie put on a row between the restore's count of the hand work and its sweep of the rows is swept unseen unless the rows were held when they were
      // counted. The restore is held at the sweep itself, the DELETE of the rows of the lessons that go (a statement trigger that waits for an advisory lock this
      // probe holds, made here and dropped in the finally); a vikarie is put on a row of the lesson it takes while it waits. It is the sweep and not the first
      // lesson the restore writes (as it was before C of g534, when the lessons were made first): the sweep now follows the count at once, and a hold at the first
      // write comes after the rows are gone, where any vikarie is refused by the deleted row whether the rows were held or not (g547).
      const STALL_INSERT = 7770523;
      await check('(rq) a vikarie put on a row that the restore takes, after it has counted, is not swept away unseen: the row is held, or the restore asks again', async () => {
        await inSchool('q', async (s, svc) => {
          await publish(s, svc);
          // The version has the Friday lesson on a Thursday (a lesson that moves, so that the restore writes and moves as well), and the extra lesson is not in it: the
          // restore stalls at the DELETE of the extra lesson's rows.
          await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
          const version = await svc.versions.create(s.yearId, 'före', s.admin);
          await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
          await svc.reach.acknowledge(s.admin);
          const extra = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
          await publish(s, svc);
          const rows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId === extra.id);
          assert.ok(rows.length > 5);
          await owner.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.probe_aterstallning_stall_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${STALL_INSERT}); RETURN NULL; END $$`);
          await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS probe_aterstallning_stall_insert ON "CalendarLessons"`);
          await owner.$executeRawUnsafe(`CREATE TRIGGER probe_aterstallning_stall_insert BEFORE DELETE ON "CalendarLessons" FOR EACH STATEMENT EXECUTE FUNCTION public.probe_aterstallning_stall_insert()`);
          await holder.query('SELECT pg_advisory_lock($1)', [STALL_INSERT]);
          let released = false;
          const release = async () => {
            if (!released) {
              released = true;
              await holder.query('SELECT pg_advisory_unlock($1)', [STALL_INSERT]);
            }
          };
          let assigned: Promise<'committed' | 'refused'>;
          let outcome: unknown;
          try {
            const restore = svc.versions.restore(version.id, s.admin).then((result) => result, (error: unknown) => error);
            const until = Date.now() + 15_000;
            for (;;) {
              const waiting = await owner.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = ${STALL_INSERT}`);
              if (Number(waiting[0]!.n) > 0) break;
              assert.ok(Date.now() < until, 'the restore never reached the sweep of the rows of the lesson that goes');
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            assigned = substitute(rows[0]!.id, s).then(() => 'committed' as const, () => 'refused' as const);
            await new Promise((resolve) => setTimeout(resolve, 800));
            await release();
            outcome = await restore;
          } finally {
            await release();
            await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS probe_aterstallning_stall_insert ON "CalendarLessons"`);
          }
          const verdict = await assigned;
          const gone = (await owner.calendarLesson.count({ where: { id: rows[0]!.id } })) === 0;
          // Either the vikarie was refused (the row was held, and then gone), or the restore knew of the vikarie and asked: never committed and swept away.
          assert.ok(
            !(verdict === 'committed' && gone),
            `a vikarie that was assigned and committed was swept away with its row, and the restore said ${JSON.stringify((outcome as { calendar?: unknown }).calendar ?? String(outcome))}`,
          );
        });
      });
    } finally {
      await holder.end().catch(() => undefined);
      await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS probe_aterstallning_stall ON "MasterLessons"`).catch(() => undefined);
    }
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\naterstallning-direkt probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
