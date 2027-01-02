// Sond: veckan minns salen en lektion stod i innan den byttes för dagen (A4b, CalendarLessons.roomChangedFromId).
//
// Varje skrivare av salen körs genom sin tjänst mot en riktig databas, som API-rollen under RLS, och raden läses efter: `nu<före`, `-` för ingen. Familjens vecka läses med
// elevens egen inloggning, för det är den märket visas av.
//
//   ns-a  Byt sal sätter salen före; fler byten rör den inte; Ångra ger exakt raden som var, och ett byte tillbaka till första salen tömmer den
//   ns-b  utan sal: ingen "ny sal", och en lektion som får sin första sal är inte bytt
//   ns-c  en flytt för dagen med ny sal märker båda; tillbaka till ursprunget tömmer båda; en flytt i samma sal märker ingen sal
//   ns-d  Direkt: en anteckning i grundschemat lämnar det bytta rummet och märket; en ändrad sal i grundschemat skriver över salen och tömmer märket
//   ns-e  Utkast: publiceringen lämnar en egen sal och dess märke; ger grundschemat just den salen töms märket; de oändrade raderna följer omärkta
//   ns-f  en återställd version: salen som blir grundschemats är inte ny längre, en annan står kvar
//   ns-g  inställd och återinsatt: familjen ser ingen ny sal på det inställda och den igen efteråt
//   ns-h  en flyttad rad i sin egen sal: får grundschemat just den salen töms märket, i Direkt och vid publicering
//   ns-i  Utkast: lektionen tas bort och läggs om på samma tid, och publiceringen tar över raderna: i den nya lektionens sal är ingen rad bytt
//
// Körs som de andra: DATABASE_URL (app_authenticated) och PROBE_OWNER_URL (ägaren). Skapar egna skolor (probe-ny-sal-*) och tar bort dem.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { DayMoveService } from '../../src/calendar/day-move.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { FamilyScheduleService } from '../../src/family/family-schedule.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const MARKER = 'probe-ny-sal';
// År 2096: inget pass har börjat.
const YEAR_START = '2096-08-13'; // en måndag
const PUBLISHED_TO = '2096-09-28';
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
  moves: DayMoveService;
  calendarLessons: CalendarLessonsService;
  publications: PublicationsService;
  drafts: DraftService;
  reach: DirectReachService;
  masters: MasterLessonsService;
  versions: ScheduleVersionsService;
  family: FamilyScheduleService;
}
type Mode = 'DIRECT' | 'DRAFT';

