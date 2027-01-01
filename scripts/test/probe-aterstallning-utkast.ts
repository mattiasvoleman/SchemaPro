/**
 * En återställning i Utkast behåller de lektioner versionen håller (E9, g534) against a real database, as the API role under RLS, through the real
 * services.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-aterstallning-utkast.ts
 *
 * A restore in Utkast deleted the year's master lessons and made the version's anew, under new ids. A publication knows a lesson by its id
 * (draft-publish.ts, carryDraft), so every lesson looked deleted and every one new: the published rows of all of them were recorded for the next
 * publication (PublicationPendingRemovals: 130 for three lessons) to adopt by their content; a lesson that had moved had no exact instance to be adopted
 * by, and lost its vikarie, its room for a day and its notes (43 rows taken, 43 laid bare); and SS12000 filed every activity as gone and born again.
 * Now a lesson the version holds unchanged is the lesson the draft has, and a lesson it holds in another place is written over in place, both under their ids.
 * The jest specs hold what the restore writes on a faked client (schedule-versions.service.spec.ts); what only a database can say is what the next
 * publication does with it.
 *
 *   (ua) a restore of what the draft has: the same lessons under the same ids, nothing recorded, no change in the draft, and a publication after it
 *        moves, takes and adopts nothing; the SS12000 flow does not move (before: 130 recorded, 3 + 130 tombstones, 133 versions moved);
 *   (ub) a version in which the Friday lesson was a Thursday one, with a vikarie on a Friday row: the lesson keeps its id and is a Thursday lesson in the
 *        draft; the publication moves its rows to Thursday, the vikarie and the note with them, and nothing is taken (before: 43 rows taken, 43 laid bare);
 *   (uc) an exemption (E1b) the version gives the lesson stands after the restore moves the lesson, and one the version does not give is gone;
 *   (ud) a lesson only the version has is made, and a lesson the version leaves out is deleted: its published rows (and only theirs) are recorded and
 *        the publication takes them; the other lessons are not touched;
 *   (ue) a discard of the draft after a restore: the masters are the published ones again, under their ids, the recorded rows are theirs again, and the
 *        publication after it changes nothing;
 *   (uf) a lesson that differs from the version in one field, for each field a version carries, is restored to the version's value, and keeps its id
 *        unless the field is one that makes it another lesson (subject, class, other classes, named pupils);
 *   (ug) two lessons of one class and subject at the same hour on two days, their teachers swapped in the version: each keeps its id, its day and its
 *        rows, and the vikarie on a Monday row is still on a Monday row;
 *   (uh) a version that differs only in the co-teacher: the lesson keeps its id, the publication takes the co-teacher off the rows ahead and moves none of them, and the new value
 *        is in the snapshot.
 *   (um) Utkast, then Direkt: a lesson the version has on the tray has been given the older rows of another lesson by a publication since (S2): the
 *        restore takes them, it does not move them to the tray's day and hour.
 *   (un) a lesson the version has on the tray: restore and publish gives the calendar a restore in Direkt gives, and nothing changes before (S2b);
 *   (uo) what the restore wrote on the lesson ends when it is laid again, and with a discard of the draft;
 *   (up) a publication of part of the year takes its part and keeps the note for the rest;
 *   (uq) the board's Ångra of a lift from the tray: the next publication takes the rows laid since;
 *   (ur) the rows the lesson had when the version was saved are kept, and the ones published since go;
 *   (us) the families of those rows are told the day and time the rows had, not the tray's;
 *   (ux) an Ångra of a lift while the note waits keeps what the note keeps and no more;
 *   (uy) the note is no part of the grundschema's state, and it alone refuses a switch to Direkt;
 *   (uz) a preview made before the note changed is stale.
 *
 * Each in a school of its own (slug <marker>-<n>), swept whole after, and before the first. The year is in 2096, so every day of it lies ahead.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { grundschemaState } from '../../src/calendar/grundschema-state';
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

const MARKER = 'probe-utkast-aterstallning';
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

async function givenSchool(owner: Owner, suffix: string): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER', extra: Record<string, unknown> = {}) =>
    owner.user.create({
      data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Utkast', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra },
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

/** Nobody to tell: what a publication notifies is asked by (us), which gives its own. */
const NOBODY = { childrenToName: async () => new Map(), recipientsForLessons: async () => [randomUUID()], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => 1 } as unknown as NotificationsService;

