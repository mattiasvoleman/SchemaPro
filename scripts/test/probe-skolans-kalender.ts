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
 *   (kk) A RECIPIENT'S ROW SOMEBODY ELSE HOLDS costs five seconds and not the transaction: the write answers 409
 *        WRITE_CONFLICT with nothing saved and nothing taken;
 *   (kl) A REGISTER SAVED WHILE THE LOV TAKES THE LESSON is waited for and then refuses the write (409
 *        WRITE_CONFLICT): the register is never deleted with its lesson.
 */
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
  const profileAdmin = async (adminProfile: 'FULL' | 'REKTOR' | 'SCHEMALAGGARE' | 'EXPEDITION' | 'LASARE'): Promise<AuthenticatedUser> => {
    const row = await owner.user.create({
      data: { schoolId: s, authId: randomUUID(), role: 'SCHOOL_ADMIN', adminProfile, firstName: adminProfile, lastName: 'Probe', email: `${adminProfile.toLowerCase()}-p@${slug}.test` },
    });
    return { authId: row.authId, role: Role.SCHOOL_ADMIN, userId: row.id, schoolId: s, adminProfile };
  };
  const [absent, substitute, colleague] = [await person('TEACHER', 'franvarande'), await person('TEACHER', 'vikarie'), await person('TEACHER', 'kollega')];
  const area = await owner.supervisionArea.create({ data: { schoolId: s, name: 'Gården' } });
  const shift = await owner.supervisionShift.create({
    data: { schoolId: s, academicYearId: year.id, areaId: area.id, userId: absent.id, dayOfWeek: 1, startTime: new Date('1970-01-01T10:00:00Z'), endTime: new Date('1970-01-01T10:20:00Z') },
  });

  /** A day with everything a lov takes: two lessons (one covered, one asked about), lunch, rast and a decided pass. */
  const furnish = async (iso: string) => {
    const absence = await owner.teacherAbsence.create({ data: { schoolId: s, userId: absent.id, startsAt: await local(iso, '00:00'), endsAt: await local(iso, '23:59') } });
    const covered = await lesson(g7.id, iso);
    const asked = await lesson(g7.id, iso);
    await owner.calendarLessonTeacher.create({ data: { schoolId: s, calendarLessonId: covered.id, teacherId: substitute.id, role: 'SUBSTITUTE' } });
    await owner.teacherAbsenceCover.create({
      data: { schoolId: s, absenceId: absence.id, calendarLessonId: covered.id, absentTeacherId: absent.id, decision: 'SUBSTITUTE', substituteId: substitute.id, removedTeachers: [{ teacherId: absent.id, role: 'LEAD' }] },
    });
    const question = await owner.coverRequest.create({ data: { schoolId: s, expiresAt: new Date(Date.now() + 86_400_000) } });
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

  await check('(kk) a recipient’s locked row costs five seconds: 409 WRITE_CONFLICT, and nothing saved or taken', async () => {
    const iso = monday(120);
    await furnish(iso);
    const lovBefore = await breakCount();
    await ownerTransaction(async (client) => {
      await client.query('SELECT 1 FROM "Users" WHERE "id" = $1 FOR UPDATE', [substitute.id]);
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
  });

  await check('(kl) a register saved while the lov takes the lesson refuses the write and keeps the register', async () => {
    const iso = monday(130);
    const marked = await lesson(g7.id, iso);
    const pupil = await owner.user.create({
      data: { schoolId: s, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Probe', email: `elev-${slug}@probe.test`, studentGroupId: g7.id },
    });
    let saving: Promise<ReturnType<typeof conflict> | 'saved'> | undefined;
    await ownerTransaction(async (client) => {
      await client.query(
        `INSERT INTO "AttendanceRecords" ("id", "schoolId", "calendarLessonId", "studentId", "status", "recordedById", "recordedAt", "updatedAt") VALUES (gen_random_uuid(), $1, $2, $3, 'PRESENT', $4, now(), now())`,
        [s, marked.id, pupil.id, teacher.id],
      );
      saving = service.applyCalendar({ academicYearId: year.id, breaks: [{ name: 'Närvaro', startDate: iso, endDate: iso }] }, asAdmin).then(() => 'saved' as const, conflict);
      await waiting(client, 'transactionid');
      await client.query('COMMIT');
    });
    const answer = await saving!;
    assert.notEqual(answer, 'saved');
    assert.deepEqual([(answer as ReturnType<typeof conflict>).status, (answer as ReturnType<typeof conflict>).code], [409, 'WRITE_CONFLICT'], (answer as ReturnType<typeof conflict>).message);
    assert.equal(await owner.attendanceRecord.count({ where: { calendarLessonId: marked.id } }), 1);
    assert.equal(await owner.calendarLesson.count({ where: { id: marked.id } }), 1);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
