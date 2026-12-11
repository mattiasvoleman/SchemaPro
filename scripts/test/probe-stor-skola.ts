/**
 * En publicering i Utkast i en stor skola (E9, "Publiceringen klarar en stor skola") against a real database, as the API role under RLS, through the real services.
 *
 *   CLASSES=8|24|32|56 CHANGED=0|10 VARIANT=<label> \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=8' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-stor-skola.ts
 *
 * A school that makes its lessons again in Utkast (a regeneration, a restore of lessons that are not paired) records every upcoming published row for the publication
 * that follows (PublicationPendingRemovals), and the publication settles each one: adopts it by content or takes it. The size of the school is `CLASSES` classes of 25 lessons a
 * week over 43 weeks, so 8 classes are 8 640 rows, 24 are 25 920, 32 are 34 560 and 56 are 60 480. The rows are written by SQL (the owner), as a publication of that size
 * does not fit its own transaction, and the draft is made by the same SQL: every lesson is made again under a new id, CHANGED % of them with another extra class.
 *
 * What it measures, once per run: the time of the publication, the statements the client sent for it (counted at the driver), the load of the host before and after
 * (a number of the host, not of the code: read the time beside it), and what the publication did. What it asserts: every row is accounted for (adopted or taken and laid
 * again), the rows of the lessons that did not change were adopted and kept what they carried (a note, a vikarie), and the publication stayed inside its transaction.
 * A school above the database's bind limit (32 767 parameters, one per row for each relation the read loads) used to fail on the read; a school above ~16 000 rows
 * used to fail on the time (one UPDATE per row, 7 ms each, in a 120 s transaction).
 *
 * With KEPT over 0 that percent of the lessons are not made again: they keep their ids and get a room of their own, so the publication carries them (hold-lesson-rows.ts,
 * holdRowsForCarry) while the rest of the school's rows wait as pending removals (g692 L-3: with every lesson made again the publication holds nothing of its own, and
 * the plan of the hold over a record without statistics was never run).
 *
 * With CHANGED over 0 every third row of the lessons that are going to change is cancelled: a cancelled row ahead is adopted by the lesson made again and given its participants
 * (rewriteCopies, E9, g561 L-5: no row of this probe did that before), and the probe asserts that each is still cancelled and carries the new lesson's classes.
 *
 * Each in a school of its own (slug <marker>-<variant>-<changed>-<classes>), swept whole after and before. The year is in 2096, so every day of it lies ahead.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { loadavg } from 'node:os';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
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
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const variant = process.env['VARIANT'] ?? 'x';
const changedPct = Number(process.env['CHANGED'] ?? '0');
const keptPct = Number(process.env['KEPT'] ?? '0');
/** The lessons KEPT keeps (by their id, so the same ones every time the SQL asks). */
const kept = (column: string) => `abs(hashtext(${column}::text)) % 100 < ${keptPct}`;
const classes = Number(process.env['CLASSES'] ?? '8');
const MARKER = 'probe-stor-skola';
const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

