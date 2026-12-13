/**
 * Demoskolans återställning: delete the demo school and make it again, in one transaction, and only if it is the demo school.
 *
 *   npm run db:reset-demo                 what it would do, and whether it may (nothing is written)
 *   npm run db:reset-demo -- --yes        do it
 *   npm run db:seed -- --reset            the same as --yes, for the way it has always been run
 *
 * Connects via DIRECT_URL (table owner), as the seed does. It is the operator's: there is no button in the product, no role and
 * no route that can reach it (docs/DEPLOYMENT.md §37).
 *
 * WHAT STANDS BETWEEN IT AND A REAL SCHOOL. `db:seed --reset` used to delete the school with the slug `demo-skola`, whatever was in
 * it. The slug is unique, so a real school that had been given it would have gone, with its people and its schedule. Now the school's
 * row is locked (`FOR UPDATE`) in the transaction that deletes it, its facts are read after the lock, and src/demo-school/demo-guard.ts
 * judges them: the demo school is the school whose every person, active or not, has an address at the demo's domain (which has no
 * mailbox behind it) and which no huvudman and no other school is tied to. A person added between the reading and the delete cannot
 * be missed: adding one takes a lock on the school's row, which waits for this transaction, and then finds the school gone.
 * Nothing is deleted outside the school: a refusal is a return with nothing written, and a failure rolls the whole thing back.
 *
 * A DATABASE WITH A REAL SCHOOL. `db:seed` runs against whatever DIRECT_URL names, and the production database holds one school and none with
 * the demo's slug. Where the demo school is not there, the script makes it only if no person in the database has an address outside the names
 * reserved for examples (docs/DEPLOYMENT.md §37): a seed run against a database with a real school is refused, and nothing is made, so
 * `db:seed` and `db:seed --reset` against the wrong database add no school of fictional pupils to it. Where the demo school is there it is
 * judged by its own people as above, and another school in the same database is not touched.
 *
 * LOGINS. The seed's people have no login. A tester who has linked the demo's administrator to a Supabase user (docs/DEPLOYMENT.md
 * §15.6) would lose it with the row: the Supabase user would stay, with no profile. So a login that only the demo school holds is
 * written back to the new row with the same address, `authId` and `invitedAt`. A login that another school also holds is not: a row
 * takes a login another row holds only through the gateway's invitation (Users_a_login_joins_another_school_by_invitation), and a
 * script that went round that would open the door the invitation is for. That person is invited again at /admin/people, and the
 * other school's row is not touched (the key is (authId, schoolId)). The Supabase user is never deleted.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../src/database/pool-config';
import { DEMO, isDemoAddress, isRealContact, judgeDatabase, judgeDemoSchool, refusalText, type DatabaseSchool, type DemoSpec, type Refusal, type SchoolFacts } from '../src/demo-school/demo-guard';
import { createDemoSchool, describeDemoSchool, type Db, type DemoSummary } from './demo-school';

export interface LoginReport {
  /** Logins written back to the new school's rows. */
  kept: number;
  /** Logins that were not: held by another school too, or on an address the demo does not make. Counts, never who. */
  dropped: number;
}

export type ResetResult =
  | { kind: 'CREATED'; schoolId: string; summary: DemoSummary }
  | { kind: 'RESET'; oldSchoolId: string; schoolId: string; summary: DemoSummary; logins: LoginReport }
  /** `schoolId` is the school that was refused, and null when it is the database: there is no demo school there to name. */
  | { kind: 'REFUSED'; schoolId: string | null; refusal: Refusal }
  /** A dry run: the school exists and may be reset. */
  | { kind: 'MAY_BE_RESET'; schoolId: string; people: number; logins: number }
  /** A dry run: there is no demo school, and the database is one it may be made in. */
  | { kind: 'MAY_BE_CREATED' };

