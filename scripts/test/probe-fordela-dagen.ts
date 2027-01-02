/**
 * Fördela dagen: skriv (tidsgränserna, rad 8) against a real database, as the API role under RLS: the apply of a day's proposal, read once and written as sets, does what it
 * did one lesson at a time.
 *
 *   WORLDS=40 SEED=1 \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-fordela-dagen.ts
 *
 * Each world is built in a database of its own, cloned from the one given (CREATE DATABASE … TEMPLATE, so the ids are the same in every copy), proposed there by the real
 * `proposal()`, and applied in two copies of it: one by the facit, one by the branch. By hand, OLD_TREE=<a copy of main's src (git archive origin/main src | tar -x), with
 * node_modules beside it> makes main's own services the facit. Without it (CI) the facit is the branch deciding one item at a time on the transaction itself
 * (`decideInTransaction` without the day's store), which is what the store has to be equal to.
 *
 *   (fd-a) random worlds: posts with day limits and limits for teaching in a row, work rules, a substitute pool with hours, closures and bookings of teachers, behörigheter,
 *          lessons with two teachers, extra classes and named pupils, sites with travel times, absences of whole days and hours, stale decisions whose vikarie is away,
 *          open questions with recipients and confirmations; the proposal then changed under it (a substitute away, given a lesson, the same person twice at one time, a
 *          lesson cancelled, an item twice, a stale basis). The same refusal (status, body and the lesson named) or the same answer, effects and warnings, and the same
 *          rows in every table with a school's id (ids and clocks of the apply's own writing set aside, the order of decisions on a lesson kept);
 *   (fd-b) a press again after a success: `applied: 0` and how many were done, with nothing written, where the facit answers 409; another administrator's press is still
 *          409;
 *   (fd-c) the statements of the decision's transaction do not grow with the lessons beside the notices written in it;
 *   (fd-d) no deadlock with what else touches the same rows (and, with OLD_TREE, never more decisions left on a withdrawn absence than main leaves) — the removal of a vikarie and of whoever decided before, an absence withdrawn or removed, a single
 *          assignment and a bulk on the same lessons, another press of the same apply, an absence registered for a vikarie, a publication — each started before and
 *          after the apply, and while the apply is caught after its teacher rows are written (a third connection holds the request its decisions close); with
 *          OLD_TREE the same schedules for main's.
 *   (fd-e) an absence removed after the day was read and before the write locks it is named and nothing is written;
 *   (fd-f) the absent teacher removed, or the absence deleted, between two decisions of one apply: no deadlock, the removal waits (U14: on main both were 40P01).
 *   (fd-h) Vikarie till markerade (G5a): random weeks, one substitute for ticked rows; the write answers as the board's decision made one row at a time in the same order
 *          (the same warnings and the same refusal at the same lesson, and the same rows), nothing is written by a refused write or a preview, and Ångra on the
 *          rows that had nothing on them puts their teachers back;
 *   (fd-i) Vikarie till markerade at the cap: the statements of sixty rows over a week beside those of thirty-five;
 *   (fd-j) Fördela veckan (G5b): random weeks; the week's proposal and its apply give the rows that Fördela dagen gives when it is proposed and written one day at a
 *          time, Monday to Friday, and the same rows are left without anybody, for the same reason; the förtur for who has the group's other lessons (G5d) is among
 *          what is carried, and the count on a week's row is what the calendar shows once every row is written. One thing a day alone does not do, the week's
 *          counting ahead of the rows still to come, is switched off for that comparison; with it on, each week is proposed and written on a copy of its own;
 *   (fd-k) Fördela veckan: a day with a ticked row that moved after the proposal refuses the whole week, naming it, and nothing is written;
 *   (fd-l) Fördela veckan at the cap, as many rows over five days as a week's apply takes: the statements and the time of the proposal and of the write, with its locks;
 *   (fd-m) Inställt and Självstudier in bulk (G5e): random days, with passes that are released and pupils moved for the day; the bulk answers, writes and tells as the board's
 *          decision made one row at a time, and so does the Ångra of the same rows afterwards;
 *   (fd-n) the statements of that bulk, and of its Ångra, at fifty and at two hundred lessons;
 *   (fd-o) a refusal far into a long list names the same lesson, and nothing is written, for Ångra too;
 *   (fd-p) Självstudier in bulk releasing passes: who comes back is not told that the cover is withdrawn, who leaves is, who is taken off is not put back; a stale press on a covered pass is refused;
 *   (fd-q) Ångra in bulk (G5e): random days decided row by row in every way, every third in Utkast, with registers, clashes and grundschema lessons that have changed since; the bulk answers,
 *          writes and tells as one Ångra at a time;
 *   (fd-r) Ångra in bulk when rows of the press share teachers, in both orders: a lesson reinstated beside one whose teacher comes back, a vikarie taken off one and put back on another,
 *          lessons that follow each other, a co-teacher who has become the lesson’s teacher (their row is taken off and put on again), one who has left the school since, and two
 *          who are away, both asked by one question to colleagues about both their lessons, and rows on two days with another lesson for the teacher on the second;
 *   (fd-s) an Ångra tells a vikarie of a week's passes in one notice (D9), whether it is one press in bulk or an absence withdrawn, says of each lesson what one Ångra at a time says,
 *          and the class gets the same rows;
 *   (fd-g) the real users.remove (its per-person lock first) and a real withdrawal against Ångra, Flera på en gång, the day's apply with a vikarie who is away part of the day, an
 *          assignment, a colleague's yes and a decision that puts in the co-teacher a withdrawal puts back, in both orders: no deadlock and no untranslated error (the reviews of #743;
 *          on #743's first head three of them were 40P01); and Ångra in bulk against a move of the lesson within its day and against a colleague's yes, in both orders.
 *
 * Its own databases (probe_fd_*), dropped after; the database given is only read from (as a template) and is left as it was.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarLessonsService } from '../../src/calendar/calendar-lessons.service';
import { DayMoveService } from '../../src/calendar/day-move.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { CoverService } from '../../src/cover/cover.service';
import { basisOf, CoverSuggestionsService } from '../../src/cover/cover-suggestions.service';
import { WEEK_PROPOSAL_CAP } from '../../src/cover/week-proposal';
import { TeacherAbsencesService } from '../../src/cover/teacher-absences.service';
import { CoverRequestsService } from '../../src/cover/cover-requests.service';
import { UsersService } from '../../src/users/users.service';
import { enterPublication } from '../../src/publication/publish-mode';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { weekOf } from '../../src/common/notice-weeks';
import { CoverSubstituteService, warningsFingerprint } from '../../src/cover/cover-substitute.service';

const DAY = '2096-11-05'; // a Monday
const TZ = 'Europe/Stockholm';
const WORLDS = Number(process.env['WORLDS'] ?? '20');
const SEED = Number(process.env['SEED'] ?? '1');
const OLD_TREE = process.env['OLD_TREE'];
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    chance: (p: number) => next() < p,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    some: <T>(items: readonly T[], count: number): T[] => {
      const rest = [...items];
      const out: T[] = [];
      while (out.length < count && rest.length > 0) out.push(rest.splice(Math.floor(next() * rest.length), 1)[0]!);
      return out;
    },
  };
}
type Rng = ReturnType<typeof rng>;

const urlOf = (base: string, database: string): string => {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
};

type Item = { lessonId: string; absenceId: string; userId: string };
interface Services {
  api: PrismaService;
  /** The branch's only: the facit of fd-h is the board's decision, which any copy has. */
  substitutes?: CoverSubstituteService;
  suggestions: CoverSuggestionsService;
  cover: CoverService;
  lessons: CalendarLessonsService;
  absences: TeacherAbsencesService;
  publication: typeof enterPublication;
  close: () => Promise<void>;
}

const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const hh = (hour: number, minute = 0) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
/** A school-local time of DAY as an instant: November is UTC+1. */
const at = (hour: number, minute = 0, day = DAY) => new Date(`${day}T${hh(hour - 1, minute)}:00.000Z`);

