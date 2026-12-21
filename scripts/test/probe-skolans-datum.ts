/**
 * Skolans dag i tre funktioner, och inte databasens (20270408090000, W-E9c): the three functions that asked `current_date` for the day answer on the school's own clock.
 *
 *   DATABASE_URL=... PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' npx ts-node --transpile-only scripts/test/probe-skolans-datum.ts
 *
 * The probe moves no clock. `app.school_date_at(school, instant)` takes the instant, so the zones are tried at instants round midnight; and the three functions, which ask `now()`, are tried in
 * a school whose zone is the one of two (UTC+14 and UTC-11) whose date is NOT the session's date at this moment: one of them always is, whatever the hour the probe runs at, so a function that
 * asks the session's date and not the school's is wrong in this probe at any hour (the session is set to UTC, as the API's doors set it).
 *
 *   (sd-a) app.school_date_at: a school in Europe/Stockholm round the midnight of winter and of summer time, a zone that is not Stockholm's, and a school with a zone the database does not know
 *          and one that is not there: both answer as Stockholm and neither throws;
 *   (sd-b) app.class_teacher_room_is_lent_in: a loan that ended on the school's yesterday is not lent, one that ends on the school's today is, the same loans asked of the borrower's school
 *          are lent as the borrower's own clock says, and the owner's school with a zone the database does not know does not throw;
 *   (sd-c) app.ss12000_year_is_emitted: in a school with no active year, a year that begins on the school's today is emitted and one that begins on its tomorrow is not;
 *   (sd-d) the trigger function app.ss12000_v_attendance_years and the two above no longer read `current_date`;
 *   (sd-e) the trigger function itself: a year that begins on the school's tomorrow is not told, when its start moves to the school's today the attendance in it is, and when it then moves a day earlier nothing is told again;
 *   (sd-f) the nightly claim (20270409090000): a school whose zone is none stops no other school's claim, not with a generic plan either, and is claimed on Stockholm's clock and not left out;
 *   (sd-g) the API's todayInZone and app.school_date_at give the same day for the same stored value.
 *
 * It works in two schools of its own and drops them.
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { todayInZone } from '../../src/common/utils/time';

const SLUG = 'probe-skolans-datum';

async function main(): Promise<void> {
  const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
  await owner.connect();
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const drop = async () => owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${SLUG}%`]);
  try {
    await drop();
    // The session's date is UTC's, as in the API's doors (W-E9b); `current_date` is that.
    await owner.query(`SET TIME ZONE 'UTC'`);
    const { sessionDate, ahead, behind } = await one<{ sessionDate: string; ahead: string; behind: string }>(
      `SELECT current_date::text AS "sessionDate", (now() AT TIME ZONE 'Pacific/Kiritimati')::date::text AS ahead, (now() AT TIME ZONE 'Pacific/Pago_Pago')::date::text AS behind`,
    );
    const zone = ahead !== sessionDate ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
    assert.notEqual(ahead === sessionDate ? behind : ahead, sessionDate, 'one of the two zones has another date than the session');
    const mk = async (suffix: string, timezone: string) =>
      (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, $3, now()) RETURNING id`, [`${SLUG}${suffix}`, `${SLUG}${suffix}`, timezone])).id;

    // (sd-a)
    const stockholm = await mk('-sthlm', 'Europe/Stockholm');
    const at = async (school: string, instant: string) => (await one<{ d: string }>(`SELECT app.school_date_at($1::uuid, $2::timestamptz)::text AS d`, [school, instant])).d;
    assert.equal(await at(stockholm, '2027-01-14T23:30:00Z'), '2027-01-15', 'winter time: 23:30 UTC is half past midnight on the school\'s clock (UTC+1)');
    assert.equal(await at(stockholm, '2027-01-14T22:59:00Z'), '2027-01-14', 'and 22:59 UTC is not yet');
    assert.equal(await at(stockholm, '2027-07-14T22:30:00Z'), '2027-07-15', 'summer time: 22:30 UTC is half past midnight (UTC+2)');
    assert.equal(await at(stockholm, '2027-07-14T21:59:00Z'), '2027-07-14', 'and 21:59 UTC is not yet');
    const other = await mk('-other', zone);
    assert.equal(await at(other, '2027-01-14T12:00:00Z'), zone === 'Pacific/Kiritimati' ? '2027-01-15' : '2027-01-14', 'another zone: the school\'s, and not Stockholm\'s');
    const unknown = await mk('-unknown', 'Not/AZone');
    assert.equal(await at(unknown, '2027-01-14T23:30:00Z'), '2027-01-15', 'a zone the database does not know answers as Stockholm and does not throw');
    assert.equal(await at('00000000-0000-4000-8000-000000000000', '2027-01-14T23:30:00Z'), '2027-01-15', 'a school that is not there answers as Stockholm');
    console.log('  ok  (sd-a) app.school_date_at: the school\'s clock round midnight, and Stockholm for an unknown zone or a school that is not there');

    // Both zones, one after the other: the one whose date is not the session's is where a function that asks the session's date is wrong, and the other must be right as well.
    for (const [at, inZone] of [[0, 'Pacific/Kiritimati'], [1, 'Pacific/Pago_Pago']] as const) {
      const school = await mk(`-z${at}`, inZone);
      const today = (await one<{ d: string }>(`SELECT app.school_today_of($1::uuid)::text AS d`, [school])).d;
      if (inZone === zone) assert.notEqual(today, sessionDate, 'the probe\'s school is at another date than the session');
      const room = async (schoolId: string, name: string) => (await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, "updatedAt") VALUES ($1, $2, now()) RETURNING id`, [schoolId, name])).id;
      const [ended, endsToday] = [await room(school, 'Slutade i går'), await room(school, 'Slutar i dag')];
      const borrower = await mk(`-b${at}`, 'Europe/Stockholm');
      /** A loan of the school's room to the borrower, which ends `endOffset` days from the school's today; the room the borrower has for it is returned. */
      const loan = async (roomId: string, endOffset: number): Promise<string> => {
        const local = await room(borrower, `Lånad ${endOffset}`);
        await owner.query(
          `INSERT INTO "RoomLoans" ("ownerSchoolId", "roomId", "borrowerSchoolId", "localRoomId", "localRoomName", "dayOfWeek", "startTime", "endTime", "startDate", "endDate", status, "decidedAt")
           VALUES ($1, $2, $3, $6, 'Lånad sal', 1, '08:00', '09:00', $4::date - 60, $4::date + $5::int, 'APPROVED', now())`,
          [school, roomId, borrower, today, endOffset, local],
        );
        return local;
      };
      const [localEnded, localEndsToday] = [await loan(ended, -1), await loan(endsToday, 0)];
      const lent = async (roomId: string, schoolId = school) => (await one<{ lent: boolean }>(`SELECT app.class_teacher_room_is_lent_in($1::uuid, $2::uuid) AS lent`, [schoolId, roomId])).lent;
      assert.equal(await lent(ended), false, 'a loan that ended on the school\'s yesterday is not lent');
      assert.equal(await lent(endsToday), true, 'a loan that ends on the school\'s today is');
      // The borrower's side of the same loans is asked as the borrower's school, on the borrower's clock (Europe/Stockholm): lent while the loan has not ended on the borrower's today.
      const stillOnBorrowersClock = async (offset: number) => (await one<{ e: boolean }>(`SELECT ($1::date + $2::int) >= app.school_today_of($3::uuid) AS e`, [today, offset, borrower])).e;
      assert.equal(await lent(localEnded, borrower), await stillOnBorrowersClock(-1), 'the borrower\'s room of a loan that ended on the owner\'s yesterday is lent while the loan has not ended on the borrower\'s today');
      assert.equal(await lent(localEndsToday, borrower), await stillOnBorrowersClock(0), 'and one that ends on the owner\'s today is lent as the borrower\'s clock says');
      await owner.query(`UPDATE "Schools" SET "timezone" = 'Not/AZone' WHERE id = $1`, [school]);
      await lent(endsToday);
      await owner.query(`UPDATE "Schools" SET "timezone" = $2 WHERE id = $1`, [school, inZone]);
      if (at === 1)
      console.log('  ok  (sd-b) app.class_teacher_room_is_lent_in: the school\'s yesterday is over and its today is not, and an unknown zone does not throw');

      // (sd-c) the school has no active year: a year that begins today is emitted, one that begins tomorrow is not.
      const year = async (name: string, startOffset: number, lengthDays: number) =>
        (
          await one<{ id: string }>(
            `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
             VALUES ($1, $2, $3::date + $4::int, $3::date + $4::int + $5::int, false, 'NIOARIG', now()) RETURNING id`,
            [school, name, today, startOffset, lengthDays],
          )
        ).id;
      const [beginsToday, beginsTomorrow] = [await year('i dag', 0, 0), await year('i morgon', 1, 100)];
      const emitted = async (yearId: string) => (await one<{ e: boolean }>(`SELECT app.ss12000_year_is_emitted($1::uuid) AS e`, [yearId])).e;
      assert.equal(await emitted(beginsToday), true, 'a year that begins on the school\'s today is emitted when no year is active');
      assert.equal(await emitted(beginsTomorrow), false, 'one that begins on its tomorrow is not');
      if (at === 1)
      console.log('  ok  (sd-c) app.ss12000_year_is_emitted: today is in and tomorrow is out, on the school\'s clock');

      // (sd-e) the trigger function: the school shares its attendance and has a year that begins on its tomorrow (not told); when the year's start moves to the school's today the year has
      // begun, and the version of the attendance in it moves (a trigger that asks the session's date moves it a day late or a day early, in the school whose date is not the session's).
      const person = async (role: string, tag: string) =>
        (
          await one<{ id: string }>(
            `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt")
             VALUES ($1, $2, 'Probe', $3, $4::"UserRole", gen_random_uuid(), true, now()) RETURNING id`,
            [school, `${SLUG}-${at}-${tag}@example.invalid`, tag, role],
          )
        ).id;
      const [admin, pupil] = [await person('SCHOOL_ADMIN', 'admin'), await person('STUDENT', 'pupil')];
      await owner.query(`INSERT INTO "AttendanceSharingDecisions" ("schoolId", shares, "decidedById") VALUES ($1, true, $2)`, [school, admin]);
      const group = (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "updatedAt") VALUES ($1, $2, 'Klass', now()) RETURNING id`, [school, beginsTomorrow])).id;
      const subject = (await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'Ämne', now()) RETURNING id`, [school])).id;
      const lesson = (
        await one<{ id: string }>(
          `INSERT INTO "CalendarLessons" ("schoolId", "subjectId", "studentGroupId", date, "startsAt", "endsAt", "updatedAt")
           VALUES ($1, $2, $3, $4::date + 5, now(), now(), now()) RETURNING id`,
          [school, subject, group, today],
        )
      ).id;
      await owner.query(
        `INSERT INTO "AttendanceRecords" ("schoolId", "calendarLessonId", "studentId", status, "recordedById", "recordedAt", "updatedAt") VALUES ($1, $2, $3, 'PRESENT', $4, now(), now())`,
        [school, lesson, pupil, admin],
      );
      const stamp = async () =>
        (await one<{ x: string }>(`SELECT xid::text AS x FROM "Ss12000EntityVersions" WHERE "schoolId" = $1 AND resource = 'Attendance'`, [school])).x;
      const before = await stamp();
      await owner.query(`UPDATE "AcademicYears" SET "startDate" = $2::date WHERE id = $1`, [beginsTomorrow, today]);
      assert.notEqual(await stamp(), before, 'a year that begins on the school\'s today has begun, and its attendance is told');
      // And the converse: the year has begun and moves a day earlier, so nothing new has begun and nothing is told again. A trigger one day off the school's tells it again in a school that is ahead
      // of the session's date (the first assertion is the one that fails in a school that is behind it), so the two together fail at any hour.
      const begun = await stamp();
      await owner.query(`UPDATE "AcademicYears" SET "startDate" = $2::date - 1 WHERE id = $1`, [beginsTomorrow, today]);
      assert.equal(await stamp(), begun, 'a year that has begun and begins a day earlier tells nothing again');
      if (at === 1) console.log('  ok  (sd-e) app.ss12000_v_attendance_years: a year that begins on the school\'s today is told with its attendance, on the school\'s clock');
    }

    // (sd-d)
    for (const name of ['class_teacher_room_is_lent_in', 'ss12000_year_is_emitted', 'ss12000_v_attendance_years']) {
      const { src } = await one<{ src: string }>(`SELECT prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = $1`, [name]);
      assert.ok(!/current_date|CURRENT_DATE/.test(src), `${name} no longer asks the session's date`);
      assert.ok(/school_today_of/.test(src), `${name} asks the school's day`);
    }
    console.log('  ok  (sd-d) none of the three reads current_date');

    // (sd-f) the nightly claim that every job shares (20270409090000), with the plan Postgres keeps once a session has run it a few times (forced here, so that the first call shows it): a
    // school elsewhere in the table whose zone is none does not stop it, an asked school with such a zone is claimed on Stockholm's clock, and one with a zone of its own on its own.
    const claimant = await mk('-claim', 'Europe/Stockholm');
    const broken = await mk('-broken', 'Not/AZone');
    const abbreviated = await mk('-cet', 'CET');
    const elsewhere = await mk('-elsewhere', zone);
    const { claimedAt, stockholmDay, ownDay } = await one<{ claimedAt: string; stockholmDay: string; ownDay: string }>(
      `SELECT now()::text AS "claimedAt", (now() AT TIME ZONE 'Europe/Stockholm')::date::text AS "stockholmDay", (now() AT TIME ZONE $1)::date::text AS "ownDay"`,
      [zone],
    );
    const claim = async (job: string, schools: string[]) => {
      await owner.query(`SET ROLE app_authenticated`);
      try {
        const { rows } = await owner.query<{ school: string; day: string }>(
          `SELECT school_id AS school, local_day::text AS day FROM app.job_claim_nightly($1, 0, $2::uuid[], 10, $3::timestamptz)`,
          [job, schools, claimedAt],
        );
        return new Map(rows.map((row) => [row.school, row.day]));
      } finally {
        await owner.query(`RESET ROLE`);
      }
    };
    await owner.query(`SET plan_cache_mode = force_generic_plan`);
    assert.deepEqual([...(await claim(`${SLUG}-1`, [claimant]))], [[claimant, stockholmDay]], 'a school elsewhere with a zone that is none does not stop the claim of another');
    const all = await claim(`${SLUG}-2`, [claimant, broken, abbreviated, elsewhere]);
    assert.equal(all.size, 4, 'every asked school is claimed, also one whose zone is none');
    assert.deepEqual([all.get(broken), all.get(abbreviated)], [stockholmDay, stockholmDay], 'a zone that is no zone name is read as Stockholm');
    assert.equal(all.get(elsewhere), ownDay, 'and a school with a zone of its own has its own day');
    // CLAIMED, NOT LEFT OUT (decided): a claim that skipped such a school would have it silently lose its retention purge and its other night jobs.
    assert.deepEqual([...(await claim(`${SLUG}-3`, [broken]))], [[broken, stockholmDay]], 'a school whose zone is none is claimed when it is the only one asked');
    await owner.query(`RESET plan_cache_mode`);
    console.log('  ok  (sd-f) app.job_claim_nightly: a zone that is none stops no claim and is read as Stockholm, also with a generic plan');

    // (sd-g) the API's todayInZone and the database's app.school_date_at give the same day for the same stored value, round midnight of winter and summer time.
    const values = [
      'Europe/Stockholm', 'europe/stockholm', 'Europe/London', 'Pacific/Auckland', 'America/St_Johns', 'Asia/Kathmandu', 'Etc/GMT+3', 'UTC', 'utc',
      'CET', '+01', '-0800', '+01:00', 'UTC+3', 'XYZ5', 'posixrules', 'Z', 'Mars/Olympus', 'Not/AZone', '', 'Europe/Stockholm ',
    ];
    const instants = ['2027-01-14T23:30:00Z', '2027-01-14T11:30:00Z', '2027-03-28T22:30:00Z', '2027-07-14T21:30:00Z', '2027-07-14T22:30:00Z'];
    for (const value of values) {
      await owner.query(`UPDATE "Schools" SET "timezone" = $2 WHERE id = $1`, [claimant, value]);
      for (const instant of instants) {
        assert.equal(todayInZone(value, new Date(instant)).toISOString().slice(0, 10), await at(claimant, instant), `todayInZone and app.school_date_at agree for "${value}" at ${instant}`);
      }
    }
    console.log(`  ok  (sd-g) the API's todayInZone and app.school_date_at give the same day for ${values.length} stored values at ${instants.length} instants`);
  } finally {
    await drop();
    await owner.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
