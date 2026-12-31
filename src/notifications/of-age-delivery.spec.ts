import { createPrismaMock, createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { MemoryOutbound } from '../../test/utils/outbound-memory';
import type { PrismaService } from '../database/prisma.service';
import { NotificationDeliveryService } from './notification-delivery.service';
import type { OutboxEntry } from './notification-outbox';
import { OutboundQueue, type QueuedNotice } from './notification-queue';
import { addressesStillAllowed, guardianAbsenceNotices, pushesStillAllowed } from './of-age-delivery';
import { pushText } from './push-messages';

/*
 * A queued mail or push about a pupil's absence does not go to a guardian once the pupil is of age. Which notices that is, the
 * database says (app.outbound_withheld_absence_notices); here is what the delivery does with the answer.
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';

/** An entry whose notification ids are `n-<name>-<person>`, so that a test can say which of them the database holds back. */
const entry = (name: string, people: string[], overrides: Partial<OutboxEntry> = {}): OutboxEntry => ({
  schoolId: SCHOOL,
  type: 'ABSENCE_UNREPORTED',
  meta: { studentId: name, studentName: name, subjectName: 'Matematik', date: '2027-03-01' },
  recipients: people.map((userId) => ({ userId, notificationId: `n-${name}-${userId}` })),
  email: { subject: name, body: 'B', recipients: [] },
  ...overrides,
});

const digest = (people: string[], group = 'GUARDIAN'): OutboxEntry =>
  entry('digest', people, { type: 'ABSENCE_WATCH_DIGEST', meta: { group, open: 1, crossed: 0 } });

const row = (entries: OutboxEntry[]): QueuedNotice =>
  ({
    entries: entries.map((one) => ({ type: one.type, meta: one.meta, n: one.recipients.length })),
    recipientIds: entries.flatMap((one) => one.recipients.map((r) => r.userId)),
    notificationIds: entries.flatMap((one) => one.recipients.map((r) => r.notificationId)),
  }) as unknown as QueuedNotice;

describe('guardianAbsenceNotices', () => {
  it('is the unreported absences and the guardians’ digest, and nothing else', () => {
    expect(
      guardianAbsenceNotices(
        row([
          entry('a', ['u1']),
          digest(['u2']),
          digest(['u3'], 'MENTOR'),
          entry('b', ['u4'], { type: 'LESSON_CANCELLED', meta: {} }),
          entry('c', ['u5'], { type: 'LEAVE_DECIDED', meta: {} }),
        ]),
      ),
    ).toEqual(['n-a-u1', 'n-digest-u2']);
  });
});

describe('addressesStillAllowed', () => {
  const addresses = new Map([
    ['u1', 'ett@example.invalid'],
    ['u2', 'Två@example.invalid'],
    ['u3', 'ett@example.invalid'],
  ]);
  const one = row([entry('a', ['u1', 'u2', 'u3'])]);

  it('leaves out who is held back, and keeps an address another recipient who may have it shares', () => {
    const packet = { e: 0, bcc: ['ett@example.invalid', 'två@example.invalid'] };
    expect(addressesStillAllowed(one, packet, new Set(['n-a-u2']), addresses)).toEqual(['ett@example.invalid']);
    expect(addressesStillAllowed(one, packet, new Set(['n-a-u1']), addresses)).toEqual(packet.bcc);
  });

  it('leaves out an address that cannot be tied to anyone who may have the mail, as one changed since the plan', () => {
    const packet = { e: 0, bcc: ['old@example.invalid', 'två@example.invalid'] };
    expect(addressesStillAllowed(one, packet, new Set(['n-a-u1']), addresses)).toEqual(['två@example.invalid']);
  });
});

describe('pushesStillAllowed', () => {
  const two = row([entry('a', ['u1', 'u2']), entry('b', ['u1'])]);
  const push = (n: string) => ({ n, y: 'ABSENCE_UNREPORTED' });

  it('keeps a push that covers a notice the person may still have, naming that one, and drops one that covers none', () => {
    const planned = [push('n-a-u1'), push('n-a-u2')];
    // The one the push named is held back and another of the person's is not: it names that one.
    expect(pushesStillAllowed(two, planned, new Set(['n-a-u1', 'n-a-u2']))).toEqual([push('n-b-u1')]);
    expect(pushesStillAllowed(two, planned, new Set(['n-a-u1', 'n-b-u1', 'n-a-u2']))).toEqual([]);
    expect(pushesStillAllowed(two, planned, new Set())).toEqual(planned);
  });

  it('never names a notice of another kind instead of the one held back', () => {
    const mixed = row([entry('a', ['u1']), digest(['u1'])]);
    expect(pushesStillAllowed(mixed, [push('n-a-u1')], new Set(['n-a-u1']))).toEqual([]);
  });
});

describe('NotificationDeliveryService and the absence of a pupil of age', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let store: MemoryOutbound;
  let delivery: NotificationDeliveryService;
  let fetchMock: jest.Mock;
  const realFetch = globalThis.fetch;
  const down = { ok: false, status: 503, json: async () => ({}), headers: { get: () => null } };

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    tx.$queryRaw.mockResolvedValue([]);
    store = new MemoryOutbound();
    for (const id of ['u1', 'u2', 'u3']) store.directory.set(id, `${id}@example.invalid`);
    delivery = new NotificationDeliveryService(prisma as unknown as PrismaService, undefined, undefined, undefined, store);
    delivery.emailIntervalMs = 0;
    delivery.pushIntervalMs = 0;
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    process.env.RESEND_API_KEY = 'resend-key';
    delete process.env.EMAIL_FROM;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.RESEND_API_KEY;
    jest.restoreAllMocks();
  });

  const run = async (batch: OutboxEntry[]) => {
    await delivery.enqueue(batch);
    await delivery.idle();
  };
  const retry = async () => {
    store.forward(60 * 60 * 1000);
    delivery.kick();
    await delivery.idle();
  };
  const bccs = () => fetchMock.mock.calls.map((call) => (JSON.parse((call[1] as { body: string }).body) as { bcc: string[] }).bcc);

  it('sends a digest to the guardians who may still have it and not to the others', async () => {
    store.hidden.add('n-digest-u1');
    await run([digest(['u1', 'u2'])]);
    expect(bccs()).toEqual([['u2@example.invalid']]);
    expect(store.rows[0]).toMatchObject({ mailsSent: 1, mailsFailed: 0 });
  });

  it('asks again for a mail that waited out an outage, and leaves out who has dropped out since it was planned', async () => {
    fetchMock.mockResolvedValueOnce(down);
    await run([digest(['u1', 'u2'])]);
    expect(store.count('PENDING')).toBe(1);
    store.hidden.add('n-digest-u1');
    await retry();
    expect(bccs()).toEqual([['u1@example.invalid', 'u2@example.invalid'], ['u2@example.invalid']]);
    expect(store.count('DONE')).toBe(1);
    expect(store.rows[0]).toMatchObject({ mailDone: 1, mailsSent: 1, mailsFailed: 0 });
  });

  it('sends a waiting mail as it was planned while nobody has dropped out, also where an address has changed since', async () => {
    fetchMock.mockResolvedValueOnce(down);
    await run([digest(['u1', 'u2'])]);
    store.directory.set('u1', 'ny@example.invalid');
    await retry();
    expect(bccs()[1]).toEqual(['u1@example.invalid', 'u2@example.invalid']);
  });

  it('sends a waiting mail about an unreported absence to nobody once the pupil is of age', async () => {
    fetchMock.mockResolvedValueOnce(down);
    await run([entry('a', ['u1', 'u2'])]);
    store.hidden.add('n-a-u1');
    store.hidden.add('n-a-u2');
    await retry();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.count('DONE')).toBe(1);
    expect(store.rows[0]).toMatchObject({ mailDone: 1, mailsSent: 0, mailsFailed: 0 });
  });

  it('asks about absence only where a notice can be a guardian’s', async () => {
    const asked = jest.spyOn(store, 'withheldAbsenceNotices');
    await run([digest(['u1'], 'MENTOR'), entry('b', ['u2'], { type: 'LESSON_CANCELLED', meta: {} })]);
    expect(asked).not.toHaveBeenCalled();
    expect(bccs()).toHaveLength(2);
  });

  describe('push', () => {
    let expo: { send: jest.Mock; receipts: jest.Mock };

    beforeEach(() => {
      expo = { send: jest.fn(async (messages: unknown[]) => messages.map((_m, i) => ({ status: 'ok', id: `ticket-${i}-abc` }))), receipts: jest.fn() };
      const config = { get: (key: string) => (key === 'push' ? { enabled: true, apiUrl: 'https://x.invalid' } : undefined) };
      delivery = new NotificationDeliveryService(prisma as unknown as PrismaService, config as never, expo as never, undefined, store);
      delivery.emailIntervalMs = 0;
      delivery.pushIntervalMs = 0;
      tx.$queryRaw.mockImplementation(async (sql: { strings: string[]; values: unknown[] }) =>
        sql.strings.join('?').includes('app.push_targets(')
          ? (sql.values[1] as string[]).map((user) => ({ token_id: `t-${user}`, user_id: user, token: `ExponentPushToken[${user}xxxxxx]`, locale: 'sv', timezone: 'Europe/Stockholm' }))
          : [],
      );
      tx.$executeRaw.mockResolvedValue(1);
    });

    const messages = () => expo.send.mock.calls.flatMap((call) => call[0] as Array<{ to: string; body: string; data: { notificationId: string } }>);
    const pushed = () => messages().map((one) => one.to);

    it('stops the push of a row that was planned before the pupil came of age', async () => {
      // The mail is sent first, and the pupil's day comes while it is on its way.
      fetchMock.mockImplementation(async () => {
        store.hidden.add('n-a-u1');
        return { ok: true, status: 200 };
      });
      await run([entry('a', ['u1', 'u2'])]);
      expect(pushed()).toEqual(['ExponentPushToken[u2xxxxxx]']);
    });

    it('sends the push for the child who is not of age, with no number and naming that child’s notice', async () => {
      // Planned for two children; one of them comes of age while the mail is on its way.
      fetchMock.mockImplementation(async () => {
        store.hidden.add('n-a-u1');
        return { ok: true, status: 200 };
      });
      await run([entry('a', ['u1']), entry('b', ['u1'], { email: undefined })]);
      expect(messages().map((one) => [one.to, one.body, one.data.notificationId])).toEqual([
        ['ExponentPushToken[u1xxxxxx]', 'Oanmäld frånvaro 1 mars. Öppna appen för att se mer.', 'n-b-u1'],
      ]);
    });
  });
});

