import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createPrismaMock, createTxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { JobRunner } from '../jobs/job-runner';
import type { OutboxEntry } from '../notifications/notification-outbox';
import type { NotificationsService } from '../notifications/notifications.service';
import { COMING_DIGEST_BODY, comingDigestEntries, type ComingDigestRow } from './coming-digest-notices';
import { COMING_DIGEST_HOUR_LOCAL, COMING_DIGEST_INTERVAL_MS, COMING_DIGEST_JOB, COMING_DIGEST_SCHOOLS_PER_TICK } from './coming-digest';
import { ComingDigestJob } from './coming-digest.job';

type Statement = { strings: string[]; values: unknown[] };
const sql = (statement: unknown) => (statement as Statement).strings.join('?');
const config = (background: boolean) => ({ get: () => ({ background }) }) as unknown as ConfigService;

const row = (n: number, email: string | null = `p${n}@example.invalid`): ComingDigestRow => ({
  notification_id: `notice-${n}`,
  user_id: `person-${n}`,
  email,
  meta: { day: '2027-01-12' },
});

/** A database stand-in for one afternoon: which schools have the summary on and what each run writes. */
function afternoon(options: { schools?: string[]; written?: Record<string, ComingDigestRow[]>; fail?: string } = {}) {
  const tx = createTxMock();
  const prisma = createPrismaMock(tx);
  const events: string[] = [];
  const calls: Array<{ text: string; values: unknown[] }> = [];
  tx.$executeRaw = jest.fn(async (statement: unknown) => {
    events.push(`exec:${(Array.isArray(statement) ? statement.join('?') : sql(statement)).trim()}`);
    return 0;
  });
  tx.$queryRaw = jest.fn(async (statement: unknown) => {
    const text = sql(statement);
    const values = (statement as Statement).values;
    calls.push({ text, values });
    if (text.includes('app.coming_digest_schools()')) return (options.schools ?? []).map((id) => ({ id }));
    if (text.includes('app.coming_digest(')) {
      const school = values[0] as string;
      events.push(`run:${school}`);
      if (school === options.fail) throw Object.assign(new Error('boom'), { name: 'PrismaClientKnownRequestError' });
      return options.written?.[school] ?? [];
    }
    return [];
  });
  (prisma.withDeliveryService as jest.Mock).mockImplementation(async (fn: (client: unknown) => Promise<unknown>) => {
    const result = await fn(tx);
    events.push('commit');
    return result;
  });
  const runner = new JobRunner();
  const claim = jest
    .spyOn(runner, 'claimNightly')
    .mockImplementation(async (_job, _hour, ids) => ids.map((schoolId) => ({ schoolId, localDay: new Date('2027-01-12T00:00:00Z') })));
  const finish = jest.spyOn(runner, 'finishNightly').mockResolvedValue();
  const settled = jest.spyOn(runner, 'settled');
  const delivered: OutboxEntry[][] = [];
  const notifications = {
    deliverCommitted: jest.fn((entries: OutboxEntry[]) => {
      events.push('deliver');
      delivered.push(entries);
    }),
  };
  const job = new ComingDigestJob(prisma as unknown as PrismaService, notifications as unknown as NotificationsService, config(true), runner);
  return { job, calls, claim, finish, settled, delivered, events };
}

describe('ComingDigestJob', () => {
  let spies: jest.SpyInstance[];
  beforeEach(() => {
    spies = (['log', 'warn'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
  });
  afterEach(() => spies.forEach((spy) => spy.mockRestore()));

  it('registers every five minutes only when COMING_DIGEST_BACKGROUND is on, and leaves on shutdown', () => {
    const runner = new JobRunner();
    const register = jest.spyOn(runner, 'register');
    const prisma = createPrismaMock(createTxMock()) as unknown as PrismaService;
    const off = new ComingDigestJob(prisma, {} as NotificationsService, config(false), runner);
    off.onModuleInit();
    expect(off.scheduled).toBe(false);
    const on = new ComingDigestJob(prisma, {} as NotificationsService, config(true), runner);
    on.onModuleInit();
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ name: 'coming-digest', intervalMs: COMING_DIGEST_INTERVAL_MS }));
    expect(on.scheduled).toBe(true);
    on.onModuleDestroy();
    expect(on.scheduled).toBe(false);
  });

  it('claims the schools that have it on at 17:00 and runs each for the day the claim was made on', async () => {
    const { job, calls, claim, finish, delivered, events } = afternoon({ schools: ['a', 'b'], written: { a: [row(1), row(2, null)] } });
    const at = new Date('2027-01-12T16:05:00Z');
    await job.tick(at);
    expect(claim).toHaveBeenCalledWith(COMING_DIGEST_JOB, 17, ['a', 'b'], COMING_DIGEST_SCHOOLS_PER_TICK, at);
    expect(COMING_DIGEST_HOUR_LOCAL).toBe(17);
    expect(calls.filter((call) => call.text.includes('app.coming_digest(')).map((call) => call.values)).toEqual([
      ['a', '2027-01-12'],
      ['b', '2027-01-12'],
    ]);
    // Handed over only after the commit that wrote the notices, and nothing for a school with none.
    expect(events).toEqual([
      'commit',
      "exec:SET LOCAL statement_timeout = '9s'",
      'run:a',
      'commit',
      'deliver',
      "exec:SET LOCAL statement_timeout = '9s'",
      'run:b',
      'commit',
    ]);
    expect(delivered).toHaveLength(1);
    expect(finish.mock.calls.map((call) => call[1])).toEqual(['a', 'b']);
  });

  it('leaves a school that fails for the claim to retry and runs the next', async () => {
    const { job, finish, settled, delivered } = afternoon({ schools: ['a', 'b'], written: { b: [row(1)] }, fail: 'a' });
    await job.tick(new Date('2027-01-12T16:05:00Z'));
    expect(finish.mock.calls.map((call) => call[1])).toEqual(['b']);
    expect(delivered).toHaveLength(1);
    expect(settled).toHaveBeenCalledWith(COMING_DIGEST_JOB, expect.any(Date), { ok: true, counts: { schools: 2, failed: 1, notices: 1 } });
  });

  it('claims nothing when no school has it on', async () => {
    const { job, claim, settled } = afternoon();
    await job.tick();
    expect(claim).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledWith(COMING_DIGEST_JOB, expect.any(Date), { ok: true, counts: { schools: 0 } });
  });
});

describe('comingDigestEntries', () => {
  it('is one entry that says nothing about anybody, mailed to those with an address', () => {
    const [entry, ...rest] = comingDigestEntries('school', [row(1), row(2, null)]);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ schoolId: 'school', type: 'COMING_DIGEST', meta: { day: '2027-01-12' } });
    expect(entry!.recipients).toEqual([
      { userId: 'person-1', notificationId: 'notice-1' },
      { userId: 'person-2', notificationId: 'notice-2' },
    ]);
    expect(entry!.email).toMatchObject({ body: COMING_DIGEST_BODY, recipients: [{ userId: 'person-1', email: 'p1@example.invalid' }] });
    expect(entry!.email!.body).not.toMatch(/\d/);
  });

  it('is nothing for nobody', () => {
    expect(comingDigestEntries('school', [])).toEqual([]);
  });
});
