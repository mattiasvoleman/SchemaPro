/**
 * Publiceringen i Utkast antar en publicerad rad bara för samma lektion (E9, g543 L-6) against a real database, as the API role under RLS, through the real
 * services.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-utkast-antagande.ts
 *
 * A lesson the draft deletes has its published rows recorded for the next publication (PublicationPendingRemovals), which ADOPTS a recorded row by the content
 * of what the master would lay out (date, start, end, subject, class) and keeps its status, teachers, room and note (draft-publish.ts, settlePendingRemovals): a
 * regeneration, or a restore of a lesson that is not paired, makes the lesson again under a new id. But a calendar row carries its own copy of who else attends it
 * (CalendarLessonGroups, CalendarLessonStudents), written when the row was laid out and rewritten by nothing, and the content that decided the adoption left it out:
 * a lesson given another class was adopted with the old rows and no copy of the class, so the class never saw the lesson in its calendar (g543, measured: 43 rows
 * adopted, 0 copies), and a class taken off a lesson still saw it.
 *
 *   (ta) a lesson made again with an extra class it had not: its rows are not adopted, they are taken, and the lesson is laid out again with the class on every row;
 *   (tb) the same for a pupil named on the lesson;
 *   (tc) a lesson made again without the extra class it had: not adopted, and the rows laid out again carry no copy of the class;
 *   (td) a lesson made again with the same extra class and the same pupil: adopted, the vikarie stays, the copies stay (the line is not drawn too close);
 *   (te) the publication says what the taken rows carried: a vikarie on a row of a lesson whose audience changed is a PUB_DAY_OPS_LOST finding;
 *   (tf) a pupil moved onto a row for the day (D7, CalendarLessonStudents.moveId) is not an audience of the lesson: the row is adopted all the same, with its vikarie and its move;
 *   (tj) the publication says everything that goes with the rows it takes (PUB_DAY_OPS_LOST): a changed room, a pupil moved there, a teacher's absence, an open cover request;
 *   (tl) a lesson a klasslärare moved for a day goes with the row the publication takes, and the finding says it;
 *   (to) a cancelled row a klasslärare moved within its day is adopted on the time it was moved from: no second row for the day (g561 L-1).
 *   (ts) the same when the lesson was made again on the time it was moved TO, where nothing stands on the old time (g627 L-2).
 *   (ts4) a lesson of another audience on the time it was moved FROM goes before one with the row's own audience on the time it was moved TO; (ts6) a row moved into the time another row was moved out of leaves that row its adoption.
 *   (ts2) the same for a row moved to another day and the lesson made again on that day; (ts3) for a held row with attendance and a pupil's move for the day; (ts5) Direkt and Utkast leave the same day.
 *   (tr) the notices of a publication that made lessons again or removed them: one to each pupil and guardian whose week changed, and nobody else.
 *   (tq) a cancelled row moved to another day is adopted by the lesson made again: no lesson on the day it was moved from.
 *   (tp) a lesson a klasslärare moved to another day is not laid again on the day it was moved from, in Utkast or in Direkt.
 *   (to2) the same through two moves on the day (the first one's snapshot is the lesson's time), and a move and a move back (g627); a move to another day is (tq).
 *   (tk) a cancelled row and a row with attendance on the time of a lesson made again stay with their participants: no second row on the time, said as PUB_ROWS_KEPT.
 *
 * Each in a school of its own (slug <marker>-<n>), swept whole after, and before the first. The year is in 2096, so every day of it lies ahead.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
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

const MARKER = 'probe-utkast-antagande';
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

function servicesOf(api: PrismaService) {
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const notifications = { childrenToName: async () => new Map(), recipientsForLessons: async () => [randomUUID()], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => 1 } as unknown as NotificationsService;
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
  const rowsOf = (masterLessonId: string) =>
    owner.calendarLesson.findMany({ where: { masterLessonId }, select: { id: true, teachers: { select: { role: true, teacherId: true } } }, orderBy: [{ date: 'asc' }, { id: 'asc' }] });
  const pendingOf = (s: School) => owner.publicationPendingRemoval.count({ where: { schoolId: s.schoolId } });
  /** A vikarie on one published row, as assigning one leaves it: the lead's row is replaced by the vikarie's. */
  const substitute = async (rowId: string, s: School, teacherId: string = s.secondTeacherId) => {
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: rowId, role: 'LEAD' } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: rowId, teacherId, role: 'SUBSTITUTE' } });
  };
  /** A second class, with a pupil. */
  const secondClass = async (s: School, key: string) => {
    const group = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-${key} 7B`, kind: 'CLASS', gradeLevel: 7 } });
    const pupil = await owner.user.create({
      data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: key, email: `elev-${MARKER}-${key}@probe.example.com`, studentGroupId: group.id },
    });
    const pupilUser: AuthenticatedUser = { authId: pupil.authId, userId: pupil.id, schoolId: s.schoolId, role: Role.STUDENT, hrRead: false, channel: 'OTHER' };
    return { groupId: group.id, pupilId: pupil.id, pupilUser };
  };
  /** What a pupil sees of one row, as the pupil: through row security. */
  const seenBy = (pupil: AuthenticatedUser, rowId: string) =>
    api.withRls(pupil, (tx) => tx.calendarLesson.findUnique({ where: { id: rowId }, select: { status: true } }));
  /**
   * What a regeneration, or a restore of a lesson that is not paired, does to a lesson of the draft: a new lesson with the same content and the audience asked for,
   * and the old one deleted (the trigger records its published rows for the next publication). Returns the new id.
   */
  const makeAgain = async (s: School, id: string, audience: { groupIds?: string[]; pupilIds?: string[]; at?: { startTime: Date; endTime: Date } }) => {
    const old = await owner.masterLesson.findUniqueOrThrow({ where: { id } });
    // The new lesson is laid and the old one taken away in ONE transaction: the lesson stands at the same time as its own twin for a moment, and the database judges the state at COMMIT (D1).
    const created = await owner.$transaction(async (tx) => {
      const made = await tx.masterLesson.create({
      data: {
        schoolId: old.schoolId,
        academicYearId: old.academicYearId,
        subjectId: old.subjectId,
        studentGroupId: old.studentGroupId,
        teacherId: old.teacherId,
        coTeacherId: old.coTeacherId,
        roomId: old.roomId,
        dayOfWeek: old.dayOfWeek,
        startTime: audience.at?.startTime ?? old.startTime,
        endTime: audience.at?.endTime ?? old.endTime,
        recurrence: old.recurrence,
        startDate: old.startDate,
        endDate: old.endDate,
        isLocked: old.isLocked,
        isParked: old.isParked,
        isGenerated: old.isGenerated,
        fromPlacement: old.fromPlacement,
        extraGroups: { create: (audience.groupIds ?? []).map((studentGroupId) => ({ studentGroupId })) },
        participants: { create: (audience.pupilIds ?? []).map((studentId) => ({ studentId })) },
      },
      });
      await tx.masterLesson.delete({ where: { id } });
      return made;
    });
    void s;
    return created.id;
  };
  const copiesOf = async (rowIds: string[]) => ({
    groups: (await owner.calendarLessonGroup.findMany({ where: { calendarLessonId: { in: rowIds } }, select: { studentGroupId: true } })).map((row) => row.studentGroupId),
    pupils: (await owner.calendarLessonStudent.findMany({ where: { calendarLessonId: { in: rowIds } }, select: { studentId: true } })).map((row) => row.studentId),
  });

  /** A pupil moved onto a row for the day (D7), as the door writes it: the move, from a lesson of the pupil's own class, and the arrival row that is the move's. */
  const moveOnto = async (s: School, rowId: string, from: { pupilId: string; groupId: string }) => {
    const target = await owner.calendarLesson.findUniqueOrThrow({ where: { id: rowId } });
    const sourceMaster = await owner.masterLesson.create({
      data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: from.groupId, teacherId: s.secondTeacherId, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00') },
    });
    const source = await owner.calendarLesson.create({
      data: { schoolId: s.schoolId, masterLessonId: sourceMaster.id, subjectId: s.subjectId, studentGroupId: from.groupId, date: target.date, startsAt: target.startsAt, endsAt: target.endsAt },
    });
    const move = await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: from.pupilId, fromLessonId: source.id, toLessonId: rowId } });
    await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: rowId, studentId: from.pupilId, moveId: move.id } });
    return move.id;
  };

  await sweep();
  try {
    // What "the same audience" means (g549). Three more cases, each of which a weaker comparison passes together with (ta)-(te):
    //   (tg) the same number of classes (or pupils) but another one is another audience: not adopted (a size-only comparison passes (ta)-(te));
    //   (th) two classes and two pupils given in another order are the same audience: adopted, vikarie and all (an ordered comparison fails);
    //   (ti) two classes of which only the second differs is another audience: not adopted (a comparison of the first only passes (ta)-(te)).
  /** A class with a pupil, under an id the test chooses, so that the order the comparison reads them in is not left to chance. */
  const classWithId = async (s: School, key: string, id: string) => {
    const group = await owner.studentGroup.create({ data: { id, schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-${key} ${id.slice(-2)}`, kind: 'CLASS', gradeLevel: 7 } });
    const pupil = await owner.user.create({
      data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: `${key}${id.slice(-2)}`, email: `elev-${id.slice(-2)}-${MARKER}-${key}@probe.example.com`, studentGroupId: group.id },
    });
    return { groupId: group.id, pupilId: pupil.id };
  };
  /** Ids that sort A < B < C, one set for each check (a class id is the table's own key, so two checks cannot share one). */
  const fixedIds = (check: number) => [1, 2, 3].map((rank) => `0000000${check}-0000-4000-8000-00000000000${rank}`) as [string, string, string];

    await check('(tg) another class, or another pupil, in the place of one the lesson had is another audience: not adopted, and the rows laid out again carry the new one', async () => {
      await inSchool('g', async (s, svc) => {
        const [idA, idB] = fixedIds(1);
        const x = await classWithId(s, 'g', idA);
        const y = await classWithId(s, 'g', idB);
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: x.groupId } });
        await owner.masterLessonStudent.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentId: x.pupilId } });
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const again = await makeAgain(s, s.wednesday, { groupIds: [y.groupId], pupilIds: [y.pupilId] });

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.adopted, 0, 'one class for another, one pupil for another: not the lesson the rows were made for');
        const rows = await rowsOf(again);
        const copies = await copiesOf(rows.map((row) => row.id));
        assert.deepEqual([...new Set(copies.groups)], [y.groupId]);
        assert.deepEqual([...new Set(copies.pupils)], [y.pupilId]);
        assert.equal(copies.groups.length, before.length);
      });
    });

    await check('(th) two classes and two pupils given in another order are the same audience: adopted, vikarie and all', async () => {
      await inSchool('h', async (s, svc) => {
        const [idA, idB] = fixedIds(2);
        const x = await classWithId(s, 'h', idA);
        const y = await classWithId(s, 'h', idB);
        for (const entry of [x, y]) {
          await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: entry.groupId } });
          await owner.masterLessonStudent.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentId: entry.pupilId } });
        }
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        await substitute(before[1]!.id, s);
        const again = await makeAgain(s, s.wednesday, { groupIds: [y.groupId, x.groupId], pupilIds: [y.pupilId, x.pupilId] });

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.adopted, before.length, 'every row is adopted');
        const rows = await rowsOf(again);
        assert.ok(rows.find((row) => row.id === before[1]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'with the vikarie');
      });
    });

    await check('(ti) two classes of which only the second differs is another audience: not adopted', async () => {
      await inSchool('i', async (s, svc) => {
        const [idA, idB, idC] = fixedIds(3);
        const x = await classWithId(s, 'i', idA);
        const y = await classWithId(s, 'i', idB);
        const z = await classWithId(s, 'i', idC);
        for (const entry of [x, y]) await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: entry.groupId } });
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const again = await makeAgain(s, s.wednesday, { groupIds: [x.groupId, z.groupId] });

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.adopted, 0, 'A and C is not A and B');
        const rows = await rowsOf(again);
        const copies = await copiesOf(rows.map((row) => row.id));
        assert.equal(copies.groups.filter((id) => id === z.groupId).length, before.length);
        assert.equal(copies.groups.filter((id) => id === y.groupId).length, 0);
      });
    });

    // A class that has been deleted since the lesson was published: the snapshot's extra classes still name it, the draft's lesson does not, and a lesson made again without it is the same
    // lesson (carryDraft leaves out of what the vanished lessons had the classes and pupils that are gone). Without that, every lesson that ever had a class that was deleted is told
    // as taken away and made new at its next remake (g628).
    await check('(tw) a lesson made again after one of its extra classes was deleted is the same lesson: nobody is told', async () => {
      await inSchool('w', async (s, svc) => {
        const home = await secondClass(s, 'w1');
        const gone = await secondClass(s, 'w2');
        const lesson = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: home.groupId, teacherId: s.teacherId, dayOfWeek: 2, startTime: time('09:00'), endTime: time('10:00'), extraGroups: { create: [{ studentGroupId: gone.groupId }] } },
        });
        await drafted(s, svc);
        await owner.studentGroup.delete({ where: { id: gone.groupId } });
        const was = await owner.masterLesson.findUniqueOrThrow({ where: { id: lesson.id } });
        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...copy } = was;
        await owner.masterLesson.delete({ where: { id: lesson.id } });
        await owner.masterLesson.create({ data: copy as never });
        const telling = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
        const publications = new (PublicationsService as unknown as new (...args: unknown[]) => PublicationsService)(
          api, new CalendarService(api), new TimplanCoverageService(api), new StaffingLoadService(api), telling, { notifyMasterTimetableChanged: () => undefined }, new ScheduleVersionsService(api, telling),
        );
        await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });
        await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        assert.deepEqual(await owner.notification.findMany({ where: { userId: home.pupilId, type: 'SCHEDULE_CHANGED' }, select: { id: true } }), [], 'the class of the lesson is told nothing');
      });
    });

    await check('(ta) a lesson made again with an extra class it had not is not adopted: its rows are taken and the lesson is laid out again with the class on every row', async () => {
      await inSchool('a', async (s, svc) => {
        const other = await secondClass(s, 'a');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        assert.ok(before.length > 20);
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });
        assert.equal(await pendingOf(s), before.length, 'the rows of the lesson that went are recorded');

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.adopted, 0, 'no row is adopted: the lesson is not the one they were made for');
        assert.equal(outcome.draft!.removed, before.length, 'they are taken');
        const rows = await rowsOf(again);
        assert.equal(rows.length, before.length, 'and the lesson is laid out again, one row for each');
        assert.ok(rows.every((row) => !before.some((old) => old.id === row.id)), 'new rows');
        const copies = await copiesOf(rows.map((row) => row.id));
        assert.equal(copies.groups.filter((id) => id === other.groupId).length, rows.length, 'and every one of them says that the class attends (before: 0 of ' + rows.length + ')');
        assert.equal(await pendingOf(s), 0, 'nothing is left recorded');
      });
    });

    await check('(tb) the same for a pupil named on the lesson', async () => {
      await inSchool('b', async (s, svc) => {
        const other = await secondClass(s, 'b');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const again = await makeAgain(s, s.wednesday, { pupilIds: [other.pupilId] });

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.adopted, 0);
        const rows = await rowsOf(again);
        assert.equal(rows.length, before.length);
        const copies = await copiesOf(rows.map((row) => row.id));
        assert.equal(copies.pupils.filter((id) => id === other.pupilId).length, rows.length, 'every row names the pupil (before: 0)');
      });
    });

    await check('(tc) a lesson made again without the extra class it had is not adopted either: the rows laid out again carry no copy of the class', async () => {
      await inSchool('c', async (s, svc) => {
        const other = await secondClass(s, 'c');
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: other.groupId } });
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        assert.equal((await copiesOf(before.map((row) => row.id))).groups.length, before.length, 'the published rows carry the class');
        const again = await makeAgain(s, s.wednesday, {});

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.adopted, 0);
        const rows = await rowsOf(again);
        assert.equal(rows.length, before.length);
        assert.deepEqual((await copiesOf(rows.map((row) => row.id))).groups, [], 'no row says that the class attends (before: all of them, for a class that no longer has the lesson)');
        assert.equal((await copiesOf(before.map((row) => row.id))).groups.length, 0, 'and the rows that did are gone');
      });
    });

    await check('(td) a lesson made again with the same extra class and the same pupil is adopted: the vikarie stays and so do the copies', async () => {
      await inSchool('d', async (s, svc) => {
        const other = await secondClass(s, 'd');
        await owner.masterLessonGroup.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentGroupId: other.groupId } });
        await owner.masterLessonStudent.create({ data: { schoolId: s.schoolId, masterLessonId: s.wednesday, studentId: other.pupilId } });
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        await substitute(before[3]!.id, s);
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId], pupilIds: [other.pupilId] });

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.adopted, before.length, 'every row is adopted by the lesson made again');
        assert.equal(outcome.draft!.removed, 0);
        const rows = await rowsOf(again);
        assert.deepEqual(rows.map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'the same rows');
        assert.ok(rows.find((row) => row.id === before[3]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'with the vikarie');
        const copies = await copiesOf(rows.map((row) => row.id));
        assert.equal(copies.groups.length, rows.length);
        assert.equal(copies.pupils.length, rows.length);
      });
    });

    await check('(te) a vikarie on a row of a lesson whose audience changed goes with the row, and the publication says so', async () => {
      await inSchool('e', async (s, svc) => {
        const other = await secondClass(s, 'e');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        await substitute(before[2]!.id, s);
        await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.gates.find((gate) => gate.code === 'PUB_DAY_OPS_LOST')?.count, 1, 'the vikarie that goes with the row is a finding, not a silent loss');
      });
    });

    await check('(tf) a pupil moved onto a row for the day (D7) is not part of the lesson\'s audience: a lesson made again with the same audience is adopted, the row with the move and its vikarie too', async () => {
      await inSchool('f', async (s, svc) => {
        const other = await secondClass(s, 'f');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        await substitute(before[4]!.id, s);
        const moveId = await moveOnto(s, before[4]!.id, other);
        const again = await makeAgain(s, s.wednesday, {});

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.draft!.adopted, before.length, 'every row is adopted, the one with the pupil moved onto it too (before: ' + (before.length - 1) + ')');
        assert.equal(outcome.draft!.removed, 0);
        const rows = await rowsOf(again);
        assert.ok(rows.some((row) => row.id === before[4]!.id), 'the row stays');
        assert.ok(rows.find((row) => row.id === before[4]!.id)!.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'), 'with the vikarie');
        assert.equal(await owner.lessonPupilMove.count({ where: { id: moveId } }), 1, 'and the move stays (before: it went with the row)');
      });
    });

    // What PUB_DAY_OPS_LOST counts, from the two sides of a move and by the answer of a question to the colleagues (g551): a pupil moved OFF a taken row is a lost move as one moved onto
    // it is, and a lesson of an open request that has been answered already is nothing lost.
    await check('(tj2) a pupil moved off a taken row is counted, and a lesson of a cover request that has been answered is not', async () => {
      await inSchool('j2', async (s, svc) => {
        const other = await secondClass(s, 'j2');
        await drafted(s, svc);
        const before = await rowsOf(s.monday);
        const target = await owner.calendarLesson.findUniqueOrThrow({ where: { id: before[1]!.id } });
        const pupil = await owner.user.create({
          data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'j2', email: `elev-j2-${MARKER}@probe.example.com`, studentGroupId: s.groupId },
        });
        const parallel = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: other.groupId, teacherId: s.secondTeacherId, dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') },
        });
        const parallelRow = await owner.calendarLesson.create({
          data: { schoolId: s.schoolId, masterLessonId: parallel.id, subjectId: s.subjectId, studentGroupId: other.groupId, date: target.date, startsAt: target.startsAt, endsAt: target.endsAt },
        });
        const move = await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: pupil.id, fromLessonId: target.id, toLessonId: parallelRow.id } });
        await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: parallelRow.id, studentId: pupil.id, moveId: move.id } });
        const absence = await owner.teacherAbsence.create({
          data: { schoolId: s.schoolId, userId: s.teacherId, startsAt: new Date('2096-09-01T00:00:00Z'), endsAt: new Date('2096-09-02T00:00:00Z') },
        });
        const request = await owner.coverRequest.create({ data: { schoolId: s.schoolId, status: 'OPEN', expiresAt: new Date('2096-12-31T00:00:00Z') } });
        await owner.coverRequestLesson.create({ data: { schoolId: s.schoolId, requestId: request.id, absenceId: absence.id, calendarLessonId: before[2]!.id, open: false } });
        // Another extra class than `other`: that class has its own lesson at this hour (the parallel one), and a class is held once at a time (D1, 20270331090000).
        const third = await secondClass(s, 'j2c');
        await makeAgain(s, s.monday, { groupIds: [third.groupId] });

        const outcome = await publishDraft(s, svc);
        const gate = outcome.gates.find((item) => item.code === 'PUB_DAY_OPS_LOST')!;
        assert.equal(gate?.count, 1, 'one row carried something: the one a pupil was moved off');
        assert.match(gate.items.find((item) => item.calendarLessonId === target.id)?.label ?? '', /elevflytt/);
        assert.equal(gate.items.some((item) => item.calendarLessonId === before[2]!.id), false, 'a lesson of an open request that has been answered is not named');
      });
    });

    await check('(tj3) a room changed for a day is judged against the room of the publication that was valid on that day, not the first one', async () => {
      await inSchool('j3', async (s, svc) => {
        const elsewhere = await owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-j3 sal 2`, capacity: 20 } });
        const other = await secondClass(s, 'j3');
        await drafted(s, svc);
        // The lesson changes room in the draft and is published for the second half of the year only: two publications, with the lesson in another room in each.
        await svc.masters.update(s.monday, { roomId: elsewhere.id }, s.admin);
        await svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, validFrom: '2097-01-05', validTo: '2097-06-11' }, s.admin);
        await makeAgain(s, s.monday, { groupIds: [other.groupId] });

        const outcome = await publishDraft(s, svc);
        assert.equal(outcome.gates.find((item) => item.code === 'PUB_DAY_OPS_LOST'), undefined, 'no row had a room of its own for a day: nothing is said (a room read from the first publication says it of every row of the second half)');
      });
    });

    // What a taken row carried (g549 L-1, E9 beslutet ~17:40): PUB_DAY_OPS_LOST says all of it, not only the vikarie, the note and the lesson's log.
    await check('(tj) the publication says everything that goes with the rows it takes: a changed room, a pupil moved there, a teacher\'s absence, an open cover request, a vikarie, a note', async () => {
      await inSchool('j', async (s, svc) => {
        const other = await secondClass(s, 'j');
        const elsewhere = await owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-j sal 2`, capacity: 20 } });
        await drafted(s, svc);
        const before = await rowsOf(s.monday);
        // One row each, so that each is counted once and by what it carries (the room of Monday is sal 1; the draft below makes the lesson again).
        await owner.calendarLesson.update({ where: { id: before[1]!.id }, data: { roomId: elsewhere.id } });
        const moveId = await moveOnto(s, before[2]!.id, other);
        const absence = await owner.teacherAbsence.create({
          data: { schoolId: s.schoolId, userId: s.teacherId, startsAt: new Date('2096-09-01T00:00:00Z'), endsAt: new Date('2096-09-02T00:00:00Z') },
        });
        await owner.teacherAbsenceCover.create({
          data: { schoolId: s.schoolId, absenceId: absence.id, calendarLessonId: before[3]!.id, absentTeacherId: s.teacherId, decision: 'CANCELLED' },
        });
        const request = await owner.coverRequest.create({ data: { schoolId: s.schoolId, status: 'OPEN', expiresAt: new Date('2096-12-31T00:00:00Z') } });
        await owner.coverRequestLesson.create({ data: { schoolId: s.schoolId, requestId: request.id, absenceId: absence.id, calendarLessonId: before[4]!.id, open: true } });
        await substitute(before[5]!.id, s);
        await owner.calendarLesson.update({ where: { id: before[6]!.id }, data: { note: 'Prov i dag' } });
        // A row that carried nothing: it is taken as well, and is not counted.
        await makeAgain(s, s.monday, { groupIds: [other.groupId] });

        const outcome = await publishDraft(s, svc);
        const gate = outcome.gates.find((item) => item.code === 'PUB_DAY_OPS_LOST')!;
        assert.equal(gate.count, 6, 'six rows carried something (before: the vikarie and the note, 2 of 6)');
        const labelOf = (rowId: string) => gate.items.find((item) => item.calendarLessonId === rowId)?.label ?? '';
        assert.match(labelOf(before[1]!.id), /ändrad sal/);
        assert.match(labelOf(before[2]!.id), /elevflytt/);
        assert.match(labelOf(before[3]!.id), /lärarfrånvaro/);
        assert.match(labelOf(before[4]!.id), /öppen vikariefråga/);
        assert.match(labelOf(before[5]!.id), /vikarie/);
        assert.match(labelOf(before[6]!.id), /anteckning/);
        assert.equal(gate.items.some((item) => item.calendarLessonId === before[7]!.id), false, 'and a row that carried nothing is not named');
        assert.equal(await owner.lessonPupilMove.count({ where: { id: moveId } }), 0, 'the move did go with the row, as the finding says');
      });
    });

    // No twin (g549 L-2, E9 beslutet ~17:40, and ~22:10): a row on the very time of a lesson made again is that lesson's row, and no second one is laid. What it carries depends
    // on what it is: a cancelled row ahead and without attendance is still cancelled and is given the lesson's participants; one with attendance keeps its own and is said.
    await check('(tk) a cancelled row is adopted by the lesson made again with another class and given its participants, still cancelled; a row with attendance keeps its own and is said', async () => {
      await inSchool('k', async (s, svc) => {
        const other = await secondClass(s, 'k');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const [cancelled, attended, ordinary] = [before[2]!, before[3]!, before[4]!];
        await owner.calendarLesson.update({ where: { id: cancelled.id }, data: { status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE', note: 'Sjuk' } });
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: attended.id, studentId: other.pupilId, status: 'PRESENT' } });
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });
        assert.equal(await seenBy(other.pupilUser, cancelled.id), null, 'before the publication the class that is to be given the lesson sees nothing of the row');

        const outcome = await publishDraft(s, svc);
        const startsAtOf = async (id: string) => (await owner.calendarLesson.findUniqueOrThrow({ where: { id }, select: { startsAt: true } })).startsAt;
        for (const row of [cancelled, attended]) {
          const at = await startsAtOf(row.id);
          assert.equal(await owner.calendarLesson.count({ where: { studentGroupId: s.groupId, startsAt: at } }), 1, 'one row on the time of the adopted row (before: two, the old and a new one)');
        }
        const rows = await rowsOf(again);
        assert.equal(rows.length, before.length, 'the lesson has one row for each of its days, the two among them');
        assert.ok(rows.some((row) => row.id === cancelled.id) && rows.some((row) => row.id === attended.id), 'the adopted rows are the lesson\'s rows now');
        assert.ok(!rows.some((row) => row.id === ordinary.id), 'a row that could be taken was taken, and laid out again');
        const adopted = await owner.calendarLesson.findUniqueOrThrow({ where: { id: cancelled.id }, select: { status: true, note: true, cancelCause: true } });
        assert.deepEqual([adopted.status, adopted.note, adopted.cancelCause], ['CANCELLED', 'Sjuk', 'TEACHER_UNAVAILABLE'], 'a cancellation is still a cancellation');
        assert.deepEqual((await copiesOf([cancelled.id])).groups, [other.groupId], 'the cancelled row has the lesson\'s participants now');
        assert.deepEqual((await copiesOf([attended.id])).groups, [], 'a row with attendance shows who was there: it keeps the participants it had');
        const finding = outcome.gates.find((gate) => gate.code === 'PUB_ROWS_KEPT')!;
        assert.equal(finding.count, 1, 'the publication counts only the row that has happened');
        assert.deepEqual(finding.items.map((item) => item.calendarLessonId), [attended.id], 'and it is the one with attendance');
        assert.equal(finding.severity, 'INFO');
        assert.equal(outcome.draft!.removed, before.length - 2);

        // As the pupil, through row security: the class the lesson was given sees the cancelled row (as cancelled), and when it is reinstated, as an ordinary lesson.
        assert.equal((await seenBy(other.pupilUser, cancelled.id))?.status, 'CANCELLED', 'the class sees the row, cancelled');
        assert.equal(await seenBy(other.pupilUser, attended.id), null, 'and not the row that has happened: it says who was there');
        await owner.calendarLesson.update({ where: { id: cancelled.id }, data: { status: 'SCHEDULED', cancelCause: null, note: null } });
        assert.equal((await seenBy(other.pupilUser, cancelled.id))?.status, 'SCHEDULED', 'reinstated, the class sees the lesson');
      });
    });

    await check('(tm) a cancelled row is given the classes and pupils the lesson names, and the ones it stops naming are taken off it', async () => {
      await inSchool('m', async (s, svc) => {
        const [one, two] = [await secondClass(s, 'm1'), await secondClass(s, 'm2')];
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const [first, second] = [before[2]!, before[3]!];
        for (const row of [first, second]) await owner.calendarLesson.update({ where: { id: row.id }, data: { status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' } });
        // The first row has a class and a pupil the lesson will not name; the second has none.
        await owner.calendarLessonGroup.create({ data: { schoolId: s.schoolId, calendarLessonId: first.id, studentGroupId: two.groupId } });
        await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: first.id, studentId: two.pupilId } });
        await makeAgain(s, s.wednesday, { groupIds: [one.groupId], pupilIds: [one.pupilId] });
        assert.equal((await seenBy(two.pupilUser, first.id))?.status, 'CANCELLED', 'before the publication the class the lesson no longer names sees the row');
        assert.equal(await seenBy(one.pupilUser, first.id), null, 'and the class it is to be given does not');

        await publishDraft(s, svc);
        const pupils = (rowId: string) => owner.calendarLessonStudent.findMany({ where: { calendarLessonId: rowId }, select: { studentId: true, moveId: true } });
        for (const row of [first, second]) {
          assert.deepEqual((await copiesOf([row.id])).groups, [one.groupId], 'the class the lesson names is on the row, and the one it does not name is off it');
          assert.deepEqual(await pupils(row.id), [{ studentId: one.pupilId, moveId: null }], 'and so is the pupil');
        }
        assert.equal((await seenBy(one.pupilUser, first.id))?.status, 'CANCELLED', 'the class the lesson names sees the row, cancelled');
        assert.equal(await seenBy(two.pupilUser, first.id), null, 'the class taken off does not see it');
        assert.equal((await owner.calendarLesson.findUniqueOrThrow({ where: { id: first.id }, select: { status: true } })).status, 'CANCELLED', 'and it is still cancelled');
      });
    });

    // A klasslärare's published move of one day's lesson (OCCASION_MOVE) hangs on the row and goes with it (ON DELETE SET NULL on the record): said by PUB_DAY_OPS_LOST like the rest (g551).
    await check('(tl) the publication says that a lesson a klasslärare moved for a day goes with the row it takes', async () => {
      await inSchool('l', async (s, svc) => {
        const other = await secondClass(s, 'l');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: before[3]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } });
        const later = { startsAt: new Date(row.startsAt.getTime() + 3 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 3 * 3600_000) };
        await owner.calendarLesson.update({ where: { id: row.id }, data: { ...later, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), later) } });
        await owner.classTeacherChange.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
            date: row.date, targetDate: row.date, targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x', baseSnapshot: {}, publishedAt: new Date(),
          },
        });
        await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });

        const outcome = await publishDraft(s, svc);
        const gate = outcome.gates.find((item) => item.code === 'PUB_DAY_OPS_LOST')!;
        assert.equal(gate?.count, 1, 'the one row that carried a klasslärare\'s move is counted (before: not at all)');
        assert.match(gate.items.find((item) => item.calendarLessonId === row.id)?.label ?? '', /flyttad lektion/);
      });
    });

    // A cancelled row a klasslärare had moved within its day is the lesson's row for the time it was moved from (g561 L-1): adopted there, given the participants, and no twin.
    await check('(to) a cancelled row a klasslärare moved within its day is adopted by the lesson made again, on the time it was moved from, and no second row is laid for the day', async () => {
      await inSchool('o', async (s, svc) => {
        const other = await secondClass(s, 'o');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: before[3]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } });
        const moved = { startsAt: new Date(row.startsAt.getTime() + 3 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 3 * 3600_000) };
        await owner.calendarLesson.update({ where: { id: row.id }, data: { ...moved, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), moved), status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' } });
        await owner.classTeacherChange.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
            date: row.date, targetDate: row.date, targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x',
            baseSnapshot: { startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }, publishedAt: new Date(),
          },
        });
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });

        await publishDraft(s, svc);
        const day = await owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date: row.date }, select: { id: true, masterLessonId: true, status: true, startsAt: true } });
        assert.deepEqual(day.map((item) => [item.id, item.masterLessonId, item.status]), [[row.id, again, 'CANCELLED']], 'one row for the lesson that day: the cancelled one, now the lesson made again\'s');
        assert.equal(day[0]!.startsAt.getTime(), moved.startsAt.getTime(), 'and it keeps the time it was moved to');
        assert.deepEqual((await copiesOf([row.id])).groups, [other.groupId], 'with the participants the lesson has now');
      });
    });

    // The columns on the row say where it was moved from, whoever moved it: no record of the move is needed beside it.
    await check('(tv) a cancelled row moved within its day, with no record of a change beside it, is adopted on the time it was moved from', async () => {
      await inSchool('v', async (s, svc) => {
        const other = await secondClass(s, 'v');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: before[3]!.id } });
        const moved = { startsAt: new Date(row.startsAt.getTime() + 3 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 3 * 3600_000) };
        await owner.calendarLesson.update({ where: { id: row.id }, data: { ...moved, ...movedFromAfter(row, moved), status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' } });
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });

        await publishDraft(s, svc);
        const day = await owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date: row.date }, select: { id: true, masterLessonId: true, status: true, startsAt: true, movedFromStartsAt: true } });
        assert.deepEqual(day.map((item) => [item.id, item.masterLessonId, item.status]), [[row.id, again, 'CANCELLED']], 'one row for the lesson that day: the cancelled one, now the lesson made again\'s');
        assert.deepEqual(
          [day[0]!.startsAt.toISOString(), day[0]!.movedFromStartsAt?.toISOString()],
          [moved.startsAt.toISOString(), row.startsAt.toISOString()],
          'it stands where it was moved to and still says where it stood',
        );
      });
    });

    // The same, when the lesson was made again on the time the occasion was moved TO (g627 L-2): nothing stands where it was moved from, so the row is the lesson's row for its own time.
    await check('(ts) a cancelled row a klasslärare moved within its day is adopted by the lesson made again on the time it was moved to, and no second row is laid beside it', async () => {
      await inSchool('s', async (s, svc) => {
        const other = await secondClass(s, 's');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: before[3]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } });
        const moved = { startsAt: new Date(row.startsAt.getTime() + 3 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 3 * 3600_000) };
        await owner.calendarLesson.update({ where: { id: row.id }, data: { ...moved, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), moved), status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' } });
        await owner.classTeacherChange.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
            date: row.date, targetDate: row.date, targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x',
            baseSnapshot: { startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }, publishedAt: new Date(),
          },
        });
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId], at: { startTime: time('13:00'), endTime: time('14:00') } });

        await publishDraft(s, svc);
        const day = await owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date: row.date }, select: { id: true, masterLessonId: true, status: true, startsAt: true } });
        assert.deepEqual(day.map((item) => [item.id, item.masterLessonId, item.status]), [[row.id, again, 'CANCELLED']], 'one row for the lesson that day: the cancelled one, now the lesson made again\'s, and no twin beside it');
        assert.equal(day[0]!.startsAt.getTime(), moved.startsAt.getTime(), 'and it keeps the time it was moved to');
        assert.deepEqual((await copiesOf([row.id])).groups, [other.groupId], 'with the participants the lesson has now');
      });
    });

    /** A row a klasslärare moved within its day (published OCCASION_MOVE, the snapshot is the time it was moved from) and then set to `status`. */
    const ts4MovedWithin = async (s: School, rowId: string, hours: number, status: 'CANCELLED' | 'COMPLETED' | 'SCHEDULED' = 'CANCELLED', publishedAt: Date = new Date()) => {
      const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: rowId }, select: { id: true, date: true, startsAt: true, endsAt: true } });
      const to = { startsAt: new Date(row.startsAt.getTime() + hours * 3600_000), endsAt: new Date(row.endsAt.getTime() + hours * 3600_000) };
      await owner.calendarLesson.update({ where: { id: row.id }, data: { ...to, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), to), status, ...(status === 'CANCELLED' ? { cancelCause: 'TEACHER_UNAVAILABLE' as const } : {}) } });
      await owner.classTeacherChange.create({
        data: {
          schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
          date: row.date, targetDate: row.date, targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x',
          baseSnapshot: { startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }, publishedAt,
        },
      });
      return { id: row.id, date: row.date, from: { startsAt: row.startsAt, endsAt: row.endsAt }, to };
    };
    /** A lesson made again (as makeAgain), with a day of the week and a clock of its own, and the old one deleted. */
    const ts4Remake = async (id: string, over: { groupIds?: string[]; dayOfWeek?: number; startTime?: Date; endTime?: Date; keep?: boolean } = {}) => {
      const old = await owner.masterLesson.findUniqueOrThrow({ where: { id } });
      // Laid and taken away in ONE transaction: the state at COMMIT is what the database judges (D1).
      const created = await owner.$transaction(async (tx) => {
      const made = await tx.masterLesson.create({
        data: {
          schoolId: old.schoolId, academicYearId: old.academicYearId, subjectId: old.subjectId, studentGroupId: old.studentGroupId, teacherId: old.teacherId, coTeacherId: old.coTeacherId,
          roomId: old.roomId, dayOfWeek: over.dayOfWeek ?? old.dayOfWeek, startTime: over.startTime ?? old.startTime, endTime: over.endTime ?? old.endTime, recurrence: old.recurrence,
          startDate: old.startDate, endDate: old.endDate, isLocked: old.isLocked, isParked: old.isParked, isGenerated: old.isGenerated, fromPlacement: old.fromPlacement,
          extraGroups: { create: (over.groupIds ?? []).map((studentGroupId) => ({ studentGroupId })) },
        },
      });
      if (!over.keep) await tx.masterLesson.delete({ where: { id } });
      return made;
      });
      return created.id;
    };
    const ts4DayOf = (s: School, date: Date) =>
      owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date }, select: { id: true, masterLessonId: true, status: true, startsAt: true }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }] });

    // PR text: "den gamla tiden går först". The row has no extra class; a lesson with another class stands on the time it was moved from (the lesson made again), and another lesson of the
    // class, with the row's own audience (none), stands on the time it was moved to.
    await check('(ts4) the lesson of another audience on the time the row was moved FROM goes before a lesson with the row\'s own audience on the time it was moved TO', async () => {
      await inSchool('a', async (s, svc) => {
        const other = await secondClass(s, 'a');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const moved = await ts4MovedWithin(s, before[3]!.id, 3);
        const fresh = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, teacherId: s.secondTeacherId, dayOfWeek: 3, startTime: time('13:00'), endTime: time('14:00') },
        });
        const again = await ts4Remake(s.wednesday, { groupIds: [other.groupId] });
        await publishDraft(s, svc);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: moved.id }, select: { masterLessonId: true } });
        const day = await ts4DayOf(s, moved.date);
        console.log('     (ts4) day:', JSON.stringify(day.map((item) => [item.startsAt.toISOString().slice(11, 16), item.status, item.masterLessonId === again ? 'again(10:00, other class)' : item.masterLessonId === fresh.id ? 'fresh(13:00)' : '?'])));
        assert.equal(row.masterLessonId, again, 'the row is the lesson made again\'s, the one that stands where the row was moved from');
      });
    });

    // Two lessons of the class and subject on one weekday, the later one's row moved into the time the earlier one's row was moved out of (both cancelled). On main the first is adopted
    // by the lesson made again and the second is left; the reserve makes the second claim the same lesson and day, and neither is adopted.
    await check('(ts6) a row moved into the time another row of the same subject and class was moved out of does not take the adoption of that row from it', async () => {
      await inSchool('f', async (s, svc) => {
        const lesson = (start: string, end: string) =>
          owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, teacherId: s.teacherId, dayOfWeek: 4, startTime: time(start), endTime: time(end) } });
        const early = await lesson('08:00', '09:00');
        const late = await lesson('10:00', '11:00');
        await drafted(s, svc);
        const earlyRows = await rowsOf(early.id);
        const lateRows = await rowsOf(late.id);
        const e = await ts4MovedWithin(s, earlyRows[3]!.id, 1); // 08:00 to 09:00
        const l = await ts4MovedWithin(s, lateRows[3]!.id, -2); // 10:00 to 08:00, the time the first row left
        assert.deepEqual(e.date, l.date);
        await owner.masterLesson.delete({ where: { id: late.id } });
        const again = await ts4Remake(early.id, {});
        await publishDraft(s, svc);
        const day = await ts4DayOf(s, e.date);
        console.log('     (ts6) day:', JSON.stringify(day.map((item) => [item.startsAt.toISOString().slice(11, 16), item.status, item.id === e.id ? 'e' : item.id === l.id ? 'l' : item.masterLessonId === again ? 'new row of again' : '?'])));
        assert.equal(day.length, 2, 'the two rows, and no row laid beside them');
        assert.equal((await owner.calendarLesson.findUniqueOrThrow({ where: { id: e.id }, select: { masterLessonId: true } })).masterLessonId, again, 'the first row is the lesson made again\'s, as on main');
      });
    });

    // A lesson a klasslärare moved to ANOTHER day is that week's lesson still: the next publication must not lay a second one on the day it was moved from.
    await check('(tp) a lesson a klasslärare moved to another day is not laid again on the day it was moved from, in Utkast or in Direkt', async () => {
      await inSchool('p', async (s, svc) => {
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const [first, second] = [before[3]!, before[5]!];
        const moveToThursday = async (rowId: string) => {
          const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: rowId }, select: { id: true, date: true, startsAt: true, endsAt: true } });
          const thursday = new Date(row.date.getTime() + 24 * 3600_000);
          // As the klasslärare's published move writes it: the record first (its date is the lesson's own, stamped by the trigger), then the row.
          await owner.classTeacherChange.create({
            data: {
              schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
              date: row.date, targetDate: thursday, targetStart: time('10:00'), targetEnd: time('11:00'), baseVersion: 'x',
              baseSnapshot: { startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }, publishedAt: new Date(),
            },
          });
          const at = { startsAt: new Date(row.startsAt.getTime() + 24 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 24 * 3600_000) };
          await owner.calendarLesson.update({ where: { id: row.id }, data: { date: thursday, ...at, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), at) } });
          return { wednesday: row.date, thursday };
        };
        const weekOf = async (days: { wednesday: Date; thursday: Date }) =>
          (await owner.calendarLesson.findMany({ where: { masterLessonId: s.wednesday, date: { in: [days.wednesday, days.thursday] } }, select: { date: true, status: true }, orderBy: { date: 'asc' } })).map(
            (row) => [row.date.toISOString().slice(0, 10), row.status],
          );

        const utkast = await moveToThursday(first.id);
        await publishDraft(s, svc);
        assert.deepEqual(await weekOf(utkast), [[utkast.thursday.toISOString().slice(0, 10), 'SCHEDULED']], 'Utkast: the week has the moved lesson and no second one on the Wednesday');

        await svc.drafts.switchMode('DIRECT', s.admin);
        const direct = await moveToThursday(second.id);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
        assert.deepEqual(await weekOf(direct), [[direct.thursday.toISOString().slice(0, 10), 'SCHEDULED']], 'Direkt: and so has a week of a school in Direkt');
      });
    });

    // The same, when the lesson is made again with another class and the moved row is cancelled: the row is that week's lesson of the lesson made again.
    await check('(tq) a cancelled row moved to another day is adopted by the lesson made again, and no lesson is laid on the day it was moved from', async () => {
      await inSchool('q', async (s, svc) => {
        const other = await secondClass(s, 'q');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: before[3]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } });
        const thursday = new Date(row.date.getTime() + 24 * 3600_000);
        await owner.classTeacherChange.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
            date: row.date, targetDate: thursday, targetStart: time('10:00'), targetEnd: time('11:00'), baseVersion: 'x',
            baseSnapshot: { startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }, publishedAt: new Date(),
          },
        });
        const at = { startsAt: new Date(row.startsAt.getTime() + 24 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 24 * 3600_000) };
        await owner.calendarLesson.update({
          where: { id: row.id },
          data: { date: thursday, ...at, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), at), status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' },
        });
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });
        await publishDraft(s, svc);
        const week = await owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date: { in: [row.date, thursday] } }, select: { id: true, masterLessonId: true, status: true }, orderBy: { date: 'asc' } });
        assert.deepEqual(week, [{ id: row.id, masterLessonId: again, status: 'CANCELLED' }], 'the week has the cancelled row alone, now the lesson made again\'s');
        assert.deepEqual((await copiesOf([row.id])).groups, [other.groupId]);
      });
    });

    // What (tp) does not reach (g628): a lesson moved and moved back, two lessons moved the same week, one moved to an earlier day and one to the next week, in Utkast and then in Direkt, and
    // a cancelled row moved twice and the lesson made again (the first move is the day it stands on, not the last).
    const moveRow = async (s: School, rowId: string, days: number, publishedAt: Date = new Date()) => {
      const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: rowId }, select: { id: true, date: true, startsAt: true, endsAt: true } });
      const target = new Date(row.date.getTime() + days * 24 * 3600_000);
      await owner.classTeacherChange.create({
        data: {
          schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
          date: row.date, targetDate: target, targetStart: time('10:00'), targetEnd: time('11:00'), baseVersion: 'x',
          baseSnapshot: { startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }, publishedAt,
        },
      });
      const at = { startsAt: new Date(row.startsAt.getTime() + days * 24 * 3600_000), endsAt: new Date(row.endsAt.getTime() + days * 24 * 3600_000) };
      await owner.calendarLesson.update({ where: { id: row.id }, data: { date: target, ...at, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), at) } });
    };
    const weeksWithTwo = async (masterId: string) => {
      const monday = (date: Date) => new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * 24 * 3600_000).toISOString().slice(0, 10);
      const perWeek = new Map<string, number>();
      for (const row of await owner.calendarLesson.findMany({ where: { masterLessonId: masterId }, select: { date: true } })) perWeek.set(monday(row.date), (perWeek.get(monday(row.date)) ?? 0) + 1);
      return [...perWeek.values()].filter((count) => count > 1).length;
    };
    await check('(tx) a lesson moved to another day and back, two moved the same week, one to an earlier day and one to the next week: none is laid again, in Utkast and in Direkt', async () => {
      await inSchool('x', async (s, svc) => {
        await drafted(s, svc);
        const wednesday = await rowsOf(s.wednesday);
        const monday = await rowsOf(s.monday);
        const counts = [wednesday.length, monday.length];
        await moveRow(s, wednesday[3]!.id, 1);
        await moveRow(s, wednesday[3]!.id, -1);
        await moveRow(s, wednesday[5]!.id, -1);
        await moveRow(s, wednesday[8]!.id, 6);
        await moveRow(s, monday[4]!.id, 1);
        await publishDraft(s, svc);
        assert.deepEqual([(await rowsOf(s.wednesday)).length, (await rowsOf(s.monday)).length], counts, 'Utkast: as many rows as before, each lesson of its week');
        assert.equal(await weeksWithTwo(s.wednesday), 1, 'and only the week the row was moved into has two');
        assert.equal(await weeksWithTwo(s.monday), 0);
        await svc.drafts.switchMode('DIRECT', s.admin);
        await moveRow(s, wednesday[10]!.id, 1);
        await moveRow(s, monday[7]!.id, 1);
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
        assert.deepEqual([(await rowsOf(s.wednesday)).length, (await rowsOf(s.monday)).length], counts, 'Direkt: and as many again');
        assert.equal(await weeksWithTwo(s.wednesday), 1);
        assert.equal(await weeksWithTwo(s.monday), 0);
      });
    });

    await check('(ty) a cancelled row moved twice is the lesson of the day it was first moved from: the lesson made again adopts it and no lesson is laid on that day', async () => {
      await inSchool('y', async (s, svc) => {
        const other = await secondClass(s, 'y');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const row = before[3]!.id;
        await moveRow(s, row, 1, new Date('2096-01-01T10:00:00.000Z'));
        await moveRow(s, row, 1, new Date('2096-01-02T10:00:00.000Z'));
        await owner.calendarLesson.update({ where: { id: row }, data: { status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' } });
        const first = await owner.calendarLesson.findUniqueOrThrow({ where: { id: row }, select: { date: true } });
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });
        await publishDraft(s, svc);
        const rows = await rowsOf(again);
        assert.equal(rows.length, before.length, 'as many rows as before: the cancelled one is the lesson\'s, adopted');
        assert.ok(rows.some((entry) => entry.id === row), 'the cancelled row belongs to the lesson made again');
        assert.equal(await weeksWithTwo(again), 0, `no second row in the week of ${first.date.toISOString().slice(0, 10)}`);
      });
    });

    /** A row a klasslärare moved within its day (published OCCASION_MOVE, the snapshot is the time it was moved from) and then set to `status`. */
    const ts2MovedWithin = async (s: School, rowId: string, hours: number, status: 'CANCELLED' | 'COMPLETED' | 'SCHEDULED' = 'CANCELLED', publishedAt: Date = new Date()) => {
      const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: rowId }, select: { id: true, date: true, startsAt: true, endsAt: true } });
      const to = { startsAt: new Date(row.startsAt.getTime() + hours * 3600_000), endsAt: new Date(row.endsAt.getTime() + hours * 3600_000) };
      await owner.calendarLesson.update({ where: { id: row.id }, data: { ...to, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), to), status, ...(status === 'CANCELLED' ? { cancelCause: 'TEACHER_UNAVAILABLE' as const } : {}) } });
      await owner.classTeacherChange.create({
        data: {
          schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
          date: row.date, targetDate: row.date, targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x',
          baseSnapshot: { startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }, publishedAt,
        },
      });
      return { id: row.id, date: row.date, from: { startsAt: row.startsAt, endsAt: row.endsAt }, to };
    };
    /** A lesson made again (as makeAgain), with a day of the week and a clock of its own, and the old one deleted. */
    const ts2Remake = async (id: string, over: { groupIds?: string[]; dayOfWeek?: number; startTime?: Date; endTime?: Date; keep?: boolean } = {}) => {
      const old = await owner.masterLesson.findUniqueOrThrow({ where: { id } });
      // Laid and taken away in ONE transaction: the state at COMMIT is what the database judges (D1).
      const created = await owner.$transaction(async (tx) => {
      const made = await tx.masterLesson.create({
        data: {
          schoolId: old.schoolId, academicYearId: old.academicYearId, subjectId: old.subjectId, studentGroupId: old.studentGroupId, teacherId: old.teacherId, coTeacherId: old.coTeacherId,
          roomId: old.roomId, dayOfWeek: over.dayOfWeek ?? old.dayOfWeek, startTime: over.startTime ?? old.startTime, endTime: over.endTime ?? old.endTime, recurrence: old.recurrence,
          startDate: old.startDate, endDate: old.endDate, isLocked: old.isLocked, isParked: old.isParked, isGenerated: old.isGenerated, fromPlacement: old.fromPlacement,
          extraGroups: { create: (over.groupIds ?? []).map((studentGroupId) => ({ studentGroupId })) },
        },
      });
      if (!over.keep) await tx.masterLesson.delete({ where: { id } });
      return made;
      });
      return created.id;
    };
    const ts2DayOf = (s: School, date: Date) =>
      owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date }, select: { id: true, masterLessonId: true, status: true, startsAt: true }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }] });

    // A lesson moved to another day, the lesson made again on that day: adopted there, and no lesson on either day beside it.
    await check('(ts2) a cancelled row moved to another day is adopted by the lesson made again on that day (the new weekday and clock), and no twin on either day', async () => {
      await inSchool('c', async (s, svc) => {
        const other = await secondClass(s, 'c');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: before[3]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } });
        const thursday = new Date(row.date.getTime() + 24 * 3600_000);
        await owner.classTeacherChange.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
            date: row.date, targetDate: thursday, targetStart: time('10:00'), targetEnd: time('11:00'), baseVersion: 'x',
            baseSnapshot: { startsAt: row.startsAt.toISOString(), endsAt: row.endsAt.toISOString() }, publishedAt: new Date(),
          },
        });
        const at = { startsAt: new Date(row.startsAt.getTime() + 24 * 3600_000), endsAt: new Date(row.endsAt.getTime() + 24 * 3600_000) };
        await owner.calendarLesson.update({
          where: { id: row.id },
          data: { date: thursday, ...at, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), at), status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' },
        });
        const again = await ts2Remake(s.wednesday, { groupIds: [other.groupId], dayOfWeek: 4 });
        await publishDraft(s, svc);
        const week = await owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date: { in: [row.date, thursday] } }, select: { id: true, masterLessonId: true, status: true }, orderBy: { date: 'asc' } });
        assert.deepEqual(week, [{ id: row.id, masterLessonId: again, status: 'CANCELLED' }], 'the week has the cancelled row alone, the lesson made again\'s (Thursdays)');
        assert.deepEqual((await copiesOf([row.id])).groups, [other.groupId]);
        assert.equal((await rowsOf(again)).length, before.length, 'and the lesson has one row for each of its days');
      });
    });

    // A held row (attendance) moved to the new time, with a pupil moved onto it for the day (D7), the lesson made again there with another class.
    await check('(ts3) a held row with attendance and a pupil\'s move for the day, moved within its day, is adopted by the lesson made again on the time it was moved to, and keeps all of it', async () => {
      await inSchool('d', async (s, svc) => {
        const other = await secondClass(s, 'd');
        const third = await secondClass(s, 'd3');
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const moved = await ts2MovedWithin(s, before[3]!.id, 3, 'COMPLETED', new Date());
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: moved.id, studentId: other.pupilId, status: 'PRESENT' } });
        const moveId = await moveOnto(s, moved.id, { pupilId: third.pupilId, groupId: third.groupId });
        const again = await ts2Remake(s.wednesday, { groupIds: [other.groupId], startTime: time('13:00'), endTime: time('14:00') });
        const outcome = await publishDraft(s, svc);
        assert.deepEqual((await ts2DayOf(s, moved.date)).map((item) => [item.id, item.masterLessonId, item.status]), [[moved.id, again, 'COMPLETED']], 'one row that day, the lesson made again\'s');
        assert.equal(await owner.attendanceRecord.count({ where: { calendarLessonId: moved.id } }), 1, 'attendance stays');
        assert.equal(await owner.lessonPupilMove.count({ where: { id: moveId } }), 1, 'the pupil\'s move stays');
        assert.equal(await owner.calendarLessonStudent.count({ where: { calendarLessonId: moved.id, moveId } }), 1, 'and the arrival on the row');
        assert.deepEqual((await copiesOf([moved.id])).groups, [], 'a held row keeps the participants it had');
        const kept = outcome.gates.find((gate) => gate.code === 'PUB_ROWS_KEPT');
        assert.deepEqual(kept?.items.map((item) => item.calendarLessonId), [moved.id], 'and is said as PUB_ROWS_KEPT');
      });
    });

    // The same sequence in Direkt (the lesson's time changed) and in Utkast (the lesson made again at the new time): one row for the day, the same, in both.
    await check('(ts5) Direkt and Utkast leave the same day for a cancelled row moved within its day when the lesson is put on the time it was moved to', async () => {
      const shape = async (s: School, date: Date) => (await ts2DayOf(s, date)).map((item) => [item.startsAt.toISOString().slice(11, 16), item.status]);
      let utkast: unknown;
      await inSchool('e1', async (s, svc) => {
        await drafted(s, svc);
        const before = await rowsOf(s.wednesday);
        const moved = await ts2MovedWithin(s, before[3]!.id, 3);
        await ts2Remake(s.wednesday, { startTime: time('13:00'), endTime: time('14:00') });
        await publishDraft(s, svc);
        utkast = await shape(s, moved.date);
      });
      let direkt: unknown;
      await inSchool('e2', async (s, svc) => {
        await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
        await svc.reach.acknowledge(s.admin);
        const before = await rowsOf(s.wednesday);
        const moved = await ts2MovedWithin(s, before[3]!.id, 3);
        await svc.masters.update(s.wednesday, { startTime: '13:00', endTime: '14:00' } as never, s.admin);
        direkt = await shape(s, moved.date);
      });
      console.log('     (ts5) Utkast:', JSON.stringify(utkast), ' Direkt:', JSON.stringify(direkt));
      assert.deepEqual(utkast, direkt);
      assert.equal((utkast as unknown[]).length, 1, 'one row for the day');
    });

    // The notices of a publication that made lessons again or took them away (g561 L-4; beslutet 2026-12-05): one to each person whose week changed, of the new lesson where there is
    // one, and nothing to those whose lesson was only made again under a new id. Through the real notification service: what each person was sent is read back.
    await check('(tr) after lessons are made again under new ids or removed, each pupil and guardian whose week changed gets one notice, and nobody else', async () => {
      await inSchool('r', async (s, svc) => {
        const [removedClass, sameClass] = [await secondClass(s, 'r1'), await secondClass(s, 'r2')];
        const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Sju', lastName: 'A', email: `sju-${MARKER}-r@probe.example.com`, studentGroupId: s.groupId } });
        const guardian = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'GUARDIAN', firstName: 'Vård', lastName: 'A', email: `vard-${MARKER}-r@probe.example.com` } });
        await owner.guardianStudent.create({ data: { schoolId: s.schoolId, guardianId: guardian.id, studentId: pupil.id } });
        const lessonFor = (studentGroupId: string, dayOfWeek: number, start: string, end: string) =>
          owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId, dayOfWeek, startTime: time(start), endTime: time(end) } });
        const gone = await lessonFor(removedClass.groupId, 2, '08:00', '09:00');
        const same = await lessonFor(sameClass.groupId, 4, '08:00', '09:00');
        await drafted(s, svc);
        await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });

        // 7A's Wednesday is made again an hour later and its Friday is removed; one class's only lesson is removed; another's is made again just as it was.
        const again = async (id: string, over: { startTime?: Date; endTime?: Date } = {}) => {
          const was = await owner.masterLesson.findUniqueOrThrow({ where: { id } });
          const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...copy } = was;
          await owner.masterLesson.delete({ where: { id } });
          await owner.masterLesson.create({ data: { ...copy, ...over } as never });
        };
        await again(s.wednesday, { startTime: time('11:00'), endTime: time('12:00') });
        await again(same.id);
        await owner.masterLesson.delete({ where: { id: s.friday } });
        await owner.masterLesson.delete({ where: { id: gone.id } });

        const telling = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
        const publications = new (PublicationsService as unknown as new (...args: unknown[]) => PublicationsService)(
          api, new CalendarService(api), new TimplanCoverageService(api), new StaffingLoadService(api), telling, { notifyMasterTimetableChanged: () => undefined }, new ScheduleVersionsService(api, telling),
        );
        await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        const sentTo = async (userId: string) =>
          (await owner.notification.findMany({ where: { userId, type: 'SCHEDULE_CHANGED' }, select: { meta: true } })).map((row) => {
            const meta = row.meta as { dayOfWeek: number; startTime: string };
            return `${meta.dayOfWeek} ${meta.startTime}`;
          });
        assert.deepEqual(await sentTo(pupil.id), ['3 11:00'], 'one notice, of the lesson made again: not one for each lesson, and not the removed one beside it');
        assert.deepEqual(await sentTo(guardian.id), ['3 11:00'], 'and the same to the guardian');
        assert.deepEqual(await sentTo(removedClass.pupilId), ['2 08:00'], 'a lesson that only went is said to those who had it');
        assert.deepEqual(await sentTo(sameClass.pupilId), [], 'a lesson made again just as it was says nothing');
      });
    });

    // The same lesson made again under a new id with another teacher or room: a change of either that keeps the lesson's id tells its class and their guardians (propagateTemplateChange
    // counts the rows it moved), so the same change under a new id, which every unlocked lesson gets after a Generera, tells them too (g628).
    await check('(tu) a lesson made again with another teacher or another room tells its class and guardians, as a change under its own id does; one made again just as it was does not', async () => {
      await inSchool('u', async (s, svc) => {
        const other = await secondClass(s, 'u');
        const guardian = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'GUARDIAN', firstName: 'Vård', lastName: 'U', email: `vard-${MARKER}-u@probe.example.com` } });
        await owner.guardianStudent.create({ data: { schoolId: s.schoolId, guardianId: guardian.id, studentId: other.pupilId } });
        const lessonFor = (dayOfWeek: number) =>
          owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: other.groupId, teacherId: s.teacherId, roomId: s.roomId, dayOfWeek, startTime: time('08:00'), endTime: time('09:00') } });
        const [byTeacher, byRoom, justAsItWas, byId] = [await lessonFor(2), await lessonFor(3), await lessonFor(4), await lessonFor(5)];
        await drafted(s, svc);
        const again = async (id: string, over: { teacherId?: string; roomId?: string | null } = {}) => {
          const was = await owner.masterLesson.findUniqueOrThrow({ where: { id } });
          const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...copy } = was;
          await owner.masterLesson.delete({ where: { id } });
          await owner.masterLesson.create({ data: { ...copy, ...over } as never });
        };
        const telling = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
        const publications = new (PublicationsService as unknown as new (...args: unknown[]) => PublicationsService)(
          api, new CalendarService(api), new TimplanCoverageService(api), new StaffingLoadService(api), telling, { notifyMasterTimetableChanged: () => undefined }, new ScheduleVersionsService(api, telling),
        );
        const sentTo = async (userId: string) =>
          (await owner.notification.findMany({ where: { userId, type: 'SCHEDULE_CHANGED' }, select: { meta: true } })).map((row) => (row.meta as { dayOfWeek: number }).dayOfWeek);
        const publishAndRead = async (): Promise<[number[], number[]]> => {
          await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });
          await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
          return [await sentTo(other.pupilId), await sentTo(guardian.id)];
        };
        // Under its own id, as the reference: the room, then the teacher.
        await owner.masterLesson.update({ where: { id: byId.id }, data: { roomId: null } });
        assert.deepEqual(await publishAndRead(), [[5], [5]], 'a room changed under its own id tells the class and the guardian');
        await owner.masterLesson.update({ where: { id: byId.id }, data: { teacherId: s.secondTeacherId } });
        assert.deepEqual(await publishAndRead(), [[5], [5]], 'and so does a teacher');
        // Under a new id.
        await again(byTeacher.id, { teacherId: s.secondTeacherId });
        assert.deepEqual(await publishAndRead(), [[2], [2]], 'another teacher under a new id');
        await again(byRoom.id, { roomId: null });
        assert.deepEqual(await publishAndRead(), [[3], [3]], 'another room under a new id');
        await again(justAsItWas.id);
        assert.deepEqual(await publishAndRead(), [[], []], 'just as it was: nothing');
      });
    });

    // The first published move's snapshot is where the lesson stands; a move back is no move (g627, on g561 L-1). A move to another day is (tq)'s since #628: the row is the lesson's on the day it was moved from.
    await check('(to2) a cancelled row moved twice within its day, and one moved and moved back, are adopted on the time of the first move\'s snapshot', async () => {
      const hour = 3600_000;
      const published = async (s: School, rowId: string, date: Date, snapshot: { startsAt: Date; endsAt: Date }, at: number) =>
        owner.classTeacherChange.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: rowId, date, targetDate: date,
            targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x', baseSnapshot: { startsAt: snapshot.startsAt.toISOString(), endsAt: snapshot.endsAt.toISOString() }, publishedAt: new Date(at),
          },
        });
      const shifted = (row: { startsAt: Date; endsAt: Date }, hours: number) => ({ startsAt: new Date(row.startsAt.getTime() + hours * hour), endsAt: new Date(row.endsAt.getTime() + hours * hour) });
      const cancelled = { status: 'CANCELLED' as const, cancelCause: 'TEACHER_UNAVAILABLE' as const };
      // (a) A to B to C: the lesson stands on A, and the row is its row there.
      await inSchool('o2', async (s, svc) => {
        const other = await secondClass(s, 'o2');
        await drafted(s, svc);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: (await rowsOf(s.wednesday))[3]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } });
        const onB = shifted(row, 3);
        const onC = shifted(row, 5);
        await owner.calendarLesson.update({ where: { id: row.id }, data: { ...onC, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), onC), ...cancelled } });
        await published(s, row.id, row.date, row, Date.now() - 2000);
        await published(s, row.id, row.date, onB, Date.now() - 1000);
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });
        await publishDraft(s, svc);
        const day = await owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date: row.date }, select: { id: true, masterLessonId: true, status: true, startsAt: true } });
        assert.deepEqual(day.map((item) => [item.id, item.masterLessonId, item.status]), [[row.id, again, 'CANCELLED']], 'moved twice: one row for the lesson that day, the cancelled one');
        assert.equal(day[0]!.startsAt.getTime(), onC.startsAt.getTime(), 'and it keeps the time it was moved to last');
      });
      // (b) A to B and back to A: the lesson stands where it stood, and no row is laid beside it.
      await inSchool('o3', async (s, svc) => {
        const other = await secondClass(s, 'o3');
        await drafted(s, svc);
        const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: (await rowsOf(s.wednesday))[3]!.id }, select: { id: true, date: true, startsAt: true, endsAt: true } });
        await owner.calendarLesson.update({ where: { id: row.id }, data: cancelled });
        await published(s, row.id, row.date, row, Date.now() - 2000);
        await published(s, row.id, row.date, shifted(row, 3), Date.now() - 1000);
        const again = await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });
        await publishDraft(s, svc);
        const day = await owner.calendarLesson.findMany({ where: { studentGroupId: s.groupId, date: row.date }, select: { id: true, masterLessonId: true, status: true, startsAt: true } });
        assert.deepEqual(day.map((item) => [item.id, item.masterLessonId, item.status]), [[row.id, again, 'CANCELLED']], 'moved and moved back: one row for the lesson that day');
        assert.equal(day[0]!.startsAt.getTime(), row.startsAt.getTime());
      });
    });

    // A statement of the publication that fails fails with ITS error. The planner setting around the adoption and the rewrite of the copies was put back in a `finally`, and a
    // statement that fails has aborted the transaction: the restoring statement is refused with 25P02 and replaces the error (a deadlock, 40P01, is a 409 "försök igen" and
    // became a 500; g556 M-1 took the `finally` out of the adoption). A trigger that refuses stands in for the deadlock.
    await check('(tn) a statement of the adoption or of the copies that fails fails with its own error, not with "the transaction is aborted"', async () => {
      await owner.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION public.tn_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'tn refuses this write' USING ERRCODE = '40P01'; END $$`);
      try {
        for (const where of ['copies', 'adoption'] as const) {
          await inSchool(`n-${where}`, async (s, svc) => {
            const other = await secondClass(s, `n-${where}`);
            await drafted(s, svc);
            const rows = await rowsOf(s.wednesday);
            await owner.calendarLesson.update({ where: { id: rows[3]!.id }, data: { status: 'CANCELLED', cancelCause: 'MANUAL', note: 'tn-refuse' } });
            await makeAgain(s, s.wednesday, { groupIds: [other.groupId] });
            await owner.$executeRawUnsafe(
              where === 'copies'
                ? `CREATE TRIGGER tn_refuse BEFORE INSERT ON "CalendarLessonGroups" FOR EACH ROW WHEN (NEW."studentGroupId" = '${other.groupId}') EXECUTE FUNCTION public.tn_refuse()`
                : `CREATE TRIGGER tn_refuse BEFORE UPDATE OF "masterLessonId" ON "CalendarLessons" FOR EACH ROW WHEN (NEW."note" = 'tn-refuse') EXECUTE FUNCTION public.tn_refuse()`,
            );
            let caught: unknown = null;
            try {
              await publishDraft(s, svc);
            } catch (error) {
              caught = error;
            } finally {
              await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS tn_refuse ON "CalendarLessonGroups"`);
              await owner.$executeRawUnsafe(`DROP TRIGGER IF EXISTS tn_refuse ON "CalendarLessons"`);
            }
            assert.ok(caught, 'the publication fails');
            const text = String((caught as Error).message);
            assert.doesNotMatch(text, /25P02|current transaction is aborted/i, `${where}: the statement's own error is what the caller is told: ${text.slice(0, 200)}`);
            assert.match(text, /tn refuses this write|40P01|deadlock/i);
          });
        }
      } finally {
        await owner.$executeRawUnsafe(`DROP FUNCTION IF EXISTS public.tn_refuse()`);
      }
    });

    // What lies outside the days a publication covers changes nobody's week by it (g628): a lesson that ended before them and is taken out of the draft, or one that begins after them
    // and is put into it, is not told to the class, while one that ends inside them is.
    await check('(tv) a lesson that ended before the days of the publication, or that begins after them, tells nobody when it is taken away or put in', async () => {
      await inSchool('v', async (s, svc) => {
        const other = await secondClass(s, 'v');
        const lessonFor = (dayOfWeek: number, extra: Record<string, unknown> = {}) =>
          owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: other.groupId, teacherId: s.teacherId, dayOfWeek, startTime: time('09:00'), endTime: time('10:00'), ...extra } });
        const course = await lessonFor(2, { startDate: new Date('2096-08-13'), endDate: new Date('2096-09-10') });
        const inside = await lessonFor(3, { startDate: new Date('2096-08-13'), endDate: new Date('2096-10-15') });
        const plain = await lessonFor(4);
        await drafted(s, svc);
        const telling = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
        const publications = new (PublicationsService as unknown as new (...args: unknown[]) => PublicationsService)(
          api, new CalendarService(api), new TimplanCoverageService(api), new StaffingLoadService(api), telling, { notifyMasterTimetableChanged: () => undefined }, new ScheduleVersionsService(api, telling),
        );
        const told = async (window: { validFrom: string; validTo?: string }) => {
          await owner.notification.deleteMany({ where: { schoolId: s.schoolId } });
          await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, ...window } as never, s.admin);
          return (await owner.notification.findMany({ where: { userId: other.pupilId, type: 'SCHEDULE_CHANGED' }, select: { meta: true } })).map((row) => (row.meta as { dayOfWeek: number }).dayOfWeek);
        };
        await owner.masterLesson.delete({ where: { id: course.id } });
        assert.deepEqual(await told({ validFrom: '2096-10-01' }), [], 'the course ended on 10 September: nothing changes from 1 October');
        await owner.masterLesson.delete({ where: { id: inside.id } });
        assert.deepEqual(await told({ validFrom: '2096-10-01' }), [3], 'one that ends on 15 October does: the class has it for two weeks');
        // A lesson that begins after the days: not the one the notice names, though it is the only new one.
        await owner.masterLesson.delete({ where: { id: plain.id } });
        await lessonFor(5, { startDate: new Date('2097-01-10') });
        assert.deepEqual(await told({ validFrom: '2096-10-16', validTo: '2096-12-20' }), [4], 'the one that went, not the one that begins in January');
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
  console.log('\nutkast-antagande probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
