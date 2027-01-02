/**
 * The adapter probe's checks for the SS12000 consumer (20261014090000–
 * 20261014110000), against real Postgres as CI runs it and a local TLS mock
 * provider (never a real IST or Edlevo host): the admin's source and sealed
 * credential (ss-a), a FULL run's diff written by the sync principal and
 * nothing else changed (ss-b), the admin's apply in one transaction —
 * catalogue rows with no identity, a link by email, a class with its P4
 * segment, a guardian link, a duty link, cursors, the diff minimised —
 * (ss-c), the same roster again is NO_CHANGES (ss-d), the nightly
 * auto-apply under the sync principal's guards: a rename and a class move
 * yes, a create and a teacher's deactivation never, and the class move
 * tells the pupil's new mentor of a pending leave request once, delivered
 * after the commit (20261101090000) (ss-e), the admin's rest
 * and the reactivation rule (ss-f), a stale basis refused (ss-g), and no
 * credential in any table but the sealed one, or in a log line (ss-h); a
 * LINK the admin deselects leaves the matched row untouched by every change
 * that depended on it (ss-i), an INCREMENTAL run sees a class move made
 * only in the groups (ss-j), and a pupil's day of age follows the register's
 * birth date by the admin's apply and at night, over a day set by hand and
 * never without a birth date, which is kept nowhere (ss-k, K6b). A class
 * change by hand, by massflytt, by the sync and by the planned changes' job
 * leaves a pupil the same way; a change and a last day the job makes are the
 * planner's and never the register's, the next night holds them for changed
 * and ended by hand, and the history carries the planned day (ss-l and ss-m,
 * 20270508090000). A massflytt from a day is planned for all or for none,
 * counts those in the class already, and is made by the job (ss-n). Pupils
 * ended with their last day at school (D5), more of them than the night's
 * brake, stay ended through the next night, which still applies the rest
 * (ss-o). In a school of its own (slug <marker>-ss12000), swept whole before
 * and after.
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { ConsoleLogger, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaClient } from '@prisma/client';
import type { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import { clearTokenCache, type ClientOptions } from '../../src/integration/ss12000-sync/client';
import { Ss12000SourceService } from '../../src/integration/ss12000-sync/ss12000-source.service';
import { Ss12000Outbound, Ss12000Secrets } from '../../src/integration/ss12000-sync/ss12000-sync.providers';
import { AUTO_BRAKE, Ss12000SyncService } from '../../src/integration/ss12000-sync/ss12000-sync.service';
import { LeaveService } from '../../src/family/leave.service';
import { PupilChangesJob } from '../../src/pupil-changes/pupil-changes.job';
import { PupilChangesService } from '../../src/pupil-changes/pupil-changes.service';
import { NotificationDeliveryService } from '../../src/notifications/notification-delivery.service';
import type { OutboxEntry } from '../../src/notifications/notification-outbox';
import { NotificationsService } from '../../src/notifications/notifications.service';
import type { SupabaseAdminService } from '../../src/users/supabase-admin.service';
import { UsersService } from '../../src/users/users.service';
import { TeacherDutiesService } from '../../src/staffing/teacher-duties.service';
import { TeacherEmploymentsService } from '../../src/staffing/teacher-employments.service';
import {
  MockSs12000Provider,
  isoDay,
  s1Adult,
  s1Duty,
  s1Group,
  s1Organisation,
  s1Pupil,
} from '../../test/utils/ss12000-mock-provider';
import { makeTestTls } from '../../test/utils/test-tls';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const ORG = 'aaaaaaaa-5500-4000-8000-000000000001';
const P1 = 'bbbbbbbb-5500-4000-8000-000000000001';
const P2 = 'bbbbbbbb-5500-4000-8000-000000000002';
const P3 = 'bbbbbbbb-5500-4000-8000-000000000003';
const P4 = 'bbbbbbbb-5500-4000-8000-000000000004';
const [P5, P6, P7, P8] = [5, 6, 7, 8].map((n) => `bbbbbbbb-5500-4000-8000-00000000000${n}`) as [string, string, string, string];
const G1 = 'cccccccc-5500-4000-8000-000000000001';
const T1 = 'dddddddd-5500-4000-8000-000000000001';
const T2 = 'dddddddd-5500-4000-8000-000000000002';
const C7A = 'eeeeeeee-5500-4000-8000-00000000007a';
const C7B = 'eeeeeeee-5500-4000-8000-00000000007b';
const TG = 'eeeeeeee-5500-4000-8000-0000000000aa';
const D1 = 'ffffffff-5500-4000-8000-000000000001';
const D2 = 'ffffffff-5500-4000-8000-000000000002';
const SECRET = 'probe-client-secret-never-in-a-row-0001';

export function ss12000Slug(marker: string): string {
  return `${marker}-ss12000`;
}

export async function sweepSs12000School(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [ss12000Slug(marker)]);
}

class ProbeOutbound extends Ss12000Outbound {
  constructor(private readonly ca: string) {
    super();
  }
  override clientOptions(): ClientOptions {
    return { policy: { allowLoopback: true, ca: this.ca }, retryDelaysMs: [1, 1, 1], sleep: async () => undefined };
  }
}

export async function ss12000SyncChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepSs12000School(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const all = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => (await owner.query<T>(sql, params)).rows;

  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${marker} ss12000`, ss12000Slug(marker)],
  );
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, $3::date, $4::date, true, 'NIOARIG', now()) RETURNING id`,
    [school.id, `${marker} ss12000`, isoDay(-120), isoDay(240)],
  );
  const person = (role: string, email: string, first: string, last: string) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "invitedAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5::"UserRole", gen_random_uuid(), true, now(), now() - interval '1 day') RETURNING id, "authId"`,
      [school.id, email, first, last, role],
    );
  const adminRow = await person('SCHOOL_ADMIN', `${marker}-ss-admin@example.invalid`, 'Probe', 'Admin');
  // A teacher already in the catalogue, by the address the source gives: a LINK, not a create.
  const teacherRow = await person('TEACHER', 'tor.lund@ekskolan.example', 'Tor', 'Lund');
  const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' };

  const tls = makeTestTls();
  const provider = new MockSs12000Provider(tls, { id: 'probe', secret: SECRET });
  await provider.start();
  const lines: string[] = [];
  Logger.overrideLogger({
    log: (m: unknown) => void lines.push(String(m)),
    warn: (m: unknown) => void lines.push(String(m)),
    error: (m: unknown) => void lines.push(String(m)),
    debug: (m: unknown) => void lines.push(String(m)),
    verbose: (m: unknown) => void lines.push(String(m)),
  });
  const config = { get: () => ({ secretsKey: Buffer.alloc(32, 5), background: false, allowInsecureLocal: true }) } as unknown as ConfigService;
  const secrets = new Ss12000Secrets(config);
  const outbound = new ProbeOutbound(tls.ca);
  const sources = new Ss12000SourceService(api, secrets, outbound);
  // With the notifications, as Nest builds it: the night's class move tells
  // a mentor of a pending leave request (ss-e). What reaches the delivery is
  // kept, from inside a transaction (deliver) and after one (deliverCommitted).
  const delivered: OutboxEntry[] = [];
  const notifications = new (class extends NotificationsService {
    override deliver(tx: PrismaClient, entry: OutboxEntry): void {
      delivered.push(entry);
      super.deliver(tx, entry);
    }
    override deliverCommitted(entries: readonly OutboxEntry[]): void {
      delivered.push(...entries);
      super.deliverCommitted(entries);
    }
  })(api, new NotificationDeliveryService(api));
  const sync = new Ss12000SyncService(api, secrets, outbound, notifications);
  clearTokenCache();

  provider.world = {
    organisations: [s1Organisation(ORG, `${marker} ss12000`, '55000001')],
    persons: [
      s1Pupil(P1, 'Ella', 'Ek', 'ella.ek@ekskolan.example', ORG, { responsibles: [{ id: G1 }] }),
      s1Pupil(P2, 'Olle', 'Ek', 'olle.ek@ekskolan.example', ORG),
      s1Adult(G1, 'Gun', 'Ek', 'gun.ek@hem.example', 'Privat'),
      s1Adult(T1, 'Tor', 'Lund', 'tor.lund@ekskolan.example', 'Skola personal'),
      s1Adult(T2, 'Tea', 'Berg', 'tea.berg@ekskolan.example', 'Skola personal'),
    ],
    groups: [s1Group(C7A, '7A', 'Klass', ORG, [P1, P2]), s1Group(C7B, '7B', 'Klass', ORG, []), s1Group(TG, 'Spanska 7', 'Undervisning', ORG, [P1])],
    duties: [s1Duty(D1, T1, ORG), s1Duty(D2, T2, ORG)],
    deleted: { persons: [], groups: [], duties: [] },
  };
  const latestRun = () =>
    one<{ id: string; status: string; statusCode: string | null; basisHash: string; autoApplied: boolean; trigger: string }>(
      `SELECT id, status::text, "statusCode", "basisHash", "autoApplied", trigger::text FROM "Ss12000SyncRuns" WHERE "schoolId" = $1 ORDER BY "startedAt" DESC LIMIT 1`,
      [school.id],
    );
  const manualRun = async (mode: 'FULL' | 'INCREMENTAL' = 'FULL') => {
    await sync.startManualRun(admin, mode);
    await sync.whenIdle();
    return latestRun();
  };
  const userByExt = (ext: string) =>
    one<{ id: string; firstName: string; isActive: boolean; studentGroupId: string | null; invitedAt: Date | null; authId: string; role: string }>(
      `SELECT id, "firstName", "isActive", "studentGroupId", "invitedAt", "authId", role::text FROM "Users" WHERE "schoolId" = $1 AND "ss12000Id" = $2`,
      [school.id, ext],
    );
  const groupByExt = (ext: string) => one<{ id: string; name: string }>(`SELECT id, name FROM "StudentGroups" WHERE "schoolId" = $1 AND "ss12000Id" = $2`, [school.id, ext]);

  try {
    await check('(ss-a) the admin configures the source; the credential is sealed, bound and only presence comes back', async () => {
      await sources.put(admin, { name: 'IST probe', baseUrl: provider.baseUrl, authKind: 'OAUTH2_CLIENT_CREDENTIALS', tokenUrl: provider.tokenUrl, clientId: 'probe' });
      const set = await sources.putSecret(admin, 'CLIENT_SECRET', SECRET);
      assert.deepEqual(Object.keys(set).sort(), ['kind', 'setAt']);
      const row = await one<{ ciphertext: Buffer; iv: Buffer; authTag: Buffer; keyId: string }>(
        `SELECT ciphertext, iv, "authTag", "keyId" FROM "Ss12000SourceSecrets" WHERE "schoolId" = $1`,
        [school.id],
      );
      assert.equal(row.iv.length, 12);
      assert.equal(row.authTag.length, 16);
      assert.ok(!row.ciphertext.toString('utf8').includes(SECRET), 'the stored credential is the plaintext');
      const view = await sources.get(admin);
      assert.deepEqual(Object.keys(view.secrets), ['CLIENT_SECRET']);
      assert.ok(!JSON.stringify(view).includes(SECRET));
      const tested = await sources.test(admin);
      assert.equal(tested.code, 'OK');
      assert.deepEqual(tested.organisations.map((o) => o.id), [ORG]);
      await sources.put(admin, { name: 'IST probe', baseUrl: provider.baseUrl, authKind: 'OAUTH2_CLIENT_CREDENTIALS', tokenUrl: provider.tokenUrl, clientId: 'probe', organisationIds: [ORG] });
    });

    await check('(ss-b) a FULL run writes a diff under the sync principal and changes nothing in the school', async () => {
      const before = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "Users" WHERE "schoolId" = $1`, [school.id]);
      const run = await manualRun();
      assert.equal(run.status, 'DIFF_READY', `the run ended ${run.status} ${run.statusCode ?? ''}`);
      assert.match(run.basisHash, /^[0-9a-f]{64}$/);
      const ops = await all<{ k: string }>(
        `SELECT entity::text || ':' || op::text || ':' || coalesce("externalId"::text, '') AS k FROM "Ss12000SyncChanges" WHERE "runId" = $1 ORDER BY seq`,
        [run.id],
      );
      const keys = ops.map((o) => o.k);
      for (const expected of [`PERSON:CREATE:${P1}`, `PERSON:CREATE:${G1}`, `PERSON:LINK:${T1}`, `PERSON:CREATE:${T2}`, `GROUP:CREATE:${C7A}`, `CLASS_MEMBERSHIP:MOVE:${P1}`, `GROUP_MEMBERSHIP:ADD:${P1}`, `RESPONSIBLE:ADD:${P1}`, `DUTY_LINK:ADD:${D1}`]) {
        assert.ok(keys.includes(expected), `the diff lacks ${expected}: ${keys.join(' ')}`);
      }
      const after = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "Users" WHERE "schoolId" = $1`, [school.id]);
      assert.equal(after.n, before.n, 'a run wrote users before any apply');
      const leaked = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND ("before"::text || "after"::text) ~ '201001012384|Hemliga|070-0000000|dutyPercent'`,
        [run.id],
      );
      assert.equal(leaked.n, 0, 'a civicNo, address, phone or HR figure reached the diff');
    });

    await check('(ss-c) the admin applies in one transaction: catalogue rows, a link, a class with its history, cursors; the diff minimised', async () => {
      const run = await latestRun();
      const applied = await sync.apply(admin, run.id, { basisHash: run.basisHash });
      assert.equal(applied.status, 'APPLIED');
      const ella = await userByExt(P1);
      assert.equal(ella.invitedAt, null, 'a created person was invited');
      assert.equal(ella.role, 'STUDENT');
      const c7a = await groupByExt(C7A);
      assert.equal(ella.studentGroupId, c7a.id, 'the pupil was not moved into the class created beside her');
      const segment = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM "StudentEnrollments" WHERE "studentId" = $1 AND "studentGroupId" = $2 AND "validTo" IS NULL`,
        [ella.id, c7a.id],
      );
      assert.equal(segment.n, 1, 'P4 recorded no open segment for the move');
      const tor = await userByExt(T1);
      assert.equal(tor.id, teacherRow.id, 'the catalogue teacher was not linked by email');
      const link = await one<{ origin: string }>(`SELECT origin::text FROM "GuardianStudents" WHERE "studentId" = $1`, [ella.id]);
      assert.equal(link.origin, 'SS12000');
      const member = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "StudentGroupMembers" WHERE "studentId" = $1`, [ella.id]);
      assert.equal(member.n, 1);
      const duty = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM "Ss12000DutyLinks" WHERE "schoolId" = $1 AND "ss12000DutyId" = $2 AND "academicYearId" = $3`,
        [school.id, D1, year.id],
      );
      assert.equal(duty.n, 1);
      const payloads = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND ("before" IS NOT NULL OR "after" IS NOT NULL)`,
        [run.id],
      );
      assert.equal(payloads.n, 0, 'an applied run kept names and emails');
      const source = await one<{ modifiedCursor: Date | null; lastAppliedAt: Date | null }>(
        `SELECT "modifiedCursor", "lastAppliedAt" FROM "Ss12000Sources" WHERE "schoolId" = $1`,
        [school.id],
      );
      assert.ok(source.modifiedCursor && source.lastAppliedAt, 'the cursors did not move with the apply');
      // Identity safety: the created rows have placeholder identities.
      const placeholders = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM "Users" WHERE "schoolId" = $1 AND "ss12000Id" IS NOT NULL AND "invitedAt" IS NULL`,
        [school.id],
      );
      assert.ok(placeholders.n >= 3);
      const provisioning = await sync.provisioning(admin);
      assert.ok(provisioning.some((u) => u.email === 'ella.ek@ekskolan.example'));
      assert.ok(!provisioning.some((u) => u.id === teacherRow.id), 'an invited teacher is on the provisioning list');
    });

    await check('(ss-d) the same roster again is NO_CHANGES: the apply is idempotent', async () => {
      const run = await manualRun('FULL');
      assert.equal(run.status, 'NO_CHANGES', `the second run is ${run.status} ${run.statusCode ?? ''}`);
    });

    await check('(ss-e) the nightly auto-apply renames and moves under the sync principal, never creates or deactivates staff, and its move tells the new mentor once', async () => {
      await sources.patchSchedule(admin, { scheduleEnabled: true, scheduleAutoApply: true });
      const source = await one<{ id: string }>(`SELECT id FROM "Ss12000Sources" WHERE "schoolId" = $1`, [school.id]);
      provider.world.persons[0] = s1Pupil(P1, 'Elin', 'Ek', 'ella.ek@ekskolan.example', ORG, { responsibles: [{ id: G1 }] });
      provider.world.persons.push(s1Pupil(P3, 'Ny', 'Elev', 'ny.elev@ekskolan.example', ORG));
      provider.world.groups[0] = s1Group(C7A, '7A', 'Klass', ORG, [P2]);
      provider.world.groups[1] = s1Group(C7B, '7B', 'Klass', ORG, [P1, P3]);
      provider.world.duties = [s1Duty(D1, T1, ORG)];
      const c7aBefore = await groupByExt(C7A);

      // Tor mentors 7B, the school delegates three skoldagar, and the admin
      // files a day of leave for Ella while she is still in 7A, which no one
      // mentors: nobody is told. The night moves her into 7B.
      const c7bBefore = await groupByExt(C7B);
      const ellaBefore = await userByExt(P1);
      await new TeacherEmploymentsService(api).upsert(teacherRow.id, year.id, { employmentPercent: 100, signature: 'TOLU' }, admin);
      await new TeacherDutiesService(api, notifications).create(
        { userId: teacherRow.id, academicYearId: year.id, kind: 'MENTORSKAP', label: 'Mentor 7B', minutesPerWeek: 60, studentGroupId: c7bBefore.id },
        admin,
      );
      const leave = new LeaveService(api, notifications);
      await leave.recordDelegation({ mentorMaxSchoolDays: 3 }, admin);
      const leaveDay = isoDay(14 + ((8 - new Date(`${isoDay(14)}T00:00:00Z`).getUTCDay()) % 7));
      const request = await leave.createLeaveRequest({ studentId: ellaBefore.id, startDate: leaveDay, endDate: leaveDay, reason: 'Probe: natten' }, admin);
      const toldOfRequest = async () =>
        (
          await all<{ userId: string }>(
            `SELECT "userId" FROM "Notifications" WHERE type = 'LEAVE_REQUESTED' AND meta ->> 'leaveRequestId' = $1 ORDER BY "userId"`,
            [request.id],
          )
        ).map((row) => row.userId);
      assert.deepEqual(await toldOfRequest(), [], 'a request with no mentor told somebody');
      delivered.length = 0;

      const runId = await sync.startScheduledRun(source.id, school.id, true);
      assert.ok(runId, 'the scheduled run did not start');
      const run = await latestRun();
      assert.equal(run.trigger, 'SCHEDULED');
      assert.equal(run.status, 'DIFF_READY', 'the create and the staff deactivation should still wait for the admin');
      assert.equal(run.autoApplied, true);
      const ella = await userByExt(P1);
      assert.equal(ella.firstName, 'Elin', 'the rename was not auto-applied');
      // 7B was linked by the first apply, so the move is the sync's to make — through P4.
      const c7b = await groupByExt(C7B);
      assert.notEqual(c7b.id, c7aBefore.id);
      assert.equal(ella.studentGroupId, c7b.id, 'the class move was not auto-applied');
      const open = await one<{ g: string }>(`SELECT "studentGroupId" AS g FROM "StudentEnrollments" WHERE "studentId" = $1 AND "validTo" IS NULL`, [ella.id]);
      assert.equal(open.g, c7b.id, 'P4 did not follow the sync\'s move');
      const tea = await userByExt(T2);
      assert.equal(tea.isActive, true, 'the nightly run deactivated a teacher');
      const ny = await owner.query(`SELECT 1 FROM "Users" WHERE "schoolId" = $1 AND "ss12000Id" = $2`, [school.id, P3]);
      assert.equal(ny.rowCount, 0, 'the nightly run created a person');

      // The move gave Tor the request: told once, under the sync principal,
      // and handed to the delivery once the night's transaction committed.
      assert.deepEqual(await toldOfRequest(), [teacherRow.id], 'the night’s move did not tell the new mentor, or told another');
      assert.deepEqual(
        delivered.map((entry) => [entry.meta['leaveRequestId'], entry.recipients.map((r) => r.userId)]),
        [[request.id, [teacherRow.id]]],
        'the delivery did not get the night’s notice once',
      );
      const after = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "LeaveRequestNotices" WHERE "leaveRequestId" = $1`, [request.id]);
      assert.equal(after.n, 1, 'the night left no told row, or more than one');
      await leave.decideLeaveRequest(request.id, { status: 'REJECTED' }, admin);
    });

    await check('(ss-f) the admin applies the rest; a sync deactivation is reactivated by a sync, an admin\'s is not', async () => {
      const run = await latestRun();
      await sync.apply(admin, run.id, { basisHash: run.basisHash });
      const ella = await userByExt(P1);
      const c7b = await groupByExt(C7B);
      assert.equal(ella.studentGroupId, c7b.id);
      const segments = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "StudentEnrollments" WHERE "studentId" = $1`, [ella.id]);
      assert.ok(segments.n >= 1);
      const tea = await userByExt(T2);
      assert.equal(tea.isActive, false, 'the admin\'s apply did not deactivate the teacher who left');

      // Tea returns at the source: her deactivation was the sync's, so REACTIVATE is proposed.
      provider.world.duties.push(s1Duty(D2, T2, ORG));
      // Olle is deactivated by the admin by hand, and the source still lists him.
      const olle = await userByExt(P2);
      await api.withRls(admin, (tx) => tx.user.update({ where: { id: olle.id }, data: { isActive: false } }));
      const next = await manualRun('FULL');
      assert.equal(next.status, 'DIFF_READY');
      const notes = await all<{ k: string }>(
        `SELECT op::text || ':' || coalesce("conflictCode", '') || ':' || "localId"::text AS k FROM "Ss12000SyncChanges" WHERE "runId" = $1`,
        [next.id],
      );
      const keys = notes.map((n) => n.k);
      assert.ok(keys.includes(`REACTIVATE::${tea.id}`), `no REACTIVATE for the sync's deactivation: ${keys.join(' ')}`);
      assert.ok(keys.includes(`CONFLICT:PERSON_DEACTIVATED_LOCALLY:${olle.id}`), `the admin's deactivation was not left alone: ${keys.join(' ')}`);
    });

    await check('(ss-g) a diff the school changed underneath is refused whole (SS12000_DIFF_STALE)', async () => {
      const run = await latestRun();
      const ella = await userByExt(P1);
      await api.withRls(admin, (tx) => tx.user.update({ where: { id: ella.id }, data: { lastName: 'Ändrad' } }));
      await assert.rejects(sync.apply(admin, run.id, { basisHash: run.basisHash }), (error: unknown) => {
        const body = (error as { getResponse?: () => { code?: string } }).getResponse?.();
        return body?.code === 'SS12000_DIFF_STALE';
      });
      const still = await latestRun();
      assert.equal(still.status, 'DIFF_READY', 'a refused apply changed the run');
    });

    await check('(ss-i) a LINK the admin deselects gives the matched row nothing: no name, no class, no group, no guardian', async () => {
      await sync.discard(admin, (await latestRun()).id);
      // A different local pupil holds the address the source gives P4 (a reused school address).
      const lisa = await person('STUDENT', 'p4.fyra@ekskolan.example', 'Lisa', 'Annan');
      provider.world.persons.push(s1Pupil(P4, 'Per', 'Fyra', 'p4.fyra@ekskolan.example', ORG, { responsibles: [{ id: G1 }] }));
      provider.world.groups[0] = s1Group(C7A, '7A', 'Klass', ORG, [P2, P4]);
      provider.world.groups[2] = s1Group(TG, 'Spanska 7', 'Undervisning', ORG, [P1, P4]);
      const run = await manualRun('FULL');
      assert.equal(run.status, 'DIFF_READY', `the run ended ${run.status} ${run.statusCode ?? ''}`);
      const link = await one<{ id: string; localId: string }>(
        `SELECT id, "localId" FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND op = 'LINK' AND "externalId" = $2`,
        [run.id, P4],
      );
      assert.equal(link.localId, lisa.id, 'the address match was not proposed as a LINK');
      const dependants = await one<{ n: number; named: number }>(
        `SELECT count(*)::int AS n, count(*) FILTER (WHERE "localId" IS NOT NULL)::int AS named
           FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND "externalId" = $2 AND op <> 'LINK' AND selected`,
        [run.id, P4],
      );
      assert.ok(dependants.n >= 3, `expected a name, a class, a group and a guardian change for P4, got ${dependants.n}`);
      assert.equal(dependants.named, 0, 'a dependant of an unapplied LINK names the matched row');
      await sync.apply(admin, run.id, { basisHash: run.basisHash, deselect: [link.id] });
      const after = await one<{ firstName: string; studentGroupId: string | null; ss12000Id: string | null; links: number; groups: number }>(
        `SELECT u."firstName", u."studentGroupId", u."ss12000Id",
                (SELECT count(*)::int FROM "GuardianStudents" g WHERE g."studentId" = u.id) AS links,
                (SELECT count(*)::int FROM "StudentGroupMembers" m WHERE m."studentId" = u.id) AS groups
           FROM "Users" u WHERE u.id = $1`,
        [lisa.id],
      );
      assert.deepEqual(after, { firstName: 'Lisa', studentGroupId: null, ss12000Id: null, links: 0, groups: 0 });
      const skipped = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND "externalId" = $2 AND NOT applied`,
        [run.id, P4],
      );
      assert.equal(skipped.n, dependants.n + 1, 'a dependant of the deselected LINK was applied');
    });

    await check('(ss-j) an INCREMENTAL run sees a class move made only in the groups, and the cursor does not pass it', async () => {
      const ella = await userByExt(P1);
      const c7a = await groupByExt(C7A);
      assert.notEqual(ella.studentGroupId, c7a.id);
      // P1 moves 7B -> 7A: S1's groupMemberships belong to Group, so only the groups change.
      const now = new Date().toISOString();
      provider.world.persons = provider.world.persons.filter((p) => p['id'] !== P4);
      provider.world.groups[0] = s1Group(C7A, '7A', 'Klass', ORG, [P1, P2], { modified: now });
      provider.world.groups[1] = s1Group(C7B, '7B', 'Klass', ORG, [P3], { modified: now });
      provider.world.groups[2] = s1Group(TG, 'Spanska 7', 'Undervisning', ORG, [P1]);
      const run = await manualRun('INCREMENTAL');
      const mode = await one<{ mode: string }>(`SELECT mode::text FROM "Ss12000SyncRuns" WHERE id = $1`, [run.id]);
      assert.equal(mode.mode, 'INCREMENTAL');
      const move = await one<{ n: number }>(
        `SELECT count(*)::int AS n FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND entity = 'CLASS_MEMBERSHIP' AND op = 'MOVE' AND "externalId" = $2`,
        [run.id, P1],
      );
      assert.equal(move.n, 1, `the INCREMENTAL run (${run.status}) dropped the class move`);
    });

    await check('(ss-k) a pupil’s day of age follows the register’s birth date; a day set by hand stands; a birth date no pupil can have gives none, and no birth date is kept', async () => {
      const day = async () =>
        (await one<{ d: string | null }>(
          `SELECT d."adultFrom"::text || CASE WHEN d."fromRegister" THEN ' register' ELSE ' hand' END AS d
             FROM "Users" u LEFT JOIN "PupilAdultDates" d ON d."userId" = u."id" WHERE u."schoolId" = $1 AND u."ss12000Id" = $2`,
          [school.id, P1],
        )).d;
      // The mock's pupils are born 2010-01-01: the applies above gave Ella that day.
      assert.equal(await day(), '2028-01-01 register');
      const ella = await userByExt(P1);
      const users = new UsersService(api, {} as SupabaseAdminService, notifications);
      await users.update(ella.id, { adultFrom: '2027-06-01' }, admin);
      assert.equal(await day(), '2027-06-01 hand');
      const index = () => provider.world.persons.findIndex((p) => p['id'] === P1);
      const asBorn = (birthDate: string | undefined) => {
        const record = s1Pupil(P1, 'Elin', 'Ek', 'ella.ek@ekskolan.example', ORG, { responsibles: [{ id: G1 }], modified: new Date().toISOString() });
        if (birthDate === undefined) delete record['birthDate'];
        else record['birthDate'] = birthDate;
        provider.world.persons[index()] = record;
      };
      const proposed = (runId: string) =>
        all<{ id: string; before: unknown; after: unknown; selected: boolean; conflictCode: string | null }>(
          `SELECT "id", "before", "after", selected, "conflictCode" FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND "externalId" = $2 AND "after" ? 'adultFrom'`,
          [runId, P1],
        );
      const birthDates = () =>
        all<{ t: string }>(
          `SELECT 'changes' AS t FROM "Ss12000SyncChanges" WHERE "schoolId" = $1 AND (coalesce("before"::text, '') || coalesce("after"::text, '')) ~ '2009-0[3-6]-0[3-6]|2010-01-01|1900-01-01'
           UNION ALL SELECT 'users' FROM "Users" u WHERE "schoolId" = $1 AND row_to_json(u)::text ~ '2009-0[3-6]-0[3-6]|2010-01-01|1900-01-01'
           UNION ALL SELECT 'days' FROM "PupilAdultDates" d WHERE d."schoolId" = $1 AND row_to_json(d)::text ~ '2009-0[3-6]-0[3-6]|2010-01-01|1900-01-01'`,
          [school.id],
        );

      // By hand: the register's is proposed, not chosen. The administrator chooses it, and it is the register's day from then on.
      asBorn('2009-03-04');
      let run = await manualRun('FULL');
      const [offer] = await proposed(run.id);
      assert.deepEqual(
        [offer?.before, offer?.after, offer?.selected, offer?.conflictCode],
        [{ adultFrom: '2027-06-01' }, { adultFrom: '2027-03-04' }, false, 'PERSON_ADULT_DATE_SET_BY_HAND'],
      );
      assert.deepEqual(await birthDates(), [], 'a birth date was kept');
      await sync.apply(admin, run.id, { basisHash: run.basisHash, select: [offer!.id] });
      assert.equal(await day(), '2027-03-04 register');

      // No birth date at the source: the day the school sets stands, and nothing is proposed.
      await users.update(ella.id, { adultFrom: '2027-09-09' }, admin);
      asBorn(undefined);
      run = await manualRun('FULL');
      assert.deepEqual(await proposed(run.id), []);
      if (run.status === 'DIFF_READY') await sync.apply(admin, run.id, { basisHash: run.basisHash });
      assert.equal(await day(), '2027-09-09 hand');

      // At night, under the sync principal: a day set by hand is left; with none, the register's is given and the log names
      // nobody; and the register's own day moves with the register.
      const source = await one<{ id: string }>(`SELECT id FROM "Ss12000Sources" WHERE "schoolId" = $1`, [school.id]);
      const night = async () => assert.ok(await sync.startScheduledRun(source.id, school.id, true), 'the scheduled run did not start');
      asBorn('2009-05-05');
      await night();
      assert.equal(await day(), '2027-09-09 hand', 'the night wrote over a day set by hand');
      await users.update(ella.id, { adultFrom: null }, admin);
      await night();
      assert.equal(await day(), '2027-05-05 register', 'the night did not set the day');
      const logged = await one<{ actorId: string | null }>(
        `SELECT "actorId" FROM "UserRoleChanges" WHERE "userId" = $1 AND "toAdultFrom" = '2027-05-05' ORDER BY "createdAt" DESC LIMIT 1`,
        [ella.id],
      );
      assert.equal(logged.actorId, null);
      asBorn('2009-06-06');
      await night();
      assert.equal(await day(), '2027-06-06 register', 'the register’s own day did not move');

      // A birth date no pupil can have: no day, and the review says so.
      await users.update(ella.id, { adultFrom: null }, admin);
      asBorn('1900-01-01');
      run = await manualRun('FULL');
      assert.deepEqual(await proposed(run.id), []);
      const said = await all<{ op: string }>(
        `SELECT "op"::text AS op FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND "externalId" = $2 AND "conflictCode" = 'PERSON_BIRTH_DATE_UNUSABLE'`,
        [run.id, P1],
      );
      assert.deepEqual(said, [{ op: 'INFO' }]);
      assert.equal(await day(), null);
      assert.deepEqual(await birthDates(), [], 'a birth date was kept');
    });

    await check('(ss-l) a class change by hand, by massflytt, by the sync and by the job leaves a pupil the same way; the job’s change and last day are the planner’s and the next night leaves them', async () => {
      const users = new UsersService(api, {} as SupabaseAdminService, notifications);
      const planned = new PupilChangesService(api, notifications);
      const job = new PupilChangesJob(api, undefined, undefined, notifications);
      const source = await one<{ id: string }>(`SELECT id FROM "Ss12000Sources" WHERE "schoolId" = $1`, [school.id]);
      const names = ['Hanna', 'Molly', 'Sam', 'Joel'];
      const pupils = [P5, P6, P7, P8].map((id, i) => s1Pupil(id, names[i]!, 'Provelev', `${names[i]!.toLowerCase()}.provelev@ekskolan.example`, ORG, { modified: new Date().toISOString() }));
      const classes = (in7a: string[], in7b: string[]) => {
        const modified = new Date().toISOString();
        provider.world.groups[0] = s1Group(C7A, '7A', 'Klass', ORG, [P1, P2, ...in7a], { modified });
        provider.world.groups[1] = s1Group(C7B, '7B', 'Klass', ORG, [P3, ...in7b], { modified });
      };
      provider.world.persons.push(...pupils);
      classes([P5, P6, P7, P8], []);
      let run = await manualRun('FULL');
      assert.equal(run.status, 'DIFF_READY', `the run ended ${run.status} ${run.statusCode ?? ''}`);
      await sync.apply(admin, run.id, { basisHash: run.basisHash });

      const c7a = await groupByExt(C7A);
      const c7b = await groupByExt(C7B);
      const [hand, bulk, synced, byJob] = [await userByExt(P5), await userByExt(P6), await userByExt(P7), await userByExt(P8)];
      // A half of 7A with all four, and a month of history in 7A.
      const half = await one<{ id: string }>(
        `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "halfOfId", "updatedAt")
         SELECT "schoolId", "academicYearId", 'ss-l halva', 'TEACHING_GROUP', "gradeLevel", id, now() FROM "StudentGroups" WHERE id = $1 RETURNING id`,
        [c7a.id],
      );
      const monthInTheClass = async (pupilId: string) => {
        // The history is written by its trigger alone (SE403): the probe's owner arranges the past with the triggers off.
        await owner.query(`SET session_replication_role = replica`);
        try {
          await owner.query(`DELETE FROM "StudentEnrollments" WHERE "studentId" = $1 AND "validTo" IS NOT NULL`, [pupilId]);
          await owner.query(`UPDATE "StudentEnrollments" SET "validFrom" = (now() AT TIME ZONE 'Europe/Stockholm')::date - 30 WHERE "studentId" = $1`, [pupilId]);
        } finally {
          await owner.query(`RESET session_replication_role`);
        }
      };
      for (const pupil of [hand, bulk, synced, byJob]) {
        assert.equal(pupil.studentGroupId, c7a.id, 'the new pupil was not placed in 7A');
        await owner.query(`INSERT INTO "StudentGroupMembers" ("schoolId", "studentGroupId", "studentId") VALUES ($1, $2, $3)`, [school.id, half.id, pupil.id]);
        await monthInTheClass(pupil.id);
      }
      const snapshot = (pupilId: string) =>
        one<{ active: boolean; class: string | null; history: string; halves: number }>(
          `WITH d AS (SELECT (now() AT TIME ZONE 'Europe/Stockholm')::date AS today)
           SELECT u."isActive" AS active, CASE u."studentGroupId" WHEN $2::uuid THEN '7A' WHEN $3::uuid THEN '7B' END AS class,
                  (SELECT string_agg(concat_ws(' ', CASE e."studentGroupId" WHEN $2::uuid THEN '7A' WHEN $3::uuid THEN '7B' ELSE '?' END, e."validFrom" - d.today, coalesce((e."validTo" - d.today)::text, '-')), '; ' ORDER BY e."validFrom")
                     FROM "StudentEnrollments" e WHERE e."studentId" = u.id) AS history,
                  (SELECT count(*)::int FROM "StudentGroupMembers" m WHERE m."studentId" = u.id AND m."halfOfId" = $2::uuid) AS halves
             FROM "Users" u, d WHERE u.id = $1::uuid`,
          [pupilId, c7a.id, c7b.id],
        );
      // Every row that points at the pupil, by the catalogue's own foreign keys, and the pupil's own row: what a way of changing a pupil leaves, less the plan itself, the row ids and the
      // moments (a time is a time whichever way wrote it), the name the pupil has and the register's id of the pupil.
      const pointing = await all<{ t: string; c: string }>(
        `SELECT DISTINCT k.conrelid::regclass::text AS t, a.attname::text AS c
           FROM pg_constraint k CROSS JOIN LATERAL unnest(k.conkey) AS n(attnum) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = n.attnum
          WHERE k.contype = 'f' AND k.confrelid = '"Users"'::regclass AND a.attname <> 'schoolId' ORDER BY 1, 2`,
        [],
      );
      assert.ok(pointing.some(({ t }) => t === '"StudentEnrollments"') && pointing.some(({ t }) => t === '"UserDeactivations"'), 'the catalogue names no table that points at a person');
      const everything = async (pupilId: string) => {
        const rows: string[] = [];
        for (const { t, c } of [...pointing, { t: '"Users"', c: 'id' }]) {
          if (t === '"PupilChanges"') continue;
          const found = await all<{ row: string }>(
            `SELECT (to_jsonb(x) - ARRAY['id', 'createdAt', 'updatedAt', 'recordedAt', 'authId', 'firstName', 'lastName', 'email', 'externalId', 'ss12000Id'])::text AS row FROM ${t} x WHERE x."${c}" = $1::uuid`,
            [pupilId],
          );
          for (const { row } of found) rows.push(`${t}.${c} ${row.split(pupilId).join('PUPIL').replace(/"\d{4}-\d\d-\d\dT[^"]*"/g, '"TIME"')}`);
        }
        return rows.sort();
      };
      const plannedRow = (pupilId: string) =>
        one<{ done: boolean; createdById: string | null; refusedCode: string | null }>(
          `SELECT "doneAt" IS NOT NULL AS done, "createdById", "refusedCode" FROM "PupilChanges" WHERE "studentId" = $1 ORDER BY "createdAt" DESC LIMIT 1`,
          [pupilId],
        );
      // Planned ahead, as a person plans; then the owner moves the day back, which stands for the days passing.
      const dayComes = (pupilId: string, daysAgo: number) =>
        owner.query(`UPDATE "PupilChanges" SET date = (now() AT TIME ZONE 'Europe/Stockholm')::date - $2::int WHERE "studentId" = $1 AND "doneAt" IS NULL`, [pupilId, daysAgo]);
      const syncChanges = async () => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM "Ss12000SyncChanges" WHERE "schoolId" = $1`, [school.id])).n;

      await users.update(hand.id, { studentGroupId: c7b.id }, admin);
      await users.bulkUpdateStudents({ ids: [bulk.id], changes: { studentGroupId: c7b.id }, dryRun: false }, admin);
      await planned.plan(byJob.id, { kind: 'MOVE', date: isoDay(3), studentGroupId: c7b.id }, admin);
      await dayComes(byJob.id, 0);
      const before = await syncChanges();
      await job.tick();
      assert.equal(await syncChanges(), before, 'the job wrote a change in the register’s name');
      assert.deepEqual(await plannedRow(byJob.id), { done: true, createdById: admin.userId, refusedCode: null });

      // The register moves the third pupil, and the same night meets the three that were moved here and it still lists in 7A.
      classes([P5, P6, P8], [P7]);
      assert.ok(await sync.startScheduledRun(source.id, school.id, true), 'the scheduled run did not start');
      run = await latestRun();
      const moved = { active: true, class: '7B', history: '7A -30 0; 7B 0 -', halves: 0 };
      for (const [how, pupil] of [['by hand', hand], ['by massflytt', bulk], ['by the sync', synced], ['by the job', byJob]] as const) {
        assert.deepEqual(await snapshot(pupil.id), moved, `the class change ${how} left the pupil otherwise`);
      }
      const proposals = async (externalId: string) =>
        (
          await all<{ k: string }>(
            `SELECT op::text || ':' || coalesce("conflictCode", '') || ':' || selected::text AS k FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND "externalId" = $2 AND entity = 'CLASS_MEMBERSHIP'`,
            [run.id, externalId],
          )
        ).map((row) => row.k);
      for (const externalId of [P5, P6, P8]) assert.deepEqual(await proposals(externalId), ['MOVE:LOCAL_EDIT_SINCE_LAST_SYNC:false']);
      const byHand = await everything(hand.id);
      for (const [how, pupil] of [['by massflytt', bulk], ['by the sync', synced], ['by the job', byJob]] as const) {
        assert.deepEqual(await everything(pupil.id), byHand, `the class change ${how} left other rows than one by hand`);
      }
      // The same end by the job and by hand, on two pupils alike so far: a last day that was yesterday.
      await planned.plan(bulk.id, { kind: 'END', date: isoDay(3) }, admin);
      await dayComes(bulk.id, 1);
      await job.tick();
      await users.update(synced.id, { isActive: false }, admin);
      assert.deepEqual(await everything(bulk.id), await everything(synced.id), 'an end by the job left other rows than an end by hand');

      // A move the job makes five days late, and then a last day three days ago: the history carries the planned days,
      // which is the history's trigger reading the plan before the bookkeeping marks it done.
      await monthInTheClass(byJob.id);
      await planned.plan(byJob.id, { kind: 'MOVE', date: isoDay(3), studentGroupId: c7a.id }, admin);
      await dayComes(byJob.id, 5);
      await job.tick();
      assert.deepEqual(await snapshot(byJob.id), { active: true, class: '7A', history: '7B -30 -5; 7A -5 -', halves: 0 });
      await planned.plan(byJob.id, { kind: 'END', date: isoDay(3) }, admin);
      await dayComes(byJob.id, 3);
      const unchanged = await syncChanges();
      await job.tick();
      assert.equal(await syncChanges(), unchanged, 'the job wrote an end in the register’s name');
      assert.deepEqual(await snapshot(byJob.id), { active: false, class: '7A', history: '7B -30 -5; 7A -5 -2', halves: 0 });
      assert.deepEqual(await plannedRow(byJob.id), { done: true, createdById: admin.userId, refusedCode: null });
      // The history says no more of who made it than of a change by hand.
      assert.deepEqual(await all<{ k: string }>(`SELECT DISTINCT "source"::text AS k FROM "StudentEnrollments" WHERE "studentId" = ANY($1::uuid[])`, [[hand.id, byJob.id]]), [{ k: 'RECORDED' }]);
      // And the night after: ended by hand, as far as the register can tell.
      await users.update(hand.id, { isActive: false }, admin);
      run = await manualRun('FULL');
      const keys = (
        await all<{ k: string }>(
          `SELECT op::text || ':' || coalesce("conflictCode", '') || ':' || "localId"::text AS k FROM "Ss12000SyncChanges" WHERE "runId" = $1`,
          [run.id],
        )
      ).map((row) => row.k);
      for (const pupil of [hand, byJob]) {
        assert.ok(keys.includes(`CONFLICT:PERSON_DEACTIVATED_LOCALLY:${pupil.id}`), `the end was not held for a hand end: ${keys.join(' ')}`);
        assert.ok(!keys.includes(`REACTIVATE::${pupil.id}`), `the register proposes to bring back a pupil: ${keys.join(' ')}`);
      }
    });

    await check('(ss-m) the class history takes a plan’s day only where the plan says so, and a plan left long ago stands in nobody’s way', async () => {
      const users = new UsersService(api, {} as SupabaseAdminService, notifications);
      const today = `(now() AT TIME ZONE 'Europe/Stockholm')::date`;
      const year = await one<{ id: string }>(`SELECT id FROM "AcademicYears" WHERE "schoolId" = $1 AND "isActive"`, [school.id]);
      const newClass = async (name: string) =>
        (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 7, now()) RETURNING id`, [school.id, year.id, name])).id;
      const [a, b, c] = [await newClass('h 7A'), await newClass('h 7B'), await newClass('h 7C')];
      // The history is written by its trigger alone (SE403): the probe's owner arranges the past with the triggers off.
      const arrange = async (sql: string, values: unknown[]) => {
        await owner.query(`SET session_replication_role = replica`);
        try {
          await owner.query(sql, values);
        } finally {
          await owner.query(`RESET session_replication_role`);
        }
      };
      let made = 0;
      const pupil = async () => {
        const { id } = await one<{ id: string }>(
          `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES ($1, $2, 'Historik', 'Provelev', 'STUDENT', gen_random_uuid(), true, $3, now()) RETURNING id`,
          [school.id, `historik-${(made += 1)}@ekskolan.example`, a],
        );
        await arrange(`UPDATE "StudentEnrollments" SET "validFrom" = ${today} - 30 WHERE "studentId" = $1`, [id]);
        return id;
      };
      // As the owner, whose writes no rule of the trigger asks about: a plan as it stands when its day has passed and the job has not run.
      const plan = async (pupilId: string, kind: 'MOVE' | 'END', days: number, classId: string | null, refused = false) =>
        (
          await one<{ id: string }>(
            `INSERT INTO "PupilChanges" ("schoolId", "studentId", kind, date, "studentGroupId", "refusedAt", "refusedCode")
             VALUES ($1, $2, $3, ${today} + $4::int, $5, CASE WHEN $6::boolean THEN now() END, CASE WHEN $6::boolean THEN 'PUPIL_CHANGE_CLASS_GONE' END) RETURNING id`,
            [school.id, pupilId, kind, days, classId, refused],
          )
        ).id;
      const history = async (pupilId: string) =>
        (
          await one<{ h: string }>(
            `SELECT coalesce(string_agg(concat_ws(' ', right(g.name, 2), e."validFrom" - ${today}, coalesce((e."validTo" - ${today})::text, '-')), '; ' ORDER BY e."validFrom"), '') AS h
               FROM "StudentEnrollments" e JOIN "StudentGroups" g ON g.id = e."studentGroupId" WHERE e."studentId" = $1`,
            [pupilId],
          )
        ).h;
      const end = (pupilId: string) => users.update(pupilId, { isActive: false }, admin);
      const move = (pupilId: string, classId: string) => users.update(pupilId, { studentGroupId: classId }, admin);
      const cases: [string, (id: string) => Promise<unknown>, string][] = [
        ['a last day to come does not date an end made today', async (id) => { await plan(id, 'END', 5, null); await end(id); }, '7A -30 0'],
        ['a refused last day does not', async (id) => { await plan(id, 'END', -5, null, true); await end(id); }, '7A -30 0'],
        ['a move planned into another class does not date a change into this one', async (id) => { await plan(id, 'MOVE', -3, b); await move(id, c); }, '7A -30 0; 7C 0 -'],
        ['a refused move does not', async (id) => { await plan(id, 'MOVE', -3, b, true); await move(id, b); }, '7A -30 0; 7B 0 -'],
        ['a move to come does not', async (id) => { await plan(id, 'MOVE', 5, b); await move(id, b); }, '7A -30 0; 7B 0 -'],
        ['a last day that has passed dates the end', async (id) => { await plan(id, 'END', -3, null); await end(id); }, '7A -30 -2'],
        [
          'a class begun after the last day keeps its days',
          async (id) => {
            await move(id, c);
            await arrange(`UPDATE "StudentEnrollments" SET "validTo" = ${today} - 5 WHERE "studentId" = $1 AND "studentGroupId" = $2`, [id, a]);
            await arrange(`UPDATE "StudentEnrollments" SET "validFrom" = ${today} - 5 WHERE "studentId" = $1 AND "studentGroupId" = $2`, [id, c]);
            await plan(id, 'END', -14, null);
            await end(id);
          },
          '7A -30 -5; 7C -5 0',
        ],
        [
          'a class begun the day after the last day keeps its days',
          async (id) => {
            await move(id, c);
            await arrange(`UPDATE "StudentEnrollments" SET "validTo" = ${today} - 5 WHERE "studentId" = $1 AND "studentGroupId" = $2`, [id, a]);
            await arrange(`UPDATE "StudentEnrollments" SET "validFrom" = ${today} - 5 WHERE "studentId" = $1 AND "studentGroupId" = $2`, [id, c]);
            await plan(id, 'END', -6, null);
            await end(id);
          },
          '7A -30 -5; 7C -5 0',
        ],
        [
          'a class begun on the last day ends the day after it',
          async (id) => {
            await move(id, c);
            await arrange(`UPDATE "StudentEnrollments" SET "validTo" = ${today} - 5 WHERE "studentId" = $1 AND "studentGroupId" = $2`, [id, a]);
            await arrange(`UPDATE "StudentEnrollments" SET "validFrom" = ${today} - 5 WHERE "studentId" = $1 AND "studentGroupId" = $2`, [id, c]);
            await plan(id, 'END', -5, null);
            await end(id);
          },
          '7A -30 -5; 7C -5 -4',
        ],
      ];
      for (const [what, act, want] of cases) {
        const id = await pupil();
        await act(id);
        assert.equal(await history(id), want, what);
      }

      // The dry run of a mass change says for how many pupils a waiting plan goes, by the trigger's own rule, and writes nothing.
      const [moving, leaving, unplanned] = [await pupil(), await pupil(), await pupil()];
      await plan(moving, 'MOVE', 5, b);
      await plan(leaving, 'END', 5, null);
      const ids = [moving, leaving, unplanned];
      const dry = (changes: { studentGroupId?: string; isActive?: boolean }) => users.bulkUpdateStudents({ ids, changes, dryRun: true }, admin);
      assert.deepEqual((await dry({ studentGroupId: c })).consequences, { plannedChanges: 1 }, 'a class change takes the move and keeps the last day');
      assert.deepEqual((await dry({ isActive: false })).consequences, { plannedChanges: 2 }, 'an end takes every plan');
      const { n: still } = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "PupilChanges" WHERE "studentId" = ANY($1::uuid[]) AND "doneAt" IS NULL`, [ids]);
      assert.equal(still, 2, 'a dry run took a plan');

      // A refused move whose day is long gone: nobody writes it back to waiting, its class can still be removed, and so can the one who planned it.
      const stale = await pupil();
      const doomed = await newClass('h 7D');
      const row = await plan(stale, 'MOVE', -5, doomed, true);
      await assert.rejects(
        api.withRls(admin, (tx) => tx.pupilChange.update({ where: { id: row }, data: { refusedAt: null, refusedCode: null } })),
        // A CHECK violation reaches the caller with the database's sentence under the adapter's cause.
        (error: { message?: string; meta?: { driverAdapterError?: { cause?: { originalMessage?: string } } } }) =>
          `${error.meta?.driverAdapterError?.cause?.originalMessage ?? ''} ${error.message ?? ''}`.includes('PUPIL_CHANGE_DATE_HAS_PASSED'),
        'a row with a passed day was put back to waiting',
      );
      const { id: planner } = await one<{ id: string }>(
        `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "updatedAt") VALUES ($1, $2, 'Planerar', 'Lärare', 'TEACHER', gen_random_uuid(), true, now()) RETURNING id`,
        [school.id, 'planerar@ekskolan.example'],
      );
      await owner.query(`UPDATE "PupilChanges" SET "createdById" = $2 WHERE id = $1`, [row, planner]);
      await api.withRls(admin, (tx) => tx.studentGroup.delete({ where: { id: doomed } }));
      await api.withRls(admin, (tx) => tx.user.delete({ where: { id: planner } }));
      assert.deepEqual(await one(`SELECT "studentGroupId", "createdById" FROM "PupilChanges" WHERE id = $1`, [row]), { studentGroupId: null, createdById: null });
    });

    await check('(ss-n) a massflytt from a day is planned for all or for none, says who is there already and keeps what they have, and the job makes it', async () => {
      const planned = new PupilChangesService(api, notifications);
      const job = new PupilChangesJob(api, undefined, undefined, notifications);
      const year = await one<{ id: string }>(`SELECT id FROM "AcademicYears" WHERE "schoolId" = $1 AND "isActive"`, [school.id]);
      const newClass = async (name: string) =>
        (await one<{ id: string }>(`INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, "gradeLevel", "updatedAt") VALUES ($1, $2, $3, 7, now()) RETURNING id`, [school.id, year.id, name])).id;
      const [a, b, c] = [await newClass('m 7A'), await newClass('m 7B'), await newClass('m 7C')];
      let made = 0;
      const pupil = async (classId: string | null) =>
        (
          await one<{ id: string }>(
            `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt") VALUES ($1, $2, 'Massa', 'Provelev', 'STUDENT', gen_random_uuid(), true, $3, now()) RETURNING id`,
            [school.id, `massflytt-${(made += 1)}@ekskolan.example`, classId],
          )
        ).id;
      const [plain, replacing, there, classless] = [await pupil(a), await pupil(a), await pupil(b), await pupil(null)];
      // Days of the school's time zone, as the rows are read below (isoDay is the UTC day, a day behind for an hour or two).
      const inDays = async (days: number) => (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date + $1::int)::text AS d`, [days])).d;
      const [soon, later] = [await inDays(3), await inDays(9)];
      await planned.plan(replacing, { kind: 'MOVE', date: later, studentGroupId: c }, admin);
      await planned.plan(there, { kind: 'MOVE', date: later, studentGroupId: c }, admin);
      const waitingNow = async () =>
        (
          await all<{ k: string }>(
            `SELECT concat_ws(' ', "studentId", right(g.name, 2), date - (now() AT TIME ZONE 'Europe/Stockholm')::date) AS k
               FROM "PupilChanges" p JOIN "StudentGroups" g ON g.id = p."studentGroupId" WHERE p."studentId" = ANY($1::uuid[]) AND p."doneAt" IS NULL ORDER BY 1`,
            [[plain, replacing, there, classless]],
          )
        ).map((row) => row.k);
      const before = await waitingNow();
      const move = (ids: string[], dryRun: boolean) => planned.planMoves({ ids, studentGroupId: b, date: soon, dryRun }, admin);

      // One pupil the rules say no to: the answer names them, and nothing is written for the others either.
      const refused = await move([plain, replacing, there, classless], false);
      assert.equal(refused.applied, false);
      assert.deepEqual(refused.refused.map((row) => [row.id, row.code]), [[classless, 'PUPIL_CHANGE_NEEDS_A_CLASS_NOW']]);
      assert.deepEqual(await waitingNow(), before, 'a refused massflytt wrote a plan');

      const dry = await move([plain, replacing, there], true);
      assert.deepEqual(dry.consequences, { plannedChanges: 1, alreadyThere: 1, keptChanges: 1 });
      assert.deepEqual(await waitingNow(), before, 'a dry run wrote a plan');

      const done = await move([plain, replacing, there], false);
      assert.equal(done.applied, true);
      assert.deepEqual(done.consequences, { plannedChanges: 1, alreadyThere: 1, keptChanges: 1 });
      assert.deepEqual(await waitingNow(), [`${plain} 7B 3`, `${replacing} 7B 3`, `${there} 7C 9`].sort());

      await owner.query(`UPDATE "PupilChanges" SET date = (now() AT TIME ZONE 'Europe/Stockholm')::date WHERE "studentId" = ANY($1::uuid[]) AND "doneAt" IS NULL`, [[plain, replacing]]);
      await job.tick();
      const homes = await all<{ id: string; c: string | null }>(`SELECT id, "studentGroupId" AS c FROM "Users" WHERE id = ANY($1::uuid[])`, [[plain, replacing, there]]);
      assert.deepEqual(new Map(homes.map((row) => [row.id, row.c])), new Map([[plain, b], [replacing, b], [there, b]]));
      assert.deepEqual(await waitingNow(), [`${there} 7C 9`], 'the move of the pupil who was there already did not stay');
    });

    await check('(ss-o) pupils ended with their last day at school stay ended through the next night, and more of them than its brake hold nothing back', async () => {
      const users = new UsersService(api, {} as SupabaseAdminService, notifications);
      const source = await one<{ id: string }>(`SELECT id FROM "Ss12000Sources" WHERE "schoolId" = $1`, [school.id]);
      const leavers = Array.from({ length: AUTO_BRAKE.floor + 7 }, (_, i) => `bbbbbbbb-5500-4000-8000-0000000001${String(i).padStart(2, '0')}`);
      const staying = 'bbbbbbbb-5500-4000-8000-000000000199';
      const listed = (id: string, first: string) =>
        s1Pupil(id, first, 'Provelev', `${id.slice(-3)}.d5@ekskolan.example`, ORG, { modified: new Date().toISOString() });
      provider.world.persons.push(...leavers.map((id, i) => listed(id, `Slutar${i}`)), listed(staying, 'Stannar'));
      let run = await manualRun('FULL');
      await sync.apply(admin, run.id, { basisHash: run.basisHash });
      const ids: string[] = [];
      for (const id of leavers) ids.push((await userByExt(id)).id);

      // Added to Rastra a while ago, and ended with a last day since then, as the step after an activation does it.
      await owner.query(`UPDATE "Users" SET "createdAt" = now() - interval '60 days' WHERE id = ANY($1::uuid[])`, [ids]);
      const leftOn = (await one<{ d: string }>(`SELECT ((now() AT TIME ZONE 'Europe/Stockholm')::date - 14)::text AS d`)).d;
      const ended = await users.bulkUpdateStudents({ ids, changes: { isActive: false, leftOn }, dryRun: false }, admin);
      assert.deepEqual([ended.applied, ended.done.length, ended.refused], [true, ids.length, []]);
      const periods = await all<{ d: string }>(
        `SELECT DISTINCT (("startsAt" AT TIME ZONE 'Europe/Stockholm')::date - 1)::text AS d FROM "UserDeactivations" WHERE "userId" = ANY($1::uuid[]) AND "endsAt" IS NULL`,
        [ids],
      );
      assert.deepEqual(periods, [{ d: leftOn }], 'the periods do not end the last day at school');

      // The register keeps listing them, and renames a pupil who stays.
      provider.world.persons[provider.world.persons.length - 1] = listed(staying, 'Kvar');
      await sources.patchSchedule(admin, { scheduleEnabled: true, scheduleAutoApply: true });
      assert.ok(await sync.startScheduledRun(source.id, school.id, true), 'the scheduled run did not start');
      run = await latestRun();
      assert.equal(run.autoApplied, true, `the night applied nothing (${run.status} ${run.statusCode ?? ''})`);
      assert.equal((await userByExt(staying)).firstName, 'Kvar', 'the rename beside the ended pupils was not applied');

      const rows = await all<{ k: string; id: string }>(
        `SELECT entity::text || ':' || op::text || ':' || coalesce("conflictCode", '') AS k, "localId" AS id FROM "Ss12000SyncChanges" WHERE "runId" = $1 AND "localId" = ANY($2::uuid[])`,
        [run.id, ids],
      );
      assert.deepEqual([...new Set(rows.map((row) => row.k))], ['PERSON:CONFLICT:PERSON_DEACTIVATED_LOCALLY'], 'the night proposed something else for an ended pupil');
      assert.equal(rows.length, ids.length);
      const active = await one<{ n: number }>(`SELECT count(*)::int AS n FROM "Users" WHERE id = ANY($1::uuid[]) AND "isActive"`, [ids]);
      assert.equal(active.n, 0, 'the night made an ended pupil active again');
    });

    await check('(ss-h) no credential in any row but the sealed one, and none in a log line', async () => {
      const hits = await all<{ t: string }>(
        `SELECT 'runs' AS t FROM "Ss12000SyncRuns" WHERE "schoolId" = $1 AND (counts::text || errors::text) LIKE '%' || $2 || '%'
         UNION ALL SELECT 'changes' FROM "Ss12000SyncChanges" WHERE "schoolId" = $1 AND (coalesce("before"::text, '') || coalesce("after"::text, '')) LIKE '%' || $2 || '%'
         UNION ALL SELECT 'sources' FROM "Ss12000Sources" s WHERE "schoolId" = $1 AND row_to_json(s)::text LIKE '%' || $2 || '%'`,
        [school.id, SECRET],
      );
      assert.deepEqual(hits, []);
      assert.ok(lines.length > 0, 'no log line was captured, so nothing was proved');
      assert.ok(!lines.some((line) => line.includes(SECRET)), 'a log line carried the credential');
      assert.ok(!lines.some((line) => /ella\.ek@|Ella|Elin/.test(line)), 'a log line carried a name or an email');
    });
  } finally {
    Logger.overrideLogger(new ConsoleLogger());
    await provider.stop();
    await sweepSs12000School(owner, marker);
  }
}
