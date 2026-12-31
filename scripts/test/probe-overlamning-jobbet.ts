/**
 * Överlämningens jobb (V2b2) mot en riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna: det jobbet skriver är det *Pröva* sa, *Ångra allt* lägger tillbaka
 * raderna, och ett avbrott eller ett stopp efter vilket steg som helst går att fortsätta.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-overlamning-jobbet.ts
 *
 * Skolan: en lärare slutar och har två klassers poster (en som huvudlärare, en som medlärare), en post ämnad för en sen lektion, en lektion utan post och en dag där efterträdaren
 * redan har lektion (krock). Kalendern är lagd, med vikarie, närvaro, inställt, annan sal och flyttade dagar på raderna.
 *
 *   (oj-a) *Pröva* och sedan jobbet: samma antal poster, lektioner och rader; inget pass före datumet har bytt lärare; varje kommande pass från datumet av en lektion som gick
 *          över har efterträdaren; lärarna får en notis var och ingen elev mer än en;
 *   (oj-b) *Ångra allt*: poster, lektioner och pass är rad för rad som före, och historiken är borta;
 *   (oj-c) ett avbrott före vilket steg som helst: FAILED, *Fortsätt* ger samma rader som utan avbrott, och notiserna går inte två gånger;
 *   (oj-d) *Stoppa* efter vilket steg som helst: STOPPED, *Fortsätt* ger samma rader;
 *   (oj-e) medan körningen går nekas publicering (båda vägarna), byte av publiceringsläge, återställning och borttagning av versionen och en andra start;
 *   (oj-f) efterträdaren inaktiveras mitt i: steget faller med en kod, och *Fortsätt* går efter att personen finns igen;
 *   (oj-g) en post ur ett annat läsår på körningens rad nekas av steget, och inget av steget sparas;
 *   (oj-h) starten nekas när något har ändrats sedan *Pröva*, när Generera räknar och för en annan skola;
 *   (oj-i) Utkast: inga pass byter lärare förrän publiceringen; efter den gäller samma regler, och *Ångra allt* plus publicering ger passen tillbaka;
 *   (oj-j) en klippt lektion som skrevs från en förläggning, ensam eller i ett blockkort, tar förläggningen med sig, så att Generera inte nekas; *Ångra allt* lägger tillbaka den;
 *   (oj-k) en lektion som lämnas för att efterträdaren är upptagen: posten går över, lektionen står kvar på den gamla läraren, och Generera lägger varken en lektion för mycket
 *          eller för lite bredvid den;
 *   (oj-l) en lektion som läggs efter ett stopp, på en post vars steg inte är skrivet, går över med posten vid *Fortsätt*, och ingen elev får mer än en notis;
 *   (oj-n) en efterträdare som ett dagsbeslut har tagit bort från ett pass sätts inte tillbaka på det av körningen; passet som då står utan någon är obesatt, och *Ångra allt*
 *          ger raderna som före;
 *   (oj-o) ett pass där efterträdaren redan stod före körningen, satt för hand, är inte körningens: *Ångra allt* lämnar det;
 *   (oj-p) lärarna byts på lektionen efter körningen (en ny huvudlärare, eller en medlärare till): *Ångra allt* lämnar de pass som annars skulle få två i samma roll, och säger det;
 *   (oj-q) ett pass som körningen lämnade utan någon och som en vikarie sedan satts på är vikariens: *Ångra allt* lämnar det;
 *   (oj-r) efterträdaren var medlärare, körningen gjordes i Utkast och publicerades, skolan går över till Direkt: *Ångra allt* ger alla kommande pass sina lärare igen;
 *   (oj-s) den som slutar var borta ur ett pass efter ett beslut om sin egen frånvaro: efter en publicering sätter *Ångra allt* inte tillbaka hen på det;
 *   (oj-t) Utkast: en lektion som utkastet gett någon annan, eller tagit bort, utan att det är publicerat är publiceringens: körningen lämnar dess pass, *Ta tillbaka* och *Ångra* ger
 *          samma svar som de orörda veckorna, före publiceringen och efter; ett pass satt för hand går som förr;
 *   (oj-u) *Ångra allt* rör inte de lämnade passen, vare sig publiceringen kommer efter ångringen eller före den;
 *   (oj-v) Utkast, pass med vikarie: efterträdaren skrivs på den som slutars plats, också där utkastet gett platsen till någon annan, och står kvar tills vikarien ångras;
 *   (oj-w) Utkast med två giltighetstider i året: varje pass bedöms efter den publicering som gäller på passets eget datum, inte på överlämningens;
 *   (oj-x) Utkast, inställda pass på borttagna lektioner: lämnade bara när publiceringen kan adoptera dem (inlagda igen på samma tid, inte parkerade och på samma veckor);
 *   (oj-y) Utkast, medläraren håller dagen och utkastet tar bort medläraren: publiceringen flyttar inte hen därifrån, så körningen gör det.
 *
 * Skolspår med slug `probe-overlamning-jobbet-*` som tas bort.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { HttpException, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { throwError } from 'rxjs';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { movedFromAfter } from '../../src/calendar/moved-from';
import { CoverService } from '../../src/cover/cover.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { isoWeekNumber } from '../../src/calendar/lesson-recurrence';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TeacherHandoverJobService, type HandoverRunView } from '../../src/teacher-handover/teacher-handover.job';
import { TeacherHandoverService } from '../../src/teacher-handover/teacher-handover.service';
import { TeacherHandoverSweep } from '../../src/teacher-handover/teacher-handover.sweep';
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

const MARKER = 'probe-overlamning-jobbet';
const YEAR_START = '2096-08-13'; // a Monday
const YEAR_END = '2097-06-11';
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const iso = (value: Date) => value.toISOString().slice(0, 10);
const plusDays = (value: string, days: number) => iso(new Date(day(value).getTime() + days * 86_400_000));
const weekdayOf = (value: string) => day(value).getUTCDay() || 7;
const MONDAYS = Array.from({ length: 43 }, (_unused, week) => plusDays(YEAR_START, week * 7));
const mondayOfDate = (value: string) => plusDays(value, 1 - weekdayOf(value));

let seed = Number(process.env['SEED'] ?? 20261228);
const random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;

const notificationsOff = { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService;

interface School {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  leaving: string;
  successor: string;
  other: string;
  pupils: string[];
  /** The posts that are the leaving teacher's: the two 7A ones and the 7B one where they are the co-teacher. */
  posts: string[];
  otherYearPost: string;
  date: string;
}

async function givenSchool(owner: Owner, suffix: string, date: string): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Jobb', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const leaving = await person('Slutar', 'TEACHER');
  const successor = await person('Tar', 'TEACHER');
  const other = await person('Tredje', 'TEACHER');
  const year = await owner.academicYear.create({ data: { schoolId: school.id, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
  const lastYear = await owner.academicYear.create({ data: { schoolId: school.id, name: `${slug} förra`, startDate: day('2095-08-13'), endDate: day('2096-06-11'), gradeNumbering: 'NIOARIG', isActive: false } });
  const group = async (name: string, yearId: string) => owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: yearId, name: `${slug} ${name}`, kind: 'CLASS', gradeLevel: 7 } });
  const a = await group('7A', year.id);
  const b = await group('7B', year.id);
  const old = await group('6A', lastYear.id);
  const pupils = [(await person('Elev1', 'STUDENT', { studentGroupId: a.id })).id, (await person('Elev2', 'STUDENT', { studentGroupId: b.id })).id];
  const subject = async (name: string) => owner.subject.create({ data: { schoolId: school.id, name: `${slug} ${name}` } });
  const matte = await subject('matte');
  const no = await subject('NO');
  const sv = await subject('svenska');
  const room = async (name: string) => owner.room.create({ data: { schoolId: school.id, name: `${slug} ${name}`, capacity: 30 } });
  const rooms = [await room('sal 1'), await room('sal 2'), await room('sal 3')];

  const post = async (yearId: string, groupId: string, subjectId: string, teacherId: string, coTeacherId: string | null) =>
    (await owner.teachingRequirement.create({ data: { schoolId: school.id, academicYearId: yearId, studentGroupId: groupId, subjectId, teacherId, coTeacherId, lessonsPerWeek: 2, minutesPerLesson: 60 } })).id;
  const posts = [await post(year.id, a.id, matte.id, leaving.id, null), await post(year.id, a.id, sv.id, leaving.id, null), await post(year.id, b.id, no.id, other.id, leaving.id)];
  await post(year.id, b.id, matte.id, successor.id, null);
  const otherYearPost = await post(lastYear.id, old.id, matte.id, leaving.id, null);

  const lesson = (groupId: string, subjectId: string, teacherId: string, coTeacherId: string | null, roomIndex: number, dayOfWeek: number, start: string, window: { startDate?: string; endDate?: string; recurrence?: 'ODD_WEEKS' } = {}) =>
    owner.masterLesson.create({
      data: {
        schoolId: school.id,
        academicYearId: year.id,
        subjectId,
        studentGroupId: groupId,
        teacherId,
        coTeacherId,
        roomId: rooms[roomIndex]!.id,
        dayOfWeek,
        startTime: time(start),
        endTime: time(`${String(Number(start.slice(0, 2)) + 1).padStart(2, '0')}:${start.slice(3)}`),
        recurrence: window.recurrence ?? 'ALL_WEEKS',
        startDate: window.startDate ? day(window.startDate) : null,
        endDate: window.endDate ? day(window.endDate) : null,
      },
    });
  // 7A matte twice, one of them from a week (some before the date, some after it); 7A svenska; 7B NO where the leaving teacher is the co-teacher; a lesson of theirs without a post.
  const laid = await lesson(a.id, matte.id, leaving.id, null, 0, 1, '08:00');
  await owner.masterLesson.update({ where: { id: laid.id }, data: { isGenerated: true } });
  await lesson(a.id, matte.id, leaving.id, null, 0, 3, '08:00', { startDate: MONDAYS[pick([1, 4])]! });
  await lesson(a.id, sv.id, leaving.id, null, 0, 2, '10:00', { recurrence: 'ODD_WEEKS' });
  await lesson(b.id, no.id, other.id, leaving.id, 1, 4, '10:00');
  await lesson(a.id, no.id, leaving.id, null, 0, 5, '13:00');
  // The successor already teaches on Friday at 13:00: the lesson without a post clashes and stays.
  await lesson(b.id, matte.id, successor.id, null, 2, 5, '13:00');

  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' },
    leaving: leaving.id,
    successor: successor.id,
    other: other.id,
    pupils,
    posts,
    otherYearPost,
    date,
  };
}

