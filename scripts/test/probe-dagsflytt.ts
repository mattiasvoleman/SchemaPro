// Sond: en lektion flyttas för dagen (V1b, DayMoveService).
//
// POST :id/move/preview säger vad som står emot den nya tiden, PATCH :id/move skriver den. Sonden kör båda genom tjänsten mot en riktig databas, som API-rollen under RLS.
//
//   dm-a  flytten behåller passet: samma id, närvaron, läxan, vikarien och anteckningen till vikarien, och grundschemat är orört
//   dm-b  två flyttar behåller ursprunget; Ångra efter den andra ger den första platsen; tillbaka till ursprunget tömmer märkningen och ger salen
//   dm-c  flyttad och sedan inställd och återaktiverad, och flyttad och sedan vikarie som ångras: tiden och ursprunget står kvar, lärarna följer lektionen
//   dm-d  Flytta tillbaka efter att grundlektionen fått en medlärare, och efter att den tagits bort
//   dm-e  två flyttar av samma pass samtidigt, och två pass till samma tid och sal: en går, den andra vägras
//   dm-f  varje hinder stoppar: lärare, sal, klass, elev, bokning, lov, spärr för dagen och veckan, årskursspärr, marginal, frånvarande vikarie, delad lärare och utlånad sal
//   dm-g  ramtid och lunch får passeras, och bara när de godkänts, båda när båda bryts
//   dm-h  varje vägran: inställt, genomfört, börjat, helg, annan vecka, elev flyttad, vikarieförfrågan, aktivitetens lektion, samma tid
//   dm-i  en ny publicering och en återställd version behåller flytten, och lägger ingen ny lektion på den gamla dagen
//   dm-j  vad som står emot ett flyttat pass där det står sägs: grundschemat prövas mot sina egna tider och ser inte att salen eller läraren är upptagen dit passet flyttats
//   dm-k  Ångra skriver bara om passet står där flytten lade det: efter Byt sal, och efter en flytt till, vägras den och inget ändras
//   dm-l  en dag utanför läsåret vägras, och läsårets sista dag går
//   dm-m  ordinarie lärare som ett vikariebeslut tagit av passet och som är upptagen på den nya tiden sägs, och då kan beslutet verkligen inte ångras; rastvakt sägs
//   dm-n  två flyttar till samma tid och sal som båda prövas innan någon skrivit: dagslåset avgör, en går
//   dm-o  Byt sal mot en flytt till samma sal och timme: en går
//   dm-p  en återinsättning som tagit dagen först: flytten dit vägras
//   dm-q  flerdagslåset (lockDaysOfCancelled) tar samma lås som flyttens, och bara för inställda pass
//   dm-r  en flytt som tagit dagen först: återinsättningen går och svaret säger hindret; frågan före skrivningen säger det, och en annan skola får inget svar
//   dm-s  två gemensamma Ångra över samma två dagar i motsatt ordning går båda
//   dm-t  en sats i återinsättningens fråga som faller tar inte återinsättningen med sig
//   dm-u  en vikarie och en återinsättning för samma lärare samtidigt: vikarien vägras eller återinsättningen säger krocken, i båda ordningarna
//   dm-v  växlingstid och årskursregel sägs inte om ett oflyttat pass där det står, men om ett flyttat; lärarens spärr sägs om båda
//
// Körs som de andra: DATABASE_URL (app_authenticated) och PROBE_OWNER_URL (ägaren). Skapar egna skolor (probe-dagsflytt-*) och en huvudman, och tar bort dem.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { lockDayMoves, lockDaysOfCancelled } from '../../src/calendar/day-lock';
import { DayMoveService } from '../../src/calendar/day-move.service';
import type { ExemptableRule } from '../../src/calendar/lesson-exemption';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { CoverService } from '../../src/cover/cover.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const MARKER = 'probe-dagsflytt';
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
  moves: DayMoveService;
  calendarLessons: CalendarLessonsService;
  cover: CoverService;
  publications: PublicationsService;
  drafts: DraftService;
  reach: DirectReachService;
  masters: MasterLessonsService;
  versions: ScheduleVersionsService;
}
type Mode = 'DIRECT' | 'DRAFT';

/** Where a move goes: weekday and week of the probe's year, a clock and a room. */
interface Place {
  day: number;
  week?: number;
  start: string;
  end: string;
  room: string | null;
}

const LESSONS = [
  { teacher: 'A', group: '7A', dayOfWeek: 2, start: '08:00', end: '09:00', room: 'R1' },
  { teacher: 'B', group: '7B', dayOfWeek: 3, start: '10:00', end: '11:00', room: 'R1' },
  { teacher: 'B', group: '7A', dayOfWeek: 4, start: '13:00', end: '14:00', room: 'R2' },
] as const;

