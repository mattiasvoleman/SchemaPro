/**
 * De sparade planerna (E9, L-1, "H-main"): a connection that has checked or removed a few lessons while the tables were empty keeps a sequential scan for every foreign key, and
 * uses it when the whole year is written. Every path that writes or removes thousands of rows with keys to CalendarLessons or MasterLessons, through the real service, in a
 * connection that was warmed by a small write first.
 *
 *   PATHS=publicera|ta-bort-klass|ta-bort-lasar|ta-bort-opublicerat-lasar|lasar-register|avbokning|ta-bort-klasser|aterstall|mangd|kasta-utkast (one, in a process of its own) STATE=empty|few|onepage SCHOOLS=12 \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/postgres' \
 *   npx ts-node --transpile-only scripts/test/probe-sparade-planer.ts
 *
 * It makes its OWN database (probe_sparade_<pid>, from template0, all migrations applied, dropped at the end), because the state is the point: `relpages 0, reltuples 0` is what a
 * database is in whose tables a school has not yet written a year, and a shared database's tables are never there. It touches no other database. `PROBE_OWNER_URL` names the
 * maintenance database (any database of the server); the API role of the probe is app_authenticated with ONE connection (connection_limit=1), so that "the same connection" is
 * a fact: the plan of a key check is kept per connection.
 *
 * Each path: (1) the connection is warmed with a small write of the same kind through the real service (a school of one class and a few lessons: more than six checks and
 * cascades of each key while the tables are a page or two), (2) a school of SCHOOLS classes is laid by SQL as the owner (the owner's connection is another one, so it warms
 * nothing), (3) the path runs through the real service, in the warm connection. The signal is not the time but the plan: the tuples the tables are read SEQUENTIALLY for
 * during the path (pg_stat_user_tables.seq_tup_read, read after the connection is idle, with autovacuum off on the tables so that no ANALYZE invalidates the plans), which is
 * about nothing with an index and billions with a sequential plan kept from an empty table; and the work is checked to have been done (every row written or removed).
 *
 * THE STATES the planner can be in (g580 M-1, the statistics in the transaction, 20270322090000): `empty` the tables as never written (0 pages, 0 rows: DISCARD PLANS is enough there),
 * `few` many pages and a handful of rows, `onepage` a table analysed while it held next to nothing (1 page, 0 rows; set in pg_class, as an analyze of an empty table of a page leaves
 * it). In the last two a plan made again is the same bad plan, and only ANALYZE in the transaction helps: STUB_ANALYZE=1 empties the two functions (what the paths did before them),
 * for a measurement by hand of what they are worth; it is no part of CI.
 */
import { withoutTheBookingRule } from './booking-rule';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { loadavg } from 'node:os';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { AcademicYearsService } from '../../src/resources/academic-years.service';
import { StudentGroupsService } from '../../src/resources/student-groups.service';
import { MasterLessonsService } from '../../src/calendar/master-lessons.service';
import { MASS_EDIT_CAPS } from '../../src/calendar/dto/mass-edit.dto';
import { MassEditService } from '../../src/calendar/mass-edit.service';
import { LessonSplitService } from '../../src/calendar/lesson-split.service';
import { CancellationBatchesService } from '../../src/publication/cancellation-batches.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const PATHS = (process.env['PATHS'] ?? 'publicera').split(',').filter(Boolean);
// ONE path to a process: what a path leaves in the database and in the connection (a plan thrown away by a removal, the statistics a vacuum makes) lets the next one pass without the change
// it is there to prove (g580: the avbokning read 8 580 tuples instead of 618 000 when it ran after a class and a year had been removed in the same process).
if (PATHS.length !== 1) throw new Error(`Name one path in PATHS, in a process of its own (got ${PATHS.length}): what an earlier path leaves behind makes the next one pass.`);
const STATE = (process.env['STATE'] || 'empty') as 'empty' | 'few' | 'onepage';
if (!['empty', 'few', 'onepage'].includes(STATE)) throw new Error(`STATE is empty, few or onepage (got ${STATE}).`);
const REGISTER_CLASSES = Number(process.env['REGISTER_CLASSES'] ?? '3');
const CLASSES = Number(process.env['SCHOOLS'] ?? '12');
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

/** The blocks of the register a removed lesson may read: with statistics a lesson's marks are some pages of the table and of its index; the school's whole index for each is many times that. */
const REGISTER_BLOCKS_A_LESSON = 110;

/** The tables a key to a lesson reaches: the parents and what hangs on them. */
const TABLES = ['CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents', 'MasterLessons', 'MasterLessonGroups', 'MasterLessonStudents', 'AttendanceRecords', 'LessonLogs', 'LessonSubstituteNotes', 'ScheduleActivityLessons', 'PublicationPendingRemovals', 'CancellationBatchLessons'];

