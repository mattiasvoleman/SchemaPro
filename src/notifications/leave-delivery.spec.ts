import { createPrismaMock, createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { MemoryOutbound } from '../../test/utils/outbound-memory';
import type { PrismaService } from '../database/prisma.service';
import { NotificationDeliveryService } from './notification-delivery.service';
import type { OutboxEntry, OutboxSettled } from './notification-outbox';
import { askedRequestOf, LEAVE_GUARDIAN_TYPES, namingTheSchool } from './leave-delivery';

/*
 * K6b: a mail or a push that asks something about a leave request is not sent once the
 * request no longer waits, and the leave mails name the school.
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const REQUEST = '11111111-1111-4111-8111-111111111111';
const OTHER_REQUEST = '22222222-2222-4222-8222-222222222222';

/** A mentor's LEAVE_REQUESTED about one request, or any type's entry with the request in its meta. */
const notice = (requestId: string, people: string[], overrides: Partial<OutboxEntry> = {}): OutboxEntry => ({
  schoolId: SCHOOL,
  type: 'LEAVE_REQUESTED',
  meta: { leaveRequestId: requestId, startDate: '2027-03-01', endDate: '2027-03-02' },
  recipients: people.map((userId) => ({ userId, notificationId: `n-${requestId.slice(0, 4)}-${userId}` })),
  email: { subject: 'S', body: 'B', recipients: [] },
  ...overrides,
});

describe('askedRequestOf', () => {
  it('is the request of a notice that asks something, and nothing for what tells an outcome or for any other type', () => {
    const meta = { leaveRequestId: REQUEST };
    for (const type of ['LEAVE_REQUESTED', 'LEAVE_CONSENT_REQUESTED', 'LEAVE_CONSENT_REMINDER'] as const) {
      expect(askedRequestOf({ type, meta })).toBe(REQUEST);
    }
    for (const type of ['LEAVE_DECIDED', 'LEAVE_CONSENT_REFUSED', 'LESSON_CANCELLED', 'TEACHER_ABSENCE_REPORTED'] as const) {
      expect(askedRequestOf({ type, meta })).toBeNull();
    }
  });

  it('is nothing for a meta that names no request, or one that is not an id (the database would refuse the question)', () => {
    expect(askedRequestOf({ type: 'LEAVE_REQUESTED', meta: {} })).toBeNull();
    expect(askedRequestOf({ type: 'LEAVE_REQUESTED', meta: { leaveRequestId: "x'; --" } })).toBeNull();
    expect(askedRequestOf({ type: 'LEAVE_REQUESTED', meta: { leaveRequestId: 7 } })).toBeNull();
  });
});

describe('namingTheSchool', () => {
  const mail = { subject: 'Ny ledighetsansökan', body: 'Text' };

  it('puts the school before the subject and says it first in the text', () => {
    expect(namingTheSchool(mail, 'Solskolan')).toEqual({ subject: 'Solskolan: Ny ledighetsansökan', body: 'School / Skola: Solskolan\n\nText' });
  });

  it('keeps a line break out of the subject, and leaves the mail as it was for a name that is only space', () => {
    expect(namingTheSchool(mail, 'Sol\r\n\u2028skolan').subject).toBe('Sol skolan: Ny ledighetsansökan');
    expect(namingTheSchool(mail, '  \n ')).toEqual(mail);
  });
});

describe('NotificationDeliveryService and leave requests', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let store: MemoryOutbound;
  let delivery: NotificationDeliveryService;
  let fetchMock: jest.Mock;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    tx.$queryRaw.mockResolvedValue([]);
    store = new MemoryOutbound();
    store.schools.set(SCHOOL, 'Solskolan');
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

  const run = async (batch: OutboxEntry[], settled?: OutboxSettled) => {
    await delivery.enqueue(batch, settled);
    await delivery.idle();
  };
  const sent = () => fetchMock.mock.calls.map((call) => JSON.parse((call[1] as { body: string }).body) as { subject: string; text: string; bcc: string[] });

  it('names the school in every leave mail, and in the one about a teacher’s absence, and in no other', async () => {
    await run([
      notice(REQUEST, ['u1']),
      notice(OTHER_REQUEST, ['u2'], { type: 'LEAVE_DECIDED', email: { subject: 'D', body: 'B', recipients: [] } }),
      notice(REQUEST, ['u3'], { type: 'TEACHER_ABSENCE_REPORTED', meta: {}, email: { subject: 'T', body: 'B', recipients: [] } }),
      notice(REQUEST, ['u3'], { type: 'LESSON_CANCELLED', meta: {}, email: { subject: 'L', body: 'B', recipients: [] } }),
    ]);
    expect(sent().map((mail) => mail.subject)).toEqual(['Solskolan: S', 'Solskolan: D', 'Solskolan: T', 'L']);
    expect(sent()[0]!.text).toBe('School / Skola: Solskolan\n\nB');
    expect(sent()[3]!.text).toBe('B');
  });

  it('writes the name into the row, so that a retry sends the same mail', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}), headers: { get: () => null } });
    await run([notice(REQUEST, ['u1'])]);
    store.schools.set(SCHOOL, 'Nytt namn');
    store.forward(60 * 60 * 1000);
    delivery.kick();
    await delivery.idle();
    expect(sent().map((mail) => mail.subject)).toEqual(['Solskolan: S', 'Solskolan: S']);
  });

  it('sends the mail without a name rather than not at all when the name cannot be read', async () => {
    store.failNext = 'schoolName';
    await run([notice(REQUEST, ['u1'])]);
    expect(sent().map((mail) => mail.subject)).toEqual(['S']);
  });

  it('asks for no name where no mail names the school', async () => {
    const asked = jest.spyOn(store, 'schoolName');
    await run([notice(REQUEST, ['u1'], { type: 'LESSON_CANCELLED', meta: {} })]);
    expect(asked).not.toHaveBeenCalled();
  });

  it('asks nothing about requests for a row that asks nobody anything about one', async () => {
    await run([notice(REQUEST, ['u1'], { type: 'LESSON_CANCELLED', meta: {} }), notice(REQUEST, ['u2'], { type: 'LEAVE_DECIDED' })]);
    expect(store.closedCalls).toEqual([]);
    expect(sent()).toHaveLength(2);
  });

  it('sends nothing about a request that no longer waits, and tells whoever asked that all went', async () => {
    store.closed.add(REQUEST);
    const told: boolean[] = [];
    await run([notice(REQUEST, ['u1', 'u2'])], (delivered) => told.push(delivered));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.count('DONE')).toBe(1);
    expect(told).toEqual([true]);
  });

  it('sends the open one’s mail and not the closed one’s, in one row', async () => {
    store.closed.add(REQUEST);
    await run([notice(REQUEST, ['u1']), notice(OTHER_REQUEST, ['u2'])]);
    expect(sent().map((mail) => mail.bcc)).toEqual([['u2@example.invalid']]);
  });

  it('never holds back what tells an outcome', async () => {
    store.closed.add(REQUEST);
    await run([
      notice(REQUEST, ['u1'], { type: 'LEAVE_DECIDED' }),
      notice(REQUEST, ['u2'], { type: 'LEAVE_CONSENT_REFUSED' }),
    ]);
    expect(sent()).toHaveLength(2);
  });

  it('stops a mail that waited out the provider’s outage once the request is closed', async () => {
    // Resend is down: the row is planned, the mail is handed back to be tried again.
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}), headers: { get: () => null } });
    const told: boolean[] = [];
    await run([notice(REQUEST, ['u1'])], (delivered) => told.push(delivered));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.count('PENDING')).toBe(1);
    // The family takes the request back while it waits to be tried again.
    store.closed.add(REQUEST);
    store.forward(60 * 60 * 1000);
    delivery.kick();
    await delivery.idle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.count('DONE')).toBe(1);
    expect(told).toEqual([true]);
    expect(store.rows[0]).toMatchObject({ mailDone: 1, mailsSent: 0, mailsFailed: 0 });
  });

  it('asks again before each packet, so a request closed while the row is being sent stops the packets that remain', async () => {
    fetchMock.mockImplementation(async () => {
      store.closed.add(OTHER_REQUEST);
      return { ok: true, status: 200 };
    });
    await run([notice(REQUEST, ['u1']), notice(OTHER_REQUEST, ['u2'])]);
    expect(sent().map((mail) => mail.bcc)).toEqual([['u1@example.invalid']]);
    expect(store.rows[0]).toMatchObject({ mailDone: 2, mailsSent: 1 });
  });

  // Of age (20270402090000): what would go to a guardian of the pupil is not sent, whatever it tells.
  const hiddenId = (requestId: string, userId: string) => `n-${requestId.slice(0, 4)}-${userId}`;

  it('sends nothing to a guardian about a pupil who has come of age, also what tells an outcome', async () => {
    store.hidden.add(hiddenId(REQUEST, 'u1'));
    const told: boolean[] = [];
    await run([notice(REQUEST, ['u1'], { type: 'LEAVE_DECIDED' }), notice(OTHER_REQUEST, ['u2'], { type: 'LEAVE_DECIDED' })], (delivered) => told.push(delivered));
    expect(sent().map((mail) => mail.bcc)).toEqual([['u2@example.invalid']]);
    expect(told).toEqual([true]);
  });

  it('sends a consent request to the guardians left, and none when both are hidden', async () => {
    store.hidden.add(hiddenId(REQUEST, 'u1'));
    await run([notice(REQUEST, ['u1', 'u2'], { type: 'LEAVE_CONSENT_REQUESTED' })]);
    expect(sent().map((mail) => mail.bcc)).toEqual([['u2@example.invalid']]);

    fetchMock.mockClear();
    store.hidden.add(hiddenId(OTHER_REQUEST, 'u1'));
    store.hidden.add(hiddenId(OTHER_REQUEST, 'u2'));
    await run([notice(OTHER_REQUEST, ['u1', 'u2'], { type: 'LEAVE_CONSENT_REQUESTED' })]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops a mail that waited out an outage once the pupil has come of age', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}), headers: { get: () => null } });
    await run([notice(REQUEST, ['u1'], { type: 'LEAVE_DECIDED' })]);
    expect(store.count('PENDING')).toBe(1);
    store.hidden.add(hiddenId(REQUEST, 'u1'));
    store.forward(60 * 60 * 1000);
    delivery.kick();
    await delivery.idle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.count('DONE')).toBe(1);
    expect(store.rows[0]).toMatchObject({ mailDone: 1, mailsSent: 0, mailsFailed: 0 });
  });

  it('asks about guardians only where a notice can be theirs', async () => {
    const asked = jest.spyOn(store, 'hiddenLeaveNotices');
    await run([notice(REQUEST, ['u1']), notice(REQUEST, ['u2'], { type: 'LESSON_CANCELLED', meta: {} })]);
    expect(asked).not.toHaveBeenCalled();
  });

  // Person by person, for every notice about leave a guardian is sent: who may still have it does, also when the packet was
  // planned for somebody who since may not.
  it.each([...LEAVE_GUARDIAN_TYPES])('leaves one guardian out of a waiting %s mail and sends it to the other', async (type) => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}), headers: { get: () => null } });
    await run([notice(REQUEST, ['u1', 'u2'], { type: type as OutboxEntry['type'] })]);
    store.hidden.add(hiddenId(REQUEST, 'u1'));
    store.forward(60 * 60 * 1000);
    delivery.kick();
    await delivery.idle();
    expect(sent().map((mail) => mail.bcc)).toEqual([['u1@example.invalid', 'u2@example.invalid'], ['u2@example.invalid']]);
    expect(store.rows[0]).toMatchObject({ mailDone: 1, mailsSent: 1, mailsFailed: 0 });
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

    const pushed = () => expo.send.mock.calls.flatMap((call) => call[0] as Array<{ to: string; body: string }>);

    it('pushes nothing about a closed request, and counts only what still waits', async () => {
      store.closed.add(REQUEST);
      await run([notice(REQUEST, ['u1', 'u2'], { email: undefined }), notice(OTHER_REQUEST, ['u1'], { email: undefined })]);
      expect(pushed().map((push) => push.to)).toEqual(['ExponentPushToken[u1xxxxxx]']);
      expect(pushed()[0]!.body).not.toMatch(/^2 /);
    });

    it('stops the push of a row that was planned before the request was closed', async () => {
      // The mail is sent first, and the request is closed while it is on its way: the row's push is not.
      fetchMock.mockImplementation(async () => {
        store.closed.add(REQUEST);
        return { ok: true, status: 200 };
      });
      await run([notice(REQUEST, ['u1'])]);
      expect(sent()).toHaveLength(1);
      expect(expo.send).not.toHaveBeenCalled();
      expect(store.count('DONE')).toBe(1);
    });

    it('pushes nothing to a guardian about a pupil who has come of age', async () => {
      store.hidden.add(hiddenId(REQUEST, 'u1'));
      await run([notice(REQUEST, ['u1', 'u2'], { type: 'LEAVE_DECIDED', email: undefined })]);
      expect(pushed().map((push) => push.to)).toEqual(['ExponentPushToken[u2xxxxxx]']);
    });

    it('stops the push of a row that was planned before the pupil came of age', async () => {
      // The mail is sent first, and the pupil's day comes while it is on its way: the row's push is not, since it asks again.
      fetchMock.mockImplementation(async () => {
        store.hidden.add(hiddenId(REQUEST, 'u1'));
        return { ok: true, status: 200 };
      });
      await run([notice(REQUEST, ['u1'], { type: 'LEAVE_DECIDED' })]);
      expect(sent()).toHaveLength(1);
      expect(expo.send).not.toHaveBeenCalled();
      expect(store.count('DONE')).toBe(1);
    });

    it.each([...LEAVE_GUARDIAN_TYPES])('sends a %s push that covers another child’s request too, naming that one', async (type) => {
      fetchMock.mockImplementation(async () => {
        store.hidden.add(hiddenId(REQUEST, 'u1'));
        return { ok: true, status: 200 };
      });
      await run([
        notice(REQUEST, ['u1'], { type: type as OutboxEntry['type'] }),
        notice(OTHER_REQUEST, ['u1'], { type: type as OutboxEntry['type'], email: undefined }),
      ]);
      const messages = expo.send.mock.calls.flatMap((call) => call[0] as Array<{ to: string; data: { notificationId: string } }>);
      expect(messages.map((one) => [one.to, one.data.notificationId])).toEqual([['ExponentPushToken[u1xxxxxx]', hiddenId(OTHER_REQUEST, 'u1')]]);
    });

    it.each([
      ['first', REQUEST, OTHER_REQUEST],
      ['last', OTHER_REQUEST, REQUEST],
    ])('pushes nothing where the pupil of age is in the %s request and the other request is closed', async (_where, ofAge, closed) => {
      fetchMock.mockImplementation(async () => {
        store.hidden.add(hiddenId(ofAge, 'u1'));
        store.closed.add(closed);
        return { ok: true, status: 200 };
      });
      const reminder = { type: 'LEAVE_CONSENT_REMINDER' as const };
      await run([notice(REQUEST, ['u1'], reminder), notice(OTHER_REQUEST, ['u1'], { ...reminder, email: undefined })]);
      expect(expo.send).not.toHaveBeenCalled();
    });

    it('keeps a push that covers two requests while one of them waits', async () => {
      fetchMock.mockImplementation(async () => {
        store.closed.add(REQUEST);
        return { ok: true, status: 200 };
      });
      await run([notice(REQUEST, ['u1']), notice(OTHER_REQUEST, ['u1'], { email: undefined })]);
      expect(pushed().map((push) => push.to)).toEqual(['ExponentPushToken[u1xxxxxx]']);
    });
  });
});