async function main(): Promise<void> {
  const ownerUrl = required('PROBE_OWNER_URL');
  const apiUrl = required('DATABASE_URL');
  const base = new URL(ownerUrl).pathname.slice(1);
  const server = new Client({ connectionString: urlOf(ownerUrl, 'postgres') });
  await server.connect();
  const drop = (name: string) => server.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  const clone = async (name: string, from: string) => {
    await drop(name);
    // A database is copied only while nobody is connected to it: a connection still closing is waited out.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await server.query(`CREATE DATABASE ${name} TEMPLATE ${from}`);
        return;
      } catch (error) {
        if (attempt >= 20 || !/being accessed by other users/.test(String(error))) throw error;
        await new Promise((done) => setTimeout(done, 500));
      }
    }
  };
  const TEMPLATE = 'probe_fd_template';
  await clone(TEMPLATE, base);

  const requireOld = <T>(path: string): T => require(`${OLD_TREE}/src/${path}`) as T;
  /** The services on one database: the branch's, or the facit's (main's own copy, or the branch deciding one item at a time). */
  async function services(database: string, which: 'branch' | 'facit'): Promise<Services> {
    const previous = process.env['DATABASE_URL'];
    process.env['DATABASE_URL'] = urlOf(apiUrl, database);
    const api = new PrismaService();
    process.env['DATABASE_URL'] = previous;
    const realtime = { notifyCoverBoardChanged: () => undefined, notifyLessonsChanged: async () => undefined, notifyLessonChanged: async () => undefined, notifyMasterTimetableChanged: () => undefined } as never;
    const delivery = { wants: () => false, emailConfigured: () => false, enqueue: () => undefined } as never;
    let cover: CoverService;
    let suggestions: CoverSuggestionsService;
    let lessons: CalendarLessonsService;
    let absences: TeacherAbsencesService;
    let publication: typeof enterPublication = enterPublication;
    let substitutes: CoverSubstituteService | undefined;
    if (which === 'facit' && OLD_TREE) {
      const Notifications = requireOld<{ NotificationsService: typeof NotificationsService }>('notifications/notifications.service').NotificationsService;
      const Lessons = requireOld<{ CalendarLessonsService: typeof CalendarLessonsService }>('calendar/calendar-lessons.service').CalendarLessonsService;
      const Cover = requireOld<{ CoverService: typeof CoverService }>('cover/cover.service').CoverService;
      const Suggestions = requireOld<{ CoverSuggestionsService: typeof CoverSuggestionsService }>('cover/cover-suggestions.service').CoverSuggestionsService;
      const Absences = requireOld<{ TeacherAbsencesService: typeof TeacherAbsencesService }>('cover/teacher-absences.service').TeacherAbsencesService;
      publication = requireOld<{ enterPublication: typeof enterPublication }>('publication/publish-mode').enterPublication;
      const notifications = new Notifications(api, delivery);
      lessons = new Lessons(api, realtime, notifications);
      cover = new Cover(api, realtime, notifications, lessons);
      suggestions = new Suggestions(api, cover);
      absences = new Absences(api, realtime, notifications, cover);
    } else {
      const notifications = new NotificationsService(api, delivery);
      lessons = new CalendarLessonsService(api, realtime, notifications);
      cover = new CoverService(api, realtime, notifications, lessons);
      suggestions = new CoverSuggestionsService(api, cover);
      substitutes = new CoverSubstituteService(api, cover, suggestions);
      absences = new TeacherAbsencesService(api, realtime, notifications, cover);
      if (which === 'facit') {
        // One item at a time on the transaction itself: the day's store left out of every decision.
        const decide = cover.decideInTransaction.bind(cover);
        cover.decideInTransaction = ((tx: Parameters<typeof decide>[0], args: Parameters<typeof decide>[1], user: AuthenticatedUser) => decide(tx, args, user)) as typeof cover.decideInTransaction;
        // Ångra the same way: without the bulk's store, each undo reads and writes for itself.
        const undo = cover.undoInTransaction.bind(cover);
        cover.undoInTransaction = ((tx: Parameters<typeof undo>[0], args: Parameters<typeof undo>[1], user: AuthenticatedUser) => undo(tx, args, user)) as typeof cover.undoInTransaction;
      }
    }
    return { api, cover, suggestions, substitutes, lessons, absences, publication, close: async () => void (await api.$disconnect().catch(() => undefined)) };
  }

  /** Every row of the school's, of every table with a school's id, as the owner reads it. */
  async function snapshot(database: string, school: string): Promise<Map<string, Array<Record<string, unknown>>>> {
    const client = new Client({ connectionString: urlOf(ownerUrl, database) });
    await client.connect();
    try {
      const tables = (
        await client.query<{ table_name: string }>(
          `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.table_schema='public' AND c.column_name='schoolId' AND t.table_type='BASE TABLE' ORDER BY 1`,
        )
      ).rows.map((row) => row.table_name);
      const out = new Map<string, Array<Record<string, unknown>>>();
      for (const table of tables) {
        // `xid` is the transaction that wrote an SS12000 version, which two copies number differently.
        const rows = (await client.query<{ row: Record<string, unknown> }>(`SELECT to_jsonb(t) - 'xid' AS row FROM "${table}" t WHERE t."schoolId" = $1`, [school])).rows.map((r) => r.row);
        out.set(table, rows);
      }
      return out;
    } finally {
      await client.end();
    }
  }

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const STAMP = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d/;
  const strings = (value: unknown, into: Set<string>): void => {
    if (typeof value === 'string') into.add(value);
    else if (Array.isArray(value)) value.forEach((v) => strings(v, into));
    else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, into));
  };
  /** Ids and clocks that were not there before the apply are its own: named as new, whatever they are. */
  const settle = (value: unknown, known: Set<string>): unknown => {
    if (typeof value === 'string') {
      if (UUID.test(value) && !known.has(value)) return 'NEW';
      if (STAMP.test(value) && !known.has(value)) return 'NOW';
      // Keys made of an id of this run (the notices' idempotency keys).
      return value.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => (known.has(id) ? id : 'NEW'));
    }
    if (Array.isArray(value)) return value.map((v) => settle(v, known));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, settle(v, known)]));
    return value;
  };
  /** A week told as one (G5c) read back lesson by lesson, so that what each person learns is compared, however many notices said it. */
  const perLesson = (rows: Array<Record<string, unknown>>) =>
    rows.flatMap((row) => {
      const meta = row['meta'] as { cover?: boolean; lessons?: Array<Record<string, unknown>> };
      if (!meta.lessons) return [row];
      return meta.lessons.map((lesson) => ({ ...row, meta: { ...(meta.cover ? { cover: true } : {}), ...lesson } }));
    });
  /** The order the decisions of each lesson were made in, which Ångra follows (ties as they are). */
  const decisionOrder = (rows: Array<Record<string, unknown>>) => {
    const byLesson = new Map<string, Array<Record<string, unknown>>>();
    for (const row of rows) byLesson.set(row['calendarLessonId'] as string, [...(byLesson.get(row['calendarLessonId'] as string) ?? []), row]);
    return [...byLesson.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([lesson, mine]) => {
        const stamps = [...new Set(mine.map((row) => Date.parse(row['decidedAt'] as string)))].sort((a, b) => a - b);
        return [lesson, mine.map((row) => [row['absenceId'], stamps.indexOf(Date.parse(row['decidedAt'] as string))]).sort()];
      });
  };
  function compareTables(before: Map<string, Array<Record<string, unknown>>>, facit: Map<string, Array<Record<string, unknown>>>, branch: Map<string, Array<Record<string, unknown>>>): void {
    const known = new Set<string>();
    for (const rows of before.values()) strings(rows, known);
    const canon = (rows: Array<Record<string, unknown>>) => rows.map((row) => JSON.stringify(settle(row, known))).sort();
    for (const table of before.keys()) {
      const read = table === 'Notifications' ? perLesson : (rows: Array<Record<string, unknown>>) => rows;
      assert.deepEqual(canon(read(branch.get(table)!)), canon(read(facit.get(table)!)), `table ${table}`);
    }
    assert.deepEqual(decisionOrder(branch.get('TeacherAbsenceCovers')!), decisionOrder(facit.get('TeacherAbsenceCovers')!), 'the order of the decisions');
  }

  // ---------------------------------------------------------------------------

  /**
   * The smallest day where the apply's locks and a removal's can cross: two teachers away (A with two lessons, Y with one), three lessons in the order the apply writes them
   * (by lesson id), a question to the colleagues on A's first lesson AND on Y's lesson (the decision on the first closes it, and takes its lines, Y's among them), and a
   * second question on A's second lesson, which the probe holds so that the removal comes between the two.
   */
  async function smallWorld(database: string) {
    await clone(database, TEMPLATE);
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const school = await owner.school.create({ data: { name: 'probe-fordela-dagen', slug: 'probe-fordela-dagen-small', timezone: TZ } });
      const S = school.id;
      let n = 0;
      const person = (role: 'SCHOOL_ADMIN' | 'TEACHER') => {
        n += 1;
        return owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: `E${n}`, lastName: 'Dag', email: `e${n}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
      };
      const admin = await person('SCHOOL_ADMIN');
      const [a, y, s1, s2, s3] = [await person('TEACHER'), await person('TEACHER'), await person('TEACHER'), await person('TEACHER'), await person('TEACHER')];
      const year = await owner.academicYear.create({ data: { schoolId: S, name: 'probe-fd-e', startDate: new Date('2096-08-13'), endDate: new Date('2097-06-10'), gradeNumbering: 'NIOARIG', isActive: true } });
      const subject = await owner.subject.create({ data: { schoolId: S, name: 'Matematik' } });
      const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: '7A', kind: 'CLASS', gradeLevel: 7 } });
      const lesson = async (suffix: string, teacherId: string, hour: number) => {
        const id = `00000000-0000-4000-8000-0000000000${suffix}`;
        await owner.calendarLesson.create({ data: { id, schoolId: S, subjectId: subject.id, studentGroupId: group.id, date: new Date(`${DAY}T00:00:00.000Z`), startsAt: at(hour), endsAt: at(hour + 1), status: 'SCHEDULED' } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: id, teacherId, role: 'LEAD' } });
        return id;
      };
      const l1 = await lesson('e1', a.id, 8);
      const l2 = await lesson('e2', a.id, 9);
      const l3 = await lesson('e3', y.id, 10);
      const away = async (userId: string) => (await owner.teacherAbsence.create({ data: { schoolId: S, userId, startsAt: at(1), endsAt: at(23), wholeDays: false, status: 'ACTIVE' } })).id;
      const absA = await away(a.id);
      const absY = await away(y.id);
      const question = async (lines: Array<[string, string]>) => {
        const request = await owner.coverRequest.create({ data: { schoolId: S, requestedByUserId: admin.id, expiresAt: new Date(Date.now() + 86_400_000) } });
        for (const [absenceId, calendarLessonId] of lines) await owner.coverRequestLesson.create({ data: { schoolId: S, requestId: request.id, absenceId, calendarLessonId } });
        return request.id;
      };
      await question([
        [absA, l1],
        [absY, l3],
      ]);
      const q2 = await question([[absA, l2]]);
      const principal: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      const items: Item[] = [
        { lessonId: l1, absenceId: absA, userId: s1.id },
        { lessonId: l2, absenceId: absA, userId: s2.id },
        { lessonId: l3, absenceId: absY, userId: s3.id },
      ];
      return { S, admin: principal, y: y.id, absY, q2, items };
    } finally {
      await owner.$disconnect();
    }
  }

  /**
   * The day (fd-g) plays on: X away all day with lessons at 08, 09, 11 (which Z, not away, assists) and 13; Y away all day; S4 away 08–09 only (free as a vikarie at 13), with a lesson
   * at 08 that Q, also away 08–09, assists; a question to the colleagues on X's 09 lesson, sent to S2.
   */
  async function pairsWorld(database: string) {
    await clone(database, TEMPLATE);
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const school = await owner.school.create({ data: { name: 'probe-fordela-dagen', slug: 'probe-fordela-dagen-pairs', timezone: TZ } });
      const S = school.id;
      let n = 0;
      const person = (role: 'SCHOOL_ADMIN' | 'TEACHER', id: string = randomUUID()) => {
        n += 1;
        return owner.user.create({ data: { id, schoolId: S, authId: randomUUID(), role, firstName: `G${n}`, lastName: 'Dag', email: `g${n}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
      };
      const admin = await person('SCHOOL_ADMIN');
      // X and the co-teacher Z have ids of a fixed order, Z's the lower: locks taken after the lesson's are taken out of id order only that way round (g743b).
      const [zId, xId] = [randomUUID(), randomUUID()].sort();
      const x = await person('TEACHER', xId);
      const z = await person('TEACHER', zId);
      const [y, s1, s2, s3, s4, q] = [await person('TEACHER'), await person('TEACHER'), await person('TEACHER'), await person('TEACHER'), await person('TEACHER'), await person('TEACHER')];
      const year = await owner.academicYear.create({ data: { schoolId: S, name: 'probe-fd-g', startDate: new Date('2096-08-13'), endDate: new Date('2097-06-10'), gradeNumbering: 'NIOARIG', isActive: true } });
      const subject = await owner.subject.create({ data: { schoolId: S, name: 'Matematik' } });
      const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: '7A', kind: 'CLASS', gradeLevel: 7 } });
      const lesson = async (suffix: string, teacherId: string, hour: number) => {
        const id = `00000000-0000-4000-8000-0000000000${suffix}`;
        await owner.calendarLesson.create({ data: { id, schoolId: S, subjectId: subject.id, studentGroupId: group.id, date: new Date(`${DAY}T00:00:00.000Z`), startsAt: at(hour), endsAt: at(hour + 1), status: 'SCHEDULED' } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: id, teacherId, role: 'LEAD' } });
        return id;
      };
      const l1 = await lesson('e1', x.id, 8);
      const l2 = await lesson('e2', x.id, 9);
      await lesson('e3', y.id, 10);
      const l5 = await lesson('e5', x.id, 13);
      const l8 = await lesson('e8', x.id, 11);
      await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: l8, teacherId: z.id, role: 'ASSISTANT' } });
      const l6 = await lesson('e6', s4.id, 8);
      await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: l6, teacherId: q.id, role: 'ASSISTANT' } });
      const away = async (userId: string, from: Date, to: Date) => (await owner.teacherAbsence.create({ data: { schoolId: S, userId, startsAt: from, endsAt: to, wholeDays: false, status: 'ACTIVE' } })).id;
      const absX = await away(x.id, at(1), at(23));
      await away(y.id, at(1), at(23));
      const absS4 = await away(s4.id, at(8), at(9));
      const absQ = await away(q.id, at(8), at(9));
      const request = await owner.coverRequest.create({ data: { schoolId: S, requestedByUserId: admin.id, expiresAt: new Date(Date.now() + 86_400_000) } });
      await owner.coverRequestLesson.create({ data: { schoolId: S, requestId: request.id, absenceId: absX, calendarLessonId: l2 } });
      await owner.coverRequestRecipient.create({ data: { schoolId: S, requestId: request.id, userId: s2.id } });
      const principal: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      const colleague = { authId: s2.authId, userId: s2.id, schoolId: S, role: Role.TEACHER, channel: 'OTHER' } as AuthenticatedUser;
      return { admin: principal, colleague, x: x.id, z: z.id, s1: s1.id, s2: s2.id, s4: s4.id, absX, absS4, absQ, l1, l2, l5, l6, l8, question: request.id };
    } finally {
      await owner.$disconnect();
    }
  }

  /** A school with its day, its absences, stale decisions and open questions, in `database`. */
  async function build(database: string, r: Rng, { lessonsPerClass, classCount, apart = false }: { lessonsPerClass: [number, number]; classCount: number; apart?: boolean }) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const sql = (text: string) => owner.$executeRawUnsafe(text);
      const slug = 'probe-fordela-dagen';
      const school = await owner.school.create({ data: { name: slug, slug, timezone: TZ } });
      const S = school.id;
      let n = 0;
      const person = (role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT' | 'GUARDIAN', extra: Record<string, unknown> = {}) => {
        n += 1;
        return owner.user.create({
          data: { schoolId: S, authId: randomUUID(), role, firstName: `P${n}`, lastName: 'Dag', email: `p${n}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}), ...extra },
        });
      };
      const admin = await person('SCHOOL_ADMIN');
      const other = await person('SCHOOL_ADMIN');
      const year = await owner.academicYear.create({ data: { schoolId: S, name: slug, startDate: new Date('2096-08-13'), endDate: new Date('2097-06-10'), gradeNumbering: 'NIOARIG', isActive: true } });
      const Y = year.id;
      const subjects: string[] = [];
      for (const name of ['Matematik', 'Svenska', 'Engelska', 'Idrott']) subjects.push((await owner.subject.create({ data: { schoolId: S, name } })).id);
      const sites = r.chance(0.6)
        ? [await owner.site.create({ data: { schoolId: S, name: 'Norra' } }), await owner.site.create({ data: { schoolId: S, name: 'Södra' } })]
        : [];
      if (sites.length === 2) {
        const [a, b] = [sites[0]!.id, sites[1]!.id].sort();
        await owner.siteTravelTime.create({ data: { schoolId: S, siteAId: a!, siteBId: b!, minutes: r.int(5, 30) } });
      }
      const rooms: string[] = [];
      for (let i = 0; i < 4; i += 1) rooms.push((await owner.room.create({ data: { schoolId: S, name: `Sal ${i}`, ...(sites.length ? { siteId: sites[i % 2]!.id } : {}) } })).id);
      const classes: string[] = [];
      for (let i = 0; i < classCount; i += 1) {
        const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: Y, name: `${4 + (i % 6)}${'ABCDEFGH'[i % 8]}${i}`, kind: 'CLASS', gradeLevel: 4 + (i % 6) } });
        classes.push(group.id);
        for (let p = 0; p < r.int(1, 3); p += 1) {
          const pupil = await person('STUDENT', { studentGroupId: group.id });
          const guardian = await person('GUARDIAN');
          await owner.guardianStudent.create({ data: { schoolId: S, guardianId: guardian.id, studentId: pupil.id } });
        }
      }
      const pupils = (await owner.user.findMany({ where: { schoolId: S, role: 'STUDENT' }, select: { id: true } })).map((u) => u.id).sort();
      const teacherCount = r.int(10, 16);
      const teachers: string[] = [];
      for (let i = 0; i < teacherCount; i += 1) teachers.push((await person('TEACHER')).id);
      for (const userId of teachers) {
        if (!r.chance(0.8)) continue;
        await owner.teacherEmployment.create({
          data: {
            schoolId: S,
            userId,
            academicYearId: Y,
            employmentPercent: r.pick([100, 80, 50]),
            ...(r.chance(0.2) ? { maxTeachingDaysPerWeek: r.int(1, 4) } : {}),
            ...(r.chance(0.2) ? { maxConsecutiveTeachingMinutes: r.pick([60, 120, 180]), consecutiveBreakMinutes: r.pick([10, 30]) } : {}),
          },
        });
      }
      for (const userId of r.some(teachers, r.int(0, 3))) {
        await owner.teacherWorkRule.create({
          data: {
            schoolId: S,
            userId,
            ...(r.chance(0.6) ? { lunchMinutes: 30, lunchStartTime: clock('11:00'), lunchEndTime: clock('13:00') } : {}),
            ...(r.chance(0.3) ? { minDailyRestMinutes: 660 } : {}),
            ...(r.chance(0.5) ? { maxTeachingMinutesPerDay: r.pick([120, 180, 300]) } : {}),
            ...(r.chance(0.3) ? { preferredFreeDayOfWeek: 1 } : {}),
          },
        });
      }
      for (const userId of r.some(teachers, r.int(0, 2))) {
        await owner.substitutePoolMember.create({ data: { schoolId: S, userId } });
        if (r.chance(0.7)) await owner.substituteAvailability.create({ data: { schoolId: S, userId, dayOfWeek: 1, startTime: clock(hh(r.int(8, 10))), endTime: clock(hh(r.int(13, 16))) } });
      }
      for (const userId of r.some(teachers, r.int(0, 3))) {
        const from = r.int(8, 13);
        await owner.availabilityConstraint.create({ data: { schoolId: S, resourceType: 'TEACHER', userId, dayOfWeek: 1, startTime: clock(hh(from)), endTime: clock(hh(from + r.int(1, 2))), type: r.chance(0.6) ? 'UNAVAILABLE' : 'PREFERRED_FREE' } });
      }
      for (const userId of r.some(teachers, r.int(0, 2))) {
        const from = r.int(8, 14);
        await owner.roomBooking.create({ data: { schoolId: S, roomId: r.pick(rooms), bookedById: userId, title: 'Möte', startsAt: at(from), endsAt: at(from + 1), status: 'APPROVED' } }).catch(() => undefined);
      }
      if (r.chance(0.6)) {
        await owner.staffingPolicy.create({ data: { schoolId: S, qualificationMode: r.pick(['WARN', 'REFUSE'] as const) } });
        for (const userId of r.some(teachers, r.int(2, teachers.length))) {
          await owner.teacherSubjectQualification.create({ data: { schoolId: S, userId, subjectId: r.pick(subjects), minGradeLevel: r.int(1, 7), maxGradeLevel: r.int(7, 9), kind: r.pick(['LEGITIMATION', 'BEHORIG', 'TILLATEN'] as const) } });
        }
      }

      // The day's lessons: each class a few hours; teachers mostly free then (with `apart`, never in two at once).
      const busy = new Map<string, Set<number>>();
      const lessons: Array<{ id: string; teacherIds: string[]; hour: number; group: string }> = [];
      for (const group of classes) {
        for (const hour of r.some([8, 9, 10, 11, 12, 13, 14], r.int(...lessonsPerClass))) {
          const free = teachers.filter((t) => !busy.get(t)?.has(hour));
          const lead = (r.chance(0.95) || apart) && free.length > 0 ? r.pick(free) : r.pick(teachers);
          const co = r.chance(0.18) ? r.pick((apart ? free : teachers).filter((t) => t !== lead)) : null;
          const extra = r.chance(0.12) ? r.pick(classes.filter((c) => c !== group)) : null;
          const lesson = await owner.calendarLesson.create({
            data: {
              schoolId: S,
              subjectId: r.pick(subjects),
              studentGroupId: group,
              roomId: r.chance(0.85) ? r.pick(rooms) : null,
              date: new Date(`${DAY}T00:00:00.000Z`),
              startsAt: at(hour),
              endsAt: at(hour + 1),
              status: 'SCHEDULED',
            },
          });
          for (const [teacherId, role] of [[lead, 'LEAD'], ...(co ? [[co, 'ASSISTANT']] : [])] as const) {
            await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: lesson.id, teacherId: teacherId!, role: role as 'LEAD' | 'ASSISTANT' } });
            busy.set(teacherId!, (busy.get(teacherId!) ?? new Set()).add(hour));
          }
          if (extra) await owner.calendarLessonGroup.create({ data: { schoolId: S, calendarLessonId: lesson.id, studentGroupId: extra } });
          if (r.chance(0.1) && pupils.length > 0) await owner.calendarLessonStudent.create({ data: { schoolId: S, calendarLessonId: lesson.id, studentId: r.pick(pupils) } }).catch(() => undefined);
          lessons.push({ id: lesson.id, teacherIds: [lead, ...(co ? [co] : [])], hour, group });
        }
      }
      // Other days of the week, for the posts that limit days.
      for (const teacherId of teachers) {
        for (const day of ['2096-11-06', '2096-11-07', '2096-11-08']) {
          if (!r.chance(0.25)) continue;
          const lesson = await owner.calendarLesson.create({ data: { schoolId: S, subjectId: r.pick(subjects), studentGroupId: r.pick(classes), date: new Date(`${day}T00:00:00.000Z`), startsAt: at(9, 0, day), endsAt: at(10, 0, day), status: 'SCHEDULED' } });
          await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: lesson.id, teacherId, role: 'LEAD' } });
        }
      }

      // Absences: some who teach, the whole day or a part of it.
      const absences = new Map<string, string>();
      const away = async (userId: string, from: Date, to: Date) => {
        const row = await owner.teacherAbsence.create({ data: { schoolId: S, userId, startsAt: from, endsAt: to, wholeDays: false, status: 'ACTIVE' } });
        absences.set(userId, row.id);
        return row.id;
      };
      for (const userId of r.some(teachers.filter((t) => busy.has(t)), r.int(2, 5))) {
        if (r.chance(0.7)) await away(userId, at(1), at(23));
        else {
          const from = r.int(8, 11);
          await away(userId, at(from), at(from + r.int(2, 4)));
        }
      }
      const rows = async () =>
        owner.calendarLesson.findMany({
          where: { schoolId: S, date: new Date(`${DAY}T00:00:00.000Z`) },
          select: { id: true, startsAt: true, endsAt: true, teachers: { select: { teacherId: true, role: true } } },
          ...(apart ? { orderBy: [{ startsAt: 'asc' as const }, { studentGroup: { name: 'asc' as const } }] } : {}),
        });
      // Stale decisions: a vikarie put in who is then away, with their confirmation and now and then a second decision of theirs.
      // Each is dated before this run, as in production: the write stamps with the computer's clock, and Ångra is refused on a decision older than another on the lesson.
      for (const lesson of r.some((await rows()).filter((l) => l.teachers.some((t) => absences.has(t.teacherId))), r.int(0, 3))) {
        const absent = lesson.teachers.find((t) => absences.has(t.teacherId));
        if (!absent) continue;
        const hour = lesson.startsAt.getUTCHours() + 1;
        const vikarie = r.pick(teachers.filter((t) => !lesson.teachers.some((x) => x.teacherId === t) && !absences.has(t) && !(apart && busy.get(t)?.has(hour))));
        if (!vikarie) continue;
        busy.set(vikarie, (busy.get(vikarie) ?? new Set()).add(hour));
        await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: lesson.id, teacherId: absent.teacherId } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: lesson.id, teacherId: vikarie, role: 'SUBSTITUTE' } });
        await owner.teacherAbsenceCover.create({
          data: { schoolId: S, absenceId: absences.get(absent.teacherId)!, calendarLessonId: lesson.id, absentTeacherId: absent.teacherId, decision: 'SUBSTITUTE', removedTeachers: [{ teacherId: absent.teacherId, role: absent.role }], substituteId: vikarie, decidedByUserId: other.id, decidedAt: new Date('2026-11-01T10:00:00Z') },
        });
        if (r.chance(0.5)) await owner.coverConfirmation.create({ data: { schoolId: S, absenceId: absences.get(absent.teacherId)!, calendarLessonId: lesson.id, userId: vikarie } }).catch(() => undefined);
        await away(vikarie, at(1), at(23));
      }
      // Open questions to colleagues about pairs.
      const pairs = (await rows()).flatMap((lesson) => lesson.teachers.filter((t) => absences.has(t.teacherId)).map((t) => ({ lessonId: lesson.id, absenceId: absences.get(t.teacherId)! })));
      const questions = r.int(0, 3);
      for (let q = 0; q < questions && pairs.length > 0; q += 1) {
        const lines = r.some(pairs, r.int(1, 3));
        const request = await owner.coverRequest.create({ data: { schoolId: S, requestedByUserId: admin.id, status: 'OPEN', expiresAt: new Date('2096-12-01T00:00:00Z') } });
        for (const line of lines) await owner.coverRequestLesson.create({ data: { schoolId: S, requestId: request.id, absenceId: line.absenceId, calendarLessonId: line.lessonId, open: true } }).catch(() => undefined);
        for (const userId of r.some(teachers.filter((t) => !absences.has(t)), r.int(1, 4))) {
          const asked = await owner.coverRequestRecipient.create({ data: { schoolId: S, requestId: request.id, userId } });
          // A colleague asked starts without an answer; some have said no since.
          if (r.chance(0.2)) await owner.coverRequestRecipient.update({ where: { id: asked.id }, data: { answer: 'DECLINED', answeredAt: new Date('2096-11-01T10:00:00Z') } }).catch(() => undefined);
        }
      }
      await sql('ANALYZE');
      const asAdmin = (u: { authId: string; id: string }): AuthenticatedUser => ({ authId: u.authId, userId: u.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: r.chance(0.5), channel: 'OTHER' });
      return { S, Y, admin: asAdmin(admin), other: asAdmin(other), teachers, absences };
    } finally {
      await owner.$disconnect();
    }
  }
  type World = Awaited<ReturnType<typeof build>>;

  /** The proposal of the day, then changed under it as a day changes (or not at all). */
  async function proposed(database: string, world: World, r: Rng): Promise<{ items: Item[]; basis: string; change: string }> {
    const mine = await services(database, 'branch');
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const proposal = await mine.suggestions.proposal(DAY, [], world.admin);
      let items: Item[] = proposal.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
      if (r.chance(0.3)) items = r.some(items, r.int(1, Math.max(1, items.length)));
      const kinds = [...Array<string>(10).fill('none'), 'away', 'lesson', 'cancel', 'same', 'dup', 'cap', 'stale', 'swap', 'other-pair', 'other-pair', 'both-pairs', 'both-pairs'];
      let change: string = items.length === 0 ? 'none' : r.pick(kinds);
      let target = items.length > 0 ? r.pick(items) : null;
      // The decisions already there: where the vikarie of one is away, the lesson has two open pairs and the proposal covers one of them.
      const decided = await owner.teacherAbsenceCover.findMany({ where: { schoolId: world.S }, select: { calendarLessonId: true, absenceId: true } });
      const second = decided.filter((row) => items.some((i) => i.lessonId === row.calendarLessonId && i.absenceId !== row.absenceId));
      if (change === 'other-pair' || change === 'both-pairs') {
        if (second.length === 0) change = 'none';
        else target = items.find((i) => i.lessonId === second[0]!.calendarLessonId)!;
      }
      const lessonOf = async (id: string) => owner.calendarLesson.findUniqueOrThrow({ where: { id } });
      let rebase = true;
      if (target && change === 'away') {
        // Somebody already away part of the day keeps that absence (two may not overlap).
        await owner.teacherAbsence
          .create({ data: { schoolId: world.S, userId: target.userId, startsAt: at(1), endsAt: at(23), wholeDays: true, status: 'ACTIVE' } })
          .catch(() => (change = 'none'));
      } else if (target && change === 'lesson') {
        const lesson = await lessonOf(target.lessonId);
        const made = await owner.calendarLesson.create({ data: { schoolId: world.S, subjectId: lesson.subjectId, studentGroupId: lesson.studentGroupId, date: lesson.date, startsAt: lesson.startsAt, endsAt: lesson.endsAt, status: 'SCHEDULED' } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: world.S, calendarLessonId: made.id, teacherId: target.userId, role: 'LEAD' } });
      } else if (target && change === 'cancel') {
        await owner.calendarLesson.update({ where: { id: target.lessonId }, data: { status: 'CANCELLED', cancelCause: 'MANUAL' } });
      } else if (target && change === 'same') {
        const lesson = await lessonOf(target.lessonId);
        const alongside = (await owner.calendarLesson.findMany({ where: { id: { in: items.map((i) => i.lessonId), not: lesson.id }, startsAt: lesson.startsAt } })).map((l) => l.id);
        const twin = items.find((i) => alongside.includes(i.lessonId));
        if (twin) twin.userId = target.userId;
        else change = 'none';
      } else if (target && change === 'other-pair') {
        target.absenceId = second[0]!.absenceId;
      } else if (target && change === 'both-pairs') {
        const free = world.teachers.filter((t) => !world.absences.has(t) && !items.some((i) => i.userId === t));
        if (free.length === 0) change = 'none';
        else items = [...items, { lessonId: target.lessonId, absenceId: second[0]!.absenceId, userId: r.pick(free) }];
      } else if (target && change === 'swap') {
        target.userId = r.pick(world.teachers);
      } else if (target && change === 'dup') {
        items = [...items, { ...target }];
      } else if (target && change === 'cap') {
        await owner.teacherWorkRule.deleteMany({ where: { userId: target.userId } });
        await owner.teacherWorkRule.create({ data: { schoolId: world.S, userId: target.userId, maxTeachingMinutesPerDay: 60 } });
      } else if (target && change === 'stale') {
        await owner.calendarLesson.update({ where: { id: target.lessonId }, data: { startsAt: new Date((await lessonOf(target.lessonId)).startsAt.getTime() + 60_000) } });
        rebase = false;
      }
      if (r.chance(0.4)) items = r.some(items, items.length);
      const basis = rebase ? await mine.api.withRls(world.admin, (tx) => basisOf(tx, world.S, DAY, TZ)) : proposal.basis;
      return { items, basis, change };
    } finally {
      await owner.$disconnect();
      await mine.close();
    }
  }

  /** One apply, with the effects it hands to its notices, and the refusal it gives instead. */
  async function applied(on: Services, user: AuthenticatedUser, items: Item[], basis: string) {
    let effects: unknown = null;
    const tell = on.cover.tellWithin.bind(on.cover);
    on.cover.tellWithin = (async (tx: Parameters<typeof tell>[0], who: AuthenticatedUser, given: Parameters<typeof tell>[2]) => {
      effects = JSON.parse(JSON.stringify(given));
      return tell(tx, who, given);
    }) as typeof on.cover.tellWithin;
    let sent = 0;
    let inDecision: number | null = null;
    // Of the decision's statements, those that write its notices: from their savepoint to its release (cover.service.ts tellWithin).
    let from: number | null = null;
    let notices = 0;
    const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const query = prototype.query;
    prototype.query = function (this: Client, ...args: unknown[]) {
      const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string }).text;
      sent += 1;
      if (inDecision === null && /^SAVEPOINT cover_notices/.test(String(text))) from = sent;
      if (inDecision === null && from !== null && /^RELEASE SAVEPOINT cover_notices/.test(String(text))) notices = sent - from + 1;
      if (inDecision === null && /^COMMIT/i.test(String(text))) inDecision = sent;
      return query.apply(this, args);
    };
    try {
      const answer = await on.suggestions.apply(DAY, { basis, items } as never, user);
      return { outcome: { answer }, effects, sent, inDecision, notices };
    } catch (error) {
      const refusal = error as { getStatus?: () => number; getResponse?: () => unknown; message: string };
      if (!refusal.getStatus) throw error;
      return { outcome: { status: refusal.getStatus(), body: refusal.getResponse!() }, effects: null, sent, inDecision, notices };
    } finally {
      prototype.query = query;
      on.cover.tellWithin = tell as typeof on.cover.tellWithin;
    }
  }

  const totals = { worlds: 0, items: 0, done: 0, refused: new Map<string, number>(), pressedAgain: 0, warnings: 0, closed: 0, stale: 0, changes: new Map<string, number>(), codes: new Map<string, number>() };

  async function world(seed: number, shape: { lessonsPerClass: [number, number]; classCount: number }): Promise<void> {
    const r = rng(seed);
    await clone('probe_fd_w', TEMPLATE);
    const w = await build('probe_fd_w', r, shape);
    const { items, basis, change } = await proposed('probe_fd_w', w, r);
    if (items.length === 0) return;
    totals.worlds += 1;
    totals.items += items.length;
    totals.changes.set(change, (totals.changes.get(change) ?? 0) + 1);
    await clone('probe_fd_a', 'probe_fd_w');
    await clone('probe_fd_b', 'probe_fd_w');
    const before = await snapshot('probe_fd_w', w.S);
    const facit = await services('probe_fd_a', 'facit');
    const branch = await services('probe_fd_b', 'branch');
    try {
      const a = await applied(facit, w.admin, items, basis);
      const b = await applied(branch, w.admin, items, basis);
      const known = new Set<string>();
      for (const rows of before.values()) strings(rows, known);
      assert.deepEqual(settle(b.outcome, known), settle(a.outcome, known), `outcome (${change})`);
      assert.deepEqual(settle(b.effects, known), settle(a.effects, known), `effects (${change})`);
      compareTables(before, await snapshot('probe_fd_a', w.S), await snapshot('probe_fd_b', w.S));
      if ('status' in a.outcome) {
        const code = String((a.outcome.body as { code?: string }).code ?? a.outcome.status);
        totals.refused.set(code, (totals.refused.get(code) ?? 0) + 1);
        return;
      }
      totals.done += 1;
      totals.stale += (before.get('TeacherAbsenceCovers') ?? []).filter((row) => items.some((item) => item.lessonId === row['calendarLessonId'])).length;
      const effects = a.effects as { warnings: Array<{ code: string }>; closedRequests: unknown[] };
      totals.warnings += effects.warnings.length;
      for (const warning of effects.warnings) totals.codes.set(warning.code, (totals.codes.get(warning.code) ?? 0) + 1);
      totals.closed += effects.closedRequests.length;
      // A press again with the same proposal, after the answer was lost: the branch says what is done and writes nothing.
      const after = await snapshot('probe_fd_b', w.S);
      const again = await applied(branch, w.admin, items, basis);
      // "Done" is what the day says: every item is still this administrator's decision, that absence and lesson given to that vikarie. Two items on one
      // lesson can undo each other (the second replaces the vikarie the first put in and re-aims the first's decision), and then the day says it is not done.
      const holding = new Client({ connectionString: urlOf(ownerUrl, 'probe_fd_b') });
      await holding.connect();
      const decided = (
        await holding.query<{ absenceId: string; calendarLessonId: string; substituteId: string | null }>(
          `SELECT "absenceId", "calendarLessonId", "substituteId" FROM "TeacherAbsenceCovers" WHERE "schoolId" = $1 AND "decision" = 'SUBSTITUTE' AND "decidedByUserId" = $2`,
          [w.S, w.admin.userId],
        )
      ).rows;
      await holding.end();
      const allMine = items.every((item) => decided.some((row) => row.absenceId === item.absenceId && row.calendarLessonId === item.lessonId && row.substituteId === item.userId));
      if (allMine) assert.deepEqual(again.outcome, { answer: { applied: 0, alreadyApplied: items.length } }, 'the press again');
      else assert.equal(((again.outcome as { body?: { code?: string } }).body ?? {}).code, 'COVER_PROPOSAL_STALE', 'the press again, where an item is no longer a decision of this administrator');
      const afterAgain = await snapshot('probe_fd_b', w.S);
      for (const table of after.keys()) assert.deepEqual(afterAgain.get(table), after.get(table), `the press again wrote ${table}`);
      // Main's apply, pressed again, said the day had moved. (Without its copy the facit is this branch's apply, which has the new answer.)
      if (OLD_TREE) {
        const facitAgain = await applied(facit, w.admin, items, basis);
        assert.equal((facitAgain.outcome as { status?: number }).status, 409, 'main, pressed again');
      }
      // Another person on a pair that is decided is not "done": nobody put that person in.
      const spare = w.teachers.find((t) => !items.some((i) => i.userId === t));
      if (spare) {
        const malformed = await applied(branch, w.admin, [...items, { ...items[0]!, userId: spare }], basis);
        assert.equal(((malformed.outcome as { body?: { code?: string } }).body ?? {}).code, 'COVER_PROPOSAL_STALE', 'a person who was never put in is not already done');
      }
      const stranger = await applied(branch, w.other, items, basis);
      assert.equal(((stranger.outcome as { body?: { code?: string } }).body ?? {}).code, 'COVER_PROPOSAL_STALE', 'another administrator, pressing');
      totals.pressedAgain += 1;
    } catch (error) {
      throw new Error(`seed ${seed} (${items.length} items, ${change}): ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await facit.close();
      await branch.close();
    }
  }

  // ---- Vikarie till markerade ----------------------------------------------

  const WEEK = [DAY, '2096-11-06', '2096-11-07', '2096-11-08', '2096-11-09'];
  const marked = { weeks: 0, worlds: 0, rows: 0, written: 0, applied: 0, multiDate: 0, warnings: 0, undone: 0, dropped: 0, gathered: 0, refused: new Map<string, number>() };

  /** The statements of the first transaction a call commits (the write's), with its answer. */
  async function counted<T>(call: () => Promise<T>): Promise<{ sent: number; answer: T }> {
    let sent = 0;
    let first: number | null = null;
    const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const query = prototype.query;
    prototype.query = function (this: Client, ...args: unknown[]) {
      const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string }).text;
      sent += 1;
      if (first === null && /^COMMIT/i.test(String(text))) first = sent;
      return query.apply(this, args);
    };
    try {
      const answer = await call();
      return { sent: first!, answer };
    } finally {
      prototype.query = query;
    }
  }

  /** What a refused call said: its status and body. */
  const refusalOf = (error: unknown): { code: string; lessonId: string | null } => {
    const refused = error as { getStatus?: () => number; getResponse?: () => unknown };
    if (!refused.getResponse) throw error;
    const body = refused.getResponse() as { code?: string; params?: { lessonId?: string } };
    return { code: body.code ?? 'none', lessonId: body.params?.lessonId ?? null };
  };

  /**
   * One random week: the world of `build`, its absences run to Friday with lessons of the absent on the other days, and one substitute for some of the board's pairs.
   * Most weeks are ticked with care (only rows that can be taken), so that they end in a write; every third is meant to be refused: a row that cannot be taken
   * ticked all the same, or every sixth a warning the write is told the person never saw. A tick that gives a later ticked row a new warning unticks it in the
   * preview (`dropped`).
   */
  async function week(seed: number): Promise<void> {
    marked.weeks += 1;
    const stubborn = seed % 6 === 3;
    const unapproved = seed % 6 === 0;
    const r = rng(seed * 977);
    await clone('probe_fd_w', TEMPLATE);
    const w = await build('probe_fd_w', r, { lessonsPerClass: [3, 5], classCount: r.int(4, 7) });
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
    const subjects = (await owner.subject.findMany({ where: { schoolId: w.S }, select: { id: true } })).map((x) => x.id).sort();
    const groups = (await owner.studentGroup.findMany({ where: { schoolId: w.S }, select: { id: true } })).map((x) => x.id).sort();
    await owner.teacherAbsence.updateMany({ where: { schoolId: w.S }, data: { endsAt: at(23, 0, WEEK[4]) } });
    for (const teacherId of [...w.absences.keys()].sort()) {
      for (const day of WEEK.slice(1)) {
        if (!r.chance(0.5)) continue;
        const hour = r.int(8, 14);
        const lesson = await owner.calendarLesson.create({ data: { schoolId: w.S, subjectId: r.pick(subjects), studentGroupId: r.pick(groups), date: new Date(`${day}T00:00:00.000Z`), startsAt: at(hour, 0, day), endsAt: at(hour + 1, 0, day), status: 'SCHEDULED' } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: w.S, calendarLessonId: lesson.id, teacherId, role: 'LEAD' } });
      }
    }
    const starts = new Map((await owner.calendarLesson.findMany({ where: { schoolId: w.S }, select: { id: true, startsAt: true } })).map((l) => [l.id, l.startsAt.toISOString()]));
    await owner.$disconnect();

    const mine = await services('probe_fd_w', 'branch');
    let items: Array<{ lessonId: string; absenceId: string; take?: boolean; approved?: string[] }>;
    let substituteId: string;
    let basis: string;
    let rows: Awaited<ReturnType<CoverSubstituteService['preview']>>['rows'];
    try {
      const board = await mine.cover.board(DAY, WEEK[4]!, w.admin);
      items = r.some(board.items.map((item) => ({ lessonId: item.lessonId, absenceId: item.absenceId })), r.int(3, 25));
      if (items.length === 0) return;
      const present = w.teachers.filter((t) => !w.absences.has(t));
      substituteId = present.length > 0 && !(stubborn && r.chance(0.3)) ? r.pick(present) : r.pick(w.teachers);
      const before = await snapshot('probe_fd_w', w.S);
      const first = await mine.substitutes!.preview({ substituteId, items }, w.admin);
      // The person's ticks: most of the rows that can be taken, and in a stubborn week one that cannot.
      const cannot = (row: { verdict: string }) => row.verdict === 'REFUSED' || row.verdict === 'DECIDED' || row.verdict === 'FOLLOWS';
      const forced = stubborn ? first.rows!.find(cannot) : undefined;
      items = items.map((item) => {
        const row = first.rows!.find((x) => x.lessonId === item.lessonId && x.absenceId === item.absenceId)!;
        // Ticked with the warnings the row had when the person saw it.
        return { ...item, take: cannot(row) ? row === forced : r.chance(0.85), approved: row.warnings.map((warning) => warning.code) };
      });
      const second = await mine.substitutes!.preview({ substituteId, items }, w.admin);
      marked.dropped += items.filter((item) => {
        const row = second.rows!.find((x) => x.lessonId === item.lessonId && x.absenceId === item.absenceId)!;
        return item.take && !row.take && row.verdict === 'WARNING';
      }).length;
      // A tick can make a later row impossible, or give it a warning it did not have: the preview says which, and it is unticked (such a row counts for no row after it).
      if (!forced) items = items.map((item) => ({ ...item, take: second.rows!.find((x) => x.lessonId === item.lessonId && x.absenceId === item.absenceId)!.take }));
      basis = second.basis;
      rows = second.rows;
      // A preview writes nothing but its log.
      const after = await snapshot('probe_fd_w', w.S);
      for (const table of before.keys()) if (table !== 'PersonalDataAccess') assert.deepEqual(after.get(table), before.get(table), `the preview wrote ${table} (seed ${seed})`);
    } finally {
      await mine.close();
    }

    const key = (item: { lessonId: string; absenceId: string }) => `${starts.get(item.lessonId)} ${item.lessonId} ${item.absenceId}`;
    const drop = unapproved;
    // What the person is said to have seen on each row: its warnings, or in an unapproved week all but the first of them.
    const body = items.map(({ lessonId, absenceId, take }) => {
      const row = rows!.find((x) => x.lessonId === lessonId && x.absenceId === absenceId)!;
      const saw = drop ? row.warnings.slice(1) : row.warnings;
      return { lessonId, absenceId, take: take!, saw, fingerprint: drop ? warningsFingerprint(saw) : row.fingerprint };
    });
    const ticked = body.filter((item) => item.take).sort((a, b) => (key(a) < key(b) ? -1 : 1));
    if (ticked.length === 0) return;
    marked.worlds += 1;
    marked.rows += items.length;

    await clone('probe_fd_a', 'probe_fd_w');
    await clone('probe_fd_b', 'probe_fd_w');
    const before = await snapshot('probe_fd_w', w.S);
    const facit = await services('probe_fd_a', 'facit');
    const branch = await services('probe_fd_b', 'branch');
    try {
      let branchRefusal: { code: string; lessonId: string | null } | null = null;
      try {
        const answer = await branch.substitutes!.apply({ basis, substituteId, items: body.map(({ saw, ...item }) => item) }, w.admin);
        assert.equal(answer.applied, ticked.length, `applied (seed ${seed})`);
      } catch (error) {
        branchRefusal = refusalOf(error);
      }
      // The board's decision, one row at a time in the same order, until one is refused.
      let facitRefusal: { code: string; lessonId: string | null } | null = null;
      const warned = new Map<string, Array<{ code: string }>>();
      for (const item of ticked) {
        try {
          const answer = await facit.cover.decide(item.lessonId, { absenceId: item.absenceId, kind: 'SUBSTITUTE', substituteId, expected: 'OPEN' }, w.admin);
          warned.set(key(item), answer.warnings);
          const said = (list: ReadonlyArray<object>) => JSON.stringify(list.map((entry) => JSON.stringify(entry)).sort());
          if (said(answer.warnings) !== said(item.saw)) {
            facitRefusal = { code: 'COVER_NEW_WARNING', lessonId: item.lessonId };
            break;
          }
        } catch (error) {
          facitRefusal = { code: refusalOf(error).code, lessonId: item.lessonId };
          break;
        }
      }
      assert.deepEqual(branchRefusal, facitRefusal, `refusal (seed ${seed})`);
      const branchAfter = await snapshot('probe_fd_b', w.S);
      if (branchRefusal) {
        marked.refused.set(branchRefusal.code, (marked.refused.get(branchRefusal.code) ?? 0) + 1);
        for (const table of before.keys()) if (table !== 'PersonalDataAccess') assert.deepEqual(branchAfter.get(table), before.get(table), `the refused write wrote ${table} (seed ${seed})`);
        return;
      }
      // Each row says what the preview said of it.
      for (const item of ticked) {
        const row = rows!.find((x) => x.lessonId === item.lessonId && x.absenceId === item.absenceId)!;
        const sorted = (list: Array<{ code: string }>) => list.map((entry) => JSON.stringify(entry)).sort();
        assert.deepEqual(sorted(warned.get(key(item))!), sorted(row.warnings), `the warnings of a row (seed ${seed})`);
      }
      const facitAfter = await snapshot('probe_fd_a', w.S);
      // Taken here: the tables compared below are emptied of what is compared apart.
      const teachersBefore = [...(before.get('CalendarLessonTeachers') ?? [])];
      const told = (rows_: Array<Record<string, unknown>>) =>
        perLesson(rows_).map((row) => JSON.stringify([row['userId'], row['type'], Object.entries(row['meta'] as object).sort(([a], [b]) => a.localeCompare(b))])).sort();
      assert.deepEqual(told(branchAfter.get('Notifications') ?? []), told(facitAfter.get('Notifications') ?? []), `the notices (seed ${seed})`);
      // The write tells each person once for a week's substitute lessons (G5c), the vikarie's own bookings apart from what the others are told.
      const earlier = new Set((before.get('Notifications') ?? []).map((row) => row['id']));
      const weeks = new Set<string>();
      for (const row of branchAfter.get('Notifications') ?? []) {
        if (row['type'] !== 'LESSON_SUBSTITUTE' || earlier.has(row['id'])) continue;
        const meta = row['meta'] as { startsAt: string; cover?: boolean; lessons?: unknown[] };
        const week = `${String(row['userId'])} ${meta.cover === true} ${weekOf(new Date(meta.startsAt), TZ).monday}`;
        assert.ok(!weeks.has(week), `one notice for each person and week (seed ${seed})`);
        weeks.add(week);
        if (meta.lessons) marked.gathered += 1;
      }
      for (const tables of [before, facitAfter, branchAfter]) {
        tables.delete('Notifications');
        tables.delete('PersonalDataAccess');
      }
      compareTables(before, facitAfter, branchAfter);
      marked.applied += 1;
      marked.written += ticked.length;
      marked.warnings += [...warned.values()].reduce((sum, list) => sum + list.length, 0);
      if (new Set(ticked.map((item) => starts.get(item.lessonId)!.slice(0, 10))).size > 1) marked.multiDate += 1;
      // Ångra as the board does it, on the rows nothing stood on before: their lessons have the teachers they had.
      const fresh = ticked.filter((item) => !rows!.find((x) => x.lessonId === item.lessonId && x.absenceId === item.absenceId)!.current);
      if (fresh.length === 0) return;
      try {
        await branch.cover.bulk({ action: 'UNDO', items: fresh.map(({ lessonId, absenceId }) => ({ lessonId, absenceId, expected: 'COVERED' as const })) }, w.admin);
      } catch (error) {
        // A teacher of a random week may teach twice at one time, and is then not put back.
        assert.equal(refusalOf(error).code, 'COVER_UNDO_CLASH', `the undo (seed ${seed})`);
        return;
      }
      const lessons = new Set(fresh.map((item) => item.lessonId));
      const teachersOf = (list: Array<Record<string, unknown>>) =>
        list.filter((row) => lessons.has(row['calendarLessonId'] as string)).map((row) => JSON.stringify([row['calendarLessonId'], row['teacherId'], row['role']])).sort();
      const undone = await snapshot('probe_fd_b', w.S);
      assert.ok(teachersOf(teachersBefore).length > 0, 'the lessons had teachers');
      assert.deepEqual(teachersOf(undone.get('CalendarLessonTeachers')!), teachersOf(teachersBefore), `the teachers after the undo (seed ${seed})`);
      marked.undone += fresh.length;
    } finally {
      await facit.close();
      await branch.close();
    }
  }

  /**
   * S may teach an hour a day, and X is away from two lessons on the Monday. Ticked alone, the later lesson has no warning; with the earlier one ticked it
   * has the daily cap's, is answered unticked, and a write that says the person saw it clean is refused. Ticked with the warning, both are written as the
   * board's decision writes them one at a time.
   */
  async function capped(): Promise<void> {
    await clone('probe_fd_w', TEMPLATE);
    const full = await fullWeek('probe_fd_w', 2);
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
    const S = full.admin.schoolId!;
    await owner.teacherWorkRule.create({ data: { schoolId: S, userId: full.substituteId, maxTeachingMinutesPerDay: 60 } });
    const monday = await owner.calendarLesson.findMany({ where: { schoolId: S, date: new Date(`${WEEK[0]}T00:00:00.000Z`) }, orderBy: { startsAt: 'asc' }, select: { id: true } });
    await owner.$disconnect();
    const [first, second] = monday.map((lesson) => full.items.find((item) => item.lessonId === lesson.id)!);
    const { substituteId, admin } = full;
    await clone('probe_fd_a', 'probe_fd_w');
    const branch = await services('probe_fd_w', 'branch');
    const facit = await services('probe_fd_a', 'facit');
    try {
      type Codes = [string[], string[]];
      const ask = (take: [boolean, boolean], approved: Codes = [[], []]) =>
        branch.substitutes!.preview({ substituteId, items: [{ ...first!, take: take[0], approved: approved[0] }, { ...second!, take: take[1], approved: approved[1] }] }, admin);
      const rowOf = (answer: Awaited<ReturnType<typeof ask>>, lessonId: string) => answer.rows!.find((row) => row.lessonId === lessonId)!;
      const codes = (row: ReturnType<typeof rowOf>): string[] => row.warnings.map((warning) => warning.code);
      // Whatever each is warned about by itself is ticked through from the start.
      const none = await ask([false, false]);
      const own: Codes = [codes(rowOf(none, first!.lessonId)), codes(rowOf(none, second!.lessonId))];
      assert.ok(!own.flat().includes('COVER_EXCEEDS_DAILY_CAP'), 'one lesson is within the cap');
      const alone = rowOf(await ask([false, true], own), second!.lessonId);
      assert.equal(alone.take, true, 'alone, the later lesson is ticked');
      const together = await ask([true, true], own);
      const dropped = rowOf(together, second!.lessonId);
      assert.deepEqual([rowOf(together, first!.lessonId).take, dropped.take, codes(dropped).filter((code) => !own[1].includes(code))], [true, false, ['COVER_EXCEEDS_DAILY_CAP']]);
      marked.dropped += 1;
      const written = (answer: typeof together, fingerprints: string[]) => ({
        basis: answer.basis,
        substituteId,
        items: [first!, second!].map((item, at_) => ({ ...item, take: true, fingerprint: fingerprints[at_]! })),
      });
      const firstSaw = rowOf(together, first!.lessonId).fingerprint;
      const refused = await branch.substitutes!.apply(written(together, [firstSaw, alone.fingerprint]), admin).then(
        () => null,
        (error: unknown) => refusalOf(error),
      );
      assert.deepEqual(refused, { code: 'COVER_NEW_WARNING', lessonId: second!.lessonId });
      const through = await ask([true, true], [own[0], codes(dropped)]);
      assert.equal(rowOf(through, second!.lessonId).take, true);
      assert.deepEqual(await branch.substitutes!.apply(written(through, [firstSaw, rowOf(through, second!.lessonId).fingerprint]), admin), { applied: 2 });
      for (const item of [first!, second!]) await facit.cover.decide(item.lessonId, { absenceId: item.absenceId, kind: 'SUBSTITUTE', substituteId, expected: 'OPEN' }, admin);
      const held = async (database: string) => {
        const tables = await snapshot(database, S);
        return (tables.get('CalendarLessonTeachers') ?? []).map((row) => JSON.stringify([row['calendarLessonId'], row['teacherId'], row['role']])).sort();
      };
      assert.deepEqual(await held('probe_fd_w'), await held('probe_fd_a'), 'the same teachers as one decision at a time');
    } finally {
      await facit.close();
      await branch.close();
    }
  }

  /**
   * A week for "Fördela veckan": the day's world, some of its absences running to Friday and some teachers away on a later day only, and lessons on the other days,
   * some of them early or late enough for the rest over a night to count. No question is out: a row with one is the day's to propose and not the week's.
   */
  async function weekWorld(database: string, seed: number) {
    const r = rng(seed * 1013);
    const w = await build(database, r, { lessonsPerClass: [3, 5], classCount: r.int(3, 6) });
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      await owner.coverRequest.deleteMany({ where: { schoolId: w.S } });
      const subjects = (await owner.subject.findMany({ where: { schoolId: w.S }, select: { id: true } })).map((x) => x.id).sort();
      const groups = (await owner.studentGroup.findMany({ where: { schoolId: w.S }, select: { id: true } })).map((x) => x.id).sort();
      const away = [...w.absences.keys()].sort();
      for (const userId of away) {
        if (r.chance(0.5)) await owner.teacherAbsence.updateMany({ where: { schoolId: w.S, userId }, data: { endsAt: at(23, 0, WEEK[4]) } });
      }
      for (const userId of r.some(w.teachers.filter((t) => !away.includes(t)), r.int(1, 3))) {
        const day = r.pick(WEEK.slice(1));
        await owner.teacherAbsence.create({ data: { schoolId: w.S, userId, startsAt: at(1, 0, day), endsAt: at(23, 0, day), wholeDays: true, status: 'ACTIVE' } });
      }
      const ruled = new Set((await owner.teacherWorkRule.findMany({ where: { schoolId: w.S }, select: { userId: true } })).map((x) => x.userId));
      for (const userId of r.some(w.teachers.filter((t) => !ruled.has(t)).sort(), 4)) {
        await owner.teacherWorkRule.create({ data: { schoolId: w.S, userId, minDailyRestMinutes: 900 } });
      }
      for (const day of WEEK.slice(1)) {
        const taken = new Set<string>();
        for (const teacherId of [...w.teachers].sort()) {
          for (let n = r.int(0, 2); n > 0; n -= 1) {
            const hour = r.chance(0.15) ? r.pick([7, 19]) : r.int(8, 14);
            if (taken.has(`${teacherId}:${hour}`)) continue;
            taken.add(`${teacherId}:${hour}`);
            const lesson = await owner.calendarLesson.create({ data: { schoolId: w.S, subjectId: r.pick(subjects), studentGroupId: r.pick(groups), date: new Date(`${day}T00:00:00.000Z`), startsAt: at(hour, 0, day), endsAt: at(hour + 1, 0, day), status: 'SCHEDULED' } });
            await owner.calendarLessonTeacher.create({ data: { schoolId: w.S, calendarLessonId: lesson.id, teacherId, role: 'LEAD' } });
          }
        }
      }
      return w;
    } finally {
      await owner.$disconnect();
    }
  }

  /** The decisions and the teachers of the lessons, which is what an apply of either kind leaves. */
  async function decidedIn(database: string, school: string) {
    const rows = await snapshot(database, school);
    return {
      covers: rows.get('TeacherAbsenceCovers')!.map((row) => `${row['absenceId']} ${row['calendarLessonId']} ${row['decision']} ${row['substituteId']}`).sort(),
      teachers: rows.get('CalendarLessonTeachers')!.map((row) => `${row['calendarLessonId']} ${row['teacherId']} ${row['role']}`).sort(),
    };
  }

  /** For each row, how many of the week's other lessons of its group the vikarie stands on, as the calendar has them, not counting one they are away from. */
  async function groupLessonsIn(database: string, school: string, rows: ReadonlyArray<{ lessonId: string; userId: string }>): Promise<number[]> {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const lessons = await owner.calendarLesson.findMany({
        where: { schoolId: school, date: { gte: new Date(`${WEEK[0]}T00:00:00.000Z`), lte: new Date(`${WEEK[4]}T00:00:00.000Z`) } },
        select: { id: true, studentGroupId: true, status: true, startsAt: true, endsAt: true, teachers: { where: { role: 'SUBSTITUTE' }, select: { teacherId: true } } },
      });
      const absences = await owner.teacherAbsence.findMany({ where: { schoolId: school, status: 'ACTIVE' } });
      const groupOf = new Map(lessons.map((lesson) => [lesson.id, lesson.studentGroupId]));
      return rows.map(
        ({ lessonId, userId }) =>
          lessons.filter(
            (lesson) =>
              lesson.id !== lessonId &&
              lesson.studentGroupId === groupOf.get(lessonId) &&
              lesson.status !== 'CANCELLED' &&
              lesson.teachers.some((teacher) => teacher.teacherId === userId) &&
              !absences.some((absence) => absence.userId === userId && absence.startsAt < lesson.endsAt && absence.endsAt > lesson.startsAt),
          ).length,
      );
    } finally {
      await owner.$disconnect();
    }
  }

  async function sameAsByDay(
    seed: number,
    seen: { worlds: number; rows: number; unassigned: number; carried: number; away: number; kept: number; keptFromBefore: number; moved: number },
  ): Promise<void> {
    await clone('probe_fd_w', TEMPLATE);
    const w = await weekWorld('probe_fd_w', seed);
    await clone('probe_fd_a', 'probe_fd_w');
    await clone('probe_fd_b', 'probe_fd_w');
    await clone('probe_fd_c', 'probe_fd_w');
    const byWeek = await services('probe_fd_a', 'branch');
    const countingAhead = await services('probe_fd_c', 'branch');
    const byDay = await services('probe_fd_b', 'branch');
    const untouched = await services('probe_fd_w', 'branch');
    try {
      // Every third week with two colleagues left to choose from, so that rows are left without anybody. The ids are random, so a run's worlds are not the last
      // run's: what the totals are asked for must not hang on which two they are.
      const left = w.teachers.filter((t) => !w.absences.has(t)).slice(0, 2);
      const excluded = (seed - SEED) % 3 === 0 ? w.teachers.filter((t) => !left.includes(t)) : [];
      // The week as it is proposed, counting ahead: every row of it is one that can be written.
      const ahead = await countingAhead.suggestions.weekProposal(DAY, excluded, w.admin);
      // The week without that, which a day proposed alone does not have: what is left is what the days before carry.
      (byWeek.suggestions as unknown as { rowsAfter: () => undefined }).rowsAfter = () => undefined;
      const week = await byWeek.suggestions.weekProposal(DAY, excluded, w.admin);
      assert.deepEqual(week.asked, []);
      const row = (x: { lessonId: string; absenceId: string }) => `${x.lessonId} ${x.absenceId}`;
      // The count apart: a day proposed alone does not know the later days' picks, so the week's count is held to the calendar below.
      const reasonsOf = (x: { reasons: ReadonlyArray<{ code: string }> }) => x.reasons.map((reason) => reason.code).filter((code) => code !== 'HAS_GROUP_LESSONS').sort().join();
      const count = (x: { reasons: ReadonlyArray<{ code: string; params: Record<string, unknown> }> }) =>
        Number(x.reasons.find((reason) => reason.code === 'HAS_GROUP_LESSONS')?.params['count'] ?? 0);
      for (const day of WEEK) {
        const alone = await byDay.suggestions.proposal(day, excluded, w.admin);
        const wanted = (x: { date: string }) => x.date === day;
        assert.deepEqual(
          week.items.filter(wanted).map((x) => `${row(x)} ${x.userId} ${x.score} ${reasonsOf(x)}`).sort(),
          alone.items.map((x) => `${row(x)} ${x.userId} ${x.score} ${reasonsOf(x)}`).sort(),
          `the rows of ${day} (seed ${seed})`,
        );
        assert.deepEqual(
          week.unassigned.filter(wanted).map((x) => `${row(x)} ${x.why}`).sort(),
          alone.unassigned.map((x) => `${row(x)} ${x.why}`).sort(),
          `the rows of ${day} without anybody (seed ${seed})`,
        );
        // The same day proposed on the week as it was before anything was written: what differs is what the days before decided.
        const before = await untouched.suggestions.proposal(day, excluded, w.admin);
        seen.carried += alone.items.filter((x) => before.items.find((y) => row(y) === row(x))?.userId !== x.userId).length;
        seen.away += alone.items.filter((x) => w.absences.has(x.userId)).length;
        // Förtur: the rows whose vikarie has the group's other lessons, and those of them where that is from another day (the same day proposed on the untouched
        // week has no förtur there, or a smaller count).
        seen.kept += alone.items.filter((x) => count(x) > 0).length;
        seen.keptFromBefore += alone.items.filter((x) => count(x) > Math.max(0, ...before.items.filter((y) => row(y) === row(x) && y.userId === x.userId).map(count))).length;
        if (alone.items.length > 0) {
          const items = alone.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
          assert.equal((await byDay.suggestions.apply(day, { basis: alone.basis, items }, w.admin)).applied, items.length);
        }
      }
      seen.unassigned += week.unassigned.length;
      if (ahead.items.length > 0) {
        const items = ahead.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
        assert.equal((await countingAhead.suggestions.applyWeek(DAY, { basis: ahead.basis, items }, w.admin)).applied, items.length, `applied counting ahead (seed ${seed})`);
        assert.deepEqual(ahead.items.map(count), await groupLessonsIn('probe_fd_c', w.S, ahead.items), `the count on each row, counting ahead (seed ${seed})`);
        seen.moved += ahead.items.filter((x) => week.items.find((y) => row(y) === row(x))?.userId !== x.userId).length;
      }
      if (week.items.length === 0) return;
      const items = week.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
      assert.equal((await byWeek.suggestions.applyWeek(DAY, { basis: week.basis, items }, w.admin)).applied, items.length, `applied (seed ${seed})`);
      assert.deepEqual(await decidedIn('probe_fd_a', w.S), await decidedIn('probe_fd_b', w.S), `the rows written (seed ${seed})`);
      assert.deepEqual(week.items.map(count), await groupLessonsIn('probe_fd_a', w.S, week.items), `the count on each row (seed ${seed})`);
      seen.worlds += 1;
      seen.rows += week.items.length;
    } finally {
      await byWeek.close();
      await countingAhead.close();
      await byDay.close();
      await untouched.close();
    }
  }

  /**
   * As many open rows over five days as a week's apply takes, in a school of the size that fills them: a teacher away all week for every twenty of them, with four
   * lessons a day, the others of the sixty with three, each with a post and a behörighet, and a class per lesson of an hour.
   */
  async function capWeek(database: string) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const school = await owner.school.create({ data: { name: 'probe-fordela-dagen', slug: 'probe-fordela-dagen-cap', timezone: TZ } });
      const S = school.id;
      let n = 0;
      const person = (role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT' | 'GUARDIAN') => {
        n += 1;
        return owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: `C${n}`, lastName: 'Dag', email: `c${n}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
      };
      const admin = await person('SCHOOL_ADMIN');
      const year = await owner.academicYear.create({ data: { schoolId: S, name: 'probe-fd-l', startDate: new Date('2096-08-13'), endDate: new Date('2097-06-10'), gradeNumbering: 'NIOARIG', isActive: true } });
      const subjects: string[] = [];
      for (const name of ['Matematik', 'Svenska', 'Engelska', 'Idrott', 'Biologi', 'Historia', 'Musik', 'Slöjd']) subjects.push((await owner.subject.create({ data: { schoolId: S, name } })).id);
      const groups: string[] = [];
      for (let i = 0; i < 30; i += 1) {
        const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: `${4 + (i % 6)}${'ABCDE'[Math.floor(i / 6)]}`, kind: 'CLASS', gradeLevel: 4 + (i % 6) } });
        groups.push(group.id);
        for (let p = 0; p < 20; p += 1) {
          const pupil = await person('STUDENT');
          await owner.user.update({ where: { id: pupil.id }, data: { studentGroupId: group.id } });
          await owner.guardianStudent.create({ data: { schoolId: S, guardianId: (await person('GUARDIAN')).id, studentId: pupil.id } });
        }
      }
      const teachers: string[] = [];
      for (let i = 0; i < 60; i += 1) {
        const teacher = await person('TEACHER');
        teachers.push(teacher.id);
        await owner.teacherEmployment.create({ data: { schoolId: S, userId: teacher.id, academicYearId: year.id, employmentPercent: 100, ...(i % 7 === 0 ? { maxTeachingDaysPerWeek: 5 } : {}), ...(i % 5 === 0 ? { maxConsecutiveTeachingMinutes: 240, consecutiveBreakMinutes: 10 } : {}) } });
        for (let q = 0; q < 2; q += 1) await owner.teacherSubjectQualification.create({ data: { schoolId: S, userId: teacher.id, subjectId: subjects[(i + q * 3) % subjects.length]!, minGradeLevel: 4, maxGradeLevel: 9, kind: 'LEGITIMATION' } });
        await owner.teachingRequirement.create({ data: { schoolId: S, academicYearId: year.id, studentGroupId: groups[i % groups.length]!, subjectId: subjects[i % subjects.length]!, teacherId: teacher.id, minutesPerWeek: 60 } as never }).catch(() => undefined);
      }
      await owner.staffingPolicy.create({ data: { schoolId: S, qualificationMode: 'WARN' } });
      const away = WEEK_PROPOSAL_CAP / 20;
      const absent = teachers.slice(0, away);
      const absences = new Map<string, string>();
      for (const userId of absent) {
        absences.set(userId, (await owner.teacherAbsence.create({ data: { schoolId: S, userId, startsAt: at(1), endsAt: at(23, 0, WEEK[4]), wholeDays: false, status: 'ACTIVE' } })).id);
      }
      for (const day of WEEK) {
        const lessons: Array<{ id: string; teacherId: string; hour: number; i: number }> = [];
        for (let i = 0; i < away; i += 1) for (let k = 0; k < 4; k += 1) lessons.push({ id: randomUUID(), teacherId: absent[i]!, hour: 8 + ((i + k * 2) % 8), i: i + k });
        for (let i = away; i < 60; i += 1) for (let k = 0; k < 3; k += 1) lessons.push({ id: randomUUID(), teacherId: teachers[i]!, hour: 8 + ((i + k * 3) % 8), i: i + k });
        await owner.calendarLesson.createMany({
          data: lessons.map((lesson) => ({ id: lesson.id, schoolId: S, subjectId: subjects[lesson.i % subjects.length]!, studentGroupId: groups[lesson.i % groups.length]!, date: new Date(`${day}T00:00:00.000Z`), startsAt: at(lesson.hour, 0, day), endsAt: at(lesson.hour + 1, 0, day), status: 'SCHEDULED' as const })),
        });
        await owner.calendarLessonTeacher.createMany({ data: lessons.map((lesson) => ({ schoolId: S, calendarLessonId: lesson.id, teacherId: lesson.teacherId, role: 'LEAD' as const })) });
      }
      const principal: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      return { admin: principal, S };
    } finally {
      await owner.$disconnect();
    }
  }

  /** A week the cap is measured on: X away Monday to Friday with `perDay` lessons a day, and S free. */
  async function fullWeek(database: string, perDay: number) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const school = await owner.school.create({ data: { name: 'probe-fordela-dagen', slug: 'probe-fordela-dagen-week', timezone: TZ } });
      const S = school.id;
      let n = 0;
      const person = (role: 'SCHOOL_ADMIN' | 'TEACHER') => {
        n += 1;
        return owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: `W${n}`, lastName: 'Dag', email: `w${n}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
      };
      const admin = await person('SCHOOL_ADMIN');
      const [x, s] = [await person('TEACHER'), await person('TEACHER')];
      const year = await owner.academicYear.create({ data: { schoolId: S, name: 'probe-fd-i', startDate: new Date('2096-08-13'), endDate: new Date('2097-06-10'), gradeNumbering: 'NIOARIG', isActive: true } });
      const subject = await owner.subject.create({ data: { schoolId: S, name: 'Matematik' } });
      const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: '7A', kind: 'CLASS', gradeLevel: 7 } });
      const ids: string[] = [];
      for (const day of WEEK) {
        for (let hour = 0; hour < perDay; hour += 1) {
          const lesson = await owner.calendarLesson.create({ data: { schoolId: S, subjectId: subject.id, studentGroupId: group.id, date: new Date(`${day}T00:00:00.000Z`), startsAt: at(7 + hour, 0, day), endsAt: at(8 + hour, 0, day), status: 'SCHEDULED' } });
          await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: lesson.id, teacherId: x.id, role: 'LEAD' } });
          ids.push(lesson.id);
        }
      }
      const absence = await owner.teacherAbsence.create({ data: { schoolId: S, userId: x.id, startsAt: at(1), endsAt: at(23, 0, WEEK[4]), wholeDays: false, status: 'ACTIVE' } });
      const principal: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      return { admin: principal, substituteId: s.id, items: ids.map((lessonId) => ({ lessonId, absenceId: absence.id })) };
    } finally {
      await owner.$disconnect();
    }
  }

  // ---- Inställt och Självstudier i mängd (G5e) ------------------------------

  /** The day of `build` with what a bulk of the board meets beside it: passes that follow their lesson again when released (a grundschema lesson with another teacher now), and pupils moved for the day. */
  async function forBoard(database: string, world: World, r: Rng) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const S = world.S;
      // Never ordered by id, which is random: a seed gives the same day each time.
      const lessons = await owner.calendarLesson.findMany({ where: { schoolId: S, date: new Date(`${DAY}T00:00:00.000Z`) }, include: { teachers: true }, orderBy: [{ startsAt: 'asc' }, { studentGroup: { name: 'asc' } }] });
      const free = world.teachers.filter((t) => !world.absences.has(t));
      // A grundschema lesson's teacher and class stand in one place at an hour.
      const held = new Set<string>();
      for (const lesson of lessons) {
        const standing = lesson.teachers.find((t) => t.role === 'SUBSTITUTE');
        if (!standing || free.length === 0 || !r.chance(0.8)) continue;
        const decision = await owner.teacherAbsenceCover.findFirst({ where: { schoolId: S, calendarLessonId: lesson.id, substituteId: standing.teacherId } });
        if (!decision) continue;
        const hour = lesson.startsAt.getUTCHours() + 1;
        const teacherId = r.pick(free);
        if (held.has(`${hour} ${teacherId}`) || held.has(`${hour} ${lesson.studentGroupId}`)) continue;
        held.add(`${hour} ${teacherId}`).add(`${hour} ${lesson.studentGroupId}`);
        const master = await owner.masterLesson.create({
          data: { schoolId: S, academicYearId: world.Y, subjectId: lesson.subjectId, studentGroupId: lesson.studentGroupId, teacherId, dayOfWeek: 1, startTime: clock(hh(hour)), endTime: clock(hh(hour + 1)) },
        });
        await owner.calendarLesson.update({ where: { id: lesson.id }, data: { masterLessonId: master.id, teachersWhenLeft: { lead: decision.absentTeacherId, co: null } } });
      }
      const pupils = await owner.user.findMany({ where: { schoolId: S, role: 'STUDENT' }, select: { id: true, studentGroupId: true }, orderBy: { email: 'asc' } });
      for (let i = 0; i < 12; i += 1) {
        const from = r.pick(lessons);
        const beside = lessons.filter((l) => l.startsAt.getTime() === from.startsAt.getTime() && l.studentGroupId !== from.studentGroupId);
        const own = pupils.filter((pupil) => pupil.studentGroupId === from.studentGroupId);
        if (beside.length === 0 || own.length === 0) continue;
        const to = r.pick(beside);
        const studentId = r.pick(own).id;
        await owner
          .$transaction(async (tx) => {
            const move = await tx.lessonPupilMove.create({ data: { schoolId: S, studentId, fromLessonId: from.id, toLessonId: to.id } });
            await tx.calendarLessonStudent.create({ data: { schoolId: S, calendarLessonId: to.id, studentId, moveId: move.id } });
          })
          .catch(() => undefined);
      }
    } finally {
      await owner.$disconnect();
    }
  }

  type BoardItemRef = { lessonId: string; absenceId: string; expected: 'OPEN' | 'COVERED' | 'CANCELLED' | 'HANDLED' };

  /**
   * Three lists of the effects come in the order a pass's teacher rows were read: `takenOff`, `restored` and a class notice's `teacherIds`. One press at a time reads them from the table,
   * which has no order, and the bulk holds them in memory, with the ones it put back last. All three are read as sets (whom a later step took off, who is asked about, who is told), so
   * they are compared as sets; the order of everything else stands.
   */
  const teachersAsSets = (given: unknown): unknown => {
    if (given === null) return null;
    const effects = given as { takenOff: string[]; restored: Array<{ lessonId: string; teacherId: string }>; classNotices: Array<{ teacherIds: string[] }> };
    const pair = (row: { lessonId: string; teacherId: string }) => `${row.lessonId} ${row.teacherId}`;
    return {
      ...effects,
      takenOff: [...effects.takenOff].sort(),
      restored: [...effects.restored].sort((a, b) => pair(a).localeCompare(pair(b))),
      classNotices: effects.classNotices.map((notice) => ({ ...notice, teacherIds: [...notice.teacherIds].sort() })),
    };
  };

  /** One bulk of the board, with the effects it hands to its notices, or the refusal it gives instead. */
  async function bulked(on: Services, user: AuthenticatedUser, action: 'CANCELLED' | 'SUPERVISED_STUDY' | 'UNDO', items: BoardItemRef[]) {
    let effects: unknown = null;
    const tell = on.cover.tellWithin.bind(on.cover);
    on.cover.tellWithin = (async (tx: Parameters<typeof tell>[0], who: AuthenticatedUser, given: Parameters<typeof tell>[2]) => {
      effects = JSON.parse(JSON.stringify(given));
      return tell(tx, who, given);
    }) as typeof on.cover.tellWithin;
    try {
      const answer = await on.cover.bulk({ action, items } as never, user);
      return { outcome: { answer }, effects: teachersAsSets(effects) };
    } catch (error) {
      const refusal = error as { getStatus?: () => number; getResponse?: () => unknown };
      if (!refusal.getStatus) throw error;
      return { outcome: { status: refusal.getStatus(), body: refusal.getResponse!() }, effects: null };
    } finally {
      on.cover.tellWithin = tell as typeof on.cover.tellWithin;
    }
  }

  const boarded = { worlds: 0, items: 0, done: 0, undone: 0, released: 0, named: 0, both: 0, refused: new Map<string, number>() };

  async function boardWorld(seed: number): Promise<void> {
    const r = rng(seed * 13 + 5);
    await clone('probe_fd_w', TEMPLATE);
    const w = await build('probe_fd_w', r, { lessonsPerClass: [3, 5], classCount: r.int(4, 8) });
    await forBoard('probe_fd_w', w, r);
    const mine = await services('probe_fd_w', 'branch');
    const open = (await mine.cover.board(DAY, DAY, w.admin)).items.filter((item) => item.status === 'OPEN').map((item) => ({ lessonId: item.lessonId, absenceId: item.absenceId, expected: 'OPEN' as const }));
    await mine.close();
    if (open.length === 0) return;
    let items = r.chance(0.5) ? open : r.some(open, r.int(1, open.length));
    // Now and then a pair twice, or one that is not there to decide: the same refusal, at the same lesson, with nothing written.
    if (r.chance(0.08)) items = [...items, { ...r.pick(items) }];
    if (r.chance(0.05)) items = [...items, { lessonId: items[0]!.lessonId, absenceId: randomUUID(), expected: 'OPEN' as const }];
    const action = seed % 2 === 0 ? ('CANCELLED' as const) : ('SUPERVISED_STUDY' as const);
    await clone('probe_fd_a', 'probe_fd_w');
    await clone('probe_fd_b', 'probe_fd_w');
    const before = await snapshot('probe_fd_w', w.S);
    const known = new Set<string>();
    for (const rows of before.values()) strings(rows, known);
    const facit = await services('probe_fd_a', 'facit');
    const branch = await services('probe_fd_b', 'branch');
    try {
      const a = await bulked(facit, w.admin, action, items);
      const b = await bulked(branch, w.admin, action, items);
      assert.deepEqual(settle(b.outcome, known), settle(a.outcome, known), 'outcome');
      assert.deepEqual(settle(b.effects, known), settle(a.effects, known), 'effects');
      const after = await snapshot('probe_fd_b', w.S);
      compareTables(before, await snapshot('probe_fd_a', w.S), after);
      boarded.worlds += 1;
      boarded.items += items.length;
      if ('status' in a.outcome) {
        const code = String((a.outcome.body as { code?: string }).code ?? a.outcome.status);
        boarded.refused.set(code, (boarded.refused.get(code) ?? 0) + 1);
        return;
      }
      boarded.done += 1;
      const lessonsOfItems = new Set(items.map((item) => item.lessonId));
      boarded.both += items.length - lessonsOfItems.size;
      const kept = (rows: Array<Record<string, unknown>>) => rows.filter((row) => row['teachersWhenLeft'] !== null).length;
      if (action === 'SUPERVISED_STUDY') boarded.released += kept(before.get('CalendarLessons')!) - kept(after.get('CalendarLessons')!);
      boarded.named += (a.effects as { classNotices: Array<{ named?: string[] }> }).classNotices.reduce((sum, notice) => sum + (notice.named?.length ?? 0), 0);
      // Ångra on the same rows, over what each side wrote: the order of the decisions, what they removed and the notes are what it reads.
      const undo = items.map((item) => ({ ...item }));
      const ua = await bulked(facit, w.admin, 'UNDO', undo);
      const ub = await bulked(branch, w.admin, 'UNDO', undo);
      assert.deepEqual(settle(ub.outcome, known), settle(ua.outcome, known), 'the outcome of Ångra');
      assert.deepEqual(settle(ub.effects, known), settle(ua.effects, known), 'the effects of Ångra');
      compareTables(before, await snapshot('probe_fd_a', w.S), await snapshot('probe_fd_b', w.S));
      if ('answer' in ua.outcome) boarded.undone += 1;
    } catch (error) {
      throw new Error(`seed ${seed} (${action}, ${items.length} items): ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await facit.close();
      await branch.close();
    }
  }

  /** Grundschema lessons for some of the day's passes, mostly with the teacher they have: what a decision keeps of a pass, and what an Ångra follows. */
  async function withMasters(database: string, world: World, r: Rng) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const S = world.S;
      const lessons = await owner.calendarLesson.findMany({ where: { schoolId: S, masterLessonId: null, date: new Date(`${DAY}T00:00:00.000Z`) }, include: { teachers: true }, orderBy: [{ startsAt: 'asc' }, { studentGroup: { name: 'asc' } }] });
      for (const lesson of lessons) {
        const lead = lesson.teachers.find((t) => t.role === 'LEAD');
        if (!lead || !r.chance(0.6)) continue;
        const assistant = lesson.teachers.find((t) => t.role === 'ASSISTANT');
        const hour = lesson.startsAt.getUTCHours() + 1;
        const teacherId = r.chance(0.8) ? lead.teacherId : r.pick(world.teachers);
        // Refused where the teacher or the class stands against another grundschema lesson: that pass then has none.
        const master = await owner.masterLesson
          .create({
            data: { schoolId: S, academicYearId: world.Y, subjectId: lesson.subjectId, studentGroupId: lesson.studentGroupId, teacherId, coTeacherId: assistant && assistant.teacherId !== teacherId ? assistant.teacherId : null, dayOfWeek: 1, startTime: clock(hh(hour)), endTime: clock(hh(hour + 1)) },
          })
          .catch(() => null);
        if (master) await owner.calendarLesson.update({ where: { id: lesson.id }, data: { masterLessonId: master.id } });
      }
    } finally {
      await owner.$disconnect();
    }
  }

  /** Utkast, with the grundschema published as it stands: a pass follows the publication, and what the grundschema says afterwards is the draft's. */
  async function asUtkast(database: string, world: World) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const S = world.S;
      const masters = await owner.masterLesson.findMany({ where: { schoolId: S } });
      await owner.publicationSettings.create({ data: { schoolId: S, publishMode: 'DRAFT' } });
      const publication = await owner.timetablePublication.create({
        data: { schoolId: S, academicYearId: world.Y, kind: 'BASELINE', outcome: 'PUBLISHED', publishMode: 'DRAFT', validFrom: new Date('2096-08-13'), validTo: new Date('2097-06-10'), lessonCount: masters.length },
      });
      await owner.publishedLesson.createMany({
        data: masters.map((m) => ({
          schoolId: S, publicationId: publication.id, academicYearId: world.Y, masterLessonId: m.id, subjectId: m.subjectId, studentGroupId: m.studentGroupId, teacherId: m.teacherId, coTeacherId: m.coTeacherId,
          roomId: m.roomId, dayOfWeek: m.dayOfWeek, startTime: m.startTime, endTime: m.endTime, isLocked: m.isLocked, isGenerated: m.isGenerated, isParked: m.isParked, recurrence: m.recurrence, startDate: m.startDate, endDate: m.endDate,
        })),
      });
    } finally {
      await owner.$disconnect();
    }
  }

  /** In Utkast a published lesson is fixed: a later publication is what says a change. A Direkt school has no publication, and nothing happens. */
  async function publishedAgain(owner: PrismaClient, world: World, teachers: ReadonlyMap<string, string>) {
    const first = teachers.size === 0 ? [] : await owner.publishedLesson.findMany({ where: { schoolId: world.S } });
    if (first.length === 0) return;
    const publication = await owner.timetablePublication.create({
      data: { schoolId: world.S, academicYearId: world.Y, kind: 'PUBLISH', outcome: 'PUBLISHED', publishMode: 'DRAFT', validFrom: new Date('2096-08-13'), validTo: new Date('2097-06-10'), lessonCount: first.length },
    });
    await owner.publishedLesson.createMany({
      data: first.map(({ id: _id, publicationId: _publication, ...lesson }) => ({
        ...lesson,
        publicationId: publication.id,
        ...(teachers.has(lesson.masterLessonId) ? { teacherId: teachers.get(lesson.masterLessonId)!, coTeacherId: null } : {}),
      })),
    });
  }

  /** What has happened since the decisions: a register on some passes, another lesson for some who were taken off (each with the chance `clashes`), another teacher for some grundschema lessons (in Utkast published or not). */
  async function sinceDecided(database: string, world: World, r: Rng, clashes: number) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const S = world.S;
      const decided = await owner.teacherAbsenceCover.findMany({ where: { schoolId: S }, orderBy: { decidedAt: 'asc' } });
      const passes = await owner.calendarLesson.findMany({ where: { id: { in: decided.map((row) => row.calendarLessonId) } }, orderBy: [{ startsAt: 'asc' }, { studentGroup: { name: 'asc' } }] });
      const groups = await owner.studentGroup.findMany({ where: { schoolId: S, kind: 'CLASS' }, orderBy: { name: 'asc' } });
      const published = new Map<string, string>();
      for (const [lesson, decision] of passes.flatMap((lesson) => decided.filter((row) => row.calendarLessonId === lesson.id).map((row) => [lesson, row] as const))) {
        if (r.chance(0.15)) {
          const pupil = await owner.user.findFirst({ where: { schoolId: S, role: 'STUDENT', studentGroupId: lesson.studentGroupId }, orderBy: { email: 'asc' } });
          if (pupil) await owner.attendanceRecord.create({ data: { schoolId: S, calendarLessonId: lesson.id, studentId: pupil.id, status: 'PRESENT' } }).catch(() => undefined);
        }
        // A pass decided before passes kept their teachers (publication/held-passes.ts): an Ångra that puts a vikarie back writes what it keeps before the teachers' rows.
        if (r.chance(0.25)) await owner.$executeRaw`UPDATE "CalendarLessons" SET "teachersWhenLeft" = NULL, "updatedAt" = now() WHERE "id" = ${lesson.id}::uuid`;
        const removed = (decision.removedTeachers as Array<{ teacherId: string }>)[0];
        if (removed && r.chance(clashes)) {
          const other = await owner.calendarLesson.create({
            data: { schoolId: S, subjectId: lesson.subjectId, studentGroupId: r.pick(groups).id, date: lesson.date, startsAt: lesson.startsAt, endsAt: lesson.endsAt, status: 'SCHEDULED' },
          });
          await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: other.id, teacherId: removed.teacherId, role: 'LEAD' } });
        }
        if (lesson.masterLessonId && r.chance(0.35)) {
          const teacherId = r.pick(world.teachers);
          await owner.masterLesson.update({ where: { id: lesson.masterLessonId }, data: { teacherId, coTeacherId: null } }).catch(() => undefined);
          if (r.chance(0.5)) published.set(lesson.masterLessonId, teacherId);
        }
      }
      await publishedAgain(owner, world, published);
    } finally {
      await owner.$disconnect();
    }
  }

  const taken = { worlds: 0, utkast: 0, utkastHeld: 0, items: 0, done: 0, held: 0, both: 0, reinstated: 0, refused: new Map<string, number>(), kinds: new Map<string, number>() };

  /** The board's rows in an order a seed gives again: it lists the lessons of one hour in the order of their ids, which are random. By time, class and who is away. */
  async function placesOf(database: string, world: World) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const lessons = await owner.calendarLesson.findMany({ where: { schoolId: world.S }, select: { id: true, startsAt: true, studentGroup: { select: { name: true } } } });
      const at = new Map(lessons.map((lesson) => [lesson.id, `${lesson.startsAt.toISOString()} ${lesson.studentGroup.name}`]));
      const who = new Map([...world.absences].map(([userId, absenceId]) => [absenceId, String(world.teachers.indexOf(userId)).padStart(2, '0')]));
      const place = (item: { lessonId: string; absenceId: string | null }) => `${at.get(item.lessonId)} ${who.get(item.absenceId ?? '')}`;
      return (a: { lessonId: string; absenceId: string | null }, b: { lessonId: string; absenceId: string | null }) => place(a).localeCompare(place(b));
    } finally {
      await owner.$disconnect();
    }
  }

  /** One day decided row by row, in every way, and then taken back with one bulk of Ångra. */
  async function undoWorld(seed: number): Promise<void> {
    const r = rng(seed * 17 + 3);
    await clone('probe_fd_w', TEMPLATE);
    // Nobody teaches two lessons at once to begin with: an Ångra is refused where a teacher it puts back has another lesson then, and most days shall go through.
    const w = await build('probe_fd_w', r, { lessonsPerClass: [3, 5], classCount: r.int(4, 8), apart: true });
    await forBoard('probe_fd_w', w, r);
    await withMasters('probe_fd_w', w, r);
    // Every third day is a Utkast school's.
    const utkast = seed % 3 === 0;
    if (utkast) await asUtkast('probe_fd_w', w);
    const inOrder = await placesOf('probe_fd_w', w);
    const mine = await services('probe_fd_w', 'branch');
    try {
      const open = (await mine.cover.board(DAY, DAY, w.admin)).items.filter((item) => item.status === 'OPEN').sort(inOrder);
      for (const item of open) {
        if (!r.chance(0.85)) continue;
        const free = w.teachers.filter((t) => !w.absences.has(t) && !item.teachers.some((x) => x.teacherId === t));
        const kind = r.pick(['SUBSTITUTE', 'SUBSTITUTE', 'CANCELLED', 'SUPERVISED_STUDY', item.teachers.length > 1 ? 'CO_TEACHER' : 'SUBSTITUTE'] as const);
        // A refused one (the vikarie is booked, say) leaves the pair open.
        await mine.cover.decide(item.lessonId, { absenceId: item.absenceId, kind, ...(kind === 'SUBSTITUTE' && free.length > 0 ? { substituteId: r.pick(free) } : {}), expected: 'OPEN' }, w.admin).catch(() => undefined);
      }
    } finally {
      await mine.close();
    }
    // Every tenth day somebody who was taken off has got another lesson since: the refusal, compared like everything else.
    await sinceDecided('probe_fd_w', w, r, seed % 10 === 0 ? 0.2 : 0);
    const reader = await services('probe_fd_w', 'branch');
    const decided = (await reader.cover.board(DAY, DAY, w.admin)).items.filter((item) => item.decision !== null && item.absenceId !== null).sort(inOrder);
    await reader.close();
    if (decided.length === 0) return;
    const all = decided.map((item) => ({ lessonId: item.lessonId, absenceId: item.absenceId, expected: item.status as BoardItemRef['expected'] }));
    let items = r.chance(0.6) ? all : r.some(all, r.int(1, all.length));
    // Now and then one that has no decision: refused at the same row, with nothing written.
    if (r.chance(0.08)) items = [...items, { lessonId: items[0]!.lessonId, absenceId: randomUUID(), expected: 'HANDLED' }];
    await clone('probe_fd_a', 'probe_fd_w');
    await clone('probe_fd_b', 'probe_fd_w');
    const before = await snapshot('probe_fd_w', w.S);
    const known = new Set<string>();
    for (const rows of before.values()) strings(rows, known);
    const facit = await services('probe_fd_a', 'facit');
    const branch = await services('probe_fd_b', 'branch');
    try {
      const a = await bulked(facit, w.admin, 'UNDO', items);
      const b = await bulked(branch, w.admin, 'UNDO', items);
      assert.deepEqual(settle(b.outcome, known), settle(a.outcome, known), 'outcome');
      assert.deepEqual(settle(b.effects, known), settle(a.effects, known), 'effects');
      const after = await snapshot('probe_fd_b', w.S);
      compareTables(before, await snapshot('probe_fd_a', w.S), after);
      taken.worlds += 1;
      if (utkast) taken.utkast += 1;
      taken.items += items.length;
      for (const item of decided) taken.kinds.set(item.decision!, (taken.kinds.get(item.decision!) ?? 0) + 1);
      if ('status' in a.outcome) {
        const code = String((a.outcome.body as { code?: string }).code ?? a.outcome.status);
        taken.refused.set(code, (taken.refused.get(code) ?? 0) + 1);
        return;
      }
      taken.done += 1;
      taken.both += items.length - new Set(items.map((item) => item.lessonId)).size;
      const lessons = before.get('CalendarLessons')!;
      const undone = new Set(items.map((item) => item.lessonId));
      const held = lessons.filter((row) => undone.has(String(row['id'])) && row['teachersWhenLeft'] !== null).length;
      taken.held += held;
      if (utkast) taken.utkastHeld += held;
      taken.reinstated += lessons.filter((row) => row['status'] === 'CANCELLED').length - after.get('CalendarLessons')!.filter((row) => row['status'] === 'CANCELLED').length;
    } catch (error) {
      throw new Error(`seed ${seed} (${items.length} rows of ${decided.length}): ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await facit.close();
      await branch.close();
    }
  }

  /** `count` lessons over the five days, each with a teacher who is away the week, and a class with pupils and guardians. */
  async function boardWeek(database: string, count: number) {
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, database)) });
    try {
      const school = await owner.school.create({ data: { name: 'probe-fordela-dagen', slug: 'probe-fordela-dagen-board', timezone: TZ } });
      const S = school.id;
      let n = 0;
      const person = (role: 'SCHOOL_ADMIN' | 'TEACHER' | 'STUDENT' | 'GUARDIAN', extra: Record<string, unknown> = {}) => {
        n += 1;
        return owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: `B${n}`, lastName: 'Dag', email: `b${n}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}), ...extra } });
      };
      const admin = await person('SCHOOL_ADMIN');
      const year = await owner.academicYear.create({ data: { schoolId: S, name: 'probe-fd-n', startDate: new Date('2096-08-13'), endDate: new Date('2097-06-10'), gradeNumbering: 'NIOARIG', isActive: true } });
      const subject = await owner.subject.create({ data: { schoolId: S, name: 'Matematik' } });
      const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: '7A', kind: 'CLASS', gradeLevel: 7 } });
      for (let i = 0; i < 3; i += 1) {
        const pupil = await person('STUDENT', { studentGroupId: group.id });
        await owner.guardianStudent.create({ data: { schoolId: S, guardianId: (await person('GUARDIAN')).id, studentId: pupil.id } });
      }
      const teachers: string[] = [];
      for (let i = 0; i < 10; i += 1) teachers.push((await person('TEACHER')).id);
      // No teacher in two lessons at once: an Ångra puts each back.
      const lessons = Array.from({ length: count }, (_, i) => ({ id: randomUUID(), day: WEEK[i % 5]!, hour: 8 + (Math.floor(i / 5) % 8), teacherId: teachers[(i + Math.floor(i / 40)) % 10]! }));
      await owner.calendarLesson.createMany({
        data: lessons.map((lesson) => ({ id: lesson.id, schoolId: S, subjectId: subject.id, studentGroupId: group.id, date: new Date(`${lesson.day}T00:00:00.000Z`), startsAt: at(lesson.hour, 0, lesson.day), endsAt: at(lesson.hour + 1, 0, lesson.day), status: 'SCHEDULED' as const })),
      });
      await owner.calendarLessonTeacher.createMany({ data: lessons.map((lesson) => ({ schoolId: S, calendarLessonId: lesson.id, teacherId: lesson.teacherId, role: 'LEAD' as const })) });
      const absences = new Map<string, string>();
      for (const userId of teachers) absences.set(userId, (await owner.teacherAbsence.create({ data: { schoolId: S, userId, startsAt: at(1), endsAt: at(23, 0, WEEK[4]), wholeDays: false, status: 'ACTIVE' } })).id);
      await owner.$executeRawUnsafe('ANALYZE');
      const principal: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      return { admin: principal, items: lessons.map((lesson) => ({ lessonId: lesson.id, absenceId: absences.get(lesson.teacherId)!, expected: 'OPEN' as const })) };
    } finally {
      await owner.$disconnect();
    }
  }

  /** A few lessons on DAY with teachers who are away, for the Ångra of rows that share teachers (fd-r). Left in probe_fd_w with nobody connected. */
  async function sharedTeachers(
    arrange: (school: {
      owner: PrismaClient;
      S: string;
      lesson: (teacherIds: string[], hour: number, day?: string) => Promise<string>;
      away: (userId: string, lastDay?: string) => Promise<string>;
      decide: (lessonId: string, absenceId: string, kind: 'CANCELLED' | 'SUPERVISED_STUDY' | 'CO_TEACHER' | 'SUBSTITUTE', substituteId?: string) => Promise<void>;
      teachers: string[];
      master: (lessonId: string, teacherId: string, hour: number, coTeacherId?: string) => Promise<void>;
      /** The old substitution, which takes every teacher off the lesson (PATCH :id/substitute). */
      substitute: (lessonId: string, substituteId: string) => Promise<void>;
      remove: (userId: string) => Promise<void>;
    }) => Promise<Array<{ lessonId: string; absenceId: string }>>,
  ) {
    await clone('probe_fd_w', TEMPLATE);
    const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
    const school = await owner.school.create({ data: { name: 'probe-fordela-dagen', slug: 'probe-fordela-dagen', timezone: TZ } });
    const S = school.id;
    let n = 0;
    const person = (role: 'SCHOOL_ADMIN' | 'TEACHER') => {
      n += 1;
      return owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: `R${n}`, lastName: 'Dag', email: `r${n}@probe.example.com`, ...(role === 'SCHOOL_ADMIN' ? { adminProfile: 'FULL' as const } : {}) } });
    };
    const adminRow = await person('SCHOOL_ADMIN');
    const admin: AuthenticatedUser = { authId: adminRow.authId!, userId: adminRow.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    const year = await owner.academicYear.create({ data: { schoolId: S, name: 'probe-fd-r', startDate: new Date('2096-08-13'), endDate: new Date('2097-06-10'), gradeNumbering: 'NIOARIG', isActive: true } });
    const subject = await owner.subject.create({ data: { schoolId: S, name: 'Matematik' } });
    const group = await owner.studentGroup.create({ data: { schoolId: S, academicYearId: year.id, name: '7A', kind: 'CLASS', gradeLevel: 7 } });
    const teachers: string[] = [];
    for (let i = 0; i < 5; i += 1) teachers.push((await person('TEACHER')).id);
    const withBranch = async (body: (on: Services) => Promise<unknown>) => {
      const on = await services('probe_fd_w', 'branch');
      try {
        await body(on);
      } finally {
        await on.close();
      }
    };
    const items = await arrange({
      owner,
      S,
      teachers,
      lesson: async (teacherIds, hour, day = DAY) => {
        const row = await owner.calendarLesson.create({ data: { schoolId: S, subjectId: subject.id, studentGroupId: group.id, date: new Date(`${day}T00:00:00.000Z`), startsAt: at(hour, 0, day), endsAt: at(hour + 1, 0, day), status: 'SCHEDULED' } });
        for (const [i, teacherId] of teacherIds.entries()) await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: row.id, teacherId, role: i === 0 ? 'LEAD' : 'ASSISTANT' } });
        return row.id;
      },
      away: async (userId, lastDay = DAY) => (await owner.teacherAbsence.create({ data: { schoolId: S, userId, startsAt: at(1), endsAt: at(23, 0, lastDay), wholeDays: false, status: 'ACTIVE' } })).id,
      decide: (lessonId, absenceId, kind, substituteId) => withBranch((on) => on.cover.decide(lessonId, { absenceId, kind, ...(substituteId ? { substituteId } : {}), expected: 'OPEN' } as never, admin).then(() => undefined)),
      master: async (lessonId, teacherId, hour, coTeacherId) => {
        const row = await owner.masterLesson.create({ data: { schoolId: S, academicYearId: year.id, subjectId: subject.id, studentGroupId: group.id, teacherId, dayOfWeek: 1, startTime: clock(hh(hour)), endTime: clock(hh(hour + 1)), ...(coTeacherId ? { coTeacherId } : {}) } });
        await owner.calendarLesson.update({ where: { id: lessonId }, data: { masterLessonId: row.id } });
      },
      substitute: (lessonId, substituteId) => withBranch((on) => on.lessons.assignSubstitute(lessonId, { teacherId: substituteId } as never, admin)),
      remove: (userId) => withBranch((on) => new UsersService(on.api, { deleteUser: async () => undefined } as never, { notifyUsers: async () => 0 } as never).remove(userId, admin)),
    });
    await owner.$disconnect();
    return { S, admin, items, teachers };
  }

  /** The press in the order given, in bulk against one Ångra at a time: the same answer and the same rows. */
  async function undoneAlike(world: Awaited<ReturnType<typeof sharedTeachers>>, items: Array<{ lessonId: string; absenceId: string }>, label: string) {
    await clone('probe_fd_a', 'probe_fd_w');
    await clone('probe_fd_b', 'probe_fd_w');
    const before = await snapshot('probe_fd_w', world.S);
    const known = new Set<string>();
    for (const rows of before.values()) strings(rows, known);
    const facit = await services('probe_fd_a', 'facit');
    const branch = await services('probe_fd_b', 'branch');
    try {
      const body = items.map((item) => ({ ...item, expected: 'HANDLED' as const }));
      const a = await bulked(facit, world.admin, 'UNDO', body);
      const b = await bulked(branch, world.admin, 'UNDO', body);
      assert.deepEqual(settle(b.outcome, known), settle(a.outcome, known), `${label}: outcome`);
      assert.deepEqual(settle(b.effects, known), settle(a.effects, known), `${label}: effects`);
      compareTables(before, await snapshot('probe_fd_a', world.S), await snapshot('probe_fd_b', world.S));
      return a.outcome;
    } finally {
      await facit.close();
      await branch.close();
    }
  }

  let failures = 0;
  // By hand, ONLY=fd-a runs the checks whose label starts so (a mutant run).
  const only = process.env['ONLY'];
  const check = async (label: string, body: () => Promise<void>) => {
    if (only && !label.startsWith(`(${only}`)) return;
    try {
      await body();
      console.log(`ok   ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  };
  try {
    await check(`(fd-a, fd-b) ${WORLDS} slumpade världar (${OLD_TREE ? 'mot main:s egna tjänster' : 'mot ett beslut i taget'})`, async () => {
      for (let seed = SEED; seed < SEED + WORLDS; seed += 1) await world(seed, { lessonsPerClass: [3, 5], classCount: rng(seed * 31).int(4, 8) });
      console.log(
        `     ${totals.worlds} världar, ${totals.items} förslag: ${totals.done} tillämpade (${totals.warnings} varningar ${JSON.stringify(Object.fromEntries(totals.codes))}, ${totals.closed} stängda förfrågningar, ${totals.stale} förslag på en lektion med ett inaktuellt beslut, ${totals.pressedAgain} omtryckta), nekade ${JSON.stringify(Object.fromEntries(totals.refused))}; ändringar ${JSON.stringify(Object.fromEntries(totals.changes))}`,
      );
      if (WORLDS >= 10) assert.ok(totals.done > 0 && totals.refused.size > 0, 'both applies and refusals');
      if (WORLDS >= 20) assert.ok(totals.stale > 0 && totals.closed > 0 && totals.warnings > 0, 'stale decisions, open questions and warnings among them');
    });

    await check(`(fd-d) inget dödläge med den som rör samma rader, före, efter och mitt i skrivningen${OLD_TREE ? ' (main:s tjänst likaså)' : ''}`, async () => {
      // A world with an open question on one of the proposed pairs and a decision somebody else made.
      let w: World | null = null;
      let plan: { items: Item[]; basis: string } | null = null;
      let absence = '';
      const owner0Absences = async (built: World) => {
        const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
        try {
          return await owner.teacherAbsence.findMany({ where: { schoolId: built.S, status: 'ACTIVE' }, select: { id: true, userId: true } });
        } finally {
          await owner.$disconnect();
        }
      };
      for (let seed = 9000 + SEED; plan === null && seed < 9100 + SEED; seed += 1) {
        await clone('probe_fd_w', TEMPLATE);
        const built = await build('probe_fd_w', rng(seed), { lessonsPerClass: [4, 5], classCount: 8 });
        const mine = await services('probe_fd_w', 'branch');
        const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
        const proposal = await mine.suggestions.proposal(DAY, [], built.admin);
        const items = proposal.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
        const asked = await owner.coverRequestLesson.count({ where: { open: true, OR: items.map((i) => ({ absenceId: i.absenceId, calendarLessonId: i.lessonId })) } });
        const decided = await owner.teacherAbsenceCover.count({ where: { schoolId: built.S, decidedByUserId: built.other.userId } });
        // A teacher nobody proposes and who is not away, for the single assignment.
        const gone = (await owner.teacherAbsence.findMany({ where: { schoolId: built.S }, select: { userId: true } })).map((row) => row.userId);
        const free = await owner.user.findFirst({ where: { schoolId: built.S, role: 'TEACHER', id: { notIn: [...items.map((i) => i.userId), ...gone] } }, select: { id: true } });
        await owner.$disconnect();
        await mine.close();
        // An absence on an item whose own teacher is nobody's proposed vikarie. (Withdrawing the absence of a proposed vikarie used to deadlock with the apply; since #743 the writers
        // take that teacher's lock first too, and (fd-g) runs it.)
        const clear = (await owner0Absences(built)).filter((a) => items.some((i) => i.absenceId === a.id) && !items.some((i) => i.userId === a.userId));
        if (items.length >= 6 && asked > 0 && decided > 0 && free && clear.length > 0) {
          w = built;
          plan = { items, basis: proposal.basis };
          absence = clear[0]!.id;
        }
      }
      assert.ok(w && plan, 'no world with a question and a decision');
      const owner0 = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
      const ids = plan.items.map((i) => i.lessonId).sort();
      const middle = ids[Math.floor(ids.length / 2)]!;
      const question = (await owner0.coverRequestLesson.findFirstOrThrow({ where: { open: true, OR: plan.items.map((i) => ({ absenceId: i.absenceId, calendarLessonId: i.lessonId })) } })).requestId;
      const substitute = plan.items[Math.floor(plan.items.length / 2)]!.userId;
      const decider = w.other.userId!;
      const away = (await owner0.teacherAbsence.findMany({ where: { schoolId: w.S }, select: { userId: true } })).map((row) => row.userId);
      const spare = (await owner0.user.findFirstOrThrow({ where: { schoolId: w.S, role: 'TEACHER', id: { notIn: [...plan.items.map((i) => i.userId), ...away] } } })).id;
      await owner0.$disconnect();

      const partners: Array<[string, (on: Services, sql: (text: string) => Promise<unknown>) => Promise<unknown>]> = [
        ['vikarien tas bort', (_on, sql) => sql(`DELETE FROM "Users" WHERE "id" = '${substitute}'`)],
        ['den som beslutat tas bort', (_on, sql) => sql(`DELETE FROM "Users" WHERE "id" = '${decider}'`)],
        ['frånvaron tas bort', (_on, sql) => sql(`DELETE FROM "TeacherAbsences" WHERE "id" = '${absence}'`)],
        ['frånvaron tas tillbaka', (on) => on.absences.withdraw(absence, true, w!.other)],
        ['en enskild tilldelning', (on) => on.lessons.assignSubstitute(plan!.items[1]!.lessonId, { teacherId: spare }, w!.other)],
        ['en bulk på samma lektioner', (on) => on.cover.bulk({ action: 'CANCELLED', items: plan!.items.slice(0, 4).map((i) => ({ lessonId: i.lessonId, absenceId: i.absenceId, expected: 'OPEN' })) } as never, w!.other)],
        ['samma tillämpning en gång till', (on) => on.suggestions.apply(DAY, { basis: plan!.basis, items: plan!.items } as never, w!.admin)],
        ['frånvaro anmäls för en vikarie', (on) => on.absences.create({ userId: substitute, from: DAY, to: DAY } as never, w!.other)],
        [
          'en publicering',
          (on) =>
            on.api.withRls(w!.other, async (tx) => {
              await on.publication(tx, w!.S);
              await tx.calendarLesson.updateMany({ where: { date: new Date(`${DAY}T00:00:00.000Z`) }, data: { note: 'publicerad' } });
            }),
        ],
      ];
      const schedules = [
        ['partnern först', 'lesson', 'partner'],
        ['tillämpningen först', 'lesson', 'apply'],
        ['efter lärarraderna', 'question', 'apply'],
      ] as const;
      const outcomes: string[] = [];
      for (const which of OLD_TREE ? (['branch', 'facit'] as const) : (['branch'] as const)) {
        for (const [name, partner] of partners) {
          for (const [schedule, point, first] of schedules) {
            await clone('probe_fd_a', 'probe_fd_w');
            const on = await services('probe_fd_a', which);
            const holder = new Client({ connectionString: urlOf(ownerUrl, 'probe_fd_a') });
            await holder.connect();
            const other = new Client({ connectionString: urlOf(ownerUrl, 'probe_fd_a') });
            await other.connect();
            const watch = new Client({ connectionString: urlOf(ownerUrl, 'postgres') });
            await watch.connect();
            try {
              await holder.query('BEGIN');
              await holder.query(
                point === 'lesson' ? `SELECT 1 FROM "CalendarLessons" WHERE "id" = '${middle}' FOR UPDATE` : `SELECT 1 FROM "CoverRequests" WHERE "id" = '${question}' FOR UPDATE`,
              );
              const waiting = async () => Number((await watch.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = 'probe_fd_a' AND wait_event_type = 'Lock'`)).rows[0].n);
              const settled = (promise: Promise<unknown>) => {
                const state = { done: false, said: promise.then(
                  () => 'går',
                  (error: unknown) => {
                    const refusal = error as { getResponse?: () => { code?: string }; code?: string };
                    const code = refusal.getResponse?.().code ?? refusal.code ?? '';
                    return /deadlock|40P01|P2034|write conflict|WRITE_CONFLICT/i.test(`${String(error)} ${code}`) ? 'DÖDLÄGE' : refusal.getResponse ? `nekad ${code}` : `FEL ${String(error).replace(/\s+/g, ' ').slice(-160)}`;
                  },
                ) };
                void state.said.then(() => (state.done = true));
                return state;
              };
              /** Until the run has ended or one more backend of the database waits for a lock. */
              const caught = async (state: { done: boolean }, atLeast: number) => {
                for (let i = 0; i < 400 && !state.done; i += 1) {
                  if ((await waiting()) >= atLeast) return;
                  await new Promise((done) => setTimeout(done, 25));
                }
              };
              const applying = () => on.suggestions.apply(DAY, { basis: plan!.basis, items: plan!.items } as never, w!.admin);
              const partnering = () => partner(on, (text) => other.query(text));
              const one = settled(first === 'apply' ? applying() : partnering());
              await caught(one, 1);
              const before = await waiting();
              const two = settled(first === 'apply' ? partnering() : applying());
              await caught(two, before + 1);
              await holder.query('COMMIT');
              const [a, b] = await Promise.all([one.said, two.said]);
              const [applied, partnered] = first === 'apply' ? [a, b] : [b, a];
              // What must hold afterwards, whoever went first: no decision left on a withdrawn absence, and no vikarie on a lesson while away.
              const broken = (
                await other.query(
                  `SELECT (SELECT count(*) FROM "TeacherAbsenceCovers" c JOIN "TeacherAbsences" a ON a."id" = c."absenceId" WHERE c."schoolId" = '${w!.S}' AND a."status" <> 'ACTIVE')::int AS "withdrawn",
                          (SELECT count(*) FROM "CalendarLessonTeachers" t JOIN "CalendarLessons" l ON l."id" = t."calendarLessonId"
                             JOIN "TeacherAbsences" a ON a."userId" = t."teacherId" AND a."status" = 'ACTIVE' AND a."startsAt" < l."endsAt" AND a."endsAt" > l."startsAt"
                            WHERE t."schoolId" = '${w!.S}' AND t."role" = 'SUBSTITUTE' AND l."date" = '${DAY}')::int AS "away"`,
                )
              ).rows[0] as { withdrawn: number; away: number };
              outcomes.push(`${which === 'branch' ? 'grenen' : 'main'}, ${name}, ${schedule}: tillämpningen ${applied}, partnern ${partnered}; beslut på tillbakadragen frånvaro ${broken.withdrawn}, vikarie som är borta ${broken.away}`);
            } finally {
              await holder.end().catch(() => undefined);
              await other.end().catch(() => undefined);
              await watch.end().catch(() => undefined);
              await on.close();
            }
          }
        }
      }
      for (const line of outcomes) console.log(`     ${line}`);
      // The branch: no deadlock and nothing unexpected. A withdrawal that reads the decisions before the apply commits and commits after it can
      // leave decisions on a withdrawn absence, as on main; the branch never leaves more than main does in the same schedule.
      assert.deepEqual(outcomes.filter((line) => line.startsWith('grenen') && /DÖDLÄGE|FEL/.test(line)), []);
      const left = (line: string) => Number(/frånvaro (\d+),/.exec(line)![1]);
      const mains = new Map(outcomes.filter((line) => line.startsWith('main')).map((line) => [line.slice('main'.length, line.indexOf(':')), left(line)]));
      for (const line of outcomes.filter((entry) => entry.startsWith('grenen') && mains.size > 0)) {
        assert.ok(left(line) <= mains.get(line.slice('grenen'.length, line.indexOf(':')))!, `more left than main: ${line}`);
      }
    });

    await check('(fd-f) den frånvarande tas bort, och dess frånvaro raderas, mellan två beslut som tillämpningen skriver: inget dödläge, borttagningen väntar', async () => {
      const outcomes: string[] = [];
      for (const [partner, statement] of [
        ['den frånvarande tas bort', (who: { y: string }) => `DELETE FROM "Users" WHERE "id" = '${who.y}'`],
        ['dess frånvaro raderas', (who: { absY: string }) => `DELETE FROM "TeacherAbsences" WHERE "id" = '${who.absY}'`],
      ] as const) {
        const w = await smallWorld('probe_fd_a');
        const on = await services('probe_fd_a', 'branch');
        const holder = new Client({ connectionString: urlOf(ownerUrl, 'probe_fd_a') });
        const other = new Client({ connectionString: urlOf(ownerUrl, 'probe_fd_a') });
        const watch = new Client({ connectionString: urlOf(ownerUrl, 'postgres') });
        await Promise.all([holder.connect(), other.connect(), watch.connect()]);
        try {
          const basis = (await on.suggestions.proposal(DAY, [], w.admin)).basis;
          await holder.query('BEGIN');
          await holder.query(`SELECT 1 FROM "CoverRequests" WHERE "id" = '${w.q2}' FOR UPDATE`);
          const waiting = async () => Number((await watch.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = 'probe_fd_a' AND wait_event_type = 'Lock'`)).rows[0].n);
          const said = (promise: Promise<unknown>) =>
            promise.then(
              () => 'går',
              (error: unknown) => {
                const refusal = error as { getResponse?: () => { code?: string }; code?: string };
                const code = refusal.getResponse?.().code ?? refusal.code ?? '';
                return /deadlock|40P01|P2034|write conflict|WRITE_CONFLICT/i.test(`${String(error)} ${code}`) ? 'DÖDLÄGE' : refusal.getResponse ? `nekad ${code}` : `FEL ${String(error).replace(/\s+/g, ' ').slice(-160)}`;
              },
            );
          const until = async (n: number) => {
            for (let i = 0; i < 400; i += 1) {
              if ((await waiting()) >= n) return;
              await new Promise((done) => setTimeout(done, 25));
            }
            assert.fail(`nobody came to wait (${n})`);
          };
          const applying = said(on.suggestions.apply(DAY, { basis, items: w.items } as never, w.admin));
          await until(1);
          const deleting = said(other.query(statement(w)));
          await until(2);
          await holder.query('COMMIT');
          const [applied, deleted] = await Promise.all([applying, deleting]);
          outcomes.push(`${partner}: tillämpningen ${applied}, borttagningen ${deleted}`);
        } finally {
          await Promise.all([holder.end(), other.end(), watch.end()].map((closing) => closing.catch(() => undefined)));
          await on.close();
        }
      }
      for (const line of outcomes) console.log(`     ${line}`);
      assert.deepEqual(outcomes.filter((line) => /DÖDLÄGE|FEL/.test(line)), []);
    });

    await check('(fd-g) den riktiga borttagningen (personlåset först) och ett återkallande mot ångra, Flera på en gång, tillämpningen, en tilldelning och ett ja: inget dödläge, inget oöversatt fel', async () => {
      type World = Awaited<ReturnType<typeof pairsWorld>>;
      type On = Services & { users: UsersService; requests: CoverRequestsService; moves: DayMoveService };
      const decide = (on: On, w: World) => on.cover.decide(w.l1, { absenceId: w.absX, kind: 'SUBSTITUTE', substituteId: w.s1, expected: 'OPEN' } as never, w.admin);
      const applyTwo = async (on: On, w: World, items: Item[]) => on.suggestions.apply(DAY, { basis: (await on.suggestions.proposal(DAY, [], w.admin)).basis, items } as never, w.admin);
      const undoBulk = (on: On, w: World, lessonId: string, expected: 'COVERED' | 'HANDLED') => on.cover.bulk({ action: 'UNDO', items: [{ lessonId, absenceId: w.absX, expected }] } as never, w.admin);
      const move = async (on: On, w: World) => {
        const to = { date: DAY, startTime: '15:00', endTime: '16:00', roomId: null };
        const { version } = await on.moves.preview(w.l1, to, w.admin);
        return on.moves.move(w.l1, { ...to, version }, w.admin);
      };
      /** The 09 lesson decided, which ends its question, and a new question about it: what a colleague's yes meets an Ångra of the decision with. */
      const decideAndAsk = async (on: On, w: World) => {
        await on.cover.decide(w.l2, { absenceId: w.absX, kind: 'SUPERVISED_STUDY', expected: 'OPEN' } as never, w.admin);
        const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_a')) });
        try {
          const schoolId = w.admin.schoolId!;
          const request = await owner.coverRequest.create({ data: { schoolId, requestedByUserId: w.admin.userId!, expiresAt: new Date(Date.now() + 86_400_000) } });
          await owner.coverRequestLesson.create({ data: { schoolId, requestId: request.id, absenceId: w.absX, calendarLessonId: w.l2 } });
          await owner.coverRequestRecipient.create({ data: { schoolId, requestId: request.id, userId: w.s2 } });
          w.question = request.id;
        } finally {
          await owner.$disconnect();
        }
      };
      /** The writer, the one that crosses it, and (for a real removal) whether it can also go first. */
      const pairs: Array<{ name: string; before?: (on: On, w: World) => Promise<unknown>; write: (on: On, w: World) => Promise<unknown>; other: (on: On, w: World) => Promise<unknown>; removal: boolean }> = [
        { name: 'ångra mot borttagningen av den frånvarande', before: decide, write: (on, w) => on.cover.undo(w.l1, w.absX, w.admin), other: (on, w) => on.users.remove(w.x, w.admin), removal: true },
        { name: 'Flera på en gång (ångra) mot borttagningen av den frånvarande', before: decide, write: (on, w) => on.cover.bulk({ action: 'UNDO', items: [{ lessonId: w.l1, absenceId: w.absX, expected: 'COVERED' }] } as never, w.admin), other: (on, w) => on.users.remove(w.x, w.admin), removal: true },
        {
          name: 'tillämpningen med en delvis frånvarande vikarie mot borttagningen av hen',
          write: (on, w) => applyTwo(on, w, [{ lessonId: w.l1, absenceId: w.absX, userId: w.s1 }, { lessonId: w.l5, absenceId: w.absX, userId: w.s4 }]),
          other: (on, w) => on.users.remove(w.s4, w.admin),
          removal: true,
        },
        {
          name: 'tillämpningen mot återkallandet av den föreslagna vikariens frånvaro',
          before: (on, w) => on.cover.decide(w.l6, { absenceId: w.absS4, kind: 'SUPERVISED_STUDY', expected: 'OPEN' } as never, w.admin),
          write: (on, w) => applyTwo(on, w, [{ lessonId: w.l6, absenceId: w.absQ, userId: w.s1 }, { lessonId: w.l5, absenceId: w.absX, userId: w.s4 }]),
          other: (on, w) => on.absences.withdraw(w.absS4, true, w.admin),
          removal: false,
        },
        { name: 'en tilldelning mot borttagningen av vikarien', write: (on, w) => on.lessons.assignSubstitute(w.l1, { teacherId: w.s1 } as never, w.admin), other: (on, w) => on.users.remove(w.s1, w.admin), removal: true },
        { name: 'ett ja till en förfrågan mot borttagningen av den som svarar', write: (on, w) => on.requests.accept(w.question, w.colleague), other: (on, w) => on.users.remove(w.s2, w.admin), removal: true },
        // Ångra in bulk (G5e) against a move of the lesson within its day and against a colleague's yes, both ways round.
        { name: 'Flera på en gång (ångra) mot en flytt av lektionen för dagen', before: decide, write: (on, w) => undoBulk(on, w, w.l1, 'COVERED'), other: move, removal: false },
        { name: 'en flytt av lektionen för dagen mot Flera på en gång (ångra)', before: decide, write: move, other: (on, w) => undoBulk(on, w, w.l1, 'COVERED'), removal: false },
        { name: 'Flera på en gång (ångra) mot ett ja till en förfrågan', before: decideAndAsk, write: (on, w) => undoBulk(on, w, w.l2, 'HANDLED'), other: (on, w) => on.requests.accept(w.question, w.colleague), removal: false },
        { name: 'ett ja till en förfrågan mot Flera på en gång (ångra)', before: decideAndAsk, write: (on, w) => on.requests.accept(w.question, w.colleague), other: (on, w) => undoBulk(on, w, w.l2, 'HANDLED'), removal: false },
        // The withdrawal puts Z back on the lesson the assignment took them off; a decision puts Z in as a vikarie at 13. Both ways round (g743b MEDEL 1).
        {
          name: 'återkallandet som sätter tillbaka en medlärare mot att medläraren sätts in som vikarie',
          before: (on, w) => on.lessons.assignSubstitute(w.l8, { teacherId: w.s1 } as never, w.admin),
          write: (on, w) => on.absences.withdraw(w.absX, true, w.admin),
          other: (on, w) => on.cover.decide(w.l5, { absenceId: w.absX, kind: 'SUBSTITUTE', substituteId: w.z, expected: 'OPEN' } as never, w.admin),
          removal: false,
        },
        {
          name: 'en medlärare sätts in som vikarie mot återkallandet som sätter tillbaka hen',
          before: (on, w) => on.lessons.assignSubstitute(w.l8, { teacherId: w.s1 } as never, w.admin),
          write: (on, w) => on.cover.decide(w.l5, { absenceId: w.absX, kind: 'SUBSTITUTE', substituteId: w.z, expected: 'OPEN' } as never, w.admin),
          other: (on, w) => on.absences.withdraw(w.absX, true, w.admin),
          removal: false,
        },
      ];
      const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const query = prototype.query;
      // Where a run is held: the writer just after its first lesson lock (its people's rows and locks taken), or the removal just before it deletes the person's row (its lock taken).
      let hold: null | { at: 'lesson' | 'delete'; reached: () => void; release: Promise<void> } = null;
      let held: object | null = null;
      prototype.query = function (this: Client, ...args: unknown[]) {
        const text = String(typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text ?? '');
        if (held === this && hold) {
          const current = hold;
          hold = null;
          held = null;
          current.reached();
          return current.release.then(() => query.apply(this, args));
        }
        if (hold?.at === 'lesson' && held === null && /^SELECT 1 FROM "CalendarLessons" WHERE "id" = (\$1::uuid|ANY\(\$1::uuid\[\]\))[^]*FOR UPDATE/.test(text)) {
          held = this;
          return query.apply(this, args);
        }
        if (hold?.at === 'delete' && /^\s*DELETE FROM "public"\."Users"/.test(text)) {
          const current = hold;
          hold = null;
          current.reached();
          return current.release.then(() => query.apply(this, args));
        }
        return query.apply(this, args);
      };
      const watch = new Client({ connectionString: urlOf(ownerUrl, 'postgres') });
      await watch.connect();
      const outcomes: string[] = [];
      try {
        for (const pair of pairs) {
          for (const first of pair.removal ? (['writer', 'other'] as const) : (['writer'] as const)) {
            const w = await pairsWorld('probe_fd_a');
            const services_ = await services('probe_fd_a', 'branch');
            const users = new UsersService(services_.api, { deleteUser: async () => undefined } as never, { notifyUsers: async () => 0 } as never);
            const requests = new CoverRequestsService(services_.api, services_.cover, { notifyUsers: async () => 0 } as never, { notifyCoverBoardChanged: () => undefined, notifyLessonsChanged: async () => undefined, notifyLessonChanged: async () => undefined } as never);
            const silent = { notifyCoverBoardChanged: () => undefined, notifyLessonsChanged: async () => undefined, notifyLessonChanged: async () => undefined, notifyMasterTimetableChanged: () => undefined } as never;
            const notifications = new NotificationsService(services_.api, { wants: () => false, emailConfigured: () => false, enqueue: () => undefined } as never);
            const moves = new DayMoveService(services_.api, new MasterLessonsService(services_.api, silent, notifications), services_.lessons, notifications, silent);
            const on: On = { ...services_, users, requests, moves };
            try {
              await pair.before?.(on, w);
              const said = (promise: Promise<unknown>) =>
                promise.then(
                  () => 'går',
                  (error: unknown) => {
                    const refusal = error as { getResponse?: () => { code?: string }; code?: string };
                    const code = refusal.getResponse?.().code ?? refusal.code ?? '';
                    return /deadlock|40P01|P2034|write conflict|WRITE_CONFLICT/i.test(`${String(error)} ${code}`) ? 'DÖDLÄGE' : refusal.getResponse ? `nekad ${code}` : `FEL ${String(error).replace(/\s+/g, ' ').slice(-160)}`;
                  },
                );
              const waiting = async () => Number((await watch.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = 'probe_fd_a' AND wait_event_type = 'Lock'`)).rows[0].n);
              let release!: () => void;
              let reached!: () => void;
              const released = new Promise<void>((done) => (release = done));
              const paused = new Promise<'paused'>((done) => (reached = () => done('paused')));
              hold = { at: first === 'writer' ? 'lesson' : 'delete', reached, release: released };
              const one = said((first === 'writer' ? pair.write : pair.other)(on, w));
              assert.equal(await Promise.race([paused, one]), 'paused', `${pair.name}, ${first} först: det första ledet nådde aldrig sitt uppehåll`);
              const before = await waiting();
              const two = said((first === 'writer' ? pair.other : pair.write)(on, w));
              // The second comes to wait for the first: otherwise the two did not cross and the run shows nothing.
              let waited = false;
              for (let i = 0; i < 400 && !waited; i += 1) {
                waited = (await waiting()) > before;
                if (!waited) await new Promise((done) => setTimeout(done, 25));
              }
              release();
              const [a, b] = await Promise.all([one, two]);
              const [writer, other] = first === 'writer' ? [a, b] : [b, a];
              outcomes.push(`${pair.name}, ${first === 'writer' ? 'skrivningen' : 'motparten'} först: skrivningen ${writer}, motparten ${other}${waited ? '' : ' [MÖTTES INTE]'}`);
            } finally {
              hold = null;
              held = null;
              await on.close();
            }
          }
        }
      } finally {
        prototype.query = query;
        await watch.end().catch(() => undefined);
      }
      for (const line of outcomes) console.log(`     ${line}`);
      assert.deepEqual(outcomes.filter((line) => /DÖDLÄGE|FEL|MÖTTES INTE/.test(line)), []);
    });

    await check(`(fd-h) Vikarie till markerade: slumpade veckor mot tavlans beslut en rad i taget`, async () => {
      for (let seed = SEED; seed < SEED + Math.max(6, Math.ceil(WORLDS / 2)); seed += 1) await week(seed);
      // The case made to happen, whatever the random weeks did: a lesson ticked before another gives that one a warning it did not have.
      await capped();
      console.log(`     ${marked.dropped} rader urbockade av en tidigare rad`);
      console.log(`     ${marked.weeks} veckor (${marked.worlds} med kryss), ${marked.rows} rader, ${marked.written} skrivna i ${marked.applied} skrivningar över flera dagar ${marked.multiDate}, ${marked.warnings} varningar, ${marked.undone} ångrade, ${marked.gathered} veckobesked, nekade ${JSON.stringify(Object.fromEntries(marked.refused))}`);
      assert.ok(marked.applied > 0 && marked.refused.size > 0 && marked.warnings > 0 && marked.multiDate > 0 && marked.undone > 0, 'applies over several days, refusals, warnings and undos among them');
      assert.ok(marked.dropped > 0, 'a row unticked by an earlier one');
      assert.ok(marked.gathered > 0, 'a week told as one among them');
      assert.ok(marked.applied * 2 >= marked.weeks, `only ${marked.applied} of ${marked.weeks} weeks ended in a write`);
    });

    await check('(fd-i) Vikarie till markerade vid taket: transaktionens satser växer inte med raderna', async () => {
      // The notices are written in the decision's transaction (NOTICES_IN_THE_DECISION_MAX) and are counted with it, one insert for every 500 rows. What is counted is the decision's transaction.
      const counts: number[] = [];
      for (const perDay of [7, 12]) {
        await clone('probe_fd_w', TEMPLATE);
        const { admin, items, substituteId } = await fullWeek('probe_fd_w', perDay);
        const branch = await services('probe_fd_w', 'branch');
        try {
          // Every row ticked: what each would be warned about beside all those before it is what the write approves.
          const all = items.map((item) => ({ ...item, take: true, approved: [] as string[] }));
          let preview = await branch.substitutes!.preview({ substituteId, items: all }, admin);
          // A row that warns is unticked until its codes are sent; a row taken then counts for those after it, which may warn anew.
          for (let round = 0; round < items.length && preview.rows!.some((row) => !row.take && row.verdict === 'WARNING'); round += 1) {
            for (const item of all) {
              const row = preview.rows!.find((x) => x.lessonId === item.lessonId)!;
              if (!row.take) item.approved = row.warnings.map((warning) => warning.code);
            }
            preview = await branch.substitutes!.preview({ substituteId, items: all }, admin);
          }
          const body = all.map(({ lessonId, absenceId }) => {
            const row = preview.rows!.find((x) => x.lessonId === lessonId)!;
            assert.equal(row.take, true, `refused at ${items.length} rows: ${row.refusal?.code}`);
            return { lessonId, absenceId, take: true, fingerprint: row.fingerprint };
          });
          const { sent, answer } = await counted(() => branch.substitutes!.apply({ basis: preview.basis, substituteId, items: body }, admin));
          assert.deepEqual(answer.applied, items.length, `applied at ${items.length} rows`);
          counts.push(sent);
        } finally {
          await branch.close();
        }
      }
      console.log(`     35 rader: ${counts[0]} satser, 60 rader: ${counts[1]} satser (${((counts[1]! * 20) / 1000).toFixed(1)} s vid 20 ms per sats, transaktionen får 60 s)`);
      assert.ok(counts[1]! - counts[0]! <= 10, `${counts[1]! - counts[0]!} statements more for 25 rows more`);
      assert.ok(counts[1]! <= 200, `${counts[1]} statements at the cap`);
    });

    await check('(fd-j) Fördela veckan ger utan räkningen framåt samma rader som Fördela dagen en dag i taget, och med den går varje rad att skriva', async () => {
      const seen = { worlds: 0, rows: 0, unassigned: 0, carried: 0, away: 0, kept: 0, keptFromBefore: 0, moved: 0 };
      // The usual weeks, and then one more at a time until counting ahead has moved a row, fifty at the most. Most weeks move none, and which do is chance (the ids are
      // random), so the usual weeks together move none in some runs. What else is asked is asked of the same weeks.
      const usual = Math.max(8, Math.ceil(WORLDS / 2));
      let weeks = 0;
      while (weeks < usual || (seen.moved === 0 && weeks < 50)) await sameAsByDay(SEED + weeks++, seen);
      console.log(`     ${weeks} veckor körda, ${seen.worlds} med rader, ${seen.rows} rader, ${seen.unassigned} utan vikarie, ${seen.carried} rader som en tidigare dag avgjorde, ${seen.away} frånvarande som vikarie en annan dag, ${seen.kept} rader till någon med fler av gruppens lektioner, ${seen.keptFromBefore} av dem från en annan dag, ${seen.moved} rader som räkningen framåt gav någon annan`);
      assert.ok(seen.moved > 0, 'counting ahead moved a row');
      assert.ok(seen.rows > 100, `${seen.rows} rows`);
      assert.ok(seen.carried > 0, 'no week where an earlier day decided anything: the comparison proved nothing of what is carried');
      assert.ok(seen.away > 0, 'no week where somebody away one day covered another');
      assert.ok(seen.unassigned > 0, 'no row left without anybody');
      assert.ok(seen.keptFromBefore > 0, 'no row where another day’s lessons gave anybody the förtur: the comparison proved nothing of it');
    });

    await check('(fd-k) en dag med en vald rad som ändrats efter förslaget nekar hela veckan, med dagen, och ingenting skrivs', async () => {
      await clone('probe_fd_w', TEMPLATE);
      const w = await weekWorld('probe_fd_w', SEED);
      const branch = await services('probe_fd_w', 'branch');
      try {
        const proposal = await branch.suggestions.weekProposal(DAY, [], w.admin);
        const items = proposal.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
        // A lesson of the second day with a row, changed by somebody else after the proposal: the rows of the days before it are not written either.
        const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
        const moved = [...new Set(proposal.items.map((item) => item.date))].sort()[1]!;
        assert.ok(moved, 'rows on one day only: nothing before the day that moves');
        const lesson = await owner.calendarLesson.findFirstOrThrow({ where: { schoolId: w.S, date: new Date(`${moved}T00:00:00.000Z`) }, orderBy: { id: 'asc' } });
        await owner.calendarLesson.update({ where: { id: lesson.id }, data: { endsAt: new Date(lesson.endsAt.getTime() + 60_000) } });
        await owner.$disconnect();
        const before = await snapshot('probe_fd_w', w.S);
        await assert.rejects(
          branch.suggestions.applyWeek(DAY, { basis: proposal.basis, items }, w.admin),
          (error: { getResponse?: () => { code?: string; params?: { date?: string } } }) => {
            assert.deepEqual([error.getResponse?.().code, error.getResponse?.().params?.date], ['COVER_PROPOSAL_STALE', moved]);
            return true;
          },
        );
        const after = await snapshot('probe_fd_w', w.S);
        for (const table of before.keys()) assert.deepEqual(after.get(table), before.get(table), `the refused apply wrote ${table}`);
      } finally {
        await branch.close();
      }
    });

    await check(`(fd-l) Fördela veckan vid taket: ${WEEK_PROPOSAL_CAP} rader över fem dagar`, async () => {
      await clone('probe_fd_w', TEMPLATE);
      const w = await capWeek('probe_fd_w');
      const branch = await services('probe_fd_w', 'branch');
      try {
        let started = Date.now();
        const proposed = await counted(() => branch.suggestions.weekProposal(DAY, [], w.admin));
        const proposalMs = Date.now() - started;
        const proposal = proposed.answer;
        assert.equal(proposal.rows, WEEK_PROPOSAL_CAP);
        assert.equal(proposal.items.length, WEEK_PROPOSAL_CAP, `${proposal.unassigned.length} rows without anybody`);
        const items = proposal.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
        // The transaction that decides, and the whole call: the notices are written in the transaction when it has used no more than NOTICES_IN_THE_DECISION_BEFORE_MS, else after its commit.
        let committed = 0;
        let whole = 0;
        const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
        const query = prototype.query;
        prototype.query = function (this: Client, ...args: unknown[]) {
          const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string }).text;
          whole += 1;
          if (committed === 0 && /^COMMIT/i.test(String(text))) committed = Date.now();
          return query.apply(this, args);
        };
        started = Date.now();
        let written: { sent: number; answer: { applied: number } };
        try {
          written = await counted(() => branch.suggestions.applyWeek(DAY, { basis: proposal.basis, items }, w.admin));
        } finally {
          prototype.query = query;
        }
        const total = Date.now() - started;
        assert.equal(written.answer.applied, WEEK_PROPOSAL_CAP);
        console.log(
          `     förslaget: ${proposed.sent} satser, ${proposalMs} ms; skrivningen: ${written.sent} satser i beslutets transaktion, ${committed - started} ms till commit; hela anropet ${whole} satser, ${total} ms med beskeden`,
        );
        // The transaction has sixty seconds; with the network of a hosted database each statement costs more than here.
        assert.ok(written.sent <= 300, `${written.sent} statements in the deciding transaction`);
      } finally {
        await branch.close();
      }
    });

    await check('(fd-c) beslutets transaktion växer inte med lektionerna', async () => {
      const counts: Array<{ items: number; sent: number; notices: number }> = [];
      for (const classCount of [8, 24]) {
        await clone('probe_fd_w', TEMPLATE);
        const r = rng(7000 + SEED);
        const w = await build('probe_fd_w', r, { lessonsPerClass: [4, 5], classCount });
        const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
        // Spare teachers, so that every open lesson finds somebody and more than NOTICES_IN_THE_DECISION_MAX are decided.
        await owner.$executeRawUnsafe(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${w.S}',gen_random_uuid(),'TEACHER','Spar'||g,'Dag','spar'||g||'@probe.example.com',now() FROM generate_series(1,${classCount * 6}) g`);
        for (const teacherId of w.teachers) {
          if (!w.absences.has(teacherId)) {
            await owner.teacherAbsence.create({ data: { schoolId: w.S, userId: teacherId, startsAt: at(1), endsAt: at(23), wholeDays: true, status: 'ACTIVE' } });
          }
        }
        await owner.$disconnect();
        const branch = await services('probe_fd_w', 'branch');
        const proposal = await branch.suggestions.proposal(DAY, [], w.admin);
        const items = proposal.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
        assert.ok(items.length > 30, `${items.length} proposals`);
        const done = await applied(branch, w.admin, items, proposal.basis);
        assert.deepEqual((done.outcome as { answer: { applied: number } }).answer.applied, items.length);
        counts.push({ items: items.length, sent: done.inDecision! - done.notices, notices: done.notices });
        await branch.close();
      }
      console.log(`     ${counts.map((c) => `${c.items} förslag: ${c.sent} satser och ${c.notices} för beskeden`).join(', ')}`);
      assert.ok(counts.every((c) => c.sent <= 90), 'the decision grew');
      // The notices of up to NOTICES_IN_THE_DECISION_MAX lessons are written with the decision, together (NotificationsService.notifyMany): each kind of read and one insert per
      // chunk of rows, so a larger world adds a few chunks and no statement per lesson. Written one lesson at a time they would be more statements than lessons.
      assert.ok(counts.every((c) => c.notices > 0), 'the notices were not written with the decision');
      assert.ok(counts.every((c) => c.notices <= 45 && c.notices < c.items + 10), 'the notices grew with the lessons');
      assert.ok(counts[1]!.items > counts[0]!.items * 2, 'the second world is larger');
    });

    await check('(fd-e) en frånvaro som tas bort efter dagens läsning, före låset: tillämpningen nekas med lektionen namngiven, och ingenting skrivs (g614 L-1; efter låset väntar borttagningen, (fd-f))', async () => {
      await clone('probe_fd_w', TEMPLATE);
      const w = await build('probe_fd_w', rng(7000 + SEED), { lessonsPerClass: [4, 5], classCount: 8 });
      const branch = await services('probe_fd_w', 'branch');
      const proposal = await branch.suggestions.proposal(DAY, [], w.admin);
      const items = proposal.items.map(({ lessonId, absenceId, userId }) => ({ lessonId, absenceId, userId }));
      assert.ok(items.length >= 4, `${items.length} proposals`);
      // The absence of the last item goes just before the apply locks the absent people's rows (lockAbsent): after the day's basis was read, and before anything is decided. Gone later,
      // while the decisions are written, it cannot: the removal waits for the write ((fd-f)).
      const target = items[items.length - 1]!;
      const named = items.find((item) => item.absenceId === target.absenceId)!.lessonId;
      const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
      const remover = new Client({ connectionString: urlOf(ownerUrl, 'probe_fd_w') });
      await remover.connect();
      const coversBefore = await owner.teacherAbsenceCover.count({ where: { schoolId: w.S } });
      const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const query = prototype.query;
      let removed = false;
      prototype.query = function (this: Client, ...args: unknown[]) {
        const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string }).text;
        if (!removed && this !== remover && /^SELECT 1 FROM "Users" WHERE "id" IN[^]*FOR KEY SHARE$/.test(String(text))) {
          removed = true;
          return remover
            .query(`SET lock_timeout = '5s'`)
            .then(() => remover.query(`DELETE FROM "TeacherAbsences" WHERE "id" = '${target.absenceId}'`))
            .then(() => query.apply(this, args));
        }
        return query.apply(this, args);
      };
      try {
        const refusal = await branch.suggestions.apply(DAY, { basis: proposal.basis, items } as never, w.admin).then(
          () => null,
          (error: unknown) => error as { getStatus?: () => number; getResponse?: () => { code?: string; params?: { lessonId?: string } } },
        );
        assert.ok(removed, 'the apply never locked the absent people’s rows: nothing was between the reading and the lock');
        assert.ok(refusal?.getStatus, `the apply was not refused as a request: ${String(refusal)}`);
        assert.deepEqual([refusal!.getStatus!(), refusal!.getResponse!().code, refusal!.getResponse!().params?.lessonId], [404, 'COVER_NOT_AFFECTED', named]);
        assert.equal(await owner.teacherAbsenceCover.count({ where: { schoolId: w.S } }), coversBefore, 'a decision was left behind by a refused apply');
      } finally {
        prototype.query = query;
        await remover.end().catch(() => undefined);
        await owner.$disconnect();
        await branch.close();
      }
    });

    await check(`(fd-m) Inställt och Självstudier i mängd: ${WORLDS} slumpade dagar mot tavlans beslut ett i taget, och Ångra efteråt`, async () => {
      for (let seed = SEED; seed < SEED + WORLDS; seed += 1) await boardWorld(seed);
      console.log(
        `     ${boarded.worlds} dagar, ${boarded.items} rader, ${boarded.done} skrivna, ${boarded.undone} ångrade; ${boarded.released} pass släppta, ${boarded.named} namngivna elever, ${boarded.both} andra rader på en lektion; avslag ${JSON.stringify([...boarded.refused])}`,
      );
      assert.ok(boarded.done > 0 && boarded.undone > 0, 'no day was written and taken back');
    });

    await check(`(fd-q) Ångra i mängd: ${WORLDS} slumpade dagar, beslutade rad för rad och sedan ångrade, mot Ångra ett i taget`, async () => {
      for (let seed = SEED; seed < SEED + WORLDS; seed += 1) await undoWorld(seed);
      console.log(
        `     ${taken.worlds} dagar (${taken.utkast} i Utkast), ${taken.items} rader; ${taken.done} gick igenom och ${taken.worlds - taken.done} nekades; ${taken.held} pass med behållna lärare (${taken.utkastHeld} i Utkast), ${taken.both} andra rader på en lektion, ${taken.reinstated} återinställda; beslut ${JSON.stringify(Object.fromEntries(taken.kinds))}; avslag ${JSON.stringify([...taken.refused])}`,
      );
      if (WORLDS >= 10) assert.ok(taken.done * 2 >= taken.worlds, `only ${taken.done} of ${taken.worlds} days went through: the comparison of rows is tried on too few`);
      assert.ok(taken.done > 0 && taken.held > 0 && taken.reinstated > 0, 'nothing that follows its lesson or was cancelled was taken back');
      assert.ok(taken.utkast > 0 && taken.utkastHeld > 0, 'nothing that follows its lesson was taken back on a Utkast day');
    });

    await check('(fd-r) Ångra i mängd när rader i trycket delar lärare, i båda ordningarna: samma svar och samma rader som ett i taget', async () => {
      // One lesson reinstated, another given its teacher back, at the same hour.
      let pair: string[] = [];
      let w = await sharedTeachers(async (s) => {
        const [t] = s.teachers as [string];
        const absence = await s.away(t);
        pair = [await s.lesson([t], 9), await s.lesson([t], 9)];
        await s.decide(pair[0]!, absence, 'CANCELLED');
        await s.decide(pair[1]!, absence, 'SUPERVISED_STUDY');
        return pair.map((lessonId) => ({ lessonId, absenceId: absence }));
      });
      await undoneAlike(w, w.items, 'återinställd först');
      await undoneAlike(w, [...w.items].reverse(), 'återsättning först');
      // One undo takes the vikarie off a lesson, another puts them back on their own at the same hour.
      w = await sharedTeachers(async (s) => {
        const [t, v] = s.teachers as [string, string];
        const [first, second] = [await s.away(t), await s.away(v)];
        const l1 = await s.lesson([], 9);
        const l2 = await s.lesson([], 9);
        await s.owner.calendarLessonTeacher.create({ data: { schoolId: s.S, calendarLessonId: l1, teacherId: v, role: 'SUBSTITUTE' } });
        await s.owner.teacherAbsenceCover.create({ data: { schoolId: s.S, absenceId: first, calendarLessonId: l1, absentTeacherId: t, decision: 'SUBSTITUTE', removedTeachers: [{ teacherId: t, role: 'LEAD' }], substituteId: v, decidedAt: new Date('2026-11-01T10:00:00Z') } });
        await s.owner.teacherAbsenceCover.create({ data: { schoolId: s.S, absenceId: second, calendarLessonId: l2, absentTeacherId: v, decision: 'SUPERVISED_STUDY', removedTeachers: [{ teacherId: v, role: 'LEAD' }], decidedAt: new Date('2026-11-01T10:00:00Z') } });
        return [{ lessonId: l1, absenceId: first }, { lessonId: l2, absenceId: second }];
      });
      await undoneAlike(w, w.items, 'tas av först');
      await undoneAlike(w, [...w.items].reverse(), 'läggs på först');
      // Lessons that follow each other: nobody is double booked.
      w = await sharedTeachers(async (s) => {
        const [t] = s.teachers as [string];
        const absence = await s.away(t);
        const lessons = [await s.lesson([t], 9), await s.lesson([t], 10)];
        for (const lessonId of lessons) await s.decide(lessonId, absence, 'SUPERVISED_STUDY');
        return lessons.map((lessonId) => ({ lessonId, absenceId: absence }));
      });
      await undoneAlike(w, w.items, 'intill varandra');
      // The co-teacher has become the lesson's teacher since: the row of the lesson's own is taken off and put on again as the lead.
      w = await sharedTeachers(async (s) => {
        const [t, co] = s.teachers as [string, string];
        const absence = await s.away(t);
        const lessonId = await s.lesson([t, co], 9);
        await s.master(lessonId, co, 9);
        await s.decide(lessonId, absence, 'CO_TEACHER');
        return [{ lessonId, absenceId: absence }];
      });
      await undoneAlike(w, w.items, 'medläraren har tagit över');
      // A co-teacher the old substitution took off, who has left the school since, has no row to come back to.
      w = await sharedTeachers(async (s) => {
        const [t, co, v] = s.teachers as [string, string, string];
        const absence = await s.away(t);
        const lessonId = await s.lesson([t, co], 9);
        await s.master(lessonId, t, 9, co);
        await s.substitute(lessonId, v);
        await s.remove(co);
        // A register has been taken, so the undo gives back exactly whom the decision took off.
        const { studentGroupId } = await s.owner.calendarLesson.findUniqueOrThrow({ where: { id: lessonId } });
        const pupil = await s.owner.user.create({ data: { schoolId: s.S, authId: randomUUID(), role: 'STUDENT', firstName: 'Elev', lastName: 'Dag', email: 'elev-r@probe.example.com', studentGroupId } });
        await s.owner.attendanceRecord.create({ data: { schoolId: s.S, calendarLessonId: lessonId, studentId: pupil.id, status: 'PRESENT' } });
        const decision = await s.owner.teacherAbsenceCover.findFirstOrThrow({ where: { calendarLessonId: lessonId } });
        assert.ok(JSON.stringify(decision.removedTeachers).includes(co), 'the decision does not name the co-teacher it took off');
        return [{ lessonId, absenceId: absence }];
      });
      await undoneAlike(w, w.items, 'medläraren har slutat');
      // The same on a lesson with no grundschema, which keeps no teachers: the one who has left is left out there too, and the absent one comes back.
      let came = { lessonId: '', teacherId: '' };
      w = await sharedTeachers(async (s) => {
        const [t, co, v] = s.teachers as [string, string, string];
        const absence = await s.away(t);
        const lessonId = await s.lesson([t, co], 9);
        await s.substitute(lessonId, v);
        await s.remove(co);
        came = { lessonId, teacherId: t };
        return [{ lessonId, absenceId: absence }];
      });
      const left = await undoneAlike(w, w.items, 'medläraren har slutat, utan grundschema');
      assert.ok(!('status' in left), JSON.stringify(left));
      const after = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_a')) });
      try {
        const rows = await after.calendarLessonTeacher.findMany({ where: { calendarLessonId: came.lessonId }, select: { teacherId: true, role: true } });
        assert.deepEqual(rows, [{ teacherId: came.teacherId, role: 'LEAD' }]);
      } finally {
        await after.$disconnect();
      }
      // Two lessons of one teacher, each with a vikarie who is away too and has been replaced, both in one question to colleagues, and both asked: the Ångra of the first
      // withdraws the question, so the Ångra of the second finds none, and who got their lesson back first is not told twice.
      w = await sharedTeachers(async (s) => {
        const [t, x1, x2, v, colleague] = s.teachers as [string, string, string, string, string];
        const first = await s.away(t);
        const items: Array<{ lessonId: string; absenceId: string }> = [];
        const lessons: string[] = [];
        for (const [x, hour] of [[x1, 9], [x2, 11]] as const) {
          const lessonId = await s.lesson([], hour);
          const theirs = await s.away(x);
          await s.owner.calendarLessonTeacher.create({ data: { schoolId: s.S, calendarLessonId: lessonId, teacherId: v, role: 'SUBSTITUTE' } });
          const before = await s.owner.teacherAbsenceCover.create({ data: { schoolId: s.S, absenceId: first, calendarLessonId: lessonId, absentTeacherId: t, decision: 'SUBSTITUTE', removedTeachers: [{ teacherId: t, role: 'LEAD' }], substituteId: v, decidedAt: new Date('2026-11-01T09:00:00Z') } });
          await s.owner.teacherAbsenceCover.create({ data: { schoolId: s.S, absenceId: theirs, calendarLessonId: lessonId, absentTeacherId: x, decision: 'SUBSTITUTE', removedTeachers: [{ teacherId: x, role: 'SUBSTITUTE', took: [before.id] }], substituteId: v, decidedAt: new Date('2026-11-01T10:00:00Z') } });
          lessons.push(lessonId);
          items.push({ lessonId, absenceId: theirs });
        }
        const request = await s.owner.coverRequest.create({ data: { schoolId: s.S, expiresAt: at(8) } });
        for (const calendarLessonId of lessons) await s.owner.coverRequestLesson.create({ data: { schoolId: s.S, requestId: request.id, absenceId: first, calendarLessonId } });
        for (const userId of [x1, x2, colleague]) await s.owner.coverRequestRecipient.create({ data: { schoolId: s.S, requestId: request.id, userId } });
        return items;
      });
      await undoneAlike(w, w.items, 'samma fråga, två frånvarande');
      await undoneAlike(w, [...w.items].reverse(), 'samma fråga, i omvänd ordning');
      // Rows on two days, and another lesson since for the teacher on the second: what is taught elsewhere is read day by day, each day in its own rows' hours.
      for (const [hour, refused] of [[13, true], [9, false]] as const) {
        w = await sharedTeachers(async (s) => {
          const [t] = s.teachers as [string];
          const next = WEEK[1]!;
          const absence = await s.away(t, next);
          const lessons = [await s.lesson([t], 9), await s.lesson([t], 13, next)];
          for (const lessonId of lessons) await s.decide(lessonId, absence, 'SUPERVISED_STUDY');
          await s.lesson([t], hour, next);
          return lessons.map((lessonId) => ({ lessonId, absenceId: absence }));
        });
        const outcome = await undoneAlike(w, w.items, `två dagar, en annan lektion klockan ${hour} den andra`);
        assert.equal('status' in outcome, refused, `the other lesson at ${hour} on the second day`);
      }
    });

    await check('(fd-s) D9: ett Ångra i mängd och en tillbakadragen frånvaro säger vikarien en veckas pass i en rad, om varje lektion vad ett Ångra i taget säger, och klassen får samma rader', async () => {
      const w = await sharedTeachers(async ({ owner, S, lesson, away, decide, teachers }) => {
        const [absent, sub] = teachers;
        const group = await owner.studentGroup.findFirstOrThrow({ where: { schoolId: S } });
        for (const n of [1, 2]) {
          const person = (role: 'STUDENT' | 'GUARDIAN', extra: Record<string, unknown> = {}) =>
            owner.user.create({ data: { schoolId: S, authId: randomUUID(), role, firstName: `P${n}`, lastName: role, email: `${role.toLowerCase()}${n}@probe.example.com`, ...extra } });
          const pupil = await person('STUDENT', { studentGroupId: group.id });
          await owner.guardianStudent.create({ data: { schoolId: S, guardianId: (await person('GUARDIAN')).id, studentId: pupil.id } });
        }
        // Three passes in one week and one in the next, all with the same vikarie.
        const ids = [await lesson([absent!], 8), await lesson([absent!], 9), await lesson([absent!], 10), await lesson([absent!], 8, '2096-11-12')];
        const absence = await away(absent!, '2096-11-12');
        for (const id of ids) await decide(id, absence, 'SUBSTITUTE', sub);
        return ids.map((lessonId) => ({ lessonId, absenceId: absence }));
      });
      const vikarie = w.teachers[1]!;
      const told = async (press: (on: Services) => Promise<unknown>) => {
        await clone('probe_fd_a', 'probe_fd_w');
        const before = new Set((await snapshot('probe_fd_a', w.S)).get('Notifications')!.map((row) => row['id']));
        const on = await services('probe_fd_a', 'branch');
        try {
          await press(on);
        } finally {
          await on.close();
        }
        return (await snapshot('probe_fd_a', w.S)).get('Notifications')!.filter((row) => !before.has(row['id']));
      };
      const one = await told(async (on) => {
        for (const item of w.items) await on.cover.undo(item.lessonId, item.absenceId, w.admin);
      });
      const bulk = await told((on) => on.cover.bulk({ action: 'UNDO', items: w.items.map((item) => ({ ...item, expected: 'HANDLED' })) } as never, w.admin));
      const withdrawn = await told((on) => on.absences.withdraw(w.items[0]!.absenceId, true, w.admin));
      const passes = (rows: Array<Record<string, unknown>>) => rows.filter((row) => row['type'] === 'LESSON_COVER_WITHDRAWN' && row['userId'] === vikarie);
      const sizes = (rows: Array<Record<string, unknown>>) => passes(rows).map((row) => (row['meta'] as { lessons?: unknown[] }).lessons?.length ?? 1).sort();
      assert.deepEqual(sizes(one), [1, 1, 1, 1], 'one at a time');
      assert.deepEqual(sizes(bulk), [1, 3], 'in bulk');
      assert.deepEqual(sizes(withdrawn), [1, 3], 'the absence withdrawn');
      const ofEachLesson = (rows: Array<Record<string, unknown>>) => perLesson(passes(rows)).map((row) => JSON.stringify(row['meta'])).sort();
      assert.deepEqual(ofEachLesson(bulk), ofEachLesson(one), 'what is said of each lesson, in bulk');
      assert.deepEqual(ofEachLesson(withdrawn), ofEachLesson(one), 'what is said of each lesson, the absence withdrawn');
      const ofTheClass = (rows: Array<Record<string, unknown>>) => rows.filter((row) => row['type'] === 'LESSON_REINSTATED').map((row) => JSON.stringify([row['userId'], row['meta']])).sort();
      assert.ok(ofTheClass(one).length >= 16, `${ofTheClass(one).length} rows to the class`);
      assert.deepEqual(ofTheClass(bulk), ofTheClass(one), 'the class, in bulk');
      assert.deepEqual(ofTheClass(withdrawn), ofTheClass(one), 'the class, the absence withdrawn');
    });

    await check('(fd-n) Inställt, Självstudier och Ångra vid taket: transaktionens satser växer inte med lektionerna, utom beskedens', async () => {
      for (const action of ['CANCELLED', 'SUPERVISED_STUDY'] as const) {
        const sent: number[] = [];
        const undoSent: number[] = [];
        for (const count of [50, 200]) {
          await clone('probe_fd_w', TEMPLATE);
          const w = await boardWeek('probe_fd_w', count);
          const branch = await services('probe_fd_w', 'branch');
          // The statements of the decision's transaction, its notices (from their savepoint to its release) set aside.
          let all = 0;
          let notices = 0;
          let from: number | null = null;
          let committed: number | null = null;
          const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
          const query = prototype.query;
          prototype.query = function (this: Client, ...args: unknown[]) {
            const text = String(typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string }).text);
            all += 1;
            if (committed === null && /^SAVEPOINT cover_notices/.test(text)) from = all;
            if (committed === null && from !== null && /^RELEASE SAVEPOINT cover_notices/.test(text)) notices = all - from + 1;
            if (committed === null && /^COMMIT/i.test(text)) committed = all;
            return query.apply(this, args);
          };
          let started = Date.now();
          try {
            const answer = await branch.cover.bulk({ action, items: w.items } as never, w.admin);
            assert.equal(answer.done, count);
            sent.push(committed! - notices);
            console.log(`     ${action}, ${count} lektioner: ${committed! - notices} satser i beslutets transaktion och ${notices} för beskeden, ${Date.now() - started} ms`);
            // And all of it taken back in one press.
            all = 0;
            notices = 0;
            from = null;
            committed = null;
            started = Date.now();
            const back = await branch.cover.bulk({ action: 'UNDO', items: w.items.map((item) => ({ ...item, expected: action === 'CANCELLED' ? 'CANCELLED' : 'HANDLED' })) } as never, w.admin);
            assert.equal(back.done, count);
            undoSent.push(committed! - notices);
            console.log(`     Ångra, ${count} lektioner: ${committed! - notices} satser i beslutets transaktion och ${notices} för beskeden, ${Date.now() - started} ms`);
          } finally {
            prototype.query = query;
            await branch.close();
          }
        }
        assert.equal(sent[1], sent[0], `${action}: the statements grow with the lessons`);
        assert.ok(sent[1]! <= 60, `${action}: ${sent[1]} statements`);
        assert.equal(undoSent[1], undoSent[0], `Ångra after ${action}: the statements grow with the lessons`);
        assert.ok(undoSent[1]! <= 60, `Ångra after ${action}: ${undoSent[1]} statements`);
      }
    });

    await check('(fd-o) ett avslag långt in i listan: samma lektion namnges som när de beslutas en och en, och ingenting är skrivet, inte heller ett besked', async () => {
      for (const action of ['CANCELLED', 'SUPERVISED_STUDY'] as const) {
        await clone('probe_fd_w', TEMPLATE);
        const w = await boardWeek('probe_fd_w', 200);
        const named = w.items[150]!.lessonId;
        const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
        const school = await owner.calendarLesson.update({ where: { id: named }, data: { status: 'CANCELLED' }, select: { schoolId: true } });
        await owner.$disconnect();
        await clone('probe_fd_a', 'probe_fd_w');
        await clone('probe_fd_b', 'probe_fd_w');
        const before = await snapshot('probe_fd_w', school.schoolId);
        const facit = await services('probe_fd_a', 'facit');
        const branch = await services('probe_fd_b', 'branch');
        try {
          const a = await bulked(facit, w.admin, action, w.items);
          const b = await bulked(branch, w.admin, action, w.items);
          assert.ok('status' in a.outcome, `${action}: the day was not refused`);
          assert.deepEqual(b.outcome, a.outcome, action);
          assert.equal((a.outcome.body as { params?: { lessonId?: string } }).params?.lessonId, named, action);
          const after = await snapshot('probe_fd_b', school.schoolId);
          for (const [table, rows] of before) assert.deepEqual(after.get(table), rows, `${action}: a refused bulk wrote ${table}`);
        } finally {
          await facit.close();
          await branch.close();
        }
      }
      // Ångra the same: the teacher of a pass far into the list has got another lesson at that time, since the decision.
      await clone('probe_fd_w', TEMPLATE);
      const w = await boardWeek('probe_fd_w', 200);
      const named = w.items[150]!.lessonId;
      const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
      const lesson = await owner.calendarLesson.findUniqueOrThrow({ where: { id: named }, include: { teachers: true } });
      const decided = await services('probe_fd_w', 'branch');
      await decided.cover.bulk({ action: 'SUPERVISED_STUDY', items: w.items } as never, w.admin);
      await decided.close();
      const other = await owner.calendarLesson.create({
        data: { schoolId: lesson.schoolId, subjectId: lesson.subjectId, studentGroupId: lesson.studentGroupId, date: lesson.date, startsAt: lesson.startsAt, endsAt: lesson.endsAt, status: 'SCHEDULED' },
      });
      await owner.calendarLessonTeacher.create({ data: { schoolId: lesson.schoolId, calendarLessonId: other.id, teacherId: lesson.teachers[0]!.teacherId, role: 'LEAD' } });
      await owner.$disconnect();
      await clone('probe_fd_a', 'probe_fd_w');
      await clone('probe_fd_b', 'probe_fd_w');
      const before = await snapshot('probe_fd_w', lesson.schoolId);
      const facit = await services('probe_fd_a', 'facit');
      const branch = await services('probe_fd_b', 'branch');
      try {
        const items = w.items.map((item) => ({ ...item, expected: 'HANDLED' as const }));
        const a = await bulked(facit, w.admin, 'UNDO', items);
        const b = await bulked(branch, w.admin, 'UNDO', items);
        assert.ok('status' in a.outcome, 'the Ångra was not refused');
        assert.deepEqual(b.outcome, a.outcome, 'UNDO');
        const body = a.outcome.body as { code?: string; params?: { lessonId?: string } };
        assert.equal(body.code, 'COVER_UNDO_CLASH');
        assert.equal(body.params?.lessonId, named, 'UNDO');
        const after = await snapshot('probe_fd_b', lesson.schoolId);
        for (const [table, rows] of before) assert.deepEqual(after.get(table), rows, `UNDO: a refused bulk wrote ${table}`);
      } finally {
        await facit.close();
        await branch.close();
      }
    });
    await check('(fd-p) Självstudier i mängd: vikarien som kommer tillbaka som lektionens lärare får inget återtaget, den vars eget par beslutas sätts inte tillbaka; ett gammalt tryck på ett täckt pass nekas', async () => {
      await clone('probe_fd_w', TEMPLATE);
      const w = await boardWeek('probe_fd_w', 5);
      const S = w.admin.schoolId!;
      const owner = new PrismaClient({ adapter: createPgAdapter(urlOf(ownerUrl, 'probe_fd_w')) });
      /** A vikarie put on the lesson in its teacher's place, and away since. With `decided`, put in by the board; the grundschema's teacher of the lesson is the vikarie now. */
      const vikarie = async (lessonId: string, decided: { absenceId: string } | null, n: number, returns = true) => {
        const lesson = await owner.calendarLesson.findUniqueOrThrow({ where: { id: lessonId }, include: { teachers: true } });
        const absent = lesson.teachers[0]!.teacherId;
        const person = await owner.user.create({ data: { schoolId: S, authId: randomUUID(), role: 'TEACHER', firstName: `P${n}`, lastName: 'Vikarie', email: `fdp${n}@probe.example.com` } });
        await owner.calendarLessonTeacher.deleteMany({ where: { calendarLessonId: lessonId } });
        await owner.calendarLessonTeacher.create({ data: { schoolId: S, calendarLessonId: lessonId, teacherId: person.id, role: 'SUBSTITUTE' } });
        if (decided) {
          await owner.teacherAbsenceCover.create({
            data: { schoolId: S, absenceId: decided.absenceId, calendarLessonId: lessonId, absentTeacherId: absent, decision: 'SUBSTITUTE', removedTeachers: [{ teacherId: absent, role: 'LEAD' }], substituteId: person.id, decidedByUserId: w.admin.userId, decidedAt: new Date('2026-11-01T10:00:00Z') },
          });
        }
        if (!returns) return person.id;
        const year = await owner.academicYear.findFirstOrThrow({ where: { schoolId: S } });
        const master = await owner.masterLesson.create({ data: { schoolId: S, academicYearId: year.id, subjectId: lesson.subjectId, studentGroupId: lesson.studentGroupId, teacherId: person.id, dayOfWeek: n, startTime: clock('08:00'), endTime: clock('09:00') } });
        await owner.calendarLesson.update({ where: { id: lessonId }, data: { masterLessonId: master.id, teachersWhenLeft: { lead: absent, co: null } } });
        return person.id;
      };
      const away = async (userId: string, from: Date, to: Date, status: 'ACTIVE' | 'WITHDRAWN' = 'ACTIVE') =>
        (await owner.teacherAbsence.create({ data: { schoolId: S, userId, startsAt: from, endsAt: to, wholeDays: false, status, ...(status === 'WITHDRAWN' ? { withdrawnAt: new Date('2026-11-01T11:00:00Z') } : {}) } })).id;
      // Monday to Friday and Monday again: `own` is the first lesson in time, so the passes released are of later lessons.
      const [own, covered, back, second, left] = w.items as [(typeof w.items)[number], (typeof w.items)[number], (typeof w.items)[number], (typeof w.items)[number], (typeof w.items)[number]];
      try {
        const alone = await vikarie(own.lessonId, null, 1);
        const ownAbsence = await away(alone, at(1), at(23, 0, WEEK[4]));
        const standing = await vikarie(covered.lessonId, { absenceId: covered.absenceId }, 2);
        // Withdrawn over the lesson, and away later the same day: neither makes the pass open.
        await away(standing, at(1, 0, WEEK[1]), at(23, 0, WEEK[1]), 'WITHDRAWN');
        await away(standing, at(10, 0, WEEK[1]), at(11, 0, WEEK[1]));
        const returning = await vikarie(back.lessonId, { absenceId: back.absenceId }, 3);
        await away(returning, at(1, 0, WEEK[2]), at(23, 0, WEEK[2]));
        const alsoReturning = await vikarie(second.lessonId, { absenceId: second.absenceId }, 4);
        await away(alsoReturning, at(1, 0, WEEK[3]), at(23, 0, WEEK[3]));
        const leaving = await vikarie(left.lessonId, { absenceId: left.absenceId }, 5, false);
        await away(leaving, at(1, 0, WEEK[4]), at(23, 0, WEEK[4]));
        const branch = await services('probe_fd_w', 'branch');
        try {
          // With a lesson of Friday in the list, so that the absences read for the covered pass span its later hours.
          const refused = await bulked(branch, w.admin, 'CANCELLED', [covered, left]);
          assert.ok('status' in refused.outcome, 'a stale press on a covered pass was accepted');
          assert.equal((refused.outcome.body as { code?: string }).code, 'COVER_STALE');
          const done = await bulked(branch, w.admin, 'SUPERVISED_STUDY', [{ lessonId: own.lessonId, absenceId: ownAbsence, expected: 'OPEN' }, back, second, left]);
          assert.ok('answer' in done.outcome, JSON.stringify(done.outcome));
        } finally {
          await branch.close();
        }
        const on = async (lessonId: string) => (await owner.calendarLessonTeacher.findMany({ where: { calendarLessonId: lessonId } })).map((row) => `${row.teacherId} ${row.role}`);
        const told = (userId: string, type: 'LESSON_COVER_WITHDRAWN' | 'LESSON_SUPERVISED_STUDY') => owner.notification.count({ where: { userId, type } });
        for (const [lessonId, person] of [[back.lessonId, returning], [second.lessonId, alsoReturning]] as const) {
          assert.deepEqual(await on(lessonId), [`${person} LEAD`], 'the vikarie comes back as the lesson’s teacher');
          assert.equal(await told(person, 'LESSON_COVER_WITHDRAWN'), 0, 'told of a withdrawn cover while put on the pass');
          assert.equal(await told(person, 'LESSON_SUPERVISED_STUDY'), 1, 'who comes back is told with the class');
        }
        assert.deepEqual(await on(left.lessonId), []);
        assert.equal(await told(leaving, 'LESSON_COVER_WITHDRAWN'), 1, 'who leaves the pass is told that the cover is withdrawn');
        assert.deepEqual(await on(own.lessonId), [], 'whoever the decision takes off is not put back by the release');
      } finally {
        await owner.$disconnect();
      }
    });

  } finally {
    for (const name of ['probe_fd_w', 'probe_fd_a', 'probe_fd_b', TEMPLATE]) await drop(name).catch(() => undefined);
    await server.end();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
}

void main().then(() => process.exit(0));
