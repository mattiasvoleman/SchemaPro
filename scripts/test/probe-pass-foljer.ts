// Sond: ett pass som släpps följer lektionen.
//
// Ett pass slutar följa sin lektion när det blir inställt eller får en vikarie. Lektionens lärare sparas då på passet ("teachersWhenLeft"), och när passet släpps, varken
// inställt eller med vikarie, följer det lektionen därifrån som en publicering gör. Sonden kör det genom tjänsterna mot en riktig databas, i Direkt och i Utkast.
//
//   pf-a  Ta tillbaka efter ett lärarbyte: passet får de nya lärarna, och det är de som får beskedet
//   pf-b  en ångrad avbokning efter ett lärarbyte: passet får den nya läraren, det andra passet i samma avbokning är som förut
//   pf-c  en lärare som gällde bara för dagen står kvar: Ångra en vikarie för en annan, Ångra en inställning, Ångra en vikarie för den givna
//   pf-d  lektionen byter lärare medan passet har vikarie: Ångra ger den nya, säger det, och tömmer det sparade
//   pf-e  flera beslut ångras i omvänd ordning: passet följer lektionen när det släpps, inte först vid det sista beslutet
//   pf-f  Ångra en inställning efter lärarbyte: beskedet går till dem som står på passet
//   pf-g  en medlärare läggs till medan passet har vikarie: Ångra säger inte att dagen gick till någon annan
//   pf-h  ett nytt beslut på ett låst pass skriver inte över det sparade
//   pf-i  den som raderas tas ur det sparade: passet får lektionens lärare om platsen är tom, och annars lämnas den
//   pf-j  en vikarie som raderas släpper passet, och det följer lektionen
//   pf-k  ett pass utan sparat värde (inställt före kolumnen) släpps som förut
//   pf-l  ett pass som skrivs inställt av en publicering, på en lärares spärr, sparar lektionens lärare
//   pf-m  Fördela dagen sparar dem för alla pass i ett svep
//   pf-n  lektionen byts ut medan passet är inställt: passet följer den lektion det står på när det släpps
//   pf-o  lektionen tas bort medan passet är inställt: passet släpps med sina lärare, och det sparade töms
//
// Körs som de andra: DATABASE_URL (app_authenticated) och PROBE_OWNER_URL (ägaren). Skapar egna skolor (probe-passfoljer-*) och tar bort dem.
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { SupabaseAdminService } from '../../src/users/supabase-admin.service';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { CoverService } from '../../src/cover/cover.service';
import { CoverSuggestionsService } from '../../src/cover/cover-suggestions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { CancellationBatchesService } from '../../src/publication/cancellation-batches.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { moveRowsByDays } from '../../src/publication/split-band';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';
import { UsersService } from '../../src/users/users.service';

const MARKER = 'probe-passfoljer';
// År 2096: varje pass har ännu inte börjat.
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
  calendarLessons: CalendarLessonsService;
  cover: CoverService;
  suggestions: CoverSuggestionsService;
  publications: PublicationsService;
  drafts: DraftService;
  reach: DirectReachService;
  masters: MasterLessonsService;
  batches: CancellationBatchesService;
  users: UsersService;
}
type Mode = 'DIRECT' | 'DRAFT';
type Closure = { teacher: string; dayOfWeek: number; week: number };

