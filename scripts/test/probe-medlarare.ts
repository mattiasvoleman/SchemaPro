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
//   mc-e  ett tillfälle där medläraren tagits bort för dagen: den nya medläraren får det, i båda lägena; Ångra tar bort beslutet och säger att dagen fick en annan
//   mc-f  delning från en vecka med ny medlärare: före snittet den gamla, från snittet den nya
//   mc-g  familjerna får besked som vid byte av huvudlärare, lärarna inget (som för huvudläraren)
//   mc-h  ett andra byte, bara medläraren, publicerat eller sparat för sig: följer med, och familjen får besked
//   mc-i  Utkast: en lektion som gjorts om under nytt id behåller sina rader, och de får de nya lärarna, utom raderna med närvaro eller vikarie
//   mc-j  medläraren väljs som huvudlärare utan att medlärarfältet nämns (brädets dialog): personen står en gång, och kalendern går att publicera vidare
//   mc-k  samma person har varit både lärare och medlärare: medläraren är kvar när huvudläraren går vidare (dialogen, Byt lärare och Ångra, från en vecka, delad post)
//   mc-l  ny medlärare från en vecka och sedan Ångra: familjen får besked, och halvan som slås ihop ger raderna den gamla medläraren igen
//   mc-m  Direkt: en avbokad lektion vars två lärare byter plats och som flyttas, och sedan ångras avbokningen: den kommer tillbaka med båda lärarna
//   mc-n  dagsbeslut och lärarbyten: en ny lärare får dagen som beslutet tömde, medläraren som håller dagen står kvar när hen tas bort och ger vika för en ny
//         medlärare (också på en omgjord lektion), och Ångra tar bort den kvarhållna när dagen har sin huvudlärare, säger när den som får dagen har en annan
//         lektion då och när lektionen inte har någon lärare
//   mc-o  Direkt: en version återställd ger raderna versionens huvudlärare och medlärare: efter ett platsbyte, ett byte av medlärare och en tillagd medlärare,
//         och ett tillfälle med vikarie lämnas som det är
//   mc-p  en slumpad jämförelse med fast frö: samma steg i Utkast (publicerat efter varje byte) och i Direkt ger samma rader, ingen står på en rad hen har
//         tagits bort från för sin frånvaro, och en rad saknar huvudlärare bara när lektionens lärare är den som ett beslut håller borta
//   mc-q  den som ett beslut har tagit bort för sin frånvaro sätts inte tillbaka: omkastade lärare, en återställd version, A → B → A och en ångrad avbokning
//         av en flyttad lektion; ett pass ingen står på är obesatt på tavlan, i frånvarons antal och i Fördela dagen, ändringen säger hur många, och en
//         vikarie kan sättas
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
import { CoverSuggestionsService } from '../../src/cover/cover-suggestions.service';
import { TeacherAbsencesService } from '../../src/cover/teacher-absences.service';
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

interface Services {
  owner: PrismaClient;
  api: PrismaService;
  cover: CoverService;
  publications: PublicationsService;
  drafts: DraftService;
  reach: DirectReachService;
  masters: MasterLessonsService;
  versions: ScheduleVersionsService;
  batches: CancellationBatchesService;
  absences: TeacherAbsencesService;
  suggestions: CoverSuggestionsService;
}
type Mode = 'DIRECT' | 'DRAFT';

