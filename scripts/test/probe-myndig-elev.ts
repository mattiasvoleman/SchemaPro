/**
 * En myndig elev och vårdnadshavarna (K6b, 20270402090000), against a real database, through the real UsersService, LeaveService and
 * FamilyReadsService, as the API's role. The rules themselves are the database's and the RLS suite's (section 596o); this is the
 * seam between them: the register's write and read of the day with its log, the filing that asks for it, and what a guardian is
 * answered before the day, on it and after it is moved.
 *
 *   (a) a pupil with no day files nothing (403 LEAVE_PUPIL_NOT_OF_AGE) and nothing is written;
 *   (b) a schemaläggare cannot set a day (403), nor can anybody give a teacher one (400 ADULT_DATE_NEEDS_A_PUPIL);
 *   (c) the expedition sets tomorrow: the register shows it and the log says who;
 *   (d) the day before: the guardian files and the other guardian is asked, both read it, the pupil files nothing;
 *   (e) on the day: the guardian files nothing (403 LEAVE_PUPIL_IS_OF_AGE), reads no request, also their own, and no notice about
 *       one, takes nothing back and consents to nothing; the pupil files and nobody is asked; the missing consent no longer holds the
 *       guardian's request, and what is decided goes to the pupil;
 *   (f) the day moved back: the guardian reads it all again, and the pupil files no more;
 *   (g) a request a guardian filed and that still waits: the pupil takes it back from the day they are of age, and not before;
 *   (h) the day is the administrators' to read: a teacher, the pupil and the guardians read none of it, in the register, the
 *       answers they are given or a registerutdrag of anybody but the pupil; the pupil is told yes or no, as a field of their row.
 *
 * It makes a school of its own and drops it.
 *
 *   DATABASE_URL=postgresql://app_authenticated:…@localhost:5432/schemapro PROBE_OWNER_URL=postgresql://postgres:…@localhost:5432/schemapro \
 *     npx ts-node --transpile-only scripts/test/probe-myndig-elev.ts
 */
