/**
 * The rows of SEVERAL lessons are held in one order (g576 L-1, src/calendar/hold-lesson-rows.ts), against a real database, as the API role under RLS.
 *
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-radlas.ts
 *
 * A transaction that writes the published rows of two lessons (a swap, a block card's move or cut, Flera på en gång, Ta bort av flera, the publication that carries a
 * draft) held one lesson's rows, wrote them, and then the next one's. A writer that holds rows of both in id order (lockLessons: a vikarie's decision, an absence, a
 * request) met it crosswise and the database ended one of the two (40P01, 409 WRITE_CONFLICT; 16 to 20 of 20 rounds when the two met).
 *
 * Every check builds the crossing, with no luck in it: a third transaction takes the LOWEST id of the two lessons' rows, as lockLessons would, and waits until the
 * write is blocked on it; then it asks for the rest, as lockLessons would. Run twice, the lowest row in one lesson and then in the other, so that it does not matter
 * which lesson the write takes first. The third transaction asks for the rest only when the write waits for IT (pg_blocking_pids), not when anyone does. With the hold, the write waits holding
 * nothing and the other writer goes through: queued, both times. THE CONTROL replaces the hold with nothing, in the same run, and must meet a deadlock in at least one of the two orders; it is
 * built up to three times, and a control that meets none fails with what each order saw (the answer, and how many of the rows the write held while it waited), because a check that proves nothing
 * must not be green. PROBE_ROUNDS=30 runs every check 30 times in a row.
 *
 * (rl-g), (rl-h) and (rl-i) are Flera på en gång, the card's move and its cut from a week, with a card whose followers (the block on its times) are taken along by the card's move: their rows are held with the lessons named, in the same statement.
 * Ta in (board-fill) holds the same way and is not here: board-fill.service.spec.ts holds it to the call. Its own schools (slug probe-radlas-*), dropped at the end.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { BlockCardSplitService } from '../../src/calendar/block-card-split.service';
import { CalendarService } from '../../src/calendar/calendar.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { isWriteConflict } from '../../src/common/utils/prisma-errors';
import { lockLessons } from '../../src/cover/cover-decisions';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { SwapsService } from '../../src/swaps/swaps.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';
import { plant, type World } from './probe-domaren';
import { ahead, YEAR_AHEAD } from './year-ahead';

const SLUG = 'probe-radlas';
/** The control builds its two crossings this many times before it says that it met no deadlock. */
const CONTROL_ATTEMPTS = 3;
class RolledBack extends Error {}

