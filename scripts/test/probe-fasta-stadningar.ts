/**
 * De fasta städningarna kan pausas per skola (P3b, 20270403090000), against a real database.
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-fasta-stadningar.ts
 *
 * The rule (app.fixed_cleanings_run) and the three cleanings it holds: the absence statistics' trim (app.absence_stats_trim), the export ledger's purge
 * (app.school_export_expire, the rows and not the file's pieces) and the reporting-reminder ledger's trim (inside app.reporting_remind). The rows are made as the owner,
 * without their foreign keys (`session_replication_role = replica`: the cleanings never read the rows they hold), in a school of the probe's own that it drops.
 *
 *   (1) THE RULE: a school with no decision runs them on the last day of 2026 and not from 2027-01-01, at the school's own midnight (the moment is given, not the clock's, and
 *       tried in five zones on both sides of the turn of the year); a decision of "run" wins over the day and one of "pause" too; the time of the decision is the database's,
 *       whatever the client sent; with no moment given the rule is the school's now;
 *   (2) A SCHOOL THAT PAUSED THEM keeps the three kinds of rows that are older than their time, and a school that runs them loses those rows, in the same call;
 *   (3) A SCHOOL WITH NO DECISION does what the day says: the rows go when it is before 2027-01-01 at the school and stay from then (asked of the clock, so the probe
 *       holds on either side of the date);
 *   (4) A PAUSE IS ONE SCHOOL'S: another school's old rows go in the call that leaves the paused school's;
 *   (6) THE HISTORY (g720 F1): each decision is a row naming who decided it (nobody for the owner, the person's id for a session that is one), the rows are kept as they were
 *       (not changed or removed even by the owner, but by a school's or a person's own deletion), and the person's deletion nulls the name and keeps the decision;
 *   (7) WHAT THE FIRST NIGHT WOULD TAKE (g720 F6): the counts the page shows are what the three cleanings then remove, kind by kind, and rows that are not old are counted by none.
 *   (8) THE NOTICE THAT THEY ARE PAUSED (P4, g750 F3): two sessions asking at once for one school's notice write each administrator's notice once, the second waiting for the advisory lock.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../../src/database/pool-config';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}.`);
  return value;
}

let failures = 0;
async function check(label: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${label}\n     ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
}

const tag = randomUUID().slice(0, 8);
const made: string[] = [];
let owner: PrismaClient;

async function school(key: string, timezone = 'Europe/Stockholm'): Promise<string> {
  const row = await owner.school.create({ data: { name: `Probe pausade städningar ${key} ${tag}`, slug: `probe-fasta-${key}-${tag}`, timezone } });
  made.push(row.id);
  return row.id;
}

/** The rule at a moment (an ISO instant), or now. */
const run = async (schoolId: string, at?: string): Promise<boolean> => {
  const rows = at
    ? await owner.$queryRaw<{ runs: boolean }[]>(Prisma.sql`SELECT app.fixed_cleanings_run(${schoolId}::uuid, ${at}::timestamptz) AS runs`)
    : await owner.$queryRaw<{ runs: boolean }[]>(Prisma.sql`SELECT app.fixed_cleanings_run(${schoolId}::uuid) AS runs`);
  return rows[0]!.runs;
};

/** Whether the school's today is before 2027-01-01, asked of the database's clock. */
const beforeThe2027 = async (): Promise<boolean> =>
  (await owner.$queryRaw<{ before: boolean }[]>(Prisma.sql`SELECT (clock_timestamp() AT TIME ZONE 'Europe/Stockholm')::date < DATE '2027-01-01' AS before`))[0]!.before;

const decide = (schoolId: string, runs: boolean, reference: string | null = null) =>
  owner.$executeRaw(
    Prisma.sql`INSERT INTO "FixedCleaningSettings" ("schoolId", "runs", "reference") VALUES (${schoolId}::uuid, ${runs}, ${reference}) ON CONFLICT ("schoolId") DO UPDATE SET "runs" = EXCLUDED."runs", "reference" = EXCLUDED."reference"`,
  );

