/**
 * Ett pass som flyttats för sin dag och krockar, mot en riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna, dagsflytten och en riktig publicering.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-flyttade-krockar.ts
 *
 * Dagsflytten vägrar en upptagen tid, men passet står kvar medan grundschemat ändras, och det som läggs eller redan ligger där får två rader samma tid. Kontrollen PUB_MOVED_CLASHES säger det,
 * räknat på raderna så som publiceringen skulle lämna dem.
 *
 *   (fk-a) Utkast: flytta Ma, lägg Sv med samma lärare där: läraren sägs, med passet och dagen, och efter publiceringen står två rader; en ny förhandsvisning utan ändring säger det igen;
 *   (fk-b) salen sägs;  (fk-c) klassen sägs, också i Direkt där raderna redan står dubbelt;
 *   (fk-d) en halvklass mot hela klassens flyttade pass;  (fk-e) en undervisningsgrupp genom sina medlemmar;
 *   (fk-f) en vikarie räknas som lärare, på det flyttade passet och på den andra raden;
 *   (fk-g) ett flyttat pass som återinsatts mot ett annat flyttat räknas, en gång; ett inställt pass och en inställd rad räknas inte;
 *   (fk-h) en parkerad lektions rader räknas av PUB_PARKED_CLASHES och inte en gång till;
 *   (fk-i) ett pass som börjar senare i dag räknas, ett som börjat inte;
 *   (fk-j) en delad sal med lediga platser är ingen krock;  (fk-k) samma par två veckor är en rad med två dagar;
 *   (fk-l) skolan stoppar på krockar: publiceringen och den äldre vägen nekas, och går sedan passet flyttats; med varning krävs ”Publicera ändå”;
 *   (fk-m) utan flyttade pass skickas en sats för dem, och kontrollen säger ingenting;
 *   (fk-n) årskursens lov tas bort utan ny utläggning, ett pass flyttas till dagen, och utläggningen lägger klassens lektion på det: sägs, med oförändrat grundschema.
 *   (fk-o) bara publiceringens dagar frågas;  (fk-p) kant i kant är ingen krock;  (fk-q) den äldre vägen stoppar också när en lektion i läsåret är parkerad;
 *   (fk-r) en publicering som slutar mellan dagen passet flyttades från och dagen det står på skriver om passet, och säger krocken den gör.
 *
 * Varje i en skola för sig (slug <marker>-<n>), sopad före och efter. Läsåret ligger i 2096, så varje dag i det ligger framför.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { DayMoveService } from '../../src/calendar/day-move.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { movedClashFinding } from '../../src/publication/moved-clashes';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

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

const MARKER = 'probe-flyttade-krockar';
const YEAR_START = '2096-08-13'; // a Monday
const YEAR_END = '2096-11-30';
/** The date of a weekday (1 Monday) in a week of the year (0 the first). The passes are moved in week 1, so Thursday there is 2096-08-23. */
const dateOf = (dayOfWeek: number, week = 1) => new Date(Date.parse(`${YEAR_START}T00:00:00Z`) + (week * 7 + dayOfWeek - 1) * 86_400_000).toISOString().slice(0, 10);
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const slot = (dayOfWeek: number, startTime: string, endTime: string) => ({ dayOfWeek, startTime, endTime });

type Mode = 'DIRECT' | 'DRAFT';

