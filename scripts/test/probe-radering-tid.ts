/**
 * Läsårets radering och en klass radering har fått tid för det de gör (E5a, genomgången av tidsgränserna, rad 7). Ett läsår tar sina klasser, lektioner och närvaro med sig i EN sats, och tiden
 * är databasens egen: för en klass med ett års lektioner och närvaro 0,2 s, för ett läsår med 60 sådana klasser omkring 12 s, nära de 15 s som varje annan förfrågan har. En radering som inte
 * hinns klart hinns inte alls: transaktionen rullas tillbaka, satsen avbryts (TRANSACTION_TIMED_OUT) och läsåret eller klassen finns kvar. `AcademicYearsService.remove` och
 * `StudentGroupsService.remove` får därför `REMOVE_TIMEOUT_MS` (120 s), som de andra tunga skrivningarna av ett läsår.
 *
 *   (rt-a) ett läsår vars radering tar 17 s i databasen (en utlösare som väntar) tas bort, och är borta, där den föll på 15 s förr;
 *   (rt-b) detsamma för en klass;
 *   (rt-c) en radering som inte tar längre tid än 15 s gör som förut (ingenting ändras för de vanliga);
 *   (rt-d) inget annat än provets egna skolor rörs.
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   DATABASE_URL='postgresql://app_authenticated:app_authenticated_local@localhost:5432/schemapro?schema=public&connection_limit=4' \
 *   ./node_modules/.bin/ts-node --transpile-only scripts/test/probe-radering-tid.ts
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../../src/database/prisma.service';
import { AcademicYearsService } from '../../src/resources/academic-years.service';
import { StudentGroupsService } from '../../src/resources/student-groups.service';

const MARKER = 'probe-radering-tid';
const SLEEP_SECONDS = 17;

const owner = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
let failures = 0;
const check = async (label: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    console.log(`  ok   ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`  FAIL ${label}\n       ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
};

interface World {
  schoolId: string;
  admin: AuthenticatedUser;
  /** A year that goes slowly, a year that goes at once, and a class of each speed. */
  slowYear: string;
  quickYear: string;
  slowClass: string;
  quickClass: string;
}

async function plant(): Promise<World> {
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const school = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $1, 'Europe/Stockholm', now()) RETURNING id`, [`${MARKER}-skola`])).id;
  const year = async (name: string, from: number, to: number) =>
    (await one<{ id: string }>(`INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt") VALUES ($1, $2, current_date + $3::int, current_date + $4::int, false, 'NIOARIG', now()) RETURNING id`, [school, name, from, to])).id;
  const slowYear = await year(`${MARKER}-sov`, 400, 700);
  const quickYear = await year(`${MARKER}-snabb`, 800, 1000);
  const group = async (yearId: string, name: string) =>
    (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 'CLASS', 4, now()) RETURNING id`, [school, yearId, name])).id;
  const slowClass = await group(quickYear, `${MARKER}-sov`);
  const quickClass = await group(quickYear, `${MARKER}-snabb`);
  const authId = randomUUID();
  const adminRow = await one<{ id: string }>(
    `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt") VALUES ($1, $2, 'Sara', 'Tid', 'SCHOOL_ADMIN', 'FULL', $3, true, now()) RETURNING id`,
    [school, `${MARKER}@example.invalid`, authId],
  );
  const admin = { authId, role: Role.SCHOOL_ADMIN, userId: adminRow.id, schoolId: school, channel: 'WEB', adminProfile: 'FULL', hrRead: false } as unknown as AuthenticatedUser;
  return { schoolId: school, admin, slowYear, quickYear, slowClass, quickClass };
}

async function main(): Promise<void> {
  await owner.connect();
  const previous = process.env['DATABASE_URL'];
  const api = new PrismaService();
  process.env['DATABASE_URL'] = previous;
  const sweep = async () => {
    await owner.query(`DROP TRIGGER IF EXISTS probe_radering_sover ON "AcademicYears"`);
    await owner.query(`DROP TRIGGER IF EXISTS probe_radering_sover ON "StudentGroups"`);
    await owner.query(`DROP FUNCTION IF EXISTS public.probe_radering_sover()`);
    await owner.query(`DELETE FROM "Schools" WHERE slug LIKE $1`, [`${MARKER}-%`]);
  };
  await sweep();
  const before = (await owner.query<{ n: string }>(`SELECT (SELECT count(*) FROM "Users" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1))::text AS n`, [`${MARKER}-%`])).rows[0]!.n;

  try {
    const world = await plant();
    // A delete that waits in the database: the year or the class named `-sov` takes SLEEP_SECONDS to go, which is more than the 15 s an ordinary request has.
    await owner.query(
      `CREATE FUNCTION public.probe_radering_sover() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.name LIKE '${MARKER}-sov' THEN PERFORM pg_sleep(${SLEEP_SECONDS}); END IF; RETURN OLD; END $$`,
    );
    for (const table of ['AcademicYears', 'StudentGroups']) {
      await owner.query(`CREATE TRIGGER probe_radering_sover BEFORE DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION public.probe_radering_sover()`);
    }
    const years = new AcademicYearsService(api);
    const groups = new StudentGroupsService(api);
    const exists = async (table: string, id: string) => (await owner.query(`SELECT 1 FROM "${table}" WHERE id = $1`, [id])).rowCount === 1;

    // Both slow ones at once: the year and the class take their 17 s side by side.
    const started = Date.now();
    const [yearOutcome, classOutcome] = await Promise.all([years.remove(world.slowYear, world.admin).then(() => 'removed', (error: unknown) => error), groups.remove(world.slowClass, world.admin).then(() => 'removed', (error: unknown) => error)]);
    const seconds = (Date.now() - started) / 1000;

    await check(`(rt-a) a year whose delete takes ${SLEEP_SECONDS} s in the database is removed, and is gone`, async () => {
      assert.equal(yearOutcome, 'removed', `the removal of the year answered ${String(yearOutcome)}`);
      assert.equal(await exists('AcademicYears', world.slowYear), false);
      assert.ok(seconds >= SLEEP_SECONDS - 1, `it took ${seconds} s: the trigger was not waited for`);
    });
    await check(`(rt-b) a class whose delete takes ${SLEEP_SECONDS} s in the database is removed, and is gone`, async () => {
      assert.equal(classOutcome, 'removed', `the removal of the class answered ${String(classOutcome)}`);
      assert.equal(await exists('StudentGroups', world.slowClass), false);
    });
    await check('(rt-c) an ordinary delete goes as before', async () => {
      const started = Date.now();
      await groups.remove(world.quickClass, world.admin);
      await years.remove(world.quickYear, world.admin);
      assert.ok((Date.now() - started) / 1000 < 5, 'the quick ones took long');
      assert.equal(await exists('StudentGroups', world.quickClass), false);
      assert.equal(await exists('AcademicYears', world.quickYear), false);
    });
    await check('(rt-d) the probe touched no row of any other school', async () => {
      await sweep();
      const after = (await owner.query<{ n: string }>(`SELECT (SELECT count(*) FROM "Users" WHERE "schoolId" NOT IN (SELECT id FROM "Schools" WHERE slug LIKE $1))::text AS n`, [`${MARKER}-%`])).rows[0]!.n;
      assert.equal(after, before);
    });
  } finally {
    await sweep().catch((error) => console.error('sweep:', error));
    await api.$disconnect();
    await owner.end();
  }
  if (failures > 0) process.exit(1);
  console.log('probe-radering-tid passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
