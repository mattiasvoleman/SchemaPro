/**
 * Handparkering som dubbelbokar i kalendern, mot en riktig databas, som API-rollen under RLS, genom de riktiga tjänsterna och en riktig publicering.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=2' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-parkerad-krock.ts
 *
 * En handparkerad lektion behåller sina kalenderrader, men domaren, databasregeln och kalendergenereringen läser bara lektioner som inte är parkerade. Brädet visar tiden som ledig, och det som
 * läggs där får rader bredvid den parkerade lektionens. Kontrollen PUB_PARKED_CLASHES säger det, räknat på raderna så som publiceringen skulle lämna dem.
 *
 *   (pk-a) Utkast: flytta Idrott, flytta Ma till Idrotts gamla tid, parkera Idrott för hand: kontrollen säger det, och efter publiceringen står två rader på varje måndag;
 *   (pk-b) Utkast utan den första flytten: parkera Idrott, lägg Ma där;
 *   (pk-c) Direkt: parkera Idrott, flytta Ma dit: raderna står dubbelt genast, och kontrollen säger det;
 *   (pk-d) skolan stoppar på krockar: publiceringen nekas, och går igenom sedan kortet lagts på en ledig tid;
 *   (pk-e) samma, sedan lektionen tagits bort;
 *   (pk-f) två handparkerade lektioner på samma tid räknas en gång;
 *   (pk-g) en samläst lektion där bara den ena klassen krockar;
 *   (pk-h) en inställd rad på den andra sidan räknas inte, och rader som inte möts säger ingenting;
 *   (pk-i) lärare och sal sägs var för sig, också när tiderna bara går omlott, och ett år utan parkerade lektioner skickar ingen fråga;
 *   (pk-j) den äldre publiceringsvägen stannar på det också;
 *   (pk-k) bara kommande rader inom publiceringens dagar frågas;
 *   (pk-l) en namngiven elev på den andra raden räknas, men inte den som bara är flyttad dit för dagen;
 *   (pk-m) en aktivitets rader, utan lektion i grundschemat, är en rad per veckodag och inte en per dag;
 *   (pk-n) i en delad sal räknas platserna över alla som står där samtidigt: var för sig ryms de, tillsammans inte.
 *   (pk-o–s) Direkt: flytt, byte, Flera på en gång och en delad sal säger det på skrivningen; Utkast och en skola utan parkerat frågar inte;
 *   (pk-t) en flytt säger bara det den flyttade möter;  (pk-u) Ta in säger det, en gång;  (pk-v) två flyttade mot samma parkerade får var sin rad;
 *   (pk-w) en klass som ges i samma ändring räknas;  (pk-x) Ångra av ett lärarbyte från en vecka säger det;
 *   (pk-y) en vikarie på den andra raden räknas som lärare här (till skillnad från PUB_MOVED_CLASHES, som inte räknar vikarier).
 *
 * Varje i en skola för sig (slug <marker>-<n>), sopad före och efter. Läsåret ligger i 2096, så varje dag i det ligger framför.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { BoardFillService } from '../../src/board-fill/board-fill.service';
import { BoardTrayService } from '../../src/board-tray/board-tray.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { PossibleTimesService } from '../../src/calendar/possible-times.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { parkedClashFinding } from '../../src/publication/parked-clashes';
import { ScheduleActivitiesService } from '../../src/publication/schedule-activities.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { SwapsService } from '../../src/swaps/swaps.service';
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

const MARKER = 'probe-parkerad-krock';
const YEAR_START = '2096-08-13'; // a Monday
const YEAR_END = '2097-06-11';
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const slot = (dayOfWeek: number, startTime: string, endTime: string) => ({ dayOfWeek, startTime, endTime });

async function givenSchool(owner: PrismaClient, suffix: string) {
  const slug = `${MARKER}-${suffix}`;
  await owner.school.deleteMany({ where: { slug } });
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const person = (key: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT', extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: school.id, authId: randomUUID(), role, firstName: key, lastName: 'Krock', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const admin = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const [t1, t2, t3] = [await person('T1', 'TEACHER'), await person('T2', 'TEACHER'), await person('T3', 'TEACHER')];
  const year = await owner.academicYear.create({
    data: { schoolId: school.id, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true },
  });
  const group = (name: string) => owner.studentGroup.create({ data: { schoolId: school.id, academicYearId: year.id, name, kind: 'CLASS', gradeLevel: 7 } });
  const [a, b] = [await group('7A'), await group('7B')];
  await person('ElevA', 'STUDENT', { studentGroupId: a.id });
  await person('ElevB', 'STUDENT', { studentGroupId: b.id });
  const subject = (name: string) => owner.subject.create({ data: { schoolId: school.id, name } });
  const [idrott, ma, slojd] = [await subject('Idrott'), await subject('Ma'), await subject('Slöjd')];
  const room = (name: string) => owner.room.create({ data: { schoolId: school.id, name, capacity: 60 } });
  const [hall, sal, sal2] = [await room('Hallen'), await room('Sal 1'), await room('Sal 2')];
  /** A lesson of the grundschema, written as a person lays it. */
  const lesson = (subjectId: string, studentGroupId: string, teacherId: string, roomId: string, dayOfWeek: number, start: string, end: string, extraGroupIds: string[] = []) =>
    owner.masterLesson
      .create({
        data: {
          schoolId: school.id,
          academicYearId: year.id,
          subjectId,
          studentGroupId,
          teacherId,
          roomId,
          dayOfWeek,
          startTime: time(start),
          endTime: time(end),
          ...(extraGroupIds.length > 0 ? { extraGroups: { create: extraGroupIds.map((id) => ({ studentGroupId: id })) } } : {}),
        },
      })
      .then((row) => row.id);
  return {
    schoolId: school.id,
    yearId: year.id,
    admin: { authId: admin.authId, userId: admin.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' } as AuthenticatedUser,
    lesson,
    teachers: { t1: t1.id, t2: t2.id, t3: t3.id },
    groups: { a: a.id, b: b.id },
    subjects: { idrott: idrott.id, ma: ma.id, slojd: slojd.id },
    rooms: { hall: hall.id, sal: sal.id, sal2: sal2.id },
  };
}
type School = Awaited<ReturnType<typeof givenSchool>>;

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
  const tellingFamilies = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const versions = new ScheduleVersionsService(api, tellingFamilies);
  const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
  const svc = {
    masters: new MasterLessonsService(api, realtime, notifications),
    publications: new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions),
    drafts: new DraftService(api, calendar, versions, realtime),
    reach: new DirectReachService(api),
  };
  const mass = new MassEditService(api, svc.masters, versions, new LessonSplitService(api, realtime, svc.masters));
  const swaps = new SwapsService(api, svc.masters, versions, realtime, notifications);
  const fill = new BoardFillService(api, new BoardTrayService(api, svc.masters), svc.masters, new PossibleTimesService(api, svc.masters), versions);
  fill.budgetMs = 120_000; // a loaded host is given all the time it needs

  const sweep = async () => {
    await owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  };

  const published = async (s: School) => {
    await svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin);
    await svc.reach.acknowledge(s.admin);
  };
  const drafted = async (s: School) => {
    await published(s);
    await svc.drafts.switchMode('DRAFT', s.admin);
  };
  const move = (s: School, id: string, to: { dayOfWeek: number; startTime: string; endTime: string }) => svc.masters.update(id, to, s.admin);
  const park = (s: School, id: string) => svc.masters.update(id, { isParked: true }, s.admin);
  const preview = (s: School) => svc.publications.preview({ academicYearId: s.yearId }, s.admin);
  const publish = (s: School) => svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
  const gateOf = (gates: Array<{ code: string }>) => gates.find((gate) => gate.code === 'PUB_PARKED_CLASHES') as { severity: string; count: number; items: Array<{ label: string; masterLessonId?: string; groupId?: string }> } | undefined;

  /** The school days with more than one planned row for the class at the time, as the calendar stands. */
  const doubled = async (s: School, groupId: string) => {
    const rows = await owner.calendarLesson.findMany({
      where: { schoolId: s.schoolId, status: 'SCHEDULED', OR: [{ studentGroupId: groupId }, { extraGroups: { some: { studentGroupId: groupId } } }] },
      select: { startsAt: true },
    });
    const at = new Map<number, number>();
    for (const row of rows) at.set(row.startsAt.getTime(), (at.get(row.startsAt.getTime()) ?? 0) + 1);
    return [...at.values()].filter((count) => count > 1).length;
  };

  /** 7A: Idrott on Mondays and Ma on Tuesdays, both 08:00, published, and the school in Utkast unless said. */
  const twoLessons = async (suffix: string, mode: 'DRAFT' | 'DIRECT' = 'DRAFT') => {
    const s = await givenSchool(owner, suffix);
    const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
    const ma = await s.lesson(s.subjects.ma, s.groups.a, s.teachers.t2, s.rooms.sal, 2, '08:00', '09:00');
    if (mode === 'DRAFT') await drafted(s);
    else await published(s);
    return { s, idrott, ma };
  };
  const refuseOnClashes = (s: School) => owner.publicationSettings.upsert({ where: { schoolId: s.schoolId }, create: { schoolId: s.schoolId, gateClashes: 'REFUSE' }, update: { gateClashes: 'REFUSE' } });
  const refused = async (s: School) => {
    await assert.rejects(publish(s), (error: unknown) => JSON.stringify((error as { response?: unknown }).response ?? String(error)).includes('PUB_PARKED_CLASHES'));
  };

  /** How many times the question of the parked lessons' rows is sent to the database while `body` runs. */
  const sentDuring = async <T>(body: () => Promise<T>): Promise<{ result: T; asked: number }> => {
    let asked = 0;
    const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const query = prototype.query;
    prototype.query = function (this: Client, ...args: unknown[]) {
      const first = args[0] as { text?: string } | string;
      if (String(typeof first === 'string' ? first : first?.text).includes('AND m."isParked" AND c.status')) asked += 1;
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
    await check('(pk-a) Utkast: move Idrott, park it by hand, lay Ma on the time Idrott was parked from: the publication puts Idrott’s rows there too, and the check says it', async () => {
      const { s, idrott, ma } = await twoLessons('a');
      await move(s, idrott, slot(3, '08:00', '09:00'));
      await park(s, idrott);
      await move(s, ma, slot(3, '08:00', '09:00'));
      const before = await preview(s);
      const found = gateOf(before.gates);
      assert.equal(await doubled(s, s.groups.a), 0, 'the preview writes nothing that stays');
      await publish(s);
      const days = await doubled(s, s.groups.a);
      console.log(`     ${days} Wednesdays have two planned rows for 7A at 08:00 after the publication`);
      assert.ok(days >= 40);
      assert.ok(found, `no finding in ${before.gates.map((gate) => gate.code).join()}`);
      assert.equal(found!.severity, 'WARN');
      assert.equal(found!.count, 1, JSON.stringify(found!.items));
      assert.equal(found!.items[0]!.label, `Elever dubbelbokade: Ma · 7A och den parkerade Idrott · 7A, ons 08:00–09:00, ${days} dagar fr.o.m. 2096-08-15`);
      assert.equal(found!.items[0]!.masterLessonId, idrott);
      assert.equal(found!.items[0]!.groupId, s.groups.a);
    });

    await check('(pk-a2) the same with Ma laid on Idrott’s old Monday: the publication has moved Idrott’s rows away, so nothing is double and nothing is said', async () => {
      const { s, idrott, ma } = await twoLessons('a2');
      await move(s, idrott, slot(3, '08:00', '09:00'));
      await park(s, idrott);
      await move(s, ma, slot(1, '08:00', '09:00'));
      assert.equal(gateOf((await preview(s)).gates), undefined);
      await publish(s);
      assert.equal(await doubled(s, s.groups.a), 0);
    });

    await check('(pk-b) Utkast without the first move: park Idrott and lay Ma there', async () => {
      const { s, idrott, ma } = await twoLessons('b');
      await park(s, idrott);
      await move(s, ma, slot(1, '08:00', '09:00'));
      const found = gateOf((await preview(s)).gates);
      await publish(s);
      const mondays = await doubled(s, s.groups.a);
      assert.ok(mondays >= 40, `${mondays}`);
      assert.ok(found, 'no finding');
      assert.equal(found!.count, 1);
    });

    await check('(pk-c) Direkt: park Idrott and move Ma there: the rows are double at once, and the check says it', async () => {
      const { s, idrott, ma } = await twoLessons('c', 'DIRECT');
      await park(s, idrott);
      assert.equal(await doubled(s, s.groups.a), 0);
      await move(s, ma, slot(1, '08:00', '09:00'));
      const mondays = await doubled(s, s.groups.a);
      console.log(`     ${mondays} Mondays have two planned rows for 7A at 08:00 right after the move in Direkt`);
      assert.ok(mondays >= 40);
      const found = gateOf((await preview(s)).gates);
      assert.ok(found, 'no finding');
      assert.equal(found!.count, 1);
      assert.match(found!.items[0]!.label, new RegExp(`${mondays} dagar fr\\.o\\.m\\. ${YEAR_START}$`));
    });

    for (const [name, way, mode] of [
      ['(pk-d) the school stops on clashes: refused, and the publication goes once the card is put on a free time', 'place', 'DRAFT'],
      ['(pk-e) the same, once the lesson is removed', 'remove', 'DRAFT'],
      ['(pk-d2) the card on a free time, in Direkt', 'place', 'DIRECT'],
      ['(pk-e2) the lesson removed, in Direkt', 'remove', 'DIRECT'],
    ] as const) {
      await check(name, async () => {
        const { s, idrott, ma } = await twoLessons(`${way}-${mode.toLowerCase()}`, mode);
        await park(s, idrott);
        await move(s, ma, slot(1, '08:00', '09:00'));
        await refuseOnClashes(s);
        assert.equal(gateOf((await preview(s)).gates)?.severity, 'REFUSE');
        const before = await doubled(s, s.groups.a);
        await refused(s);
        assert.equal(await doubled(s, s.groups.a), before, 'nothing was published');
        if (way === 'place') await svc.masters.update(idrott, { isParked: false, ...slot(4, '10:00', '11:00') }, s.admin);
        else await svc.masters.remove(idrott, s.admin);
        const after = await preview(s);
        assert.equal(gateOf(after.gates), undefined, JSON.stringify(gateOf(after.gates)?.items));
        await publish(s);
        assert.equal(await doubled(s, s.groups.a), 0, 'and no day is double');
      });
    }

    await check('(pk-f) two lessons parked by hand on one time are one finding', async () => {
      // A third lesson stays placed: a year with every lesson parked has no timetable to publish.
      const s = await givenSchool(owner, 'f');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const ma = await s.lesson(s.subjects.ma, s.groups.a, s.teachers.t2, s.rooms.sal, 2, '08:00', '09:00');
      await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.hall, 4, '08:00', '09:00');
      await drafted(s);
      await park(s, idrott);
      await move(s, ma, slot(1, '08:00', '09:00'));
      await publish(s);
      await park(s, ma);
      const found = gateOf((await preview(s)).gates);
      assert.ok(found, 'no finding');
      assert.equal(found!.count, 1, JSON.stringify(found!.items));
      assert.match(found!.items[0]!.label, /^Elever dubbelbokade: den parkerade (Ma · 7A och den parkerade Idrott|Idrott · 7A och den parkerade Ma) · 7A, mån 08:00–09:00, 44 dagar fr\.o\.m\. 2096-08-13$/);
    });

    await check('(pk-i) the teacher and the room are said too, each on its own line, and a school that parks none is asked nothing', async () => {
      const s = await givenSchool(owner, 'i');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t1, s.rooms.hall, 2, '08:30', '09:30');
      await published(s);
      const none = await sentDuring(() => preview(s));
      assert.equal(gateOf(none.result.gates), undefined);
      assert.equal(none.asked, 0, 'a year with no parked lesson is not asked');
      await park(s, idrott);
      assert.equal((await sentDuring(() => preview(s))).asked, 1, 'and one statement asks the rows of a year with one');
      await move(s, slojd, slot(1, '08:30', '09:30'));
      const found = gateOf((await preview(s)).gates);
      assert.ok(found, 'no finding');
      assert.deepEqual(
        found!.items.map((item) => item.label.replace(/, \d+ dagar .*/, '')),
        ['Lärare dubbelbokad: Slöjd · 7B 08:30–09:30 och den parkerade Idrott · 7A 08:00–09:00, mån', 'Sal dubbelbokad: Slöjd · 7B 08:30–09:30 och den parkerade Idrott · 7A 08:00–09:00, mån'],
      );
    });

    await check('(pk-g) a lesson shared by two classes, moved onto 7B’s parked lesson: the finding names the shared lesson with both and is 7B’s', async () => {
      const s = await givenSchool(owner, 'g');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.b, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.a, s.teachers.t3, s.rooms.sal, 2, '08:00', '09:00', [s.groups.b]);
      await drafted(s);
      await park(s, idrott);
      await move(s, slojd, slot(1, '08:00', '09:00'));
      const found = gateOf((await preview(s)).gates);
      assert.ok(found, 'no finding');
      assert.equal(found!.count, 1, JSON.stringify(found!.items));
      assert.match(found!.items[0]!.label, /^Elever dubbelbokade: Slöjd · 7A \+ 7B och den parkerade Idrott · 7B, /);
      assert.equal(found!.items[0]!.groupId, s.groups.b);
    });

    await check('(pk-h) a cancelled row on the other side is not counted, and rows that do not meet say nothing', async () => {
      const { s, idrott, ma } = await twoLessons('h', 'DIRECT');
      await park(s, idrott);
      assert.equal(gateOf((await preview(s)).gates), undefined, 'parked alone');
      await move(s, ma, slot(1, '08:00', '09:00'));
      const all = gateOf((await preview(s)).gates);
      assert.ok(all, 'no finding');
      await owner.calendarLesson.updateMany({ where: { schoolId: s.schoolId, masterLessonId: ma, date: day(YEAR_START) }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
      const fewer = gateOf((await preview(s)).gates);
      const days = (label: string) => Number(/(\d+) dagar/.exec(label)![1]);
      assert.equal(days(fewer!.items[0]!.label), days(all!.items[0]!.label) - 1);
      // Nor is a cancelled row of the parked lesson itself.
      await owner.calendarLesson.updateMany({ where: { schoolId: s.schoolId, masterLessonId: idrott, date: day('2096-08-27') }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
      assert.equal(days(gateOf((await preview(s)).gates)!.items[0]!.label), days(all!.items[0]!.label) - 2);
      // Two rows of lessons that are not parked and meet (a vikarie in two places at once) are the day’s business, and no line of this check.
      const bild = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.sal2, 1, '08:00', '09:00');
      await svc.publications.publish({ academicYearId: s.yearId, acknowledgeWarnings: true }, s.admin);
      const other = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, masterLessonId: bild, date: day('2096-08-27') }, select: { id: true } });
      await owner.calendarLessonTeacher.updateMany({ where: { calendarLessonId: other.id }, data: { teacherId: s.teachers.t2 } });
      const beside = gateOf((await preview(s)).gates)!;
      assert.ok(beside.items.every((item) => item.label.includes('den parkerade Idrott')), JSON.stringify(beside.items));
      await owner.calendarLesson.updateMany({ where: { schoolId: s.schoolId, masterLessonId: ma }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
      assert.equal(gateOf((await preview(s)).gates), undefined, 'every row of the other lesson is cancelled');
    });
    await check('(pk-j) the older publish route stops on it too, in a school that stops on clashes', async () => {
      const { s, idrott, ma } = await twoLessons('j', 'DIRECT');
      await park(s, idrott);
      await move(s, ma, slot(1, '08:00', '09:00'));
      await refuseOnClashes(s);
      await assert.rejects(svc.publications.legacyPublish({ academicYearId: s.yearId, fromDate: YEAR_START }, s.admin), (error: unknown) =>
        JSON.stringify((error as { response?: unknown }).response ?? String(error)).includes('PUB_PARKED_CLASHES'),
      );
    });
    await check('(pk-k) only rows ahead and inside the publication’s days are asked', async () => {
      const { s, idrott, ma } = await twoLessons('k', 'DIRECT');
      await park(s, idrott);
      await move(s, ma, slot(1, '08:00', '09:00'));
      const year = { schoolId: s.schoolId, academicYearId: s.yearId, from: YEAR_START, to: YEAR_END, now: new Date() };
      const daysWith = async (range: typeof year) => {
        const found = await api.withRls(s.admin, (tx) => parkedClashFinding(tx as never, s.admin, range));
        return found.count === 0 ? 0 : Number(/(\d+) dag/.exec(found.entries![0]!.label)![1]);
      };
      const all = await daysWith(year);
      assert.ok(all >= 40, `${all}`);
      // Three Mondays of the range: the year's first, and two more.
      assert.equal(await daysWith({ ...year, to: '2096-08-27' }), 3);
      assert.equal(await daysWith({ ...year, from: '2096-08-20', to: '2096-08-27' }), 2);
      // From half past nine UTC on the second Monday: that day's lesson has begun, as have the first's.
      assert.equal(await daysWith({ ...year, to: '2096-08-27', now: new Date('2096-08-20T09:30:00.000Z') }), 1);
    });

    await check('(pk-l) a pupil the other row names is counted, one only moved there for the day is not', async () => {
      const s = await givenSchool(owner, 'l');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.sal, 2, '08:00', '09:00');
      await published(s);
      await park(s, idrott);
      await move(s, slojd, slot(1, '08:00', '09:00'));
      assert.equal(gateOf((await preview(s)).gates), undefined, '7B beside 7A’s parked lesson shares nothing with it');
      const pupil = await owner.user.findFirstOrThrow({ where: { schoolId: s.schoolId, studentGroupId: s.groups.a }, select: { id: true } });
      const rowOn = async (masterLessonId: string, date: string) => (await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, masterLessonId, date: day(date) }, select: { id: true } })).id;
      const there = await rowOn(slojd, YEAR_START);
      const named = await owner.calendarLessonStudent.create({ data: { schoolId: s.schoolId, calendarLessonId: there, studentId: pupil.id }, select: { id: true } });
      const found = gateOf((await preview(s)).gates);
      assert.ok(found, 'the named pupil');
      assert.match(found!.items[0]!.label, /^Elever dubbelbokade: Slöjd · 7B och den parkerade Idrott · 7A, mån 08:00–09:00, 1 dag fr\.o\.m\. 2096-08-13$/);
      const moved = await owner.lessonPupilMove.create({ data: { schoolId: s.schoolId, studentId: pupil.id, fromLessonId: await rowOn(idrott, YEAR_START), toLessonId: there }, select: { id: true } });
      await owner.calendarLessonStudent.update({ where: { id: named.id }, data: { moveId: moved.id } });
      assert.equal(gateOf((await preview(s)).gates), undefined, 'the arrival of a pupil moved for the day');
    });

    await check('(pk-m) the rows of an activity over two weeks are one line, of the days they meet', async () => {
      const s = await givenSchool(owner, 'm');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.sal, 1, '08:00', '09:00');
      await published(s);
      await park(s, idrott);
      // 7B's activity on those two Mondays, held by the parked lesson's teacher: rows with no lesson of the grundschema. Its subject is one no timplan counts.
      const theme = await owner.subject.create({ data: { schoolId: s.schoolId, name: 'Temadag', countsTowardTimplan: false } });
      const quiet = new Proxy({}, { get: () => async () => [] });
      const activities = new ScheduleActivitiesService(api, quiet as RealtimeService, notifications);
      await activities.create(
        {
          academicYearId: s.yearId,
          name: 'Friluftsdagar',
          fromDate: YEAR_START,
          toDate: '2096-08-20',
          startTime: '08:00',
          endTime: '09:00',
          scope: 'GROUPS',
          groupIds: [s.groups.b],
          replacementSubjectId: theme.id,
          teachers: [{ studentGroupId: s.groups.b, teacherId: s.teachers.t1, role: 'LEAD' }],
          notify: false,
        },
        s.admin,
      );
      assert.equal(await owner.calendarLesson.count({ where: { schoolId: s.schoolId, masterLessonId: null, status: 'SCHEDULED' } }), 2, 'the activity’s two rows');
      const found = gateOf((await preview(s)).gates);
      assert.ok(found, 'no finding');
      assert.deepEqual(found!.items.map((item) => item.label), ['Lärare dubbelbokad: Temadag · 7B och den parkerade Idrott · 7A, mån 08:00–09:00, 2 dagar fr.o.m. 2096-08-13']);
    });

    await check('(pk-n) a shared room’s seats are counted over all who stand in it at once', async () => {
      const s = await givenSchool(owner, 'n');
      await owner.room.update({ where: { id: s.rooms.hall }, data: { canBeShared: true, capacity: 2 } });
      await owner.lunchSetting.create({
        data: { schoolId: s.schoolId, lunchEnabled: false, lunchStartTime: time('11:00'), lunchEndTime: time('12:30'), lunchMinutes: 30, placementSharedMode: 'SOFT' },
      });
      const c = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: '7C', kind: 'CLASS', gradeLevel: 7 } });
      await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'ElevC', lastName: 'Krock', email: `elevc-${MARKER}-n@probe.example.com`, studentGroupId: c.id } });
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.hall, 2, '08:00', '09:00');
      const ma = await s.lesson(s.subjects.ma, c.id, s.teachers.t2, s.rooms.hall, 3, '08:00', '09:00');
      await published(s);
      await park(s, idrott);
      await move(s, slojd, slot(1, '08:00', '09:00'));
      assert.equal(gateOf((await preview(s)).gates), undefined, 'two of one pupil each fit two seats');
      await move(s, ma, slot(1, '08:00', '09:00'));
      const found = gateOf((await preview(s)).gates);
      assert.ok(found, 'three do not');
      assert.deepEqual(
        found!.items.map((item) => item.label.replace(/, mån .*/, '')),
        ['Sal dubbelbokad: Ma · 7C och den parkerade Idrott · 7A', 'Sal dubbelbokad: Slöjd · 7B och den parkerade Idrott · 7A'],
      );
    });

    await check('(pk-y) a substitute on the other row is a teacher of it: the parked lesson’s teacher meeting it is said', async () => {
      const s = await givenSchool(owner, 'y');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.sal2, 1, '08:00', '09:00');
      await published(s);
      await park(s, idrott);
      assert.equal(gateOf((await preview(s)).gates), undefined, 'the two lessons share nothing but the clock');
      const row = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: s.schoolId, masterLessonId: slojd, date: day(YEAR_START) }, select: { id: true } });
      await owner.calendarLessonTeacher.create({ data: { schoolId: s.schoolId, calendarLessonId: row.id, teacherId: s.teachers.t1, role: 'SUBSTITUTE' } });
      const found = gateOf((await preview(s)).gates);
      assert.ok(found, 'no finding');
      assert.deepEqual(found!.items.map((item) => item.label), [`Lärare dubbelbokad: Slöjd · 7B och den parkerade Idrott · 7A, mån 08:00–09:00, 1 dag fr.o.m. ${YEAR_START}`]);
    });

    /** What a write was told about parked lessons' rows. */
    const metBy = (answer: { warnings?: Array<{ code: string; params: unknown }> }) => (answer.warnings ?? []).filter((warning) => warning.code === 'PARKED_ROWS_MET').map((warning) => warning.params);

    await check('(pk-o) Direkt: the move onto a parked lesson’s time says it at once, with the days; a move to a free time says nothing', async () => {
      const { s, idrott, ma } = await twoLessons('o', 'DIRECT');
      await park(s, idrott);
      const onto = await move(s, ma, slot(1, '08:00', '09:00'));
      const mondays = await doubled(s, s.groups.a);
      assert.ok(mondays >= 40, `${mondays}`);
      assert.deepEqual(metBy(onto), [{ kind: 'GROUP', lesson: 'Idrott · 7A', count: mondays, date: YEAR_START, explain: 'yes' }]);
      const away = await move(s, ma, slot(4, '10:00', '11:00'));
      assert.deepEqual(metBy(away), []);
      assert.equal(await doubled(s, s.groups.a), 0);
      // With the parked lesson’s teacher and room too: each way of clashing is a warning of its own.
      assert.deepEqual(metBy(await svc.masters.update(ma, { teacherId: s.teachers.t1, roomId: s.rooms.hall }, s.admin)), []);
      const all = await move(s, ma, slot(1, '08:00', '09:00'));
      assert.deepEqual((metBy(all) as Array<{ kind: string }>).map((params) => params.kind).sort(), ['GROUP', 'ROOM', 'TEACHER']);
      assert.deepEqual((metBy(all) as Array<{ explain: string }>).map((params) => params.explain), ['yes', 'no', 'no'], 'why, and what to do, is said once');
    });

    await check('(pk-p) Utkast says nothing on the move (the publication asks), and a school that parks nothing sends no such statement', async () => {
      const drafted_ = await twoLessons('p');
      await park(drafted_.s, drafted_.idrott);
      const inUtkast = await sentDuring(() => move(drafted_.s, drafted_.ma, slot(1, '08:00', '09:00')));
      assert.deepEqual(metBy(inUtkast.result), []);
      assert.equal(inUtkast.asked, 0);
      const none = await twoLessons('p2', 'DIRECT');
      const moved = await sentDuring(() => move(none.s, none.ma, slot(1, '10:00', '11:00')));
      assert.ok(moved.result.propagatedLessons >= 40);
      assert.equal(moved.asked, 0);
      // With one parked, a change that writes no row (the lock) asks nothing either, and a move asks once.
      await park(none.s, none.idrott);
      assert.equal((await sentDuring(() => svc.masters.update(none.ma, { isLocked: true }, none.s.admin))).asked, 0);
      assert.equal((await sentDuring(() => move(none.s, none.ma, slot(2, '10:00', '11:00')))).asked, 1);
    });

    await check('(pk-q) a swap (byt plats) in Direkt onto a parked lesson’s time says it', async () => {
      const { s, idrott, ma } = await twoLessons('q', 'DIRECT');
      await park(s, idrott);
      const applied = await swaps.apply(
        { forBrick: true, moves: [{ lessonId: ma, from: { dayOfWeek: 2, startTime: '08:00', endTime: '09:00' }, to: { dayOfWeek: 1, startTime: '08:00', endTime: '09:00' } }] } as never,
        s.admin,
      );
      const mondays = await doubled(s, s.groups.a);
      assert.ok(mondays >= 40, `${mondays}`);
      assert.deepEqual(metBy(applied), [{ kind: 'GROUP', lesson: 'Idrott · 7A', count: mondays, date: YEAR_START, explain: 'yes' }]);
    });

    await check('(pk-r) Flera på en gång in Direkt: one statement for the request, said on the lesson that stands on the parked time; the question before says it too and writes nothing', async () => {
      const s = await givenSchool(owner, 'r');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.sal2, 2, '08:00', '09:00');
      const ma = await s.lesson(s.subjects.ma, s.groups.a, s.teachers.t2, s.rooms.sal, 3, '08:00', '09:00');
      await published(s);
      await park(s, idrott);
      const items = [slojd, ma].map((lessonId) => ({ lessonId, patch: { dayOfWeek: 1 } }));
      const question = await mass.edit({ items, dryRun: true } as never, s.admin);
      assert.equal(await doubled(s, s.groups.a), 0, 'the question writes nothing that stays');
      const written = await sentDuring(() => mass.edit({ items } as never, s.admin));
      assert.equal(written.asked, 1);
      const mondays = await doubled(s, s.groups.a);
      assert.ok(mondays >= 40, `${mondays}`);
      for (const answer of [question, written.result]) {
        assert.equal(answer.going, 2);
        assert.deepEqual(
          answer.lessons.map((lesson) => [lesson.lessonId, metBy(lesson).length]),
          [
            [slojd, 0],
            [ma, 1],
          ],
          JSON.stringify(answer.lessons),
        );
      }
      // Ångra takes them back off it, and has nothing to say.
      const back = await mass.edit({ items: written.result.undo } as never, s.admin);
      assert.deepEqual(back.lessons.flatMap((lesson) => metBy(lesson)), []);
      assert.equal(await doubled(s, s.groups.a), 0);
    });

    await check('(pk-s) Direkt: a shared room’s last seat taken by a lesson that was not moved still counts, so the move that makes them one too many says it', async () => {
      const s = await givenSchool(owner, 's');
      await owner.room.update({ where: { id: s.rooms.hall }, data: { canBeShared: true, capacity: 2 } });
      await owner.lunchSetting.create({
        data: { schoolId: s.schoolId, lunchEnabled: false, lunchStartTime: time('11:00'), lunchEndTime: time('12:30'), lunchMinutes: 30, placementSharedMode: 'SOFT' },
      });
      const c = await owner.studentGroup.create({ data: { schoolId: s.schoolId, academicYearId: s.yearId, name: '7C', kind: 'CLASS', gradeLevel: 7 } });
      await owner.user.create({ data: { schoolId: s.schoolId, authId: randomUUID(), role: 'STUDENT', firstName: 'ElevC', lastName: 'Krock', email: `elevc-${MARKER}-s@probe.example.com`, studentGroupId: c.id } });
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.hall, 2, '08:00', '09:00');
      const ma = await s.lesson(s.subjects.ma, c.id, s.teachers.t2, s.rooms.hall, 3, '08:00', '09:00');
      await published(s);
      await park(s, idrott);
      assert.deepEqual(metBy(await move(s, slojd, slot(1, '08:00', '09:00'))), [], 'two of one pupil each fit two seats');
      const third = metBy(await move(s, ma, slot(1, '08:00', '09:00'))) as Array<{ kind: string; lesson: string }>;
      assert.deepEqual(third.map((params) => [params.kind, params.lesson]), [['ROOM', 'Idrott · 7A']], 'three do not');
    });

    await check('(pk-t) Direkt: a move says only what the moved lesson meets, not what already stood on the parked one’s time', async () => {
      const s = await givenSchool(owner, 't');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const ma = await s.lesson(s.subjects.ma, s.groups.a, s.teachers.t2, s.rooms.sal, 2, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.sal2, 3, '08:00', '09:00');
      await published(s);
      await park(s, idrott);
      await move(s, ma, slot(1, '08:00', '09:00'));
      const teacherOnly = metBy(await move(s, slojd, { ...slot(1, '08:00', '09:00'), teacherId: s.teachers.t1 } as never)) as Array<{ kind: string }>;
      assert.deepEqual(teacherOnly.map((params) => params.kind), ['TEACHER']);
    });

    /** 7A's Idrott on Mondays 08:00, published and parked unless said, and the one lesson a week of 7A's Slöjd: itself parked, or not yet written (`fresh`). */
    const oneBrick = async (suffix: string, options: { idrottParked?: boolean; fresh?: boolean } = {}) => {
      const s = await givenSchool(owner, suffix);
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = options.fresh ? null : await s.lesson(s.subjects.slojd, s.groups.a, s.teachers.t3, s.rooms.sal2, 3, '08:00', '09:00');
      await owner.teachingRequirement.create({
        data: { schoolId: s.schoolId, academicYearId: s.yearId, subjectId: s.subjects.slojd, studentGroupId: s.groups.a, teacherId: s.teachers.t3, lessonsPerWeek: 1, minutesPerLesson: 60 },
      });
      await published(s);
      if (options.idrottParked ?? true) await park(s, idrott);
      if (slojd) await park(s, slojd);
      return s;
    };
    /** Ta in of the one brick: on Mondays 08:00 whatever time the proposal had chosen, or where the proposal had it. */
    const takeIn = async (s: School, onMonday = true) => {
      const proposal = await fill.propose({ academicYearId: s.yearId, scope: 'SCHOOL' }, s.admin);
      assert.equal(proposal.placed.length, 1, JSON.stringify(proposal.left));
      const { key, dayOfWeek, startMinutes } = proposal.placed[0]!;
      const at = onMonday ? { dayOfWeek: 1, startTime: '08:00' } : { dayOfWeek, startTime: `${String(Math.floor(startMinutes / 60)).padStart(2, '0')}:${String(startMinutes % 60).padStart(2, '0')}` };
      return sentDuring(() => fill.apply({ academicYearId: s.yearId, basis: proposal.basis, items: [{ key, ...at, roomId: s.rooms.sal2 }] }, s.admin));
    };

    await check('(pk-u) Direkt: Ta in that lays a parked lesson back onto another’s time says it, once for the request; a new lesson, the only parked one and Utkast send no statement', async () => {
      const s = await oneBrick('u');
      const taken = await takeIn(s);
      const mondays = await doubled(s, s.groups.a);
      assert.ok(mondays >= 40, `${mondays}`);
      assert.equal(taken.asked, 1);
      assert.deepEqual(taken.result.warnings.map((warning) => warning.params), [{ kind: 'GROUP', lesson: 'Idrott · 7A', count: mondays, date: YEAR_START, explain: 'yes' }]);

      // A lesson that is new has no rows until a publication: nothing is double yet.
      const fresh = await oneBrick('u2', { fresh: true });
      const laid = await takeIn(fresh);
      assert.equal(await doubled(fresh, fresh.groups.a), 0);
      assert.equal(laid.asked, 0);
      assert.deepEqual(laid.result.warnings, []);

      const only = await takeIn(await oneBrick('u3', { idrottParked: false }), false);
      assert.equal(only.asked, 0);
      assert.deepEqual(only.result.warnings, []);

      const utkast = await oneBrick('u4');
      await svc.drafts.switchMode('DRAFT', utkast.admin);
      const drafted_ = await takeIn(utkast);
      assert.equal(drafted_.asked, 0);
      assert.deepEqual(drafted_.result.warnings, []);
    });

    await check('(pk-v) Flera på en gång: two moved lessons on one parked lesson’s time, in odd and even weeks, are each said on their own row with their own days, and the first explains', async () => {
      const s = await givenSchool(owner, 'v');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.a, s.teachers.t3, s.rooms.sal2, 2, '08:00', '09:00');
      const ma = await s.lesson(s.subjects.ma, s.groups.a, s.teachers.t2, s.rooms.sal, 3, '08:00', '09:00');
      await owner.masterLesson.update({ where: { id: slojd }, data: { recurrence: 'ODD_WEEKS' } });
      await owner.masterLesson.update({ where: { id: ma }, data: { recurrence: 'EVEN_WEEKS' } });
      await published(s);
      await park(s, idrott);
      const answer = await mass.edit({ items: [slojd, ma].map((lessonId) => ({ lessonId, patch: { dayOfWeek: 1 } })) } as never, s.admin);
      const mondays = await doubled(s, s.groups.a);
      assert.ok(mondays >= 40, `${mondays}`);
      const said = answer.lessons.map((lesson) => metBy(lesson) as Array<{ count: number; explain: string }>);
      assert.deepEqual(said.map((warnings) => warnings.length), [1, 1], JSON.stringify(said));
      assert.equal(said[0]![0]!.count + said[1]![0]!.count, mondays);
      assert.ok(said[0]![0]!.count > 0 && said[1]![0]!.count > 0);
      assert.deepEqual(said.map((warnings) => warnings[0]!.explain), ['yes', 'no']);
    });

    await check('(pk-w) Direkt: a change that moves a lesson and gives it a class is asked of the rows with the class; one that takes the class off is not told of it', async () => {
      const s = await givenSchool(owner, 'w');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.sal2, 2, '08:00', '09:00');
      await published(s);
      await park(s, idrott);
      const given = await move(s, slojd, { ...slot(1, '08:00', '09:00'), extraGroupIds: [s.groups.a] } as never);
      assert.deepEqual((metBy(given) as Array<{ kind: string }>).map((params) => params.kind), ['GROUP'], JSON.stringify(given.warnings));
      const taken = await svc.masters.update(slojd, { extraGroupIds: [] }, s.admin);
      assert.deepEqual(metBy(taken), []);
      const again = await svc.masters.update(slojd, { extraGroupIds: [s.groups.a] }, s.admin);
      assert.deepEqual((metBy(again) as Array<{ kind: string }>).map((params) => params.kind), ['GROUP'], 'the class alone, on a time it already stands on');
    });

    await check('(pk-x) Flera på en gång from a week: the Ångra that gives the teacher back onto a parked lesson’s time says it', async () => {
      const s = await givenSchool(owner, 'x');
      const idrott = await s.lesson(s.subjects.idrott, s.groups.a, s.teachers.t1, s.rooms.hall, 1, '08:00', '09:00');
      const slojd = await s.lesson(s.subjects.slojd, s.groups.b, s.teachers.t3, s.rooms.sal2, 2, '08:00', '09:00');
      const ma = await s.lesson(s.subjects.ma, s.groups.b, s.teachers.t2, s.rooms.sal, 4, '10:00', '11:00');
      await published(s);
      await park(s, idrott);
      await move(s, slojd, { ...slot(1, '08:00', '09:00'), teacherId: s.teachers.t1 } as never);
      // Two rows, Slöjd first: the Ångra takes the writes back in reverse, so the row that meets the parked one is not the first of its answer.
      const changed = await mass.edit({ items: [{ lessonId: slojd, patch: { teacherId: s.teachers.t2 } }, { lessonId: ma, patch: { teacherId: s.teachers.t3 } }], from: '2096-10-01' } as never, s.admin);
      assert.deepEqual(changed.lessons.flatMap((lesson) => metBy(lesson)), []);
      assert.deepEqual(changed.undo.map((item: { mergeInto?: string }) => item.mergeInto), [ma, slojd]);
      const back = await mass.edit({ items: changed.undo } as never, s.admin);
      assert.deepEqual(back.lessons.map((lesson) => (metBy(lesson) as Array<{ kind: string }>).map((params) => params.kind)), [[], ['TEACHER']], JSON.stringify(back.lessons));
    });
  } finally {
    await sweep();
    await owner.$disconnect();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`==> Parkerad krock FAILED: ${failures}`);
    process.exitCode = 1;
  } else console.log('==> Parkerad krock passed');
}

void main();