const OLD_MONTH = '2019-01-01';
const OLD_EXPORT = '2019-01-15T12:00:00Z';
const OLD_LESSON_DAY = '2019-01-15';
/** A weekday: app.reporting_remind does nothing at the weekend. */
const A_THURSDAY = '2026-12-10';

/** The three kinds of rows older than their time, in one school. Returns their ids. */
async function oldRows(schoolId: string): Promise<{ stat: string; ledger: string; reminder: string }> {
  const stat = randomUUID();
  const ledger = randomUUID();
  const reminder = randomUUID();
  await owner.$transaction(async (tx) => {
    // The rows hold keys to rows the cleanings never read: made without them.
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "AbsenceStatsMonths" ("id", "schoolId", "studentGroupId", "month", "throughDay", "pupils", "pupilsRegistered", "lessonsHeld", "lessonsReported")
      VALUES (${stat}::uuid, ${schoolId}::uuid, NULL, ${OLD_MONTH}::date, '2019-01-31'::date, 5, 0, 0, 0)`);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "SchoolExports" ("id", "schoolId", "status", "requestedAt", "finishedAt")
      VALUES (${ledger}::uuid, ${schoolId}::uuid, 'EXPIRED', ${OLD_EXPORT}::timestamptz, ${OLD_EXPORT}::timestamptz)`);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "teacherRemindersOn")
      VALUES (${schoolId}::uuid, true, '2026-01-01'::date)
      ON CONFLICT ("schoolId") DO NOTHING`);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO "ReportingReminders" ("id", "schoolId", "teacherId", "calendarLessonId", "lessonDate")
      VALUES (${reminder}::uuid, ${schoolId}::uuid, ${randomUUID()}::uuid, ${randomUUID()}::uuid, ${OLD_LESSON_DAY}::date)`);
  });
  return { stat, ledger, reminder };
}

/** The three cleanings, once, as the jobs call them. */
async function clean(schoolId: string): Promise<void> {
  const yesterday = (await owner.$queryRaw<{ day: string }[]>(Prisma.sql`SELECT ((clock_timestamp() AT TIME ZONE 'Europe/Stockholm')::date - 1)::text AS day`))[0]!.day;
  await owner.$queryRaw(Prisma.sql`SELECT app.absence_stats_trim(${schoolId}::uuid, ${yesterday}::date)`);
  await owner.$queryRaw(Prisma.sql`SELECT * FROM app.school_export_expire('13 months'::interval)`);
  await owner.$queryRaw(Prisma.sql`SELECT * FROM app.reporting_remind(${schoolId}::uuid, ${A_THURSDAY}::date)`);
}