/** A school of its own with the lessons asked for (teacher, co-teacher; one per weekday at 08), laid in the calendar, in `mode`. */
async function smallSchool(services: Services, key: string, mode: Mode, lessons: Array<[string, string | null]>, closures: Closure[] = []) {
  const { owner, publications, drafts, reach, masters, cover, calendarLessons } = services;
  const slug = `${MARKER}-${key}-${mode.toLowerCase()}`;
  const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
  const S = school.id;
  const person = (name: string, role: string, extra: Record<string, unknown> = {}) =>
    owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: role as never, firstName: name, lastName: 'Pass', email: `${name.toLowerCase()}-${slug}@probe.example.com`, ...extra } });
  const adminRow = await person('Admin', 'SCHOOL_ADMIN', { adminProfile: 'FULL' });
  const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
  const id: Record<string, string> = {};
  const names = new Map<string, string>();
  for (const name of ['A', 'B', 'C', 'D', 'E', 'F', 'V', 'W']) {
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
  const close = (closure: Closure) =>
    owner.availabilityConstraint.create({
      data: { schoolId: S, resourceType: 'TEACHER', userId: id[closure.teacher]!, date: day(dateOf(closure.dayOfWeek, closure.week)), startTime: clock('00:00'), endTime: clock('23:00'), type: 'UNAVAILABLE' },
    });
  for (const closure of closures) await close(closure);
  await publications.legacyPublish({ academicYearId: year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, admin);
  await reach.acknowledge(admin);
  const publish = async () => {
    if (mode === 'DRAFT') await publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom: YEAR_START } as never, admin);
  };
  if (mode === 'DRAFT') {
    await drafts.switchMode('DRAFT', admin);
    await publish();
  }
  const name = (teacherId: string | null) => (teacherId ? (names.get(teacherId) ?? '?') : '-');
  const rowAt = (index: number, week: number) =>
    owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: ids[index]!, date: day(dateOf(index + 1, week)) }, include: { teachers: true } });
  const shape = (teachers: Array<{ teacherId: string; role: string }>) => teachers.map((t) => `${name(t.teacherId)}:${t.role.slice(0, 1)}`).sort().join('+') || '-';
  const at = async (index: number, week: number) => shape((await rowAt(index, week)).teachers);
  /** What the pass keeps of its lesson's teachers, in the probe's letters; null when it keeps nothing. */
  const kept = async (index: number, week: number) => {
    const value = (await rowAt(index, week)).teachersWhenLeft as { lead: string | null; co: string | null } | null;
    return value === null ? null : `${name(value.lead)}/${name(value.co)}`;
  };
  const teach = async (index: number, change: { teacher?: string | null; co?: string | null }) => {
    await masters.update(
      ids[index]!,
      { ...(change.teacher !== undefined ? { teacherId: change.teacher ? id[change.teacher]! : null } : {}), ...(change.co !== undefined ? { coTeacherId: change.co ? id[change.co]! : null } : {}) } as never,
      admin,
    );
    await publish();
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
  const cancel = async (index: number, week: number) => calendarLessons.cancel((await rowAt(index, week)).id, { cause: 'MANUAL' } as never, admin);
  const reinstate = async (index: number, week: number) => calendarLessons.reinstate((await rowAt(index, week)).id, admin);
  /** A lead given for the day alone, as nothing in the product gives one: planted by the owner. */
  const givenForTheDay = async (index: number, week: number, teacher: string) => {
    const row = await rowAt(index, week);
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'LEAD' } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: row.id, teacherId: id[teacher]!, role: 'LEAD' } });
  };
  return { S, admin, id, name, ids, year, subject, group, publish, rowAt, shape, at, kept, teach, decide, undo, cancel, reinstate, givenForTheDay, absent };
}

/** The teachers among those told that a lesson goes ahead, by the probe's letters. */
async function toldTheyGoAhead(services: Services, s: Awaited<ReturnType<typeof smallSchool>>): Promise<string[]> {
  const notices = await services.owner.notification.findMany({ where: { schoolId: s.S, type: 'LESSON_REINSTATED' }, select: { userId: true } });
  const teachers = new Set(Object.values(s.id));
  return [...new Set(notices.filter((notice) => teachers.has(notice.userId)).map((notice) => s.name(notice.userId)))].sort();
}

