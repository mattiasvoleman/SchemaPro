/**
 * En myndig elev ansöker själv (K6b, 20270402090000), against a real database, through the real UsersService and LeaveService,
 * as the API's role. The rules themselves are the database's and the RLS suite's (section 596o); this is the seam between the two:
 * the register's write and read of the mark with its log, and the filing that asks for it.
 *
 *   (a) an unmarked pupil files nothing (403 LEAVE_PUPIL_NOT_OF_AGE) and nothing is written;
 *   (b) a schemaläggare cannot mark them (403), nor can anybody mark a teacher (400 ADULT_PUPIL_NEEDS_A_PUPIL);
 *   (c) the expedition marks the pupil: the register lists it and the log says who;
 *   (d) the pupil files for themselves and nobody is asked to consent, though the school asks every guardian; a guardian's own
 *       request about the same pupil still asks the other one;
 *   (e) the pupil files for no one else;
 *   (f) the mark taken away: the pupil files no more, the waiting request stays and the pupil can still take it back.
 *
 * It makes a school of its own and drops it.
 *
 *   DATABASE_URL=postgresql://app_authenticated:…@localhost:5432/schemapro PROBE_OWNER_URL=postgresql://postgres:…@localhost:5432/schemapro \
 *     npx ts-node --transpile-only scripts/test/probe-myndig-elev.ts
 */
import { strict as assert } from 'node:assert';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../../src/database/prisma.service';
import { LeaveService } from '../../src/family/leave.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { SupabaseAdminService } from '../../src/users/supabase-admin.service';
import { UsersService } from '../../src/users/users.service';

