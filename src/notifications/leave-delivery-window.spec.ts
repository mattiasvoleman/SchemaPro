import { createPrismaMock, createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { MemoryOutbound } from '../../test/utils/outbound-memory';
import type { PrismaService } from '../database/prisma.service';
import { NotificationDeliveryService } from './notification-delivery.service';
import type { OutboxEntry } from './notification-outbox';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const REQUEST = '11111111-1111-4111-8111-111111111111';

const notice = (people: string[], overrides: Partial<OutboxEntry> = {}): OutboxEntry => ({
  schoolId: SCHOOL,
  type: 'LEAVE_REQUESTED',
  meta: { leaveRequestId: REQUEST, startDate: '2027-03-01', endDate: '2027-03-02' },
  recipients: people.map((userId) => ({ userId, notificationId: `n-${userId}` })),
  email: { subject: 'S', body: 'B', recipients: [] },
  ...overrides,
});

describe('leave notices: the window between the question and the send (K6b, g691)', () => {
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

  it('does not mail a request that was taken back while its mail waited for its place in the pace', async () => {
    delivery = new NotificationDeliveryService(prisma as unknown as PrismaService, undefined, undefined, undefined, store);
    delivery.emailIntervalMs = 40;
    delivery.pushIntervalMs = 0;
    // The database says: wait 150 ms for the place. The family takes the request back after 50 ms.
    store.slots = [150];
    setTimeout(() => store.closed.add(REQUEST), 50);
    await delivery.enqueue([notice(['u1'])]);
    await delivery.idle();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not lose a push when the question about its request fails: the row is handed back with the packet still to send', async () => {
    const expo = { send: jest.fn(async (messages: unknown[]) => messages.map((_m, i) => ({ status: 'ok', id: `ticket-${i}-abc` }))), receipts: jest.fn() };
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
    const real = store.closedLeaveRequests.bind(store);
    let calls = 0;
    jest.spyOn(store, 'closedLeaveRequests').mockImplementation(async (school, ids) => {
      calls += 1;
      if (calls === 2) throw new Error('the database blinked');
      return real(school, ids);
    });
    await delivery.enqueue([notice(['u1'], { email: undefined })]);
    await delivery.idle();
    // The question failed; the row is handed back and tried again.
    store.forward(60 * 60 * 1000);
    delivery.kick();
    await delivery.idle();
    expect(expo.send).toHaveBeenCalledTimes(1);
  });
});
