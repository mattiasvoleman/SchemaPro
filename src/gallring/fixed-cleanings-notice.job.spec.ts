import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createPrismaMock, createTxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { JobRunner } from '../jobs/job-runner';
import type { NotificationsService } from '../notifications/notifications.service';
import {
  FIXED_CLEANINGS_NOTICE_HOUR_LOCAL,
  FIXED_CLEANINGS_NOTICE_INTERVAL_MS,
  FIXED_CLEANINGS_NOTICE_JOB,
  FIXED_CLEANINGS_NOTICE_SCHOOLS_PER_TICK,
  noticeEntries,
  noticeSentences,
  phaseOf,
  type NoticeRow,
} from './fixed-cleanings-notice';
import { FixedCleaningsNoticeJob } from './fixed-cleanings-notice.job';

/*
 * P4: the notice that the fixed cleanings are paused. The rules (who, when, how many times) are the database's and are held by sections 608 and 608o of the RLS suite;
 * this holds what the job does with its answers: asks for the schools, claims them, has each school's notices written, hands them over after the commit, and survives a school that fails.
 */

type Statement = { strings: string[]; values: unknown[] };
const sql = (statement: unknown) => (statement as Statement).strings.join('?');
const config = (background: boolean) => ({ get: () => ({ background }) }) as unknown as ConfigService;

const row = (n: number, phase = 'AHEAD', email: string | null = `rektor${n}@example.invalid`): NoticeRow => ({
  notification_id: `notice-${n}`,
  user_id: `rektor-${n}`,
  email,
  meta: { phase, pausedFrom: '2027-01-01' },
});

function night(options: { due?: string[]; skipped?: string[]; notices?: Record<string, NoticeRow[]>; failFor?: string; failList?: boolean } = {}) {
  const tx = createTxMock();
  const prisma = createPrismaMock(tx);
  const events: string[] = [];
  tx.$queryRaw = jest.fn(async (statement: unknown) => {
    const text = sql(statement);
    const school = (statement as Statement).values[0] as string;
    if (text.includes('app.fixed_cleanings_notice_schools()')) {
      events.push('list');
      if (options.failList) throw Object.assign(new Error('boom'), { name: 'PrismaClientKnownRequestError' });
      return [...(options.due ?? []).map((school_id) => ({ school_id, skipped: false })), ...(options.skipped ?? []).map((school_id) => ({ school_id, skipped: true }))];
    }
    if (text.includes('app.fixed_cleanings_notify(')) {
      events.push(`notify:${school}`);
      if (school === options.failFor) throw Object.assign(new Error('boom'), { name: 'PrismaClientKnownRequestError' });
      return options.notices?.[school] ?? [];
    }
    return [];
  });
  (prisma.withDeliveryService as jest.Mock).mockImplementation(async (fn: (client: unknown) => Promise<unknown>) => {
    const result = await fn(tx);
    events.push('commit');
    return result;
  });
  const runner = new JobRunner();
  const claim = jest.spyOn(runner, 'claimNightly').mockImplementation(async (_job, _hour, ids) => ids.map((schoolId) => ({ schoolId, localDay: new Date('2026-12-26T00:00:00Z') })));
  const finish = jest.spyOn(runner, 'finishNightly').mockResolvedValue();
  const settled = jest.spyOn(runner, 'settled');
  const notifications = { deliverCommitted: jest.fn((_entries: unknown) => void events.push('deliver')) };
  const job = new FixedCleaningsNoticeJob(prisma as unknown as PrismaService, notifications as unknown as NotificationsService, config(true), runner);
  return { job, runner, claim, finish, settled, notifications, events };
}

