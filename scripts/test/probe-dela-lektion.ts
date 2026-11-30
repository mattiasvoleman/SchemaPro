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
 *   (se) nekandena: en måndag som inte är en, ingenting från veckan, en förlagd lektion, Utkast, en lektion som inte finns;
 *   (sf) sammanslagning: dela och slå ihop ger tillbaka lektionen och alla rader på den; lärare som skiljer, en lucka och veckor som överlappar nekas; kandidaterna;
 *   (sg) egenskapen över slumpade världar: varje datum lektionen kördes på körs av exakt en halva, varje rad ligger på halvan som äger dess datum, och dela och slå ihop
 *        ger tillbaka fönstret och raderna;
 *   (sh) SS12000: en delning är en delning (aktiviteten A ändras, B är ny, de flyttade händelserna har en ny version) och ingen gravsten, också när måndagen är innevarande
 *        veckas och rader redan hållits (närvaro och logg står kvar på sina rader).
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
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
  const splits = new LessonSplitService(api, realtime);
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
    const master = await owner.masterLesson.create({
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
    });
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

    await check('(se) what is refused: a day that is no Monday, nothing from the week, a placed lesson, Utkast, a lesson that is not there', async () => {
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
      await refused(splits.split(await lessonOf(s, { dayOfWeek: 5 }), { from: MONDAYS[3]! }, s.admin), 409, 'SPLIT_NOT_IN_DRAFT');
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
      await owner.masterLesson.update({ where: { id: cut.middle.id }, data: { startDate: day(MONDAYS[5]!) } });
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
