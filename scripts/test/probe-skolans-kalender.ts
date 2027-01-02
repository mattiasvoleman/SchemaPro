/**
 * Skolans kalender (P4): a whole calendar of lov written in one call, against a real database, as the API role under row
 * security, through the real SchoolBreaksService.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-skolans-kalender.ts
 *
 * The jest spec holds the rules with the database faked; this is what the adapter and the policies make of them: the
 * DATE columns the rows are written to, the `count` and the `deleteMany` that must agree on a lesson, the lesson a
 * lov leaves (one that is cancelled, one that has begun), the transaction that is all or nothing, and the table's own
 * policy that refuses a teacher. In a school of its own (<tag>-kalender), removed whole before and after.
 *
 *   (ka) THE DRY RUN COUNTS WHAT THE WRITE THEN TAKES, TO THE LESSON, and writes nothing: a whole-school week over
 *        four lessons, one of them cancelled and one that had begun, takes the other two; the dry run said two and
 *        left all lessons and no lov, and the write says two, makes the lov and leaves the other two;
 *   (kb) A LIST WITH ONE ROW OUTSIDE THE LÄSÅR WRITES NONE, and names the row: the first row, good, is not there after;
 *   (kc) THE SAME LIST AGAIN IS UNCHANGED: no lov made twice, no lesson taken (a lesson put back into the lov meanwhile
 *        is the proof: it stays);
 *   (kd) A WEEK FOR SOME ÅRSKURSER takes the lessons of those groups and not the others, counted the same way;
 *   (ke) A ROW WITH AN ID MOVES THAT LOV, and the lessons of its new days go; an id of another school's lov is a 404;
 *   (kf) A TEACHER IS REFUSED BY THE TABLE: nothing is written, and the dry run for them counts nothing either.
 *   (kh) EVERY ADMINISTRATOR PROFILE THAT MAY SAVE A LOV (full, rektor, schemaläggare) takes everything a closed day
 *        holds under its own row rules: the lessons with their cover decisions and request lines, lunch, rast and the
 *        rastvakt decision; the question to colleagues is closed, and the vikarie and the colleague are told;
 *   (ki) AN EXPEDITION AND A LÄSARE are refused, and nothing is taken;
 *   (kj) A PUBLICATION AT THE SAME TIME LEAVES NO LESSON ON THE DAY, whichever of the two goes first: the lov waits
 *        for a publication that has the lock, and a publication waits for the lov and then reads it.
 *   (kk) A LESSON SOMEBODY ELSE HOLDS costs five seconds and not the transaction: the write answers 409
 *        WRITE_CONFLICT with nothing saved and nothing taken. A VIKARIE'S ROW SOMEBODY HOLDS costs the notices alone;
 *   (kl) A REGISTER SAVED WHILE THE LOV TAKES THE LESSON is waited for and then refuses the write (409
 *        WRITE_CONFLICT): the register is never deleted with its lesson.
 *   (km) A LOV TAKEN BACK FILLS ITS DAYS AGAIN, AND EACH PERSON IS TOLD ONCE: the pupil, the guardian and the teacher
 *        get one notice for the closing and one for the opening; the preview counts what the removal then does, and
 *        writes nothing; the fill is logged as a refill;
 *   (kn) NARROWED, MOVED OR ASKED NOT TO: a narrowed lov fills the day it let go and no other; fill=false and
 *        notify=false leave the day empty and tell nobody;
 *   (ko) A DAY THAT HAS BEGUN, A DAY NOTHING WAS PUBLISHED FOR AND A RUNNING HANDOVER are left, each said;
 *   (kp) A RECIPIENT'S ROW THAT SOMEBODY HOLDS costs the notices, not the save;
 *   (kq) IN UTKAST the days are filled from what is published, never from the draft;
 *   (kr) A RASTVAKTSPASS DECIDED WHILE A LOV IS SAVED waits for it and is read with it: no decision is left on the closed day;
 *   (ks) A COLLEAGUE'S YES WHILE A LOV EMPTIES THE QUESTION waits for it and is told the question has ended.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { CoverRequestsService } from '../../src/cover/cover-requests.service';
import { CoverService } from '../../src/cover/cover.service';
import { SupervisionCoverService } from '../../src/cover/supervision-cover.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { SchoolBreaksService } from '../../src/resources/school-breaks.service';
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

const TZ = 'Europe/Stockholm';
const day = (iso: string, by: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);

async function rejection(body: () => Promise<unknown>): Promise<{ status?: number; message: string }> {
  try {
    await body();
  } catch (error) {
    const status = (error as { getStatus?: () => number }).getStatus?.();
    return { ...(status === undefined ? {} : { status }), message: error instanceof Error ? error.message : String(error) };
  }
  throw new Error('Expected a refusal, got an answer.');
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const slug = `${randomUUID().slice(0, 8)}-kalender`;
  const sweep = () => owner.$executeRaw`DELETE FROM "Schools" WHERE slug LIKE '%-kalender'`;
  await sweep();
  try {
    await checks(owner, api, slug);
  } finally {
    await sweep().catch((error) => console.error('cleanup:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nskolans-kalender probe passed.');
}

async function checks(owner: PrismaClient, api: PrismaService, slug: string): Promise<void> {
  const local = async (iso: string, hhmm: string): Promise<Date> => {
    const [row] = await owner.$queryRaw<Array<{ t: Date }>>`SELECT (${iso}::date + ${hhmm}::time) AT TIME ZONE ${TZ} AS t`;
    return row!.t;
  };
  const school = await owner.school.create({ data: { name: 'Kalenderprob', slug, timezone: TZ } });
  const s = school.id;
  const [{ today }] = await owner.$queryRaw<Array<{ today: Date }>>`SELECT (now() AT TIME ZONE ${TZ})::date AS today`;
  const todayIso = today!.toISOString().slice(0, 10);
  const year = await owner.academicYear.create({
    data: { schoolId: s, name: 'Kalender', startDate: new Date(`${day(todayIso, -100)}T00:00:00Z`), endDate: new Date(`${day(todayIso, 200)}T00:00:00Z`), isActive: true, gradeNumbering: 'NIOARIG' },
  });
  const klass = (name: string, gradeLevel: number) => owner.studentGroup.create({ data: { schoolId: s, academicYearId: year.id, name, kind: 'CLASS', gradeLevel } });
  const [g7, g9] = [await klass('7A', 7), await klass('9A', 9)];
  const subject = await owner.subject.create({ data: { schoolId: s, name: 'Matematik' } });
  const person = (role: 'SCHOOL_ADMIN' | 'TEACHER', key: string) =>
    owner.user.create({ data: { schoolId: s, authId: randomUUID(), role, firstName: key, lastName: 'Probe', email: `${key}@${slug}.test`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
  const [admin, teacher] = [await person('SCHOOL_ADMIN', 'admin'), await person('TEACHER', 'teacher')];
  const as = (user: { id: string; authId: string }, role: Role): AuthenticatedUser => ({
    authId: user.authId, role, userId: user.id, schoolId: s, ...(role === Role.SCHOOL_ADMIN ? { adminProfile: 'FULL' as const } : {}),
  });
  const asAdmin = as(admin, Role.SCHOOL_ADMIN);
  const asTeacher = as(teacher, Role.TEACHER);
  const service = new SchoolBreaksService(api);

  // The week the probe closes starts today, so that a lesson that has begun (00:00 today) is one of its days.
  const D = todayIso;
  const lesson = async (group: string, iso: string, extra: { status?: 'SCHEDULED' | 'CANCELLED'; begun?: boolean } = {}) =>
    owner.calendarLesson.create({
      data: {
        schoolId: s,
        subjectId: subject.id,
        studentGroupId: group,
        date: new Date(`${iso}T00:00:00Z`),
        startsAt: await local(iso, extra.begun ? '00:00' : '09:00'),
        endsAt: await local(iso, extra.begun ? '00:30' : '09:45'),
        ...(extra.status ? { status: extra.status } : {}),
      },
    });
  const lessonCount = () => owner.calendarLesson.count({ where: { schoolId: s } });
  const breakCount = () => owner.schoolBreak.count({ where: { schoolId: s } });
  const week = { name: 'Vecka X', startDate: D, endDate: day(D, 4) };

  await check('(ka) the dry run counts what the write then takes, to the lesson, and writes nothing', async () => {
    await lesson(g7.id, day(D, 1));
    await lesson(g9.id, day(D, 2));
    await lesson(g7.id, day(D, 3), { status: 'CANCELLED' });
    await lesson(g7.id, D, { begun: true });
    const before = await lessonCount();
    assert.equal(before, 4);
    const counted = await service.applyCalendar({ academicYearId: year.id, breaks: [week], dryRun: true }, asAdmin);
    assert.deepEqual([counted.dryRun, counted.created, counted.removedCalendarLessons, counted.items[0]!.id], [true, 1, 2, null]);
    assert.equal(await lessonCount(), before, 'the dry run took no lesson');
    assert.equal(await breakCount(), 0, 'the dry run made no lov');
    const written = await service.applyCalendar({ academicYearId: year.id, breaks: [week] }, asAdmin);
    assert.deepEqual([written.dryRun, written.created, written.removedCalendarLessons], [false, 1, 2]);
    assert.equal(await lessonCount(), 2, 'the cancelled lesson and the one that had begun are the ones left');
    assert.equal(await breakCount(), 1);
    const [row] = await owner.schoolBreak.findMany({ where: { schoolId: s } });
    assert.equal(row!.startDate.toISOString().slice(0, 10), D);
    assert.equal(row!.endDate.toISOString().slice(0, 10), day(D, 4));
  });

  await check('(kb) a list with one row outside the läsår writes none, and names the row', async () => {
    const lovBefore = await breakCount();
    const refusal = await rejection(() =>
      service.applyCalendar(
        { academicYearId: year.id, breaks: [{ name: 'Bra', startDate: day(D, 30), endDate: day(D, 31) }, { name: 'Efter året', startDate: day(todayIso, 150), endDate: day(todayIso, 400) }] },
        asAdmin,
      ),
    );
    assert.equal(refusal.status, 400);
    assert.match(refusal.message, /breaks\[1\]: endDate must fall inside the academic year/);
    assert.equal(await breakCount(), lovBefore, 'the first row, which was fine, is not there either');
  });

  await check('(kc) the same list again is unchanged: no lov made twice, and a lesson put back is not taken', async () => {
    const back = await lesson(g7.id, day(D, 2));
    const again = await service.applyCalendar({ academicYearId: year.id, breaks: [week, { ...week, name: 'VECKA X' }] }, asAdmin);
    assert.deepEqual([again.created, again.updated, again.unchanged, again.removedCalendarLessons], [0, 0, 2, 0]);
    assert.equal(await breakCount(), 1);
    assert.ok(await owner.calendarLesson.findUnique({ where: { id: back.id } }), 'the lesson stays: nothing was written, so nothing is taken');
    await owner.calendarLesson.delete({ where: { id: back.id } });
  });

  await check('(kd) a week for some årskurser takes the lessons of those groups, counted the same way', async () => {
    const start = day(D, 14);
    await lesson(g7.id, day(start, 1));
    await lesson(g9.id, day(start, 1));
    await lesson(g9.id, day(start, 2));
    const prao = { name: 'Prao åk 9', startDate: start, endDate: day(start, 4), minGradeLevel: 9, maxGradeLevel: 9 };
    const counted = await service.applyCalendar({ academicYearId: year.id, breaks: [prao], dryRun: true }, asAdmin);
    assert.equal(counted.removedCalendarLessons, 2);
    const written = await service.applyCalendar({ academicYearId: year.id, breaks: [prao] }, asAdmin);
    assert.equal(written.removedCalendarLessons, 2);
    const left = await owner.calendarLesson.findMany({ where: { schoolId: s, date: { gte: new Date(`${start}T00:00:00Z`) } } });
    assert.deepEqual(left.map((row) => row.studentGroupId), [g7.id]);
  });

  await check('(ke) a row with an id moves that lov and takes the lessons of its new days; an id that is not the year\'s is a 404', async () => {
    const [row] = await owner.schoolBreak.findMany({ where: { schoolId: s, name: 'Vecka X' } });
    const moved = { id: row!.id, name: 'Vecka X', startDate: day(D, 20), endDate: day(D, 24) };
    await lesson(g7.id, day(D, 21));
    const result = await service.applyCalendar({ academicYearId: year.id, breaks: [moved] }, asAdmin);
    assert.deepEqual([result.updated, result.created, result.removedCalendarLessons], [1, 0, 1]);
    const after = await owner.schoolBreak.findUniqueOrThrow({ where: { id: row!.id } });
    assert.equal(after.startDate.toISOString().slice(0, 10), day(D, 20));
    const missing = await rejection(() => service.applyCalendar({ academicYearId: year.id, breaks: [{ ...moved, id: randomUUID() }] }, asAdmin));
    assert.equal(missing.status, 404);
  });

  await check('(kf) a teacher is refused by the table: nothing is written, and the count says nothing about lessons', async () => {
    const lovBefore = await breakCount();
    await lesson(g7.id, day(D, 41));
    const refusal = await rejection(() => service.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Lärarens lov', startDate: day(D, 40), endDate: day(D, 44) }] }, asTeacher));
    assert.ok(refusal.message.length > 0);
    assert.equal(await breakCount(), lovBefore);
    assert.ok((await lessonCount()) >= 1);
    const counted = await service.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Lärarens lov', startDate: day(D, 40), endDate: day(D, 44) }], dryRun: true }, asTeacher);
    assert.equal(counted.created, 1, 'the count is a read: it is not a promise the write will go');
  });

  await check('(kg) a dry run against the year of another school is refused as the write is, and not counted (g498 L-6)', async () => {
    // An administrator of another school: the year is not theirs, so a read finds no row (RLS), where a teacher of this school finds it and is only not allowed to lock it (kf).
    const stranger = await owner.school.create({ data: { name: 'Kalenderprob 2', slug: `${randomUUID().slice(0, 8)}-kalender`, timezone: TZ } });
    const outsider = await owner.user.create({ data: { schoolId: stranger.id, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'outsider', lastName: 'Probe', email: `outsider@${slug}.test`, adminProfile: 'FULL' } });
    const asOutsider: AuthenticatedUser = { authId: outsider.authId, role: Role.SCHOOL_ADMIN, userId: outsider.id, schoolId: stranger.id, adminProfile: 'FULL' as const };
    const lovBefore = await breakCount();
    await lesson(g7.id, day(D, 51));
    const ask = (dryRun: boolean) =>
      rejection(() => service.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Främmande lov', startDate: day(D, 50), endDate: day(D, 52) }], dryRun }, asOutsider));
    const written = await ask(false);
    const dry = await ask(true);
    assert.equal(written.status, 409);
    assert.deepEqual([dry.status, dry.message], [written.status, written.message]);
    assert.equal(await breakCount(), lovBefore);
  });

  // ---------------------------------------------------------------------------
  // What a closed day holds, and who may close it.
  // ---------------------------------------------------------------------------

  const notices = new NotificationsService(api, new NotificationDeliveryService(api));
  const telling = new SchoolBreaksService(api, notices);
  /** The first Monday from `offset` days on: a pass is decided on its weekday. */
  const monday = (offset: number): string => {
    let iso = day(D, offset);
    while (new Date(`${iso}T12:00:00Z`).getUTCDay() !== 1) iso = day(iso, 1);
    return iso;
  };
  const profiles = new Map<string, AuthenticatedUser>();
  const profileAdmin = async (adminProfile: 'FULL' | 'REKTOR' | 'SCHEMALAGGARE' | 'EXPEDITION' | 'LASARE'): Promise<AuthenticatedUser> => {
    const known = profiles.get(adminProfile);
    if (known) return known;
    const row = await owner.user.create({
      data: { schoolId: s, authId: randomUUID(), role: 'SCHOOL_ADMIN', adminProfile, firstName: adminProfile, lastName: 'Probe', email: `${adminProfile.toLowerCase()}-p@${slug}.test` },
    });
    const made: AuthenticatedUser = { authId: row.authId, role: Role.SCHOOL_ADMIN, userId: row.id, schoolId: s, adminProfile };
    profiles.set(adminProfile, made);
    return made;
  };
  const [absent, substitute, colleague] = [await person('TEACHER', 'franvarande'), await person('TEACHER', 'vikarie'), await person('TEACHER', 'kollega')];
  const area = await owner.supervisionArea.create({ data: { schoolId: s, name: 'Gården' } });
  const shift = await owner.supervisionShift.create({
    data: { schoolId: s, academicYearId: year.id, areaId: area.id, userId: absent.id, dayOfWeek: 1, startTime: new Date('1970-01-01T10:00:00Z'), endTime: new Date('1970-01-01T10:20:00Z') },
  });

  /** A day with everything a lov takes: two lessons (one covered, one asked about), lunch, rast and a decided pass. */
  const furnish = async (iso: string, sender?: string) => {
    const absence = await owner.teacherAbsence.create({ data: { schoolId: s, userId: absent.id, startsAt: await local(iso, '00:00'), endsAt: await local(iso, '23:59') } });
    const covered = await lesson(g7.id, iso);
    const asked = await lesson(g7.id, iso);
    await owner.calendarLessonTeacher.create({ data: { schoolId: s, calendarLessonId: covered.id, teacherId: substitute.id, role: 'SUBSTITUTE' } });
    await owner.teacherAbsenceCover.create({
      data: { schoolId: s, absenceId: absence.id, calendarLessonId: covered.id, absentTeacherId: absent.id, decision: 'SUBSTITUTE', substituteId: substitute.id, removedTeachers: [{ teacherId: absent.id, role: 'LEAD' }] },
    });
    const question = await owner.coverRequest.create({ data: { schoolId: s, expiresAt: new Date(Date.now() + 86_400_000), ...(sender ? { requestedByUserId: sender } : {}) } });
    await owner.coverRequestLesson.create({ data: { schoolId: s, requestId: question.id, absenceId: absence.id, calendarLessonId: asked.id } });
    await owner.coverRequestRecipient.create({ data: { schoolId: s, requestId: question.id, userId: colleague.id } });
    const meal = { schoolId: s, studentGroupId: g7.id, date: new Date(`${iso}T00:00:00Z`), startsAt: await local(iso, '11:00'), endsAt: await local(iso, '11:30') };
    await owner.calendarLunch.create({ data: meal });
    await owner.calendarRast.create({ data: { ...meal, name: 'Rast', startsAt: await local(iso, '10:00'), endsAt: await local(iso, '10:20') } });
    await owner.supervisionCover.create({
      data: {
        schoolId: s, shiftId: shift.id, date: new Date(`${iso}T00:00:00Z`), areaId: area.id, startsAt: await local(iso, '10:00'), endsAt: await local(iso, '10:20'),
        absenceId: absence.id, absentTeacherId: absent.id, decision: 'SUBSTITUTE', substituteId: substitute.id,
      },
    });
    return { question, lessonIds: [covered.id, asked.id] };
  };
  const held = async (iso: string) => {
    const date = new Date(`${iso}T00:00:00Z`);
    const range = { schoolId: s, date };
    return {
      lessons: await owner.calendarLesson.count({ where: range }),
      lunches: await owner.calendarLunch.count({ where: range }),
      rasts: await owner.calendarRast.count({ where: range }),
      passes: await owner.supervisionCover.count({ where: range }),
    };
  };
  const told = async (userId: string) =>
    (await owner.notification.findMany({ where: { userId }, select: { type: true }, orderBy: { type: 'asc' } })).map((row) => row.type);

  await check('(kh) full, rektor and schemaläggare take everything a closed day holds, and tell the vikarie and the colleague', async () => {
    for (const [index, adminProfile] of (['FULL', 'REKTOR', 'SCHEMALAGGARE'] as const).entries()) {
      const iso = monday(60 + 7 * index);
      const { question, lessonIds } = await furnish(iso);
      await owner.notification.deleteMany({ where: { schoolId: s } });
      assert.deepEqual(await held(iso), { lessons: 2, lunches: 1, rasts: 1, passes: 1 }, adminProfile);

      const result = await telling.applyCalendar({ academicYearId: year.id, breaks: [{ name: `Dag ${adminProfile}`, startDate: iso, endDate: iso }] }, await profileAdmin(adminProfile));

      assert.equal(result.removedCalendarLessons, 2, adminProfile);
      assert.deepEqual(await held(iso), { lessons: 0, lunches: 0, rasts: 0, passes: 0 }, adminProfile);
      assert.equal(await owner.teacherAbsenceCover.count({ where: { calendarLessonId: { in: lessonIds } } }), 0, adminProfile);
      assert.equal(await owner.coverRequestLesson.count({ where: { requestId: question.id } }), 0, adminProfile);
      assert.equal((await owner.coverRequest.findUniqueOrThrow({ where: { id: question.id } })).status, 'CLOSED', adminProfile);
      assert.deepEqual(await told(substitute.id), ['LESSON_COVER_WITHDRAWN', 'SUPERVISION_COVER_WITHDRAWN'], adminProfile);
      assert.deepEqual(await told(colleague.id), ['COVER_REQUEST_CLOSED'], adminProfile);
    }
  });

  await check('(ki) an expedition and a läsare are refused, and nothing is taken', async () => {
    const iso = monday(90);
    await furnish(iso);
    const lovBefore = await breakCount();
    for (const adminProfile of ['EXPEDITION', 'LASARE'] as const) {
      const caller = await profileAdmin(adminProfile);
      const refusal = await rejection(() => telling.applyCalendar({ academicYearId: year.id, breaks: [{ name: adminProfile, startDate: iso, endDate: iso }] }, caller));
      assert.ok(refusal.status === 403 || refusal.status === 409, `${adminProfile}: ${refusal.status} ${refusal.message}`);
    }
    assert.equal(await breakCount(), lovBefore);
    assert.deepEqual(await held(iso), { lessons: 2, lunches: 1, rasts: 1, passes: 1 });
  });

  // ---------------------------------------------------------------------------
  // A publication at the same time.
  // ---------------------------------------------------------------------------

  const quiet = { childrenToName: async () => new Map(), recipientsForLessons: async () => [], recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []), notifyUsers: async () => 0 };
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyCalendarChanged: () => undefined, notifyLessonsChanged: () => undefined };
  const versions = new ScheduleVersionsService(api, quiet as never);
  const publications = new PublicationsService(api, new CalendarService(api), new TimplanCoverageService(api), new StaffingLoadService(api), quiet as never, realtime as never, versions);
  for (const dayOfWeek of [1, 2]) {
    await owner.masterLesson.create({
      data: { schoolId: s, academicYearId: year.id, subjectId: subject.id, studentGroupId: g9.id, dayOfWeek, startTime: new Date('1970-01-01T13:00:00Z'), endTime: new Date('1970-01-01T13:45:00Z') },
    });
  }
  const onDay = (iso: string) => owner.calendarLesson.count({ where: { schoolId: s, studentGroupId: g9.id, date: new Date(`${iso}T00:00:00Z`) } });
  /** Holds `table` against writes, runs `body` while it is held, and lets go. */
  const holding = async (table: 'CalendarLessons' | 'SchoolBreaks', body: (locked: Client) => Promise<void>) => {
    const client = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(`LOCK TABLE "${table}" IN SHARE MODE`);
      await body(client);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  };
  /** Until somebody waits for a lock of this kind, as pg_locks says it at that moment. */
  const waiting = async (client: Client, locktype: 'relation' | 'advisory' | 'transactionid') => {
    for (let turn = 0; turn < 60; turn += 1) {
      const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND locktype = $1`, [locktype]);
      if (rows[0]!.n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Nobody came to wait for a ${locktype} lock.`);
  };

  await check('(kj) a publication at the same time leaves no lesson on the day, whichever of the two goes first', async () => {
    const first = monday(100);
    const second = monday(110);
    const publish = (from: string) => publications.legacyPublish({ academicYearId: year.id, fromDate: from, toDate: day(from, 4) }, asAdmin);
    const close = (iso: string) => service.applyCalendar({ academicYearId: year.id, breaks: [{ name: `Stängt ${iso}`, startDate: iso, endDate: iso }] }, asAdmin);

    // The publication first: it has the lock and has read no lov when it comes to write the lessons.
    let publishing: Promise<unknown> | undefined;
    let saving: ReturnType<typeof close> | undefined;
    await holding('CalendarLessons', async (client) => {
      publishing = publish(first);
      await waiting(client, 'relation');
      saving = close(day(first, 1));
      await waiting(client, 'advisory');
    });
    await publishing;
    assert.equal((await saving!).removedCalendarLessons, 1, 'the lov took what the publication had laid on the day');
    assert.deepEqual([await onDay(first), await onDay(day(first, 1))], [1, 0]);

    // The lov first: the publication waits for it, and then lays nothing on the day.
    await holding('SchoolBreaks', async (client) => {
      saving = close(day(second, 1));
      await waiting(client, 'relation');
      publishing = publish(second);
      await waiting(client, 'advisory');
    });
    await publishing;
    assert.equal((await saving!).removedCalendarLessons, 0);
    assert.deepEqual([await onDay(second), await onDay(day(second, 1))], [1, 0]);
  });

  /** A transaction of the owner's, held open while `body` runs. */
  const ownerTransaction = async (body: (client: Client) => Promise<void>) => {
    const client = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
    await client.connect();
    try {
      await client.query('BEGIN');
      await body(client);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  };
  const conflict = (error: unknown) => {
    const answer = (error as { getResponse?: () => unknown }).getResponse?.() as { code?: string } | undefined;
    return { status: (error as { getStatus?: () => number }).getStatus?.(), code: answer?.code, message: error instanceof Error ? error.message : String(error) };
  };

  await check('(kk) a lesson somebody holds costs five seconds and saves nothing; a vikarie’s locked row costs the notices and not the save', async () => {
    const iso = monday(183);
    const { lessonIds } = await furnish(iso);
    const lovBefore = await breakCount();
    await ownerTransaction(async (client) => {
      await client.query('SELECT 1 FROM "CalendarLessons" WHERE "id" = $1 FOR UPDATE', [lessonIds[0]]);
      const started = Date.now();
      const refused = await telling.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Låst', startDate: iso, endDate: iso }] }, asAdmin).then(
        () => assert.fail('the write went through'),
        conflict,
      );
      const waited = Date.now() - started;
      assert.deepEqual([refused.status, refused.code], [409, 'WRITE_CONFLICT'], refused.message);
      assert.ok(waited >= 4_000 && waited < 20_000, `waited ${waited} ms`);
    });
    assert.equal(await breakCount(), lovBefore);
    assert.deepEqual(await held(iso), { lessons: 2, lunches: 1, rasts: 1, passes: 1 });

    await owner.notification.deleteMany({ where: { schoolId: s } });
    await ownerTransaction(async (client) => {
      await client.query('SELECT 1 FROM "Users" WHERE "id" = $1 FOR UPDATE', [substitute.id]);
      const saved = await telling.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Låst vikarie', startDate: iso, endDate: iso }] }, asAdmin);
      assert.deepEqual([saved.removedCalendarLessons, saved.notificationsFailed], [2, true]);
    });
    assert.deepEqual(await held(iso), { lessons: 0, lunches: 0, rasts: 0, passes: 0 });
    assert.equal(await owner.notification.count({ where: { userId: substitute.id } }), 0);
  });

  await check('(kl) a register saved while the lov takes the lesson refuses the write and keeps the register, under each profile’s row rules', async () => {
    for (const [at, adminProfile] of (['FULL', 'REKTOR', 'SCHEMALAGGARE'] as const).entries()) {
      const caller = await profileAdmin(adminProfile);
      // A Monday of its own for each: FOR UPDATE leaves out, without a word, a row the policies keep from the caller.
      const iso = day(monday(190), at);
      const marked = await lesson(g7.id, iso);
      const pupil = await owner.user.create({
        data: { schoolId: s, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Probe', email: `elev-${at}-${slug}@probe.test`, studentGroupId: g7.id },
      });
      let saving: Promise<ReturnType<typeof conflict> | 'saved'> | undefined;
      await ownerTransaction(async (client) => {
        await client.query(
          `INSERT INTO "AttendanceRecords" ("id", "schoolId", "calendarLessonId", "studentId", "status", "recordedById", "recordedAt", "updatedAt") VALUES (gen_random_uuid(), $1, $2, $3, 'PRESENT', $4, now(), now())`,
          [s, marked.id, pupil.id, teacher.id],
        );
        saving = service.applyCalendar({ academicYearId: year.id, breaks: [{ name: `Närvaro ${adminProfile}`, startDate: iso, endDate: iso }] }, caller).then(() => 'saved' as const, conflict);
        await waiting(client, 'transactionid');
        await client.query('COMMIT');
      });
      const answer = await saving!;
      assert.notEqual(answer, 'saved');
      assert.deepEqual([(answer as ReturnType<typeof conflict>).status, (answer as ReturnType<typeof conflict>).code], [409, 'WRITE_CONFLICT'], (answer as ReturnType<typeof conflict>).message);
      assert.equal(await owner.attendanceRecord.count({ where: { calendarLessonId: marked.id } }), 1);
      assert.equal(await owner.calendarLesson.count({ where: { id: marked.id } }), 1);
    }
  });

  // ---------------------------------------------------------------------------
  // A lov taken back: what it opens is filled in again, and each person is told once.
  // ---------------------------------------------------------------------------

  const filling = new SchoolBreaksService(api, notices, new CalendarService(api));
  const family = async (role: 'STUDENT' | 'GUARDIAN', key: string, studentGroupId?: string) =>
    owner.user.create({ data: { schoolId: s, authId: randomUUID(), role, firstName: key, lastName: 'Probe', email: `${key}@${slug}.test`, ...(studentGroupId ? { studentGroupId } : {}) } });
  const pupil = await family('STUDENT', 'elev', g9.id);
  const guardian = await family('GUARDIAN', 'vardnadshavare');
  await owner.guardianStudent.create({ data: { schoolId: s, guardianId: guardian.id, studentId: pupil.id } });
  await owner.masterLesson.updateMany({ where: { schoolId: s }, data: { teacherId: teacher.id } });
  await owner.schoolBreak.deleteMany({ where: { schoolId: s } });

  const notes = async (userId: string) =>
    (await owner.notification.findMany({ where: { userId, type: 'SCHEDULE_CHANGED' }, orderBy: { createdAt: 'asc' }, select: { meta: true } })).map((row) => row.meta as Record<string, unknown>);
  const three = [pupil.id, guardian.id, teacher.id];
  const publishWeek = (from: string) => publications.legacyPublish({ academicYearId: year.id, fromDate: from, toDate: day(from, 4) }, asAdmin);
  const lovOn = async (name: string, from: string, to: string) =>
    (await filling.applyCalendar({ academicYearId: year.id, breaks: [{ name, startDate: from, endDate: to }] }, asAdmin)).items[0]!.id!;

  await check('(km) a lov taken back fills its days again, and the pupil, the guardian and the teacher are told once for each save', async () => {
    const mon = monday(130);
    const tue = day(mon, 1);
    await publishWeek(mon);
    await owner.notification.deleteMany({ where: { schoolId: s } });

    const saved = await filling.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Sportlov', startDate: mon, endDate: tue }] }, asAdmin);
    assert.deepEqual([saved.removedCalendarLessons, saved.restoredLessons, saved.notified, saved.notificationsFailed], [2, 0, 3, false]);
    for (const userId of three) {
      assert.deepEqual(await notes(userId), [{ change: 'LOV', subjectName: 'Sportlov', date: mon, closedFrom: mon, closedTo: tue }]);
    }
    const lovId = saved.items[0]!.id!;

    const rowsBefore = await owner.timetablePublication.count({ where: { schoolId: s } });
    const preview = await filling.preview({ academicYearId: year.id, breaks: [], removeIds: [lovId] }, asAdmin);
    assert.deepEqual([preview.restoredLessons, preview.removedCalendarLessons, preview.notified, preview.notRestored], [2, 0, 3, []]);
    assert.deepEqual([await onDay(mon), await onDay(tue), await breakCount()], [0, 0, 1], 'the preview wrote nothing');
    assert.equal(await owner.timetablePublication.count({ where: { schoolId: s } }), rowsBefore);
    assert.equal(await owner.notification.count({ where: { schoolId: s, type: 'SCHEDULE_CHANGED' } }), 3);

    const removed = await filling.remove(lovId, asAdmin);
    assert.deepEqual([removed.restoredLessons, removed.removedCalendarLessons, removed.notified, removed.notificationsFailed], [2, 0, 3, false]);
    assert.deepEqual([await onDay(mon), await onDay(tue)], [1, 1]);
    for (const userId of three) {
      const own = await notes(userId);
      assert.equal(own.length, 2);
      assert.deepEqual(own[1], { change: 'LOV', subjectName: 'Sportlov', date: mon, openedFrom: mon, openedTo: tue });
    }
    const refill = await owner.timetablePublication.findFirstOrThrow({ where: { schoolId: s, kind: 'REFILL' }, orderBy: { publishedAt: 'desc' } });
    assert.deepEqual([refill.publishMode, refill.created, refill.validFrom.toISOString().slice(0, 10), refill.validTo.toISOString().slice(0, 10)], ['DIRECT', 2, mon, tue]);
  });

  await check('(kn) a narrowed lov fills the day it let go and no other, and fill=false and notify=false do neither', async () => {
    // Two classes on one day: a lov for the whole school narrowed to åk 9 lets go of åk 7 only, with its lunch.
    const both = monday(140);
    const seven = await owner.masterLesson.create({
      data: { schoolId: s, academicYearId: year.id, subjectId: subject.id, studentGroupId: g7.id, teacherId: colleague.id, dayOfWeek: 1, startTime: new Date('1970-01-01T09:00:00Z'), endTime: new Date('1970-01-01T09:45:00Z') },
    });
    const sitting = (studentGroupId: string) => ({ schoolId: s, academicYearId: year.id, studentGroupId, dayOfWeek: 1, startTime: new Date('1970-01-01T11:00:00Z'), endTime: new Date('1970-01-01T11:30:00Z') });
    await owner.lunchSitting.createMany({ data: [sitting(g7.id), sitting(g9.id)] });
    const rast = await owner.rast.create({ data: { schoolId: s, name: 'Förmiddagsrast', minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: 1, startTime: new Date('1970-01-01T10:00:00Z'), endTime: new Date('1970-01-01T10:20:00Z') } });
    await publishWeek(both);
    const mondayOf = (studentGroupId: string) => ({ schoolId: s, studentGroupId, date: new Date(`${both}T00:00:00Z`) });
    const of = async (studentGroupId: string) => {
      const where = mondayOf(studentGroupId);
      return [await owner.calendarLesson.count({ where }), await owner.calendarLunch.count({ where }), await owner.calendarRast.count({ where })];
    };
    assert.deepEqual([await of(g7.id), await of(g9.id)], [[1, 1, 1], [1, 1, 1]]);
    const whole = await lovOn('Hela skolan', both, both);
    assert.deepEqual([await of(g7.id), await of(g9.id)], [[0, 0, 0], [0, 0, 0]]);
    const toNine = await filling.update(whole, { minGradeLevel: 9, maxGradeLevel: 9 }, asAdmin);
    assert.deepEqual([toNine.restoredLessons, toNine.notRestored], [1, []]);
    assert.deepEqual([await of(g7.id), await of(g9.id)], [[1, 1, 1], [0, 0, 0]]);
    await filling.remove(whole, asAdmin, { fill: false, notify: false });
    // A class whose day was never closed is left alone, its lesson, meal and rast: what it has stays when a lov of åk 7 goes,
    await publishWeek(both);
    const sevenOnly = async () =>
      (await filling.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Åk 7', startDate: both, endDate: both, minGradeLevel: 7, maxGradeLevel: 7 }] }, asAdmin)).items[0]!.id!;
    assert.equal((await filling.remove(await sevenOnly(), asAdmin)).restoredLessons, 1);
    assert.deepEqual([await of(g7.id), await of(g9.id)], [[1, 1, 1], [1, 1, 1]]);
    // and what it has not got stays away.
    const again7 = await sevenOnly();
    await owner.calendarLesson.deleteMany({ where: mondayOf(g9.id) });
    await owner.calendarLunch.deleteMany({ where: mondayOf(g9.id) });
    await owner.calendarRast.deleteMany({ where: mondayOf(g9.id) });
    const sevenBack = await filling.remove(again7, asAdmin);
    assert.deepEqual([sevenBack.restoredLessons, await of(g7.id), await of(g9.id)], [1, [1, 1, 1], [0, 0, 0]]);
    await owner.masterLesson.delete({ where: { id: seven.id } });
    await owner.lunchSitting.deleteMany({ where: { schoolId: s } });
    await owner.rast.delete({ where: { id: rast.id } });

    const mon = monday(176);
    const tue = day(mon, 1);
    await publishWeek(mon);
    const lovId = await lovOn('Lov', mon, tue);
    const narrowed = await filling.update(lovId, { startDate: tue }, asAdmin);
    assert.deepEqual([narrowed.restoredLessons, narrowed.removedCalendarLessons], [1, 0]);
    assert.deepEqual([await onDay(mon), await onDay(tue)], [1, 0]);

    await owner.notification.deleteMany({ where: { schoolId: s } });
    const untold = await filling.remove(lovId, asAdmin, { notify: false });
    assert.deepEqual([untold.restoredLessons, untold.notified], [1, 0]);
    assert.deepEqual([await onDay(tue), await owner.notification.count({ where: { schoolId: s } })], [1, 0]);

    const again = await lovOn('Igen', tue, tue);
    await owner.notification.deleteMany({ where: { schoolId: s } });
    const empty = await filling.remove(again, asAdmin, { fill: false });
    assert.deepEqual([empty.restoredLessons, empty.notified, empty.notRestored], [0, 0, []]);
    assert.deepEqual([await onDay(tue), await owner.notification.count({ where: { schoolId: s } })], [0, 0]);
  });

  await check('(ko) a day that has begun, one nothing was published for and a running handover are left, each said', async () => {
    const begun = await lovOn('I dag', D, D);
    const first = await filling.remove(begun, asAdmin);
    assert.deepEqual(first.notRestored, [{ reason: 'BEGUN', from: D, to: D }]);

    const unpublished = monday(160);
    // A publication that was refused published nothing, whatever days it asked for.
    await owner.timetablePublication.create({
      data: { schoolId: s, academicYearId: year.id, kind: 'PUBLISH', outcome: 'REFUSED', publishMode: 'DIRECT', validFrom: new Date(`${unpublished}T00:00:00Z`), validTo: new Date(`${day(unpublished, 4)}T00:00:00Z`) },
    });
    const never = await lovOn('Opublicerad', unpublished, unpublished);
    const second = await filling.remove(never, asAdmin);
    assert.deepEqual([second.restoredLessons, second.notRestored], [0, [{ reason: 'NOT_PUBLISHED', from: unpublished, to: unpublished }]]);
    assert.equal(await onDay(unpublished), 0);

    const mon = monday(147);
    await publishWeek(mon);
    const lovId = await lovOn('Under överlämning', mon, mon);
    const handover = await owner.teacherHandover.create({
      data: { schoolId: s, academicYearId: year.id, fromTeacherId: teacher.id, toTeacherId: colleague.id, fromDate: new Date(`${mon}T00:00:00Z`), status: 'RUNNING' },
    });
    try {
      const third = await filling.remove(lovId, asAdmin);
      assert.deepEqual([third.restoredLessons, third.notRestored], [0, [{ reason: 'HANDOVER_DIRECT', from: mon, to: mon }]]);
      assert.equal(await onDay(mon), 0);
    } finally {
      await owner.teacherHandover.delete({ where: { id: handover.id } });
    }
  });

  await check('(kp) a recipient’s row that somebody holds costs the notices, not the save', async () => {
    const mon = monday(154);
    await publishWeek(mon);
    await owner.notification.deleteMany({ where: { schoolId: s } });
    const holder = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM "Users" WHERE "id" = $1 FOR UPDATE', [pupil.id]);
      const saved = await filling.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Låst', startDate: mon, endDate: mon }] }, asAdmin);
      assert.deepEqual([saved.removedCalendarLessons, saved.notificationsFailed], [1, true]);
      assert.equal(await onDay(mon), 0);
      assert.equal(await owner.notification.count({ where: { schoolId: s, type: 'SCHEDULE_CHANGED' } }), 0);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
    assert.equal(await owner.schoolBreak.count({ where: { schoolId: s, name: 'Låst' } }), 1, 'the save stands');
  });

  await check('(ku) in Direkt the fill’s own log row publishes nothing: a week no publication reaches stays empty', async () => {
    const first = monday(56);
    const second = day(first, 7);
    const fourth = day(first, 21);
    await publishWeek(first);
    await publishWeek(fourth);
    const whole = await lovOn('Fyra veckor', first, day(fourth, 4));
    const studyDay = await lovOn('Studiedag', second, second);
    const removed = await filling.remove(whole, asAdmin, { notify: false });
    assert.deepEqual([await onDay(first), await onDay(second), await onDay(fourth)], [1, 0, 1]);
    assert.deepEqual([...new Set(removed.notRestored.map((left) => left.reason))], ['NOT_PUBLISHED']);
    // The row of that fill runs from the first day laid to the last, over the weeks between.
    const again = await filling.remove(studyDay, asAdmin, { notify: false });
    assert.deepEqual([again.restoredLessons, again.notRestored], [0, [{ reason: 'NOT_PUBLISHED', from: second, to: second }]]);
    assert.equal(await onDay(second), 0);
  });

  await check('(kv) an avbokning on a day between the opened ones is not applied again', async () => {
    const mon = monday(104);
    const tue = day(mon, 1);
    const thu = day(mon, 3);
    await publishWeek(mon);
    const opens = [await lovOn('Måndag', mon, mon), await lovOn('Torsdag', thu, thu)];
    // On Tuesday, and holding nothing: the lesson there stands for one moved in after the avbokning was made.
    const batch = await owner.cancellationBatch.create({
      data: { schoolId: s, academicYearId: year.id, name: 'Prao', cause: 'EVENT', fromDate: new Date(`${tue}T00:00:00Z`), toDate: new Date(`${tue}T00:00:00Z`), scope: 'SCHOOL' },
    });
    // One save moves both to the weekend, and so opens Monday and Thursday with Tuesday between them.
    const weekend = [day(mon, 5), day(mon, 6)];
    const moved = await filling.applyCalendar(
      { academicYearId: year.id, breaks: opens.map((id, at) => ({ id, name: at === 0 ? 'Måndag' : 'Torsdag', startDate: weekend[at]!, endDate: weekend[at]! })) },
      asAdmin,
    );
    assert.equal(moved.restoredLessons, 1);
    const standing = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s, studentGroupId: g9.id, date: new Date(`${tue}T00:00:00Z`) } });
    assert.equal(standing.status, 'SCHEDULED');
    await owner.cancellationBatch.delete({ where: { id: batch.id } });
    await owner.schoolBreak.deleteMany({ where: { id: { in: opens } } });
  });

  await check('(kw) a saved calendar with fill=false moves a lov and fills nothing', async () => {
    const mon = monday(63);
    await publishWeek(mon);
    const id = await lovOn('Flyttas', mon, mon);
    const saturday = day(mon, 5);
    const moved = await filling.applyCalendar({ academicYearId: year.id, breaks: [{ id, name: 'Flyttas', startDate: saturday, endDate: saturday }], fill: false }, asAdmin);
    assert.deepEqual([moved.updated, moved.restoredLessons, moved.notRestored, await onDay(mon)], [1, 0, [], 0]);
    await owner.schoolBreak.delete({ where: { id } });
  });

  await check('(kq) in Utkast the days are filled from what is published, never from the draft', async () => {
    await owner.publicationSettings.upsert({ where: { schoolId: s }, create: { schoolId: s, publishMode: 'DRAFT' }, update: { publishMode: 'DRAFT' } });
    const mon = monday(168);
    await publications.publish({ academicYearId: year.id, validFrom: mon, validTo: day(mon, 4), acknowledgeWarnings: true }, asAdmin);
    // A lesson the draft has and no publication: on Wednesday, which the published grundschema leaves free.
    await owner.masterLesson.create({
      data: { schoolId: s, academicYearId: year.id, subjectId: subject.id, studentGroupId: g9.id, dayOfWeek: 3, startTime: new Date('1970-01-01T13:00:00Z'), endTime: new Date('1970-01-01T13:45:00Z') },
    });
    const lovId = await lovOn('Utkastlov', mon, day(mon, 2));
    const removed = await filling.remove(lovId, asAdmin);
    assert.deepEqual([removed.restoredLessons, removed.notRestored], [2, []]);
    assert.deepEqual([await onDay(mon), await onDay(day(mon, 1)), await onDay(day(mon, 2))], [1, 1, 0]);
    const refill = await owner.timetablePublication.findFirstOrThrow({ where: { schoolId: s, kind: 'REFILL' }, orderBy: { publishedAt: 'desc' } });
    assert.equal(refill.publishMode, 'DRAFT');
  });

  // ---------------------------------------------------------------------------
  // What waits for a lov reads it.
  // ---------------------------------------------------------------------------

  const covers = new CoverService(api, { notifyCoverBoardChanged: () => undefined, notifyLessonsChanged: () => undefined, notifyCalendarChanged: () => undefined } as never, notices, {} as never);
  const passes = new SupervisionCoverService(api, covers);
  const requests = new CoverRequestsService(api, covers, notices, { notifyCoverBoardChanged: () => undefined } as never);
  const refusalCode = (error: unknown) => conflict(error).code ?? conflict(error).message;

  await check('(kr) a rastvaktspass decided while a lov is saved is read with the lov', async () => {
    await owner.publicationSettings.deleteMany({ where: { schoolId: s } });
    const iso = monday(120);
    const absence = await owner.teacherAbsence.create({ data: { schoolId: s, userId: absent.id, startsAt: await local(iso, '00:00'), endsAt: await local(iso, '23:59') } });
    let saving: Promise<unknown> | undefined;
    let deciding: Promise<string> | undefined;
    await holding('SchoolBreaks', async (client) => {
      saving = service.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Pass och lov', startDate: iso, endDate: iso }] }, asAdmin);
      await waiting(client, 'relation');
      deciding = passes.decide(shift.id, iso, { absenceId: absence.id, kind: 'SUBSTITUTE', substituteId: substitute.id, expected: 'OPEN' }, asAdmin).then(() => 'decided', refusalCode);
      await waiting(client, 'advisory');
    });
    await saving;
    assert.equal(await deciding, 'SUPERVISION_COVER_NOT_AFFECTED');
    assert.equal(await owner.supervisionCover.count({ where: { schoolId: s, date: new Date(`${iso}T00:00:00Z`) } }), 0);
  });

  await check('(ks) a colleague’s yes while a lov empties the question is told it has ended', async () => {
    const iso = monday(124);
    const { question } = await furnish(iso, admin.id);
    let saving: Promise<unknown> | undefined;
    let answering: Promise<string> | undefined;
    await holding('SchoolBreaks', async (client) => {
      saving = service.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Fråga och lov', startDate: iso, endDate: iso }] }, asAdmin);
      await waiting(client, 'relation');
      answering = requests.accept(question.id, as(colleague, Role.TEACHER)).then(() => 'accepted', refusalCode);
      await waiting(client, 'advisory');
    });
    await saving;
    assert.equal(await answering, 'COVER_REQUEST_GONE');
    assert.equal((await owner.coverRequest.findUniqueOrThrow({ where: { id: question.id } })).status, 'CLOSED');
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