const MARKER = 'k6b-myndig';
const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; see the header of scripts/test/probe-myndig-elev.ts.`);
  return value;
};

const codeOf = (error: unknown): unknown => {
  const response = (error as { getResponse?: () => unknown }).getResponse?.();
  return typeof response === 'object' && response !== null ? (response as { code?: unknown }).code : undefined;
};

async function main(): Promise<void> {
  const owner = new Client({ connectionString: requiredEnv('PROBE_OWNER_URL') });
  await owner.connect();
  const api = new PrismaService();
  let failures = 0;
  const check = async (label: string, body: () => Promise<void>): Promise<void> => {
    try {
      await body();
      console.log(`  ok   ${label}`);
    } catch (error) {
      failures += 1;
      console.error(`  FAIL ${label}\n       ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const drop = () => owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [MARKER]);
  await drop();
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const { today } = await one<{ today: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS today`);
  const school = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ('K6b Myndig', $1, 'Europe/Stockholm', now()) RETURNING id`, [MARKER])).id;
  const person = (role: string, key: string, profile: string | null = null) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "adminProfile", "authId", "isActive", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4::"UserRole", $5::"AdminProfile", gen_random_uuid(), true, now()) RETURNING id, "authId"`,
      [school, `${MARKER}-${key}@example.invalid`, key, role, profile],
    );
  const rektor = await person('SCHOOL_ADMIN', 'rektor', 'FULL');
  const expedition = await person('SCHOOL_ADMIN', 'expedition', 'EXPEDITION');
  const planner = await person('SCHOOL_ADMIN', 'planner', 'SCHEMALAGGARE');
  const teacher = await person('TEACHER', 'teacher');
  const vera = await person('GUARDIAN', 'vera');
  const bo = await person('GUARDIAN', 'bo');
  const ella = await person('STUDENT', 'ella');
  const syskon = await person('STUDENT', 'syskon');
  for (const guardian of [vera, bo]) {
    await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [school, guardian.id, ella.id]);
  }
  const as = (who: { id: string; authId: string }, role: Role, adminProfile?: AuthenticatedUser['adminProfile']): AuthenticatedUser => ({
    authId: who.authId, userId: who.id, schoolId: school, role, ...(adminProfile ? { adminProfile } : {}),
  });
  const asRektor = as(rektor, Role.SCHOOL_ADMIN, 'FULL');
  const asExpedition = as(expedition, Role.SCHOOL_ADMIN, 'EXPEDITION');
  const asPlanner = as(planner, Role.SCHOOL_ADMIN, 'SCHEMALAGGARE');
  const asPupil = as(ella, Role.STUDENT);
  const asGuardian = as(vera, Role.GUARDIAN);

  // The delivery's lanes are stopped: nothing is mailed, and no key is set.
  const delivery = new NotificationDeliveryService(api);
  (delivery as unknown as { stopping: boolean }).stopping = true;
  const notifications = new NotificationsService(api, delivery);
  const users = new UsersService(api, {} as SupabaseAdminService, notifications);
  const leave = new LeaveService(api, notifications);
  const day = addDays(today, 30);
  const file = (offset: number, who = asPupil, pupil = ella) =>
    leave.createLeaveRequest({ studentId: pupil.id, startDate: addDays(day, offset), endDate: addDays(day, offset), reason: 'Prov' }, who);
  const requests = async () => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "LeaveRequests" WHERE "schoolId" = $1`, [school])).n);
  const consentRequired = async (id: string) => (await one<{ c: boolean }>(`SELECT "consentRequired" AS c FROM "LeaveRequests" WHERE id = $1`, [id])).c;
  const asked = async (id: string) =>
    Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "LeaveConsents" WHERE "leaveRequestId" = $1`, [id])).n);

  try {
    await leave.setPolicy({ requireAllGuardians: true, minDaysAhead: null, shortNotice: 'REFUSE', contact: 'OFF' }, asRektor);

    await check('(a) an unmarked pupil files nothing', async () => {
      await assert.rejects(() => file(0), (error: unknown) => error instanceof ForbiddenException && codeOf(error) === 'LEAVE_PUPIL_NOT_OF_AGE');
      assert.equal(await requests(), 0);
    });
    await check('(b) a schemaläggare marks nobody, and a teacher is not marked', async () => {
      await assert.rejects(() => users.update(ella.id, { adultPupil: true }, asPlanner), (error: unknown) => error instanceof ForbiddenException);
      await assert.rejects(
        () => users.update(teacher.id, { adultPupil: true }, asRektor),
        (error: unknown) => error instanceof BadRequestException && codeOf(error) === 'ADULT_PUPIL_NEEDS_A_PUPIL',
      );
      assert.equal((await one<{ n: string }>(`SELECT count(*) AS n FROM "Users" WHERE "schoolId" = $1 AND "adultPupil"`, [school])).n, '0');
    });
    await check('(c) the expedition marks the pupil: the register shows it and the log says who', async () => {
      const marked = await users.update(ella.id, { adultPupil: true }, asExpedition);
      assert.equal(marked.adultPupil, true);
      assert.equal((await users.list(asRektor)).find((one) => one.id === ella.id)?.adultPupil, true);
      const log = await users.roleChanges(ella.id, asRektor);
      assert.deepEqual(
        log.map((change) => [change.fromAdultPupil, change.toAdultPupil, change.actorName]),
        [[false, true, 'expedition Probe']],
      );
    });

    let own = '';
    await check('(d) the pupil of age files and nobody is asked; a guardian’s own request still asks the other guardian', async () => {
      own = (await file(1)).id;
      assert.equal(await consentRequired(own), false);
      assert.equal(await asked(own), 0);
      const guardians = (await file(2, asGuardian)).id;
      assert.equal(await consentRequired(guardians), true);
      assert.equal(await asked(guardians), 1);
    });
    await check('(e) the pupil files for no one else', async () => {
      const before = await requests();
      await assert.rejects(() => file(3, asPupil, syskon), (error: unknown) => error instanceof ForbiddenException);
      assert.equal(await requests(), before);
    });
    await check('(f) the mark taken away: no new request, and the waiting one is still the pupil’s to take back', async () => {
      await users.update(ella.id, { adultPupil: false }, asRektor);
      await assert.rejects(() => file(4), (error: unknown) => codeOf(error) === 'LEAVE_PUPIL_NOT_OF_AGE');
      assert.equal((await one<{ status: string }>(`SELECT status FROM "LeaveRequests" WHERE id = $1`, [own])).status, 'PENDING');
      assert.equal((await leave.withdrawLeaveRequest(own, asPupil)).status, 'WITHDRAWN');
      assert.equal((await users.roleChanges(ella.id, asRektor)).length, 2);
    });
  } finally {
    await drop();
    await owner.end();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nmyndig elev: bara den märkta eleven ansöker, och bara om sig själv.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
