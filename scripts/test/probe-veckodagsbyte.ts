/**
 * En lektion som byter veckodag (E9, g633): vad som händer med raderna, i Direkt och i en publicering i Utkast, mot en riktig databas, som API-rollen under RLS, genom de riktiga
 * tjänsterna och en riktig publicering.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-veckodagsbyte.ts
 *
 * Det som har hänt står kvar på dagen det hände (`reconcilableLessons`: en rad som är inställd, har närvaro eller har börjat är inte en rad en malländring når), i Direkt och i Utkast
 * lika. Resten av lektionens framtida rader flyttar med den, med sina id:n, sin vikarie och sin anteckning. Det som skiljer är bara när dagens nya rad läggs: i Utkast av publiceringen,
 * som lägger ut det som saknas, i Direkt av nästa utläggning av kalendern (`legacyPublish`); när Direkt har lagt ut igen är de två kalendrarna lika, rad för rad. g633 såg en
 * skillnad mellan lägena och trodde att Direkt flyttade en inställd rad: det gör det inte. En inställning som görs efter ändringen går mot raden på den dag lektionen står på i
 * läget (Direkt: den nya dagen, Utkast: den publicerade, tills publiceringen).
 *
 *   (wa) Direkt: raderna som kan flyttas gör det, med sina id:n, vikarie och anteckning; raden med närvaro och den inställda står kvar på onsdagen, och torsdagarna de veckorna saknas;
 *   (wb) Utkast: samma rader flyttar och samma står kvar, och publiceringen lägger en ny torsdagsrad de två veckorna (45 rader), som inte är inställd och inte har närvaro;
 *   (wc) när Direkt lägger ut kalendern igen är den kalender Utkast fick, rad för rad, och en andra publicering i Utkast lägger inget mer;
 *   (wd) en inställning efter ändringen: i Direkt hamnar den på torsdagen, i Utkast på onsdagen (den publicerade dagen), och den står kvar där när publiceringen kommer;
 *   (we) tillbaka till onsdagen efter att torsdagarna lagts: raderna som stannade är veckans lektion under sina id:n, torsdagen de veckorna tas (Direkt räknar två, Utkasts
 *        publicering nämner vikarien den ena bar), och ingen rad av lektionen står två gånger på en dag.
 *   (wf) en rad som lämnar sin dag är ingen rad som stannar: en återinställd onsdag och en utlagd torsdag i samma vecka flyttar båda en dag när lektionen går torsdag → fredag, och ingen tas;
 *   (wg) en annan lektion av klassen, med rader på dagarna den första landar på, är ingen tvilling: ingen rad av den första tas för den;
 *   (wh) två rader av lektionen samma dag (vad koden före ändringen gjorde): när lektionen byter dag tas den ena, och det står en rad kvar den dagen;
 *   (wj) Direkt: av två rader samma dag behåller den med vikarie och anteckning dagen när lektionen byter veckodag, vilket id den än har (g641 L-6);
 *   (wk) Utkast: detsamma, och publiceringen säger inte att en vikarie gått förlorad;
 *   (wi) Utkast: en återinställd onsdag står redan på lektionens dag och är dagens rad: veckans torsdag tas i stället för att bäras bredvid den.
 *   (wl) Direkt och Utkast: av två rader samma dag behåller den som bär ett slag av dagsarbete och inget annat dagen, vart och ett av de åtta slagen för sig, fast den har högre id (g645);
 *   (wm) Direkt och Utkast: av en rad med bara en vikarie och en rad med bara en anteckning behåller den med vikarien dagen, vilket id den än har;
 *   (wv) Direkt: ordningen mellan slagen: av två rader samma dag behåller den som bär det tyngre av två grannslag ensamt dagen mot den som bär det lättare, fast den har högre id (vikarie, frånvarobeslut, vikariefråga, elevflytt, flyttad lektion, logg, sal, anteckning);
 *   (wn) Direkt: en avkortning av veckorna tar raderna efter nya slutet och svaret säger hur många av dem som bar en vikarie eller en anteckning (removedWithDayWork);
 *   (wo)-(wu) Direkt säger vad de tagna raderna bar, mot riktig databas (g641 L-6, g646): varje slag på en rad för sig (vikarie, sal för dagen, anteckning, lektionslogg, anteckning till vikarien,
 *        elevflytt, beslut om frånvaro, öppen vikariefråga, flyttad lektion) och en rad med flera räknas en gång; en rad som stannar, har register eller en stängd fråga räknas inte; en lektion
 *        utan sal och en med; en redigering som byter sal och tar rader; tvillingen som tas; blockkortet summerar över medlemmarna.
 *
 * Varje i en skola för sig (slug <marker>-<n>), sopad före och efter. Läsåret ligger i 2096, så varje dag i det ligger framför.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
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

const MARKER = 'probe-veckodagsbyte';
const YEAR_START = '2096-08-13'; // a Monday
const YEAR_END = '2097-06-11';
/** A Wednesday that has been: the row of it has begun (reconcilableLessons asks `startsAt > now`), and every other row of the year lies ahead. */
const BEGUN = '2020-09-02';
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

