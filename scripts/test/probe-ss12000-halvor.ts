/**
 * SS12000 v1 och en lektion som delats (E6-2b, M-4) mot en riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna: `Ss12000Service.activities` och `calendarEvents` som
 * nyckeln läser dem (`withServicePrincipal`), en delning (`LessonSplitService`) och en riktig publicering.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-ss12000-halvor.ts
 *
 * En delad lektion är två lektioner (eller tre) med samma ämne, klass, veckodag och klockslag, var och en för sina veckor, och en Activity i v1 säger inga veckor: halvorna
 * såg ut som två likadana veckoaktiviteter. v1 visar nu en av dem för kedjan av halvor: den som gäller i dag, annars den som börjar härnäst, annars den som slutade senast. Händelserna
 * (calendarEvents) för den halva som inte visas säger den halvans id, så att varje händelse har en aktivitet i listan. En lektion som aldrig delats rörs inte.
 *
 *   (va) Direkt: efter en delning är listan en aktivitet för de två halvorna och en för den lektion som aldrig delats, antalet räknar kedjan en gång, och händelser från båda
 *        halvornas veckor säger den visade halvans id;
 *   (vb) dagens halva: i dag i B:s veckor visas B, i A:s veckor A, och händelserna följer;
 *   (vc) ingen gäller i dag: i en lucka eller före båda visas den som börjar härnäst, efter båda den som slutade senast;
 *   (vd) en halva som parkerats visas aldrig, och en händelse på den säger sin egen lektion som förut;
 *   (ve) sidorna: en aktivitet i taget över listan ger varje aktivitet en gång, och totalen räknar kedjan en gång;
 *   (vf) Utkast: en delning som inte är publicerad syns inte (nyckeln läser det publicerade); efter publiceringen visas en halva av de två, i listan och på händelserna;
 *   (vg) en skola som aldrig delat får det den alltid fick: varje lektion en aktivitet, med sitt eget id på händelserna;
 *   (vh) flera kedjor i samma skola (ett par, en kedja om tre och en lektion som aldrig delats): varje händelse säger en aktivitet som finns i listan, i Direkt och i Utkast;
 *   (vi) dagens gräns är skolans egen: dagen en halva börjar och dagen den slutar, vintertid och sommartid, och timmen då UTC-datumet och skolans datum skiljer sig åt.
 *
 * Varje i en skola för sig (slug <marker>-<n>), sopad före och efter. Läsåret ligger i 2096, så varje dag i det ligger framför; halvornas veckor sätts om med ägaren där dagens läge ska
 * provas, eftersom "i dag" är den riktiga dagen.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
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
import { Ss12000Service } from '../../src/integration/ss12000.service';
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

const MARKER = 'probe-ss12000-halvor';
const YEAR_START = '2096-08-13'; // a Monday
const YEAR_END = '2097-06-11';
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const iso = (value: Date) => value.toISOString().slice(0, 10);
const plusDays = (value: string, days: number) => iso(new Date(day(value).getTime() + days * 86_400_000));
/** The Mondays of the year, from its first. */
const MONDAYS = Array.from({ length: 43 }, (_unused, week) => plusDays(YEAR_START, week * 7));
/** The Wednesday of a week of the year: the day the lesson runs. */
const wednesday = (week: number) => plusDays(MONDAYS[week]!, 2);

interface School {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  /** The lesson: Wednesdays 10:00–11:00 for 7A, with T1, from the first week to the last. */
  lesson: string;
  teacherId: string;
  secondTeacherId: string;
  thirdTeacherId: string;
  groupId: string;
  subjectId: string;
  otherSubjectId: string;
  pupilId: string;
  names: Map<string, string>;
}