const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function urlFor(base: string, database: string, user?: { name: string; password: string; extra?: string }): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  if (user) {
    url.username = user.name;
    url.password = user.password;
  }
  if (user?.extra) for (const [key, value] of new URLSearchParams(user.extra)) url.searchParams.set(key, value);
  return url.toString();
}

async function main(): Promise<void> {
  const maintenance = new Client({ connectionString: required('PROBE_OWNER_URL') });
  await maintenance.connect();
  const database = `probe_sparade_${process.pid}`;
  let failed = false;
  let owner: PrismaClient | undefined;
  let api: PrismaService | undefined;
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS ${database}`);
    await maintenance.query(`CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`);
    const ownerUrl = urlFor(required('PROBE_OWNER_URL'), database);
    const deployed = spawnSync('npx', ['--no-install', 'prisma', 'migrate', 'deploy'], { env: { ...process.env, DIRECT_URL: ownerUrl }, encoding: 'utf8' });
    assert.equal(deployed.status, 0, `prisma migrate deploy: ${deployed.stdout.slice(-300)}${deployed.stderr.slice(-300)}`);
    owner = new PrismaClient({ adapter: createPgAdapter(ownerUrl) });
    const sql = (text: string) => owner!.$executeRawUnsafe(text);
    // #573's indexes, as that migration builds them (the removals' cascades choose the composite key only when it exists; IF NOT EXISTS so that the probe runs before and after it lands).
    for (const table of ['CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents']) {
      await sql(`CREATE INDEX IF NOT EXISTS "${table}_calendarLessonId_schoolId_idx" ON "${table}"("calendarLessonId", "schoolId")`);
    }
    if (process.env['STUB_ANALYZE']) {
      for (const name of ['analyze_lesson_parents', 'analyze_lesson_children']) await sql(`CREATE OR REPLACE FUNCTION app.${name}() RETURNS void LANGUAGE plpgsql AS 'BEGIN END'`);
    }
    // The state: every table of the keys empty and vacuumed (relpages 0, reltuples 0), and no autovacuum to analyze them behind the probe's back.
    for (const table of TABLES) await sql(`ALTER TABLE "${table}" SET (autovacuum_enabled = false)`);
    await sql('VACUUM');

    const apiUrl = urlFor(ownerUrl, database, { name: 'app_authenticated', password: 'app_authenticated_local', extra: 'schema=public&connection_limit=1' });
    const previous = process.env['DATABASE_URL'];
    process.env['DATABASE_URL'] = apiUrl;
    api = new PrismaService();
    process.env['DATABASE_URL'] = previous;
    const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
    const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
    const calendar = new CalendarService(api);
    const versions = new ScheduleVersionsService(api, notifications);
    const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
    const publications = new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
    const drafts = new DraftService(api, calendar, versions, realtime);
    const direct = new DirectReachService(api);

    /** A school of `classes` classes of 25 lessons a week (5 days x 5 hours) as the owner, its admin and its year: no rows of the calendar (unless `calendar`). */
    async function school(slug: string, classes: number, perClass: number, calendar: boolean, days = 5) {
      const created = await owner!.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
      const S = created.id;
      const admin = await owner!.user.create({ data: { schoolId: S, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'Admin', lastName: 'Plan', email: `admin-${slug}@probe.example.com`, adminProfile: 'FULL' } });
      const year = await owner!.academicYear.create({ data: { schoolId: S, name: slug, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
      const Y = year.id;
      await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${S}','${Y}','K'||g,'CLASS',7,now() FROM generate_series(1,${classes}) g`);
      await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") SELECT gen_random_uuid(),'${S}','Ä'||g,now() FROM generate_series(1,10) g`);
      await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'TEACHER','L'||g,'Plan','l'||g||'-${slug}@probe.example.com',now() FROM generate_series(1,${Math.max(2, classes * 2)}) g`);
      await sql(`
        INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
        SELECT gen_random_uuid(),'${S}','${Y}',
               (SELECT "id" FROM "Subjects" WHERE "schoolId"='${S}' AND "name"='Ä'||(1+((k.n + d + h) % 10))), k."id",
               (SELECT "id" FROM "Users" WHERE "schoolId"='${S}' AND "role"='TEACHER' AND "firstName"='L'||(1+((k.n*5 + d*5 + h) % ${Math.max(2, classes * 2)}))),
               d, make_time(7+h,0,0), make_time(8+h,0,0), now()
          FROM (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') k, generate_series(1,${days}) d, generate_series(1,${perClass}) h`);
      if (calendar) {
        await sql(`
          INSERT INTO "CalendarLessons" ("id","schoolId","masterLessonId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
          SELECT gen_random_uuid(),'${S}',m."id",m."subjectId",m."studentGroupId",d::date,
                 ((d::date + m."startTime") AT TIME ZONE 'Europe/Stockholm'), ((d::date + m."endTime") AT TIME ZONE 'Europe/Stockholm'), 'SCHEDULED', now()
            FROM "MasterLessons" m, generate_series('${YEAR_START}'::date, '${YEAR_END}'::date, '1 day') d
           WHERE m."schoolId"='${S}' AND extract(isodow FROM d) = m."dayOfWeek"`);
        await sql(`INSERT INTO "CalendarLessonTeachers" ("schoolId","calendarLessonId","teacherId","role") SELECT '${S}', c."id", m."teacherId", 'LEAD' FROM "CalendarLessons" c JOIN "MasterLessons" m ON m."id" = c."masterLessonId" WHERE c."schoolId"='${S}'`);
        // The worlds of the removals (a class, a year) have registers: a register on every fifth lesson, by one of thirty pupils. AttendanceRecords is the largest table of a school, and it has
        // the statistics it has when it has just been written (none: autovacuum is off on it here, as a table has none until its first analyze). A cascade into it that reads the
        // school's rows for each lesson that goes is read here (g580). The other worlds have none: the cancellation's own selection reads without statistics, and is not what is measured.
        if (/register/.test(slug)) {
          // A full register: twenty-five pupils on every lesson. The table is the school's largest, and what a removed year or class takes with it.
          await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'STUDENT','E'||g,'Plan','e'||g||'-${slug}@probe.example.com',now() FROM generate_series(1,25) g`);
          await sql(`INSERT INTO "AttendanceRecords" ("schoolId","calendarLessonId","studentId","status","updatedAt")
                     SELECT '${S}', c."id", u."id", 'PRESENT', now() FROM "CalendarLessons" c CROSS JOIN (SELECT "id" FROM "Users" WHERE "schoolId"='${S}' AND "role"='STUDENT') u WHERE c."schoolId"='${S}'`);
        } else if (/klass|lasar/.test(slug)) {
          await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'STUDENT','E'||g,'Plan','e'||g||'-${slug}@probe.example.com',now() FROM generate_series(1,30) g`);
          await sql(`INSERT INTO "AttendanceRecords" ("schoolId","calendarLessonId","studentId","status","updatedAt")
                     SELECT '${S}', c."id", (SELECT "id" FROM "Users" WHERE "schoolId"='${S}' AND "role"='STUDENT' ORDER BY "id" OFFSET (c.rn % 30) LIMIT 1), 'PRESENT', now()
                       FROM (SELECT "id", row_number() OVER (ORDER BY "id") rn FROM "CalendarLessons" WHERE "schoolId"='${S}') c WHERE c.rn % 5 = 0`);
        }
      }
      const user: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      return { S, Y, user };
    }

    /**
     * Every backend has reported what it read. The owner's, that laid the school, by being ended (they open again on the next query). Not the API's: its ONE connection, and the
     * plans it keeps, are the state the probe is about. It is asked to report: a backend that reported less than a second ago keeps the rest for up to ten, so that a step
     * before the measured one that took under a second was counted as the measured one's (the publication before *kasta-utkast*, main's CI 2026-12-28).
     */
    async function reported(): Promise<void> {
      await api!.$executeRaw`SELECT pg_stat_force_next_flush()`;
      await owner!.$disconnect();
      await sleep(1500);
    }

    /**
     * The tuples of the key tables read so far by a scan that is not one of a key: the sequential ones (seq_tup_read) and the rows an index or a bitmap scan fetched
     * (idx_tup_fetch), from the statistics (read once the connections are idle: the backend reports on its way to idle). A check by key fetches one row; the plans this
     * is about read the school's rows, or the table's, for each check.
     */
    async function seqTuples(): Promise<Record<string, number>> {
      await reported();
      const rows = await owner!.$queryRawUnsafe<Array<{ relname: string; n: bigint }>>(
        `SELECT relname, seq_tup_read + coalesce(idx_tup_fetch, 0) AS n FROM pg_stat_user_tables WHERE relname = ANY($1::text[])`,
        TABLES,
      );
      return Object.fromEntries(rows.map((row) => [row.relname, Number(row.n)]));
    }
    /** The blocks of one table and its indexes read so far (from the file or the cache): what a tuple count does not see, an index read through for each lesson that goes. */
    async function blocksOf(table: string): Promise<number> {
      await reported();
      const [row] = await owner!.$queryRawUnsafe<Array<{ n: bigint }>>(
        `SELECT coalesce(heap_blks_read,0) + coalesce(heap_blks_hit,0) + coalesce(idx_blks_read,0) + coalesce(idx_blks_hit,0) AS n FROM pg_statio_user_tables WHERE relname = $1`,
        table,
      );
      return Number(row!.n);
    }
    /** `onepage`: every table of the keys as one analysed while it was empty or nearly so (1 page, 0 rows), right before the call that is measured. */
    const onePage = async () => {
      if (STATE !== 'onepage') return;
      await sql(`UPDATE pg_class SET relpages = 1, reltuples = 0 WHERE oid = ANY (ARRAY[${TABLES.map((table) => `'public."${table}"'::regclass`).join(',')}])`);
    };
    const delta = (after: Record<string, number>, before: Record<string, number>) => Object.fromEntries(Object.keys(after).map((key) => [key, (after[key] ?? 0) - (before[key] ?? 0)]));
    const total = (tables: Record<string, number>, names: string[]) => names.reduce((sum, name) => sum + (tables[name] ?? 0), 0);

    // STATE=few: the other state, a table analyzed (or vacuumed) after most of its rows were gone, so that the planner takes it for a handful of rows and its file for what it was
    // (a school's year written and removed, one school's few rows left). The pages are there and `reltuples` is five.
    if (STATE === 'few') {
      const old = await school('probe-sparade-few-gammal', Number(process.env['FEW_CLASSES'] ?? '12'), 5, true);
      await sql(`DELETE FROM "CalendarLessons" WHERE "schoolId" = '${old.S}' AND "id" NOT IN (SELECT "id" FROM "CalendarLessons" WHERE "schoolId" = '${old.S}' ORDER BY "id" LIMIT 5)`);
      await sql(`VACUUM (ANALYZE, TRUNCATE false) "CalendarLessons", "CalendarLessonTeachers", "CalendarLessonGroups", "CalendarLessonStudents", "AttendanceRecords", "LessonLogs", "LessonSubstituteNotes", "ScheduleActivityLessons", "PublicationPendingRemovals", "CancellationBatchLessons"`);
    }
    const log = (text: string) => console.log(`[${STATE} ${CLASSES} klasser] ${text}`);
    const paths: Record<string, () => Promise<void>> = {
      // The first publication of a year, as it is made in Direkt: the parents are written, then what hangs on them, and every child is checked against its parent.
      publicera: async () => {
        const small = await school('probe-sparade-publicera-liten', 1, 1, false, 1);
        await direct.acknowledge(small.user);
        await publications.legacyPublish({ academicYearId: small.Y }, small.user);
        const big = await school('probe-sparade-publicera-stor', CLASSES, 5, false);
        await direct.acknowledge(big.user);
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        const result = await publications.legacyPublish({ academicYearId: big.Y }, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        const [rows] = await owner!.$queryRawUnsafe<Array<{ n: bigint; kids: bigint }>>(`SELECT count(*) AS n, (SELECT count(*) FROM "CalendarLessonTeachers" WHERE "schoolId" = '${big.S}') AS kids FROM "CalendarLessons" WHERE "schoolId" = '${big.S}'`);
        log(`publicera: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${result.created} rows created, sequential reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.ok(Number(rows!.n) >= 25 * CLASSES * 40, `the year is written (${rows!.n} rows)`);
        assert.equal(Number(rows!.kids), Number(rows!.n), 'every row has its teacher');
        const parentsAndKids = total(used, ['CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents']);
        assert.ok(parentsAndKids < 200 * Number(rows!.n), `the key checks read the parent by its key: ${parentsAndKids} tuples were read sequentially for ${rows!.n} rows`);
      },
    };

    /** What the path removed or wrote is read in the children, by key: the checks and cascades of a path read each parent once and each child by its key, a few tuples each. */
    const KEYED = ['CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents', 'CancellationBatchLessons', 'ScheduleActivityLessons', 'AttendanceRecords', 'LessonLogs'];
    const noRealtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
    const classes = new StudentGroupsService(api, notifications);
    const years = new AcademicYearsService(api, notifications);
    const cancellations = new CancellationBatchesService(api, noRealtime, notifications);
    /** The warm-up of the removal paths: a tiny school published through the service (every child checked against its parent) and one of its classes removed (every cascade by its key). */
    const warmByRemoval = async (slug: string) => {
      const small = await school(slug, 2, 1, false, 1);
      await direct.acknowledge(small.user);
      await publications.legacyPublish({ academicYearId: small.Y }, small.user);
      await classes.remove(await firstClassOf(small.S), small.user);
      return small;
    };
    const firstClassOf = async (S: string) => (await owner!.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "StudentGroups" WHERE "schoolId" = '${S}' ORDER BY name LIMIT 1`))[0]!.id;
    const countOf = async (table: string, S: string) => Number((await owner!.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${table}" WHERE "schoolId" = '${S}'`))[0]!.n);
    /** The assertion every path ends with: the keys were read by their key. */
    const keyed = (path: string, used: Record<string, number>, rows: number, tables: string[] = KEYED, perRow = 200) => {
      const read = total(used, tables);
      assert.ok(read < perRow * rows, `${path}: the key checks and cascades read ${read} tuples for ${rows} rows: a plan kept from an empty table reads the whole table for each (${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))})`);
    };
    Object.assign(paths, {
      // A class removed: its lessons go with it, and their dated rows, and what hangs on those, each cascade by its key (ON DELETE CASCADE).
      'ta-bort-klass': async () => {
        await warmByRemoval('probe-sparade-klass-liten');
        const big = await school('probe-sparade-klass-stor', CLASSES, 5, true);
        const classId = await firstClassOf(big.S);
        const rows = Number((await owner!.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "CalendarLessons" WHERE "studentGroupId" = '${classId}'`))[0]!.n);
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        await classes.remove(classId, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        log(`ta-bort-klass: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${rows} rows of the class's lessons, reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.ok(rows > 0 && (await owner!.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "CalendarLessons" WHERE "studentGroupId" = '${classId}'`))[0]!.n === 0n, 'the lessons went with the class');
        // The cascades are into what hangs on the lessons: those tables are read by the key of each lesson that goes (the lessons themselves are found by the class's key).
        keyed('ta-bort-klass', used, rows, KEYED.filter((name) => name !== 'CalendarLessons'));
      },
      // A year removed: everything of it goes by the year's cascade and the trigger that takes the lessons first.
      'ta-bort-lasar': async () => {
        await warmByRemoval('probe-sparade-lasar-liten');
        const big = await school('probe-sparade-lasar-stor', CLASSES, 5, true);
        const rows = await countOf('CalendarLessons', big.S);
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        await years.remove(big.Y, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        log(`ta-bort-lasar: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${rows} rows, reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.equal(await countOf('CalendarLessons', big.S), 0, 'the year\'s lessons went with it');
        keyed('ta-bort-lasar', used, rows);
      },
      // A year that was never published has no dated lesson and is still not an empty year: each of its lessons of the grundschema is looked up against the school's dated lessons
      // as it goes (g626 L-2: the analysis waits for enough to go, and a template counts as the rows of a year).
      'ta-bort-opublicerat-lasar': async () => {
        await warmByRemoval('probe-sparade-nasta-liten');
        const big = await school('probe-sparade-nasta-stor', CLASSES, 5, true);
        const next = await owner!.academicYear.create({ data: { schoolId: big.S, name: 'Nästa', startDate: new Date('2097-08-12'), endDate: new Date('2098-06-10'), gradeNumbering: 'NIOARIG', isActive: false } });
        await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${big.S}','${next.id}',"name","kind","gradeLevel",now() FROM "StudentGroups" WHERE "academicYearId" = '${big.Y}'`);
        await sql(`
          INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
          SELECT gen_random_uuid(), m."schoolId", '${next.id}', m."subjectId", g2."id", m."teacherId", m."dayOfWeek", m."startTime", m."endTime", now()
            FROM "MasterLessons" m
            JOIN "StudentGroups" g ON g."id" = m."studentGroupId"
            JOIN "StudentGroups" g2 ON g2."academicYearId" = '${next.id}' AND g2."name" = g."name"
           WHERE m."academicYearId" = '${big.Y}'`);
        const templates = await countOf('MasterLessons', big.S) / 2;
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        await years.remove(next.id, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        log(`ta-bort-opublicerat-lasar: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${templates} templates, reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.equal(templates, 25 * CLASSES, 'the year that goes holds a lesson of each of the published year');
        assert.equal(await countOf('MasterLessons', big.S), templates, 'and they are gone');
        keyed('ta-bort-opublicerat-lasar', used, templates, ['CalendarLessons'], 100);
      },
      // A small class (one lesson a week for 40 weeks: 40 dated lessons and 1 of the grundschema, 83 rows by the old count) in a school whose register is full: it is fewer rows than KEY_PLAN_ROWS
      // and still reads the register through once for each lesson when the register is a table the planner takes for a page (g629: 199 lessons and 170 000 rows of register, 33 million tuples and
      // 2.5 s, against 5 000 and 0.1 s analysed). A dated lesson counts as ROWS_PER_DATED_LESSON, so that one is enough to ask for the analysis.
      'ta-bort-liten-klass': async () => {
        const LESSONS = 40;
        await warmByRemoval('probe-sparade-liten-register-liten');
        const big = await school('probe-sparade-liten-register-stor', CLASSES, 5, true);
        const gid = randomUUID();
        await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") VALUES ('${gid}','${big.S}','${big.Y}','Liten','CLASS',7,now())`);
        await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") VALUES (gen_random_uuid(),'${big.S}',gen_random_uuid(),'TEACHER','Liten','Plan','liten@probe.example.com',now())`);
        const [subject] = await owner!.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Subjects" WHERE "schoolId" = '${big.S}' ORDER BY name LIMIT 1`);
        const [teacher] = await owner!.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Users" WHERE "schoolId" = '${big.S}' AND "firstName" = 'Liten'`);
        await sql(`INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt") VALUES (gen_random_uuid(),'${big.S}','${big.Y}','${subject!.id}','${gid}','${teacher!.id}',1,make_time(15,0,0),make_time(16,0,0),now())`);
        await sql(`INSERT INTO "CalendarLessons" ("id","schoolId","masterLessonId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
                   SELECT gen_random_uuid(),'${big.S}',m."id",m."subjectId",m."studentGroupId",dd.d,((dd.d + m."startTime") AT TIME ZONE 'Europe/Stockholm'),((dd.d + m."endTime") AT TIME ZONE 'Europe/Stockholm'),'SCHEDULED',now()
                     FROM "MasterLessons" m
                     JOIN LATERAL (SELECT g::date AS d FROM generate_series('${YEAR_START}'::date, '${YEAR_END}'::date, '1 day') g WHERE extract(isodow FROM g) = m."dayOfWeek" ORDER BY g LIMIT ${LESSONS}) dd ON true
                    WHERE m."studentGroupId" = '${gid}'`);
        await sql(`INSERT INTO "CalendarLessonTeachers" ("schoolId","calendarLessonId","teacherId","role") SELECT '${big.S}', c."id", '${teacher!.id}', 'LEAD' FROM "CalendarLessons" c WHERE c."studentGroupId" = '${gid}'`);
        await sql(`INSERT INTO "AttendanceRecords" ("schoolId","calendarLessonId","studentId","status","updatedAt")
                   SELECT '${big.S}', c."id", u."id", 'PRESENT', now() FROM "CalendarLessons" c CROSS JOIN (SELECT "id" FROM "Users" WHERE "schoolId"='${big.S}' AND "role"='STUDENT') u WHERE c."studentGroupId" = '${gid}'`);
        const registerRows = await countOf('AttendanceRecords', big.S);
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        await classes.remove(gid, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        log(`ta-bort-liten-klass: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${LESSONS} dated lessons, a register of ${registerRows} rows, reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.equal(await countOf('StudentGroups', big.S), CLASSES, 'the small class went');
        keyed('ta-bort-liten-klass', used, LESSONS, ['AttendanceRecords', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents', 'LessonLogs']);
      },
      // A bulk avbokning (at most 31 days): every row of the days is written into the batch (checked against its lesson by key) and cancelled.
      avbokning: async () => {
        const cancel = (Y: string, from: string, to: string) => ({ academicYearId: Y, name: 'Provdag', cause: 'MANUAL' as const, fromDate: from, toDate: to, scope: 'SCHOOL' as const });
        const small = await school('probe-sparade-avbokning-liten', 2, 1, true, 1);
        await cancellations.create(cancel(small.Y, '2096-09-03', '2096-10-03') as never, small.user);
        const big = await school('probe-sparade-avbokning-stor', CLASSES, 5, true);
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        const done = await cancellations.create(cancel(big.Y, '2096-09-03', '2096-10-03') as never, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        log(`avbokning: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${done.cancelled} rows cancelled, reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.ok(done.cancelled >= 25 * CLASSES * 3, `the month's rows are cancelled (${done.cancelled})`);
        keyed('avbokning', used, done.cancelled);
      },
    });


    /** A connection that has only done a small write (a small publication), no removal: the stale plans of the CHECKS are still there (a removal would have thrown them away, and made its own of the cascades). */
    const warmByWriteOnly = async (slug: string) => {
      const small = await school(slug, 2, 1, false, 1);
      await direct.acknowledge(small.user);
      await publications.legacyPublish({ academicYearId: small.Y }, small.user);
      return small;
    };
    const masters = new MasterLessonsService(api, { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService, notifications);
    const massEdit = new MassEditService(api, masters, versions, new LessonSplitService(api, { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService, masters));
    Object.assign(paths, {
      // Many classes removed in one call (bulkRemove: one transaction, a savepoint round the whole delete).
      'ta-bort-klasser': async () => {
        await warmByRemoval('probe-sparade-klasser-liten');
        const big = await school('probe-sparade-klasser-stor', CLASSES, 5, true);
        const ids = (await owner!.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "StudentGroups" WHERE "schoolId" = '${big.S}' ORDER BY name LIMIT ${Math.max(2, Math.floor(CLASSES / 2))}`)).map((row) => row.id);
        const rows = Number((await owner!.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "CalendarLessons" WHERE "studentGroupId" = ANY($1::uuid[])`, ids))[0]!.n);
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        const result = await classes.bulkRemove({ ids } as never, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        log(`ta-bort-klasser: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${ids.length} classes (${rows} rows of lessons), reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.equal((result as { done: string[] }).done.length, ids.length, 'every class went');
        keyed('ta-bort-klasser', used, rows, KEYED.filter((name) => name !== 'CalendarLessons'));
      },
      // A restore (Direkt) of a version in which every lesson's teacher differs: the lessons are written over in place and every row's LEAD is rewritten (moveRows): no lesson is taken, so
      // it is the moves that must throw the plans away. The connection has done a small write only.
      aterstall: async () => {
        await warmByWriteOnly('probe-sparade-aterstall-liten');
        const big = await school('probe-sparade-aterstall-stor', CLASSES, 5, true);
        await direct.acknowledge(big.user);
        const saved = await versions.create(big.Y, 'probe-sparade', big.user);
        const rows = await countOf('CalendarLessons', big.S);
        // Every lesson is given one teacher: the premise (a hand edit made since the version). A school that stood so would be double-booked all over, which the rule of D1 (20270331090000) refuses a writer: planted with it off, and the restore runs with it on.
        await withoutTheBookingRule((statement) => owner!.$executeRawUnsafe(statement), () => sql(`UPDATE "MasterLessons" m SET "teacherId" = (SELECT u."id" FROM "Users" u WHERE u."schoolId" = m."schoolId" AND u."role" = 'TEACHER' AND u."id" <> m."teacherId" ORDER BY u."id" LIMIT 1) WHERE m."schoolId" = '${big.S}'`));
        await sql(`UPDATE "CalendarLessonTeachers" t SET "teacherId" = m."teacherId" FROM "CalendarLessons" c JOIN "MasterLessons" m ON m."id" = c."masterLessonId" WHERE t."calendarLessonId" = c."id" AND t."role" = 'LEAD' AND t."schoolId" = '${big.S}'`);
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        const result = await versions.restore(saved.id, big.user, { confirmHandChanged: true } as never);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        const moved = (result as { calendar?: { moved: number } }).calendar?.moved ?? 0;
        log(`aterstall: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${rows} rows, ${moved} moved, reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.ok(moved >= rows / 2, `the rows followed their lessons (${moved} of ${rows})`);
        keyed('aterstall', used, rows, ['CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents']);
        // The templates are few (25 a class): what reads them by the row reads them through, which a join planned from a table analysed next to empty does (the read of the hand work).
        assert.ok((used['MasterLessons'] ?? 0) < 20 * rows, `aterstall: MasterLessons was read ${used['MasterLessons']} times for ${rows} rows: a loop over the templates for each row`);
      },
      // A mass change of the most lessons one takes (the gateway's own cap for a change of teacher): a new teacher on each, which rewrites the LEADs of each lesson's rows.
      mangd: async () => {
        await warmByWriteOnly('probe-sparade-mangd-liten');
        const big = await school('probe-sparade-mangd-stor', CLASSES, 5, true);
        await direct.acknowledge(big.user);
        const lessonIds = (await owner!.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "MasterLessons" WHERE "schoolId" = '${big.S}' ORDER BY "studentGroupId", "dayOfWeek", "startTime" LIMIT ${MASS_EDIT_CAPS.teacher}`)).map((row) => row.id);
        await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") VALUES (gen_random_uuid(),'${big.S}',gen_random_uuid(),'TEACHER','Fri','Plan','fri-mangd@probe.example.com',now())`);
        const teacher = (await owner!.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "Users" WHERE "schoolId" = '${big.S}' AND "firstName" = 'Fri'`))[0]!.id;
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        const changed = await massEdit.edit({ items: lessonIds.map((lessonId) => ({ lessonId, patch: { teacherId: teacher } })), onClash: 'KEEP' } as never, big.user);
        const seconds = (performance.now() - started) / 1000;
        assert.equal(changed.going, lessonIds.length, 'every lesson got its new teacher: a request that wrote nothing reads nothing either');
        const used = delta(await seqTuples(), before);
        const rows = lessonIds.length * 43;
        log(`mangd: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${lessonIds.length} lessons (about ${rows} rows), reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        // The change reads the lessons' rows itself (some hundreds of tuples a row, with no plan kept); a plan kept from a page reads the table for each check (thousands a row).
        keyed('mangd', used, rows, ['CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents'], 1000);
      },
    });

    Object.assign(paths, {
      // A year removed with a full register, the register never analysed (it has no statistics until its first analyze) and every other table with its own (g604 M-2): the cascade into the
      // register reads the school's whole index for each lesson that goes, and what is read are BLOCKS, not tuples.
      'lasar-register': async () => {
        await warmByRemoval('probe-sparade-register-liten');
        const big = await school('probe-sparade-register-stor', REGISTER_CLASSES, 5, true);
        await sql(`ANALYZE ${TABLES.filter((table) => table !== 'AttendanceRecords').map((table) => `"${table}"`).join(', ')}`);
        await sql(`UPDATE pg_class SET relpages = 0, reltuples = -1 WHERE oid = 'public."AttendanceRecords"'::regclass`);
        await sql(`DELETE FROM pg_statistic WHERE starelid = 'public."AttendanceRecords"'::regclass`);
        const rows = await countOf('CalendarLessons', big.S);
        const before = await blocksOf('AttendanceRecords');
        const started = performance.now();
        await years.remove(big.Y, big.user);
        const seconds = (performance.now() - started) / 1000;
        const blocks = (await blocksOf('AttendanceRecords')) - before;
        console.log(`[${STATE} ${REGISTER_CLASSES} klasser] lasar-register: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${rows} lessons with 25 marks each, ${blocks} blocks of the register read (${(blocks / rows).toFixed(0)} a lesson)`);
        assert.equal(await countOf('AttendanceRecords', big.S), 0, 'the register went with the year');
        assert.ok(blocks < REGISTER_BLOCKS_A_LESSON * rows, `lasar-register: the cascade into the register read ${blocks} blocks for ${rows} lessons (${(blocks / rows).toFixed(0)} a lesson, the limit is ${REGISTER_BLOCKS_A_LESSON}): the school's index was read through for each`);
      },
      // Kasta utkast of a draft in which every lesson was made again (as a Generera leaves it): the draft's lessons go, the published ones come back, and every published row is relinked to its own.
      'kasta-utkast': async () => {
        await warmByWriteOnly('probe-sparade-kasta-liten');
        const big = await school('probe-sparade-kasta-stor', CLASSES, 5, false);
        await direct.acknowledge(big.user);
        await publications.legacyPublish({ academicYearId: big.Y }, big.user);
        await drafts.switchMode('DRAFT', big.user);
        await sql(`WITH gone AS (DELETE FROM "MasterLessons" WHERE "schoolId" = '${big.S}' RETURNING *)
                   INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
                   SELECT gen_random_uuid(),"schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime",now() FROM gone`);
        const recorded = await countOf('PublicationPendingRemovals', big.S);
        assert.ok(recorded > 25 * CLASSES * 30, `the draft's removal recorded the published rows (${recorded})`);
        await onePage();
        const before = await seqTuples();
        const started = performance.now();
        await drafts.discard(big.Y, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        log(`kasta-utkast: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${recorded} rows relinked, reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.equal(await countOf('PublicationPendingRemovals', big.S), 0, 'nothing is left recorded');
        keyed('kasta-utkast', used, recorded, ['CalendarLessons', 'MasterLessons', 'PublicationPendingRemovals']);
        // MasterLessons alone, and tighter: the analysis of the parents in the discard keeps the templates' key checks at about one tuple a row, and without it (the call taken away, the other
        // analyses left) they read some seventy-five (measured, 6 classes, onepage), which the limit above lets through: the sum of the three tables is under 200 a row either way.
        keyed('kasta-utkast (MasterLessons)', used, recorded, ['MasterLessons'], 20);
      },
    });

    for (const name of PATHS) {
      const run = paths[name];
      assert.ok(run, `no path named ${name} (${Object.keys(paths).join(', ')})`);
      try {
        await run();
        console.log(`ok   (${name})`);
      } catch (error) {
        failed = true;
        console.error(`FAIL (${name})\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      }
    }
  } finally {
    await api?.$disconnect().catch(() => undefined);
    await owner?.$disconnect().catch(() => undefined);
    if (process.env['KEEP_DB']) console.log(`the database ${database} is kept`);
    else await maintenance.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`).catch((error) => console.error('drop:', error));
    await maintenance.end();
  }
  if (failed) process.exit(1);
  console.log('\nde sparade planerna: probe passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
