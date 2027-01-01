// Sond: frånvarons räkningar håller tiden när databasen saknar statistik över tabellerna (20270429100000, mönstren 20270504090000), som efter en återläsning eller en första stor
// inläsning. Den räknar sidorna varje funktion läser (EXPLAIN med BUFFERS tar med allt funktionen kör), inte tiden: en upptagen dator ändrar inte dem.
//
//   fu-a  nattens frånvarobevakning   app.absence_watch_evaluate
//   fu-b  månadens summor             app.absence_stats_month
//   fu-c  klassens elever             app.absence_stats_class_pupils
//   fu-d  elevens månader             app.absence_stats_pupil
//   fu-e  klassens mönster            app.absence_stats_patterns
//   fu-f  elevens mönster             app.absence_stats_patterns
//   fu-g  elevens egen närvaro        app.pupil_own_attendance_between (20270505090000)
//   fu-h  elevkortet                  app.absence_stats_pupil_head
//
// Var och en räknas i två lägen: som i tabeller som aldrig räknats, och som i tabeller som tömts och inte krympt (0 rader, sidorna kvar). Databasen väljer olika väg i dem.
//
// För var och en: högst så många sidor per markering utan statistik som gränsen säger (PER_MARK), och samma svar som med statistik.
//
// Skolan (40 klasser om 25 elever, 42 skoldagar om 6 lektioner, 252 000 markeringar: i en mindre väljer databasen rätt ändå) byggs i en transaktion som rullas tillbaka, statistiken tas bort i samma
// transaktion: inget av det syns utanför. Kräver PROBE_OWNER_URL, en ägare som får skriva i pg_statistic (CI:s postgres).
import { strict as assert } from 'node:assert';
import { Client } from 'pg';

const url = process.env['PROBE_OWNER_URL'];
if (!url) throw new Error('PROBE_OWNER_URL is required');