/** A school of its own: one class with one pupil, three rooms, and one lesson on Tuesdays 08-09 in R1 (or without a room), laid in the calendar in `mode`. */
async function smallSchool(services: Services, key: string, mode: Mode = 'DIRECT', room: 'R1' | null = 'R1') {
  const { owner, publications, drafts, reach, calendarLessons, moves, masters, family } = services;
  const slug = `${MARKER}-${key}-${mode.toLowerCase()}`;
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const S = school.id;
  const person = (name: string, role: string, extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: role as never, firstName: name, lastName: 'Sal', email: `${name.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const adminRow = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const admin: AuthenticatedUser = { authId: adminRow.authId!, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
  const teacher = await person('Larare', 'TEACHER');
  const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
  const subject = await owner.subject.create({ data: { schoolId: S, name: `Ma ${slug}` } });
  const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
  const pupilRow = await person('Elev', 'STUDENT', { studentGroupId: group.id });
  const pupil = { authId: pupilRow.authId!, userId: pupilRow.id, schoolId: S, role: Role.STUDENT, channel: 'OTHER' } as unknown as AuthenticatedUser;
  const rooms: Record<string, string> = {};
  for (const name of ['R1', 'R2', 'R3']) rooms[name] = (await owner.room.create({ data: { schoolId: S, name: `${slug} ${name}`, capacity: 30 } })).id;
  const master = await owner.masterLesson.create({
    data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: teacher.id, roomId: room === null ? null : rooms[room]!, dayOfWeek: 2, startTime: clock('08:00'), endTime: clock('09:00') },
  });
  await publications.legacyPublish({ academicYearId: year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, admin);
  await reach.acknowledge(admin);
  const publish = async () => {
    await publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom: YEAR_START } as never, admin);
  };
  if (mode === 'DRAFT') {
    await drafts.switchMode('DRAFT', admin);
    await publish();
  }

  const passId = async (week = 1) => (await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: master.id, date: day(dateOf(2, week)) }, select: { id: true } })).id;
  const name = (roomId: string | null) => (roomId === null ? '-' : (Object.entries(rooms).find(([, value]) => value === roomId)?.[0] ?? '?'));
  /** The room a row stands in and the one it was changed from. */
  const mark = async (lessonId: string) => {
    const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: lessonId }, select: { roomId: true, roomChangedFromId: true } });
    return `${name(row.roomId)}<${name(row.roomChangedFromId)}`;
  };
  /** Whether the pupil's own week says "Ny sal" on the lesson of the week's Tuesday. */
  const saysNewRoom = async (week = 1) => {
    const read = await family.week({ studentId: pupilRow.id, week: dateOf(1, week) }, pupil);
    const lessons = read.lessons.filter((lesson) => lesson.date === dateOf(2, week));
    assert.equal(lessons.length, 1, `the pupil reads ${lessons.length} lessons on ${dateOf(2, week)}`);
    return lessons[0]!.newRoom;
  };
  const room_ = (which: 'R1' | 'R2' | 'R3' | null) => (which === null ? null : rooms[which]!);
  const change = async (lessonId: string, which: 'R1' | 'R2' | 'R3' | null) => {
    await calendarLessons.changeRoom(lessonId, { roomId: room_(which) }, admin);
  };
  const move = async (lessonId: string, date: string, start: string, end: string, which: 'R1' | 'R2' | 'R3') => {
    const target = { date, startTime: start, endTime: end, roomId: rooms[which]! };
    const { version } = await moves.preview(lessonId, target, admin);
    await moves.move(lessonId, { ...target, version }, admin);
  };
  const edit = async (data: Record<string, unknown>) => {
    await masters.update(master.id, data as never, admin);
  };
  return { S, admin, pupil, rooms, year, master, publish, passId, mark, saysNewRoom, change, move, edit };
}

async function scenarios(services: Services): Promise<void> {
  const { calendarLessons, versions } = services;

  await check('ns-a: Byt sal sätter salen före, fler byten rör den inte, Ångra ger raden som var', async () => {
    const s = await smallSchool(services, 'a');
    const lessonId = await s.passId();
    assert.equal(await s.mark(lessonId), 'R1<-');
    assert.equal(await s.saysNewRoom(), false);
    await s.change(lessonId, 'R2');
    assert.equal(await s.mark(lessonId), 'R2<R1');
    assert.equal(await s.saysNewRoom(), true);
    // Ångra of the first change is a change back: the row as it was.
    await s.change(lessonId, 'R1');
    assert.equal(await s.mark(lessonId), 'R1<-');
    assert.equal(await s.saysNewRoom(), false);
    await s.change(lessonId, 'R2');
    await s.change(lessonId, 'R3');
    assert.equal(await s.mark(lessonId), 'R3<R1');
    // Ångra of the second change is a change back to the first new room: still changed from R1.
    await s.change(lessonId, 'R2');
    assert.equal(await s.mark(lessonId), 'R2<R1');
    assert.equal(await s.saysNewRoom(), true);
    await s.change(lessonId, 'R1');
    assert.equal(await s.mark(lessonId), 'R1<-');
    assert.equal(await s.mark(await s.passId(2)), 'R1<-', 'another week was written');
  });

  await check('ns-b: utan sal är inte ny sal, och en första sal är inte ett byte', async () => {
    const s = await smallSchool(services, 'b');
    const lessonId = await s.passId();
    await s.change(lessonId, null);
    assert.equal(await s.mark(lessonId), '-<R1');
    assert.equal(await s.saysNewRoom(), false);
    await s.change(lessonId, 'R2');
    assert.equal(await s.mark(lessonId), 'R2<R1');
    await s.change(lessonId, 'R1');
    assert.equal(await s.mark(lessonId), 'R1<-');

    const none = await smallSchool(services, 'b2', 'DIRECT', null);
    const bare = await none.passId();
    await none.change(bare, 'R2');
    assert.equal(await none.mark(bare), 'R2<-');
    assert.equal(await none.saysNewRoom(), false);
  });

  await check('ns-c: en flytt för dagen med ny sal märker båda, tillbaka tömmer båda, samma sal märker ingen sal', async () => {
    const s = await smallSchool(services, 'c');
    const lessonId = await s.passId();
    await s.move(lessonId, dateOf(2, 1), '10:00', '11:00', 'R1');
    assert.equal(await s.mark(lessonId), 'R1<-');
    await s.move(lessonId, dateOf(2, 1), '13:00', '14:00', 'R2');
    assert.equal(await s.mark(lessonId), 'R2<R1');
    assert.equal(await s.saysNewRoom(), true);
    await s.move(lessonId, dateOf(2, 1), '08:00', '09:00', 'R1');
    assert.equal(await s.mark(lessonId), 'R1<-');
    assert.equal(await s.saysNewRoom(), false);
  });

  await check('ns-d: Direkt, en anteckning lämnar den bytta salen och märket, en ändrad sal i grundschemat tömmer det', async () => {
    const s = await smallSchool(services, 'd');
    const lessonId = await s.passId();
    await s.change(lessonId, 'R2');
    await s.edit({ isLocked: true });
    assert.equal(await s.mark(lessonId), 'R2<R1');
    await s.edit({ roomId: s.rooms['R3'] });
    assert.equal(await s.mark(lessonId), 'R3<-');
    assert.equal(await s.mark(await s.passId(2)), 'R3<-');
    assert.equal(await s.saysNewRoom(), false);
  });

  await check('ns-e: Utkast, publiceringen lämnar en egen sal och märket, och tömmer det när grundschemat får just den salen', async () => {
    const s = await smallSchool(services, 'e', 'DRAFT');
    const lessonId = await s.passId();
    await s.change(lessonId, 'R2');
    await s.edit({ roomId: s.rooms['R3'] });
    await s.publish();
    assert.equal(await s.mark(lessonId), 'R2<R1');
    assert.equal(await s.saysNewRoom(), true);
    assert.equal(await s.mark(await s.passId(2)), 'R3<-', 'an unchanged row follows, unmarked');
    await s.edit({ roomId: s.rooms['R2'] });
    await s.publish();
    assert.equal(await s.mark(lessonId), 'R2<-');
    assert.equal(await s.saysNewRoom(), false);
  });

  await check('ns-f: en återställd version: den sal som blir grundschemats är inte ny, en annan står kvar', async () => {
    const s = await smallSchool(services, 'f');
    const [first, second] = [await s.passId(1), await s.passId(2)];
    const inR1 = await versions.create(s.year.id, 'i R1', s.admin);
    await s.edit({ roomId: s.rooms['R3'] });
    await s.change(first, 'R1');
    await s.change(second, 'R2');
    assert.equal(await s.mark(first), 'R1<R3');
    assert.equal(await s.mark(second), 'R2<R3');
    await versions.restore(inR1.id, s.admin);
    assert.equal(await s.mark(first), 'R1<-');
    assert.equal(await s.mark(second), 'R2<R3');
    assert.equal(await s.mark(await s.passId(3)), 'R1<-');
    assert.equal(await s.saysNewRoom(1), false);
    assert.equal(await s.saysNewRoom(2), true);
  });

  await check('ns-g: inställd och återinsatt: ingen ny sal på det inställda, och den igen efteråt', async () => {
    const s = await smallSchool(services, 'g');
    const lessonId = await s.passId();
    await s.change(lessonId, 'R2');
    await calendarLessons.cancel(lessonId, { cause: 'MANUAL' } as never, s.admin);
    assert.equal(await s.saysNewRoom(), false);
    await calendarLessons.reinstate(lessonId, s.admin);
    assert.equal(await s.mark(lessonId), 'R2<R1');
    assert.equal(await s.saysNewRoom(), true);
  });

  await check('ns-h: Direkt och Utkast, får grundschemat den sal en flyttad rad redan står i är den inte längre bytt', async () => {
    for (const mode of ['DIRECT', 'DRAFT'] as const) {
      const s = await smallSchool(services, 'h', mode);
      const lessonId = await s.passId();
      await s.change(lessonId, 'R2');
      await s.move(lessonId, dateOf(2, 1), '10:00', '11:00', 'R2');
      await s.edit({ roomId: s.rooms['R2'] });
      if (mode === 'DRAFT') await s.publish();
      assert.equal(await s.mark(lessonId), 'R2<-', mode);
      assert.equal(await s.saysNewRoom(), false, mode);
    }
  });

  await check('ns-i: Utkast, en omlagd lektion tar över raderna: den rad som står i den nya lektionens sal är inte bytt', async () => {
    const remade = async (s: Awaited<ReturnType<typeof smallSchool>>, roomId: string) => {
      const { subjectId, studentGroupId, teacherId, dayOfWeek } = s.master;
      await services.masters.remove(s.master.id, s.admin);
      await services.masters.create({ academicYearId: s.year.id, subjectId, studentGroupId: studentGroupId!, teacherId: teacherId!, roomId, dayOfWeek, startTime: '08:00', endTime: '09:00' } as never, s.admin);
      await s.publish();
    };
    // The row's own room, given for the day, is the room of the lesson made again: the row is not written for its room, and the mark is taken off.
    const own = await smallSchool(services, 'i', 'DRAFT');
    const lessonId = await own.passId();
    await own.change(lessonId, 'R2');
    await remade(own, own.rooms['R2']!);
    assert.equal(await own.mark(lessonId), 'R2<-', 'its own room is the new lesson’s');
    assert.equal(await own.saysNewRoom(), false);

    // A marked row that stands in the published room follows the lesson that takes it over, and is compared with that lesson's room, not with the one it left.
    const follows = await smallSchool(services, 'j', 'DRAFT');
    const other = await follows.passId();
    await follows.change(other, 'R2');
    await follows.edit({ roomId: follows.rooms['R3'] });
    await follows.publish();
    await follows.change(other, 'R3');
    assert.equal(await follows.mark(other), 'R3<R1', 'a change for the day is compared with the room before the first change');
    await remade(follows, follows.rooms['R2']!);
    assert.equal(await follows.mark(other), 'R2<-', 'followed');
    assert.equal(await follows.saysNewRoom(), false);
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
    moves: new DayMoveService(api, masters, calendarLessons, notifications, realtime as never),
    calendarLessons,
    publications: new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime as never, versions),
    drafts: new DraftService(api, calendar, versions, realtime as never),
    reach: new DirectReachService(api),
    masters,
    versions,
    family: new FamilyScheduleService(api),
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
  console.log('probe-ny-sal: ok');
  process.exit(0);
}

void main();