export interface ResetOptions {
  spec?: DemoSpec;
  /** False to read and judge only: nothing is written. */
  write?: boolean;
  /**
   * Test seams, and nothing else: run inside the transaction, after the school is locked and judged (`afterJudged`) and after it is
   * deleted (`afterDeleted`). A hook that throws rolls the reset back.
   */
  afterJudged?: () => Promise<void>;
  afterDeleted?: () => Promise<void>;
}

const count = (rows: readonly { n: bigint | number }[]): number => Number(rows[0]?.n ?? 0);

/** The facts the guard judges, read after the school's row is locked. */
async function readFacts(tx: Db, spec: DemoSpec, schoolId: string, name: string): Promise<SchoolFacts> {
  // The people are locked as they are read. The school's row lock keeps a person from being ADDED, but nothing kept one who is already
  // there from being CHANGED between this reading and the delete: an address set to a real one after the judgement is a real person the
  // delete takes unseen. An update of the address waits for this transaction now, and finds the person gone.
  const people = await tx.$queryRaw<{ email: string | null }[]>(Prisma.sql`SELECT "email" FROM "Users" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
  const huvudman = await tx.$queryRaw<{ n: bigint }[]>(Prisma.sql`
    SELECT (SELECT count(*) FROM "HuvudmanSchools" WHERE "schoolId" = ${schoolId}::uuid)
         + (SELECT count(*) FROM "HuvudmanSchoolRequests" WHERE "schoolId" = ${schoolId}::uuid)
         + (SELECT count(*) FROM "HuvudmanSchoolEvents" WHERE "schoolId" = ${schoolId}::uuid) AS n`);
  const others = await tx.$queryRaw<{ n: bigint }[]>(Prisma.sql`
    SELECT (SELECT count(*) FROM "SchoolTravelTimes" WHERE ("schoolAId" = ${schoolId}::uuid AND "schoolBId" <> ${schoolId}::uuid) OR ("schoolBId" = ${schoolId}::uuid AND "schoolAId" <> ${schoolId}::uuid))
         + (SELECT count(*) FROM "RoomLoans" WHERE ("ownerSchoolId" = ${schoolId}::uuid AND "borrowerSchoolId" <> ${schoolId}::uuid) OR ("borrowerSchoolId" = ${schoolId}::uuid AND "ownerSchoolId" <> ${schoolId}::uuid))
         + (SELECT count(*) FROM "SharedTeacherMarks" WHERE ("schoolId" = ${schoolId}::uuid AND "withSchoolId" <> ${schoolId}::uuid) OR ("withSchoolId" = ${schoolId}::uuid AND "schoolId" <> ${schoolId}::uuid)) AS n`);
  return { slug: spec.slug, name, emails: people.map((row) => row.email), huvudmanTies: count(huvudman), otherSchoolTies: count(others), contactsOutsideUsers: await contactsOutsideUsers(tx, schoolId) };
}

/**
 * The contacts the school holds OUTSIDE `Users` that may be a real person's (g426-L-2): an external booking's contact (`contactEmail`, `contactPhone`), the
 * kitchen's address, and the third party a leave request names. The seed makes none of them. The rows are locked as the people are: the school's row lock
 * keeps a row from being ADDED (its foreign key waits for it), but not one already there from being CHANGED between this reading and the delete.
 */
async function contactsOutsideUsers(tx: Db, schoolId: string): Promise<number> {
  const bookings = await tx.$queryRaw<{ contactEmail: string | null; contactPhone: string | null }[]>(Prisma.sql`
    SELECT "contactEmail", "contactPhone" FROM "ExternalBookings" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
  const kitchen = await tx.$queryRaw<{ kitchenEmail: string | null }[]>(Prisma.sql`
    SELECT "kitchenEmail" FROM "KitchenSettings" WHERE "schoolId" = ${schoolId}::uuid FOR NO KEY UPDATE`);
  const leaves = await tx.$queryRaw<{ contactName: string | null; contactPhone: string | null }[]>(Prisma.sql`
    SELECT "contactName", "contactPhone" FROM "LeaveRequests"
     WHERE "schoolId" = ${schoolId}::uuid AND ("contactName" IS NOT NULL OR "contactPhone" IS NOT NULL) FOR NO KEY UPDATE`);
  return (
    bookings.filter((row) => isRealContact({ email: row.contactEmail, phone: row.contactPhone })).length +
    kitchen.filter((row) => isRealContact({ email: row.kitchenEmail })).length +
    leaves.filter((row) => isRealContact({ phone: row.contactPhone, named: row.contactName !== null })).length
  );
}

/**
 * What each school of the database holds of people, as far as the guard looks: the domains of their addresses, each once.
 * An address with anything but one `@` has no domain to trust: `split_part(…, '@', 2)` of `a@example.com@gmail.com` is `example.com`, the
 * part BETWEEN the two, and that address would pass as a reserved one. It is judged by the empty domain, which is not reserved.
 */
async function readDatabase(tx: Db): Promise<DatabaseSchool[]> {
  const rows = await tx.$queryRaw<{ domains: string[] }[]>(Prisma.sql`
    SELECT array_agg(DISTINCT CASE WHEN "email" ~ '^[^@]+@[^@]+$' THEN lower(split_part("email", '@', 2)) ELSE '' END) AS domains
    FROM "Users" GROUP BY "schoolId"`);
  return rows.map((row) => ({ domains: row.domains }));
}

interface Login {
  email: string;
  authId: string;
  invitedAt: Date;
}

/** The demo school's own logins: a row with an `invitedAt` has one. Those a second school also holds are counted apart. */
async function readLogins(tx: Db, schoolId: string): Promise<{ own: Login[]; shared: number }> {
  const rows = await tx.$queryRaw<{ email: string; authId: string; invitedAt: Date; elsewhere: bigint }[]>(Prisma.sql`
    SELECT u."email", u."authId"::text AS "authId", u."invitedAt",
           (SELECT count(*) FROM "Users" o WHERE o."authId" = u."authId" AND o."schoolId" <> u."schoolId") AS elsewhere
    FROM "Users" u
    WHERE u."schoolId" = ${schoolId}::uuid AND u."invitedAt" IS NOT NULL`);
  return {
    own: rows.filter((row) => Number(row.elsewhere) === 0).map((row) => ({ email: row.email, authId: row.authId, invitedAt: row.invitedAt })),
    shared: rows.filter((row) => Number(row.elsewhere) > 0).length,
  };
}

export async function resetDemoSchool(client: PrismaClient, options: ResetOptions = {}): Promise<ResetResult> {
  const spec = options.spec ?? DEMO;
  const write = options.write ?? true;
  return client.$transaction(
    async (tx) => {
      // The lock first, the facts after it: a person added by another connection waits for this transaction, and finds the school gone.
      const found = await tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`SELECT "id"::text AS id, "name" FROM "Schools" WHERE "slug" = ${spec.slug} FOR UPDATE`);
      const school = found[0];
      if (school === undefined) {
        // Not there: made only in a database that holds no real school. The lock above is on no row, so a school made in the same moment is
        // the unique slug's to refuse; a real school made in the same moment is not a case a seed is run in.
        const database = judgeDatabase(await readDatabase(tx));
        if (database !== null) return { kind: 'REFUSED' as const, schoolId: null, refusal: database };
        if (!write) return { kind: 'MAY_BE_CREATED' as const };
        const summary = await createDemoSchool(tx, spec);
        return { kind: 'CREATED' as const, schoolId: summary.schoolId, summary };
      }

      const refusal = judgeDemoSchool(await readFacts(tx, spec, school.id, school.name), spec);
      if (refusal !== null) return { kind: 'REFUSED' as const, schoolId: school.id, refusal };

      const logins = await readLogins(tx, school.id);
      if (!write) {
        const people = await tx.user.count({ where: { schoolId: school.id } });
        return { kind: 'MAY_BE_RESET' as const, schoolId: school.id, people, logins: logins.own.length + logins.shared };
      }

      await options.afterJudged?.();
      await tx.school.delete({ where: { id: school.id } });
      await options.afterDeleted?.();
      const summary = await createDemoSchool(tx, spec);

      // The logins only the demo held, back on the same address. An address the demo does not make (a tester's own, on the demo's
      // domain) has no row to go back to.
      let kept = 0;
      let dropped = logins.shared;
      for (const login of logins.own) {
        if (!isDemoAddress(login.email, spec.domain)) {
          dropped += 1;
          continue;
        }
        const updated = await tx.$executeRaw(Prisma.sql`
          UPDATE "Users" SET "authId" = ${login.authId}::uuid, "invitedAt" = ${login.invitedAt}
          WHERE "schoolId" = ${summary.schoolId}::uuid AND lower("email") = lower(${login.email})`);
        if (updated > 0) kept += 1;
        else dropped += 1;
      }
      return { kind: 'RESET' as const, oldSchoolId: school.id, schoolId: summary.schoolId, summary, logins: { kept, dropped } };
    },
    // 80 pupils and 33 posts are some three hundred statements, one at a time: a minute is plenty and a hung lock is not waited for for ever.
    { timeout: 120_000, maxWait: 30_000 },
  );
}

