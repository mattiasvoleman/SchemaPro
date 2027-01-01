/**
 * Att dela en lektion från en vecka i Utkast (E6-2b, U2) mot en riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna och en riktig publicering.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-dela-lektion-utkast.ts
 *
 * I Direkt flyttar delningen raderna själv. I Utkast skriver den bara lektionerna, och utan ett band mellan halvorna såg nästa publicering A som en lektion som kortats (raderna efter dess
 * nya slut togs, med vikarie, sal för en dag och anteckning, och PUB_DAY_OPS_LOST sa det) och B som en ny lektion (som lades ut på nytt). Nu bär B ett band till A (splitOfId), och
 * publiceringen flyttar A:s rader för B:s veckor till B (split-band.ts).
 *
 *   (da) en delning och inget mer: raderna från måndagen är B:s efter publiceringen, med samma id:n, vikarie, anteckning, inställd rad och närvaro; ingen rad tas eller läggs ut på nytt,
 *        ingen PUB_DAY_OPS_LOST, ingen får besked, och ögonblicksbilden har både A och B med bandet;
 *   (db) en delning och en ny lärare på B: bara raderna från måndagen får den, och B:s klass får besked en gång;
 *   (dc) en period delar i tre: raderna följer sina egna datum, och en ny lärare på mitten når bara periodens rader;
 *   (dd) en kedja, B delad till C innan något publicerats: bandet följs upp till A, raderna före B:s delning är B:s och de efter C:s;
 *   (de) en halva som redan är publicerad delas igen: C:s rader kommer från B, inte från A;
 *   (df) en publicering av en del av läsåret: raderna i dagarna flyttas, de efter står kvar på A, och nästa publicering tar dem (ögonblicksbilden utan B);
 *   (dg) A borttagen efter delningen: ingen vägran, bandet nollas, och publiceringen går;
 *   (dh) en halva med ett annat ämne är en ny lektion: bandet används inte, raderna tas och vikarien sägs förlorad;
 *   (di) två publicerade halvor slås ihop i Utkast: raderna går till den som blir kvar, med sina id:n och sin vikarie;
 *   (dj) ett kastat utkast: halvan som inte var publicerad är borta, och en publicerad halva som tagits bort kommer tillbaka med sitt band;
 *   (dk) tabellen: ett band till en annan skolas lektion, och till lektionen själv, nekas av databasen, och en lektion som tas bort släpper sina halvor;
 *   (do) en lektion på en söndag delas med en period: raden på periodens sista dag, som är en lektionsdag, är halvans (en halvas sista dag hör till dess dagar);
 *   (dm) en publicering av många delningar skickar inte fler satser för var och en: en lektion vars enda ändring är sina veckor, och som inte har någon rad utanför dem, skrivs inte alls;
 *   (dn) en rad som ingen halvas veckor når tas som förut, och sägs: en delning städar inte bort det som aldrig var lektionens;
 *   (do) en återställning i Utkast av en version från före delningen, när halvorna skiljer sig åt (lärare från delningen): bandet slår ihop dem utan att röra en rad, och publiceringen
 *        som följer lämnar varje rad under sitt id, hos lektionen, med versionens lärare och med vikarie och anteckning kvar;
 *   (dp) en lektion som görs om med en annan lärare och en annan sal (en regenerering): raderna den antar får lärare och sal, utom en sal ändrad för en dag, en vikarie och en rad med närvaro;
 *   (ds) en version sparad EFTER delningen och lektionen hel igen (ihopslagen och publicerad): en återställning delar den i versionens halvor med bandet, och publiceringen som följer lämnar varje rad under
 *        sitt id hos halvan som har dess datum, med vikarie, anteckning, inställd rad och närvaro, utan PUB_DAY_OPS_LOST (E6-2b, del 3); ingen rad rörs av själva återställningen;
 *   (dt) samma när halvorna skiljer sig åt (en annan lärare från delningen): den senare halvans rader får versionens lärare, utom där en vikarie står;
 *   (du) en version av tre halvor (delad två gånger): tre lektioner kommer tillbaka med bandet i en kedja, och raderna går till halvan som har deras datum.
 *   (dv) året är delat på ett annat datum än versionen (g642 F2, omsnittet): återställningen slår ihop halvorna och delar dem i versionens, rör ingen rad, och publiceringen ger varje rad, också de mellan snitten, till halvan som har dess datum med vikarie, anteckning, inställd rad och närvaro.
 *   (dq) över slumpade världar och en version från före delningarna som återställs i slutet: samma kalender i Direkt och i Utkast, rad för rad, och en lektion kvar;
 *   (dl) över slumpade världar: samma delningar och ändringar i ett läsår i Direkt och ett i Utkast ger samma kalender, rad för rad, med samma rader som förut.
 *
 * Varje i en skola för sig (slug <marker>-<n>), sopad före och efter. Läsåret ligger i 2096, så varje dag i det ligger framför.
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

const MARKER = 'probe-dela-lektion-utkast';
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

  await sweep();
  try {
    await check('(da) a cut in Utkast and nothing more: the rows from the Monday are B\'s, with their ids, vikarie, note, cancellation and register, and nobody is told', async () => {
      const s = await givenSchool(owner, 'a');
      await drafted(s);
      await marked(s);
      const before = await rowsOf(s);
      assert.ok(before.length >= 40, `${before.length} rows laid`);
      const cut = await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin);
      const b = cut.middle.id;
      assert.notEqual(b, s.lesson);
      assert.equal((await lessonRow(b)).splitOfId, s.lesson, 'B names the lesson it was cut from');
      assert.equal((await lessonRow(s.lesson)).splitOfId, null);
      assert.deepEqual(cut.movedRows, { middle: 0, after: 0 }, 'the cut moves no row in Utkast');
      assert.ok((await rowsOf(s)).every((row) => row.master === s.lesson), 'every row is still A\'s after the cut');

      asked.length = 0;
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0, 'no vikarie, note or register is lost');
      assert.equal(outcome.draft!.removed, 0, 'no row is taken');
      assert.equal(outcome.draft!.adopted, 0);
      assert.deepEqual(asked, [], 'a cut changes nothing anybody sees: nobody is told');
      assertHandedOver(before, await rowsOf(s), (date) => (date >= MONDAYS[10]! ? b : s.lesson), 'a cut');
      const snapshot = await latestSnapshot(s);
      assert.deepEqual([...snapshot.keys()].sort(), [s.lesson, b].sort(), 'the snapshot has both halves');
      assert.equal(snapshot.get(b)!.splitOfId, s.lesson, 'and the band');
      assert.equal(snapshot.get(s.lesson)!.endDate?.toISOString().slice(0, 10), plusDays(MONDAYS[10]!, -1));
    });

    await check('(db) a cut and a new teacher on B: only the rows from the Monday that may be written get her, a vikarie stays, and B\'s class is told once', async () => {
      const s = await givenSchool(owner, 'b');
      await drafted(s);
      await marked(s);
      const before = await rowsOf(s);
      const cut = await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin);
      const b = cut.middle.id;
      await svc.masters.update(b, { teacherId: s.thirdTeacherId }, s.admin);

      asked.length = 0;
      const outcome = await publishDraft(s);
      assert.equal(outcome.draft!.removed, 0);
      const after = await rowsOf(s);
      assert.deepEqual(after.map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'the same rows');
      for (const row of after) {
        assert.equal(row.master, row.date >= MONDAYS[10]! ? b : s.lesson);
        if (row.date < MONDAYS[10]!) assert.equal(dayOf(row), dayOf(byId(before).get(row.id)!), `the row of ${row.date} before the Monday is as it was`);
        else if (!row.teachers.includes('SUBSTITUTE') && row.status === 'SCHEDULED') assert.ok(row.teachers.includes('LEAD:T3'), `the row of ${row.date} has the new teacher: ${row.teachers}`);
      }
      assert.ok(after.find((row) => row.date === wednesday(30))!.teachers.includes('SUBSTITUTE:T2'), 'a vikarie stays');
      assert.equal(lostByPublish(outcome), 0);
      assert.deepEqual(asked, [1], 'B is the one lesson that changed: its recipients are read once, and A\'s are not');
    });

    await check('(dc) a period cuts in three: each row goes by its own date, and a new teacher on the middle reaches the period alone', async () => {
      const s = await givenSchool(owner, 'c');
      await drafted(s);
      await marked(s);
      const before = await rowsOf(s);
      const cut = await svc.splits.split(s.lesson, { from: MONDAYS[10]!, to: MONDAYS[14]! }, s.admin);
      const [b, c] = [cut.middle.id, cut.after!.id];
      assert.equal((await lessonRow(b)).splitOfId, s.lesson);
      assert.equal((await lessonRow(c)).splitOfId, s.lesson, 'both new halves name the lesson that was cut');
      await svc.masters.update(b, { teacherId: s.thirdTeacherId }, s.admin);

      await publishDraft(s);
      const after = await rowsOf(s);
      assert.deepEqual(after.map((row) => row.id).sort(), before.map((row) => row.id).sort());
      const periodEnd = plusDays(MONDAYS[14]!, 6);
      for (const row of after) {
        const owner_ = row.date < MONDAYS[10]! ? s.lesson : row.date <= periodEnd ? b : c;
        assert.equal(row.master, owner_, `the row of ${row.date}`);
        const wasLead = row.date >= MONDAYS[10]! && row.date <= periodEnd && !row.teachers.includes('SUBSTITUTE') && row.status === 'SCHEDULED';
        if (wasLead) assert.ok(row.teachers.includes('LEAD:T3'), `the period's row of ${row.date}: ${row.teachers}`);
        else if (!row.teachers.includes('SUBSTITUTE') && row.status === 'SCHEDULED') assert.ok(row.teachers.includes('LEAD:T1'), `the row of ${row.date} outside the period: ${row.teachers}`);
      }
    });

    await check('(do) a lesson on a Sunday cut with a period: the rows of the period\'s last day, a Sunday, are the half\'s, and every row goes by its own date', async () => {
      const s = await givenSchool(owner, 'o');
      await owner.masterLesson.update({ where: { id: s.lesson }, data: { dayOfWeek: 7 } });
      await drafted(s);
      const before = await rowsOf(s);
      assert.ok(before.length >= 40, `${before.length} rows laid`);
      const cut = await svc.splits.split(s.lesson, { from: MONDAYS[10]!, to: MONDAYS[14]! }, s.admin);
      const [b, c] = [cut.middle.id, cut.after!.id];
      await publishDraft(s);
      // The period ends on the Sunday that closes week 14, and the lesson runs on a Sunday: the row of that very day is the half's (a row on the last day of a half's weeks).
      const periodEnd = plusDays(MONDAYS[14]!, 6);
      const after = await rowsOf(s);
      assert.ok(after.some((row) => row.date === periodEnd), 'the lesson has a row on the last day of the period');
      assertHandedOver(before, after, (date) => (date < MONDAYS[10]! ? s.lesson : date <= periodEnd ? b : c), 'a cut of a Sunday lesson');
    });

    await check('(dd) a chain, B cut again into C before anything is published: the band is followed up to A, and each row goes to the half that owns its date', async () => {
      const s = await givenSchool(owner, 'd');
      await drafted(s);
      await marked(s);
      const before = await rowsOf(s);
      const startsBefore = new Map((await owner.calendarLesson.findMany({ where: { schoolId: s.schoolId, studentGroupId: s.groupId }, select: { date: true, startsAt: true } })).map((row) => [iso(row.date), row.startsAt.getTime()]));
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      const c = (await svc.splits.split(b, { from: MONDAYS[20]! }, s.admin)).middle.id;
      assert.equal((await lessonRow(c)).splitOfId, b, 'C names the half it was cut from');
      // A new hour for C: its rows from the Monday move to it, and C's class is the one that is told, once, for the one lesson.
      await svc.masters.update(c, { startTime: '11:00', endTime: '12:00' }, s.admin);

      asked.length = 0;
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0);
      const after = await rowsOf(s);
      assert.deepEqual(after.map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'the same rows');
      for (const row of after) assert.equal(row.master, row.date < MONDAYS[10]! ? s.lesson : row.date < MONDAYS[20]! ? b : c, `the row of ${row.date}`);
      const hours = await owner.calendarLesson.findMany({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, status: 'SCHEDULED' }, select: { date: true, startsAt: true } });
      for (const row of hours) {
        const hourLater = iso(row.date) >= MONDAYS[20]! ? 3_600_000 : 0;
        assert.equal(row.startsAt.getTime() - startsBefore.get(iso(row.date))!, hourLater, `the hour of ${iso(row.date)}`);
      }
      assert.deepEqual(asked, [1], 'C is the one lesson that changed');
    });

    await check('(dq) the middle one of a chain of halves is deleted: the half cut from it is a half of the lesson it was cut from now, and keeps what its weeks hold', async () => {
      const s = await givenSchool(owner, 'q');
      await drafted(s);
      await substitute(s, wednesday(12)); // the weeks of B, which goes
      await substitute(s, wednesday(22)); // the weeks of C, which stays
      await noteOn(s, wednesday(30), 'prov');
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      const c = (await svc.splits.split(b, { from: MONDAYS[20]! }, s.admin)).middle.id;
      const before = await rowsOf(s);
      await svc.masters.remove(b, s.admin);
      assert.equal((await lessonRow(c)).splitOfId, s.lesson, 'C is a half of the lesson B was cut from, not of nothing');
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 1, 'only the vikarie of the weeks that went with B is lost, and said to be');
      const after = await rowsOf(s);
      const was = byId(before);
      const kept = after.filter((row) => row.date >= MONDAYS[20]!);
      assert.equal(kept.length, before.filter((row) => row.date >= MONDAYS[20]!).length, 'every row of C\'s weeks is there');
      for (const row of kept) {
        assert.equal(row.master, c, `the row of ${row.date} is C\'s`);
        assert.equal(dayOf(row), dayOf(was.get(row.id)!), `the row of ${row.date} is the row it was, with its vikarie and note`);
      }
      assert.equal(after.filter((row) => row.date >= MONDAYS[10]! && row.date < MONDAYS[20]!).length, 0, 'the weeks of B are gone with B');
    });

    await check('(de) a half that is published is cut again: C\'s rows come from B, and A\'s are not touched', async () => {
      const s = await givenSchool(owner, 'e');
      await drafted(s);
      await marked(s);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await publishDraft(s);
      const before = await rowsOf(s);
      const c = (await svc.splits.split(b, { from: MONDAYS[25]! }, s.admin)).middle.id;
      assert.equal((await lessonRow(c)).splitOfId, b);
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0);
      assertHandedOver(before, await rowsOf(s), (date) => (date < MONDAYS[10]! ? s.lesson : date < MONDAYS[25]! ? b : c), 'a cut of a published half');
    });

    await check('(df) a publication of part of the year moves the rows in its days, and the next takes the rest, from the snapshot that has no B', async () => {
      const s = await givenSchool(owner, 'f');
      await drafted(s);
      await marked(s);
      const before = await rowsOf(s);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await svc.masters.update(b, { teacherId: s.thirdTeacherId }, s.admin);
      // The first publication reaches from the first week to the end of week 14: the rows of weeks 10 to 14 are B's, those after are still A's.
      const firstEnd = plusDays(MONDAYS[14]!, 6);
      await publishDraft(s, { validFrom: YEAR_START, validTo: firstEnd });
      const middle = await rowsOf(s);
      assert.deepEqual(middle.map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'the same rows after the first publication');
      for (const row of middle) assert.equal(row.master, row.date < MONDAYS[10]! ? s.lesson : row.date <= firstEnd ? b : s.lesson, `after the first: ${row.date}`);
      // The second reaches the rest. The snapshot it carries from for those days is the original one, which has A alone.
      const outcome = await publishDraft(s, { validFrom: plusDays(firstEnd, 1), validTo: YEAR_END });
      assert.equal(lostByPublish(outcome), 0, 'the rest is carried by the band too: nothing is lost');
      const after = await rowsOf(s);
      assert.deepEqual(after.map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'the same rows after the second');
      for (const row of after) {
        assert.equal(row.master, row.date < MONDAYS[10]! ? s.lesson : b, `after the second: ${row.date}`);
        if (row.date >= MONDAYS[10]! && !row.teachers.includes('SUBSTITUTE') && row.status === 'SCHEDULED') assert.ok(row.teachers.includes('LEAD:T3'), `${row.date}: ${row.teachers}`);
      }
      assert.equal(dayOf(after.find((row) => row.date === wednesday(30))!).includes('SUBSTITUTE:T2'), true, 'the vikarie of a row of the second publication stays');
    });

    await check('(dg) A is deleted after the cut: nothing is refused, B has no band, and the publication goes through', async () => {
      const s = await givenSchool(owner, 'g');
      await drafted(s);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      assert.equal((await lessonRow(b)).splitOfId, s.lesson);
      await svc.masters.remove(s.lesson, s.admin);
      assert.equal((await lessonRow(b)).splitOfId, null, 'the band is cleared with the lesson it named');
      const outcome = await publishDraft(s);
      assert.ok(outcome.draft, 'published');
      assert.ok((await rowsOf(s)).every((row) => row.master === b), 'the rows of what is left are laid out again by B');
    });

    for (const [what, edit] of [
      ['subject', (s: School, half: string) => owner.masterLesson.update({ where: { id: half }, data: { subjectId: s.otherSubjectId } })],
      ['class', async (s: School, half: string) => {
        const other = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-h 7B`, kind: 'CLASS', gradeLevel: 7 } });
        await owner.masterLesson.update({ where: { id: half }, data: { studentGroupId: other.id } });
      }],
    ] as const) {
      await check(`(dh) a half of another ${what} is a new lesson: the band is not used, the rows are taken and the vikarie is said to be lost`, async () => {
        const s = await givenSchool(owner, `h${what[0]}`);
        await drafted(s);
        await substitute(s, wednesday(12));
        const before = await rowsOf(s);
        const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
        // Another subject or class is no change a hand edit can make to a half (PATCH has neither): it is what a regeneration or a file leaves.
        await edit(s, b);
        const outcome = await publishDraft(s);
        assert.equal(lostByPublish(outcome), 1, 'the vikarie of the row that is taken');
        const ofB = await owner.calendarLesson.findMany({ where: { masterLessonId: b }, select: { id: true } });
        assert.ok(ofB.length > 0, 'B has rows laid for it');
        assert.equal(ofB.filter((row) => before.some((was) => was.id === row.id)).length, 0, 'none of them is a row A had');
        assert.equal((await rowsOf(s)).filter((row) => row.master === s.lesson && row.date >= MONDAYS[10]!).length, 0, 'and A has none from the Monday');
      });
    }

    await check('(di) two published halves are put together again in Utkast: the rows go to the one that stays, with their ids and their vikarie', async () => {
      const s = await givenSchool(owner, 'i');
      await drafted(s);
      await marked(s);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await publishDraft(s);
      const before = await rowsOf(s);
      await svc.splits.merge({ firstId: s.lesson, secondId: b }, s.admin);
      assert.equal(await owner.masterLesson.count({ where: { id: b } }), 0, 'the half that went is gone');
      asked.length = 0;
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0, 'nothing is lost');
      // The lesson that took the half back has its weeks grown and is as it was: no row of it is written or counted as moved, and nobody is told of a change that was none (g634 F9).
      assert.equal(outcome.draft!.moved, 0, 'no row moved');
      assert.deepEqual(asked, [], 'and nobody is told');
      assertHandedOver(before, await rowsOf(s), () => s.lesson, 'a merge');
    });

    await check('(dj) a discarded draft: a half nothing published is gone, and a published half that was deleted is back, with its band', async () => {
      const s = await givenSchool(owner, 'j');
      await drafted(s);
      const cut = await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin);
      await svc.drafts.discard(s.yearId, s.admin);
      assert.equal(await owner.masterLesson.count({ where: { id: cut.middle.id } }), 0, 'the unpublished half is gone');
      assert.equal((await lessonRow(s.lesson)).endDate, null, 'A is whole');
      // A published half, deleted in the draft, comes back as published, with the lesson it was cut from.
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await publishDraft(s);
      await svc.masters.remove(b, s.admin);
      await svc.drafts.discard(s.yearId, s.admin);
      assert.equal((await lessonRow(b)).splitOfId, s.lesson, 'back with its band');
      const rows = await rowsOf(s);
      assert.ok(rows.filter((row) => row.date >= MONDAYS[10]!).every((row) => row.master === b), 'with its rows');
    });

    await check('(dk) the table: a band to another school\'s lesson, or to the lesson itself, is refused by the database, and a lesson that is deleted lets its halves go', async () => {
      const s = await givenSchool(owner, 'k');
      const t = await givenSchool(owner, 'k2');
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await assert.rejects(owner.masterLesson.update({ where: { id: b }, data: { splitOfId: t.lesson } }), /splitOfId|foreign key|Foreign key/i, 'another school\'s lesson');
      await assert.rejects(owner.masterLesson.update({ where: { id: b }, data: { splitOfId: b } }), /splitOfId|check|constraint/i, 'itself');
      await owner.masterLesson.delete({ where: { id: s.lesson } });
      assert.equal((await lessonRow(b)).splitOfId, null);
    });

    await check('(dm) a publication of many cuts sends no more statements for each: a lesson whose only change is its weeks, with no row outside them, is not written', async () => {
      const sent: number[] = [];
      for (const classes of [4, 16]) {
        const s = await givenSchool(owner, `m${classes}`);
        for (let index = 1; index < classes; index += 1) {
          const group = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-m${classes} K${index}`, kind: 'CLASS', gradeLevel: 7 } });
          const teacher = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: `L${index}`, lastName: 'Utkast', email: `l${index}-${MARKER}-m${classes}@probe.example.com` } });
          await owner.masterLesson.create({
            data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: group.id, teacherId: teacher.id, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00') },
          });
        }
        await drafted(s);
        const lessons = await owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, select: { id: true } });
        assert.equal(lessons.length, classes);
        for (const lesson of lessons) await svc.splits.split(lesson.id, { from: MONDAYS[10]! }, s.admin);
        const before = await owner.calendarLesson.count({ where: { schoolId: s.schoolId } });
        const { result: outcome, sent: statements } = await statementsDuring(() => publishDraft(s));
        assert.equal(lostByPublish(outcome), 0);
        assert.equal(outcome.draft!.removed, 0);
        assert.equal(outcome.draft!.moved, 0, 'nothing moved');
        assert.equal(await owner.calendarLesson.count({ where: { schoolId: s.schoolId } }), before, 'no row taken or laid');
        // Every row from the Monday hangs on a half, whatever the class.
        const halves = await owner.masterLesson.findMany({ where: { schoolId: s.schoolId, splitOfId: { not: null } }, select: { id: true } });
        assert.equal(halves.length, classes);
        assert.equal(await owner.calendarLesson.count({ where: { schoolId: s.schoolId, masterLessonId: { in: halves.map((half) => half.id) } } }), classes * (MONDAYS.length - 10));
        sent.push(statements);
        await owner.school.deleteMany({ where: { id: s.schoolId } });
      }
      console.log(`     ${sent[0]} statements for 4 cut lessons, ${sent[1]} for 16`);
      assert.ok(sent[1]! - sent[0]! <= 12, `${sent[1]! - sent[0]!} statements more for 12 lessons more: the cut lessons are written one by one`);
    });

    await check('(dn) a row outside the weeks of every half is taken as ever, and said, while the rows inside them are handed over with their ids', async () => {
      const s = await givenSchool(owner, 'n');
      await owner.masterLesson.update({ where: { id: s.lesson }, data: { endDate: day(plusDays(MONDAYS[30]!, 6)) } });
      await drafted(s);
      // A row from a window the lesson once had: it is on a date after the lesson's last week, and has a vikarie.
      const old = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, date: day(wednesday(12)) } });
      const stale = await owner.calendarLesson.create({
        data: { schoolId: s.schoolId, masterLessonId: s.lesson, subjectId: s.subjectId, studentGroupId: s.groupId, date: day(wednesday(35)), startsAt: new Date(old.startsAt.getTime() + 23 * 7 * 86_400_000), endsAt: new Date(old.endsAt.getTime() + 23 * 7 * 86_400_000) },
      });
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: stale.id, teacherId: s.secondTeacherId, role: 'SUBSTITUTE' } });
      const before = (await rowsOf(s)).filter((row) => row.id !== stale.id);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      const outcome = await publishDraft(s);
      assert.equal(outcome.draft!.removed, 1, 'the row nobody\'s weeks reach is taken');
      assert.equal(lostByPublish(outcome), 1, 'with its vikarie said to be lost');
      assert.equal(await owner.calendarLesson.count({ where: { id: stale.id } }), 0);
      assertHandedOver(before, await rowsOf(s), (date) => (date >= MONDAYS[10]! ? b : s.lesson), 'a cut of a lesson that has an end');
    });

    await check('(do) a restore in Utkast of a version from before the cut, when the halves differ: the band joins them and no row is touched; the publication then leaves every row under its id, on the lesson, with the version\'s teacher', async () => {
      const s = await givenSchool(owner, 'o');
      await drafted(s);
      await marked(s);
      const before = await rowsOf(s);
      const version = await svc.versions.create(s.yearId, 'före delningen', s.admin);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await svc.masters.update(b, { teacherId: s.thirdTeacherId }, s.admin);
      await publishDraft(s);
      assert.ok((await rowsOf(s)).some((row) => row.teachers.includes('LEAD:T3')), 'the later half has its teacher on its rows');
      await svc.versions.restore(version.id, s.admin);
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 1, 'one lesson remains');
      const lesson = await lessonRow(s.lesson);
      assert.deepEqual([lesson.startDate, lesson.endDate, lesson.teacherId], [null, null, s.teacherId], 'with the window and the teacher the version has');
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0, 'nothing is lost');
      const after = await rowsOf(s);
      assert.deepEqual(after.map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'the same rows');
      for (const row of after) {
        assert.equal(row.master, s.lesson, `the row of ${row.date} hangs on the lesson`);
        if (!row.teachers.includes('SUBSTITUTE') && row.status === 'SCHEDULED') assert.ok(row.teachers.includes('LEAD:T1'), `the row of ${row.date}: ${row.teachers}`);
        else assert.equal(dayOf(row), dayOf(byId(before).get(row.id)!), `the row of ${row.date} is as it was`);
      }
    });

    await check('(ds) a version from after the cut and the lesson whole again: a restore cuts it in the version\'s halves with the band, touches no row, and the publication leaves every row under its id on the half that has its date, with its vikarie, note, cancellation and register', async () => {
      const s = await givenSchool(owner, 's');
      await drafted(s);
      await marked(s);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await publishDraft(s);
      const version = await svc.versions.create(s.yearId, 'efter delningen', s.admin);
      await svc.splits.merge({ firstId: s.lesson, secondId: b }, s.admin);
      await publishDraft(s);
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 1, 'the lesson is whole again and published whole');
      // More hand work on rows from the cut, laid after the merge was published.
      await substitute(s, wednesday(25), s.thirdTeacherId);
      await noteOn(s, wednesday(35), 'Prov på onsdag');
      const before = await rowsOf(s);
      await svc.versions.restore(version.id, s.admin);
      assert.deepEqual(await rowsOf(s), before, 'the restore touches no row in Utkast');
      asked.length = 0;
      const lessons = await owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, orderBy: { startDate: { sort: 'asc', nulls: 'first' } } });
      assert.equal(lessons.length, 2, 'the two halves the version holds');
      assert.equal(lessons[0]!.id, s.lesson, 'the first half is the lesson, with its id');
      assert.deepEqual([iso(lessons[0]!.endDate!), iso(lessons[1]!.startDate!), lessons[1]!.endDate, lessons[1]!.splitOfId], [plusDays(MONDAYS[10]!, -1), MONDAYS[10]!, null, s.lesson], 'the weeks, and the band to the first');
      const later = lessons[1]!.id;
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0, 'no vikarie, note, cancellation or register is lost');
      assert.equal(outcome.draft!.removed, 0, 'no row is taken');
      assert.equal(outcome.draft!.moved, 0, 'and none is moved: a cut changes no row');
      assert.deepEqual(asked, [], 'nobody is told of it');
      assertHandedOver(before, await rowsOf(s), (date) => (date >= MONDAYS[10]! ? later : s.lesson), 'a restore into halves');
      const snapshot = await latestSnapshot(s);
      assert.deepEqual([...snapshot.keys()].sort(), [s.lesson, later].sort(), 'the snapshot has both halves');
      assert.equal(snapshot.get(later)!.splitOfId, s.lesson, 'and the band');
    });

    await check('(dt) halves that differ (another teacher from the cut), the lesson whole again: the later half\'s rows get the version\'s teacher from the publication, a vikarie stays, and nothing is lost', async () => {
      const s = await givenSchool(owner, 't');
      await drafted(s);
      await marked(s);
      const whole = await svc.versions.create(s.yearId, 'före delningen', s.admin);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await svc.masters.update(b, { teacherId: s.thirdTeacherId }, s.admin);
      await publishDraft(s);
      const version = await svc.versions.create(s.yearId, 'efter delningen', s.admin);
      await svc.versions.restore(whole.id, s.admin);
      await publishDraft(s);
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 1, 'the lesson is whole again');
      const before = await rowsOf(s);
      await svc.versions.restore(version.id, s.admin);
      const lessons = await owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, orderBy: { startDate: { sort: 'asc', nulls: 'first' } } });
      assert.deepEqual(lessons.map((lesson) => [lesson.teacherId, lesson.splitOfId]), [[s.teacherId, null], [s.thirdTeacherId, s.lesson]], 'each half has its teacher, the later half the band');
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0, 'nothing is lost');
      const after = await rowsOf(s);
      assert.deepEqual(after.map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'the same rows');
      for (const row of after) {
        assert.equal(row.master, row.date >= MONDAYS[10]! ? lessons[1]!.id : s.lesson, `the row of ${row.date} hangs on the half that has its date`);
        if (!row.teachers.includes('SUBSTITUTE') && row.status === 'SCHEDULED') assert.ok(row.teachers.includes(row.date >= MONDAYS[10]! ? 'LEAD:T3' : 'LEAD:T1'), `the row of ${row.date}: ${row.teachers}`);
        else assert.equal(dayOf(row), dayOf(byId(before).get(row.id)!), `the row of ${row.date} is as it was`);
      }
    });

    await check('(du) a version of three halves (cut twice), the lesson whole again: three lessons come back with the band in a chain, and the publication hands each row to the half that has its date', async () => {
      const s = await givenSchool(owner, 'u');
      await drafted(s);
      await marked(s);
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      const c = (await svc.splits.split(b, { from: MONDAYS[25]! }, s.admin)).middle.id;
      await publishDraft(s);
      const version = await svc.versions.create(s.yearId, 'efter delningarna', s.admin);
      await svc.splits.merge({ firstId: s.lesson, secondId: b }, s.admin);
      await svc.splits.merge({ firstId: s.lesson, secondId: c }, s.admin);
      await publishDraft(s);
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 1, 'the lesson is whole again');
      const before = await rowsOf(s);
      await svc.versions.restore(version.id, s.admin);
      const lessons = await owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, orderBy: { startDate: { sort: 'asc', nulls: 'first' } } });
      assert.equal(lessons.length, 3, 'the three halves');
      assert.deepEqual([lessons[0]!.id, lessons[0]!.splitOfId, lessons[1]!.splitOfId, lessons[2]!.splitOfId], [s.lesson, null, s.lesson, lessons[1]!.id], 'the band is a chain: the third half is cut from the second');
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0, 'nothing is lost');
      const halfOf = (date: string) => (date >= MONDAYS[25]! ? lessons[2]!.id : date >= MONDAYS[10]! ? lessons[1]!.id : s.lesson);
      assertHandedOver(before, await rowsOf(s), halfOf, 'a restore into three halves');
    });

    await check('(dv) the year is cut at another date than the version (g642 F2, the omsnitt): the restore puts the halves together and cuts them in the version\'s, writes no row, and the publication hands every row, those between the cuts too, to the half that has its date with its vikarie, note, cancellation and register', async () => {
      const s = await givenSchool(owner, 'v');
      await drafted(s);
      await marked(s);
      // The version holds the lesson cut in week 10, the year has it cut in week 25: the rows of weeks 10 to 24 (the hand work of weeks 12, 15 and 20) hang on the first half in the year and are the second's in the version.
      const b = (await svc.splits.split(s.lesson, { from: MONDAYS[10]! }, s.admin)).middle.id;
      await publishDraft(s);
      const version = await svc.versions.create(s.yearId, 'delad i vecka 10', s.admin);
      await svc.splits.merge({ firstId: s.lesson, secondId: b }, s.admin);
      const c = (await svc.splits.split(s.lesson, { from: MONDAYS[25]! }, s.admin)).middle.id;
      await publishDraft(s);
      const before = await rowsOf(s);
      await svc.versions.restore(version.id, s.admin);
      // No row is written: the rows of the half that goes (the year's second half) are let go of by the database (SET NULL, recorded for the publication that carries the draft), and that is all.
      const afterRestore = await rowsOf(s);
      assert.deepEqual(afterRestore.map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'the same rows');
      for (const row of afterRestore) {
        const was = byId(before).get(row.id)!;
        assert.deepEqual({ ...row, master: null }, { ...was, master: null }, `the row of ${row.date} is as it was`);
        assert.ok(row.master === was.master || (was.master === c && row.master === null), `the row of ${row.date} is let go of only if it hung on the half that goes`);
      }
      asked.length = 0;
      const lessons = await owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, orderBy: { startDate: { sort: 'asc', nulls: 'first' } } });
      assert.equal(lessons.length, 2, 'the two halves the version holds');
      assert.equal(lessons[0]!.id, s.lesson, 'the first half is the lesson, with its id');
      assert.deepEqual([iso(lessons[0]!.endDate!), iso(lessons[1]!.startDate!), lessons[1]!.endDate, lessons[1]!.splitOfId], [plusDays(MONDAYS[10]!, -1), MONDAYS[10]!, null, s.lesson], 'the weeks, and the band to the first');
      const later = lessons[1]!.id;
      assert.notEqual(later, c, 'the half of the year\'s cut is gone, and the later half is made for the version\'s');
      const outcome = await publishDraft(s);
      assert.equal(lostByPublish(outcome), 0, 'no vikarie, note, cancellation or register is lost');
      assert.equal(outcome.draft!.removed, 0, 'no row is taken');
      assert.deepEqual(asked, [], `nobody is told of it: ${JSON.stringify(outcome.draft)}`);
      assertHandedOver(before, await rowsOf(s), (date) => (date >= MONDAYS[10]! ? later : s.lesson), 'a restore with another cut');
    });

    await check('(dp) a lesson made again with another teacher and another room: the rows it adopts follow it, except a room changed for a day, a vikarie and a row with attendance', async () => {
      const s = await givenSchool(owner, 'p');
      const [r1, r2, r3] = await Promise.all([1, 2, 3].map((n) => owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-p sal ${n}`, capacity: 30 } })));
      await owner.masterLesson.update({ where: { id: s.lesson }, data: { roomId: r1!.id } });
      await drafted(s);
      const rowOn = (date: string) => owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, date: day(date) }, include: { teachers: true } });
      await owner.calendarLesson.update({ where: { id: (await rowOn(wednesday(12))).id }, data: { roomId: r3!.id } });
      await substitute(s, wednesday(15));
      await attend(s, wednesday(20));
      const old = await owner.masterLesson.findUniqueOrThrow({ where: { id: s.lesson } });
      // A regeneration lays the lesson again in one transaction, the new row first and the old one taken after: the class stands in two lessons only in the middle of it, and the rule of D1
      // (20270331090000, judged when the transaction is confirmed) sees one.
      const again = await owner.$transaction(async (tx) => {
        const made = await tx.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: old.subjectId, studentGroupId: old.studentGroupId, teacherId: s.thirdTeacherId, roomId: r2!.id, dayOfWeek: old.dayOfWeek, startTime: old.startTime, endTime: old.endTime },
        });
        await tx.masterLesson.delete({ where: { id: s.lesson } });
        return made;
      });
      const outcome = await publishDraft(s);
      assert.equal(outcome.draft!.adopted, 43, 'every row is adopted');
      const rows = await owner.calendarLesson.findMany({ where: { schoolId: s.schoolId }, include: { teachers: true }, orderBy: { date: 'asc' } });
      for (const row of rows) {
        const date = iso(row.date);
        assert.equal(row.masterLessonId, again.id);
        if (date === wednesday(12)) assert.equal(row.roomId, r3!.id, 'a room changed for a day stays');
        else if (date === wednesday(20)) assert.equal(row.roomId, r1!.id, 'a row with attendance says where it was held');
        else assert.equal(row.roomId, r2!.id, `the room of ${date}`);
        const lead = row.teachers.find((teacher) => teacher.role === 'LEAD');
        if (date === wednesday(15)) assert.ok(row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE') && !lead, 'a vikarie holds the lesson');
        else if (date === wednesday(20)) assert.equal(lead?.teacherId, s.teacherId, 'a row with attendance says who taught it');
        else assert.equal(lead?.teacherId, s.thirdTeacherId, `the teacher of ${date}`);
      }
      assert.equal(r1!.id === r2!.id, false);
    });

    /**
     * The same world, drawn once, in a läsår in Direkt and in one in Utkast: day operations on the rows, then cuts, then changes of a half, and, with `restore`, a version saved before the
     * cuts that is restored at the end. The calendars must be the same, row for row, and the rows the ones there were before.
     */
    const compareWorlds = async (restore: boolean) => {
      // mulberry32: the low bits of a linear congruential generator repeat with a period of 2 or 4, and every draw of a yes or a no came out the same for every half.
      let state = (Number(process.env['SEED'] ?? 20_260_606) + (restore ? 7 : 0)) >>> 0;
      const next = (limit: number) => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) % limit;
      };
      const worlds = Number(process.env['WORLDS'] ?? 12);
      let cutWorlds = 0;
      for (let world = 0; world < worlds; world += 1) {
        const operations: Array<{ week: number; what: 'substitute' | 'note' | 'cancel' }> = [];
        for (let week = 0; week < MONDAYS.length; week += 1) if (next(9) === 0) operations.push({ week, what: (['substitute', 'note', 'cancel'] as const)[next(3)]! });
        const cuts = Array.from({ length: 1 + next(3) }, () => {
          const from = 1 + next(40);
          return { target: next(4), from, to: next(3) === 0 ? { week: Math.min(from + next(8), MONDAYS.length - 1), extra: next(5) } : null };
        });
        const edits = Array.from({ length: 4 }, () => ({ teacher: next(2) === 0, later: next(4) === 0 }));

        const run = async (mode: 'DIRECT' | 'DRAFT') => {
          const s = await givenSchool(owner, `${restore ? 'r' : 'w'}${world}${mode === 'DIRECT' ? 'x' : 'y'}`);
          await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
          await svc.reach.acknowledge(s.admin);
          if (mode === 'DRAFT') await svc.drafts.switchMode('DRAFT', s.admin);
          for (const operation of operations) {
            if (operation.what === 'substitute') await substitute(s, wednesday(operation.week));
            else if (operation.what === 'note') await noteOn(s, wednesday(operation.week), `anteckning ${operation.week}`);
            else await cancel(s, wednesday(operation.week));
          }
          const before = await rowsOf(s);
          const version = restore ? await svc.versions.create(s.yearId, 'före delningarna', s.admin) : null;
          const halves = [s.lesson];
          const refusals: string[] = [];
          for (const cut of cuts) {
            const target = halves[cut.target % halves.length]!;
            try {
              const result = await svc.splits.split(target, { from: MONDAYS[cut.from]!, to: cut.to ? plusDays(MONDAYS[cut.to.week]!, cut.to.extra) : null }, s.admin);
              for (const half of [result.middle, result.after]) if (half && !halves.includes(half.id)) halves.push(half.id);
            } catch (error) {
              refusals.push((error as { getResponse?: () => { code?: string } }).getResponse?.().code ?? String(error));
            }
          }
          for (const [index, id] of halves.entries()) {
            const edit = edits[index % edits.length]!;
            const data: { teacherId?: string; startTime?: string; endTime?: string } = {};
            if (edit.teacher) data.teacherId = s.thirdTeacherId;
            if (edit.later) Object.assign(data, { startTime: '11:00', endTime: '12:00' });
            if (Object.keys(data).length > 0) await svc.masters.update(id, data, s.admin);
          }
          if (mode === 'DRAFT') await publishDraft(s);
          if (version) {
            await svc.versions.restore(version.id, s.admin, { confirmHandChanged: 1_000_000 });
            if (mode === 'DRAFT') await publishDraft(s);
          }
          const after = await rowsOf(s);
          // Which half owns each row, by the order the halves were made in, so that two schools can be compared (after a restore: the lessons the year has left, by their first day).
          const lessons = restore ? (await owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, select: { id: true, startDate: true }, orderBy: [{ startDate: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }] })).map((lesson) => lesson.id) : halves;
          const rows = after.map((row) => `${row.date}|${row.starts}|${row.status}|${row.note ?? ''}|${row.teachers}|${row.attendance}|half ${lessons.indexOf(row.master!)}`);
          const same = JSON.stringify(after.map((row) => row.id).sort()) === JSON.stringify(before.map((row) => row.id).sort());
          // A restore of the version from before the cuts gives every row back what it said before them: the hour, the teacher, the vikarie, the note, the register.
          const was = new Map(before.map((row) => [row.id, `${row.date}|${row.starts}|${row.status}|${row.note ?? ''}|${row.teachers}|${row.attendance}`]));
          const unlike = restore ? after.filter((row) => was.get(row.id) !== `${row.date}|${row.starts}|${row.status}|${row.note ?? ''}|${row.teachers}|${row.attendance}`).map((row) => `${row.date}: ${was.get(row.id)} -> ${row.starts}|${row.teachers}`) : [];
          const left = await owner.masterLesson.count({ where: { schoolId: s.schoolId } });
          await owner.school.deleteMany({ where: { id: s.schoolId } });
          return { rows, refusals, same, halves: halves.length, left, unlike };
        };
        const direct = await run('DIRECT');
        const draft = await run('DRAFT');
        assert.deepEqual(draft.refusals, direct.refusals, `world ${world}: the cuts are refused alike`);
        assert.equal(direct.same, true, `world ${world}: Direkt took or laid a row`);
        assert.equal(draft.same, true, `world ${world}: Utkast took or laid a row`);
        if (restore) assert.deepEqual([direct.unlike, draft.unlike], [[], []], `world ${world}: a row is not what it was before the cuts`);
        if (restore) assert.deepEqual([direct.left, draft.left], [1, 1], `world ${world}: the version holds one lesson, and the year has one after it (${cuts.length} cuts)`);
        assert.deepEqual(draft.rows, direct.rows, `world ${world}: the calendar of Utkast is the calendar of Direkt (${cuts.length} cuts, ${draft.halves} halves${restore ? ', restored' : ''})`);
        if (draft.halves > 1) cutWorlds += 1;
      }
      assert.ok(cutWorlds >= Math.ceil(worlds / 2), `only ${cutWorlds} of ${worlds} worlds were cut`);
      console.log(`     ${cutWorlds} of ${worlds} worlds cut${restore ? ' and restored' : ''}`);
    };

    await check('(dl) over random worlds: the same cuts and changes in a läsår in Direkt and one in Utkast leave the same calendar, row for row, and the same rows as before', () => compareWorlds(false));

    await check('(dq) over random worlds, and a version from before the cuts restored at the end: the same, row for row, and one lesson left', () => compareWorlds(true));
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\ndela-lektion-utkast probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