async function main(): Promise<void> {
  Logger.overrideLogger(['error']);
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const notifications = new NotificationsService(api, notificationsOff);
  const calendar = new CalendarService(api);
  const versions = new ScheduleVersionsService(api, notifications);
  const masters = new MasterLessonsService(api, realtime, notifications);
  const splits = new LessonSplitService(api, realtime, masters);
  const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
  const publications = new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
  const drafts = new DraftService(api, calendar, versions, realtime);
  const reach = new DirectReachService(api);
  const handovers = new TeacherHandoverService(api, masters);
  const jobs = new TeacherHandoverJobService(api, handovers, masters, splits, versions, notifications, new TeacherHandoverSweep(api));
  /** What Generera last sent the engine: the stub keeps it and answers nothing. */
  let sent: { requirements: { lessonsPerWeek: number }[] } | null = null;
  const proxy = new OptimizationProxyService(
    api,
    {
      post: (_url: string, body: typeof sent) => {
        sent = body;
        return throwError(() => new Error('engine stub'));
      },
      get: () => throwError(() => new Error('engine stub')),
    } as never,
    { getOrThrow: () => ({ baseUrl: 'http://engine.invalid', apiKey: 'k'.repeat(32), timeoutMs: 1 }) } as never,
    masters,
  );

  /** Generera's read of the year, up to the engine (a refusal is answered without asking it): how many lessons a week it asks the engine to lay. */
  const generate = async (s: School, what: string): Promise<number> => {
    sent = null;
    const answer = await proxy.triggerScheduling(s.yearId, s.admin).then(
      (value: unknown) => JSON.stringify(value),
      (error: { response?: { code?: string } }) => error.response?.code,
    );
    assert.equal(answer, 'ENGINE_UNAVAILABLE', `${what}: Generera did not reach the engine: ${answer}`);
    return sent!.requirements.reduce((sum, requirement) => sum + requirement.lessonsPerWeek, 0);
  };

  /** What a check does before a step of the run is written: crash, stop, or ask another writer. */
  let hook: ((index: number, runId: string) => Promise<void>) | null = null;
  const internals = jobs as unknown as { step: (flight: { run: { runId: string } }, index: number, write: unknown) => Promise<void> };
  const original = internals.step.bind(jobs);
  internals.step = async (flight, index, write) => {
    if (hook) await hook(index, flight.run.runId);
    await original(flight, index, write);
  };

  const sweepSchools = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };

  const codeOf = (error: unknown): string | undefined => (error instanceof HttpException ? ((error.getResponse() as { code?: string }).code ?? String(error.getStatus())) : undefined);
  const refused = async (label: string, code: string, body: () => Promise<unknown>) => {
    await assert.rejects(body, (error: unknown) => {
      assert.equal(codeOf(error), code, `${label}: ${error instanceof Error ? error.message : String(error)}`);
      return true;
    });
  };

  const settled = async (s: School): Promise<HandoverRunView> => {
    for (let waited = 0; jobs.running.length > 0; waited += 1) {
      assert.ok(waited < 3000, 'the run did not end in 60 s');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { run } = await jobs.latest(s.yearId, s.admin);
    assert.ok(run, 'the year has no run');
    return run;
  };

  const layOut = async (s: School) => void (await publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin));

  const rowsOf = async (s: School) => {
    const rows = await owner.calendarLesson.findMany({
      where: { schoolId: s.schoolId },
      select: { id: true, date: true, startsAt: true, status: true, roomId: true, masterLessonId: true, teachers: { select: { role: true, teacherId: true } }, attendanceRecords: { select: { id: true } } },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      date: iso(row.date),
      starts: row.startsAt.toISOString().slice(11, 16),
      status: row.status,
      roomId: row.roomId,
      lesson: row.masterLessonId,
      teachers: row.teachers.map((teacher) => `${teacher.role}:${teacher.teacherId}`).sort().join(','),
      held: row.attendanceRecords.length > 0,
      substitute: row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'),
    }));
  };
  type Row = Awaited<ReturnType<typeof rowsOf>>[number];

  /** The posts, the lessons and the dated rows as text: what a run changes and *Ångra allt* puts back. */
  const stateOf = async (s: School) => {
    const posts = await owner.teachingRequirement.findMany({
      where: { schoolId: s.schoolId },
      select: { id: true, teacherId: true, coTeacherId: true, lessonsPerWeek: true, shares: { select: { teacherId: true, lessons: true, minutes: true } } },
      orderBy: { id: 'asc' },
    });
    const lessons = await owner.masterLesson.findMany({
      where: { schoolId: s.schoolId },
      select: { id: true, teacherId: true, coTeacherId: true, dayOfWeek: true, startTime: true, endTime: true, roomId: true, startDate: true, endDate: true, recurrence: true, isLocked: true, isGenerated: true },
      orderBy: { id: 'asc' },
    });
    const history = await owner.teacherHandoverPost.count({ where: { schoolId: s.schoolId } });
    return JSON.stringify({ posts, lessons, rows: await rowsOf(s), history });
  };

  /** A lesson moved to another day of its week, as a klasslärare's published change leaves it. */
  const moveRow = async (s: School, row: { id: string; date: string }, to: string, groupId: string) => {
    const startsAt = new Date(`${to}T12:00:00.000Z`);
    const at = { startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) };
    await owner.calendarLesson.update({ where: { id: row.id }, data: { date: day(to), ...at, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), at) } });
    await owner.classTeacherChange.create({
      data: {
        schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
        date: day(row.date), targetDate: day(to), targetStart: time('12:00'), targetEnd: time('13:00'), baseVersion: 'x', baseSnapshot: {}, publishedAt: new Date(),
      },
    });
  };

  /** What the days leave on a calendar. The moves stay in their week and out of the weeks around the date, so that the cut does not take them (the spread probe, om-e and om-f). */
  const mark = async (s: School) => {
    const named = await owner.calendarLesson.findMany({ where: { schoolId: s.schoolId }, select: { id: true, studentGroupId: true, studentGroup: { select: { name: true } }, subject: { select: { name: true } } } });
    const groupOf = new Map(named.map((row) => [row.id, row.studentGroupId]));
    // In an order the ids have no say in, so that two schools of one seed are marked alike.
    const nameOf = new Map(named.map((row) => [row.id, `${row.studentGroup.name.split(' ').at(-1)}|${row.subject.name.split(' ').at(-1)}`]));
    const rows = (await rowsOf(s)).sort((x, y) => `${x.date}|${x.starts}|${nameOf.get(x.id)}`.localeCompare(`${y.date}|${y.starts}|${nameOf.get(y.id)}`));
    const busyWeek = mondayOfDate(s.date);
    const moved = new Set<string>();
    for (const row of rows) {
      const draw = random();
      if (draw < 0.05) {
        await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'LEAD' } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: s.other, role: 'SUBSTITUTE' } }).catch(() => undefined);
      } else if (draw < 0.09) {
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, studentId: s.pupils[0]!, status: 'PRESENT' } });
      } else if (draw < 0.13) {
        await owner.calendarLesson.update({ where: { id: row.id }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
      } else if (draw < 0.17 && Math.abs(day(mondayOfDate(row.date)).getTime() - day(busyWeek).getTime()) > 7 * 86_400_000) {
        await moveRow(s, row, plusDays(mondayOfDate(row.date), pick([0, 1, 2, 3, 4].filter((offset) => offset !== weekdayOf(row.date) - 1))), groupOf.get(row.id)!);
        moved.add(row.id);
      }
    }
    return moved;
  };

  const startBody = async (s: School) => {
    const body = { academicYearId: s.yearId, fromTeacherId: s.leaving, toTeacherId: s.successor, fromDate: s.date };
    const preview = await handovers.preview(body, s.admin);
    return { preview, body: { ...body, hash: preview.hash } };
  };

  const prepare = async (suffix: string, date: string, mode: 'DIRECT' | 'DRAFT' = 'DIRECT') => {
    const s = await givenSchool(owner, suffix, date);
    await layOut(s);
    await reach.acknowledge(s.admin);
    if (mode === 'DRAFT') await drafts.switchMode('DRAFT', s.admin);
    const moved = await mark(s);
    return { s, moved };
  };

  /** The rows before the date as they were; the unheld, unmoved scheduled rows from the date of a lesson that goes have the successor in the leaving teacher's place. */
  const judge = (s: School, moved: ReadonlySet<string>, was: readonly Row[], is: readonly Row[], what: string) => {
    const now = new Map(is.map((row) => [row.id, row]));
    const clashing = was.filter((row) => row.date >= s.date && row.teachers.includes(s.leaving) && weekdayOf(row.date) === 5 && !moved.has(row.id)).length;
    for (const row of was) {
      const after = now.get(row.id);
      if (row.date < s.date) {
        assert.equal(after?.teachers, row.teachers, `${what}: the row of ${row.date}, before ${s.date}, has other teachers or is gone`);
        continue;
      }
      // A row moved by hand may be taken by the publication of a changed lesson, as at a teacher change by hand (the spread probe says the same).
      if (!after && moved.has(row.id)) continue;
      assert.ok(after, `${what}: the row of ${row.date} is gone`);
      // A vikarie with the leaving teacher gone from the row stands in for them, and it stays. One beside them stands in for somebody else: they are swapped as on any row.
      if (row.substitute && !row.teachers.includes(s.leaving)) assert.equal(after.teachers, row.teachers, `${what}: the row of ${row.date}, which a vikarie holds, has other teachers`);
      if (moved.has(row.id) || row.held || row.status !== 'SCHEDULED' || !row.teachers.includes(s.leaving)) continue;
      // The lesson without a post on Fridays clashes with the successor's own and stays.
      if (weekdayOf(row.date) === 5) {
        assert.equal(after.teachers, row.teachers, `${what}: the clashing row of ${row.date} has other teachers`);
        continue;
      }
      assert.ok(after.teachers.includes(s.successor), `${what}: the row of ${row.date} has not got the successor: ${after.teachers}`);
      assert.ok(!after.teachers.includes(s.leaving), `${what}: the row of ${row.date} still has the leaving teacher`);
    }
    return clashing;
  };

  /** The notices of the handover: by person and direction. */
  const noticesOf = async (s: School, runId: string) => {
    const rows = await owner.notification.findMany({ where: { schoolId: s.schoolId }, select: { userId: true, type: true, meta: true } });
    return rows.filter((row) => (row.meta as { handoverId?: string }).handoverId === runId);
  };
  const familyNoticesSince = async (s: School, since: Date) =>
    owner.notification.groupBy({ by: ['userId'], where: { schoolId: s.schoolId, userId: { in: s.pupils }, type: 'SCHEDULE_CHANGED', createdAt: { gt: since } }, _count: true });

  const boardRealtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined, notifyLessonsChanged: async () => undefined, notifyCoverBoardChanged: () => undefined } as unknown as RealtimeService;
  const calendarLessons = new CalendarLessonsService(api, boardRealtime, notifications);
  const cover = new CoverService(api, boardRealtime, notifications, calendarLessons);

  const DATE = plusDays(MONDAYS[12]!, 2);
  await sweepSchools();
  try {
    await check('(oj-a, oj-b, oj-e) the job writes what the preview said, refuses the other writers while it runs, and Ångra allt puts it all back', async () => {
      const { s, moved } = await prepare('a', DATE);
      const before = await stateOf(s);
      const was = await rowsOf(s);
      const { preview, body } = await startBody(s);
      assert.equal(preview.canRun, true);
      let asked = 0;
      hook = async (index, runId) => {
        if (index !== 0 || asked > 0) return;
        asked += 1;
        const versionId = (await owner.teacherHandover.findUniqueOrThrow({ where: { id: runId }, select: { versionId: true } })).versionId!;
        await refused('publish', 'TEACHER_HANDOVER_ACTIVE', () => publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin));
        await refused('legacy publish', 'TEACHER_HANDOVER_ACTIVE', () => publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin));
        await refused('switch mode', 'TEACHER_HANDOVER_ACTIVE', () => drafts.switchMode('DRAFT', s.admin));
        await refused('restore', 'TEACHER_HANDOVER_ACTIVE', () => versions.restore(versionId, s.admin));
        await refused('remove version', 'TEACHER_HANDOVER_ACTIVE', () => versions.remove(versionId, s.admin));
        await refused('a second start', 'TEACHER_HANDOVER_ACTIVE', () => jobs.start(body, s.admin));
      };
      const since = new Date();
      const { runId } = await jobs.start(body, s.admin);
      const run = await settled(s);
      hook = null;
      assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
      assert.equal(asked, 1, 'the other writers were not asked');
      assert.equal(run.done, run.total);
      assert.equal(run.written.posts, preview.summary.posts);
      assert.equal(run.written.lessons, preview.summary.lessonsGoing, 'the lessons written are those the preview said go');
      const expected = preview.calendar.takenOver + preview.calendar.becomesOrdinary + preview.calendar.cancelled + preview.calendar.manual;
      assert.equal(run.written.rows, expected, `the preview said ${expected} rows and the job wrote ${run.written.rows}: ${JSON.stringify(preview.calendar)}`);
      assert.ok(run.versionId, 'the run saved no version');
      // A lesson the run cuts is the school's from then on, both halves, also where the machine had laid it: *Håll resten* holds and lets go only the machine's own, so it never judges a half.
      const cut = await owner.teacherHandoverItem.findMany({ where: { handoverId: runId, kind: 'LESSON', newRefId: { not: null } }, select: { refId: true, newRefId: true } });
      assert.ok(cut.length > 0, 'the run cut no lesson');
      const halves = await owner.masterLesson.findMany({ where: { id: { in: cut.flatMap((row) => [row.refId, row.newRefId!]) } }, select: { isGenerated: true } });
      assert.equal(halves.length, cut.length * 2);
      assert.ok(halves.every((half) => !half.isGenerated), 'a half of a cut lesson is still the machine\'s');
      const clashing = judge(s, moved, was, await rowsOf(s), '(oj-a)');
      assert.ok(clashing > 0, 'the school has no clashing row');
      const post = await owner.teachingRequirement.findMany({ where: { id: { in: s.posts } }, select: { teacherId: true, coTeacherId: true } });
      for (const row of post) assert.ok(row.teacherId === s.successor || row.coTeacherId === s.successor, 'a post of the leaving teacher has not the successor');
      const teacherNotices = (await noticesOf(s, runId)).map((row) => row.userId).sort();
      assert.deepEqual(teacherNotices, [s.leaving, s.successor].sort(), 'one notice to each of the two teachers');
      assert.deepEqual((await familyNoticesSince(s, since)).map((entry) => entry._count), [1, 1], 'each pupil is told once');

      await jobs.undo(runId, s.admin);
      const undone = await settled(s);
      assert.equal(undone.status, 'UNDONE', `${undone.errorCode} ${JSON.stringify(undone.errorParams)}`);
      // What the run left with the leaving teacher is back where it started and is not said again: under Ångra allt the list is what could not be put back.
      assert.deepEqual([undone.leftList, undone.leftCount], ['UNDO', 0], `Ångra allt left something behind: ${JSON.stringify(undone.left)}`);
      assert.ok(run.leftCount > 0 && run.leftList === 'HANDOVER', 'the school has nothing the run leaves');
      assert.equal(await stateOf(s), before, '(oj-b) Ångra allt did not put it back');
      assert.equal((await noticesOf(s, runId)).length, 4, 'one notice a teacher for each direction');
      await refused('undo again', 'TEACHER_HANDOVER_NOT_UNDOABLE', () => jobs.undo(runId, s.admin));
    });

    /** The same school, handed over without a disturbance: what every interrupted or stopped run has to come to. */
    const clean = async (suffix: string) => {
      const start = seed;
      const { s } = await prepare(suffix, DATE);
      const { body } = await startBody(s);
      await jobs.start(body, s.admin);
      const run = await settled(s);
      assert.equal(run.status, 'DONE', `${run.errorCode}`);
      return { seed: start, total: run.total, rows: run.written.rows, state: await comparable(s) };
    };
    /** The state with the ids of this school replaced by what they name, so that two schools of the same seed can be compared. */
    async function comparable(s: School): Promise<string> {
      const names = new Map((await owner.user.findMany({ where: { schoolId: s.schoolId }, select: { id: true, firstName: true } })).map((user) => [user.id, user.firstName]));
      const lessons = await owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, select: { teacherId: true, coTeacherId: true, dayOfWeek: true, startTime: true, startDate: true, endDate: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } } });
      const posts = await owner.teachingRequirement.findMany({ where: { schoolId: s.schoolId }, select: { teacherId: true, coTeacherId: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } } });
      const rows = await rowsOf(s);
      const short = (value: string) => value.replace(new RegExp(`${MARKER}-[a-z0-9-]+ `), '');
      return JSON.stringify({
        lessons: lessons.map((row) => `${short(row.studentGroup.name)}|${short(row.subject.name)}|${row.dayOfWeek}|${row.startTime.toISOString()}|${row.startDate?.toISOString() ?? ''}|${row.endDate?.toISOString() ?? ''}|${names.get(row.teacherId ?? '') ?? ''}|${names.get(row.coTeacherId ?? '') ?? ''}`).sort(),
        posts: posts.map((row) => `${short(row.studentGroup.name)}|${short(row.subject.name)}|${names.get(row.teacherId ?? '') ?? ''}|${names.get(row.coTeacherId ?? '') ?? ''}`).sort(),
        rows: rows.map((row) => `${row.date}|${row.starts}|${row.status}|${row.teachers.split(',').map((part) => `${part.split(':')[0]}:${names.get(part.split(':')[1] ?? '') ?? ''}`).sort().join('+')}`).sort(),
      });
    }

    /** What one school has that the other has not, by kind: short enough to read. */
    const differences = (actual: string, expected: string, what: string) => {
      const a = JSON.parse(actual) as Record<string, string[]>;
      const b = JSON.parse(expected) as Record<string, string[]>;
      for (const kind of Object.keys(b)) {
        const extra = a[kind]!.filter((line) => !b[kind]!.includes(line));
        const missing = b[kind]!.filter((line) => !a[kind]!.includes(line));
        assert.ok(a[kind]!.length === b[kind]!.length && extra.length === 0 && missing.length === 0, `${what}: ${kind}: ${a[kind]!.length} for ${b[kind]!.length}, extra ${JSON.stringify(extra.slice(0, 4))}, missing ${JSON.stringify(missing.slice(0, 4))}`);
      }
    };

    const writtenItems = (runId: string) => owner.teacherHandoverItem.count({ where: { handoverId: runId, kind: { in: ['POST', 'LESSON', 'CALENDAR_ROW'] } } });

    const disturbed = async (suffix: string, at: number, how: 'crash' | 'stop', expected: { seed: number; state: string; rows: number }) => {
      seed = expected.seed;
      const { s } = await prepare(suffix, DATE);
      const { body } = await startBody(s);
      let done = false;
      hook = async (index, runId) => {
        if (index !== at || done) return;
        done = true;
        if (how === 'stop') await jobs.stop(runId, s.admin);
        else throw new Error('the process went away');
      };
      const since = new Date();
      const { runId } = await jobs.start(body, s.admin);
      let run = await settled(s);
      hook = null;
      const before = await writtenItems(runId);
      if (how === 'crash') {
        assert.equal(run.status, 'FAILED', `step ${at}: ${run.status}`);
        assert.equal(run.errorCode, 'TEACHER_HANDOVER_FAILED');
      } else {
        // The step that was about to be written finishes: a stop at the last step is the end of the run.
        assert.equal(run.status, at === run.total - 1 ? 'DONE' : 'STOPPED', `step ${at}: ${run.status}`);
      }
      if (run.status !== 'DONE') {
        assert.equal(run.canContinue, true);
        await jobs.continueRun(runId, s.admin);
        run = await settled(s);
      }
      assert.equal(run.status, 'DONE', `${how} at ${at}: ${run.errorCode} ${JSON.stringify(run.errorParams)}`);
      // A notice a teacher for each ending that had written something the last notice did not cover: the first one, and the rest after Fortsätt.
      const written = await writtenItems(runId);
      const endings = (before > 0 ? 1 : 0) + (written > before ? 1 : 0);
      assert.equal(run.written.rows, expected.rows, `${how} at ${at}: ${run.written.rows} rows, ${expected.rows} without`);
      differences(await comparable(s), expected.state, `${how} at ${at}`);
      assert.deepEqual((await familyNoticesSince(s, since)).map((entry) => entry._count), [1, 1], `${how} at ${at}: each pupil is told once, also across Fortsätt`);
      assert.equal((await noticesOf(s, runId)).length, 2 * endings, `${how} at ${at}: a notice a teacher for each ending that wrote something new`);
    };

    await check('(oj-c) a crash before any step, continued, comes to the same rows as a run without it', async () => {
      const expected = await clean('c');
      for (let at = 0; at < expected.total; at += 1) await disturbed(`c-${at}`, at, 'crash', expected);
    });

    await check('(oj-d) Stoppa at any step, continued, comes to the same rows', async () => {
      const expected = await clean('d');
      for (let at = 0; at < expected.total; at += 1) await disturbed(`d-${at}`, at, 'stop', expected);
    });

    await check('(oj-f) the successor deactivated mid-run stops the step with a code; reactivated, Fortsätt goes on', async () => {
      const { s } = await prepare('f', DATE);
      const { body } = await startBody(s);
      hook = async (index) => {
        if (index === 1) await owner.user.update({ where: { id: s.successor }, data: { isActive: false, deactivatedAt: new Date() } });
      };
      const { runId } = await jobs.start(body, s.admin);
      let run = await settled(s);
      hook = null;
      assert.equal(run.status, 'FAILED');
      assert.equal(run.errorCode, 'TEACHER_HANDOVER_PERSON_GONE', JSON.stringify(run.errorParams));
      assert.equal(run.errorParams?.['who'], 'TO');
      assert.equal(run.done, 1, 'the step before it stands, the failing one is not saved');
      await owner.user.update({ where: { id: s.successor }, data: { isActive: true, deactivatedAt: null } });
      await jobs.continueRun(runId, s.admin);
      run = await settled(s);
      assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
    });

    await check('(oj-g) a post of another year on the run row is refused by the step, and nothing of it is saved', async () => {
      const { s } = await prepare('g', DATE);
      const { body } = await startBody(s);
      hook = async (index) => {
        if (index === 0) throw new Error('the process went away');
      };
      const { runId } = await jobs.start(body, s.admin);
      await settled(s);
      hook = null;
      const row = await owner.teacherHandover.findUniqueOrThrow({ where: { id: runId }, select: { selection: true } });
      const selection = row.selection as unknown as { groups: { posts: string[]; lessons: string[] }[]; hand: boolean };
      selection.groups[0]!.posts.push(s.otherYearPost);
      await owner.teacherHandover.update({ where: { id: runId }, data: { selection: selection as never } });
      const before = await stateOf(s);
      await jobs.continueRun(runId, s.admin);
      const run = await settled(s);
      assert.equal(run.status, 'FAILED');
      assert.equal(run.errorCode, 'TEACHER_HANDOVER_OTHER_YEAR');
      assert.equal(await stateOf(s), before, 'a refused step wrote something');
    });

    await check('(oj-h) the start refuses a changed answer and a running Generera, and another school sees nothing', async () => {
      const { s } = await prepare('h', DATE);
      const { body } = await startBody(s);
      const job = await owner.optimizationJob.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, status: 'RUNNING', leaseUntil: new Date(Date.now() + 600_000) } });
      await refused('Generera running', 'TEACHER_HANDOVER_GENERATE_RUNNING', () => jobs.start(body, s.admin));
      await owner.optimizationJob.delete({ where: { id: job.id } });
      await owner.teachingRequirement.update({ where: { id: s.posts[0]! }, data: { teacherId: s.other } });
      await refused('changed since the preview', 'TEACHER_HANDOVER_CHANGED', () => jobs.start(body, s.admin));
      assert.equal(await owner.teacherHandover.count({ where: { schoolId: s.schoolId } }), 0, 'a refused start left a run');

      const { s: stranger } = await prepare('h2', DATE);
      await refused('another school', 'ACADEMIC_YEAR_NOT_FOUND', () => jobs.start(body, stranger.admin));
      const { body: again } = await startBody(s);
      const { runId } = await jobs.start(again, s.admin);
      await settled(s);
      assert.deepEqual(await jobs.latest(s.yearId, stranger.admin), { run: null, earlier: [], earlierMore: false });
      await refused('another school stops', 'TEACHER_HANDOVER_NOT_FOUND', () => jobs.stop(runId, stranger.admin));
      await refused('another school undoes', 'TEACHER_HANDOVER_NOT_FOUND', () => jobs.undo(runId, stranger.admin));
      await refused('another school continues', 'TEACHER_HANDOVER_NOT_FOUND', () => jobs.continueRun(runId, stranger.admin));
    });

    await check('(oj-i) Utkast: no row changes until the publication, and Ångra allt plus a publication puts the rows back', async () => {
      const { s, moved } = await prepare('i', DATE, 'DRAFT');
      // The successor is given a lesson at the hour of the first svenska lesson after the date: the publication puts them on that row all the same, and Pröva says so.
      const svenska = await owner.teachingRequirement.findUniqueOrThrow({ where: { id: s.posts[1]! } });
      const target = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, subjectId: svenska.subjectId, date: { gt: day(s.date) } }, orderBy: { date: 'asc' } });
      const otherClass = await owner.studentGroup.findFirstOrThrow({ where: { academicYearId: s.yearId, id: { not: target.studentGroupId } } });
      const busy = await owner.calendarLesson.create({ data: { schoolId: s.schoolId, date: target.date, startsAt: target.startsAt, endsAt: target.endsAt, subjectId: target.subjectId, studentGroupId: otherClass.id, status: 'SCHEDULED' } });
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: busy.id, teacherId: s.successor, role: 'LEAD' } });
      // A publication of its own first, so that what it lays without any handover (a day a lesson was moved from) is part of the start.
      await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
      const was = await rowsOf(s);
      const before = was.map((row) => `${row.id}|${row.teachers}`);
      const { preview, body } = await startBody(s);
      assert.ok(preview.calendar.busyRows.some((row) => row.date === iso(target.date)), '(oj-i) the row the successor is busy at is not listed');
      assert.ok(preview.notes.some((note) => note.code === 'DRAFT_BUSY_ROWS_FOLLOW_PUBLISH'), '(oj-i) Pröva does not say that the publication gives the successor busy rows all the same');
      const { runId } = await jobs.start(body, s.admin);
      const run = await settled(s);
      assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
      // Only the rows a vikarie holds, which no publication writes the teachers of, are written by the run.
      const plain = (rows: readonly Row[]) => rows.filter((row) => !row.substitute).map((row) => `${row.id}|${row.teachers}`);
      assert.deepEqual(plain(await rowsOf(s)), plain(was), 'Utkast writes no other row before the publication');
      await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
      judge(s, moved, was, await rowsOf(s), '(oj-i)');
      assert.equal((await rowsOf(s)).find((row) => row.id === target.id)?.teachers, `LEAD:${s.successor}`, '(oj-i) the busy row did not follow the publication');
      await jobs.undo(runId, s.admin);
      const undone = await settled(s);
      assert.equal(undone.status, 'UNDONE', `${undone.errorCode}`);
      assert.equal(undone.publishedSince, 'DRAFT');
      // The publication after the run gave the successor the rows, and the undo does not write them: the read says that the calendar is behind, until the next publication.
      assert.equal(undone.calendarBehind, true, '(oj-i) the calendar has the successor after the undo and the read does not say it');
      await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
      assert.equal((await jobs.latest(s.yearId, s.admin)).run!.calendarBehind, false, '(oj-i) the read still says the calendar is behind after the publication');
      const back = await rowsOf(s);
      const then = new Map(was.map((row) => [row.id, row]));
      const now = new Map(back.map((row) => [row.id, row]));
      for (const row of was) {
        if (!now.has(row.id) && moved.has(row.id)) continue;
        assert.equal(now.get(row.id)?.teachers, row.teachers, `(oj-i) the row of ${row.date} has other teachers than before, or is gone (moved ${moved.has(row.id)})`);
      }
      // What the publications lay again where a moved row was taken has no successor on it.
      for (const row of back) if (!then.has(row.id)) assert.ok(!row.teachers.includes(s.successor) || row.lesson === null, `(oj-i) a row laid on ${row.date} has the successor`);
    });
    await check('(oj-j) a lesson written from a förläggning that the run cuts takes the förläggning with it, so Generera is not refused; Ångra allt lays it back', async () => {
      const s = await givenSchool(owner, 'j', DATE);
      // The matte post asks one lesson, written from a förläggning on Monday; and a block of spanska (the leaving teacher's) and tyska, written from the block's förläggning on Thursday.
      const matte = s.posts[0]!;
      await owner.teachingRequirement.update({ where: { id: matte }, data: { lessonsPerWeek: 1 } });
      await owner.masterLesson.deleteMany({ where: { academicYearId: s.yearId, startDate: { not: null } } });
      const written = await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.yearId, isGenerated: true } });
      await owner.masterLesson.update({ where: { id: written.id }, data: { isLocked: true, fromPlacement: true } });
      await owner.teachingRequirementPlacement.create({ data: { schoolId: s.schoolId, requirementId: matte, dayOfWeek: 1, startTime: time('08:00'), minutes: 60, roomId: written.roomId, recurrence: 'ALL_WEEKS' } });
      const block = await owner.teachingBlock.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: `${MARKER} språk` } });
      const rooms = await owner.room.findMany({ where: { schoolId: s.schoolId }, orderBy: { name: 'asc' } });
      const card: { requirementId: string; roomId: string }[] = [];
      // Two classes in the block: 7A has spanska, 7B tyska, in the same hour.
      const otherClass = (await owner.studentGroup.findFirstOrThrow({ where: { academicYearId: s.yearId, id: { not: written.studentGroupId } } })).id;
      for (const [name, teacherId, room, groupId] of [['spanska', s.leaving, rooms[1]!, written.studentGroupId], ['tyska', s.other, rooms[2]!, otherClass]] as const) {
        const subject = await owner.subject.create({ data: { schoolId: s.schoolId, name: `${MARKER}-j ${name}` } });
        const post = await owner.teachingRequirement.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: groupId, subjectId: subject.id, teacherId, lessonsPerWeek: 1, minutesPerLesson: 60, blockId: block.id } });
        await owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: subject.id, studentGroupId: groupId, teacherId, roomId: room.id, dayOfWeek: 4, startTime: time('13:00'), endTime: time('14:00'), isLocked: true, isGenerated: true, fromPlacement: true } });
        card.push({ requirementId: post.id, roomId: room.id });
      }
      await owner.teachingBlockPlacement.create({
        data: { schoolId: s.schoolId, academicYearId: s.yearId, blockId: block.id, dayOfWeek: 4, startTime: time('13:00'), minutes: 60, rooms: { create: card.map((row) => ({ school: { connect: { id: s.schoolId } }, requirement: { connect: { id_schoolId: { id: row.requirementId, schoolId: s.schoolId } } }, room: { connect: { id_schoolId: { id: row.roomId, schoolId: s.schoolId } } } })) } },
      });
      await layOut(s);
      await reach.acknowledge(s.admin);

      const placements = async () =>
        JSON.stringify({
          rows: await owner.teachingRequirementPlacement.findMany({ where: { schoolId: s.schoolId }, select: { id: true, requirementId: true, dayOfWeek: true, startTime: true, minutes: true, roomId: true, recurrence: true, teacherId: true }, orderBy: { id: 'asc' } }),
          cards: await owner.teachingBlockPlacement.findMany({ where: { schoolId: s.schoolId }, select: { id: true, blockId: true, dayOfWeek: true, startTime: true, minutes: true, recurrence: true, rooms: { select: { id: true, requirementId: true, roomId: true }, orderBy: { id: 'asc' } } }, orderBy: { id: 'asc' } }),
          lessons: await owner.masterLesson.findMany({ where: { schoolId: s.schoolId }, select: { id: true, startDate: true, endDate: true, isGenerated: true, fromPlacement: true, isLocked: true, teacherId: true }, orderBy: { id: 'asc' } }),
        });
      const asked = await generate(s, '(oj-j) before');
      const before = await placements();
      const { body } = await startBody(s);
      const { runId } = await jobs.start(body, s.admin);
      const run = await settled(s);
      assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
      assert.equal(await owner.teachingRequirementPlacement.count({ where: { schoolId: s.schoolId } }), 0, 'the förläggning of the cut lesson stands');
      assert.equal(await owner.teachingBlockPlacement.count({ where: { schoolId: s.schoolId } }), 0, 'the förläggning of the cut card stands');
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId, fromPlacement: true } }), 0, 'a half of a cut lesson is still written from a förläggning');
      // Before, the engine lays the two förlagda lessons at their pinned times; after, their halves are the school's own and answer the posts themselves, each lesson once.
      assert.equal(await generate(s, '(oj-j) after the run'), asked - 2, '(oj-j) after the run Generera asks for a lesson too many or too few beside the halves');
      await jobs.undo(runId, s.admin);
      const undone = await settled(s);
      assert.equal(undone.status, 'UNDONE', `${undone.errorCode} ${JSON.stringify(undone.errorParams)}`);
      assert.equal(await placements(), before, `(oj-j) Ångra allt did not put the förläggningar back: ${JSON.stringify(undone.left)}`);
      assert.equal(await generate(s, '(oj-j) after Ångra allt'), asked, '(oj-j) Generera asks for another number of lessons after Ångra allt');
    });

    await check('(oj-k) a lesson left because the successor is busy stays on the old teacher while the post goes over, and Generera lays no lesson too many beside it', async () => {
      const s = await givenSchool(owner, 'k', DATE);
      // 7A svenska every week on Tuesday at 10:00, and the successor teaching 7B at that hour.
      const svenska = await owner.teachingRequirement.findUniqueOrThrow({ where: { id: s.posts[1]! } });
      const stays = await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.yearId, subjectId: svenska.subjectId } });
      await owner.masterLesson.update({ where: { id: stays.id }, data: { recurrence: 'ALL_WEEKS' } });
      const busy = await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.yearId, teacherId: s.successor } });
      await owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: busy.subjectId, studentGroupId: busy.studentGroupId, teacherId: s.successor, roomId: busy.roomId, dayOfWeek: 2, startTime: time('10:00'), endTime: time('11:00') } });
      await layOut(s);
      await reach.acknowledge(s.admin);

      const asked = await generate(s, '(oj-k) before');
      const { body } = await startBody(s);
      const { runId } = await jobs.start(body, s.admin);
      const run = await settled(s);
      assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
      const left = await owner.teacherHandoverItem.findFirst({ where: { handoverId: runId, kind: 'LESSON_LEFT', refId: stays.id } });
      assert.ok(left, '(oj-k) the clashing lesson was not left');
      assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: stays.id } })).teacherId, s.leaving, '(oj-k) the left lesson has another teacher');
      assert.equal((await owner.teachingRequirement.findUniqueOrThrow({ where: { id: svenska.id } })).teacherId, s.successor, '(oj-k) the post did not go over');
      // One fewer than before: the machine's matte lesson that the run cut is the school's own now, and its two halves answer one lesson of the post. The left lesson answers its
      // post as it did before.
      assert.equal(await generate(s, '(oj-k) after the run'), asked - 1, '(oj-k) Generera asks for a lesson too many or too few beside the left lesson and the halves');
    });

    await check('(oj-l) a lesson laid after a stop, on a post the run has not reached, goes over with its post at Fortsätt, and each pupil is still told once', async () => {
      const { s } = await prepare('l', DATE);
      const { body } = await startBody(s);
      let done = false;
      hook = async (index, runId) => {
        if (index !== 0 || done) return;
        done = true;
        await jobs.stop(runId, s.admin);
      };
      const since = new Date();
      const { runId } = await jobs.start(body, s.admin);
      const stopped = await settled(s);
      hook = null;
      assert.equal(stopped.status, 'STOPPED', stopped.status);
      const post = await owner.teachingRequirement.findFirstOrThrow({ where: { id: { in: s.posts }, teacherId: s.leaving } });
      const laid = await owner.masterLesson.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: post.subjectId, studentGroupId: post.studentGroupId, teacherId: s.leaving, dayOfWeek: 3, startTime: time('14:00'), endTime: time('15:00') } });
      await jobs.continueRun(runId, s.admin);
      const run = await settled(s);
      assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
      const items = await owner.teacherHandoverItem.findMany({ where: { handoverId: runId, kind: 'LESSON' }, select: { refId: true, newRefId: true } });
      const own = items.find((item) => item.refId === laid.id);
      assert.ok(own, '(oj-l) the lesson laid after the stop was not handed over');
      assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: own.newRefId ?? laid.id } })).teacherId, s.successor, '(oj-l) the lesson laid after the stop has not the successor');
      assert.deepEqual((await familyNoticesSince(s, since)).map((entry) => entry._count), [1, 1], '(oj-l) each pupil is told once');
    });

    await check('(oj-m) two handovers of one year: the earlier one is listed, undone from the list and read while and after it goes', async () => {
      const { s } = await prepare('m', DATE);
      const { body } = await startBody(s);
      const first = (await jobs.start(body, s.admin)).runId;
      assert.equal((await settled(s)).status, 'DONE');
      // The third teacher leaves in the same week: the successor takes over from them too.
      const other = await owner.teachingRequirement.findFirstOrThrow({ where: { id: { in: s.posts }, teacherId: { notIn: [s.leaving, s.successor] } }, select: { teacherId: true } });
      const second = { academicYearId: s.yearId, fromTeacherId: other.teacherId!, toTeacherId: s.successor, fromDate: s.date, dutyIds: [], supervisionShiftIds: [], classGroupIds: [], examIds: [] };
      const preview = await handovers.preview(second, s.admin);
      const { runId: later } = await jobs.start({ ...second, hash: preview.hash }, s.admin);
      assert.equal((await settled(s)).id, later);
      const read = await jobs.latest(s.yearId, s.admin);
      assert.deepEqual(read.earlier.map((run) => run.id), [first], '(oj-m) the first run is not listed');
      assert.equal(read.earlierMore, false);
      const listed = read.earlier[0]!;
      assert.equal(listed.canContinue, false);
      assert.ok(listed.canUndo || listed.undoRefused, '(oj-m) the first run can neither be undone nor says why not');
      assert.ok(listed.undoUntil, '(oj-m) no last day for the first run');
      if (listed.canUndo) {
        await jobs.undo(first, s.admin);
        const undone = await settled(s);
        assert.equal(undone.id, first, '(oj-m) the run that was put back is not the one read');
        assert.equal(undone.status, 'UNDONE', `${undone.errorCode}`);
        const after = await jobs.latest(s.yearId, s.admin);
        assert.deepEqual(after.earlier.map((run) => run.id), [later], '(oj-m) the later run is not in the list');
      }
    });

    for (const mode of ['DIRECT', 'DRAFT'] as const) {
      await check(`${mode} (oj-n) a successor a day's decision took off a row is not put back on it, the row left with nobody is open, and Ångra allt puts the rows back`, async () => {
        const s = await givenSchool(owner, `n-${mode.toLowerCase()}`, DATE);
        const group = await owner.studentGroup.findFirstOrThrow({ where: { academicYearId: s.yearId, name: { endsWith: ' 7A' } } });
        const room = await owner.room.findFirstOrThrow({ where: { schoolId: s.schoolId } });
        const gym = await owner.subject.create({ data: { schoolId: s.schoolId, name: `probe-${s.schoolId} idrott` } });
        const lesson = await owner.masterLesson.create({
          data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: gym.id, studentGroupId: group.id, teacherId: s.leaving, coTeacherId: s.successor, roomId: room.id, dayOfWeek: 4, startTime: time('13:00'), endTime: time('14:00') },
        });
        await layOut(s);
        await reach.acknowledge(s.admin);
        const rows = await owner.calendarLesson.findMany({ where: { masterLessonId: lesson.id, date: { gte: day(s.date) } }, orderBy: { date: 'asc' }, take: 3, select: { id: true, date: true } });
        assert.equal(rows.length, 3);
        const [held, alone, plain] = rows as [(typeof rows)[number], (typeof rows)[number], (typeof rows)[number]];
        const decide = async (row: (typeof rows)[number], kind: 'CO_TEACHER' | 'SUPERVISED_STUDY') => {
          const absence = await owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: s.successor, startsAt: new Date(`${iso(row.date)}T00:00:00Z`), endsAt: new Date(`${iso(row.date)}T23:00:00Z`) } });
          await cover.decide(row.id, { absenceId: absence.id, kind, expected: 'OPEN' } as never, s.admin);
          return absence.id;
        };
        await decide(held, 'CO_TEACHER');
        await decide(alone, 'SUPERVISED_STUDY');
        if (mode === 'DRAFT') {
          await drafts.switchMode('DRAFT', s.admin);
          await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        }
        const name = (teacherId: string) => (teacherId === s.leaving ? 'slutar' : teacherId === s.successor ? 'tar' : 'annan');
        const shapes = async () =>
          Promise.all(
            [held, alone, plain].map(async (row) =>
              (await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: row.id } })).map((teacher) => `${name(teacher.teacherId)}:${teacher.role}`).sort().join('+'),
            ),
          );
        const before = await shapes();
        assert.deepEqual(before, ['slutar:LEAD', 'slutar:LEAD', 'slutar:LEAD+tar:ASSISTANT']);
        const { body } = await startBody(s);
        const { runId } = await jobs.start(body, s.admin);
        const run = await settled(s);
        assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
        if (mode === 'DRAFT') await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        assert.deepEqual(await shapes(), ['', '', 'tar:LEAD']);
        // Said by the run where it wrote the rows itself; a decision that nobody should teach it is not an open pass.
        const said = await owner.teacherHandoverItem.findMany({ where: { handoverId: runId, kind: 'CALENDAR_ROW_OPEN' }, select: { refId: true } });
        assert.deepEqual(said.map((item) => item.refId), mode === 'DIRECT' ? [held.id] : []);
        const view = (await jobs.latest(s.yearId, s.admin)).run!;
        assert.deepEqual([view.openCount, view.left.filter((row) => row.kind === 'CALENDAR_ROW_LEFT')], [mode === 'DIRECT' ? 1 : 0, []]);
        const board = await cover.board(iso(held.date), iso(held.date), s.admin);
        const pair = board.items.find((item) => item.lessonId === held.id && item.absentTeacherId === s.successor);
        assert.deepEqual([pair?.status, pair?.decisionStale], ['OPEN', true]);
        await jobs.undo(runId, s.admin);
        const undone = await settled(s);
        assert.equal(undone.status, 'UNDONE', `${undone.errorCode} ${JSON.stringify(undone.errorParams)}`);
        if (mode === 'DRAFT') await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        assert.deepEqual(await shapes(), before);
      });

      await check(`${mode} (oj-o) a row the successor stood on before the run is not the run's: Ångra allt leaves it`, async () => {
        const s = await givenSchool(owner, `o-${mode.toLowerCase()}`, DATE);
        await layOut(s);
        await reach.acknowledge(s.admin);
        if (mode === 'DRAFT') {
          await drafts.switchMode('DRAFT', s.admin);
          await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        }
        // A day somebody has given the successor by hand, in the leaving teacher's place, with no decision about an absence.
        const matte = await owner.teachingRequirement.findUniqueOrThrow({ where: { id: s.posts[0]! } });
        const given = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, subjectId: matte.subjectId, studentGroupId: matte.studentGroupId, date: { gt: day(s.date) }, teachers: { some: { teacherId: s.leaving, role: 'LEAD' } } }, orderBy: { date: 'asc' } });
        await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: given.id, role: 'LEAD' } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: given.id, teacherId: s.successor, role: 'LEAD' } });
        const { body } = await startBody(s);
        const { runId } = await jobs.start(body, s.admin);
        const run = await settled(s);
        assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
        // Somebody publishes after the run: the rows the publication has given the successor are the ones *Ångra allt* takes back, where the undo writes the calendar itself (Direkt).
        // A run made in Utkast is taken back the same way when the school has since switched to Direkt.
        await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        if (mode === 'DRAFT') {
          await drafts.switchMode('DIRECT', s.admin);
          await reach.acknowledge(s.admin);
        }
        await jobs.undo(runId, s.admin);
        const undone = await settled(s);
        assert.equal(undone.status, 'UNDONE', `${undone.errorCode} ${JSON.stringify(undone.errorParams)}`);
        const stands = await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: given.id } });
        assert.deepEqual(stands.map((teacher) => `${teacher.teacherId === s.successor ? 'tar' : 'slutar'}:${teacher.role}`), ['tar:LEAD']);
      });
    }

    /** A Thursday lesson of 7A's own: the leaving teacher leads it, and the successor stands beside unless `beside` is false. */
    const gymLesson = async (s: School, beside = true) => {
      const group = await owner.studentGroup.findFirstOrThrow({ where: { academicYearId: s.yearId, name: { endsWith: ' 7A' } } });
      const room = await owner.room.findFirstOrThrow({ where: { schoolId: s.schoolId } });
      const gym = await owner.subject.create({ data: { schoolId: s.schoolId, name: `probe-${s.schoolId} idrott` } });
      return owner.masterLesson.create({
        data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: gym.id, studentGroupId: group.id, teacherId: s.leaving, coTeacherId: beside ? s.successor : null, roomId: room.id, dayOfWeek: 4, startTime: time('13:00'), endTime: time('14:00') },
      });
    };
    const comingRows = async (s: School, lesson: { subjectId: string }) =>
      owner.calendarLesson.findMany({ where: { schoolId: s.schoolId, subjectId: lesson.subjectId, date: { gte: day(s.date) } }, orderBy: { date: 'asc' }, select: { id: true, date: true, masterLessonId: true } });
    const shapeOf = async (s: School, rowId: string) =>
      (await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: rowId } }))
        .map((teacher) => `${teacher.teacherId === s.leaving ? 'slutar' : teacher.teacherId === s.successor ? 'tar' : teacher.teacherId === s.other ? 'tredje' : 'annan'}:${teacher.role}`)
        .sort()
        .join('+');
    const shapesOf = async (s: School, rows: ReadonlyArray<{ id: string }>) => Promise.all(rows.map((row) => shapeOf(s, row.id)));
    const away = async (s: School, teacherId: string, row: { id: string; date: Date }, kind: 'CO_TEACHER' | 'SUPERVISED_STUDY') => {
      const absence = await owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: teacherId, startsAt: new Date(`${iso(row.date)}T00:00:00Z`), endsAt: new Date(`${iso(row.date)}T23:00:00Z`) } });
      await cover.decide(row.id, { absenceId: absence.id, kind, expected: 'OPEN' } as never, s.admin);
    };
    const ran = async (s: School) => {
      const { body } = await startBody(s);
      const { runId } = await jobs.start(body, s.admin);
      const run = await settled(s);
      assert.equal(run.status, 'DONE', `${run.errorCode} ${JSON.stringify(run.errorParams)}`);
      return runId;
    };
    const putBack = async (s: School, runId: string) => {
      await jobs.undo(runId, s.admin);
      const undone = await settled(s);
      assert.equal(undone.status, 'UNDONE', `${undone.errorCode} ${JSON.stringify(undone.errorParams)}`);
    };
    const rowsSaidChanged = async (runId: string) =>
      new Set((await owner.teacherHandoverItem.findMany({ where: { handoverId: runId, kind: 'UNDO_LEFT', reason: 'ROW_CHANGED' }, select: { refId: true } })).map((item) => item.refId));

    for (const [index, change] of (['a new lead', 'a second teacher'] as const).entries()) {
      await check(`DIRECT (oj-p) ${change} on the lesson after the run: Ångra allt leaves the rows that would get two in one place, and says so`, async () => {
        const s = await givenSchool(owner, `p${index}`, DATE);
        const lesson = await gymLesson(s);
        await layOut(s);
        await reach.acknowledge(s.admin);
        const [held, plain] = await comingRows(s, lesson);
        await away(s, s.successor, held!, 'CO_TEACHER');
        const runId = await ran(s);
        assert.deepEqual(await shapesOf(s, [held!, plain!]), ['', 'tar:LEAD']);
        const target = (await owner.calendarLesson.findUniqueOrThrow({ where: { id: held!.id } })).masterLessonId!;
        await masters.update(target, (change === 'a new lead' ? { teacherId: s.other, coTeacherId: null } : { coTeacherId: s.other }) as never, s.admin);
        const changed = await shapesOf(s, [held!, plain!]);
        assert.deepEqual(changed, change === 'a new lead' ? ['tredje:LEAD', 'tredje:LEAD'] : ['tredje:ASSISTANT', 'tar:LEAD+tredje:ASSISTANT']);
        await putBack(s, runId);
        // Beside a second teacher the lead's place is free again, so the leaving teacher takes it back on the row where nobody else had been.
        assert.deepEqual(await shapesOf(s, [held!, plain!]), change === 'a new lead' ? changed : ['slutar:LEAD+tredje:ASSISTANT', changed[1]]);
        const said = await rowsSaidChanged(runId);
        assert.deepEqual([said.has(held!.id), said.has(plain!.id)], [change === 'a new lead', true]);
      });
    }

    await check('DIRECT (oj-q) a row the run left with nobody, which a vikarie has since been put on, is the vikarie’s: Ångra allt leaves it', async () => {
      const s = await givenSchool(owner, 'q', DATE);
      const lesson = await gymLesson(s);
      await layOut(s);
      await reach.acknowledge(s.admin);
      const [held] = await comingRows(s, lesson);
      await away(s, s.successor, held!, 'CO_TEACHER');
      const runId = await ran(s);
      assert.equal(await shapeOf(s, held!.id), '');
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: held!.id, teacherId: s.other, role: 'SUBSTITUTE' } });
      await putBack(s, runId);
      assert.equal(await shapeOf(s, held!.id), 'tredje:SUBSTITUTE');
      assert.ok((await rowsSaidChanged(runId)).has(held!.id), '(oj-q) the row is not said');
    });

    await check('(oj-r) a successor who stood beside, a run in Utkast that was published, the school then in Direkt: Ångra allt gives every coming row its two teachers again', async () => {
      const s = await givenSchool(owner, 'r', DATE);
      const lesson = await gymLesson(s);
      await layOut(s);
      await reach.acknowledge(s.admin);
      await drafts.switchMode('DRAFT', s.admin);
      await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
      const before = await shapesOf(s, await comingRows(s, lesson));
      assert.deepEqual([...new Set(before)], ['slutar:LEAD+tar:ASSISTANT']);
      const runId = await ran(s);
      await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
      assert.deepEqual([...new Set(await shapesOf(s, await comingRows(s, lesson)))], ['tar:LEAD']);
      await drafts.switchMode('DIRECT', s.admin);
      await reach.acknowledge(s.admin);
      await putBack(s, runId);
      assert.deepEqual(await shapesOf(s, await comingRows(s, lesson)), before);
    });

    await check('(oj-s) a day a decision took the leaving teacher off stays without them when Ångra allt follows the rows a publication gave the successor', async () => {
      const s = await givenSchool(owner, 's', DATE);
      const lesson = await gymLesson(s, false);
      await layOut(s);
      await reach.acknowledge(s.admin);
      const [held, plain] = await comingRows(s, lesson);
      await away(s, s.leaving, held!, 'SUPERVISED_STUDY');
      await drafts.switchMode('DRAFT', s.admin);
      await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
      const runId = await ran(s);
      await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
      assert.deepEqual(await shapesOf(s, [held!, plain!]), ['tar:LEAD', 'tar:LEAD']);
      await drafts.switchMode('DIRECT', s.admin);
      await reach.acknowledge(s.admin);
      await putBack(s, runId);
      assert.deepEqual(await shapesOf(s, [held!, plain!]), ['', 'slutar:LEAD']);
    });

    /** A Thursday lesson of 7A's own at its own hour, so that several stand on one day. */
    const ownLesson = async (s: School, what: string, hour: number, teacherId: string, coTeacherId: string | null = null) => {
      const group = await owner.studentGroup.findFirstOrThrow({ where: { academicYearId: s.yearId, name: { endsWith: ' 7A' } } });
      const room = await owner.room.findFirstOrThrow({ where: { schoolId: s.schoolId } });
      const subject = await owner.subject.create({ data: { schoolId: s.schoolId, name: `probe-${s.schoolId} ${what}` } });
      return owner.masterLesson.create({
        data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: subject.id, studentGroupId: group.id, teacherId, coTeacherId, roomId: room.id, dayOfWeek: 4, startTime: time(`${hour}:00`), endTime: time(`${hour + 1}:00`) },
      });
    };
    const publish = async (s: School) => void (await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin));
    const inUtkast = async (s: School) => {
      await layOut(s);
      await reach.acknowledge(s.admin);
      await drafts.switchMode('DRAFT', s.admin);
      await publish(s);
    };
    const callOff = async (s: School, row: { id: string }) => void (await calendarLessons.cancel(row.id, { cause: 'MANUAL' } as never, s.admin));
    const takeBack = async (s: School, row: { id: string }) => void (await calendarLessons.reinstate(row.id, s.admin));
    /** The newest decision on the row undone. */
    const undecide = async (s: School, row: { id: string }) => {
      const newest = await owner.teacherAbsenceCover.findFirstOrThrow({ where: { calendarLessonId: row.id }, orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }] });
      await cover.undo(row.id, newest.absenceId, s.admin);
    };
    const awaits = async (s: School) => (await jobs.latest(s.yearId, s.admin)).run!.awaitsPublication;

    await check('(oj-t) Utkast: passes of a lesson the draft has given another, or taken away, unpublished, are the publication’s: left by the run, and Ta tillbaka and Ångra answer as the untouched weeks do', async () => {
      const s = await givenSchool(owner, 't', DATE);
      const changed = await ownLesson(s, 'bild', 13, s.leaving);
      const removed = await ownLesson(s, 'slöjd', 14, s.leaving);
      const same = await ownLesson(s, 'musik', 15, s.leaving);
      await inUtkast(s);
      const [calledOff, decided, untouched] = await comingRows(s, changed);
      const [ofRemoved, ofRemovedCalledOff] = await comingRows(s, removed);
      const [sameCalledOff, sameUntouched] = await comingRows(s, same);
      await callOff(s, calledOff!);
      await away(s, s.leaving, decided!, 'CANCELLED' as never);
      await callOff(s, ofRemovedCalledOff!);
      await callOff(s, sameCalledOff!);
      const own = await owner.calendarLesson.findUniqueOrThrow({ where: { id: untouched!.id } });
      const byHand = await owner.calendarLesson.create({
        data: { schoolId: s.schoolId, date: own.date, startsAt: new Date(`${iso(own.date)}T16:00:00.000Z`), endsAt: new Date(`${iso(own.date)}T17:00:00.000Z`), subjectId: own.subjectId, studentGroupId: own.studentGroupId, status: 'SCHEDULED' },
      });
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: byHand.id, teacherId: s.leaving, role: 'LEAD' } });
      await masters.update(changed.id, { teacherId: s.other } as never, s.admin);
      await masters.remove(removed.id, s.admin);

      const rows = [calledOff!, decided!, untouched!, ofRemoved!, ofRemovedCalledOff!, sameCalledOff!, sameUntouched!];
      const before = await shapesOf(s, rows);
      assert.equal((await startBody(s)).preview.calendar.manual, 1, '(oj-t) Pröva counts the publication’s passes as added by hand');
      await ran(s);
      // The cancelled pass of the removed lesson is nobody's to move at a publication (it is only let go of), so the run writes it, as a pass added by hand.
      const written = before.map((shape, index) => (rows[index] === ofRemovedCalledOff ? 'tar:LEAD' : shape));
      assert.deepEqual(await shapesOf(s, rows), written, '(oj-t) the run wrote a pass the publication has, or left one it never moves');
      assert.equal(await shapeOf(s, byHand.id), 'tar:LEAD', '(oj-t) the pass added by hand did not go');
      assert.equal(await awaits(s), true, '(oj-t) the run does not say that passes await the publication');

      await takeBack(s, calledOff!);
      await undecide(s, decided!);
      await takeBack(s, sameCalledOff!);
      assert.deepEqual(await shapesOf(s, [calledOff!, decided!, untouched!]), ['slutar:LEAD', 'slutar:LEAD', 'slutar:LEAD']);
      assert.deepEqual(await shapesOf(s, [sameCalledOff!, sameUntouched!]), ['slutar:LEAD', 'slutar:LEAD']);

      await publish(s);
      assert.deepEqual(await shapesOf(s, [calledOff!, decided!, untouched!]), ['tredje:LEAD', 'tredje:LEAD', 'tredje:LEAD']);
      assert.deepEqual(await shapesOf(s, [sameCalledOff!, sameUntouched!]), ['tar:LEAD', 'tar:LEAD']);
      assert.equal(await owner.calendarLesson.count({ where: { id: ofRemoved!.id } }), 0, '(oj-t) the removed lesson’s pass stands after the publication');
      await takeBack(s, ofRemovedCalledOff!);
      assert.equal(await shapeOf(s, ofRemovedCalledOff!.id), 'tar:LEAD', '(oj-t) the removed lesson’s cancelled pass came back to the teacher who left');
      assert.equal(await awaits(s), false);
    });

    await check('(oj-u) Ångra allt leaves the passes the run left to the publication, whether the publication comes after the undo or before it', async () => {
      for (const order of ['undo first', 'publish first'] as const) {
        const s = await givenSchool(owner, order === 'undo first' ? 'u0' : 'u1', DATE);
        const changed = await ownLesson(s, 'bild', 13, s.leaving);
        await inUtkast(s);
        const [first, second] = await comingRows(s, changed);
        await masters.update(changed.id, { teacherId: s.other } as never, s.admin);
        const runId = await ran(s);
        assert.deepEqual(await shapesOf(s, [first!, second!]), ['slutar:LEAD', 'slutar:LEAD'], order);
        if (order === 'undo first') {
          await putBack(s, runId);
          assert.deepEqual(await shapesOf(s, [first!, second!]), ['slutar:LEAD', 'slutar:LEAD'], order);
          assert.equal(await awaits(s), false, `${order}: a run put back asks for a publication`);
          await publish(s);
        } else {
          await publish(s);
          assert.deepEqual(await shapesOf(s, [first!, second!]), ['tredje:LEAD', 'tredje:LEAD'], order);
          await putBack(s, runId);
        }
        assert.deepEqual(await shapesOf(s, [first!, second!]), ['tredje:LEAD', 'tredje:LEAD'], order);
        assert.equal(await owner.teacherHandoverItem.count({ where: { handoverId: runId, refId: { in: [first!.id, second!.id] } } }), 0, `${order}: the run has items of the passes it left`);
      }
    });

    await check('(oj-v) Utkast, passes with a vikarie: the successor takes the leaving teacher’s place, also where the draft gave it to another, and stays until the vikarie is undone', async () => {
      const s = await givenSchool(owner, 'v', DATE);
      const teacher = async (key: string) =>
        (await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'TEACHER', firstName: key, lastName: 'Jobb', email: `${key}-${s.schoolId}@probe.example.com` } })).id;
      const next = await teacher('ny');
      const vikarie = await teacher('vik');
      const goes = await ownLesson(s, 'bild', 13, s.other, s.leaving);
      const drafted = await ownLesson(s, 'slöjd', 14, s.other, s.leaving);
      await inUtkast(s);
      const [goesCovered, goesPlain] = await comingRows(s, goes);
      const [draftedCovered, draftedPlain] = await comingRows(s, drafted);
      for (const row of [goesCovered!, draftedCovered!]) {
        const absence = await owner.teacherAbsence.create({ data: { schoolId: s.schoolId, userId: s.other, startsAt: new Date(`${iso(row.date)}T00:00:00Z`), endsAt: new Date(`${iso(row.date)}T23:00:00Z`) } }).catch(() =>
          owner.teacherAbsence.findFirstOrThrow({ where: { userId: s.other, status: 'ACTIVE', startsAt: { lt: new Date(`${iso(row.date)}T23:00:00Z`) }, endsAt: { gt: new Date(`${iso(row.date)}T00:00:00Z`) } } }),
        );
        await cover.decide(row.id, { absenceId: absence.id, kind: 'SUBSTITUTE', substituteId: vikarie, expected: 'OPEN' } as never, s.admin);
      }
      await masters.update(drafted.id, { coTeacherId: next } as never, s.admin);
      const runId = await ran(s);
      assert.ok(runId);
      assert.deepEqual(await shapesOf(s, [goesCovered!, draftedCovered!]), ['annan:SUBSTITUTE+tar:ASSISTANT', 'annan:SUBSTITUTE+tar:ASSISTANT']);
      assert.deepEqual(await shapesOf(s, [goesPlain!, draftedPlain!]), ['slutar:ASSISTANT+tredje:LEAD', 'slutar:ASSISTANT+tredje:LEAD']);

      await undecide(s, goesCovered!);
      assert.equal(await shapeOf(s, goesCovered!.id), await shapeOf(s, goesPlain!.id), '(oj-v) the undone pass is not as the untouched week');
      await publish(s);
      assert.deepEqual(await shapesOf(s, [goesCovered!, goesPlain!]), ['tar:ASSISTANT+tredje:LEAD', 'tar:ASSISTANT+tredje:LEAD']);
      assert.deepEqual(await shapesOf(s, [draftedCovered!, draftedPlain!]), ['annan:SUBSTITUTE+tar:ASSISTANT', 'annan:ASSISTANT+tredje:LEAD']);
      await undecide(s, draftedCovered!);
      assert.equal(await shapeOf(s, draftedCovered!.id), await shapeOf(s, draftedPlain!.id), '(oj-v) the pass is not as the untouched week once the vikarie is undone');
    });

    await check('(oj-w) Utkast with two publications in the year: a pass is judged by the one that holds on its own date, not on the handover’s', async () => {
      const s = await givenSchool(owner, 'w', DATE);
      const lesson = await ownLesson(s, 'bild', 13, s.other);
      await inUtkast(s);
      // From week 20 the published lesson is the leaving teacher's; on the handover's date it is still the other's.
      const from = MONDAYS[20]!;
      await masters.update(lesson.id, { teacherId: s.leaving } as never, s.admin);
      await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true, validFrom: from } as never, s.admin);
      const rows = await comingRows(s, lesson);
      const early = rows.find((row) => iso(row.date) < from)!;
      const late = rows.find((row) => iso(row.date) >= from)!;
      assert.deepEqual(await shapesOf(s, [early, late]), ['tredje:LEAD', 'slutar:LEAD']);
      await masters.update(lesson.id, { teacherId: s.other } as never, s.admin);
      await ran(s);
      assert.deepEqual(await shapesOf(s, [early, late]), ['tredje:LEAD', 'slutar:LEAD'], '(oj-w) the later pass was judged by the publication of the handover’s date');
    });

    await check('(oj-x) Utkast: a cancelled pass of a removed lesson is left only when the publication can adopt it', async () => {
      const s = await givenSchool(owner, 'x', DATE);
      const kinds = ['again', 'parked', 'other-weeks'] as const;
      const lessons = [];
      for (const [index, kind] of kinds.entries()) lessons.push(await ownLesson(s, kind, 13 + index, s.leaving));
      await inUtkast(s);
      const passes = [];
      for (const lesson of lessons) {
        const [pass] = await comingRows(s, lesson);
        await callOff(s, pass!);
        passes.push(pass!);
      }
      for (const [index, kind] of kinds.entries()) {
        const gone = lessons[index]!;
        await masters.remove(gone.id, s.admin);
        const otherWeeks = isoWeekNumber(passes[index]!.date) % 2 === 1 ? ('EVEN_WEEKS' as const) : ('ODD_WEEKS' as const);
        await owner.masterLesson.create({
          data: {
            schoolId: s.schoolId, academicYearId: s.yearId, subjectId: gone.subjectId, studentGroupId: gone.studentGroupId, teacherId: s.other, roomId: gone.roomId, dayOfWeek: gone.dayOfWeek,
            startTime: gone.startTime, endTime: gone.endTime, ...(kind === 'parked' ? { isParked: true } : kind === 'other-weeks' ? { recurrence: otherWeeks } : {}),
          },
        });
      }
      await ran(s);
      assert.deepEqual(await shapesOf(s, passes), ['slutar:LEAD', 'tar:LEAD', 'tar:LEAD'], '(oj-x) the run');
      await publish(s);
      for (const pass of passes) await takeBack(s, pass);
      assert.deepEqual(await shapesOf(s, passes), ['tredje:LEAD', 'tar:LEAD', 'tar:LEAD'], '(oj-x) after the publication and Ta tillbaka');
    });

    await check('(oj-y) Utkast: a co-teacher who holds a day, and whom the draft drops, is not moved by the publication, so the run moves them', async () => {
      const s = await givenSchool(owner, 'y', DATE);
      const lesson = await ownLesson(s, 'bild', 13, s.other, s.leaving);
      await inUtkast(s);
      const [held, plain] = await comingRows(s, lesson);
      await away(s, s.other, held!, 'CO_TEACHER');
      await masters.update(lesson.id, { coTeacherId: null } as never, s.admin);
      await ran(s);
      assert.deepEqual(await shapesOf(s, [held!, plain!]), ['tar:ASSISTANT', 'slutar:ASSISTANT+tredje:LEAD'], '(oj-y) the run');
      await publish(s);
      assert.deepEqual(await shapesOf(s, [held!, plain!]), ['tar:ASSISTANT', 'tredje:LEAD'], '(oj-y) after the publication');
    });
  } finally {
    hook = null;
    await sweepSchools();
    await owner.$disconnect();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} failed`);
    process.exit(1);
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
