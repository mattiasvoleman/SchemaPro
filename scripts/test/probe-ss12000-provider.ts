/**
 * The adapter probe's checks for the SS12000 v2.0 provider (20261014120000,
 * 20261014130000), against real Postgres as CI runs it and a local TLS mock
 * webhook receiver (never a real consumer): S1-shaped answers under the
 * service principal of a key's school and key, with no absence text and no
 * HR figure (sp-a); meta.modified moved by the statement triggers on an
 * emitted change and not by any other (sp-b); a deactivation buried and
 * served by /deletedEntities (sp-c); a subscription made with the key's
 * sealed signing secret, a committed change delivered once, signed, through
 * the xid watermark, and nothing for a revoked key (sp-d); another key's
 * subscription invisible (sp-e); a teacher's deactivation buries their
 * Duty and moves their activities, countsTowardTimplan moves an Activity,
 * an HR-only edit without the Fas 3 opt-in moves no Duty, and the helpers
 * that read across schools are no API role's to call (sp-f,
 * 20261014140000); a changing post is a Duty per stretch only while the
 * school shares, the database and the gateway derive the same ids from what
 * a Duty shows, and a stretch that ends is buried (sp-g, 20261104090000); a
 * key without duties.read sees nothing a period adds, moves or takes away
 * (sp-h); and a change committed while an older transaction is open is told
 * once that one has ended (sp-i), and one committed by the transaction the
 * horizon stands at is told once, by the next tick (sp-j). In a school of its own (slug
 * <marker>-ss12000-provider), swept whole before and after. A step that looks
 * at what one tick tells waits for the horizon first (xid-horizon.ts).
 *
 * Imported by prisma-adapter-probe.ts, which hands in its `check`.
 */
import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { ConsoleLogger, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Client } from 'pg';
import { Role } from '../../src/auth/enums/role.enum';
import type { AuthenticatedUser } from '../../src/auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../src/database/prisma.service';
import { IntegrationKeysController } from '../../src/integration/integration.controller';
import type { ClientOptions } from '../../src/integration/ss12000-sync/client';
import { Ss12000Outbound, Ss12000Secrets } from '../../src/integration/ss12000-sync/ss12000-sync.providers';
import { dutyStretchId, SCHEMAPRO_SS12000_NAMESPACE, uuidV3 } from '../../src/integration/ss12000-v2/ids';
import { verifySignature } from '../../src/integration/ss12000-v2/signing';
import type { Scope } from '../../src/integration/ss12000-v2/scopes';
import { Ss12000V2Service, type V2Caller } from '../../src/integration/ss12000-v2/ss12000-v2.service';
import { Ss12000SubscriptionsService } from '../../src/integration/ss12000-v2/subscriptions.service';
import { Ss12000WebhookDeliveryService } from '../../src/integration/ss12000-v2/webhook-delivery.service';
import { checkSchema } from '../../test/utils/s1-contract';
import { makeTestTls } from '../../test/utils/test-tls';
import { horizonPassed, tickWentWell } from './xid-horizon';

type Check = (label: string, body: () => Promise<void>) => Promise<void>;

const ABSENCE = 'probe: Karin är sjuk i influensa';
const V2_SCOPES: Scope[] = [
  'organisations.read', 'persons.read', 'responsibles.read', 'groups.read', 'duties.read', 'activities.read',
  'calendarEvents.read', 'rooms.read', 'syllabuses.read', 'subscriptions.write',
];

export function ss12000ProviderSlug(marker: string): string {
  return `${marker}-ss12000-provider`;
}

export async function sweepSs12000ProviderSchool(owner: Client, marker: string): Promise<void> {
  await owner.query(`DELETE FROM "Schools" WHERE slug = $1`, [ss12000ProviderSlug(marker)]);
}

class ProbeOutbound extends Ss12000Outbound {
  constructor(private readonly ca: string) {
    super();
  }
  override clientOptions(): ClientOptions {
    return { policy: { allowLoopback: true, ca: this.ca } };
  }
}

