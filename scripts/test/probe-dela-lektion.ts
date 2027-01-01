/**
 * Delningen av en lektion från en vecka (E6-2) mot en riktig databas, som API-rollen under RLS, genom den riktiga tjänsten.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-dela-lektion.ts
 *
 *   (sa) en delning vid en måndag: A behåller sitt id och sina rader före den, B är en ny lektion med allt A hade och får raderna från måndagen, med närvaro, vikarie och
 *        anteckning kvar på sina rader (rad-id:n ändras inte); undantaget och låset följer med; ändringsloggen har B som CREATE och A som UPDATE;
 *   (sb) en period delar i tre: raderna följer sitt eget datum, och en period som når lektionens slut låter mitten behålla lektionens eget slut (g552 L-5);
 *   (sc) inget före måndagen: ingen ny lektion för mitten, och `A`:s första dag skrivs inte om;
 *   (sd) en rad som flyttats till en annan dag och en rad från ett äldre fönster följer sitt datum;
 *   (se) nekandena: en måndag som inte är en, ingenting från veckan, en förlagd lektion, en lektion som inte finns (Utkast delar sedan E6-2b: probe-dela-lektion-utkast.ts);
 *   (sf) sammanslagning: dela och slå ihop ger tillbaka lektionen och alla rader på den; lärare som skiljer, en lucka och veckor som överlappar nekas; kandidaterna;
 *   (sg) egenskapen över slumpade världar: varje datum lektionen kördes på körs av exakt en halva, varje rad ligger på halvan som äger dess datum, och dela och slå ihop
 *        ger tillbaka fönstret och raderna;
 *   (sj) brickorna: en halva som parkerats är bricka med sina egna veckor (ingen ny lektion för postens alla veckor), och lagd tillbaka fullbordar den posten;
 *   (sk) en genererad, olåst lektion som delas från en vecka eller i en period (med annan lärare, sal eller tid, eller oförändrad): Generera tar inte bort någon del och
 *        ombeds inte lägga fler; (sk2) Lås upp lämnar ingen del av en delad lektion till motorn, och den hela lektionen igen;
 *        (sk3) regeln är Genereras egen: två terminer lagda för hand och delar utan band stannar, en del vars andra hälft är parkerad eller borta går att lämna;
 *        (sk4) över slumpade brickor: ingen vecka har fler lektioner efter Lås upp och Generera än efter Generera ensam, och brädet säger samma som skrivningen;
 *   (sh) SS12000: en delning är en delning (aktiviteten A ändras, B är ny, de flyttade händelserna har en ny version) och ingen gravsten, också när måndagen är innevarande
 *        veckas och rader redan hållits (närvaro och logg står kvar på sina rader).
 */
import { withoutTheBookingRule } from './booking-rule';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { runsOn } from '../../src/calendar/lesson-recurrence';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { DraftService } from '../../src/publication/draft.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import type { HttpService } from '@nestjs/axios';
import type { ConfigService } from '@nestjs/config';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { OptimizationProxyService } from '../../src/optimization/optimization-proxy.service';
import { keptMastersWhere, PRESERVED_FROM_REGENERATION } from '../../src/optimization/preserved-lessons';
import { readSwapData } from '../../src/swaps/swap-snapshot';
import { FillReleaseService } from '../../src/board-fill/fill-release.service';

type Owner = PrismaClient;

const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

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

const MARKER = 'probe-dela-lektion';
const YEAR_START = '2096-08-13'; // a Monday
const YEAR_END = '2097-06-11';
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const iso = (value: Date) => value.toISOString().slice(0, 10);
const plusDays = (value: string, days: number) => iso(new Date(day(value).getTime() + days * 86_400_000));
const weekdayOf = (value: string) => day(value).getUTCDay() || 7;
/** The Mondays of the year, from its first. */
const MONDAYS = Array.from({ length: 43 }, (_unused, week) => plusDays(YEAR_START, week * 7));

interface School {
  schoolId: string;
  yearId: string;
  admin: AuthenticatedUser;
  teacherId: string;
  secondTeacherId: string;
  groupId: string;
  otherGroupId: string;
  subjectId: string;
  roomId: string;
  pupilId: string;
}

