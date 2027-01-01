/**
 * Överlämningens spridning i kalendern (V2b2) mot en riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna: inget kalenderpass före bytets datum byter lärare.
 *
 * Jobbet byter lärare på en lektion så som handen gör det: lektionen delas vid måndagen i veckan för dess första dag från datumet (cutMondayFor), och den del som gäller därifrån
 * får den nya läraren (LessonSplitService.split med `change`). Datumet kan vara vilken dag som helst, delningen går alltid på en måndag.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-overlamning-mallen.ts
 *
 *   (om-a) Direkt, över slumpade världar (veckodag, udda och jämna veckor, fönster, datum på valfri veckodag, huvudlärare eller medlärare som slutar; vikarie, närvaro, inställt,
 *          annan sal och flyttade dagar på raderna): ingen rad före datumet har andra lärare efter bytet, ingen oflyttad rad försvinner, och varje kommande oflyttad rad från datumet
 *          som ingen vikarie håller har den nya;
 *   (om-b) Direkt: den första halvan får sedan annan sal, annan tid och annan veckodag, och materialiseringen körs igen: samma sak gäller, också för de rader den lägger;
 *   (om-c) Utkast: delningen och bytet görs i utkastet och publiceras: samma sak gäller;
 *   (om-d) Utkast: den första halvan får sedan annan sal och publiceras igen: samma sak gäller;
 *   (om-e, om-f) delningen går på klippets måndag och inte på datumet. Mellan dem kan bara flyttade rader ligga, och de följer klippet: en rad som en klasslärare flyttat till en
 *          dag före datumet i klippveckan byter lärare, och en rad som flyttats till en dag från datumet i veckan före klippet behåller den som slutar. Jobbet i V2b2b har ett
 *          datum och ska hålla dem; de här två säger vad skrivarna gör i dag.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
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
import { cutMondayFor } from '../../src/teacher-handover/handover-plan';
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

const MARKER = 'probe-overlamning-mallen';
const YEAR_START = '2096-08-13'; // a Monday
const YEAR_END = '2097-06-11';
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const iso = (value: Date) => value.toISOString().slice(0, 10);
const plusDays = (value: string, days: number) => iso(new Date(day(value).getTime() + days * 86_400_000));
const weekdayOf = (value: string) => day(value).getUTCDay() || 7;
const MONDAYS = Array.from({ length: 43 }, (_unused, week) => plusDays(YEAR_START, week * 7));
const mondayOfDate = (value: string) => plusDays(value, 1 - weekdayOf(value));

const WORLDS = Number(process.env['WORLDS'] ?? 24);
let seed = Number(process.env['SEED'] ?? 20261228);
/** A small seeded generator, so that a failure is found again. */
const random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
const chance = (share: number) => random() < share;

interface School {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  leaving: string;
  successor: string;
  other: string;
  groupId: string;
  subjectId: string;
  roomId: string;
  secondRoomId: string;
  pupilId: string;
}

async function givenSchool(owner: Owner, suffix: string): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Mall', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const leaving = await person('Slutar', 'TEACHER');
  const successor = await person('Tar', 'TEACHER');
  const other = await person('Tredje', 'TEACHER');
  const year = await owner.academicYear.create({
    data: { schoolId: school.id, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true },
  });
  const group = await owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
  const pupil = await person('Elev', 'STUDENT', { studentGroupId: group.id });
  const subject = await owner.subject.create({ data: { schoolId: school.id, name: `${slug} matte` } });
  const room = await owner.room.create({ data: { schoolId: school.id, name: `${slug} sal 1`, capacity: 30 } });
  const second = await owner.room.create({ data: { schoolId: school.id, name: `${slug} sal 2`, capacity: 30 } });
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' },
    leaving: leaving.id,
    successor: successor.id,
    other: other.id,
    groupId: group.id,
    subjectId: subject.id,
    roomId: room.id,
    secondRoomId: second.id,
    pupilId: pupil.id,
  };
}

interface World {
  weekday: number;
  recurrence: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS';
  startDate: string | null;
  endDate: string | null;
  /** The date of the handover: any day of the week. */
  date: string;
  /** Who leaves: the lesson's lead, or its co-teacher. */
  role: 'LEAD' | 'ASSISTANT';
  withCo: boolean;
}

