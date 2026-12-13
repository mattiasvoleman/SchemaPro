/**
 * The adapter probe's checks for gallring (20261021090000–20261021110000),
 * through the real GallringService, GallringJob and JobRunner on the API's
 * role, against real Postgres as CI runs it. In a school of its own (slug
 * <marker>-gallring), swept whole before and after, with rows on both sides
 * of every cutoff written as the owner:
 *
 *   ga  the page as the school's admin: every kind ej beslutat, a period
 *       recorded through the service waits a day and previews its count, KEEP
 *       with months is a 400, and a teacher's preview is a 403;
 *   gb  one night through GallringJob.runSchool with no principal, on
 *       decisions dated two days back: exactly the rows older than each
 *       cutoff go, none on or after it, nothing of the kind with no decision,
 *       and no other school's row moves; the run counts what went and
 *       "gallrat före" answers the cutoffs;
 *   gc  the departed: an invited person's login is deleted before they are
 *       pseudonymised, one whose login the provider would not delete waits
 *       and is counted, a person with a tjänst this läsår waits for SCB, and
 *       the next night takes the one who waited;
 *   gd  the runner's own glue: app.gallring_schools names the school, the
 *       nightly claim is taken once and not again once finished, and a
 *       settled pass is a JobRuns row of counts;
 *   ge  with Notiser bevaras, a departed person's own notices go with the
 *       name, recent and old alike, while a guardian's notice that names
 *       them stays, as does every other kept notice;
 *   gf  a person reactivated mid-run keeps their login (20261021120000):
 *       the claim waits for a reactivation in flight and then answers
 *       nothing, a reactivation committed while the night deletes an
 *       earlier person's login spares the later one, and a KEEP recorded
 *       mid-run spares whoever is left;
 *   gg  a reactivation that holds the row while the night pseudonymises the
 *       person (20261021130000): the night waits for it, leaves the person
 *       active with their links and notices, counts only whom it
 *       pseudonymised, logs the lost login and finishes.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { ConsoleLogger, Logger } from '@nestjs/common';
import type { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import { GallringJob, GALLRING_JOB } from '../../src/gallring/gallring.job';
import { GallringService } from '../../src/gallring/gallring.service';
import { JobRunner } from '../../src/jobs/job-runner';
import type { SupabaseAdminService } from '../../src/users/supabase-admin.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

export function gallringSlug(marker: string): string {
  return `${marker}-gallring`;
}

export async function sweepGallringSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [gallringSlug(marker)]);
  await owner.query(`DELETE FROM "JobRuns" WHERE job = $1`, [`${marker}-gallring`]);
}

export async function gallringChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepGallringSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const count = async (sql: string, params: unknown[] = []): Promise<number> => Number((await one<{ n: string }>(sql, params)).n);
  // The school's date, read when the rows are planted. What the night does is
  // judged against its own recorded day and cutoff, never against this: a
  // midnight in Stockholm between planting and the night (or between two
  // nights) moves the cutoff a day, and the lessons around it, planted on both
  // sides, are what show that the cutoff is still exact.
  const schoolDay = async (): Promise<string> =>
    (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS d`)).d;
  const today = await schoolDay();
  const ago = (months: number) => `('${today}'::date - interval '${months} months')::date`;
  const monthsBefore = async (day: string, months: number): Promise<string> =>
    (await one<{ d: string }>(`SELECT ('${day}'::date - interval '${months} months')::date::text AS d`)).d;

  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${marker} gallring`, gallringSlug(marker)],
  );
  const s = school.id;
  const person = async (role: string, label: string, active = true, invited = false) => {
    const authId = randomUUID();
    const row = await one<{ id: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "invitedAt", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4, $5, $6, CASE WHEN $7 THEN now() END, now()) RETURNING id`,
      [s, `${marker}-${label}@example.invalid`, label, role, authId, active, invited],
    );
    return { id: row.id, authId };
  };
  const admin = await person('SCHOOL_ADMIN', 'admin');
  const teacher = await person('TEACHER', 'teacher');
  const pupil = await person('STUDENT', 'pupil');
  const guardian = await person('GUARDIAN', 'guardian');
  const gone = await person('STUDENT', 'gone', true, true);
  const stuck = await person('STUDENT', 'stuck', true, true);
  const autumn = await person('TEACHER', 'autumn');
  const asAdmin: AuthenticatedUser = { authId: admin.authId, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', userId: admin.id, schoolId: s };
  const asTeacher: AuthenticatedUser = { authId: teacher.authId, role: Role.TEACHER, userId: teacher.id, schoolId: s };

  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "updatedAt")
     VALUES ($1, 'probe 2019/20', '2019-08-01', '2020-06-30', false, now()) RETURNING id`,
    [s],
  );
  const current = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe i år', '${today}'::date - 30, '${today}'::date + 300, true, 'NIOARIG', now()) RETURNING id`,
    [s],
  );
  const lessonsYear = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe förra', ${ago(15)}, '${today}'::date - 62, false, 'NIOARIG', now()) RETURNING id`,
    [s],
  );
  const subject = await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES ($1, 'Probe', 'PRB', now()) RETURNING id`, [s]);
  const group = await one<{ id: string }>(
    `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'P7', now()) RETURNING id`,
    [s, lessonsYear.id],
  );
  // Attendance on lessons around the 12-month cutoff: 13 months back, the day
  // before the cutoff, ON it, the day after, and 11 months back. Tonight's
  // cutoff is today's or, past a midnight, the next day's, so one lesson is
  // always on it and one the day before.
  const planted: Array<{ id: string; date: string }> = [];
  for (const [months, days] of [[13, 0], [12, -1], [12, 0], [12, 1], [11, 0]] as const) {
    const day = `${ago(months)} + (${days})`;
    const lesson = await one<{ id: string; date: string }>(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
       VALUES ($1, $2, $3, ${day}, (${day}) + time '06:10', (${day}) + time '06:50', now()) RETURNING id, date::text AS date`,
      [s, subject.id, group.id],
    );
    planted.push(lesson);
    await owner.query(
      `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "updatedAt") VALUES ($1, $2, $3, 'PRESENT', now())`,
      [s, lesson.id, pupil.id],
    );
  }
  // The attendance gallring took on the lessons before `cutoff`; the rest stays.
  const goneBefore = (cutoff: string): number => planted.filter((lesson) => lesson.date < cutoff).length;
  // The school's newest run, with the day and the attendance cutoff it recorded.
  const latestRun = () =>
    one<{ status: string; counts: Record<string, number>; complete: Record<string, boolean>; day: string; started: string; cutoff: string }>(
      `SELECT status, counts, complete, "localDay"::text AS day, cutoffs ->> 'ATTENDANCE' AS cutoff,
              (("startedAt" AT TIME ZONE 'Europe/Stockholm')::date)::text AS started
         FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`,
      [s],
    );
  let firstCutoff = '';
  await owner.query(
    `INSERT INTO "AbsenceReports" ("schoolId", "studentId", "reportedById", date) VALUES ($1, $2, $3, ${ago(7)}), ($1, $2, $3, ${ago(5)})`,
    [s, pupil.id, guardian.id],
  );
  await owner.query(
    `INSERT INTO "LeaveRequests" ("schoolId", "studentId", "requestedById", "startDate", "endDate", reason)
     VALUES ($1, $2, $3, ${ago(14)}, ${ago(13)}, $4), ($1, $2, $3, ${ago(14)}, ${ago(11)}, $4)`,
    [s, pupil.id, guardian.id, marker],
  );
  await owner.query(`INSERT INTO "Notifications" ("schoolId", "userId", type, "createdAt") VALUES ($1, $2, 'SCHEDULE_CHANGED', now() - interval '5 years')`, [s, pupil.id]);
  await owner.query(
    `INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt")
     VALUES ($1, $2, 'UPDATE', now() - interval '25 months'), ($1, $2, 'UPDATE', now() - interval '23 months')`,
    [s, lessonsYear.id],
  );
  await owner.query(
    `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", signature, "updatedAt")
     VALUES ($1, $2, $3, 100, 'PRB', now()), ($1, $2, $4, 100, 'PRB', now()), ($1, $5, $4, 60, 'AUT', now())`,
    [s, teacher.id, year.id, current.id, autumn.id],
  );
  const reason = await one<{ id: string }>(`INSERT INTO "TeacherAbsenceReasons" ("schoolId", builtin) VALUES ($1, 'SICK') RETURNING id`, [s]);
  await owner.query(
    `INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "reasonId")
     VALUES ($1, $2, now() - interval '13 months 2 days', now() - interval '13 months', $3),
            ($1, $2, now() - interval '11 months 2 days', now() - interval '11 months', $3)`,
    [s, teacher.id, reason.id],
  );
  await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardian.id, gone.id]);

  // Departed two years ago (and `days` more): the dating trigger stamps
  // now(), so the owner back-dates with it off for these rows alone.
  const depart = async (ids: string[], days = 0) => {
    await owner.query(`UPDATE "Users" SET "isActive" = false, "updatedAt" = now() WHERE id = ANY($1::uuid[])`, [ids]);
    await owner.query(`ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivation_is_dated_on_update"`);
    try {
      await owner.query(`UPDATE "Users" SET "deactivatedAt" = now() - interval '2 years' - make_interval(days => $2) WHERE id = ANY($1::uuid[])`, [ids, days]);
    } finally {
      await owner.query(`ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivation_is_dated_on_update"`);
    }
  };
  await depart([gone.id, stuck.id, autumn.id]);

  const other = await one<{ id: string }>(`SELECT id FROM "Schools" WHERE id <> $1 ORDER BY "createdAt" LIMIT 1`, [s]);
  const othersRows = () =>
    one<Record<string, string>>(
      `SELECT (SELECT count(*) FROM "AttendanceRecords" WHERE "schoolId" <> $1) AS att,
              (SELECT count(*) FROM "AbsenceReports" WHERE "schoolId" <> $1) AS abs,
              (SELECT count(*) FROM "LeaveRequests" WHERE "schoolId" <> $1) AS leave,
              (SELECT count(*) FROM "Notifications" WHERE "schoolId" <> $1) AS noti,
              (SELECT count(*) FROM "ScheduleChangeLogs" WHERE "schoolId" <> $1) AS logs,
              (SELECT count(*) FROM "TeacherEmploymentLogs" WHERE "schoolId" <> $1) AS emp,
              (SELECT count(*) FROM "TeacherAbsences" WHERE "schoolId" <> $1 AND "reasonId" IS NOT NULL) AS reasons,
              (SELECT md5(string_agg(u::text, ',' ORDER BY id)) FROM "Users" u WHERE "schoolId" <> $1) AS users`,
      [s],
    );
  assert.ok(other, 'gallring: no other school to watch');

  const service = new GallringService(api);
  const deleted: string[] = [];
  // (gf) acts in here, as if somebody did something while a login was being deleted.
  let whileDeleting: ((authId: string) => Promise<void>) | null = null;
  // A provider with its admin key: without one the job counts a login as not deleted (g673 I2; the job's unit spec holds that case).
  const supabase = {
    isConfigured: true,
    deleteUser: async (authId: string) => {
      if (authId === stuck.authId && !deleted.includes('retry')) throw new Error('Supabase delete failed: 500');
      await whileDeleting?.(authId);
      deleted.push(authId);
    },
  };
  const runner = new JobRunner(api);
  const job = new GallringJob(api, supabase as unknown as SupabaseAdminService, undefined, runner);
  // The job's log lines are kept, to be read for names in (gc).
  const lines: string[] = [];
  Logger.overrideLogger({
    log: (m: unknown) => void lines.push(String(m)),
    warn: (m: unknown) => void lines.push(String(m)),
    error: (m: unknown) => void lines.push(String(m)),
    debug: (m: unknown) => void lines.push(String(m)),
    verbose: (m: unknown) => void lines.push(String(m)),
  });
  try {

    await check('(ga) the page: ej beslutat, a period that waits a day and previews, KEEP without months, the admin\'s alone', async () => {
      const before = await service.overview(asAdmin);
      assert.ok(before.kinds.every((kind) => kind.current === null && kind.preview === null), 'a kind was decided before anyone decided');
      const dayBefore = await schoolDay();
      const after = await service.decide({ dataType: 'ATTENDANCE', decision: 'PURGE_AFTER', months: 12, reference: 'DHP probe' }, asAdmin);
      const dayAfter = await schoolDay();
      const attendance = after.kinds.find((kind) => kind.dataType === 'ATTENDANCE')!;
      assert.equal(attendance.current?.decidedBy, 'admin Probe');
      assert.ok(attendance.waitsUntil && attendance.waitsUntil > today, `a new period applies at once (${attendance.waitsUntil})`);
      // The preview's cutoff is 12 months before the school's day, whichever
      // side of a midnight the call fell on.
      const previewCutoff = attendance.preview?.cutoff ?? '';
      assert.ok(
        [await monthsBefore(dayBefore, 12), await monthsBefore(dayAfter, 12)].includes(previewCutoff),
        `the preview's cutoff ${previewCutoff} is not 12 months before ${dayBefore} or ${dayAfter}`,
      );
      assert.deepEqual(attendance.preview, { cutoff: previewCutoff, due: goneBefore(previewCutoff), held: 0 });
      const preview = await service.preview({ dataType: 'DEPARTED_PEOPLE', months: 12 }, asAdmin);
      assert.deepEqual([preview.due, preview.held], [2, 1], `departed preview ${JSON.stringify(preview)}`);
      await assert.rejects(service.decide({ dataType: 'NOTIFICATIONS', decision: 'KEEP', months: 3 }, asAdmin), /Bara en gallringsperiod/);
      await assert.rejects(service.preview({ dataType: 'ATTENDANCE', months: 12 }, asTeacher), /Bara skolans administratör/);
    });

    // The night below runs on periods the owner dates two days back, as if
    // they had been made then. The admin's 12 months above stays the newest,
    // and equal, so it changes nothing tonight.

    await owner.query(`ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_stamped"`);
    try {
      await owner.query(
        `INSERT INTO "RetentionDecisions" ("schoolId", "dataType", decision, months, "decidedById", "decidedAt")
         SELECT $1, k::"RetentionDataType", 'PURGE_AFTER', m, $2, now() - interval '2 days'
           FROM (VALUES ('ATTENDANCE', 12), ('ABSENCE_REPORTS', 6), ('LEAVE_REQUESTS', 12), ('CHANGE_LOGS', 24),
                        ('ABSENCE_REASONS', 12), ('DEPARTED_PEOPLE', 12)) AS d(k, m)`,
        [s, admin.id],
      );
    } finally {
      await owner.query(`ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_stamped"`);
    }

    let firstNight: Awaited<ReturnType<typeof job.runSchool>> | undefined;
    await check('(gb) one night takes exactly what the periods say, and nothing of another school', async () => {
      const othersBefore = await othersRows();
      const result = await job.runSchool(s);
      firstNight = result;
      assert.deepEqual(await othersRows(), othersBefore, 'another school moved');
      // The night's own day and cutoff, as it recorded them: the lessons were
      // planted on `today`, and the night may belong to the next school day.
      const night = await latestRun();
      firstCutoff = night.cutoff;
      assert.equal(night.day, night.started, 'the night\'s day is not the school\'s date when it began');
      assert.equal(firstCutoff, await monthsBefore(night.day, 12), 'the night\'s cutoff is not 12 months before its day');
      const dayBeforeCutoff = (await one<{ d: string }>(`SELECT ('${firstCutoff}'::date - 1)::text AS d`)).d;
      assert.ok(
        planted.some((lesson) => lesson.date === firstCutoff) && planted.some((lesson) => lesson.date === dayBeforeCutoff),
        `no lesson on the cutoff ${firstCutoff} and the day before: the night's day has moved more than a day since they were planted`,
      );
      for (const lesson of planted) {
        const left = await count(`SELECT count(*) AS n FROM "AttendanceRecords" WHERE "calendarLessonId" = $1`, [lesson.id]);
        if (lesson.date < firstCutoff) assert.equal(left, 0, `attendance before the cutoff stayed (${lesson.date}, cutoff ${firstCutoff})`);
        else assert.equal(left, 1, `attendance on or after the cutoff went (${lesson.date}, cutoff ${firstCutoff})`);
      }
      assert.equal(await count(`SELECT count(*) AS n FROM "AttendanceRecords" WHERE "schoolId" = $1`, [s]), planted.length - goneBefore(firstCutoff));
      assert.equal(await count(`SELECT count(*) AS n FROM "AbsenceReports" WHERE "schoolId" = $1`, [s]), 1);
      assert.equal(await count(`SELECT count(*) AS n FROM "LeaveRequests" WHERE "schoolId" = $1 AND "endDate" >= ${ago(12)}`, [s]), 1, 'the request that ended after the cutoff went');
      assert.equal(await count(`SELECT count(*) AS n FROM "LeaveRequests" WHERE "schoolId" = $1`, [s]), 1);
      assert.equal(await count(`SELECT count(*) AS n FROM "Notifications" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '4 years'`, [s]), 1, 'a notice went without a decision');
      assert.equal(await count(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "schoolId" = $1`, [s]), 1);
      assert.equal(await count(`SELECT count(*) AS n FROM "TeacherEmploymentLogs" WHERE "academicYearId" = $1`, [year.id]), 0, '2019/20 history stayed');
      assert.ok((await count(`SELECT count(*) AS n FROM "TeacherEmploymentLogs" WHERE "academicYearId" = $1`, [current.id])) >= 2, 'this läsår\'s history went');
      assert.equal(await count(`SELECT count(*) AS n FROM "TeacherAbsences" WHERE "schoolId" = $1 AND "reasonId" IS NOT NULL`, [s]), 1);
      assert.equal(await count(`SELECT count(*) AS n FROM "TeacherAbsences" WHERE "schoolId" = $1`, [s]), 2, 'an absence went with its reason');
      // Attendance (the lessons before the cutoff), an absence report, a
      // request, a schedule log and 2019/20's one version, an absence's reason.
      const attendanceGone = goneBefore(firstCutoff);
      assert.equal(result.rows, attendanceGone + 1 + 1 + 2 + 1, `rows ${result.rows}`);

      const run = night;
      assert.equal(run.status, 'DONE');
      assert.deepEqual(run.counts, { ATTENDANCE: attendanceGone, ABSENCE_REPORTS: 1, LEAVE_REQUESTS: 1, CHANGE_LOGS: 2, ABSENCE_REASONS: 1, DEPARTED_PEOPLE: 1 });
      const purged = await service.purgedBefore(asTeacher);
      assert.deepEqual(
        purged.map((p) => p.dataType),
        ['ATTENDANCE', 'ABSENCE_REPORTS', 'LEAVE_REQUESTS', 'CHANGE_LOGS', 'ABSENCE_REASONS'],
      );
      assert.equal(purged[0]!.purgedBefore, firstCutoff);
    });

    await check('(gc) the departed: login first, the stuck one waits and is counted, SCB holds the autumn teacher, the next night takes the rest', async () => {
      assert.deepEqual(deleted, [gone.authId], `logins deleted ${JSON.stringify(deleted)}`);
      const people = await owner.query<{ id: string; firstName: string; email: string; authId: string; pseudonymisedAt: Date | null }>(
        `SELECT id, "firstName", email, "authId", "pseudonymisedAt" FROM "Users" WHERE id = ANY($1::uuid[])`,
        [[gone.id, stuck.id, autumn.id]],
      );
      const byId = new Map(people.rows.map((row) => [row.id, row]));
      assert.equal(byId.get(gone.id)?.firstName, 'Pseudonym');
      assert.equal(byId.get(gone.id)?.email, `pseudonym-${gone.id}@pseudonym.invalid`);
      assert.notEqual(byId.get(gone.id)?.authId, gone.authId);
      assert.equal(byId.get(stuck.id)?.pseudonymisedAt, null, 'a person whose login stayed was pseudonymised');
      assert.equal(byId.get(autumn.id)?.pseudonymisedAt, null, 'SCB\'s teacher was pseudonymised');
      assert.equal(await count(`SELECT count(*) AS n FROM "GuardianStudents" WHERE "studentId" = $1`, [gone.id]), 0);
      const waiting = await one<{ waiting: Record<string, number> }>(
        `SELECT waiting FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`,
        [s],
      );
      assert.deepEqual(waiting.waiting, { DEPARTED_PEOPLE_SCB: 1, DEPARTED_PEOPLE_LOGIN: 1 });
      // The login the provider would not delete is counted against the person, for a night (g670-673 M1), and tried again NEXT night: the school is finished (no kind
      // is left, so the claim is not retried in two hours), the night says one login waits, and the person's row says one night.
      assert.deepEqual(firstNight?.failed, [], `the first night's result: ${JSON.stringify(firstNight)}`);
      assert.equal(firstNight?.loginsWaiting, 1, `the first night's result: ${JSON.stringify(firstNight)}`);
      const memory = await one<{ failures: number; onToday: boolean }>(
        `SELECT f."failures" AS failures, f."lastFailedOn" = (now() AT TIME ZONE sc.timezone)::date AS "onToday"
           FROM "GallringLoginFailures" f JOIN "Schools" sc ON sc.id = f."schoolId" WHERE f."userId" = $1`,
        [stuck.id],
      );
      assert.deepEqual([memory.failures, memory.onToday], [1, true], 'the stuck login is one night, written for today');
      assert.equal(await count(`SELECT count(*) AS n FROM "GallringLoginFailures" WHERE "userId" = $1`, [gone.id]), 0, 'the login that went is no failure');

      (deleted as string[]).push('retry');
      // The next night: the day moves (the school's night taken again the same day does not ask the provider twice).
      await owner.query(`UPDATE "GallringLoginFailures" SET "lastFailedOn" = "lastFailedOn" - 1 WHERE "userId" = $1`, [stuck.id]);
      const next = await job.runSchool(s);
      assert.equal(next.people, 1);
      assert.deepEqual(next.failed, [], 'the night that took the login left something');
      // Its cutoff is the first night's or, if a school day went by between
      // them, the next day's: it takes the lessons in between and nothing else.
      const secondCutoff = (await latestRun()).cutoff;
      assert.equal(
        next.rows,
        planted.filter((lesson) => lesson.date >= firstCutoff && lesson.date < secondCutoff).length,
        'the second night took rows the first had left',
      );
      assert.ok((await one<{ p: Date | null }>(`SELECT "pseudonymisedAt" AS p FROM "Users" WHERE id = $1`, [stuck.id])).p !== null);
      // The job logged ids and counts, and never a name or an e-mail.
      assert.ok(lines.some((line) => line.startsWith(`Gallring [school=${s}, `)), `no summary line in ${JSON.stringify(lines)}`);
      for (const line of lines) assert.ok(!/Probe|example\.invalid|Pseudonym/.test(line), `a log line carries a name: ${line}`);
    });

    await check('(gd) the runner: gallring_schools names the school, one claim a night, a settled pass is a row of counts', async () => {
      const schools = await api.withDeliveryService((tx) => tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM app.gallring_schools() AS id`);
      assert.ok(schools.some((row) => row.id === s), 'gallring_schools left out a school with periods');
      const noon = new Date(`${today}T10:00:00Z`);
      const job2 = `${marker}-gallring`;
      const [claimed] = await runner.claimNightly(job2, 3, [s], 5, noon);
      assert.equal(claimed?.schoolId, s);
      assert.deepEqual(await runner.claimNightly(job2, 3, [s], 5, new Date(noon.getTime() + 3_600_000)), []);
      await runner.finishNightly(job2, s, claimed!.localDay, new Date(noon.getTime() + 60_000));
      assert.deepEqual(await runner.claimNightly(job2, 3, [s], 5, new Date(noon.getTime() + 5 * 3_600_000)), []);

      runner.settled(job2, new Date(Date.now() - 1000), { ok: true, counts: { schools: 1, rows: 7 } });
      runner.settled(job2, new Date(Date.now() - 500), { ok: false, error: 'PrismaClientKnownRequestError' });
      for (let i = 0; i < 50; i += 1) {
        const row = (await owner.query<{ runs: number; failures: number; counts: Record<string, number>; lastError: string | null }>(
          `SELECT runs, failures, counts, "lastError" FROM "JobRuns" WHERE job = $1`,
          [job2],
        )).rows[0];
        if (row?.runs === 2) {
          assert.deepEqual([row.failures, row.counts, row.lastError], [1, { schools: 1, rows: 7 }, 'PrismaClientKnownRequestError']);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.fail('the two settled passes never reached JobRuns');
    });

    await check('(ge) Notiser bevaras: a departed person\'s own notices go with the name, a guardian\'s that names them stays', async () => {
      await service.decide({ dataType: 'NOTIFICATIONS', decision: 'KEEP' }, asAdmin);
      const quiet = await person('STUDENT', 'quiet');
      await owner.query(
        `INSERT INTO "Notifications" ("schoolId", "userId", type, "createdAt")
         VALUES ($1, $2, 'SCHEDULE_CHANGED', now() - interval '1 hour'), ($1, $2, 'LESSON_CANCELLED', now() - interval '3 years')`,
        [s, quiet.id],
      );
      const kept = await one<{ id: string }>(
        `INSERT INTO "Notifications" ("schoolId", "userId", type, meta, "createdAt")
         VALUES ($1, $2, 'ABSENCE_UNREPORTED', jsonb_build_object('studentName', 'quiet Probe'), now() - interval '1 hour') RETURNING id`,
        [s, guardian.id],
      );
      await depart([quiet.id]);
      const others = await count(`SELECT count(*) AS n FROM "Notifications" WHERE "schoolId" = $1 AND "userId" <> $2`, [s, quiet.id]);

      const night = await job.runSchool(s);
      assert.equal(night.people, 1, `people ${night.people}`);
      assert.equal(
        (await one<{ f: string }>(`SELECT "firstName" AS f FROM "Users" WHERE id = $1`, [quiet.id])).f,
        'Pseudonym',
      );
      assert.equal(await count(`SELECT count(*) AS n FROM "Notifications" WHERE "userId" = $1`, [quiet.id]), 0, 'a pseudonym kept a notice of their own');
      assert.equal(await count(`SELECT count(*) AS n FROM "Notifications" WHERE id = $1`, [kept.id]), 1, 'the guardian\'s notice went with the pupil\'s name');
      assert.equal(
        await count(`SELECT count(*) AS n FROM "Notifications" WHERE "schoolId" = $1 AND "userId" <> $2`, [s, quiet.id]),
        others,
        'a notice of somebody else went under Notiser bevaras',
      );
      const run = await one<{ counts: Record<string, number> }>(
        `SELECT counts FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`,
        [s],
      );
      assert.equal(run.counts['NOTIFICATIONS'], undefined, `the run counted notices under KEEP: ${JSON.stringify(run.counts)}`);
    });

    await check('(gf) a person reactivated or spared mid-run keeps their login: the claim waits for the lock, then answers nothing', async () => {
      const begin = async () =>
        (await api.withDeliveryService((tx) =>
          tx.$queryRaw<Array<{ run: string }>>`SELECT app.gallring_begin(${s}::uuid, ${new Date()}::timestamptz) AS run`,
        ))[0]!.run;
      const claim = (run: string, userId: string) =>
        api.withDeliveryService((tx) =>
          tx.$queryRaw<Array<{ auth_id: string; invited: boolean }>>`SELECT auth_id, invited FROM app.gallring_claim_person(${run}::uuid, ${userId}::uuid)`,
        );
      const state = (id: string) =>
        one<{ isActive: boolean; authId: string; pseudonymisedAt: Date | null }>(
          `SELECT "isActive", "authId", "pseudonymisedAt" FROM "Users" WHERE id = $1`,
          [id],
        );

      // A reactivation in flight: the owner holds the row's lock, uncommitted.
      const back = await person('STUDENT', 'back', true, true);
      await depart([back.id]);
      let run = await begin();
      assert.deepEqual(await claim(run, back.id), [{ auth_id: back.authId, invited: true }], 'a due person was not claimed');
      await owner.query('BEGIN');
      let settled = false;
      let waited = false;
      let claimed: Promise<Array<{ auth_id: string; invited: boolean }>> | null = null;
      try {
        await owner.query(`UPDATE "Users" SET "isActive" = true, "updatedAt" = now() WHERE id = $1`, [back.id]);
        claimed = claim(run, back.id);
        void claimed.then(() => (settled = true), () => (settled = true));
        for (let i = 0; i < 100 && !waited && !settled; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          await owner.query('SELECT pg_stat_clear_snapshot()');
          waited = (await owner.query(
            `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%gallring_claim_person%' AND pid <> pg_backend_pid()`,
          )).rowCount === 1;
        }
      } finally {
        await owner.query('COMMIT');
      }
      assert.ok(waited && !settled, `the claim answered before the reactivation committed (waited ${waited}, settled ${settled})`);
      assert.deepEqual(await claimed, [], 'the claim answered for a person reactivated while it waited');

      // A login the provider would not delete is counted against a person who has LEFT, and no one else (g670b SQ9, 673-04): the reactivated person is active now, and the
      // night's report of a failed login for them is answered with nothing and remembers nothing. Without the condition on `isActive` the memory would start for the
      // person who is back, and a run that is told of them would park a login that should stay.
      const failed = (userId: string) =>
        api.withDeliveryService((tx) => tx.$queryRaw<Array<{ n: number }>>`SELECT app.gallring_login_failed(${run}::uuid, ${userId}::uuid) AS n`);
      assert.deepEqual(await failed(back.id), [{ n: 0 }], 'a failed login was counted against a person who is active');
      assert.equal(await count(`SELECT count(*) AS n FROM "GallringLoginFailures" WHERE "userId" = $1`, [back.id]), 0, 'a person who is active has a memory of a failed login');

      // Through the night: while the first person's login is being deleted,
      // the second is reactivated, and the night no longer touches them.
      const first = await person('STUDENT', 'first', true, true);
      const second = await person('STUDENT', 'second', true, true);
      await depart([first.id], 1);
      await depart([second.id]);
      whileDeleting = async (authId) => {
        if (authId === first.authId) {
          await owner.query(`UPDATE "Users" SET "isActive" = true, "updatedAt" = now() WHERE id = $1`, [second.id]);
        }
      };
      const before = deleted.length;
      try {
        const night = await job.runSchool(s);
        assert.equal(night.people, 1, `people ${night.people}`);
      } finally {
        whileDeleting = null;
      }
      assert.deepEqual(deleted.slice(before), [first.authId], `logins deleted ${JSON.stringify(deleted.slice(before))}`);
      assert.ok((await state(first.id)).pseudonymisedAt !== null, 'the first person was not pseudonymised');
      const kept = await state(second.id);
      assert.deepEqual([kept.isActive, kept.authId, kept.pseudonymisedAt], [true, second.authId, null], 'the reactivated person was touched');
      assert.ok(!lines.some((line) => line.includes('no longer due')), 'a login went for a person no longer due');

      // A KEEP recorded mid-run: nobody is claimed after it.
      const third = await person('STUDENT', 'third');
      await depart([third.id]);
      run = await begin();
      assert.equal((await claim(run, third.id)).length, 1, 'a due person was not claimed');
      await service.decide({ dataType: 'DEPARTED_PEOPLE', decision: 'KEEP' }, asAdmin);
      assert.deepEqual(await claim(run, third.id), [], 'the claim answered under KEEP');
      assert.equal((await state(third.id)).pseudonymisedAt, null);
    });

    await check('(gg) a reactivation in flight while a person is pseudonymised: the night waits for it, leaves the person whole and finishes', async () => {
      // (gf)'s KEEP is taken back, so the period applies again tonight.
      await owner.query(`ALTER TABLE "RetentionDecisions" DISABLE TRIGGER "RetentionDecisions_append_only"`);
      try {
        await owner.query(`DELETE FROM "RetentionDecisions" WHERE "schoolId" = $1 AND "dataType" = 'DEPARTED_PEOPLE' AND decision = 'KEEP'`, [s]);
      } finally {
        await owner.query(`ALTER TABLE "RetentionDecisions" ENABLE TRIGGER "RetentionDecisions_append_only"`);
      }
      // (gf)'s third person, spared by the KEEP, is due again.
      const third = await one<{ id: string }>(`SELECT id FROM "Users" WHERE email = $1`, [`${marker}-third@example.invalid`]);
      const late = await person('STUDENT', 'late', true, true);
      await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardian.id, late.id]);
      await owner.query(`INSERT INTO "Notifications" ("schoolId", "userId", type, "createdAt") VALUES ($1, $2, 'SCHEDULE_CHANGED', now() - interval '1 hour')`, [s, late.id]);
      await depart([late.id]);

      // The claim has committed and the login is going when an admin makes
      // the person active again, and holds the row until the night's
      // pseudonymise waits for it.
      const reactivation: { held?: Promise<boolean> } = {};
      whileDeleting = async (authId) => {
        if (authId !== late.authId) return;
        await owner.query('BEGIN');
        await owner.query(`UPDATE "Users" SET "isActive" = true, "updatedAt" = now() WHERE id = $1`, [late.id]);
        reactivation.held = (async () => {
          let waited = false;
          try {
            for (let i = 0; i < 100 && !waited; i += 1) {
              await new Promise((resolve) => setTimeout(resolve, 20));
              await owner.query('SELECT pg_stat_clear_snapshot()');
              waited = (await owner.query(
                `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%gallring_pseudonymise%' AND pid <> pg_backend_pid()`,
              )).rowCount === 1;
            }
          } finally {
            await owner.query('COMMIT');
          }
          return waited;
        })();
      };
      const before = deleted.length;
      let night: { rows: number; people: number };
      let waited: boolean | undefined;
      try {
        night = await job.runSchool(s);
      } finally {
        whileDeleting = null;
        waited = await reactivation.held;
      }
      assert.equal(waited, true, 'the reactivation committed before the night asked for the row');
      assert.deepEqual(deleted.slice(before), [late.authId], `logins deleted ${JSON.stringify(deleted.slice(before))}`);
      assert.equal(night.people, 1, `people ${night.people}`);
      assert.ok(
        (await one<{ p: Date | null }>(`SELECT "pseudonymisedAt" AS p FROM "Users" WHERE id = $1`, [third.id])).p !== null,
        'the person still due was not pseudonymised',
      );
      const run = await one<{ status: string; counts: Record<string, number>; complete: Record<string, boolean> }>(
        `SELECT status, counts, complete FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`,
        [s],
      );
      assert.deepEqual([run.status, run.counts['DEPARTED_PEOPLE'], run.complete['DEPARTED_PEOPLE']], ['DONE', 1, true], JSON.stringify(run));
      const kept = await one<{ isActive: boolean; firstName: string; pseudonymisedAt: Date | null }>(
        `SELECT "isActive", "firstName", "pseudonymisedAt" FROM "Users" WHERE id = $1`,
        [late.id],
      );
      assert.deepEqual([kept.isActive, kept.firstName, kept.pseudonymisedAt], [true, 'late', null], 'the reactivated person was pseudonymised');
      assert.equal(await count(`SELECT count(*) AS n FROM "GuardianStudents" WHERE "studentId" = $1`, [late.id]), 1, 'the reactivated person lost a guardian link');
      assert.equal(await count(`SELECT count(*) AS n FROM "Notifications" WHERE "userId" = $1`, [late.id]), 1, 'the reactivated person lost a notice');
      assert.ok(lines.includes(`Gallring removed the login of a person no longer due [school=${s}]`), `no line for the lost login in ${JSON.stringify(lines)}`);
    });

    await check('(gh) a batch that outruns its 5 s is tried at a quarter of the size, and a kind that cannot be taken stops no other kind', async () => {
      const othersBefore = await othersRows();
      // The trigger makes every change log of this school that goes cost 3 ms (a function of the probe's own, dropped below):
      // a batch of 2 000 takes 6 s and the database cancels it at 5; one of 500 takes 1.5 s.
      const trigger = async (body: string) => {
        await owner.query(`DROP TRIGGER IF EXISTS probe_gallring_slow ON "ScheduleChangeLogs"`);
        await owner.query(`CREATE OR REPLACE FUNCTION public.probe_gallring_slow() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN ${body} RETURN OLD; END $f$`);
        await owner.query(
          `CREATE TRIGGER probe_gallring_slow BEFORE DELETE ON "ScheduleChangeLogs" FOR EACH ROW WHEN (OLD."schoolId" = '${s}') EXECUTE FUNCTION public.probe_gallring_slow()`,
        );
      };
      const plant = (n: number) =>
        owner.query(
          `INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt")
           SELECT $1, $2, 'UPDATE', now() - interval '26 months' FROM generate_series(1, $3::int)`,
          [s, lessonsYear.id, n],
        );
      const due = () => count(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      const latest = () =>
        one<{ status: string; counts: Record<string, number>; complete: Record<string, boolean> }>(
          `SELECT status, counts, complete FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`,
          [s],
        );
      try {
        await trigger('PERFORM pg_sleep(0.003);');
        await plant(2000);
        assert.equal(await due(), 2000);
        lines.length = 0;
        const started = Date.now();
        const slow = await job.runSchool(s);
        const seconds = (Date.now() - started) / 1000;
        assert.deepEqual(slow.failed, [], `a kind was left: ${JSON.stringify(slow)}`);
        assert.equal(await due(), 0, 'the change logs outlived the night');
        const ran = lines.filter((line) => line.startsWith('Gallring batch ran out of time'));
        assert.deepEqual(ran, [`Gallring batch ran out of time [school=${s}, kind=CHANGE_LOGS, next batch=500]`], `the lines were ${JSON.stringify(lines)}`);
        assert.ok(seconds >= 5, `the first batch did not run to the 5 s (${seconds} s)`);
        const first = await latest();
        assert.deepEqual([first.status, first.counts['CHANGE_LOGS'], first.complete['CHANGE_LOGS']], ['DONE', 2000, true], JSON.stringify(first));

        // A kind none of whose rows can go: the night leaves the rows (a row a trigger refuses is left, g582-L-4), says so on the run, and the kinds after it still go.
        await trigger(`RAISE EXCEPTION 'probe: this kind cannot go';`);
        await plant(5);
        await owner.query(
          `INSERT INTO "TeacherAbsences" ("schoolId", "userId", "startsAt", "endsAt", "reasonId")
           VALUES ($1, $2, now() - interval '14 months 2 days', now() - interval '14 months', $3)`,
          [s, teacher.id, reason.id],
        );
        lines.length = 0;
        const broken = await job.runSchool(s);
        // Not a kind that was left for the next pass (that is a lock, or the time): the rows were refused one by one and the rest of the night went on.
        assert.deepEqual(broken.failed, [], JSON.stringify(broken));
        assert.equal(await due(), 5, 'the change logs went although the trigger refused them');
        assert.equal(
          await count(`SELECT count(*) AS n FROM "TeacherAbsences" WHERE "schoolId" = $1 AND "reasonId" IS NOT NULL AND "endsAt" < now() - interval '13 months'`, [s]),
          0,
          'a kind after the refused one did not go',
        );
        assert.ok(!lines.some((line) => line.startsWith('Gallring could not take a kind')), `a kind was left in ${JSON.stringify(lines)}`);
        const second = await latest();
        assert.equal(second.status, 'DONE', JSON.stringify(second));
        assert.notEqual(second.complete['CHANGE_LOGS'], true, 'the run says the kind with refused rows is complete');
        assert.equal(second.complete['ABSENCE_REASONS'], true, JSON.stringify(second));
        const refused = await one<{ waiting: Record<string, number> }>(`SELECT waiting FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`, [s]);
        assert.equal(refused.waiting['CHANGE_LOGS_REFUSED'], 5, `the run says the five rows are refused: ${JSON.stringify(refused.waiting)}`);
        // Said in the log too, for whoever runs the system, by the job, which reads the count in the purge's own transaction.
        assert.ok(lines.includes(`Gallring left rows the database refuses [school=${s}, kind=CHANGE_LOGS, rows=5]`), `no line for the refused rows in ${JSON.stringify(lines)}`);
        for (const line of lines) assert.ok(!/@|example\.invalid/.test(line), `a line names somebody: ${line}`);
      } finally {
        await owner.query(`DROP TRIGGER IF EXISTS probe_gallring_slow ON "ScheduleChangeLogs"`);
        await owner.query(`DROP FUNCTION IF EXISTS public.probe_gallring_slow()`);
        await owner.query(`DELETE FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      }
      assert.deepEqual(await othersRows(), othersBefore, 'another school moved');
    });
    await check('(gi) a row that somebody else holds is waited for 2 s and the kind is left for the next pass, not shrunk five times', async () => {
      // g582-L-4. The owner holds one due change log uncommitted; the night's batch deletes it and waits for the lock. Before the lock wait
      // it waited the batch's whole 5 s five times over (2 000, 500, 125, 31, 7, 1: 31 s) and left the kind anyway.
      const othersBefore = await othersRows();
      const due = () => count(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      await owner.query(
        `INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt")
         SELECT $1, $2, 'UPDATE', now() - interval '26 months' FROM generate_series(1, 30)`,
        [s, lessonsYear.id],
      );
      try {
        const before = await due();
        assert.ok(before >= 30, `the rows were not planted (${before})`);
        lines.length = 0;
        let held: Awaited<ReturnType<typeof job.runSchool>>;
        let seconds: number;
        await owner.query('BEGIN');
        try {
          await owner.query(
            `SELECT id FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months' ORDER BY id LIMIT 1 FOR UPDATE`,
            [s],
          );
          const started = Date.now();
          held = await job.runSchool(s);
          seconds = (Date.now() - started) / 1000;
        } finally {
          await owner.query('ROLLBACK');
        }
        assert.deepEqual(held.failed, ['CHANGE_LOGS'], JSON.stringify(held));
        assert.ok(seconds >= 1.8 && seconds < 5, `the kind was left after ${seconds} s, not after the lock wait`);
        assert.ok(lines.includes(`Gallring found a kind locked [school=${s}, kind=CHANGE_LOGS]`), `no line for the lock in ${JSON.stringify(lines)}`);
        assert.ok(!lines.some((line) => line.startsWith('Gallring batch ran out of time')), `the batch was shrunk: ${JSON.stringify(lines)}`);
        assert.equal(await due(), before, 'the batch that waited took some rows');
        // The next pass, with the lock gone, takes them all.
        const next = await job.runSchool(s);
        assert.deepEqual(next.failed, [], JSON.stringify(next));
        assert.equal(await due(), 0, 'the rows outlived the next night');
      } finally {
        await owner.query(`DELETE FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      }
      assert.deepEqual(await othersRows(), othersBefore, 'another school moved');
    });
    await check('(gj) a lock met after earlier batches leaves the kind with what those batches took, and the night says how many', async () => {
      // g582-L-4, review of #673. 2 500 due change logs: the first batch of 2 000 is taken, the owner holds the last row planted, and the
      // second batch waits for it 2 s and is rolled back whole. What the night answers (and logs) as taken is what left the table: the
      // lock branch returned `taken` and not 0, which (gi) cannot see, since its lock is met in the first batch.
      const othersBefore = await othersRows();
      const due = () => count(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      await owner.query(
        `INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt")
         SELECT $1, $2, 'UPDATE', now() - interval '26 months' FROM generate_series(1, 2500)`,
        [s, lessonsYear.id],
      );
      try {
        const before = await due();
        assert.ok(before >= 2500, `the rows were not planted (${before})`);
        lines.length = 0;
        let held: Awaited<ReturnType<typeof job.runSchool>>;
        await owner.query('BEGIN');
        try {
          await owner.query(
            `SELECT id FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months' ORDER BY ctid DESC LIMIT 1 FOR UPDATE`,
            [s],
          );
          held = await job.runSchool(s);
        } finally {
          await owner.query('ROLLBACK');
        }
        const left = await due();
        assert.deepEqual(held.failed, ['CHANGE_LOGS'], JSON.stringify(held));
        assert.ok(left > 0 && left < before, `the first batch was not taken before the lock (${before} -> ${left}): the scan did not reach the held row last`);
        assert.equal(held.rows, before - left, `the night says ${held.rows} taken and the table lost ${before - left}`);
        assert.ok(lines.some((line) => line.startsWith('Gallring [school=') && line.includes(`CHANGE_LOGS=${before - left}`)), `no line for what was taken in ${JSON.stringify(lines)}`);
        const next = await job.runSchool(s);
        assert.deepEqual(next.failed, [], JSON.stringify(next));
        assert.equal(await due(), 0, 'the rest outlived the next night');
      } finally {
        await owner.query(`DELETE FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      }
      assert.deepEqual(await othersRows(), othersBefore, 'another school moved');
    });
    await check('(gk) one row that a trigger refuses among fifty: the other forty-nine go, the run says one row is refused and the kind is not complete, and the next night does the same', async () => {
      // g582-L-4, g670-673: a batch was one statement, and one refused row rolled it back whole, 0 of 50, night after night.
      const othersBefore = await othersRows();
      const due = () => count(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      await owner.query(
        `INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt")
         SELECT $1, $2, 'UPDATE', now() - interval '26 months' FROM generate_series(1, 50)`,
        [s, lessonsYear.id],
      );
      const poison = await one<{ id: string }>(
        `SELECT id FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months' ORDER BY ctid DESC LIMIT 1`,
        [s],
      );
      try {
        await owner.query(`DROP TRIGGER IF EXISTS probe_gallring_poison ON "ScheduleChangeLogs"`);
        await owner.query(`CREATE OR REPLACE FUNCTION public.probe_gallring_poison() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF OLD.id = '${poison.id}' THEN RAISE EXCEPTION 'probe: this row cannot go'; END IF; RETURN OLD; END $f$`);
        await owner.query(`CREATE TRIGGER probe_gallring_poison BEFORE DELETE ON "ScheduleChangeLogs" FOR EACH ROW EXECUTE FUNCTION public.probe_gallring_poison()`);
        assert.equal(await due(), 50);
        lines.length = 0;
        const first = await job.runSchool(s);
        assert.deepEqual(first.failed, [], JSON.stringify(first));
        assert.equal(await due(), 1, 'the forty-nine that could go did not all go');
        assert.equal(await count(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE id = $1`, [poison.id]), 1, 'the refused row is the one that is left');
        const run = await one<{ counts: Record<string, number>; complete: Record<string, boolean>; waiting: Record<string, number> }>(
          `SELECT counts, complete, waiting FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`,
          [s],
        );
        assert.equal(run.counts['CHANGE_LOGS'], 49, JSON.stringify(run));
        assert.equal(run.complete['CHANGE_LOGS'], false, 'the run says the kind is complete with a row refused');
        assert.equal(run.waiting['CHANGE_LOGS_REFUSED'], 1, JSON.stringify(run));
        assert.ok(lines.some((line) => line.startsWith('Gallring [school=') && line.includes('CHANGE_LOGS=49')), `no line for the forty-nine in ${JSON.stringify(lines)}`);
        assert.ok(lines.includes(`Gallring left rows the database refuses [school=${s}, kind=CHANGE_LOGS, rows=1]`), `no line for the refused row in ${JSON.stringify(lines)}`);
        // The next night meets the same row, takes nothing more, and says the same. Nothing else of the school or another one moved.
        const second = await job.runSchool(s);
        assert.deepEqual(second.failed, [], JSON.stringify(second));
        assert.equal(await due(), 1);
        assert.equal(second.rows, 0, JSON.stringify(second));
        // When the cause is put right the row goes, and the kind is complete again.
        await owner.query(`DROP TRIGGER probe_gallring_poison ON "ScheduleChangeLogs"`);
        const third = await job.runSchool(s);
        assert.equal(third.rows, 1, JSON.stringify(third));
        assert.equal(await due(), 0);
        const done = await one<{ complete: Record<string, boolean>; waiting: Record<string, number> }>(
          `SELECT complete, waiting FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`,
          [s],
        );
        assert.equal(done.complete['CHANGE_LOGS'], true, JSON.stringify(done));
        assert.equal(done.waiting['CHANGE_LOGS_REFUSED'], undefined, 'a kind with nothing refused says nothing of it');
      } finally {
        await owner.query(`DROP TRIGGER IF EXISTS probe_gallring_poison ON "ScheduleChangeLogs"`);
        await owner.query(`DROP FUNCTION IF EXISTS public.probe_gallring_poison()`);
        await owner.query(`DELETE FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      }
      assert.deepEqual(await othersRows(), othersBefore, 'another school moved');
    });

    await check('(gm) an error that is no row\'s leaves the kind and fails it, and is not counted as a refused row; a key, a check, the data, an undone change or a RAISE is a refusal', async () => {
      // g670b M2. Before, every error in the statement but a lock or the time was a refused row: a trigger calling a function that is gone, or a right that is missing, made
      // the night say "n rows are refused", close as a good one and leave no line.
      const othersBefore = await othersRows();
      const due = () => count(`SELECT count(*) AS n FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      const latest = () =>
        one<{ complete: Record<string, boolean>; waiting: Record<string, number> }>(`SELECT complete, waiting FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`, [s]);
      const trigger = async (body: string) => {
        await owner.query(`DROP TRIGGER IF EXISTS probe_gallring_fault ON "ScheduleChangeLogs"`);
        await owner.query(`CREATE OR REPLACE FUNCTION public.probe_gallring_fault() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN ${body} RETURN OLD; END $f$`);
        await owner.query(
          `CREATE TRIGGER probe_gallring_fault BEFORE DELETE ON "ScheduleChangeLogs" FOR EACH ROW WHEN (OLD."schoolId" = '${s}') EXECUTE FUNCTION public.probe_gallring_fault()`,
        );
      };
      const raise = (code: string) => `RAISE EXCEPTION 'probe: ${code}' USING ERRCODE = '${code}';`;
      await owner.query(
        `INSERT INTO "ScheduleChangeLogs" ("schoolId", "academicYearId", action, "createdAt")
         SELECT $1, $2, 'UPDATE', now() - interval '26 months' FROM generate_series(1, 3)`,
        [s, lessonsYear.id],
      );
      try {
        assert.equal(await due(), 3);
        for (const [what, body] of [
          ['a function that is gone (42883)', 'PERFORM public.probe_gallring_no_such_function();'],
          ['a right that is missing (42501)', raise('insufficient_privilege')],
          ['no memory (53200)', raise('out_of_memory')],
          ['a limit passed (54000)', raise('program_limit_exceeded')],
          ['an error in the server (XX000)', raise('internal_error')],
          ['a row a trigger expected and did not find (P0002)', raise('no_data_found')],
        ] as const) {
          await trigger(body);
          lines.length = 0;
          const night = await job.runSchool(s);
          assert.deepEqual(night.failed, ['CHANGE_LOGS'], `${what}: ${JSON.stringify(night)}`);
          assert.equal(await due(), 3, what);
          const run = await latest();
          assert.equal(run.waiting['CHANGE_LOGS_REFUSED'], undefined, `${what} was counted as a refused row`);
          assert.notEqual(run.complete['CHANGE_LOGS'], true, what);
          assert.ok(lines.some((line) => line.startsWith(`Gallring could not take a kind [school=${s}, kind=CHANGE_LOGS`)), `${what}: ${JSON.stringify(lines)}`);
          assert.ok(!lines.some((line) => line.startsWith('Gallring left rows the database refuses')), `${what}: ${JSON.stringify(lines)}`);
        }
        for (const code of ['foreign_key_violation', 'check_violation', 'division_by_zero', 'triggered_data_change_violation', 'raise_exception', 'SS409']) {
          await trigger(raise(code));
          lines.length = 0;
          const night = await job.runSchool(s);
          assert.deepEqual(night.failed, [], `${code}: ${JSON.stringify(night)}`);
          assert.equal(await due(), 3, code);
          assert.equal((await latest()).waiting['CHANGE_LOGS_REFUSED'], 3, `${code} was not counted as three refused rows`);
          assert.ok(lines.includes(`Gallring left rows the database refuses [school=${s}, kind=CHANGE_LOGS, rows=3]`), `${code}: ${JSON.stringify(lines)}`);
        }
        await owner.query(`DROP TRIGGER probe_gallring_fault ON "ScheduleChangeLogs"`);
        const done = await job.runSchool(s);
        assert.deepEqual([done.failed, done.rows, await due()], [[], 3, 0], JSON.stringify(done));
      } finally {
        await owner.query(`DROP TRIGGER IF EXISTS probe_gallring_fault ON "ScheduleChangeLogs"`);
        await owner.query(`DROP FUNCTION IF EXISTS public.probe_gallring_fault()`);
        await owner.query(`DELETE FROM "ScheduleChangeLogs" WHERE "schoolId" = $1 AND "createdAt" < now() - interval '25 months'`, [s]);
      }
      assert.deepEqual(await othersRows(), othersBefore, 'another school moved');
    });

    await check('(gl) a login that the provider will not delete: counted one night at a time, parked on the seventh, asked again every fourteenth night, and the person goes when it does', async () => {
      // g670-673 M1. A person of their own, so that the earlier checks' people are not in it: the provider stub fails for this person's login until `fixed`.
      const stuckHere = await person('STUDENT', 'stuck-parked', true, true);
      await depart([stuckHere.id]);
      let calls = 0;
      let fixed = false;
      const before = supabase.deleteUser;
      supabase.deleteUser = async (authId: string) => {
        if (authId !== stuckHere.authId) return before(authId);
        calls += 1;
        if (!fixed) throw new Error('Supabase delete failed: 500');
      };
      const memory = () =>
        one<{ failures: number; failedOn: Date | null; parkedOn: Date | null; pseudonymisedAt: Date | null }>(
          `SELECT COALESCE(f."failures", 0) AS failures, f."lastFailedOn" AS "failedOn", f."parkedOn" AS "parkedOn", u."pseudonymisedAt"
             FROM "Users" u LEFT JOIN "GallringLoginFailures" f ON f."userId" = u.id WHERE u.id = $1`,
          [stuckHere.id],
        );
      // The failure's days move back (and the day it was parked with them, which is never after the last failure).
      const dayBack = (days: number) =>
        owner.query(
          `UPDATE "GallringLoginFailures" SET "lastFailedOn" = "lastFailedOn" - $2::int, "parkedOn" = "parkedOn" - $2::int WHERE "userId" = $1`,
          [stuckHere.id, days],
        );
      const lastWaiting = () => one<{ waiting: Record<string, number> }>(`SELECT waiting FROM "GallringRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`, [s]);
      try {
        // Night 1: one try, one night counted. The same school day again (a night that is taken again): no second try is made, and it is still one night.
        let night = await job.runSchool(s);
        assert.deepEqual([night.failed, night.loginsWaiting, night.loginsParked], [[], 1, 0], JSON.stringify(night));
        assert.deepEqual([calls, (await memory()).failures], [1, 1]);
        night = await job.runSchool(s);
        assert.deepEqual([calls, (await memory()).failures, night.loginsWaiting, night.loginsParked], [1, 1, 1, 0], 'a second try on the same school day asked the provider again, or counted twice');
        // Nights 2 to 6: the day moves (the failure's date is set back a day), and each is counted.
        for (let wanted = 2; wanted <= 6; wanted += 1) {
          await dayBack(1);
          night = await job.runSchool(s);
          assert.equal((await memory()).failures, wanted, `night ${wanted}`);
          assert.equal(night.loginsParked, 0, `night ${wanted} parked the login too early`);
          assert.equal((await memory()).parkedOn, null, `night ${wanted} has a parking day`);
        }
        assert.deepEqual((await lastWaiting()).waiting['DEPARTED_PEOPLE_LOGIN'], 1);
        // Night 7: parked. It says so once (a log line without a person), and stands on the run as something a human does.
        await dayBack(1);
        lines.length = 0;
        night = await job.runSchool(s);
        assert.deepEqual([night.loginsWaiting, night.loginsParked], [0, 1], JSON.stringify(night));
        assert.equal((await memory()).failures, 7);
        assert.notEqual((await memory()).parkedOn, null, 'night 7 has no parking day');
        assert.ok(lines.includes(`Gallring parked a login: a human has to act [school=${s}, nights=7]`), `no line for the parking in ${JSON.stringify(lines)}`);
        const parked = (await lastWaiting()).waiting;
        assert.deepEqual([parked['DEPARTED_PEOPLE_LOGIN'], parked['DEPARTED_PEOPLE_LOGIN_PARKED']], [undefined, 1], JSON.stringify(parked));
        for (const line of lines) assert.ok(!line.includes(stuckHere.id) && !line.includes(stuckHere.authId), `a line names the person: ${line}`);
        // Parked: the provider is not asked on the nights that follow, until fourteen have gone by since the last try.
        const triedAtSeven = calls;
        for (let wanted = 1; wanted <= 13; wanted += 1) {
          await dayBack(1);
          night = await job.runSchool(s);
          assert.deepEqual([night.loginsParked, calls], [1, triedAtSeven], `night ${7 + wanted}: the provider was asked about a parked login`);
        }
        assert.equal((await memory()).pseudonymisedAt, null);
        // The fourteenth night after the last try: asked again, and counted again, one more night.
        await dayBack(1);
        night = await job.runSchool(s);
        assert.deepEqual([calls, (await memory()).failures], [triedAtSeven + 1, 8], 'the parked login was not asked about on the fourteenth night');
        // A person who came back and left again starts again: a memory older than their latest deactivation is another departure's (the deactivation is set
        // later than the last failure but still past the period), and the night counts as the first, not parked.
        await owner.query(`ALTER TABLE "Users" DISABLE TRIGGER "Users_deactivation_is_dated_on_update"`);
        try {
          await owner.query(`UPDATE "Users" SET "deactivatedAt" = now() - interval '13 months' WHERE id = $1`, [stuckHere.id]);
        } finally {
          await owner.query(`ALTER TABLE "Users" ENABLE TRIGGER "Users_deactivation_is_dated_on_update"`);
        }
        await owner.query(`UPDATE "GallringLoginFailures" SET "lastFailedOn" = (now() - interval '15 months')::date, "parkedOn" = (now() - interval '15 months')::date WHERE "userId" = $1`, [stuckHere.id]);
        night = await job.runSchool(s);
        assert.deepEqual([(await memory()).failures, (await memory()).parkedOn, night.loginsParked, night.loginsWaiting], [1, null, 0, 1], 'a stale memory counted for another departure');
        // Put right at the provider: the next time it is asked, the login goes and the person is pseudonymised.
        fixed = true;
        await dayBack(1);
        night = await job.runSchool(s);
        assert.deepEqual([night.people >= 1, night.loginsWaiting, night.loginsParked], [true, 0, 0], JSON.stringify(night));
        assert.notEqual((await memory()).pseudonymisedAt, null, 'the person was not pseudonymised when the login went');
      } finally {
        supabase.deleteUser = before;
      }
    });

    assert.equal(GALLRING_JOB, 'gallring');
  } finally {
    Logger.overrideLogger(new ConsoleLogger());
    await sweepGallringSchool(owner, marker);
  }
}