async function givenSchool(owner: Owner, suffix: string, year: { start: string; end: string } = { start: YEAR_START, end: YEAR_END }): Promise<School> {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Dela', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const teacher = await person('T1', 'TEACHER');
  const second = await person('T2', 'TEACHER');
  const academicYear = await owner.academicYear.create({
    data: { schoolId: school.id, name: slug, startDate: day(year.start), endDate: day(year.end), gradeNumbering: 'NIOARIG', isActive: true },
  });
  const group = await owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: academicYear.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
  const other = await owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: academicYear.id, name: `${slug} 7B`, kind: 'CLASS', gradeLevel: 7 } });
  const pupil = await person('Elev', 'STUDENT', { studentGroupId: other.id });
  const subject = await owner.subject.create({ data: { schoolId: school.id, name: `${slug} matte` } });
  const room = await owner.room.create({ data: { schoolId: school.id, name: `${slug} sal 1`, capacity: 30 } });
  return {
    schoolId: school.id,
    yearId: academicYear.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' },
    teacherId: teacher.id,
    secondTeacherId: second.id,
    groupId: group.id,
    otherGroupId: other.id,
    subjectId: subject.id,
    roomId: room.id,
    pupilId: pupil.id,
  };
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const announced: string[][] = [];
  const realtime = { notifyMasterTimetableChanged: (_school: string, change: { lessonIds: string[] }) => void announced.push(change.lessonIds) } as unknown as RealtimeService;
  const splits = new LessonSplitService(api, realtime, new MasterLessonsService(api, realtime as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never));
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const versions = new ScheduleVersionsService(api, notifications);
  const drafts = new DraftService(api, new CalendarService(api), versions, realtime);
  const reach = new DirectReachService(api);

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };

  /** A lesson of 7A on a weekday, in the window asked for, with a row on every day it runs on (as a publication leaves them). */
  const lessonOf = async (
    s: School,
    over: { dayOfWeek?: number; recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS'; startDate?: string | null; endDate?: string | null; teacherId?: string; extra?: Record<string, unknown>; rows?: boolean } = {},
  ) => {
    const dayOfWeek = over.dayOfWeek ?? 3;
    // The lessons a check plants stand in the same hour as one another (the same class, teacher and room): what they are about is the cut, and the rule that a teacher, a room and a class are held
    // once at a time (the triggers of 20270331090000, D1) is off while they are planted and on again when the service writes.
    const master = await withoutTheBookingRule((statement) => owner.$executeRawUnsafe(statement), () => owner.masterLesson.create({
      data: {
        schoolId: s.schoolId,
        academicYearId: s.yearId,
        subjectId: s.subjectId,
        studentGroupId: s.groupId,
        teacherId: over.teacherId ?? s.teacherId,
        roomId: s.roomId,
        dayOfWeek,
        startTime: time('10:00'),
        endTime: time('11:00'),
        recurrence: over.recurrence ?? 'ALL_WEEKS',
        startDate: over.startDate ? day(over.startDate) : null,
        endDate: over.endDate ? day(over.endDate) : null,
        ...(over.extra ?? {}),
      },
    }));
    if (over.rows !== false) await rowsFor(s, master.id);
    return master.id;
  };
  /** The calendar rows a publication leaves for a lesson: one on every day it runs, with its lead teacher. */
  const rowsFor = async (s: School, masterId: string) => {
    const master = await owner.masterLesson.findUniqueOrThrow({ where: { id: masterId } });
    const yearEnd = (await owner.academicYear.findUniqueOrThrow({ where: { id: s.yearId } })).endDate;
    const yearStart = (await owner.academicYear.findUniqueOrThrow({ where: { id: s.yearId } })).startDate;
    for (let date = new Date(yearStart); date <= yearEnd; date = new Date(date.getTime() + 86_400_000)) {
      if ((date.getUTCDay() || 7) !== master.dayOfWeek || !runsOn(master, date)) continue;
      const value = iso(date);
      const row = await owner.calendarLesson.create({
        data: {
          schoolId: s.schoolId,
          masterLessonId: masterId,
          subjectId: master.subjectId,
          studentGroupId: master.studentGroupId,
          roomId: master.roomId,
          date,
          startsAt: new Date(`${value}T09:00:00.000Z`),
          endsAt: new Date(`${value}T10:00:00.000Z`),
        },
      });
      if (master.teacherId) await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: master.teacherId, role: 'LEAD' } });
    }
  };
  const rowsOf = async (masterId: string) =>
    (await owner.calendarLesson.findMany({ where: { masterLessonId: masterId }, select: { id: true, date: true }, orderBy: { date: 'asc' } })).map((row) => ({ id: row.id, date: iso(row.date) }));
  const windowOfLesson = async (id: string) => {
    const row = await owner.masterLesson.findUniqueOrThrow({ where: { id } });
    return { recurrence: row.recurrence, startDate: row.startDate ? iso(row.startDate) : null, endDate: row.endDate ? iso(row.endDate) : null };
  };
  const refused = async (promise: Promise<unknown>, status: number, code: string) => {
    try {
      await promise;
    } catch (error) {
      const response = (error as { getResponse?: () => { code?: string }; getStatus?: () => number });
      assert.equal(response.getStatus?.(), status, `status ${String(response.getStatus?.())}: ${String(error)}`);
      assert.equal(response.getResponse?.().code, code);
      return;
    }
    assert.fail(`not refused (${status} ${code})`);
  };

  await sweep();
  try {
    await check('(sa) a cut at a Monday: A keeps its id and the rows before it, B is a copy from the Monday and gets the rows from it, with attendance, vikarie and note where they were', async () => {
      const s = await givenSchool(owner, 'a');
      const a = await lessonOf(s, {
        extra: { isLocked: true, exemptFrom: ['LUNCH'], extraGroups: { create: [{ studentGroupId: s.otherGroupId }] }, participants: { create: [{ studentId: s.pupilId }] } },
      });
      const before = await rowsOf(a);
      const cut = MONDAYS[9]!; // 2096-10-15
      const late = before.find((row) => row.date >= cut)!;
      const early = before.find((row) => row.date < cut)!;
      await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: late.id, studentId: s.pupilId, status: 'PRESENT' } });
      await owner.calendarLesson.update({ where: { id: late.id }, data: { note: 'Prov i dag' } });
      await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: late.id, role: 'LEAD' } });
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: late.id, teacherId: s.secondTeacherId, role: 'SUBSTITUTE' } });

      const result = await splits.split(a, { from: cut }, s.admin);
      assert.equal(result.before?.id, a, 'A keeps its id');
      assert.equal(result.before?.endDate, plusDays(cut, -1), 'and ends the day before the cut');
      assert.notEqual(result.middle.id, a);
      assert.deepEqual([result.middle.startDate, result.middle.endDate, result.after], [cut, null, null], 'B runs from the cut and to the lesson\'s own end');
      const [kept, moved] = [await rowsOf(a), await rowsOf(result.middle.id)];
      assert.deepEqual(kept.map((row) => row.id), before.filter((row) => row.date < cut).map((row) => row.id), 'A has the rows before the cut');
      assert.deepEqual(moved.map((row) => row.id), before.filter((row) => row.date >= cut).map((row) => row.id), 'B has the rows from it, the same rows');
      assert.equal(result.movedRows.middle, moved.length);
      assert.equal(await owner.attendanceRecord.count({ where: { calendarLessonId: late.id } }), 1, 'the attendance stays on its row');
      assert.equal((await owner.calendarLesson.findUniqueOrThrow({ where: { id: late.id } })).note, 'Prov i dag');
      assert.equal(await owner.calendarLessonTeacher.count({ where: { calendarLessonId: late.id, role: 'SUBSTITUTE' } }), 1, 'and the vikarie');
      assert.equal(kept.find((row) => row.id === early.id)?.id, early.id);
      const copy = await owner.masterLesson.findUniqueOrThrow({ where: { id: result.middle.id }, include: { extraGroups: true, participants: true } });
      assert.deepEqual([copy.isLocked, copy.exemptFrom, copy.teacherId, copy.roomId, copy.fromPlacement], [true, ['LUNCH'], s.teacherId, s.roomId, false], 'the copy is the lesson: lock, exemption, teacher, room');
      assert.deepEqual([copy.extraGroups.map((x) => x.studentGroupId), copy.participants.map((x) => x.studentId)], [[s.otherGroupId], [s.pupilId]], 'and who else attends');
      const original = await owner.masterLesson.findUniqueOrThrow({ where: { id: a } });
      assert.deepEqual(original.exemptFrom, ['LUNCH'], 'A keeps its exemption: the time is the same');
      const log = await owner.scheduleChangeLog.findMany({ where: { schoolId: s.schoolId }, orderBy: { createdAt: 'asc' } });
      assert.deepEqual(log.map((entry) => `${entry.action}:${entry.masterLessonId === a ? 'A' : 'B'}`).sort(), ['CREATE:B', 'UPDATE:A']);
      assert.ok(announced.some((ids) => ids.includes(a) && ids.includes(result.middle.id)), 'the board is told');
    });

    await check('(sx) a cut that carries a change (E6-3) changes what is from the week and leaves what is before; a change the judge refuses rolls the cut back whole', async () => {
      const s = await givenSchool(owner, 'x');
      const a = await lessonOf(s);
      // Another lesson of the class on the same day: a change onto its hour is a clash.
      await lessonOf(s, { extra: { startTime: time('12:00'), endTime: time('13:00') } });
      const before = await rowsOf(a);
      const cut = MONDAYS[9]!;
      await refused(splits.split(a, { from: cut, change: { startTime: '12:00', endTime: '13:00' } }, s.admin), 409, 'MASTER_LESSON_REFUSED');
      assert.deepEqual(await windowOfLesson(a), { recurrence: 'ALL_WEEKS', startDate: null, endDate: null }, 'a refused change left a cut behind');
      assert.deepEqual(await rowsOf(a), before, 'a refused change moved rows');
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 2, 'a refused change made a lesson');
      assert.equal(await owner.scheduleChangeLog.count({ where: { schoolId: s.schoolId } }), 0, 'a refused change was logged');

      const result = await splits.split(a, { from: cut, change: { startTime: '14:00', endTime: '15:00' } }, s.admin);
      assert.equal(result.before?.id, a);
      assert.deepEqual([result.middle.startTime, result.middle.endTime, result.middle.startDate], ['14:00', '15:00', cut]);
      assert.equal(result.changed?.id, result.middle.id);
      const original = await owner.masterLesson.findUniqueOrThrow({ where: { id: a } });
      assert.equal(original.startTime.toISOString().slice(11, 16), '10:00', 'the part before the week was changed');
      const rows = async (id: string) => (await owner.calendarLesson.findMany({ where: { masterLessonId: id }, select: { startsAt: true, date: true }, orderBy: { date: 'asc' } }));
      const moved = await rows(result.middle.id);
      assert.equal(moved.length, before.filter((row) => row.date >= cut).length);
      // The rows from the week stand at 14:00 of the school's clock (12:00 or 13:00 UTC), the rows before it where they were (09:00 UTC, as they were laid).
      assert.ok(moved.every((row) => ['12', '13'].includes(row.startsAt.toISOString().slice(11, 13))), 'the rows from the week were not moved');
      assert.ok((await rows(a)).every((row) => row.startsAt.toISOString().slice(11, 16) === '09:00'), 'the rows before the week were moved');
      assert.equal(result.changed?.propagatedLessons, moved.length);
    });

    await check('(sb) a period cuts in three: the rows follow their own date, and a period that reaches the lesson\'s end leaves the middle with its end', async () => {
      const s = await givenSchool(owner, 'b');
      const a = await lessonOf(s);
      const before = await rowsOf(a);
      const [from, to] = [MONDAYS[6]!, plusDays(MONDAYS[8]!, 4)];
      const split = await splits.split(a, { from, to }, s.admin);
      assert.ok(split.before && split.after);
      assert.deepEqual([split.before!.endDate, split.middle.startDate, split.middle.endDate, split.after!.startDate, split.after!.endDate], [plusDays(from, -1), from, plusDays(MONDAYS[8]!, 6), plusDays(MONDAYS[8]!, 7), null]);
      const parts = [await rowsOf(a), await rowsOf(split.middle.id), await rowsOf(split.after!.id)];
      assert.deepEqual(parts.flat().map((row) => row.id).sort(), before.map((row) => row.id).sort(), 'every row is on one lesson');
      assert.ok(parts[0]!.every((row) => row.date < from) && parts[1]!.every((row) => row.date >= from && row.date <= plusDays(MONDAYS[8]!, 6)) && parts[2]!.every((row) => row.date > plusDays(MONDAYS[8]!, 6)));
      // A period to the last weeks of the läsår: nothing is left after it, and the middle keeps the lesson's own end (null).
      const t = await givenSchool(owner, 'b2');
      const b = await lessonOf(t);
      const last = await splits.split(b, { from: MONDAYS[40]!, to: '2097-06-30' }, t.admin);
      assert.deepEqual([last.after, last.middle.endDate], [null, null], 'no last half, and the end is the lesson\'s own: null stays null');
    });

    await check('(sc) nothing before the Monday: no new lesson for the middle, and the lesson\'s own first day is not rewritten', async () => {
      const s = await givenSchool(owner, 'c');
      const a = await lessonOf(s, { startDate: MONDAYS[12]! });
      const lessons = await owner.masterLesson.count({ where: { schoolId: s.schoolId } });
      const none = await splits.split(a, { from: MONDAYS[5]! }, s.admin);
      assert.deepEqual([none.before, none.middle.id, none.middle.startDate, none.after], [null, a, MONDAYS[12]!, null]);
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), lessons, 'no lesson was made');
      assert.equal((await owner.scheduleChangeLog.count({ where: { schoolId: s.schoolId } })), 0, 'and nothing was written to say it');
      // A period on a lesson that begins later: the lesson is the middle and the rest is the new last half.
      const cut = await splits.split(a, { from: MONDAYS[5]!, to: MONDAYS[20]! }, s.admin);
      assert.equal(cut.middle.id, a);
      assert.equal(cut.middle.startDate, MONDAYS[12]!);
      assert.equal(cut.middle.endDate, plusDays(MONDAYS[20]!, 6));
      assert.ok(cut.after);
      assert.equal((await rowsOf(cut.after!.id)).every((row) => row.date > plusDays(MONDAYS[20]!, 6)), true);
    });

    await check('(sd) a row moved to another day, and a row from an older window, follow their own date', async () => {
      const s = await givenSchool(owner, 'd');
      const a = await lessonOf(s);
      const rows = await rowsOf(a);
      const cut = MONDAYS[10]!;
      const odd = rows.find((row) => row.date >= cut)!;
      const older = rows.find((row) => row.date < cut)!;
      // The late row was moved to the Friday of its week, the early one is a row of a window the lesson no longer has (its date is before the lesson's first day).
      await owner.calendarLesson.update({ where: { id: odd.id }, data: { date: day(plusDays(odd.date, 2)) } });
      await owner.masterLesson.update({ where: { id: a }, data: { startDate: day(plusDays(older.date, 7)) } });
      const split = await splits.split(a, { from: cut }, s.admin);
      assert.ok((await rowsOf(split.middle.id)).some((row) => row.id === odd.id), 'the moved row follows its date to the half that has the Friday');
      assert.ok((await rowsOf(a)).some((row) => row.id === older.id), 'the row from an older window stays on the lesson that has its date');
      assert.equal(await owner.calendarLesson.count({ where: { schoolId: s.schoolId, masterLessonId: null } }), 0, 'no row is left without a lesson');
    });

    // (sm) and (sn): the boundary day of a cut on a Sunday, and every column of the copy (g566).
    await check('(sm) a Sunday lesson cut in three: the row on the period\'s last day (a Sunday) goes with the period, and the next Sunday\'s with the last half; the row on the first day goes to the middle too', async () => {
      const s = await givenSchool(owner, 'm');
      const a = await lessonOf(s, { dayOfWeek: 7 });
      const rows = await rowsOf(a);
      // The period is the weeks MONDAYS[6] to MONDAYS[8]: its last day is the Sunday of MONDAYS[8], the day before the last half begins.
      const split = await splits.split(a, { from: MONDAYS[6]!, to: plusDays(MONDAYS[8]!, 3) }, s.admin);
      assert.ok(split.after, 'a cut in three');
      const lastDay = plusDays(MONDAYS[8]!, 6);
      const idOf = (date: string) => rows.find((row) => row.date === date)!.id;
      const ofMiddle = (await rowsOf(split.middle.id)).map((row) => row.id);
      const ofAfter = (await rowsOf(split.after!.id)).map((row) => row.id);
      assert.ok(ofMiddle.includes(idOf(lastDay)), 'the row on the period\'s last day is the middle\'s');
      assert.ok(!ofAfter.includes(idOf(lastDay)), 'and not the last half\'s');
      assert.ok(ofAfter.includes(idOf(plusDays(lastDay, 7))), 'the next Sunday is the last half\'s');
      assert.ok(ofMiddle.includes(idOf(plusDays(MONDAYS[6]!, 6))), 'the first Sunday of the period is the middle\'s');
      assert.ok((await rowsOf(a)).every((row) => row.date < MONDAYS[6]!), 'and what stays on the first half is before the cut');
      // A Monday lesson: the Monday the last half begins on is the last half's, the Monday before it the middle's (the boundary is the day before, a Sunday, for every weekday).
      const monday = await lessonOf(s, { dayOfWeek: 1 });
      const mondayRows = await rowsOf(monday);
      const cutMonday = await splits.split(monday, { from: MONDAYS[6]!, to: plusDays(MONDAYS[8]!, 3) }, s.admin);
      const mondayId = (date: string) => mondayRows.find((row) => row.date === date)!.id;
      assert.ok((await rowsOf(cutMonday.middle.id)).some((row) => row.id === mondayId(MONDAYS[8]!)), 'the last Monday of the period is the middle\'s');
      assert.ok((await rowsOf(cutMonday.after!.id)).some((row) => row.id === mondayId(MONDAYS[9]!)), 'and the Monday the last half begins on is the last half\'s');
      assert.ok(!(await rowsOf(cutMonday.middle.id)).some((row) => row.id === mondayId(MONDAYS[9]!)), 'and not the middle\'s');
      // Nothing before the cut (the lesson begins at it): the lesson is the middle, and the row on the period's last day (a Sunday) stays on it.
      // (In a school of its own: the first lesson's halves already stand on the Sunday of these weeks with the same class, teacher and room, and a cut that wrote a lesson against them would be a double booking, D1.)
      const t = await givenSchool(owner, 'm2');
      const late = await lessonOf(t, { dayOfWeek: 7, startDate: MONDAYS[6]! });
      const lateRows = await rowsOf(late);
      const cutLate = await splits.split(late, { from: MONDAYS[5]!, to: plusDays(MONDAYS[8]!, 3) }, t.admin);
      assert.equal(cutLate.before, null, 'nothing stood before the cut');
      assert.ok(cutLate.after, 'a last half');
      assert.ok((await rowsOf(late)).some((row) => row.id === lateRows.find((entry) => entry.date === lastDay)!.id), 'the row on the period\'s last day stays on the lesson that is the middle');
      assert.ok((await rowsOf(cutLate.after!.id)).some((row) => row.id === lateRows.find((entry) => entry.date === plusDays(lastDay, 7))!.id), 'and the next Sunday is the last half\'s');
    });

    await check('(sn) the copy carries every column of the lesson (the second teacher, the room, the clock, the lock, the owner, the exemption, the other classes and the pupils), and a merge is refused when any ONE of them differs', async () => {
      const s = await givenSchool(owner, 'n');
      const a = await lessonOf(s, {
        extra: {
          coTeacherId: s.secondTeacherId,
          isLocked: true,
          isGenerated: true,
          exemptFrom: ['LUNCH'],
          extraGroups: { create: [{ studentGroupId: s.otherGroupId }] },
          participants: { create: [{ studentId: s.pupilId }] },
        },
      });
      const cut = await splits.split(a, { from: MONDAYS[9]! }, s.admin);
      const columns = ['subjectId', 'studentGroupId', 'teacherId', 'coTeacherId', 'roomId', 'dayOfWeek', 'startTime', 'endTime', 'isLocked', 'isParked', 'isGenerated', 'fromPlacement', 'exemptFrom', 'recurrence'] as const;
      const [first, second] = [await owner.masterLesson.findUniqueOrThrow({ where: { id: a } }), await owner.masterLesson.findUniqueOrThrow({ where: { id: cut.middle.id } })];
      for (const column of columns) assert.deepEqual(second[column], first[column], `the copy has the lesson's ${column}`);
      assert.equal(first.coTeacherId, s.secondTeacherId, 'the lesson has a second teacher to carry');
      assert.deepEqual([first.isGenerated, second.isGenerated], [false, false], 'neither half is Generera\'s (g684 F3)');
      // Every field a merge compares: change one at a time on the second half, expect the refusal to name it.
      const changes: Array<[string, Record<string, unknown>, string]> = [
        ['teacher', { teacherId: s.secondTeacherId }, 'lärare'],
        ['second teacher', { coTeacherId: null }, 'lärare'],
        ['room', { roomId: null }, 'sal'],
        ['lock', { isLocked: false }, 'lås'],
        ['owner', { isGenerated: true }, 'ägare'],
        ['tray', { isParked: true }, 'parkering'],
        ['exemption', { exemptFrom: [] }, 'undantag'],
        ['clock', { startTime: time('10:30'), endTime: time('11:30') }, 'tid'],
        ['weekday', { dayOfWeek: 4 }, 'tid'],
      ];
      for (const [name, data, field] of changes) {
        await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { ...data, ...(name === 'lock' ? { exemptFrom: [] } : {}) } as never });
        let refusal: { code?: string; fields?: string[]; params?: { fields?: string } } | undefined;
        try {
          await splits.merge({ firstId: a, secondId: cut.middle.id }, s.admin);
        } catch (error) {
          refusal = (error as { getResponse?: () => typeof refusal }).getResponse?.();
        }
        assert.equal(refusal?.code, 'MERGE_NOT_THE_SAME', `a differing ${name} is refused`);
        const named = [...(refusal?.fields ?? []), ...String(refusal?.params?.fields ?? '').split(', ')];
        assert.ok(named.includes(field), `and the refusal names ${field}: ${JSON.stringify(refusal)}`);
        await owner.masterLesson.update({ where: { id: cut.middle.id }, data: Object.fromEntries(columns.map((c) => [c, first[c]])) as never });
      }
      for (const [what, data] of [['an extra class', { extraGroups: { deleteMany: {} } }], ['a named pupil', { participants: { deleteMany: {} } }]] as const) {
        await owner.masterLesson.update({ where: { id: cut.middle.id }, data: data as never });
        await refused(splits.merge({ firstId: a, secondId: cut.middle.id }, s.admin), 409, 'MERGE_NOT_THE_SAME');
        assert.ok(what);
        if (what === 'an extra class') await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { extraGroups: { create: [{ studentGroupId: s.otherGroupId }] } } });
        else await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { participants: { create: [{ studentId: s.pupilId }] } } });
      }
      const merged = await splits.merge({ firstId: a, secondId: cut.middle.id }, s.admin);
      assert.equal(merged.lesson.id, a, 'and with every column the same the halves go together');
      // The merge shortens nothing and lengthens the first half: the exemption must survive it (MasterLessons_exemption_ends ends it when the dates change, unless the merge says it keeps them).
      assert.deepEqual((await owner.masterLesson.findUniqueOrThrow({ where: { id: a } })).exemptFrom, ['LUNCH'], 'the first half keeps its exemption through the merge');
    });

    await check('(so) a merge in Utkast puts the cut halves together and moves no row (E6-2b): the publication that carries the draft does; the one lesson holds both halves\' weeks', async () => {
      const s = await givenSchool(owner, 'o');
      const a = await lessonOf(s);
      const cut = await splits.split(a, { from: MONDAYS[9]! }, s.admin);
      await reach.acknowledge(s.admin);
      await drafts.switchMode('DRAFT', s.admin);
      const merged = await splits.merge({ firstId: a, secondId: cut.middle.id }, s.admin);
      assert.deepEqual([merged.lesson.id, merged.movedRows], [a, 0]);
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 1, 'the halves are one lesson');
      assert.deepEqual(await windowOfLesson(a), { recurrence: 'ALL_WEEKS', startDate: null, endDate: null });
    });

    await check('(se) what is refused: a day that is no Monday, nothing from the week, a placed lesson, a lesson that is not there; Utkast cuts, and moves no row', async () => {
      const s = await givenSchool(owner, 'e');
      const a = await lessonOf(s, { endDate: MONDAYS[5]! });
      await refused(splits.split(a, { from: plusDays(MONDAYS[3]!, 1) }, s.admin), 400, 'SPLIT_FROM_NOT_A_MONDAY');
      await refused(splits.split(a, { from: MONDAYS[20]! }, s.admin), 400, 'SPLIT_NOTHING_FROM');
      await refused(splits.split(a, { from: '2026-01-05' }, s.admin), 400, 'SPLIT_FROM_OUTSIDE_YEAR');
      await refused(splits.split(a, { from: MONDAYS[3]!, to: MONDAYS[1]! }, s.admin), 400, 'SPLIT_TO_BEFORE_FROM');
      // 2096-09-31 does not exist and the platform reads it as the Monday 2096-10-01: the cut is refused and not made there.
      await refused(splits.split(a, { from: '2096-09-31' }, s.admin), 400, 'SPLIT_INVALID_DATE');
      await assert.rejects(splits.split(randomUUID(), { from: MONDAYS[3]! }, s.admin), (error: unknown) => (error as { getStatus?: () => number }).getStatus?.() === 404, 'a lesson that is not there is a 404');
      const placed = await lessonOf(s, { dayOfWeek: 4, extra: { fromPlacement: true, isLocked: true } });
      await refused(splits.split(placed, { from: MONDAYS[3]! }, s.admin), 409, 'LESSON_IS_PLACED');
      assert.equal((await rowsOf(a)).length > 0 && (await owner.masterLesson.count({ where: { schoolId: s.schoolId } })) === 2, true, 'nothing was made by a refusal');
      await reach.acknowledge(s.admin);
      await drafts.switchMode('DRAFT', s.admin);
      // In Utkast the cut is made (E6-2b): it writes the lessons and moves no row.
      const inDraft = await splits.split(await lessonOf(s, { dayOfWeek: 5 }), { from: MONDAYS[3]! }, s.admin);
      assert.deepEqual(inDraft.movedRows, { middle: 0, after: 0 });
    });

    // (sl): a cut or a merge and a publication of the läsår do not run side by side (g566).
    await check('(sl) a cut and a merge are refused while a publication of the läsår holds its lock, with nothing written, and two cuts of one läsår run side by side', async () => {
      const s = await givenSchool(owner, 'l');
      const a = await lessonOf(s);
      const other = await lessonOf(s, { dayOfWeek: 4 });
      const rows = await rowsOf(a);
      const key = `'publication-year:' || '${s.schoolId}'::uuid::text || ':' || '${s.yearId}'::uuid::text`;
      // The publication's lock, held as claimYearPublication holds it (exclusive, for the length of its transaction), by a connection of its own.
      const publication = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
      await publication.connect();
      try {
        await publication.query('BEGIN');
        assert.equal((await publication.query(`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS got`)).rows[0].got, true);
        await refused(splits.split(a, { from: MONDAYS[9]! }, s.admin), 409, 'PUBLISH_IN_PROGRESS');
        const made = await owner.masterLesson.count({ where: { schoolId: s.schoolId } });
        assert.equal(made, 2, 'nothing was made');
        assert.deepEqual((await rowsOf(a)).map((row) => row.id), rows.map((row) => row.id), 'and no row moved');
        await publication.query('COMMIT');
      } finally {
        await publication.end();
      }
      const cut = await splits.split(a, { from: MONDAYS[9]! }, s.admin);
      // The same lock held by the publication again: a merge is refused too.
      const second = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
      await second.connect();
      try {
        await second.query('BEGIN');
        await second.query(`SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0))`);
        await refused(splits.merge({ firstId: a, secondId: cut.middle.id }, s.admin), 409, 'PUBLISH_IN_PROGRESS');
        assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 3, 'nothing was merged');
        await second.query('COMMIT');
      } finally {
        await second.end();
      }
      // Two cuts of one läsår (different lessons) side by side: both go through.
      const both = await Promise.all([splits.split(other, { from: MONDAYS[5]! }, s.admin), splits.merge({ firstId: a, secondId: cut.middle.id }, s.admin)]);
      assert.ok(both[0].middle && both[1].lesson);
    });

    await check('(sf) cut and put together again gives back the lesson and every row on it; what is not the same, a gap and an overlap are refused; the candidates are listed', async () => {
      const s = await givenSchool(owner, 'f');
      const a = await lessonOf(s);
      const original = await windowOfLesson(a);
      const rows = await rowsOf(a);
      const split = await splits.split(a, { from: MONDAYS[7]!, to: MONDAYS[9]! }, s.admin);
      const candidates = await splits.mergeCandidates(a, s.admin);
      assert.deepEqual(candidates.map((candidate) => candidate.id), [split.middle.id], 'the first half can be put together with the middle (and not with the last: a gap)');
      const one = await splits.merge({ firstId: a, secondId: split.middle.id }, s.admin);
      assert.equal(one.lesson.id, a);
      const two = await splits.merge({ firstId: a, secondId: split.after!.id }, s.admin);
      assert.deepEqual(await windowOfLesson(a), original, 'the window is the one it was');
      assert.deepEqual((await rowsOf(a)).map((row) => row.id), rows.map((row) => row.id), 'and so are the rows, on the first lesson');
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 1, 'the halves are gone');
      assert.deepEqual([one.movedRows + two.movedRows], [rows.filter((row) => row.date >= MONDAYS[7]!).length]);
      // What is not the same.
      const t = await givenSchool(owner, 'f2');
      const b = await lessonOf(t);
      const cut = await splits.split(b, { from: MONDAYS[7]! }, t.admin);
      await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { teacherId: t.secondTeacherId } });
      await refused(splits.merge({ firstId: b, secondId: cut.middle.id }, t.admin), 409, 'MERGE_NOT_THE_SAME');
      await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { teacherId: t.teacherId } });
      // A gap: the second half begins later than the first one ends.
      await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { startDate: day(MONDAYS[9]!) } });
      await refused(splits.merge({ firstId: b, secondId: cut.middle.id }, t.admin), 409, 'MERGE_GAP');
      // An overlap: the second half begins before the first one ends. Two halves of one lesson that stand on each other is a double booking (D1) and is planted with the rule off; the merge that refuses it is run with it on.
      await withoutTheBookingRule((statement) => owner.$executeRawUnsafe(statement), () => owner.masterLesson.update({ where: { id: cut.middle.id }, data: { startDate: day(MONDAYS[5]!) } }));
      await refused(splits.merge({ firstId: b, secondId: cut.middle.id }, t.admin), 409, 'MERGE_OVERLAP');
      assert.deepEqual(await splits.mergeCandidates(b, t.admin), []);
    });

    await check('(sg) over random worlds: each day the lesson ran on is run by exactly one half, each row is on the half that owns its date, and cut and merge give back the window and the rows', async () => {
      let seed = 20_260_130;
      const next = (limit: number) => {
        seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
        return seed % limit;
      };
      const s = await givenSchool(owner, 'g');
      let worlds = 0;
      for (let world = 0; world < 40; world += 1) {
        const dayOfWeek = 1 + next(7);
        const recurrence = (['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const)[next(3)]!;
        const startDate = next(3) === 0 ? null : plusDays(YEAR_START, next(120));
        const endDate = next(3) === 0 ? null : plusDays(YEAR_START, 150 + next(200));
        const a = await lessonOf(s, { dayOfWeek, recurrence, startDate, endDate });
        const rows = await rowsOf(a);
        if (rows.length === 0) {
          await owner.masterLesson.delete({ where: { id: a } });
          continue;
        }
        const from = MONDAYS[next(MONDAYS.length)]!;
        const to = next(2) === 0 ? null : plusDays(MONDAYS[Math.min(MONDAYS.length - 1, MONDAYS.indexOf(from) + next(8))]!, next(5));
        const original = await windowOfLesson(a);
        let split;
        try {
          split = await splits.split(a, { from, to }, s.admin);
        } catch (error) {
          const code = (error as { getResponse?: () => { code?: string } }).getResponse?.().code ?? '';
          assert.match(code, /^SPLIT_(NOTHING_FROM|NOTHING_IN_PERIOD)$/, `world ${world}: ${String(error)}`);
          assert.equal((await rowsOf(a)).length, rows.length, `world ${world}: a refusal moved rows`);
          await owner.masterLesson.delete({ where: { id: a } });
          continue;
        }
        worlds += 1;
        const halves = [split.before, split.middle, split.after].filter((half): half is NonNullable<typeof half> => half !== null).map((half) => half.id);
        // Each day of the year, one half exactly when the lesson ran.
        for (let date = day(YEAR_START); date <= day(YEAR_END); date = new Date(date.getTime() + 86_400_000)) {
          if ((date.getUTCDay() || 7) !== dayOfWeek) continue;
          const ran = runsOn({ recurrence: original.recurrence, startDate: original.startDate ? day(original.startDate) : null, endDate: original.endDate ? day(original.endDate) : null }, date);
          let held = 0;
          for (const id of halves) {
            const w = await windowOfLesson(id);
            if (runsOn({ recurrence: w.recurrence, startDate: w.startDate ? day(w.startDate) : null, endDate: w.endDate ? day(w.endDate) : null }, date)) held += 1;
          }
          assert.equal(held, ran ? 1 : 0, `world ${world}: ${iso(date)} ran ${String(ran)}, held by ${held} of ${halves.length}`);
        }
        // Each row on the half that owns its date.
        for (const id of halves) {
          const w = await windowOfLesson(id);
          for (const row of await rowsOf(id)) {
            assert.ok(runsOn({ recurrence: w.recurrence, startDate: w.startDate ? day(w.startDate) : null, endDate: w.endDate ? day(w.endDate) : null }, day(row.date)), `world ${world}: row ${row.date} on a half that does not run on it`);
          }
        }
        assert.equal((await owner.calendarLesson.count({ where: { masterLessonId: { in: halves } } })), rows.length, `world ${world}: rows lost`);
        // Put together again, from the end.
        for (const id of halves.slice(1)) await splits.merge({ firstId: a, secondId: id }, s.admin);
        assert.deepEqual(await windowOfLesson(a), original, `world ${world}: the window is not the one it was`);
        assert.deepEqual((await rowsOf(a)).map((row) => row.id), rows.map((row) => row.id), `world ${world}: the rows are not the ones they were`);
        await owner.masterLesson.delete({ where: { id: a } });
      }
      assert.ok(worlds >= 15, `only ${worlds} worlds cut`);
      console.log(`     ${worlds} worlds cut and put together again`);
    });

    // (si): the post's lock when the lesson is cut (g566).
    await check('(si) a lesson laid for a post answers it as two halves too: the tray and Generera\'s pre-flight say the same before and after a cut, and after a merge', async () => {
      const s = await givenSchool(owner, 'i');
      const a = await lessonOf(s, { dayOfWeek: 3, extra: { isLocked: true } });
      await owner.$executeRaw`INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
        VALUES (${s.schoolId}::uuid, ${s.yearId}::uuid, ${s.subjectId}::uuid, ${s.groupId}::uuid, ${s.teacherId}::uuid, 3, 60, 'ALL_WEEKS'::"LessonRecurrence", now())`;
      const masters = new MasterLessonsService(api, realtime as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never);
      const tray = new BoardTrayService(api, masters);
      const config = { getOrThrow: () => ({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', timeoutMs: 1000 }) } as unknown as ConfigService;
      const http = { post: () => { throw new Error('the pre-flight wakes no engine'); } } as unknown as HttpService;
      const proxy = new OptimizationProxyService(api, http, config, masters) as unknown as { prepareSchedule: (tx: unknown, year: string, user: unknown) => Promise<{ ready: boolean; demand?: Array<{ lessonsPerWeek: number }> }> };
      const figures = async () => {
        const bricks = await tray.trayOfYear(s.yearId, undefined, s.admin);
        const sent = await api.withRls(s.admin, (tx) => proxy.prepareSchedule(tx, s.yearId, s.admin));
        assert.equal(sent.ready, true);
        return { bricks: bricks.bricks.length, tally: bricks.tally, demand: (sent.demand ?? []).map((entry) => entry.lessonsPerWeek) };
      };
      const whole = await figures();
      assert.deepEqual([whole.bricks, whole.demand], [2, [2]], 'the lesson answers one of the post\'s three');
      const split = await splits.split(a, { from: MONDAYS[9]! }, s.admin);
      assert.deepEqual(await figures(), whole, 'cut in two: the same figures');
      // What a lesson is cut for: from the cut it is shorter, with another teacher. It is still the one lesson of the post's three, in the tray and for Generera (as no lock it was one lesson more a week).
      await owner.$executeRaw`UPDATE "MasterLessons" SET "endTime" = "startTime" + interval '40 minutes' WHERE id = ${split.middle.id}::uuid`;
      assert.deepEqual(await figures(), whole, 'cut in two and shorter from the cut: the same figures');
      await owner.$executeRaw`UPDATE "MasterLessons" SET "endTime" = "startTime" + interval '60 minutes' WHERE id = ${split.middle.id}::uuid`;
      const three = await splits.split(split.middle.id, { from: MONDAYS[20]! }, s.admin);
      assert.deepEqual(await figures(), whole, 'cut in three: the same figures');
      await splits.merge({ firstId: a, secondId: split.middle.id }, s.admin);
      await splits.merge({ firstId: a, secondId: three.middle.id }, s.admin);
      assert.deepEqual(await figures(), whole, 'put together again: the same figures');
    });

    // (sk): a lesson GENERERA laid, unlocked, then changed from a week. (si) above is a locked lesson of the school's own; this is the machine's, whose whole copy the next run deletes.
    await check('(sk) a generated, unlocked lesson cut from a week (another teacher, room or time, to a week, a middle period, or nothing changed) stays one of the post\'s lessons: Generera deletes no part and is asked for no more', async () => {
      const masters = new MasterLessonsService(api, realtime as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never);
      const config = { getOrThrow: () => ({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', timeoutMs: 1000 }) } as unknown as ConfigService;
      const http = { post: () => { throw new Error('the pre-flight wakes no engine'); } } as unknown as HttpService;
      const proxy = new OptimizationProxyService(api, http, config, masters) as unknown as { prepareSchedule: (tx: unknown, year: string, user: unknown) => Promise<{ ready: boolean; demand?: Array<{ lessonsPerWeek: number }> }> };
      const cases: Array<[string, (s: School, otherRoom: string) => { from: string; to?: string; change?: Record<string, unknown> }]> = [
        ['from a week, another teacher', (s) => ({ from: MONDAYS[9]!, change: { teacherId: s.secondTeacherId } })],
        ['from a week, another room', (_s, otherRoom) => ({ from: MONDAYS[9]!, change: { roomId: otherRoom } })],
        ['from a week, another time', () => ({ from: MONDAYS[9]!, change: { startTime: '13:00', endTime: '14:00' } })],
        ['from a week, nothing changed', () => ({ from: MONDAYS[9]! })],
        ['a middle period, another teacher', (s) => ({ from: MONDAYS[9]!, to: MONDAYS[20]!, change: { teacherId: s.secondTeacherId } })],
        ['to a week from the first, another room', (_s, otherRoom) => ({ from: MONDAYS[0]!, to: MONDAYS[20]!, change: { roomId: otherRoom } })],
      ];
      for (const [index, [name, request]] of cases.entries()) {
        const s = await givenSchool(owner, `k${index}`);
        const otherRoom = (await owner.room.create({ data: { schoolId: s.schoolId, name: 'sal 2', capacity: 30 } })).id;
        await owner.$executeRaw`INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
          VALUES (${s.schoolId}::uuid, ${s.yearId}::uuid, ${s.subjectId}::uuid, ${s.groupId}::uuid, ${s.teacherId}::uuid, 3, 60, 'ALL_WEEKS'::"LessonRecurrence", now())`;
        const a = await lessonOf(s, { dayOfWeek: 3, extra: { isGenerated: true } });
        // What the next run would delete, and how many of the post's three it is asked to lay.
        const next = async () => {
          const cleared = await owner.masterLesson.count({ where: { academicYearId: s.yearId, NOT: { OR: PRESERVED_FROM_REGENERATION } } });
          const sent = await api.withRls(s.admin, (tx) => proxy.prepareSchedule(tx, s.yearId, s.admin));
          assert.equal(sent.ready, true);
          return { cleared, demand: (sent.demand ?? []).map((entry) => entry.lessonsPerWeek) };
        };
        assert.deepEqual(await next(), { cleared: 1, demand: [3] }, `${name}: before the cut the lesson is the machine's, and replaced`);
        await splits.split(a, request(s, otherRoom) as never, s.admin);
        assert.ok((await owner.masterLesson.count({ where: { schoolId: s.schoolId } })) >= 2, `${name}: the lesson was cut`);
        assert.deepEqual(await next(), { cleared: 0, demand: [2] }, `${name}: every part is kept, and together they are one of the three`);
      }
    });

    // (sk2): the one way a half can become the machine's again: *Lås upp* (FillReleaseService).
    await check('(sk2) Lås upp leaves every part of a cut lesson with the school (one part alone would have the post laid for the whole year beside the other), and gives the lesson back once it is whole', async () => {
      const s = await givenSchool(owner, 'k9');
      await owner.$executeRaw`INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
        VALUES (${s.schoolId}::uuid, ${s.yearId}::uuid, ${s.subjectId}::uuid, ${s.groupId}::uuid, ${s.teacherId}::uuid, 3, 60, 'ALL_WEEKS'::"LessonRecurrence", now())`;
      const a = await lessonOf(s, { dayOfWeek: 3, extra: { isGenerated: true } });
      const masters = new MasterLessonsService(api, realtime as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never);
      const config = { getOrThrow: () => ({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', timeoutMs: 1000 }) } as unknown as ConfigService;
      const http = { post: () => { throw new Error('the pre-flight wakes no engine'); } } as unknown as HttpService;
      const proxy = new OptimizationProxyService(api, http, config, masters) as unknown as { prepareSchedule: (tx: unknown, year: string, user: unknown) => Promise<{ ready: boolean; demand?: Array<{ lessonsPerWeek: number }> }> };
      const demand = async () => ((await api.withRls(s.admin, (tx) => proxy.prepareSchedule(tx, s.yearId, s.admin))).demand ?? []).map((entry) => entry.lessonsPerWeek);
      const cut = await splits.split(a, { from: MONDAYS[9]!, change: { teacherId: s.secondTeacherId } }, s.admin);
      assert.deepEqual(await demand(), [2], 'cut: one of the three');
      const release = new FillReleaseService(api, masters, versions);
      for (const ids of [[cut.middle.id], [a], [a, cut.middle.id]]) {
        const answer = await release.release({ academicYearId: s.yearId, lessonIds: ids } as never, s.admin);
        assert.deepEqual([answer.released, answer.kept.map((entry) => entry.reason)], [0, ids.map(() => 'CUT')], `${ids.length} part(s) asked for`);
        assert.deepEqual(await demand(), [2], 'and the engine is asked for no more');
      }
      await splits.merge({ firstId: a, secondId: cut.middle.id }, s.admin).catch(async () => {
        // The halves differ in teacher, which a merge refuses: given the same one first.
        await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { teacherId: s.teacherId, isLocked: false } });
        await splits.merge({ firstId: a, secondId: cut.middle.id }, s.admin);
      });
      const whole = await release.release({ academicYearId: s.yearId, lessonIds: [a] } as never, s.admin);
      assert.deepEqual([whole.released, whole.kept], [1, []], 'one lesson again, it is the engine\'s to take');
      assert.deepEqual(await demand(), [3], 'and all three are asked for, this one with them');
    });

    // (sk3) and (sk4): Lås upp keeps what Generera counts only together (answeringTogether), whatever band the lessons have.
    const handOver = () => {
      const masters = new MasterLessonsService(api, realtime as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never);
      const config = { getOrThrow: () => ({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', timeoutMs: 1000 }) } as unknown as ConfigService;
      const http = { post: () => { throw new Error('the pre-flight wakes no engine'); } } as unknown as HttpService;
      const proxy = new OptimizationProxyService(api, http, config, masters) as unknown as { prepareSchedule: (tx: unknown, year: string, user: unknown) => Promise<{ ready: boolean; demand?: Array<{ lessonsPerWeek: number }> }> };
      const release = new FillReleaseService(api, masters, versions);
      return {
        demand: async (s: School) => {
          const sent = await api.withRls(s.admin, (tx) => proxy.prepareSchedule(tx, s.yearId, s.admin));
          assert.equal(sent.ready, true);
          return (sent.demand ?? []).reduce((sum, entry) => sum + entry.lessonsPerWeek, 0);
        },
        release: async (s: School, ids: string[]) => {
          const answer = await release.release({ academicYearId: s.yearId, lessonIds: ids } as never, s.admin);
          return { released: answer.released, kept: new Map(answer.kept.map((entry) => [entry.lessonId, entry.reason])) };
        },
        // What the list that offers the hand-over says of each lesson on the board (Gör plats).
        board: async (s: School) => new Map((await api.withRls(s.admin, (tx) => readSwapData(tx, s.admin, s.yearId))).lessons.map((lesson) => [lesson.id, lesson.releaseKept])),
      };
    };
    const postOf = async (s: School, lessonsPerWeek: number, window: { startDate: string | null; endDate: string | null } = { startDate: null, endDate: null }) => {
      await owner.teachingRequirement.deleteMany({ where: { schoolId: s.schoolId } });
      await owner.$executeRaw`INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "startDate", "endDate", "updatedAt")
        VALUES (${s.schoolId}::uuid, ${s.yearId}::uuid, ${s.subjectId}::uuid, ${s.groupId}::uuid, ${s.teacherId}::uuid, ${lessonsPerWeek}::int, 60, 'ALL_WEEKS'::"LessonRecurrence", ${window.startDate}::date, ${window.endDate}::date, now())`;
    };

    await check('(sk3) the rule is Generera\'s own: a term each by hand and parts with no band stay, a part whose other half is parked or removed is handed over, and then the engine is asked for all three', async () => {
      const s = await givenSchool(owner, 'k10');
      const run = handOver();
      const world = async () => {
        await owner.masterLesson.deleteMany({ where: { academicYearId: s.yearId } });
        await postOf(s, 3);
      };
      const hand = { isLocked: true };

      await world();
      const autumn = await lessonOf(s, { dayOfWeek: 3, endDate: plusDays(MONDAYS[20]!, -1), extra: hand, rows: false });
      const spring = await lessonOf(s, { dayOfWeek: 4, startDate: MONDAYS[20]!, teacherId: s.secondTeacherId, extra: hand, rows: false });
      assert.equal(await run.demand(s), 2, 'a term each is one of the three to Generera');
      for (const ids of [[autumn], [spring], [autumn, spring]]) {
        assert.deepEqual(await run.release(s, ids), { released: 0, kept: new Map(ids.map((id) => [id, 'CUT'])) }, 'a term each by hand stays');
      }
      assert.deepEqual([...(await run.board(s)).values()], ['CUT', 'CUT'], 'and the board says the same');

      await world();
      let a = await lessonOf(s, { dayOfWeek: 3, extra: hand });
      let cut = await splits.split(a, { from: MONDAYS[9]! }, s.admin);
      await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { splitOfId: null } });
      assert.deepEqual(await run.release(s, [cut.middle.id]), { released: 0, kept: new Map([[cut.middle.id, 'CUT']]) }, 'a part with no band, as after a file import');

      for (const parked of ['the second', 'the first'] as const) {
        await world();
        a = await lessonOf(s, { dayOfWeek: 3, extra: hand });
        cut = await splits.split(a, { from: MONDAYS[9]! }, s.admin);
        const [set, stays] = parked === 'the second' ? [cut.middle.id, a] : [a, cut.middle.id];
        await owner.masterLesson.update({ where: { id: set }, data: { isParked: true } });
        assert.deepEqual(await run.release(s, [stays]), { released: 1, kept: new Map() }, `${parked} half on the tray: the other is handed over`);
        assert.equal(await run.demand(s), 3, 'and all three are asked for, none of them beside it');
      }

      await world();
      a = await lessonOf(s, { dayOfWeek: 3, extra: hand });
      cut = await splits.split(a, { from: MONDAYS[9]! }, s.admin);
      const last = await splits.split(cut.middle.id, { from: MONDAYS[20]! }, s.admin);
      const all = [a, cut.middle.id, last.middle.id];
      assert.equal((await run.release(s, all)).released, 0, 'the whole chain named at once stays: handed over together, what the school cut for would be gone');
      await owner.masterLesson.delete({ where: { id: cut.middle.id } });
      assert.deepEqual(await run.release(s, [a, last.middle.id]), { released: 2, kept: new Map() }, 'the middle removed: a gap, no chain, both handed over');
      assert.equal(await run.demand(s), 3);
    });

    await check('(sk4) over random boards of one post: no week has more lessons after Lås upp and Generera than after Generera alone, and the board says what the write says', async () => {
      const s = await givenSchool(owner, 'k11');
      const run = handOver();
      // mulberry32: the same boards on every run.
      let state = Number(process.env['PROBE_SEED'] ?? 20261226);
      const random = () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
      const whole = (below: number) => Math.floor(random() * below);
      const chance = (share: number) => random() < share;
      const tally = { boards: 0, released: 0, kept: 0, fewer: 0 };

      for (let world = 0; world < 60; world += 1) {
        await owner.masterLesson.deleteMany({ where: { academicYearId: s.yearId } });
        const period = chance(0.3);
        const first = period ? whole(8) : 0;
        const end = period ? 28 + whole(14) : MONDAYS.length;
        const window = { startDate: period ? MONDAYS[first]! : null, endDate: period ? plusDays(MONDAYS[end]!, -1) : null };
        await postOf(s, 1 + whole(4), window);
        const ids: string[] = [];
        const plant = async (dayOfWeek: number, from: string | null, to: string | null, recurrence: 'ALL_WEEKS' | 'ODD_WEEKS', firstOfChain?: string) => {
          // Mostly the school's own (by hand, locked or not); some the machine's, unlocked or locked.
          const owned = chance(0.85) ? { isLocked: chance(0.5) } : { isGenerated: true, isLocked: chance(0.5) };
          const id = await lessonOf(s, {
            dayOfWeek,
            startDate: from,
            endDate: to,
            recurrence,
            teacherId: chance(0.7) ? s.teacherId : s.secondTeacherId,
            extra: { ...owned, endTime: time(chance(0.8) ? '11:00' : '10:40'), isParked: chance(0.12), ...(firstOfChain && chance(0.5) ? { splitOfId: firstOfChain } : {}) },
            rows: false,
          });
          ids.push(id);
          return id;
        };
        const things = 1 + whole(3);
        for (let thing = 0; thing < things; thing += 1) {
          const dayOfWeek = 1 + thing;
          const recurrence = chance(0.12) ? 'ODD_WEEKS' : 'ALL_WEEKS';
          const kind = random();
          if (kind < 0.65) {
            const cuts = [...new Set(Array.from({ length: 1 + whole(3) }, () => first + 1 + whole(end - first - 2)))].sort((a, b) => a - b);
            const edges = [first, ...cuts, end];
            let firstPart: string | undefined;
            for (let part = 0; part + 1 < edges.length; part += 1) {
              // A removed part leaves a gap.
              if (chance(0.12)) continue;
              const from = part === 0 ? window.startDate : MONDAYS[edges[part]!]!;
              const to = part + 2 === edges.length ? window.endDate : plusDays(MONDAYS[edges[part + 1]!]!, -1);
              const id = await plant(dayOfWeek, from, to, recurrence, firstPart);
              firstPart ??= id;
            }
          } else if (kind < 0.85) {
            await plant(dayOfWeek, window.startDate, window.endDate, recurrence);
          } else {
            const from = first + whole(end - first - 4);
            await plant(dayOfWeek, MONDAYS[from]!, plusDays(MONDAYS[from + 1 + whole(3)]!, -1), recurrence);
          }
        }
        if (ids.length === 0) continue;
        tally.boards += 1;

        // The lessons of each week: what Generera keeps and runs that week, and what it asks the engine to lay in every week of the post.
        const weeks = async () => {
          const kept = await owner.masterLesson.findMany({ where: keptMastersWhere(s.yearId), select: { dayOfWeek: true, recurrence: true, startDate: true, endDate: true } });
          const demand = await run.demand(s);
          return MONDAYS.map((monday, week) => kept.filter((lesson) => runsOn(lesson, day(plusDays(monday, lesson.dayOfWeek - 1)))).length + (week >= first && week < end ? demand : 0));
        };
        const before = await weeks();
        const listed = await run.board(s);
        const everyone = chance(0.4);
        const asked = ids.filter(() => everyone || chance(0.5));
        if (asked.length === 0) asked.push(ids[whole(ids.length)]!);
        const answer = await run.release(s, asked);
        const after = await weeks();
        for (const [week, count] of after.entries()) {
          assert.ok(count <= before[week]!, `board ${world}: the week of ${MONDAYS[week]} has ${count} lessons after Lås upp and ${before[week]} without (asked ${asked.length} of ${ids.length})`);
        }
        for (const id of asked) {
          if (!listed.has(id)) continue;
          assert.equal(listed.get(id), answer.kept.get(id), `board ${world}: the list and the write say the same of a lesson`);
        }
        tally.released += answer.released;
        tally.kept += [...answer.kept.values()].filter((reason) => reason === 'CUT').length;
        tally.fewer += after.some((count, week) => count < before[week]!) ? 1 : 0;
      }
      console.log(`     ${tally.boards} boards: ${tally.released} lessons handed over, ${tally.kept} kept as CUT, ${tally.fewer} boards with a week that lost a surplus lesson`);
      assert.ok(tally.boards >= 50 && tally.released >= 40 && tally.kept >= 40, 'the draw reaches both answers');
    });

    // (sj): the half on the tray (E6-2b).
    await check('(sj) a half that is set aside is the brick, with its own weeks and no new lesson for the whole of the post\'s: laid back, it completes the post and nothing is left', async () => {
      const s = await givenSchool(owner, 'j');
      const a = await lessonOf(s, { dayOfWeek: 3, extra: { isLocked: true } });
      await owner.$executeRaw`INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "updatedAt")
        VALUES (${s.schoolId}::uuid, ${s.yearId}::uuid, ${s.subjectId}::uuid, ${s.groupId}::uuid, ${s.teacherId}::uuid, 1, 60, 'ALL_WEEKS'::"LessonRecurrence", now())`;
      const post = (await owner.teachingRequirement.findFirstOrThrow({ where: { schoolId: s.schoolId }, select: { id: true } })).id;
      const masters = new MasterLessonsService(api, realtime as never, { childrenToName: async () => new Map(), recipientsForLessons: async () => [], notifyUsers: async () => undefined } as never);
      const tray = new BoardTrayService(api, masters);
      const bricks = async () => (await tray.trayOfYear(s.yearId, undefined, s.admin)).bricks;
      assert.equal((await bricks()).length, 0, 'the lesson answers the post');
      const split = await splits.split(a, { from: MONDAYS[9]! }, s.admin);
      assert.equal((await bricks()).length, 0, 'cut in two it still does');
      await owner.$executeRaw`UPDATE "MasterLessons" SET "isParked" = true WHERE id = ${split.middle.id}::uuid`;
      const [brick, ...more] = await bricks();
      assert.equal(more.length, 0, 'one brick: the post is one lesson short');
      assert.equal(brick!.lessonId, split.middle.id, 'the half that is set aside is the brick');
      assert.deepEqual([brick!.startDate, brick!.endDate, brick!.recurrence], [MONDAYS[9]!, null, 'ALL_WEEKS'], 'with its own weeks, not the whole of the post\'s');
      await tray.lay({ academicYearId: s.yearId, postId: post, teacherId: s.teacherId, minutes: 60, partKey: brick!.partKey, dayOfWeek: 3, startTime: '10:00', lessonId: split.middle.id } as never, s.admin);
      assert.equal((await bricks()).length, 0, 'laid back, the half answers the post: nothing is left');
      assert.equal(await owner.masterLesson.count({ where: { schoolId: s.schoolId } }), 2, 'and no lesson was made');
      assert.equal((await owner.masterLesson.findUniqueOrThrow({ where: { id: split.middle.id } })).isParked, false);
    });

    await check('(sh) SS12000: a cut is a cut: the activity A changes, B is new, the moved events have a new version and nothing is filed as gone, also in the week that is now with rows already held', async () => {
      // A läsår around today: its first Monday four weeks ago, so that this week's Monday is in it and its rows before today have been held.
      const today = new Date();
      const monday = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() || 7) - 1));
      const start = iso(new Date(monday.getTime() - 28 * 86_400_000));
      const s = await givenSchool(owner, 'h', { start, end: iso(new Date(monday.getTime() + 200 * 86_400_000)) });
      const a = await lessonOf(s, { dayOfWeek: 1 });
      const rows = await rowsOf(a);
      const thisMonday = iso(monday);
      const held = rows.find((row) => row.date === thisMonday)!;
      assert.ok(held, 'the lesson has a row on this week\'s Monday');
      await owner.attendanceRecord.create({ data: { schoolId: s.schoolId, calendarLessonId: held.id, studentId: s.pupilId, status: 'PRESENT' } });
      await owner.lessonLog.create({ data: { schoolId: s.schoolId, calendarLessonId: held.id, topic: 'Bråk' } });
      const logged = held.id;
      const flow = async () => ({
        versions: new Map<string, string>(
          (await owner.$queryRaw<Array<{ resource: string; entityId: string; xid: string }>>`
            SELECT "resource", "entityId", "xid"::text AS "xid" FROM "Ss12000EntityVersions" WHERE "schoolId" = ${s.schoolId}::uuid`).map((row): [string, string] => [`${row.resource}:${row.entityId}`, row.xid]),
        ),
        tombstones: (await owner.$queryRaw<Array<{ resource: string; emittedId: string }>>`
          SELECT "resource", "emittedId" FROM "Ss12000Tombstones" WHERE "schoolId" = ${s.schoolId}::uuid`).map((row) => `${row.resource}:${row.emittedId}`).sort(),
      });
      const before = await flow();
      const split = await splits.split(a, { from: thisMonday }, s.admin);
      const after = await flow();
      assert.deepEqual(after.tombstones, before.tombstones, 'no gravestone');
      assert.notEqual(after.versions.get(`Activity:${a}`), before.versions.get(`Activity:${a}`), 'the activity A has a new version (it ends earlier)');
      assert.ok(after.versions.has(`Activity:${split.middle.id}`), 'B is a new activity');
      const moved = await rowsOf(split.middle.id);
      assert.ok(moved.some((row) => row.id === held.id), 'the row that was held this week moved with the cut');
      assert.equal(await owner.attendanceRecord.count({ where: { calendarLessonId: held.id } }), 1, 'its attendance stands on it');
      assert.equal(await owner.lessonLog.count({ where: { calendarLessonId: logged } }), 1, 'and its lesson log');
      for (const row of moved) assert.notEqual(after.versions.get(`CalendarEvent:${row.id}`), before.versions.get(`CalendarEvent:${row.id}`), `the event of ${row.date} has a new version`);
      const stayed = await rowsOf(a);
      for (const row of stayed) assert.equal(after.versions.get(`CalendarEvent:${row.id}`), before.versions.get(`CalendarEvent:${row.id}`), `the event of ${row.date} before the cut is as it was`);
      const changed = [...after.versions].filter(([key, value]) => before.versions.get(key) !== value).length;
      console.log(`     versions changed by a cut with ${moved.length} rows moved: ${changed} (the activity A, the activity B and ${moved.length} events: ${moved.length + 2})`);
      assert.equal(changed, moved.length + 2, 'a cut changes the two activities and the events that moved, and nothing else');
    });
  } finally {
    await sweep();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  process.exit(0);
}

void main();
