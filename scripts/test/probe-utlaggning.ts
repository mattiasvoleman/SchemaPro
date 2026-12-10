/**
 * Första publiceringen av ett helt läsår (E9, utläggningen) against a real database, as the API role under RLS, through the real services.
 *
 *   CLASSES=6 MODE=direkt|utkast|raw VARIANT=<label> \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=8' \
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-utlaggning.ts
 *
 * CalendarService.materialise lays a school's grundschema out as dated rows: a CalendarLesson with its teachers, extra classes and named pupils, a CalendarLunch for each
 * class and day, a CalendarRast for each class and day. It wrote each row with a nested create of its own (about four statements a row), and a publication does all of it in
 * one transaction of 120 s. This measures what a school's FIRST publication costs, as a school of `CLASSES` classes has it: 25 lessons a week for each class over 43 weeks (a
 * class is 1 075 rows, six classes 6 450, sixty 64 500), a lunch for each class and weekday, and two rasts a day. Built by SQL (the owner), then published as the school does:
 *
 *   MODE=direkt  POST /publications in Direkt (the school's default mode);
 *   MODE=utkast  the same in Utkast: the school switches to Utkast first, so the publication carries a draft that has never been published (nothing to move, nothing to adopt);
 *   MODE=raw     materialise alone in a transaction of half an hour, to see what it costs where the 120 s would have stopped it.
 *
 * It prints: rows laid, time, statements counted at the driver, the load of the host (a number of the host, read the time beside it), and what the statements cost at 2, 5 and 10 ms
 * (the time of a statement on a database that is not on the same machine). With ASSERT=1 it asserts the bound the product is held to: the statements do not depend on the number
 * of rows. Its own school (slug probe-utlaggning-<variant>-<mode>-<classes>), swept whole after and before. The year is in 2096, so every day of it lies ahead.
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
import { DraftService } from '../../src/publication/draft.service';
import { PublicationsService } from '../../src/publication/publications.service';
import type { RealtimeService } from '../../src/realtime/realtime.service';
import { StaffingLoadService } from '../../src/staffing/staffing-load.service';
import { TimplanCoverageService } from '../../src/timplan/timplan-coverage.service';

const classes = Number(process.env['CLASSES'] ?? '6');
const mode = (process.env['MODE'] ?? 'direkt') as 'direkt' | 'utkast' | 'raw';
const variant = process.env['VARIANT'] ?? 'x';
const MARKER = 'probe-utlaggning';
const YEAR_START = '2096-08-13';
const YEAR_END = '2097-06-11';
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};

/** The statements the client sends while `body` runs, counted at the driver (every query of every connection), with how long each took. */
async function statementsDuring<T>(body: () => Promise<T>): Promise<{ result: T; sent: string[]; durations: number[]; slowest: Array<{ ms: number; text: string }> }> {
  const sent: string[] = [];
  const durations: number[] = [];
  const timed: Array<{ ms: number; text: string }> = [];
  const prototype = Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const query = prototype.query;
  prototype.query = function (this: Client, ...args: unknown[]) {
    const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
    sent.push(String(text).replace(/\s+/g, ' ').trim().slice(0, 70));
    const started = performance.now();
    const answer = query.apply(this, args);
    if (answer instanceof Promise) {
      const done = () => {
        const ms = performance.now() - started;
        durations.push(ms);
        timed.push({ ms, text: String(text).replace(/\s+/g, ' ').trim().slice(0, 80) });
      };
      void answer.then(done, done);
    }
    return answer;
  };
  try {
    return { result: await body(), sent, durations, slowest: timed.sort((a, b) => b.ms - a.ms).slice(0, 5) };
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
    const slug = `${MARKER}-${variant}-${mode}-${classes}`;
    const school = await owner.school.create({ data: { name: slug, slug, timezone: 'Europe/Stockholm' } });
    const admin = await owner.user.create({
      data: { schoolId: school.id, authId: randomUUID(), role: 'SCHOOL_ADMIN', firstName: 'Admin', lastName: 'Utlaggning', email: `admin-${slug}@probe.example.com`, adminProfile: 'FULL' },
    });
    const year = await owner.academicYear.create({
      data: { schoolId: school.id, name: slug, startDate: new Date(YEAR_START), endDate: new Date(YEAR_END), gradeNumbering: 'NIOARIG', isActive: true },
    });
    const S = school.id;
    const Y = year.id;
    await sql(`INSERT INTO "StudentGroups" ("id","schoolId","academicYearId","name","kind","gradeLevel","updatedAt") SELECT gen_random_uuid(),'${S}','${Y}','K'||g,'CLASS',4+(g % 6),now() FROM generate_series(1,${classes}) g`);
    await sql(`INSERT INTO "Subjects" ("id","schoolId","name","updatedAt") SELECT gen_random_uuid(),'${S}','Ä'||g,now() FROM generate_series(1,10) g`);
    await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'TEACHER','L'||g,'Utlaggning','l'||g||'-${slug}@probe.example.com',now() FROM generate_series(1,${Math.max(8, classes * 2)}) g`);
    await sql(`INSERT INTO "Users" ("id","schoolId","authId","role","firstName","lastName","email","updatedAt","studentGroupId") SELECT gen_random_uuid(),'${S}',gen_random_uuid(),'STUDENT','E'||g,'Utlaggning','e'||g||'-${slug}@probe.example.com',now(),(SELECT "id" FROM "StudentGroups" WHERE "schoolId"='${S}' AND "name"='K1') FROM generate_series(1,60) g`);
    // 25 lessons a week for each class (5 days x 5 hours), each with its teacher; a tenth of them with one extra class, a twentieth with three named pupils.
    await sql(`
      INSERT INTO "MasterLessons" ("id","schoolId","academicYearId","subjectId","studentGroupId","teacherId","dayOfWeek","startTime","endTime","updatedAt")
      SELECT gen_random_uuid(),'${S}','${Y}',
             (SELECT "id" FROM "Subjects" WHERE "schoolId"='${S}' AND "name"='Ä'||(1+((k.n + d + h) % 10))),
             k."id",
             (SELECT "id" FROM "Users" WHERE "schoolId"='${S}' AND "firstName"='L'||(1+((k.n*5 + d*5 + h) % ${Math.max(8, classes * 2)}))),
             d, make_time(7+h,0,0), make_time(8+h,0,0), now()
        FROM (SELECT "id", substr("name",2)::int n FROM "StudentGroups" WHERE "schoolId"='${S}') k, generate_series(1,5) d, generate_series(1,5) h`);
    if (classes > 1) {
      // An extra class is busy with the lesson it is an extra class of: the next class's own lesson at that hour goes (the timetable has no hour to spare), and a class that is itself such a
      // host at that hour is left alone, so that no class stands in two lessons at once (the trigger of 20270331090000, D1, judged when the transaction is confirmed).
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
    // A lunch for each class and weekday, and two rasts a day for every year.
    await sql(`INSERT INTO "LunchSittings" ("schoolId","academicYearId","studentGroupId","dayOfWeek","startTime","endTime","updatedAt") SELECT '${S}','${Y}',g."id",d,'11:30','12:00',now() FROM "StudentGroups" g, generate_series(1,5) d WHERE g."schoolId"='${S}'`);
    await sql(`INSERT INTO "Rasts" ("schoolId","name","minGradeLevel","maxGradeLevel","dayOfWeek","startTime","endTime","updatedAt") VALUES ('${S}','Förmiddagsrast',0,12,NULL,'09:30','09:50',now()), ('${S}','Eftermiddagsrast',0,12,NULL,'14:30','14:45',now())`);
    const [built] = await owner.$queryRawUnsafe<{ masters: bigint }[]>(`SELECT count(*) AS masters FROM "MasterLessons" WHERE "schoolId"='${S}'`);
    console.log(`[${variant}] built: ${classes} classes, ${built!.masters} lessons a week`);

    const adminUser: AuthenticatedUser = { authId: admin.authId, userId: admin.id, schoolId: S, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', hrRead: false, channel: 'OTHER' };
    const realtime = { notifyMasterTimetableChanged: () => undefined } as unknown as RealtimeService;
    const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
    const calendar = new CalendarService(api);
    const versions = new ScheduleVersionsService(api, notifications);
    const Publications = PublicationsService as unknown as new (...args: unknown[]) => PublicationsService;
    const publications = new Publications(api, calendar, new TimplanCoverageService(api), new StaffingLoadService(api), notifications, realtime, versions);
    const drafts = new DraftService(api, calendar, versions, realtime);
    if (mode === 'utkast') await drafts.switchMode('DRAFT', adminUser);

    const load0 = loadavg().map((n) => n.toFixed(1)).join(' / ');
    const started = performance.now();
    let outcome: { created: number; lunches?: number } | string;
    const run = await statementsDuring(async () => {
      try {
        if (mode === 'raw') {
          const result = await api.withRls(adminUser, (tx) => calendar.materialise(tx, S, { academicYearId: Y } as never), { timeoutMs: 1_800_000 });
          return { created: result.created };
        }
        const published = await publications.publish({ academicYearId: Y, acknowledgeWarnings: true }, adminUser);
        return { created: published.result.created };
      } catch (error) {
        return error instanceof Error ? `${error.constructor.name}: ${error.message.split('\n').filter(Boolean).slice(-1)[0]!.slice(0, 160)}` : String(error);
      }
    });
    outcome = run.result;
    const seconds = (performance.now() - started) / 1000;
    const load1 = loadavg().map((n) => n.toFixed(1)).join(' / ');
    const count = run.sent.length;
    const [laid] = await owner.$queryRawUnsafe<{ rows: bigint; lunches: bigint; rasts: bigint; teachers: bigint }[]>(
      `SELECT (SELECT count(*) FROM "CalendarLessons" WHERE "schoolId"='${S}') rows, (SELECT count(*) FROM "CalendarLunches" WHERE "schoolId"='${S}') lunches,
              (SELECT count(*) FROM "CalendarRasts" WHERE "schoolId"='${S}') rasts, (SELECT count(*) FROM "CalendarLessonTeachers" WHERE "schoolId"='${S}') teachers`,
    );
    const dbSeconds = run.durations.reduce((sum, ms) => sum + ms, 0) / 1000;
    console.log(
      `[${variant}] CLASSES=${classes} MODE=${mode}: ${typeof outcome === 'string' ? `FAILED after ${seconds.toFixed(1)} s (${outcome})` : `published in ${seconds.toFixed(1)} s`}; ` +
        `rows=${laid!.rows} teachers=${laid!.teachers} lunches=${laid!.lunches} rasts=${laid!.rasts}; statements=${count} (${(count / Math.max(1, Number(laid!.rows))).toFixed(2)} a row); ` +
        `statements took ${dbSeconds.toFixed(1)} s; at 2/5/10 ms: ${((count * 2) / 1000).toFixed(1)} / ${((count * 5) / 1000).toFixed(1)} / ${((count * 10) / 1000).toFixed(1)} s; load before ${load0}, after ${load1}`,
    );
    console.log(`[${variant}] slowest: ${run.slowest.map((entry) => `${(entry.ms / 1000).toFixed(1)} s ${entry.text}`).join(' | ')}`);
    if (process.env['ASSERT']) {
      assert.equal(typeof outcome === 'string', false, `the publication went through: ${String(outcome)}`);
      assert.ok(count <= Number(process.env['MAX_STATEMENTS'] ?? '400'), `the statements do not depend on the rows: ${count} for ${laid!.rows}`);
    }
  } catch (error) {
    failed = true;
    console.error(`[${variant}] FAIL: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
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
