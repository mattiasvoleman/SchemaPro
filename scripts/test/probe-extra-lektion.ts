// Sond: en extra lektion ett datum (G6, ExtraLessonService).
//
// POST /calendar-lessons/preview säger vad som står emot, POST /calendar-lessons skriver raden och DELETE /calendar-lessons/:id tar bort den. Sonden kör alla tre genom tjänsten mot en riktig
// databas, som API-rollen under RLS.
//
//   xl-a  raden är en vanlig lektion utan mall, märkt med när den lades till; klassen, vårdnadshavaren och lärarna får besked och e-post med anledningen, inte den som trycker
//   xl-b  varje vägran och varje hinder: helg, förfluten tid, utanför läsåret, opublicerad dag, lov, lärare, sal, klass, spärr, och en annan skolas ämne, klass, lärare och sal
//   xl-c  ramtid får passeras, och bara när den godkänts
//   xl-d  två tryck samtidigt ger en lektion (fem varv)
//   xl-e  Ta bort tar raden, säger att den inte blir av och lämnar en gravsten till SS12000
//   xl-f  Ta bort vägras för en grundschemalektion, en som börjat, närvaro, lektionslogg, anteckning till vikarien och en väntande vikarieförfrågan; en inställd tas bort utan besked
//   xl-g  vad som sedan står emot en extra lektion sägs av dagsplaneringens fråga, och timplanens publicerade spann räknar den inte
//   xl-h  en annan skolas administratör ser och tar inte bort raden
//   xl-i  ett register som sparas medan Ta bort går igenom försvinner inte
//   xl-j  en elev som bytt bort från den extra lektionen får inget besked när den tas bort
//   xl-k  Ta bort flyttar tillbaka den som bytt dit, så att märket på den egna lektionen kommer tillbaka, också när den egna har börjat
//   xl-l  ett byte dit mellan Ta borts första läsning och dess lås ger LESSON_CHANGED, inget tas bort, och nästa tryck går
//   xl-m  den som trycker får inget besked, och apparna och vikarietavlan får veta efter tillägg och borttagning
//   xl-n  en vårdnadshavare med två barn får veta vilket
//   xl-o  raden på Dagsplaneringen säger också växlingstid och årskursregel om en extra lektion, som aldrig stått i det publicerade schemat
//   xl-p  Ta bort håller också lektionen eleven kom från, i id-ordning, så att en skrivare som tar de två raderna inte ger dödläge
//
// Körs som de andra: DATABASE_URL (app_authenticated) och PROBE_OWNER_URL (ägaren). Skapar egna skolor (probe-extra-*) och tar bort dem.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { DayMoveService } from '../../src/calendar/day-move.service';
import type { ExtraLessonDto } from '../../src/calendar/dto/extra-lesson.dto';
import { ExtraLessonService } from '../../src/calendar/extra-lesson.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { LessonMovesService } from '../../src/lesson-moves/lesson-moves.service';
import { PrismaService } from '../../src/database/prisma.service';
import type { OutboxEntry } from '../../src/notifications/notification-outbox';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';
import { horizonStatement } from '../../src/timplan/timplan-delivered.sql';

const MARKER = 'probe-extra';
// År 2096: inget pass har börjat.
const YEAR_START = '2096-08-13'; // en måndag
const PUBLISHED_TO = '2096-10-26';
const YEAR_END = '2096-11-30';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const iso = (value: Date) => value.toISOString().slice(0, 10);
const dateOf = (dayOfWeek: number, week: number) => iso(new Date(day(YEAR_START).getTime() + (week * 7 + dayOfWeek - 1) * 86_400_000));

