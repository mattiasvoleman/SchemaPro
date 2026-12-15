/**
 * Provskolan against a real database (M12): a week of the corpus as the rows of a school, and the command that makes it.
 *
 *   PROBE_OWNER_URL='postgresql://postgres:postgres_local@localhost:5432/schemapro' \
 *   npx ts-node --transpile-only scripts/test/probe-provskola.ts
 *
 * The jest spec (src/demo-school/provskola.spec.ts) holds what the rows are with no database. This holds what a database adds: that the rows go in (every foreign
 * key, every check, the unique address of a person, the unique name of a group), that the pairs of groups that share a pupil are the ones the engine was given
 * when the DATABASE counts them, that a group is as big as its post says when the database counts the pupils, and that the command refuses a database with a
 * real school, makes the school where it may, and deletes only the school that is its own.
 *
 *   (1) THE ROWS: made from the week the repo holds by `createProvskola`, in a school of a spec of its own. The posts and their lessons, the classes and the teaching
 *       groups, the pupils, the teachers, the rooms, the frame times with their changeover, the unavailable times and the lunch are as many as the plan says;
 *   (2) THE PAIRS: the pairs of groups that have a pupil in common, counted by the database (a pupil's home class and the teaching groups they are a member of), are as
 *       many as the week says (`conflictPairs`); and the pupils of each group are as many as the post that names it says (`studentGroupSize`);
 *   (3) THE PEOPLE: every person is at the spec's domain, none has a login (`invitedAt` null) and no two have one address;
 *   (4) THE TRAY: the lessons the school asks for are the week's, and none is laid;
 *   (5) THE COMMAND: `prisma/seed-provskola.ts` as the operator runs it. Where a school has a person at a real address it says NOT SEEDED, exits 1 and makes nothing; where
 *       there is none it makes the school, says so a second time as already there, and `--reset` makes it again (another id); a school with the slug and a real person in it
 *       is refused by `--reset` and is the same row for row;
 *   (6) A WEEK WITH BLOCKS (M12b): the corpus's week with a language choice, made as a school of its own spec: the blocks (`TeachingBlocks`) go in, each post of a block
 *       names one, and the pairs of groups are the week's, counted by the database as in (2);
 *   (7) THE END: `deleteSeedSchool` of the probe's spec deletes it, and a real school of the demo's shape beside it is untouched.
 *
 * It needs a database with no school that has a person at a real address when it starts (the CI database holds made-up schools only), and no school with the slug
 * `provskolan`. It drops every school it made.
 */
import { spawnSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { createPgAdapter } from '../../src/database/pool-config';
import type { DemoSpec } from '../../src/demo-school/demo-guard';
import { deleteSeedSchool } from '../../prisma/demo-reset';
import { createDemoSchool } from '../../prisma/demo-school';
import { createProvskola, planProvskola, type WeekDocument } from '../../prisma/provskola';
import { PROVSKOLAN, REPO_WEEK } from '../../prisma/seed-provskola';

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
const SPEC: DemoSpec = { slug: `probe-provskola-${tag}`, name: `Probe provskola ${tag}`, domain: `probe-provskola-${tag}.example.com` };
const week = JSON.parse(readFileSync(REPO_WEEK, 'utf8')) as WeekDocument & { conflictPairs: number };
let owner: PrismaClient;

const count = async (sql: string, ...values: unknown[]): Promise<number> => Number((await owner.$queryRawUnsafe<{ n: bigint }[]>(sql, ...values))[0]!.n);
const runSeed = (...args: string[]) =>
  spawnSync(join(__dirname, '..', '..', 'node_modules', '.bin', 'ts-node'), ['--transpile-only', join(__dirname, '..', '..', 'prisma', 'seed-provskola.ts'), ...args], {
    env: { ...process.env, DIRECT_URL: requiredEnv('PROBE_OWNER_URL'), DATABASE_URL: requiredEnv('PROBE_OWNER_URL') },
    encoding: 'utf8',
  });

async function main(): Promise<void> {
  owner = new PrismaClient({ adapter: createPgAdapter(requiredEnv('PROBE_OWNER_URL')) });
  const rows = planProvskola(week, SPEC);
  let schoolId = '';
  const realSchools: string[] = [];
  // Before the try, and not in it: the finally below deletes the school with the slug the command makes, and a failure of this check must not reach it, or the school
  // that is not the probe's to touch is the one the probe deletes (run by hand beside a Provskolan somebody has just laid).
  if ((await owner.school.count({ where: { slug: PROVSKOLAN.slug } })) !== 0) {
    await owner.$disconnect();
    throw new Error('there is a provskolan before the probe: it is not the probe\'s to touch');
  }
  try {
    await check('(1) the rows of the week go in, as many as the plan says', async () => {
      const summary = await owner.$transaction((tx) => createProvskola(tx, week, SPEC), { timeout: 120_000, maxWait: 30_000 });
      schoolId = summary.schoolId;
      assert.equal(summary.requirements, rows.requirements.length);
      assert.equal(summary.lessons, week.lessonCount);
      assert.equal(await count(`SELECT count(*) AS n FROM "TeachingRequirements" WHERE "schoolId" = $1::uuid`, schoolId), rows.requirements.length);
      assert.equal(await count(`SELECT count(*) AS n FROM "StudentGroups" WHERE "schoolId" = $1::uuid AND kind = 'CLASS'`, schoolId), rows.groups.filter((group) => group.kind === 'CLASS').length);
      assert.equal(await count(`SELECT count(*) AS n FROM "StudentGroups" WHERE "schoolId" = $1::uuid AND kind = 'TEACHING_GROUP'`, schoolId), rows.groups.filter((group) => group.kind === 'TEACHING_GROUP').length);
      assert.equal(await count(`SELECT count(*) AS n FROM "Users" WHERE "schoolId" = $1::uuid AND role = 'STUDENT'`, schoolId), rows.pupils.length);
      assert.equal(await count(`SELECT count(*) AS n FROM "Users" WHERE "schoolId" = $1::uuid AND role = 'TEACHER'`, schoolId), rows.teachers.length);
      assert.equal(await count(`SELECT count(*) AS n FROM "Rooms" WHERE "schoolId" = $1::uuid`, schoolId), rows.rooms.length);
      assert.equal(await count(`SELECT count(*) AS n FROM "FrameTimes" WHERE "schoolId" = $1::uuid AND "changeoverMinutes" = 5`, schoolId), 5);
      assert.equal(await count(`SELECT count(*) AS n FROM "AvailabilityConstraints" WHERE "schoolId" = $1::uuid`, schoolId), rows.unavailable.length);
      assert.equal(await count(`SELECT count(*) AS n FROM "LunchSettings" WHERE "schoolId" = $1::uuid AND "lunchMinutes" = 15`, schoolId), 1);
      assert.equal(await count(`SELECT count(*) AS n FROM "Subjects" WHERE "schoolId" = $1::uuid AND "requiredRoomTypeId" IS NOT NULL`, schoolId), rows.subjects.filter((subject) => subject.requiredRoomType !== null).length);
    });

    await check('(2) the database counts the pairs of groups that share a pupil, and each group, as the week says', async () => {
      const pairs = await count(
        `WITH member AS (
           SELECT u.id AS pupil, u."studentGroupId" AS grp FROM "Users" u WHERE u."schoolId" = $1::uuid AND u.role = 'STUDENT'
           UNION ALL
           SELECT m."studentId", m."studentGroupId" FROM "StudentGroupMembers" m WHERE m."schoolId" = $1::uuid)
         SELECT count(*) AS n FROM (SELECT DISTINCT a.grp AS a, b.grp AS b FROM member a JOIN member b ON a.pupil = b.pupil AND a.grp < b.grp) pairs`,
        schoolId,
      );
      assert.equal(pairs, week.conflictPairs);
      // A group's name is made the same each time, so the sizes the posts name are compared by it (the rows' ids are made afresh by every plan).
      const nameOfDoc = new Map(rows.groups.map((group) => [rows.docIdOf.get(group.id)!, group.name]));
      const asked = new Map(week.request.requirements.map((requirement) => [nameOfDoc.get(requirement.studentGroupId)!, requirement['studentGroupSize'] as number]));
      const sizes = await owner.$queryRawUnsafe<{ name: string; n: number }[]>(
        `WITH member AS (
           SELECT u."studentGroupId" AS grp FROM "Users" u WHERE u."schoolId" = $1::uuid AND u.role = 'STUDENT'
           UNION ALL
           SELECT m."studentGroupId" FROM "StudentGroupMembers" m WHERE m."schoolId" = $1::uuid)
         SELECT g.name, count(*)::int AS n FROM member JOIN "StudentGroups" g ON g.id = member.grp GROUP BY g.name`,
        schoolId,
      );
      const got = new Map(sizes.map((row) => [row.name, row.n]));
      for (const [name, size] of asked) assert.equal(got.get(name), size, `the group ${name}`);
    });

    await check('(3) every person is at the spec’s domain, has no login and no address twice', async () => {
      assert.equal(await count(`SELECT count(*) AS n FROM "Users" WHERE "schoolId" = $1::uuid AND ("email" NOT LIKE '%@' || $2 OR "invitedAt" IS NOT NULL)`, schoolId, SPEC.domain), 0);
      assert.equal(await count(`SELECT count(*) AS n FROM (SELECT lower("email") FROM "Users" WHERE "schoolId" = $1::uuid GROUP BY 1 HAVING count(*) > 1) d`, schoolId), 0);
    });

    await check('(4) the lessons the school asks for are the week’s, and none is laid', async () => {
      assert.equal(await count(`SELECT coalesce(sum("lessonsPerWeek"), 0) AS n FROM "TeachingRequirements" WHERE "schoolId" = $1::uuid`, schoolId), week.lessonCount);
      assert.equal(await count(`SELECT count(*) AS n FROM "MasterLessons" WHERE "schoolId" = $1::uuid`, schoolId), 0);
    });

    await check('(5) the command refuses a database with a real school, makes the school where it may, makes it again with --reset, and keeps to its own school', async () => {
      // A school of the demo's shape with a person at a real address: the database is not one a school of invented people may be made in.
      const realSpec: DemoSpec = { slug: `probe-provskola-real-${tag}`, name: `Probe real ${tag}`, domain: `probe-provskola-real-${tag}.example.com` };
      const real = await owner.$transaction((tx) => createDemoSchool(tx, realSpec), { timeout: 120_000 });
      realSchools.push(real.schoolId);
      await owner.user.updateMany({ where: { schoolId: real.schoolId, role: 'SCHOOL_ADMIN' }, data: { email: `rektor-${tag}@gmail.com` } });
      const refused = runSeed();
      assert.equal(refused.status, 1, refused.stdout + refused.stderr);
      assert.match(refused.stdout, /NOT SEEDED/);
      assert.equal(await owner.school.count({ where: { slug: PROVSKOLAN.slug } }), 0);
      await owner.school.delete({ where: { id: real.schoolId } });
      realSchools.length = 0;

      const made = runSeed();
      assert.equal(made.status, 0, made.stdout + made.stderr);
      assert.match(made.stdout, /Provskolan seeded/);
      const first = await owner.school.findUniqueOrThrow({ where: { slug: PROVSKOLAN.slug } });
      assert.equal(await count(`SELECT count(*) AS n FROM "TeachingRequirements" WHERE "schoolId" = $1::uuid`, first.id), rows.requirements.length);
      const again = runSeed();
      assert.equal(again.status, 0);
      assert.match(again.stdout, /already exists/);
      assert.equal((await owner.school.findUniqueOrThrow({ where: { slug: PROVSKOLAN.slug } })).id, first.id);

      // A person at a real address in it: --reset refuses, and the school is the one it was.
      await owner.user.updateMany({ where: { schoolId: first.id, role: 'SCHOOL_ADMIN' }, data: { email: `rektor-${tag}@gmail.com` } });
      const kept = runSeed('--reset');
      assert.equal(kept.status, 1);
      assert.match(kept.stdout, /NOT RESET/);
      assert.equal((await owner.school.findUniqueOrThrow({ where: { slug: PROVSKOLAN.slug } })).id, first.id);
      await owner.user.updateMany({ where: { schoolId: first.id, role: 'SCHOOL_ADMIN' }, data: { email: `admin@${PROVSKOLAN.domain}` } });

      const reset = runSeed('--reset');
      assert.equal(reset.status, 0, reset.stdout + reset.stderr);
      const second = await owner.school.findUniqueOrThrow({ where: { slug: PROVSKOLAN.slug } });
      assert.notEqual(second.id, first.id);
      assert.equal(await count(`SELECT count(*) AS n FROM "TeachingRequirements" WHERE "schoolId" = $1::uuid`, second.id), rows.requirements.length);
      const gone = await deleteSeedSchool(owner, PROVSKOLAN);
      assert.equal(gone.kind, 'DELETED');
    });

    await check('(6) a week with parallel blocks is made with its blocks, as the week says', async () => {
      const blockWeek = JSON.parse(readFileSync(join(__dirname, '..', '..', 'prisma', 'provskola-vecka-block.json'), 'utf8')) as WeekDocument & { conflictPairs: number };
      const blockSpec: DemoSpec = { slug: `probe-provskola-block-${tag}`, name: `Probe block ${tag}`, domain: `probe-provskola-block-${tag}.example.com` };
      const summary = await owner.$transaction((tx) => createProvskola(tx, blockWeek, blockSpec), { timeout: 120_000, maxWait: 30_000 });
      realSchools.push(summary.schoolId);
      assert.equal(summary.blocks, 3);
      assert.equal(await count(`SELECT count(*) AS n FROM "TeachingBlocks" WHERE "schoolId" = $1::uuid`, summary.schoolId), 3);
      assert.equal(await count(`SELECT count(*) AS n FROM "TeachingRequirements" WHERE "schoolId" = $1::uuid AND "blockId" IS NOT NULL`, summary.schoolId), 9);
      assert.equal(await count(`SELECT count(*) AS n FROM (SELECT "blockId" FROM "TeachingRequirements" WHERE "schoolId" = $1::uuid AND "blockId" IS NOT NULL GROUP BY 1 HAVING count(*) = 3) b`, summary.schoolId), 3);
      const pairs = await count(
        `WITH member AS (
           SELECT u.id AS pupil, u."studentGroupId" AS grp FROM "Users" u WHERE u."schoolId" = $1::uuid AND u.role = 'STUDENT'
           UNION ALL
           SELECT m."studentId", m."studentGroupId" FROM "StudentGroupMembers" m WHERE m."schoolId" = $1::uuid)
         SELECT count(*) AS n FROM (SELECT DISTINCT a.grp AS a, b.grp AS b FROM member a JOIN member b ON a.pupil = b.pupil AND a.grp < b.grp) pairs`,
        summary.schoolId,
      );
      assert.equal(pairs, blockWeek.conflictPairs);
      const gone = await deleteSeedSchool(owner, blockSpec);
      assert.equal(gone.kind, 'DELETED');
      realSchools.length = 0;
    });

    await check('(7) the school of the probe’s spec is deleted by its own judgement, and a real school beside it is not touched', async () => {
      const realSpec: DemoSpec = { slug: `probe-provskola-real2-${tag}`, name: `Probe real2 ${tag}`, domain: `probe-provskola-real2-${tag}.example.com` };
      const real = await owner.$transaction((tx) => createDemoSchool(tx, realSpec), { timeout: 120_000 });
      realSchools.push(real.schoolId);
      const before = await count(`SELECT count(*) AS n FROM "Users" WHERE "schoolId" = $1::uuid`, real.schoolId);
      const gone = await deleteSeedSchool(owner, SPEC);
      assert.equal(gone.kind, 'DELETED');
      assert.equal(await owner.school.count({ where: { id: schoolId } }), 0);
      assert.equal(await count(`SELECT count(*) AS n FROM "Users" WHERE "schoolId" = $1::uuid`, real.schoolId), before);
      assert.equal(await count(`SELECT count(*) AS n FROM "TeachingRequirements" WHERE "schoolId" = $1::uuid`, schoolId), 0);
    });
  } finally {
    for (const id of realSchools) await owner.school.delete({ where: { id } }).catch(() => undefined);
    if (schoolId) await owner.school.delete({ where: { id: schoolId } }).catch(() => undefined);
    await owner.school.deleteMany({ where: { slug: PROVSKOLAN.slug } }).catch(() => undefined);
    await owner.$disconnect();
  }
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('Provskolan probe: all checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