async function givenSchool(owner: PrismaClient, suffix: string) {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const S = school.id;
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: key, lastName: 'Flytt', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const [t1, t2, t3] = [await person('T1', 'TEACHER'), await person('T2', 'TEACHER'), await person('T3', 'TEACHER')];
  const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
  const group = (name: string, extra: Record<string, unknown> = {}) =>
    owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name, kind: 'CLASS', gradeLevel: 7, ...extra } }).then((row) => row.id);
  const [a, b] = [await group('7A'), await group('7B')];
  const elevA = (await person('ElevA', 'STUDENT', { studentGroupId: a })).id;
  await person('ElevB', 'STUDENT', { studentGroupId: b });
  const subject = async (name: string) => (await owner.subject.create({ data: { schoolId: S, name } })).id;
  const [ma, sv, bild] = [await subject('Ma'), await subject('Sv'), await subject('Bild')];
  const room = async (name: string) => (await owner.room.create({ data: { schoolId: S, name, capacity: 60 } })).id;
  const [r1, r2, r3] = [await room('R1'), await room('R2'), await room('R3')];
  /** A lesson of the grundschema, written as a person lays it. */
  const lesson = async (subjectId: string, studentGroupId: string, teacherId: string, roomId: string, dayOfWeek: number, start: string, end: string) =>
    (await owner.masterLesson.create({ data: { schoolId: S, academicYearId: year.id, subjectId, studentGroupId, teacherId, roomId, dayOfWeek, startTime: time(start), endTime: time(end) } })).id;
  return {
    S,
    yearId: year.id,
    admin: { authId: admin.authId!, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' } as AuthenticatedUser,
    lesson,
    group,
    teachers: { t1: t1.id, t2: t2.id, t3: t3.id },
    groups: { a, b },
    pupils: { a: elevA },
    subjects: { ma, sv, bild },
    rooms: { r1, r2, r3 },
  };
}
type School = Awaited<ReturnType<typeof givenSchool>>;

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined, notifyLessonsChanged: async () => undefined, notifyCoverBoardChanged: () => undefined } as unknown as RealtimeService;
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: async () => undefined } as unknown as NotificationDeliveryService);
  const calendar = new CalendarService(api);
  const lessonsOfDay = new CalendarLessonsService(api, realtime, notifications);
  const versions = new ScheduleVersionsService(api, notifications);
  const masters = new MasterLessonsService(api, realtime, notifications);
  const moves = new DayMoveService(api, masters, lessonsOfDay, notifications, realtime);
  const publications = new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
  const drafts = new DraftService(api, calendar, versions, realtime);
  const reach = new DirectReachService(api);

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };

  const publish = (s: School) => publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
  const preview = (s: School) => publications.preview({ academicYearId: s.yearId }, s.admin);
  /** Published in Direkt, and the school in Utkast where said. */
  const laid = async (s: School, mode: Mode) => {
    await publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
    await reach.acknowledge(s.admin);
    if (mode === 'DRAFT') await drafts.switchMode('DRAFT', s.admin);
  };
  const edit = (s: School, id: string, to: Record<string, unknown>) => masters.update(id, to as never, s.admin);
  const passOf = async (s: School, masterLessonId: string, dayOfWeek: number, week = 1) =>
    (await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.S, masterLessonId, date: day(dateOf(dayOfWeek, week)) }, select: { id: true } })).id;
  /** A day move, asked and then written, as the Day planner does it. */
  const moveDay = async (s: School, passId: string, to: { day: number; week?: number; start: string; end: string; roomId: string }) => {
    const target = { date: dateOf(to.day, to.week ?? 1), startTime: to.start, endTime: to.end, roomId: to.roomId };
    const { version } = await moves.preview(passId, target, s.admin);
    await moves.move(passId, { ...target, version }, s.admin);
  };
  const gateOf = (gates: Array<{ code: string }>, code = 'PUB_MOVED_CLASHES') => gates.find((gate) => gate.code === code) as { severity: string; count: number; items: Array<{ label: string; from?: string; to?: string }> } | undefined;
  const found = async (s: School) => gateOf((await preview(s)).gates);
  const labels = async (s: School) => ((await found(s))?.items ?? []).map((item) => item.label);
  /** The planned rows of the date at the time, as the calendar stands. */
  const rowsAt = async (s: School, date: string, hhmm: string) =>
    (await owner.calendarLesson.findMany({ where: { schoolId: s.S, date: day(date), status: 'SCHEDULED' }, select: { startsAt: true } })).filter(
      (row) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' }).format(row.startsAt) === hhmm,
    ).length;

  /**
   * 7A: Ma on Tuesdays with T1 in R1; 7B: Sv on Wednesdays with T2 in R2. Published, and the first week's Ma moved to Thursday 10:00 (2096-08-23).
   * `lay` then gives Sv a weekly place on the moved pass.
   */
  const movedMa = async (suffix: string, mode: Mode = 'DRAFT') => {
    const s = await givenSchool(owner, suffix);
    const ma = await s.lesson(s.subjects.ma, s.groups.a, s.teachers.t1, s.rooms.r1, 2, '08:00', '09:00');
    const sv = await s.lesson(s.subjects.sv, s.groups.b, s.teachers.t2, s.rooms.r2, 3, '10:00', '11:00');
    await laid(s, mode);
    const pass = await passOf(s, ma, 2);
    await moveDay(s, pass, { day: 4, start: '10:00', end: '11:00', roomId: s.rooms.r1 });
    return { s, ma, sv, pass };
  };
  const THURSDAY = dateOf(4);
  const onThursday = slot(4, '10:00', '11:00');

  /** How many statements that ask for the moved rows are sent while `body` runs. */
  const sentDuring = async <T>(body: () => Promise<T>): Promise<{ result: T; asked: number }> => {
    let asked = 0;
    const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const query = prototype.query;
    prototype.query = function (this: Client, ...args: unknown[]) {
      const first = args[0] as { text?: string } | string;
      if (String(typeof first === 'string' ? first : first?.text).includes('"movedFromDate" IS NOT NULL OFFSET 0')) asked += 1;
      return query.apply(this, args);
    };
    try {
      return { result: await body(), asked };
    } finally {
      prototype.query = query;
    }
  };

  await sweep();
  try {
    await check('(fk-a) Utkast: Sv given to the moved pass’s teacher on its time: the teacher is said, with the pass and the day, also when nothing more has changed', async () => {
      const { s, sv } = await movedMa('a');
      assert.equal(await found(s), undefined, 'nothing stands on the pass yet');
      await edit(s, sv, { ...onThursday, teacherId: s.teachers.t1 });
      const before = await found(s);
      assert.equal(before?.count, 1, JSON.stringify(before?.items));
      assert.equal(before!.items[0]!.label, `Lärare dubbelbokad: Sv · 7B och det flyttade passet Ma · 7A, tors 10:00–11:00, 1 dag fr.o.m. ${THURSDAY}`);
      assert.deepEqual([before!.items[0]!.from, before!.items[0]!.to], [THURSDAY, THURSDAY]);
      assert.equal(await rowsAt(s, THURSDAY, '10:00'), 1, 'the preview writes nothing that stays');
      await publish(s);
      assert.equal(await rowsAt(s, THURSDAY, '10:00'), 2, 'the publication lays the row beside the pass');
      assert.equal((await found(s))?.count, 1, 'and says it again, with nothing changed since');
    });

    await check('(fk-b) the room is said', async () => {
      const { s, sv } = await movedMa('b');
      await edit(s, sv, { ...onThursday, roomId: s.rooms.r1 });
      assert.deepEqual(await labels(s), [`Sal dubbelbokad: Sv · 7B och det flyttade passet Ma · 7A, tors 10:00–11:00, 1 dag fr.o.m. ${THURSDAY}`]);
    });

    await check('(fk-c) the class is said, in Direkt too, where the rows already stand double', async () => {
      const { s } = await movedMa('c', 'DIRECT');
      const bild = await s.lesson(s.subjects.bild, s.groups.a, s.teachers.t3, s.rooms.r3, 5, '10:00', '11:00');
      await edit(s, bild, onThursday);
      await publish(s);
      assert.equal(await rowsAt(s, THURSDAY, '10:00'), 2, 'Bild and the moved Ma');
      assert.deepEqual(await labels(s), [`Elever dubbelbokade: Bild · 7A och det flyttade passet Ma · 7A, tors 10:00–11:00, 1 dag fr.o.m. ${THURSDAY}`]);
    });

    await check('(fk-d) a half of the class on the whole class’s moved pass', async () => {
      const { s } = await movedMa('d');
      const half = await s.group('7A-1', { kind: 'TEACHING_GROUP', halfOfId: s.groups.a });
      await owner.studentGroupMember.create({ data: { schoolId: s.S, studentGroupId: half, studentId: s.pupils.a } });
      await s.lesson(s.subjects.bild, half, s.teachers.t3, s.rooms.r3, 4, '10:00', '11:00');
      assert.deepEqual(await labels(s), [`Elever dubbelbokade: Bild · 7A-1 och det flyttade passet Ma · 7A, tors 10:00–11:00, 1 dag fr.o.m. ${THURSDAY}`]);
    });

    await check('(fk-e) a teaching group of the class’s pupils on the moved pass', async () => {
      const { s } = await movedMa('e');
      const choice = await s.group('Spr', { kind: 'TEACHING_GROUP' });
      await owner.studentGroupMember.create({ data: { schoolId: s.S, studentGroupId: choice, studentId: s.pupils.a } });
      await s.lesson(s.subjects.bild, choice, s.teachers.t3, s.rooms.r3, 4, '10:00', '11:00');
      assert.deepEqual(await labels(s), [`Elever dubbelbokade: Bild · Spr och det flyttade passet Ma · 7A, tors 10:00–11:00, 1 dag fr.o.m. ${THURSDAY}`]);
    });

    await check('(fk-f) a substitute is a teacher of the row, on the moved pass or on the other row', async () => {
      const { s, sv, pass } = await movedMa('f');
      // Sv with T2 on the pass's time: nothing in common but the clock.
      await edit(s, sv, onThursday);
      await publish(s);
      assert.equal(await found(s), undefined);
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.S, calendarLessonId: pass, teacherId: s.teachers.t2, role: 'SUBSTITUTE' } });
      assert.equal((await found(s))?.count, 1, 'the substitute of the moved pass teaches the other row');
      await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: pass, role: 'SUBSTITUTE' } });
      const other = await passOf(s, sv, 4);
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.S, calendarLessonId: other, teacherId: s.teachers.t1, role: 'SUBSTITUTE' } });
      assert.equal((await found(s))?.count, 1, 'the substitute of the other row teaches the moved pass');
    });

    await check('(fk-g) a moved pass reinstated onto another moved pass is counted, once; a cancelled pass and a cancelled row are not', async () => {
      const { s, sv, pass } = await movedMa('g', 'DIRECT');
      await lessonsOfDay.cancel(pass, {} as never, s.admin);
      const second = await passOf(s, sv, 3);
      await moveDay(s, second, { day: 4, start: '10:00', end: '11:00', roomId: s.rooms.r1 });
      assert.equal(await found(s), undefined, 'the moved Ma is cancelled');
      await moves.reinstate(pass, s.admin);
      const twice = await found(s);
      assert.equal(twice?.count, 1, JSON.stringify(twice?.items));
      assert.match(twice!.items[0]!.label, /^Sal dubbelbokad: det flyttade passet (Sv · 7B och det flyttade passet Ma · 7A|Ma · 7A och det flyttade passet Sv · 7B), tors 10:00–11:00, 1 dag /);
      await lessonsOfDay.cancel(second, {} as never, s.admin);
      assert.equal(await found(s), undefined, 'the other row is cancelled');
    });

    await check('(fk-h) a parked lesson’s row on the pass is PUB_PARKED_CLASHES’, and not counted twice', async () => {
      const { s, sv } = await movedMa('h', 'DIRECT');
      await edit(s, sv, { ...onThursday, teacherId: s.teachers.t1 });
      assert.equal((await found(s))?.count, 1);
      await edit(s, sv, { isParked: true });
      const gates = (await preview(s)).gates;
      assert.equal(gateOf(gates, 'PUB_PARKED_CLASHES')?.count, 1, JSON.stringify(gates));
      assert.equal(gateOf(gates), undefined);
    });

    await check('(fk-i) a pass that starts later today is asked about, one that has begun is not', async () => {
      const { s, sv, pass } = await movedMa('i', 'DIRECT');
      await edit(s, sv, { ...onThursday, teacherId: s.teachers.t1 });
      const startsAt = (await owner.calendarLesson.findUniqueOrThrow({ where: { id: pass }, select: { startsAt: true } })).startsAt;
      const at = (now: Date) => api.withRls(s.admin, (tx) => movedClashFinding(tx, s.admin, { schoolId: s.S, academicYearId: s.yearId, from: YEAR_START, to: YEAR_END, now }));
      assert.equal((await at(new Date(startsAt.getTime() - 60_000))).count, 1);
      assert.equal((await at(new Date(startsAt.getTime() + 60_000))).count, 0);
    });

    await check('(fk-j) a shared room with free seats is no clash, one without is', async () => {
      const { s, sv } = await movedMa('j');
      await owner.room.update({ where: { id: s.rooms.r1 }, data: { canBeShared: true, capacity: 2 } });
      await owner.lunchSetting.create({
        data: { schoolId: s.S, lunchEnabled: false, lunchStartTime: time('11:00'), lunchEndTime: time('12:30'), lunchMinutes: 30, placementSharedMode: 'SOFT' },
      });
      await edit(s, sv, { ...onThursday, roomId: s.rooms.r1 });
      assert.equal(await found(s), undefined, 'one pupil of each class fits two seats');
      await owner.room.update({ where: { id: s.rooms.r1 }, data: { capacity: 1 } });
      assert.equal((await found(s))?.count, 1);
    });

    await check('(fk-k) the same pair over two weeks is one line with two days', async () => {
      const { s, ma, sv } = await movedMa('k');
      const next = await passOf(s, ma, 2, 2);
      await moveDay(s, next, { day: 4, week: 2, start: '10:00', end: '11:00', roomId: s.rooms.r1 });
      await edit(s, sv, { ...onThursday, teacherId: s.teachers.t1 });
      const both = await found(s);
      assert.equal(both?.count, 1, JSON.stringify(both?.items));
      assert.equal(both!.items[0]!.label, `Lärare dubbelbokad: Sv · 7B och det flyttade passet Ma · 7A, tors 10:00–11:00, 2 dagar fr.o.m. ${THURSDAY}`);
      assert.equal(both!.items[0]!.to, dateOf(4, 2));
    });

    await check('(fk-l) a school that stops on clashes is refused, by the old route too, and let through once the pass is moved; a warning asks for the deliberate publish', async () => {
      const { s, sv, pass } = await movedMa('l');
      await edit(s, sv, { ...onThursday, teacherId: s.teachers.t1 });
      const codeOf = (error: unknown) => JSON.stringify((error as { response?: unknown }).response ?? String(error));
      await assert.rejects(publications.publish({ academicYearId: s.yearId }, s.admin), (error: unknown) => codeOf(error).includes('PUB_MOVED_CLASHES'), 'a warning is not passed over');
      await owner.publicationSettings.upsert({ where: { schoolId: s.S }, create: { schoolId: s.S, publishMode: 'DRAFT', gateClashes: 'REFUSE' }, update: { gateClashes: 'REFUSE' } });
      assert.equal((await found(s))?.severity, 'REFUSE');
      await assert.rejects(publish(s), (error: unknown) => codeOf(error).includes('PUB_MOVED_CLASHES'));
      await moveDay(s, pass, { day: 5, start: '13:00', end: '14:00', roomId: s.rooms.r1 });
      assert.equal(await found(s), undefined);
      await publish(s);
      // The old route, which only a school in Direkt has.
      const direct = await movedMa('l2', 'DIRECT');
      await edit(direct.s, direct.sv, { ...onThursday, teacherId: direct.s.teachers.t1 });
      await owner.publicationSettings.upsert({ where: { schoolId: direct.s.S }, create: { schoolId: direct.s.S, gateClashes: 'REFUSE' }, update: { gateClashes: 'REFUSE' } });
      await assert.rejects(publications.legacyPublish({ academicYearId: direct.s.yearId, fromDate: YEAR_START }, direct.s.admin), (error: unknown) => codeOf(error).includes('PUB_MOVED_CLASHES'));
    });

    await check('(fk-m) with no moved pass one statement asks for them, and nothing is said', async () => {
      const s = await givenSchool(owner, 'm');
      await s.lesson(s.subjects.ma, s.groups.a, s.teachers.t1, s.rooms.r1, 2, '08:00', '09:00');
      await laid(s, 'DIRECT');
      const asked = await sentDuring(() => preview(s));
      assert.equal(asked.asked, 1);
      assert.equal(gateOf(asked.result.gates), undefined);
    });

    await check('(fk-n) a lov of the grade taken away with nothing laid again, a pass moved to the day, and the class’s own lesson laid on it by the publication: said, with the grundschema unchanged', async () => {
      const s = await givenSchool(owner, 'n');
      const c = await s.group('8A', { gradeLevel: 8 });
      const ma = await s.lesson(s.subjects.ma, s.groups.a, s.teachers.t1, s.rooms.r1, 2, '08:00', '09:00');
      await s.lesson(s.subjects.bild, s.groups.a, s.teachers.t3, s.rooms.r3, 3, '13:00', '14:00');
      await s.lesson(s.subjects.sv, c, s.teachers.t2, s.rooms.r2, 3, '09:00', '10:00');
      const wednesday = dateOf(3);
      await owner.schoolBreak.create({ data: { schoolId: s.S, academicYearId: s.yearId, name: 'Lov', startDate: day(wednesday), endDate: day(wednesday), minGradeLevel: 7, maxGradeLevel: 7 } });
      await laid(s, 'DIRECT');
      assert.equal(await rowsAt(s, wednesday, '13:00'), 0, 'the lov leaves 7A’s lesson out');
      assert.equal(await rowsAt(s, wednesday, '09:00'), 1, 'and 8A’s stands');
      await owner.schoolBreak.deleteMany({ where: { schoolId: s.S } });
      await moveDay(s, await passOf(s, ma, 2), { day: 3, start: '13:00', end: '14:00', roomId: s.rooms.r1 });
      const said = `Elever dubbelbokade: Bild · 7A och det flyttade passet Ma · 7A, ons 13:00–14:00, 1 dag fr.o.m. ${wednesday}`;
      assert.deepEqual(await labels(s), [said]);
      assert.equal(await rowsAt(s, wednesday, '13:00'), 1, 'the preview writes nothing that stays');
      await publish(s);
      assert.equal(await rowsAt(s, wednesday, '13:00'), 2, 'Bild laid beside the moved Ma');
      assert.deepEqual(await labels(s), [said]);
    });

    const saidIn = async (s: School, window: Record<string, string>) => gateOf((await publications.preview({ academicYearId: s.yearId, ...window }, s.admin)).gates)?.count ?? 0;

    await check('(fk-o) only the days of the publication are asked about', async () => {
      const { s, sv } = await movedMa('o');
      await edit(s, sv, { ...onThursday, teacherId: s.teachers.t1 });
      // Published, so the double booking stands in the calendar whatever a later publication covers.
      await publish(s);
      assert.equal(await saidIn(s, { validFrom: THURSDAY, validTo: THURSDAY }), 1);
      assert.equal(await saidIn(s, { validFrom: dateOf(1, 2) }), 0, 'it begins after the pass');
      assert.equal(await saidIn(s, { validTo: dateOf(1) }), 0, 'it ends before the day the pass was moved from and the day it stands on');
    });

    await check('(fk-p) end to start is no clash', async () => {
      const { s, sv } = await movedMa('p');
      await edit(s, sv, { ...slot(4, '09:00', '10:00'), teacherId: s.teachers.t1, roomId: s.rooms.r1 });
      assert.equal(await found(s), undefined, 'ends when the pass begins');
      await edit(s, sv, slot(4, '11:00', '12:00'));
      assert.equal(await found(s), undefined, 'begins when the pass ends');
    });

    await check('(fk-q) the old route stops on a moved pass in a year that also has a parked lesson', async () => {
      const { s, sv } = await movedMa('q', 'DIRECT');
      await edit(s, sv, { ...onThursday, teacherId: s.teachers.t1 });
      const parked = await s.lesson(s.subjects.bild, s.groups.b, s.teachers.t3, s.rooms.r3, 5, '14:00', '15:00');
      await owner.masterLesson.update({ where: { id: parked }, data: { isParked: true } });
      await owner.publicationSettings.upsert({ where: { schoolId: s.S }, create: { schoolId: s.S, gateClashes: 'REFUSE' }, update: { gateClashes: 'REFUSE' } });
      await assert.rejects(publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin), (error: unknown) =>
        JSON.stringify((error as { response?: unknown }).response ?? String(error)).includes('PUB_MOVED_CLASHES'),
      );
    });

    await check('(fk-r) a publication that ends between the day a pass was moved from and the day it stands on writes the pass, and says what that makes', async () => {
      const { s, ma, sv, pass } = await movedMa('r');
      await edit(s, sv, onThursday);
      await publish(s);
      await edit(s, ma, { teacherId: s.teachers.t2 });
      // Wednesday: Tuesday, where the pass was moved from, is inside; Thursday, where it stands, is not.
      assert.equal(await saidIn(s, { validTo: dateOf(3) }), 1);
      await publications.publish({ academicYearId: s.yearId, validTo: dateOf(3), acknowledgeWarnings: true }, s.admin);
      assert.equal(await owner.calendarLessonTeacher.count({ where: { calendarLessonId: pass, teacherId: s.teachers.t2 } }), 1, 'the publication wrote the pass');
    });
  } finally {
    await sweep();
    await owner.$disconnect();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`==> Flyttade krockar FAILED: ${failures}`);
    process.exitCode = 1;
  } else console.log('==> Flyttade krockar passed');
}

void main();