/**
 * What `db:seed` says when the school with the demo's slug is already there and no reset was asked for. The school is judged first, as a
 * reset would judge it, so that a school which is not the demo school is not told "Use --reset", the advice that ends in NOT RESET
 * (the review of #405, L-7). Nothing is written. `refused` is for the exit code: the school is there and it is not the demo school.
 */
export async function describeExistingDemoSchool(
  client: PrismaClient,
  existingId: string,
  spec: DemoSpec = DEMO,
): Promise<{ text: string; refused: boolean }> {
  const verdict = await resetDemoSchool(client, { spec, write: false });
  if (verdict.kind === 'REFUSED') return { text: describeResult(verdict, spec), refused: true };
  return { text: `Demo school already exists (${existingId}). Use --reset to recreate it.`, refused: false };
}

export type SeedSchoolDeletion =
  | { kind: 'ABSENT' }
  /** `logins`: how many of the school's people held a login, which went with their rows (g426 L-3). A count, never who. */
  | { kind: 'DELETED'; schoolId: string; logins: number }
  /** A dry run (`write: false`): the school is there and would be deleted. */
  | { kind: 'MAY_BE_DELETED'; schoolId: string }
  | { kind: 'REFUSED'; schoolId: string; refusal: Refusal };

/**
 * Deletes the school a seed of fictional people made (prisma/seed-hogstadium.ts), and only if it is that school: the same lock, the same
 * judgement and the same single transaction as the demo school's reset, applied to the seed's own slug, name and domain. `School.slug` is
 * unique, so a real school that had been given the slug would have been found by `--reset` and deleted with all its data
 * (the review of #405, L-5). A refusal is a return with nothing written. The logins the school's people held go with their rows and are not written back (the seed makes
 * the school again from nothing): the result counts them, so that the one who ran it can invite those people again.
 */