/** The row as one moved an hour later within its day stands (moved-from.ts): the columns are what the readers of a moved lesson ask. */
async function movedHere(owner: Owner, id: string): Promise<void> {
  const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id }, select: { date: true, startsAt: true, endsAt: true } });
  const earlier = (at: Date) => new Date(at.getTime() - 3_600_000);
  await owner.calendarLesson.update({ where: { id }, data: { movedFromDate: row.date, movedFromStartsAt: earlier(row.startsAt), movedFromEndsAt: earlier(row.endsAt) } });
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

  const publishDraft = (s: School, range: { validFrom?: string; validTo?: string } = {}) =>
    svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, ...range }, s.admin);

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
  /** A lesson log (topic and homework) on the row of a date: it hangs on the row's id. */
  const logOn = async (s: School, date: string) => {
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(date) } });
    await owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, topic: 'Bråk', homework: 'Sidan 12' } });
  };
  /** A row that has begun: still SCHEDULED and with no register, but its hour is behind the clock (a Wednesday of 2020), the way a lesson held this morning is. */
  const begun = async (s: School) => {
    const donor = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(wednesday(5)) } });
    await owner.calendarLesson.create({
      data: {
        schoolId: s.schoolId,
        masterLessonId: donor.masterLessonId,
        subjectId: donor.subjectId,
        studentGroupId: donor.studentGroupId,
        date: day(BEGUN),
        startsAt: new Date(`${BEGUN}T08:00:00.000Z`),
        endsAt: new Date(`${BEGUN}T09:00:00.000Z`),
        status: 'SCHEDULED',
      },
    });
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
    await logOn(s, wednesday(15));
    await begun(s);
    await cancel(s, wednesday(20));
    await substitute(s, wednesday(30));
  };
  const thursday = (week: number) => plusDays(wednesday(week), 1);
  /** A school with the grundschema published once, as Direkt or as Utkast, and the day's operations on it (a vikarie and a register on one row, a note, a cancellation, a vikarie). */
  const given = async (suffix: string, mode: 'DIRECT' | 'DRAFT'): Promise<School> => {
    const s = await givenSchool(owner, suffix);
    await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
    await svc.reach.acknowledge(s.admin);
    if (mode === 'DRAFT') await svc.drafts.switchMode('DRAFT', s.admin);
    return s;
  };
  /** The weekday change: Wednesday to Thursday, as an edit of the lesson; in Utkast the publication carries it. */
  const changeDay = async (s: School, mode: 'DIRECT' | 'DRAFT') => {
    await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
    if (mode === 'DRAFT') await publishDraft(s);
  };
  /** What a row says of its day, whichever date it is on. */
  const said = (row: Row) => `${row.status}|${row.note ?? ''}|${row.teachers}|${row.attendance}`;
  /** The calendar as a set of lines, ids left out. */
  const calendarOf = (rows: readonly Row[]) => rows.map((row) => `${row.date}|${said(row)}`).sort();
  /** What the checks below say of the school after the change: the rows that could move did, under their ids and their lesson, with what hung on them; the two that happened stayed. */
  const assertCarried = (before: readonly Row[], after: readonly Row[], what: string) => {
    const now = byId(after);
    for (const row of before) {
      const later = now.get(row.id);
      assert.ok(later, `${what}: the row of ${row.date} was taken`);
      const stays = row.date === wednesday(12) || row.date === wednesday(20) || row.date === BEGUN;
      assert.equal(later.date, stays ? row.date : plusDays(row.date, 1), `${what}: the row of ${row.date} ${stays ? 'moved, and it had happened' : 'did not move with its lesson'}`);
      assert.equal(said(later), said(row), `${what}: the row of ${row.date} changed what it said`);
      assert.equal(Date.parse(later.starts) - Date.parse(row.starts), stays ? 0 : 86_400_000, `${what}: the row of ${row.date} ${stays ? 'moved its hour' : 'did not move its hour with its date'}`);
      assert.equal(later.master, row.master, `${what}: the row of ${row.date} left its lesson`);
    }
  };

  await sweep();
  try {
    await check('(wa) Direkt: the rows that can move do, under their ids with their vikarie and note; the row with a register and the cancelled one stay on their Wednesday, and those weeks have no Thursday yet', async () => {
      const s = await given('a', 'DIRECT');
      await marked(s);
      const before = await rowsOf(s);
      assert.equal(before.length, 44);
      await changeDay(s, 'DIRECT');
      const after = await rowsOf(s);
      assertCarried(before, after, 'Direkt');
      assert.equal(after.length, 44, 'Direkt lays nothing out by an edit');
      const row = (date: string) => after.find((entry) => entry.date === date);
      assert.equal(row(wednesday(12))?.attendance, 1, 'the register stays where it was taken');
      assert.equal(row(wednesday(20))?.status, 'CANCELLED', 'the cancellation stays on the day it was made');
      assert.equal(row(thursday(15))?.note, 'Ta med miniräknare', 'a note follows its row');
      assert.ok(await owner.lessonLog.findFirst({ where: { calendarLessonId: row(thursday(15))!.id } }), 'a lesson log follows its row');
      assert.equal(row(BEGUN)?.status, 'SCHEDULED', 'the row that has begun stays on its Wednesday');
      assert.ok(row(thursday(30))?.teachers.includes('SUBSTITUTE:T2'), 'a vikarie follows her row');
      assert.equal(row(thursday(12)), undefined, 'no Thursday for the week of the register');
      assert.equal(row(thursday(20)), undefined, 'no Thursday for the week of the cancellation');
    });

    await check('(wb) Utkast: the same rows move and the same two stay, and the publication lays a Thursday for the two weeks, which is neither cancelled nor held', async () => {
      const s = await given('b', 'DRAFT');
      await marked(s);
      const before = await rowsOf(s);
      await changeDay(s, 'DRAFT');
      const after = await rowsOf(s);
      assertCarried(before, after, 'Utkast');
      assert.equal(after.length, 46, 'the publication lays out the two Thursdays that were missing');
      const ids = new Set(before.map((row) => row.id));
      const laid = after.filter((row) => !ids.has(row.id));
      assert.deepEqual(laid.map((row) => row.date).sort(), [thursday(12), thursday(20)], 'the new rows are the two Thursdays');
      for (const row of laid) assert.equal(said(row), 'SCHEDULED||LEAD:T1|0', `the Thursday of ${row.date} is a plain lesson of the lesson`);
    });

    await check('(wc) when Direkt lays the calendar out again it is the calendar Utkast got, row for row, and a second publication in Utkast lays nothing more', async () => {
      const direct = await given('c', 'DIRECT');
      const draft = await given('d', 'DRAFT');
      for (const s of [direct, draft]) await marked(s);
      await changeDay(direct, 'DIRECT');
      await changeDay(draft, 'DRAFT');
      assert.equal((await rowsOf(direct)).length, 44);
      await svc.publications.legacyPublish({ academicYearId: direct.yearId, fromDate: YEAR_START }, direct.admin);
      const laidAgain = await rowsOf(direct);
      assert.equal(laidAgain.length, 46, 'Direkt lays the two Thursdays out when the calendar is laid out');
      assert.deepEqual(calendarOf(laidAgain), calendarOf(await rowsOf(draft)), 'the two calendars are one');
      const first = await rowsOf(draft);
      const again = await publishDraft(draft);
      assert.equal(again.draft!.removed, 0);
      assert.deepEqual((await rowsOf(draft)).map((row) => row.id).sort(), first.map((row) => row.id).sort(), 'a second publication lays nothing and takes nothing');
    });

    await check('(wd) a cancellation after the change meets the lesson where the mode has it: the Thursday in Direkt, the published Wednesday in Utkast, which stays there when the publication comes', async () => {
      const direct = await given('e', 'DIRECT');
      const draft = await given('f', 'DRAFT');
      await svc.masters.update(direct.lesson, { dayOfWeek: 4 }, direct.admin);
      await svc.masters.update(draft.lesson, { dayOfWeek: 4 }, draft.admin);
      await cancel(direct, thursday(20));
      await cancel(draft, wednesday(20));
      await publishDraft(draft);
      const inDirect = await rowsOf(direct);
      const inDraft = await rowsOf(draft);
      assert.equal(inDirect.find((row) => row.date === thursday(20))?.status, 'CANCELLED');
      assert.equal(inDraft.find((row) => row.date === wednesday(20))?.status, 'CANCELLED', 'the cancelled published Wednesday stays on its day');
      assert.equal(inDraft.find((row) => row.date === thursday(20))?.status, 'SCHEDULED', 'and the Thursday of that week is laid for the lesson');
      assert.equal(inDirect.filter((row) => row.status === 'CANCELLED').length, 1);
      assert.equal(inDraft.filter((row) => row.status === 'CANCELLED').length, 1);
    });

    // g637 MEDEL 1: the two rows that stayed (the register's and the cancelled one) are the day's lesson. A lesson that changed weekday and back used to carry the Thursday laid in
    // their weeks onto the Wednesday where they stand: two rows of one lesson on one day and hour, in Direkt and in Utkast alike (propagate-template.ts, "NO TWIN").
    await check('(we) a lesson that changes weekday and back: the rows that stayed are the day\'s lesson, the Thursday laid in their weeks is taken and said, and no row of it stands twice on a day', async () => {
      const problems: string[] = [];
      for (const mode of ['DIRECT', 'DRAFT'] as const) {
        const s = await given(mode === 'DIRECT' ? 'g' : 'h', mode);
        await marked(s);
        const before = await rowsOf(s);
        await changeDay(s, mode);
        // The Thursdays of the two weeks are laid: by the publication in Utkast, by the next laying out of the calendar in Direkt.
        if (mode === 'DIRECT') await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
        // A vikarie on the Thursday laid in the week of the cancelled Wednesday: what the change back takes with it, and what a publication says it took.
        await substitute(s, thursday(20));
        const back = await svc.masters.update(s.lesson, { dayOfWeek: 3 }, s.admin);
        const published = mode === 'DRAFT' ? await publishDraft(s) : null;
        const after = await rowsOf(s);
        const twins = after.map((row) => `${row.master}|${row.date}`).filter((key, index, all) => all.indexOf(key) !== index);
        if (twins.length > 0) problems.push(`${mode}: a row of the lesson stands twice on ${[...new Set(twins.map((key) => key.split('|')[1]))].join(', ')}`);
        if (JSON.stringify(calendarOf(after)) !== JSON.stringify(calendarOf(before))) problems.push(`${mode}: back on its Wednesday the lesson does not have the calendar it had (${before.length} rows before, ${after.length} after)`);
        // The rows that stayed are the same rows, under their ids: the register and the cancellation are not handed to the row that came back.
        const now = byId(after);
        for (const row of before.filter((row) => row.date === wednesday(12) || row.date === wednesday(20))) {
          if (now.get(row.id)?.date !== row.date) problems.push(`${mode}: the row of ${row.date} that stayed is not there under its id`);
        }
        // Direkt says the two Thursdays it took with the edit; Utkast's edit is a draft, and its publication names the vikarie the Thursday of week 20 carried.
        const removed = back.removedCalendarLessons;
        const lost = published?.gates.find((gate) => gate.code === 'PUB_DAY_OPS_LOST')?.count ?? 0;
        if (mode === 'DIRECT' && removed !== 2) problems.push(`DIRECT: the edit says it removed ${removed} rows, not the two Thursdays`);
        if (mode === 'DRAFT' && (removed !== 0 || lost !== 1)) problems.push(`DRAFT: the edit says ${removed} removed and the publication ${lost} lost day operations, not 0 and the one vikarie`);
      }
      assert.deepEqual(problems, []);
    });

    // NO TWIN asks the database which rows stay on the days the moving rows land on, and which rows are going (`away`). (we) alone does not hold either: its landing days hold only rows that
    // stay, and no other lesson. The three below are what a read that forgot `away`, one that forgot whose rows they are, and one that lets two rows land together would not survive.
    const reinstate = async (s: School, date: string) => {
      const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(date) } });
      await owner.calendarLesson.update({ where: { id: row.id }, data: { status: 'SCHEDULED', cancelCause: null } });
    };
    const twinsOf = (rows: readonly Row[]) => rows.map((row) => `${row.master}|${row.date}`).filter((key, index, all) => all.indexOf(key) !== index);
    await check('(wf) a row that leaves its day is no row that stays: Wednesday (reinstated) and Thursday (laid) of one week both move to the next day, and none is taken', async () => {
      const s = await given('i', 'DIRECT');
      await marked(s);
      await changeDay(s, 'DIRECT');
      await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
      await reinstate(s, wednesday(20));
      const before = await rowsOf(s);
      const result = await svc.masters.update(s.lesson, { dayOfWeek: 5 }, s.admin);
      const after = await rowsOf(s);
      assert.equal(result.removedCalendarLessons, 0, 'no row is taken: the Thursday that is going is not a day that is taken');
      assert.equal(after.length, before.length);
      assert.deepEqual(twinsOf(after), []);
    });

    await check('(wg) another lesson of the class with rows on the days the first lands on is no twin: nothing of the first is taken for it', async () => {
      const s = await given('j', 'DIRECT');
      await owner.masterLesson.create({
        data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.otherSubjectId, studentGroupId: s.groupId, teacherId: s.secondTeacherId, dayOfWeek: 4, startTime: time('13:00'), endTime: time('14:00') },
      });
      await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
      const before = await rowsOf(s);
      const result = await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
      const after = await rowsOf(s);
      assert.equal(result.removedCalendarLessons, 0);
      assert.equal(after.length, before.length);
    });

    await check('(wh) two rows of the lesson on one day (what the code before the change made): when the lesson changes day one of them is taken, and one stands there', async () => {
      const s = await given('k', 'DIRECT');
      const donor = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(wednesday(7)) } });
      await owner.calendarLesson.create({
        data: { schoolId: s.schoolId, masterLessonId: s.lesson, subjectId: s.subjectId, studentGroupId: s.groupId, date: donor.date, startsAt: donor.startsAt, endsAt: donor.endsAt, status: 'SCHEDULED' },
      });
      assert.equal(twinsOf(await rowsOf(s)).length, 1, 'the world has the twin');
      const result = await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
      const after = await rowsOf(s);
      assert.equal(result.removedCalendarLessons, 1);
      assert.equal(after.filter((row) => row.date === thursday(7)).length, 1);
      assert.deepEqual(twinsOf(after), []);
    });

    // Two rows of one day, one of them carrying a vikarie: the vikarie row has the HIGHEST id, so the rule that kept the lowest id took it (g641 L-6, E9).
    const vikarieRowOf = (n: number) => `ffffffff-ffff-4fff-8fff-ffffffffff0${n}`;
    const twinWithVikarie = async (s: School, id: string) => {
      const donor = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(wednesday(7)) } });
      await owner.calendarLesson.create({
        data: { id, schoolId: s.schoolId, masterLessonId: s.lesson, subjectId: s.subjectId, studentGroupId: s.groupId, date: donor.date, startsAt: donor.startsAt, endsAt: donor.endsAt, status: 'SCHEDULED', note: 'Prov i veckan' },
      });
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: id, teacherId: s.secondTeacherId, role: 'SUBSTITUTE' } });
      assert.equal(twinsOf(await rowsOf(s)).length, 1, 'the world has the twin');
    };
    const keptTheVikarie = (after: readonly Row[], id: string) => {
      const thursdays = after.filter((row) => row.date === thursday(7));
      assert.equal(thursdays.length, 1, 'one row stands on the day');
      assert.equal(thursdays[0]!.id, id, 'and it is the row with the vikarie and the note, though it has the higher id');
      assert.match(thursdays[0]!.teachers, /SUBSTITUTE/);
      assert.deepEqual(twinsOf(after), []);
    };
    await check('(wj) Direkt: of two rows of one day the one with a vikarie and a note keeps the day when the lesson changes weekday, whatever its id', async () => {
      const s = await given('m', 'DIRECT');
      await twinWithVikarie(s, vikarieRowOf(1));
      const result = await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
      assert.equal(result.removedCalendarLessons, 1);
      keptTheVikarie(await rowsOf(s), vikarieRowOf(1));
    });

    await check('(wk) Utkast: the same, and the publication does not say that a vikarie was lost', async () => {
      const s = await given('n', 'DRAFT');
      await twinWithVikarie(s, vikarieRowOf(2));
      await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
      const outcome = await publishDraft(s);
      keptTheVikarie(await rowsOf(s), vikarieRowOf(2));
      assert.equal(outcome.gates.find((gate) => gate.code === 'PUB_DAY_OPS_LOST')?.count ?? 0, 0, 'the row that was taken carried nothing');
    });

    // Each kind of what a row carries of its day, ALONE, against a row that carries nothing and has the lower id: the row with the one kind keeps the day (g645). (wj) and (wk) have a vikarie and a
    // note together, so a weight of either that is dropped, or any of the six others, or the lesson's room read wrong, fails nothing there.
    const KINDS = ['substitute', 'note', 'lessonLog', 'room', 'substituteNote', 'pupilMove', 'absenceCover', 'coverRequest', 'classTeacherMove'] as const;
    type Kind = (typeof KINDS)[number];
    const bareTwin = async (s: School, id: string, roomId: string | null = null) => {
      const donor = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(wednesday(7)) } });
      await owner.calendarLesson.create({
        data: { id, schoolId: s.schoolId, masterLessonId: s.lesson, subjectId: s.subjectId, studentGroupId: s.groupId, roomId, date: donor.date, startsAt: donor.startsAt, endsAt: donor.endsAt, status: 'SCHEDULED' },
      });
    };
    const carry = async (s: School, id: string, kind: Kind, teacher: string = s.teacherId) => {
      const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id } });
      const absence = () =>
        owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: teacher, startsAt: new Date(row.date.getTime() + 7 * 3_600_000), endsAt: new Date(row.date.getTime() + 8 * 3_600_000), wholeDays: false } });
      if (kind === 'substitute') await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: id, teacherId: s.secondTeacherId, role: 'SUBSTITUTE' } });
      if (kind === 'note') await owner.calendarLesson.update({ where: { id }, data: { note: 'Ta med miniräknare' } });
      if (kind === 'lessonLog') await owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: id, topic: 'Bråk' } });
      if (kind === 'substituteNote') await owner.lessonSubstituteNote.create({ data: { schoolId: s.schoolId, calendarLessonId: id, body: 'Nyckeln ligger i lådan' } });
      if (kind === 'absenceCover') {
        await owner.teacherAbsenceCover.create({ data: { schoolId: s.schoolId, absenceId: (await absence()).id, calendarLessonId: id, absentTeacherId: teacher, removedTeachers: [{ teacherId: teacher, role: 'LEAD' }], decision: 'CO_TEACHER' } });
      }
      if (kind === 'coverRequest') {
        const request = await owner.coverRequest.create({ data: { schoolId: s.schoolId, requestedByUserId: s.admin.userId!, status: 'OPEN', expiresAt: new Date(Date.now() + 86_400_000) } });
        await owner.coverRequestLesson.create({ data: { schoolId: s.schoolId, requestId: request.id, absenceId: (await absence()).id, calendarLessonId: id, open: true } });
      }
      if (kind === 'classTeacherMove') {
        await movedHere(owner, id);
        await owner.classTeacherChange.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: id, date: row.date, targetDate: row.date, targetStart: time('13:00'), targetEnd: time('14:00'), baseVersion: 'x', baseSnapshot: {}, publishedAt: new Date() },
        });
      }
      if (kind === 'pupilMove') {
        const other = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-wl 7B`, kind: 'CLASS', gradeLevel: 7 } });
        const pupil = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Flytt', email: `flytt-${s.schoolId}@probe.example.com`, studentGroupId: other.id } });
        const master = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: other.id, teacherId: s.secondTeacherId, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00') },
        });
        const source = await owner.calendarLesson.create({
          data: { schoolId: s.schoolId, masterLessonId: master.id, subjectId: s.subjectId, studentGroupId: other.id, date: row.date, startsAt: row.startsAt, endsAt: row.endsAt },
        });
        const move = await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: pupil.id, fromLessonId: source.id, toLessonId: id } });
        await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: id, studentId: pupil.id, moveId: move.id } });
      }
    };
    for (const [index, kind] of KINDS.entries()) {
      for (const mode of ['DIRECT', 'DRAFT'] as const) {
        const heavy = `ffffffff-ffff-4fff-8fff-fffffffffe${index}${mode === 'DIRECT' ? 0 : 1}`;
        await check(`(wl) ${mode === 'DIRECT' ? 'Direkt' : 'Utkast'}: of two rows of one day the one that carries ${kind} and nothing else keeps the day, though it has the higher id`, async () => {
          const s = await given(`w${index}${mode === 'DIRECT' ? 'd' : 'u'}`, mode);
          let roomId: string | null = null;
          if (kind === 'room') {
            // Direkt: the lesson and its rows are in a room, and the row that carries a room of its own is in another: a lesson with no room would not tell the template's room from none. (Utkast reads
            // the lesson's room from the snapshot of the last publication, which a write here does not move: there the lesson has no room.)
            if (mode === 'DIRECT') {
              const own = await owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-wl sal 1`, capacity: 20 } });
              await owner.masterLesson.update({ where: { id: s.lesson }, data: { roomId: own.id } });
              await owner.calendarLesson.updateMany({ where: { masterLessonId: s.lesson }, data: { roomId: own.id } });
            }
            roomId = (await owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-wl sal 2`, capacity: 20 } })).id;
          }
          await bareTwin(s, heavy, roomId);
          await carry(s, heavy, kind);
          assert.equal(twinsOf(await rowsOf(s)).length, 1, 'the world has the twin');
          await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
          if (mode === 'DRAFT') await publishDraft(s);
          const thursdays = (await rowsOf(s)).filter((row) => row.date === thursday(7));
          assert.equal(thursdays.length, 1, 'one row stands on the day');
          assert.equal(thursdays[0]!.id, heavy, `and it is the row that carries ${kind}`);
        });
      }
    }

    // The order of the kinds (DAY_WEIGHT, weightOf): of two rows of one day, the one that carries the heavier of two neighbouring kinds ALONE keeps the day against the one that carries the lighter,
    // though it has the HIGHER id (rows of equal weight are told apart by the id, the lower first, so a kind that weighs the same as the next one, or less, fails here). (wl) has each kind against
    // nothing and (wm) the vikarie against the note, so two kinds of weightOf that are swapped or equal fail nothing there (g646b: the log weighing as a note, a room as a vikarie).
    const ORDER = ['substitute', 'absenceCover', 'coverRequest', 'pupilMove', 'classTeacherMove', 'lessonLog', 'room', 'note'] as const satisfies readonly Kind[];
    for (const [index, heavier] of ORDER.slice(0, -1).entries()) {
      const lighter = ORDER[index + 1]!;
      await check(`(wv) Direkt: of a row that carries ${heavier} only and a row that carries ${lighter} only the first keeps the day, whichever has the lower id`, async () => {
        const s = await given(`v${index}`, 'DIRECT');
        // The lesson and its rows are in a room, so that a row in another room carries a room of its own (as in (wl)).
        const own = await owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-wv sal 1`, capacity: 20 } });
        await owner.masterLesson.update({ where: { id: s.lesson }, data: { roomId: own.id } });
        await owner.calendarLesson.updateMany({ where: { masterLessonId: s.lesson }, data: { roomId: own.id } });
        const other = await owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-wv sal 2`, capacity: 20 } });
        const light = `ffffffff-ffff-4fff-8fff-fffffffffc${index}0`;
        const heavy = `ffffffff-ffff-4fff-8fff-fffffffffc${index}1`;
        await bareTwin(s, light, lighter === 'room' ? other.id : own.id);
        await bareTwin(s, heavy, heavier === 'room' ? other.id : own.id);
        await carry(s, light, lighter, s.thirdTeacherId);
        await carry(s, heavy, heavier);
        assert.equal(twinsOf(await rowsOf(s)).length, 2, 'the world has the two twins of the week-7 row');
        await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
        const thursdays = (await rowsOf(s)).filter((row) => row.date === thursday(7));
        assert.equal(thursdays.length, 1, 'one row stands on the day');
        assert.equal(thursdays[0]!.id, heavy, `and it is the row that carries ${heavier}, not the one that carries ${lighter}`);
      });
    }

    await check('(wn) Direkt: narrowing the weeks takes the rows after the new end, and the answer says how many of them carried a vikarie, a note or the like (removedWithDayWork)', async () => {
      const s = await given('o', 'DIRECT');
      await marked(s);
      await noteOn(s, wednesday(35), 'Prov i veckan');
      await attend(s, wednesday(40));
      const end = plusDays(wednesday(25), 1);
      const before = await rowsOf(s);
      const after = before.filter((row) => row.date > end);
      // The rows the edit takes: still scheduled and with no register; of those, the ones that carry something the school put on the day.
      const taken = after.filter((row) => row.status === 'SCHEDULED' && row.attendance === 0);
      const carrying = taken.filter((row) => row.teachers.includes('SUBSTITUTE') || row.note !== null);
      assert.ok(taken.length > 10 && carrying.length === 2, `the world has ${taken.length} rows to take and ${carrying.length} that carry something`);
      const result = await svc.masters.update(s.lesson, { endDate: end }, s.admin);
      assert.equal(result.removedCalendarLessons, taken.length, 'every row after the new end that can go, goes');
      assert.equal(result.removedWithDayWork, carrying.length, 'and the answer says how many of them carried a vikarie or a note');
      // A second narrowing, to week 10: the rows between weeks 11 and 25 that can go are the ones left, and the note of week 15 is the only one among them that carries anything (week 12 has a register, week 20 is cancelled).
      const end2 = plusDays(wednesday(10), 1);
      const taken2 = (await rowsOf(s)).filter((row) => row.date > end2 && row.status === 'SCHEDULED' && row.attendance === 0);
      const carrying2 = taken2.filter((row) => row.teachers.includes('SUBSTITUTE') || row.note !== null);
      const second = await svc.masters.update(s.lesson, { endDate: end2 }, s.admin);
      assert.deepEqual([second.removedCalendarLessons, second.removedWithDayWork], [taken2.length, carrying2.length]);
      assert.equal(carrying2.length, 1, 'the note of week 15');
    });

    await check("(wi) Utkast: a reinstated Wednesday is already on the lesson's day and is the day's row: the Thursday of its week is taken, not carried beside it", async () => {
      const s = await given('l', 'DRAFT');
      await marked(s);
      await changeDay(s, 'DRAFT');
      await reinstate(s, wednesday(20));
      await svc.masters.update(s.lesson, { dayOfWeek: 3 }, s.admin);
      await publishDraft(s);
      const after = await rowsOf(s);
      assert.deepEqual(twinsOf(after), []);
      assert.equal(after.filter((row) => row.date === wednesday(20)).length, 1);
    });

    // A vikarie against a note, each alone: one kind each is an equal count, and a count that ties leaves the choice to the id, which is random (g645). The vikarie is the one that has been told and
    // booked; the note is a line of text. The row with the vikarie has the HIGHEST id, so a tie takes it.
    for (const mode of ['DIRECT', 'DRAFT'] as const) {
      await check(`(wm) ${mode === 'DIRECT' ? 'Direkt' : 'Utkast'}: of a row with a vikarie only and a row with a note only the vikarie keeps the day, whichever has the lower id`, async () => {
        const s = await given(mode === 'DIRECT' ? 'p' : 'q', mode);
        const donor = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(wednesday(7)) } });
        await owner.calendarLesson.update({ where: { id: donor.id }, data: { note: 'Prov i veckan' } });
        const id = vikarieRowOf(mode === 'DIRECT' ? 3 : 4);
        await owner.calendarLesson.create({
          data: { id, schoolId: s.schoolId, masterLessonId: s.lesson, subjectId: s.subjectId, studentGroupId: s.groupId, date: donor.date, startsAt: donor.startsAt, endsAt: donor.endsAt, status: 'SCHEDULED' },
        });
        await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: id, teacherId: s.secondTeacherId, role: 'SUBSTITUTE' } });
        assert.equal(twinsOf(await rowsOf(s)).length, 1, 'the world has the twin');
        await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
        if (mode === 'DRAFT') await publishDraft(s);
        keptTheVikarie(await rowsOf(s), id);
      });
    }

    // What the rows a Direkt edit takes carried (g641 L-6, g646): each kind of day work on a row of its own, once for a row that carries several, never for a row that stays or that has a register.
    const roomFor = (s: School, name: string) => owner.room.create({ data: { schoolId: s.schoolId, name: `${s.names.size}-${name}-${randomUUID().slice(0, 6)}`, capacity: 30 } });
    const rowAt = (s: School, date: string) => owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(date) } });
    const absenceOf = (s: School) =>
      owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: s.teacherId, startsAt: new Date('2096-09-01T00:00:00Z'), endsAt: new Date('2096-09-02T00:00:00Z') } });
    const givenWithRoom = async (suffix: string, mode: 'DIRECT' | 'DRAFT', roomId?: string): Promise<School> => {
      const s = await givenSchool(owner, suffix);
      if (roomId === 'make') {
        const room = await roomFor(s, 'sal');
        await owner.masterLesson.update({ where: { id: s.lesson }, data: { roomId: room.id } });
        (s as School & { room?: string }).room = room.id;
      }
      await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
      await svc.reach.acknowledge(s.admin);
      if (mode === 'DRAFT') await svc.drafts.switchMode('DRAFT', s.admin);
      return s;
    };

    // (wo) Each kind on its own row, narrowing the weeks: exactly the rows carrying something are counted, once each.
    await check('(wo) every kind of day work is counted once on a taken row, rows that stay or carry a closed question are not', async () => {
      const s = await givenWithRoom('b1', 'DIRECT');
      // Taken rows are those after the new end (week 10 + 1 day)
      const end = plusDays(wednesday(10), 1);
      const room = await roomFor(s, 'extra');
      const set = async (week: number, fn: (row: { id: string; date: Date; startsAt: Date }) => Promise<unknown>) => fn(await rowAt(s, wednesday(week)));
      await set(20, async (row) => substitute(s, iso(row.date)));
      await set(21, async (row) => owner.calendarLesson.update({ where: { id: row.id }, data: { roomId: room.id } }));
      await set(22, async (row) => owner.calendarLesson.update({ where: { id: row.id }, data: { note: 'prov' } }));
      await set(23, async (row) => owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, topic: 'T', homework: 'H' } }));
      await set(24, async (row) => owner.lessonSubstituteNote.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, body: 'hej' } }));
      // 25: pupil move
      const otherGroup = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-b1 7B`, kind: 'CLASS', gradeLevel: 7 } });
      const parallel = await owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.otherSubjectId, studentGroupId: otherGroup.id, teacherId: s.secondTeacherId, dayOfWeek: 1, startTime: time('08:00'), endTime: time('09:00') } });
      await set(25, async (row) => {
        const target = await owner.calendarLesson.create({ data: { schoolId: s.schoolId, masterLessonId: parallel.id, subjectId: s.otherSubjectId, studentGroupId: otherGroup.id, date: row.date, startsAt: row.startsAt, endsAt: new Date(row.startsAt.getTime() + 3_600_000) } });
        const move = await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: s.pupilId, fromLessonId: row.id, toLessonId: target.id } });
        await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: target.id, studentId: s.pupilId, moveId: move.id } });
      });
      const absence = await absenceOf(s);
      await set(26, async (row) => owner.teacherAbsenceCover.create({ data: { schoolId: s.schoolId, absenceId: absence.id, calendarLessonId: row.id, absentTeacherId: s.teacherId, decision: 'CANCELLED' } }));
      const open = await owner.coverRequest.create({ data: { schoolId: s.schoolId, status: 'OPEN', expiresAt: new Date('2096-12-31T00:00:00Z') } });
      await set(27, async (row) => owner.coverRequestLesson.create({ data: { schoolId: s.schoolId, requestId: open.id, absenceId: absence.id, calendarLessonId: row.id, open: true } }));
      await set(28, async (row) => movedHere(owner, row.id));
      await set(28, async (row) =>
        owner.classTeacherChange.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', publishedAt: new Date(), calendarLessonId: row.id, date: row.date, targetDate: row.date, targetStart: time('12:00'), targetEnd: time('13:00'), baseVersion: 'x', baseSnapshot: {} },
        }),
      );
      // 29: several kinds on one row: counted once
      await set(29, async (row) => {
        await owner.calendarLesson.update({ where: { id: row.id }, data: { note: 'x', roomId: room.id } });
        await owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, topic: 'T', homework: 'H' } });
        await substitute(s, iso(row.date));
      });
      // 30: closed cover request: nothing. 31: a draft class teacher move: nothing.
      await set(30, async (row) => owner.coverRequestLesson.create({ data: { schoolId: s.schoolId, requestId: open.id, absenceId: absence.id, calendarLessonId: row.id, open: false } }));
      await set(31, async (row) =>
        owner.classTeacherChange.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'DRAFT', calendarLessonId: row.id, date: row.date, targetDate: row.date, targetStart: time('12:00'), targetEnd: time('13:00'), baseVersion: 'x', baseSnapshot: {} },
        }),
      );
      // A row that stays (week 5, before the new end) carrying a vikarie: not taken, not counted. A row with a register after the end carrying a vikarie: not taken.
      await substitute(s, wednesday(5));
      await substitute(s, wednesday(35));
      await attend(s, wednesday(35));
      const taken = (await rowsOf(s)).filter((row) => row.date > end && row.status === 'SCHEDULED' && row.attendance === 0).length;
      const result = await svc.masters.update(s.lesson, { endDate: end }, s.admin);
      assert.equal(result.removedCalendarLessons, taken);
      assert.equal(result.removedWithDayWork, 10, `weeks 20..29 carry something; got ${result.removedWithDayWork}`);
      assert.equal(await owner.lessonLog.count({ where: { schoolId: s.schoolId } }), 0, 'the logs went with the rows');
    });

    // (wp) lesson with a room: rows in the lesson's room are nothing; a row in another room and a row with no room are a room for the day.
    await check('(wp) the room test: a lesson with a room: row with another room, row with no room count; rows in the lesson\'s room do not. A lesson with no room: a row with a room counts', async () => {
      const s = await givenWithRoom('b2', 'DIRECT', 'make');
      const room = (s as School & { room?: string }).room!;
      const other = await roomFor(s, 'other');
      const end = plusDays(wednesday(10), 1);
      const row20 = await rowAt(s, wednesday(20));
      await owner.calendarLesson.update({ where: { id: row20.id }, data: { roomId: other.id } });
      const row21 = await rowAt(s, wednesday(21));
      await owner.calendarLesson.update({ where: { id: row21.id }, data: { roomId: null } });
      const rows = await owner.calendarLesson.findMany({ where: { schoolId: s.schoolId, studentGroupId: s.groupId }, select: { roomId: true, date: true } });
      assert.ok(rows.filter((row) => row.roomId === room).length > 30, 'rows are in the lesson room');
      const result = await svc.masters.update(s.lesson, { endDate: end }, s.admin);
      assert.equal(result.removedWithDayWork, 2);
      // lesson with no room, a row given a room
      const t = await givenWithRoom('b2b', 'DIRECT');
      const r2 = await roomFor(t, 'x');
      const rr = await rowAt(t, wednesday(22));
      await owner.calendarLesson.update({ where: { id: rr.id }, data: { roomId: r2.id } });
      const res2 = await svc.masters.update(t.lesson, { endDate: end }, t.admin);
      assert.equal(res2.removedWithDayWork, 1);
    });

    // (wq) Room changes together with the narrowing: the rows that are taken keep the old room; those must not count as room for the day
    await check('(wq) an edit that changes the room AND takes rows: the taken rows (still in the old room) are not a room for the day', async () => {
      const s = await givenWithRoom('b3', 'DIRECT', 'make');
      const other = await roomFor(s, 'new');
      const end = plusDays(wednesday(10), 1);
      const result = await svc.masters.update(s.lesson, { endDate: end, roomId: other.id }, s.admin);
      assert.ok(result.removedCalendarLessons > 10);
      assert.equal(result.removedWithDayWork, 0, 'nothing was put on those days');
    });

    // (wr) Change of weekday and back (NO TWIN): the twin that is taken carries a vikarie and says so; Utkast's publication says the same
    await check('(wr) NO TWIN in Direkt: the laid Thursday that is taken carries a vikarie: the edit says so, and a note on a MOVED row does not count', async () => {
      const s = await givenWithRoom('b4', 'DIRECT');
      // Cancel two Wednesdays that then stay
      await owner.calendarLesson.updateMany({ where: { schoolId: s.schoolId, date: { in: [day(wednesday(12)), day(wednesday(20))] } }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
      await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
      await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
      await substitute(s, thursday(20));
      await owner.calendarLesson.update({ where: { id: (await rowAt(s, thursday(12))).id }, data: { note: 'prov' } });
      await substitute(s, thursday(30)); // moves back, not taken
      const back = await svc.masters.update(s.lesson, { dayOfWeek: 3 }, s.admin);
      assert.equal(back.removedCalendarLessons, 2);
      assert.equal(back.removedWithDayWork, 2, 'the vikarie of week 20 and the note of week 12');
    });

    // (ws) A row with a register, and a begun row, is never taken and never counted
    await check('(ws) a row with a register or one that has begun is never taken, so never counted', async () => {
      const s = await givenWithRoom('b5', 'DIRECT');
      await owner.calendarLesson.update({ where: { id: (await rowAt(s, wednesday(20))).id }, data: { note: 'nej' } });
      await attend(s, wednesday(20));
      const result = await svc.masters.update(s.lesson, { endDate: plusDays(wednesday(10), 1) }, s.admin);
      assert.equal(result.removedWithDayWork, 0);
      assert.ok(await owner.calendarLesson.findFirst({ where: { schoolId: s.schoolId, date: day(wednesday(20)) } }), 'the row with a register stays');
    });

    // (wt) A swap and a block card: real database, real services.
    await check('(wt) an edit that changes the day in Direkt without a taken row says 0', async () => {
      const s = await givenWithRoom('b6', 'DIRECT');
      await substitute(s, wednesday(20));
      const r = await svc.masters.update(s.lesson, { dayOfWeek: 4 }, s.admin);
      assert.equal(r.removedCalendarLessons, 0);
      assert.equal(r.removedWithDayWork, 0);
    });

    // (wu) The block card: two members of one block moved as one card; each takes a row that carries a note; the card says the sum.
    await check('(wu) a block card move sums what the taken rows of its members carried (removedWithDayWork of MoveBlockCardResult)', async () => {
      const s = await givenSchool(owner, 'b7');
      const groupB = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-b7 7B`, kind: 'CLASS', gradeLevel: 7 } });
      const block = await owner.teachingBlock.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: 'B7 språkval' } });
      for (const [group, subject, teacher] of [[s.groupId, s.subjectId, s.teacherId], [groupB.id, s.otherSubjectId, s.secondTeacherId]] as const) {
        await owner.teachingRequirement.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: subject, studentGroupId: group, teacherId: teacher, lessonsPerWeek: 1, minutesPerLesson: 60, blockId: block.id } });
      }
      const endDate = day(thursday(10));
      await owner.masterLesson.update({ where: { id: s.lesson }, data: { endDate } });
      const second = await owner.masterLesson.create({
        data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.otherSubjectId, studentGroupId: groupB.id, teacherId: s.secondTeacherId, dayOfWeek: 3, startTime: time('10:00'), endTime: time('11:00'), endDate },
      });
      await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
      await svc.reach.acknowledge(s.admin);
      // A note on the week-10 row of each member (the rows the move to Friday takes: they would land after the end date), and on an earlier row of the first (which moves).
      await owner.calendarLesson.updateMany({ where: { schoolId: s.schoolId, masterLessonId: { in: [s.lesson, second.id] }, date: day(wednesday(10)) }, data: { note: 'prov' } });
      await owner.calendarLesson.updateMany({ where: { schoolId: s.schoolId, masterLessonId: s.lesson, date: day(wednesday(5)) }, data: { note: 'flyttas' } });
      const result = await svc.masters.moveBlockCard({ lessonIds: [s.lesson, second.id], dayOfWeek: 5, startTime: '10:00', endTime: '11:00' } as never, s.admin);
      assert.equal(result.removedCalendarLessons, 2, 'the week-10 row of each member is taken');
      assert.equal(result.removedWithDayWork, 2, 'both carried a note');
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
  console.log('\nveckodagsbyte probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