function servicesOf(api: PrismaService, notifications: NotificationsService = NOBODY) {
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const calendar = new CalendarService(api);
  const tellingFamilies = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const versions = new ScheduleVersionsService(api, tellingFamilies);
  // Built through a loose constructor type: PublicationsService takes the version service as a seventh argument once a publication leaves a version.
  const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
  return {
    versions,
    masters: new MasterLessonsService(api, realtime, notifications),
    publications: new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions),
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

  /** The school as a Utkast school with the grundschema published once: the draft is the published grundschema and nothing differs. */
  const drafted = async (s: School, svc: Svc) => {
    await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
    await svc.reach.acknowledge(s.admin);
    await svc.drafts.switchMode('DRAFT', s.admin);
  };
  const publishDraft = (s: School, svc: Svc) => svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);

  const mastersOf = async (s: School) => (await owner.masterLesson.findMany({ where: { academicYearId: s.yearId }, select: { id: true }, orderBy: { id: 'asc' } })).map((row) => row.id);
  const pendingOf = (s: School) => owner.publicationPendingRemoval.count({ where: { schoolId: s.schoolId } });
  const calendarOf = async (s: School) => {
    const rows = await owner.calendarLesson.findMany({
      where: { schoolId: s.schoolId },
      select: { id: true, masterLessonId: true, date: true, roomId: true, note: true, status: true, teachers: { select: { role: true, teacherId: true } } },
      orderBy: [{ date: 'asc' }, { startsAt: 'asc' }, { id: 'asc' }],
    });
    return { rows, orphans: rows.filter((row) => row.masterLessonId === null) };
  };
  const ofLesson = async (s: School, masterLessonId: string) => (await calendarOf(s)).rows.filter((row) => row.masterLessonId === masterLessonId);
  /** A vikarie on one published row, as assigning one leaves it: the lead's row is replaced by the vikarie's. */
  const substitute = async (rowId: string, s: School, teacherId: string = s.secondTeacherId) => {
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: rowId, role: 'LEAD' } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: rowId, teacherId, role: 'SUBSTITUTE' } });
  };
  /** What the SS12000 flow holds of the school: every version (its xid says when it last moved) and every tombstone, whatever the resource. */
  const flow = async (s: School) => ({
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
  /** The grundschema as a version holds it, one canonical string per lesson, for "the draft says what the version says". */
  const canonical = async (svc: Svc, s: School, id: string) =>
    ((await svc.versions.get(id, s.admin)).lessons as unknown as Array<Record<string, unknown>>)
      .map((lesson) => JSON.stringify(Object.fromEntries(Object.entries(lesson).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))))
      .sort();
  /** An extra lesson of the school's class in another subject: nothing a version made before it holds is it moved. */
  const extraLesson = async (s: School, input: { dayOfWeek: number; start: string; end: string }) => {
    const subject = await owner.subject.create({ data: { schoolId: s.schoolId, name: `${MARKER}-extra-${randomUUID().slice(0, 8)}` } });
    return owner.masterLesson.create({
      data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: subject.id, studentGroupId: s.groupId, teacherId: s.teacherId, roomId: null, dayOfWeek: input.dayOfWeek, startTime: time(input.start), endTime: time(input.end) },
    });
  };

  await sweep();
  try {
    await check('(ua) a restore of what the draft has changes nothing: the same ids, nothing recorded, nothing for a publication to do, nothing in the SS12000 flow', async () => {
      await inSchool('a', async (s, svc) => {
        await drafted(s, svc);
        const version = await svc.versions.create(s.yearId, 'som det är', s.admin);
        const idsBefore = await mastersOf(s);
        const rowsBefore = (await calendarOf(s)).rows.map((row) => row.id);
        const flowBefore = await flow(s);
        assert.equal(await pendingOf(s), 0);

        const restored = await svc.versions.restore(version.id, s.admin);
        assert.equal(restored.restoredLessons, 3);
        assert.equal(restored.calendar, undefined, 'the calendar is left to a publication');
        assert.deepEqual(await mastersOf(s), idsBefore, 'the lessons are the lessons the draft had, under the ids they had');
        assert.equal(await pendingOf(s), 0, 'no published row was recorded for the next publication to adopt or take (before: one for every published row)');
        const state = await svc.drafts.state(s.yearId, s.admin);
        assert.deepEqual([state.added.length, state.changed.length, state.removed.length, state.pendingRemovals], [0, 0, 0, 0], 'and the draft does not differ from what is published');
        assert.deepEqual((await calendarOf(s)).rows.map((row) => row.id), rowsBefore, 'the calendar was not touched');

        const outcome = await publishDraft(s, svc);
        assert.deepEqual([outcome.draft!.moved, outcome.draft!.removed, outcome.draft!.adopted], [0, 0, 0], 'a publication after it moves, takes and adopts nothing');
        assert.deepEqual((await calendarOf(s)).rows.map((row) => row.id), rowsBefore, 'the same rows, no more');
        const flowAfter = await flow(s);
        assert.deepEqual(flowAfter.tombstones, flowBefore.tombstones, 'no activity was filed as gone (before: three, and one hundred and thirty events)');
        // Every publication gives the three activities a new version (the snapshot it makes is a new one); what the restore must not add is an event that
        // moves. The same publication in a school where nothing was restored is the baseline.
        const kinds = (before: Awaited<ReturnType<typeof flow>>, after: Awaited<ReturnType<typeof flow>>) =>
          [...after.versions]
            .filter(([key, xid]) => before.versions.get(key) !== xid)
            .map(([key]) => key.split(':')[0])
            .sort()
            .join(',');
        const baseline = await givenSchool(owner, 'a0');
        await drafted(baseline, svc);
        const baselineBefore = await flow(baseline);
        await publishDraft(baseline, svc);
        assert.equal(kinds(flowBefore, flowAfter), kinds(baselineBefore, await flow(baseline)), 'the flow moves as it does for a publication of a draft nobody restored, and no event moves');
      });
    });

    await check('(ub) a version in which the Friday lesson was a Thursday one: the lesson keeps its id, its rows move to Thursday and the vikarie and the note go with them', async () => {
      await inSchool('b', async (s, svc) => {
        // An earlier grundschema, saved by hand: the Friday lesson was a Thursday one.
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
        const earlier = await svc.versions.create(s.yearId, 'när fredagen var en torsdag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
        await drafted(s, svc);
        const fridays = await ofLesson(s, s.friday);
        assert.ok(fridays.length > 20);
        await substitute(fridays[3]!.id, s);
        await owner.calendarLesson.update({ where: { id: fridays[5]!.id }, data: { note: 'Prov i dag' } });
        const rowsBefore = (await calendarOf(s)).rows.length;

        await svc.versions.restore(earlier.id, s.admin);
        const lesson = await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } });
        assert.equal(lesson.dayOfWeek, 4, 'the Friday lesson is a Thursday lesson in the draft, under its own id');
        assert.equal(await pendingOf(s), 0, 'no row was recorded (before: every row of the school)');
        const state = await svc.drafts.state(s.yearId, s.admin);
        assert.deepEqual([state.added.length, state.changed.length, state.removed.length], [0, 1, 0], 'the draft says what the restore did: one lesson moved');

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.removed, 0, 'no row was taken');
        assert.equal(outcome.draft!.moved, fridays.length, 'every row of the lesson moved');
        assert.equal(outcome.draft!.adopted, 0, 'and none was adopted by what it looks like');
        const after = await calendarOf(s);
        assert.equal(after.rows.length, rowsBefore, 'the calendar has as many lessons as before: none was laid out twice, none was taken');
        assert.equal(after.orphans.length, 0);
        const moved = new Map((await ofLesson(s, s.friday)).map((row) => [row.id, row]));
        assert.deepEqual([...moved.keys()].sort(), fridays.map((row) => row.id).sort(), 'the same rows, under the same lesson');
        assert.ok([...moved.values()].every((row) => row.date.getUTCDay() === 4), 'on Thursday');
        assert.ok(moved.get(fridays[3]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'the vikarie went with the row (before: the row was taken and laid out bare)');
        assert.equal(moved.get(fridays[5]!.id)!.note, 'Prov i dag', 'and so did the note');
        assert.equal(outcome.gates.find((gate) => gate.code === 'PUB_DAY_OPS_LOST')?.count ?? 0, 0, 'the publication loses nothing the school did on the days');
      });
    });

    await check('(uc) an exemption the version gives a lesson stands after the restore moves it, and one the version does not give is gone', async () => {
      await inSchool('c', async (s, svc) => {
        // The statements write exemptFrom themselves: the trigger that ends an exemption when a lesson moves leaves a write that says what it wants.
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4, isLocked: true, exemptFrom: ['FRAME'] } });
        const given = await svc.versions.create(s.yearId, 'torsdag med undantag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4, isLocked: true, exemptFrom: [] } });
        const without = await svc.versions.create(s.yearId, 'torsdag utan undantag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5, isLocked: true, exemptFrom: ['FRAME'] } });
        await drafted(s, svc);

        await svc.versions.restore(given.id, s.admin);
        const kept = await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } });
        assert.deepEqual([kept.dayOfWeek, kept.exemptFrom, kept.isLocked], [4, ['FRAME'], true], 'the lesson moved to Thursday and still stands against the ramtid on purpose');
        // The year has the exemption again, on Friday: written in a transaction that says the writer decides (a statement that restates the exemption it
        // has is no change to the trigger, and would end it for the new weekday).
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.keep_exemptions', 'on', true)`;
          await tx.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5, exemptFrom: ['FRAME'] } });
        });
        assert.deepEqual((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } })).exemptFrom, ['FRAME'], 'the lesson has the exemption, the version has none');
        await svc.versions.restore(without.id, s.admin);
        const gone = await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } });
        assert.deepEqual([gone.dayOfWeek, gone.exemptFrom], [4, []], 'the version that gives none takes it away');
      });
    });

    await check('(ud) a lesson only the version has is made, one it leaves out is deleted and its rows (and only those) are recorded, then taken by the publication', async () => {
      await inSchool('d', async (s, svc) => {
        const wanted = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        const version = await svc.versions.create(s.yearId, 'med tisdagslektionen', s.admin);
        await owner.masterLesson.delete({ where: { id: wanted.id } });
        const leaving = await extraLesson(s, { dayOfWeek: 4, start: '08:00', end: '09:00' });
        await drafted(s, svc);
        const leavingRows = await ofLesson(s, leaving.id);
        const keptRows = (await calendarOf(s)).rows.filter((row) => row.masterLessonId !== leaving.id).map((row) => row.id).sort();
        assert.ok(leavingRows.length > 20);

        await svc.versions.restore(version.id, s.admin);
        const ids = await mastersOf(s);
        assert.ok(!ids.includes(leaving.id) && !ids.includes(wanted.id), 'the lesson the version leaves out is gone, and the one it has is made under a new id');
        assert.deepEqual(ids.filter((id) => [s.monday, s.wednesday, s.friday].includes(id)).sort(), [s.monday, s.wednesday, s.friday].sort(), 'the three lessons the version holds unchanged keep theirs');
        const recorded = await owner.publicationPendingRemoval.findMany({ where: { schoolId: s.schoolId }, select: { masterLessonId: true } });
        assert.equal(recorded.length, leavingRows.length, 'the rows of the lesson that went are recorded, one each, and no other');
        assert.ok(recorded.every((row) => row.masterLessonId === leaving.id));

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.removed, leavingRows.length, 'the publication takes them');
        assert.equal(outcome.draft!.adopted, 0);
        assert.ok(outcome.result.created > 20, 'and lays out the lesson that is new');
        const after = await calendarOf(s);
        assert.equal(after.orphans.length, 0);
        assert.deepEqual(after.rows.filter((row) => keptRows.includes(row.id)).map((row) => row.id).sort(), keptRows, 'the rows of the three lessons are the rows they were');
        assert.equal((await ofLesson(s, leaving.id)).length, 0);
      });
    });

    await check('(ue) a discard of the draft after a restore: the published lessons are back under their ids, the recorded rows are theirs again, and a publication after it changes nothing', async () => {
      await inSchool('e', async (s, svc) => {
        const wanted = await extraLesson(s, { dayOfWeek: 2, start: '08:00', end: '09:00' });
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
        const version = await svc.versions.create(s.yearId, 'torsdag och en tisdagslektion', s.admin);
        await owner.masterLesson.delete({ where: { id: wanted.id } });
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
        const leaving = await extraLesson(s, { dayOfWeek: 4, start: '08:00', end: '09:00' });
        await drafted(s, svc);
        const publishedIds = await mastersOf(s);
        const rowsBefore = (await calendarOf(s)).rows.map((row) => `${row.id}:${row.masterLessonId}`).sort();

        await svc.versions.restore(version.id, s.admin);
        assert.ok((await pendingOf(s)) > 20, 'the lesson that went has its rows recorded');
        assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } })).dayOfWeek, 4);

        await svc.drafts.discard(s.yearId, s.admin);
        assert.deepEqual(await mastersOf(s), publishedIds, 'the masters are the published ones, each under its own id');
        assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.friday } })).dayOfWeek, 5, 'the Friday lesson is a Friday lesson');
        assert.equal(await pendingOf(s), 0, 'the rows of the lesson that came back are its own, and nothing is pending');
        assert.deepEqual((await calendarOf(s)).rows.map((row) => `${row.id}:${row.masterLessonId}`).sort(), rowsBefore, 'the calendar is as published, row for row, each under its lesson');
        const state = await svc.drafts.state(s.yearId, s.admin);
        assert.deepEqual([state.added.length, state.changed.length, state.removed.length, state.pendingRemovals], [0, 0, 0, 0]);
        const outcome = await publishDraft(s, svc);
        assert.deepEqual([outcome.draft!.moved, outcome.draft!.removed, outcome.draft!.adopted, outcome.result.created], [0, 0, 0, 0], 'a publication after the discard changes nothing');
        assert.ok(publishedIds.includes(leaving.id));
      });
    });

    {
      const fields: Array<[string, (s: School, id: string) => Promise<void>, boolean]> = [
        ['teacherId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { teacherId: s.secondTeacherId } })), true],
        ['coTeacherId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { coTeacherId: s.secondTeacherId } })), true],
        ['roomId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { roomId: null } })), true],
        ['dayOfWeek', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { dayOfWeek: 2 } })), true],
        ['startTime', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { startTime: time('08:10') } })), true],
        ['endTime', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { endTime: time('09:10') } })), true],
        ['isLocked', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isLocked: true } })), true],
        ['isGenerated', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isGenerated: true } })), true],
        ['fromPlacement', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isLocked: true, fromPlacement: true } })), true],
        ['isParked', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isParked: true } })), true],
        ['exemptFrom', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { isLocked: true, exemptFrom: ['LUNCH'] } })), true],
        ['recurrence', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { recurrence: 'ODD_WEEKS' } })), true],
        ['startDate', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { startDate: new Date('2096-10-01') } })), true],
        ['endDate', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { endDate: new Date('2097-03-01') } })), true],
        [
          'extraGroupIds',
          async (s, id) => {
            const other = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-w-${randomUUID().slice(0, 6)} 7B`, kind: 'CLASS', gradeLevel: 7 } });
            await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: id, studentGroupId: other.id } });
          },
          false,
        ],
        [
          'studentIds',
          async (s, id) => {
            const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'W', email: `elev-${MARKER}-w-${randomUUID().slice(0, 6)}@probe.example.com`, studentGroupId: s.groupId } });
            await owner.masterLessonStudent.create({ data: { schoolId: s.schoolId, masterLessonId: id, studentId: pupil.id } });
          },
          false,
        ],
        ['subjectId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { subjectId: (await owner.subject.create({ data: { schoolId: s.schoolId, name: `${MARKER}-w-${randomUUID().slice(0, 6)}` } })).id } })), false],
        ['studentGroupId', async (s, id) => void (await owner.masterLesson.update({ where: { id }, data: { studentGroupId: (await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-w2-${randomUUID().slice(0, 6)}`, kind: 'CLASS', gradeLevel: 7 } })).id } })), false],
      ];
      await check(`(uf) a lesson that differs from the version in one field, for each of the ${fields.length} fields a version carries, is restored to the version's value, and keeps its id unless the field makes it another lesson`, async () => {
        await inSchool('f', async (s, svc) => {
          await drafted(s, svc);
          const wanted = await svc.versions.create(s.yearId, 'som det ska vara', s.admin);
          const target = await canonical(svc, s, wanted.id);
          assert.equal(target.length, 3);
          for (const [field, change, keepsId] of fields) {
            const monday = await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.yearId, dayOfWeek: 1, isParked: false }, select: { id: true } });
            await change(s, monday.id);
            const changed = await svc.versions.create(s.yearId, `efter ${field}`, s.admin);
            assert.notDeepEqual(await canonical(svc, s, changed.id), target, `${field}: the change is one the snapshot sees`);
            const idsBefore = await mastersOf(s);
            await svc.versions.restore(wanted.id, s.admin);
            const after = await svc.versions.create(s.yearId, `efter återställningen av ${field}`, s.admin);
            assert.deepEqual(await canonical(svc, s, after.id), target, `${field}: the draft says what the version says, in every field`);
            if (keepsId) assert.deepEqual(await mastersOf(s), idsBefore, `${field}: the same lessons under the same ids`);
            else assert.equal((await mastersOf(s)).filter((id) => idsBefore.includes(id)).length, 2, `${field}: it is another lesson, so the two others are the lessons they were and this one is made anew`);
          }
        });
      });
    }

    await check('(uk) a version that gives a lesson its first and last day where the draft has none: the dates are written as dates, under the lesson\'s id', async () => {
      await inSchool('k', async (s, svc) => {
        // The other direction of (uf)'s startDate and endDate: there the version has none, here it has them. A date that is written as the text the snapshot holds
        // is refused by the database client, and a restore that took the lesson away to make it anew would not see it.
        await owner.masterLesson.update({ where: { id: s.monday }, data: { startDate: new Date('2096-10-01'), endDate: new Date('2097-03-01') } });
        const given = await svc.versions.create(s.yearId, 'med första och sista dag', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { startDate: null, endDate: null } });
        await drafted(s, svc);
        const idsBefore = await mastersOf(s);
        await svc.versions.restore(given.id, s.admin);
        const monday = await owner.masterLesson.findUniqueOrThrow({ where: { id: s.monday } });
        assert.deepEqual([monday.startDate?.toISOString().slice(0, 10), monday.endDate?.toISOString().slice(0, 10)], ['2096-10-01', '2097-03-01']);
        assert.deepEqual(await mastersOf(s), idsBefore, 'under its own id');
      });
    });

    await check('(ug) two lessons of one class and subject at the same hour on two days with their teachers swapped in the version: each keeps its id, its day and its rows, the vikarie on a Monday row stays on a Monday row', async () => {
      await inSchool('g', async (s, svc) => {
        // Monday and Wednesday 08:00–09:00 in the same room: with the teachers as T1/T2 in the version and as T2/T1 in the draft.
        await owner.masterLesson.update({ where: { id: s.wednesday }, data: { startTime: time('08:00'), endTime: time('09:00'), teacherId: s.secondTeacherId, roomId: s.roomId } });
        const earlier = await svc.versions.create(s.yearId, 'lärarna som de var', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { teacherId: s.secondTeacherId } });
        await owner.masterLesson.update({ where: { id: s.wednesday }, data: { teacherId: s.teacherId } });
        await drafted(s, svc);
        const mondays = await ofLesson(s, s.monday);
        const wednesdays = await ofLesson(s, s.wednesday);
        await substitute(mondays[2]!.id, s, s.teacherId);
        const idsBefore = await mastersOf(s);

        await svc.versions.restore(earlier.id, s.admin);
        assert.deepEqual(await mastersOf(s), idsBefore, 'every lesson is the lesson it was');
        assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.monday } })).teacherId, s.teacherId, 'Monday has its teacher from the version');
        assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.wednesday } })).teacherId, s.secondTeacherId);
        assert.equal(await pendingOf(s), 0);

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.removed, 0);
        const after = await calendarOf(s);
        assert.equal(after.orphans.length, 0);
        const mondaysAfter = await ofLesson(s, s.monday);
        assert.deepEqual(mondaysAfter.map((row) => row.id).sort(), mondays.map((row) => row.id).sort(), 'the Monday rows are the Monday rows');
        assert.ok(mondaysAfter.every((row) => row.date.getUTCDay() === 1), 'on Mondays');
        assert.deepEqual((await ofLesson(s, s.wednesday)).map((row) => row.id).sort(), wednesdays.map((row) => row.id).sort());
        assert.ok(mondaysAfter.find((row) => row.id === mondays[2]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE' && teacher.teacherId === s.teacherId), 'and the vikarie is on his Monday');
      });
    });

    await check('(um) Utkast, then Direkt: a lesson the version has on the tray has since been given the older rows of another lesson: the restore takes them, it does not move them to the tray\'s time', async () => {
      await inSchool('um', async (s, svc) => {
        const extra = (data: { dayOfWeek: number; start: string; end: string; isParked?: boolean }) =>
          owner.masterLesson.create({
            data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, teacherId: s.teacherId, dayOfWeek: data.dayOfWeek, startTime: time(data.start), endTime: time(data.end), isParked: data.isParked ?? false },
          });
        const leaving = await extra({ dayOfWeek: 2, start: '13:00', end: '14:00' });
        const tray = await extra({ dayOfWeek: 4, start: '08:00', end: '09:00', isParked: true });
        await drafted(s, svc);
        // Taken out of the draft before the version is saved: its published rows are recorded, and are older than the version.
        await svc.masters.remove(leaving.id, s.admin);
        const version = await svc.versions.create(s.yearId, 'en på brickan', s.admin);
        // Laid on the very time of the one taken out, which is what adoption asks for.
        await svc.masters.update(tray.id, { isParked: false, dayOfWeek: 2, startTime: '13:00', endTime: '14:00' }, s.admin);
        await publishDraft(s, svc);
        const adopted = await ofLesson(s, tray.id);
        assert.ok(adopted.length > 0);
        const older = await owner.calendarLesson.count({ where: { masterLessonId: tray.id, createdAt: { lt: new Date(version.createdAt) } } });
        assert.equal(older, adopted.length, 'the publication has given the laid lesson the rows of the one that was taken out, which are older than the version');
        await svc.drafts.switchMode('DIRECT', s.admin);
        await svc.reach.acknowledge(s.admin);

        const restored = await svc.versions.restore(version.id, s.admin);
        assert.deepEqual([restored.calendar?.moved, restored.calendar?.removed], [0, adopted.length]);
        assert.equal((await ofLesson(s, tray.id)).length, 0);
      });
    });

    await check('(uj) a hand edit that commits while the restore waits for its row is in the safety version: the restore can be taken back without losing it', async () => {
      await inSchool('j', async (s, svc) => {
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 4 } });
        const version = await svc.versions.create(s.yearId, 'torsdag', s.admin);
        await owner.masterLesson.update({ where: { id: s.friday }, data: { dayOfWeek: 5 } });
        await drafted(s, svc);
        // A hand edit that holds the Wednesday lesson and has set a room on it, not yet committed.
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        let locked!: () => void;
        const isLocked = new Promise<void>((resolve) => (locked = resolve));
        const edit = owner.$transaction(
          async (tx) => {
            await tx.masterLesson.update({ where: { id: s.wednesday }, data: { roomId: s.roomId } });
            locked();
            await held;
          },
          { timeout: 60_000 },
        );
        await isLocked;
        const restoring = svc.versions.restore(version.id, s.admin);
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        release();
        await edit;
        const restored = await restoring;
        const safety = (await svc.versions.get(restored.safetyVersionId, s.admin)).lessons as unknown as Array<{ dayOfWeek: number; roomId: string | null }>;
        assert.ok(safety.some((lesson) => lesson.dayOfWeek === 3 && lesson.roomId === s.roomId), 'the room the hand edit set is in the version the restore leaves behind');
      });
    });

    await check('(uh) a version that differs only in the co-teacher: the lesson keeps its id, the snapshot has the new value, and the publication takes the co-teacher off the rows ahead and moves none of them', async () => {
      await inSchool('h', async (s, svc) => {
        // The draft is published with a co-teacher on Monday; the version has none.
        const wanted = await svc.versions.create(s.yearId, 'utan medlärare', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { coTeacherId: s.secondTeacherId } });
        await drafted(s, svc);
        const rowsBefore = (await calendarOf(s)).rows.map((row) => `${row.id}:${row.masterLessonId}:${row.date.toISOString()}`).sort();
        const idsBefore = await mastersOf(s);
        const rolesOnMonday = async () => (await ofLesson(s, s.monday)).map((row) => row.teachers.map((teacher) => teacher.role).sort().join('+'));
        const laid = await rolesOnMonday();
        assert.ok(laid.length > 0 && laid.every((roles) => roles === 'ASSISTANT+LEAD'), 'the published rows of Monday have both teachers');

        await svc.versions.restore(wanted.id, s.admin);
        assert.deepEqual(await mastersOf(s), idsBefore, 'the same lessons under the same ids');
        assert.equal(await pendingOf(s), 0);
        assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: s.monday } })).coTeacherId, null, 'the draft says what the version says');

        const outcome = await publishDraft(s, svc);
        assert.deepEqual([outcome.draft!.moved, outcome.draft!.removed, outcome.draft!.adopted], [laid.length, 0, 0], 'each row of Monday is counted: the families are told');
        assert.deepEqual((await calendarOf(s)).rows.map((row) => `${row.id}:${row.masterLessonId}:${row.date.toISOString()}`).sort(), rowsBefore, 'the rows are where they were, under their ids');
        assert.deepEqual(await rolesOnMonday(), laid.map(() => 'LEAD'), 'and without the co-teacher the version does not have');
        const snapshot = await owner.publishedLesson.findMany({ where: { publicationId: outcome.publication.id }, select: { masterLessonId: true, coTeacherId: true } });
        assert.ok(snapshot.length === 3 && snapshot.every((row) => row.coTeacherId === null), 'and the snapshot of the publication says what the version says');
      });
    });

    await check('(ui) a lesson the version puts in the place of one it leaves out: the one that goes is deleted first, so a rule against two lessons of a class at once never meets them together', async () => {
      await inSchool('i', async (s, svc) => {
        // The version: the Monday lesson at 09:00-10:00 and no other lesson on that morning. The draft: the Monday lesson at 08:00-09:00 and another lesson of the
        // class (another subject) at 09:00-10:00, the one the version leaves out.
        await owner.masterLesson.update({ where: { id: s.monday }, data: { startTime: time('09:00'), endTime: time('10:00') } });
        const version = await svc.versions.create(s.yearId, 'måndagen en timme senare', s.admin);
        await owner.masterLesson.update({ where: { id: s.monday }, data: { startTime: time('08:00'), endTime: time('09:00') } });
        const leaving = await extraLesson(s, { dayOfWeek: 1, start: '09:00', end: '10:00' });
        await drafted(s, svc);
        // What the phase of the rule on MasterLessons will say, for this school alone and for this check alone: no two lessons of a class at once, checked at
        // each statement. The end state of the restore is allowed by it; a restore that stands the two lessons side by side on the way is not.
        const rule = `g543_${s.schoolId.replace(/-/g, '')}`;
        await owner.$executeRawUnsafe(
          `ALTER TABLE "MasterLessons" ADD CONSTRAINT "${rule}" EXCLUDE USING gist ("studentGroupId" WITH =, "dayOfWeek" WITH =, tsrange(('2000-01-03'::date + "startTime"), ('2000-01-03'::date + "endTime")) WITH &&) WHERE ("schoolId" = '${s.schoolId}' AND NOT "isParked")`,
        );
        try {
          await svc.versions.restore(version.id, s.admin);
        } finally {
          await owner.$executeRawUnsafe(`ALTER TABLE "MasterLessons" DROP CONSTRAINT "${rule}"`);
        }
        const monday = await owner.masterLesson.findUniqueOrThrow({ where: { id: s.monday } });
        assert.equal(monday.startTime.toISOString().slice(11, 16), '09:00', 'the Monday lesson is the one the version has, under its id');
        assert.ok(!(await mastersOf(s)).includes(leaving.id), 'and the lesson the version leaves out is gone');
      });
    });

    /* THE TRAY (S2b): a restore in Utkast writes on the lesson what it may keep of its calendar, and the publication takes the rest: what a restore in Direkt takes at once. */
    const trayOf = async (s: School) => (await owner.masterLesson.findUniqueOrThrow({ where: { id: s.wednesday }, select: { trayRows: true } })).trayRows;
    /** A school in Utkast whose Wednesday lesson was on the tray with no row when the version was saved, and has been laid and published since. */
    const laidSinceSaved = async (s: School, svc: Svc) => {
      await svc.reach.acknowledge(s.admin);
      await svc.masters.update(s.wednesday, { isParked: true }, s.admin);
      await drafted(s, svc);
      const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
      await svc.masters.update(s.wednesday, { isParked: false, dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }, s.admin);
      await publishDraft(s, svc);
      assert.ok((await ofLesson(s, s.wednesday)).length > 30, 'laid and published since');
      return version;
    };

    await check('(un) restore and publish in Utkast gives the calendar a restore in Direkt gives: nothing changes before the publication, which takes the rows laid since, says what hung on them, tells the families and ends the note', async () => {
      await inSchool('un', async (s, svc) => {
        const version = await laidSinceSaved(s, svc);
        const laid = await ofLesson(s, s.wednesday);
        await substitute(laid[4]!.id, s);
        // One has a register and one is cancelled: they stay, are not said as waiting, and do not keep the note alive.
        const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Utkast', email: `elev-${randomUUID()}@probe.example.com`, studentGroupId: s.groupId } });
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: laid[1]!.id, studentId: pupil.id } });
        await owner.calendarLesson.update({ where: { id: laid[2]!.id }, data: { status: 'CANCELLED' } });
        const stays = [laid[1]!.id, laid[2]!.id];
        await svc.versions.restore(version.id, s.admin);
        assert.deepEqual((await ofLesson(s, s.wednesday)).map((row) => row.id), laid.map((row) => row.id), 'the calendar is not changed before the publication');
        assert.deepEqual(await trayOf(s), { weeks: [] });
        const state = await svc.drafts.state(s.yearId, s.admin);
        assert.equal(state.pendingRemovals, laid.length - stays.length);
        await assert.rejects(svc.drafts.switchMode('DIRECT', s.admin), (error: { getResponse(): { code: string } }) => error.getResponse().code === 'PUBLISH_DRAFT_PENDING');
        const outcome = await publishDraft(s, svc);
        assert.deepEqual((await ofLesson(s, s.wednesday)).map((row) => row.id), stays);
        const gate = outcome.gates.find((item) => item.code === 'PUB_DAY_OPS_LOST')!;
        assert.equal(gate?.count, 1, 'the vikarie is said to be lost');
        assert.equal(outcome.draft?.removed, laid.length - stays.length);
        assert.equal(await trayOf(s), null, 'the note is ended');
        assert.equal((await svc.drafts.state(s.yearId, s.admin)).pendingRemovals, 0);
        await svc.drafts.switchMode('DIRECT', s.admin);
      });
    });

    await check('(uo) the note ends when the lesson is laid again, and a discard of the draft ends it and takes no row', async () => {
      await inSchool('uo', async (s, svc) => {
        const version = await laidSinceSaved(s, svc);
        await svc.versions.restore(version.id, s.admin);
        assert.notEqual(await trayOf(s), null);
        await svc.masters.update(s.wednesday, { isParked: false, dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }, s.admin);
        assert.equal(await trayOf(s), null, 'laid again');
        await svc.versions.restore(version.id, s.admin);
        const laid = (await ofLesson(s, s.wednesday)).map((row) => row.id);
        await svc.drafts.discard(s.yearId, s.admin);
        assert.equal(await trayOf(s), null, 'discarded');
        await publishDraft(s, svc);
        assert.deepEqual((await ofLesson(s, s.wednesday)).map((row) => row.id), laid);
      });
    });

    await check('(up) a publication of part of the year takes the rows of its part and keeps the note for the rest, which the next one takes', async () => {
      await inSchool('up', async (s, svc) => {
        const version = await laidSinceSaved(s, svc);
        await svc.versions.restore(version.id, s.admin);
        const before = (await ofLesson(s, s.wednesday)).length;
        await svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, validTo: '2096-10-31' }, s.admin);
        const after = await ofLesson(s, s.wednesday);
        assert.ok(after.length > 0 && after.length < before, `${after.length} of ${before}`);
        assert.ok(after.every((row) => row.date.toISOString().slice(0, 10) > '2096-10-31'));
        assert.notEqual(await trayOf(s), null);
        await publishDraft(s, svc);
        assert.deepEqual(await ofLesson(s, s.wednesday), []);
        assert.equal(await trayOf(s), null);
      });
    });

    await check('(uq) the board\'s Ångra of a lift in Utkast leaves the calendar as it is, and the next publication takes the rows laid since', async () => {
      await inSchool('uq', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await svc.masters.update(s.wednesday, { isParked: true }, s.admin);
        await drafted(s, svc);
        const lifted = (await svc.masters.update(s.wednesday, { isParked: false, dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }, s.admin)) as { trayWeeks?: Array<{ from: string; to: string }> };
        assert.deepEqual(lifted.trayWeeks, []);
        await publishDraft(s, svc);
        const laid = await ofLesson(s, s.wednesday);
        assert.ok(laid.length > 30);
        await svc.masters.update(s.wednesday, { isParked: true, dayOfWeek: 3, startTime: '10:00', endTime: '11:00', trayWeeks: lifted.trayWeeks! }, s.admin);
        assert.equal((await ofLesson(s, s.wednesday)).length, laid.length);
        assert.equal((await svc.drafts.state(s.yearId, s.admin)).pendingRemovals, laid.length);
        await publishDraft(s, svc);
        assert.deepEqual(await ofLesson(s, s.wednesday), []);
      });
    });

    await check('(ur) a lesson on the tray with its published rows when the version was saved: restore and publish put those back and take the ones published since', async () => {
      await inSchool('ur', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START, toDate: '2096-09-30' }, s.admin);
        await svc.masters.update(s.wednesday, { isParked: true }, s.admin);
        await svc.drafts.switchMode('DRAFT', s.admin);
        const had = (await ofLesson(s, s.wednesday)).map((row) => row.id);
        assert.ok(had.length > 4);
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await svc.masters.update(s.wednesday, { isParked: false, dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }, s.admin);
        await publishDraft(s, svc);
        assert.ok((await ofLesson(s, s.wednesday)).length > had.length + 20);
        await svc.versions.restore(version.id, s.admin);
        await publishDraft(s, svc);
        assert.deepEqual((await ofLesson(s, s.wednesday)).map((row) => row.id), had);
      });
    });

    await check('(us) the families of a lesson on the tray that lost rows are told the place those rows had it, not the place the tray has', async () => {
      const school = await givenSchool(owner, 'us');
      const told: Array<{ dayOfWeek?: number; startTime?: string; endTime?: string }> = [];
      const families = {
        childrenToName: async () => new Map(),
        recipientsForLessons: async () => [school.teacherId],
        recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => [school.teacherId]),
        notifyUsers: async (_tx: unknown, input: { meta: { dayOfWeek?: number; startTime?: string; endTime?: string } }) => {
          told.push(input.meta);
          return 1;
        },
      } as unknown as NotificationsService;
      const svc = servicesOf(api, families);
      // The version has the lesson on the tray as Wednesday 10:00; it is laid and published on Thursday 13:00 since.
      const version = await laidSinceSaved(school, svc);
      await svc.versions.restore(version.id, school.admin);
      told.length = 0;
      await publishDraft(school, svc);
      // Two notices, the lesson's teacher's and then the families', and both name the place the rows had.
      assert.deepEqual(told.map((meta) => [meta.dayOfWeek, meta.startTime, meta.endTime]), [[4, '13:00', '14:00'], [4, '13:00', '14:00']]);
    });

    await check('(ux) the board\'s Ångra of a lift while a restore waits for its publication names the weeks the note keeps: the rows the note takes are not kept by it', async () => {
      await inSchool('ux', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START, toDate: '2096-09-30' }, s.admin);
        await svc.masters.update(s.wednesday, { isParked: true }, s.admin);
        await svc.drafts.switchMode('DRAFT', s.admin);
        const had = (await ofLesson(s, s.wednesday)).map((row) => row.id);
        const version = await svc.versions.create(s.yearId, 'onsdagen på brickan', s.admin);
        await svc.masters.update(s.wednesday, { isParked: false, dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }, s.admin);
        await publishDraft(s, svc);
        await svc.versions.restore(version.id, s.admin);
        const lifted = (await svc.masters.update(s.wednesday, { isParked: false, dayOfWeek: 4, startTime: '13:00', endTime: '14:00' }, s.admin)) as { trayWeeks?: Array<{ from: string; to: string }> };
        await svc.masters.update(s.wednesday, { isParked: true, dayOfWeek: 3, startTime: '10:00', endTime: '11:00', trayWeeks: lifted.trayWeeks! }, s.admin);
        await publishDraft(s, svc);
        assert.deepEqual((await ofLesson(s, s.wednesday)).map((row) => row.id), had);
      });
    });

    await check('(uy) a restore that only notes rows leaves the grundschema\'s state as it was, so does the publication that ends the note, and there is no switch to Direkt while it waits', async () => {
      await inSchool('uy', async (s, svc) => {
        await svc.reach.acknowledge(s.admin);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START, toDate: '2096-09-30' }, s.admin);
        // Locked from the start: laying it by hand locks it, and the restore is to find nothing but the calendar to differ.
        await owner.masterLesson.update({ where: { id: s.wednesday }, data: { isLocked: true } });
        await svc.masters.update(s.wednesday, { isParked: true }, s.admin);
        const had = (await ofLesson(s, s.wednesday)).map((row) => row.id);
        const version = await svc.versions.create(s.yearId, 'parkerad till september', s.admin);
        await svc.masters.update(s.wednesday, { isParked: false }, s.admin);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
        await svc.masters.update(s.wednesday, { isParked: true }, s.admin);
        await svc.drafts.switchMode('DRAFT', s.admin);
        assert.ok((await ofLesson(s, s.wednesday)).length > had.length + 20);
        const state = await grundschemaState(owner, s.yearId);

        await svc.versions.restore(version.id, s.admin);
        assert.notEqual(await trayOf(s), null);
        assert.equal(await grundschemaState(owner, s.yearId), state, 'the note says nothing of the timetable');
        await assert.rejects(svc.drafts.switchMode('DIRECT', s.admin), (error: { getResponse(): { code: string } }) => error.getResponse().code === 'PUBLISH_DRAFT_PENDING');
        await publishDraft(s, svc);
        assert.deepEqual((await ofLesson(s, s.wednesday)).map((row) => row.id), had);
        assert.equal(await grundschemaState(owner, s.yearId), state, 'and neither does its end');
        await svc.drafts.switchMode('DIRECT', s.admin);
      });
    });

    await check('(uz) a preview made before the note changed is not the publication\'s: PUBLISH_STALE, and nothing is taken', async () => {
      await inSchool('uz', async (s, svc) => {
        const version = await laidSinceSaved(s, svc);
        await svc.versions.restore(version.id, s.admin);
        const laid = (await ofLesson(s, s.wednesday)).map((row) => row.id);
        const preview = await svc.publications.preview({ academicYearId: s.yearId }, s.admin);
        await owner.$executeRaw`UPDATE "MasterLessons" SET "trayRows" = '{"weeks":[{"from":"2096-08-13","to":"2096-09-24"}]}'::jsonb WHERE "id" = ${s.wednesday}::uuid`;
        await assert.rejects(
          svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, expectedDigest: preview.digest }, s.admin),
          (error: { getResponse(): { code: string } }) => error.getResponse().code === 'PUBLISH_STALE',
        );
        assert.deepEqual((await ofLesson(s, s.wednesday)).map((row) => row.id), laid);
        const again = await svc.publications.preview({ academicYearId: s.yearId }, s.admin);
        await svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, expectedDigest: again.digest }, s.admin);
        assert.ok((await ofLesson(s, s.wednesday)).length < laid.length);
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
  console.log('\naterstallning-utkast probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
