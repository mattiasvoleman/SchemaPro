/**
 * The adapter probe's checks for the children a guardian's notice names (NotificationsService.childrenToName and notifyUsers'
 * `children`), through the real service on the API's role and real Postgres as CI runs it. In a school of its own (slug
 * <marker>-notisens-barn), swept whole before and after:
 *
 *   nb1  a guardian with two children of one first name gets both, called by their whole names; a guardian with one child
 *        gets none; a child who has left is neither named nor counted; the homes' classes tell two of one whole name apart;
 *   nb2  a teacher is answered the same as an administrator;
 *   nb3  a notice written carries meta.children on the guardian's row only, and a pupil who is then pseudonymised leaves it.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import type { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const slugOf = (marker: string): string => `${marker}-notisens-barn`;

export async function sweepNoticeChildrenSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [slugOf(marker)]);
}

export async function noticeChildrenChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepNoticeChildrenSchool(owner, marker);
  const id = async (sql: string, params: unknown[]): Promise<string> => (await owner.query<{ id: string }>(sql, params)).rows[0]!.id;

  const s = await id(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [
    `${marker} notisens barn`,
    slugOf(marker),
  ]);
  const year = await id(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, 'probe notisens barn', current_date - 100, current_date + 200, true, 'NIOARIG', now()) RETURNING id`,
    [s],
  );
  const group = (name: string) =>
    id(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "updatedAt") VALUES ($1, $2, $3, 'CLASS', now()) RETURNING id`, [s, year, name]);
  const [seven, eight] = [await group('7A'), await group('8A')];
  const person = async (label: string, firstName: string, lastName: string, role: 'SCHOOL_ADMIN' | 'TEACHER' | 'GUARDIAN' | 'STUDENT', classId: string | null = null, active = true) => {
    const authId = randomUUID();
    const userId = await id(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5::"UserRole", $6::"AdminProfile", $7, $8, $9, now()) RETURNING id`,
      [s, `${marker}-notisens-barn-${label}@example.invalid`, firstName, lastName, role, role === 'SCHOOL_ADMIN' ? 'FULL' : null, authId, active, classId],
    );
    return { id: userId, authId };
  };
  const admin = await person('rektor', 'Rektor', 'Probe', 'SCHOOL_ADMIN');
  const teacher = await person('larare', 'Larare', 'Probe', 'TEACHER');
  const both = await person('tva', 'Tva', 'Probe', 'GUARDIAN');
  const single = await person('en', 'En', 'Probe', 'GUARDIAN');
  const namesakes = await person('namn', 'Namn', 'Probe', 'GUARDIAN');
  const nord = await person('nord', 'Ada', 'Nord', 'STUDENT', seven);
  const berg = await person('berg', 'Ada', 'Berg', 'STUDENT', eight);
  const gone = await person('slutat', 'Ada', 'Ek', 'STUDENT', null, false);
  const alone = await person('ensam', 'Bo', 'Lind', 'STUDENT', seven);
  const twinSeven = await person('tvilling7', 'Cy', 'Dahl', 'STUDENT', seven);
  const twinEight = await person('tvilling8', 'Cy', 'Dahl', 'STUDENT', eight);
  for (const [guardian, children] of [
    [both, [nord, berg, gone]],
    [single, [alone, gone]],
    [namesakes, [twinSeven, twinEight]],
  ] as const) {
    for (const child of children) await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [s, guardian.id, child.id]);
  }

  const notifications = new NotificationsService(api, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
  const as = (who: { id: string; authId: string }, role: Role): AuthenticatedUser => ({ schoolId: s, channel: 'WEB', authId: who.authId, userId: who.id, role });
  const everybody = [both, single, namesakes, nord, berg, gone, alone, twinSeven, twinEight].map((who) => who.id);
  const named = async (user: AuthenticatedUser) => {
    const children = await api.withRls(user, (tx) => notifications.childrenToName(tx, everybody));
    return Object.fromEntries([...children].map(([guardian, list]) => [guardian, list.map((child) => [child.id, child.name])]));
  };
  const expected = {
    [both.id]: [
      [berg.id, 'Ada Berg'],
      [nord.id, 'Ada Nord'],
    ],
    [namesakes.id]: [
      [twinSeven.id, 'Cy Dahl, 7A'],
      [twinEight.id, 'Cy Dahl, 8A'],
    ],
  };

  try {
    await check('(nb1) a guardian with two children is told which, by the names their pages use; one child, or one who has left, names nobody', async () => {
      assert.deepEqual(await named(as(admin, Role.SCHOOL_ADMIN)), expected);
    });

    await check('(nb2) a teacher’s notice names them the same', async () => {
      assert.deepEqual(await named(as(teacher, Role.TEACHER)), expected);
    });

    await check('(nb3) the row carries the names for the guardian only, and a pseudonymised pupil leaves it', async () => {
      await api.withRls(as(admin, Role.SCHOOL_ADMIN), async (tx) => {
        const userIds = [both.id, nord.id, berg.id];
        await notifications.notifyUsers(tx, {
          schoolId: s,
          userIds,
          type: 'SCHEDULE_CHANGED',
          meta: { subjectName: 'Matematik' },
          children: await notifications.childrenToName(tx, userIds),
        });
      });
      const rows = async () =>
        (await owner.query<{ userId: string; meta: unknown }>(`SELECT "userId", meta FROM "Notifications" WHERE "schoolId" = $1`, [s])).rows;
      const metaOf = async (userId: string) => (await rows()).find((row) => row.userId === userId)!.meta;
      assert.deepEqual(await metaOf(both.id), {
        subjectName: 'Matematik',
        children: [
          { id: berg.id, name: 'Ada Berg' },
          { id: nord.id, name: 'Ada Nord' },
        ],
      });
      assert.deepEqual(await metaOf(nord.id), { subjectName: 'Matematik' });
      await owner.query(`UPDATE "Users" SET "pseudonymisedAt" = now(), "isActive" = false, "updatedAt" = now() WHERE id = $1`, [berg.id]);
      assert.deepEqual(await metaOf(both.id), { subjectName: 'Matematik', children: [{ id: nord.id, name: 'Ada Nord' }] });
    });
  } finally {
    await sweepNoticeChildrenSchool(owner, marker);
  }
}