/** A school of its own with the lessons asked for (teacher, co-teacher; one per weekday at 08), laid in the calendar, in `mode`. */
async function smallSchool(services: Services, key: string, mode: Mode, lessons: Array<[string, string | null]>) {
  const { owner, publications, drafts, reach, masters, cover } = services;
  const slug = `${MARKER}-${key}-${mode.toLowerCase()}`;
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const S = school.id;
  const person = (name: string, role: string, extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: role as never, firstName: name, lastName: 'Med', email: `${name.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const adminRow = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
  const id: Record<string, string> = {};
  const names = new Map<string, string>();
  for (const name of ['A', 'B', 'C', 'D', 'V', 'W']) {
    const row = await person(name, 'TEACHER');
    id[name] = row.id;
    names.set(row.id, name);
  }
  const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: day(YEAR_START), endDate: day(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
  const subject = await owner.subject.create({ data: { schoolId: S, name: `Ma ${slug}` } });
  const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
  await person('Elev', 'STUDENT', { studentGroupId: group.id });
  const room = await owner.room.create({ data: { schoolId: S, name: `${slug} sal`, capacity: 30 } });
  const ids: string[] = [];
  for (const [index, [teacher, co]] of lessons.entries()) {
    const row = await owner.masterLesson.create({
      data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: id[teacher]!, coTeacherId: co ? id[co]! : null, roomId: room.id, dayOfWeek: index + 1, startTime: clock('08:00'), endTime: clock('09:00') },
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
  const name = (teacherId: string | null) => (teacherId ? names.get(teacherId)! : '-');
  /** The row of lesson `index` in week `week` (0 is the first), whatever publication has done to the lesson's id. */
  const rowAt = (index: number, week: number) =>
    owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: ids[index]!, date: day(dateOf(index + 1, week)) }, include: { teachers: true } });
  const shape = (teachers: Array<{ teacherId: string; role: string }>) => teachers.map((t) => `${name(t.teacherId)}:${t.role.slice(0, 1)}`).sort().join('+') || '-';
  const at = async (index: number, week: number) => shape((await rowAt(index, week)).teachers);
  /** The lesson's teachers changed, and published in Utkast. */
  const teach = async (index: number, change: { teacher?: string | null; co?: string | null }) => {
    const answer = (await masters.update(
      ids[index]!,
      {
        ...(change.teacher !== undefined ? { teacherId: change.teacher ? id[change.teacher]! : null } : {}),
        ...(change.co !== undefined ? { coTeacherId: change.co ? id[change.co]! : null } : {}),
      } as never,
      admin,
    )) as unknown as { warnings: Array<{ code: string; params: Record<string, unknown> }> };
    await publish();
    return answer;
  };
  const absent = async (teacher: string, date: string) =>
    (await owner.teacherAbsence.findFirst({ where: { userId: id[teacher]!, status: 'ACTIVE', startsAt: { lt: new Date(`${date}T23:00:00Z`) }, endsAt: { gt: new Date(`${date}T00:00:00Z`) } } })) ??
    owner.teacherAbsence.create({ data: { schoolId: S, userId: id[teacher]!, startsAt: new Date(`${date}T00:00:00Z`), endsAt: new Date(`${date}T23:00:00Z`) } });
  const decide = async (index: number, week: number, teacher: string, kind: 'SUBSTITUTE' | 'CO_TEACHER' | 'SUPERVISED_STUDY' | 'CANCELLED', substitute?: string) => {
    const row = await rowAt(index, week);
    const absence = await absent(teacher, iso(row.date));
    await cover.decide(row.id, { absenceId: absence.id, kind, expected: 'OPEN', ...(substitute ? { substituteId: id[substitute]! } : {}) } as never, admin);
  };
  /** The newest decision on the row undone. */
  const undo = async (index: number, week: number) => {
    const row = await rowAt(index, week);
    const newest = await owner.teacherAbsenceCover.findFirstOrThrow({ where: { calendarLessonId: row.id }, orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }] });
    return cover.undo(row.id, newest.absenceId, admin);
  };
  return { S, admin, id, name, ids, year, publish, rowAt, shape, at, teach, decide, undo, absent };
}

/** mc-n. */
async function decisionsAndTeachers(services: Services): Promise<void> {
  for (const mode of ['DIRECT', 'DRAFT'] as const) {
    await check(`${mode} mc-n: dagsbeslut och lärarbyten`, async () => {
      const s = await smallSchool(services, 'beslut', mode, [['A', 'C'], ['A', 'C'], ['A', 'C'], ['A', null]]);
      // The co-teacher takes the day and is then made the lesson's teacher; and a teacher new to the lesson.
      await s.decide(0, 1, 'A', 'CO_TEACHER');
      await s.teach(0, { teacher: 'C', co: null });
      assert.equal(await s.at(0, 1), 'C:L');
      await s.decide(1, 1, 'A', 'SUPERVISED_STUDY');
      await s.teach(1, { teacher: 'D' });
      assert.equal(await s.at(1, 1), 'C:A+D:L');
      // The one who holds the day is taken off the lesson: they stay on the day, and leave it when its teacher comes back.
      await s.decide(2, 1, 'A', 'CO_TEACHER');
      await s.teach(2, { co: null });
      assert.deepEqual([await s.at(2, 1), await s.at(2, 2)], ['C:A', 'A:L']);
      await s.undo(2, 1);
      assert.equal(await s.at(2, 1), 'A:L');
      // Ångra when whoever has the lesson now stands beside on the day: moved up to lead, and said when they have another lesson then.
      await s.decide(0, 2, 'C', 'SUBSTITUTE', 'V');
      await s.teach(0, { teacher: 'D' });
      await s.undo(0, 2);
      assert.equal(await s.at(0, 2), 'D:L');
      await s.decide(3, 1, 'A', 'SUPERVISED_STUDY');
      // B is a vikarie on lesson 2's day at the same hour, on another lesson of that week's Thursday.
      const thursday = await s.rowAt(3, 1);
      const elsewhere = await services.owner.calendarLesson.create({
        data: { schoolId: s.S, studentGroupId: thursday.studentGroupId, subjectId: thursday.subjectId, date: thursday.date, startsAt: thursday.startsAt, endsAt: thursday.endsAt, status: 'SCHEDULED' },
      });
      await services.owner.calendarLessonTeacher.create({ data: { schoolId: s.S, calendarLessonId: elsewhere.id, teacherId: s.id['B']!, role: 'SUBSTITUTE' } });
      await s.teach(3, { teacher: 'B' });
      assert.equal(await s.at(3, 1), 'B:L');
      const answer = await s.undo(3, 1);
      assert.equal(await s.at(3, 1), 'B:L');
      assert.equal(answer.doubleBooked, undefined, 'B stod redan på dagen');
      await s.decide(3, 2, 'B', 'SUPERVISED_STUDY');
      await s.teach(3, { teacher: null });
      const nobody = await s.undo(3, 2);
      assert.deepEqual([nobody.untaught, nobody.reassigned], [[(await s.rowAt(3, 2)).id], undefined]);
      assert.equal(await s.at(3, 2), '-');
    });
    await check(`${mode} mc-n: den kvarhållna medläraren ger vika för en ny, och går när beslutet ångras sedan dagen fått en lärare`, async () => {
      const s = await smallSchool(services, 'kvar', mode, [['A', 'C'], ['A', 'C'], ['A', 'C']]);
      await s.decide(0, 1, 'A', 'CO_TEACHER');
      await s.teach(0, { co: null });
      await s.teach(0, { co: 'B' });
      assert.equal(await s.at(0, 1), 'B:A');
      await s.decide(1, 1, 'A', 'SUPERVISED_STUDY');
      await s.teach(1, { co: null });
      await s.teach(1, { teacher: 'B' });
      assert.equal(await s.at(1, 1), 'B:L+C:A');
      await s.undo(1, 1);
      assert.equal(await s.at(1, 1), 'B:L');
      if (mode === 'DRAFT') {
        // The same on a lesson that is made anew: its rows are adopted, and follow it.
        await s.decide(2, 1, 'A', 'CO_TEACHER');
        await s.teach(2, { co: null });
        const { id: old, createdAt: _created, updatedAt: _updated, trayRows: _tray, ...data } = await services.owner.masterLesson.findUniqueOrThrow({ where: { id: s.ids[2]! } });
        const [, made] = await services.owner.$transaction([
          services.owner.masterLesson.delete({ where: { id: old } }),
          services.owner.masterLesson.create({ data: { ...data, coTeacherId: s.id['D']! } }),
        ]);
        s.ids[2] = made.id;
        await s.publish();
        assert.deepEqual([await s.at(2, 1), await s.at(2, 2)], ['D:A', 'A:L+D:A']);
      }
    });
    await check(`${mode} mc-n: den som får dagen i stället och har en annan lektion då läggs in och nämns`, async () => {
      const s = await smallSchool(services, 'dubbel', mode, [['A', null]]);
      await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
      const row = await s.rowAt(0, 1);
      const elsewhere = await services.owner.calendarLesson.create({
        data: { schoolId: s.S, studentGroupId: row.studentGroupId, subjectId: row.subjectId, date: row.date, startsAt: row.startsAt, endsAt: row.endsAt, status: 'SCHEDULED' },
      });
      await services.owner.calendarLessonTeacher.create({ data: { schoolId: s.S, calendarLessonId: elsewhere.id, teacherId: s.id['D']!, role: 'SUBSTITUTE' } });
      await s.teach(0, { teacher: 'D' });
      const answer = await s.undo(0, 1);
      assert.equal(await s.at(0, 1), 'D:L');
      assert.deepEqual(answer.doubleBooked, [{ lessonId: row.id, teacherId: s.id['D'] }]);
    });
  }
}

/** The restore, with the hand work it says it takes accepted. */
async function restore(services: Services, versionId: string, admin: AuthenticatedUser): Promise<{ warnings?: Array<{ code: string; params: Record<string, unknown> }> }> {
  try {
    return (await services.versions.restore(versionId, admin, {} as never)) as never;
  } catch (error) {
    const said = (error as { getResponse?: () => { params?: { handChanged?: number } } }).getResponse?.();
    if (said?.params?.handChanged === undefined) throw error;
    return (await services.versions.restore(versionId, admin, { confirmHandChanged: said.params.handChanged } as never)) as never;
  }
}

/** mc-o. */
async function restoreAfterSwap(services: Services): Promise<void> {
  const cases: Array<[string, [string, string | null], { teacher?: string; co?: string | null }, string, string]> = [
    ['platsbyte', ['A', 'B'], { teacher: 'B', co: 'A' }, 'A:A+B:L', 'A:L+B:A'],
    ['bytt-medlarare', ['A', 'B'], { co: 'C' }, 'A:L+C:A', 'A:L+B:A'],
    ['tillagd-medlarare', ['A', null], { co: 'B' }, 'A:L+B:A', 'A:L'],
    ['borttagen-medlarare', ['A', 'B'], { co: null }, 'A:L', 'A:L+B:A'],
  ];
  for (const [key, lesson, change, changed, restored] of cases) {
    await check(`DIRECT mc-o: en återställd version efter ${key}`, async () => {
      const s = await smallSchool(services, `aterstall-${key}`, 'DIRECT', [lesson]);
      const saved = (await services.versions.create(s.year.id, 'före bytet', s.admin)) as unknown as { id: string };
      await s.teach(0, change);
      assert.equal(await s.at(0, 1), changed);
      // A day a vikarie holds is theirs, whatever the version says of the lesson.
      await s.decide(0, 3, change.teacher ?? 'A', 'SUBSTITUTE', 'V');
      const covered = await s.at(0, 3);
      await restore(services, saved.id, s.admin);
      assert.deepEqual([await s.at(0, 1), await s.at(0, 2), await s.at(0, 3)], [restored, restored, covered]);
    });
  }
}

/** mc-q: who a decision has taken off a row for their own absence is not put back by anything that follows the grundschema. */
async function decisionBeatsTheTemplate(services: Services): Promise<void> {
  const { owner, cover, absences, suggestions, batches, masters } = services;
  const pairOf = async (s: Awaited<ReturnType<typeof smallSchool>>, index: number, week: number, teacher: string) => {
    const row = await s.rowAt(index, week);
    const board = await cover.board(iso(row.date), iso(row.date), s.admin);
    const item = board.items.find((pair) => pair.lessonId === row.id && pair.absentTeacherId === s.id[teacher]);
    assert.ok(item, `${teacher} står på tavlan för ${iso(row.date)}`);
    return item;
  };
  for (const mode of ['DIRECT', 'DRAFT'] as const) {
    for (const way of ['handändring', 'återställd version'] as const) {
      await check(`${mode} mc-q: omkastade lärare genom ${way}: den borta sätts inte tillbaka, och Ångra ger dagen`, async () => {
        const s = await smallSchool(services, `q-omkastat-${way === 'handändring' ? 'hand' : 'ver'}`, mode, [['C', 'A']]);
        const saved = (await services.versions.create(s.year.id, 'före bytet', s.admin)) as unknown as { id: string };
        await s.teach(0, { teacher: 'A', co: 'C' });
        await s.decide(0, 1, 'A', 'CO_TEACHER');
        assert.equal(await s.at(0, 1), 'C:A');
        if (way === 'handändring') await s.teach(0, { teacher: 'C', co: 'A' });
        else {
          await restore(services, saved.id, s.admin);
          await s.publish();
        }
        assert.deepEqual([await s.at(0, 1), await s.at(0, 2)], ['C:L', 'A:A+C:L']);
        assert.equal((await pairOf(s, 0, 1, 'A')).status, 'HANDLED');
        await s.undo(0, 1);
        assert.equal(await s.at(0, 1), 'A:A+C:L');
      });
      await check(`${mode} mc-q: A → B → A genom ${way}: den borta sätts inte tillbaka i någon roll`, async () => {
        const s = await smallSchool(services, `q-tillbaka-${way === 'handändring' ? 'hand' : 'ver'}`, mode, [['A', 'C'], ['A', 'C']]);
        const saved = (await services.versions.create(s.year.id, 'före bytet', s.admin)) as unknown as { id: string };
        await s.decide(0, 1, 'A', 'SUPERVISED_STUDY');
        await s.decide(1, 1, 'C', 'SUPERVISED_STUDY');
        await s.teach(0, { teacher: 'B' });
        await s.teach(1, { co: 'D' });
        assert.deepEqual([await s.at(0, 1), await s.at(1, 1)], ['B:L+C:A', 'A:L+D:A']);
        if (way === 'handändring') {
          await s.teach(0, { teacher: 'A' });
          await s.teach(1, { co: 'C' });
        } else {
          await restore(services, saved.id, s.admin);
          await s.publish();
        }
        assert.deepEqual([await s.at(0, 1), await s.at(1, 1)], ['C:A', 'A:L']);
        assert.deepEqual([await s.at(0, 2), await s.at(1, 2)], ['A:L+C:A', 'A:L+C:A']);
      });
    }
    await check(`${mode} mc-q: passet ingen står på är obesatt på tavlan, i frånvarons antal och i Fördela dagen, och en vikarie kan sättas`, async () => {
      const s = await smallSchool(services, 'q-obesatt', mode, [['A', 'B'], ['A', 'B']]);
      await s.decide(0, 1, 'B', 'CO_TEACHER');
      await s.decide(1, 1, 'B', 'SUPERVISED_STUDY');
      assert.deepEqual([await s.at(0, 1), await s.at(1, 1)], ['A:L', 'A:L']);
      const answer = await s.teach(0, { teacher: 'B', co: null });
      const other = await s.teach(1, { teacher: 'B', co: null });
      assert.deepEqual([await s.at(0, 1), await s.at(1, 1), await s.at(0, 2)], ['-', '-', 'B:L']);
      // The change says how many passes it left with nobody, where it wrote the calendar itself; a self-study day is meant to have nobody.
      assert.deepEqual(
        [answer.warnings.filter((w) => w.code === 'TEACHER_AWAY_PASSES_OPEN'), other.warnings.filter((w) => w.code === 'TEACHER_AWAY_PASSES_OPEN')],
        [mode === 'DIRECT' ? [{ code: 'TEACHER_AWAY_PASSES_OPEN', params: { count: 1 } }] : [], []],
      );
      const emptied = await pairOf(s, 0, 1, 'B');
      assert.deepEqual([emptied.status, emptied.decisionStale], ['OPEN', true]);
      assert.equal((await pairOf(s, 1, 1, 'B')).status, 'HANDLED');
      const row = await s.rowAt(0, 1);
      const mine = await absences.list({ userId: s.id['B']! } as never, s.admin);
      const counted = mine.find((absence) => absence.id === emptied.absenceId)!;
      assert.deepEqual([counted.counts.open, counted.counts.handled], [1, 0], 'frånvarons antal');
      const proposal = await suggestions.proposal(iso(row.date), [], s.admin);
      assert.ok([...proposal.items, ...proposal.unassigned].some((entry) => entry.lessonId === row.id), 'Fördela dagen tar med passet');
      await cover.decide(row.id, { absenceId: emptied.absenceId, kind: 'SUBSTITUTE', substituteId: s.id['W']!, expected: 'OPEN' } as never, s.admin);
      assert.equal(await s.at(0, 1), 'W:S');
      assert.equal((await pairOf(s, 0, 1, 'B')).status, 'COVERED');
    });
    await check(`${mode} mc-r: en ångrad vikarie efter ett lärarbyte ger passet lektionens lärare av i dag`, async () => {
      const s = await smallSchool(services, 'r-vikarie', mode, [['A', 'B'], ['A', 'B']]);
      await s.decide(0, 1, 'B', 'SUBSTITUTE', 'W');
      await s.decide(1, 1, 'B', 'SUBSTITUTE', 'V');
      // En ny huvudlärare utan medlärare, och en ny huvudlärare med en ny medlärare, medan vikarierna står.
      await s.teach(0, { teacher: 'C', co: null });
      await s.teach(1, { teacher: 'C', co: 'D' });
      assert.deepEqual([await s.at(0, 1), await s.at(1, 1)], ['A:L+W:S', 'A:L+V:S']);
      await s.undo(0, 1);
      await s.undo(1, 1);
      assert.deepEqual([await s.at(0, 1), await s.at(1, 1)], ['C:L', 'C:L+D:A']);
    });
    await check(`${mode} mc-r: en återställd version säger hur många pass som blev utan lärare`, async () => {
      // Lektionerna är Bs i versionen; sedan får A dem med B som medlärare, och dagens beslut tar bort B.
      const s = await smallSchool(services, 'r-antal', mode, [['B', null], ['B', null]]);
      const saved = (await services.versions.create(s.year.id, 'Bs lektioner', s.admin)) as unknown as { id: string };
      await s.teach(0, { teacher: 'A', co: 'B' });
      await s.teach(1, { teacher: 'A', co: 'B' });
      await s.decide(0, 1, 'B', 'CO_TEACHER');
      await s.decide(1, 1, 'B', 'SUPERVISED_STUDY');
      assert.deepEqual([await s.at(0, 1), await s.at(1, 1)], ['A:L', 'A:L']);
      const answer = await restore(services, saved.id, s.admin);
      // Direkt skriver kalendern här; ett självstudiepass ska stå utan lärare och räknas inte.
      assert.deepEqual(
        (answer.warnings ?? []).filter((w) => w.code === 'TEACHER_AWAY_PASSES_OPEN'),
        mode === 'DIRECT' ? [{ code: 'TEACHER_AWAY_PASSES_OPEN', params: { count: 1 } }] : [],
      );
      await s.publish();
      assert.deepEqual([await s.at(0, 1), await s.at(1, 1), await s.at(0, 2)], ['-', '-', 'B:L']);
    });
    await check(`${mode} mc-r: ett ångrat Ställ in efter ett lärarbyte ger passet lektionens lärare av i dag`, async () => {
      const s = await smallSchool(services, 'r-installd', mode, [['A', 'B']]);
      await s.decide(0, 1, 'A', 'CANCELLED');
      await s.teach(0, { teacher: 'C', co: 'D' });
      assert.equal(await s.at(0, 1), 'A:L+B:A');
      await s.undo(0, 1);
      assert.deepEqual([await s.at(0, 1), await s.at(0, 2)], ['C:L+D:A', 'C:L+D:A']);
    });
  }
  await check('DIRECT mc-q: en ångrad avbokning av en flyttad lektion ger inte dagen den som är borta', async () => {
    const s = await smallSchool(services, 'q-avbokad', 'DIRECT', [['A', 'C']]);
    await s.decide(0, 9, 'C', 'SUPERVISED_STUDY');
    assert.equal(await s.at(0, 9), 'A:L');
    const group = await owner.studentGroup.findFirstOrThrow({ where: { schoolId: s.S } });
    const selection = { academicYearId: s.year.id, name: `q-avbokad ${s.S}`, cause: 'EVENT' as const, fromDate: dateOf(1, 9), toDate: dateOf(5, 9), scope: 'GROUPS' as const, groupIds: [group.id] };
    const cancelled = await batches.create({ ...selection, expectedDigest: (await batches.preview(selection, s.admin)).digest }, s.admin);
    await masters.update(s.ids[0]!, { startTime: '18:00', endTime: '19:00' } as never, s.admin);
    await batches.reverse(cancelled.batch.id, s.admin);
    assert.deepEqual([await s.at(0, 9), await s.at(0, 8)], ['A:L', 'A:L+C:A']);
  });
  await check('DIRECT mc-q: en ångrad avbokning av en flyttad lektion låter medläraren hålla dagen', async () => {
    const s = await smallSchool(services, 'q-haller', 'DIRECT', [['A', 'C']]);
    await s.decide(0, 9, 'A', 'CO_TEACHER');
    await s.teach(0, { co: null });
    assert.equal(await s.at(0, 9), 'C:A');
    const group = await owner.studentGroup.findFirstOrThrow({ where: { schoolId: s.S } });
    const selection = { academicYearId: s.year.id, name: `q-haller ${s.S}`, cause: 'EVENT' as const, fromDate: dateOf(1, 9), toDate: dateOf(5, 9), scope: 'GROUPS' as const, groupIds: [group.id] };
    const cancelled = await batches.create({ ...selection, expectedDigest: (await batches.preview(selection, s.admin)).digest }, s.admin);
    await masters.update(s.ids[0]!, { startTime: '18:00', endTime: '19:00' } as never, s.admin);
    await batches.reverse(cancelled.batch.id, s.admin);
    assert.deepEqual([await s.at(0, 9), await s.at(0, 8)], ['C:A', 'A:L']);
  });
}

const WORLDS = 8;
const STEPS = 10;

/** mc-p: the same steps in both modes, chosen by a fixed seed from what the rows are. */
async function comparison(services: Services): Promise<void> {
  await check(`mc-p: ${WORLDS} världar, ${STEPS} steg: samma rader i Utkast och Direkt`, async () => {
    let steps = 0;
    for (let world = 0; world < WORLDS; world++) {
      let seed = 1000 + world * 7919;
      const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
      const pick = <T>(from: readonly T[]) => from[Math.floor(random() * from.length)]!;
      const lessons: Array<[string, string | null]> = [['A', 'B'], ['C', 'D'], ['A', null]];
      const direct = await smallSchool(services, `jf${world}`, 'DIRECT', lessons);
      const draft = await smallSchool(services, `jf${world}`, 'DRAFT', lessons);
      const history: string[] = [];
      const WEEKS = [1, 2];
      /** Rows whose lesson got other teachers while a vikarie held them: they are laid again when the last decision is undone, not before (two absences and a swap can leave such a row without its lead until then), so the rule about the lead is not asked of them while a decision stands. Both modes are still compared. */
      const changedUnderVikarie = new Set<string>();
      /** Both schools' rows as words, and the rule about the lead, asked of each. */
      const compare = async () => {
        const said: string[][] = [];
        // Nobody is on a row a decision has taken them off for their own absence, in any role.
        for (const s of [direct, draft]) {
          for (const cover of await services.owner.teacherAbsenceCover.findMany({ where: { schoolId: s.S }, select: { calendarLessonId: true, absentTeacherId: true } })) {
            const back = await services.owner.calendarLessonTeacher.count({ where: { calendarLessonId: cover.calendarLessonId, teacherId: cover.absentTeacherId } });
            assert.equal(back, 0, `värld ${world}: ${s.name(cover.absentTeacherId)} står på en rad hen är borta från; ${history.join(' ; ')}`);
          }
        }
        for (const s of [direct, draft]) {
          const rows: string[] = [];
          for (const index of lessons.keys()) {
            const lesson = await services.owner.masterLesson.findUniqueOrThrow({ where: { id: s.ids[index]! } });
            for (const week of WEEKS) {
              const row = await s.rowAt(index, week);
              rows.push(`${index}/${week} ${s.shape(row.teachers)}`);
              const waiting = changedUnderVikarie.has(`${index}/${week}`) && (await services.owner.teacherAbsenceCover.count({ where: { calendarLessonId: row.id } })) > 0;
              if (lesson.teacherId && !waiting && !row.teachers.some((t) => t.role === 'LEAD' || t.role === 'SUBSTITUTE')) {
                const tookIt = (await services.owner.teacherAbsenceCover.count({ where: { calendarLessonId: row.id, absentTeacherId: lesson.teacherId } })) > 0;
                assert.ok(tookIt, `värld ${world}: lektion ${index} vecka ${week} saknar huvudlärare (${s.shape(row.teachers)}) utan beslut; ${history.join(' ; ')}`);
              }
            }
          }
          said.push(rows);
        }
        assert.deepEqual(said[1], said[0], `värld ${world}: Utkast ≠ Direkt efter ${history.join(' ; ')}`);
      };
      /** The step done in both; a refusal must be the same refusal. */
      const both = async (label: string, run: (s: Awaited<ReturnType<typeof smallSchool>>) => Promise<unknown>) => {
        const codes: Array<string | null> = [];
        for (const s of [direct, draft]) {
          try {
            await run(s);
            codes.push(null);
          } catch (error) {
            const code = (error as { getResponse?: () => { code?: string } }).getResponse?.()?.code;
            if (!code) throw new Error(`värld ${world}, ${label} efter ${history.join(' ; ')}: ${(error as Error).message}`);
            codes.push(code);
          }
        }
        assert.equal(codes[1], codes[0], `värld ${world}, ${label}: olika nekanden efter ${history.join(' ; ')}`);
        history.push(codes[0] ? `${label}→${codes[0]}` : label);
        steps += 1;
        await compare();
      };
      const lessonOf = async (index: number) => {
        const row = await services.owner.masterLesson.findUniqueOrThrow({ where: { id: direct.ids[index]! } });
        return { teacher: row.teacherId ? direct.name(row.teacherId) : null, co: row.coTeacherId ? direct.name(row.coTeacherId) : null };
      };
      await compare();
      for (let step = 0; step < STEPS; step++) {
        const index = pick([0, 1, 2]);
        const week = pick(WEEKS);
        const what = pick(['teacher', 'teacher', 'co', 'swap', 'decide', 'decide', 'decide', 'undo', 'undo'] as const);
        const now = await lessonOf(index);
        if (what === 'teacher' || what === 'co' || what === 'swap') {
          for (const w of WEEKS) if ((await direct.rowAt(index, w)).teachers.some((t) => t.role === 'SUBSTITUTE')) changedUnderVikarie.add(`${index}/${w}`);
        }
        if (what === 'teacher') {
          const to = random() < 0.5 && now.co ? now.co : random() < 0.08 ? null : pick(['A', 'B', 'C', 'D']);
          await both(`lärare(${index},${to})`, (s) => s.teach(index, { teacher: to }));
        } else if (what === 'co') {
          const to = random() < 0.15 && now.teacher ? now.teacher : random() < 0.3 ? null : pick(['A', 'B', 'C', 'D']);
          await both(`medlärare(${index},${to})`, (s) => s.teach(index, { co: to }));
        } else if (what === 'swap') {
          if (now.teacher && now.co) await both(`byt plats(${index})`, (s) => s.teach(index, { teacher: now.co, co: now.teacher }));
        } else if (what === 'decide') {
          const on = (await direct.rowAt(index, week)).teachers.filter((t) => t.role !== 'SUBSTITUTE').map((t) => ({ who: direct.name(t.teacherId), role: t.role })).sort((a, b) => a.role.localeCompare(b.role));
          if (on.length === 0) continue;
          const { who } = pick(on);
          const kind = pick(['SUBSTITUTE', 'CO_TEACHER', 'SUPERVISED_STUDY'] as const);
          const substitute = kind === 'SUBSTITUTE' ? pick(['V', 'W']) : undefined;
          await both(`beslut(${index}/${week},${who} borta,${kind})`, (s) => s.decide(index, week, who, kind, substitute));
        } else {
          if ((await services.owner.teacherAbsenceCover.count({ where: { calendarLessonId: (await direct.rowAt(index, week)).id } })) === 0) continue;
          await both(`ångra(${index}/${week})`, (s) => s.undo(index, week));
        }
      }
      // Every decision undone, newest first: what is left is what the lessons say.
      for (const index of lessons.keys()) {
        for (const week of WEEKS) {
          while ((await services.owner.teacherAbsenceCover.count({ where: { calendarLessonId: (await direct.rowAt(index, week)).id } })) > 0) {
            await both(`ångra allt(${index}/${week})`, (s) => s.undo(index, week));
          }
        }
      }
    }
    console.log(`     (mc-p) ${steps} steg jämförda`);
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
        assert.equal(await shapeOn(l.borttagenForDagen.id, away), 'A:LEAD+C:ASSISTANT');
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
            ['A:LEAD+B:ASSISTANT', 'A:LEAD+V:SUBSTITUTE', 'A:LEAD+C:ASSISTANT', 'B:ASSISTANT+W:SUBSTITUTE'],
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
        await check(`${mode} mc-m: en ångrad avbokning efter platsbyte och flytt ger båda lärarna`, async () => {
          assert.equal(await shapeOn(l.avbokad.id, dateOf(l.avbokad.dayOfWeek, 9)), 'A:ASSISTANT+B:LEAD');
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
    const absences = new TeacherAbsencesService(api, realtime as never, notifications, cover);
    const suggestions = new CoverSuggestionsService(api, cover);
    const services = { owner, api, cover, publications, drafts, reach, masters, versions, batches, absences, suggestions };
    await decisionsAndTeachers(services);
    await restoreAfterSwap(services);
    await decisionBeatsTheTemplate(services);
    await comparison(services);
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