let failures = 0;
async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${error instanceof Error ? error.message.split('\n').join('\n     ') : String(error)}`);
  }
}

interface Services {
  owner: PrismaClient;
  api: PrismaService;
  extras: ExtraLessonService;
  moves: DayMoveService;
  pupilMoves: LessonMovesService;
  publications: PublicationsService;
  reach: DirectReachService;
  sent: OutboxEntry[];
  broadcasts: string[];
}

/** A school of its own: two lessons a week (A with 7A on Tuesday, B with 7B on Wednesday), published to PUBLISHED_TO. 7A has a pupil with a guardian. */
async function smallSchool(services: Services, key: string) {
  const { owner, publications, reach, extras } = services;
  const slug = `${MARKER}-${key}`;
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const S = school.id;
  const person = (name: string, role: string, extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: role as never, firstName: name, lastName: 'Extra', email: `${name.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const adminRow = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const admin: AuthenticatedUser = { authId: adminRow.authId!, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
  const id: Record<string, string> = {};
  const names = new Map<string, string>([[adminRow.id, 'Admin']]);
  for (const name of ['A', 'B', 'C']) {
    id[name] = (await person(name, 'TEACHER')).id;
    names.set(id[name]!, name);
  }
  const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
  const subject = await owner.subject.create({ data: { schoolId: S, name: `Ma ${slug}` } });
  const group = async (name: string, yearId = year.id) => (await owner.studentGroup.create({ data: { schoolId: S, academicYearId: yearId, name: `${slug} ${name}`, kind: 'CLASS', gradeLevel: 7 } })).id;
  const groups: Record<string, string> = { '7A': await group('7A'), '7B': await group('7B') };
  const pupil = await person('Elev', 'STUDENT', { studentGroupId: groups['7A'] });
  const guardian = await person('Vard', 'GUARDIAN');
  await owner.guardianStudent.create({ data: { schoolId: S, guardianId: guardian.id, studentId: pupil.id } });
  names.set(pupil.id, 'Elev');
  names.set(guardian.id, 'Vard');
  const rooms: Record<string, string> = {};
  for (const name of ['R1', 'R2']) rooms[name] = (await owner.room.create({ data: { schoolId: S, name: `${slug} ${name}`, capacity: 30 } })).id;
  const masters: string[] = [];
  for (const lesson of [
    { teacher: 'A', group: '7A', dayOfWeek: 2, start: '08:00', end: '09:00', room: 'R1' },
    { teacher: 'B', group: '7B', dayOfWeek: 3, start: '10:00', end: '11:00', room: 'R1' },
    // A weekday that no class has a lesson on is not published (published-day.ts): 7B has one late on the other days.
    ...[1, 4, 5].map((dayOfWeek) => ({ teacher: 'B', group: '7B', dayOfWeek, start: '15:00', end: '15:45', room: null })),
  ]) {
    const row = await owner.masterLesson.create({
      data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: groups[lesson.group]!, teacherId: id[lesson.teacher]!, roomId: lesson.room === null ? null : rooms[lesson.room]!, dayOfWeek: lesson.dayOfWeek, startTime: clock(lesson.start), endTime: clock(lesson.end) },
    });
    masters.push(row.id);
  }
  await publications.legacyPublish({ academicYearId: year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, admin);
  await reach.acknowledge(admin);
  await owner.notification.deleteMany({ where: { schoolId: S } });

  /** Thursday of week 1, 13:00, with A: free in the school as it is made. */
  const wanted = (over: Partial<ExtraLessonDto> = {}): ExtraLessonDto => ({
    subjectId: subject.id,
    studentGroupId: groups['7A']!,
    teacherId: id['A']!,
    roomId: rooms['R2']!,
    date: dateOf(4, 1),
    startTime: '13:00',
    endTime: '14:00',
    ...over,
  });
  const ask = async (over: Partial<ExtraLessonDto> = {}) => (await extras.preview(wanted(over), admin)).stops.map((stop) => stop.kind).sort();
  const add = (over: Partial<ExtraLessonDto> = {}) => extras.add(wanted(over), admin);
  const row = (lessonId: string) => owner.calendarLesson.findUniqueOrThrow({ where: { id: lessonId }, include: { teachers: true } });
  const told = async (type: 'SCHEDULE_CHANGED' | 'LESSON_PUPIL_MOVED' = 'SCHEDULE_CHANGED') =>
    (await owner.notification.findMany({ where: { schoolId: S, type }, select: { userId: true, meta: true } }))
      .map((notice) => ({ who: names.get(notice.userId) ?? '?', meta: notice.meta as Record<string, unknown> }))
      .sort((a, b) => a.who.localeCompare(b.who));
  return { S, admin, id, names, rooms, groups, year, subject, pupil, guardian, masters, wanted, ask, add, row, told, group };
}

/** The code (and params) a call is refused with. */
async function refusedWith(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const body = error.getResponse() as { code?: string; params?: Record<string, unknown> };
    return `${body.code}${body.params ? ` ${Object.values(body.params).join(' ')}` : ''}`;
  }
  return 'not refused';
}