export async function ss12000ProviderChecks(owner: Client, api: PrismaService, marker: string, check: Check): Promise<void> {
  await sweepSs12000ProviderSchool(owner, marker);
  const one = async <T extends object>(sql: string, params: unknown[] = []): Promise<T> => (await owner.query<T>(sql, params)).rows[0]!;
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  // The database's clock, never this process's: `after` is compared with the instant the triggers stamp a tombstone with (now(), the database's own),
  // and a host whose clock runs ahead of the container's by more than the pause between the two (15 ms) made a tombstone look older than `before`
  // (seen in (sp-c) on 2026-11-30, when the docker clock ran behind).
  const dbNow = async (): Promise<string> => (await owner.query<{ t: Date }>(`SELECT clock_timestamp() AS t`)).rows[0]!.t.toISOString();

  const school = await one<{ id: string }>(
    `INSERT INTO "Schools" (name, slug, timezone, "updatedAt") VALUES ($1, $2, 'Europe/Stockholm', now()) RETURNING id`,
    [`${marker} ss12000 provider`, ss12000ProviderSlug(marker)],
  );
  const year = await one<{ id: string }>(
    `INSERT INTO "AcademicYears" ("schoolId", name, "startDate", "endDate", "isActive", "gradeNumbering", "updatedAt")
     VALUES ($1, $2, $3::date, $4::date, true, 'NIOARIG', now()) RETURNING id`,
    [school.id, `${marker} provider`, day(-60), day(240)],
  );
  const group = await one<{ id: string }>(
    `INSERT INTO "StudentGroups" ("schoolId", "academicYearId", name, kind, "gradeLevel", "updatedAt") VALUES ($1, $2, '7A', 'CLASS', 7, now()) RETURNING id`,
    [school.id, year.id],
  );
  const person = (role: string, email: string, first: string, last: string, groupId: string | null = null) =>
    one<{ id: string; authId: string }>(
      `INSERT INTO "Users" ("schoolId", email, "firstName", "lastName", role, "authId", "isActive", "studentGroupId", "updatedAt")
       VALUES ($1, $2, $3, $4, $5::"UserRole", gen_random_uuid(), true, $6, now()) RETURNING id, "authId"`,
      [school.id, email, first, last, role, groupId],
    );
  const adminRow = await person('SCHOOL_ADMIN', `${marker}-sp-admin@example.invalid`, 'Probe', 'Admin');
  const teacher = await person('TEACHER', `${marker}-sp-teacher@example.invalid`, 'Tove', 'Lärare');
  const pupil = await person('STUDENT', `${marker}-sp-pupil@example.invalid`, 'Palle', 'Girgensohn', group.id);
  const leaver = await person('STUDENT', `${marker}-sp-leaver@example.invalid`, 'Per', 'Slutar', group.id);
  const admin: AuthenticatedUser = { authId: adminRow.authId, userId: adminRow.id, schoolId: school.id, role: Role.SCHOOL_ADMIN, adminProfile: 'FULL' };
  const room = await one<{ id: string }>(`INSERT INTO "Rooms" ("schoolId", name, capacity, "updatedAt") VALUES ($1, 'Sal 1', 30, now()) RETURNING id`, [school.id]);
  const subject = await one<{ id: string }>(`INSERT INTO "Subjects" ("schoolId", name, "updatedAt") VALUES ($1, 'Matematik', now()) RETURNING id`, [school.id]);
  const post = await one<{ id: string }>(
    `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "reductionPercent", note, "updatedAt")
     VALUES ($1, $2, $3, 80, 20, 'probe: nedsättning för facklig tid', now()) RETURNING id`,
    [school.id, teacher.id, year.id],
  );
  const master = await one<{ id: string }>(
    `INSERT INTO "MasterLessons" ("schoolId", "academicYearId", "subjectId", "studentGroupId", "teacherId", "roomId", "dayOfWeek", "startTime", "endTime", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, 1, '08:00', '09:00', now()) RETURNING id`,
    [school.id, year.id, subject.id, group.id, teacher.id, room.id],
  );
  const startsAt = new Date(`${day(3)}T07:00:00.000Z`);
  const lesson = await one<{ id: string }>(
    `INSERT INTO "CalendarLessons" ("schoolId", "masterLessonId", "subjectId", "studentGroupId", "roomId", date, "startsAt", "endsAt", status, note, "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, 'CANCELLED', $9, now()) RETURNING id`,
    [school.id, master.id, subject.id, group.id, room.id, day(3), startsAt, new Date(startsAt.getTime() + 3_600_000), ABSENCE],
  );
  await owner.query(`INSERT INTO "CalendarLessonTeachers" ("schoolId", "calendarLessonId", "teacherId", role) VALUES ($1, $2, $3, 'LEAD')`, [school.id, lesson.id, teacher.id]);
  const key = await one<{ id: string }>(
    `INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash", scopes) VALUES ($1, 'probe v2', $2, $3::text[]) RETURNING id`,
    [school.id, `${marker}-sp-key`.padEnd(64, '0').slice(0, 64), V2_SCOPES],
  );
  const otherKey = await one<{ id: string }>(
    `INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash", scopes) VALUES ($1, 'probe v2 other', $2, '{rooms.read,subscriptions.write}') RETURNING id`,
    [school.id, `${marker}-sp-key2`.padEnd(64, '1').slice(0, 64)],
  );
  const caller: V2Caller = { schoolId: school.id, keyId: key.id, scopes: new Set(V2_SCOPES) };
  const other: V2Caller = { schoolId: school.id, keyId: otherKey.id, scopes: new Set(['rooms.read', 'subscriptions.write'] as Scope[]) };

  const tls = makeTestTls();
  const received: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
  const receiver: Server = createServer({ key: tls.serverKey, cert: tls.serverCert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const target = `https://127.0.0.1:${(receiver.address() as AddressInfo).port}/ss12000/notices`;

  const lines: string[] = [];
  Logger.overrideLogger({
    log: (m: unknown) => void lines.push(String(m)),
    warn: (m: unknown) => void lines.push(String(m)),
    error: (m: unknown) => void lines.push(String(m)),
    debug: (m: unknown) => void lines.push(String(m)),
    verbose: (m: unknown) => void lines.push(String(m)),
  });
  const config = { get: () => ({ secretsKey: Buffer.alloc(32, 6), background: false, allowInsecureLocal: true }) } as unknown as ConfigService;
  const secrets = new Ss12000Secrets(config);
  const outbound = new ProbeOutbound(tls.ca);
  const provider = new Ss12000V2Service(api);
  const subscriptions = new Ss12000SubscriptionsService(api, outbound);
  const delivery = new Ss12000WebhookDeliveryService(api, outbound, secrets);
  const keys = new IntegrationKeysController(api, secrets);
  /** A tick that tells what is committed: the horizon is past it, and what it does not tell it was not to tell. */
  const tick = async () => {
    await horizonPassed(owner);
    const from = lines.length;
    await delivery.tick();
    await tickWentWell(owner, school.id, lines.slice(from));
  };
  const window = { 'startTime.onOrAfter': `${day(-1)}T00:00:00Z`, 'startTime.onOrBefore': `${day(30)}T00:00:00Z` };

  try {
    await check('(sp-a) v2.0 answers S1-shaped under the key\'s school and key, with no absence text and no HR figure', async () => {
      const cases: Array<[string, unknown]> = [
        ['Organisations', await provider.listOrganisations(caller, {})],
        ['PersonsExpanded', await provider.listPersons(caller, { expand: ['duties', 'groupMemberships'] })],
        ['GroupsExpanded', await provider.listGroups(caller, { expand: 'assignmentRoles' })],
        ['Duties', await provider.listDuties(caller, { expand: 'person' })],
        ['Activities', await provider.listActivities(caller, { expand: ['teachers', 'groups'] })],
        ['CalendarEvents', await provider.listCalendarEvents(caller, { ...window, expand: 'activity' })],
        ['Rooms', await provider.listRooms(caller, {})],
        ['DeletedEntities', await provider.deletedEntities(caller, {})],
      ];
      for (const [schema, body] of cases) assert.deepEqual(checkSchema(body, schema), [], `${schema} is not S1-shaped`);
      const text = JSON.stringify(cases);
      assert.ok(!text.includes(ABSENCE), 'a lesson note left through v2');
      assert.ok(!text.includes('nedsättning') && !text.includes('reductionPercent') && !text.includes('dutyPercent'), 'an HR figure left through v2');
      const events = cases[5]![1] as { data: Array<{ id: string; cancelled: boolean; activity: { id: string } }> };
      assert.deepEqual(events.data.map((event) => [event.id, event.cancelled, event.activity.id]), [[lesson.id, true, master.id]]);
      const duties = cases[3]![1] as { data: Array<{ id: string }> };
      assert.deepEqual(duties.data.map((duty) => duty.id), [post.id]);
    });

    await check('(sp-b) meta.modified moves with an emitted change, by the statement triggers, and not with any other', async () => {
      const groupMeta = async () => ((await provider.getGroup(caller, group.id, {}))['meta'] as { modified: string }).modified;
      const personMeta = async () => ((await provider.getPerson(caller, pupil.id, {}))['meta'] as { modified: string }).modified;
      const dutyMeta = async () => ((await provider.getDuty(caller, post.id, {}))['meta'] as { modified: string }).modified;
      const [g0, p0, d0] = [await groupMeta(), await personMeta(), await dutyMeta()];
      await new Promise((resolve) => setTimeout(resolve, 15));
      await owner.query(`UPDATE "Users" SET phone = '070-0000000', "invitedAt" = now() WHERE id = $1`, [pupil.id]);
      await owner.query(`UPDATE "TeacherEmployments" SET "reductionPercent" = 10, note = 'probe: ny nedsättning' WHERE id = $1`, [post.id]);
      assert.equal(await personMeta(), p0, 'a phone or an invitation moved a Person\'s meta.modified');
      assert.equal(await dutyMeta(), d0, 'a nedsättning moved a Duty\'s meta.modified');
      await owner.query(`UPDATE "StudentGroups" SET name = '7A Ek' WHERE id = $1`, [group.id]);
      const g1 = await groupMeta();
      assert.ok(g1 > g0, `a rename did not move the group (${g0} -> ${g1})`);
      // A class move: the pupil's enrolments and the class's memberships.
      await owner.query(`UPDATE "StudentGroups" SET "gradeLevel" = 8 WHERE id = $1`, [group.id]);
      const after = await provider.listGroups(caller, { 'meta.modified.after': g1 });
      assert.deepEqual(after.data.map((row) => row.id), [group.id]);
      assert.ok(String(after.data[0]!['displayName']) === '7A Ek');
    });

    await check('(sp-c) a deactivation is buried and served by /deletedEntities, the person is gone from /persons, and only the triggers write either table', async () => {
      const before = await dbNow();
      await new Promise((resolve) => setTimeout(resolve, 15));
      await owner.query(`UPDATE "Users" SET "isActive" = false WHERE id = $1`, [leaver.id]);
      const deleted = await provider.deletedEntities(caller, { after: before, entities: 'Person' });
      assert.deepEqual(deleted.data, { persons: [leaver.id] });
      const persons = await provider.listPersons(caller, {});
      assert.ok(!persons.data.some((row) => row.id === leaver.id), 'a deactivated person is still served');
      // Only the triggers write them — not even the owner, and nobody truncates them.
      const refused = async (sql: string, params: unknown[]) => {
        try {
          await owner.query(sql, params);
        } catch (error) {
          return (error as { code?: string }).code;
        }
        return 'written';
      };
      assert.equal(await refused(`INSERT INTO "Ss12000Tombstones" ("schoolId", resource, "emittedId") VALUES ($1, 'Person', gen_random_uuid())`, [school.id]), 'SV403');
      assert.equal(await refused(`UPDATE "Ss12000EntityVersions" SET "modifiedAt" = now() WHERE "schoolId" = $1`, [school.id]), 'SV403');
      assert.equal(await refused(`TRUNCATE "Ss12000EntityVersions"`, []), 'SV403');
    });

    await check('(sp-d) a subscription needs the sealed secret; a committed change is delivered once, signed; a revoked key gets nothing', async () => {
      await assert.rejects(
        subscriptions.create(caller, { name: 'probe', target, resourceTypes: [{ resource: 'Room' }] }),
        (error: { code?: string }) => error.code === 'WEBHOOK_SECRET_MISSING',
      );
      const made = await keys.webhookSecret(key.id, admin);
      assert.match(made.secret, /^whsec_/);
      const sealed = await one<{ ciphertext: Buffer }>(`SELECT ciphertext FROM "IntegrationKeyWebhookSecrets" WHERE "keyId" = $1`, [key.id]);
      assert.ok(!sealed.ciphertext.toString('utf8').includes(made.secret), 'the signing secret was stored in plaintext');
      // Its watermark is the horizon now: past every change made above, so that the first notice is of the one below.
      await horizonPassed(owner);
      const subscription = await subscriptions.create(caller, { name: 'probe', target, resourceTypes: [{ resource: 'Room' }, { resource: 'Person' }] });
      assert.equal(checkSchema(subscription, 'Subscription').length, 0);
      // Committed after the subscription: below the next horizon.
      await owner.query(`UPDATE "Rooms" SET name = 'Sal 1 (renoverad)' WHERE id = $1`, [room.id]);
      await tick();
      assert.equal(received.length, 1, `${received.length} notices for one change`);
      const notice = received[0]!;
      assert.deepEqual(JSON.parse(notice.body), { modifiedEntites: ['Room'], deletedEntities: false });
      assert.ok(verifySignature(String(notice.headers['x-schemapro-signature']), made.secret, Number(notice.headers['x-schemapro-timestamp']), notice.body));
      const settled = await one<{ outcome: string; httpStatus: number }>(
        `SELECT outcome, "httpStatus" FROM "Ss12000SubscriptionDeliveries" WHERE "subscriptionId" = $1`,
        [subscription.id],
      );
      assert.deepEqual(settled, { outcome: 'DELIVERED', httpStatus: 200 });
      await tick();
      assert.equal(received.length, 1, 'the watermark did not move: the same change was notified twice');
      await owner.query(`UPDATE "IntegrationApiKeys" SET "revokedAt" = now() WHERE id = $1`, [key.id]);
      await owner.query(`UPDATE "Rooms" SET capacity = 31 WHERE id = $1`, [room.id]);
      await tick();
      assert.equal(received.length, 1, 'a revoked key\'s subscription was notified');
      await owner.query(`UPDATE "IntegrationApiKeys" SET "revokedAt" = NULL WHERE id = $1`, [key.id]);
      assert.ok(!lines.join('\n').includes(made.secret), 'the signing secret reached a log line');
    });

    await check('(sp-e) a key sees its own subscriptions only', async () => {
      const mine = await subscriptions.list(caller, {});
      assert.equal(mine.data.length, 1);
      const theirs = await subscriptions.list(other, {});
      assert.equal(theirs.data.length, 0);
      await assert.rejects(subscriptions.get(other, mine.data[0]!.id), (error: { status?: number }) => error.status === 404);
      await subscriptions.end(caller, mine.data[0]!.id);
      const ended = await one<{ endedAt: Date | null }>(`SELECT "endedAt" FROM "Ss12000Subscriptions" WHERE id = $1`, [mine.data[0]!.id]);
      assert.ok(ended.endedAt instanceof Date, 'DELETE removed the row instead of ending it');
    });

    await check('(sp-i) a change committed while an older transaction is open is told once that one has ended, and is not lost', async () => {
      const subscription = await subscriptions.create(caller, { name: 'probe sp-i', target, resourceTypes: [{ resource: 'Room' }] });
      await tick();
      const before = received.length;
      let opened!: () => void;
      let release!: () => void;
      const isOpen = new Promise<void>((resolve) => (opened = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      const older = api.withRls(admin, async (tx) => {
        await tx.$queryRaw`SELECT pg_current_xact_id()::text AS xid`;
        opened();
        await released;
      });
      try {
        await Promise.race([isOpen, older]);
        await owner.query(`UPDATE "Rooms" SET name = 'Sal 1 (en äldre transaktion är öppen)' WHERE id = $1`, [room.id]);
        await delivery.tick();
        assert.equal(received.length, before, 'a change above the horizon was told: a transaction that commits after the tick could be skipped');
        // And a probe that waits for the horizon in vain says who holds it.
        await assert.rejects(horizonPassed(owner, 200), /has id \d+ since .*pg_current_xact_id/);
      } finally {
        release();
        await older;
      }
      await tick();
      assert.equal(received.length, before + 1, 'a change committed while an older transaction was open was never told');
      assert.deepEqual(JSON.parse(received.at(-1)!.body), { modifiedEntites: ['Room'], deletedEntities: false });
      await tick();
      assert.equal(received.length, before + 1, 'the same change was told twice');
      await subscriptions.end(caller, subscription.id);
    });

    await check('(sp-j) a change committed by the transaction the horizon stands at is not told by the tick that read the horizon, and is told once by the next', async () => {
      // The horizon is the id of the oldest transaction still open, and a change that carries that very id is not below it. Here the tick reads the horizon while that transaction is
      // open, waits for the subscriptions' table (the gate holds it), and reads the rows once the transaction has committed: with `<=` it would tell the change, and its watermark
      // (the horizon) would take the change in again at the next tick, a notice twice. No other order of the two reads can be forced from outside.
      const subscription = await subscriptions.create(caller, { name: 'probe sp-j', target, resourceTypes: [{ resource: 'Room' }] });
      await tick();
      const before = received.length;
      const writer = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      const gate = new Client({ connectionString: process.env['PROBE_OWNER_URL'] });
      await Promise.all([writer.connect(), gate.connect()]);
      try {
        await writer.query('BEGIN');
        await writer.query(`UPDATE "Rooms" SET name = 'Sal 1 (på horisonten)' WHERE id = $1`, [room.id]);
        await gate.query('BEGIN');
        await gate.query('LOCK TABLE "Ss12000Subscriptions" IN ACCESS EXCLUSIVE MODE');
        const ticking = delivery.tick();
        // Only the tick can wait for a lock here; the delivery's statement gives up after 5 s (withDeliveryService).
        const queued = async () =>
          Number(
            (await owner.query<{ n: string }>(`SELECT count(*)::text AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)).rows[0]!.n,
          );
        const end = Date.now() + 4_000;
        while (Date.now() < end && (await queued()) === 0) await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok((await queued()) > 0, 'the tick never waited for the subscriptions: the check below would prove nothing');
        await writer.query('COMMIT');
        await gate.query('COMMIT');
        await ticking;
      } finally {
        await writer.query('ROLLBACK').catch(() => undefined);
        await gate.query('ROLLBACK').catch(() => undefined);
        await Promise.all([writer.end(), gate.end()]);
      }
      assert.equal(received.length, before, 'a change with the horizon\'s own id was told: it is not below the horizon');
      await tick();
      assert.equal(received.length, before + 1, 'a change committed at the horizon was never told');
      assert.deepEqual(JSON.parse(received.at(-1)!.body), { modifiedEntites: ['Room'], deletedEntities: false });
      await tick();
      assert.equal(received.length, before + 1, 'the change at the horizon was told twice');
      await subscriptions.end(caller, subscription.id);
    });

    await check('(sp-f) the record follows what is emitted: a deactivated teacher\'s Duty, activityType, and no HR side channel', async () => {
      const metaOf = async (read: () => Promise<Record<string, unknown>>) => ((await read())['meta'] as { modified: string }).modified;
      const dutyMeta = () => metaOf(() => provider.getDuty(caller, post.id, {}));
      const activityMeta = () => metaOf(() => provider.getActivity(caller, master.id, {}));
      const pause = () => new Promise((resolve) => setTimeout(resolve, 15));

      // HR-only, without shareEmploymentWithIntegrations: the Duty does not move.
      const d0 = await dutyMeta();
      await pause();
      await owner.query(`UPDATE "TeacherEmployments" SET "employmentPercent" = 60, "updatedAt" = now() WHERE id = $1`, [post.id]);
      assert.equal(await dutyMeta(), d0, 'an employmentPercent change moved the Duty while the school shares no HR figure');

      // countsTowardTimplan flips activityType: the Activity moves.
      const a0 = await activityMeta();
      const type0 = (await provider.getActivity(caller, master.id, {}))['activityType'];
      await pause();
      await owner.query(`UPDATE "Subjects" SET "countsTowardTimplan" = NOT "countsTowardTimplan" WHERE id = $1`, [subject.id]);
      const type1 = (await provider.getActivity(caller, master.id, {}))['activityType'];
      assert.notEqual(type1, type0, 'the fixture did not flip activityType');
      const a1 = await activityMeta();
      assert.ok(a1 > a0, `activityType ${String(type0)} -> ${String(type1)} did not move the Activity (${a0} -> ${a1})`);
      await owner.query(`UPDATE "Subjects" SET "countsTowardTimplan" = NOT "countsTowardTimplan" WHERE id = $1`, [subject.id]);

      // The teacher leaves: their Duty is buried and the activity naming them moves.
      const before = await dbNow();
      const a2 = await activityMeta();
      await pause();
      await owner.query(`UPDATE "Users" SET "isActive" = false WHERE id = $1`, [teacher.id]);
      const gone = await provider.deletedEntities(caller, { after: before, entities: ['Person', 'Duty'] });
      assert.deepEqual(gone.data, { persons: [teacher.id], duties: [post.id] });
      assert.ok((await activityMeta()) > a2, 'the activity naming the deactivated teacher did not move');
      // Back again: no longer deleted, and the Duty is served.
      await owner.query(`UPDATE "Users" SET "isActive" = true WHERE id = $1`, [teacher.id]);
      const back = await provider.deletedEntities(caller, { after: before, entities: 'Duty' });
      assert.deepEqual(back.data, { duties: [] });
      assert.deepEqual((await provider.listDuties(caller, {})).data.map((duty) => duty.id), [post.id]);

      // No API role calls the helpers that read across schools.
      for (const sql of [
        `SELECT app.ss12000_duty_id($1::uuid, $2::uuid, $3::uuid)`,
        `SELECT app.ss12000_active_year($1::uuid), $2::uuid, $3::uuid`,
        `SELECT app.ss12000_year_is_emitted($3::uuid), $1::uuid, $2::uuid`,
      ]) {
        await owner.query('BEGIN');
        try {
          await owner.query('SET LOCAL ROLE app_authenticated');
          await assert.rejects(owner.query(sql, [school.id, teacher.id, year.id]), (error: { code?: string }) => error.code === '42501', sql);
        } finally {
          await owner.query('ROLLBACK');
        }
      }
    });

    await check('(sp-g) a changing post is a Duty per stretch while the school shares; the database derives the gateway’s ids, and buries what ends', async () => {
      const pause = () => new Promise((resolve) => setTimeout(resolve, 15));
      const listed = async () => (await provider.listDuties(caller, { sortkey: 'StartDateAsc' })).data as Array<Record<string, unknown>>;
      const splitIds = async () =>
        ((await one<{ ids: string[] }>(`SELECT app.ss12000_split_duty_ids($1::uuid)::text[] AS ids`, [post.id])).ids ?? []).sort();
      const period = (from: string, to: string | null, percent: number) =>
        one<{ id: string }>(
          `INSERT INTO "TeacherEmploymentPeriods" ("schoolId", "employmentId", "userId", "academicYearId", "validFrom", "validTo", "employmentPercent", "updatedAt")
           VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, now()) RETURNING id`,
          [school.id, post.id, teacher.id, year.id, from, to, percent],
        );

      // Without the opt-in a period is HR data: no split, and the post's Duty does not move.
      const d0 = ((await provider.getDuty(caller, post.id, {}))['meta'] as { modified: string }).modified;
      await pause();
      const spring = await period(day(30), null, 50);
      assert.deepEqual((await listed()).map((duty) => duty['id']), [post.id]);
      assert.equal(((await provider.getDuty(caller, post.id, {}))['meta'] as { modified: string }).modified, d0, 'a period moved the Duty while the school shares nothing');
      assert.deepEqual(await splitIds(), []);

      // The opt-in: the post is two Duties, each with its grad and dates, and the database names the same ids:
      // the post's, and the spring's from the post's key, the post and its first day.
      await owner.query(`INSERT INTO "StaffingPolicies" ("schoolId", "shareEmploymentWithIntegrations", "updatedAt") VALUES ($1, true, now())`, [school.id]);
      const stretchKeyOf = async (id: string) =>
        (await one<{ key: string }>(`SELECT "ss12000StretchKey"::text AS key FROM "TeacherEmployments" WHERE id = $1`, [id])).key;
      const key = await stretchKeyOf(post.id);
      const springDuty = dutyStretchId(post.id, key, day(30));
      let duties = await listed();
      assert.deepEqual(
        duties.map((duty) => [duty['id'], duty['startDate'], duty['endDate'], duty['dutyPercent']]),
        [
          [post.id, day(-60), day(29), 60],
          [springDuty, day(30), day(240), 50],
        ],
      );
      assert.deepEqual(await splitIds(), [springDuty]);
      assert.equal((await one<{ id: string }>(`SELECT app.ss12000_stretch_id($1::uuid, $2::date)::text AS id`, [post.id, day(30)])).id, springDuty);
      // The key that names it leaves through no answer, whatever the key reading may expand.
      const answers = JSON.stringify([
        await provider.listDuties(caller, { expand: 'person' }),
        await provider.getDuty(caller, springDuty, {}),
        await provider.lookupDuties(caller, { ids: [post.id, springDuty] }, {}),
        await provider.listPersons(caller, { expand: ['duties', 'groupMemberships', 'responsibleFor'] }),
        await provider.listGroups(caller, { expand: 'assignmentRoles' }),
        await provider.listActivities(caller, { expand: ['teachers', 'groups'] }),
        await provider.listCalendarEvents(caller, window),
        await provider.deletedEntities(caller, {}),
      ]);
      assert.ok(!answers.includes(key), 'the stretch key left through v2');
      assert.deepEqual(checkSchema(duties[1]!, 'Duty'), [], 'the spring duty is not S1-shaped');

      // What no Duty shows moves none: the spring's nedsättning, an autumn period with the post's
      // grad and its own nedsättning, and one whose grad rounds to the post's 60.
      const modifiedOf = async () =>
        Object.fromEntries((await listed()).map((duty) => [duty['id'], (duty['meta'] as { modified: string }).modified]));
      const quiet = await modifiedOf();
      await pause();
      await owner.query(`UPDATE "TeacherEmploymentPeriods" SET "reductionPercent" = 20, "updatedAt" = now() WHERE id = $1`, [spring.id]);
      const sameGrad = await period(day(-50), day(-45), 60);
      await owner.query(`UPDATE "TeacherEmploymentPeriods" SET "reductionPercent" = 25, "updatedAt" = now() WHERE id = $1`, [sameGrad.id]);
      await period(day(-40), day(-35), 60.4);
      assert.deepEqual(await modifiedOf(), quiet, 'a write no Duty shows moved one');
      assert.deepEqual((await listed()).map((duty) => [duty['id'], duty['dutyPercent']]), [[post.id, 60], [springDuty, 50]]);
      assert.deepEqual(await splitIds(), [springDuty]);

      // What every Duty of the post shows moves them all: the signature reaches the spring's.
      await pause();
      await owner.query(`UPDATE "TeacherEmployments" SET "signature" = 'SPG', "updatedAt" = now() WHERE id = $1`, [post.id]);
      const signed = await modifiedOf();
      assert.ok(signed[post.id]! > quiet[post.id]! && signed[springDuty]! > quiet[springDuty]!, 'the signature moved the post’s Duty but not its spring');

      // A leave inside the autumn: it and the post's own figures after it are Duties named by their first days.
      const leave = await period(day(10), day(20), 40);
      duties = await listed();
      const leaveDuty = dutyStretchId(post.id, key, day(10));
      const after = dutyStretchId(post.id, key, day(21));
      assert.deepEqual(duties.map((duty) => duty['id']), [post.id, leaveDuty, after, springDuty]);
      assert.deepEqual(await splitIds(), [leaveDuty, after, springDuty].sort());
      assert.equal((await provider.getDuty(caller, after, {}))['startDate'], day(21));

      // A period at the post's grad straight after the leave — a nedsättning on return — is no Duty's:
      // no id moves, no Duty moves, before it is written or after it is taken back.
      const settled = await modifiedOf();
      await pause();
      const back = await period(day(21), day(25), 60);
      await owner.query(`UPDATE "TeacherEmploymentPeriods" SET "reductionPercent" = 30, "updatedAt" = now() WHERE id = $1`, [back.id]);
      assert.deepEqual(await modifiedOf(), settled, 'a period at the post’s grad after the leave moved a Duty');
      assert.deepEqual(await splitIds(), [leaveDuty, after, springDuty].sort());
      await owner.query(`DELETE FROM "TeacherEmploymentPeriods" WHERE id = $1`, [back.id]);
      assert.deepEqual(await modifiedOf(), settled, 'taking it back moved a Duty');
      // The leave cut in two at its grad, in two writes: the Duties end as they were, under the same ids.
      await owner.query(`UPDATE "TeacherEmploymentPeriods" SET "validTo" = $2::date, "updatedAt" = now() WHERE id = $1`, [leave.id, day(15)]);
      const leaveRest = await period(day(16), day(20), 40);
      assert.deepEqual((await listed()).map((duty) => [duty['id'], duty['startDate'], duty['endDate']]), [
        [post.id, day(-60), day(9)],
        [leaveDuty, day(10), day(20)],
        [after, day(21), day(29)],
        [springDuty, day(30), day(240)],
      ]);
      await owner.query(`DELETE FROM "TeacherEmploymentPeriods" WHERE id = $1`, [leaveRest.id]);
      await owner.query(`UPDATE "TeacherEmploymentPeriods" SET "validTo" = $2::date, "updatedAt" = now() WHERE id = $1`, [leave.id, day(20)]);

      // The leave is taken back: it and the stretch after it are buried, and gone from /duties.
      const before = (await one<{ at: Date }>(`SELECT clock_timestamp() AS at`)).at.toISOString();
      await pause();
      await owner.query(`DELETE FROM "TeacherEmploymentPeriods" WHERE id = $1`, [leave.id]);
      const gone = await provider.deletedEntities(caller, { after: before, entities: 'Duty' });
      assert.deepEqual([...(gone.data['duties'] ?? [])].sort(), [leaveDuty, after].sort());
      assert.deepEqual((await listed()).map((duty) => duty['id']), [post.id, springDuty]);

      // The teacher is linked to a source's Duty (A5.5): one Duty under the source's id, nothing
      // cut, and the spring buried with the post's own. The link ends: both are back, unburied.
      const linkedAt = (await one<{ at: Date }>(`SELECT clock_timestamp() AS at`)).at.toISOString();
      await pause();
      const link = await one<{ id: string; source: string }>(
        `INSERT INTO "Ss12000DutyLinks" ("schoolId", "userId", "academicYearId", "ss12000DutyId", "dutyRole", "startDate")
         VALUES ($1, $2, $3, gen_random_uuid(), 'Lärare', $4::date) RETURNING id, "ss12000DutyId"::text AS source`,
        [school.id, teacher.id, year.id, day(-60)],
      );
      assert.deepEqual((await listed()).map((duty) => duty['id']), [link.source]);
      assert.deepEqual(await splitIds(), []);
      const buried = (await provider.deletedEntities(caller, { after: linkedAt, entities: 'Duty' })).data['duties'] ?? [];
      assert.deepEqual([...buried].sort(), [post.id, springDuty].sort());
      await owner.query(`UPDATE "Ss12000DutyLinks" SET "endedAt" = now(), "updatedAt" = now() WHERE id = $1`, [link.id]);
      assert.deepEqual((await listed()).map((duty) => duty['id']), [post.id, springDuty]);
      assert.deepEqual(await splitIds(), [springDuty]);
      const after_link = (await provider.deletedEntities(caller, { after: linkedAt, entities: 'Duty' })).data['duties'] ?? [];
      assert.deepEqual(after_link, [link.source], 'the post’s Duties are still buried after the link ended');

      // The opt-in off again: the spring's Duty is buried, and the post is one Duty with no figure.
      // The instant is the database's: the leave's tombstones must fall before it, and a
      // container clock a few milliseconds ahead of the host's would put them after.
      const off = (await one<{ at: Date }>(`SELECT clock_timestamp() AS at`)).at.toISOString();
      await pause();
      await owner.query(`UPDATE "StaffingPolicies" SET "shareEmploymentWithIntegrations" = false, "updatedAt" = now() WHERE "schoolId" = $1`, [school.id]);
      assert.deepEqual((await provider.deletedEntities(caller, { after: off, entities: 'Duty' })).data, { duties: [springDuty] });
      duties = await listed();
      assert.deepEqual(duties.map((duty) => [duty['id'], duty['startDate'], duty['endDate']]), [[post.id, day(-60), day(240)]]);
      assert.equal(duties[0]!['dutyPercent'], undefined);
      // The opt-out withdraws the day the grad changed: the tombstone is no id a reader computes from the
      // post's id and any day of the läsår, by the formula that named it before the key or without the key.
      const tombstones = (await provider.deletedEntities(caller, { entities: 'Duty' })).data['duties'] ?? [];
      assert.ok(tombstones.includes(springDuty));
      for (let offset = -60; offset <= 240; offset++) {
        for (const name of [`duty-from:${post.id}:${day(offset)}`, `duty-from:${day(offset)}:${post.id}`, `duty-from::${post.id}:${day(offset)}`]) {
          assert.ok(!tombstones.includes(uuidV3(SCHEMAPRO_SS12000_NAMESPACE, name)), `a buried stretch is computable from the post and ${day(offset)}`);
        }
      }

      // No API role calls the new helpers.
      for (const sql of [`SELECT app.ss12000_split_duty_ids($1::uuid)`, `SELECT app.ss12000_split_capable($1::uuid)`]) {
        await owner.query('BEGIN');
        try {
          await owner.query('SET LOCAL ROLE app_authenticated');
          await assert.rejects(owner.query(sql, [post.id]), (error: { code?: string }) => error.code === '42501', sql);
        } finally {
          await owner.query('ROLLBACK');
        }
      }

      // The opt-in on again, and the post deleted: both its Duties are buried, the spring's by
      // the cascade that takes its period, when the post can no longer be asked how it was cut.
      await owner.query(`UPDATE "StaffingPolicies" SET "shareEmploymentWithIntegrations" = true, "updatedAt" = now() WHERE "schoolId" = $1`, [school.id]);
      assert.deepEqual((await listed()).map((duty) => duty['id']), [post.id, springDuty]);
      const deletedAt = (await one<{ at: Date }>(`SELECT clock_timestamp() AS at`)).at.toISOString();
      await pause();
      await owner.query(`DELETE FROM "TeacherEmployments" WHERE id = $1`, [post.id]);
      const deleted = (await provider.deletedEntities(caller, { after: deletedAt, entities: 'Duty' })).data['duties'] ?? [];
      assert.deepEqual([...deleted].sort(), [post.id, springDuty].sort());
    });

    await check('(sp-h) a key without duties.read sees nothing a period adds, moves or takes away', async () => {
      // A post again, in a school that shares: each read scope alone, and every one but duties.read together.
      const post2 = await one<{ id: string }>(
        `INSERT INTO "TeacherEmployments" ("schoolId", "userId", "academicYearId", "employmentPercent", "updatedAt")
         VALUES ($1, $2, $3, 100, now()) RETURNING id`,
        [school.id, teacher.id, year.id],
      );
      const key2 = (await one<{ key: string }>(`SELECT "ss12000StretchKey"::text AS key FROM "TeacherEmployments" WHERE id = $1`, [post2.id])).key;
      const reads = V2_SCOPES.filter((scope) => scope !== 'duties.read' && scope !== 'subscriptions.write');
      const keyFor = async (scopes: Scope[]) => {
        const made = await one<{ id: string }>(
          `INSERT INTO "IntegrationApiKeys" ("schoolId", name, "keyHash", scopes) VALUES ($1, $2, $3, $4::text[]) RETURNING id`,
          [school.id, `probe sp-h ${scopes.join(' ')}`, `${marker}-sp-h-${scopes.join('-')}`.padEnd(64, '2').slice(0, 64), scopes],
        );
        return { schoolId: school.id, keyId: made.id, scopes: new Set(scopes) } as V2Caller;
      };
      const readers: Array<[string, V2Caller]> = [];
      for (const scope of reads) readers.push([scope, await keyFor([scope])]);
      const all = await keyFor([...reads, 'subscriptions.write']);
      readers.push(['every read scope but duties.read', all]);

      const snapshot = async (who: V2Caller): Promise<Record<string, string>> => {
        const out: Record<string, string> = {};
        const read = async (name: string, call: () => Promise<unknown>) => {
          try {
            out[name] = JSON.stringify(await call());
          } catch (error) {
            out[name] = `refused: ${String((error as { message?: string }).message ?? error)}`;
          }
        };
        await read('organisations', () => provider.listOrganisations(who, {}));
        await read('persons', () => provider.listPersons(who, {}));
        for (const [name, params] of [
          ['duty', { 'relationship.entity.type': 'duty' }],
          ['duty from', { 'relationship.entity.type': 'duty', 'relationship.startDate.onOrAfter': day(29) }],
          ['duty until', { 'relationship.entity.type': 'duty', 'relationship.endDate.onOrBefore': day(200) }],
          ['any from', { 'relationship.startDate.onOrAfter': day(29) }],
          ['any until', { 'relationship.endDate.onOrBefore': day(200) }],
        ] as Array<[string, Record<string, string>]>) {
          await read(`persons by ${name}`, () => provider.listPersons(who, params));
        }
        await read('the teacher', () => provider.getPerson(who, teacher.id, {}));
        await read('persons expanded', () => provider.listPersons(who, { expand: ['groupMemberships', 'responsibleFor'] }));
        await read('groups', () => provider.listGroups(who, {}));
        await read('activities', () => provider.listActivities(who, { expand: ['groups'] }));
        await read('activities by teacher', () => provider.listActivities(who, { teacher: post2.id }));
        await read('events', () => provider.listCalendarEvents(who, window));
        await read('events by teacher', () =>
          provider.lookupCalendarEvents(who, { teacher: [post2.id, dutyStretchId(post2.id, key2, day(30)), dutyStretchId(post2.id, key2, day(60))] }, {}),
        );
        await read('rooms', () => provider.listRooms(who, {}));
        await read('syllabuses', () => provider.listSyllabuses(who, {}));
        await read('deleted', () => provider.deletedEntities(who, {}));
        return out;
      };
      const look = async () => {
        const out: Record<string, Record<string, string>> = {};
        for (const [name, who] of readers) out[name] = await snapshot(who);
        return out;
      };
      const same = (now: Record<string, Record<string, string>>, was: Record<string, Record<string, string>>, step: string) => {
        for (const [reader, reads] of Object.entries(was)) {
          for (const [name, body] of Object.entries(reads)) {
            assert.equal(now[reader]![name], body, `${step}: ${reader} reads ${name} differently`);
          }
        }
      };
      const dutiesNow = async () =>
        JSON.stringify((await provider.listDuties(caller, { sortkey: 'StartDateAsc' })).data.map((duty) => [duty['id'], duty['startDate'], duty['dutyPercent']]));

      // Its subscription to every resource it reads: nothing is due once the post's own changes are out.
      await keys.webhookSecret(all.keyId, admin);
      await subscriptions.create(all, {
        name: 'probe sp-h',
        target,
        resourceTypes: ['Organisation', 'Person', 'Group', 'Activity', 'CalendarEvent', 'Room', 'Syllabus'].map((resource) => ({ resource })),
      } as never);
      await tick();
      const notices = received.length;

      const seen = await look();
      const whole = await dutiesNow();
      const spring = await one<{ id: string }>(
        `INSERT INTO "TeacherEmploymentPeriods" ("schoolId", "employmentId", "userId", "academicYearId", "validFrom", "validTo", "employmentPercent", "updatedAt")
         VALUES ($1, $2, $3, $4, $5::date, NULL, 50, now()) RETURNING id`,
        [school.id, post2.id, teacher.id, year.id, day(30)],
      );
      assert.notEqual(await dutiesNow(), whole, 'the period moved no Duty: the check below would prove nothing');
      same(await look(), seen, 'a period added');
      await owner.query(`UPDATE "TeacherEmploymentPeriods" SET "validFrom" = $2::date, "updatedAt" = now() WHERE id = $1`, [spring.id, day(60)]);
      assert.ok((await dutiesNow()).includes(day(60)), 'the period moved, its Duty did not');
      same(await look(), seen, 'a period moved');
      await owner.query(`DELETE FROM "TeacherEmploymentPeriods" WHERE id = $1`, [spring.id]);
      assert.equal(await dutiesNow(), whole);
      same(await look(), seen, 'a period taken away');
      await tick();
      assert.equal(received.length, notices, 'a key without duties.read was told something moved');
    });
  } finally {
    Logger.overrideLogger(new ConsoleLogger());
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
    await sweepSs12000ProviderSchool(owner, marker);
  }
}
