import type { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { MemoryOutbound } from '../../test/utils/outbound-memory';
import type { PrismaService } from '../database/prisma.service';
import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationsService, noticeId } from './notifications.service';

const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * `NotificationsService` deliberately takes the caller's transaction client so
 * rows are written inside the caller's RLS transaction — there is no wrapper
 * choice to assert here; instead we assert every query goes through the given
 * `tx` and carries the caller's schoolId, and that nothing leaves the process
 * before the transaction has committed.
 */
describe('NotificationsService', () => {
  let service: NotificationsService;
  let delivery: NotificationDeliveryService;
  let prisma: ReturnType<typeof createPrismaMock>;
  let tx: TxMock;
  let store: MemoryOutbound;
  let fetchMock: jest.Mock;

  const globalWithFetch = globalThis as { fetch?: unknown };
  const realFetch = globalWithFetch.fetch;

  const ENV_KEYS = ['RESEND_API_KEY', 'EMAIL_FROM'] as const;
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
    {};

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    store = new MemoryOutbound();
    delivery = new NotificationDeliveryService(prisma as unknown as PrismaService, undefined, undefined, undefined, store);
    // No pause between mails here, but in the test of the pause itself.
    delivery.emailIntervalMs = 0;
    service = new NotificationsService(prisma as unknown as PrismaService, delivery);
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    globalWithFetch.fetch = fetchMock;
  });

  afterEach(() => {
    globalWithFetch.fetch = realFetch;
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    jest.restoreAllMocks();
  });

  const client = () => tx as unknown as PrismaClient;
  /** notifyUsers inside a withRls transaction, as every caller makes it. */
  const inTransaction = <T>(fn: (c: PrismaClient) => Promise<T>) => prisma.withRls(testUser(), fn) as Promise<T>;

  /** The after-commit hook runs on a later turn; then the queue drains. */
  const flushDelivery = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    await delivery.idle();
  };

  const loggerOf = (s: object): Logger => (s as unknown as { logger: Logger }).logger;

  /**
   * Who has an address in the database. notifyUsers reads them inside the transaction (tx.user.findMany) and the delivery
   * reads them again when the row is planned (app.outbound_addresses), so a spec says them once for both.
   */
  const addressed = (rows: Array<{ id: string; email: string | null }>) => {
    tx.user.findMany.mockResolvedValue(rows);
    for (const row of rows) if (row.email) store.directory.set(row.id, row.email);
  };

  describe('notifyUsers', () => {
    it('writes one row per recipient with an id it made, the caller schoolId, and returns the count', async () => {
      const meta = { reason: 'sick' };

      await expect(
        service.notifyUsers(client(), {
          schoolId: SCHOOL_ID,
          userIds: ['user-1', 'user-2'],
          type: 'LEAVE_DECIDED',
          meta,
        }),
      ).resolves.toBe(2);

      expect(tx.notification.createMany).toHaveBeenCalledWith({
        data: [
          { id: expect.stringMatching(UUID), schoolId: SCHOOL_ID, userId: 'user-1', type: 'LEAVE_DECIDED', meta },
          { id: expect.stringMatching(UUID), schoolId: SCHOOL_ID, userId: 'user-2', type: 'LEAVE_DECIDED', meta },
        ],
      });
      const { data } = tx.notification.createMany.mock.calls[0][0] as { data: Array<{ id: string }> };
      expect(new Set(data.map((row) => row.id)).size).toBe(2);
    });

    it('under an idempotency key the rows get ids of the key, the person and the kind, and a row that is there already is left as it is: a notice told again writes nobody twice', async () => {
      const options = { schoolId: SCHOOL_ID, userIds: ['user-1', 'user-2'], type: 'LESSON_CANCELLED' as const, meta: {}, idempotencyKey: 'run-1:7' };
      await service.notifyUsers(client(), options);
      await service.notifyUsers(client(), options);
      const [first, second] = tx.notification.createMany.mock.calls.map(([arg]) => arg as { data: Array<{ id: string; userId: string }>; skipDuplicates?: boolean });
      // The same ids the second time, so the database leaves them (skipDuplicates is ON CONFLICT DO NOTHING).
      expect(second!.data.map((row) => row.id)).toEqual(first!.data.map((row) => row.id));
      expect(first!.skipDuplicates).toBe(true);
      expect(first!.data.map((row) => row.id)).toEqual([noticeId('run-1:7', 'user-1', 'LESSON_CANCELLED'), noticeId('run-1:7', 'user-2', 'LESSON_CANCELLED')]);
      // A version 5 style uuid of the SHA-1, which the column takes as any uuid.
      expect(first!.data[0]!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });

    it('another key, another person or another kind is another notice, and without a key the rows are as before (random ids, no skipDuplicates)', async () => {
      expect(noticeId('a', 'u', 'LESSON_CANCELLED')).not.toBe(noticeId('b', 'u', 'LESSON_CANCELLED'));
      expect(noticeId('a', 'u', 'LESSON_CANCELLED')).not.toBe(noticeId('a', 'v', 'LESSON_CANCELLED'));
      expect(noticeId('a', 'u', 'LESSON_CANCELLED')).not.toBe(noticeId('a', 'u', 'LESSON_SUBSTITUTE'));
      expect(noticeId('a', 'u', 'LESSON_CANCELLED')).toBe(noticeId('a', 'u', 'LESSON_CANCELLED'));
      await service.notifyUsers(client(), { schoolId: SCHOOL_ID, userIds: ['user-1'], type: 'LESSON_CANCELLED', meta: {} });
      expect(tx.notification.createMany.mock.calls[0]![0]).not.toHaveProperty('skipDuplicates');
    });

    it('can take its mail and push off the outbox again to a mark: what a savepoint rolled back is not delivered', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'user-1', email: 'anna@school.se' }]);
      await inTransaction(async (c) => {
        await service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['user-1'], type: 'LESSON_CANCELLED', meta: {}, email: { subject: 'S', body: 'B' } });
        const mark = service.outboxMark(c);
        expect(mark).toBe(1);
        await service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['user-1'], type: 'LESSON_CANCELLED', meta: {}, email: { subject: 'S2', body: 'B2' } });
        expect(service.outboxMark(c)).toBe(2);
        service.outboxTruncate(c, mark);
        expect(service.outboxMark(c)).toBe(1);
      });
      await flushDelivery();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('never reads the rows back: a teacher may insert a guardian’s notice but not select it', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'user-1', email: 'anna@school.se' }]);
      await inTransaction((c) =>
        service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['user-1'], type: 'ABSENCE_UNREPORTED', meta: {}, email: { subject: 'S', body: 'B' } }),
      );
      await flushDelivery();
      expect(tx.notification.createManyAndReturn).not.toHaveBeenCalled();
      expect(tx.notification.findMany).not.toHaveBeenCalled();
      expect(tx.notification.create).not.toHaveBeenCalled();
    });

    it('dedupes recipients before writing', async () => {
      await expect(
        service.notifyUsers(client(), {
          schoolId: SCHOOL_ID,
          userIds: ['user-1', 'user-2', 'user-1'],
          type: 'LESSON_CANCELLED',
          meta: {},
        }),
      ).resolves.toBe(2);

      const { data } = tx.notification.createMany.mock.calls[0][0] as {
        data: Array<{ userId: string }>;
      };
      expect(data.map((row) => row.userId)).toEqual(['user-1', 'user-2']);
    });

    it('writes every recipient past 500, in statements of 500, and never cuts one off', async () => {
      const userIds = Array.from({ length: 1203 }, (_, i) => `user-${i}`);

      await expect(
        service.notifyUsers(client(), {
          schoolId: SCHOOL_ID,
          userIds,
          type: 'SCHEDULE_CHANGED',
          meta: {},
        }),
      ).resolves.toBe(1203);

      const written = tx.notification.createMany.mock.calls.map(
        (call) => (call[0] as { data: Array<{ userId: string }> }).data.map((row) => row.userId),
      );
      expect(written.map((chunk) => chunk.length)).toEqual([500, 500, 203]);
      expect(written.flat()).toEqual(userIds);
    });

    it('resolves addresses and queues the outbox per chunk, and mails all 1,203 in mails of 50', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      process.env.EMAIL_FROM = 'SchemaPro <noreply@schemapro.test>';
      delivery.emailIntervalMs = 0;
      const userIds = Array.from({ length: 1203 }, (_, i) => `user-${i}`);
      tx.user.findMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.map((id) => ({ id, email: `${id}@school.se` }))),
      );
      for (const id of userIds) store.directory.set(id, `${id}@school.se`);

      await inTransaction((c) =>
        service.notifyUsers(c, {
          schoolId: SCHOOL_ID,
          userIds,
          type: 'CANCELLATION_DIGEST',
          meta: {},
          email: { subject: 'Inställda lektioner: Prao', body: 'x' },
        }),
      );
      expect(tx.user.findMany.mock.calls.map((call) => (call[0] as { where: { id: { in: string[] } } }).where.id.in.length)).toEqual([
        500, 500, 203,
      ]);
      expect(prisma.onCommit).toHaveBeenCalledTimes(1);

      await flushDelivery();
      const mails = fetchMock.mock.calls.map((call) => JSON.parse((call[1] as { body: string }).body) as { to: string[]; bcc: string[] });
      // 49 on BCC beside the sender's own `to`: 50 per mail, the provider's documented cap.
      expect(mails.every((mail) => mail.to.length + mail.bcc.length <= 50)).toBe(true);
      expect(mails).toHaveLength(Math.ceil(500 / 49) * 2 + Math.ceil(203 / 49));
      expect(mails.flatMap((mail) => mail.bcc)).toEqual(userIds.map((id) => `${id}@school.se`));
    });

    it('waits between two mails for the provider’s rate', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      delivery.emailIntervalMs = 40;
      tx.user.findMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.map((id) => ({ id, email: `${id}@school.se` }))),
      );
      for (let i = 0; i < 120; i++) store.directory.set(`user-${i}`, `user-${i}@school.se`);
      // The database's pace: the first mail now, the others a pause after the one before.
      store.slots = [0, 40, 40];
      const sentAt: number[] = [];
      fetchMock.mockImplementation(() => {
        sentAt.push(Date.now());
        return Promise.resolve({ ok: true, status: 200 });
      });

      await inTransaction((c) =>
        service.notifyUsers(c, {
          schoolId: SCHOOL_ID,
          userIds: Array.from({ length: 120 }, (_, i) => `user-${i}`),
          type: 'LESSON_CANCELLED',
          meta: {},
          email: { subject: 'S', body: 'B' },
        }),
      );
      await flushDelivery();
      expect(sentAt).toHaveLength(3);
      // The service waits from the instant it records before each fetch; this
      // mock reads the clock again inside fetch, so each gap carries a
      // millisecond of rounding at either end and any pause in between (38 ms
      // on a loaded CI runner). Without the wait the gaps are about 0 ms, so 30
      // still tells the two apart.
      for (let i = 1; i < sentAt.length; i++) expect(sentAt[i]! - sentAt[i - 1]!).toBeGreaterThanOrEqual(30);
    });

    it('writes nothing and returns 0 for an empty recipient list', async () => {
      await expect(
        service.notifyUsers(client(), {
          schoolId: SCHOOL_ID,
          userIds: [],
          type: 'ABSENCE_UNREPORTED',
          meta: {},
        }),
      ).resolves.toBe(0);

      expect(tx.notification.createMany).not.toHaveBeenCalled();
    });

    it('skips email entirely when RESEND_API_KEY is not set: no address read, no hook', async () => {
      await inTransaction((c) =>
        service.notifyUsers(c, {
          schoolId: SCHOOL_ID,
          userIds: ['user-1'],
          type: 'LEAVE_DECIDED',
          meta: {},
          email: { subject: 'Hello', body: 'World' },
        }),
      );
      await flushDelivery();

      expect(tx.user.findMany).not.toHaveBeenCalled();
      expect(prisma.onCommit).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('skips email when no email payload is given, even with a key configured', async () => {
      process.env.RESEND_API_KEY = 'resend-key';

      await inTransaction((c) =>
        service.notifyUsers(c, {
          schoolId: SCHOOL_ID,
          userIds: ['user-1'],
          type: 'LEAVE_DECIDED',
          meta: {},
        }),
      );
      await flushDelivery();

      expect(tx.user.findMany).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('mirrors to the people who have an address and to nobody else: a person with none (Personer utan e-postadress) gets the notice in the inbox', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      process.env.EMAIL_FROM = 'SchemaPro <noreply@schemapro.test>';
      addressed([
        { id: 'user-1', email: 'anna@school.se' },
        { id: 'user-2', email: null },
      ]);

      await expect(
        inTransaction((c) =>
          service.notifyUsers(c, {
            schoolId: SCHOOL_ID,
            userIds: ['user-1', 'user-2'],
            type: 'LEAVE_DECIDED',
            meta: {},
            email: { subject: 'Decided', body: 'Your leave was approved.' },
          }),
        ),
      ).resolves.toBe(2);

      await flushDelivery();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
      expect((JSON.parse(init.body) as { bcc: string[] }).bcc).toEqual(['anna@school.se']);
    });

    it('mirrors to email after the commit: resolves active recipients in-tx and BCCs their addresses', async () => {
      const warn = jest.spyOn(loggerOf(delivery), 'warn').mockImplementation(() => undefined);
      process.env.RESEND_API_KEY = 'resend-key';
      process.env.EMAIL_FROM = 'SchemaPro <noreply@schemapro.test>';
      addressed([
        { id: 'user-1', email: 'anna@school.se' },
        { id: 'user-2', email: '' }, // no address on file — must be filtered out
        { id: 'user-3', email: 'bjorn@school.se' },
      ]);

      await expect(
        inTransaction(async (c) => {
          const count = await service.notifyUsers(c, {
            schoolId: SCHOOL_ID,
            userIds: ['user-1', 'user-2', 'user-3'],
            type: 'LEAVE_DECIDED',
            meta: {},
            email: { subject: 'Decided', body: 'Your leave was approved.' },
          });
          // Still inside the transaction: nothing has left the process.
          await new Promise((resolve) => setImmediate(resolve));
          expect(fetchMock).not.toHaveBeenCalled();
          return count;
        }),
      ).resolves.toBe(3);

      // Address resolution stays inside the caller's RLS transaction and only
      // targets active users among the recipients.
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['user-1', 'user-2', 'user-3'] }, isActive: true },
        select: { id: true, email: true },
      });

      await flushDelivery();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [
        string,
        { method: string; headers: Record<string, string>; body: string },
      ];
      expect(url).toBe('https://api.resend.com/emails');
      expect(init.method).toBe('POST');
      expect(init.headers.Authorization).toBe('Bearer resend-key');
      // Resend reads the body as JSON only when told it is.
      expect(init.headers['Content-Type']).toBe('application/json');
      expect(JSON.parse(init.body)).toEqual({
        from: 'SchemaPro <noreply@schemapro.test>',
        // Recipients go on BCC so they never see each other; `to` is the sender.
        to: ['noreply@schemapro.test'],
        bcc: ['anna@school.se', 'bjorn@school.se'],
        subject: 'Decided',
        text: 'Your leave was approved.',
      });
      // A delivered mail is not a failed dispatch.
      expect(warn).not.toHaveBeenCalled();
    });

    it('tells nobody when the transaction rolls back after the notice', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'user-1', email: 'anna@school.se' }]);
      await expect(
        inTransaction(async (c) => {
          await service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['user-1'], type: 'LEAVE_DECIDED', meta: {}, email: { subject: 'S', body: 'B' } });
          throw new Error('refused after the notice');
        }),
      ).rejects.toThrow('refused after the notice');
      await flushDelivery();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('registers one hook per transaction, and mails once per notifyUsers call', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'user-1', email: 'anna@school.se' }]);
      await inTransaction(async (c) => {
        for (const subject of ['A', 'B', 'C']) {
          await service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['user-1'], type: 'LESSON_CANCELLED', meta: {}, email: { subject, body: 'x' } });
        }
      });
      expect(prisma.onCommit).toHaveBeenCalledTimes(1);
      await flushDelivery();
      expect(fetchMock.mock.calls.map((call) => JSON.parse((call[1] as { body: string }).body).subject)).toEqual(['A', 'B', 'C']);
    });

    it('delivers nothing, and says so, outside a withRls transaction', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'user-1', email: 'anna@school.se' }]);
      const warn = jest.spyOn(loggerOf(service), 'warn').mockImplementation(() => undefined);
      await expect(
        service.notifyUsers(client(), { schoolId: SCHOOL_ID, userIds: ['user-1'], type: 'LEAVE_DECIDED', meta: {}, email: { subject: 'S', body: 'B' } }),
      ).resolves.toBe(1);
      await flushDelivery();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('Notice not delivered: no transaction to wait for [type=LEAVE_DECIDED]');
      // The in-app row is still written.
      expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
    });

    it('falls back to the default sender when EMAIL_FROM is unset', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'user-1', email: 'anna@school.se' }]);

      await inTransaction((c) =>
        service.notifyUsers(c, {
          schoolId: SCHOOL_ID,
          userIds: ['user-1'],
          type: 'LEAVE_DECIDED',
          meta: {},
          email: { subject: 'S', body: 'B' },
        }),
      );
      await flushDelivery();

      const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
      expect(JSON.parse(init.body)).toMatchObject({
        from: 'Rastra Schema <noreply@schemapro.app>',
        to: ['noreply@schemapro.app'],
      });
    });

    it('sends no email when no active recipient has an address', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      tx.user.findMany.mockResolvedValue([]);

      await expect(
        inTransaction((c) =>
          service.notifyUsers(c, {
            schoolId: SCHOOL_ID,
            userIds: ['user-1'],
            type: 'LEAVE_DECIDED',
            meta: {},
            email: { subject: 'S', body: 'B' },
          }),
        ),
      ).resolves.toBe(1);

      await flushDelivery();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('never fails the mutation when the email API rejects (network)', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'user-1', email: 'anna@school.se' }]);
      fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
      const warn = jest.spyOn(loggerOf(delivery), 'warn').mockImplementation(() => undefined);

      await expect(
        inTransaction((c) =>
          service.notifyUsers(c, {
            schoolId: SCHOOL_ID,
            userIds: ['user-1'],
            type: 'LEAVE_DECIDED',
            meta: {},
            email: { subject: 'S', body: 'B' },
          }),
        ),
      ).resolves.toBe(1);

      await flushDelivery();
      expect(warn).toHaveBeenCalledWith('Email dispatch failed [network, will be tried again]');
    });

    it('logs a non-2xx dispatch without surfacing it, and tries the mail again later', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'user-1', email: 'anna@school.se' }]);
      fetchMock.mockResolvedValue({ ok: false, status: 429 });
      const warn = jest.spyOn(loggerOf(delivery), 'warn').mockImplementation(() => undefined);

      await expect(
        inTransaction((c) =>
          service.notifyUsers(c, {
            schoolId: SCHOOL_ID,
            userIds: ['user-1'],
            type: 'LEAVE_DECIDED',
            meta: {},
            email: { subject: 'S', body: 'B' },
          }),
        ),
      ).resolves.toBe(1);

      await flushDelivery();
      expect(warn).toHaveBeenCalledWith('Email dispatch failed [status=429, will be tried again]');
      // The notice is not lost: the row waits for its retry in the queue.
      expect(store.count('PENDING')).toBe(1);
    });
  });

  describe('deliver', () => {
    // The database writes the LEAVE_REQUESTED notices to the mentors itself
    // (20261023091000: the LeaveRequests_tell_mentors trigger and
    // app.leave_requests_tell_new_mentors); deliver hands them on.
    const entry = (overrides: Record<string, unknown> = {}) => ({
      schoolId: SCHOOL_ID,
      type: 'LEAVE_REQUESTED' as const,
      meta: { startDate: '2027-02-15', endDate: '2027-02-16', schoolDays: 2 },
      recipients: [
        { userId: 'mentor-1', notificationId: 'n-1' },
        { userId: 'mentor-2', notificationId: 'n-2' },
      ],
      email: { subject: 'Ny ledighetsansökan', body: 'x', recipients: [{ userId: 'mentor-1', email: 'mentor-1@school.se' }] },
      ...overrides,
    });

    it('mails the notices another writer made, after the commit, and writes no row of its own', async () => {
      store.directory.set('mentor-1', 'mentor-1@school.se');
      process.env.RESEND_API_KEY = 'resend-key';
      process.env.EMAIL_FROM = 'SchemaPro <noreply@schemapro.test>';

      await inTransaction(async (c) => service.deliver(c, entry()));

      expect(tx.notification.createMany).not.toHaveBeenCalled();
      expect(prisma.onCommit).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
      await flushDelivery();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const mail = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body) as { bcc: string[]; subject: string };
      expect(mail.bcc).toEqual(['mentor-1@school.se']);
      expect(mail.subject).toBe('Ny ledighetsansökan');
    });

    it('queues nothing when neither e-mail nor push is configured, and nothing for no recipient', async () => {
      await inTransaction(async (c) => service.deliver(c, entry()));
      process.env.RESEND_API_KEY = 'resend-key';
      await inTransaction(async (c) => service.deliver(c, entry({ recipients: [] })));

      expect(prisma.onCommit).not.toHaveBeenCalled();
      await flushDelivery();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('delivers nothing outside a withRls transaction, and says so', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      const warn = jest.spyOn(loggerOf(service), 'warn').mockImplementation(() => undefined);

      service.deliver(client(), entry());

      await flushDelivery();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('type=LEAVE_REQUESTED'));
    });

    describe('deliverCommitted', () => {
      // The sync's and an integration key's leave catch-up (20261101090000):
      // their transaction has no outbox, so the caller hands the notices over
      // once it has resolved.
      it('mails the notices of a committed transaction it is handed, as one batch, without any transaction', async () => {
        store.directory.set('mentor-1', 'mentor-1@school.se');
        process.env.RESEND_API_KEY = 'resend-key';
        process.env.EMAIL_FROM = 'SchemaPro <noreply@schemapro.test>';

        service.deliverCommitted([entry(), entry({ recipients: [] })]);

        expect(prisma.onCommit).not.toHaveBeenCalled();
        expect(tx.notification.createMany).not.toHaveBeenCalled();
        await flushDelivery();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const mail = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body) as { bcc: string[] };
        expect(mail.bcc).toEqual(['mentor-1@school.se']);
      });

      it('queues nothing when neither e-mail nor push is configured', async () => {
        service.deliverCommitted([entry()]);

        await flushDelivery();
        expect(fetchMock).not.toHaveBeenCalled();
      });

      // The reminder pass marks a request as taken by its channels only when this listener says so (ack.service.ts),
      // so a listener that is dropped on the way leaves every reminder reading "written" for good, and nothing else
      // in the unit tests would notice: the pass's own spec hands it a mock.
      describe('the listener', () => {
        it('is told what the delivery said: true once the mail was taken, false when Resend refused it, and once each', async () => {
          store.directory.set('mentor-1', 'mentor-1@school.se');
          process.env.RESEND_API_KEY = 'resend-key';
          jest.spyOn(loggerOf(delivery), 'warn').mockImplementation(() => undefined);
          const told: boolean[] = [];

          service.deliverCommitted([entry()], (delivered) => told.push(delivered));
          expect(told).toEqual([]);
          await flushDelivery();
          expect(told).toEqual([true]);

          fetchMock.mockResolvedValueOnce({ ok: false, status: 422 });
          service.deliverCommitted([entry()], (delivered) => told.push(delivered));
          await flushDelivery();
          expect(told).toEqual([true, false]);
        });

        it('is told true at once when nothing in the batch leaves the inbox: no recipient, or no channel configured', () => {
          const told: boolean[] = [];

          service.deliverCommitted([entry({ recipients: [] })], (delivered) => told.push(delivered));
          service.deliverCommitted([entry()], (delivered) => told.push(delivered));

          expect(told).toEqual([true, true]);
        });
      });
    });
  });

  describe('recipientsForLessons', () => {
    it('asks nothing for no lesson', async () => {
      await expect(service.recipientsForLessons(client(), [])).resolves.toEqual([]);
      expect(tx.user.findMany).not.toHaveBeenCalled();
      expect(tx.guardianStudent.findMany).not.toHaveBeenCalled();
    });

    it('reaches the active pupils of the classes, their teaching groups and the pupils named, plus all their guardians', async () => {
      tx.user.findMany.mockImplementation(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(
          where.studentGroupId
            ? [{ id: 'home-1', studentGroupId: 'group-1' }]
            : // The named pupils who are active pupils.
              [{ id: 'named-1' }],
        ),
      );
      tx.studentGroupMember.findMany.mockResolvedValue([{ studentId: 'member-1', studentGroupId: 'group-2' }]);
      tx.guardianStudent.findMany.mockResolvedValue([{ guardianId: 'guardian-1' }]);

      await expect(
        service.recipientsForLessons(client(), [
          { subjectId: 'subject-1', groupIds: ['group-1'], participantIds: [] },
          { subjectId: 'subject-1', groupIds: ['group-2'], participantIds: ['named-1', 'named-gone'] },
        ]),
      ).resolves.toEqual(['home-1', 'member-1', 'named-1', 'guardian-1']);

      // Active STUDENT rows only: who is told.
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { studentGroupId: { in: ['group-1', 'group-2'] }, role: 'STUDENT', isActive: true },
        select: { id: true, studentGroupId: true },
      });
      expect(tx.studentGroupMember.findMany).toHaveBeenCalledWith({
        where: { studentGroupId: { in: ['group-1', 'group-2'] }, student: { role: 'STUDENT', isActive: true } },
        select: { studentId: true, studentGroupId: true },
      });
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['named-1', 'named-gone'] }, role: 'STUDENT', isActive: true },
        select: { id: true },
      });
      expect(tx.guardianStudent.findMany).toHaveBeenCalledWith({
        where: { studentId: { in: ['home-1', 'member-1', 'named-1'] } },
        select: { guardianId: true },
      });
    });
  });

  describe('recipientsPerLesson', () => {
    it('asks nothing for no lesson', async () => {
      await expect(service.recipientsPerLesson(client(), [])).resolves.toEqual([]);
      expect(tx.guardianStudent.findMany).not.toHaveBeenCalled();
    });

    it('gives each lesson its own people, pupils then their guardians, from one read of the rosters and one of the guardians', async () => {
      tx.user.findMany.mockImplementation(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(where.studentGroupId ? [{ id: 'home-1', studentGroupId: 'group-1' }, { id: 'home-2', studentGroupId: 'group-2' }] : []),
      );
      tx.studentGroupMember.findMany.mockResolvedValue([]);
      tx.guardianStudent.findMany.mockResolvedValue([
        { studentId: 'home-1', guardianId: 'guardian-1' },
        { studentId: 'home-2', guardianId: 'guardian-2' },
        // A guardian of two pupils on one lesson is listed once for it.
        { studentId: 'home-1', guardianId: 'guardian-3' },
        { studentId: 'home-2', guardianId: 'guardian-3' },
      ]);

      await expect(
        service.recipientsPerLesson(client(), [
          { subjectId: 'subject-1', groupIds: ['group-1'], participantIds: [] },
          { subjectId: 'subject-1', groupIds: ['group-1', 'group-2'], participantIds: [] },
        ]),
      ).resolves.toEqual([
        ['home-1', 'guardian-1', 'guardian-3'],
        ['home-1', 'home-2', 'guardian-1', 'guardian-3', 'guardian-2'],
      ]);

      expect(tx.guardianStudent.findMany).toHaveBeenCalledTimes(1);
      expect(tx.guardianStudent.findMany).toHaveBeenCalledWith({
        where: { studentId: { in: ['home-1', 'home-2'] } },
        select: { studentId: true, guardianId: true },
      });
      // Active STUDENT rows only, as for every notice: who is told.
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { studentGroupId: { in: ['group-1', 'group-2'] }, role: 'STUDENT', isActive: true },
        select: { id: true, studentGroupId: true },
      });
    });

    // g531 L-7: the guardians are read in chunks of 5 000 pupils (Postgres takes 32 767 parameters in one statement). No test had more than ten pupils, so a loop that
    // stopped after the first chunk, or a chunk that dropped its last pupil, passed them all.
    it('reads the guardians of more than 5 000 pupils in chunks, and tells the guardians of every one of them, the last included', async () => {
      const pupils = Array.from({ length: 5_001 }, (_, index) => `pupil-${String(index).padStart(5, '0')}`);
      tx.user.findMany.mockImplementation(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(where.studentGroupId ? pupils.map((id) => ({ id, studentGroupId: 'group-1' })) : []),
      );
      tx.studentGroupMember.findMany.mockResolvedValue([]);
      tx.guardianStudent.findMany.mockImplementation(({ where }: { where: { studentId: { in: string[] } } }) =>
        Promise.resolve(where.studentId.in.map((studentId) => ({ studentId, guardianId: `guardian-of-${studentId}` }))),
      );

      const [recipients] = await service.recipientsPerLesson(client(), [{ subjectId: 'subject-1', groupIds: ['group-1'], participantIds: [] }]);

      expect(tx.guardianStudent.findMany).toHaveBeenCalledTimes(2);
      expect(tx.guardianStudent.findMany.mock.calls.map((call) => (call[0] as { where: { studentId: { in: string[] } } }).where.studentId.in.length)).toEqual([5_000, 1]);
      // Every pupil, then a guardian for each (a statement per chunk, none of them over the limit), the last pupil's too.
      expect(recipients).toHaveLength(10_002);
      expect(recipients).toContain('guardian-of-pupil-05000');
      expect(recipients).toContain('guardian-of-pupil-00000');
      expect(new Set(recipients).size).toBe(10_002);
    });

    it('asks the guardians of a lesson nobody attends none', async () => {
      tx.user.findMany.mockResolvedValue([]);
      tx.studentGroupMember.findMany.mockResolvedValue([]);

      await expect(service.recipientsPerLesson(client(), [{ subjectId: 'subject-1', groupIds: ['group-1'], participantIds: [] }])).resolves.toEqual([[]]);
      expect(tx.guardianStudent.findMany).not.toHaveBeenCalled();
    });
  });

  describe('guardiansToTellOfAbsence', () => {
    it('asks nothing when no pupil is given', async () => {
      await expect(service.guardiansToTellOfAbsence(client(), [])).resolves.toEqual(new Map());

      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    // Not the guardian links themselves: the database leaves out a pupil of age (20270423090000), and the one asking cannot.
    it('answers, by pupil, the guardians the database names for the given pupils', async () => {
      tx.$queryRaw.mockResolvedValue([
        { studentId: 'student-1', guardianId: 'guardian-1' },
        { studentId: 'student-1', guardianId: 'guardian-2' },
        { studentId: 'student-3', guardianId: 'guardian-1' },
      ]);

      await expect(service.guardiansToTellOfAbsence(client(), ['student-1', 'student-2', 'student-3'])).resolves.toEqual(
        new Map([
          ['student-1', ['guardian-1', 'guardian-2']],
          ['student-3', ['guardian-1']],
        ]),
      );

      const [strings, ...values] = tx.$queryRaw.mock.calls[0] as [readonly string[], ...unknown[]];
      expect(strings.join('?')).toContain('FROM app.absence_notice_guardians(?::uuid[])');
      expect(values).toEqual([['student-1', 'student-2', 'student-3']]);
      expect(tx.guardianStudent.findMany).not.toHaveBeenCalled();
    });
  });

  describe('guardiansOf', () => {
    it('returns [] without querying when no students are given', async () => {
      await expect(service.guardiansOf(client(), [])).resolves.toEqual([]);

      expect(tx.guardianStudent.findMany).not.toHaveBeenCalled();
    });

    it('maps the guardian links of the given students', async () => {
      tx.guardianStudent.findMany.mockResolvedValue([
        { guardianId: 'guardian-1' },
        { guardianId: 'guardian-2' },
      ]);

      await expect(
        service.guardiansOf(client(), ['student-1']),
      ).resolves.toEqual(['guardian-1', 'guardian-2']);

      expect(tx.guardianStudent.findMany).toHaveBeenCalledWith({
        where: { studentId: { in: ['student-1'] } },
        select: { guardianId: true },
      });
    });
  });

  describe('a notice that says something else to some of them (metaFor)', () => {
    const own = { subjectName: 'Svenska' };
    const theirs = { subjectName: 'Matematik' };
    const shared = { subjectName: 'Bild' };
    const metaFor = new Map([['a', own], ['b', theirs], ['c', own]]);

    it('is written in one go, each row saying its person’s, and the rest saying `meta`', async () => {
      await inTransaction((c) => service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['a', 'b', 'c', 'd'], type: 'SCHEDULE_CHANGED', meta: shared, metaFor }));
      expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
      expect(tx.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ userId: 'a', meta: own }),
          expect.objectContaining({ userId: 'b', meta: theirs }),
          expect.objectContaining({ userId: 'c', meta: own }),
          expect.objectContaining({ userId: 'd', meta: shared }),
        ],
      });
    });

    it('puts a guardian’s children on that person’s own meta, and the push is built of the meta without them', async () => {
      const children = new Map([['b', [{ id: 'pupil-1', name: 'Kim' }]]]) as never;
      const enqueue = jest.spyOn(delivery, 'enqueue');
      process.env.RESEND_API_KEY = 'resend-key';
      addressed(['a', 'b'].map((id) => ({ id, email: `${id}@school.se` })));
      await inTransaction((c) => service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['a', 'b'], type: 'SCHEDULE_CHANGED', meta: shared, metaFor, children, email: { subject: 'S', body: 'B' } }));
      await flushDelivery();
      expect(tx.notification.createMany.mock.calls[0]![0].data).toEqual([
        expect.objectContaining({ userId: 'a', meta: own }),
        expect.objectContaining({ userId: 'b', meta: { ...theirs, children: [{ id: 'pupil-1', name: 'Kim' }] } }),
      ]);
      expect(enqueue.mock.calls[0]![0].map((entry) => entry.meta)).toEqual([own, theirs]);
    });

    it('splits the outbox by meta in every chunk, nobody lost and nobody in another’s', async () => {
      const ids = Array.from({ length: 1201 }, (_, i) => `u${i}`);
      const many = new Map(ids.map((id, i) => [id, i % 2 === 0 ? own : theirs]));
      const enqueue = jest.spyOn(delivery, 'enqueue');
      // A mail, so that something is queued without push set up; no address is needed.
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([]);
      await inTransaction((c) => service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ids, type: 'SCHEDULE_CHANGED', meta: shared, metaFor: many, email: { subject: 'S', body: 'B' } }));
      await flushDelivery();
      const rows = tx.notification.createMany.mock.calls.flatMap(([call]) => call.data);
      expect(rows.map((row) => row.userId)).toEqual(ids);
      const idOf = new Map(rows.map((row) => [row.userId, row.id]));
      const said = new Map<string, unknown>();
      for (const entry of enqueue.mock.calls.flatMap(([entries]) => entries)) {
        for (const r of entry.recipients) {
          expect(said.has(r.userId)).toBe(false);
          expect(r.notificationId).toBe(idOf.get(r.userId));
          said.set(r.userId, entry.meta);
        }
      }
      expect(said.size).toBe(ids.length);
      for (const [id, meta] of said) expect(meta).toBe(many.get(id));
    });

    it('leaves the inbox one entry per meta, each to the people whose rows hold it, with their addresses alone', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed(['a', 'b', 'c', 'd'].map((id) => ({ id, email: `${id}@school.se` })));
      const enqueue = jest.spyOn(delivery, 'enqueue');
      await inTransaction((c) =>
        service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['a', 'b', 'c', 'd'], type: 'SCHEDULE_CHANGED', meta: shared, metaFor, email: { subject: 'S', body: 'B' } }),
      );
      await flushDelivery();
      const entries = enqueue.mock.calls[0]![0];
      expect(entries.map((entry) => [entry.meta, entry.recipients.map((r) => r.userId), entry.email!.recipients.map((r) => r.userId)])).toEqual([
        [own, ['a', 'c'], ['a', 'c']],
        [theirs, ['b'], ['b']],
        [shared, ['d'], ['d']],
      ]);
    });
  });

  describe('notifyMany', () => {
    const notice = (userIds: string[], type: 'LESSON_CANCELLED' | 'LESSON_SUBSTITUTE', title: string) => ({
      schoolId: SCHOOL_ID,
      userIds,
      type,
      meta: { subjectName: title },
      email: { subject: title, body: 'B' },
      idempotencyKey: `key:${title}`,
    });

    it('writes the rows of all the notices in one statement and reads the addresses of all once, and queues each notice on its own, in the order they came, to its own people', async () => {
      process.env.RESEND_API_KEY = 'resend-key';
      addressed(['a', 'b', 'c'].map((id) => ({ id, email: `${id}@school.se` })));
      const enqueue = jest.spyOn(delivery, 'enqueue');
      await expect(
        inTransaction((c) => service.notifyMany(c, [notice(['a', 'b'], 'LESSON_CANCELLED', 'one'), notice([], 'LESSON_CANCELLED', 'nobody'), notice(['b', 'c'], 'LESSON_SUBSTITUTE', 'two')])),
      ).resolves.toBe(4);
      await flushDelivery();
      expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
      const [{ data, skipDuplicates }] = tx.notification.createMany.mock.calls[0] as [{ data: Array<{ id: string; userId: string; type: string }>; skipDuplicates?: boolean }];
      expect(skipDuplicates).toBe(true);
      expect(data.map((row) => [row.userId, row.type])).toEqual([['a', 'LESSON_CANCELLED'], ['b', 'LESSON_CANCELLED'], ['b', 'LESSON_SUBSTITUTE'], ['c', 'LESSON_SUBSTITUTE']]);
      // The id is of the notice's own key, as when it is told alone.
      expect(data.map((row) => row.id)).toEqual([noticeId('key:one', 'a', 'LESSON_CANCELLED'), noticeId('key:one', 'b', 'LESSON_CANCELLED'), noticeId('key:two', 'b', 'LESSON_SUBSTITUTE'), noticeId('key:two', 'c', 'LESSON_SUBSTITUTE')]);
      expect(tx.user.findMany).toHaveBeenCalledTimes(1);
      expect((tx.user.findMany.mock.calls[0]![0] as { where: { id: { in: string[] } } }).where.id.in).toEqual(['a', 'b', 'c']);
      const entries = enqueue.mock.calls.flatMap(([queued]) => queued);
      expect(entries.map((entry) => [entry.meta, entry.recipients.map((r) => r.userId), entry.email!.recipients.map((r) => r.userId)])).toEqual([
        [{ subjectName: 'one' }, ['a', 'b'], ['a', 'b']],
        [{ subjectName: 'two' }, ['b', 'c'], ['b', 'c']],
      ]);
    });

    it('stamps the notices in the order they came, a millisecond apart and ending now, so that a person’s five lessons of one write are listed as when each was written on its own', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-14T06:00:00.000Z'));
      await service.notifyMany(client(), [1, 2, 3, 4, 5].map((lesson) => notice(['a', 'b'], 'LESSON_CANCELLED', `lesson ${lesson}`)));
      const [{ data }] = tx.notification.createMany.mock.calls[0] as [{ data: Array<{ userId: string; meta: { subjectName: string }; createdAt: Date }> }];
      // The list as the bell and the app read it: newest first, so the lesson told last is on top.
      const listOfA = data.filter((row) => row.userId === 'a').sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
      expect(listOfA.map((row) => row.meta.subjectName)).toEqual(['lesson 5', 'lesson 4', 'lesson 3', 'lesson 2', 'lesson 1']);
      expect(listOfA.map((row) => row.createdAt.toISOString())).toEqual(
        ['06:00:00.000', '05:59:59.999', '05:59:59.998', '05:59:59.997', '05:59:59.996'].map((time) => `2026-10-14T${time}Z`),
      );
      // One notice alone is stamped as before, by Prisma.
      tx.notification.createMany.mockClear();
      await service.notifyUsers(client(), notice(['a'], 'LESSON_CANCELLED', 'alone'));
      expect((tx.notification.createMany.mock.calls[0]![0] as { data: object[] }).data[0]).not.toHaveProperty('createdAt');
    });

    it('cuts the rows at 500 whichever notices they are, and asks nothing when there is nobody to tell', async () => {
      const ids = (from: number) => Array.from({ length: 300 }, (_, i) => `u${from + i}`);
      await service.notifyMany(client(), [notice(ids(0), 'LESSON_CANCELLED', 'one'), notice(ids(300), 'LESSON_CANCELLED', 'two')]);
      expect(tx.notification.createMany.mock.calls.map(([arg]) => (arg as { data: unknown[] }).data.length)).toEqual([500, 100]);
      tx.notification.createMany.mockClear();
      await expect(service.notifyMany(client(), [])).resolves.toBe(0);
      expect(tx.notification.createMany).not.toHaveBeenCalled();
      expect(tx.user.findMany).not.toHaveBeenCalled();
    });
  });

  describe('childrenToName', () => {
    const row = (guardianId: string, id: string, firstName: string, lastName: string, className: string | null = '7B') => ({ guardianId, id, firstName, lastName, className });

    it('asks nothing when nobody is told', async () => {
      tx.$queryRaw = jest.fn();
      await expect(service.childrenToName(client(), [])).resolves.toEqual(new Map());
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('names, for each guardian with more than one child at school, those of them the notice is about, and asks once for everybody', async () => {
      tx.$queryRaw = jest.fn().mockResolvedValue([
        row('two', 'pupil-b', 'Bo', 'Nord'),
        row('two', 'pupil-a', 'Ada', 'Nord'),
        row('one', 'pupil-a', 'Ada', 'Nord'),
        row('elsewhere', 'pupil-c', 'Cy', 'Berg'),
        row('elsewhere', 'pupil-d', 'Di', 'Berg'),
      ]);
      // The recipients hold the pupils beside their guardians, so by default they are the ones concerned. The two of one guardian are sorted by name.
      const named = await service.childrenToName(client(), ['two', 'one', 'elsewhere', 'pupil-a', 'pupil-b']);
      expect([...named]).toEqual([['two', [{ id: 'pupil-a', name: 'Ada' }, { id: 'pupil-b', name: 'Bo' }]]]);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      // Somebody with one child needs no name to know whom it is about, and somebody whose children are not among the concerned gets none.
      expect(named.has('one')).toBe(false);
      expect(named.has('elsewhere')).toBe(false);
    });

    it('takes the concerned from the third argument where the recipients hold no pupils, and calls two of one first name apart', async () => {
      tx.$queryRaw = jest.fn().mockResolvedValue([row('two', 'pupil-a', 'Ada', 'Nord'), row('two', 'pupil-b', 'Ada', 'Berg')]);
      const named = await service.childrenToName(client(), ['two'], ['pupil-b']);
      expect([...named]).toEqual([['two', [{ id: 'pupil-b', name: 'Ada Berg' }]]]);
    });

    it('is put on the guardian’s row only: the other rows, and the meta the push and the mail are made of, have no children', async () => {
      const meta = { subjectName: 'Matematik' };
      const children = new Map([['guardian', [{ id: 'pupil-a', name: 'Ada' }]]]);
      process.env.RESEND_API_KEY = 'resend-key';
      addressed([{ id: 'guardian', email: 'g@school.se' }, { id: 'pupil-a', email: 'a@school.se' }]);
      const enqueue = jest.spyOn(delivery, 'enqueue');
      await inTransaction((c) =>
        service.notifyUsers(c, { schoolId: SCHOOL_ID, userIds: ['guardian', 'pupil-a'], type: 'SCHEDULE_CHANGED', meta, children, email: { subject: 'S', body: 'B' } }),
      );
      await flushDelivery();
      // What waited for the commit to be delivered.
      expect(enqueue).toHaveBeenCalledWith([expect.objectContaining({ meta })]);
      expect(JSON.stringify(enqueue.mock.calls)).not.toContain('Ada');
      expect(tx.notification.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ userId: 'guardian', meta: { subjectName: 'Matematik', children: [{ id: 'pupil-a', name: 'Ada' }] } }),
          expect.objectContaining({ userId: 'pupil-a', meta }),
        ],
      });
      expect(meta).toEqual({ subjectName: 'Matematik' });
    });
  });
});