export async function deleteSeedSchool(client: PrismaClient, spec: DemoSpec, options: { write?: boolean } = {}): Promise<SeedSchoolDeletion> {
  const write = options.write ?? true;
  return client.$transaction(
    async (tx) => {
      const found = await tx.$queryRaw<{ id: string; name: string }[]>(Prisma.sql`SELECT "id"::text AS id, "name" FROM "Schools" WHERE "slug" = ${spec.slug} FOR UPDATE`);
      const school = found[0];
      if (school === undefined) return { kind: 'ABSENT' as const };
      const refusal = judgeDemoSchool(await readFacts(tx, spec, school.id, school.name), spec);
      if (refusal !== null) return { kind: 'REFUSED' as const, schoolId: school.id, refusal };
      if (!write) return { kind: 'MAY_BE_DELETED' as const, schoolId: school.id };
      // The demo school's reset writes a login back to the new row; this school is made again by the seed, which has no login to give. A person a tester linked to a
      // Supabase user loses it here, and the report says how many (g426 L-3), as the demo's does.
      const logins = await readLogins(tx, school.id);
      await tx.school.delete({ where: { id: school.id } });
      return { kind: 'DELETED' as const, schoolId: school.id, logins: logins.own.length + logins.shared };
    },
    { timeout: 120_000, maxWait: 30_000 },
  );
}