async function scenarios(services: Services, mode: Mode): Promise<void> {
  const { owner, batches, users, suggestions } = services;

  await check(`${mode} pf-a: Ta tillbaka efter ett lärarbyte ger passet de nya lärarna och säger det till dem`, async () => {
    const s = await smallSchool(services, 'a', mode, [['A', 'B']]);
    await s.cancel(0, 1);
    assert.equal(await s.kept(0, 1), 'A/B');
    await s.teach(0, { teacher: 'C', co: null });
    assert.equal(await s.at(0, 1), 'A:L+B:A', 'det inställda passet skrivs inte');
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await s.reinstate(0, 1);
    assert.equal(await s.at(0, 1), 'C:L');
    assert.equal(await s.kept(0, 1), null);
    assert.deepEqual(await toldTheyGoAhead(services, s), ['C']);
  });

  await check(`${mode} pf-b: en ångrad avbokning efter ett lärarbyte`, async () => {
    const s = await smallSchool(services, 'b', mode, [['A', null], ['B', null]]);
    const selection = { academicYearId: s.year.id, name: `${MARKER} temadag`, cause: 'EVENT' as const, fromDate: dateOf(1, 2), toDate: dateOf(5, 2), scope: 'GROUPS' as const, groupIds: [s.group.id] };
    const made = await batches.create({ ...selection, expectedDigest: (await batches.preview(selection, s.admin)).digest }, s.admin);
    assert.deepEqual([await s.kept(0, 2), await s.kept(1, 2)], ['A/-', 'B/-']);
    await s.teach(0, { teacher: 'C' });
    await batches.reverse(made.batch.id, s.admin);
    assert.deepEqual([await s.at(0, 2), await s.at(1, 2), await s.kept(0, 2), await s.kept(1, 2)], ['C:L', 'B:L', null, null]);
  });

  await check(`${mode} pf-c: en lärare som gällde bara för dagen står kvar`, async () => {
    const s = await smallSchool(services, 'c', mode, [['A', 'C']]);
    // A vikarie for the co-teacher, undone.
    await s.givenForTheDay(0, 1, 'B');
    await s.decide(0, 1, 'C', 'SUBSTITUTE', 'V');
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'B:L+C:A');
    // A cancellation because the given one cannot come, undone.
    await s.givenForTheDay(0, 2, 'B');
    await s.decide(0, 2, 'B', 'CANCELLED');
    await s.undo(0, 2);
    assert.equal(await s.at(0, 2), 'B:L+C:A');
    // A vikarie for the given one, undone: the lesson's own teacher is not put in their place.
    await s.givenForTheDay(0, 3, 'B');
    await s.decide(0, 3, 'B', 'SUBSTITUTE', 'V');
    await s.undo(0, 3);
    assert.equal(await s.at(0, 3), 'B:L+C:A');
    assert.deepEqual([await s.kept(0, 1), await s.kept(0, 2), await s.kept(0, 3)], [null, null, null]);
  });

  await check(`${mode} pf-d: lektionen byter lärare medan passet har vikarie`, async () => {
    const s = await smallSchool(services, 'd', mode, [['A', null]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    assert.equal(await s.kept(0, 1), 'A/-');
    await s.teach(0, { teacher: 'C' });
    const answer = await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'C:L');
    assert.deepEqual(answer.reassigned, [(await s.rowAt(0, 1)).id]);
    assert.equal(await s.kept(0, 1), null);
  });

  await check(`${mode} pf-e: flera beslut ångras i omvänd ordning`, async () => {
    const s = await smallSchool(services, 'e', mode, [['A', 'C']]);
    await s.decide(0, 1, 'C', 'SUPERVISED_STUDY');
    await s.decide(0, 1, 'A', 'CANCELLED');
    await s.teach(0, { teacher: 'B', co: null });
    await s.undo(0, 1);
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'B:L');
  });

  await check(`${mode} pf-f: beskedet efter Ångra går till dem som står på passet`, async () => {
    const s = await smallSchool(services, 'f', mode, [['A', 'B']]);
    await s.decide(0, 1, 'A', 'CANCELLED');
    await s.teach(0, { teacher: 'C', co: 'D' });
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'C:L+D:A');
    assert.deepEqual(await toldTheyGoAhead(services, s), ['C', 'D']);
  });

  await check(`${mode} pf-g: en medlärare som läggs till medan passet har vikarie`, async () => {
    const s = await smallSchool(services, 'g', mode, [['A', null]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.teach(0, { co: 'C' });
    const answer = await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'A:L+C:A');
    assert.equal(answer.reassigned, undefined);
  });

  await check(`${mode} pf-h: ett nytt beslut på ett låst pass skriver inte över det sparade`, async () => {
    const s = await smallSchool(services, 'h', mode, [['A', null]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.teach(0, { teacher: 'C' });
    await s.cancel(0, 1);
    assert.equal(await s.kept(0, 1), 'A/-');
    // Held after all, the pass still has its vikarie: it is not released.
    await s.reinstate(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['V:S', 'A/-']);
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['C:L', null]);
  });

  await check(`${mode} pf-i: den som raderas tas ur det sparade`, async () => {
    const s = await smallSchool(services, 'i', mode, [['E', null]]);
    await s.cancel(0, 1);
    await s.cancel(0, 2);
    await users.remove(s.id['E']!, s.admin);
    assert.deepEqual([await s.kept(0, 1), await s.kept(0, 2)], ['-/-', '-/-']);
    await s.teach(0, { teacher: 'D' });
    await s.reinstate(0, 1);
    assert.equal(await s.at(0, 1), 'D:L');
    await s.givenForTheDay(0, 2, 'W');
    await s.reinstate(0, 2);
    assert.equal(await s.at(0, 2), 'W:L');
  });

  await check(`${mode} pf-j: en vikarie som raderas släpper passet, och det följer lektionen`, async () => {
    const s = await smallSchool(services, 'j', mode, [['A', null]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'F');
    await s.teach(0, { teacher: 'C' });
    await users.remove(s.id['F']!, s.admin);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['C:L', null]);
  });

  await check(`${mode} pf-k: ett pass utan sparat värde släpps som förut`, async () => {
    const s = await smallSchool(services, 'k', mode, [['A', null]]);
    await s.cancel(0, 1);
    await s.teach(0, { teacher: 'C' });
    const row = await s.rowAt(0, 1);
    await owner.$executeRaw`UPDATE "CalendarLessons" SET "teachersWhenLeft" = NULL, "updatedAt" = ${new Date()} WHERE "id" = ${row.id}::uuid`;
    await s.reinstate(0, 1);
    assert.equal(await s.at(0, 1), 'A:L');
  });

  await check(`${mode} pf-l: ett pass som publiceringen skriver inställt sparar lektionens lärare`, async () => {
    const s = await smallSchool(services, 'l', mode, [['A', 'B']], [{ teacher: 'A', dayOfWeek: 1, week: 1 }]);
    assert.equal((await s.rowAt(0, 1)).status, 'CANCELLED');
    assert.equal(await s.kept(0, 1), 'A/B');
    await s.teach(0, { teacher: 'C', co: null });
    await s.reinstate(0, 1);
    assert.equal(await s.at(0, 1), 'C:L');
  });

  if (mode === 'DRAFT') {
    await check(`${mode} pf-l: och ett pass som en flyttad lektion för in på spärren när den publiceras`, async () => {
      const s = await smallSchool(services, 'l2', mode, [['A', null]], [{ teacher: 'A', dayOfWeek: 2, week: 1 }]);
      await services.masters.update(s.ids[0]!, { dayOfWeek: 2 } as never, s.admin);
      await s.publish();
      const row = await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: s.ids[0]!, date: day(dateOf(2, 1)) } });
      assert.equal(row.status, 'CANCELLED');
      assert.deepEqual(row.teachersWhenLeft, { lead: s.id['A'], co: null });
    });
  }

  await check(`${mode} pf-m: Fördela dagen sparar lärarna för passen`, async () => {
    const s = await smallSchool(services, 'm', mode, [['A', null]]);
    const date = dateOf(1, 1);
    await s.absent('A', date);
    const proposal = (await suggestions.proposal(date, [], s.admin)) as unknown as { basis: string; items: Array<{ lessonId: string; absenceId: string; userId: string | null }> };
    const items = proposal.items.filter((item): item is { lessonId: string; absenceId: string; userId: string } => item.userId !== null);
    assert.equal(items.length, 1);
    await suggestions.apply(date, { basis: proposal.basis, items } as never, s.admin);
    assert.equal(await s.kept(0, 1), 'A/-');
    await s.teach(0, { teacher: 'C' });
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'C:L');
  });

  await check(`${mode} pf-n: lektionen byts ut medan passet är inställt, och passet följer den det står på`, async () => {
    const s = await smallSchool(services, 'n', mode, [['A', null], ['B', null]]);
    await s.cancel(0, 1);
    const row = await s.rowAt(0, 1);
    const read = () => owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id }, include: { teachers: true } });
    let taker = s.ids[1]!;
    if (mode === 'DRAFT') {
      // A new lesson at the same time in the draft, published: the publication gives the cancelled row to it.
      await services.masters.remove(s.ids[0]!, s.admin);
      await services.masters.create(
        { academicYearId: s.year.id, subjectId: s.subject.id, studentGroupId: s.group.id, teacherId: s.id['C']!, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' } as never,
        s.admin,
      );
      await s.publish();
      taker = (await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.year.id, teacherId: s.id['C']! } })).id;
    } else {
      // The rows are given to another lesson, as a cut or a join of lessons gives them.
      await owner.$transaction((tx) => moveRowsByDays(tx as never, [{ donorId: s.ids[0]!, takerId: taker, from: YEAR_START, to: YEAR_END }], new Date()));
    }
    assert.equal((await read()).masterLessonId, taker);
    await services.calendarLessons.reinstate(row.id, s.admin);
    const after = await read();
    assert.deepEqual([s.shape(after.teachers), after.teachersWhenLeft], [mode === 'DRAFT' ? 'C:L' : 'B:L', null]);
  });

  await check(`${mode} pf-o: lektionen tas bort medan passet är inställt, och passet släpps med sina lärare`, async () => {
    const s = await smallSchool(services, 'o', mode, [['A', null], ['B', null]]);
    await s.cancel(0, 1);
    const row = await s.rowAt(0, 1);
    await services.masters.remove(s.ids[0]!, s.admin);
    await s.publish();
    await services.calendarLessons.reinstate(row.id, s.admin);
    const after = await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id }, include: { teachers: true } });
    assert.deepEqual([after.masterLessonId, s.shape(after.teachers), after.teachersWhenLeft], [null, 'A:L', null]);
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
  const services: Services = {
    owner,
    api,
    calendarLessons,
    cover,
    suggestions: new CoverSuggestionsService(api, cover),
    publications,
    drafts: new DraftService(api, calendar, versions, realtime as never),
    reach: new DirectReachService(api),
    masters: new MasterLessonsService(api, realtime as never, notifications),
    batches: new CancellationBatchesService(api, realtime as never, notifications),
    users: new UsersService(api, { isConfigured: false } as unknown as SupabaseAdminService, notifications),
  };

  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  try {
    for (const mode of ['DIRECT', 'DRAFT'] as const) await scenarios(services, mode);
  } finally {
    await sweep();
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('probe-pass-foljer: ok');
  process.exit(0);
}

void main();
