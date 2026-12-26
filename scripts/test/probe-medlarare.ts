// Sond: medläraren följer lektionen till de kommande tillfällena.
//
// En lektion i grundschemat har en huvudlärare och kan ha en medlärare. Kalenderns tillfällen har dem som rader (LEAD, ASSISTANT). Tills nu skrev
// ett byte bara huvudläraren: medläraren stod kvar, en ny kom aldrig dit, och bytte man plats på dem eller gjorde medläraren till huvudlärare stod
// lektionerna utan huvudlärare. Sonden kör samma byten i Direkt (handändringen) och i Utkast (publiceringen) mot en riktig databas och läser raderna.
//
//   mc-a  bytt, tillagd och borttagen medlärare följer med
//   mc-b  ombytta platser, och medläraren blir huvudlärare: varje tillfälle har en huvudlärare
//   mc-c  ett tillfälle med vikarie lämnas som det är, och ett med närvaro också
//   mc-d  ett rum som ändrats för en dag står kvar när bara medläraren byts
//   mc-e  ett tillfälle där medläraren tagits bort för dagen: Direkt ger det den nya, Utkast lämnar det; Ångra tar bort beslutet och ger dagen den som har lektionen nu
//   mc-f  delning från en vecka med ny medlärare: före snittet den gamla, från snittet den nya
//   mc-g  familjerna får besked som vid byte av huvudlärare, lärarna inget (som för huvudläraren)
//   mc-h  ett andra byte, bara medläraren, publicerat eller sparat för sig: följer med, och familjen får besked
//   mc-i  Utkast: en lektion som gjorts om under nytt id behåller sina rader, och de får de nya lärarna, utom raderna med närvaro, vikarie eller borttagen medlärare
//   mc-j  medläraren väljs som huvudlärare utan att medlärarfältet nämns (brädets dialog): personen står en gång, och kalendern går att publicera vidare
//   mc-k  samma person har varit både lärare och medlärare: medläraren är kvar när huvudläraren går vidare (dialogen, Byt lärare och Ångra, från en vecka, delad post)
//   mc-l  ny medlärare från en vecka och sedan Ångra: familjen får besked, och halvan som slås ihop ger raderna den gamla medläraren igen
//   mc-m  Direkt: en avbokad lektion vars två lärare byter plats och som flyttas, och sedan ångras avbokningen: den kommer tillbaka med huvudläraren
//
// Körs som de andra: DATABASE_URL (app_authenticated) och PROBE_OWNER_URL (ägaren). Skapar egna skolor (probe-medlarare-*) och tar bort dem.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { CancellationBatchesService } from '../../src/publication/cancellation-batches.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MassEditService } from '../../src/calendar/mass-edit.service';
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