/** A school of its own with three lessons (LESSONS), laid in the calendar, in `mode`. */
async function smallSchool(services: Services, key: string, mode: Mode = 'DIRECT') {
  const { owner, publications, drafts, reach, masters, cover, calendarLessons, moves } = services;
  const slug = `${MARKER}-${key}-${mode.toLowerCase()}`;
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const S = school.id;
  const person = (name: string, role: string, extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: role as never, firstName: name, lastName: 'Flytt', email: `${name.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const adminRow = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const admin: AuthenticatedUser = { authId: adminRow.authId!, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
  const id: Record<string, string> = {};
  const names = new Map<string, string>();
  const authOf: Record<string, string> = {};
  for (const name of ['A', 'B', 'C', 'V']) {
    const row = await person(name, 'TEACHER');
    id[name] = row.id;
    authOf[name] = row.authId!;
    names.set(row.id, name);
  }
  const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
  const subject = await owner.subject.create({ data: { schoolId: S, name: `Ma ${slug}` } });
  const group = async (name: string) => (await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} ${name}`, kind: 'CLASS', gradeLevel: 7 } })).id;
  const groups: Record<string, string> = { '7A': await group('7A'), '7B': await group('7B') };
  const pupil = await person('Elev', 'STUDENT', { studentGroupId: groups['7A'] });
  const rooms: Record<string, string> = {};
  for (const name of ['R1', 'R2', 'R3']) rooms[name] = (await owner.room.create({ data: { schoolId: S, name: `${slug} ${name}`, capacity: 30 } })).id;
  const ids: string[] = [];
  for (const lesson of LESSONS) {
    const row = await owner.masterLesson.create({
      data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: groups[lesson.group]!, teacherId: id[lesson.teacher]!, roomId: rooms[lesson.room]!, dayOfWeek: lesson.dayOfWeek, startTime: clock(lesson.start), endTime: clock(lesson.end) },
    });
    ids.push(row.id);
  }
  await publications.legacyPublish({ academicYearId: year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, admin);
  await reach.acknowledge(admin);
  const publish = async () => {
    if (mode === 'DRAFT') await publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom: YEAR_START } as never, admin);
  };
  if (mode === 'DRAFT') {
    await drafts.switchMode('DRAFT', admin);
    await publish();
  }

  const passId = async (lesson: number, week = 1) =>
    (await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: ids[lesson]!, date: day(dateOf(LESSONS[lesson]!.dayOfWeek, week)) }, select: { id: true } })).id;
  const pass = (lessonId: string) => owner.calendarLesson.findUniqueOrThrow({ where: { id: lessonId }, include: { teachers: true } });
  const roomName = (roomId: string | null) => (roomId === null ? '-' : (Object.entries(rooms).find(([, value]) => value === roomId)?.[0] ?? '?'));
  const at = (value: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' }).format(value);
  /** Where a pass stands: weekday of week 1, clock and room. */
  const stands = async (lessonId: string) => {
    const row = await pass(lessonId);
    return `${iso(row.date)} ${at(row.startsAt)}-${at(row.endsAt)} ${roomName(row.roomId)}`;
  };
  /** What a pass keeps of where it was; null when it is not marked as moved. */
  const origin = async (lessonId: string) => {
    const row = await pass(lessonId);
    return row.movedFromDate === null ? null : `${iso(row.movedFromDate)} ${at(row.movedFromStartsAt!)}-${at(row.movedFromEndsAt!)} ${roomName(row.movedFromRoomId)}`;
  };
  const teachers = async (lessonId: string) => (await pass(lessonId)).teachers.map((t) => `${names.get(t.teacherId) ?? '?'}:${t.role.slice(0, 1)}`).sort().join('+') || '-';
  const target = (place: Place) => ({ date: dateOf(place.day, place.week ?? 1), startTime: place.start, endTime: place.end, roomId: place.room === null ? null : rooms[place.room]! });
  const ask = (lessonId: string, place: Place) => moves.preview(lessonId, target(place), admin);
  const move = async (lessonId: string, place: Place, accept?: ExemptableRule[]) => {
    const { version } = await ask(lessonId, place);
    return moves.move(lessonId, { ...target(place), version, ...(accept ? { accept } : {}) }, admin);
  };
  /** The stops and the rules of a move, as short words. */
  const verdict = async (lessonId: string, place: Place) => {
    const found = await ask(lessonId, place);
    return { stops: found.stops.map((stop) => (stop.kind === 'OTHER_SCHOOL' ? `OTHER_SCHOOL:${stop.resource}` : stop.kind)).sort(), rules: found.rules, notices: found.notices };
  };
  const block = (data: Record<string, unknown>) => owner.availabilityConstraint.create({ data: { schoolId: S, type: 'UNAVAILABLE', ...data } as never });
  const absent = (teacher: string, date: string) => owner.teacherAbsence.create({ data: { schoolId: S, userId: id[teacher]!, startsAt: new Date(`${date}T00:00:00Z`), endsAt: new Date(`${date}T23:00:00Z`) } });
  return { S, admin, id, authOf, names, ids, rooms, groups, year, subject, pupil, publish, passId, pass, stands, origin, teachers, target, ask, move, verdict, block, absent, roomName };
}

type SmallSchool = Awaited<ReturnType<typeof smallSchool>>;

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

const WED_1000 = { day: 3, start: '10:00', end: '11:00' };

