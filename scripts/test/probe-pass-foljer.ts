// Sond: ett pass som släpps följer lektionen.
//
// Ett pass slutar följa sin lektion när det blir inställt eller får en vikarie. Lektionens lärare sparas då på passet ("teachersWhenLeft"), och när passet släpps, varken
// inställt eller med vikarie, följer det lektionen därifrån som en publicering gör. Sonden kör det genom tjänsterna mot en riktig databas, i Direkt och i Utkast.
//
//   pf-a  Ta tillbaka efter ett lärarbyte: passet får de nya lärarna, och det är de som får beskedet
//   pf-b  en ångrad avbokning efter ett lärarbyte: passet får den nya läraren, det andra passet i samma avbokning är som förut
//   pf-c  en lärare som står på passet utan att lektionen nämner hen: platsen går till lektionens lärare när det sista beslutet ångras, vem beslutet än gällde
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
//   pf-p  en sjuk vikarie ersätts av självstudier: passet släpps och följer, den som kommer på det får beskedet, och Ångra låser det igen
//   pf-q  en sjuk vikarie försvinner när medläraren håller dagen: detsamma
//   pf-r  tavlans massinställning sparar lärarna för passen
//   pf-s  en medlärare som raderas tas ur det sparade
//   pf-t  en vikarie som raderas från ett inställt pass släpper inte det
//   pf-u  en ångrad vikarie på ett pass som förblir inställt ger platsen till den som har lektionen nu
//   pf-v  två medlärare borta med varsin vikarie, medläraren byts: det nyaste beslutet går att ångra
//   pf-w  ett pass med närvaro får tillbaka precis dem beslutet tog bort
//   pf-x  ett inställt pass som adopteras av en ny lektion vid publiceringen (utkast) sparar den lektionens lärare
//   pf-y  ett lärarbyte (överlämning) på ett inställt pass, och Ångra allt
//   pf-z  ett lärarbyte gör passets vikarie ordinarie: det släpps, och Ångra allt låser det igen
//   pf-å  en version återställs medan passet är inställt, och medan det har vikarie
//   pf-ä  lektionen delas medan passet är inställt, och medan det har vikarie
//   pf-ö  huvudläraren och medläraren har bytt plats medan passet är inställt: Ångra ger dem de nya platserna
//   pf-T5 en bortplockad medlärare får inte passet tillbaka när lektionen har släppt hen (T5, T5b, T5c)
//   pf-T7 en medlärare vars vikarie blivit sjuk får den plats lektionen har hen på, hur lektionen än ändrats (T7–T7d), också när passet ställs in efter släppet (T8)
//   pf-R  en rest på passet kommer inte tillbaka: platsen går till lektionens lärare (huvudlärare, medlärare, medläraren som höll dagen)
//   pf-H  lektionen byter lärare, passet ställs in och tas tillbaka medan beslut står (H1–H7, H9): med alla beslut ångrade har passet lektionens två
//   pf-J  ett pass med närvaro följer ingen: en släppt medlärare som bara höll dagen går ändå (J1, J4), och en borttagen vars roll tagits får lektionens andra (J6)
//   pf-N  ångrandet som tömmer ett pass vars lektion inte har någon lärare säger det
//   pf-K  ett tillfälle på ett datum lektionen inte går (flyttat av en klasslärare): ångrandet ger exakt dem beslutet tog bort (K1c, K2c), och ett släpp följer inte
//   pf-V  ett pass flyttat inom dagen (CalendarLessons.movedFrom*) ställs in eller får vikarie och släpps: det står kvar på den nya tiden och minns den gamla, en ändring av
//         lektionen som inte flyttar något lämnar det, och när lektionens tid skrivs på det är det inte längre flyttat
//   pf-W  ett pass flyttat till en annan dag: ändras lektionens tid går det till den nya tiden i veckan det flyttades från, inte flyttat längre, och klassen får ingen andra lektion
//
// EN LEKTION SOM FLYTTATS FÖR SITT DATUM står kvar så länge lektionen i grundschemat står där den flyttades från (movedRowUnder, src/calendar/moved-from.ts). Var skrivare, flytt till en annan
// dag samma vecka och till en annan vecka:
//   pf-M1  salen ändras: passet står kvar på flyttens dag och tid, salen följer bara passet som står i lektionens gamla sal
//   pf-M2  veckodag och tid ändras: passet går till lektionens nya plats i veckan det flyttades från
//   pf-M3  den nya platsen har passerat: passet står kvar flyttat
//   pf-M4  lektionen går inte längre det datum passet flyttades från: passet tas, och räknas som förlorat dagsarbete
//   pf-M5  en återställd version (M5: reglerna 1 och 2; M5b: 3 och 4)
//   pf-M6  en återtagen avbokning, också när lektionens sal raderats efter publiceringen
//   pf-M7  ett flyttat pass med närvaro: veckan får ingen andra lektion på lektionens nya veckodag
//   pf-M8  en återtagen avbokning dömer ett flyttat pass efter mallen som är publicerad för datumet det flyttades från, inte för veckan det står i (Utkast, delad publicering)
//   pf-M9  ett salsbyte för dagen som sparas medan lektionen ändras skrivs inte över på ett flyttat pass som står kvar (Direkt)
//   pf-M10 ett pass som går tillbaka får sin sal före flytten, eller lektionens, och aldrig flyttens: vid ändring, publicering och återställning
//   pf-M11 en återställning till den plats passet redan står på tömmer märkningen
//   pf-M12 ett pass som står kvar vid en återställning håller sin dag mot lektionens andra (tvillingen)
//   pf-M13..M19 ett flyttat pass hör till den dag det flyttades från: publicerad del, veckans tvilling, utläggningen och halvan av en delad lektion
//   pf-M20..M28 samma regel där granskningen fann hål: brickan, en borttagen lektion, en ursprungsdag som passerat (delning, sista dag, väntande pass), en halvas utanför-datum,
//         ett inställt besök och sammanslagningen
//   pf-F  ett planerat flyttat pass följer med när lektionen gjorts om (Utkast): den lektion som står där passet flyttades från antar det, med flyttens dag, tid, sal och
//         anteckning (F1–F9: en omgjord lektion på båda platserna, två pass som bytt plats, ett lov, varannan vecka, flytt inom dagen, bara ursprungsveckan publicerad, ett eget
//         flyttat pass på ursprungsplatsen, ett ensamt pass, en kvarstående lektion där passet står). Skulle en lektion för klassen läggas ovanpå passet tas det som förut
//         (F10), en annan publik också (F11), salen före flytten följer lektionens nya sal (F12), och ett pass som en lektions rad redan ligger under tas (F13). Av två pass
//         som bytt plats behåller den lektion som görs om sitt (F14), ett pass som lektionen dit det gick tar är inte längre flyttat (F15), och en halvklass räknas (F16). Den
//         som redan har en rad en dag tar ingen till (F17), en lektion utan sal som får en sal märker ingen rad (F18), och överlämningens fråga svarar som publiceringen (F19).
//         Har ett inställt pass flyttats till samma tid som ett planerat står det planerade kvar (F20)
//   pf-A  en vikarie som själv blir sjuk: allt ångrat ger lektionens lärare, vem som än ersatte hen och vad hens par än beslutades som. Beslutar man något annat går vikarien ur
//         passet med beskedet om indraget vikariat, om inte ett annat beslut nämner hen. Också när en överlämning gör en vikarie mitt i kedjan ordinarie (i utkast efter nästa publicering)
//
// När alla beslut är ångrade och passet är återställt har det samma lärare som ett pass utan beslut hade haft: lektionens lärare nu. Samma regel prövas utan databas på
// slumpade följder i src/cover/held-undo.twin.spec.ts, som också säger vilka två fall den inte gäller.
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
import { movedFromAfter } from '../../src/calendar/moved-from';
import { zonedTimeToUtc } from '../../src/common/utils/time';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { CoverService } from '../../src/cover/cover.service';
import { CoverRequestsService } from '../../src/cover/cover-requests.service';
import { CoverSuggestionsService } from '../../src/cover/cover-suggestions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { CancellationBatchesService } from '../../src/publication/cancellation-batches.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { rowsToBeAdopted } from '../../src/publication/draft-publish';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { moveRowsByDays } from '../../src/publication/split-band';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TeacherHandoverJobService } from '../../src/teacher-handover/teacher-handover.job';
import { TeacherHandoverService } from '../../src/teacher-handover/teacher-handover.service';
import { TeacherHandoverSweep } from '../../src/teacher-handover/teacher-handover.sweep';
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
  requests: CoverRequestsService;
  publications: PublicationsService;
  drafts: DraftService;
  reach: DirectReachService;
  masters: MasterLessonsService;
  batches: CancellationBatchesService;
  users: UsersService;
  splits: LessonSplitService;
  versions: ScheduleVersionsService;
  handovers: TeacherHandoverService;
  jobs: TeacherHandoverJobService;
}
type Mode = 'DIRECT' | 'DRAFT';
type Closure = { teacher: string; dayOfWeek: number; week: number };
/** The läsår a school is built in: its Monday, the last day laid, its last day, and the day the first publication in utkast takes effect. */
type Span = { start: string; publishedTo: string; end: string; validFrom: string };
const YEAR: Span = { start: YEAR_START, publishedTo: PUBLISHED_TO, end: YEAR_END, validFrom: YEAR_START };
const plusDays = (date: string, days: number) => iso(new Date(day(date).getTime() + days * 86_400_000));
const TODAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' }).format(new Date());
/** A läsår around today: its week 3 has passed, week 4 is this week, and weeks 5 to 11 are ahead. For what turns on whether a day has passed. */
const AROUND_TODAY: Span = (() => {
  const start = plusDays(TODAY, -((day(TODAY).getUTCDay() + 6) % 7) - 28);
  const end = plusDays(start, 11 * 7 + 4);
  return { start, publishedTo: end, end, validFrom: TODAY };
})();

