// Sond: lärarna får veckoschemats notis.
//
// En ändring av veckoschemat sade förut till eleverna och deras vårdnadshavare, men inte till den som håller lektionen. Nu får lektionens lärare och
// medlärare, före och efter ändringen, en SCHEDULE_CHANGED, en för varje person och händelse, och den som gör ändringen får ingen. Sonden kör ändringarna
// genom de riktiga tjänsterna mot en riktig databas och läser raderna i Notifications.
//
//   nl-a  Direkt: bara läraren byts: den som hade lektionen och den som får den, med datumet då den syns
//   nl-b  Direkt: medläraren byts: huvudläraren, den gamla och den nya medläraren
//   nl-c  den som gör ändringen får ingen (en administratör som undervisar)
//   nl-d  bara konton som är på
//   nl-e  flera på en gång: en notis för varje person, inte en för varje lektion
//   nl-f  Utkast: ingenting sägs förrän publiceringen, och en publicering där bara läraren är ny räknar lektionen som ändrad
//   nl-g  en publicering utan ändring säger ingenting
//   nl-h  den som publicerar får ingen
//   nl-i  en publicering över flera tidigare perioder säger till läraren i var och en
//   nl-j  en ny lektion i ett publicerat läsår säger till sin lärare och medlärare, en gång
//   nl-k  en lektion som görs om med en annan medlärare säger till båda
//   nl-l  ett läsårs första publicering säger inget om nya lektioner
//   nl-m  en lektion som publiceras från en senare vecka och sedan från en tidigare säger till båda gångerna
//   nl-n  en delad lektion: den som bara har de tidigare veckorna kvar får ingen notis när den senare halvan ändras
//
// Körs som de andra: DATABASE_URL (app_authenticated) och PROBE_OWNER_URL (ägaren). Skapar en egen skola (probe-notis-larare-*) och tar bort den.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const MARKER = 'probe-notis-larare';
// År 2096: varje tillfälle har ännu inte börjat.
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
/** Datumet för veckodagen (1 = måndag) i årets första vecka. */
const firstDate = (dayOfWeek: number) => new Date(day(YEAR_START).getTime() + (dayOfWeek - 1) * 86_400_000).toISOString().slice(0, 10);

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

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined, notifyLessonsChanged: async () => undefined, notifyCoverBoardChanged: () => undefined };
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: async () => undefined } as never);
  const calendar = new CalendarService(api);
  const versions = new ScheduleVersionsService(api, notifications);
  const publications = new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime as never, versions);
  const drafts = new DraftService(api, calendar, versions, realtime as never);
  const reach = new DirectReachService(api);
  const masters = new MasterLessonsService(api, realtime as never, notifications);
  const splits = new LessonSplitService(api, realtime as never, masters);
  const mass = new MassEditService(api, masters, versions, splits);

  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();

  try {
    const slug = `${MARKER}-skola`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
    const S = school.id;
    const person = (name: string, role: string, extra: Record<string, unknown> = {}) =>
      owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: role as never, firstName: name, lastName: 'Notis', email: `${name.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
    const signedIn = async (name: string, extra: Record<string, unknown> = {}): Promise<AuthenticatedUser> => {
      const row = await person(name, 'SCHOOL_ADMIN', { adminProfile: 'FULL', ...extra });
      return { authId: row.authId, userId: row.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    };
    const admin = await signedIn('Admin');
    const rektor = await signedIn('Rektor');
    const id: Record<string, string> = { R: rektor.userId! };
    const names = new Map<string, string>([[rektor.userId!, 'R'], [admin.userId!, 'Admin']]);
    for (const name of ['A', 'B', 'C']) {
      const row = await person(name, 'TEACHER');
      id[name] = row.id;
      names.set(row.id, name);
    }
    const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
    // En administratör som undervisar har en tjänst (TEACHES_NEEDS_A_POST).
    await owner.teacherEmployment.create({ data: { schoolId: S, userId: id['R']!, academicYearId: year.id, employmentPercent: 50 } });
    await owner.user.update({ where: { id: id['R']! }, data: { teaches: true } });
    const subject = await owner.subject.create({ data: { schoolId: S, name: 'Notisämnet' } });
    const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
    const pupil = await person('Elev', 'STUDENT', { studentGroupId: group.id });
    names.set(pupil.id, 'Elev');
    const room = await owner.room.create({ data: { schoolId: S, name: `${slug} sal`, capacity: 30 } });
    const lesson = async (dayOfWeek: number, teacher: string, co: string | null = null) =>
      (
        await owner.masterLesson.create({
          data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: id[teacher]!, coTeacherId: co ? id[co]! : null, roomId: room.id, dayOfWeek, startTime: clock('08:00'), endTime: clock('09:00') },
        })
      ).id;
    const monday = await lesson(1, 'A');
    const tuesday = await lesson(2, 'A', 'B');
    const wednesday = await lesson(3, 'R', 'B');
    const thursday = await lesson(4, 'A');
    const friday = await lesson(5, 'A');

    await publications.legacyPublish({ academicYearId: year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, admin);
    await reach.acknowledge(admin);

    type Meta = { subjectName: string; dayOfWeek: number; startTime: string; endTime: string; date?: string };
    /** The notices written since the last call, as [who, the notice's place and day], by name. */
    const take = async (): Promise<Array<[string, Meta]>> => {
      const rows = await owner.notification.findMany({ where: { schoolId: S, type: 'SCHEDULE_CHANGED' }, select: { id: true, userId: true, meta: true } });
      await owner.notification.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
      return rows.map((row): [string, Meta] => [names.get(row.userId) ?? '?', row.meta as unknown as Meta]).sort(([a], [b]) => a.localeCompare(b));
    };
    const who = (notices: Array<[string, Meta]>) => notices.map(([name]) => name);
    const staff = (notices: Array<[string, Meta]>) => notices.filter(([name]) => name !== 'Elev');
    await take();

    await check('nl-a Direkt: bara läraren byts: den som hade lektionen och den som får den', async () => {
      await masters.update(monday, { teacherId: id['C']! } as never, admin);
      const notices = await take();
      assert.deepEqual(who(notices), ['A', 'C', 'Elev']);
      const meta = { subjectName: 'Notisämnet', dayOfWeek: 1, startTime: '08:00', endTime: '09:00', date: firstDate(1) };
      assert.deepEqual(staff(notices).map(([, own]) => own), [meta, meta]);
    });

    await check('nl-a2 en rad som redan har börjat bestämmer inte vilken vecka notisen öppnar', async () => {
      const [first, second] = await owner.calendarLesson.findMany({ where: { masterLessonId: monday }, orderBy: { date: 'asc' }, take: 2 });
      const was = { startsAt: first!.startsAt, endsAt: first!.endsAt };
      await owner.calendarLesson.update({ where: { id: first!.id }, data: { startsAt: new Date(Date.now() - 3_600_000), endsAt: new Date(Date.now() - 1_800_000) } });
      try {
        await masters.update(monday, { teacherId: id['B']! } as never, admin);
        assert.equal(staff(await take())[0]![1].date, second!.date.toISOString().slice(0, 10));
      } finally {
        await masters.update(monday, { teacherId: id['C']! } as never, admin);
        await take();
        await owner.calendarLesson.update({ where: { id: first!.id }, data: was });
      }
    });

    await check('nl-a3 en inställd rad bestämmer inte vilken vecka notisen öppnar', async () => {
      const [first, second] = await owner.calendarLesson.findMany({ where: { masterLessonId: monday }, orderBy: { date: 'asc' }, take: 2 });
      await owner.calendarLesson.update({ where: { id: first!.id }, data: { status: 'CANCELLED' } });
      try {
        await masters.update(monday, { teacherId: id['B']! } as never, admin);
        assert.equal(staff(await take())[0]![1].date, second!.date.toISOString().slice(0, 10));
      } finally {
        await masters.update(monday, { teacherId: id['C']! } as never, admin);
        await take();
        await owner.calendarLesson.update({ where: { id: first!.id }, data: { status: 'SCHEDULED' } });
      }
    });

    await check('nl-b Direkt: medläraren byts: huvudläraren, den gamla och den nya', async () => {
      await masters.update(tuesday, { coTeacherId: id['C']! } as never, admin);
      assert.deepEqual(who(await take()), ['A', 'B', 'C', 'Elev']);
    });

    await check('nl-c den som gör ändringen får ingen', async () => {
      await masters.update(wednesday, { startTime: '10:00', endTime: '11:00' } as never, rektor);
      const notices = await take();
      assert.deepEqual(who(notices), ['B', 'Elev']);
      assert.equal(notices[0]![1].startTime, '10:00');
    });

    await check('nl-d bara konton som är på', async () => {
      await owner.user.update({ where: { id: id['C']! }, data: { isActive: false } });
      try {
        await masters.update(tuesday, { startTime: '10:00', endTime: '11:00' } as never, admin);
        assert.deepEqual(who(await take()), ['A', 'Elev']);
      } finally {
        await owner.user.update({ where: { id: id['C']! }, data: { isActive: true } });
      }
    });

    await check('nl-e flera på en gång: en notis för varje person', async () => {
      const items = [thursday, friday].map((lessonId) => ({ lessonId, patch: { startTime: '10:00', endTime: '11:00' } }));
      const done = await mass.edit({ items } as never, admin);
      assert.equal(done.going, 2);
      const notices = await take();
      assert.deepEqual(who(notices), ['A', 'Elev']);
      assert.deepEqual([notices[0]![1].dayOfWeek, notices[0]![1].date], [4, firstDate(4)], 'den lektion som syns först');
    });

    await drafts.switchMode('DRAFT', admin);
    const publish = (by: AuthenticatedUser, validFrom = YEAR_START) => publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom } as never, by);
    await publish(admin);
    await take();

    await check('nl-f Utkast: ingenting förrän publiceringen, och bara en ny lärare är en ändrad lektion', async () => {
      await masters.update(monday, { teacherId: id['B']! } as never, admin);
      assert.deepEqual(await take(), [], 'ett utkast säger ingenting');
      await publish(admin);
      const notices = staff(await take());
      assert.deepEqual(who(notices), ['B', 'C']);
      assert.deepEqual(notices.map(([, meta]) => [meta.dayOfWeek, meta.date]), [[1, firstDate(1)], [1, firstDate(1)]]);
    });

    await check('nl-g en publicering utan ändring säger ingenting', async () => {
      await publish(admin);
      assert.deepEqual(await take(), []);
    });

    await check('nl-h den som publicerar får ingen', async () => {
      await masters.update(wednesday, { startTime: '12:00', endTime: '13:00' } as never, admin);
      await publish(rektor);
      assert.deepEqual(who(await take()), ['B', 'Elev']);
    });

    await check('nl-i en publicering över flera perioder säger till läraren i var och en', async () => {
      const fifthWeek = new Date(day(YEAR_START).getTime() + 28 * 86_400_000).toISOString().slice(0, 10);
      await masters.update(monday, { teacherId: id['A']! } as never, admin);
      await publish(admin, fifthWeek);
      assert.deepEqual(who(staff(await take())), ['A', 'B']);
      // Veckorna före den femte går nu från B till A; den femte och framåt står redan hos A.
      await publish(admin);
      assert.deepEqual(who(staff(await take())), ['A', 'B']);
    });

    let added = '';
    await check('nl-j en ny lektion i ett publicerat läsår säger till sin lärare och medlärare, en gång', async () => {
      added = await lesson(6, 'C', 'A');
      await publish(admin);
      assert.deepEqual(who(await take()), ['A', 'C']);
      await publish(admin);
      assert.deepEqual(await take(), []);
    });

    await check('nl-k en lektion som görs om med en annan medlärare säger till båda', async () => {
      await masters.remove(added, admin);
      await lesson(6, 'C', 'B');
      await publish(admin);
      assert.deepEqual(who(staff(await take())), ['A', 'B', 'C']);
    });

    await check('nl-m en lektion som publiceras från en senare vecka och sedan från en tidigare säger till båda gångerna', async () => {
      const fifthWeek = new Date(day(YEAR_START).getTime() + 28 * 86_400_000).toISOString().slice(0, 10);
      await lesson(7, 'C');
      await publish(admin, fifthWeek);
      assert.deepEqual(who(await take()), ['C']);
      await publish(admin);
      assert.deepEqual(who(await take()), ['C']);
      await publish(admin);
      assert.deepEqual(await take(), []);
    });

    await check('nl-n en delad lektion: den som bara har de tidigare veckorna kvar får ingen notis när den senare halvan ändras', async () => {
      const fifthWeek = new Date(day(YEAR_START).getTime() + 28 * 86_400_000).toISOString().slice(0, 10);
      const whole = await owner.masterLesson.create({
        data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: id['A']!, roomId: room.id, dayOfWeek: 3, startTime: clock('14:00'), endTime: clock('15:00') },
      });
      await publish(admin);
      await take();
      const later = (await splits.split(whole.id, { from: fifthWeek, change: { teacherId: id['B']! } } as never, admin)).middle.id;
      await publish(admin, fifthWeek);
      assert.deepEqual(who(staff(await take())), ['A', 'B']);
      const other = await owner.room.create({ data: { schoolId: S, name: `${slug} annan sal`, capacity: 30 } });
      await masters.update(later, { roomId: other.id } as never, admin);
      // Från årets början: veckorna före delningen är som förut för A, och salen byts för B.
      await publish(admin);
      assert.deepEqual(who(staff(await take())), ['B']);
    });

    await check('nl-l ett läsårs första publicering säger inget om nya lektioner', async () => {
      const next = await owner.academicYear.create({ data: { schoolId: S, name: `${slug} nästa`, startDate: day('2097-08-19'), endDate: day('2097-11-29'), gradeNumbering: 'NIOARIG', isActive: false } });
      const nextGroup = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: next.id, name: `${slug} 8A`, kind: 'CLASS', gradeLevel: 8 } });
      await owner.masterLesson.create({
        data: { schoolId: S, academicYearId: next.id, subjectId: subject.id, studentGroupId: nextGroup.id, teacherId: id['A']!, roomId: room.id, dayOfWeek: 1, startTime: clock('08:00'), endTime: clock('09:00') },
      });
      await publications.publish({ academicYearId: next.id, acknowledgeWarnings: true, validFrom: '2097-08-19' } as never, admin);
      assert.deepEqual(await take(), []);
    });
  } finally {
    await sweep();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('probe-notis-larare: ok');
  process.exit(0);
}

void main();