const stands = async (id: string, table: string): Promise<boolean> =>
  (await owner.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${table}" WHERE "id" = $1::uuid`, id))[0]!.n === 1n;

async function main(): Promise<void> {
  owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  try {
    await check('(1) a school with no decision runs the cleanings on the last day of 2026 and not from 2027-01-01, and with no moment given asks the clock', async () => {
      const id = await school('r1');
      assert.equal(await run(id, '2026-12-31T12:00:00Z'), true);
      assert.equal(await run(id, '2027-01-01T12:00:00Z'), false);
      assert.equal(await run(id, '2030-06-01T12:00:00Z'), false);
      assert.equal(await run(id, '2024-06-01T12:00:00Z'), true);
      assert.equal(await run(id), await beforeThe2027());
    });

    await check('(1) the turn of the year is the school\'s own midnight: five zones, two moments either side, and a school the database does not know is Stockholm\'s', async () => {
      // 22:30 UTC on the 31st is 23:30 in Stockholm, 14:30 in Los Angeles and already the 1st (11:30 and 07:30) in Auckland and Tokyo; an hour later Stockholm is over the line too.
      const before = '2026-12-31T22:30:00Z';
      const after = '2026-12-31T23:30:00Z';
      const later = '2027-01-01T00:30:00Z';
      const expected: Array<[string, boolean, boolean, boolean]> = [
        ['Europe/Stockholm', true, false, false],
        ['UTC', true, true, false],
        ['America/Los_Angeles', true, true, true],
        ['Pacific/Auckland', false, false, false],
        ['Asia/Tokyo', false, false, false],
      ];
      for (const [zone, atBefore, atAfter, atLater] of expected) {
        const id = await school(`z-${zone.replace(/\W/g, '')}`, zone);
        assert.equal(await run(id, before), atBefore, `${zone} at ${before}`);
        assert.equal(await run(id, after), atAfter, `${zone} at ${after}`);
        assert.equal(await run(id, later), atLater, `${zone} at ${later}`);
      }
      const nobody = randomUUID();
      assert.equal(await run(nobody, before), true, 'an unknown school, before');
      assert.equal(await run(nobody, after), false, 'an unknown school, after');
    });

    await check('(1) a decision of "run" wins over the day, a decision of "pause" wins too, and a later decision replaces the one before it', async () => {
      const id = await school('r2');
      await decide(id, true);
      assert.equal(await run(id, '2027-06-01T12:00:00Z'), true, 'run, after the date');
      await decide(id, false);
      assert.equal(await run(id, '2026-06-01T12:00:00Z'), false, 'pause, before the date');
      assert.equal(await run(id), false, 'pause, today');
      await decide(id, true);
      assert.equal(await run(id, '2027-06-01T12:00:00Z'), true, 'run again');
      assert.equal(Number((await owner.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM "FixedCleaningSettings" WHERE "schoolId" = ${id}::uuid`))[0]!.n), 1, 'one row a school');
    });

    await check('(1) the time of a decision is the database\'s, whatever the client sent, and a reference stays short', async () => {
      const id = await school('r3');
      await owner.$executeRaw(Prisma.sql`INSERT INTO "FixedCleaningSettings" ("schoolId", "runs", "decidedAt") VALUES (${id}::uuid, false, '2000-01-01T00:00:00Z'::timestamptz)`);
      const [row] = await owner.$queryRaw<{ stamped: boolean }[]>(Prisma.sql`SELECT ("decidedAt" > now() - interval '5 minutes') AS stamped FROM "FixedCleaningSettings" WHERE "schoolId" = ${id}::uuid`);
      assert.equal(row!.stamped, true);
      await owner.$executeRaw(Prisma.sql`UPDATE "FixedCleaningSettings" SET "decidedAt" = '2000-01-01T00:00:00Z'::timestamptz, "runs" = true WHERE "schoolId" = ${id}::uuid`);
      const [again] = await owner.$queryRaw<{ stamped: boolean }[]>(Prisma.sql`SELECT ("decidedAt" > now() - interval '5 minutes') AS stamped FROM "FixedCleaningSettings" WHERE "schoolId" = ${id}::uuid`);
      assert.equal(again!.stamped, true, 'an update stamps again');
      await assert.rejects(
        () => owner.$executeRaw(Prisma.sql`UPDATE "FixedCleaningSettings" SET "reference" = ${'x'.repeat(201)} WHERE "schoolId" = ${id}::uuid`),
        /FixedCleaningSettings_reference_is_short|check constraint/,
      );
    });

    await check('(2) a school that paused the cleanings keeps all three kinds of old rows, and one that runs them loses them, in the same call', async () => {
      const paused = await school('p1');
      const running = await school('p2');
      await decide(paused, false);
      await decide(running, true);
      const kept = await oldRows(paused);
      const gone = await oldRows(running);

      await clean(paused);
      await clean(running);

      assert.equal(await stands(kept.stat, 'AbsenceStatsMonths'), true, 'the statistics of the paused school stay');
      assert.equal(await stands(kept.ledger, 'SchoolExports'), true, 'the export ledger of the paused school stays');
      assert.equal(await stands(kept.reminder, 'ReportingReminders'), true, 'the reminder ledger of the paused school stays');
      assert.equal(await stands(gone.stat, 'AbsenceStatsMonths'), false, 'the statistics of the school that runs them go');
      assert.equal(await stands(gone.ledger, 'SchoolExports'), false, 'the export ledger of the school that runs them goes');
      assert.equal(await stands(gone.reminder, 'ReportingReminders'), false, 'the reminder ledger of the school that runs them goes');
    });

    await check('(3) a school with no decision does what the day says: the rows go before 2027-01-01 at the school and stay from then', async () => {
      const id = await school('n1');
      const rows = await oldRows(id);
      const before = await beforeThe2027();

      await clean(id);

      for (const [table, key] of [['AbsenceStatsMonths', rows.stat], ['SchoolExports', rows.ledger], ['ReportingReminders', rows.reminder]] as const) {
        assert.equal(await stands(key, table), !before, `${table}: ${before ? 'before' : 'from'} 2027-01-01 the row ${before ? 'goes' : 'stays'}`);
      }
    });

    await check('(4) the pause is one school\'s: a school that runs them is cleaned in the call that leaves the paused school\'s rows', async () => {
      const paused = await school('o1');
      const other = await school('o2');
      await decide(paused, false);
      await decide(other, true);
      const kept = await oldRows(paused);
      const gone = await oldRows(other);
      // One call of the export ledger's purge for every school: the paused school's row is not taken with the other's.
      await owner.$queryRaw(Prisma.sql`SELECT * FROM app.school_export_expire('13 months'::interval)`);
      assert.equal(await stands(kept.ledger, 'SchoolExports'), true);
      assert.equal(await stands(gone.ledger, 'SchoolExports'), false);
    });

    await check('(5) the cleanings that do not touch records about people are not held: the export\'s file goes with its expiry, whatever the school decided', async () => {
      const id = await school('f1');
      await decide(id, false);
      const exportId = randomUUID();
      await owner.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "SchoolExports" ("id", "schoolId", "status", "requestedAt", "startedAt", "finishedAt", "expiresAt", "byteSize", "chunkCount", "sha256")
          VALUES (${exportId}::uuid, ${id}::uuid, 'READY', now() - interval '3 days', now() - interval '3 days', now() - interval '3 days', now() - interval '1 hour', 3, 1, ${'a'.repeat(64)})`);
        await tx.$executeRaw(Prisma.sql`INSERT INTO "SchoolExportChunks" ("exportId", "seq", "schoolId", "bytes") VALUES (${exportId}::uuid, 0, ${id}::uuid, '\\x616263'::bytea)`);
      });
      await owner.$queryRaw(Prisma.sql`SELECT * FROM app.school_export_expire('13 months'::interval)`);
      const chunks = Number((await owner.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM "SchoolExportChunks" WHERE "exportId" = ${exportId}::uuid`))[0]!.n);
      assert.equal(chunks, 0, 'the file\'s pieces are gone');
      const [expired] = await owner.$queryRaw<{ status: string }[]>(Prisma.sql`SELECT status::text FROM "SchoolExports" WHERE "id" = ${exportId}::uuid`);
      assert.equal(expired!.status, 'EXPIRED', 'the order row stays, now as an expired one');
    });

    await check('(6) every decision is a row of the history, kept as it was: the owner changes and removes none, and a person\'s deletion nulls the name and keeps the decision', async () => {
      const id = await school('h1');
      await decide(id, true, 'Dnr 1');
      await decide(id, false);
      const rows = () =>
        owner.$queryRaw<{ runs: boolean; reference: string | null; by: string | null }[]>(
          Prisma.sql`SELECT "runs", "reference", "decidedById"::text AS by FROM "FixedCleaningDecisions" WHERE "schoolId" = ${id}::uuid ORDER BY "decidedAt", "id"`,
        );
      assert.deepEqual(await rows(), [
        { runs: true, reference: 'Dnr 1', by: null },
        { runs: false, reference: null, by: null },
      ]);
      // Not changed or removed even by the owner: a decision is replaced by another, never edited.
      await assert.rejects(() => owner.$executeRaw(Prisma.sql`UPDATE "FixedCleaningDecisions" SET "runs" = true WHERE "schoolId" = ${id}::uuid`), /FIXED_CLEANING_DECISIONS_ARE_APPEND_ONLY|FC409/);
      await assert.rejects(() => owner.$executeRaw(Prisma.sql`DELETE FROM "FixedCleaningDecisions" WHERE "schoolId" = ${id}::uuid`), /FIXED_CLEANING_DECISIONS_ARE_APPEND_ONLY|FC409/);
      assert.equal((await rows()).length, 2, 'the refused changes left both rows');

      // A session that is a person: the row names them. Their deletion nulls the name and the decision stands.
      const person = await owner.user.create({ data: { schoolId: id, email: `beslut-${tag}@example.invalid`, firstName: 'Hanna', lastName: 'Beslut', role: 'TEACHER', authId: randomUUID(), isActive: true } });
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: person.authId })}, true)`);
        await tx.$executeRaw(Prisma.sql`UPDATE "FixedCleaningSettings" SET "runs" = true, "reference" = 'Dnr 2' WHERE "schoolId" = ${id}::uuid`);
      });
      const named = await rows();
      assert.equal(named.length, 3);
      assert.deepEqual(named[2], { runs: true, reference: 'Dnr 2', by: person.id });
      await owner.user.delete({ where: { id: person.id } });
      const after = await rows();
      assert.equal(after.length, 3, 'the decisions stand when the person is gone');
      assert.deepEqual(after[2], { runs: true, reference: 'Dnr 2', by: null });
    });

    await check('(6) the time of a decision is its own and not its transaction\'s: three decisions in one transaction are three rows with three times, in the order they were made (g720b F3)', async () => {
      const id = await school('h2');
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`INSERT INTO "FixedCleaningSettings" ("schoolId", "runs", "reference") VALUES (${id}::uuid, true, 'a')`);
        await tx.$executeRaw(Prisma.sql`UPDATE "FixedCleaningSettings" SET "runs" = false, "reference" = 'b' WHERE "schoolId" = ${id}::uuid`);
        await tx.$executeRaw(Prisma.sql`UPDATE "FixedCleaningSettings" SET "runs" = true, "reference" = 'c' WHERE "schoolId" = ${id}::uuid`);
      });
      const rows = await owner.$queryRaw<{ runs: boolean; reference: string }[]>(
        Prisma.sql`SELECT "runs", "reference" FROM "FixedCleaningDecisions" WHERE "schoolId" = ${id}::uuid ORDER BY "decidedAt", "id"`,
      );
      assert.deepEqual(rows.map((row) => row.reference), ['a', 'b', 'c'], 'the order of the times is the order the decisions were made in');
      // Counted in the database, to the microsecond: a JavaScript Date has milliseconds, and three statements of one transaction can all fall in one of them.
      const [times] = await owner.$queryRaw<{ n: bigint }[]>(
        Prisma.sql`SELECT count(DISTINCT "decidedAt") AS n FROM "FixedCleaningDecisions" WHERE "schoolId" = ${id}::uuid`,
      );
      assert.equal(Number(times!.n), 3, 'three decisions, three times');
      const [row] = await owner.$queryRaw<{ same: boolean }[]>(
        Prisma.sql`SELECT (s."decidedAt" = (SELECT max(d."decidedAt") FROM "FixedCleaningDecisions" d WHERE d."schoolId" = s."schoolId")) AS same FROM "FixedCleaningSettings" s WHERE s."schoolId" = ${id}::uuid`,
      );
      assert.equal(row!.same, true, 'the time of the decision in force is the time of the last row of the history');
    });

    await check('(7) what the first night would take is what the three cleanings then remove, kind by kind; a row that is not old is counted by none, and a pause counts the same', async () => {
      const id = await school('w1');
      await decide(id, false);
      const old = { stat: ['2019-01-01', '2019-02-01', '2019-03-01'], ledger: 2, reminders: 4 };
      await owner.$transaction(async (tx) => {
        // The rows hold keys to rows the cleanings never read: made without them.
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        for (const month of old.stat) {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "AbsenceStatsMonths" ("id", "schoolId", "studentGroupId", "month", "throughDay", "pupils", "pupilsRegistered", "lessonsHeld", "lessonsReported")
            VALUES (${randomUUID()}::uuid, ${id}::uuid, NULL, ${month}::date, ${month}::date, 5, 0, 0, 0)`);
        }
        // One month that is not old: the first of this month.
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "AbsenceStatsMonths" ("id", "schoolId", "studentGroupId", "month", "throughDay", "pupils", "pupilsRegistered", "lessonsHeld", "lessonsReported")
          VALUES (${randomUUID()}::uuid, ${id}::uuid, NULL, date_trunc('month', clock_timestamp())::date, date_trunc('month', clock_timestamp())::date, 5, 0, 0, 0)`);
        for (let n = 0; n < old.ledger; n += 1) {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "SchoolExports" ("id", "schoolId", "status", "requestedAt", "finishedAt") VALUES (${randomUUID()}::uuid, ${id}::uuid, 'EXPIRED', ${OLD_EXPORT}::timestamptz, ${OLD_EXPORT}::timestamptz)`);
        }
        // An old order that failed is a ledger row too, and goes with the others.
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "SchoolExports" ("id", "schoolId", "status", "requestedAt", "finishedAt", "errorClass") VALUES (${randomUUID()}::uuid, ${id}::uuid, 'FAILED', ${OLD_EXPORT}::timestamptz, ${OLD_EXPORT}::timestamptz, 'Error')`);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "SchoolExports" ("id", "schoolId", "status", "requestedAt", "finishedAt") VALUES (${randomUUID()}::uuid, ${id}::uuid, 'EXPIRED', clock_timestamp(), clock_timestamp())`);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "teacherRemindersOn") VALUES (${id}::uuid, true, '2026-01-01'::date) ON CONFLICT ("schoolId") DO NOTHING`);
        for (let n = 0; n < old.reminders; n += 1) {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "ReportingReminders" ("id", "schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (${randomUUID()}::uuid, ${id}::uuid, ${randomUUID()}::uuid, ${randomUUID()}::uuid, ('2019-01-15'::date + ${n}::int))`);
        }
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "ReportingReminders" ("id", "schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (${randomUUID()}::uuid, ${id}::uuid, ${randomUUID()}::uuid, ${randomUUID()}::uuid, current_date)`);
      });
      const waiting = async () => {
        const [row] = await owner.$queryRaw<{ absence_months: bigint; export_orders: bigint; reminders: bigint }[]>(
          Prisma.sql`SELECT absence_months, export_orders, reminders FROM app.fixed_cleanings_waiting_for(${id}::uuid, '13 months'::interval)`,
        );
        return { absence: Number(row!.absence_months), orders: Number(row!.export_orders), reminders: Number(row!.reminders) };
      };
      const held = async () => {
        const [row] = await owner.$queryRaw<{ a: bigint; e: bigint; r: bigint }[]>(Prisma.sql`
          SELECT (SELECT count(*) FROM "AbsenceStatsMonths" WHERE "schoolId" = ${id}::uuid) AS a,
                 (SELECT count(*) FROM "SchoolExports" WHERE "schoolId" = ${id}::uuid) AS e,
                 (SELECT count(*) FROM "ReportingReminders" WHERE "schoolId" = ${id}::uuid) AS r`);
        return { absence: Number(row!.a), orders: Number(row!.e), reminders: Number(row!.r) };
      };

      const counted = await waiting();
      assert.deepEqual(counted, { absence: 3, orders: 3, reminders: 4 }, 'a pause counts what it holds back');
      const before = await held();
      assert.deepEqual(before, { absence: 4, orders: 4, reminders: 5 });
      await clean(id);
      assert.deepEqual(await held(), before, 'and a pause removes none of it');

      await decide(id, true);
      await clean(id);
      const after = await held();
      assert.deepEqual(
        { absence: before.absence - after.absence, orders: before.orders - after.orders, reminders: before.reminders - after.reminders },
        counted,
        'the first night removes what was counted',
      );
      assert.deepEqual(after, { absence: 1, orders: 1, reminders: 1 }, 'and the row that is not old stays, of each kind');
      assert.deepEqual(await waiting(), { absence: 0, orders: 0, reminders: 0 }, 'and nothing is left to count');
    });

    await check('(7) the counts keep to their boundaries: a reminder 60 days old is not old, 61 is; a month of statistics inside the three years is not, the month before them is; an order 13 months old less a day is not, and more is', async () => {
      const id = await school('w2');
      await owner.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        // The reminders are on: a school with them off counts none of the ledger (g720b F1), so the boundary below is only read for a school that has them on.
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "teacherRemindersOn") VALUES (${id}::uuid, true, '2026-01-01'::date) ON CONFLICT ("schoolId") DO NOTHING`);
        for (const days of [59, 60, 61]) {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "ReportingReminders" ("id", "schoolId", "teacherId", "calendarLessonId", "lessonDate")
            VALUES (${randomUUID()}::uuid, ${id}::uuid, ${randomUUID()}::uuid, ${randomUUID()}::uuid, ((clock_timestamp() AT TIME ZONE 'Europe/Stockholm')::date - ${days}::int))`);
        }
        // The school has no school year: the window opens on the first of the month 36 months before yesterday, and the month before it is the first that is old.
        for (const offset of [-1, 0]) {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "AbsenceStatsMonths" ("id", "schoolId", "studentGroupId", "month", "throughDay", "pupils", "pupilsRegistered", "lessonsHeld", "lessonsReported")
            SELECT ${randomUUID()}::uuid, ${id}::uuid, NULL, m::date, m::date, 5, 0, 0, 0
              FROM (SELECT date_trunc('month', ((clock_timestamp() AT TIME ZONE 'Europe/Stockholm')::date - 1) - interval '36 months') + (${offset}::int * interval '1 month') AS m) x`);
        }
        for (const [days, status] of [[-1, 'EXPIRED'], [1, 'EXPIRED']] as const) {
          await tx.$executeRaw(Prisma.sql`
            INSERT INTO "SchoolExports" ("id", "schoolId", "status", "requestedAt", "finishedAt")
            VALUES (${randomUUID()}::uuid, ${id}::uuid, ${status}::"SchoolExportStatus", clock_timestamp() - interval '14 months', clock_timestamp() - interval '13 months' + (${days}::int * interval '1 day'))`);
        }
      });
      const [row] = await owner.$queryRaw<{ absence_months: bigint; export_orders: bigint; reminders: bigint }[]>(
        Prisma.sql`SELECT absence_months, export_orders, reminders FROM app.fixed_cleanings_waiting_for(${id}::uuid, '13 months'::interval)`,
      );
      assert.deepEqual({ absence: Number(row!.absence_months), orders: Number(row!.export_orders), reminders: Number(row!.reminders) }, { absence: 1, orders: 1, reminders: 1 }, 'the reminders on, the ledger row of 61 days counts and those of 59 and 60 do not');
    });

    await check('(7) a school whose reminders are off counts no reminder row, and the night leaves them; the reminders on again, both count and take them (g720b F1)', async () => {
      const id = await school('w3');
      await decide(id, true);
      await owner.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "ReportingReminders" ("id", "schoolId", "teacherId", "calendarLessonId", "lessonDate") VALUES (${randomUUID()}::uuid, ${id}::uuid, ${randomUUID()}::uuid, ${randomUUID()}::uuid, '2019-01-15'::date)`);
      });
      const waiting = async () => {
        const [row] = await owner.$queryRaw<{ reminders: bigint }[]>(Prisma.sql`SELECT reminders FROM app.fixed_cleanings_waiting_for(${id}::uuid, '13 months'::interval)`);
        return Number(row!.reminders);
      };
      const held = async () => Number((await owner.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM "ReportingReminders" WHERE "schoolId" = ${id}::uuid`))[0]!.n);
      assert.equal(await waiting(), 0, 'a school with no settings row has nothing of the ledger waiting');
      await clean(id);
      assert.equal(await held(), 1, 'and the night leaves the row');
      await owner.$executeRaw(Prisma.sql`INSERT INTO "ReportingSettings" ("schoolId", "teacherReminders", "teacherRemindersOn") VALUES (${id}::uuid, false, NULL)`);
      assert.equal(await waiting(), 0, 'nor has one whose reminders are off');
      await clean(id);
      assert.equal(await held(), 1, 'and the night leaves the row');
      await owner.$executeRaw(Prisma.sql`UPDATE "ReportingSettings" SET "teacherReminders" = true, "teacherRemindersOn" = '2026-01-01'::date WHERE "schoolId" = ${id}::uuid`);
      assert.equal(await waiting(), 1, 'the reminders on, the row is waiting');
      await clean(id);
      assert.equal(await held(), 0, 'and the night takes it');
    });

    // (8) The notice that the cleanings are paused (P4, 20270407090100): two API instances can be alive during a deploy and both ask for one school's notice. The advisory lock per school
    // (fixed-cleanings-notice:<school>) makes the second wait for the first and then find each administrator told: two sessions, never four rows (g750 F3). A moment inside the first window is given,
    // so the check holds on any day.
    await check('(8) two sessions asking for one school\'s notice at once write each administrator\'s notice once: the second waits for the first, and writes nothing', async () => {
      const id = await school('besked');
      const AT = '2026-12-22T09:00:00+01:00';
      for (const profile of ['REKTOR', 'FULL']) {
        await owner.$executeRaw(
          Prisma.sql`INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
                     VALUES (${id}::uuid, ${`besked-${profile.toLowerCase()}-${tag}@example.invalid`}, 'Besked', ${profile}, 'SCHOOL_ADMIN', ${profile}::"AdminProfile", gen_random_uuid(), true, now())`,
        );
      }
      const ask = (client: Prisma.TransactionClient) => client.$queryRaw<{ user_id: string }[]>(Prisma.sql`SELECT user_id FROM app.fixed_cleanings_notice_at(${id}::uuid, ${AT}::timestamptz)`);
      let mayCommit!: () => void;
      const firstMayCommit = new Promise<void>((resolve) => (mayCommit = resolve));
      let hasWritten!: () => void;
      const firstHasWritten = new Promise<void>((resolve) => (hasWritten = resolve));
      const first = owner.$transaction(
        async (client) => {
          const rows = await ask(client);
          hasWritten();
          await firstMayCommit;
          return rows.length;
        },
        { timeout: 30_000 },
      );
      await firstHasWritten;
      let secondDone = false;
      const second = owner.$transaction(
        async (client) => {
          const rows = await ask(client);
          secondDone = true;
          return rows.length;
        },
        { timeout: 30_000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.equal(secondDone, false, 'the second session waits while the first holds the school\'s lock');
      mayCommit();
      assert.equal(await first, 2, 'the first writes one notice for the rektor and one for the full administrator');
      assert.equal(await second, 0, 'the second, let in when the first has committed, finds both told and writes nothing');
      const [rows] = await owner.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM "Notifications" WHERE "schoolId" = ${id}::uuid AND "type" = 'FIXED_CLEANINGS_PAUSE'`);
      assert.equal(Number(rows!.n), 2, 'two rows in the school\'s inbox, not four');
    });
  } finally {
    const dropped = made.splice(0);
    for (const id of dropped) await owner.school.delete({ where: { id } }).catch(() => undefined);
    // The history goes with its school (a cascade the append-only trigger lets through).
    const [left] = await owner.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM "FixedCleaningDecisions" WHERE "schoolId" = ANY(${dropped}::uuid[])`);
    if (Number(left!.n) !== 0) {
      failures += 1;
      console.error(`FAIL the history of the probe's schools was not removed with them (${left!.n} rows)`);
    }
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
