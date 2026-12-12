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
 *   (1) THE RULE: a school with no decision runs them on the last day of 2026 and not from 2027-01-01 (the day is given, not the clock's); a decision of "run" wins over
 *       the day and one of "pause" too; the time of the decision is the database's, whatever the client sent; with no day given the rule is the school's today;
 *   (2) A SCHOOL THAT PAUSED THEM keeps the three kinds of rows that are older than their time, and a school that runs them loses those rows, in the same call;
 *   (3) A SCHOOL WITH NO DECISION does what the day says: the rows go when it is before 2027-01-01 at the school and stay from then (asked of the clock, so the probe
 *       holds on either side of the date);
 *   (4) A PAUSE IS ONE SCHOOL'S: another school's old rows go in the call that leaves the paused school's.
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

async function school(key: string): Promise<string> {
  const row = await owner.school.create({ data: { name: `Probe pausade städningar ${key} ${tag}`, slug: `probe-fasta-${key}-${tag}`, timezone: 'Europe/Stockholm' } });
  made.push(row.id);
  return row.id;
}

const run = async (schoolId: string, on?: string): Promise<boolean> => {
  const rows = on
    ? await owner.$queryRaw<{ runs: boolean }[]>(Prisma.sql`SELECT app.fixed_cleanings_run(${schoolId}::uuid, ${on}::date) AS runs`)
    : await owner.$queryRaw<{ runs: boolean }[]>(Prisma.sql`SELECT app.fixed_cleanings_run(${schoolId}::uuid) AS runs`);
  return rows[0]!.runs;
};

/** Whether the school's today is before 2027-01-01, asked of the database's clock. */
const beforeThe2027 = async (): Promise<boolean> =>
  (await owner.$queryRaw<{ before: boolean }[]>(Prisma.sql`SELECT (clock_timestamp() AT TIME ZONE 'Europe/Stockholm')::date < DATE '2027-01-01' AS before`))[0]!.before;

const decide = (schoolId: string, runs: boolean) =>
  owner.$executeRaw(
    Prisma.sql`INSERT INTO "FixedCleaningSettings" ("schoolId", "runs") VALUES (${schoolId}::uuid, ${runs}) ON CONFLICT ("schoolId") DO UPDATE SET "runs" = EXCLUDED."runs"`,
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
    await check('(1) a school with no decision runs the cleanings on the last day of 2026 and not from 2027-01-01, and with no day given asks the clock', async () => {
      const id = await school('r1');
      assert.equal(await run(id, '2026-12-31'), true);
      assert.equal(await run(id, '2027-01-01'), false);
      assert.equal(await run(id, '2030-06-01'), false);
      assert.equal(await run(id, '2024-06-01'), true);
      assert.equal(await run(id), await beforeThe2027());
    });

    await check('(1) a decision of "run" wins over the day, a decision of "pause" wins too, and a later decision replaces the one before it', async () => {
      const id = await school('r2');
      await decide(id, true);
      assert.equal(await run(id, '2027-06-01'), true, 'run, after the date');
      await decide(id, false);
      assert.equal(await run(id, '2026-06-01'), false, 'pause, before the date');
      assert.equal(await run(id), false, 'pause, today');
      await decide(id, true);
      assert.equal(await run(id, '2027-06-01'), true, 'run again');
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
  } finally {
    for (const id of made.splice(0)) await owner.school.delete({ where: { id } }).catch(() => undefined);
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
