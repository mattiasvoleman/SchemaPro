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

import * as restoreHalves from '../../src/calendar/restore-halves';
type Owner = PrismaClient;
if (process.env['TRACE']) {
  const rh = restoreHalves as unknown as Record<string, (...args: unknown[]) => unknown>;
  const show = (l: { startDate: string | null; endDate: string | null; dayOfWeek?: number }) => `d${l.dayOfWeek}[${l.startDate ?? '-'}..${l.endDate ?? '-'}]`;
  for (const name of ['runsToJoin', 'bandedRunsTheVersionHolds', 'cutRunsTheVersionHolds', 'runsTheVersionHolds']) {
    const original = rh[name];
    if (!original) continue;
    rh[name] = (...args: unknown[]) => {
      const out = original(...args) as unknown;
      const text = Array.isArray(out)
        ? out.map((run) => (Array.isArray(run) ? run.map(show).join('+') : 'first' in (run as object) ? [(run as { first: never }).first, ...(run as { later: never[] }).later].map(show).join('+') : `${show((run as { lesson: never }).lesson)}->${(run as { halves: never[] }).halves.map(show).join('')}`)).join(' | ')
        : '';
      console.log(`        TRACE ${name}: ${text}`);
      return out;
    };
  }
}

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

const MARKER = process.env['PROBE_MARKER'] ?? 'g655-rev';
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
    splits: new LessonSplitService(api, realtime),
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
    // ---------------------------------------------------------------- g655 reviewer scenarios
    const MODES = ['DIRECT', 'DRAFT'] as const;
    type Mode = (typeof MODES)[number];
    const onlyList = (process.env['ONLY'] ?? '').split(',').filter(Boolean);
    const want = (key: string) => onlyList.length === 0 || onlyList.includes(key);
    const modesWanted = (process.env['MODES'] ?? 'DIRECT,DRAFT').split(',') as Mode[];
    const setup = async (suffix: string, mode: Mode, extra?: (s: School) => Promise<void>) => {
      const s = await givenSchool(owner, suffix);
      if (extra) await extra(s);
      await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
      await svc.reach.acknowledge(s.admin);
      if (mode === 'DRAFT') await svc.drafts.switchMode('DRAFT', s.admin);
      return s;
    };
    const settle = async (s: School, mode: Mode) => (mode === 'DRAFT' ? publishDraft(s) : undefined);
    const lessonsNow = async (s: School) =>
      owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, orderBy: [{ startDate: { sort: 'asc', nulls: 'first' } }, { dayOfWeek: 'asc' }, { id: 'asc' }] });
    const handOf = (row: Row) => row.note !== null || row.status !== 'SCHEDULED' || row.teachers.includes('SUBSTITUTE') || row.attendance > 0;
    const rowKey = (row: Row) => `${row.date}|${row.starts}`;
    const handFp = (row: Row) => `${row.status}|${row.note ?? ''}|${row.teachers.includes('SUBSTITUTE') ? row.teachers : 'lead'}|${row.attendance}`;
    const wk = (value: string) => new Date(`${value}T00:00:00Z`).getUTCDay() || 7;
    /** What a restore must never do: take a row, lose what was done on it, leave it on a lesson whose weeks or weekday do not hold its date, or lay a lesson twice. */
    const anomalies = async (s: School, before: readonly Row[], label: string): Promise<string[]> => {
      const out: string[] = [];
      const after = await rowsOf(s);
      const lessons = new Map((await lessonsNow(s)).map((l) => [l.id, l]));
      const was = byId(before);
      const now = byId(after);
      for (const row of before) if (!now.has(row.id)) out.push(`${label}: row ${row.date} (${handOf(row) ? 'hand-worked' : 'plain'}) is gone`);
      for (const row of after) {
        const old = was.get(row.id);
        if (old && handOf(old) && old.date === row.date && handFp(old) !== handFp(row)) out.push(`${label}: hand work on ${row.date} changed: ${handFp(old)} -> ${handFp(row)}`);
        if (!old) out.push(`${label}: row ${row.date} is new`);
        if (row.master === null) {
          if (old?.master) out.push(`${label}: row ${row.date} has no lesson`);
          continue;
        }
        const lesson = lessons.get(row.master);
        if (!lesson) {
          out.push(`${label}: row ${row.date} hangs on a lesson that is gone`);
          continue;
        }
        const from = lesson.startDate ? iso(lesson.startDate) : null;
        const to = lesson.endDate ? iso(lesson.endDate) : null;
        if ((from !== null && row.date < from) || (to !== null && row.date > to)) out.push(`${label}: row ${row.date} hangs on a lesson that runs ${from}..${to}`);
        if (lesson.dayOfWeek !== wk(row.date)) out.push(`${label}: row ${row.date} (weekday ${wk(row.date)}) hangs on a lesson of weekday ${lesson.dayOfWeek}`);
      }
      const dup = new Map<string, number>();
      for (const row of after) dup.set(rowKey(row), (dup.get(rowKey(row)) ?? 0) + 1);
      for (const [key, n] of dup) if (n > 1) out.push(`${label}: ${n} rows at ${key}`);
      return out;
    };
    const confirm = { confirmHandChanged: 1_000_000 } as const;
    const table = async (s: School) =>
      (await lessonsNow(s)).map((l) => `${l.startDate ? iso(l.startDate) : '-'}..${l.endDate ? iso(l.endDate) : '-'} d${l.dayOfWeek} ${l.startTime.toISOString().slice(11, 16)} ${s.names.get(l.teacherId ?? '') ?? l.teacherId} ${l.recurrence[0]} band=${l.splitOfId ? 'yes' : 'no'}`);

    // ---- worlds: lessons of ONE class and subject, each cut in the version and, independently, in the year
    interface LSpec {
      weekday: number;
      hour: string;
      teacher: 't1' | 't2' | 't3';
      recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';
      version: number[];
      year: number[];
      vPeriod?: { extra: number; len: number } | null;
      yPeriod?: { extra: number; len: number } | null;
      /** What the later halves of the version / the year are changed to, in order (teacher, time, day). */
      vEdits?: Array<'' | 'teacher' | 'time' | 'day' | 'room'>;
      yEdits?: Array<'' | 'teacher' | 'time' | 'day' | 'room'>;
      /** The lesson is deleted and made again (a new id) after the version is saved: the year's lesson is then not the version's by id. */
      recreate?: boolean;
    }
    // eslint-disable-next-line prefer-const
    var editRoom2: string | null = null;
    void editRoom2;
    const buildLessons = async (s: School, specs: readonly LSpec[]) => {
      const teachers = { t1: s.teacherId, t2: s.secondTeacherId, t3: s.thirdTeacherId };
      const ids: string[] = [];
      for (const [index, sp] of specs.entries()) {
        const data = { dayOfWeek: sp.weekday, startTime: time(`${sp.hour}:00`), endTime: time(`${sp.hour}:45`), teacherId: teachers[sp.teacher], recurrence: sp.recurrence ?? 'ALL_WEEKS' } as const;
        if (index === 0) {
          await owner.masterLesson.update({ where: { id: s.lesson }, data });
          ids.push(s.lesson);
        } else {
          ids.push((await owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, ...data } })).id);
        }
      }
      return ids;
    };
    const cutFamily = async (s: School, root: string, weeks: readonly number[], period: LSpec['vPeriod'], edits: LSpec['vEdits'], weekday: number) => {
      const ids = [root];
      for (const [k, week] of weeks.entries()) {
        const holder = (await lessonsNow(s)).filter((l) => ids.includes(l.id)).find((l) => (!l.startDate || iso(l.startDate) <= MONDAYS[week]!) && (!l.endDate || iso(l.endDate) >= MONDAYS[week]!));
        if (!holder) continue;
        const to = period && k === 0 ? plusDays(MONDAYS[Math.min(week + period.len, 42)]!, period.extra) : null;
        try {
          const result = await svc.splits.split(holder.id, { from: MONDAYS[week]!, to }, s.admin);
          for (const half of [result.middle, result.after]) if (half && !ids.includes(half.id)) ids.push(half.id);
        } catch {
          /* refused (a week the lesson does not run on, or the period past the end): the cut is not made */
        }
      }
      const family = (await lessonsNow(s)).filter((l) => ids.includes(l.id)).sort((a, b) => (a.startDate ? iso(a.startDate) : '').localeCompare(b.startDate ? iso(b.startDate) : ''));
      for (const [k, l] of family.entries()) {
        if (k === 0) continue;
        const e = edits?.[(k - 1) % Math.max(1, edits.length)] ?? '';
        const data: Record<string, unknown> = {};
        if (e === 'teacher') data['teacherId'] = s.thirdTeacherId;
        if (e === 'time') Object.assign(data, { startTime: '11:00', endTime: '12:00' });
        if (e === 'day') data['dayOfWeek'] = weekday === 3 ? 4 : 2;
        if (e === 'room' && editRoom) data['roomId'] = editRoom;
        if (Object.keys(data).length > 0) await svc.masters.update(l.id, data, s.admin).catch(() => undefined);
      }
      return ids;
    };
    const mergeFamily = async (s: School, ids: readonly string[]) => {
      for (let guard = 0; guard < 8; guard += 1) {
        const current = (await lessonsNow(s)).filter((l) => ids.includes(l.id));
        if (current.length < 2) break;
        let merged = false;
        for (const a of current) {
          for (const b of current) {
            if (a.id !== b.id && a.endDate && b.startDate && iso(b.startDate) === plusDays(iso(a.endDate), 1)) {
              try {
                await svc.splits.merge({ firstId: a.id, secondId: b.id }, s.admin);
                merged = true;
              } catch {
                /* refused: the halves differ */
              }
              if (merged) break;
            }
          }
          if (merged) break;
        }
        if (!merged) break;
      }
    };
    /** Hand work on the rows of the lessons: a vikarie, a note, a cancelled lesson, a register, spread over the weeks. */
    const markAll = async (s: School, weekdays: readonly number[], weeks: readonly number[], kinds: readonly number[]) => {
      for (const [i, week] of weeks.entries()) {
        const weekday = weekdays[i % weekdays.length]!;
        const date = plusDays(MONDAYS[week]!, weekday - 1);
        const row = await owner.calendarLesson.findFirst({ where: { schoolId: s.schoolId, studentGroupId: s.groupId, date: day(date) } });
        if (!row) continue;
        const kind = kinds[i % kinds.length]!;
        try {
          if (kind === 0) await owner.calendarLesson.update({ where: { id: row.id }, data: { note: `anteckning ${week}` } });
          else if (kind === 1) {
            await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'LEAD' } });
            await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: s.thirdTeacherId, role: 'SUBSTITUTE' } });
          } else if (kind === 2) await owner.calendarLesson.update({ where: { id: row.id }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
          else await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, studentId: s.pupilId, status: 'PRESENT' } });
        } catch {
          /* the row already carries this mark */
        }
      }
    };

    interface Outcome {
      mode: Mode;
      problems: string[];
      table: string[];
      calendar: string;
      lost: number;
      rows: string[];
      idsBefore: number;
      idsKept: number;
      made: number;
      restoreError: string;
      windowsOk: boolean;
      statements: number;
      asked: number;
    }
    /** One world in one mode: version cuts, version saved, whole again, year cuts, hand work, restore, publication. */
    const runWorld = async (label: string, mode: Mode, specs: readonly LSpec[], marks: { weeks: number[]; kinds: number[]; late: number[] }): Promise<Outcome> => {
      const s = await setup(label, mode, async (school) => {
        await buildLessons(school, specs);
        for (const w of breakWeeks) {
          await owner.schoolBreak.create({ data: { schoolId: school.schoolId, academicYearId: school.yearId, name: `lov ${w}`, startDate: day(MONDAYS[w]!), endDate: day(plusDays(MONDAYS[w]!, 6)) } });
        }
      });
      editRoom = (await owner.room.create({ data: { schoolId: s.schoolId, name: `${MARKER}-sal`, capacity: 30 } })).id;
      const roots = (await lessonsNow(s)).map((l) => l.id);
      const specOf = new Map<string, LSpec>();
      // the lessons were made in the order of the specs; read them back by weekday and hour
      for (const l of await lessonsNow(s)) specOf.set(l.id, specs.find((sp) => sp.weekday === l.dayOfWeek && sp.hour === l.startTime.toISOString().slice(11, 13))!);
      const weekdays = specs.map((sp) => sp.weekday);
      await markAll(s, weekdays, marks.weeks, marks.kinds);
      const seen = new Map<string, string>((await rowsOf(s)).filter(handOf).map((row) => [row.id, handFp(row)]));
      const families: string[][] = [];
      const vWhole = await svc.versions.create(s.yearId, 'hel', s.admin);
      for (const root of roots) {
        const sp = specOf.get(root)!;
        families.push(await cutFamily(s, root, sp.version, sp.vPeriod ?? null, sp.vEdits, sp.weekday));
      }
      await settle(s, mode);
      const vCut = await svc.versions.create(s.yearId, 'version', s.admin);
      for (const ids of families) await mergeFamily(s, ids);
      await settle(s, mode);
      // halves that differ in more than their weeks cannot be merged: the year is made whole by restoring the version saved before the cuts (as the PR's own probes do)
      if ((await lessonsNow(s)).length > roots.length) {
        await svc.versions.restore(vWhole.id, s.admin, confirm);
        await settle(s, mode);
      }
      const teachers = { t1: s.teacherId, t2: s.secondTeacherId, t3: s.thirdTeacherId };
      for (const [position, root] of roots.entries()) {
        const sp = specOf.get(root)!;
        if (!sp.recreate) continue;
        await svc.masters.remove(root, s.admin);
        const made = (await svc.masters.create(
          { academicYearId: s.yearId, subjectId: s.subjectId, studentGroupId: s.groupId, teacherId: teachers[sp.teacher], dayOfWeek: sp.weekday, startTime: `${sp.hour}:00`, endTime: `${sp.hour}:45`, recurrence: sp.recurrence ?? 'ALL_WEEKS' } as never,
          s.admin,
        )) as unknown as { id?: string; lesson?: { id: string } };
        const newId = made.id ?? made.lesson?.id ?? (await lessonsNow(s)).find((l) => l.dayOfWeek === sp.weekday && !roots.includes(l.id))!.id;
        roots[position] = newId;
        specOf.set(newId, sp);
      }
      await settle(s, mode);
      for (const row of await rowsOf(s)) if (handOf(row) && !seen.has(row.id)) seen.set(row.id, handFp(row));
      for (const [id] of seen) if (!(await rowsOf(s)).some((row) => row.id === id)) seen.delete(id);
      for (const root of roots) {
        const sp = specOf.get(root)!;
        await cutFamily(s, root, sp.year, sp.yPeriod ?? null, sp.yEdits, sp.weekday);
      }
      await settle(s, mode);
      await markAll(s, weekdays, marks.late, marks.kinds);
      for (const row of await rowsOf(s)) if (handOf(row) && !seen.has(row.id)) seen.set(row.id, handFp(row));
      const before = await rowsOf(s);
      const idsBefore = new Set((await lessonsNow(s)).map((l) => l.id));
      let restoreError = '';
      let calendar = '';
      let statements = 0;
      asked.length = 0;
      try {
        const run = await statementsDuring(() => svc.versions.restore(vCut.id, s.admin, confirm));
        statements = run.sent;
        calendar = JSON.stringify(run.result.calendar ?? {});
      } catch (error) {
        restoreError = String((error as Error).message).slice(0, 140);
      }
      let lost = 0;
      if (mode === 'DRAFT') {
        const outcome = await publishDraft(s).catch((error) => {
          restoreError += ` publish: ${String((error as Error).message).slice(0, 100)}`;
          return undefined;
        });
        lost = outcome ? lostByPublish(outcome) : 0;
      }
      const problems = await anomalies(s, before, label);
      const after = await rowsOf(s);
      const nowRows = byId(after);
      for (const [id, said] of seen) {
        const row = nowRows.get(id);
        if (row && handFp(row) !== said) problems.push(`${label}: hand work of ${row.date} changed: ${said} -> ${handFp(row)}`);
        if (!row) problems.push(`${label}: row ${id.slice(0, 4)} with hand work is gone`);
      }
      const lessonsAfter = await lessonsNow(s);
      const index = new Map(lessonsAfter.map((l, i) => [l.id, i]));
      const rows = after.map((row) => `${rowKey(row)}|${row.status}|${row.note ?? ''}|${row.teachers}|${row.attendance}|L${index.get(row.master ?? '') ?? '?'}`);
      const vLessons = (await svc.versions.get(vCut.id, s.admin)).lessons;
      const fmt = (a: string | null | undefined, b: string | null | undefined, d: number, st: string, t: string | null | undefined, r: string) => `${a ?? '-'}..${b ?? '-'} d${d} ${st} ${s.names.get(t ?? '') ?? t} ${r}`;
      const want2 = vLessons.map((l) => fmt(l.startDate, l.endDate, l.dayOfWeek, String(l.startTime).slice(0, 5), l.teacherId, String((l as { recurrence?: string }).recurrence ?? 'ALL_WEEKS')[0]!)).sort();
      const got = lessonsAfter.map((l) => fmt(l.startDate ? iso(l.startDate) : null, l.endDate ? iso(l.endDate) : null, l.dayOfWeek, l.startTime.toISOString().slice(11, 16), l.teacherId, l.recurrence[0]!)).sort();
      const windowsOk = JSON.stringify(want2) === JSON.stringify(got);
      if (!windowsOk) problems.push(`${label}: lessons are not the version's: want ${want2.join(' / ')} got ${got.join(' / ')}`);
      const t = await table(s);
      const idsAfter = lessonsAfter.map((l) => l.id);
      const result: Outcome = {
        mode,
        problems,
        table: t,
        calendar,
        lost,
        rows,
        idsBefore: idsBefore.size,
        idsKept: idsAfter.filter((id) => idsBefore.has(id)).length,
        made: idsAfter.filter((id) => !idsBefore.has(id)).length,
        restoreError,
        windowsOk,
        statements,
        asked: asked.reduce((sum, n) => sum + n, 0),
      };
      if (!process.env['KEEP']) await owner.school.deleteMany({ where: { id: s.schoolId } });
      return result;
    };
    const describeSpec = (specs: readonly LSpec[]) =>
      specs.map((sp) => `d${sp.weekday}${sp.hour}${sp.recurrence && sp.recurrence !== 'ALL_WEEKS' ? sp.recurrence[0] : ''} v${JSON.stringify(sp.version)}${sp.vPeriod ? 'P' : ''}${sp.vEdits?.some(Boolean) ? JSON.stringify(sp.vEdits) : ''} y${JSON.stringify(sp.year)}${sp.yPeriod ? 'P' : ''}${sp.yEdits?.some(Boolean) ? JSON.stringify(sp.yEdits) : ''}`).join(' ; ');
    let breakWeeks: number[] = [];
    let editRoom: string | null = null;
    const verdict: string[] = [];
    const runBoth = async (name: string, specs: readonly LSpec[], marks: { weeks: number[]; kinds: number[]; late: number[] }, expectClean = true) => {
      const outcomes: Outcome[] = [];
      for (const mode of MODES) {
        if (!modesWanted.includes(mode)) continue;
        const o = await runWorld(`${name.replace(/[^a-z0-9]/gi, '').slice(0, 14)}${mode === 'DIRECT' ? 'x' : 'y'}`, mode, specs, marks);
        outcomes.push(o);
        const line = `${name} ${mode}: problems=${o.problems.length} windowsOk=${o.windowsOk} lost=${o.lost} ids kept ${o.idsKept}/${o.idsBefore} made ${o.made} asked=${o.asked} stmts=${o.statements} cal=${o.calendar}${o.restoreError ? ` ERR ${o.restoreError}` : ''} | ${o.table.join(' | ')}`;
        console.log(`     ${line}`);
        if (o.problems.length > 0) console.log(`        first: ${o.problems.slice(0, 3).join(' ;; ')}`);
        verdict.push(`${name} ${mode} problems=${o.problems.length} windowsOk=${o.windowsOk} kept=${o.idsKept}/${o.idsBefore} made=${o.made}`);
      }
      if (outcomes.length === 2) {
        const same = JSON.stringify(outcomes[0]!.rows) === JSON.stringify(outcomes[1]!.rows) && JSON.stringify(outcomes[0]!.table) === JSON.stringify(outcomes[1]!.table);
        console.log(`     ${name}: Direkt and Utkast ${same ? 'end the same' : 'DIFFER'}`);
        if (!same) {
          const a = new Map(outcomes[0]!.rows.map((r) => [r.split('|').slice(0, 2).join('|'), r]));
          const diffs = outcomes[1]!.rows.filter((r) => a.get(r.split('|').slice(0, 2).join('|')) !== r).slice(0, 3);
          console.log(`        first differing rows (Utkast <> Direkt): ${diffs.map((r) => `${r} <> ${a.get(r.split('|').slice(0, 2).join('|'))}`).join(' ;; ')}; tables: ${JSON.stringify(outcomes[0]!.table) === JSON.stringify(outcomes[1]!.table) ? 'same' : 'differ'}`);
        }
        verdict.push(`${name} same=${same}`);
        if (expectClean) assert.ok(same, `${name}: Direkt and Utkast differ`);
      }
      if (expectClean) for (const o of outcomes) assert.deepEqual(o.problems, [], `${name} ${o.mode}`);
    };
    const defaultMarks = { weeks: [3, 8, 12, 15, 17, 22, 26, 31, 36, 40], kinds: [1, 0, 3, 2, 1, 0, 1, 3], late: [5, 11, 19, 24, 33] };
    const one = (version: number[], year: number[], over: Partial<LSpec> = {}): LSpec[] => [{ weekday: 3, hour: '10', teacher: 't1', version, year, ...over }];

    // ---- (N) one lesson, the cuts of the version and the year in every relation
    if (want('N')) {
      const table1: Array<[string, number[], number[]]> = [
        ['N1 v10 y20', [10], [20]],
        ['N2 v10 y5', [10], [5]],
        ['N3 v10 y11', [10], [11]],
        ['N4 v10 y9', [10], [9]],
        ['N5 v1 y2', [1], [2]],
        ['N6 v41 y42', [41], [42]],
        ['N7 v2 y41', [2], [41]],
        ['N8 v10,30 y20,40', [10, 30], [20, 40]],
        ['N9 v10,20,30 y15,25', [10, 20, 30], [15, 25]],
        ['N10 v15,25 y10,20,30', [15, 25], [10, 20, 30]],
        ['N11 v10,20 y10,30 (common first cut)', [10, 20], [10, 30]],
        ['N12 v10,30 y20,30 (common last cut)', [10, 30], [20, 30]],
        ['N13 v20,30 y10,25', [20, 30], [10, 25]],
        ['N14 v10 y10,20 (finer year)', [10], [10, 20]],
        ['N15 v10,20 y20 (finer version)', [10, 20], [20]],
        ['N16 v10 y (whole)', [10], []],
        ['N17 v (whole) y10', [], [10]],
        ['N18 v10,20,30,40 y12,22,32', [10, 20, 30, 40], [12, 22, 32]],
        ['N19 v20 y10,15,30', [20], [10, 15, 30]],
        ['N20 v20,29 y14,20,35 (finer in the first part, crossing after)', [20, 29], [14, 20, 35]],
        ['N21 v12,22 y2,22,35 (crossing first, finer after)', [12, 22], [2, 22, 35]],
      ];
      for (const [name, version, year] of table1) {
        await check(`(${name})`, async () => {
          await runBoth(name, one(version, year), defaultMarks, false);
        });
      }
    }

    // ---- (E) the later halves are changed otherwise (teacher, time, weekday), in the version and in the year
    if (want('E')) {
      const edits: Array<[string, Partial<LSpec>]> = [
        ['E1 year later half other teacher', { yEdits: ['teacher'] }],
        ['E2 version later half other teacher', { vEdits: ['teacher'] }],
        ['E3 both other teacher', { vEdits: ['teacher'], yEdits: ['teacher'] }],
        ['E4 year later half other time', { yEdits: ['time'] }],
        ['E5 version later half other weekday', { vEdits: ['day'] }],
        ['E6 year later half other weekday and version other time', { yEdits: ['day'], vEdits: ['time'] }],
        ['E7 both later halves changed (teacher, then time)', { vEdits: ['teacher', 'time'], yEdits: ['time', 'teacher'] }],
        ['E8 year later half other room', { yEdits: ['room'] }],
        ['E9 version later half other room, year other teacher', { vEdits: ['room'], yEdits: ['teacher'] }],
      ];
      for (const [name, over] of edits) {
        await check(`(${name})`, async () => {
          const cuts = name.startsWith('E7') ? { version: [10, 20], year: [15, 30] } : { version: [10], year: [20] };
          await runBoth(name, one(cuts.version, cuts.year, over), defaultMarks, false);
        });
      }
    }

    // ---- (O) odd and even weeks
    if (want('O')) {
      for (const recurrence of ['ODD_WEEKS', 'EVEN_WEEKS'] as const) {
        for (const [version, year] of [[[10], [20]], [[11], [21]], [[10, 25], [17]]] as Array<[number[], number[]]>) {
          await check(`(O ${recurrence} v${JSON.stringify(version)} y${JSON.stringify(year)})`, async () => {
            await runBoth(`O ${recurrence[0]} v${version} y${year}`, one(version, year, { recurrence }), { weeks: [3, 9, 13, 15, 19, 21, 25, 31, 37, 41], kinds: [1, 0, 3, 2], late: [5, 11, 23] }, false);
          });
        }
      }
    }

    // ---- (P) a period: the cut names the first half for the middle and the after
    if (want('P')) {
      for (const [name, over] of [
        ['P1 version has a period, year a plain cut', { vPeriod: { extra: 2, len: 5 } }],
        ['P2 year has a period, version a plain cut', { yPeriod: { extra: 2, len: 5 } }],
        ['P3 both have periods', { vPeriod: { extra: 0, len: 4 }, yPeriod: { extra: 4, len: 8 } }],
      ] as Array<[string, Partial<LSpec>]>) {
        await check(`(${name})`, async () => {
          await runBoth(name, one([10], [20], over), defaultMarks, false);
        });
      }
    }

    // ---- (M) several lessons of one class and subject: the omsnitt must find the right chain, and leave the others alone (repeated: the ids are random uuids)
    if (want('M')) {
      const times = Number(process.env['REPEAT'] ?? 6);
      const mon = (version: number[], year: number[], over: Partial<LSpec> = {}): LSpec => ({ weekday: 1, hour: '08', teacher: 't2', version, year, ...over });
      const wed = (version: number[], year: number[], over: Partial<LSpec> = {}): LSpec => ({ weekday: 3, hour: '10', teacher: 't1', version, year, ...over });
      const fri = (version: number[], year: number[], over: Partial<LSpec> = {}): LSpec => ({ weekday: 5, hour: '13', teacher: 't1', version, year, ...over });
      const variants: Array<[string, LSpec[]]> = [
        ['M1 Wed crosses, Mon is cut as the version', [wed([12], [20]), mon([10], [10])]],
        ['M2 Mon crosses, Wed is whole in both', [wed([], []), mon([10], [20])]],
        ['M3 Mon crosses, Wed and Fri cut as the version', [wed([12], [12]), mon([10], [20]), fri([30], [30])]],
        ['M4 cuts swapped between Mon and Wed', [wed([20], [10]), mon([10], [20])]],
        ['M5 both cross', [wed([12], [20]), mon([10], [25])]],
        ['M6 Wed crosses, Mon is whole in the year and cut in the version', [wed([12], [20]), mon([10], [])]],
        ['M7 Mon crosses, Wed and Fri cut as the version, but Wed and Fri were deleted and made again after the version was saved', [wed([12], [12], { recreate: true }), mon([10], [20]), fri([30], [30], { recreate: true })]],
        ['M8 Wed crosses, Mon cut as the version but made again after the version was saved', [wed([12], [20]), mon([10], [10], { recreate: true })]],
      ];
      for (const [name, specs] of variants) {
        if (process.env['VARIANT'] && !name.startsWith(process.env['VARIANT'])) continue;
        await check(`(${name}) x${times}`, async () => {
          for (let k = 0; k < times; k += 1) await runBoth(`${name} #${k}`, specs, defaultMarks, false);
        });
      }
    }

    // ---- (R) random worlds: cuts of the version and of the year chosen independently, 1-3 lessons of one class and subject
    if (want('R')) {
      await check('(R) random worlds', async () => {
        let state = Number(process.env['SEED'] ?? 655_001) >>> 0;
        const next = (limit: number) => {
          state = (state + 0x6d2b79f5) >>> 0;
          let t = Math.imul(state ^ (state >>> 15), 1 | state);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) % limit;
        };
        const worlds = Number(process.env['WORLDS'] ?? 12);
        const lessonsCap = Number(process.env['LESSONS'] ?? 3);
        let anomalous = 0;
        let diverged = 0;
        const summary: string[] = [];
        for (let world = 0; world < worlds; world += 1) {
          const n = 1 + next(lessonsCap);
          const weekdays = [3, 1, 5].slice(0, n);
          const hours = ['10', '08', '13'];
          const cutsOf = () => [...new Set(Array.from({ length: next(4) }, () => 1 + next(41)))].sort((a, b) => a - b);
          const period = () => (next(5) === 0 ? { extra: next(5), len: 1 + next(6) } : null);
          const editOf = () => (['', '', 'teacher', 'time', 'day'] as const)[next(5)]!;
          const specs: LSpec[] = weekdays.map((weekday, index) => {
            const version = cutsOf();
            const year = next(7) === 0 ? version : cutsOf();
            return {
              weekday,
              hour: hours[index]!,
              teacher: index === 0 ? 't1' : 't2',
              recurrence: next(8) === 0 ? 'ODD_WEEKS' : 'ALL_WEEKS',
              version,
              year,
              vPeriod: period(),
              yPeriod: period(),
              vEdits: Array.from({ length: 3 }, editOf),
              yEdits: Array.from({ length: 3 }, editOf),
            };
          });
          const marks = { weeks: Array.from({ length: 10 }, () => 1 + next(41)), kinds: [next(4), next(4), next(4)], late: Array.from({ length: 4 }, () => 1 + next(41)) };
          if (process.env['WORLD_ONLY'] && world !== Number(process.env['WORLD_ONLY'])) continue;
          const outcomes: Outcome[] = [];
          for (const mode of MODES) {
            if (!modesWanted.includes(mode)) continue;
            outcomes.push(await runWorld(`r${world}${mode === 'DIRECT' ? 'x' : 'y'}`, mode, specs, marks));
          }
          const same = outcomes.length < 2 || (JSON.stringify(outcomes[0]!.rows) === JSON.stringify(outcomes[1]!.rows) && JSON.stringify(outcomes[0]!.table) === JSON.stringify(outcomes[1]!.table));
          const bad = outcomes.some((o) => o.problems.length > 0 || o.restoreError);
          if (!same) diverged += 1;
          if (bad) anomalous += 1;
          const kindsOf = (o: Outcome) => {
            const k = { gone: 0, hand: 0, nolesson: 0, isnew: 0, hangs: 0, dup: 0, other: 0 };
            for (const text of o.problems) {
              if (/is gone/.test(text)) k.gone += 1;
              else if (/hand work/.test(text)) k.hand += 1;
              else if (/has no lesson/.test(text)) k.nolesson += 1;
              else if (/is new/.test(text)) k.isnew += 1;
              else if (/hangs on a lesson/.test(text)) k.hangs += 1;
              else if (/rows at/.test(text)) k.dup += 1;
              else k.other += 1;
            }
            return `g${k.gone}h${k.hand}n${k.nolesson}w${k.isnew}x${k.hangs}d${k.dup}o${k.other}`;
          };
          const line = `world ${world}: ${same ? 'same' : 'DIFFERENT'} ${outcomes.map((o) => `${o.mode[0]}:${o.problems.length}p/${o.idsKept}of${o.idsBefore}k/${o.made}m/${o.asked}a${o.lost}L${o.problems.filter((t) => /hand-worked|hand work|hangs on|has no lesson|rows at/.test(t)).length}D${o.restoreError ? ' ERR' : ''}[${kindsOf(o)}]`).join(' ')} | ${describeSpec(specs)}`;
          summary.push(line);
          console.log(`     ${line}`);
          if (bad || !same) for (const o of outcomes) if (o.problems.length > 0 || o.restoreError) console.log(`        ${o.mode}: ${o.restoreError} ${o.problems.slice(0, 2).join(' ;; ')}\n        ${o.table.join(' | ')}`);
          if (process.env['ALLPROBS']) for (const o of outcomes) console.log(`        NONPLAIN ${o.mode}: ${o.problems.filter((t) => !t.includes('(plain)')).join(' ;; ')}`);
        }
        console.log(`     worlds=${worlds} diverged=${diverged} anomalous=${anomalous}`);
      });
    }

    // ---- (L) a lov: cuts in and around the school's breaks
    if (want('L')) {
      const lov: Array<[string, number[], number[], number[]]> = [
        ['L1 break week 12; version cut in it, year cut at 20', [12], [12], [20]],
        ['L2 break week 12; year cut in it, version cut at 8', [12], [8], [12]],
        ['L3 break weeks 12-13; cuts at 12 and 13', [12, 13], [12], [13]],
        ['L4 break week 12; cuts at 11 and 13 (either side)', [12], [11], [13]],
        ['L5 break week 12 and 30; version cuts at both, year at 20', [12, 30], [12, 30], [20]],
      ];
      for (const [name, breaks, version, year] of lov) {
        await check(`(${name})`, async () => {
          breakWeeks = breaks;
          try {
            await runBoth(name, one(version, year), defaultMarks, false);
          } finally {
            breakWeeks = [];
          }
        });
      }
    }

    // ---- (K) cost: a school with many lessons; the restore with an omsnitt (every lesson), and the restores around it
    if (want('K')) {
      for (const mode of MODES) {
        if (!modesWanted.includes(mode)) continue;
        await check(`(K ${mode}) cost of the omsnitt for a school with many cut lessons`, async () => {
          const classes = Number(process.env['CLASSES'] ?? 8);
          const s = await givenSchool(owner, `k${mode}`);
          const subjects = [s.subjectId, s.otherSubjectId];
          for (let k = 0; k < 3; k += 1) subjects.push((await owner.subject.create({ data: { schoolId: s.schoolId, name: `${MARKER}-k${mode} s${k}` } })).id);
          const groups = [{ id: s.groupId, teacher: s.teacherId }];
          for (let index = 1; index < classes; index += 1) {
            const group = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER}-k${mode} K${index}`, kind: 'CLASS', gradeLevel: 7 } });
            const teacher = await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: `K${index}`, lastName: 'Utkast', email: `k${index}-${MARKER}-k${mode}@probe.example.com` } });
            groups.push({ id: group.id, teacher: teacher.id });
          }
          const data: Array<Record<string, unknown>> = [];
          for (const [gi, g] of groups.entries()) {
            for (let slot = 0; slot < 25; slot += 1) {
              const dayOfWeek = 1 + (slot % 5);
              const hour = 8 + Math.floor(slot / 5);
              if (gi === 0 && dayOfWeek === 3 && hour === 10) continue;
              data.push({ schoolId: s.schoolId, academicYearId: s.yearId, subjectId: subjects[slot % 5], studentGroupId: g.id, teacherId: g.teacher, dayOfWeek, startTime: time(`${String(hour).padStart(2, '0')}:00`), endTime: time(`${String(hour).padStart(2, '0')}:45`) });
            }
          }
          await owner.masterLesson.createMany({ data: data as never });
          const total = await owner.masterLesson.count({ where: { schoolId: s.schoolId } });
          await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
          await svc.reach.acknowledge(s.admin);
          if (mode === 'DRAFT') await svc.drafts.switchMode('DRAFT', s.admin);
          const vWhole = await svc.versions.create(s.yearId, 'hel', s.admin);
          const ids = (await lessonsNow(s)).map((l) => l.id);
          for (const id of ids) await svc.splits.split(id, { from: MONDAYS[10]! }, s.admin);
          if (mode === 'DRAFT') await publishDraft(s);
          const vCut = await svc.versions.create(s.yearId, 'delad i vecka 10', s.admin);
          await svc.versions.restore(vWhole.id, s.admin, confirm);
          if (mode === 'DRAFT') await publishDraft(s);
          for (const id of ids) await svc.splits.split(id, { from: MONDAYS[20]! }, s.admin);
          if (mode === 'DRAFT') await publishDraft(s);
          const rowsN = await owner.calendarLesson.count({ where: { schoolId: s.schoolId } });
          console.log(`     ${mode}: ${total} lessons, ${rowsN} rows, year cut at week 20, version at week 10`);
          const measure = async (label: string, id: string) => {
            const start = Date.now();
            const { result, sent } = await statementsDuring(() => svc.versions.restore(id, s.admin, confirm));
            const outcome = mode === 'DRAFT' ? await statementsDuring(() => publishDraft(s)) : null;
            console.log(`     ${mode} ${label}: restore ${sent} statements, ${(Date.now() - start) / 1000} s total${outcome ? `; publication ${outcome.sent} statements, lost=${lostByPublish(outcome.result)} removed=${outcome.result.draft!.removed} moved=${outcome.result.draft!.moved}` : ''}; ${JSON.stringify(result.calendar ?? {})}; lessons now ${await owner.masterLesson.count({ where: { schoolId: s.schoolId } })}`);
          };
          await measure('omsnitt (version cut at 10, year at 20)', vCut.id);
          await measure('the same again (nothing to do)', vCut.id);
          await measure('join (version whole)', vWhole.id);
          await measure('cut (version halves, year whole)', vCut.id);
          await owner.school.deleteMany({ where: { id: s.schoolId } });
        });
      }
    }

    console.log(verdict.join('\n'));
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\ng655 probe finished.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
