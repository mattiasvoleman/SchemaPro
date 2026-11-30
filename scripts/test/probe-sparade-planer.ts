/**
 * De sparade planerna (E9, L-1, "H-main"): a connection that has checked or removed a few lessons while the tables were empty keeps a sequential scan for every foreign key, and
 * uses it when the whole year is written. Every path that writes or removes thousands of rows with keys to CalendarLessons or MasterLessons, through the real service, in a
 * connection that was warmed by a small write first.
 *
 *   PATHS=publicera,kasta,... STATE=empty|few SCHOOLS=12 \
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
 */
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
const STATE = (process.env['STATE'] ?? 'empty') as 'empty' | 'few';
const CLASSES = Number(process.env['SCHOOLS'] ?? '12');
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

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
      }
      const user: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
      return { S, Y, user };
    }

    /**
     * The tuples of the key tables read so far by a scan that is not one of a key: the sequential ones (seq_tup_read) and the rows an index or a bitmap scan fetched
     * (idx_tup_fetch), from the statistics (read once the connections are idle: the backend reports on its way to idle). A check by key fetches one row; the plans this
     * is about read the school's rows, or the table's, for each check.
     */
    async function seqTuples(): Promise<Record<string, number>> {
      await sleep(1500);
      const rows = await owner!.$queryRawUnsafe<Array<{ relname: string; n: bigint }>>(
        `SELECT relname, seq_tup_read + coalesce(idx_tup_fetch, 0) AS n FROM pg_stat_user_tables WHERE relname = ANY($1::text[])`,
        TABLES,
      );
      return Object.fromEntries(rows.map((row) => [row.relname, Number(row.n)]));
    }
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
    const KEYED = ['CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents', 'CancellationBatchLessons', 'ScheduleActivityLessons'];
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
    const keyed = (path: string, used: Record<string, number>, rows: number, tables: string[] = KEYED) => {
      const read = total(used, tables);
      assert.ok(read < 200 * rows, `${path}: the key checks and cascades read ${read} tuples for ${rows} rows: a plan kept from an empty table reads the whole table for each (${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))})`);
    };
    Object.assign(paths, {
      // A class removed: its lessons go with it, and their dated rows, and what hangs on those, each cascade by its key (ON DELETE CASCADE).
      'ta-bort-klass': async () => {
        await warmByRemoval('probe-sparade-klass-liten');
        const big = await school('probe-sparade-klass-stor', CLASSES, 5, true);
        const classId = await firstClassOf(big.S);
        const rows = Number((await owner!.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "CalendarLessons" WHERE "studentGroupId" = '${classId}'`))[0]!.n);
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
        const before = await seqTuples();
        const started = performance.now();
        await years.remove(big.Y, big.user);
        const seconds = (performance.now() - started) / 1000;
        const used = delta(await seqTuples(), before);
        log(`ta-bort-lasar: ${seconds.toFixed(1)} s, load ${loadavg().map((n) => n.toFixed(0)).join('/')}, ${rows} rows, reads ${JSON.stringify(Object.fromEntries(Object.entries(used).filter(([, n]) => n > 0)))}`);
        assert.equal(await countOf('CalendarLessons', big.S), 0, 'the year\'s lessons went with it');
        keyed('ta-bort-lasar', used, rows);
      },
      // A bulk avbokning (at most 31 days): every row of the days is written into the batch (checked against its lesson by key) and cancelled.
      avbokning: async () => {
        const cancel = (Y: string, from: string, to: string) => ({ academicYearId: Y, name: 'Provdag', cause: 'MANUAL' as const, fromDate: from, toDate: to, scope: 'SCHOOL' as const });
        const small = await school('probe-sparade-avbokning-liten', 2, 1, true, 1);
        await cancellations.create(cancel(small.Y, '2096-09-03', '2096-10-03') as never, small.user);
        const big = await school('probe-sparade-avbokning-stor', CLASSES, 5, true);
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
    void drafts;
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