describe('FixedCleaningsNoticeJob', () => {
  let spies: jest.SpyInstance[];
  beforeEach(() => {
    spies = (['log', 'warn'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
  });
  afterEach(() => spies.forEach((spy) => spy.mockRestore()));

  it('registers every five minutes only when GALLRING_BACKGROUND is on, and leaves on shutdown', () => {
    const runner = new JobRunner();
    const register = jest.spyOn(runner, 'register');
    const prisma = createPrismaMock(createTxMock()) as unknown as PrismaService;
    const notifications = {} as NotificationsService;
    const off = new FixedCleaningsNoticeJob(prisma, notifications, config(false), runner);
    off.onModuleInit();
    expect(off.scheduled).toBe(false);
    const on = new FixedCleaningsNoticeJob(prisma, notifications, config(true), runner);
    on.onModuleInit();
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ name: FIXED_CLEANINGS_NOTICE_JOB, intervalMs: FIXED_CLEANINGS_NOTICE_INTERVAL_MS }));
    expect(FIXED_CLEANINGS_NOTICE_JOB).toBe('fixed-cleanings-notice');
    expect(FIXED_CLEANINGS_NOTICE_INTERVAL_MS).toBe(5 * 60 * 1000);
    expect(FIXED_CLEANINGS_NOTICE_HOUR_LOCAL).toBe(7);
    expect(FIXED_CLEANINGS_NOTICE_SCHOOLS_PER_TICK).toBe(10);
    expect(on.scheduled).toBe(true);
    on.onModuleDestroy();
    expect(on.scheduled).toBe(false);
    // Never scheduled without a runner, and a ConfigService that says nothing is off.
    new FixedCleaningsNoticeJob(prisma, notifications, config(true)).onModuleInit();
    new FixedCleaningsNoticeJob(prisma, notifications, { get: () => undefined } as unknown as ConfigService, runner).onModuleInit();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('asks for the schools and does nothing else on a day no school is due one: no claim, nothing written, nothing delivered', async () => {
    const { job, claim, finish, notifications, events, settled } = night({ due: [] });
    await job.tick();
    expect(events).toEqual(['list', 'commit']);
    expect(claim).not.toHaveBeenCalled();
    expect(finish).not.toHaveBeenCalled();
    expect(notifications.deliverCommitted).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledWith(FIXED_CLEANINGS_NOTICE_JOB, expect.any(Date), { ok: true, counts: { schools: 0 } });
  });

  it('claims the due schools at 07:00 local, at most ten, has each written, and hands the notices over only after the commit that wrote them', async () => {
    const { job, claim, finish, notifications, events, settled } = night({ due: ['s1', 's2'], notices: { s1: [row(1), row(2)], s2: [row(3, 'STARTED')] } });
    const at = new Date('2026-12-26T06:30:00Z');
    await job.tick(at);
    expect(claim).toHaveBeenCalledWith(FIXED_CLEANINGS_NOTICE_JOB, 7, ['s1', 's2'], 10, at);
    expect(events).toEqual(['list', 'commit', 'notify:s1', 'commit', 'deliver', 'notify:s2', 'commit', 'deliver']);
    expect(notifications.deliverCommitted).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenCalledTimes(2);
    expect(finish).toHaveBeenCalledWith(FIXED_CLEANINGS_NOTICE_JOB, 's1', new Date('2026-12-26T00:00:00Z'), expect.any(Date));
    expect(settled).toHaveBeenCalledWith(FIXED_CLEANINGS_NOTICE_JOB, expect.any(Date), { ok: true, counts: { schools: 2, failed: 0, notices: 3 } });
  });

  it('hands nothing over, and still marks the night done, for a school whose administrators have all been told', async () => {
    const { job, finish, notifications } = night({ due: ['s1'], notices: { s1: [] } });
    await job.tick();
    expect(notifications.deliverCommitted).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it('logs a school that fails by its id and the class of the error, leaves its claim for the retry, and goes on to the next', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const { job, finish, notifications, settled } = night({ due: ['bad', 'good'], notices: { good: [row(1)] }, failFor: 'bad' });
    await job.tick();
    expect(warn).toHaveBeenCalledWith('Fixed cleanings notice failed [school=bad, PrismaClientKnownRequestError]');
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(FIXED_CLEANINGS_NOTICE_JOB, 'good', expect.any(Date), expect.any(Date));
    expect(notifications.deliverCommitted).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith(FIXED_CLEANINGS_NOTICE_JOB, expect.any(Date), { ok: true, counts: { schools: 2, failed: 1, notices: 1 } });
  });

  it('leaves out a school whose time zone the database does not know, counts it, and says so once and not at every tick (g750 F4)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const { job, claim, settled } = night({ due: ['s1'], skipped: ['bad'], notices: { s1: [row(1)] } });

    await job.tick();
    await job.tick();

    // Only the school that is fine is claimed, in both ticks.
    expect(claim.mock.calls.map((call) => call[2])).toEqual([['s1'], ['s1']]);
    expect(settled).toHaveBeenLastCalledWith(FIXED_CLEANINGS_NOTICE_JOB, expect.any(Date), { ok: true, counts: { schools: 1, failed: 0, notices: 1, skipped: 1 } });
    const said = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('Fixed cleanings notice skipped'));
    expect(said).toEqual(['Fixed cleanings notice skipped a school whose time zone the database does not know [school=bad]']);
  });

  it('counts a skipped school even when no other school is due', async () => {
    const { job, claim, settled } = night({ due: [], skipped: ['bad'] });

    await job.tick();

    expect(claim).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledWith(FIXED_CLEANINGS_NOTICE_JOB, expect.any(Date), { ok: true, counts: { schools: 0, skipped: 1 } });
  });

  it('never throws from a tick: a list that cannot be read is a failed pass, told to the runner, and the next tick runs', async () => {
    const { job, settled } = night({ failList: true });
    await expect(job.tick()).resolves.toBeUndefined();
    expect(settled).toHaveBeenCalledWith(FIXED_CLEANINGS_NOTICE_JOB, expect.any(Date), { ok: false, error: 'PrismaClientKnownRequestError' });
    await expect(job.tick()).resolves.toBeUndefined();
    expect(settled).toHaveBeenCalledTimes(2);
  });

  it('lets a tick that arrives while one runs wait for it instead of running a second', async () => {
    const { job, events } = night({ due: [] });
    await Promise.all([job.tick(), job.tick()]);
    expect(events.filter((event) => event === 'list')).toHaveLength(1);
  });
});