async function scenarios(services: Services): Promise<void> {
  const { owner, api, extras, moves, sent, broadcasts } = services;

  await check('xl-a: raden är en lektion utan mall, märkt; klassen, vårdnadshavaren och lärarna får besked och e-post med anledningen', async () => {
    const s = await smallSchool(services, 'a');
    const before = await owner.masterLesson.findMany({ where: { schoolId: s.S }, orderBy: { id: 'asc' } });
    assert.deepEqual(await s.ask(), []);
    sent.length = 0;
    const added = await s.add({ coTeacherId: s.id['C']!, reason: 'Inför provet' });
    const row = await s.row(added.id);
    assert.equal(row.masterLessonId, null);
    assert.ok(row.addedAt instanceof Date);
    assert.equal(row.note, 'Inför provet');
    assert.equal(row.status, 'SCHEDULED');
    assert.equal(iso(row.date), dateOf(4, 1));
    assert.equal(row.startsAt.toISOString(), `${dateOf(4, 1)}T11:00:00.000Z`);
    assert.equal(row.roomId, s.rooms['R2']);
    assert.deepEqual(row.teachers.map((t) => `${s.names.get(t.teacherId)}:${t.role}`).sort(), ['A:LEAD', 'C:ASSISTANT']);
    assert.deepEqual(await owner.masterLesson.findMany({ where: { schoolId: s.S }, orderBy: { id: 'asc' } }), before);

    const told = await s.told();
    assert.deepEqual(told.map((notice) => notice.who), ['A', 'C', 'Elev', 'Vard']);
    for (const notice of told) {
      assert.equal(notice.meta['change'], 'ADDED');
      assert.equal(notice.meta['startsAt'], row.startsAt.toISOString());
      assert.equal(notice.meta['fromStartsAt'], notice.meta['startsAt']);
    }
    const mails = sent.filter((entry) => entry.type === 'SCHEDULE_CHANGED' && entry.email);
    assert.ok(mails.length > 0, 'an e-mail goes');
    assert.match(mails[0]!.email!.subject, /^Extra lektion: Ma probe-extra-a tors /);
    assert.match(mails[0]!.email!.body, /Anledning: Inför provet/);

    // A repeated second teacher is one teacher.
    const alone = await s.add({ date: dateOf(5, 1), coTeacherId: s.id['A']! });
    assert.equal((await s.row(alone.id)).teachers.length, 1);
  });

  await check('xl-b: varje vägran och varje hinder', async () => {
    const s = await smallSchool(services, 'b');
    const other = await smallSchool(services, 'b2');
    assert.equal(await refusedWith(s.ask({ date: dateOf(6, 1) })), 'EXTRA_LESSON_NOT_A_SCHOOL_DAY');
    assert.equal(await refusedWith(s.ask({ startTime: '14:00', endTime: '14:00' })), 'DAY_MOVE_END_BEFORE_START');
    assert.equal(await refusedWith(s.ask({ date: '2096-12-03' })), 'EXTRA_LESSON_OUTSIDE_YEAR');
    const past = await owner.academicYear.create({ data: { schoolId: s.S, name: `${MARKER}-b past`, startDate: day('2020-08-17'), endDate: day('2021-06-11'), gradeNumbering: 'NIOARIG', isActive: false } });
    assert.equal(await refusedWith(s.ask({ date: '2020-09-03', studentGroupId: await s.group('7C', past.id) })), 'EXTRA_LESSON_STARTED');
    // The week after what was published.
    assert.equal(await refusedWith(s.ask({ date: '2096-10-30' })), 'EXTRA_LESSON_NOT_PUBLISHED');
    assert.equal(await refusedWith(s.add({ date: '2096-10-30' })), 'EXTRA_LESSON_NOT_PUBLISHED');
    // A lov has no rows for a reason of its own: it is said as the lov, published week or not.
    await owner.schoolBreak.create({ data: { schoolId: s.S, academicYearId: s.year.id, name: 'Lovdag', startDate: day('2096-10-30'), endDate: day('2096-10-30') } });
    assert.deepEqual(await s.ask({ date: '2096-10-30' }), ['BREAK']);

    assert.deepEqual(await s.ask({ date: dateOf(2, 1), startTime: '08:00', endTime: '09:00' }), ['GROUP', 'TEACHER']);
    assert.deepEqual(await s.ask({ teacherId: s.id['C']!, date: dateOf(3, 1), startTime: '10:00', endTime: '11:00', roomId: s.rooms['R1']! }), ['ROOM']);
    await owner.availabilityConstraint.create({ data: { schoolId: s.S, type: 'UNAVAILABLE', resourceType: 'TEACHER', userId: s.id['A']!, date: day(dateOf(4, 1)), startTime: clock('13:00'), endTime: clock('14:00') } });
    assert.deepEqual(await s.ask(), ['AVAILABILITY']);
    assert.equal(await refusedWith(s.add()), 'EXTRA_LESSON_TIME_TAKEN');

    assert.equal(await refusedWith(s.ask({ subjectId: other.subject.id })), 'SUBJECT_NOT_FOUND');
    assert.equal(await refusedWith(s.ask({ studentGroupId: other.groups['7A']! })), 'STUDENT_GROUP_NOT_FOUND');
    assert.equal(await refusedWith(s.ask({ teacherId: other.id['A']! })), 'TEACHER_NOT_FOUND');
    assert.equal(await refusedWith(s.ask({ coTeacherId: s.pupil.id })), 'TEACHER_NOT_FOUND');
    assert.equal(await refusedWith(s.ask({ roomId: other.rooms['R1']! })), 'ROOM_NOT_FOUND');
    await owner.user.update({ where: { id: s.id['B']! }, data: { isActive: false } });
    assert.equal(await refusedWith(s.ask({ teacherId: s.id['B']! })), 'TEACHER_NOT_FOUND');
    assert.equal(await owner.calendarLesson.count({ where: { schoolId: s.S, addedAt: { not: null } } }), 0);
    assert.deepEqual(await s.told(), []);
  });

  await check('xl-c: ramtiden får passeras, och bara när den godkänts', async () => {
    const s = await smallSchool(services, 'c');
    await owner.frameTime.create({ data: { schoolId: s.S, minGradeLevel: 7, maxGradeLevel: 9, startTime: clock('08:00'), endTime: clock('13:30') } });
    const found = await extras.preview(s.wanted(), s.admin);
    assert.deepEqual([found.stops, found.rules], [[], ['FRAME']]);
    assert.equal(await refusedWith(s.add()), 'EXTRA_LESSON_RULES FRAME');
    assert.equal(await refusedWith(s.add({ accept: ['LUNCH'] })), 'EXTRA_LESSON_RULES FRAME');
    const added = await s.add({ accept: ['FRAME'] });
    assert.ok((await s.row(added.id)).addedAt);
  });

  await check('xl-d: två tryck samtidigt ger en lektion (fem varv)', async () => {
    const s = await smallSchool(services, 'd');
    for (let week = 1; week <= 5; week += 1) {
      const raced = await Promise.allSettled([s.add({ date: dateOf(4, week) }), s.add({ date: dateOf(4, week) })]);
      assert.deepEqual(raced.map((result) => result.status).sort(), ['fulfilled', 'rejected'], `week ${week}: ${JSON.stringify(raced)}`);
      assert.equal(await refusedWith(Promise.reject((raced.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason)), 'EXTRA_LESSON_TIME_TAKEN');
      assert.equal(await owner.calendarLesson.count({ where: { schoolId: s.S, date: day(dateOf(4, week)), addedAt: { not: null } } }), 1);
    }
  });

  await check('xl-e: Ta bort tar raden, säger att den inte blir av och lämnar en gravsten till SS12000', async () => {
    const s = await smallSchool(services, 'e');
    const added = await s.add();
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    sent.length = 0;
    assert.deepEqual(await extras.remove(added.id, s.admin), { id: added.id });
    assert.equal(await owner.calendarLesson.count({ where: { id: added.id } }), 0);
    assert.equal(await owner.calendarLessonTeacher.count({ where: { calendarLessonId: added.id } }), 0);
    const told = await s.told();
    assert.deepEqual(told.map((notice) => notice.who), ['A', 'Elev', 'Vard']);
    assert.ok(told.every((notice) => notice.meta['change'] === 'REMOVED'));
    assert.match(sent.find((entry) => entry.email)!.email!.subject, /^Extra lektion blir inte av: /);
    const buried = await owner.$queryRaw<Array<{ resource: string }>>`SELECT "resource" FROM "Ss12000Tombstones" WHERE "schoolId" = ${s.S}::uuid AND "emittedId" = ${added.id}::uuid`;
    assert.ok(buried.some((row) => row.resource === 'CalendarEvent'), JSON.stringify(buried));
    assert.equal(await refusedWith(extras.remove(added.id, s.admin)), 'LESSON_NOT_FOUND');
  });

  await check('xl-f: Ta bort vägras, och en inställd tas bort utan besked', async () => {
    const s = await smallSchool(services, 'f');
    const template = await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: s.masters[0]! }, orderBy: { date: 'asc' }, select: { id: true } });
    assert.equal(await refusedWith(extras.remove(template.id, s.admin)), 'EXTRA_LESSON_NOT_ADDED');

    const begun = await s.add({ date: dateOf(4, 1) });
    await owner.calendarLesson.update({ where: { id: begun.id }, data: { startsAt: new Date('2020-01-01T10:00:00Z') } });
    assert.equal(await refusedWith(extras.remove(begun.id, s.admin)), 'EXTRA_LESSON_BEGUN');

    const registered = await s.add({ date: dateOf(4, 2) });
    await owner.attendanceRecord.create({ data: { schoolId: s.S, calendarLessonId: registered.id, studentId: s.pupil.id, status: 'PRESENT' } });
    const logged = await s.add({ date: dateOf(4, 3) });
    await owner.lessonLog.create({ data: { schoolId: s.S, calendarLessonId: logged.id, homework: 'Sidan 12' } });
    const noted = await s.add({ date: dateOf(4, 4) });
    await owner.lessonSubstituteNote.create({ data: { schoolId: s.S, calendarLessonId: noted.id, body: 'Nyckeln hänger i expeditionen' } });
    for (const lesson of [registered, logged, noted]) assert.equal(await refusedWith(extras.remove(lesson.id, s.admin)), 'EXTRA_LESSON_HAS_RECORDS');

    const asked = await s.add({ date: dateOf(4, 5) });
    const absence = await owner.teacherAbsence.create({ data: { schoolId: s.S, userId: s.id['A']!, startsAt: new Date(`${dateOf(4, 5)}T00:00:00Z`), endsAt: new Date(`${dateOf(4, 5)}T23:00:00Z`) } });
    await owner.coverRequest.create({
      data: { schoolId: s.S, requestedByUserId: s.admin.userId!, expiresAt: new Date('2096-09-01T00:00:00Z'), lessons: { create: [{ schoolId: s.S, absenceId: absence.id, calendarLessonId: asked.id }] }, recipients: { create: [{ schoolId: s.S, userId: s.id['C']! }] } },
    });
    assert.equal(await refusedWith(extras.remove(asked.id, s.admin)), 'DAY_MOVE_COVER_REQUEST');

    const cancelled = await s.add({ date: dateOf(4, 6) });
    await owner.calendarLesson.update({ where: { id: cancelled.id }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await extras.remove(cancelled.id, s.admin);
    assert.deepEqual(await s.told(), []);
    assert.equal(await owner.calendarLesson.count({ where: { schoolId: s.S, addedAt: { not: null } } }), 5);
  });

  await check('xl-g: vad som sedan står emot en extra lektion sägs, och timplanens spann räknar den inte', async () => {
    const s = await smallSchool(services, 'g');
    const added = await s.add();
    assert.deepEqual(await moves.standing(dateOf(4, 1), s.admin), []);
    await owner.roomBooking.create({ data: { schoolId: s.S, roomId: s.rooms['R2']!, bookedById: s.admin.userId!, title: 'Möte', startsAt: new Date(`${dateOf(4, 1)}T11:00:00Z`), endsAt: new Date(`${dateOf(4, 1)}T12:00:00Z`), status: 'APPROVED' } });
    assert.deepEqual(await moves.standing(dateOf(4, 1), s.admin), [{ lessonId: added.id, stops: [{ kind: 'BOOKING' }] }]);

    // A row the administrator added stays out of the published span, wherever it lies.
    await owner.calendarLesson.update({ where: { id: added.id }, data: { date: day('2096-11-20'), startsAt: new Date('2096-11-20T11:00:00Z'), endsAt: new Date('2096-11-20T12:00:00Z') } });
    const window = { academicYearId: s.year.id, yearStart: YEAR_START, yearEnd: YEAR_END, asOf: `${YEAR_START}T00:00:00.000Z` };
    for (const published of [null, { publicationId: null }]) {
      const spans = await api.withRls(s.admin, (tx) => tx.$queryRaw<Array<{ total: number; day: string | null; lastDate: string }>>(horizonStatement(window as never, published)));
      const total = spans.find((row) => row.total === 1 && row.day === null)!;
      assert.ok(total.lastDate <= PUBLISHED_TO, `${total.lastDate} with ${published ? 'the published key' : 'the admin key'}`);
    }
  });

  await check('xl-h: en annan skolas administratör ser och tar inte bort raden', async () => {
    const s = await smallSchool(services, 'h');
    const other = await smallSchool(services, 'h2');
    const added = await s.add();
    assert.equal(await refusedWith(extras.remove(added.id, other.admin)), 'LESSON_NOT_FOUND');
    assert.equal(await owner.calendarLesson.count({ where: { id: added.id } }), 1);
  });

  await check('xl-i: ett register som sparas medan Ta bort går igenom försvinner inte', async () => {
    const s = await smallSchool(services, 'i');
    const added = await s.add();
    // Ta bort stannar vid sitt besked (tabellen hålls): raden är då prövad och inte raderad.
    let release!: () => void;
    let held!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const locked = new Promise<void>((resolve) => (held = resolve));
    const holder = owner.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('LOCK TABLE "Notifications" IN SHARE MODE');
        held();
        await gate;
      },
      { timeout: 30_000 },
    );
    await locked;
    const pause = () => new Promise((resolve) => setTimeout(resolve, 700));
    const removing = extras.remove(added.id, s.admin).then(() => 'removed', () => 'refused');
    await pause();
    const saving = owner.attendanceRecord.create({ data: { schoolId: s.S, calendarLessonId: added.id, studentId: s.pupil.id, status: 'PRESENT' } }).then(() => 'saved', () => 'refused');
    await pause();
    release();
    await holder;
    const [removed, saved] = await Promise.all([removing, saving]);
    assert.ok(!(removed === 'removed' && saved === 'saved'), `ett sparat register följde med raden: ${removed} / ${saved}`);
  });

  await check('xl-j: en elev som bytt bort från den extra lektionen får inget besked när den tas bort', async () => {
    const s = await smallSchool(services, 'j');
    const added = await s.add();
    const parallel = await s.add({ studentGroupId: s.groups['7B']!, teacherId: s.id['C']!, roomId: s.rooms['R1']! });
    await services.pupilMoves.move(s.pupil.id, added.id, parallel.id, s.admin);
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await extras.remove(added.id, s.admin);
    assert.deepEqual((await s.told()).map((notice) => notice.who), ['A']);
  });

  await check('xl-k: Ta bort flyttar tillbaka den som bytt dit, och märket på den egna lektionen kommer tillbaka', async () => {
    const s = await smallSchool(services, 'k');
    await owner.schoolDaySettings.upsert({ where: { schoolId: s.S }, create: { schoolId: s.S, guardianNoticeOnMove: true }, update: { guardianNoticeOnMove: true } });
    // Vecka 1: den egna lektionen har inte börjat. Vecka 2: den egna har börjat, den extra inte.
    for (const week of [1, 2]) {
      const own = await s.add({ date: dateOf(4, week) });
      const added = await s.add({ date: dateOf(4, week), studentGroupId: s.groups['7B']!, teacherId: s.id['C']!, roomId: s.rooms['R1']! });
      const mark = { status: 'ABSENT' as const, note: 'Tandläkare', recordedById: s.id['A']!, recordedAt: new Date('2096-08-13T06:00:00.000Z') };
      await owner.attendanceRecord.create({ data: { schoolId: s.S, calendarLessonId: own.id, studentId: s.pupil.id, ...mark } });
      const onOwn = () => owner.attendanceRecord.findFirstOrThrow({ where: { calendarLessonId: own.id, studentId: s.pupil.id }, select: { status: true, note: true, recordedById: true, recordedAt: true } });
      await services.pupilMoves.move(s.pupil.id, own.id, added.id, s.admin);
      assert.equal((await onOwn()).status, 'UNKNOWN', `week ${week}`);
      if (week === 2) await owner.calendarLesson.update({ where: { id: own.id }, data: { startsAt: new Date('2020-01-01T10:00:00Z') } });
      await owner.notification.deleteMany({ where: { schoolId: s.S } });

      assert.deepEqual(await extras.remove(added.id, s.admin), { id: added.id }, `week ${week}`);
      assert.deepEqual(await onOwn(), mark, `week ${week}`);
      assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: s.S } }), 0);
      assert.equal(await owner.calendarLessonStudent.count({ where: { schoolId: s.S } }), 0);
      assert.equal(await owner.calendarLesson.count({ where: { id: added.id } }), 0);
      const moved = await s.told('LESSON_PUPIL_MOVED');
      assert.deepEqual(moved.map((notice) => notice.who), ['A', 'C', 'Vard'], `week ${week}`);
      assert.ok(moved.every((notice) => notice.meta['undone'] === true));
      assert.deepEqual((await s.told()).map((notice) => notice.who), ['C', 'Elev', 'Vard'], `week ${week}`);
    }
  });

  await check('xl-l: ett byte dit mellan Ta borts första läsning och dess lås ger LESSON_CHANGED, och nästa tryck går', async () => {
    const s = await smallSchool(services, 'l');
    const own = await s.add();
    const added = await s.add({ studentGroupId: s.groups['7B']!, teacherId: s.id['C']!, roomId: s.rooms['R1']! });
    // Ta bort stannar vid lärarens lås: raden är då läst en gång och ingen rad hålls ännu.
    let release!: () => void;
    let held!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const locked = new Promise<void>((resolve) => (held = resolve));
    const holder = owner.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('cover-teacher:' || ${s.id['C']!}, 0))`;
        held();
        await gate;
      },
      { timeout: 30_000 },
    );
    await locked;
    const removing = refusedWith(extras.remove(added.id, s.admin));
    await new Promise((resolve) => setTimeout(resolve, 700));
    await services.pupilMoves.move(s.pupil.id, own.id, added.id, s.admin);
    release();
    await holder;
    assert.equal(await removing, 'LESSON_CHANGED');
    assert.equal(await owner.calendarLesson.count({ where: { id: added.id } }), 1);
    assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: s.S } }), 1);
    await extras.remove(added.id, s.admin);
    assert.equal(await owner.lessonPupilMove.count({ where: { schoolId: s.S } }), 0);
  });

  await check('xl-m: den som trycker får inget besked, och skärmarna får veta efter tillägg och borttagning', async () => {
    const s = await smallSchool(services, 'm');
    // Den som undervisar har en tjänst för läsåret (TE409 annars).
    await owner.teacherEmployment.create({ data: { schoolId: s.S, userId: s.admin.userId!, academicYearId: s.year.id, employmentPercent: 40 } });
    await owner.user.update({ where: { id: s.admin.userId! }, data: { teaches: true } });
    broadcasts.length = 0;
    const added = await s.add({ teacherId: s.admin.userId!, coTeacherId: s.id['A']! });
    assert.deepEqual((await s.told()).map((notice) => notice.who), ['A', 'Elev', 'Vard']);
    // Apparnas utsändning går i en egen transaktion efter svaret.
    for (let i = 0; i < 40 && !broadcasts.includes(`lesson ${added.id}`); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual([...broadcasts].sort(), [`board ${s.S} ${dateOf(4, 1)} ${dateOf(4, 1)}`, `lesson ${added.id}`]);

    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    broadcasts.length = 0;
    await extras.remove(added.id, s.admin);
    assert.deepEqual((await s.told()).map((notice) => notice.who), ['A', 'Elev', 'Vard']);
    assert.ok(broadcasts.includes(`board ${s.S} ${dateOf(4, 1)} ${dateOf(4, 1)}`), broadcasts.join());
  });

  await check('xl-n: en vårdnadshavare med två barn får veta vilket', async () => {
    const s = await smallSchool(services, 'n');
    const sibling = await owner.user.create({ data: { schoolId: s.S, authId: randomUUID(), role: 'STUDENT', firstName: 'Syskon', lastName: 'Extra', email: `syskon-${MARKER}-n@probe.example.com`, studentGroupId: s.groups['7B']! } });
    await owner.guardianStudent.create({ data: { schoolId: s.S, guardianId: s.guardian.id, studentId: sibling.id } });
    const added = await s.add();
    const named = async () => (await s.told()).find((notice) => notice.who === 'Vard')!.meta['children'] as Array<{ id: string }>;
    assert.deepEqual((await named()).map((child) => child.id), [s.pupil.id]);
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await extras.remove(added.id, s.admin);
    assert.deepEqual((await named()).map((child) => child.id), [s.pupil.id]);
  });

  await check('xl-o: raden på Dagsplaneringen säger också växlingstid och årskursregel om en extra lektion', async () => {
    const s = await smallSchool(services, 'o');
    // Direkt efter 7A:s tisdagslektion, lagd innan ramtiden och regeln finns.
    const added = await s.add({ date: dateOf(2, 1), startTime: '09:00', endTime: '10:00', teacherId: s.id['C']! });
    assert.deepEqual(await moves.standing(dateOf(2, 1), s.admin), []);
    await owner.frameTime.create({ data: { schoolId: s.S, minGradeLevel: 7, maxGradeLevel: 9, startTime: clock('07:00'), endTime: clock('17:00'), changeoverMinutes: 10 } });
    await owner.availabilityConstraint.create({ data: { schoolId: s.S, type: 'UNAVAILABLE', resourceType: 'GRADE_LEVEL', dayOfWeek: 2, startTime: clock('08:00'), endTime: clock('10:00'), minGradeLevel: 7, maxGradeLevel: 7 } });
    const said = await moves.standing(dateOf(2, 1), s.admin);
    assert.deepEqual(said.map((row) => [row.lessonId, row.stops.map((stop) => stop.kind).sort()]), [[added.id, ['CHANGEOVER', 'GRADE_RULE']]]);
  });

  await check('xl-p: Ta bort tar de två lektionerna i id-ordning, som Ångra och ett byte gör, så att de inte fastnar i varandra', async () => {
    const s = await smallSchool(services, 'p');
    // Fallet som skiljer är när den egna lektionen har lägre id än den extra: den egna med lägst id bland veckorna, och en extra med högre.
    const own = await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: s.masters[0]! }, orderBy: { id: 'asc' }, select: { id: true, date: true } });
    const extra = () => s.add({ date: iso(own.date), startTime: '08:00', endTime: '09:00', studentGroupId: s.groups['7B']!, teacherId: s.id['C']! });
    let added = await extra();
    while (added.id < own.id) {
      await extras.remove(added.id, s.admin);
      added = await extra();
    }
    await services.pupilMoves.move(s.pupil.id, own.id, added.id, s.admin);
    let removing!: Promise<string>;
    await owner.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "CalendarLessons" WHERE "id" = ${own.id}::uuid FOR NO KEY UPDATE`;
        removing = extras.remove(added.id, s.admin).then(() => 'removed', (error: Error) => error.message);
        await new Promise((resolve) => setTimeout(resolve, 700));
        await tx.$queryRaw`SELECT 1 FROM "CalendarLessons" WHERE "id" = ${added.id}::uuid FOR NO KEY UPDATE`;
      },
      { timeout: 20_000 },
    );
    assert.equal(await removing, 'removed');
  });
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  await api.onModuleInit();
  const broadcasts: string[] = [];
  const realtime = {
    notifyMasterTimetableChanged: () => undefined,
    notifyLessonChanged: async (_tx: unknown, lessonId: string) => void broadcasts.push(`lesson ${lessonId}`),
    notifyLessonsChanged: async () => undefined,
    notifyCoverBoardChanged: (schoolId: string, from: string, to: string) => void broadcasts.push(`board ${schoolId} ${from} ${to}`),
  };
  const sent: OutboxEntry[] = [];
  const delivery = { wants: () => true, emailConfigured: () => true, enqueue: async (batch: readonly OutboxEntry[]) => void sent.push(...batch) };
  const notifications = new NotificationsService(api, delivery as never);
  const calendar = new CalendarService(api);
  const calendarLessons = new CalendarLessonsService(api, realtime as never, notifications);
  const versions = new ScheduleVersionsService(api, notifications);
  const masters = new MasterLessonsService(api, realtime as never, notifications);
  const services: Services = {
    owner,
    api,
    extras: new ExtraLessonService(api, masters, notifications, realtime as never, new LessonMovesService(api, realtime as never, notifications)),
    moves: new DayMoveService(api, masters, calendarLessons, notifications, realtime as never),
    pupilMoves: new LessonMovesService(api, realtime as never, notifications),
    publications: new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime as never, versions),
    reach: new DirectReachService(api),
    sent,
    broadcasts,
  };

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };
  await sweep();
  try {
    await scenarios(services);
  } finally {
    await sweep();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('probe-extra-lektion: ok');
  process.exit(0);
}

void main();