const MARKER = 'probe-medlarare';
// År 2096: varje tillfälle har ännu inte börjat, så regeln om det som passerat prövas av närvaron (den andra halvan av samma villkor).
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
/** Datumet för lektionens veckodag (1 = måndag) i årets vecka `week` (0 = den första). */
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

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined, notifyLessonsChanged: async () => undefined, notifyCoverBoardChanged: () => undefined };
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: async () => undefined } as never);
  const calendar = new CalendarService(api);
  const calendarLessons = new CalendarLessonsService(api, realtime as never, notifications);
  const cover = new CoverService(api, realtime as never, notifications, calendarLessons);
  const versions = new ScheduleVersionsService(api, notifications);
  const publications = new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime as never, versions);
  const drafts = new DraftService(api, calendar, versions, realtime as never);
  const reach = new DirectReachService(api);
  const masters = new MasterLessonsService(api, realtime as never, notifications);
  const splits = new LessonSplitService(api, realtime as never, masters);
  const mass = new MassEditService(api, masters, versions, splits);
  const batches = new CancellationBatchesService(api, realtime as never, notifications);

  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();

  try {
    for (const mode of ['DIRECT', 'DRAFT'] as const) {
      const slug = `${MARKER}-${mode.toLowerCase()}`;
      const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
      const S = school.id;
      const person = (key: string, role: string, extra: Record<string, unknown> = {}) =>
        owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: role as never, firstName: key, lastName: 'Med', email: `${key.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
      const adminRow = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
      const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      const id: Record<string, string> = {};
      const names = new Map<string, string>();
      // A, B, C, D huvud- och medlärare, V och W vikarier.
      for (const key of ['A', 'B', 'C', 'D', 'V', 'W']) {
        const row = await person(key, 'TEACHER');
        id[key] = row.id;
        names.set(row.id, key);
      }
      const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
      const subject = await owner.subject.create({ data: { schoolId: S, name: `Ma ${slug}` } });
      const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
      const pupil = await person('Elev', 'STUDENT', { studentGroupId: group.id });
      const rooms: Array<{ id: string }> = [];
      for (const n of [1, 2]) rooms.push(await owner.room.create({ data: { schoolId: S, name: `${slug} sal ${n}`, capacity: 30 } }));

      // En lektion per fall, var och en på sin egen dag och tid, så att fallen inte rör varandra.
      let slot = 0;
      const lesson = async (teacher: string, co: string | null) => {
        const [dayOfWeek, hour] = [(slot % 5) + 1, 8 + Math.floor(slot / 5) * 2];
        slot += 1;
        const row = await owner.masterLesson.create({
          data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: id[teacher]!, coTeacherId: co ? id[co]! : null, roomId: rooms[0]!.id, dayOfWeek, startTime: clock(`${String(hour).padStart(2, '0')}:00`), endTime: clock(`${String(hour + 1).padStart(2, '0')}:00`) },
        });
        return { id: row.id, dayOfWeek };
      };
      const l = {
        bytt: await lesson('A', 'B'),
        tillagd: await lesson('A', null),
        borttagen: await lesson('A', 'B'),
        ombytta: await lesson('A', 'B'),
        upphojd: await lesson('A', 'B'),
        vikarieForMed: await lesson('A', 'B'),
        vikarieForHuvud: await lesson('A', 'B'),
        narvaro: await lesson('A', 'B'),
        rum: await lesson('A', 'B'),
        borttagenForDagen: await lesson('A', 'B'),
        delad: await lesson('A', 'B'),
        gjordOm: await lesson('A', 'B'),
        gjordOmOmbytt: await lesson('A', 'B'),
        somHuvud: await lesson('A', 'B'),
        // Samma person i båda rollerna på vägen (mc-k).
        ochTillbaka: await lesson('A', 'B'),
        vidare: await lesson('A', 'B'),
        bytOchAngra: await lesson('A', 'B'),
        franEnVecka: await lesson('A', 'B'),
        dubbel: await lesson('C', 'C'),
        sedanMed: await lesson('A', 'B'),
        medFranVecka: await lesson('A', 'B'),
        avbokad: await lesson('A', 'B'),
      };
      await publications.legacyPublish({ academicYearId: year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, admin);
      await reach.acknowledge(admin);

      const rowOn = async (lessonId: string, date: string) => {
        const row = await owner.calendarLesson.findFirst({ where: { masterLessonId: lessonId, date: day(date) }, include: { teachers: true } });
        assert.ok(row, `tillfället ${date} finns`);
        return row;
      };
      const shapeOf = (teachers: Array<{ teacherId: string; role: string }>) => teachers.map((t) => `${names.get(t.teacherId)}:${t.role}`).sort().join('+') || '(ingen)';
      /** Varje tillfälle av lektionen, utom de givna datumen, räknat per uppsättning lärare. */
      const shapes = async (lessonId: string, except: string[] = []) => {
        const rows = await owner.calendarLesson.findMany({ where: { masterLessonId: lessonId }, include: { teachers: true } });
        return [...new Set(rows.filter((row) => !except.includes(iso(row.date))).map((row) => shapeOf(row.teachers)))].sort();
      };
      const shapeOn = async (lessonId: string, date: string) => shapeOf((await rowOn(lessonId, date)).teachers);

      // Det skolan har gjort med enskilda dagar, före bytet.
      const forMed = dateOf(l.vikarieForMed.dayOfWeek, 2);
      await calendarLessons.assignSubstitute((await rowOn(l.vikarieForMed.id, forMed)).id, { teacherId: id['V']!, replacesTeacherId: id['B']! } as never, admin);
      const forHuvud = dateOf(l.vikarieForHuvud.dayOfWeek, 3);
      await calendarLessons.assignSubstitute((await rowOn(l.vikarieForHuvud.id, forHuvud)).id, { teacherId: id['V']!, replacesTeacherId: id['A']! } as never, admin);
      const held = dateOf(l.narvaro.dayOfWeek, 1);
      await owner.attendanceRecord.create({ data: { schoolId: S, calendarLessonId: (await rowOn(l.narvaro.id, held)).id, studentId: pupil.id, status: 'PRESENT' } });
      const moved = dateOf(l.rum.dayOfWeek, 2);
      await owner.calendarLesson.update({ where: { id: (await rowOn(l.rum.id, moved)).id }, data: { roomId: rooms[1]!.id } });
      const away = dateOf(l.borttagenForDagen.dayOfWeek, 2);
      const absence = await owner.teacherAbsence.create({ data: { schoolId: S, userId: id['B']!, startsAt: new Date(`${away}T00:00:00Z`), endsAt: new Date(`${away}T23:00:00Z`) } });
      const awayRow = await rowOn(l.borttagenForDagen.id, away);
      await cover.decide(awayRow.id, { absenceId: absence.id, kind: 'CO_TEACHER', expected: 'OPEN' } as never, admin);
      assert.equal(await shapeOn(l.borttagenForDagen.id, away), 'A:LEAD');

      // Det skolan har gjort med dagar på lektionen som sedan görs om (mc-i).
      const omDay = (week: number) => rowOn(l.gjordOm.id, dateOf(l.gjordOm.dayOfWeek, week));
      const omRows = { held: (await omDay(1)).id, forMed: (await omDay(2)).id, utanMed: (await omDay(3)).id, forHuvud: (await omDay(4)).id };
      await owner.attendanceRecord.create({ data: { schoolId: S, calendarLessonId: omRows.held, studentId: pupil.id, status: 'PRESENT' } });
      await calendarLessons.assignSubstitute(omRows.forMed, { teacherId: id['V']!, replacesTeacherId: id['B']! } as never, admin);
      await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: omRows.utanMed, role: 'ASSISTANT' } });
      await calendarLessons.assignSubstitute(omRows.forHuvud, { teacherId: id['W']!, replacesTeacherId: id['A']! } as never, admin);
      if (mode === 'DRAFT') await drafts.switchMode('DRAFT', admin);
      await owner.notification.deleteMany({ where: { schoolId: S } });

      const give = (lessonId: string, teacher: string, co: string | null) =>
        masters.update(lessonId, { teacherId: id[teacher]!, coTeacherId: co ? id[co]! : null } as never, admin) as Promise<{ propagatedLessons: number }>;
      const answers = {
        bytt: await give(l.bytt.id, 'A', 'C'),
        tillagd: await give(l.tillagd.id, 'A', 'C'),
        borttagen: await give(l.borttagen.id, 'A', null),
        ombytta: await give(l.ombytta.id, 'B', 'A'),
        upphojd: await give(l.upphojd.id, 'B', null),
        vikarieForMed: await give(l.vikarieForMed.id, 'C', 'B'),
        vikarieForHuvud: await give(l.vikarieForHuvud.id, 'A', 'C'),
        narvaro: await give(l.narvaro.id, 'A', 'C'),
        rum: await give(l.rum.id, 'A', 'C'),
        borttagenForDagen: await give(l.borttagenForDagen.id, 'A', 'C'),
      };
      // En lektion som görs om (tas bort och skapas lika, i en transaktion) i utkastet: publiceringen ger den nya lektionen den gamlas rader.
      const remake = async (lessonId: string, teacher: string, co: string) => {
        const { id: _id, createdAt: _created, updatedAt: _updated, trayRows: _tray, ...data } = await owner.masterLesson.findUniqueOrThrow({ where: { id: lessonId } });
        const before = (await owner.calendarLesson.findMany({ where: { masterLessonId: lessonId }, select: { id: true } })).map((row) => row.id).sort();
        const [, made] = await owner.$transaction([
          owner.masterLesson.delete({ where: { id: lessonId } }),
          owner.masterLesson.create({ data: { ...data, teacherId: id[teacher]!, coTeacherId: id[co]! } }),
        ]);
        return { id: made.id, before };
      };
      const remade = mode === 'DRAFT' ? { gjordOm: await remake(l.gjordOm.id, 'A', 'C'), gjordOmOmbytt: await remake(l.gjordOmOmbytt.id, 'B', 'A') } : null;
      // Brädets dialog skickar huvudläraren och inte medläraren: grundschemat får samma person två gånger.
      await masters.update(l.somHuvud.id, { teacherId: id['B']! } as never, admin);
      const cut = dateOf(1, 5);
      const split = (await splits.split(l.delad.id, { from: cut, change: { coTeacherId: id['C']! } } as never, admin)) as unknown as { middle: { id: string } };
      const rowCount = await owner.calendarLesson.count({ where: { masterLessonId: l.bytt.id } });
      if (mode === 'DRAFT') await publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom: YEAR_START } as never, admin);

      await check(`${mode} mc-a: bytt, tillagd och borttagen medlärare följer med`, async () => {
        assert.deepEqual(await shapes(l.bytt.id), ['A:LEAD+C:ASSISTANT']);
        assert.deepEqual(await shapes(l.tillagd.id), ['A:LEAD+C:ASSISTANT']);
        assert.deepEqual(await shapes(l.borttagen.id), ['A:LEAD']);
      });
      await check(`${mode} mc-b: ombytta platser och upphöjd medlärare har en huvudlärare`, async () => {
        assert.deepEqual(await shapes(l.ombytta.id), ['A:ASSISTANT+B:LEAD']);
        assert.deepEqual(await shapes(l.upphojd.id), ['B:LEAD']);
      });
      await check(`${mode} mc-c: tillfällen med vikarie eller närvaro lämnas som de är`, async () => {
        assert.equal(await shapeOn(l.vikarieForMed.id, forMed), 'A:LEAD+V:SUBSTITUTE');
        assert.deepEqual(await shapes(l.vikarieForMed.id, [forMed]), ['B:ASSISTANT+C:LEAD']);
        assert.equal(await shapeOn(l.vikarieForHuvud.id, forHuvud), 'B:ASSISTANT+V:SUBSTITUTE');
        assert.deepEqual(await shapes(l.vikarieForHuvud.id, [forHuvud]), ['A:LEAD+C:ASSISTANT']);
        assert.equal(await shapeOn(l.narvaro.id, held), 'A:LEAD+B:ASSISTANT');
        assert.deepEqual(await shapes(l.narvaro.id, [held]), ['A:LEAD+C:ASSISTANT']);
      });
      await check(`${mode} mc-d: ett rum ändrat för dagen står kvar`, async () => {
        assert.equal((await rowOn(l.rum.id, moved)).roomId, rooms[1]!.id);
        assert.equal(await shapeOn(l.rum.id, moved), 'A:LEAD+C:ASSISTANT');
      });
      await check(`${mode} mc-e: medläraren borttagen för dagen, och Ångra ger dagen den som är medlärare nu`, async () => {
        const expected = mode === 'DIRECT' ? 'A:LEAD+C:ASSISTANT' : 'A:LEAD';
        assert.equal(await shapeOn(l.borttagenForDagen.id, away), expected);
        const answer = await cover.undo(awayRow.id, absence.id, admin);
        assert.deepEqual(answer.reassigned, [awayRow.id]);
        assert.equal(await shapeOn(l.borttagenForDagen.id, away), 'A:LEAD+C:ASSISTANT');
        assert.equal(await owner.teacherAbsenceCover.count({ where: { calendarLessonId: awayRow.id } }), 0, 'beslutet är borta');
      });
      await check(`${mode} mc-f: delning från en vecka med ny medlärare`, async () => {
        const rows = await owner.calendarLesson.findMany({ where: { masterLessonId: { in: [l.delad.id, split.middle.id] } }, include: { teachers: true } });
        const before = [...new Set(rows.filter((row) => iso(row.date) < cut).map((row) => shapeOf(row.teachers)))];
        const after = [...new Set(rows.filter((row) => iso(row.date) >= cut).map((row) => shapeOf(row.teachers)))];
        assert.deepEqual([before, after], [['A:LEAD+B:ASSISTANT'], ['A:LEAD+C:ASSISTANT']]);
      });
      await check(`${mode} mc-g: familjerna får besked, lärarna inget`, async () => {
        const told = await owner.notification.findMany({ where: { schoolId: S, type: 'SCHEDULE_CHANGED' }, select: { userId: true } });
        assert.ok(told.some((row) => row.userId === pupil.id), 'eleven har fått besked');
        assert.equal(told.filter((row) => Object.values(id).includes(row.userId)).length, 0);
        if (mode === 'DIRECT') assert.equal(answers.bytt.propagatedLessons, rowCount, 'ett byte av enbart medlärare räknar sina tillfällen');
      });
      if (remade) {
        await check(`${mode} mc-i: en omgjord lektions rader får de nya lärarna`, async () => {
          for (const [entry, shape] of [[remade.gjordOm, 'A:LEAD+C:ASSISTANT'], [remade.gjordOmOmbytt, 'A:ASSISTANT+B:LEAD']] as const) {
            const rows = await owner.calendarLesson.findMany({ where: { masterLessonId: entry.id }, select: { id: true } });
            const ids = new Set(rows.map((row) => row.id));
            assert.ok(entry.before.every((before) => ids.has(before)), 'raderna är de gamla');
            const own: string[] = entry === remade.gjordOm ? Object.values(omRows) : [];
            assert.deepEqual([...new Set((await owner.calendarLesson.findMany({ where: { masterLessonId: entry.id, id: { notIn: own } }, include: { teachers: true } })).map((row) => shapeOf(row.teachers)))], [shape]);
          }
          const kept = async (rowId: string) => shapeOf(await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: rowId } }));
          assert.deepEqual(
            [await kept(omRows.held), await kept(omRows.forMed), await kept(omRows.utanMed), await kept(omRows.forHuvud)],
            ['A:LEAD+B:ASSISTANT', 'A:LEAD+V:SUBSTITUTE', 'A:LEAD', 'B:ASSISTANT+W:SUBSTITUTE'],
          );
        });
      }
      await check(`${mode} mc-j: medläraren som huvudlärare står en gång, och kalendern går att publicera vidare`, async () => {
        if (mode === 'DIRECT') await publications.legacyPublish({ academicYearId: year.id, fromDate: '2096-10-29', toDate: '2096-11-02' } as never, admin);
        assert.deepEqual(await shapes(l.somHuvud.id), ['B:LEAD']);
      });
      await owner.notification.deleteMany({ where: { schoolId: S } });
      await give(l.bytt.id, 'A', 'B');
      if (mode === 'DRAFT') await publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom: YEAR_START } as never, admin);
      await check(`${mode} mc-h: ett andra byte av enbart medlärare följer med och meddelas`, async () => {
        assert.deepEqual(await shapes(l.bytt.id), ['A:LEAD+B:ASSISTANT']);
        const told = await owner.notification.findMany({ where: { schoolId: S, type: 'SCHEDULE_CHANGED', userId: pupil.id } });
        assert.equal(told.length, 1);
      });

      // Samma person i båda rollerna på vägen. Varje steg sparas för sig, och publiceras i Utkast.
      const published = async () => {
        if (mode === 'DRAFT') await publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom: YEAR_START } as never, admin);
      };
      const teach = async (lessonId: string, change: { teacher?: string; co?: string }) => {
        await masters.update(lessonId, { ...(change.teacher ? { teacherId: id[change.teacher]! } : {}), ...(change.co ? { coTeacherId: id[change.co]! } : {}) } as never, admin);
        await published();
      };
      type Edited = { undo: unknown[] };
      const changeTeacher = async (lessonId: string, from?: string) => {
        const answer = (await mass.edit({ ...(from ? { from } : {}), items: [{ lessonId, patch: { teacherId: id['B']!, expected: { teacherId: id['A']! } } }] } as never, admin)) as unknown as Edited;
        await published();
        await mass.edit({ items: answer.undo } as never, admin);
        await published();
      };
      await teach(l.ochTillbaka.id, { teacher: 'B' });
      await teach(l.ochTillbaka.id, { teacher: 'A' });
      await teach(l.vidare.id, { teacher: 'B' });
      await teach(l.vidare.id, { teacher: 'C' });
      await changeTeacher(l.bytOchAngra.id);
      const week = dateOf(1, 6);
      await changeTeacher(l.franEnVecka.id, week);
      await teach(l.dubbel.id, { co: 'D' });
      await teach(l.sedanMed.id, { teacher: 'B' });
      await teach(l.sedanMed.id, { co: 'D' });
      // Ny medlärare från en vecka (bara API:t säger det för flera lektioner), sedan Ångra: halvan slås ihop med lektionen igen.
      await owner.notification.deleteMany({ where: { schoolId: S } });
      const coFrom = (await mass.edit({ from: week, items: [{ lessonId: l.medFranVecka.id, patch: { coTeacherId: id['C']!, expected: { coTeacherId: id['B']! } } }] } as never, admin)) as unknown as Edited;
      await published();
      const toldOfCut = await owner.notification.count({ where: { schoolId: S, type: 'SCHEDULE_CHANGED', userId: pupil.id } });
      const halvesOf = async (lessonId: string) => (await owner.masterLesson.findMany({ where: { OR: [{ id: lessonId }, { splitOfId: lessonId }] }, select: { id: true } })).map((row) => row.id);
      const bySide = async (lessonIds: string[]) => {
        const rows = await owner.calendarLesson.findMany({ where: { masterLessonId: { in: lessonIds } }, include: { teachers: true } });
        return [rows.filter((row) => iso(row.date) < week), rows.filter((row) => iso(row.date) >= week)].map((side) => [...new Set(side.map((row) => shapeOf(row.teachers)))].sort());
      };
      const cutShapes = await bySide(await halvesOf(l.medFranVecka.id));
      await mass.edit({ items: coFrom.undo } as never, admin);
      await published();
      await check(`${mode} mc-l: ny medlärare från en vecka följer med, familjen får besked, och Ångra ger den gamla igen`, async () => {
        assert.deepEqual(cutShapes, [['A:LEAD+B:ASSISTANT'], ['A:LEAD+C:ASSISTANT']]);
        assert.equal(toldOfCut, 1);
        assert.equal((await halvesOf(l.medFranVecka.id)).length, 1, 'halvan är borta');
        assert.deepEqual(await bySide([l.medFranVecka.id]), [['A:LEAD+B:ASSISTANT'], ['A:LEAD+B:ASSISTANT']]);
      });
      // Sist: avbokningen tar hela klassens vecka.
      if (mode === 'DIRECT') {
        const selection = { academicYearId: year.id, name: `${slug} temadag`, cause: 'EVENT' as const, fromDate: dateOf(1, 9), toDate: dateOf(5, 9), scope: 'GROUPS' as const, groupIds: [group.id] };
        const cancelled = await batches.create({ ...selection, expectedDigest: (await batches.preview(selection, admin)).digest }, admin);
        await masters.update(l.avbokad.id, { teacherId: id['B']!, coTeacherId: id['A']! } as never, admin);
        await masters.update(l.avbokad.id, { startTime: '18:00', endTime: '19:00' } as never, admin);
        await batches.reverse(cancelled.batch.id, admin);
        await check(`${mode} mc-m: en ångrad avbokning efter platsbyte och flytt ger en huvudlärare`, async () => {
          assert.equal(await shapeOn(l.avbokad.id, dateOf(l.avbokad.dayOfWeek, 9)), 'B:LEAD');
        });
      }
      await check(`${mode} mc-k: medläraren är kvar sedan samma person har haft båda rollerna`, async () => {
        const halves = (await owner.masterLesson.findMany({ where: { OR: [{ id: l.franEnVecka.id }, { splitOfId: l.franEnVecka.id }] }, select: { id: true } })).map((row) => row.id);
        const both = await owner.calendarLesson.findMany({ where: { masterLessonId: { in: halves } }, include: { teachers: true } });
        assert.deepEqual(
          [await shapes(l.ochTillbaka.id), await shapes(l.vidare.id), await shapes(l.bytOchAngra.id), [...new Set(both.map((row) => shapeOf(row.teachers)))], await shapes(l.dubbel.id), await shapes(l.sedanMed.id)],
          [['A:LEAD+B:ASSISTANT'], ['B:ASSISTANT+C:LEAD'], ['A:LEAD+B:ASSISTANT'], ['A:LEAD+B:ASSISTANT'], ['C:LEAD+D:ASSISTANT'], ['B:LEAD+D:ASSISTANT']],
        );
      });
    }
  } finally {
    await sweep();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('probe-medlarare: ok');
  process.exit(0);
}

void main();