const WORLD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
  teachers: ['T1', 'T2'],
  rooms: ['R1', 'R2'],
  subjects: ['Matematik'],
  lessons: [
    { key: 'A1', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60 },
    { key: 'A2', class: '7A', subject: 'Matematik', teacher: 'T1', room: 'R1', day: 2, start: '09:00', minutes: 60 },
    { key: 'B1', class: '8B', subject: 'Matematik', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

/** A språkval: two posts in one block, a lesson of each Tuesday 08:00 (one card). */
const KORT: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }],
  teachers: ['T1', 'T2'],
  rooms: ['R1', 'R2'],
  subjects: ['Språk'],
  lessons: [
    { key: 'S1', class: '7A', subject: 'Språk', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60 },
    { key: 'S2', class: '8B', subject: 'Språk', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

const HOST = { startDate: ahead('2026-08-15'), endDate: ahead('2026-12-20') };
const VAR = { startDate: ahead('2027-01-04'), endDate: ahead('2027-06-11') };
/** A term split (as probe-mangd's DELAD) and a lesson of its own: the autumn card H1+H2 has the spring card V1+V2 as followers (same times). X is the lesson of another item. */
const DELAD: World = {
  classes: [{ key: '7A', grade: 7 }, { key: '8B', grade: 8 }, { key: '9C', grade: 9 }],
  teachers: ['T1', 'T2', 'T3'],
  rooms: ['R1', 'R2', 'R3'],
  subjects: ['Sp1', 'Fr1', 'Sp2', 'Fr2', 'Ma'],
  lessons: [
    { key: 'H1', class: '7A', subject: 'Sp1', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60, ...HOST },
    { key: 'H2', class: '8B', subject: 'Fr1', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60, ...HOST },
    { key: 'V1', class: '7A', subject: 'Sp2', teacher: 'T1', room: 'R1', day: 2, start: '08:00', minutes: 60, ...VAR },
    { key: 'V2', class: '8B', subject: 'Fr2', teacher: 'T2', room: 'R2', day: 2, start: '08:00', minutes: 60, ...VAR },
    { key: 'X', class: '9C', subject: 'Ma', teacher: 'T3', room: 'R3', day: 2, start: '10:00', minutes: 60 },
  ],
  unavailable: [],
  frames: [{ grades: [7, 9], start: '08:00', end: '15:00' }],
  meals: [],
};

/** A built school: the two lessons the write moves, and the write. */
interface Case {
  school: string;
  caller: AuthenticatedUser;
  lessons: [string, string];
  editor: () => Promise<unknown>;
}

async function main(): Promise<void> {
  /** PROBE_ROUNDS=30 runs every check that many times in a row (each race builds its own schools). A value that is not a whole number of 1 or more would run no check and end green. */
  const rounds = Number(process.env['PROBE_ROUNDS'] ?? 1);
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error(`PROBE_ROUNDS must be a whole number of 1 or more, not '${process.env['PROBE_ROUNDS']}'`);
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const api = new PrismaService();
  await api.onModuleInit();
  const realtime = { notifyMasterTimetableChanged: () => undefined, notifyLessonChanged: async () => undefined, notifyLessonsChanged: async () => undefined, notifyCoverBoardChanged: () => undefined };
  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false, enqueue: async () => undefined } as never);
  const calendar = new CalendarService(api);
  const versions = new ScheduleVersionsService(api, notifications);
  const masters = new MasterLessonsService(api, realtime as never, notifications);
  const splits = new LessonSplitService(api, realtime as never, masters);
  const mass = new MassEditService(api, masters, versions, splits);
  const swaps = new SwapsService(api, masters, versions, realtime as never, notifications);
  const cards = new BlockCardSplitService(api, splits, masters);
  const publications = new PublicationsService(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime as never, versions);
  const drafts = new DraftService(api, calendar, versions, realtime as never);
  const reach = new DirectReachService(api);

  // The hold is reached through the module object, so the control can take it out of the services' calls.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const holds = require('../../src/calendar/hold-lesson-rows') as Record<string, unknown>;
  const real = { many: holds['holdRowsOfLessons'], carry: holds['holdRowsForCarry'] };
  const setHold = (on: boolean) => {
    holds['holdRowsOfLessons'] = on ? real.many : async () => undefined;
    holds['holdRowsForCarry'] = on ? real.carry : async () => undefined;
  };

  let failures = 0;
  /** The checks whose control met no deadlock at the first attempt, with what each attempt saw. */
  const retried: string[] = [];
  let built = 0;
  const schools: string[] = [];
  /** PROBE_ONLY=(rl-a) runs the checks whose label has that text. */
  const only = process.env['PROBE_ONLY'];
  const check = async (label: string, body: () => Promise<void>) => {
    if (only && !label.includes(only)) return;
    try {
      await body();
      console.log(`  ok  ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL  ${label}\n        ${error instanceof Error ? error.message.replace(/\n/g, '\n        ') : String(error)}`);
    } finally {
      setHold(true);
    }
  };

  const school = async (world: World) => {
    const slug = `${SLUG}-${(built += 1)}`;
    const k = await plant(owner, slug, { year: YEAR_AHEAD, ...world });
    schools.push(slug);
    // The lessons get ids in the order the world names them, so that every write takes the first one first (the publication and the card by id, the others by the request) and the
    // check is the same every run: with ids as they fall, one run in four had both arrangements harmless and the control met nothing.
    const next = new Map(world.lessons.map((lesson, index) => [lesson.key, `${index + 1}0000000-0000-4000-8000-${randomUUID().slice(24)}`]));
    await renamed('MasterLessons', ['MasterLessonGroups', 'MasterLessonStudents'], 'masterLessonId', world.lessons.map((lesson) => k.lessonId.get(lesson.key)!), world.lessons.map((lesson) => next.get(lesson.key)!));
    for (const [key, id] of next) k.lessonId.set(key, id);
    return k;
  };
  const publishDirect = async (k: Awaited<ReturnType<typeof school>>) => {
    await calendar.publish({ academicYearId: k.year, fromDate: ahead('2026-08-17'), toDate: ahead('2026-10-09') } as never, k.caller);
  };
  /** The ids are what the check is about, and nothing refers to these rows but what is renamed with them: foreign keys are left out of this one transaction. */
  const renamed = async (table: string, children: readonly string[], column: string, from: readonly string[], to: readonly string[]) => {
    await owner.query('BEGIN');
    try {
      await owner.query('SET LOCAL session_replication_role = replica');
      for (const child of children) await owner.query(`UPDATE "${child}" t SET "${column}" = m.n FROM unnest($1::uuid[], $2::uuid[]) AS m(o, n) WHERE t."${column}" = m.o`, [from, to]);
      await owner.query(`UPDATE "${table}" t SET id = m.n FROM unnest($1::uuid[], $2::uuid[]) AS m(o, n) WHERE t.id = m.o`, [from, to]);
      await owner.query('COMMIT');
    } catch (error) {
      await owner.query('ROLLBACK');
      throw error;
    }
  };
  /** A block of the two posts of a språkval, so that the two lessons are one card. */
  const blockOf = async (k: Awaited<ReturnType<typeof school>>) => {
    const block = (await owner.query<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'Språkval', now()) RETURNING id`, [k.school, k.year])).rows[0]!.id;
    for (const [group, teacher] of [['7A', 'T1'], ['8B', 'T2']] as const) {
      await owner.query(
        `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, 1, 60, 'ALL_WEEKS'::"LessonRecurrence", $6, now())`,
        [k.school, k.year, k.subjectId.get('Språk'), k.classId.get(group), k.teacherId.get(teacher), block],
      );
    }
    await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true, "isLocked" = false WHERE "schoolId" = $1`, [k.school]);
  };

  const slot = (day: number, start: string, end: string) => ({ dayOfWeek: day, startTime: start, endTime: end });

  /** The term split of DELAD as two blocks, the spring's on the autumn's times, and the whole year published (the followers' rows are in the spring weeks). */
  const delad = async () => {
    const k = await school(DELAD);
    const host = (await owner.query<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'Hösten', now()) RETURNING id`, [k.school, k.year])).rows[0]!.id;
    const var_ = (await owner.query<{ id: string }>(`INSERT INTO "TeachingBlocks" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'Våren', now()) RETURNING id`, [k.school, k.year])).rows[0]!.id;
    for (const [block, posts] of [[host, [['7A', 'Sp1', 'T1'], ['8B', 'Fr1', 'T2']]], [var_, [['7A', 'Sp2', 'T1'], ['8B', 'Fr2', 'T2']]]] as const) {
      for (const [cls, subject, teacher] of posts) {
        await owner.query(
          `INSERT INTO "TeachingRequirements" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "lessonsPerWeek", "minutesPerLesson", recurrence, "blockId", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, 1, 60, 'ALL_WEEKS'::"LessonRecurrence", $6, now())`,
          [k.school, k.year, k.subjectId.get(subject), k.classId.get(cls), k.teacherId.get(teacher), block],
        );
      }
    }
    await owner.query(`UPDATE "TeachingBlocks" SET "sameTimesAsBlockId" = $1 WHERE id = $2`, [host, var_]);
    await owner.query(`UPDATE "MasterLessons" SET "isGenerated" = true, "isLocked" = false WHERE "schoolId" = $1`, [k.school]);
    await calendar.publish({ academicYearId: k.year, fromDate: ahead('2026-08-17'), toDate: ahead('2027-06-11') } as never, k.caller);
    return k;
  };

  const cases: Array<{ label: string; build: () => Promise<Case> }> = [
    {
      label: "(rl-a) Byt plats: two lessons' published rows",
      build: async () => {
        const k = await school(WORLD);
        await publishDirect(k);
        const [a1, a2] = [k.lessonId.get('A1')!, k.lessonId.get('A2')!];
        const moves = [
          { lessonId: a1, from: slot(2, '08:00', '09:00'), to: slot(2, '09:00', '10:00') },
          { lessonId: a2, from: slot(2, '09:00', '10:00'), to: slot(2, '08:00', '09:00') },
        ];
        return { school: k.school, caller: k.caller, lessons: [a1, a2], editor: () => swaps.apply({ lessonId: a1, alsoPicked: [a2], moves } as never, k.caller) };
      },
    },
    {
      label: '(rl-b) Flera på en gång: two lessons moved in one request',
      build: async () => {
        const k = await school(WORLD);
        await publishDirect(k);
        const [a1, b1] = [k.lessonId.get('A1')!, k.lessonId.get('B1')!];
        return { school: k.school, caller: k.caller, lessons: [a1, b1], editor: () => mass.edit({ items: [{ lessonId: a1, patch: { dayOfWeek: 4 } }, { lessonId: b1, patch: { dayOfWeek: 4 } }] } as never, k.caller) };
      },
    },
    {
      label: '(rl-c) Ta bort av flera: two lessons removed in one request',
      build: async () => {
        const k = await school(WORLD);
        await publishDirect(k);
        const [a1, b1] = [k.lessonId.get('A1')!, k.lessonId.get('B1')!];
        return { school: k.school, caller: k.caller, lessons: [a1, b1], editor: () => mass.removeMany({ lessonIds: [a1, b1] } as never, k.caller) };
      },
    },
    {
      label: '(rl-d) the block card is moved: the lessons of the card',
      build: async () => {
        const k = await school(KORT);
        await blockOf(k);
        await publishDirect(k);
        const [s1, s2] = [k.lessonId.get('S1')!, k.lessonId.get('S2')!];
        return { school: k.school, caller: k.caller, lessons: [s1, s2], editor: () => masters.moveBlockCard({ lessonIds: [s1, s2], ...slot(5, '11:00', '12:00') } as never, k.caller) };
      },
    },
    {
      label: '(rl-e) the block card is cut from a week and moved from it',
      build: async () => {
        const k = await school(KORT);
        await blockOf(k);
        await publishDirect(k);
        const [s1, s2] = [k.lessonId.get('S1')!, k.lessonId.get('S2')!];
        return { school: k.school, caller: k.caller, lessons: [s1, s2], editor: () => cards.split({ lessonIds: [s1, s2], from: ahead('2026-09-07'), ...slot(5, '11:00', '12:00') } as never, k.caller) };
      },
    },
    {
      label: '(rl-f) a publication in Utkast carries two moved lessons',
      build: async () => {
        const k = await school(WORLD);
        await publications.legacyPublish({ academicYearId: k.year, fromDate: ahead('2026-08-17'), toDate: ahead('2026-10-09') } as never, k.caller);
        await reach.acknowledge(k.caller);
        await drafts.switchMode('DRAFT', k.caller);
        const [a1, b1] = [k.lessonId.get('A1')!, k.lessonId.get('B1')!];
        await owner.query(`UPDATE "MasterLessons" SET "dayOfWeek" = 4, "updatedAt" = now() WHERE id = ANY($1::uuid[])`, [[a1, b1]]);
        return { school: k.school, caller: k.caller, lessons: [a1, b1], editor: () => publications.publish({ academicYearId: k.year, acknowledgeWarnings: true } as never, k.caller) };
      },
    },
    {
      label: '(rl-g) Flera på en gång: the autumn card moves and its followers (the spring card) are held inside the card move, with another item X',
      build: async () => {
        const k = await delad();
        const [h1, h2, v1, x] = [k.lessonId.get('H1')!, k.lessonId.get('H2')!, k.lessonId.get('V1')!, k.lessonId.get('X')!];
        return {
          school: k.school,
          caller: k.caller,
          lessons: [v1, x],
          editor: () => mass.edit({ items: [{ lessonId: h1, patch: { dayOfWeek: 3 } }, { lessonId: h2, patch: { dayOfWeek: 3 } }, { lessonId: x, patch: { dayOfWeek: 4 } }] } as never, k.caller),
        };
      },
    },
    {
      label: "(rl-h) the autumn card is moved: the followers' rows are held with the card's",
      build: async () => {
        const k = await delad();
        const [h1, h2, v1] = [k.lessonId.get('H1')!, k.lessonId.get('H2')!, k.lessonId.get('V1')!];
        return { school: k.school, caller: k.caller, lessons: [h1, v1], editor: () => masters.moveBlockCard({ lessonIds: [h1, h2], ...slot(3, '08:00', '09:00') } as never, k.caller) };
      },
    },
    {
      label: "(rl-i) the autumn card is cut from a week and moved from it: the followers' rows are held with the card's",
      build: async () => {
        const k = await delad();
        const [h1, h2, v1] = [k.lessonId.get('H1')!, k.lessonId.get('H2')!, k.lessonId.get('V1')!];
        return { school: k.school, caller: k.caller, lessons: [h1, v1], editor: () => cards.split({ lessonIds: [h1, h2], from: ahead('2026-09-07'), ...slot(3, '08:00', '09:00') } as never, k.caller) };
      },
    },
  ];

  /**
   * The two lessons' rows are given new ids: those of the lesson `low` sort before those of the other, and within a lesson the LATEST week sorts first, so that the lowest id
   * is a row every write reaches (a cut at a week moves only the rows from it).
   */
  const idsFor = async (test: Case, low: 0 | 1): Promise<string[]> => {
    const rows = (await owner.query<{ id: string; lesson: string }>(`SELECT id, "masterLessonId" AS lesson FROM "CalendarLessons" WHERE "masterLessonId" = ANY($1::uuid[]) ORDER BY date DESC`, [test.lessons])).rows;
    assert.ok(test.lessons.every((lesson) => rows.some((row) => row.lesson === lesson)), 'both lessons have published rows');
    const old = rows.map((row) => row.id);
    const middle = randomUUID().slice(8, 24);
    const next = rows.map((row, index) => `${row.lesson === test.lessons[low] ? '00000000' : 'ffffffff'}${middle}${index.toString(16).padStart(12, '0')}`);
    await renamed('CalendarLessons', ['CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents'], 'calendarLessonId', old, next);
    return [...next].sort();
  };

  const isDeadlock = (error: unknown): boolean => isWriteConflict(error) || (error as { getResponse?: () => { code?: string } }).getResponse?.()?.code === 'WRITE_CONFLICT';

  /**
   * The write that waits for the HOLDER, and nobody else: the session the holder's own backend blocks (pg_blocking_pids). The look used to count any session of the database that waited for
   * a lock. On main (2026-12-14) the control of (rl-e) met no deadlock in either order (queued, queued), and the log of the run has no wait of the 1 s the database takes to end one: the
   * holder asked for the rest while the write held none of the rows. What it was woken by could not be made again (80 rounds at connection_limit 2 and 4, load average 170). The wait is now
   * the write's own. Its transaction id is read with it, so that the rows it holds meanwhile can be counted: a row it has locked or written has that id in xmax.
   */
  const blockedByHolder = async (holderPid: number, done: () => boolean): Promise<{ xid: string | null } | null> => {
    for (let attempt = 0; attempt < 400 && !done(); attempt += 1) {
      const blocked = await owner.query<{ xid: string | null }>(
        `SELECT a.backend_xid::text AS xid FROM pg_stat_activity a WHERE a.datname = current_database() AND $1::int = ANY(pg_blocking_pids(a.pid))`,
        [holderPid],
      );
      if (blocked.rows.length > 0) return { xid: blocked.rows[0]!.xid };
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return null;
  };

  /**
   * How many of `rows` the transaction `xid` has locked or written: what the holder is about to ask for and cannot have while the write waits. DIAGNOSTIC ONLY, it decides no outcome
   * (a row written in a subtransaction, or locked together with another transaction's lock, has no such xmax and is not counted: the message then says 0 for a write that held some). A write
   * that has written nothing has no id, and holds none.
   */
  const heldBy = async (xid: string | null, rows: readonly string[]): Promise<number> => {
    if (xid === null) return 0;
    const held = await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM "CalendarLessons" WHERE id = ANY($1::uuid[]) AND xmax::text::bigint = $2::bigint`, [rows, xid]);
    return held.rows[0]!.n;
  };

  /** What a race came to, and how many of the rows the holder asked for the write held when it asked (the crossing: with none held, the write queues in either world). */
  interface Outcome {
    answer: 'queued' | 'deadlock';
    held: number;
  }

  /** The write against a holder of the lowest id that then asks for the rest, as lockLessons does, once the write waits for the holder and not before. */
  const race = async (test: Case, rows: string[]): Promise<Outcome> => {
    let holderPid = 0;
    let lowestHeld!: () => void;
    const holderHasTheLowest = new Promise<void>((resolve) => (lowestHeld = resolve));
    let editorIsBlocked!: () => void;
    const askForTheRest = new Promise<void>((resolve) => (editorIsBlocked = resolve));
    const holder = api
      .withRls(
        test.caller,
        async (tx) => {
          holderPid = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
          await lockLessons(tx, [rows[0]!]);
          lowestHeld();
          await askForTheRest;
          await lockLessons(tx, rows.slice(1));
          throw new RolledBack();
        },
        { timeoutMs: 60_000 },
      )
      .then(
        () => 'ok' as const,
        (error: unknown) => (error instanceof RolledBack ? ('ok' as const) : error),
      );
    await Promise.race([holderHasTheLowest, holder.then((answer) => assert.fail(`the holder never got its first row: ${String(answer)}`))]);
    let settled = false;
    const edit = test.editor().then(
      () => 'ok' as const,
      (error: unknown) => error,
    );
    void edit.then(() => (settled = true));
    let waiting: { xid: string | null } | null = null;
    let held = 0;
    try {
      waiting = await blockedByHolder(holderPid, () => settled);
      held = waiting ? await heldBy(waiting.xid, rows.slice(1)) : 0;
    } finally {
      // Whatever the looks above came to, the holder is let go: it would sit in its transaction (60 s) with the write waiting for it, and the disconnect below would wait for both.
      editorIsBlocked();
    }
    const [written, kept] = await Promise.all([edit, holder]);
    for (const [who, answer] of [['the write', written], ['the holder', kept]] as const) {
      if (answer !== 'ok' && !isDeadlock(answer)) assert.fail(`${who} failed for another reason: ${answer instanceof Error ? answer.message : JSON.stringify(answer)}`);
    }
    assert.ok(waiting, 'the write was never blocked on the row the holder has: the check did not begin');
    return { answer: written === 'ok' && kept === 'ok' ? 'queued' : 'deadlock', held };
  };

  const both = async (test: () => Promise<Case>): Promise<Outcome[]> => {
    const answers: Outcome[] = [];
    for (const low of [0, 1] as const) {
      const built = await test();
      answers.push(await race(built, await idsFor(built, low)));
    }
    return answers;
  };

  try {
    for (let round = 0; round < rounds; round += 1) {
      for (const { label, build } of cases) {
        await check(`${label}: queued both ways with the hold, and the control without it deadlocks`, async () => {
          setHold(true);
          assert.deepEqual((await both(build)).map((outcome) => outcome.answer), ['queued', 'queued'], 'with the hold');
          // THE CONTROL, in a school of its own each time and up to CONTROL_ATTEMPTS times: one that meets no deadlock says what each order saw (the answer, and how many of the rows the holder
          // asked for the write held while it waited), so that a check that proves nothing is a failure that says why, and not a green one.
          setHold(false);
          const saw: string[] = [];
          for (let attempt = 1; attempt <= CONTROL_ATTEMPTS; attempt += 1) {
            const without = await both(build);
            saw.push(`attempt ${attempt}: ${without.map((outcome) => `${outcome.answer} (the write held ${outcome.held})`).join(', ')}`);
            if (without.some((outcome) => outcome.answer === 'deadlock')) {
              if (attempt > 1) {
                // A green log must not hide a control that missed: a warning on stderr, an annotation of the run in Actions (one line: a workflow command ends at the line break), and the count at the end.
                const note = `${label}: the control needed ${attempt} attempts (${saw.join('; ')})`;
                retried.push(note);
                console.warn(`        ${note}`);
                if (process.env['GITHUB_ACTIONS']) console.log(`::warning title=probe-radlas: a control needed more than one attempt::${note}`);
              }
              return;
            }
          }
          assert.fail(`without the hold no order met a deadlock in ${CONTROL_ATTEMPTS} attempts: the check proves nothing\n${saw.join('\n')}`);
        });
      }
    }
  } finally {
    setHold(true);
    await owner.query(`DELETE FROM "Schools" WHERE slug = ANY($1)`, [schools]);
    await api.$disconnect();
    await owner.end();
  }
  if (retried.length > 0) console.warn(`${retried.length} control(s) needed more than one attempt:\n  ${retried.join('\n  ')}`);
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