async function scenarios(services: Services): Promise<void> {
  const { owner, calendarLessons, cover, masters, moves, publications, versions } = services;

  await check('dm-a: flytten behåller passet, närvaron, läxan, vikarien och anteckningen, och grundschemat är orört', async () => {
    const s = await smallSchool(services, 'a');
    const lessonId = await s.passId(0);
    await calendarLessons.assignSubstitute(lessonId, { teacherId: s.id['V']!, note: 'Ta med passare' } as never, s.admin);
    await owner.attendanceRecord.create({ data: { schoolId: s.S, calendarLessonId: lessonId, studentId: s.pupil.id, status: 'PRESENT' } });
    await owner.lessonLog.create({ data: { schoolId: s.S, calendarLessonId: lessonId, homework: 'Sidan 12' } });
    await owner.lessonSubstituteNote.create({ data: { schoolId: s.S, calendarLessonId: lessonId, body: 'Nyckeln hänger i expeditionen' } });
    const before = await owner.masterLesson.findUniqueOrThrow({ where: { id: s.ids[0]! } });
    await owner.notification.deleteMany({ where: { schoolId: s.S } });

    const moved = await s.move(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' });
    assert.equal(moved.id, lessonId);
    assert.equal(await s.stands(lessonId), `${dateOf(5, 1)} 10:00-11:00 R2`);
    assert.equal(await s.origin(lessonId), `${dateOf(2, 1)} 08:00-09:00 R1`);
    assert.equal(await s.teachers(lessonId), 'V:S');
    assert.equal(await owner.attendanceRecord.count({ where: { calendarLessonId: lessonId } }), 1);
    assert.equal((await owner.lessonLog.findUniqueOrThrow({ where: { calendarLessonId: lessonId } })).homework, 'Sidan 12');
    assert.equal((await owner.lessonSubstituteNote.findUniqueOrThrow({ where: { calendarLessonId: lessonId } })).body, 'Nyckeln hänger i expeditionen');
    assert.match((await s.pass(lessonId)).note ?? '', /Ta med passare/);
    assert.deepEqual(await owner.masterLesson.findUniqueOrThrow({ where: { id: s.ids[0]! } }), before);
    const told = await owner.notification.findMany({ where: { schoolId: s.S, type: 'SCHEDULE_CHANGED' }, select: { userId: true } });
    assert.deepEqual(told.map((row) => (row.userId === s.pupil.id ? 'Elev' : (s.names.get(row.userId) ?? '?'))).sort(), ['Elev', 'V']);
    assert.equal(await owner.calendarLesson.count({ where: { masterLessonId: s.ids[0]!, date: day(dateOf(2, 1)) } }), 0);
  });

  await check('dm-b: två flyttar behåller ursprunget, Ångra ger den första platsen och tillbaka till ursprunget tömmer märkningen', async () => {
    const s = await smallSchool(services, 'b');
    const lessonId = await s.passId(0);
    const home = `${dateOf(2, 1)} 08:00-09:00 R1`;
    await s.move(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' });
    await s.move(lessonId, { day: 1, start: '12:00', end: '13:00', room: 'R3' });
    assert.equal(await s.origin(lessonId), home);
    // Ångra of the second move is a move back to where the first put it.
    await s.move(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' });
    assert.equal(await s.stands(lessonId), `${dateOf(5, 1)} 10:00-11:00 R2`);
    assert.equal(await s.origin(lessonId), home);
    await s.move(lessonId, { day: 2, start: '08:00', end: '09:00', room: 'R1' });
    assert.equal(await s.stands(lessonId), home);
    assert.equal(await s.origin(lessonId), null);
    const row = await s.pass(lessonId);
    assert.deepEqual([row.movedFromStartsAt, row.movedFromEndsAt, row.movedFromRoomId], [null, null, null]);
  });

  await check('dm-c: flyttad, inställd och återaktiverad, och flyttad, med vikarie som ångras', async () => {
    const s = await smallSchool(services, 'c');
    const lessonId = await s.passId(0);
    await s.move(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' });
    const standing = await s.stands(lessonId);
    await calendarLessons.cancel(lessonId, { cause: 'MANUAL' } as never, s.admin);
    assert.equal(await refusedWith(s.ask(lessonId, { day: 1, start: '08:00', end: '09:00', room: 'R1' })), 'DAY_MOVE_NOT_SCHEDULED CANCELLED');
    await calendarLessons.reinstate(lessonId, s.admin);
    assert.equal(await s.stands(lessonId), standing);
    assert.equal(await s.origin(lessonId), `${dateOf(2, 1)} 08:00-09:00 R1`);
    const absence = await s.absent('A', dateOf(5, 1));
    await cover.decide(lessonId, { absenceId: absence.id, kind: 'SUBSTITUTE', expected: 'OPEN', substituteId: s.id['V']! } as never, s.admin);
    await cover.undo(lessonId, absence.id, s.admin);
    assert.equal(await s.teachers(lessonId), 'A:L');
    assert.equal(await s.stands(lessonId), standing);
    assert.equal(await s.origin(lessonId), `${dateOf(2, 1)} 08:00-09:00 R1`);
  });

  await check('dm-d: Flytta tillbaka efter att grundlektionen fått en medlärare', async () => {
    const s = await smallSchool(services, 'd1');
    const lessonId = await s.passId(0);
    await s.move(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' });
    await masters.update(s.ids[0]!, { coTeacherId: s.id['C']! } as never, s.admin);
    await s.move(lessonId, { day: 2, start: '08:00', end: '09:00', room: 'R1' });
    assert.equal(await s.stands(lessonId), `${dateOf(2, 1)} 08:00-09:00 R1`);
    assert.equal(await s.origin(lessonId), null);
    assert.equal(await s.teachers(lessonId), 'A:L+C:A');
  });

  await check('dm-d2: Flytta tillbaka efter att grundlektionen tagits bort, på ett pass med närvaro som står kvar', async () => {
    const s = await smallSchool(services, 'd2');
    const lessonId = await s.passId(0);
    await s.move(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' });
    await owner.attendanceRecord.create({ data: { schoolId: s.S, calendarLessonId: lessonId, studentId: s.pupil.id, status: 'PRESENT' } });
    await masters.remove(s.ids[0]!, s.admin);
    assert.equal((await s.pass(lessonId)).masterLessonId, null);
    await s.move(lessonId, { day: 2, start: '08:00', end: '09:00', room: 'R1' });
    assert.equal(await s.stands(lessonId), `${dateOf(2, 1)} 08:00-09:00 R1`);
    assert.equal(await s.origin(lessonId), null);
  });

  await check('dm-e: två flyttar av samma pass samtidigt, och två pass till samma tid och sal (fem varv)', async () => {
    const s = await smallSchool(services, 'e');
    for (let week = 1; week <= 5; week += 1) {
      const one = await s.passId(0, week);
      const places = [{ day: 1, week, start: '14:00', end: '15:00', room: 'R2' }, { day: 5, week, start: '14:00', end: '15:00', room: 'R2' }] as const;
      const { version } = await s.ask(one, places[0]);
      const same = await Promise.allSettled(places.map((place) => moves.move(one, { ...s.target(place), version }, s.admin)));
      assert.deepEqual(same.map((result) => result.status).sort(), ['fulfilled', 'rejected'], `week ${week}: ${JSON.stringify(same)}`);
      assert.equal(await refusedWith(Promise.reject((same.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason)), 'DAY_MOVE_CHANGED');

      const two = [await s.passId(1, week), await s.passId(2, week)] as const;
      const free = { day: 1, week, start: '09:00', end: '10:00', room: 'R3' };
      const versionsOf = await Promise.all(two.map((lessonId) => s.ask(lessonId, free).then((answer) => answer.version)));
      const raced = await Promise.allSettled(two.map((lessonId, index) => moves.move(lessonId, { ...s.target(free), version: versionsOf[index]! }, s.admin)));
      assert.deepEqual(raced.map((result) => result.status).sort(), ['fulfilled', 'rejected'], `week ${week}: ${JSON.stringify(raced)}`);
      assert.equal(await refusedWith(Promise.reject((raced.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason)), 'DAY_MOVE_TIME_TAKEN');
      assert.equal(await owner.calendarLesson.count({ where: { roomId: s.rooms['R3']!, date: day(dateOf(1, week)) } }), 1);
    }
  });

  await check('dm-f1: lärare, sal, klass och elev som redan har något stoppar', async () => {
    const s = await smallSchool(services, 'f1');
    const [zero, one, two] = [await s.passId(0), await s.passId(1), await s.passId(2)];
    // B teaches the 7A lesson on Thursday 13:00.
    assert.deepEqual((await s.verdict(one, { day: 4, start: '13:00', end: '14:00', room: 'R3' })).stops, ['TEACHER']);
    // R1 holds the 7B lesson on Wednesday 10:00.
    assert.deepEqual((await s.verdict(zero, { ...WED_1000, room: 'R1' })).stops, ['ROOM']);
    // 7A has a lesson on Thursday 13:00.
    assert.deepEqual((await s.verdict(zero, { day: 4, start: '13:00', end: '14:00', room: 'R3' })).stops, ['GROUP']);
    // A pupil of 7A is added to the 7B lesson alone.
    await owner.calendarLessonStudent.create({ data: { schoolId: s.S, calendarLessonId: one, studentId: s.pupil.id } });
    assert.deepEqual((await s.verdict(zero, { ...WED_1000, room: 'R3' })).stops, ['GROUP']);
    await assert.rejects(s.move(zero, { ...WED_1000, room: 'R3' }));
    assert.equal(await s.origin(zero), null);
    assert.equal(await s.origin(two), null);
  });

  await check('dm-f2: bokning, lov, spärr för dagen och för veckan, årskursspärr och marginal stoppar', async () => {
    const s = await smallSchool(services, 'f2');
    const lessonId = await s.passId(0);
    const friday = { day: 5, start: '10:00', end: '11:00', room: 'R2' };
    assert.deepEqual((await s.verdict(lessonId, friday)).stops, []);

    const booking = await owner.roomBooking.create({ data: { schoolId: s.S, roomId: s.rooms['R2']!, bookedById: s.admin.userId!, title: 'Möte', startsAt: new Date(`${dateOf(5, 1)}T08:30:00Z`), endsAt: new Date(`${dateOf(5, 1)}T09:30:00Z`), status: 'APPROVED' } });
    assert.deepEqual((await s.verdict(lessonId, friday)).stops, ['BOOKING']);
    await owner.roomBooking.delete({ where: { id: booking.id } });

    const holiday = await owner.schoolBreak.create({ data: { schoolId: s.S, academicYearId: s.year.id, name: 'Lovdag', startDate: day(dateOf(5, 1)), endDate: day(dateOf(5, 1)) } });
    assert.deepEqual((await s.verdict(lessonId, friday)).stops, ['BREAK']);
    await owner.schoolBreak.delete({ where: { id: holiday.id } });

    for (const data of [
      { resourceType: 'TEACHER', userId: s.id['A']!, date: day(dateOf(5, 1)), startTime: clock('10:00'), endTime: clock('11:00') },
      { resourceType: 'ROOM', roomId: s.rooms['R2']!, dayOfWeek: 5, startTime: clock('10:00'), endTime: clock('11:00') },
      { resourceType: 'STUDENT_GROUP', studentGroupId: s.groups['7A']!, dayOfWeek: 5, startTime: clock('10:30'), endTime: clock('11:30') },
    ]) {
      const made = await s.block(data);
      assert.deepEqual((await s.verdict(lessonId, friday)).stops, ['AVAILABILITY'], data.resourceType);
      await owner.availabilityConstraint.delete({ where: { id: made.id } });
    }

    const grade = await s.block({ resourceType: 'GRADE_LEVEL', dayOfWeek: 5, startTime: clock('10:00'), endTime: clock('11:00'), minGradeLevel: 7, maxGradeLevel: 7 });
    assert.deepEqual(await s.verdict(lessonId, friday), { stops: ['GRADE_RULE'], rules: [], notices: [] });
    assert.equal(await refusedWith(s.move(lessonId, friday, ['FRAME', 'LUNCH'])), 'DAY_MOVE_TIME_TAKEN');
    await owner.availabilityConstraint.delete({ where: { id: grade.id } });

    await owner.frameTime.create({ data: { schoolId: s.S, minGradeLevel: 7, maxGradeLevel: 9, startTime: clock('07:00'), endTime: clock('17:00'), changeoverMinutes: 10 } });
    // 7A's Thursday lesson ends at 14:00, and ten minutes are wanted after it.
    assert.deepEqual((await s.verdict(lessonId, { day: 4, start: '14:00', end: '15:00', room: 'R3' })).stops, ['CHANGEOVER']);
    assert.deepEqual((await s.verdict(lessonId, { day: 4, start: '14:10', end: '15:10', room: 'R3' })).stops, []);
  });

  await check('dm-f3: en vikarie som är frånvarande då stoppar, och lärarens egen frånvaro sägs utan att stoppa', async () => {
    const s = await smallSchool(services, 'f3');
    const lessonId = await s.passId(0);
    await s.absent('A', dateOf(5, 1));
    assert.deepEqual(await s.verdict(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' }), { stops: [], rules: [], notices: ['BECOMES_OPEN'] });
    await calendarLessons.assignSubstitute(lessonId, { teacherId: s.id['V']! } as never, s.admin);
    await s.absent('V', dateOf(5, 1));
    assert.deepEqual((await s.verdict(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' })).stops, ['SUBSTITUTE_ABSENT']);
  });

  await check('dm-f4: en delad lärare och en utlånad sal hos den andra skolan stoppar', async () => {
    const s = await smallSchool(services, 'f4');
    const other = await smallSchool(services, 'f4b');
    const huvudman = await owner.huvudman.create({ data: { name: `${MARKER} huvudman` } });
    await owner.huvudmanSchool.createMany({ data: [{ schoolId: s.S, huvudmanId: huvudman.id }, { schoolId: other.S, huvudmanId: huvudman.id }] });
    // A's login holds a row at both schools, and both have marked it shared.
    // (A row takes a login another row holds only when the transaction names it, as the invitation does.)
    await owner.$transaction([
      owner.$executeRaw`SELECT set_config('app.login_join', ${other.id['A']!}, true)`,
      owner.user.update({ where: { id: other.id['A']! }, data: { authId: s.authOf['A']! } }),
    ]);
    await owner.sharedTeacherMark.createMany({ data: [{ schoolId: s.S, teacherId: s.id['A']!, withSchoolId: other.S }, { schoolId: other.S, teacherId: other.id['A']!, withSchoolId: s.S }] });
    await owner.masterLesson.create({
      data: { schoolId: other.S, academicYearId: other.year.id, subjectId: other.subject.id, studentGroupId: other.groups['7A']!, teacherId: other.id['A']!, dayOfWeek: 5, startTime: clock('10:00'), endTime: clock('11:00') },
    });
    const lessonId = await s.passId(0);
    const shared = await s.ask(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' });
    assert.deepEqual(shared.stops, [{ kind: 'OTHER_SCHOOL', resource: 'TEACHER', schools: [`${MARKER}-f4b-direct`] }]);

    await owner.roomLoan.create({
      data: { ownerSchoolId: s.S, roomId: s.rooms['R2']!, borrowerSchoolId: other.S, localRoomId: other.rooms['R3']!, dayOfWeek: 5, startTime: clock('13:00'), endTime: clock('14:00'), startDate: day(YEAR_START), endDate: day(YEAR_END), status: 'APPROVED', decidedAt: new Date() },
    });
    const lent = await s.ask(lessonId, { day: 5, start: '13:00', end: '14:00', room: 'R2' });
    assert.deepEqual(lent.stops, [{ kind: 'OTHER_SCHOOL', resource: 'ROOM', schools: [`${MARKER}-f4b-direct`] }]);
    await assert.rejects(s.move(lessonId, { day: 5, start: '13:00', end: '14:00', room: 'R2' }));

    await owner.roomLoan.create({
      data: { ownerSchoolId: other.S, roomId: other.rooms['R1']!, borrowerSchoolId: s.S, localRoomId: s.rooms['R3']!, dayOfWeek: 1, startTime: clock('08:00'), endTime: clock('09:00'), startDate: day(YEAR_START), endDate: day(YEAR_END), status: 'APPROVED', decidedAt: new Date() },
    });
    const outside = await s.ask(lessonId, { day: 5, start: '13:00', end: '14:00', room: 'R3' });
    assert.deepEqual(outside.stops, [{ kind: 'OTHER_SCHOOL', resource: 'ROOM', schools: [] }]);
    assert.equal(await s.origin(lessonId), null);
  });

  await check('dm-g: ramtid och lunch får passeras, bara godkända, båda när båda bryts', async () => {
    const s = await smallSchool(services, 'g');
    const lessonId = await s.passId(0);
    await owner.frameTime.create({ data: { schoolId: s.S, minGradeLevel: 7, maxGradeLevel: 9, startTime: clock('08:00'), endTime: clock('15:00') } });
    await owner.lunchSitting.create({ data: { schoolId: s.S, academicYearId: s.year.id, studentGroupId: s.groups['7A']!, dayOfWeek: 5, startTime: clock('11:00'), endTime: clock('11:30') } });
    const late = { day: 1, start: '14:30', end: '15:30', room: 'R2' };
    const meal = { day: 5, start: '11:00', end: '12:00', room: 'R2' };
    assert.deepEqual(await s.verdict(lessonId, late), { stops: [], rules: ['FRAME'], notices: [] });
    assert.deepEqual(await s.verdict(lessonId, meal), { stops: [], rules: ['LUNCH'], notices: [] });
    assert.equal(await refusedWith(s.move(lessonId, late)), 'DAY_MOVE_RULES FRAME');
    assert.equal(await refusedWith(s.move(lessonId, late, ['LUNCH'])), 'DAY_MOVE_RULES FRAME');
    assert.equal(await s.origin(lessonId), null);

    // A frame that ends at 11:45 on Fridays: the meal time is outside it too.
    await owner.frameTime.create({ data: { schoolId: s.S, minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: 5, startTime: clock('08:00'), endTime: clock('11:45') } });
    assert.deepEqual((await s.verdict(lessonId, meal)).rules, ['FRAME', 'LUNCH']);
    assert.equal(await refusedWith(s.move(lessonId, meal, ['FRAME'])), 'DAY_MOVE_RULES LUNCH');
    await s.move(lessonId, meal, ['FRAME', 'LUNCH']);
    assert.equal(await s.stands(lessonId), `${dateOf(5, 1)} 11:00-12:00 R2`);
  });

  await check('dm-h: varje vägran säger sitt', async () => {
    const s = await smallSchool(services, 'h');
    const friday = { day: 5, start: '10:00', end: '11:00', room: 'R2' };
    const asked = (lessonId: string, place: Place = friday) => refusedWith(s.ask(lessonId, place));
    const at = async (week: number) => s.passId(0, week);
    const inWeek = (week: number) => ({ ...friday, week });

    const cancelled = await at(1);
    await calendarLessons.cancel(cancelled, { cause: 'MANUAL' } as never, s.admin);
    assert.equal(await asked(cancelled), 'DAY_MOVE_NOT_SCHEDULED CANCELLED');

    const completed = await at(2);
    await owner.calendarLesson.update({ where: { id: completed }, data: { status: 'COMPLETED' } });
    assert.equal(await asked(completed, inWeek(2)), 'DAY_MOVE_NOT_SCHEDULED COMPLETED');

    const started = await at(3);
    await owner.calendarLesson.update({ where: { id: started }, data: { date: day('2020-08-18'), startsAt: new Date('2020-08-18T06:00:00Z'), endsAt: new Date('2020-08-18T07:00:00Z') } });
    assert.equal(await asked(started, inWeek(3)), 'DAY_MOVE_STARTED');

    const ahead = await at(4);
    assert.equal(await asked(ahead, { ...inWeek(4), day: 6 }), 'DAY_MOVE_NOT_A_SCHOOL_DAY');
    assert.equal(await asked(ahead, inWeek(5)), 'DAY_MOVE_OTHER_WEEK');
    assert.equal(await asked(ahead, { day: 2, week: 4, start: '08:00', end: '09:00', room: 'R2' }), 'DAY_MOVE_NOTHING_CHANGES');
    assert.equal(await asked(ahead, { ...inWeek(4), end: '10:00' }), 'DAY_MOVE_END_BEFORE_START');

    // A parallel lesson of the same hour, for the pupil to be moved to.
    const at4 = await s.pass(ahead);
    const toLesson = (await owner.calendarLesson.create({ data: { schoolId: s.S, subjectId: s.subject.id, studentGroupId: s.groups['7B']!, date: at4.date, startsAt: at4.startsAt, endsAt: at4.endsAt, status: 'SCHEDULED' } })).id;
    const pupilMove = await owner.lessonPupilMove.create({ data: { schoolId: s.S, studentId: s.pupil.id, fromLessonId: ahead, toLessonId: toLesson } });
    assert.equal(await asked(ahead, inWeek(4)), 'DAY_MOVE_PUPIL_MOVED');
    assert.equal(await asked(toLesson, inWeek(4)), 'DAY_MOVE_PUPIL_MOVED');
    await owner.lessonPupilMove.delete({ where: { id: pupilMove.id } });

    const wanted = await at(5);
    const absence = await s.absent('A', dateOf(2, 5));
    const request = await owner.coverRequest.create({ data: { schoolId: s.S, expiresAt: new Date(`${dateOf(2, 5)}T00:00:00Z`) } });
    await owner.coverRequestLesson.create({ data: { schoolId: s.S, requestId: request.id, absenceId: absence.id, calendarLessonId: wanted } });
    assert.equal(await asked(wanted, inWeek(5)), 'DAY_MOVE_COVER_REQUEST');

    const replaced = await at(6);
    const batch = await owner.cancellationBatch.create({
      data: { schoolId: s.S, academicYearId: s.year.id, name: `${MARKER} temadag`, cause: 'EVENT', fromDate: day(dateOf(1, 6)), toDate: day(dateOf(5, 6)), scope: 'GROUPS', groupIds: [s.groups['7A']!] },
    });
    const activity = await owner.scheduleActivity.create({ data: { schoolId: s.S, academicYearId: s.year.id, batchId: batch.id, replacementSubjectId: s.subject.id } });
    await owner.scheduleActivityLesson.create({ data: { schoolId: s.S, activityId: activity.id, calendarLessonId: replaced, studentGroupId: s.groups['7A']!, date: day(dateOf(2, 6)) } });
    assert.equal(await asked(replaced, inWeek(6)), 'DAY_MOVE_ACTIVITY');
  });

  for (const mode of ['DIRECT', 'DRAFT'] as const) {
    await check(`dm-i ${mode}: en ny publicering och en återställd version behåller flytten`, async () => {
      const s = await smallSchool(services, 'i', mode);
      const lessonId = await s.passId(0);
      await s.move(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' });
      const standing = await s.stands(lessonId);
      const home = await s.origin(lessonId);
      const onePass = async () => {
        assert.equal(await s.stands(lessonId), standing);
        assert.equal(await s.origin(lessonId), home);
        assert.equal(await owner.calendarLesson.count({ where: { masterLessonId: s.ids[0]!, date: { gte: day(dateOf(1, 1)), lte: day(dateOf(5, 1)) } } }), 1);
      };
      if (mode === 'DRAFT') await s.publish();
      else await publications.legacyPublish({ academicYearId: s.year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, s.admin);
      await onePass();
      const version = await versions.create(s.year.id, 'före återställningen', s.admin);
      await versions.restore(version.id, s.admin);
      if (mode === 'DRAFT') await s.publish();
      await onePass();
    });
  }
}

async function standingScenario(services: Services): Promise<void> {
  const { masters, moves, calendarLessons } = services;

  await check('dm-j: en sal och en lärare som blir upptagna där det flyttade passet står sägs, och inget annat', async () => {
    const s = await smallSchool(services, 'j');
    const lessonId = await s.passId(0);
    await s.move(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R1' });
    const friday = dateOf(5, 1);
    const said = async (date = friday) =>
      (await moves.standing(date, s.admin)).map((row) => `${row.lessonId === lessonId ? 'flyttad' : 'annan'} ${row.stops.map((stop) => stop.kind).sort().join('+')}`);
    assert.deepEqual(await said(), []);

    // 7B:s lektion flyttas i grundschemat till fredagen 10.00 i R1. Mot grundschemat går det: det flyttade passets lektion står på tisdagen.
    await masters.update(s.ids[1]!, { dayOfWeek: 5, roomId: s.rooms['R1'] } as never, s.admin);
    assert.deepEqual(await said(), ['flyttad ROOM']);
    // Lektionen får 7B:s lärare: det flyttade passet följer med, och läraren är upptagen då.
    await masters.update(s.ids[0]!, { teacherId: s.id['B'] } as never, s.admin);
    assert.equal(await s.teachers(lessonId), 'B:L');
    assert.deepEqual(await said(), ['flyttad ROOM+TEACHER']);
    // Ett annat datum har inget flyttat pass, och ett inställt pass prövas inte.
    assert.deepEqual(await said(dateOf(5, 2)), []);
    await calendarLessons.cancel(lessonId, { cause: 'MANUAL' } as never, s.admin);
    assert.deepEqual(await said(), []);
  });
}

async function followUpScenarios(services: Services): Promise<void> {
  const { owner, calendarLessons, cover, moves } = services;

  await check('dm-k: Ångra skriver bara om passet står där flytten lade det', async () => {
    const s = await smallSchool(services, 'k');
    const lessonId = await s.passId(0);
    const home: Place = { day: 2, start: '08:00', end: '09:00', room: 'R1' };
    const there: Place = { day: 5, start: '10:00', end: '11:00', room: 'R2' };
    await s.move(lessonId, there);
    const undo = async () => {
      const from = s.target(there);
      const { version } = await moves.preview(lessonId, { ...s.target(home), from }, s.admin);
      return moves.move(lessonId, { ...s.target(home), from, version }, s.admin);
    };

    await calendarLessons.changeRoom(lessonId, { roomId: s.rooms['R3']! }, s.admin);
    assert.equal(await refusedWith(undo()), 'DAY_MOVE_MOVED_SINCE');
    assert.equal(await s.stands(lessonId), `${dateOf(5, 1)} 10:00-11:00 R3`);
    await s.move(lessonId, { day: 1, start: '12:00', end: '13:00', room: 'R2' });
    assert.equal(await refusedWith(undo()), 'DAY_MOVE_MOVED_SINCE');
    assert.equal(await s.stands(lessonId), `${dateOf(1, 1)} 12:00-13:00 R2`);

    // Back where the move put it, the same Ångra goes through.
    await s.move(lessonId, there);
    await undo();
    assert.equal(await s.stands(lessonId), `${dateOf(2, 1)} 08:00-09:00 R1`);
    assert.equal(await s.origin(lessonId), null);
  });

  await check('dm-l: en dag utanför läsåret vägras', async () => {
    const s = await smallSchool(services, 'l');
    const lessonId = await s.passId(0);
    await owner.academicYear.update({ where: { id: s.year.id }, data: { endDate: day(dateOf(4, 1)) } });
    assert.equal(await refusedWith(s.ask(lessonId, { day: 5, start: '10:00', end: '11:00', room: 'R2' })), 'DAY_MOVE_OUTSIDE_YEAR');
    assert.deepEqual((await s.verdict(lessonId, { day: 4, start: '09:00', end: '10:00', room: 'R2' })).stops, []);
  });

  await check('dm-m: ordinarie lärare som ett beslut tagit av passet och som är upptagen då sägs, och rastvakt sägs', async () => {
    const s = await smallSchool(services, 'm');
    const lessonId = await s.passId(0);
    const absence = await s.absent('A', dateOf(2, 1));
    await cover.decide(lessonId, { absenceId: absence.id, kind: 'SUBSTITUTE', expected: 'OPEN', substituteId: s.id['V']! } as never, s.admin);
    const friday: Place = { day: 5, start: '10:00', end: '11:00', room: 'R2' };
    assert.deepEqual((await s.verdict(lessonId, friday)).notices, ['LEAVES_ABSENCE']);

    const area = await owner.supervisionArea.create({ data: { schoolId: s.S, name: `${MARKER} gården` } });
    await owner.supervisionShift.create({ data: { schoolId: s.S, academicYearId: s.year.id, areaId: area.id, userId: s.id['V']!, dayOfWeek: 5, startTime: clock('10:40'), endTime: clock('11:00') } });
    assert.deepEqual((await s.verdict(lessonId, friday)).notices, ['LEAVES_ABSENCE', 'SUPERVISION']);

    // A has another lesson on Friday at the new time.
    const at = await s.ask(lessonId, friday);
    await owner.calendarLesson.create({
      data: { schoolId: s.S, subjectId: s.subject.id, studentGroupId: s.groups['7B']!, date: day(dateOf(5, 1)), startsAt: new Date(`${dateOf(5, 1)}T08:00:00Z`), endsAt: new Date(`${dateOf(5, 1)}T09:00:00Z`), status: 'SCHEDULED', teachers: { create: [{ teacherId: s.id['A']!, role: 'LEAD' }] } },
    });
    const verdict = await s.verdict(lessonId, friday);
    assert.deepEqual(verdict.stops, []);
    assert.deepEqual(verdict.notices, ['LEAVES_ABSENCE', 'REGULAR_TEACHER_BUSY', 'SUPERVISION']);
    assert.ok(at.version);

    // And so it is: moved there, the decision cannot be undone.
    await s.move(lessonId, friday);
    assert.equal(await refusedWith(cover.undo(lessonId, absence.id, s.admin)), 'COVER_UNDO_CLASH');
  });

  await check('dm-n: två flyttar till samma tid och sal som båda prövas innan någon skrivit: dagslåset avgör', async () => {
    const s = await smallSchool(services, 'n');
    // Two teachers and two classes, so that only the day and the room are shared.
    const two = [await s.passId(0), await s.passId(1)] as const;
    const free: Place = { day: 1, start: '09:00', end: '10:00', room: 'R3' };
    const versionsOf = await Promise.all(two.map((lessonId) => s.ask(lessonId, free).then((answer) => answer.version)));
    let taken!: () => void;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const holding = new Promise<void>((resolve) => (taken = resolve));
    // No row of the lessons is written while the table is held; reads and row locks go through. Both moves get as far as they can without writing.
    const holder = owner.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe('LOCK TABLE "CalendarLessons" IN SHARE MODE');
        taken();
        await held;
      },
      { timeout: 30_000 },
    );
    await holding;
    const raced = Promise.allSettled(two.map((lessonId, index) => moves.move(lessonId, { ...s.target(free), version: versionsOf[index]! }, s.admin)));
    let waiting = 0;
    for (let turn = 0; turn < 100 && waiting < 2; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const [row] = await owner.$queryRaw<Array<{ waiting: number }>>`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      waiting = row!.waiting;
    }
    release();
    await holder;
    const results = await raced;
    assert.equal(waiting, 2, 'both moves were waiting before anything was written');
    assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected'], JSON.stringify(results));
    assert.equal(await refusedWith(Promise.reject((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason)), 'DAY_MOVE_TIME_TAKEN');
    assert.equal(await owner.calendarLesson.count({ where: { roomId: s.rooms['R3']!, date: day(dateOf(1, 1)) } }), 1);
  });
}

/**
 * Starts `first`, then `second`, with no row of the lessons writable, and lets them go when both are waiting: each has read and locked as far as it can, and neither has written.
 * What happens then is decided by the locks they took.
 */
async function race<A, B>(owner: PrismaClient, first: () => Promise<A>, second: () => Promise<B>): Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]> {
  let taken!: () => void;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const holding = new Promise<void>((resolve) => (taken = resolve));
  // Reads and row locks go through a SHARE lock on the table; writes wait.
  const holder = owner.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe('LOCK TABLE "CalendarLessons" IN SHARE MODE');
      taken();
      await held;
    },
    { timeout: 30_000 },
  );
  await holding;
  const waiting = async (count: number) => {
    let found = 0;
    for (let turn = 0; turn < 100 && found < count; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const [row] = await owner.$queryRaw<Array<{ waiting: number }>>`SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      found = row!.waiting;
    }
    return found;
  };
  const one = Promise.allSettled([first()]);
  const firstWaits = await waiting(1);
  const two = Promise.allSettled([second()]);
  const bothWait = await waiting(2);
  release();
  await holder;
  const results: [PromiseSettledResult<A>, PromiseSettledResult<B>] = [(await one)[0]!, (await two)[0]!];
  assert.deepEqual([firstWaits, bothWait], [1, 2], 'both were waiting before anything was written');
  return results;
}

async function dayLockScenarios(services: Services): Promise<void> {
  const { owner, calendarLessons, masters, moves } = services;
  const monday: Place = { day: 1, start: '09:00', end: '10:00', room: 'R3' };

  await check('dm-o: Byt sal mot en flytt till samma sal och timme: en går', async () => {
    const s = await smallSchool(services, 'o');
    const [mover, roomed] = [await s.passId(0), await s.passId(1)];
    await s.move(roomed, { ...monday, room: 'R2' });
    const { version } = await s.ask(mover, monday);
    const results = await race(
      owner,
      () => moves.move(mover, { ...s.target(monday), version }, s.admin),
      () => calendarLessons.changeRoom(roomed, { roomId: s.rooms['R3']! }, s.admin),
    );
    assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected'], JSON.stringify(results));
    assert.equal(await owner.calendarLesson.count({ where: { roomId: s.rooms['R3']!, date: day(dateOf(1, 1)), status: 'SCHEDULED' } }), 1);
  });

  await check('dm-p: en återinsättning som tagit dagen först: flytten dit vägras', async () => {
    const s = await smallSchool(services, 'p');
    const [mover, cancelled] = [await s.passId(0), await s.passId(1)];
    await s.move(cancelled, monday);
    await calendarLessons.cancel(cancelled, { cause: 'MANUAL' } as never, s.admin);
    const { version } = await s.ask(mover, monday);
    const [reinstated, moved] = await race(
      owner,
      () => calendarLessons.reinstate(cancelled, s.admin),
      () => moves.move(mover, { ...s.target(monday), version }, s.admin),
    );
    assert.equal(reinstated.status, 'fulfilled', JSON.stringify(reinstated));
    assert.equal(moved.status, 'rejected', JSON.stringify(moved));
    assert.equal(await refusedWith(Promise.reject((moved as PromiseRejectedResult).reason)), 'DAY_MOVE_TIME_TAKEN');
    assert.equal(await owner.calendarLesson.count({ where: { roomId: s.rooms['R3']!, date: day(dateOf(1, 1)), status: 'SCHEDULED' } }), 1);
  });

  await check('dm-q: flerdagslåset tar samma lås som flyttens, och bara för inställda pass', async () => {
    const s = await smallSchool(services, 'q');
    const [cancelled, standing] = [await s.passId(0), await s.passId(1)];
    await calendarLessons.cancel(cancelled, { cause: 'MANUAL' } as never, s.admin);
    const taken = async (lessonId: string, date: string) =>
      owner.$transaction(async (tx) => {
        await lockDayMoves(tx as never, s.S, date);
        return owner.$transaction(async (other) => {
          await other.$executeRawUnsafe(`SET LOCAL lock_timeout = '300ms'`);
          try {
            await lockDaysOfCancelled(other as never, [lessonId]);
          } catch (error) {
            assert.match(String((error as Error).message), /lock timeout|55P03/);
            return false;
          }
          return true;
        });
      });
    assert.equal(await taken(cancelled, dateOf(2, 1)), false, 'the cancelled lesson’s day is the move’s own lock');
    assert.equal(await taken(standing, dateOf(3, 1)), true, 'a lesson that is not cancelled takes no day');
  });

  await check('dm-r: en flytt som tagit dagen först: återinsättningen går och säger att salen är upptagen', async () => {
    const s = await smallSchool(services, 'r');
    const other = await smallSchool(services, 'r2');
    const [mover, cancelled] = [await s.passId(0), await s.passId(1)];
    await s.move(cancelled, monday);
    await calendarLessons.cancel(cancelled, { cause: 'MANUAL' } as never, s.admin);
    assert.deepEqual(await moves.standingStops([cancelled], s.admin), [], 'nothing stands against it yet');
    const { version } = await s.ask(mover, monday);
    const [moved, reinstated] = await race(
      owner,
      () => moves.move(mover, { ...s.target(monday), version }, s.admin),
      () => moves.reinstate(cancelled, s.admin),
    );
    assert.equal(moved.status, 'fulfilled', JSON.stringify(moved));
    assert.equal(reinstated.status, 'fulfilled', JSON.stringify(reinstated));
    const answer = (reinstated as PromiseFulfilledResult<Awaited<ReturnType<typeof moves.reinstate>>>).value;
    assert.deepEqual([answer.status, answer.stops?.map((stop) => stop.kind)], ['SCHEDULED', ['ROOM']]);
    const standing = await moves.standingStops([cancelled, mover], s.admin);
    assert.deepEqual(standing.map((row) => [row.lessonId, row.status, row.stops.map((stop) => stop.kind)]), [[cancelled, 'SCHEDULED', ['ROOM']], [mover, 'SCHEDULED', ['ROOM']]]);
    await calendarLessons.cancel(cancelled, { cause: 'MANUAL' } as never, s.admin);
    assert.deepEqual((await moves.standingStops([cancelled], s.admin)).map((row) => [row.status, row.stops.map((stop) => stop.kind)]), [['CANCELLED', ['ROOM']]], 'asked before it is reinstated');
    assert.deepEqual(await moves.standingStops([cancelled], other.admin), [], 'another school is answered nothing');
  });

  await check('dm-t: en sats i frågan som faller: lektionen är återinsatt och svaret säger inget', async () => {
    const s = await smallSchool(services, 't');
    const cancelled = await s.passId(1);
    await calendarLessons.cancel(cancelled, { cause: 'MANUAL' } as never, s.admin);
    // The judge's own read of the clash rule is made to fail in the database, as any statement of it might: the transaction it ran in is aborted.
    const findConflicts = masters.findConflicts;
    let asked = 0;
    masters.findConflicts = (async (client: PrismaClient) => {
      asked += 1;
      await client.$queryRaw`SELECT 1 / 0`;
      return [];
    }) as typeof masters.findConflicts;
    try {
      const answer = await moves.reinstate(cancelled, s.admin);
      assert.deepEqual([asked, answer.status, 'stops' in answer], [1, 'SCHEDULED', false]);
    } finally {
      masters.findConflicts = findConflicts;
    }
    assert.equal((await owner.calendarLesson.findUniqueOrThrow({ where: { id: cancelled } })).status, 'SCHEDULED');
  });

  await check('dm-u: en vikarie och en återinsättning för samma lärare samtidigt, i båda ordningarna: ingen dubbelbokning går igenom osagd', async () => {
    for (const first of ['reinstatement', 'substitute'] as const) {
      const s = await smallSchool(services, `u-${first}`);
      const [cancelled, other] = [await s.passId(0), await s.passId(1)];
      // B's lesson is moved to the hour of A's, which is cancelled: A is then free for it, and is put there as its vikarie.
      await s.move(other, { day: 2, start: '08:00', end: '09:00', room: 'R3' });
      await calendarLessons.cancel(cancelled, { cause: 'MANUAL' } as never, s.admin);
      const reinstate = () => moves.reinstate(cancelled, s.admin);
      const substitute = () => calendarLessons.assignSubstitute(other, { teacherId: s.id['A']!, note: 'vikarie' } as never, s.admin);
      if (first === 'reinstatement') {
        const [reinstated, put] = await race(owner, reinstate, substitute);
        assert.equal(reinstated.status, 'fulfilled', JSON.stringify(reinstated));
        assert.equal(put.status, 'rejected', JSON.stringify(put));
        assert.match(await refusedWith(Promise.reject((put as PromiseRejectedResult).reason)), /^SUBSTITUTE_HAS_LESSON/);
      } else {
        const [put, reinstated] = await race(owner, substitute, reinstate);
        assert.deepEqual([put.status, reinstated.status], ['fulfilled', 'fulfilled'], JSON.stringify([put, reinstated]));
        const answer = (reinstated as PromiseFulfilledResult<Awaited<ReturnType<typeof moves.reinstate>>>).value;
        assert.deepEqual(answer.stops?.map((stop) => stop.kind), ['TEACHER']);
      }
    }
  });

  await check('dm-v: växlingstid och årskursregel sägs inte om ett oflyttat pass där det står, men om ett flyttat', async () => {
    const s = await smallSchool(services, 'v');
    const [still, moved] = [await s.passId(0), await s.passId(2)];
    // 7A's Tuesday lesson stands where the grundschema laid it; 7A's Thursday lesson is moved to the hour that follows it.
    await s.move(moved, { day: 2, start: '09:00', end: '10:00', room: 'R2' });
    const said = async () => (await moves.standingStops([still, moved], s.admin)).map((row) => [row.lessonId === still ? 'still' : 'moved', row.stops.map((stop) => stop.kind).sort()]);
    await owner.frameTime.create({ data: { schoolId: s.S, minGradeLevel: 7, maxGradeLevel: 9, startTime: clock('07:00'), endTime: clock('17:00'), changeoverMinutes: 10 } });
    assert.deepEqual(await said(), [['moved', ['CHANGEOVER']]]);
    await s.block({ resourceType: 'GRADE_LEVEL', dayOfWeek: 2, startTime: clock('08:00'), endTime: clock('10:00'), minGradeLevel: 7, maxGradeLevel: 7 });
    assert.deepEqual(await said(), [['moved', ['CHANGEOVER', 'GRADE_RULE']]]);
    await s.block({ resourceType: 'TEACHER', userId: s.id['A']!, dayOfWeek: 2, startTime: clock('08:00'), endTime: clock('09:00') });
    assert.deepEqual(await said(), [['still', ['AVAILABILITY']], ['moved', ['CHANGEOVER', 'GRADE_RULE']]]);
  });

  await check('dm-s: två gemensamma Ångra över samma två dagar i motsatt ordning går båda', async () => {
    const s = await smallSchool(services, 's');
    // B's Wednesday lesson is put on A's Tuesdays, so that the two teachers' cancellations lie on the same two days. Each is away for their own lesson alone: an absence over
    // the other's lesson would have both bulks queue on that teacher's lock before either reaches a day.
    const items: Record<string, Array<{ lessonId: string; absenceId: string; expected: string }>> = { A: [], B: [] };
    for (const week of [1, 2]) {
      const tuesday = dateOf(2, week);
      const [a, b] = [await s.passId(0, week), await s.passId(1, week)];
      const row = await s.pass(b);
      const back = (value: Date) => new Date(value.getTime() - 24 * 3600 * 1000);
      await owner.calendarLesson.update({ where: { id: b }, data: { date: day(tuesday), startsAt: back(row.startsAt), endsAt: back(row.endsAt) } });
      for (const [teacher, lessonId] of [['A', a], ['B', b]] as const) {
        const { startsAt, endsAt } = await s.pass(lessonId);
        const absence = await owner.teacherAbsence.create({ data: { schoolId: s.S, userId: s.id[teacher]!, startsAt, endsAt } });
        await services.cover.decide(lessonId, { absenceId: absence.id, kind: 'CANCELLED', expected: 'OPEN' } as never, s.admin);
        items[teacher]!.push({ lessonId, absenceId: absence.id, expected: 'CANCELLED' });
      }
    }
    const results = await race(
      owner,
      () => services.cover.bulk({ action: 'UNDO', items: items['A']! } as never, s.admin),
      () => services.cover.bulk({ action: 'UNDO', items: [...items['B']!].reverse() } as never, s.admin),
    );
    assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'fulfilled'], String((results.find((result) => result.status === 'rejected') as PromiseRejectedResult | undefined)?.reason));
    assert.equal(await owner.calendarLesson.count({ where: { id: { in: [...items['A']!, ...items['B']!].map((item) => item.lessonId) }, status: 'SCHEDULED' } }), 4);
  });
}

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined, notifyLessonsChanged: async () => undefined, notifyCoverBoardChanged: () => undefined };
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: async () => undefined } as never);
  const calendar = new CalendarService(api);
  const calendarLessons = new CalendarLessonsService(api, realtime as never, notifications);
  const versions = new ScheduleVersionsService(api, notifications);
  const masters = new MasterLessonsService(api, realtime as never, notifications);
  const services: Services = {
    owner,
    api,
    moves: new DayMoveService(api, masters, calendarLessons, notifications, realtime as never),
    calendarLessons,
    cover: new CoverService(api, realtime as never, notifications, calendarLessons),
    publications: new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime as never, versions),
    drafts: new DraftService(api, calendar, versions, realtime as never),
    reach: new DirectReachService(api),
    masters,
    versions,
  };

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
    await owner.huvudman.deleteMany({ where: { name: { startsWith: MARKER } } });
  };
  await sweep();
  try {
    await scenarios(services);
    await standingScenario(services);
    await followUpScenarios(services);
    await dayLockScenarios(services);
  } finally {
    await sweep();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('probe-dagsflytt: ok');
  process.exit(0);
}

void main();