import { strict as assert } from 'node:assert';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../../src/database/prisma.service';
import { FamilyReadsService } from '../../src/family/family-reads.service';
import { LeaveService } from '../../src/family/leave.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { readZip } from '../../src/schedule-exchange/zip';
import { SubjectAccessService } from '../../src/school-export/subject-access.service';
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
  // The rule is Stockholm's day (app.pupil_is_of_age).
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
  const asVera = as(vera, Role.GUARDIAN);
  const asBo = as(bo, Role.GUARDIAN);

  // The delivery's lanes are stopped: nothing is mailed, and no key is set.
  const delivery = new NotificationDeliveryService(api);
  (delivery as unknown as { stopping: boolean }).stopping = true;
  const notifications = new NotificationsService(api, delivery);
  const users = new UsersService(api, {} as SupabaseAdminService, notifications);
  const leave = new LeaveService(api, notifications);
  const reads = new FamilyReadsService(api);
  const day = addDays(today, 30);
  const file = (offset: number, who: AuthenticatedUser) =>
    leave.createLeaveRequest({ studentId: ella.id, startDate: addDays(day, offset), endDate: addDays(day, offset), reason: 'Prov' }, who);
  const requests = async () => Number((await one<{ n: string }>(`SELECT count(*) AS n FROM "LeaveRequests" WHERE "schoolId" = $1`, [school])).n);
  const listed = async (who: AuthenticatedUser) => (await leave.listLeaveRequests({}, who)).map((row) => row.id).sort();
  const inbox = (who: AuthenticatedUser) =>
    api.withRls(who, async (tx) => (await tx.notification.findMany({ where: { userId: who.userId! }, select: { type: true } })).map((n) => n.type).sort());
  const consentRequired = async (id: string) => (await one<{ c: boolean }>(`SELECT "consentRequired" AS c FROM "LeaveRequests" WHERE id = $1`, [id])).c;

  try {
    await leave.setPolicy({ requireAllGuardians: true, minDaysAhead: null, shortNotice: 'REFUSE', contact: 'OFF' }, asRektor);

    await check('(a) a pupil with no day of age files nothing', async () => {
      await assert.rejects(() => file(0, asPupil), (error: unknown) => error instanceof ForbiddenException && codeOf(error) === 'LEAVE_PUPIL_NOT_OF_AGE');
      assert.equal(await requests(), 0);
    });
    await check('(b) a schemaläggare sets no day, and a teacher is given none', async () => {
      await assert.rejects(() => users.update(ella.id, { adultFrom: today }, asPlanner), (error: unknown) => error instanceof ForbiddenException);
      await assert.rejects(
        () => users.update(teacher.id, { adultFrom: today }, asRektor),
        (error: unknown) => error instanceof BadRequestException && codeOf(error) === 'ADULT_DATE_NEEDS_A_PUPIL',
      );
      assert.equal((await one<{ n: string }>(`SELECT count(*) AS n FROM "PupilAdultDates" WHERE "schoolId" = $1`, [school])).n, '0');
    });
    await check('(c) the expedition sets the day: the register shows it and the log says who', async () => {
      await users.update(ella.id, { adultFrom: addDays(today, 1) }, asExpedition);
      assert.equal((await users.list(asRektor)).find((p) => p.id === ella.id)?.adultFrom, addDays(today, 1));
      const log = await users.roleChanges(ella.id, asRektor);
      assert.deepEqual(log.map((c) => [c.fromAdultFrom, c.toAdultFrom, c.actorName]), [[null, addDays(today, 1), 'expedition Probe']]);
    });

    let veras = '';
    await check('(d) the day before: the guardian files, the other is asked, both read it, and the pupil files nothing', async () => {
      await assert.rejects(() => file(1, asPupil), (error: unknown) => codeOf(error) === 'LEAVE_PUPIL_NOT_OF_AGE');
      veras = (await file(1, asVera)).id;
      assert.equal(await consentRequired(veras), true);
      assert.deepEqual(await listed(asBo), [veras]);
      assert.deepEqual(await inbox(asBo), ['LEAVE_CONSENT_REQUESTED']);
      assert.equal((await reads.children(asVera))[0]!.ofAge, false);
    });

    let own = '';
    await check('(e) on the day: the leave is the pupil’s, the guardians read and write none of it, and the decision goes to the pupil', async () => {
      await users.update(ella.id, { adultFrom: today }, asRektor);
      assert.equal((await reads.children(asVera))[0]!.ofAge, true);
      await assert.rejects(() => file(2, asVera), (error: unknown) => error instanceof ForbiddenException && codeOf(error) === 'LEAVE_PUPIL_IS_OF_AGE');
      assert.deepEqual(await listed(asVera), []);
      assert.deepEqual(await listed(asBo), []);
      assert.deepEqual(await inbox(asBo), []);
      await assert.rejects(() => leave.withdrawLeaveRequest(veras, asVera), (error: unknown) => error instanceof NotFoundException);
      await assert.rejects(() => leave.answerConsent(veras, { consent: false }, asBo), (error: unknown) => codeOf(error) === 'LEAVE_CONSENT_CUSTODY_ENDED');
      own = (await file(3, asPupil)).id;
      assert.equal(await consentRequired(own), false);
      assert.deepEqual(await listed(asPupil), [veras, own].sort());
      const decided = await leave.decideLeaveRequest(veras, { status: 'APPROVED' }, asRektor);
      assert.equal(decided.status, 'APPROVED');
      assert.deepEqual(await inbox(asPupil), ['LEAVE_DECIDED']);
      assert.deepEqual(await inbox(asVera), []);
    });

    await check('(f) the day moved back: the guardian reads it all again, and the pupil files no more', async () => {
      await users.update(ella.id, { adultFrom: addDays(today, 1) }, asRektor);
      assert.deepEqual(await listed(asVera), [veras, own].sort());
      await assert.rejects(() => file(4, asPupil), (error: unknown) => codeOf(error) === 'LEAVE_PUPIL_NOT_OF_AGE');
      assert.equal((await users.roleChanges(ella.id, asRektor)).length, 3);
    });

    await check('(g) the pupil of age takes back what a guardian filed, and nobody does before that day', async () => {
      const waiting = (await file(5, asVera)).id;
      await assert.rejects(() => leave.withdrawLeaveRequest(waiting, asPupil), (error: unknown) => codeOf(error) === 'LEAVE_WITHDRAW_NOT_YOURS');
      await assert.rejects(() => leave.withdrawLeaveRequest(waiting, asBo), (error: unknown) => codeOf(error) === 'LEAVE_WITHDRAW_NOT_YOURS');
      await users.update(ella.id, { adultFrom: today }, asRektor);
      assert.deepEqual(await leave.withdrawLeaveRequest(waiting, asPupil), { id: waiting, status: 'WITHDRAWN' });
      assert.equal((await one<{ s: string }>(`SELECT status::text AS s FROM "LeaveRequests" WHERE id = $1`, [waiting])).s, 'WITHDRAWN');
    });

    await check('(h) the day is the administrators’ alone, and the pupil is told yes or no', async () => {
      const asTeacher = as(teacher, Role.TEACHER);
      const dates = (who: AuthenticatedUser) => api.withRls(who, (tx) => tx.pupilAdultDate.count());
      assert.equal(await dates(asRektor), 1);
      for (const who of [asTeacher, asPupil, asVera, asBo]) assert.equal(await dates(who), 0, who.role);
      // Their own and everybody else's rows of the register, with the relation asked for: no day comes with it.
      for (const who of [asTeacher, asPupil, asVera]) {
        const rows = await api.withRls(who, (tx) => tx.user.findMany({ include: { adultDate: true } }));
        assert.ok(rows.length > 0, who.role);
        assert.deepEqual(rows.filter((row) => row.adultDate !== null), [], who.role);
        assert.ok(!JSON.stringify(rows).includes('adultFrom'), who.role);
      }
      for (const answer of [await reads.children(asVera), await leave.listLeaveRequests({}, asPupil)]) {
        assert.ok(!JSON.stringify(answer).includes('adultFrom'));
      }
      const told = (who: AuthenticatedUser) =>
        api.withRls(who, (tx) => tx.$queryRaw<Array<{ ofAge: boolean }>>`SELECT public."ofAge"(u) AS "ofAge" FROM "Users" u WHERE u."id" = ${ella.id}::uuid`);
      assert.deepEqual(await told(asPupil), [{ ofAge: true }]);
      for (const who of [asVera, asTeacher, asRektor]) assert.deepEqual(await told(who), [{ ofAge: false }], who.role);

      // A registerutdrag: the day is in the pupil's own, and in nobody else's, also with the pupil along or the one who set it.
      // A day no timestamp of the run can carry, and tomorrow, which the log has held: neither is today's. A day within the range an administrator may set (five years back, fifteen ahead:
      // ADULT_DATE_YEARS_BACK and _AHEAD, g693-L-3), so not a fixed day of 2020, which the range refused from the day #718 went in; two years ahead no row of the run is dated.
      const theDay = addDays(today, 777);
      await users.update(ella.id, { adultFrom: theDay }, asRektor);
      const days = [theDay, addDays(today, 1)];
      const access = new SubjectAccessService(api);
      const holds = async (about: string, withRelated: boolean) => {
        const files = readZip(Buffer.from((await access.extract(asRektor, about, withRelated)).contentBase64, 'base64'), {
          maxEntryBytes: 1 << 26, maxTotalBytes: 1 << 27, maxEntries: 500,
        });
        return [...files].filter(([name, data]) => name.startsWith('data/') && days.some((value) => data.toString('utf8').includes(value))).map(([name]) => name).sort();
      };
      assert.deepEqual(await holds(ella.id, false), ['data/person/userrolechanges.csv', 'data/personer.csv']);
      assert.deepEqual(await holds(vera.id, true), [], 'a guardian with the pupil along');
      assert.deepEqual(await holds(rektor.id, false), [], 'the administrator who set it');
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
  console.log('\nmyndig elev: ledigheten är elevens från dagen, och vårdnadshavarna når den bara före.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