/**
 * Null when a school of fictional people may be made in the database, as `db:seed` asks it of the demo school where that is not there: no school
 * of the database has a person at an address outside the names reserved for examples (`judgeDatabase`). The högstadium seed asks it before it
 * makes anything where its school is not there, so `db:seed:hogstadium` run against a database with a real school (the production database holds
 * one) adds no school of 450 fictional pupils to it. Nothing is written.
 */
export async function judgeSeedDatabase(client: PrismaClient): Promise<Refusal | null> {
  return client.$transaction(async (tx) => judgeDatabase(await readDatabase(tx)), { timeout: 30_000, maxWait: 30_000 });
}

/**
 * What the högstadium seed says of a deletion that went through (g426 L-3). The count is what the school's people held: a login only they held is gone with the row, and
 * one another school's person holds as well stays that person's. Either way the person here has none any more, so it is the person who is asked to be invited again.
 * No Supabase user is touched, and nobody is named.
 */
export function describeSeedDeletion(deleted: SeedSchoolDeletion): string {
  const sentence = 'Deleted the högstadium school.';
  if (deleted.kind !== 'DELETED' || deleted.logins === 0) return sentence;
  return `${sentence} Logins that went with their rows: ${deleted.logins}. No Supabase user was touched: invite the person again at /admin/people.`;
}

/** The sentences a person reads of a result. Counts, never an address and never a name. */
export function describeResult(result: ResetResult, spec: DemoSpec = DEMO): string {
  switch (result.kind) {
    case 'CREATED':
      return describeDemoSchool(result.summary);
    case 'RESET':
      return [
        `Deleted the demo school (${result.oldSchoolId}) and made it again (${result.schoolId}).`,
        `Logins kept: ${result.logins.kept}. Logins not kept: ${result.logins.dropped} (a login another school also holds, or one on an address the demo does not make: invite the person again at /admin/people).`,
        'No Supabase user was touched.',
        '',
        describeDemoSchool(result.summary),
      ].join('\n');
    case 'REFUSED':
      return `${result.refusal.code === 'DATABASE_HAS_A_REAL_SCHOOL' ? 'NOT SEEDED' : 'NOT RESET'}. ${refusalText(result.refusal, spec)}`;
    case 'MAY_BE_CREATED':
      return [
        `There is no demo school (${spec.slug}), and the database holds no school with a real person in it.`,
        'It may be made. Nothing was written: run db:seed, or this again with --yes, to make it.',
      ].join('\n');
    case 'MAY_BE_RESET':
      return [
        `The demo school (${result.schoolId}) has ${result.people} people, ${result.logins} of them with a login, and nothing ties it to a huvudman or another school.`,
        'It may be reset. Nothing was written: run it again with --yes to delete it and make it again.',
      ].join('\n');
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env['DIRECT_URL'] ?? process.env['DATABASE_URL'];
  if (!databaseUrl) {
    console.error('Set DIRECT_URL (or DATABASE_URL) before resetting.');
    process.exit(1);
  }
  const write = process.argv.includes('--yes');
  const client = new PrismaClient({ adapter: createPgAdapter(databaseUrl) });
  try {
    const result = await resetDemoSchool(client, { write });
    console.log(describeResult(result));
    if (result.kind === 'REFUSED') process.exitCode = 1;
  } catch (error) {
    console.error('Reset failed, and nothing was changed:', error);
    process.exitCode = 1;
  } finally {
    await client.$disconnect();
  }
}

if (require.main === module) void main();