describe('the plural of a push that can be held back for one pupil', () => {
  const meta = { date: '2027-03-01', startDate: '2027-03-01', endDate: '2027-03-02', status: 'APPROVED' };

  it.each(['ABSENCE_UNREPORTED', 'ABSENCE_WATCH_DIGEST', 'LEAVE_DECIDED', 'LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER', 'LEAVE_CONSENT_REFUSED'] as const)(
    'states no number: %s',
    (type) => {
      for (const locale of ['sv', 'en'] as const) {
        const two = pushText(type, meta, locale, 'Europe/Stockholm', 2);
        expect(pushText(type, meta, locale, 'Europe/Stockholm', 7)).toEqual(two);
      }
    },
  );
});

describe('OutboundQueue.withheldAbsenceNotices', () => {
  it('asks the delivery’s door about the school’s notifications', async () => {
    const tx = createTxMock();
    tx.$queryRaw.mockResolvedValue([{ notification_id: 'n-1' }]);
    const queue = new OutboundQueue(createPrismaMock(tx) as unknown as PrismaService);
    await expect(queue.withheldAbsenceNotices(SCHOOL, ['n-1', 'n-2'])).resolves.toEqual(new Set(['n-1']));
    const sql = tx.$queryRaw.mock.calls[0]![0] as { strings: string[]; values: unknown[] };
    expect(sql.strings.join('?')).toContain('FROM app.outbound_withheld_absence_notices(?::uuid, ?::uuid[])');
    expect(sql.values).toEqual([SCHOOL, ['n-1', 'n-2']]);
  });
});
