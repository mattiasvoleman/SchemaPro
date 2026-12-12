/**
 * Genereras sparande i Utkast för ett publicerat läsår (E9): vad `OptimizationProxyService.writeRegeneration` skriver i en `withRls` på 15 s, mätt som API-rollen.
 *
 *   CLASSES=12 VARIANT=x \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5472/schemapro?schema=public&connection_limit=4' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5472/schemapro' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-genereras-sparande.ts
 *
 * Skolan: `CLASSES` klasser med 25 lektioner i veckan var (en tiondel med en extra klass, en tjugondel med tre namngivna elever), ett publicerat läsår (43 veckor: en klass är
 * 1 075 kalenderrader, tolv klasser 12 900, sextio 64 500) och läget Utkast. Raderna läggs med SQL (mängdvägen: den gamla utläggningen tar en kvart för sextio klasser) och skolan
 * publiceras som en skola publicerar den (`legacyPublish`: raderna finns, så de hoppas över, och publiceringen skriver ögonblicksbilden).
 *
 * Sparandet är det som Genereras skrivning gör i Utkast: det som körs av `writeRegeneration` mot databasen när sökningen är klar: borttagandet av läsårets egna lektioner (`deleteMany`
 * på MasterLessons, och i Utkast raderna som publiceringen känner spelas in av triggern i PublicationPendingRemovals och går vidare till SS12000:s versioner), och skapandet av de nya
 * (`createMany`). Motorns svar, kontrollerna före och ändringsloggen är några uttalanden och räknas inte här; transaktionens gräns är produktionens (regenerationWriteBudgetMs, från antalet lektioner) om inte TIMEOUT säger en annan (en mätning som ska löpa förbi den).
 *
 * Den skriver ut tiden per steg, uttalandena, lasten på värden och, med `EXPLAIN=1`, ställer in auto_explain för API-rollen (log_analyze, log_triggers, nästlade satser) så att
 * serverns logg säger vad varje sats och varje trigger tog (`docker logs`). Dess egen skola (slug probe-sparande-<variant>-<klasser>), borttagen före och efter. Året ligger i 2096.
 */
import { randomUUID } from 'node:crypto';
import { loadavg } from 'node:os';
import { PrismaClient } from '@prisma/client';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { CalendarService } from '../../src/calendar/calendar.service';
import { ScheduleVersionsService } from '../../src/calendar/schedule-versions.service';
import { createPgAdapter } from '../../src/database/pool-config';
import { PrismaService } from '../../src/database/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { DirectReachService } from '../../src/publication/direct-reach.service';
import { DraftService } from '../../src/publication/draft.service';
import { regenerationWriteBudgetMs } from '../../src/optimization/regeneration-write-budget';
import { enterGrundschemaWrite } from '../../src/publication/publish-mode';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const classes = Number(process.env['CLASSES'] ?? '6');
/** The write's limit: the product's own (from the number of lessons the write deletes) unless TIMEOUT says another, for a measurement that is to run past it. */
const timeoutOverride = process.env['TIMEOUT'] ? Number(process.env['TIMEOUT']) : null;
const variant = process.env['VARIANT'] ?? 'x';
/**
 * What the planner knows when the write begins. `stale` (the default): the rows were written a moment ago and nothing has been analyzed, and the table the write fills
 * has held rows before and holds none now (pages in the file, no live rows in the statistics), as a table that publications have settled does. `fresh`: everything analyzed.
 */
const stats = (process.env['STATS'] ?? 'stale') as 'stale' | 'fresh';
const MARKER = 'probe-sparande';
const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

