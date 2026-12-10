/**
 * Gamla besked om en ledighetsansökan går inte ut, och mejlet säger vilken skola (K6b, 20270401090000), against a real
 * database, through the real LeaveService, NotificationsService and the delivery, as the API's role, with a Resend that is
 * the probe's own (fetch). The delivery's own logic is src/notifications/leave-delivery.spec.ts's and the doors' answers the
 * RLS suite's (595o); this is what neither can see: that the notices the database writes carry what the door is asked with.
 *
 * Each case files with the queue's lanes stopped, so the mail waits in the queue, does something to the request, and then
 * lets a second delivery work the queue:
 *
 *   (a) a guardian is asked for consent and the filer takes the request back: the guardian gets no mail; the control, not
 *       taken back, gets one, with the school in its subject and text;
 *   (b) rektor rejects a request that waits for consent: no mail asks for consent, and whoever applied is told;
 *   (c) rektor approves a request before the mentor's mail has gone: the mentor gets none; the control gets one, named;
 *   (d) a mail waits out an outage of the provider and the request is taken back meanwhile: the mail does not go, and the
 *       row is done with nothing failed.
 *
 * It makes a school of its own and drops it.
 *
 *   DATABASE_URL=postgresql://app_authenticated:…@localhost:5432/schemapro PROBE_OWNER_URL=postgresql://postgres:…@localhost:5432/schemapro \
 *     npx ts-node --transpile-only scripts/test/probe-ledighet-besked.ts
 */
import { strict as assert } from 'node:assert';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../../src/database/prisma.service';
import { LeaveService } from '../../src/family/leave.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { TeacherDutiesService } from '../../src/staffing/teacher-duties.service';
import { TeacherEmploymentsService } from '../../src/staffing/teacher-employments.service';

const MARKER = 'k6b-besked';
const SCHOOL_NAME = 'K6b Solskolan';
const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const mondayOf = (date: string) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

const requiredEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set; see the header of scripts/test/probe-ledighet-besked.ts.`);
  return value;
};

interface Mail {
  subject: string;
  text: string;
  bcc: string[];
}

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

  // The probe's Resend: every request is recorded, and answered as `answer` says.
  const mails: Mail[] = [];
  let answer = 200;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (answer === 200) mails.push(JSON.parse(String(init?.body)) as Mail);
    return { ok: answer === 200, status: answer, headers: { get: () => null }, json: async () => ({}) } as unknown as Response;
  }) as typeof fetch;
  process.env['RESEND_API_KEY'] = 'probe-key';

  const drop = () => owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [MARKER]);
  await drop();
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const { today } = await one<{ today: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date)::text AS today`);
  const school = (await one<{ id: string }>(`INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`, [SCHOOL_NAME, MARKER])).id;
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, $3::date, $4::date, true, 'NIOARIG', now()) RETURNING id`,
    [school, MARKER, addDays(today, -30), addDays(today, 200)],
  );
  const klass = await one<{ id: string }>(
    `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES ($1, $2, '7A', 7, now()) RETURNING id`,
    [school, year.id],
  );
  const address = (key: string) => `${MARKER}-${key}@example.invalid`;
  const person = (role: string, key: string, groupId: string | null = null) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, 'Probe', $4::"UserRole", gen_random_uuid(), true, $5, now()) RETURNING id, "authId"`,
      [school, address(key), key, role, groupId],
    );
  const rektor = await person('SCHOOL_ADMIN', 'rektor');
  const anna = await person('TEACHER', 'anna');
  const vera = await person('GUARDIAN', 'vera');
  const bo = await person('GUARDIAN', 'bo');
  const ella = await person('STUDENT', 'ella', klass.id);
  for (const guardian of [vera, bo]) {
    await owner.query(`INSERT INTO "GuardianStudents" ("schoolId", "guardianId", "studentId") VALUES ($1, $2, $3)`, [school, guardian.id, ella.id]);
  }
  const as = (who: { id: string; authId: string }, role: Role): AuthenticatedUser => ({ authId: who.authId, userId: who.id, schoolId: school, role });
  const admin: AuthenticatedUser = { ...as(rektor, Role.SCHOOL_ADMIN), adminProfile: 'FULL' };
  const guardian = as(vera, Role.GUARDIAN);

  /** The writer's lanes are stopped, so what it writes waits in the queue; the sender works it off when the case says. */
  const writer = new NotificationDeliveryService(api);
  (writer as unknown as { stopping: boolean }).stopping = true;
  const notifications = new NotificationsService(api, writer);
  const leave = new LeaveService(api, notifications);
  await new TeacherEmploymentsService(api).upsert(anna.id, year.id, { employmentPercent: 100, signature: 'ANPR' }, admin);
  await new TeacherDutiesService(api, notifications).create(
    { userId: anna.id, academicYearId: year.id, kind: 'MENTORSKAP', label: 'Mentor 7A', minutesPerWeek: 60, studentGroupId: klass.id },
    admin,
  );

  // The commit hook runs after the current turn (PrismaService.onCommit), so the writer is asked once it has started.
  const written = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await writer.idle();
  };
  await written();
  const day = addDays(mondayOf(addDays(today, 14)), 1);
  const queued = async () => (await one<{ n: string }>(`SELECT count(*) AS n FROM "OutboundNotices" WHERE "schoolId" = $1 AND status IN ('PENDING', 'CLAIMED')`, [school])).n;
  const file = async (offset: number) => {
    const request = await leave.createLeaveRequest({ studentId: ella.id, startDate: addDays(day, offset), endDate: addDays(day, offset), reason: 'Resa' }, guardian);
    await written();
    return request.id;
  };
  const send = async () => {
    const delivery = new NotificationDeliveryService(api);
    delivery.emailIntervalMs = 0;
    await delivery.tick();
    await delivery.idle();
  };
  const to = (key: string) => mails.filter((mail) => mail.bcc.includes(address(key)));
  /** This probe's mails: the queue is the database's, and another probe's rows may be worked off with ours. */
  const ours = () => mails.filter((mail) => mail.bcc.some((one) => one.startsWith(`${MARKER}-`)));
  const named = (mail: Mail) => {
    assert.ok(mail.subject.startsWith(`${SCHOOL_NAME}: `), `the subject does not name the school: ${mail.subject}`);
    assert.ok(mail.text.startsWith(`School / Skola: ${SCHOOL_NAME}\n`), 'the text does not name the school first');
  };
  const fresh = async () => {
    await send();
    mails.length = 0;
  };

  try {
    await leave.setPolicy({ requireAllGuardians: true, minDaysAhead: null, shortNotice: 'REFUSE', contact: 'OFF' }, admin);
    await check('(a) the request for consent of a request taken back does not go out', async () => {
      await fresh();
      const request = await file(0);
      assert.equal(await queued(), '1', 'the filing put no row in the queue');
      await leave.withdrawLeaveRequest(request, guardian);
      await send();
      assert.equal(to('bo').length, 0, `bo got ${to('bo').length} mail(s) about a request that was taken back`);
      assert.equal(ours().length, 0, 'something was mailed about a request that was taken back');
      assert.equal(await queued(), '0', 'the row was not finished');
    });
    await check('(a) ... and the one that waits does, naming the school', async () => {
      await fresh();
      await file(1);
      await send();
      assert.equal(to('bo').length, 1, 'bo got no request for consent');
      named(to('bo')[0]!);
    });
    await check('(b) a rejection of a request that waits for consent stops the request for consent, and tells whoever applied', async () => {
      await fresh();
      const request = await file(2);
      await leave.decideLeaveRequest(request, { status: 'REJECTED', note: 'Prov' }, admin);
      await written();
      await send();
      assert.equal(to('bo').length, 0, 'bo was still asked for consent to a rejected request');
      assert.equal(to('vera').length, 1, 'whoever applied was not told');
      assert.match(to('vera')[0]!.subject, /rejected/);
      named(to('vera')[0]!);
    });

    await leave.setPolicy({ requireAllGuardians: false, minDaysAhead: null, shortNotice: 'REFUSE', contact: 'OFF' }, admin);
    await leave.recordDelegation({ mentorMaxSchoolDays: 3, reference: `${MARKER} delegation` }, admin);
    await written();
    await check('(c) the mentor’s mail of a request decided before it went does not go out', async () => {
      await fresh();
      const request = await file(3);
      await leave.decideLeaveRequest(request, { status: 'APPROVED' }, admin);
      await written();
      await send();
      assert.equal(to('anna').length, 0, 'the mentor was asked to decide an approved request');
      assert.equal(to('vera').length, 1, 'whoever applied was not told');
    });
    await check('(c) ... and the one that waits does, naming the school', async () => {
      await fresh();
      await file(7);
      await send();
      assert.equal(to('anna').length, 1, 'the mentor got no mail');
      named(to('anna')[0]!);
    });
    await check('(d) a mail that waited out an outage does not go once the request is taken back', async () => {
      await fresh();
      answer = 503;
      const request = await file(8);
      await send();
      assert.equal(ours().length, 0);
      assert.equal(await queued(), '1', 'the row did not wait to be tried again');
      await leave.withdrawLeaveRequest(request, guardian);
      answer = 200;
      await owner.query(`UPDATE "OutboundNotices" SET "notBefore" = clock_timestamp() - interval '1 second' WHERE "schoolId" = $1`, [school]);
      await send();
      assert.equal(ours().length, 0, 'the mail went after the request was taken back');
      const row = await one<{ status: string; sent: number; failed: number }>(
        `SELECT status, "mailsSent" AS sent, "mailsFailed" AS failed FROM "OutboundNotices" WHERE "schoolId" = $1 ORDER BY "createdAt" DESC LIMIT 1`,
        [school],
      );
      assert.deepEqual(row, { status: 'DONE', sent: 0, failed: 0 });
    });
  } finally {
    answer = 200;
    await drop();
    await owner.end();
    await api.$disconnect();
  }
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nledighet: gamla besked går inte ut, och mejlet säger vilken skola.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