async function givenSchool(owner: Owner, suffix: string): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Utkast', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const t1 = await person('T1', 'TEACHER');
  const t2 = await person('T2', 'TEACHER');
  const t3 = await person('T3', 'TEACHER');
  const year = await owner.academicYear.create({
    data: { schoolId: school.id, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true },
  });
  const group = await owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
  const pupil = await person('Elev', 'STUDENT', { studentGroupId: group.id });
  const subject = await owner.subject.create({ data: { schoolId: school.id, name: `${slug} matte` } });
  const other = await owner.subject.create({ data: { schoolId: school.id, name: `${slug} historia` } });
  const lesson = await owner.masterLesson.create({
    data: { schoolId: school.id, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: t1.id, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00') },
  });
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' },
    lesson: lesson.id,
    teacherId: t1.id,
    secondTeacherId: t2.id,
    thirdTeacherId: t3.id,
    groupId: group.id,
    subjectId: subject.id,
    otherSubjectId: other.id,
    pupilId: pupil.id,
    names: new Map([
      [t1.id, 'T1'],
      [t2.id, 'T2'],
      [t3.id, 'T3'],
    ]),
  };
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;

  /** What the notices of the publication would have asked for: one entry for each read of recipients, with the number of lessons it asked for (the notices read one lesson at a time, or all at once). */
  const asked: number[] = [];
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const notifications = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => {
      asked.push(1);
      return [];
    },
    recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => {
      asked.push(scopes.length);
      return scopes.map(() => []);
    },
    notifyUsers: async () => 1,
  } as unknown as NotificationsService;
  const calendar = new CalendarService(api);
  const tellingFamilies = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const versions = new ScheduleVersionsService(api, tellingFamilies);
  const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
  const svc = {
    versions,
    splits: new LessonSplitService(api, realtime, new MasterLessonsService(api, realtime, notifications)),
    masters: new MasterLessonsService(api, realtime, notifications),
    publications: new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions),
    drafts: new DraftService(api, calendar, versions, realtime),
    reach: new DirectReachService(api),
  };

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };

  /** The school as a Utkast school with the grundschema published once: the draft is the published grundschema and nothing differs. */
  const drafted = async (s: School) => {
    await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
    await svc.reach.acknowledge(s.admin);
    await svc.drafts.switchMode('DRAFT', s.admin);
  };
  const publishDraft = (s: School, range: { validFrom?: string; validTo?: string } = {}) =>
    svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, ...range }, s.admin);
  const lostByPublish = (outcome: Awaited<ReturnType<typeof publishDraft>>) => outcome.gates.find((gate) => gate.code === 'PUB_DAY_OPS_LOST')?.count ?? 0;

  /** The class's rows as the calendar has them, by date. */
  const rowsOf = async (s: School) => {
    const rows = await owner.calendarLesson.findMany({
      where: { schoolId: s.schoolId, studentGroupId: s.groupId },
      select: { id: true, date: true, startsAt: true, status: true, note: true, masterLessonId: true, teachers: { select: { role: true, teacherId: true } }, attendanceRecords: { select: { id: true } } },
      orderBy: { date: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      date: iso(row.date),
      starts: row.startsAt.toISOString(),
      status: row.status,
      note: row.note,
      master: row.masterLessonId,
      teachers: row.teachers.map((teacher) => `${teacher.role}:${s.names.get(teacher.teacherId) ?? teacher.teacherId}`).sort().join(','),
      attendance: row.attendanceRecords.length,
    }));
  };
  type Row = Awaited<ReturnType<typeof rowsOf>>[number];
  /** What a row says of its day, whichever lesson it hangs on. */
  const dayOf = (row: Row) => `${row.date}|${row.status}|${row.note ?? ''}|${row.teachers}|${row.attendance}`;
  const byId = (rows: readonly Row[]) => new Map(rows.map((row) => [row.id, row]));

  /** A vikarie on one row, as assigning one leaves it: the lead's row is replaced by the vikarie's. */
  const substitute = async (s: School, date: string, teacherId: string = s.secondTeacherId) => {
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(date) } });
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'LEAD' } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId, role: 'SUBSTITUTE' } });
    return row.id;
  };
  const noteOn = async (s: School, date: string, note: string) => {
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(date) } });
    await owner.calendarLesson.update({ where: { id: row.id }, data: { note } });
  };
  const cancel = async (s: School, date: string) => {
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(date) } });
    await owner.calendarLesson.update({ where: { id: row.id }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
  };
  const attend = async (s: School, date: string) => {
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(date) } });
    await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, studentId: s.pupilId, status: 'PRESENT' } });
  };
  /** Some days of the school that the day's operations leave their mark on: a vikarie, a note, a cancelled lesson, a register. */
  const marked = async (s: School) => {
    await substitute(s, wednesday(12));
    await attend(s, wednesday(12));
    await noteOn(s, wednesday(15), 'Ta med miniräknare');
    await cancel(s, wednesday(20));
    await substitute(s, wednesday(30));
  };
  const lessonRow = (id: string) => owner.masterLesson.findUniqueOrThrow({ where: { id } });
  const latestSnapshot = async (s: School) => {
    const publication = await owner.timetablePublication.findFirstOrThrow({ where: { schoolId: s.schoolId, academicYearId: s.yearId, publishMode: 'DRAFT' }, orderBy: { publishedAt: 'desc' }, select: { id: true } });
    return new Map((await owner.publishedLesson.findMany({ where: { publicationId: publication.id } })).map((row) => [row.masterLessonId, row]));
  };
  /** Each row hangs on the lesson that owns its date, and keeps everything it said of its day (the rows from before the cut are the rows after). */
  const assertHandedOver = (before: readonly Row[], after: readonly Row[], owns: (date: string) => string, what: string) => {
    assert.deepEqual([...after.map((row) => row.id)].sort(), [...before.map((row) => row.id)].sort(), `${what}: no row was taken or laid again`);
    const was = byId(before);
    for (const row of after) {
      assert.equal(row.master, owns(row.date), `${what}: the row of ${row.date} hangs on the wrong lesson`);
      assert.equal(dayOf(row), dayOf(was.get(row.id)!), `${what}: the row of ${row.date} changed`);
    }
  };

  /** The statements the client sends while `body` runs, counted at the driver. */
  const statementsDuring = async <T>(body: () => Promise<T>): Promise<{ result: T; sent: number }> => {
    let sent = 0;
    const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const query = prototype.query;
    prototype.query = function (this: Client, ...args: unknown[]) {
      sent += 1;
      return query.apply(this, args);
    };
    try {
      return { result: await body(), sent };
    } finally {
      prototype.query = query;
    }
  };

  const v1 = new Ss12000Service(api);
  const realToday = () => iso(new Date());
  /** The class's lessons in the order v1 lists them, by the ids it shows. */
  const listed = async (s: School, limit?: string, offset?: string) => {
    const page = await v1.activities(s.schoolId, limit, offset);
    return { ids: page.data.map((activity) => activity.id), total: page.totalCount };
  };
  /** The events of the weeks around the cut (MONDAYS[10]), as [row's lesson in the calendar, the activity the event names]. */
  const eventsAround = async (s: School) => {
    const events = await v1.calendarEvents(s.schoolId, MONDAYS[8]!, MONDAYS[12]!, '500', '0');
    const rows = new Map((await rowsOf(s)).map((row) => [row.id, row.master]));
    return events.data.map((event) => ({ own: rows.get(event.id) ?? null, names: event.activityId }));
  };
  /** The halves' weeks, set by the owner: today is the real day, and the year is in 2096. */
  const weeks = async (halves: Array<[string, string | null, string | null]>) => {
    // In one transaction: after one half is changed and before the other the two stand in the same weeks, and the database judges the state at COMMIT (D1, 20270331090000).
    await owner.$transaction(halves.map(([id, from, to]) => owner.masterLesson.update({ where: { id }, data: { startDate: from ? day(from) : null, endDate: to ? day(to) : null } })));
  };
  const given = async (suffix: string, mode: 'DIRECT' | 'DRAFT'): Promise<School> => {
    const s = await givenSchool(owner, suffix);
    await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
    await svc.reach.acknowledge(s.admin);
    if (mode === 'DRAFT') await svc.drafts.switchMode('DRAFT', s.admin);
    return s;
  };
  /** A lesson that is never cut, Thursdays 13:00–14:00 for the class, with its rows laid out (Direkt: the next legacyPublish). */
  const alone = async (s: School) => {
    const lesson = await owner.masterLesson.create({
      data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.otherSubjectId, studentGroupId: s.groupId, teacherId: s.secondTeacherId, dayOfWeek: 4, startTime: time('13:00'), endTime: time('14:00') },
    });
    return lesson.id;
  };
  const cut = async (s: School) => {
    const result = await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin);
    return result.middle.id;
  };
  const same = (list: readonly (string | null)[], id: string) => assert.deepEqual([...new Set(list)], [id]);

  const RealDate = Date;
  /** The service reads `new Date()`: run `body` with the clock at `iso` (and the real clock back after). */
  const atClock = async <T>(iso: string, body: () => Promise<T>): Promise<T> => {
    const fake = new RealDate(iso).getTime();
    class FakeDate extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(fake);
        else super(...(args as [string]));
      }
      static now() {
        return fake;
      }
    }
    (globalThis as unknown as { Date: unknown }).Date = FakeDate;
    try {
      return await body();
    } finally {
      (globalThis as unknown as { Date: unknown }).Date = RealDate;
    }
  };
  /** The published snapshot's weeks, set by the owner with the table's triggers off for the statement (a published lesson is fixed, PUBLISHED_LESSON_IS_FIXED). */
  const snapshotWeeks = async (s: School, halves: Array<[string, string | null, string | null]>) => {
    const root = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
    await root.connect();
    try {
      await root.query(`SET session_replication_role = replica`);
      for (const [id, from, to] of halves) {
        await root.query(`UPDATE "PublishedLessons" SET "startDate" = $2::date, "endDate" = $3::date WHERE "schoolId" = $1 AND "masterLessonId" = $4`, [s.schoolId, from, to, id]);
      }
    } finally {
      await root.end();
    }
  };

  await sweep();
  try {
    await check('(va) Direkt: a cut lesson is one activity beside the lesson that was never cut, the total counts the chain once, and the events of both halves name the one that is shown', async () => {
      const s = await given('a', 'DIRECT');
      const other = await alone(s);
      const b = await cut(s);
      const list = await listed(s);
      assert.equal(list.total, 2, 'the chain once and the lesson that was never cut');
      assert.deepEqual([...list.ids].sort(), [s.lesson, other].sort(), 'today is before B begins (2096): A, which is open at its start, is the one that applies');
      const events = await eventsAround(s);
      assert.ok(events.some((event) => event.own === b) && events.some((event) => event.own === s.lesson), 'rows of both halves are in the weeks');
      same(events.filter((event) => event.own === b || event.own === s.lesson).map((event) => event.names), s.lesson);
    });

    await check('(vb) the half that applies today is the one shown: B in B\'s weeks, A in A\'s, and the events follow', async () => {
      const s = await given('b', 'DIRECT');
      const b = await cut(s);
      const today = realToday();
      await weeks([
        [s.lesson, null, plusDays(today, -10)],
        [b, plusDays(today, -9), null],
      ]);
      assert.deepEqual((await listed(s)).ids, [b], 'B applies today');
      same((await eventsAround(s)).filter((event) => event.own === b || event.own === s.lesson).map((event) => event.names), b);
      await weeks([
        [s.lesson, null, plusDays(today, 10)],
        [b, plusDays(today, 11), null],
      ]);
      assert.deepEqual((await listed(s)).ids, [s.lesson], 'A applies today');
      same((await eventsAround(s)).filter((event) => event.own === b || event.own === s.lesson).map((event) => event.names), s.lesson);
    });

    await check('(vc) when none applies today: the one that begins next, and after both the one that ended last', async () => {
      const s = await given('c', 'DIRECT');
      const b = await cut(s);
      const today = realToday();
      await weeks([
        [s.lesson, plusDays(today, 10), plusDays(today, 20)],
        [b, plusDays(today, 21), null],
      ]);
      assert.deepEqual((await listed(s)).ids, [s.lesson], 'both are ahead: the nearer');
      await weeks([
        [s.lesson, null, plusDays(today, -30)],
        [b, plusDays(today, 20), null],
      ]);
      assert.deepEqual((await listed(s)).ids, [b], 'a gap: the one that begins next, not the one that ended');
      await weeks([
        [s.lesson, plusDays(today, -40), plusDays(today, -30)],
        [b, plusDays(today, -29), plusDays(today, -10)],
      ]);
      assert.deepEqual((await listed(s)).ids, [b], 'both are behind: the one that ended last');
    });

    await check('(vd) a half that is set aside is never shown, and an event of it names its own lesson as before', async () => {
      const s = await given('d', 'DIRECT');
      const b = await cut(s);
      const today = realToday();
      await weeks([
        [s.lesson, null, plusDays(today, -10)],
        [b, plusDays(today, -9), null],
      ]);
      await owner.masterLesson.update({ where: { id: b }, data: { isParked: true } });
      assert.deepEqual((await listed(s)).ids, [s.lesson], 'B applies today but is set aside: A is the activity');
      const events = await eventsAround(s);
      same(events.filter((event) => event.own === b).map((event) => event.names), b);
    });

    await check('(ve) one activity at a time over the list gives each once, and the total counts the chain once', async () => {
      const s = await given('e', 'DIRECT');
      const other = await alone(s);
      await cut(s);
      const first = await listed(s, '1', '0');
      const second = await listed(s, '1', '1');
      const third = await listed(s, '1', '2');
      assert.equal(first.total, 2);
      assert.equal(first.ids.length + second.ids.length, 2);
      assert.equal(third.ids.length, 0, 'there is no third');
      assert.deepEqual([...first.ids, ...second.ids].sort(), [s.lesson, other].sort(), 'each once');
    });

    await check('(vf) Utkast: a cut that is not published is not seen; after the publication one half of the two is, in the list and on the events', async () => {
      const s = await given('f', 'DRAFT');
      const b = await cut(s);
      assert.deepEqual((await listed(s)).ids, [s.lesson], 'the key reads what is published: the lesson, whole');
      assert.equal((await listed(s)).total, 1);
      await publishDraft(s);
      const snapshot = await owner.publishedLesson.findMany({ where: { schoolId: s.schoolId }, select: { masterLessonId: true, splitOfId: true } });
      assert.ok(snapshot.some((row) => row.masterLessonId === b && row.splitOfId === s.lesson), 'the snapshot has the band');
      const after = await listed(s);
      assert.equal(after.total, 1, 'the chain once');
      assert.deepEqual(after.ids, [s.lesson], 'A applies today (open at its start)');
      same((await eventsAround(s)).filter((event) => event.own === b || event.own === s.lesson).map((event) => event.names), s.lesson);
      // The snapshot's weeks decide, not the draft's: today in B's weeks shows B. A published lesson is fixed (PUBLISHED_LESSON_IS_FIXED), so the weeks are set by the owner with
      // the table's triggers off for the statement, as the owner can.
      const today = realToday();
      const root = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
      await root.connect();
      try {
        await root.query(`SET session_replication_role = replica`);
        await root.query(`UPDATE "PublishedLessons" SET "endDate" = $2::date WHERE "schoolId" = $1 AND "masterLessonId" = $3`, [s.schoolId, plusDays(today, -10), s.lesson]);
        await root.query(`UPDATE "PublishedLessons" SET "startDate" = $2::date, "endDate" = NULL WHERE "schoolId" = $1 AND "masterLessonId" = $3`, [s.schoolId, plusDays(today, -9), b]);
      } finally {
        await root.end();
      }
      assert.deepEqual((await listed(s)).ids, [b]);
      same((await eventsAround(s)).filter((event) => event.own === b || event.own === s.lesson).map((event) => event.names), b);
    });

    await check('(vg) a school that never cut: every lesson an activity, each event naming its own lesson', async () => {
      for (const mode of ['DIRECT', 'DRAFT'] as const) {
        const s = await given(`g${mode === 'DIRECT' ? 'x' : 'y'}`, mode);
        if (mode === 'DIRECT') await alone(s);
        const list = await listed(s);
        assert.equal(list.total, mode === 'DIRECT' ? 2 : 1);
        const events = await eventsAround(s);
        assert.ok(events.length > 0);
        for (const event of events) assert.equal(event.names, event.own, `an event names its own lesson (${mode})`);
      }
    });

    await check('(vh) several chains in one school (a pair, a chain of three and a lesson never cut): the list holds one activity for each, and every event names an activity of the list, in Direkt and in Utkast', async () => {
      for (const mode of ['DIRECT', 'DRAFT'] as const) {
        const s = await given(mode === 'DIRECT' ? 'hx' : 'hy', mode);
        const another = async (dayOfWeek: number, start: string, end: string) =>
          (await owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.otherSubjectId, studentGroupId: s.groupId, teacherId: s.secondTeacherId, dayOfWeek, startTime: time(start), endTime: time(end) } })).id;
        const second = await another(4, '13:00', '14:00');
        const lone = await another(5, '09:00', '10:00');
        // Direkt: the rows of the two new lessons are laid out by the next publication of the year; Utkast: by a publication of the draft
        if (mode === 'DIRECT') await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
        else await publishDraft(s);
        const b1 = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
        const cutTwice = await svc.splits.split(second, { from: MONDAYS[8]!, to: MONDAYS[12]! }, s.admin);
        const [b2, c2] = [cutTwice.middle.id, cutTwice.after!.id];
        if (mode === 'DRAFT') await publishDraft(s);
        const today = realToday();
        const halves: Array<[string, string | null, string | null]> = [
          [s.lesson, null, plusDays(today, -10)],
          [b1, plusDays(today, -9), null],
          [second, null, plusDays(today, -30)],
          [b2, plusDays(today, -29), plusDays(today, 30)],
          [c2, plusDays(today, 31), null],
        ];
        if (mode === 'DIRECT') await weeks(halves);
        else await snapshotWeeks(s, halves);
        const list = await listed(s);
        assert.equal(list.total, 3, `${mode}: the pair, the three and the lesson that was never cut`);
        assert.deepEqual([...list.ids].sort(), [b1, b2, lone].sort(), `${mode}: B1 applies today, and so does the middle of the three`);
        const events = await v1.calendarEvents(s.schoolId, MONDAYS[0]!, MONDAYS[42]!, '500', '0');
        assert.ok(events.data.length > 100, `${mode}: the rows of all the lessons are in the year`);
        const inList = new Set(list.ids);
        assert.deepEqual(events.data.filter((event) => event.activityId === null || !inList.has(event.activityId)).map((event) => event.id), [], `${mode}: every event names an activity of the list`);
      }
    });

    await check('(vi) the day a half begins and the day it ends are the school\'s own, in winter and in summer, also when the UTC date is another one', async () => {
      const s = await given('i', 'DIRECT');
      const b = await cut(s);
      const c = (await svc.splits.split(b, { from: MONDAYS[30]! }, s.admin)).middle.id;
      await weeks([
        [s.lesson, null, '2097-01-11'],
        [b, '2097-01-12', '2097-05-31'],
        [c, '2097-06-01', null],
      ]);
      const shown = async (iso: string) => (await atClock(iso, () => listed(s))).ids;
      assert.deepEqual(await shown('2097-01-11T22:59:59Z'), [s.lesson], 'winter: 23:59:59 on the 11th in Stockholm, the last second of A');
      assert.deepEqual(await shown('2097-01-11T23:00:00Z'), [b], 'winter: midnight in Stockholm, the 11th by the UTC date, the day B begins');
      assert.deepEqual(await shown('2097-05-31T21:59:59Z'), [b], 'summer: 23:59:59 on the 31st in Stockholm, the last second of B');
      assert.deepEqual(await shown('2097-05-31T22:00:00Z'), [c], 'summer: midnight in Stockholm, the 31st by the UTC date, the day C begins');
      const events = await atClock('2097-01-11T23:30:00Z', () => v1.calendarEvents(s.schoolId, MONDAYS[0]!, MONDAYS[42]!, '500', '0'));
      same(events.data.map((event) => event.activityId), b);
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
  console.log('\nss12000-halvor probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