describe('the notice as the delivery has it', () => {
  it('reads the phase a row says, and a phase it does not know as the milder, a week ahead', () => {
    expect(phaseOf({ phase: 'STARTED' })).toBe('STARTED');
    expect(phaseOf({ phase: 'AHEAD' })).toBe('AHEAD');
    expect(phaseOf({})).toBe('AHEAD');
    expect(phaseOf({ phase: 'SOMETHING' })).toBe('AHEAD');
  });

  it('is one entry for everyone who hears the same, to its recipients and, for those who have an address, as a mail in both languages', () => {
    const entries = noticeEntries('school-1', [row(1), row(2, 'AHEAD', null), row(3)]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      schoolId: 'school-1',
      type: 'FIXED_CLEANINGS_PAUSE',
      meta: { phase: 'AHEAD', pausedFrom: '2027-01-01' },
      recipients: [
        { userId: 'rektor-1', notificationId: 'notice-1' },
        { userId: 'rektor-2', notificationId: 'notice-2' },
        { userId: 'rektor-3', notificationId: 'notice-3' },
      ],
      email: { subject: 'Fixed cleanings / Fasta städningar', recipients: [{ userId: 'rektor-1', email: 'rektor1@example.invalid' }, { userId: 'rektor-3', email: 'rektor3@example.invalid' }] },
    });
    expect(entries[0]!.email!.body).toBe(`${noticeSentences('AHEAD').en}\n\n${noticeSentences('AHEAD').sv}`);
  });

  it('is one entry for each phase, since an entry has one text', () => {
    const entries = noticeEntries('school-1', [row(1, 'AHEAD'), row(2, 'STARTED')]);
    expect(entries.map((entry) => entry.meta['phase'])).toEqual(['AHEAD', 'STARTED']);
    expect(entries[1]!.email!.body).toContain('Since 1 January 2027 the fixed cleanings are paused for a school that has not decided');
    expect(entries[1]!.email!.body).toContain('Sedan 1 januari 2027 är de fasta städningarna pausade för en skola som inte har beslutat');
  });

  it('says no figure and no person: the sentences carry the date and the page to decide on, nothing else', () => {
    for (const phase of ['AHEAD', 'STARTED'] as const) {
      const { en, sv } = noticeSentences(phase);
      expect(en).toContain('1 January 2027');
      expect(sv).toContain('1 januari 2027');
      expect(en).toContain('Data protection');
      expect(sv).toContain('Dataskydd');
      expect(`${en} ${sv}`.replace('1 January 2027', '').replace('1 januari 2027', '')).not.toMatch(/\d/);
    }
  });

  it('is no entry at all for no rows', () => {
    expect(noticeEntries('school-1', [])).toEqual([]);
  });
});