function drawWorld(): World {
  const startWeek = pick([null, 1, 4, 14]);
  // A lesson that has ended before the date has nothing to hand over: the short end, only for a lesson that starts early enough to have one.
  const endWeek = pick(startWeek === null || startWeek < 8 ? [null, 8, 24, 30, 38] : [null, 24, 30, 38]);
  const withCo = chance(0.4);
  return {
    weekday: pick([1, 2, 3, 4, 5]),
    recurrence: pick(['ALL_WEEKS', 'ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const),
    startDate: startWeek === null ? null : MONDAYS[startWeek]!,
    endDate: endWeek === null ? null : plusDays(MONDAYS[endWeek]!, 4),
    date: plusDays(MONDAYS[pick([6, 10, 12, 17, 21])]!, pick([0, 1, 2, 3, 4, 5, 6])),
    role: withCo && chance(0.5) ? 'ASSISTANT' : 'LEAD',
    withCo,
  };
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
  const notifications = {
    childrenToName: async () => new Map(),
    recipientsForLessons: async () => [],
    recipientsPerLesson: async (_tx: unknown, scopes: unknown[]) => scopes.map(() => []),
    notifyUsers: async () => 1,
  } as unknown as NotificationsService;
  const calendar = new CalendarService(api);
  const versions = new ScheduleVersionsService(api, new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService));
  const masters = new MasterLessonsService(api, realtime, notifications);
  const splits = new LessonSplitService(api, realtime, masters);
  const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
  const publications = new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
  const drafts = new DraftService(api, calendar, versions, realtime);
  const reach = new DirectReachService(api);

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };

  const lessonOf = async (s: School, w: World) =>
    (
      await owner.masterLesson.create({
        data: {
          schoolId: s.schoolId,
          academicYearId: s.yearId,
          subjectId: s.subjectId,
          studentGroupId: s.groupId,
          teacherId: w.role === 'LEAD' ? s.leaving : s.other,
          coTeacherId: !w.withCo ? null : w.role === 'LEAD' ? s.other : s.leaving,
          roomId: s.roomId,
          dayOfWeek: w.weekday,
          startTime: time('10:00'),
          endTime: time('11:00'),
          recurrence: w.recurrence,
          startDate: w.startDate ? day(w.startDate) : null,
          endDate: w.endDate ? day(w.endDate) : null,
        },
      })
    ).id;

  /** The calendar as the school has it once the grundschema is laid out: publication does it, in both modes. */
  const layOut = async (s: School) => void (await publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin));

  const rowsOf = async (s: School) => {
    const rows = await owner.calendarLesson.findMany({
      where: { schoolId: s.schoolId },
      select: { id: true, date: true, startsAt: true, status: true, roomId: true, teachers: { select: { role: true, teacherId: true } }, attendanceRecords: { select: { id: true } } },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      date: iso(row.date),
      starts: row.startsAt.toISOString().slice(11, 16),
      status: row.status,
      roomId: row.roomId,
      teachers: row.teachers.map((teacher) => `${teacher.role}:${teacher.teacherId}`).sort().join(','),
      held: row.attendanceRecords.length > 0,
      substitute: row.teachers.some((teacher) => teacher.role === 'SUBSTITUTE'),
    }));
  };
  type Row = Awaited<ReturnType<typeof rowsOf>>[number];

  /** A lesson moved to another day as a klasslärare's published change leaves it: the row, and the change that says which day it was moved from. */
  const moveRow = async (s: School, row: { id: string; date: string }, to: string) => {
    const startsAt = new Date(`${to}T12:00:00.000Z`);
    const at = { startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) };
    await owner.calendarLesson.update({ where: { id: row.id }, data: { date: day(to), ...at, ...movedFromAfter(await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } }), at) } });
    await owner.classTeacherChange.create({
      data: {
        schoolId: s.schoolId, academicYearId: s.yearId, studentGroupId: s.groupId, kind: 'OCCASION_MOVE', status: 'PUBLISHED', calendarLessonId: row.id,
        date: day(row.date), targetDate: day(to), targetStart: time('12:00'), targetEnd: time('13:00'), baseVersion: 'x', baseSnapshot: {}, publishedAt: new Date(),
      },
    });
  };

  /**
   * What the day's operations leave on a calendar: a vikarie, a register, a cancellation, a room for the day, and a lesson moved to another day. The moves stay in their week and
   * out of the week the lesson is cut in, which is (om-e)'s.
   */
  const mark = async (s: School, w: World) => {
    const cut = cutMondayFor(w.date, w.weekday);
    const moved = new Set<string>();
    for (const row of await rowsOf(s)) {
      const draw = random();
      if (draw < 0.06) {
        await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'LEAD' } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: s.other, role: 'SUBSTITUTE' } }).catch(() => undefined);
      } else if (draw < 0.12) {
        await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, studentId: s.pupilId, status: 'PRESENT' } });
      } else if (draw < 0.18) {
        await owner.calendarLesson.update({ where: { id: row.id }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
      } else if (draw < 0.24) {
        await owner.calendarLesson.update({ where: { id: row.id }, data: { roomId: s.secondRoomId } });
      } else if (draw < 0.34 && mondayOfDate(row.date) !== cut) {
        await moveRow(s, row, plusDays(mondayOfDate(row.date), pick([0, 1, 2, 3, 4].filter((offset) => offset !== weekdayOf(row.date) - 1))));
        moved.add(row.id);
      }
    }
    return moved;
  };

  /** The handover of this lesson, as the job does it. False when the lesson is not held from the date. */
  const handOver = async (s: School, w: World, lessonId: string) => {
    const change = w.role === 'LEAD' ? { teacherId: s.successor } : { coTeacherId: s.successor };
    try {
      return await splits.split(lessonId, { from: cutMondayFor(w.date, w.weekday), change }, s.admin);
    } catch (error) {
      const code = (error as { getResponse?: () => { code?: string } }).getResponse?.().code;
      if (code === 'SPLIT_NOTHING_FROM') return null;
      throw error;
    }
  };

  const counted = { worlds: 0, cut: 0, whole: 0, nothing: 0, before: 0, changed: 0, laid: 0, movedFollowed: 0, movedKept: 0, movedTaken: 0 };
  /**
   * No row before the date has other teachers than it had; every row from the date that the change reaches has the successor in the leaving teacher's place. A row moved by hand is
   * judged on the first only: a later change or publication may take it (and says so), and between the date and the cut's Monday it follows the cut ((om-e) and (om-f)).
   */
  const judge = (s: School, w: World, moved: ReadonlySet<string>, was: readonly Row[], is: readonly Row[], what: string) => {
    const told = `${what} ${JSON.stringify(w)}`;
    const now = new Map(is.map((row) => [row.id, row]));
    const then = new Map(was.map((row) => [row.id, row]));
    // No row that was not moved by hand is gone, before the date or from it, and a row a vikarie holds keeps its teachers.
    for (const row of was) {
      if (moved.has(row.id)) continue;
      const after = now.get(row.id);
      assert.ok(after, `${told}: the row of ${row.date} is gone`);
      if (row.substitute) assert.equal(after.teachers, row.teachers, `${told}: the row of ${row.date}, which a vikarie holds, has other teachers`);
    }
    for (const row of was) {
      if (row.date >= w.date) continue;
      const after = now.get(row.id);
      if (after === undefined && moved.has(row.id)) {
        counted.movedTaken += 1;
        continue;
      }
      assert.equal(after?.teachers, row.teachers, `${told}: the row of ${row.date} (before ${w.date}) has other teachers, or is gone`);
      counted.before += 1;
    }
    for (const row of is) {
      const before = then.get(row.id);
      // A row laid after the change carries what its lesson has: before the date the leaving teacher, from it the successor.
      if (!before) {
        if (row.date < w.date) assert.ok(!row.teachers.includes(s.successor), `${told}: a row laid on ${row.date}, before ${w.date}, has the successor`);
        counted.laid += 1;
        continue;
      }
      if (before.date >= w.date && before.status === 'SCHEDULED' && !before.held && !before.substitute) {
        const followed = row.teachers.includes(`${w.role}:${s.successor}`);
        if (moved.has(row.id)) {
          counted[followed ? 'movedFollowed' : 'movedKept'] += 1;
          continue;
        }
        assert.ok(followed, `${told}: the row of ${row.date} has not got the successor: ${row.teachers}`);
        assert.ok(!row.teachers.includes(s.leaving), `${told}: the row of ${row.date} still has the leaving teacher`);
        counted.changed += 1;
      }
    }
  };
  const tally = (result: Awaited<ReturnType<typeof handOver>>) => {
    counted.worlds += 1;
    if (result === null) counted.nothing += 1;
    else if (result.before !== null) counted.cut += 1;
    else counted.whole += 1;
  };

  await sweep();
  try {
    await check(`(om-a, om-b) Direkt: no row before the date changes teacher, at the change and when the first half is changed and laid out again (${WORLDS} worlds)`, async () => {
      for (let i = 0; i < WORLDS; i += 1) {
        const w = drawWorld();
        const s = await givenSchool(owner, `direkt-${i}`);
        const lesson = await lessonOf(s, w);
        await layOut(s);
        await reach.acknowledge(s.admin);
        const moved = await mark(s, w);
        const was = await rowsOf(s);
        const result = await handOver(s, w, lesson);
        tally(result);
        if (result === null) {
          assert.deepEqual((await rowsOf(s)).map((row) => row.teachers), was.map((row) => row.teachers), `nothing to hand over, nothing written ${JSON.stringify(w)}`);
          continue;
        }
        judge(s, w, moved, was, await rowsOf(s), '(om-a)');
        if (result.before === null) continue;
        // The first half, changed afterwards: another room, another hour, another weekday.
        await masters.update(lesson, { roomId: s.secondRoomId }, s.admin);
        await masters.update(lesson, { startTime: '13:00', endTime: '14:00' }, s.admin);
        await masters.update(lesson, { dayOfWeek: w.weekday === 5 ? 1 : w.weekday + 1 }, s.admin);
        await layOut(s);
        judge(s, w, moved, was, await rowsOf(s), '(om-b)');
      }
    });

    await check(`(om-c, om-d) Utkast: the same at the publication of the change, and when the first half is changed and published again (${WORLDS} worlds)`, async () => {
      for (let i = 0; i < WORLDS; i += 1) {
        const w = drawWorld();
        const s = await givenSchool(owner, `utkast-${i}`);
        const lesson = await lessonOf(s, w);
        await layOut(s);
        await reach.acknowledge(s.admin);
        await drafts.switchMode('DRAFT', s.admin);
        const moved = await mark(s, w);
        const was = await rowsOf(s);
        const result = await handOver(s, w, lesson);
        tally(result);
        if (result === null) {
          assert.deepEqual((await rowsOf(s)).map((row) => row.teachers), was.map((row) => row.teachers), `nothing to hand over, nothing written ${JSON.stringify(w)}`);
          continue;
        }
        assert.deepEqual((await rowsOf(s)).map((row) => row.teachers), was.map((row) => row.teachers), 'in Utkast the change writes no row');
        await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        judge(s, w, moved, was, await rowsOf(s), '(om-c)');
        if (result.before === null) continue;
        await masters.update(lesson, { roomId: s.secondRoomId }, s.admin);
        await publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
        judge(s, w, moved, was, await rowsOf(s), '(om-d)');
      }
    });

    console.log(`     worlds ${counted.worlds}: cut ${counted.cut}, changed whole ${counted.whole}, nothing from the date ${counted.nothing}; rows judged before the date ${counted.before}, changed from it ${counted.changed}, laid afterwards ${counted.laid}; moved rows from the date that got the successor ${counted.movedFollowed} and that did not ${counted.movedKept}, moved rows taken later ${counted.movedTaken}`);
    await check('the worlds reach the cases', async () => {
      assert.ok(counted.cut > 0 && counted.whole > 0 && counted.nothing > 0 && counted.before > 0 && counted.changed > 0 && counted.laid > 0, JSON.stringify(counted));
    });

    /** One lesson every week, one of its rows moved by a klasslärare, handed over on the Wednesday of the eleventh week: the row afterwards. */
    const movedAcross = async (suffix: string, weekday: number, from: number, to: number) => {
      const w: World = { weekday, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, date: plusDays(MONDAYS[10]!, 2), role: 'LEAD', withCo: false };
      const s = await givenSchool(owner, suffix);
      const lesson = await lessonOf(s, w);
      await layOut(s);
      await reach.acknowledge(s.admin);
      const row = (await rowsOf(s)).find((candidate) => candidate.date === plusDays(MONDAYS[10]!, from))!;
      await moveRow(s, row, plusDays(MONDAYS[10]!, to));
      await handOver(s, w, lesson);
      const after = (await rowsOf(s)).find((candidate) => candidate.id === row.id)!;
      assert.equal(after.date, plusDays(MONDAYS[10]!, to), 'it stays on the day it was moved to');
      return { s, w, after };
    };

    await check('(om-e) a row of the cut week moved to a day before the date follows the cut today: it gets the successor', async () => {
      // Thursday's lesson, cut at this week's Monday; this week's Thursday row moved to Monday, two days before the date.
      const { s, w, after } = await movedAcross('fore', 4, 3, 0);
      assert.ok(after.date < w.date);
      assert.equal(after.teachers, `LEAD:${s.successor}`);
    });

    await check('(om-f) a row of the week before the cut moved to a day from the date keeps the leaving teacher today', async () => {
      // Monday's lesson, cut at next week's Monday (this week's Monday is before the date); this week's Monday row moved to Friday, two days after the date.
      const { s, w, after } = await movedAcross('efter', 1, 0, 4);
      assert.ok(after.date >= w.date);
      assert.equal(after.teachers, `LEAD:${s.leaving}`);
    });
  } finally {
    await sweep();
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