async function main(): Promise<void> {
  const owner = new PrismaClient({ adapter: createPgAdapter(required('PROBE_OWNER_URL')) });
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const sql = (text: string) => owner.$executeRawUnsafe(text);
  const sweep = () => owner.school.deleteMany({ where: { slug: { startsWith: `${MARKER}-` } } });
  await sweep();
  let failed = false;
  try {
    // The functions the write runs under are the migration's (E9, g571). With the bodies from before 20270318090000 this probe passes too: 12 classes took 20 s against 3-6 s, far inside
    // the 90 s that a slow runner needs, so a wall-clock limit cannot tell the two apart and the catalogue is asked instead: no NOT EXISTS over every school's recorded removals, and the EXCEPT.
    const bodies = await owner.$queryRawUnsafe<Array<{ name: string; src: string }>>(
      `SELECT proname AS name, prosrc AS src FROM pg_proc WHERE pronamespace = 'app'::regnamespace AND proname IN ('ss12000_v_lessons', 'ss12000_v_lesson_parts') ORDER BY proname`,
    );
    if (bodies.length !== 2) throw new Error(`expected app.ss12000_v_lessons and app.ss12000_v_lesson_parts, found ${bodies.map((body) => body.name).join(', ') || 'none'}`);
    for (const body of bodies) {
      if (!body.src.includes('EXCEPT') || /NOT EXISTS \(SELECT 1 FROM "PublicationPendingRemovals"/.test(body.src)) {
        throw new Error(`app.${body.name} has the body from before 20270318090000 (a NOT EXISTS over all schools' recorded removals): its plan depends on what the planner knows of that table, and this write is the thing it must not slow down`);
      }
    }
    const [version] = await owner.$queryRawUnsafe<Array<{ v: string }>>("SELECT current_setting('server_version') AS v");
    if (process.env['EXPLAIN']) {
      await owner.$executeRawUnsafe(`ALTER ROLE app_authenticated SET session_preload_libraries = 'auto_explain'`);
      for (const [key, value] of [
        ['log_min_duration', process.env['EXPLAIN_MS'] ?? '300'],
        ['log_analyze', 'on'],
        ['log_buffers', 'on'],
        ['log_triggers', 'on'],
        ['log_nested_statements', 'on'],
        ['log_timing', 'on'],
      ] as const) {
        await owner.$executeRawUnsafe(`ALTER ROLE app_authenticated SET auto_explain.${key} = '${value}'`);
      }
    }
    const slug = `${MARKER}-${variant}-${classes}`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
    const admin = await owner.user.create({
      data: { schoolId: school.id, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'Admin', lastName: 'Sparande', email: `admin-${slug}@probe.example.com`, adminProfile: 'FULL' },
    });
    const year = await owner.academicYear.create({
      data: { schoolId: school.id, name: slug, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true },
    });
    const S = school.id;
    const Y = year.id;
    await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${S}','${Y}','K'||g,'CLASS',4+(g % 6),now() FROM generate_series(1,${classes}) g`);
    await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") SELECT gen_random_uuid(),'${S}','Ä'||g,now() FROM generate_series(1,10) g`);
    await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'TEACHER','L'||g,'Sparande','l'||g||'-${slug}@probe.example.com',now() FROM generate_series(1,${Math.max(8, classes * 2)}) g`);
    await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt","studentGroupId") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'STUDENT','E'||g,'Sparande','e'||g||'-${slug}@probe.example.com',now(),(SELECT "id" FROM "StudentGroups" WHERE "schoolId"='${S}' AND "name"='K1') FROM generate_series(1,60) g`);
    await sql(`
      INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","isGenerated","updatedAt")
      SELECT gen_random_uuid(),'${S}','${Y}',
             (SELECT "id" FROM "Subjects" WHERE "schoolId"='${S}' AND "name"='Ä'||(1+((k.n + d + h) % 10))),
             k."id",
             (SELECT "id" FROM "Users" WHERE "schoolId"='${S}' AND "firstName"='L'||(1+((k.n + d*5 + h) % ${Math.max(8, classes * 2)}))),
             d, make_time(7+h,0,0), make_time(8+h,0,0), true, now()
        FROM (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') k, generate_series(1,5) d, generate_series(1,5) h`);
    if (classes > 1) {
      // An extra class is busy with the lesson it is an extra class of: the next class's own lesson at that hour goes (the timetable has no hour to spare), and a class that is itself such a
      // host at that hour is left alone, so that no class stands in two lessons at once (the trigger of 20270331090000, D1).
      await sql(`
        WITH hosts AS (
          SELECT m."id", m."dayOfWeek" d, m."startTime" st, m."studentGroupId" g, (k.n % ${classes}) + 1 AS partner_n
            FROM "MasterLessons" m JOIN (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') k ON k."id" = m."studentGroupId"
           WHERE m."schoolId"='${S}' AND abs(hashtext(m."id"::text)) % 10 = 0),
        joint AS (
          SELECT h."id", h.d, h.st, p."id" AS partner
            FROM hosts h JOIN (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') p ON p.n = h.partner_n
           WHERE NOT EXISTS (SELECT 1 FROM hosts h2 WHERE h2.g = p."id" AND h2.d = h.d AND h2.st = h.st)),
        gone AS (
          DELETE FROM "MasterLessons" x USING joint j WHERE x."schoolId"='${S}' AND x."studentGroupId" = j.partner AND x."dayOfWeek" = j.d AND x."startTime" = j.st AND x."id" <> j."id" RETURNING x."id")
        INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") SELECT '${S}', j."id", j.partner FROM joint j`);
    }
    await sql(`
      INSERT INTO "MasterLessonStudents" ("schoolId","masterLessonId","studentId")
      SELECT '${S}', m."id", p."id"
        FROM "MasterLessons" m CROSS JOIN LATERAL (SELECT u."id" FROM "Users" u WHERE u."schoolId"='${S}' AND u."role"='STUDENT' ORDER BY md5(u."id"::text || m."id"::text) LIMIT 3) p
       WHERE m."schoolId"='${S}' AND abs(hashtext(m."id"::text)) % 20 = 1`);
    // The rows a publication leaves (the set path: legacyPublish then skips them as already there): a row on every day each lesson runs on, its lead teacher, and the copy of its
    // extra classes and named pupils.
    await sql(`
      INSERT INTO "CalendarLessons" ("id","schoolId","masterLessonId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
      SELECT gen_random_uuid(), m."schoolId", m."id", m."subjectId", m."studentGroupId", d::date,
             (d::date + m."startTime") AT TIME ZONE 'Europe/Stockholm', (d::date + m."endTime") AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()
        FROM "MasterLessons" m, generate_series('${YEAR_START}'::date, '${YEAR_END}'::date, '1 day') d
       WHERE m."schoolId"='${S}' AND extract(isodow from d) = m."dayOfWeek"`);
    await sql(`INSERT INTO "CalendarLessonTeachers" ("schoolId","calendarLessonId","teacherId","role") SELECT c."schoolId", c."id", m."teacherId", 'LEAD' FROM "CalendarLessons" c JOIN "MasterLessons" m ON m."id" = c."masterLessonId" WHERE c."schoolId"='${S}' AND m."teacherId" IS NOT NULL`);
    await sql(`INSERT INTO "CalendarLessonGroups" ("schoolId","calendarLessonId","studentGroupId") SELECT c."schoolId", c."id", g."studentGroupId" FROM "CalendarLessons" c JOIN "MasterLessonGroups" g ON g."masterLessonId" = c."masterLessonId" WHERE c."schoolId"='${S}'`);
    await sql(`INSERT INTO "CalendarLessonStudents" ("schoolId","calendarLessonId","studentId") SELECT c."schoolId", c."id", p."studentId" FROM "CalendarLessons" c JOIN "MasterLessonStudents" p ON p."masterLessonId" = c."masterLessonId" WHERE c."schoolId"='${S}'`);
    // History a school that has regenerated before carries: rows whose lesson is gone (orphans, past days), and the pending removals of OTHER schools in the same table.
    const orphans = Number(process.env['ORPHANS'] ?? '0');
    if (orphans > 0) {
      await sql(`
        INSERT INTO "CalendarLessons" ("id","schoolId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
        SELECT gen_random_uuid(), '${S}', (SELECT "id" FROM "Subjects" WHERE "schoolId"='${S}' ORDER BY "id" LIMIT 1), (SELECT "id" FROM "StudentGroups" WHERE "schoolId"='${S}' ORDER BY "id" LIMIT 1),
               ('2095-01-01'::date + (g % 500)), ('2095-01-01'::date + (g % 500) + time '08:00') AT TIME ZONE 'Europe/Stockholm', ('2095-01-01'::date + (g % 500) + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()
          FROM generate_series(1, ${orphans}) g`);
    }
    const otherPending = Number(process.env['OTHERPENDING'] ?? '0');
    if (otherPending > 0) {
      const other = await owner.school.create({ data: { name: `${slug}-annan`, slug: `${slug}-annan`, timezone: 'Europe/Stockholm' } });
      const otherYear = await owner.academicYear.create({ data: { schoolId: other.id, name: `${slug}-annan`, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
      await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") VALUES (gen_random_uuid(),'${other.id}','${otherYear.id}','X','CLASS',5,now())`);
      await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") VALUES (gen_random_uuid(),'${other.id}','X',now())`);
      await sql(`
        INSERT INTO "CalendarLessons" ("id","schoolId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
        SELECT gen_random_uuid(), '${other.id}', (SELECT "id" FROM "Subjects" WHERE "schoolId"='${other.id}'), (SELECT "id" FROM "StudentGroups" WHERE "schoolId"='${other.id}'),
               ('2096-09-01'::date + (g % 200)), ('2096-09-01'::date + (g % 200) + time '08:00') AT TIME ZONE 'Europe/Stockholm', ('2096-09-01'::date + (g % 200) + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()
          FROM generate_series(1, ${otherPending}) g`);
      await sql(`DO $$ BEGIN PERFORM set_config('app.recording_pending_removals','on',true);
        INSERT INTO "PublicationPendingRemovals" ("calendarLessonId","schoolId","academicYearId","masterLessonId","reconcilable")
        SELECT c."id", c."schoolId", '${otherYear.id}', gen_random_uuid(), true FROM "CalendarLessons" c WHERE c."schoolId"='${other.id}';
        PERFORM set_config('app.recording_pending_removals','off',true); END $$`);
    }
    if (stats === 'fresh') await sql('ANALYZE "CalendarLessons"');
    const [built] = await owner.$queryRawUnsafe<Array<{ masters: bigint; rows: bigint }>>(
      `SELECT (SELECT count(*) FROM "MasterLessons" WHERE "schoolId"='${S}') masters, (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId"='${S}') rows`,
    );

    const timeoutMs = timeoutOverride ?? regenerationWriteBudgetMs(Number(built!.masters));
    const adminUser: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
    const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
    const calendar = new CalendarService(api);
    const versions = new ScheduleVersionsService(api, notifications);
    const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
    const publications = new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
    const drafts = new DraftService(api, calendar, versions, realtime);
    await publications.legacyPublish({ academicYearId: Y, fromDate: YEAR_START }, adminUser);
    await new DirectReachService(api).acknowledge(adminUser);
    await drafts.switchMode('DRAFT', adminUser);
    if (stats === 'fresh') await sql('ANALYZE');
    if (stats === 'stale') {
      // What the planner knows of the table the write fills: it is empty in a school that has never regenerated in Utkast (the other schools' rows are few), so its statistics say
      // "one row" while the write puts a row in it for every published lesson, in the same transaction.
      // (Deterministic: the table has held rows before and holds none now, as one that publications have settled does: pages in the file and no live rows in the statistics.
      // VACUUM leaves the empty pages in the file (TRUNCATE false), so the estimate stays at one row however many the write adds.)
      const stale = await owner.school.create({ data: { name: `${slug}-gammal`, slug: `${slug}-gammal`, timezone: 'Europe/Stockholm' } });
      const staleYear = await owner.academicYear.create({ data: { schoolId: stale.id, name: `${slug}-gammal`, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true } });
      await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") VALUES (gen_random_uuid(),'${stale.id}','${staleYear.id}','X','CLASS',5,now())`);
      await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") VALUES (gen_random_uuid(),'${stale.id}','X',now())`);
      await sql(`
        INSERT INTO "CalendarLessons" ("id","schoolId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
        SELECT gen_random_uuid(), '${stale.id}', (SELECT "id" FROM "Subjects" WHERE "schoolId"='${stale.id}'), (SELECT "id" FROM "StudentGroups" WHERE "schoolId"='${stale.id}'),
               ('2096-09-01'::date + (g % 200)), ('2096-09-01'::date + (g % 200) + time '08:00') AT TIME ZONE 'Europe/Stockholm', ('2096-09-01'::date + (g % 200) + time '09:00') AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()
          FROM generate_series(1, 30000) g`);
      await sql(`DO $$ BEGIN PERFORM set_config('app.recording_pending_removals','on',true);
        INSERT INTO "PublicationPendingRemovals" ("calendarLessonId","schoolId","academicYearId","masterLessonId","reconcilable")
        SELECT c."id", c."schoolId", '${staleYear.id}', gen_random_uuid(), true FROM "CalendarLessons" c WHERE c."schoolId"='${stale.id}';
        PERFORM set_config('app.recording_pending_removals','off',true); END $$`);
      await sql(`DELETE FROM "PublicationPendingRemovals" WHERE "schoolId"='${stale.id}'`);
      await sql(`VACUUM (ANALYZE, TRUNCATE false) "PublicationPendingRemovals"`);
    }
    const [state] = await owner.$queryRawUnsafe<Array<{ relpages: number; reltuples: number }>>(`SELECT relpages, reltuples::float8 AS reltuples FROM pg_class WHERE relname = 'PublicationPendingRemovals'`);
    console.log(`[${variant}] STATS=${stats}; PublicationPendingRemovals before the write: relpages=${state!.relpages} reltuples=${state!.reltuples}`);
    console.log(`[${variant}] PostgreSQL ${version!.v}; ${classes} classes, ${built!.masters} lessons a week, ${built!.rows} published rows; draft mode; the write has ${timeoutMs} ms`);

    if (process.env['SEEDONLY']) {
      console.log(`[${variant}] SEEDONLY: school ${S}, year ${Y}; the school is left in the database (KEEP) for a measurement by hand`);
      process.env['KEEP'] = '1';
      return;
    }

    // What a regeneration's write does in Utkast: the year's own lessons deleted (their published rows are recorded for the next publication and the SS12000 flow is told),
    // and the new ones created.
    const stages: Array<[string, number]> = [];
    const load0 = loadavg().map((n) => n.toFixed(1)).join(' / ');
    const started = performance.now();
    let outcome = 'written';
    try {
      await api.withRls(
        adminUser,
        async (tx) => {
          const mark = async <T>(label: string, work: () => Promise<T>): Promise<T> => {
            const at = performance.now();
            try {
              return await work();
            } finally {
              stages.push([label, (performance.now() - at) / 1000]);
            }
          };
          await mark('enter the grundschema write', () => enterGrundschemaWrite(tx, S));
          const drafted = await mark('read the draft', () => tx.masterLesson.findMany({ where: { academicYearId: Y, isLocked: false, isGenerated: true }, select: { id: true } }));
          const removed = await mark(`DELETE FROM "MasterLessons" (${drafted.length} lessons)`, () =>
            tx.masterLesson.deleteMany({ where: { academicYearId: Y, isGenerated: true, isLocked: false } }),
          );
          const subjects = await tx.subject.findMany({ where: { schoolId: S }, select: { id: true } });
          const groups = await tx.studentGroup.findMany({ where: { schoolId: S }, select: { id: true } });
          // A timetable the rule of D1 lets be written (20270331090000, judged at COMMIT, with the rule on as in production): a class holds one lesson at a time. The lessons go round the classes, and a class's nth
          // lesson takes the nth of its twenty-five hours of the week (five days of five hours), so no class stands in two lessons at once and the world has no teacher to be held twice.
          if (removed.count > groups.length * 25) throw new Error(`${removed.count} lessons do not fit ${groups.length} classes of 25 hours a week`);
          const data = Array.from({ length: removed.count }, (_unused, index) => {
            const hour = Math.floor(index / groups.length);
            return {
              schoolId: S,
              academicYearId: Y,
              subjectId: subjects[index % subjects.length]!.id,
              studentGroupId: groups[index % groups.length]!.id,
              dayOfWeek: 1 + (hour % 5),
              startTime: new Date(`1970-01-01T${String(8 + Math.floor(hour / 5)).padStart(2, '0')}:00:00.000Z`),
              endTime: new Date(`1970-01-01T${String(9 + Math.floor(hour / 5)).padStart(2, '0')}:00:00.000Z`),
              isGenerated: true,
            };
          });
          await mark(`INSERT INTO "MasterLessons" (${data.length} lessons)`, () => tx.masterLesson.createMany({ data }));
        },
        { timeoutMs },
      );
    } catch (error) {
      outcome = `FAILED: ${error instanceof Error ? error.message.split('\n').filter(Boolean).slice(-1)[0]!.slice(0, 200) : String(error)}`;
    }
    const seconds = (performance.now() - started) / 1000;
    const [pending] = await owner.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) n FROM "PublicationPendingRemovals" WHERE "schoolId"='${S}'`);
    console.log(
      `[${variant}] PostgreSQL ${version!.v} CLASSES=${classes}: ${outcome} after ${seconds.toFixed(1)} s (limit ${(timeoutMs / 1000).toFixed(0)} s); recorded for the publication: ${pending!.n}; ` +
        `stages: ${stages.map(([label, took]) => `${label} ${took.toFixed(1)} s`).join(' | ')}; load before ${load0}, after ${loadavg().map((n) => n.toFixed(1)).join(' / ')}`,
    );
    if (process.env['MAX_SECONDS']) {
      const limit = Number(process.env['MAX_SECONDS']);
      if (outcome !== 'written') throw new Error(`the write did not go through: ${outcome}`);
      if (seconds > limit) throw new Error(`the write took ${seconds.toFixed(1)} s, over the ${limit} s the probe is held to`);
    }
  } catch (error) {
    failed = true;
    console.error(`[${variant}] FAIL: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
    if (process.env['EXPLAIN']) {
      await owner.$executeRawUnsafe('ALTER ROLE app_authenticated RESET session_preload_libraries').catch(() => undefined);
      for (const key of ['log_min_duration', 'log_analyze', 'log_buffers', 'log_triggers', 'log_nested_statements', 'log_timing']) {
        await owner.$executeRawUnsafe(`ALTER ROLE app_authenticated RESET auto_explain.${key}`).catch(() => undefined);
      }
    }
    if (!process.env['KEEP']) await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