const CLASSES = 40;
const PER_CLASS = 25;
const DAYS = 42;
const A_DAY = 6;
const MARKS = CLASSES * PER_CLASS * DAYS * A_DAY;
const TABLES = ['AttendanceRecords', 'CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'StudentEnrollments', 'StudentGroups', 'Users', 'AbsenceStatsMonths', 'AbsenceWatchFindings'];

interface Plan { 'Shared Hit Blocks': number; 'Shared Read Blocks': number }

async function main(): Promise<void> {
  const sql = new Client({ connectionString: url });
  await sql.connect();
  let failures = 0;
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, values: unknown[] = []) => sql.query<T>(text, values).then((r) => r.rows);
  const one = async <T>(text: string, values: unknown[] = []): Promise<T> => Object.values((await q(text, values))[0]!)[0] as T;
  try {
    await q('BEGIN');
    await q(`SET LOCAL statement_timeout = '60s'`);
    await q(`SELECT set_config('session_replication_role', 'replica', true)`);
    const slug = `probe-utan-statistik-${process.pid}`;
    const school = await one<string>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [slug]);
    // The latest weekdays up to yesterday.
    const days = (
      await q<{ d: string }>(`SELECT d::date::text AS d FROM generate_series((now() AT TIME ZONE 'Europe/Stockholm')::date - 70, (now() AT TIME ZONE 'Europe/Stockholm')::date - 1, interval '1 day') d WHERE extract(isodow FROM d) < 6 ORDER BY d DESC LIMIT ${DAYS}`)
    ).map((row) => row.d).reverse();
    const first = days[0]!;
    const last = days[days.length - 1]!;
    const year = await one<string>(
      `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, 'Å', $2::date - 30, $2::date + 200, true, 'NIOARIG', now()) RETURNING id`, [school, first]);
    const subject = await one<string>(`INSERT INTO "Subjects" ("schoolId", name, code, "updatedAt") VALUES ($1, 'Ämne', 'U', now()) RETURNING id`, [school]);
    await q(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") SELECT $1, $2, 'K' || n, 7, now() FROM generate_series(1, ${CLASSES}) n`, [school, year]);
    await q(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt", "studentGroupId")
       SELECT $1, $2 || '-' || g.name || '-' || n || '@example.invalid', 'E' || n, g.name, 'STUDENT', gen_random_uuid(), true, now(), g.id
         FROM "StudentGroups" g CROSS JOIN generate_series(1, ${PER_CLASS}) n WHERE g."schoolId" = $1`, [school, slug]);
    const teacher = await one<string>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES ($1, $2 || '-l@example.invalid', 'L', 'L', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id`, [school, slug]);
    const admin = await one<string>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES ($1, $2 || '-a@example.invalid', 'A', 'A', 'SCHOOL_ADMIN', 'FULL', gen_random_uuid(), true, now()) RETURNING "authId"`, [school, slug]);
    await q(
      `INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom")
       SELECT $1, u.id, $2, u."studentGroupId", 7, $3::date - 30 FROM "Users" u WHERE u."schoolId" = $1 AND u.role = 'STUDENT'`, [school, year, first]);
    await q(
      `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", status, "updatedAt")
       SELECT $1, $2, g.id, d, (d + make_time(8 + h, 0, 0)) AT TIME ZONE 'Europe/Stockholm', (d + make_time(8 + h, 50, 0)) AT TIME ZONE 'Europe/Stockholm', 'SCHEDULED', now()
         FROM "StudentGroups" g CROSS JOIN unnest($3::date[]) d CROSS JOIN generate_series(0, ${A_DAY - 1}) h WHERE g."schoolId" = $1`, [school, subject, days]);
    await q(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) SELECT $1, id, $2, 'LEAD' FROM "CalendarLessons" WHERE "schoolId" = $1`, [school, teacher]);
    // Every pupil is late for the first lesson on Mondays; the first of each class is away the whole time.
    await q(
      `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "recordedAt", "updatedAt")
       SELECT $1, cl.id, u.id, (CASE WHEN u."firstName" = 'E1' THEN 'ABSENT' WHEN extract(isodow FROM cl.date) = 1 AND extract(hour FROM cl."startsAt" AT TIME ZONE 'Europe/Stockholm') = 8 THEN 'LATE' ELSE 'PRESENT' END)::"AttendanceStatus", cl."startsAt", now()
         FROM "CalendarLessons" cl JOIN "Users" u ON u."studentGroupId" = cl."studentGroupId" AND u.role = 'STUDENT' WHERE cl."schoolId" = $1`, [school]);
    assert.equal(await one<string>(`SELECT count(*) FROM "AttendanceRecords" WHERE "schoolId" = $1`, [school]), String(MARKS));
    await q(`INSERT INTO "AbsenceWatchSettings" ("schoolId", enabled, "enabledOn", "updatedAt") VALUES ($1, true, $2, now())`, [school, first]);
    await q(`INSERT INTO "AbsenceWatchLimits" ("schoolId", "recipientGroup", kind, basis, percent, "windowDays", "updatedAt") VALUES ($1, 'MENTOR', 'SHARE', 'ALL', 10, 30, now())`, [school]);
    await q(`INSERT INTO "AbsenceWatchLimits" ("schoolId", "recipientGroup", kind, basis, "consecutiveDays", "updatedAt") VALUES ($1, 'MENTOR', 'CONSECUTIVE', 'ALL', 3, now())`, [school]);

    const [klass] = (await q<{ id: string }>(`SELECT id FROM "StudentGroups" WHERE "schoolId" = $1 ORDER BY name LIMIT 1`, [school])) as [{ id: string }];
    const pupil = await one<string>(`SELECT id FROM "Users" WHERE "studentGroupId" = $1 ORDER BY email LIMIT 1`, [klass.id]);
    const pupilLogin = await one<string>(`SELECT "authId" FROM "Users" WHERE id = $1`, [pupil]);
    // The month with the most school days of those written: the month of the latest day holds one day early in a month, too few to tell the forms apart.
    const perMonth = new Map<string, number>();
    for (const day of days) perMonth.set(day.slice(0, 7), (perMonth.get(day.slice(0, 7)) ?? 0) + 1);
    const month = `${[...perMonth.entries()].sort((a, b) => b[1] - a[1])[0]![0]}-01`;
    const yesterday = await one<string>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date - 1)::text`);

    /** What a call reads and what it answers, each in a savepoint of its own: a count that writes starts from the same rows every time. */
    const run = async (call: string, values: unknown[], caller: string, left: string) => {
      const claims = caller ? [JSON.stringify({ sub: caller, role: 'authenticated' }), caller] : ['', ''];
      const step = async <T>(body: () => Promise<T>): Promise<T> => {
        await q('SAVEPOINT s');
        await q(`SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`, claims);
        const answer = await body();
        await q('ROLLBACK TO SAVEPOINT s');
        return answer;
      };
      const pages = await step(async () => {
        const plan = ((await q(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM ${call}`, values))[0]!['QUERY PLAN'] as Array<{ Plan: Plan }>)[0]!.Plan;
        return plan['Shared Hit Blocks'] + plan['Shared Read Blocks'];
      });
      // The rows as a set: the patterns are answered in no order of their own.
      const answer = await step(async () => ({ rows: (await q(`SELECT * FROM ${call}`, values)).map((row) => JSON.stringify(row)).sort(), left: await q(left, [school]) }));
      return { pages, answer: JSON.stringify(answer) };
    };

    const SUMS = `SELECT (to_jsonb(m) - 'id' - 'computedAt')::text AS row FROM "AbsenceStatsMonths" m WHERE "schoolId" = $1 ORDER BY 1`;
    const FOUND = `SELECT (to_jsonb(f) - 'id' - 'createdAt' - 'updatedAt')::text AS row FROM "AbsenceWatchFindings" f WHERE "schoolId" = $1 ORDER BY 1`;
    const NOTHING = `SELECT 1 WHERE $1::text IS NULL`;
    const NOBODY = '';
    /** As a table never analyzed has its sizes (-1 rows in 0 pages), and as one that was emptied, counted then and not shrunk (0 rows, the pages left). */
    const NEVER = 'aldrig räknade';
    const EMPTIED = 'tömda';
    const STATES = [NEVER, EMPTIED] as const;
    const DOORS = [
      { label: 'fu-a nattens frånvarobevakning', call: 'app.absence_watch_evaluate($1::uuid, $2::date)', values: [school, yesterday], caller: NOBODY, left: FOUND, limit: PER_MARK.evaluate },
      { label: 'fu-b månadens summor', call: 'app.absence_stats_month($1::uuid, $2::date, $3::date)', values: [school, month, yesterday], caller: NOBODY, left: SUMS, limit: PER_MARK.month },
      { label: 'fu-c klassens elever', call: 'app.absence_stats_class_pupils($1::uuid, $2::date, $3::date)', values: [klass.id, first, last], caller: admin, left: NOTHING, limit: PER_MARK.classPupils },
      { label: 'fu-d elevens månader', call: 'app.absence_stats_pupil($1::uuid, $2::date, $3::date)', values: [pupil, first, last], caller: admin, left: NOTHING, limit: PER_MARK.pupil },
      { label: 'fu-e klassens mönster', call: 'app.absence_stats_patterns($1::uuid, NULL::uuid, $2::date, $3::date)', values: [klass.id, first, last], caller: admin, left: NOTHING, limit: PER_MARK.classPatterns },
      { label: 'fu-f elevens mönster', call: 'app.absence_stats_patterns(NULL::uuid, $1::uuid, $2::date, $3::date)', values: [pupil, first, last], caller: admin, left: NOTHING, limit: PER_MARK.pupilPatterns },
      { label: 'fu-g elevens egen närvaro', call: 'app.pupil_own_attendance_between($1::date, $2::date)', values: [first, last], caller: pupilLogin, left: NOTHING, limit: PER_MARK.ownAttendance },
      { label: 'fu-h elevkortet', call: 'app.absence_stats_pupil_head($1::uuid)', values: [pupil], caller: admin, left: NOTHING, limit: PER_MARK.pupilHead },
    ];

    await q(`DELETE FROM pg_statistic WHERE starelid = ANY (SELECT format('public.%I', t)::regclass FROM unnest($1::text[]) t)`, [TABLES]);
    // The sizes the planner scales from are not statistics of their own: what an earlier run, probe or autovacuum left in pg_class decides the plan (rows 0 with pages
    // left over estimates every table at one row). Each state sets both. Transactional, and ANALYZE below writes into the new row versions, so
    // the rollback also takes back what ANALYZE would otherwise leave in place.
    // First the lock that keeps autovacuum out: it waits for the row this updates while it holds the lock ANALYZE needs, a deadlock otherwise.
    await q(`LOCK TABLE ${TABLES.map((t) => `"${t}"`).join(', ')} IN SHARE UPDATE EXCLUSIVE MODE`);
    const size = { [NEVER]: 'reltuples = -1, relpages = 0', [EMPTIED]: 'reltuples = 0, relpages = greatest(pg_relation_size(c.oid) / 8192, 1)' };
    const without = new Map<string, Awaited<ReturnType<typeof run>>>();
    for (const state of STATES) {
      await q(`UPDATE pg_class c SET ${size[state]}, relallvisible = 0 WHERE oid = ANY (SELECT format('public.%I', t)::regclass FROM unnest($1::text[]) t)`, [TABLES]);
      for (const door of DOORS) {
        without.set(door.label + state, await run(door.call, door.values, door.caller, door.left));
      }
    }
    await q(`ANALYZE ${TABLES.map((t) => `"${t}"`).join(', ')}`);
    for (const door of DOORS) {
      const given = await run(door.call, door.values, door.caller, door.left);
      for (const state of STATES) {
        const before = without.get(door.label + state)!;
        const per = before.pages / MARKS;
        const ok = per <= door.limit && before.answer === given.answer && given.answer.length > 60;
        if (!ok) failures += 1;
        console.log(
          `${ok ? 'ok  ' : 'FAIL'} ${door.label}, ${state} tabeller: ${before.pages} sidor utan statistik (${per.toFixed(3)} per markering, högst ${door.limit}), ${given.pages} med; ` +
            (before.answer === given.answer ? 'samma svar' : `olika svar\n     utan ${before.answer.slice(0, 400)}\n     med  ${given.answer.slice(0, 400)}`),
        );
      }
    }
  } finally {
    await q('ROLLBACK');
    await sql.end();
  }
  if (failures > 0) {
    console.error(`${failures} håller inte`);
    process.exit(1);
  }
  console.log('Frånvarons räkningar håller tiden utan statistik.');
}

/**
 * Pages for each mark of the school. Measured, in the order of the limits: 1.13, 1.18, 0.08, 0.003, 0.08, 0.003, 0.003 and 0.006 in tables never analyzed; 1.13, between 1.3 and 2.7,
 * 0.08, 0.003, 0.08, 0.003, 0.005 and 0.01 in emptied ones, whether or not other probes have run before this one (after them, the watch and the month read less). In the form before
 * 20270429100000 the first four took 122, 5.6, 8.2 and 0.32 in tables never analyzed. In the form before 20270504090000 the month and the class did not finish in 45 seconds in emptied
 * ones, and the patterns took 3.1 and 0.11. With the class's enrolments read anew for every mark (not MATERIALIZED) the class took between 4 and 16 in a database nothing else had used.
 */
const PER_MARK = { evaluate: 4, month: 4.5, classPupils: 0.8, pupil: 0.03, classPatterns: 0.8, pupilPatterns: 0.02, ownAttendance: 0.02, pupilHead: 0.02 };

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
