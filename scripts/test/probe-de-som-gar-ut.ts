/**
 * The adapter probe's checks for the step after a läsårsaktivering (D5: GET /api/v1/users/students/left-school), through
 * the real services on the API's role and real Postgres as CI runs it. In a school of its own (slug
 * <marker>-de-som-gar-ut), swept whole before and after.
 *
 *   gu1  before the activation, only a pupil whose class ended a läsår earlier is listed;
 *   gu2  after a real activation the ones listed at the year that ended are its graduates, less the one placed in a class
 *        again; not the one whose class was not rolled over, and not the one taken out of a class in the middle of the year;
 *   gu3  ending them with the läsår's last day is refused for a pupil added after it, takes the others off the list, counts
 *        their time to the midnight after it, and leaves the guardian's account as it was;
 *   gu4  one läsår's list is asked for alone; `onlyStillLeft` refuses one already ended, one with a class and one with a
 *        planned start; ending one leaves the period they came back from as it was, and a second ending with another day
 *        writes nothing.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { SupabaseAdminService } from '../../src/users/supabase-admin.service';
import { UsersService } from '../../src/users/users.service';
import { YearRolloverService } from '../../src/year-rollover/year-rollover.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const slugOf = (marker: string): string => `${marker}-de-som-gar-ut`;

export async function sweepLeftSchoolSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slugOf(marker)]);
}

export async function leftSchoolChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepLeftSchoolSchool(owner, marker);
  const rows = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await rows<T>(sql, params))[0]!;
  const id = async (sql: string, params: unknown[]): Promise<string> => (await one<{ id: string }>(sql, params)).id;
  const today = (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS d`)).d;
  const day = async (offset: number): Promise<string> => (await one<{ d: string }>(`SELECT ($1::date + $2::int)::text AS d`, [today, offset])).d;

  const s = await id(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [
    `${marker} de som gar ut`,
    slugOf(marker),
  ]);
  try {
    // Three läsår: one long ended, the active one that ended twenty days ago, and the next, rolled from it.
    const yearOf = async (name: string, from: number, to: number, active: boolean, predecessor: string | null) => ({
      id: await id(
        `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "graduatingGradeLevel", "predecessorId", "updatedAt")
         VALUES ($1, $2, $3::date, $4::date, $5, 'NIOARIG', 9, $6, now()) RETURNING id`,
        [s, name, await day(from), await day(to), active, predecessor],
      ),
      start: await day(from),
      end: await day(to),
    });
    const earlier = await yearOf('GU noll', -700, -400, false, null);
    const ended = await yearOf('GU ett', -300, -20, true, earlier.id);
    const next = await yearOf('GU tva', 40, 300, false, ended.id);
    const classOf = (year: string, name: string, grade: number, predecessor: string | null = null) =>
      id(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "predecessorId", "updatedAt") VALUES ($1, $2, $3, 'CLASS', $4, $5, now()) RETURNING id`, [
        s,
        year,
        name,
        grade,
        predecessor,
      ]);
    const old9 = await classOf(earlier.id, 'GU9Z', 9);
    const nine = await classOf(ended.id, 'GU9A', 9);
    const seven = await classOf(ended.id, 'GU7A', 7);
    const dropped = await classOf(ended.id, 'GU7X', 7);
    await classOf(next.id, 'GU8A', 8, seven);
    const again = await classOf(next.id, 'GU9B', 9);

    const person = async (role: 'STUDENT' | 'SCHOOL_ADMIN' | 'GUARDIAN', label: string, classId: string | null = null): Promise<{ id: string; authId: string }> => {
      const authId = randomUUID();
      const userId = await id(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
         VALUES ($1, $2, $3, 'Probe', $4, $5, $6, true, $7, now()) RETURNING id`,
        [s, `${marker}-de-som-gar-ut-${label}@example.invalid`, label, role, role === 'SCHOOL_ADMIN' ? 'FULL' : null, authId, classId],
      );
      return { id: userId, authId };
    };
    const clerk = await person('SCHOOL_ADMIN', 'Admin');
    const admin: AuthenticatedUser = { authId: clerk.authId, userId: clerk.id, schoolId: s, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL', channel: 'WEB' };
    const leaver = await person('STUDENT', 'Slutar', nine);
    const repeater = await person('STUDENT', 'Gar-om', nine);
    const unplaced = await person('STUDENT', 'Utan-klass', dropped);
    const midYear = await person('STUDENT', 'Flyttade', nine);
    const moving = await person('STUDENT', 'Fortsatter', seven);
    const before = await person('STUDENT', 'Slutade-forr');
    const guardian = await person('GUARDIAN', 'Vardnadshavare');
    await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardian.id, leaver.id]);

    // The class history is the database's to write, from the day a pupil was put in the class; the past is laid with its triggers off.
    await owner.query('BEGIN');
    await owner.query(`SET LOCAL session_replication_role = replica`);
    await owner.query(`UPDATE "StudentEnrollments" SET "validFrom" = $2::date WHERE "schoolId" = $1 AND "validTo" IS NULL`, [s, ended.start]);
    await owner.query(`UPDATE "StudentEnrollments" SET "validTo" = $2::date + 30 WHERE "studentId" = $1`, [midYear.id, ended.start]);
    await owner.query(`UPDATE "Users" SET "studentGroupId" = NULL WHERE id = $1`, [midYear.id]);
    await owner.query(
      `INSERT INTO "StudentEnrollments" ("schoolId", "studentId", "academicYearId", "studentGroupId", "gradeLevel", "validFrom", "validTo")
       VALUES ($1, $2, $3, $4, 9, $5::date, $6::date + 1)`,
      [s, before.id, earlier.id, old9, earlier.start, earlier.end],
    );
    await owner.query('COMMIT');

    const notices = new NotificationsService(api, new NotificationDeliveryService(api));
    const users = new UsersService(api, {} as SupabaseAdminService, notices);
    const listed = async () =>
      (await users.leftSchool(admin)).years.map((year) => ({ year: year.academicYearId, ids: year.studentIds }));

    await check('(gu1) before the activation only a pupil whose class ended a läsår earlier is listed', async () => {
      assert.deepEqual(await listed(), [{ year: earlier.id, ids: [before.id] }]);
    });

    await check('(gu2) after an activation the graduates are listed under the year that ended, less one placed in a class again, and nobody without a class for another reason', async () => {
      const rollover = new YearRolloverService(api);
      const options = { today };
      const preview = await rollover.previewActivation(next.id, admin, options);
      assert.deepEqual([...preview.graduates.studentIds].sort(), [leaver.id, repeater.id].sort());
      await rollover.executeActivation(next.id, { planHash: preview.planHash }, admin, options);
      const classless = await rows<{ id: string }>(
        `SELECT id FROM "Users" WHERE "schoolId" = $1 AND role = 'STUDENT' AND "isActive" AND "studentGroupId" IS NULL ORDER BY id`,
        [s],
      );
      assert.deepEqual(
        classless.map((row) => row.id),
        [leaver.id, repeater.id, unplaced.id, midYear.id, before.id].sort(),
        'the activation did not leave the pupils this check is about without a class',
      );
      assert.notEqual((await one<{ c: string | null }>(`SELECT "studentGroupId" AS c FROM "Users" WHERE id = $1`, [moving.id])).c, null);

      await users.update(repeater.id, { studentGroupId: again }, admin);
      assert.deepEqual(await listed(), [
        { year: ended.id, ids: [leaver.id] },
        { year: earlier.id, ids: [before.id] },
      ]);
      assert.deepEqual(
        (await users.leftSchoolCounts(admin)).years.map((year) => [year.academicYearId, year.count]),
        [
          [ended.id, 1],
          [earlier.id, 1],
        ],
      );
    });

    await check('(gu3) ending them with the last day at school is refused for one added after it, takes the rest off the list and leaves the guardian', async () => {
      const end = (leftOn: string, dryRun: boolean) =>
        users.bulkUpdateStudents({ ids: [leaver.id], changes: { isActive: false, leftOn }, dryRun }, admin);
      const late = await end(ended.end, true);
      assert.deepEqual(late.refused.map((row) => [row.id, row.code]), [[leaver.id, 'USER_LEFT_ON_BEFORE_START']]);

      await owner.query(`UPDATE "Users" SET "createdAt" = $2::date WHERE id = $1`, [leaver.id, ended.start]);
      const done = await end(ended.end, false);
      assert.deepEqual([done.applied, done.done, done.refused], [true, [leaver.id], []]);
      assert.deepEqual(await listed(), [{ year: earlier.id, ids: [before.id] }]);
      assert.deepEqual(
        await rows<{ d: string; t: string }>(
          `SELECT (("startsAt" AT TIME ZONE 'Europe/Stockholm')::date)::text AS d, (("startsAt" AT TIME ZONE 'Europe/Stockholm')::time)::text AS t
             FROM "UserDeactivations" WHERE "userId" = $1 AND "endsAt" IS NULL`,
          [leaver.id],
        ),
        [{ d: await day(-19), t: '00:00:00' }],
      );
      const kept = await one<{ active: boolean; linked: number }>(
        `SELECT u."isActive" AS active, (SELECT count(*)::int FROM "GuardianStudents" g WHERE g."guardianId" = u.id) AS linked FROM "Users" u WHERE u.id = $1`,
        [guardian.id],
      );
      assert.deepEqual(kept, { active: true, linked: 1 });
    });

    await check('(gu4) one läsår is asked for alone, anybody who has changed is refused, and a period already closed keeps its days', async () => {
      assert.deepEqual((await users.leftSchool(admin, earlier.id)).years.map((year) => year.studentIds), [[before.id]]);
      assert.deepEqual((await users.leftSchool(admin, ended.id)).years, []);

      await owner.query(`UPDATE "Users" SET "createdAt" = $2::date WHERE id = $1`, [before.id, earlier.start]);
      await owner.query(
        `INSERT INTO "UserDeactivations" ("schoolId", "userId", "startsAt", "endsAt") VALUES ($1, $2, $3::date, $4::date)`,
        [s, before.id, await day(-200), await day(-190)],
      );
      await owner.query(
        `INSERT INTO "PupilChanges" ("schoolId", "studentId", kind, date, "studentGroupId", "updatedAt") VALUES ($1, $2, 'START', $3::date, $4, now())`,
        [s, unplaced.id, await day(45), again],
      );
      const end = (ids: string[], leftOn: string, dryRun: boolean) =>
        users.bulkUpdateStudents({ ids, changes: { isActive: false, leftOn }, onlyStillLeft: true, dryRun }, admin);
      const asked = await end([leaver.id, repeater.id, unplaced.id, before.id], ended.end, true);
      assert.deepEqual(asked.done, [before.id]);
      assert.deepEqual(
        asked.refused.map((row) => [row.id, row.code]).sort(),
        [leaver.id, repeater.id, unplaced.id].sort().map((refused) => [refused, 'USER_NO_LONGER_LEFT']),
      );

      const periods = () =>
        rows<{ d: string; closed: boolean }>(
          `SELECT (("startsAt" AT TIME ZONE 'Europe/Stockholm')::date)::text AS d, "endsAt" IS NOT NULL AS closed
             FROM "UserDeactivations" WHERE "userId" = $1 ORDER BY "startsAt"`,
          [before.id],
        );
      assert.equal((await end([before.id], ended.end, false)).applied, true);
      const written = [
        { d: await day(-200), closed: true },
        { d: await day(-19), closed: false },
      ];
      assert.deepEqual(await periods(), written);

      const second = await end([before.id], await day(-5), false);
      assert.deepEqual([second.applied, second.refused.map((row) => row.code)], [false, ['USER_NO_LONGER_LEFT']]);
      assert.deepEqual(await periods(), written);
    });
  } finally {
    await owner.query('ROLLBACK').catch(() => undefined);
    await sweepLeftSchoolSchool(owner, marker);
  }
}