/** A school of its own with the lessons asked for (teacher, co-teacher; one per weekday at 08), laid in the calendar, in `mode`. */
async function smallSchool(services: Services, key: string, mode: Mode, lessons: Array<[string, string | null]>, closures: Closure[] = [], dates: { startDate?: Date; endDate?: Date } = {}, span: Span = YEAR) {
  const { owner, publications, drafts, reach, masters, cover, calendarLessons } = services;
  const dayIn = (dayOfWeek: number, week: number) => plusDays(span.start, week * 7 + dayOfWeek - 1);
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
  const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: day(span.start), endDate: day(span.end), gradeNumbering: 'NIOARIG', isActive: true } });
  const subject = await owner.subject.create({ data: { schoolId: S, name: `Ma ${slug}` } });
  const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${slug} 7A`, kind: 'CLASS', gradeLevel: 7 } });
  const pupil = await person('Elev', 'STUDENT', { studentGroupId: group.id });
  const room = await owner.room.create({ data: { schoolId: S, name: `${slug} sal`, capacity: 30 } });
  const ids: string[] = [];
  for (const [index, [teacher, co]] of lessons.entries()) {
    const row = await owner.masterLesson.create({
      data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId: id[teacher]!, coTeacherId: co ? id[co]! : null, roomId: room.id, dayOfWeek: index + 1, startTime: clock('08:00'), endTime: clock('09:00'), ...dates },
    });
    ids.push(row.id);
  }
  const close = (closure: Closure) =>
    owner.availabilityConstraint.create({
      data: { schoolId: S, resourceType: 'TEACHER', userId: id[closure.teacher]!, date: day(dayIn(closure.dayOfWeek, closure.week)), startTime: clock('00:00'), endTime: clock('23:00'), type: 'UNAVAILABLE' },
    });
  for (const closure of closures) await close(closure);
  await publications.legacyPublish({ academicYearId: year.id, fromDate: span.start, toDate: span.publishedTo } as never, admin);
  await reach.acknowledge(admin);
  const publish = async () => {
    if (mode === 'DRAFT') await publications.publish({ academicYearId: year.id, acknowledgeWarnings: true, validFrom: span.validFrom } as never, admin);
  };
  if (mode === 'DRAFT') {
    await drafts.switchMode('DRAFT', admin);
    await publish();
  }
  const name = (teacherId: string | null) => (teacherId ? (names.get(teacherId) ?? '?') : '-');
  const rowAt = (index: number, week: number) =>
    owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: ids[index]!, date: day(dayIn(index + 1, week)) }, include: { teachers: true } });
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
  /** A co-teacher for the day alone, as a takeback that leaves a row can leave one: planted by the owner. */
  const besideForTheDay = async (index: number, week: number, teacher: string) => {
    const row = await rowAt(index, week);
    await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: row.id, role: 'ASSISTANT' } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: row.id, teacherId: id[teacher]!, role: 'ASSISTANT' } });
  };
  /** Another lesson of the teacher's at the same time as the pass, planted by the owner: they are busy then. */
  const busy = async (teacher: string, index: number, week: number) => {
    const row = await rowAt(index, week);
    const other = await owner.calendarLesson.create({ data: { schoolId: S, subjectId: subject.id, studentGroupId: group.id, date: row.date, startsAt: row.startsAt, endsAt: row.endsAt, status: 'SCHEDULED' } });
    await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: other.id, teacherId: id[teacher]!, role: 'LEAD' } });
  };
  const register = async (index: number, week: number) =>
    owner.attendanceRecord.create({ data: { schoolId: S, calendarLessonId: (await rowAt(index, week)).id, studentId: pupil.id, status: 'PRESENT' } });
  /** Who is on a pass and what it keeps, by the pass itself: after a cut or an adoption it is another lesson's. */
  const passNow = async (lessonId: string) => {
    const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: lessonId }, include: { teachers: true } });
    const value = row.teachersWhenLeft as { lead: string | null; co: string | null } | null;
    return [shape(row.teachers), value === null ? null : `${name(value.lead)}/${name(value.co)}`];
  };
  const settled = async () => {
    for (let waited = 0; services.jobs.running.length > 0; waited += 1) {
      assert.ok(waited < 3000, 'the run did not end in 60 s');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { run } = await services.jobs.latest(year.id, admin);
    assert.ok(run && (run.status === 'DONE' || run.status === 'UNDONE'), `${run?.status} ${run?.errorCode} ${JSON.stringify(run?.errorParams)}`);
  };
  /** A handover of the whole tjänst from one to the other, from the year's first day, run to its end. */
  const handover = async (from: string, to: string) => {
    const body = { academicYearId: year.id, fromTeacherId: id[from]!, toTeacherId: id[to]!, fromDate: span.start };
    const preview = await services.handovers.preview(body, admin);
    const { runId } = await services.jobs.start({ ...body, hash: preview.hash }, admin);
    await settled();
    return runId;
  };
  const takeBack = async (runId: string) => {
    await services.jobs.undo(runId, admin);
    await settled();
  };
  return { S, admin, id, name, ids, year, subject, group, publish, rowAt, shape, at, kept, teach, decide, undo, cancel, reinstate, givenForTheDay, besideForTheDay, absent, busy, register, passNow, handover, takeBack };
}

/** The teachers among those told that a lesson goes ahead, by the probe's letters. */
async function toldTheyGoAhead(services: Services, s: Awaited<ReturnType<typeof smallSchool>>): Promise<string[]> {
  const notices = await services.owner.notification.findMany({ where: { schoolId: s.S, type: 'LESSON_REINSTATED' }, select: { userId: true } });
  const teachers = new Set(Object.values(s.id));
  return [...new Set(notices.filter((notice) => teachers.has(notice.userId)).map((notice) => s.name(notice.userId)))].sort();
}

type School = Awaited<ReturnType<typeof smallSchool>>;

/** A vikarie who is themselves taken ill, on the first pass of the school. */
async function vikarieTakenIll(services: Services, mode: Mode): Promise<void> {
  const { owner, calendarLessons, suggestions } = services;
  const date = dateOf(1, 1);
  const decisions = async (s: School) => owner.teacherAbsenceCover.count({ where: { calendarLessonId: (await s.rowAt(0, 1)).id } });
  /** Every decision undone, newest first, and the pass reinstated: what the pass then has. */
  const allUndone = async (s: School) => {
    for (let undone = 0; (await decisions(s)) > 0; undone += 1) {
      assert.ok(undone < 10, 'a decision is still there after ten undos');
      await s.undo(0, 1);
    }
    if ((await s.rowAt(0, 1)).status === 'CANCELLED') await s.reinstate(0, 1);
    return s.at(0, 1);
  };
  /** Absent from now on: they are on the pass, so their own pair is open too. */
  const sick = async (s: School, who: string) => {
    await s.absent(who, date);
  };
  const oldPage = async (s: School, standIn: string, replaces?: string) =>
    calendarLessons.assignSubstitute((await s.rowAt(0, 1)).id, { teacherId: s.id[standIn]!, ...(replaces ? { replacesTeacherId: s.id[replaces]! } : {}) } as never, s.admin);
  const divide = async (s: School, standIn: string) => {
    const proposal = (await suggestions.proposal(date, [], s.admin)) as unknown as { basis: string; items: Array<{ lessonId: string; absenceId: string; absentTeacherId?: string; userId: string | null }> };
    await suggestions.apply(date, { basis: proposal.basis, items: [{ ...proposal.items[0]!, userId: s.id[standIn]! }] } as never, s.admin);
  };
  /** Who has been told that their vikariat is withdrawn, once for each notice. */
  const withdrawn = async (s: School) =>
    (await owner.notification.findMany({ where: { schoolId: s.S, type: 'LESSON_COVER_WITHDRAWN' }, select: { userId: true } })).map((notice) => s.name(notice.userId)).sort().join(',');
  /** A vikarie for A on the pass, who is then taken ill. */
  const ill = async (key: string, coTeacher: string | null = null) => {
    const s = await smallSchool(services, key, mode, [['A', coTeacher]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await sick(s, 'V');
    return s;
  };

  const cases: Array<[string, string, string | null, (s: School) => Promise<unknown>, string, string]> = [
    ['A1', 'W på det första paret', null, (s) => s.decide(0, 1, 'A', 'SUBSTITUTE', 'W'), 'W:S', 'A:L'],
    ['A2', 'W på vikariens eget par', null, (s) => s.decide(0, 1, 'V', 'SUBSTITUTE', 'W'), 'W:S', 'A:L'],
    ['A3', 'tre i rad på det första paret', null, async (s) => { await s.decide(0, 1, 'A', 'SUBSTITUTE', 'W'); await sick(s, 'W'); await s.decide(0, 1, 'A', 'SUBSTITUTE', 'E'); }, 'E:S', 'A:L'],
    ['A4', 'tre i rad på vikariernas par', null, async (s) => { await s.decide(0, 1, 'V', 'SUBSTITUTE', 'W'); await sick(s, 'W'); await s.decide(0, 1, 'W', 'SUBSTITUTE', 'E'); }, 'E:S', 'A:L'],
    ['A5', 'självstudier på det första paret', null, (s) => s.decide(0, 1, 'A', 'SUPERVISED_STUDY'), '-', 'A:L'],
    ['A6', 'inställt på det första paret', null, (s) => s.decide(0, 1, 'A', 'CANCELLED'), '-', 'A:L'],
    ['A7', 'medläraren håller på det första paret', 'C', (s) => s.decide(0, 1, 'A', 'CO_TEACHER'), 'C:A', 'A:L+C:A'],
    ['A8', 'två lärare och W på det första paret', 'C', (s) => s.decide(0, 1, 'A', 'SUBSTITUTE', 'W'), 'C:A+W:S', 'A:L+C:A'],
    ['A9', 'gamla sidan ersätter vikarien', null, (s) => oldPage(s, 'W', 'V'), 'W:S', 'A:L'],
    ['A10', 'gamla sidan ersätter alla', null, (s) => oldPage(s, 'W'), 'W:S', 'A:L'],
    ['A11', 'Fördela dagen', null, (s) => divide(s, 'W'), 'W:S', 'A:L'],
    ['A12', 'och lektionen byter lärare före ångrandet', null, async (s) => { await s.decide(0, 1, 'A', 'SUBSTITUTE', 'W'); await s.teach(0, { teacher: 'F' }); }, 'W:S', 'F:L'],
    ['A13', 'självstudier på vikariens par och sedan W för A', null, async (s) => { await s.decide(0, 1, 'V', 'SUPERVISED_STUDY'); await s.decide(0, 1, 'A', 'SUBSTITUTE', 'W'); }, 'W:S', 'A:L'],
  ];
  for (const [key, what, co, steps, before, after] of cases) {
    await check(`${mode} pf-${key}: vikarien blir sjuk, ${what}, och allt ångrat ger lektionens lärare`, async () => {
      const s = await ill(key.toLowerCase(), co);
      await steps(s);
      assert.equal(await s.at(0, 1), before);
      assert.equal(await allUndone(s), after);
    });
  }

  await check(`${mode} pf-A14: Ångra ger den ersatta vikarien passet igen, och nästa Ångra läraren sin`, async () => {
    for (const [pair, key] of [['A', 'a14f'], ['V', 'a14v']] as const) {
      const s = await ill(key);
      await s.decide(0, 1, pair, 'SUBSTITUTE', 'W');
      await owner.notification.deleteMany({ where: { schoolId: s.S } });
      await s.undo(0, 1);
      assert.equal(await s.at(0, 1), 'V:S', pair);
      // The last V heard was that the vikariat was withdrawn: that they have the pass again is said.
      assert.equal(await owner.notification.count({ where: { schoolId: s.S, userId: s.id['V']!, type: 'LESSON_SUBSTITUTE' } }), 1, pair);
      await s.undo(0, 1);
      assert.equal(await s.at(0, 1), 'A:L', pair);
    }
    const c = await ill('a14c');
    await c.decide(0, 1, 'V', 'SUBSTITUTE', 'W');
    await c.cancel(0, 1);
    await owner.notification.deleteMany({ where: { schoolId: c.S } });
    await c.undo(0, 1);
    assert.equal(await c.at(0, 1), 'V:S');
    assert.equal(await owner.notification.count({ where: { schoolId: c.S, userId: c.id['V']!, type: 'LESSON_SUBSTITUTE' } }), 0, 'inget besked för en inställd lektion');
  });

  await check(`${mode} pf-A15: självstudier, inställt eller medläraren: den sjuka vikarien får beskedet om indraget vikariat, en gång`, async () => {
    for (const [kind, co] of [['SUPERVISED_STUDY', null], ['CANCELLED', null], ['CO_TEACHER', 'C']] as const) {
      const s = await ill(`a15-${kind[1]!.toLowerCase()}`, co);
      await owner.notification.deleteMany({ where: { schoolId: s.S } });
      await s.decide(0, 1, 'A', kind);
      assert.equal(await withdrawn(s), 'V', kind);
      // Told that their vikariat is withdrawn, not also as a teacher of the lesson that is cancelled.
      assert.equal(await owner.notification.count({ where: { schoolId: s.S, userId: s.id['V']!, type: 'LESSON_CANCELLED' } }), 0, kind);
    }
  });

  await check(`${mode} pf-A16: en vikarie för två lärare går ur passet först när båda paren har fått ett annat besked`, async () => {
    const s = await smallSchool(services, 'a16', mode, [['A', 'C']]);
    await s.absent('A', date);
    await s.absent('C', date);
    await oldPage(s, 'V');
    await sick(s, 'V');
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await s.decide(0, 1, 'A', 'SUPERVISED_STUDY');
    assert.deepEqual([await s.at(0, 1), await withdrawn(s)], ['V:S', '']);
    await s.decide(0, 1, 'C', 'SUPERVISED_STUDY');
    assert.deepEqual([await s.at(0, 1), await withdrawn(s)], ['-', 'V']);
    assert.equal(await allUndone(s), 'A:L+C:A');
  });

  await check(`${mode} pf-A17: en överlämning gör en vikarie mitt i kedjan ordinarie, och allt ångrat ger lektionens lärare`, async () => {
    for (const [pair, to] of [['V', 'V'], ['V', 'W'], ['A', 'V'], ['A', 'W']] as const) {
      for (const tookBack of [false, true]) {
        const s = await ill(`a17-${pair}${to}${tookBack ? 't' : ''}`.toLowerCase());
        await s.decide(0, 1, pair, 'SUBSTITUTE', 'W');
        const runId = await s.handover('A', to);
        if (tookBack) await s.takeBack(runId);
        await allUndone(s);
        // In Utkast the pass follows the published lesson, which names the new teacher from the publication on.
        await s.publish();
        assert.equal(await s.at(0, 1), tookBack ? 'A:L' : `${to}:L`, `${pair}:s par, överlämnat till ${to}${tookBack ? ', tillbakataget' : ''}`);
      }
    }
  });

  await check(`${mode} pf-A18: går den sjuka vikarien ur passet följer det lektionen igen, och den som då sätts på det får inget indraget vikariat`, async () => {
    for (const [kind, co, lead] of [['SUPERVISED_STUDY', null, 'F'], ['SUPERVISED_STUDY', null, 'V'], ['CO_TEACHER', 'C', 'F'], ['CO_TEACHER', 'C', 'V']] as const) {
      const s = await ill(`a18-${kind[0]!}${lead}`.toLowerCase(), co);
      // The lesson changes teacher while the vikarie holds the pass.
      await s.teach(0, { teacher: lead });
      await owner.notification.deleteMany({ where: { schoolId: s.S } });
      await s.decide(0, 1, 'A', kind);
      const what = `${kind}, lektionen går till ${lead}`;
      assert.equal(await s.at(0, 1), co ? `C:A+${lead}:L` : `${lead}:L`, what);
      assert.equal(await s.kept(0, 1), null, what);
      assert.equal(await withdrawn(s), lead === 'V' ? '' : 'V', what);
    }
  });

  /** A mass action of the board over the pairs of these teachers on the pass, in this order. */
  const mass = async (s: School, action: 'CANCELLED' | 'SUPERVISED_STUDY' | 'UNDO', teachers: readonly string[]) => {
    const lessonId = (await s.rowAt(0, 1)).id;
    const items = [];
    for (const teacher of teachers) items.push({ lessonId, absenceId: (await s.absent(teacher, date)).id, expected: 'OPEN' });
    return services.cover.bulk({ action, items } as never, s.admin);
  };
  const statusOf = async (s: School) => (await s.rowAt(0, 1)).status;

  await check(`${mode} pf-A19: massåtgärden med vikariens eget par markerat tillsammans med lärarens går i båda ordningarna, och Ångra ger läget före`, async () => {
    for (const [order, key] of [[['A', 'V'], 'av'], [['V', 'A'], 'va']] as const) {
      const study = await ill(`a19-s${key}`);
      assert.equal((await mass(study, 'SUPERVISED_STUDY', order)).done, 2);
      assert.equal(await study.at(0, 1), '-', key);
      await mass(study, 'UNDO', order);
      assert.equal(await study.at(0, 1), 'A:L', key);

      const off = await ill(`a19-c${key}`);
      assert.equal((await mass(off, 'CANCELLED', order)).done, 2);
      assert.deepEqual([await statusOf(off), await off.at(0, 1)], ['CANCELLED', 'V:S'], key);
      // One decision did it: undone, the pass is as it was before the mass action.
      await mass(off, 'UNDO', ['V']);
      assert.deepEqual([await statusOf(off), await off.at(0, 1)], ['SCHEDULED', 'V:S'], key);
      assert.equal(await allUndone(off), 'A:L', key);
    }
  });

  /** V stands in for both A and C on one pass, and is then taken ill: three pairs. */
  const illForTwo = async (key: string) => {
    const s = await smallSchool(services, key, mode, [['A', 'C']]);
    await s.absent('A', date);
    await s.absent('C', date);
    await oldPage(s, 'V');
    await sick(s, 'V');
    return s;
  };

  await check(`${mode} pf-A20: en sjuk vikarie för två lärare: massåtgärden på alla tre paren går var vikariens par än står`, async () => {
    for (const order of [['V', 'A', 'C'], ['A', 'V', 'C'], ['A', 'C', 'V']] as const) {
      const key = order.join('').toLowerCase();
      const study = await illForTwo(`a20-s${key}`);
      assert.equal((await mass(study, 'SUPERVISED_STUDY', order)).done, 3);
      assert.equal(await study.at(0, 1), '-', key);
      assert.equal(await allUndone(study), 'A:L+C:A', key);

      const off = await illForTwo(`a20-c${key}`);
      assert.equal((await mass(off, 'CANCELLED', order)).done, 3);
      assert.equal(await statusOf(off), 'CANCELLED', key);
      await mass(off, 'UNDO', ['V']);
      assert.deepEqual([await statusOf(off), await off.at(0, 1)], ['SCHEDULED', 'V:S'], key);
      assert.equal(await allUndone(off), 'A:L+C:A', key);
    }
  });

  await check(`${mode} pf-A21: Ställ in med två frånvarande lärares par markerade går, och ett par som inte längre är öppet stoppar hela massåtgärden`, async () => {
    const both = async (key: string) => {
      const s = await smallSchool(services, key, mode, [['A', 'C']]);
      await s.absent('A', date);
      await s.absent('C', date);
      return s;
    };
    const s = await both('a21');
    assert.equal((await mass(s, 'CANCELLED', ['A', 'C'])).done, 2);
    assert.equal(await statusOf(s), 'CANCELLED');
    assert.equal(await decisions(s), 1);
    await mass(s, 'UNDO', ['A']);
    assert.deepEqual([await statusOf(s), await s.at(0, 1)], ['SCHEDULED', 'A:L+C:A']);

    const stale = await both('a21s');
    await stale.decide(0, 1, 'C', 'SUPERVISED_STUDY');
    await assert.rejects(mass(stale, 'CANCELLED', ['A', 'C']), (error: { getResponse?: () => { code?: string } }) => error.getResponse?.().code === 'COVER_STALE');
    assert.deepEqual([await statusOf(stale), await decisions(stale)], ['SCHEDULED', 1]);
  });

  await check(`${mode} pf-A22: stänger Ångra en öppen vikarieförfrågan får den tillfrågade veta det`, async () => {
    const s = await ill('a22');
    await s.decide(0, 1, 'V', 'SUBSTITUTE', 'W');
    await sick(s, 'W');
    const row = await s.rowAt(0, 1);
    await services.requests.create({ lessons: [{ lessonId: row.id, absenceId: (await s.absent('A', date)).id }], recipientIds: [s.id['E']!] } as never, s.admin);
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await s.undo(0, 1);
    assert.equal((await owner.coverRequest.findFirstOrThrow({ where: { schoolId: s.S } })).status, 'CLOSED');
    const told = await owner.notification.findMany({ where: { schoolId: s.S, userId: s.id['E']!, type: 'COVER_REQUEST_CLOSED' }, select: { meta: true } });
    // Nobody took it: it is said to be withdrawn, not filled by a colleague.
    assert.deepEqual(told.map((notice) => (notice.meta as { reason?: string }).reason), ['WITHDRAWN']);
  });
}

async function scenarios(services: Services, mode: Mode): Promise<void> {
  const { owner, batches, users, suggestions, cover, splits, versions } = services;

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

  await check(`${mode} pf-c: en lärare som står på passet utan att lektionen nämner hen`, async () => {
    const s = await smallSchool(services, 'c', mode, [['A', 'C']]);
    // A vikarie for the co-teacher, undone.
    await s.givenForTheDay(0, 1, 'B');
    await s.decide(0, 1, 'C', 'SUBSTITUTE', 'V');
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'A:L+C:A');
    // A cancellation because the given one cannot come, undone.
    await s.givenForTheDay(0, 2, 'B');
    await s.decide(0, 2, 'B', 'CANCELLED');
    await s.undo(0, 2);
    assert.equal(await s.at(0, 2), 'A:L+C:A');
    // A vikarie for that one, undone. Nothing gives one day alone a lead, so who stood there was a rest of something undone.
    await s.givenForTheDay(0, 3, 'B');
    await s.decide(0, 3, 'B', 'SUBSTITUTE', 'V');
    await s.undo(0, 3);
    assert.equal(await s.at(0, 3), 'A:L+C:A');
    assert.deepEqual([await s.kept(0, 1), await s.kept(0, 2), await s.kept(0, 3)], [null, null, null]);
  });

  await check(`${mode} pf-R: en rest på passet kommer inte tillbaka, platsen går till lektionens lärare`, async () => {
    const s = await smallSchool(services, 'rest', mode, [['A', 'C'], ['A', null], ['A', 'E']]);
    // A lead the lesson does not name (a takeback that left the row).
    await s.givenForTheDay(0, 1, 'B');
    await s.decide(0, 1, 'B', 'SUBSTITUTE', 'V');
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'A:L+C:A', 'huvudläraren');
    // A co-teacher the lesson does not name.
    await s.besideForTheDay(1, 1, 'B');
    await s.decide(1, 1, 'B', 'SUBSTITUTE', 'W');
    await s.undo(1, 1);
    assert.equal(await s.at(1, 1), 'A:L', 'medläraren');
    // The co-teacher who held the day after the lesson dropped them.
    await s.decide(2, 1, 'A', 'SUPERVISED_STUDY');
    await s.teach(2, { co: null });
    assert.equal(await s.at(2, 1), 'E:A');
    await s.decide(2, 1, 'E', 'SUBSTITUTE', 'F');
    await s.undo(2, 1);
    assert.equal(await s.at(2, 1), '-', 'lektionen har ingen medlärare');
    await s.undo(2, 1);
    assert.equal(await s.at(2, 1), 'A:L');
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

  await check(`${mode} pf-T5: A har självstudier, D vikarie, lektionen släpper D: ångrandet ger D inget och A sin plats`, async () => {
    const s = await smallSchool(services, 't5', mode, [['A', 'D']]);
    await s.decide(0, 1, 'A', 'SUPERVISED_STUDY');
    await s.decide(0, 1, 'D', 'SUBSTITUTE', 'W');
    await s.teach(0, { co: null });
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), '-');
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:L', null]);
  });

  await check(`${mode} pf-T5b: samma, men A har vikarie`, async () => {
    const s = await smallSchool(services, 't5b', mode, [['A', 'D']]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.decide(0, 1, 'D', 'SUBSTITUTE', 'W');
    await s.teach(0, { co: null });
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'V:S');
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:L', null]);
  });

  await check(`${mode} pf-T5c: lektionen byter medlärare från D till C`, async () => {
    const s = await smallSchool(services, 't5c', mode, [['A', 'D']]);
    await s.decide(0, 1, 'A', 'SUPERVISED_STUDY');
    await s.decide(0, 1, 'D', 'SUBSTITUTE', 'W');
    await s.teach(0, { co: 'C' });
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'C:A');
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:L+C:A', null]);
  });

  // The lesson has B with A beside; a vikarie V for A falls ill, what the pass is left with releases it, and the lesson's teachers then change.
  const ill: Array<[string, string, 'SUPERVISED_STUDY' | 'CO_TEACHER', { teacher?: string | null; co?: string | null }, string]> = [
    ['t7', 'lektionen får bara A', 'SUPERVISED_STUDY', { teacher: 'A', co: null }, 'A:L'],
    ['t7b', 'A och B byter plats', 'SUPERVISED_STUDY', { teacher: 'A', co: 'B' }, 'A:L+B:A'],
    ['t7c', 'A tas bort ur lektionen', 'SUPERVISED_STUDY', { co: null }, 'B:L'],
    ['t7d', 'medläraren håller dagen för vikarien', 'CO_TEACHER', { teacher: 'A', co: null }, 'A:L'],
  ];
  for (const [key, what, kind, change, expected] of ill) {
    await check(`${mode} pf-T7 (${key}): ${what}, och ångrandet ger ${expected}`, async () => {
      const s = await smallSchool(services, key, mode, [['B', 'A']]);
      await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
      await s.decide(0, 1, 'V', kind);
      await s.teach(0, change);
      await s.undo(0, 1);
      await s.undo(0, 1);
      assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], [expected, null]);
    });
  }

  await check(`${mode} pf-T8: passet ställs in efter släppet: ångrandet och Ta tillbaka ger lektionens lärare`, async () => {
    const s = await smallSchool(services, 't8', mode, [['B', 'A']]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.decide(0, 1, 'V', 'SUPERVISED_STUDY');
    await s.teach(0, { teacher: 'A', co: null });
    await s.cancel(0, 1);
    await s.undo(0, 1);
    await s.undo(0, 1);
    await s.reinstate(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:L', null]);
  });

  type School = Awaited<ReturnType<typeof smallSchool>>;
  /** An avbokning of the class's first week, and what takes it back. */
  const cancelled = async (s: School) => {
    const selection = { academicYearId: s.year.id, name: `${MARKER} studiedag`, cause: 'EVENT' as const, fromDate: dateOf(1, 1), toDate: dateOf(5, 1), scope: 'GROUPS' as const, groupIds: [s.group.id] };
    const made = await batches.create({ ...selection, expectedDigest: (await batches.preview(selection, s.admin)).digest }, s.admin);
    return () => batches.reverse(made.batch.id, s.admin);
  };
  // The second review's cases (g831c), the lesson A with B beside: it changes its teachers, and the pass is cancelled and reinstated, while decisions stand.
  const studyThenNew = async (s: School, kind: 'SUPERVISED_STUDY' | 'CO_TEACHER') => {
    await s.decide(0, 1, 'A', kind);
    await s.teach(0, { co: null });
    await s.teach(0, { teacher: 'C' });
  };
  const cancelUndoReinstate = async (s: School) => {
    await s.cancel(0, 1);
    await s.undo(0, 1);
    await s.reinstate(0, 1);
  };
  const reviewed: Array<[string, string, string, (s: School) => Promise<void>]> = [
    ['h1', 'studier för A, B släpps, C får lektionen, inställt, Ångra, Ta tillbaka', 'C:L', async (s) => { await studyThenNew(s, 'SUPERVISED_STUDY'); await cancelUndoReinstate(s); }],
    ['h2', 'samma med medläraren som höll dagen', 'C:L', async (s) => { await studyThenNew(s, 'CO_TEACHER'); await cancelUndoReinstate(s); }],
    ['h3', 'samma med en avbokning som ångras', 'C:L', async (s) => { await studyThenNew(s, 'SUPERVISED_STUDY'); const back = await cancelled(s); await s.undo(0, 1); await back(); }],
    ['h4', 'Ångra efter Ta tillbaka', 'C:L', async (s) => { await studyThenNew(s, 'SUPERVISED_STUDY'); await s.cancel(0, 1); await s.reinstate(0, 1); await s.undo(0, 1); }],
    ['h5', 'utan inställning', 'C:L', async (s) => { await studyThenNew(s, 'SUPERVISED_STUDY'); await s.undo(0, 1); }],
    ['h6', 'inställt för A, C får lektionen, Ta tillbaka, A får den åter, B släpps, Ångra', 'A:L', async (s) => {
      await s.decide(0, 1, 'A', 'CANCELLED');
      await s.teach(0, { teacher: 'C' });
      await s.reinstate(0, 1);
      await s.teach(0, { teacher: 'A' });
      await s.teach(0, { co: null });
      await s.undo(0, 1);
    }],
    ['h7', 'vikarie för A, C bredvid, vikarien sjuk, C släpps, B får lektionen, Ångra båda', 'B:L', async (s) => {
      await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
      await s.teach(0, { co: 'C' });
      await s.decide(0, 1, 'V', 'SUPERVISED_STUDY');
      await s.teach(0, { co: null });
      await s.teach(0, { teacher: 'B' });
      await s.undo(0, 1);
      await s.undo(0, 1);
    }],
    ['h9', 'studier för A, lektionen utan lärare, inställt, A får den, Ångra, C får den, Ta tillbaka', 'B:A+C:L', async (s) => {
      await s.decide(0, 1, 'A', 'SUPERVISED_STUDY');
      await s.teach(0, { teacher: null });
      await s.cancel(0, 1);
      await s.teach(0, { teacher: 'A' });
      await s.undo(0, 1);
      await s.teach(0, { teacher: 'C' });
      await s.reinstate(0, 1);
    }],
  ];
  for (const [key, what, expected, steps] of reviewed) {
    await check(`${mode} pf-${key.toUpperCase()}: ${what}, och passet har lektionens två`, async () => {
      const s = await smallSchool(services, key, mode, [['A', 'B']]);
      await steps(s);
      assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], [expected, null]);
    });
  }

  // The third review (g831d): a pass with a register follows nothing, and still does not keep a co-teacher the lesson has dropped who only held the day.
  for (const [key, kind, what] of [['j1', 'SUPERVISED_STUDY', 'studier för A'], ['j4', 'CO_TEACHER', 'medläraren håller för A']] as const) {
    await check(`${mode} pf-${key.toUpperCase()}: ${what}, lektionen släpper B, inställt, närvaro, Ångra, och passet har A`, async () => {
      const s = await smallSchool(services, key, mode, [['A', 'B']]);
      await s.decide(0, 1, 'A', kind);
      await s.teach(0, { co: null });
      await s.cancel(0, 1);
      await s.register(0, 1);
      await s.undo(0, 1);
      assert.equal(await s.at(0, 1), 'A:L');
    });
  }

  await check(`${mode} pf-J6: vikarie för A, lärarna byter plats, studier för vikarien, närvaro, Ångra båda, och A kommer tillbaka som medlärare`, async () => {
    const s = await smallSchool(services, 'j6', mode, [['A', 'B']]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.teach(0, { teacher: 'B', co: 'A' });
    await s.decide(0, 1, 'V', 'SUPERVISED_STUDY');
    await s.register(0, 1);
    await s.undo(0, 1);
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'A:A+B:L');
  });

  await check(`${mode} pf-N1: inställt för A, lektionen utan lärare alls, Ångra, och det sägs att passet är utan lärare`, async () => {
    const s = await smallSchool(services, 'n1', mode, [['A', 'B']]);
    await s.decide(0, 1, 'A', 'CANCELLED');
    await s.teach(0, { teacher: null, co: null });
    const row = await s.rowAt(0, 1);
    const answer = await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), answer.untaught], ['-', [row.id]]);
  });

  /** The pass moved to the Tuesday of another week, the same clock. */
  const movedTo = async (lessonId: string, week: number) => {
    const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: lessonId } });
    const by = day(dateOf(2, week)).getTime() - row.date.getTime();
    const to = { startsAt: new Date(row.startsAt.getTime() + by), endsAt: new Date(row.endsAt.getTime() + by) };
    await owner.calendarLesson.update({ where: { id: lessonId }, data: { date: day(dateOf(2, week)), ...to, ...movedFromAfter(row, to) } });
  };
  const handoverFrom = async (s: School, from: string, to: string, week: number) => {
    const body = { academicYearId: s.year.id, fromTeacherId: s.id[from]!, toTeacherId: s.id[to]!, fromDate: dateOf(1, week) };
    const preview = await services.handovers.preview(body, s.admin);
    await services.jobs.start({ ...body, hash: preview.hash }, s.admin);
    for (let waited = 0; services.jobs.running.length > 0; waited += 1) {
      assert.ok(waited < 3000, 'the run did not end in 60 s');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal((await services.jobs.latest(s.year.id, s.admin)).run?.status, 'DONE');
  };
  const vikarie = async (s: School, lessonId: string, absent: string, standIn: string) => {
    const row = await owner.calendarLesson.findUniqueOrThrow({ where: { id: lessonId } });
    const absence = await s.absent(absent, iso(row.date));
    await cover.decide(lessonId, { absenceId: absence.id, kind: 'SUBSTITUTE', expected: 'OPEN', substituteId: s.id[standIn]! } as never, s.admin);
    return () => cover.undo(lessonId, absence.id, s.admin);
  };

  await check(`${mode} pf-K1c: lektionen har slutat, tillfället ligger efter: ångrandet ger medläraren sin plats och rör ingen annan`, async () => {
    const s = await smallSchool(services, 'k1', mode, [['A', 'B']], [], { endDate: day(dateOf(5, 2)) });
    const row = await s.rowAt(0, 1);
    await movedTo(row.id, 4);
    const undo = await vikarie(s, row.id, 'B', 'V');
    await handoverFrom(s, 'A', 'C', 3);
    const [before] = await s.passNow(row.id);
    await undo();
    // The handover has given the moved pass to the successor with the rows from the date.
    assert.equal(before, 'C:L+V:S');
    assert.deepEqual(await s.passNow(row.id), ['B:A+C:L', null]);
  });

  await check(`${mode} pf-K2c: tillfället ligger före lektionens första dag: ångrandet ger medläraren sin plats, och efterträdaren kommer inte dit`, async () => {
    const s = await smallSchool(services, 'k2', mode, [['A', 'B']], [], { startDate: day(dateOf(1, 3)) });
    const row = await s.rowAt(0, 3);
    await movedTo(row.id, 1);
    const undo = await vikarie(s, row.id, 'B', 'V');
    await handoverFrom(s, 'A', 'C', 2);
    await undo();
    assert.deepEqual(await s.passNow(row.id), ['A:L+B:A', null]);
  });

  await check(`${mode} pf-K: ett flyttat tillfälle följer inte lektionen när det släpps`, async () => {
    const s = await smallSchool(services, 'k3', mode, [['A', null]], [], { endDate: day(dateOf(5, 2)) });
    const row = await s.rowAt(0, 1);
    await movedTo(row.id, 4);
    await services.calendarLessons.cancel(row.id, { cause: 'MANUAL' } as never, s.admin);
    await s.teach(0, { teacher: 'C' });
    await services.calendarLessons.reinstate(row.id, s.admin);
    assert.deepEqual(await s.passNow(row.id), ['A:L', null]);
    const after = await owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } });
    assert.deepEqual([iso(after.date), after.movedFromDate && iso(after.movedFromDate)], [dateOf(2, 4), dateOf(1, 1)], 'it stands where it was moved to and says where it stood');
  });

  await check(`${mode} pf-V: ett flyttat pass som ställs in eller får vikarie och släpps står kvar, och är inte längre flyttat när lektionens tid skrivs på det`, async () => {
    const s = await smallSchool(services, 'vf', mode, [['A', null]]);
    const row = await s.rowAt(0, 1);
    const read = () => owner.calendarLesson.findUniqueOrThrow({ where: { id: row.id } });
    /** The day, the clock and what the pass says about where it stood. */
    const place = async () => {
      const now = await read();
      return [now.date, now.startsAt, now.endsAt, now.movedFromDate, now.movedFromStartsAt, now.movedFromEndsAt].map((value) => value?.toISOString() ?? null);
    };
    // Three hours later the same day, as the day operations write a move, with no record of the move beside it.
    const to = { startsAt: new Date(row.startsAt.getTime() + 3 * 3_600_000), endsAt: new Date(row.endsAt.getTime() + 3 * 3_600_000) };
    await owner.calendarLesson.update({ where: { id: row.id }, data: { ...to, ...movedFromAfter(await read(), to) } });
    const moved = await place();
    assert.equal(moved[4], row.startsAt.toISOString());

    // An edit of the lesson that moves nothing leaves the pass where it is.
    await services.masters.update(s.ids[0]!, { isLocked: true } as never, s.admin);
    await s.publish();
    assert.deepEqual(await place(), moved, 'an edit that moves nothing does not carry the pass back');

    await services.calendarLessons.cancel(row.id, { cause: 'MANUAL' } as never, s.admin);
    await s.teach(0, { teacher: 'C' });
    await services.calendarLessons.reinstate(row.id, s.admin);
    assert.deepEqual([await s.passNow(row.id), await place()], [['C:L', null], moved], 'released, it follows the lesson and stands where it was moved to');

    const absence = await s.absent('C', iso((await read()).date));
    await cover.decide(row.id, { absenceId: absence.id, kind: 'SUBSTITUTE', expected: 'OPEN', substituteId: s.id['V']! } as never, s.admin);
    await s.teach(0, { co: 'D' });
    await cover.undo(row.id, absence.id, s.admin);
    assert.deepEqual([await s.passNow(row.id), await place()], [['C:L+D:A', null], moved], 'and so does a pass released from its vikarie');

    await services.masters.update(s.ids[0]!, { startTime: '10:00', endTime: '11:00' } as never, s.admin);
    await s.publish();
    const after = await read();
    assert.deepEqual(
      [iso(after.date), after.startsAt.getTime() - row.startsAt.getTime(), after.movedFromDate, after.movedFromStartsAt, after.movedFromEndsAt, after.movedFromRoomId],
      [dateOf(1, 1), 2 * 3_600_000, null, null, null, null],
      'the lesson’s new hour is written on the pass, and it is not moved any more',
    );
  });

  await check(`${mode} pf-W: ett pass flyttat till en annan dag får ingen andra lektion på den gamla när lektionens tid ändras och kalendern läggs ut igen`, async () => {
    const s = await smallSchool(services, 'vg', mode, [['A', null]]);
    const row = await s.rowAt(0, 1);
    await movedTo(row.id, 1);
    await services.masters.update(s.ids[0]!, { startTime: '10:00', endTime: '11:00' } as never, s.admin);
    await s.publish();
    if (mode === 'DIRECT') await services.publications.legacyPublish({ academicYearId: s.year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, s.admin);
    const week = await owner.calendarLesson.findMany({ where: { masterLessonId: s.ids[0]!, date: { gte: day(dateOf(1, 1)), lte: day(dateOf(5, 1)) } }, orderBy: { startsAt: 'asc' } });
    assert.deepEqual(
      week.map((pass) => [pass.id, iso(pass.date), pass.movedFromDate && iso(pass.movedFromDate)]),
      [[row.id, dateOf(1, 1), null]],
    );
  });

  // EN FLYTTAD LEKTION OCH GRUNDSCHEMAT (pf-M). The lesson is a Monday 08:00-09:00 in the school's room; 2096 in August to October is UTC+2.
  const at08 = (date: string, hhmm: string) => new Date(`${date}T${String(Number(hhmm.slice(0, 2)) - 2).padStart(2, '0')}:${hhmm.slice(3)}:00.000Z`);
  /** Rooms of the school by name, and the lesson rows of one week, one line each. */
  const rooms = async (s: School) => {
    const sal = (await owner.room.findMany({ where: { schoolId: s.S } }))[0]!;
    const make = (name: string) => owner.room.create({ data: { schoolId: s.S, name: `${name} ${s.S.slice(0, 8)}`, capacity: 30 } });
    const [ny, egen] = [await make('Ny'), await make('Egen')];
    return { gammal: sal.id, ny: ny.id, egen: egen.id, name: (id: string | null) => (id === sal.id ? 'gammal' : id === ny.id ? 'ny' : id === egen.id ? 'egen' : String(id)) };
  };
  type Rooms = Awaited<ReturnType<typeof rooms>>;
  /** The row of the lesson in `week`, moved to weekday `dow` of week `to` at 10:00, as the day operations write a move. `roomId`: the room the move gives it. */
  const moveTo = async (s: School, week: number, to: number, dow: number, roomId?: string) => {
    // The week's own row: not one that has been moved into the week.
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: s.ids[0]!, movedFromDate: null, date: { gte: day(dateOf(1, week)), lte: day(dateOf(5, week)) } } });
    const span = { startsAt: at08(dateOf(dow, to), '10:00'), endsAt: at08(dateOf(dow, to), '11:00') };
    await owner.calendarLesson.update({ where: { id: row.id }, data: { date: day(dateOf(dow, to)), ...span, ...(roomId ? { roomId } : {}), ...movedFromAfter(row, span) } });
    return row.id;
  };
  /** Where a pass stands: the day, the start, the room, the day it was moved from and the room before the move; null: it is gone. */
  const standsAs = async (r: Rooms, lessonId: string) => {
    const row = await owner.calendarLesson.findUnique({ where: { id: lessonId } });
    if (!row) return null;
    const start = `${String(row.startsAt.getUTCHours() + 2).padStart(2, '0')}:${String(row.startsAt.getUTCMinutes()).padStart(2, '0')}`;
    return [iso(row.date), start, r.name(row.roomId), row.movedFromDate && iso(row.movedFromDate), row.movedFromRoomId && r.name(row.movedFromRoomId)];
  };
  /** How many passes the lesson has in a week. */
  const inWeek = async (s: School, week: number) => owner.calendarLesson.count({ where: { masterLessonId: s.ids[0]!, date: { gte: day(dateOf(1, week)), lte: day(dateOf(5, week)) } } });
  const lay = async (s: School) => {
    if (mode === 'DIRECT') await services.publications.legacyPublish({ academicYearId: s.year.id, fromDate: YEAR_START, toDate: PUBLISHED_TO } as never, s.admin);
    else await s.publish();
  };
  const change = async (s: School, dto: Record<string, unknown>) => {
    const answer = await services.masters.update(s.ids[0]!, dto as never, s.admin);
    await s.publish();
    return answer;
  };

  await check(`${mode} pf-M1: en ändrad sal lämnar flyttade pass på flyttens dag och tid; salen följer passet i lektionens gamla sal`, async () => {
    const s = await smallSchool(services, 'm1', mode, [['A', null]]);
    const r = await rooms(s);
    const near = await moveTo(s, 1, 1, 2);
    const far = await moveTo(s, 3, 4, 4, r.egen);
    await change(s, { roomId: r.ny });
    await lay(s);
    assert.deepEqual(await standsAs(r, near), [dateOf(2, 1), '10:00', 'ny', dateOf(1, 1), 'ny']);
    assert.deepEqual(await standsAs(r, far), [dateOf(4, 4), '10:00', 'egen', dateOf(1, 3), 'ny']);
    assert.deepEqual([await inWeek(s, 1), await inWeek(s, 3), await inWeek(s, 4)], [1, 0, 2], 'no second lesson in a week that was moved from');
  });

  await check(`${mode} pf-M2: ändras veckodag och tid går de flyttade passen till den nya platsen i veckan de flyttades från`, async () => {
    const s = await smallSchool(services, 'm2', mode, [['A', null]]);
    const r = await rooms(s);
    const near = await moveTo(s, 1, 1, 2);
    const far = await moveTo(s, 3, 4, 4, r.egen);
    await change(s, { dayOfWeek: 3, startTime: '13:00', endTime: '14:00' });
    await lay(s);
    assert.deepEqual(await standsAs(r, near), [dateOf(3, 1), '13:00', 'gammal', null, null]);
    assert.deepEqual(await standsAs(r, far), [dateOf(3, 3), '13:00', 'gammal', null, null], 'the room the move gave it goes with the move');
    assert.deepEqual([await inWeek(s, 1), await inWeek(s, 3), await inWeek(s, 4)], [1, 1, 1]);
  });

  await check(`${mode} pf-M3: har den nya platsen passerat står passet kvar flyttat, med salen`, async () => {
    const s = await smallSchool(services, 'm3', mode, [['A', null]]);
    const r = await rooms(s);
    const row = await moveTo(s, 1, 1, 2);
    // Moved from a Monday that has passed: nothing of 2096 has, so the origin is planted.
    await owner.calendarLesson.update({ where: { id: row }, data: { movedFromDate: day('2020-08-10'), movedFromStartsAt: at08('2020-08-10', '08:00'), movedFromEndsAt: at08('2020-08-10', '09:00') } });
    await change(s, { startTime: '13:00', endTime: '14:00' });
    assert.deepEqual(await standsAs(r, row), [dateOf(2, 1), '10:00', 'gammal', '2020-08-10', 'gammal']);
    await change(s, { roomId: r.ny });
    assert.deepEqual(await standsAs(r, row), [dateOf(2, 1), '10:00', 'ny', '2020-08-10', 'ny']);
  });

  await check(`${mode} pf-M4: går lektionen inte längre det datum passet flyttades från tas passet; annars står det kvar, också efter lektionens sista dag`, async () => {
    const s = await smallSchool(services, 'm4', mode, [['A', null]]);
    const r = await rooms(s);
    // Weeks 1 and 3 are moved from; the lesson then ends with week 2.
    const stays = await moveTo(s, 1, 4, 2);
    const goes = await moveTo(s, 3, 1, 4);
    const sameDay = await moveTo(s, 4, 4, 1);
    const answer = await change(s, { endDate: dateOf(5, 2) });
    assert.deepEqual(await standsAs(r, stays), [dateOf(2, 4), '10:00', 'gammal', dateOf(1, 1), 'gammal']);
    assert.deepEqual([await standsAs(r, goes), await standsAs(r, sameDay)], [null, null]);
    if (mode === 'DIRECT') assert.ok(answer.removedWithDayWork >= 2, `the moved passes are counted as lost day work: ${answer.removedWithDayWork}`);
  });

  await check(`${mode} pf-M5: en återställd version: salen ändras, flytten står; tiden ändras, passen går till veckan de flyttades från`, async () => {
    const s = await smallSchool(services, 'm5', mode, [['A', null]]);
    const r = await rooms(s);
    const monday08 = await versions.create(s.year.id, 'måndag 08', s.admin);
    await change(s, { roomId: r.ny });
    const near = await moveTo(s, 1, 1, 2);
    await versions.restore(monday08.id, s.admin);
    await s.publish();
    assert.deepEqual(await standsAs(r, near), [dateOf(2, 1), '10:00', 'gammal', dateOf(1, 1), 'gammal'], 'the same place: the room alone follows');
    await change(s, { dayOfWeek: 3, startTime: '13:00', endTime: '14:00' });
    assert.deepEqual(await standsAs(r, near), [dateOf(3, 1), '13:00', 'gammal', null, null]);
    const far = await (async () => {
      const row = await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: s.ids[0]!, date: day(dateOf(3, 3)) } });
      const span = { startsAt: at08(dateOf(4, 4), '10:00'), endsAt: at08(dateOf(4, 4), '11:00') };
      await owner.calendarLesson.update({ where: { id: row.id }, data: { date: day(dateOf(4, 4)), ...span, ...movedFromAfter(row, span) } });
      return row.id;
    })();
    await versions.restore(monday08.id, s.admin);
    await s.publish();
    await lay(s);
    assert.deepEqual(await standsAs(r, far), [dateOf(1, 3), '08:00', 'gammal', null, null]);
    assert.deepEqual([await inWeek(s, 3), await inWeek(s, 4)], [1, 1]);
  });

  await check(`${mode} pf-M5b: en återställd version: passerad plats står kvar flyttad, och ett datum lektionen inte längre går tar passet`, async () => {
    const s = await smallSchool(services, 'm5b', mode, [['A', null]]);
    const r = await rooms(s);
    // The version's lesson is at 13:00 and ends with week 2; today's is at 08:00 and runs the year out.
    await change(s, { startTime: '13:00', endTime: '14:00', endDate: dateOf(5, 2) });
    const short = await versions.create(s.year.id, 'kort', s.admin);
    await change(s, { startTime: '08:00', endTime: '09:00', endDate: YEAR_END });
    await lay(s);
    const passed = await moveTo(s, 1, 1, 2);
    await owner.calendarLesson.update({ where: { id: passed }, data: { movedFromDate: day('2020-08-10'), movedFromStartsAt: at08('2020-08-10', '08:00'), movedFromEndsAt: at08('2020-08-10', '09:00') } });
    const goes = await moveTo(s, 3, 2, 4);
    // The pass that goes is day work, which a Direkt restore asks about.
    await versions.restore(short.id, s.admin, { confirmHandChanged: 1_000 });
    await s.publish();
    assert.deepEqual(await standsAs(r, passed), [dateOf(2, 1), '10:00', 'gammal', '2020-08-10', 'gammal']);
    assert.equal(await standsAs(r, goes), null);
  });

  /** An avbokning of the class's weeks `from`..`to`, and what takes it back. */
  const cancelledWeeks = async (s: School, from: number, to: number) => {
    const selection = { academicYearId: s.year.id, name: `${MARKER} lov ${from}-${to}`, cause: 'EVENT' as const, fromDate: dateOf(1, from), toDate: dateOf(5, to), scope: 'GROUPS' as const, groupIds: [s.group.id] };
    const made = await batches.create({ ...selection, expectedDigest: (await batches.preview(selection, s.admin)).digest }, s.admin);
    return () => batches.reverse(made.batch.id, s.admin);
  };
  const scheduled = async (lessonId: string) => (await owner.calendarLesson.findUnique({ where: { id: lessonId } }))?.status ?? null;

  await check(`${mode} pf-M6a: en återtagen avbokning efter en ändrad sal lämnar passen på flyttens dag`, async () => {
    const s = await smallSchool(services, 'm6a', mode, [['A', null]]);
    const r = await rooms(s);
    const near = await moveTo(s, 1, 1, 2);
    const far = await moveTo(s, 2, 3, 4, r.egen);
    const reverse = await cancelledWeeks(s, 1, 3);
    await change(s, { roomId: r.ny });
    await reverse();
    assert.deepEqual([await scheduled(near), await scheduled(far)], ['SCHEDULED', 'SCHEDULED']);
    // A cancelled pass is not written by the change of the lesson, so it comes back in the room it was cancelled in.
    assert.deepEqual(await standsAs(r, near), [dateOf(2, 1), '10:00', 'gammal', dateOf(1, 1), 'gammal']);
    assert.deepEqual(await standsAs(r, far), [dateOf(4, 3), '10:00', 'egen', dateOf(1, 2), 'gammal']);
  });

  await check(`${mode} pf-M6b: en återtagen avbokning efter ändrad tid för passen till den nya tiden i veckan de flyttades från`, async () => {
    const s = await smallSchool(services, 'm6b', mode, [['A', null]]);
    const r = await rooms(s);
    const near = await moveTo(s, 1, 1, 2);
    const far = await moveTo(s, 2, 3, 4);
    const reverse = await cancelledWeeks(s, 1, 3);
    await change(s, { startTime: '13:00', endTime: '14:00' });
    await reverse();
    assert.deepEqual([await scheduled(near), await scheduled(far)], ['SCHEDULED', 'SCHEDULED']);
    assert.deepEqual(await standsAs(r, near), [dateOf(1, 1), '13:00', 'gammal', null, null]);
    assert.deepEqual(await standsAs(r, far), [dateOf(1, 2), '13:00', 'gammal', null, null]);
    assert.deepEqual([await inWeek(s, 1), await inWeek(s, 2)], [1, 1]);
  });

  await check(`${mode} pf-M6c: en återtagen avbokning: passerad plats står kvar flyttad, och ett datum lektionen inte längre går tar passet`, async () => {
    const s = await smallSchool(services, 'm6c', mode, [['A', null]]);
    const r = await rooms(s);
    const passed = await moveTo(s, 1, 1, 2);
    await owner.calendarLesson.update({ where: { id: passed }, data: { movedFromDate: day('2020-08-10'), movedFromStartsAt: at08('2020-08-10', '08:00'), movedFromEndsAt: at08('2020-08-10', '09:00') } });
    const goes = await moveTo(s, 3, 2, 4);
    const reverse = await cancelledWeeks(s, 1, 2);
    await change(s, { startTime: '13:00', endTime: '14:00', endDate: dateOf(5, 2) });
    await reverse();
    assert.deepEqual([await scheduled(passed), await standsAs(r, passed)], ['SCHEDULED', [dateOf(2, 1), '10:00', 'gammal', '2020-08-10', 'gammal']]);
    assert.equal(await standsAs(r, goes), null);
  });

  await check(`${mode} pf-M6d: en återtagen avbokning när lektionens sal är raderad: passet går till sin plats utan sal`, async () => {
    const s = await smallSchool(services, 'm6d', mode, [['A', null]]);
    const r = await rooms(s);
    const near = await moveTo(s, 1, 1, 2);
    const reverse = await cancelledWeeks(s, 1, 1);
    await change(s, { startTime: '13:00', endTime: '14:00', roomId: r.ny });
    await owner.room.delete({ where: { id: r.ny } });
    await reverse();
    assert.deepEqual(await standsAs(r, near), [dateOf(1, 1), '13:00', 'null', null, null]);
  });

  await check(`${mode} pf-M7: ett flyttat pass med närvaro, och lektionen byter veckodag: veckan får ingen andra lektion, inte heller i ett fönster utan flyttens dag`, async () => {
    const s = await smallSchool(services, 'm7', mode, [['A', null]]);
    const pupil = await owner.user.findFirstOrThrow({ where: { schoolId: s.S, role: 'STUDENT' } });
    const register = (lessonId: string) => owner.attendanceRecord.create({ data: { schoolId: s.S, calendarLessonId: lessonId, studentId: pupil.id, status: 'PRESENT' } });
    /** Direkt lays a window of the caller's; a publication in Utkast lays its own. */
    const layWindow = async (from: string, to: string) => {
      if (mode === 'DIRECT') await services.publications.legacyPublish({ academicYearId: s.year.id, fromDate: from, toDate: to } as never, s.admin);
    };
    await register(await moveTo(s, 1, 1, 2));
    await change(s, { dayOfWeek: 3 });
    // The window starts after the Monday the pass was moved from, and holds the lesson's Wednesday.
    await layWindow(dateOf(2, 1), dateOf(5, 1));
    await lay(s);
    assert.equal(await inWeek(s, 1), 1);

    // And one moved from a Wednesday, when the lesson then goes to Mondays: the window ends before the day it was moved from.
    await register(await moveTo(s, 3, 3, 4));
    await change(s, { dayOfWeek: 1 });
    await layWindow(dateOf(1, 3), dateOf(1, 3));
    await lay(s);
    assert.equal(await inWeek(s, 3), 1);
  });

  if (mode === 'DRAFT') {
    await check(`${mode} pf-M8: en återtagen avbokning dömer ett flyttat pass efter mallen som är publicerad för datumet det flyttades från`, async () => {
      const s = await smallSchool(services, 'm8', mode, [['A', null]]);
      const r = await rooms(s);
      // Moved from week 3 to week 8. Week 8 is then published with Wednesday 10:00; weeks before 6 keep Monday 08:00.
      const moved = await moveTo(s, 3, 8, 2);
      await services.masters.update(s.ids[0]!, { dayOfWeek: 3, startTime: '10:00', endTime: '11:00' } as never, s.admin);
      await services.publications.publish({ academicYearId: s.year.id, acknowledgeWarnings: true, validFrom: dateOf(1, 6) } as never, s.admin);
      const reverse = await cancelledWeeks(s, 8, 8);
      await reverse();
      assert.deepEqual(await standsAs(r, moved), [dateOf(2, 8), '10:00', 'gammal', dateOf(1, 3), 'gammal']);
    });
  }

  if (mode === 'DIRECT') {
    await check(`${mode} pf-M9: ett salsbyte för dagen som sparas medan lektionen ändras står kvar på ett flyttat pass`, async () => {
      const s = await smallSchool(services, 'm9', mode, [['A', null], ['B', null]]);
      const r = await rooms(s);
      const row = await moveTo(s, 1, 1, 2);
      const other = (await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: s.ids[1]! }, include: { teachers: true } })).teachers[0]!.teacherId;
      // Another transaction has the room of the day written and not committed: the change of the lesson's teacher reads the old one, waits for the row, and writes after it.
      let release!: () => void;
      const gate = new Promise<void>((done) => (release = done));
      let written!: () => void;
      const has = new Promise<void>((done) => (written = done));
      const saving = owner.$transaction(
        async (tx) => {
          await tx.calendarLesson.update({ where: { id: row }, data: { roomId: r.egen } });
          written();
          await gate;
        },
        { timeout: 20_000 },
      );
      await has;
      const edit = services.masters.update(s.ids[0]!, { teacherId: other } as never, s.admin);
      let waiting = false;
      for (let tries = 0; tries < 200 && !waiting; tries += 1) {
        await new Promise((done) => setTimeout(done, 25));
        waiting = Number((await owner.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n) > 0;
      }
      release();
      await saving;
      await edit;
      assert.ok(waiting, 'the change waited for the row');
      assert.deepEqual(await standsAs(r, row), [dateOf(2, 1), '10:00', 'egen', dateOf(1, 1), 'gammal']);
    });
  }

  /** A room of the day, given to the week's own row before it is moved: the room a returning pass has, not the move's and not the lesson's. */
  const bytSal = async (s: School, week: number, roomId: string) => {
    await owner.calendarLesson.updateMany({ where: { masterLessonId: s.ids[0]!, movedFromDate: null, date: { gte: day(dateOf(1, week)), lte: day(dateOf(5, week)) } }, data: { roomId } });
  };

  await check(`${mode} pf-M10: ett pass som går tillbaka får sin sal före flytten och aldrig flyttens, vid ändring och vid återställning`, async () => {
    const s = await smallSchool(services, 'm10', mode, [['A', null]]);
    const r = await rooms(s);
    const monday08 = await versions.create(s.year.id, 'måndag 08', s.admin);
    await bytSal(s, 1, r.ny);
    const changed = await moveTo(s, 1, 1, 2, r.egen);
    await change(s, { startTime: '13:00', endTime: '14:00' });
    await lay(s);
    // Direkt writes the lesson's room on every row whose time it changes; a publication gives the pass the room it had before the move.
    assert.deepEqual(await standsAs(r, changed), [dateOf(1, 1), '13:00', mode === 'DIRECT' ? 'gammal' : 'ny', null, null]);
    await bytSal(s, 3, r.ny);
    const restored = await moveTo(s, 3, 3, 2, r.egen);
    await versions.restore(monday08.id, s.admin);
    await s.publish();
    assert.deepEqual(await standsAs(r, restored), [dateOf(1, 3), '08:00', 'ny', null, null]);
  });

  await check(`${mode} pf-M11: en återställning till platsen passet redan står på tömmer märkningen`, async () => {
    const s = await smallSchool(services, 'm11', mode, [['A', null]]);
    const r = await rooms(s);
    await change(s, { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' });
    const tuesday10 = await versions.create(s.year.id, 'tisdag 10', s.admin);
    await change(s, { dayOfWeek: 1, startTime: '08:00', endTime: '09:00' });
    await lay(s);
    // Moved from Monday 08:00 to Tuesday 10:00, where the restored lesson stands: the pass goes nowhere, and is not moved any more.
    const row = await moveTo(s, 3, 3, 2);
    await versions.restore(tuesday10.id, s.admin);
    await s.publish();
    assert.deepEqual(await standsAs(r, row), [dateOf(2, 3), '10:00', 'gammal', null, null]);
    assert.equal(await inWeek(s, 3), 1);
  });

  await check(`${mode} pf-M12: en återställning där ett kvarstående pass står på lektionens nya veckodag lägger inte veckans eget pass bredvid`, async () => {
    const s = await smallSchool(services, 'm12', mode, [['A', null]]);
    const r = await rooms(s);
    await change(s, { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' });
    const tuesday10 = await versions.create(s.year.id, 'tisdag 10', s.admin);
    await change(s, { dayOfWeek: 1, startTime: '08:00', endTime: '09:00' });
    await lay(s);
    // Week 4's pass stands on the Tuesday of week 3, moved from a Tuesday 10:00: the restored lesson's own place in week 4, so it stays.
    const visitor = await moveTo(s, 4, 3, 2);
    await owner.calendarLesson.update({ where: { id: visitor }, data: { movedFromDate: day(dateOf(2, 4)), movedFromStartsAt: at08(dateOf(2, 4), '10:00'), movedFromEndsAt: at08(dateOf(2, 4), '11:00') } });
    await versions.restore(tuesday10.id, s.admin);
    await s.publish();
    assert.deepEqual(await standsAs(r, visitor), [dateOf(2, 3), '10:00', 'gammal', dateOf(2, 4), 'gammal']);
    // The pass that stays is that day's lesson (NO TWIN): week 3's own, which the change would carry there, is taken.
    assert.equal(await inWeek(s, 3), 1);
  });

  // EN FLYTTAD LEKTION HÖR TILL DEN DAG DEN FLYTTADES FRÅN (ownDayOf): the published part, the half of a cut and the day it takes are asked of that day, not of the day it stands on.
  const register = async (s: School, lessonId: string) => {
    const pupil = await owner.user.findFirstOrThrow({ where: { schoolId: s.S, role: 'STUDENT' } });
    await owner.attendanceRecord.create({ data: { schoolId: s.S, calendarLessonId: lessonId, studentId: pupil.id, status: 'PRESENT' } });
  };
  /** The week’s own pass, wherever the lesson stands in the week. */
  const own = async (s: School, r: Rooms, week: number) => {
    const row = await owner.calendarLesson.findFirst({ where: { masterLessonId: s.ids[0]!, movedFromDate: null, date: { gte: day(dateOf(1, week)), lte: day(dateOf(5, week)) } } });
    return row ? standsAs(r, row.id) : null;
  };

  if (mode === 'DRAFT') {
    await check(`${mode} pf-M13: två publicerade delar: ett pass flyttat över gränsen går tillbaka till sin vecka när hela året publiceras`, async () => {
      const s = await smallSchool(services, 'm13', mode, [['A', null]]);
      const r = await rooms(s);
      // Weeks from 6 are a part of their own: the new room is published from there.
      await services.masters.update(s.ids[0]!, { roomId: r.ny } as never, s.admin);
      await services.publications.publish({ academicYearId: s.year.id, acknowledgeWarnings: true, validFrom: dateOf(1, 6) } as never, s.admin);
      const row = await moveTo(s, 3, 8, 1);
      await change(s, { startTime: '12:00', endTime: '13:00' });
      assert.deepEqual(await standsAs(r, row), [dateOf(1, 3), '12:00', 'ny', null, null]);
      assert.equal(await inWeek(s, 3), 1);
      assert.equal(await inWeek(s, 8), 1);
    });

    await check(`${mode} pf-M14: en publicering från en vecka skriver passen som hör till den delen, var de än står, och inga andra`, async () => {
      const s = await smallSchool(services, 'm14', mode, [['A', null]]);
      const r = await rooms(s);
      await services.masters.update(s.ids[0]!, { roomId: r.ny } as never, s.admin);
      await services.publications.publish({ academicYearId: s.year.id, acknowledgeWarnings: true, validFrom: dateOf(1, 6) } as never, s.admin);
      // Week 8's pass stands in week 3, and week 4's in week 9.
      const later = await moveTo(s, 8, 3, 2);
      const earlier = await moveTo(s, 4, 9, 2);
      await services.masters.update(s.ids[0]!, { startTime: '12:00', endTime: '13:00' } as never, s.admin);
      await services.publications.publish({ academicYearId: s.year.id, acknowledgeWarnings: true, validFrom: dateOf(1, 6) } as never, s.admin);
      assert.deepEqual(await standsAs(r, later), [dateOf(1, 8), '12:00', 'ny', null, null]);
      assert.deepEqual(await standsAs(r, earlier), [dateOf(2, 9), '10:00', 'gammal', dateOf(1, 4), 'gammal']);
    });
  }

  await check(`${mode} pf-M15: en inställd lektion från en annan vecka tar inte veckans egen när lektionen byter till den dagen`, async () => {
    const s = await smallSchool(services, 'm15', mode, [['A', null]]);
    const r = await rooms(s);
    const visitor = await moveTo(s, 3, 8, 2);
    await owner.calendarLesson.update({ where: { id: visitor }, data: { status: 'CANCELLED' } });
    await change(s, { dayOfWeek: 2 });
    assert.deepEqual(await own(s, r, 8), [dateOf(2, 8), '08:00', 'gammal', null, null]);
    assert.equal(await inWeek(s, 8), 2);
  });

  await check(`${mode} pf-M16: ett hållet besök tar veckans egen lektion bara när den skulle stå på samma tid`, async () => {
    for (const [key, startTime, endTime, passes] of [['m16a', '10:00', '11:00', 1], ['m16b', '12:00', '13:00', 2]] as const) {
      const s = await smallSchool(services, key, mode, [['A', null]]);
      const visitor = await moveTo(s, 3, 8, 2);
      await register(s, visitor);
      await change(s, { dayOfWeek: 2, startTime, endTime });
      assert.equal(await inWeek(s, 8), passes, `${startTime}: ${passes}`);
    }
  });

  await check(`${mode} pf-M17: en återställning lägger veckans eget pass på dagen en annan veckas inställda pass står på`, async () => {
    const s = await smallSchool(services, 'm17', mode, [['A', null]]);
    const r = await rooms(s);
    await change(s, { dayOfWeek: 2 });
    const tuesday = await versions.create(s.year.id, 'tisdag', s.admin);
    await change(s, { dayOfWeek: 1 });
    await lay(s);
    const visitor = await moveTo(s, 3, 8, 2);
    await owner.calendarLesson.update({ where: { id: visitor }, data: { status: 'CANCELLED' } });
    await versions.restore(tuesday.id, s.admin);
    await s.publish();
    assert.deepEqual(await own(s, r, 8), [dateOf(2, 8), '08:00', 'gammal', null, null]);
    assert.equal(await inWeek(s, 8), 2);
  });

  await check(`${mode} pf-M19: utläggningen lägger veckans egen lektion fast en annan veckas står på dagen, men ingen andra på samma tid`, async () => {
    const s = await smallSchool(services, 'm19', mode, [['A', null]]);
    const r = await rooms(s);
    await moveTo(s, 3, 8, 1);
    await owner.calendarLesson.deleteMany({ where: { masterLessonId: s.ids[0]!, movedFromDate: null, date: day(dateOf(1, 8)) } });
    await lay(s);
    assert.deepEqual(await own(s, r, 8), [dateOf(1, 8), '08:00', 'gammal', null, null]);
    assert.equal(await inWeek(s, 3), 0, 'the week the visitor left has had its lesson');
    // The visitor at the very time the lesson has: none beside it, unless it is cancelled and holds no time.
    const same = await smallSchool(services, 'm19b', mode, [['A', null]]);
    await change(same, { startTime: '10:00', endTime: '11:00' });
    const atSameTime = await moveTo(same, 3, 8, 1);
    await owner.calendarLesson.deleteMany({ where: { masterLessonId: same.ids[0]!, movedFromDate: null, date: day(dateOf(1, 8)) } });
    await lay(same);
    assert.equal(await inWeek(same, 8), 1, 'no second lesson at one time');
    await owner.calendarLesson.update({ where: { id: atSameTime }, data: { status: 'CANCELLED' } });
    await lay(same);
    assert.equal(await inWeek(same, 8), 2);
  });

  await check(`${mode} pf-M18: när en lektion delas från en vecka följer ett flyttat pass den halva det flyttades från`, async () => {
    const s = await smallSchool(services, 'm18', mode, [['A', null]]);
    const early = await moveTo(s, 3, 8, 2);
    const late = await moveTo(s, 9, 2, 2);
    await services.splits.split(s.ids[0]!, { from: dateOf(1, 5) } as never, s.admin);
    await s.publish();
    const lessonOfPass = async (id: string) => (await owner.calendarLesson.findUniqueOrThrow({ where: { id }, select: { masterLessonId: true } })).masterLessonId;
    const half = (await owner.masterLesson.findFirstOrThrow({ where: { schoolId: s.S, splitOfId: s.ids[0]! } })).id;
    assert.deepEqual([await lessonOfPass(early), await lessonOfPass(late)], [s.ids[0], half]);
  });

  // EFTER GRANSKNINGEN AV REGELN (pf-M20 och framåt): brickan, en borttagen lektion, en ursprungsdag som passerat, halvornas utanför-datum och mutanter som inget prov fällde.
  const stockholmClock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit' });
  /** The pass of `week`, in a school built in `span`, moved to weekday `dow` of week `to` at 10:00 as the day operations write a move. */
  const moveIn = async (s: School, span: Span, week: number, to: number, dow: number) => {
    const at = (dayOfWeek: number, weekNumber: number) => plusDays(span.start, weekNumber * 7 + dayOfWeek - 1);
    const row = await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: s.ids[0]!, movedFromDate: null, date: { gte: day(at(1, week)), lte: day(at(5, week)) } } });
    const span10 = { startsAt: zonedTimeToUtc(at(dow, to), '10:00', 'Europe/Stockholm'), endsAt: zonedTimeToUtc(at(dow, to), '11:00', 'Europe/Stockholm') };
    await owner.calendarLesson.update({ where: { id: row.id }, data: { date: day(at(dow, to)), ...span10, ...movedFromAfter(row, span10) } });
    return row.id;
  };
  const today = (dayOfWeek: number, week: number) => plusDays(AROUND_TODAY.start, week * 7 + dayOfWeek - 1);
  /** As if time had passed: the pass is now moved from the Monday of week 3, which has passed, and that week's own pass is not there beside it. */
  const originPassed = async (s: School, lessonId: string) => {
    const origin = today(1, 3);
    await owner.calendarLesson.deleteMany({ where: { masterLessonId: s.ids[0]!, movedFromDate: null, date: day(origin) } });
    await owner.calendarLesson.update({
      where: { id: lessonId },
      data: { movedFromDate: day(origin), movedFromStartsAt: zonedTimeToUtc(origin, '08:00', 'Europe/Stockholm'), movedFromEndsAt: zonedTimeToUtc(origin, '09:00', 'Europe/Stockholm') },
    });
  };
  /** Where a pass of the school around today stands, with who is on it; null: it is gone. */
  const stands = async (s: School, r: Rooms, lessonId: string) => {
    const row = await owner.calendarLesson.findUnique({ where: { id: lessonId }, include: { teachers: true } });
    return row ? [iso(row.date), stockholmClock.format(row.startsAt), r.name(row.roomId), s.shape(row.teachers)] : null;
  };
  /**
   * A school around today. In utkast its publications are dated from the läsår's first day, as if the school had published like this since August: nothing published covers a day that has
   * begun when it is published (publish, switchMode), and a pass that waits for its day to pass was in such a school all along.
   */
  const aroundToday = async (key: string, lessons: Array<[string, string | null]> = [['A', null]]) => {
    const s = await smallSchool(services, key, mode, lessons, [], {}, AROUND_TODAY);
    await owner.timetablePublication.updateMany({ where: { academicYearId: s.year.id }, data: { validFrom: day(AROUND_TODAY.start) } });
    return s;
  };
  const publishFrom = async (s: School, from: string) => {
    if (mode === 'DRAFT') await services.publications.publish({ academicYearId: s.year.id, acknowledgeWarnings: true, validFrom: from } as never, s.admin);
  };
  const halfOf = async (s: School) => (await owner.masterLesson.findFirstOrThrow({ where: { schoolId: s.S, splitOfId: s.ids[0]! } })).id;

  if (mode === 'DRAFT') {
    await check(`${mode} pf-M20: brickans anteckning väljs efter dagen som styr raden: ett pass vars ursprungsdag passerat hindrar inte att den avklaras, och skolan kan gå tillbaka till Direkt`, async () => {
      const s = await aroundToday('m20', [['A', null], ['D', null]]);
      await moveIn(s, AROUND_TODAY, 3, 8, 2);
      await services.masters.update(s.ids[0]!, { isParked: true } as never, s.admin);
      await owner.masterLesson.update({ where: { id: s.ids[0]! }, data: { trayRows: { weeks: [] } } });
      await s.publish();
      await services.drafts.switchMode('DIRECT', s.admin);
    });

    await check(`${mode} pf-M28: brickan avgör efter dagen som styr raden också framåt: ett pass flyttat ut ur delen som publiceras, från en dag i den, tas med de andra`, async () => {
      // A second lesson, so that there is a timetable left to publish once the first is parked.
      const s = await aroundToday('m28', [['A', null], ['D', null]]);
      const r = await rooms(s);
      // Week 8's pass stands in week 5, before the part from week 7: its day is still week 8's (g850b, M11).
      const pass = await moveIn(s, AROUND_TODAY, 8, 5, 2);
      await services.masters.update(s.ids[0]!, { isParked: true } as never, s.admin);
      await owner.masterLesson.update({ where: { id: s.ids[0]! }, data: { trayRows: { weeks: [] } } });
      await publishFrom(s, today(1, 7));
      assert.equal(await stands(s, r, pass), null);
    });

    await check(`${mode} pf-M21: en borttagen lektions rader följer dagen som styr dem när bara en del av året publiceras`, async () => {
      const s = await smallSchool(services, 'm21', mode, [['A', null], ['D', null]]);
      const r = await rooms(s);
      // Week 3's pass stands in week 8, and week 8's in week 3: the part from week 5 holds the second and not the first.
      const before = await moveTo(s, 3, 8, 2);
      const inside = await moveTo(s, 8, 3, 3);
      await services.masters.remove(s.ids[0]!, s.admin);
      await publishFrom(s, dateOf(1, 5));
      assert.deepEqual([(await standsAs(r, before)) !== null, await standsAs(r, inside)], [true, null]);
    });

    await check(`${mode} pf-M24: ett pass som väntat förbi ursprungsdagen följer därefter den lärare och sal lektionen får`, async () => {
      const s = await aroundToday('m24');
      const r = await rooms(s);
      const pass = await moveIn(s, AROUND_TODAY, 5, 8, 2);
      await services.masters.update(s.ids[0]!, { roomId: r.ny, teacherId: s.id['B']! } as never, s.admin);
      await publishFrom(s, today(1, 7));
      // Still week 5's lesson, and the part from week 7 is not it.
      assert.deepEqual(await stands(s, r, pass), [today(2, 8), '10:00', 'gammal', 'A:L']);
      await originPassed(s, pass);
      await services.masters.update(s.ids[0]!, { roomId: r.egen, teacherId: s.id['C']! } as never, s.admin);
      await publishFrom(s, today(1, 7));
      assert.deepEqual(await stands(s, r, pass), [today(2, 8), '10:00', 'egen', 'C:L']);
    });

    await check(`${mode} pf-M24b: ett sådant pass som ställs in innan någon publicering nått det får lektionens lärare när det tas tillbaka`, async () => {
      const s = await aroundToday('m24b');
      const pass = await moveIn(s, AROUND_TODAY, 5, 8, 2);
      await services.masters.update(s.ids[0]!, { teacherId: s.id['B']! } as never, s.admin);
      await publishFrom(s, today(1, 7));
      await originPassed(s, pass);
      await services.calendarLessons.cancel(pass, { cause: 'MANUAL' } as never, s.admin);
      await services.masters.update(s.ids[0]!, { teacherId: s.id['C']! } as never, s.admin);
      await publishFrom(s, today(1, 7));
      await services.calendarLessons.reinstate(pass, s.admin);
      assert.equal((await s.passNow(pass))[0], 'C:L');
    });
  }

  await check(`${mode} pf-M22: en delning framåt i tiden tar inte ett pass vars ursprungsdag passerat: det följer halvan det står i`, async () => {
    for (const [key, split, later, expected] of [
      ['m22a', { change: 'room' }, false, ['ny', 'A:L']],
      ['m22b', { change: 'teacher' }, false, ['gammal', 'B:L']],
      ['m22c', {}, true, ['ny', 'A:L']],
    ] as const) {
      const s = await aroundToday(key);
      const r = await rooms(s);
      const pass = await moveIn(s, AROUND_TODAY, 3, 8, 2);
      const change = 'change' in split ? (split.change === 'room' ? { roomId: r.ny } : { teacherId: s.id['B']! }) : undefined;
      await services.splits.split(s.ids[0]!, { from: today(1, 6), ...(change ? { change } : {}) } as never, s.admin);
      await s.publish();
      if (later) {
        await services.masters.update(await halfOf(s), { roomId: r.ny } as never, s.admin);
        await s.publish();
      }
      assert.deepEqual(await stands(s, r, pass), [today(2, 8), '10:00', ...expected], key);
    }
  });

  await check(`${mode} pf-M23: ett sådant pass som står efter lektionens nya sista dag står kvar: veckan det flyttades från gick lektionen`, async () => {
    const s = await aroundToday('m23');
    const r = await rooms(s);
    const pass = await moveIn(s, AROUND_TODAY, 3, 8, 2);
    await services.masters.update(s.ids[0]!, { endDate: today(5, 6) } as never, s.admin);
    await s.publish();
    await services.masters.update(s.ids[0]!, { roomId: r.ny } as never, s.admin);
    await s.publish();
    assert.deepEqual(await stands(s, r, pass), [today(2, 8), '10:00', 'ny', 'A:L']);
  });

  await check(`${mode} pf-M25: ett pass på ett datum som en annan halva går är inte utanför lektionen: det släppta passet får sin halvas lärare`, async () => {
    for (const [key, cutFirst] of [['m25a', true], ['m25b', false]] as const) {
      const s = await smallSchool(services, key, mode, [['A', null]]);
      // Week 8's pass stands in week 3, a week the half from week 5 does not run.
      const pass = await moveTo(s, 8, 3, 2);
      if (cutFirst) {
        await services.splits.split(s.ids[0]!, { from: dateOf(1, 5) } as never, s.admin);
        await s.publish();
      }
      await services.calendarLessons.cancel(pass, { cause: 'MANUAL' } as never, s.admin);
      if (cutFirst) await services.masters.update(await halfOf(s), { teacherId: s.id['C']! } as never, s.admin);
      else await services.splits.split(s.ids[0]!, { from: dateOf(1, 5), change: { teacherId: s.id['C']! } } as never, s.admin);
      await s.publish();
      await services.calendarLessons.reinstate(pass, s.admin);
      assert.equal((await s.passNow(pass))[0], 'C:L', key);
    }
  });

  await check(`${mode} pf-M26: ett inställt besök håller ingen tid: veckans egen lektion kommer till samma dag och klockslag`, async () => {
    const s = await smallSchool(services, 'm26', mode, [['A', null]]);
    const visitor = await moveTo(s, 3, 8, 2);
    await owner.calendarLesson.update({ where: { id: visitor }, data: { status: 'CANCELLED' } });
    await change(s, { dayOfWeek: 2, startTime: '10:00', endTime: '11:00' });
    assert.equal(await inWeek(s, 8), 2);
  });

  if (mode === 'DRAFT') {
    await check(`${mode} pf-M27: slås en delad lektion ihop följer ett flyttat pass med tillbaka efter dagen det flyttades från`, async () => {
      const s = await smallSchool(services, 'm27', mode, [['A', null]]);
      const r = await rooms(s);
      const pass = await moveTo(s, 8, 3, 2);
      await services.splits.split(s.ids[0]!, { from: dateOf(1, 5) } as never, s.admin);
      await s.publish();
      const half = await halfOf(s);
      await services.splits.merge({ firstId: s.ids[0]!, secondId: half } as never, s.admin);
      await s.publish();
      const row = await owner.calendarLesson.findUnique({ where: { id: pass } });
      assert.equal(row?.masterLessonId, s.ids[0]);
      assert.deepEqual(await standsAs(r, pass), [dateOf(2, 3), '10:00', 'gammal', dateOf(1, 8), 'gammal']);
    });
  }

  // ETT FLYTTAT PASS FÖLJER MED NÄR LEKTIONEN GJORTS OM (pf-F). Only a publication in utkast adopts: Direkt changes the lesson where it stands.
  if (mode === 'DRAFT') {
    type Slot = [dayOfWeek: number, start: string, extra?: Record<string, unknown>];
    const later = (start: string) => `${String(Number(start.slice(0, 2)) + 1).padStart(2, '0')}:${start.slice(3)}`;
    const make = (s: School, [dayOfWeek, start, extra]: Slot) =>
      services.masters.create({ academicYearId: s.year.id, subjectId: s.subject.id, studentGroupId: s.group.id, teacherId: s.id['A']!, dayOfWeek, startTime: start, endTime: later(start), ...extra } as never, s.admin);
    /** The lessons of `remove` are removed and made anew at `slots`. */
    const remake = async (s: School, slots: Slot[], remove: string[] = s.ids) => {
      for (const id of remove) await services.masters.remove(id, s.admin);
      for (const slot of slots) await make(s, slot);
    };
    /** The row of `lessonId`'s week `week` (or the row `rowId`), moved to weekday `dow` of week `to` at `start`, as the day operations write a move, with a note on it. */
    const shift = async (s: School, which: { lesson?: string; week?: number; row?: string }, to: number, dow: number, start: string, note: string, roomId?: string) => {
      const row = which.row
        ? await owner.calendarLesson.findUniqueOrThrow({ where: { id: which.row } })
        : await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: which.lesson!, movedFromDate: null, date: { gte: day(dateOf(1, which.week!)), lte: day(dateOf(5, which.week!)) } } });
      const span = { startsAt: at08(dateOf(dow, to), start), endsAt: at08(dateOf(dow, to), later(start)) };
      await owner.calendarLesson.update({ where: { id: row.id }, data: { date: day(dateOf(dow, to)), ...span, ...movedFromAfter(row, span), note, ...(roomId ? { roomId } : {}) } });
      return row.id;
    };
    const hhmm = (at: Date) => `${String(at.getUTCHours() + 2).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
    /** The rows of a week, one line each: where it stands, the place of its lesson in the grundschema, and its note. */
    const weekOf = async (s: School, week: number) =>
      (await owner.calendarLesson.findMany({ where: { schoolId: s.S, date: { gte: day(dateOf(1, week)), lte: day(dateOf(5, week)) } }, include: { masterLesson: true }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }] })).map(
        (row) => `d${row.date.getUTCDay()} ${hhmm(row.startsAt)} L(${row.masterLesson ? `d${row.masterLesson.dayOfWeek} ${row.masterLesson.startTime.toISOString().slice(11, 16)}` : '-'})${row.note ? ` ${row.note}` : ''}`,
      );
    const lost = async (s: School) => {
      const result = (await services.publications.publish({ academicYearId: s.year.id, acknowledgeWarnings: true, validFrom: YEAR_START } as never, s.admin)) as { gates?: Array<{ code: string; count?: number }> };
      return result.gates?.find((gate) => gate.code === 'PUB_DAY_OPS_LOST')?.count ?? 0;
    };
    const lov = (s: School, date: string) => owner.schoolBreak.create({ data: { schoolId: s.S, academicYearId: s.year.id, name: 'lov', startDate: day(date), endDate: day(date) } });

    await check(`${mode} pf-F1: en ny lektion dit passet flyttades och en där det stod: den som står där passet står tar det, och ingen tid får två`, async () => {
      const s = await smallSchool(services, 'f1', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 2, '10:00', 'pass');
      await remake(s, [[2, '10:00'], [1, '08:00']]);
      assert.equal(await lost(s), 0);
      assert.deepEqual(await weekOf(s, 3), ['d1 08:00 L(d1 08:00)', 'd2 10:00 L(d2 10:00) pass']);
    });

    await check(`${mode} pf-F2: två pass har bytt plats och lektionerna gjorts om likadana: båda följer den lektion de flyttades från`, async () => {
      const s = await smallSchool(services, 'f2', mode, [['A', null], ['A', null]]);
      const a = await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 5, '11:00', 'a');
      await shift(s, { lesson: s.ids[1]!, week: 3 }, 3, 1, '08:00', 'b');
      await shift(s, { row: a }, 3, 2, '08:00', 'a');
      await remake(s, [[1, '08:00'], [2, '08:00']]);
      assert.equal(await lost(s), 0);
      assert.deepEqual(await weekOf(s, 3), ['d1 08:00 L(d2 08:00) b', 'd2 08:00 L(d1 08:00) a']);
    });

    await check(`${mode} pf-F3: ett besök på samma tid i en annan vecka, från en dag som blivit lov, följer lektionen`, async () => {
      const s = await smallSchool(services, 'f3', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 5 }, 5, 4, '11:00', 'egen');
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 5, 1, '08:00', 'besok');
      await lov(s, dateOf(1, 3));
      await remake(s, [[1, '08:00']]);
      assert.equal(await lost(s), 0);
      assert.deepEqual([await weekOf(s, 3), await weekOf(s, 5)], [[], ['d1 08:00 L(d1 08:00) besok', 'd4 11:00 L(d1 08:00) egen']]);
    });

    await check(`${mode} pf-F4: varannan vecka, passet flyttat till en vecka lektionen inte går: det följer med`, async () => {
      const s = await smallSchool(services, 'f4', mode, [['A', null]]);
      await services.masters.update(s.ids[0]!, { recurrence: 'ODD_WEEKS' } as never, s.admin);
      await s.publish();
      const [first] = await owner.calendarLesson.findMany({ where: { masterLessonId: s.ids[0]!, date: { gte: day(dateOf(1, 2)) } }, orderBy: { date: 'asc' }, take: 1 });
      const from = Math.floor((first!.date.getTime() - day(YEAR_START).getTime()) / (7 * 86_400_000));
      await shift(s, { row: first!.id }, from + 1, 1, '08:00', 'pass');
      await remake(s, [[1, '08:00', { recurrence: 'ODD_WEEKS' }]]);
      assert.equal(await lost(s), 0);
      assert.deepEqual([await weekOf(s, from), await weekOf(s, from + 1)], [[], ['d1 08:00 L(d1 08:00) pass']]);
    });

    await check(`${mode} pf-F5: flyttat inom dagen och sedan två lektioner den dagen: den på passets tid tar det`, async () => {
      const s = await smallSchool(services, 'f5', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 1, '10:00', 'pass');
      await remake(s, [[1, '10:00'], [1, '08:00']]);
      assert.equal(await lost(s), 0);
      assert.deepEqual(await weekOf(s, 3), ['d1 08:00 L(d1 08:00)', 'd1 10:00 L(d1 10:00) pass']);
    });

    await check(`${mode} pf-F6: bara ursprungsveckan publiceras, passet står i en senare vecka: det följer lektionen`, async () => {
      const s = await smallSchool(services, 'f6', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 5 }, 5, 4, '11:00', 'egen');
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 5, 1, '08:00', 'besok');
      await remake(s, [[1, '08:00']]);
      await services.publications.publish({ academicYearId: s.year.id, acknowledgeWarnings: true, validFrom: YEAR_START, validTo: dateOf(5, 4) } as never, s.admin);
      assert.deepEqual([await weekOf(s, 3), await weekOf(s, 5)], [[], ['d1 08:00 L(d1 08:00) besok', 'd4 11:00 L(-) egen']]);
    });

    await check(`${mode} pf-F7: lektionen på ursprungsplatsen har ett eget flyttat pass den veckan: den nya dit passet gick tar det`, async () => {
      const s = await smallSchool(services, 'f7', mode, [['A', null], ['A', null]]);
      await shift(s, { lesson: s.ids[1]!, week: 3 }, 3, 4, '08:00', 'o');
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 2, '10:00', 'a');
      await services.masters.remove(s.ids[0]!, s.admin);
      await services.masters.update(s.ids[1]!, { dayOfWeek: 1 } as never, s.admin);
      await make(s, [2, '10:00']);
      assert.equal(await lost(s), 0);
      assert.deepEqual(await weekOf(s, 3), ['d1 08:00 L(d1 08:00) o', 'd2 10:00 L(d2 10:00) a']);
    });

    await check(`${mode} pf-F8: ett ensamt flyttat pass: den nya lektionen på ursprungsplatsen tar det, och veckan får ingen andra`, async () => {
      const s = await smallSchool(services, 'f8', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 2, '10:00', 'pass');
      await remake(s, [[1, '08:00']]);
      assert.equal(await lost(s), 0);
      assert.deepEqual(await weekOf(s, 3), ['d2 10:00 L(d1 08:00) pass']);
    });

    await check(`${mode} pf-F9: en kvarstående lektion står där passet hamnat och har flyttat sitt eget den veckan: passet följer sin egen lektion`, async () => {
      const s = await smallSchool(services, 'f9', mode, [['A', null], ['A', null]]);
      await shift(s, { lesson: s.ids[1]!, week: 5 }, 5, 4, '10:00', 'b');
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 5, 2, '08:00', 'besok');
      await remake(s, [[1, '08:00']], [s.ids[0]!]);
      assert.equal(await lost(s), 0);
      assert.deepEqual([await weekOf(s, 3), await weekOf(s, 5)], [['d2 08:00 L(d2 08:00)'], ['d1 08:00 L(d1 08:00)', 'd2 08:00 L(d1 08:00) besok', 'd4 10:00 L(d2 08:00) b']]);
    });

    await check(`${mode} pf-F10: står en annan lektion för klassen där passet flyttats till tas passet, och sägs`, async () => {
      const s = await smallSchool(services, 'f10', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 2, '10:00', 'pass');
      const other = await owner.subject.create({ data: { schoolId: s.S, name: `Sv ${s.S}` } });
      await remake(s, [[1, '08:00'], [2, '10:00', { subjectId: other.id, teacherId: s.id['B']! }]]);
      assert.equal(await lost(s), 1);
      assert.deepEqual(await weekOf(s, 3), ['d1 08:00 L(d1 08:00)', 'd2 10:00 L(d2 10:00)']);
    });

    await check(`${mode} pf-F11: en annan publik på ursprungsplatsen: passet tas och sägs`, async () => {
      const s = await smallSchool(services, 'f11', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 2, '10:00', 'pass');
      const group = await owner.studentGroup.create({ data: { schoolId: s.S, academicYearId: s.year.id, name: `7B ${s.S}`, kind: 'CLASS', gradeLevel: 7 } });
      await remake(s, [[1, '08:00', { extraGroupIds: [group.id] }]]);
      assert.equal(await lost(s), 1);
      assert.deepEqual(await weekOf(s, 3), ['d1 08:00 L(d1 08:00)']);
    });

    await check(`${mode} pf-F12: lektionen gjord om i en annan sal: passet behåller flyttens sal, och salen före flytten blir lektionens nya`, async () => {
      const s = await smallSchool(services, 'f12', mode, [['A', null]]);
      const r = await rooms(s);
      await services.masters.update(s.ids[0]!, { roomId: r.gammal } as never, s.admin);
      await s.publish();
      const pass = await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 2, '10:00', 'pass', r.egen);
      const kept = await shift(s, { lesson: s.ids[0]!, week: 4 }, 4, 2, '10:00', 'pass');
      await remake(s, [[1, '08:00', { roomId: r.ny }]]);
      await s.publish();
      assert.deepEqual([await standsAs(r, pass), await standsAs(r, kept)], [[dateOf(2, 3), '10:00', 'egen', dateOf(1, 3), 'ny'], [dateOf(2, 4), '10:00', 'ny', dateOf(1, 4), 'ny']]);
    });

    await check(`${mode} pf-F13: en annan lektions rad ligger redan under passet: det tas och sägs, så veckan inte får två på samma tid`, async () => {
      const s = await smallSchool(services, 'f13', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 4, '09:00', 'pass');
      await make(s, [4, '09:00']);
      await s.publish();
      // Two rows on one time come in the order of their (random) ids.
      assert.deepEqual((await weekOf(s, 3)).sort(), ['d4 09:00 L(d1 08:00) pass', 'd4 09:00 L(d4 09:00)']);
      await remake(s, [[1, '08:00']]);
      assert.equal(await lost(s), 1);
      assert.deepEqual(await weekOf(s, 3), ['d1 08:00 L(d1 08:00)', 'd4 09:00 L(d4 09:00)']);
    });

    await check(`${mode} pf-F14: två pass har bytt plats och bara den ena lektionen görs om: den behåller sitt pass, och det andra tas och sägs`, async () => {
      const s = await smallSchool(services, 'f14', mode, [['A', null], ['A', null]]);
      const a = await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 5, '11:00', 'a');
      await shift(s, { lesson: s.ids[1]!, week: 3 }, 3, 1, '08:00', 'b');
      await shift(s, { row: a }, 3, 2, '08:00', 'a');
      await remake(s, [[1, '08:00']]);
      assert.equal(await lost(s), 1);
      assert.deepEqual(await weekOf(s, 3), ['d2 08:00 L(d1 08:00) a']);
    });

    await check(`${mode} pf-F15: tagen av lektionen dit det gick är passet inte längre flyttat, och en senare ändring av den behåller dagens sal`, async () => {
      const s = await smallSchool(services, 'f15', mode, [['A', null]]);
      const r = await rooms(s);
      await services.masters.update(s.ids[0]!, { roomId: r.gammal } as never, s.admin);
      await s.publish();
      const pass = await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 2, '10:00', 'pass', r.egen);
      await remake(s, [[2, '10:00', { roomId: r.gammal }], [1, '08:00', { roomId: r.gammal }]]);
      assert.equal(await lost(s), 0);
      const read = () => owner.calendarLesson.findUniqueOrThrow({ where: { id: pass } });
      const row = await read();
      assert.deepEqual([row.movedFromDate, row.movedFromStartsAt, row.movedFromEndsAt, row.movedFromRoomId], [null, null, null, null]);
      const taker = await owner.masterLesson.findUniqueOrThrow({ where: { id: row.masterLessonId! } });
      assert.deepEqual([taker.dayOfWeek, taker.startTime.toISOString().slice(11, 16)], [2, '10:00']);
      await services.masters.update(taker.id, { roomId: r.ny } as never, s.admin);
      await s.publish();
      assert.equal(r.name((await read()).roomId), 'egen');
    });

    await check(`${mode} pf-F16: en halvklass till klassen har en lektion där passet står: passet tas och sägs`, async () => {
      const s = await smallSchool(services, 'f16', mode, [['A', null]]);
      await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 2, '10:00', 'pass');
      const half = await owner.studentGroup.create({ data: { schoolId: s.S, academicYearId: s.year.id, name: `7A1 ${s.S}`, kind: 'TEACHING_GROUP', gradeLevel: 7, halfOfId: s.group.id } });
      await remake(s, [[1, '08:00'], [2, '10:00', { studentGroupId: half.id, teacherId: s.id['B']! }]]);
      assert.equal(await lost(s), 1);
      assert.deepEqual(await weekOf(s, 3), ['d1 08:00 L(d1 08:00)', 'd2 10:00 L(d2 10:00)']);
    });

    await check(`${mode} pf-F17: en lektion tas bort och en annan flyttas till dess plats: den tar inte de borttagnas pass, så ingen vecka får två`, async () => {
      const s = await smallSchool(services, 'f17', mode, [['A', null], ['A', null]]);
      await services.masters.remove(s.ids[0]!, s.admin);
      await services.masters.update(s.ids[1]!, { dayOfWeek: 1 } as never, s.admin);
      await s.publish();
      assert.deepEqual([await weekOf(s, 2), await weekOf(s, 4)], [['d1 08:00 L(d1 08:00)'], ['d1 08:00 L(d1 08:00)']]);
    });

    await check(`${mode} pf-F18: en lektion utan sal görs om med en sal: raderna får salen, och ingen oflyttad rad får en sal före flytten`, async () => {
      const s = await smallSchool(services, 'f18', mode, [['A', null]]);
      const r = await rooms(s);
      await services.masters.update(s.ids[0]!, { roomId: null } as never, s.admin);
      await s.publish();
      await remake(s, [[1, '08:00', { roomId: r.ny }]]);
      await s.publish();
      const rows = await owner.calendarLesson.findMany({ where: { schoolId: s.S, date: { gte: day(dateOf(1, 2)), lte: day(dateOf(5, 2)) } } });
      assert.deepEqual(rows.map((row) => [r.name(row.roomId), row.movedFromDate, row.movedFromRoomId]), [['ny', null, null]]);
    });

    await check(`${mode} pf-F19: överlämningens fråga svarar som publiceringen för ett pass under en kvarstående lektion som flyttat sitt eget`, async () => {
      const s = await smallSchool(services, 'f19', mode, [['A', null], ['A', null]]);
      await shift(s, { lesson: s.ids[1]!, week: 5 }, 5, 4, '10:00', 'b');
      const pass = await shift(s, { lesson: s.ids[0]!, week: 3 }, 5, 2, '08:00', 'besok');
      await remake(s, [[1, '08:00']], [s.ids[0]!]);
      const answer = await services.api.withRls(s.admin, (tx) => rowsToBeAdopted(tx, { schoolId: s.S, academicYearId: s.year.id }, [pass]));
      assert.deepEqual([...answer], [pass]);
      assert.equal(await lost(s), 0);
      assert.equal((await owner.calendarLesson.findUniqueOrThrow({ where: { id: pass }, include: { masterLesson: true } })).masterLesson!.dayOfWeek, 1);
    });

    await check(`${mode} pf-F20: ett inställt pass och ett planerat har flyttats till samma tid: det planerade står kvar med flyttens sal och anteckning, och det inställda står där det stod`, async () => {
      const s = await smallSchool(services, 'f20', mode, [['A', null], ['A', null]]);
      const r = await rooms(s);
      const off = await shift(s, { lesson: s.ids[0]!, week: 3 }, 3, 4, '10:00', 'a');
      await services.calendarLessons.cancel(off, { cause: 'MANUAL' } as never, s.admin);
      const pass = await shift(s, { lesson: s.ids[1]!, week: 3 }, 3, 4, '10:00', 'c', r.egen);
      await remake(s, [[4, '10:00']]);
      assert.equal(await lost(s), 0);
      const read = (id: string) => owner.calendarLesson.findUniqueOrThrow({ where: { id }, include: { masterLesson: true } });
      const [kept, cancelled] = [await read(pass), await read(off)];
      assert.deepEqual([kept.status, kept.masterLesson?.dayOfWeek, r.name(kept.roomId), kept.note], ['SCHEDULED', 4, 'egen', 'c']);
      assert.equal(cancelled.status, 'CANCELLED');
      // No third row is laid beside them that week.
      assert.equal((await weekOf(s, 3)).length, 2);
    });
  }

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

  await check(`${mode} pf-p: en sjuk vikarie ersätts av självstudier, passet följer lektionen, och ångrat låser det igen med lärarna då`, async () => {
    const s = await smallSchool(services, 'p', mode, [['A', null]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.teach(0, { teacher: 'D' });
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await s.decide(0, 1, 'V', 'SUPERVISED_STUDY');
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['D:L', null]);
    // The new teacher is told once, and that it is self-study: not that the lesson goes ahead.
    const told = await owner.notification.findMany({ where: { schoolId: s.S, userId: s.id['D']! }, select: { type: true } });
    assert.deepEqual(told.map((notice) => notice.type), ['LESSON_SUPERVISED_STUDY']);
    assert.equal(await owner.notification.count({ where: { schoolId: s.S, type: 'LESSON_REINSTATED' } }), 0);
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['D:L+V:S', 'D/-']);
    await s.teach(0, { teacher: 'E' });
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['E:L', null]);
  });

  await check(`${mode} pf-q: en sjuk vikarie försvinner när medläraren håller dagen, och passet följer lektionen`, async () => {
    const s = await smallSchool(services, 'q', mode, [['A', 'C']]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.teach(0, { co: 'E' });
    await owner.notification.deleteMany({ where: { schoolId: s.S } });
    await s.decide(0, 1, 'V', 'CO_TEACHER');
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['E:A', null]);
    assert.deepEqual(await toldTheyGoAhead(services, s), ['E']);
    assert.equal(await owner.notification.count({ where: { schoolId: s.S, type: 'LESSON_REINSTATED' } }), 1);
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['E:A+V:S', 'A/E']);
  });

  await check(`${mode} pf-r: tavlans massinställning sparar lärarna för passen`, async () => {
    const s = await smallSchool(services, 'r', mode, [['A', null], ['A', null]]);
    const items = [];
    for (const index of [0, 1]) {
      const row = await s.rowAt(index, 1);
      items.push({ lessonId: row.id, absenceId: (await s.absent('A', iso(row.date))).id, expected: 'OPEN' });
    }
    await cover.bulk({ action: 'CANCELLED', items } as never, s.admin);
    assert.deepEqual([await s.kept(0, 1), await s.kept(1, 1)], ['A/-', 'A/-']);
    await s.teach(0, { teacher: 'C' });
    await s.undo(0, 1);
    assert.equal(await s.at(0, 1), 'C:L');
  });

  await check(`${mode} pf-s: en lärare som raderas tas ur det sparade, och kommer inte tillbaka ur den publicerade lektionen`, async () => {
    const s = await smallSchool(services, 's', mode, [['A', 'E'], ['A', null]]);
    await s.cancel(0, 1);
    await s.decide(1, 1, 'A', 'SUBSTITUTE', 'V');
    await s.cancel(1, 1);
    await s.teach(1, { teacher: 'D' });
    await users.remove(s.id['E']!, s.admin);
    await users.remove(s.id['D']!, s.admin);
    assert.equal(await s.kept(0, 1), 'A/-');
    // Nothing is published after the deletions: in utkast the published lessons still name both, and neither is put on a pass or kept by one.
    await s.reinstate(0, 1);
    assert.equal(await s.at(0, 1), 'A:L');
    await s.cancel(0, 1);
    assert.equal(await s.kept(0, 1), 'A/-');
    // The lesson's teacher of now is somebody who is gone: the place is nobody's.
    await s.undo(1, 1);
    assert.deepEqual([await s.at(1, 1), await s.kept(1, 1)], ['-', '-/-']);
  });

  await check(`${mode} pf-t: en vikarie som raderas från ett inställt pass släpper inte det`, async () => {
    const s = await smallSchool(services, 't', mode, [['A', null]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'F');
    await s.cancel(0, 1);
    await s.teach(0, { teacher: 'C' });
    await users.remove(s.id['F']!, s.admin);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['-', 'A/-']);
    await s.reinstate(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['C:L', null]);
  });

  await check(`${mode} pf-u: en ångrad vikarie på ett inställt pass ger den som har lektionen nu, fast den förra är upptagen`, async () => {
    const s = await smallSchool(services, 'u', mode, [['A', null]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.cancel(0, 1);
    await s.teach(0, { teacher: 'D' });
    await s.busy('A', 0, 1);
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['D:L', 'D/-']);
    await s.teach(0, { teacher: 'E' });
    await s.reinstate(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['E:L', null]);
  });

  await check(`${mode} pf-v: det nyaste av två vikariebeslut ångras fast lektionens nya medlärare är upptagen, och sedan det andra`, async () => {
    const s = await smallSchool(services, 'v', mode, [['A', 'C']]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.decide(0, 1, 'C', 'SUBSTITUTE', 'W');
    await s.teach(0, { co: 'D' });
    await s.busy('C', 0, 1);
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['D:A+V:S', 'A/D']);
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:L+D:A', null]);
  });

  await check(`${mode} pf-w: på ett pass med närvaro läggs precis de borttagna tillbaka`, async () => {
    const s = await smallSchool(services, 'w', mode, [['A', 'C']]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.teach(0, { teacher: 'B', co: 'D' });
    await s.register(0, 1);
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:L+C:A', null]);
  });

  await check(`${mode} pf-y: en överlämning flyttar det sparade på ett inställt pass, och Ångra allt flyttar det tillbaka`, async () => {
    const s = await smallSchool(services, 'y', mode, [['A', null]]);
    await s.cancel(0, 1);
    const runId = await s.handover('A', 'D');
    await s.publish();
    // Utkast: the job writes no cancelled row, and the pass keeps what it kept until it is released.
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], mode === 'DIRECT' ? ['D:L', 'D/-'] : ['A:L', 'A/-']);
    await s.takeBack(runId);
    await s.publish();
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:L', 'A/-']);
    await s.handover('A', 'D');
    await s.publish();
    await s.teach(0, { teacher: 'C' });
    await s.reinstate(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['C:L', null]);
  });

  await check(`${mode} pf-z: en överlämning gör passets vikarie ordinarie, och Ångra allt gör hen till vikarie igen`, async () => {
    const s = await smallSchool(services, 'z', mode, [['A', null]]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'D');
    const runId = await s.handover('A', 'D');
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['D:L', null]);
    await s.takeBack(runId);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['D:S', 'A/-']);
    await s.teach(0, { teacher: 'C' });
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['C:L', null]);
  });

  await check(`${mode} pf-ö: huvudläraren och medläraren byter plats medan passet är inställt, och ångrandet ger dem de nya platserna`, async () => {
    const s = await smallSchool(services, 'oe', mode, [['A', 'C']]);
    await s.decide(0, 1, 'A', 'SUBSTITUTE', 'V');
    await s.cancel(0, 1);
    await s.teach(0, { teacher: 'C', co: 'A' });
    await s.undo(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:A+C:L', 'C/A']);
    await s.reinstate(0, 1);
    assert.deepEqual([await s.at(0, 1), await s.kept(0, 1)], ['A:A+C:L', null]);
  });

  for (const lock of ['inställt', 'vikarie'] as const) {
    const leave = async (s: Awaited<ReturnType<typeof smallSchool>>, week: number, teacher: string) =>
      lock === 'inställt' ? s.cancel(0, week) : s.decide(0, week, teacher, 'SUBSTITUTE', 'V');
    const release = async (s: Awaited<ReturnType<typeof smallSchool>>, lessonId: string) => {
      if (lock === 'inställt') await services.calendarLessons.reinstate(lessonId, s.admin);
      else {
        const newest = await owner.teacherAbsenceCover.findFirstOrThrow({ where: { calendarLessonId: lessonId } });
        await cover.undo(lessonId, newest.absenceId, s.admin);
      }
    };

    await check(`${mode} pf-å: en version återställs medan passet är låst (${lock}), och det följer den återställda lektionen när det släpps`, async () => {
      const s = await smallSchool(services, `aa-${lock.slice(0, 1)}`, mode, [['A', null]]);
      const version = await versions.create(s.year.id, 'A har lektionen', s.admin);
      await s.teach(0, { teacher: 'D' });
      await leave(s, 1, 'D');
      const row = await s.rowAt(0, 1);
      await versions.restore(version.id, s.admin);
      await s.publish();
      await release(s, row.id);
      assert.deepEqual(await s.passNow(row.id), ['A:L', null]);
    });

    await check(`${mode} pf-ä: lektionen delas medan passet är låst (${lock}), och det följer delen det står på när det släpps`, async () => {
      const s = await smallSchool(services, `ae-${lock.slice(0, 1)}`, mode, [['D', null]]);
      await leave(s, 3, 'D');
      const row = await s.rowAt(0, 3);
      await splits.split(s.ids[0]!, { from: dateOf(1, 2), change: { teacherId: s.id['E']! } } as never, s.admin);
      await s.publish();
      await release(s, row.id);
      assert.deepEqual(await s.passNow(row.id), ['E:L', null]);
    });
  }

  if (mode === 'DRAFT') {
    await check(`${mode} pf-x: ett inställt pass som en ny lektion tar över sparar dess lärare, och följer den sedan`, async () => {
      const s = await smallSchool(services, 'x', mode, [['A', null]]);
      await s.cancel(0, 1);
      const row = await s.rowAt(0, 1);
      await services.masters.remove(s.ids[0]!, s.admin);
      await services.masters.create(
        { academicYearId: s.year.id, subjectId: s.subject.id, studentGroupId: s.group.id, teacherId: s.id['B']!, dayOfWeek: 1, startTime: '08:00', endTime: '09:00' } as never,
        s.admin,
      );
      await s.publish();
      s.ids[0] = (await owner.masterLesson.findFirstOrThrow({ where: { academicYearId: s.year.id, teacherId: s.id['B']! } })).id;
      assert.deepEqual(await s.passNow(row.id), ['B:L', 'B/-']);
      await s.teach(0, { teacher: 'C' });
      await services.calendarLessons.reinstate(row.id, s.admin);
      assert.deepEqual(await s.passNow(row.id), ['C:L', null]);
    });

    await check(`${mode} pf-l: och publiceringen sparar den nya läraren när den i samma publicering ställer in passet`, async () => {
      const s = await smallSchool(services, 'l3', mode, [['A', null]], [{ teacher: 'C', dayOfWeek: 2, week: 1 }]);
      await services.masters.update(s.ids[0]!, { dayOfWeek: 2, teacherId: s.id['C']! } as never, s.admin);
      await s.publish();
      const row = await owner.calendarLesson.findFirstOrThrow({ where: { masterLessonId: s.ids[0]!, date: day(dateOf(2, 1)) } });
      assert.equal(row.status, 'CANCELLED');
      assert.deepEqual(row.teachersWhenLeft, { lead: s.id['C'], co: null });
    });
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
  const masters = new MasterLessonsService(api, realtime as never, notifications);
  const splits = new LessonSplitService(api, realtime as never, masters);
  const handovers = new TeacherHandoverService(api, masters);
  const services: Services = {
    owner,
    api,
    calendarLessons,
    cover,
    suggestions: new CoverSuggestionsService(api, cover),
    requests: new CoverRequestsService(api, cover, notifications, realtime as never),
    publications,
    drafts: new DraftService(api, calendar, versions, realtime as never),
    reach: new DirectReachService(api),
    masters,
    splits,
    versions,
    handovers,
    jobs: new TeacherHandoverJobService(api, handovers, masters, splits, versions, notifications, new TeacherHandoverSweep(api)),
    batches: new CancellationBatchesService(api, realtime as never, notifications),
    users: new UsersService(api, { isConfigured: false } as unknown as SupabaseAdminService, notifications),
  };

  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  try {
    for (const mode of ['DIRECT', 'DRAFT'] as const) {
      await scenarios(services, mode);
      await vikarieTakenIll(services, mode);
    }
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