/** The statements the client sends while `body` runs, counted at the driver (every query of every connection), with how long each took. */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[]; slow: Array<{ ms: number; text: string }> }> {
  const sent: string[] = [];
  const slow: Array<{ ms: number; text: string }> = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    const short = String(text).replace(/\s+/g, ' ').trim().slice(0, 90);
    sent.push(short);
    const started = performance.now();
    const answer = query.apply(this, args);
    if (answer instanceof Promise) {
      const finish = () => {
        const ms = performance.now() - started;
        slow.push({ ms, text: short });
        if (ms > 3000) console.log(`        (a statement took ${(ms / 1000).toFixed(1)} s: ${short})`);
      };
      void answer.then(finish, finish);
    }
    return answer;
  };
  try {
    return { result: await body(), sent, slow };
  } finally {
    prototype.query = query;
  }
}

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
    const slug = `${MARKER}-${variant}-${changedPct}-${classes}`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
    const admin = await owner.user.create({
      data: { schoolId: school.id, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'Admin', lastName: 'Skala', email: `admin-${slug}@probe.example.com`, adminProfile: 'FULL' },
    });
    const year = await owner.academicYear.create({
      data: { schoolId: school.id, name: slug, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true },
    });
    const S = school.id;
    const Y = year.id;
    // The classes, ten subjects, forty teachers and 120 named pupils (in the first class), all by SQL.
    await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${S}','${Y}','K'||g,'CLASS',7,now() FROM generate_series(1,${classes}) g`);
    await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") SELECT gen_random_uuid(),'${S}','Ä'||g,now() FROM generate_series(1,10) g`);
    const teachers = Math.max(40, classes);
    await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'TEACHER','L'||g,'Skala','l'||g||'-${slug}@probe.example.com',now() FROM generate_series(1,${teachers}) g`);
    await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt","studentGroupId") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'STUDENT','E'||g,'Skala','e'||g||'-${slug}@probe.example.com',now(),(SELECT "id" FROM "StudentGroups" WHERE "schoolId"='${S}' AND "name"='K1') FROM generate_series(1,120) g`);
    // 25 lessons a week for each class (5 days x 5 hours). A teacher is held once at a time (the trigger of 20270331090000, D1): at one hour the classes have different teachers (a teacher
    // for each class at least, forty for a school of up to forty classes).
    await sql(`
      INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
      SELECT gen_random_uuid(),'${S}','${Y}',
             (SELECT "id" FROM "Subjects" WHERE "schoolId"='${S}' AND "name"='Ä'||(1+((k.n + d + h) % 10))),
             k."id",
             (SELECT "id" FROM "Users" WHERE "schoolId"='${S}' AND "firstName"='L'||(1+((k.n + d*5 + h) % ${teachers}))),
             d, make_time(7+h,0,0), make_time(8+h,0,0), now()
        FROM (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') k, generate_series(1,5) d, generate_series(1,5) h`);
    // 10 % of them with one extra class, 5 % with three named pupils. An extra class is busy with the lesson it is an extra class of: the next class's own lesson at that hour goes (the
    // timetable has no hour to spare), and a class that is itself such a host at that hour is left alone, so that no class stands in two lessons at once (the trigger of 20270331090000, D1).
    await sql(`
      WITH hosts AS (
        SELECT m."id", m."dayOfWeek" d, m."startTime" st, m."studentGroupId" g, k.n, (k.n % ${classes}) + 1 AS partner_n
          FROM "MasterLessons" m JOIN (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') k ON k."id" = m."studentGroupId"
         WHERE m."schoolId"='${S}' AND abs(hashtext(m."id"::text)) % 10 = 0 AND ${classes} > 1),
      joint AS (
        SELECT h."id", h.d, h.st, p."id" AS partner
          FROM hosts h JOIN (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') p ON p.n = h.partner_n
         WHERE NOT EXISTS (SELECT 1 FROM hosts h2 WHERE h2.g = p."id" AND h2.d = h.d AND h2.st = h.st)),
      gone AS (
        DELETE FROM "MasterLessons" x USING joint j WHERE x."schoolId"='${S}' AND x."studentGroupId" = j.partner AND x."dayOfWeek" = j.d AND x."startTime" = j.st AND x."id" <> j."id" RETURNING x."id")
      INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") SELECT '${S}', j."id", j.partner FROM joint j`);
    await sql(`
      INSERT INTO "MasterLessonStudents" ("schoolId","masterLessonId","studentId")
      SELECT '${S}', m."id", p."id"
        FROM "MasterLessons" m CROSS JOIN LATERAL (SELECT u."id" FROM "Users" u WHERE u."schoolId"='${S}' AND u."role"='STUDENT' ORDER BY md5(u."id"::text || m."id"::text) LIMIT 3) p
       WHERE m."schoolId"='${S}' AND abs(hashtext(m."id"::text)) % 20 = 1`);
    // The published rows: every date of the year on the lesson's weekday, with the LEAD teacher and the copies.
    await sql(`
      INSERT INTO "CalendarLessons" ("id","schoolId","masterLessonId","subjectId","studentGroupId","date","startsAt","endsAt","status","updatedAt")
      SELECT gen_random_uuid(),'${S}',m."id",m."subjectId",m."studentGroupId",d::date,
             ((d::date + m."startTime") AT TIME ZONE 'Europe/Stockholm'), ((d::date + m."endTime") AT TIME ZONE 'Europe/Stockholm'), 'SCHEDULED', now()
        FROM "MasterLessons" m, generate_series('${YEAR_START}'::date, '${YEAR_END}'::date, '1 day') d
       WHERE m."schoolId"='${S}' AND extract(isodow FROM d) = m."dayOfWeek"`);
    await sql(`INSERT INTO "CalendarLessonTeachers" ("schoolId","calendarLessonId","teacherId","role") SELECT '${S}', c."id", m."teacherId", 'LEAD' FROM "CalendarLessons" c JOIN "MasterLessons" m ON m."id" = c."masterLessonId" WHERE c."schoolId"='${S}'`);
    await sql(`INSERT INTO "CalendarLessonGroups" ("schoolId","calendarLessonId","studentGroupId") SELECT '${S}', c."id", g."studentGroupId" FROM "CalendarLessons" c JOIN "MasterLessonGroups" g ON g."masterLessonId" = c."masterLessonId" WHERE c."schoolId"='${S}'`);
    await sql(`INSERT INTO "CalendarLessonStudents" ("schoolId","calendarLessonId","studentId") SELECT '${S}', c."id", p."studentId" FROM "CalendarLessons" c JOIN "MasterLessonStudents" p ON p."masterLessonId" = c."masterLessonId" WHERE c."schoolId"='${S}'`);
    // What the school did on some of the days: a note on 1 % of the rows (a day operation an adoption must keep).
    await sql(`UPDATE "CalendarLessons" SET "note" = 'Prov i dag' WHERE "schoolId"='${S}' AND abs(hashtext("id"::text)) % 100 = 3`);
    // The lessons that the regeneration below changes (the same condition), every third of their rows cancelled.
    if (changedPct > 0) {
      await sql(`
        UPDATE "CalendarLessons" c SET "status" = 'CANCELLED'
         WHERE c."schoolId"='${S}' AND abs(hashtext(c."masterLessonId"::text)) % 100 < ${changedPct}
           AND NOT EXISTS (SELECT 1 FROM "MasterLessonGroups" e WHERE e."masterLessonId" = c."masterLessonId") AND abs(hashtext(c."id"::text)) % 3 = 0`);
    }
    const [cancelledBefore] = await owner.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM "CalendarLessons" WHERE "schoolId"='${S}' AND "status"='CANCELLED'`);
    const [built] = await owner.$queryRawUnsafe<{ rows: bigint; groups: bigint; pupils: bigint; noted: bigint }[]>(
      `SELECT (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId"='${S}') rows, (SELECT count(*) FROM "CalendarLessonGroups" WHERE "schoolId"='${S}') groups,
              (SELECT count(*) FROM "CalendarLessonStudents" WHERE "schoolId"='${S}') pupils, (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId"='${S}' AND "note" IS NOT NULL) noted`,
    );
    const rows = Number(built!.rows);
    console.log(`[${variant}] built: rows=${rows} groupCopies=${built!.groups} pupilCopies=${built!.pupils} noted=${built!.noted}`);

    const adminUser: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
    const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
    const calendar = new CalendarService(api);
    const versions = new ScheduleVersionsService(api, notifications);
    const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
    const publications = new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
    const drafts = new DraftService(api, calendar, versions, realtime);
    await new DirectReachService(api).acknowledge(adminUser);
    await drafts.switchMode('DRAFT', adminUser);

    // The record is written in one transaction with the regeneration, so when the publication reads it the planner knows nothing of it: it was empty the last time it was
    // looked at, and it is not looked at again before the publication (autovacuum is a minute behind). That is the state of a real school, and it is the one a plan that
    // joins the record with the calendar goes wrong in, so the run is made in it whatever the clock of autovacuum says.
    await sql(`ANALYZE "PublicationPendingRemovals"`);
    await sql(`ALTER TABLE "PublicationPendingRemovals" SET (autovacuum_enabled = false)`);
    // The extra class a changed lesson gets is a class for each class (X1, X2 ...), made after the lessons are laid so that it has none of its own: the timetable above has no free hour in
    // any class, and a class is held once at a time (the trigger of 20270331090000, D1), so one of the K classes would stand in two lessons at that hour. A class has one lesson at an hour,
    // so its X is in one lesson at a time.
    if (changedPct > 0) await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${S}','${Y}','X'||g,'CLASS',7,now() FROM generate_series(1,${classes}) g`);
    // A regeneration: every lesson made again under a new id (CHANGED % of them with another extra class), the old ones deleted (the trigger records their rows).
    await owner.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`CREATE TEMP TABLE scale_map ON COMMIT DROP AS SELECT "id" AS "old", gen_random_uuid() AS "new" FROM "MasterLessons" WHERE "schoolId"='${S}' AND NOT (${kept('"id"')})`);
        await tx.$executeRawUnsafe(`
          INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
          SELECT x."new",m."schoolId",m."academicYearId",m."subjectId",m."studentGroupId",m."teacherId",m."dayOfWeek",m."startTime",m."endTime",now() FROM "MasterLessons" m JOIN scale_map x ON x."old"=m."id"`);
        await tx.$executeRawUnsafe(`INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId") SELECT g."schoolId", x."new", g."studentGroupId" FROM "MasterLessonGroups" g JOIN scale_map x ON x."old"=g."masterLessonId"`);
        await tx.$executeRawUnsafe(`INSERT INTO "MasterLessonStudents" ("schoolId","masterLessonId","studentId") SELECT g."schoolId", x."new", g."studentId" FROM "MasterLessonStudents" g JOIN scale_map x ON x."old"=g."masterLessonId"`);
        if (changedPct > 0) {
          await tx.$executeRawUnsafe(`
            INSERT INTO "MasterLessonGroups" ("schoolId","masterLessonId","studentGroupId")
            SELECT '${S}', x."new", (SELECT s."id" FROM "StudentGroups" s JOIN "StudentGroups" own ON own."id" = m."studentGroupId" WHERE s."schoolId"='${S}' AND s."name" = 'X' || substr(own."name",2))
              FROM scale_map x JOIN "MasterLessons" m ON m."id" = x."old"
             WHERE abs(hashtext(x."old"::text)) % 100 < ${changedPct} AND NOT EXISTS (SELECT 1 FROM "MasterLessonGroups" e WHERE e."masterLessonId" = x."old")`);
        }
        await tx.$executeRawUnsafe(`DELETE FROM "MasterLessons" WHERE "id" IN (SELECT "old" FROM scale_map)`);
        if (keptPct > 0) {
          await tx.$executeRawUnsafe(`INSERT INTO "Rooms" ("id","schoolId","name","capacity","updatedAt") SELECT gen_random_uuid(),'${S}','Egen '||m."id",30,now() FROM "MasterLessons" m WHERE m."schoolId"='${S}' AND ${kept('m."id"')}`);
          await tx.$executeRawUnsafe(`UPDATE "MasterLessons" m SET "roomId" = r."id" FROM "Rooms" r WHERE r."schoolId"='${S}' AND r."name" = 'Egen '||m."id"`);
        }
      },
      { timeout: 600_000 },
    );
    const [pending] = await owner.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM "PublicationPendingRemovals" WHERE "schoolId"='${S}'`);
    console.log(`[${variant}] recorded rows to settle: ${pending!.n}`);
    const [keptRows] = await owner.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM "CalendarLessons" c WHERE c."schoolId"='${S}' AND c."masterLessonId" IN (SELECT m."id" FROM "MasterLessons" m WHERE m."schoolId"='${S}' AND m."roomId" IS NOT NULL)`);
    assert.equal(Number(pending!.n), rows - Number(keptRows!.n), 'every upcoming row of a lesson made again is recorded');
    assert.ok(keptPct === 0 || Number(keptRows!.n) > 0, 'KEPT keeps some lessons');

    if (process.env['EXPLAIN']) {
      // A diagnosis: the plan of the first chunk of the read, as the API role (row security adds its own conditions to every table the read touches).
      if (process.env['EXPLAIN'] === 'analyze') await sql(`ANALYZE "CalendarLessons", "CalendarLessonTeachers", "CalendarLessonGroups", "CalendarLessonStudents", "PublicationPendingRemovals", "AttendanceRecords", "LessonLogs"`);
      const plan = await api.withRls(adminUser, (tx) =>
        tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': string }>>(`EXPLAIN (ANALYZE, BUFFERS)
          SELECT r."calendarLessonId", r."masterLessonId", c."date"::text AS "date", c."startsAt", c."endsAt", c."subjectId", c."studentGroupId", c."status"::text AS "status", c."roomId",
                 (c."note" IS NOT NULL AND c."note" <> '') AS "noted",
                 ARRAY(SELECT g."studentGroupId" FROM "CalendarLessonGroups" g WHERE g."calendarLessonId" = c."id") AS "extraGroupIds",
                 ARRAY(SELECT p."studentId" FROM "CalendarLessonStudents" p WHERE p."calendarLessonId" = c."id" AND p."moveId" IS NULL) AS "pupilIds",
                 EXISTS (SELECT 1 FROM "CalendarLessonTeachers" t WHERE t."calendarLessonId" = c."id" AND t."role" = 'SUBSTITUTE') AS "substitute",
                 EXISTS (SELECT 1 FROM "AttendanceRecords" a WHERE a."calendarLessonId" = c."id") AS "attended",
                 EXISTS (SELECT 1 FROM "LessonLogs" l WHERE l."calendarLessonId" = c."id") AS "logged"
            FROM "PublicationPendingRemovals" r JOIN "CalendarLessons" c ON c."id" = r."calendarLessonId" AND c."schoolId" = r."schoolId"
           WHERE r."academicYearId" = '${Y}'::uuid AND c."date" >= '${YEAR_START}'::date AND c."date" <= '${YEAR_END}'::date AND r."calendarLessonId" > '00000000-0000-0000-0000-000000000000'::uuid
           ORDER BY r."calendarLessonId" LIMIT 5000`),
      );
      console.log(plan.map((line) => line['QUERY PLAN']).join('\n'));
      return;
    }

    const load0 = loadavg().map((n) => n.toFixed(1)).join(' / ');
    const started = performance.now();
    const { result: outcome, sent, slow } = await statementsDuring(() => publications.publish({ academicYearId: Y, acknowledgeWarnings: true }, adminUser));
    const seconds = (performance.now() - started) / 1000;
    const load1 = loadavg().map((n) => n.toFixed(1)).join(' / ');
    const by = new Map<string, number>();
    for (const text of sent) by.set(text.slice(0, 60), (by.get(text.slice(0, 60)) ?? 0) + 1);
    const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([text, n]) => `${n} x ${text}`);
    console.log(
      `[${variant}] CLASSES=${classes} CHANGED=${changedPct}%: publish took ${seconds.toFixed(1)} s; adopted=${outcome.draft!.adopted} removed=${outcome.draft!.removed} created=${outcome.result.created}; ` +
        `statements=${sent.length}; load 1/5/15 min before ${load0}, after ${load1}`,
    );
    console.log(`[${variant}] most sent: ${top.join(' | ')}`);
    const longest = [...slow].sort((a, b) => b.ms - a.ms).slice(0, 14).map((entry) => `${(entry.ms / 1000).toFixed(1)} s ${entry.text.slice(0, 70)}`);
    console.log(`[${variant}] slowest: ${longest.join(' | ')}`);
    console.log(`[${variant}] statements took ${(slow.reduce((sum, entry) => sum + entry.ms, 0) / 1000).toFixed(1)} s of the ${seconds.toFixed(1)} s (the rest is the process: reading what came back and matching it)`);

    // Every row is accounted for, and the rows of the lessons that did not change are the very rows that were there, with what they carried.
    const [after] = await owner.$queryRawUnsafe<{ rows: bigint; noted: bigint; pending: bigint }[]>(
      `SELECT (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId"='${S}') rows,
              (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId"='${S}' AND "note" IS NOT NULL) noted,
              (SELECT count(*) FROM "PublicationPendingRemovals" WHERE "schoolId"='${S}') pending`,
    );
    assert.equal(Number(after!.pending), 0, 'nothing is left recorded');
    if (changedPct > 0) {
      const [cancelled] = await owner.$queryRawUnsafe<{ n: bigint; same: bigint }[]>(
        `SELECT count(*) n, count(*) FILTER (WHERE
                  ARRAY(SELECT g."studentGroupId" FROM "CalendarLessonGroups" g WHERE g."calendarLessonId" = c."id" ORDER BY 1)
                  = ARRAY(SELECT m."studentGroupId" FROM "MasterLessonGroups" m WHERE m."masterLessonId" = c."masterLessonId" ORDER BY 1)) same
           FROM "CalendarLessons" c WHERE c."schoolId"='${S}' AND c."status"='CANCELLED'`,
      );
      assert.ok(Number(cancelledBefore!.n) > 0, 'the run cancels rows of the lessons that change');
      assert.equal(Number(cancelled!.n), Number(cancelledBefore!.n), 'every cancelled row is still there and still cancelled');
      assert.equal(Number(cancelled!.same), Number(cancelled!.n), "and carries the classes of the lesson it belongs to now");
      console.log(`[${variant}] cancelled rows adopted and given the new classes: ${cancelled!.n}`);
    }
    assert.equal(outcome.draft!.adopted + outcome.draft!.removed, Number(pending!.n), 'every recorded row was adopted or taken');
    if (keptPct > 0) {
      assert.equal(outcome.draft!.moved, Number(keptRows!.n), 'the rows of the lessons kept are carried to their new rooms');
      // The hold of the carry (settlePendingRemovals locks inside a count, so this one alone begins the statement).
      assert.ok(sent.some((text) => text.startsWith('SELECT 1 FROM "CalendarLessons" WHERE "id" = ANY(')), 'the publication held the rows it carries with the pending ones');
    }
    assert.equal(Number(after!.rows), rows, 'and the calendar has as many rows as before (the taken ones are laid out again)');
    if (changedPct === 0) {
      assert.equal(outcome.draft!.adopted, Number(pending!.n), 'a regeneration that changes nothing adopts every row');
      assert.equal(outcome.draft!.removed, 0);
      assert.equal(Number(after!.noted), Number(built!.noted), 'and every note stands');
    }
    if (changedPct === 0) {
      // The statements do not grow with the school: the adoptions are set statements (a handful for any size; before, one for each row).
      assert.ok(sent.length <= 250, `a regeneration that changes nothing is a handful of statements, not one for each row: ${sent.length} for ${rows} rows`);
    }
    const slowestMs = Math.max(0, ...slow.map((entry) => entry.ms));
    // A removed row goes with what hangs on it in the one DELETE (about 5 ms a row, measured: 5 384 rows took 27.7 s), so the bound is for what is adopted, not taken.
    if (changedPct === 0) assert.ok(slowestMs < 6_000, `no one statement takes long: the slowest took ${(slowestMs / 1000).toFixed(1)} s (a plan that reads the school's rows once for each row of the set does)`);
    console.log(`[${variant}] ok`);
  } catch (error) {
    failed = true;
    console.error(`[${variant}] FAIL: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
    await sql(`ALTER TABLE "PublicationPendingRemovals" RESET (autovacuum_enabled)`).catch(() => undefined);
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.$disconnect();
  }
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
