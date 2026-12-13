import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import { createPrismaMock, createTxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { JobRunner } from '../jobs/job-runner';
import type { SupabaseAdminService } from '../users/supabase-admin.service';
import { GALLRING_INTERVAL_MS, GALLRING_JOB, GallringJob, LOGIN_PARKED, LOGIN_PARKED_AFTER_NIGHTS, NIGHTLY_ROW_CAP, PURGE_BATCH, PURGE_BATCH_REGROW_AFTER, PURGE_BATCH_SHRINK, PURGE_LOCK_WAIT, SCHOOL_NIGHT_FAILED } from './gallring.job';

type Statement = { strings: string[]; values: unknown[] };
const sql = (statement: unknown) => (statement as Statement).strings.join('?');
const config = (background: boolean) => ({ get: () => ({ background }) }) as unknown as ConfigService;

/** The statement the database cancelled at its 5 s (57014), as the adapter raises it. */
const timedOut = () =>
  new Prisma.PrismaClientKnownRequestError('Raw query failed.', {
    code: 'P2010',
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: '57014' } } },
  });
/** A row another transaction holds, waited for as long as lock_timeout allows (55P03): not the clock of the batch. */
const lockedOut = () =>
  new Prisma.PrismaClientKnownRequestError('Raw query failed.', {
    code: 'P2010',
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: '55P03' } } },
  });
/** The 10 s transaction expiring around a batch (Prisma's P2028). */
const expired = () =>
  new Prisma.PrismaClientKnownRequestError('Transaction API error: A query cannot be executed on an expired transaction.', {
    code: 'P2028',
    clientVersion: 'test',
  });
/** No connection for the batch in time: not a question of its size. */
const noConnection = () =>
  new Prisma.PrismaClientKnownRequestError('Transaction API error: Unable to start a transaction in the given time.', {
    code: 'P2028',
    clientVersion: 'test',
  });

/**
 * A database stand-in for one night: `purges` says what each
 * app.gallring_purge call answers per kind, in order; `due` is
 * app.gallring_departed_due's list, and app.gallring_claim_person answers
 * each listed person's login unless `spared` names them (reactivated or
 * spared since the list was read).
 */
function night(
  options: {
    schools?: string[];
    /** Per kind, what each app.gallring_purge call answers in turn: a count, 'full' (as many as it was asked for), or the failure it raises. */
    purges?: Record<string, Array<number | 'full' | Error>>;
    /** Per kind, how many rows each app.gallring_purge call left because the database refused them (app.gallring_last_refused). */
    refusals?: Record<string, number[]>;
    due?: Array<{ user_id: string; auth_id: string; invited: boolean }>;
    spared?: string[];
    gone?: string[];
    failBegin?: string;
    /** People whose app.gallring_claim_person raises, and whether the list of the departed does. */
    failClaim?: string[];
    failDue?: boolean;
    /** What the claim says of a person's login (20270330090000): how many nights it failed before tonight, and whether the job should try it tonight. */
    claims?: Record<string, { failures?: number; attempt?: boolean; parked?: boolean }>;
  } = {},
) {
  const tx = createTxMock();
  const prisma = createPrismaMock(tx);
  const calls: Array<{ text: string; values: unknown[] }> = [];
  const purges = Object.fromEntries(Object.entries(options.purges ?? {}).map(([kind, answers]) => [kind, [...answers]]));
  const refusals = Object.fromEntries(Object.entries(options.refusals ?? {}).map(([kind, answers]) => [kind, [...answers]]));
  let lastRefused = 0;
  tx.$queryRaw = jest.fn(async (statement: unknown) => {
    const text = sql(statement);
    const values = (statement as Statement).values;
    calls.push({ text, values });
    if (text.includes('app.gallring_schools()')) return (options.schools ?? []).map((id) => ({ id }));
    if (text.includes('app.gallring_begin(')) {
      if (values[0] === options.failBegin) throw Object.assign(new Error('boom'), { name: 'PrismaClientKnownRequestError' });
      return [{ run: `run-${values[0] as string}` }];
    }
    if (text.includes('app.gallring_purge(')) {
      const answer = purges[values[1] as string]?.shift() ?? 0;
      lastRefused = refusals[values[1] as string]?.shift() ?? 0;
      if (answer instanceof Error) throw answer;
      return [{ n: answer === 'full' ? (values[2] as number) : answer }];
    }
    if (text.includes("current_setting('app.gallring_last_refused'")) return [{ rows: String(lastRefused) }];
    if (text.includes('app.gallring_departed_due(')) {
      if (options.failDue) throw new Error('the list failed');
      return (options.due ?? []).map(({ user_id }) => ({ user_id }));
    }
    if (text.includes('app.gallring_claim_person(')) {
      if (options.failClaim?.includes(values[1] as string)) throw new Error('the claim failed');
      const person = (options.due ?? []).find((p) => p.user_id === values[1]);
      if (!person || options.spared?.includes(person.user_id)) return [];
      const said = options.claims?.[person.user_id] ?? {};
      return [{ auth_id: person.auth_id, invited: person.invited, attempt: said.attempt ?? true, parked: said.parked ?? (said.failures ?? 0) >= LOGIN_PARKED_AFTER_NIGHTS }];
    }
    if (text.includes('app.gallring_login_failed(')) {
      // One more night for the person, as the database counts it (the claim's number before tonight, plus one).
      return [{ nights: (options.claims?.[values[1] as string]?.failures ?? 0) + 1 }];
    }
    if (text.includes('app.gallring_pseudonymise(')) {
      return [{ n: (values[1] as string[]).filter((id) => !options.gone?.includes(id)).length }];
    }
    return [];
  });
  tx.$executeRaw = jest.fn(async (statement: unknown) => {
    calls.push({ text: sql(statement), values: (statement as Statement).values });
    return 1;
  });
  const runner = new JobRunner();
  const claim = jest.spyOn(runner, 'claimNightly').mockImplementation(async (_job, _hour, ids) =>
    ids.map((schoolId) => ({ schoolId, localDay: new Date('2026-10-21T00:00:00Z') })),
  );
  const finish = jest.spyOn(runner, 'finishNightly').mockResolvedValue();
  const settled = jest.spyOn(runner, 'settled');
  const supabase = { isConfigured: true, deleteUser: jest.fn().mockResolvedValue(undefined) };
  const job = new GallringJob(prisma as unknown as PrismaService, supabase as unknown as SupabaseAdminService, config(true), runner);
  return { job, runner, calls, claim, finish, settled, supabase, prisma };
}

describe('GallringJob', () => {
  let spies: jest.SpyInstance[];
  beforeEach(() => {
    spies = (['log', 'warn'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
  });
  afterEach(() => spies.forEach((spy) => spy.mockRestore()));

  it('registers every five minutes only when GALLRING_BACKGROUND is on, and leaves on shutdown', () => {
    const runner = new JobRunner();
    const register = jest.spyOn(runner, 'register');
    const supabase = {} as SupabaseAdminService;
    const prisma = createPrismaMock(createTxMock()) as unknown as PrismaService;
    const off = new GallringJob(prisma, supabase, config(false), runner);
    off.onModuleInit();
    expect(off.scheduled).toBe(false);
    const on = new GallringJob(prisma, supabase, config(true), runner);
    on.onModuleInit();
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ name: GALLRING_JOB, intervalMs: GALLRING_INTERVAL_MS }));
    expect(on.scheduled).toBe(true);
    on.onModuleDestroy();
    expect(on.scheduled).toBe(false);
  });

  it('claims nothing and removes nothing while no school has decided a period', async () => {
    const { job, calls, claim, settled } = night();
    await job.tick();
    expect(calls.map((c) => c.text).join()).toContain('app.gallring_schools()');
    expect(calls).toHaveLength(1);
    expect(claim).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), { ok: true, counts: { schools: 0 } });
  });

  it('runs a claimed school\'s night: every row kind in batches until a call takes nothing, then the people, then finish', async () => {
    const { job, calls, claim, finish, settled } = night({
      schools: ['s1'],
      purges: { ATTENDANCE: [PURGE_BATCH, PURGE_BATCH, 7], NOTIFICATIONS: [0], CHANGE_LOGS: [3] },
    });
    await job.tick(new Date('2026-10-21T01:05:00Z'));
    expect(claim).toHaveBeenCalledWith(GALLRING_JOB, 3, ['s1'], 5, new Date('2026-10-21T01:05:00Z'));
    const purgeKinds = calls.filter((c) => c.text.includes('app.gallring_purge(')).map((c) => c.values[1]);
    // A call that comes back short is followed by one that says there is nothing more: a row that was refused is left in the batch that held it (g582-L-4).
    expect(purgeKinds).toEqual([
      'ATTENDANCE', 'ATTENDANCE', 'ATTENDANCE', 'ATTENDANCE', 'ABSENCE_REPORTS', 'LEAVE_REQUESTS', 'NOTIFICATIONS', 'CHANGE_LOGS', 'CHANGE_LOGS', 'ABSENCE_REASONS',
      'ACCESS_LOG', 'COVER_REQUESTS', 'CRISIS_DRILLS', 'CRISIS_ALARMS', 'CHECKLISTS', 'EXTERNAL_BOOKINGS',
    ]);
    // Every purge names the run and the batch size.
    for (const call of calls.filter((c) => c.text.includes('app.gallring_purge('))) {
      expect(call.values[0]).toBe('run-s1');
      expect(call.values[2]).toBe(PURGE_BATCH);
    }
    const order = calls.map((c) => /app\.(\w+)\(/.exec(c.text)?.[1]);
    expect(order[0]).toBe('gallring_schools');
    expect(order[1]).toBe('gallring_begin');
    expect(order.slice(-2)).toEqual(['gallring_departed_due', 'gallring_finish']);
    expect(finish).toHaveBeenCalledWith(GALLRING_JOB, 's1', expect.any(Date), expect.any(Date));
    expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), {
      ok: true,
      counts: { schools: 1, failed: 0, kindsFailed: 0, rows: 2 * PURGE_BATCH + 7 + 3, people: 0, loginsWaiting: 0, loginsParked: 0 },
    });
  });

  it('stops a kind at the night\'s cap and leaves the rest for the next night', async () => {
    const full = Math.ceil(NIGHTLY_ROW_CAP / PURGE_BATCH) + 5;
    const { job, calls } = night({ schools: ['s1'], purges: { ATTENDANCE: Array(full).fill(PURGE_BATCH) } });
    await job.tick();
    const attendance = calls.filter((c) => c.text.includes('app.gallring_purge(') && c.values[1] === 'ATTENDANCE');
    expect(attendance).toHaveLength(Math.ceil(NIGHTLY_ROW_CAP / PURGE_BATCH));
  });

  describe('a batch that runs out of its time, and a kind that cannot be taken', () => {
    const purgeSizes = (calls: Array<{ text: string; values: unknown[] }>, kind: string) =>
      calls.filter((c) => c.text.includes('app.gallring_purge(') && c.values[1] === kind).map((c) => c.values[2]);
    const warnings = () => spies[1]!.mock.calls.map((call) => call[0]);

    it('tries a batch that ran out of its 5 s again at a quarter of the size, goes on at that size, and finishes the kind', async () => {
      // 2 000 → 500 → 125: a full batch of 125 is followed by one of 125 that comes back short, and by one that takes nothing.
      const { job, calls, finish, settled } = night({ schools: ['s1'], purges: { NOTIFICATIONS: [timedOut(), timedOut(), 125, 40] } });
      await job.tick();
      expect(purgeSizes(calls, 'NOTIFICATIONS')).toEqual([PURGE_BATCH, PURGE_BATCH / PURGE_BATCH_SHRINK, PURGE_BATCH / PURGE_BATCH_SHRINK ** 2, PURGE_BATCH / PURGE_BATCH_SHRINK ** 2, PURGE_BATCH / PURGE_BATCH_SHRINK ** 2]);
      expect(warnings()).toEqual(
        expect.arrayContaining([
          'Gallring batch ran out of time [school=s1, kind=NOTIFICATIONS, next batch=500]',
          'Gallring batch ran out of time [school=s1, kind=NOTIFICATIONS, next batch=125]',
        ]),
      );
      // The shrunk size is that kind's alone: the next one starts at a full batch.
      expect(purgeSizes(calls, 'CHANGE_LOGS')).toEqual([PURGE_BATCH]);
      expect(finish).toHaveBeenCalledTimes(1);
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), {
        ok: true,
        counts: { schools: 1, failed: 0, kindsFailed: 0, rows: 165, people: 0, loginsWaiting: 0, loginsParked: 0 },
      });
    });

    it('doubles a shrunk batch back after sixteen full batches at its size, up to a full batch', async () => {
      const times = (size: number, n: number) => Array<number>(n).fill(size);
      const { job, calls } = night({ schools: ['s1'], purges: { ACCESS_LOG: [timedOut(), ...times(500, 16), ...times(1000, 16), 0] } });
      await job.tick();
      // 2 000 runs out → 500, sixteen full ones → 1 000, sixteen full ones → 2 000, which comes back empty.
      expect(purgeSizes(calls, 'ACCESS_LOG')).toEqual([PURGE_BATCH, ...times(500, 16), ...times(1000, 16), PURGE_BATCH]);
    });

    it('never doubles past a full batch: from 31 it goes 62, 124, 248, 496, 992, 1 984 and then 2 000', async () => {
      const times = (size: number, n: number) => Array<number>(n).fill(size);
      const climb = [31, 62, 124, 248, 496, 992, 1984];
      const { job, calls } = night({ schools: ['s1'], purges: { ACCESS_LOG: [timedOut(), timedOut(), timedOut(), ...climb.flatMap((size) => times(size, 16)), 0] } });
      await job.tick();
      expect(purgeSizes(calls, 'ACCESS_LOG')).toEqual([PURGE_BATCH, 500, 125, ...climb.flatMap((size) => times(size, 16)), PURGE_BATCH]);
    });

    it('starts the count over when a size runs out again, so that a size that is really too large is not tried every sixteenth batch', async () => {
      const times = (size: number, n: number) => Array<number>(n).fill(size);
      const { job, calls } = night({ schools: ['s1'], purges: { ACCESS_LOG: [timedOut(), ...times(500, 10), timedOut(), ...times(125, 16), 0] } });
      await job.tick();
      // 2 000 → 500: ten full ones and then the eleventh runs out → 125: sixteen full ones (not six) before it doubles to 250.
      expect(purgeSizes(calls, 'ACCESS_LOG')).toEqual([PURGE_BATCH, ...times(500, 11), ...times(125, 16), 250]);
    });

    it('takes the expiry of the 10 s transaction (P2028) for the same, and still stops at the night\'s cap with a batch that changes size', async () => {
      const { job, calls, settled } = night({ schools: ['s1'], purges: { ACCESS_LOG: [expired(), ...Array<'full'>(NIGHTLY_ROW_CAP / 100).fill('full')] } });
      await job.tick();
      const sizes = purgeSizes(calls, 'ACCESS_LOG') as number[];
      expect(sizes.slice(0, 2)).toEqual([PURGE_BATCH, PURGE_BATCH / PURGE_BATCH_SHRINK]);
      const rows = sizes.slice(1).reduce((sum, size) => sum + size, 0);
      expect(rows).toBeGreaterThanOrEqual(NIGHTLY_ROW_CAP);
      expect(rows - sizes[sizes.length - 1]!).toBeLessThan(NIGHTLY_ROW_CAP);
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ ok: true, counts: expect.objectContaining({ rows }) }));
    });

    it('never takes more than the night\'s cap of a kind, however the batch has changed size on the way (31, 62, ... do not add up to it)', async () => {
      // Three expiries: 2 000 -> 500 -> 125 -> 31, and then it climbs back as far as the cap lets it.
      const { job, calls, settled } = night({
        schools: ['s1'],
        purges: { ACCESS_LOG: [timedOut(), timedOut(), timedOut(), ...Array<'full'>(NIGHTLY_ROW_CAP).fill('full')] },
      });
      await job.tick();
      const sizes = purgeSizes(calls, 'ACCESS_LOG') as number[];
      // The first three asks ran out and took nothing; the rest are what the night took.
      const took = sizes.slice(3).reduce((sum, size) => sum + size, 0);
      expect(took).toBe(NIGHTLY_ROW_CAP);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(PURGE_BATCH);
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ ok: true, counts: expect.objectContaining({ rows: NIGHTLY_ROW_CAP }) }));
    });

    it('leaves a kind that still runs out at one row, names it, and goes on with the other kinds and the people', async () => {
      const { job, calls, finish, settled } = night({
        schools: ['s1', 's2'],
        purges: { ATTENDANCE: [5], NOTIFICATIONS: Array(12).fill(timedOut()), CHANGE_LOGS: [3] },
        due: [{ user_id: 'u1', auth_id: 'a1', invited: false }],
      });
      await job.tick();
      // 2 000, 500, 125, 31, 7, 1: then the kind is left, once, at a single row.
      expect(purgeSizes(calls.filter((c) => c.values[0] === 'run-s1' || !String(c.values[0]).startsWith('run-')), 'NOTIFICATIONS').slice(0, 6)).toEqual([2000, 500, 125, 31, 7, 1]);
      expect(calls.filter((c) => c.text.includes('app.gallring_purge(') && c.values[0] === 'run-s1' && c.values[1] === 'NOTIFICATIONS')).toHaveLength(6);
      // The kinds after it ran, the people were pseudonymised, and the run was closed.
      const kinds = calls.filter((c) => c.text.includes('app.gallring_purge(') && c.values[0] === 'run-s1').map((c) => c.values[1]);
      expect(kinds).toEqual(expect.arrayContaining(['ATTENDANCE', 'CHANGE_LOGS', 'EXTERNAL_BOOKINGS']));
      expect(calls.filter((c) => c.text.includes('app.gallring_pseudonymise(')).length).toBeGreaterThan(0);
      expect(calls.filter((c) => c.text.includes('app.gallring_finish(')).length).toBe(2);
      // Neither school is marked finished while one of them left a kind: here both left the same one.
      expect(finish).not.toHaveBeenCalled();
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ ok: false, error: SCHOOL_NIGHT_FAILED }));
      const text = warnings().join('\n');
      expect(text).toContain('Gallring could not take a kind [school=s1, kind=NOTIFICATIONS, PrismaClientKnownRequestError]');
      expect(text).toContain('Gallring left kinds untaken [school=s1, kinds=NOTIFICATIONS]');
      // Whose rows: no person, only a kind and a school.
      expect(text).not.toMatch(/u1|a1/);
    });

    it('waits at most PURGE_LOCK_WAIT for a row that another transaction holds, and leaves the kind at once instead of shrinking the batch five times (g582-L-4)', async () => {
      const { job, calls, finish, settled } = night({
        schools: ['s1'],
        purges: { ATTENDANCE: [5], NOTIFICATIONS: [lockedOut()], CHANGE_LOGS: [3] },
      });
      await job.tick();
      // One try, at a full batch: a smaller batch holds the same lock, and the kind is not tried at 500, 125, 31, 7 and 1.
      const notifications = calls.filter((c) => c.text.includes('app.gallring_purge(') && c.values[1] === 'NOTIFICATIONS');
      expect(purgeSizes(calls, 'NOTIFICATIONS')).toEqual([2000]);
      expect(notifications).toHaveLength(1);
      // The kinds after it ran, and the school is not finished: the claim is retried in two hours.
      const kinds = calls.filter((c) => c.text.includes('app.gallring_purge(')).map((c) => c.values[1]);
      expect(kinds).toEqual(expect.arrayContaining(['ATTENDANCE', 'CHANGE_LOGS', 'EXTERNAL_BOOKINGS']));
      expect(finish).not.toHaveBeenCalled();
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ ok: false, error: SCHOOL_NIGHT_FAILED }));
      const text = warnings().join('\n');
      expect(text).toContain('Gallring found a kind locked [school=s1, kind=NOTIFICATIONS]');
      expect(text).toContain('Gallring left kinds untaken [school=s1, kinds=NOTIFICATIONS]');
      expect(text).not.toContain('ran out of time');
    });

    it('sets the lock wait in the transaction of every batch, before the batch, and as the one number PURGE_LOCK_WAIT says', async () => {
      const { job, calls } = night({ schools: ['s1'], purges: { ATTENDANCE: [5] } });
      await job.tick();
      const sequence = calls.filter((c) => c.text.includes('lock_timeout') || c.text.includes('app.gallring_purge('));
      expect(sequence.length).toBeGreaterThan(2);
      // Each purge is preceded by the setting of its own transaction.
      sequence.forEach((call, index) => {
        if (call.text.includes('app.gallring_purge(')) expect(sequence[index - 1]?.text).toContain(`SET LOCAL lock_timeout = '${PURGE_LOCK_WAIT}'`);
      });
      expect(PURGE_LOCK_WAIT).toBe('2s');
    });

    it('still shrinks a batch that ran out of the clock, and leaves a kind that the database refuses for another reason without a shrink', async () => {
      const { job, calls } = night({ schools: ['s1'], purges: { ATTENDANCE: [timedOut(), 5], NOTIFICATIONS: [Object.assign(new Error('refused'), { name: 'PrismaClientKnownRequestError' })] } });
      await job.tick();
      expect(purgeSizes(calls, 'ATTENDANCE').slice(0, 2)).toEqual([2000, 500]);
      expect(purgeSizes(calls, 'NOTIFICATIONS')).toEqual([2000]);
    });

    it('does not finish the school that left a kind and finishes the one that did not, and says how many kinds are left', async () => {
      const { job, finish, settled } = night({ schools: ['s1', 's2'], purges: { ACCESS_LOG: [timedOut(), timedOut(), timedOut(), timedOut(), timedOut(), timedOut(), timedOut()] } });
      // Only the first school's ACCESS_LOG has failures queued (the mock hands them out in order): the second school meets none.
      await job.tick();
      expect(finish.mock.calls.map((call) => call[1])).toEqual(['s2']);
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), {
        ok: false,
        error: SCHOOL_NIGHT_FAILED,
        counts: { schools: 2, failed: 1, kindsFailed: 1, rows: 0, people: 0, loginsWaiting: 0, loginsParked: 0 },
      });
    });

    it.each([
      ['a refusal that is not about time', () => new Error('connection terminated')],
      ['no connection for the batch (P2028, never started): its size is not the question', noConnection],
    ])('does not try %s again at a smaller size: the kind is left at once', async (_what, failure) => {
      const { job, calls, settled } = night({ schools: ['s1'], purges: { LEAVE_REQUESTS: [failure(), 9], CHANGE_LOGS: [4] } });
      await job.tick();
      expect(purgeSizes(calls, 'LEAVE_REQUESTS')).toEqual([PURGE_BATCH]);
      // The kind after it takes its four rows and is asked once more, which says there is nothing more.
      expect(purgeSizes(calls, 'CHANGE_LOGS')).toEqual([PURGE_BATCH, PURGE_BATCH]);
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), {
        ok: false,
        error: SCHOOL_NIGHT_FAILED,
        counts: { schools: 1, failed: 1, kindsFailed: 1, rows: 4, people: 0, loginsWaiting: 0, loginsParked: 0 },
      });
    });

    it('says the rows the database refuses, a line for each kind of a night: the school, the kind and the most rows a call found, and the pass is still a settled one', async () => {
      const { job, calls, finish, settled } = night({
        schools: ['s1'],
        purges: { NOTIFICATIONS: [0], CHANGE_LOGS: [3, 0] },
        refusals: { NOTIFICATIONS: [1], CHANGE_LOGS: [5, 2] },
      });
      await job.tick();
      expect(warnings().filter((line) => line.startsWith('Gallring left rows the database refuses'))).toEqual([
        'Gallring left rows the database refuses [school=s1, kind=NOTIFICATIONS, rows=1]',
        'Gallring left rows the database refuses [school=s1, kind=CHANGE_LOGS, rows=5]',
      ]);
      // Read right after each purge, which is where the database leaves it (the setting is the transaction's).
      calls.forEach((call, index) => {
        if (call.text.includes('app.gallring_purge(')) expect(calls[index + 1]?.text).toContain("current_setting('app.gallring_last_refused'");
      });
      expect(finish).toHaveBeenCalledTimes(1);
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ ok: true }));
    });

    it.each([
      ['a failure', () => new Error('connection terminated')],
      ['a lock', lockedOut],
    ])('still says what an earlier call found refused when a later one of the kind meets %s', async (_what, failure) => {
      const { job } = night({ schools: ['s1'], purges: { CHANGE_LOGS: [3, failure()] }, refusals: { CHANGE_LOGS: [2] } });
      await job.tick();
      const text = warnings().join('\n');
      expect(text).toContain('Gallring left rows the database refuses [school=s1, kind=CHANGE_LOGS, rows=2]');
      expect(text).toContain('Gallring left kinds untaken [school=s1, kinds=CHANGE_LOGS]');
    });

    it('keeps what a kind took before it failed, and counts it', async () => {
      const { job, settled } = night({ schools: ['s1'], purges: { ATTENDANCE: [PURGE_BATCH, PURGE_BATCH, new Error('connection terminated')] } });
      await job.tick();
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ counts: expect.objectContaining({ rows: 2 * PURGE_BATCH, kindsFailed: 1 }) }));
      expect(warnings()).toContain('Gallring left kinds untaken [school=s1, kinds=ATTENDANCE]');
    });

    it('lets one person\'s failure be that person\'s: the others are still pseudonymised, and the people are left for the next pass', async () => {
      const { job, calls, supabase, finish, settled } = night({
        schools: ['s1'],
        due: [
          { user_id: 'u1', auth_id: 'a1', invited: true },
          { user_id: 'u2', auth_id: 'a2', invited: true },
        ],
        failClaim: ['u1'],
      });
      await job.tick();
      expect(supabase.deleteUser.mock.calls.map((call) => call[0])).toEqual(['a2']);
      expect(calls.filter((c) => c.text.includes('app.gallring_pseudonymise(')).map((c) => c.values[1])).toEqual([['u2']]);
      expect(calls.filter((c) => c.text.includes('app.gallring_finish(')).length).toBe(1);
      expect(finish).not.toHaveBeenCalled();
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), {
        ok: false,
        error: SCHOOL_NIGHT_FAILED,
        counts: { schools: 1, failed: 1, kindsFailed: 1, rows: 0, people: 1, loginsWaiting: 0, loginsParked: 0 },
      });
      expect(warnings()).toEqual(
        expect.arrayContaining(['Gallring could not pseudonymise a person [school=s1, Error]', 'Gallring left kinds untaken [school=s1, kinds=DEPARTED_PEOPLE]']),
      );
      expect(warnings().join('\n')).not.toMatch(/u1|u2|a1|a2/);
    });

    it('leaves the people when the list of the departed cannot be read, and still closes the run', async () => {
      const { job, calls, settled } = night({ schools: ['s1'], failDue: true });
      await job.tick();
      expect(calls.filter((c) => c.text.includes('app.gallring_finish(')).length).toBe(1);
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ ok: false, error: SCHOOL_NIGHT_FAILED }));
      expect(warnings()).toContain('Gallring could not list the departed [school=s1, Error]');
    });
  });

  it('claims each person right before their login goes, pseudonymises them at once, and leaves whoever\'s login stays for the next night', async () => {
    const due = [
      { user_id: 'u-invited', auth_id: 'a-1', invited: true },
      { user_id: 'u-catalogue', auth_id: 'a-2', invited: false },
      { user_id: 'u-stuck', auth_id: 'a-3', invited: true },
    ];
    const { job, calls, supabase, settled } = night({ schools: ['s1'], due });
    supabase.deleteUser.mockImplementation(async (authId: string) => {
      calls.push({ text: 'deleteUser', values: [authId] });
      if (authId === 'a-3') throw new Error('Supabase delete failed: 500');
    });
    await job.tick();
    // Never for a catalogue-only person: their authId matches no login.
    expect(supabase.deleteUser.mock.calls).toEqual([['a-1'], ['a-3']]);
    const people = calls.filter((c) => /app\.gallring_(claim_person|pseudonymise)\(|^deleteUser$/.test(c.text));
    expect(people.map((c) => (c.text === 'deleteUser' ? ['deleteUser', c.values[0]] : [/app\.gallring_(\w+)\(/.exec(c.text)![1], c.values[1]]))).toEqual([
      ['claim_person', 'u-invited'],
      ['deleteUser', 'a-1'],
      ['pseudonymise', ['u-invited']],
      ['claim_person', 'u-catalogue'],
      ['pseudonymise', ['u-catalogue']],
      ['claim_person', 'u-stuck'],
      ['deleteUser', 'a-3'],
    ]);
    for (const call of people.filter((c) => c.text !== 'deleteUser')) expect(call.values[0]).toBe('run-s1');
    const finish = calls.find((c) => c.text.includes('app.gallring_finish('))!;
    expect(JSON.parse(finish.values[1] as string)).toEqual({ DEPARTED_PEOPLE_LOGIN: 1 });
    expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ counts: expect.objectContaining({ people: 2 }) }));
  });

  it('counts a login as not deleted when the provider is not configured, and does not pseudonymise the person whose login stands (g673 I2)', async () => {
    const { job, calls, supabase } = night({ schools: ['s1'], due: [{ user_id: 'u-invited', auth_id: 'a-1', invited: true }] });
    supabase.isConfigured = false;
    await job.tick();
    expect(supabase.deleteUser).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.text.includes('app.gallring_login_failed(')).map((c) => c.values)).toEqual([['run-s1', 'u-invited']]);
    expect(calls.filter((c) => c.text.includes('app.gallring_pseudonymise('))).toEqual([]);
  });

  it('pseudonymises a person who was never invited whether or not the provider is configured: there is no login to delete, and the key is not asked about (g673 I2)', async () => {
    const { job, calls, supabase } = night({ schools: ['s1'], due: [{ user_id: 'u-never', auth_id: 'a-0', invited: false }] });
    supabase.isConfigured = false;
    await job.tick();
    expect(supabase.deleteUser).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.text.includes('app.gallring_login_failed('))).toEqual([]);
    expect(calls.filter((c) => c.text.includes('app.gallring_pseudonymise(')).length).toBeGreaterThan(0);
  });

  describe('a login that the provider will not delete (g582 L-3, g670-673 M1)', () => {
    const stuck = [{ user_id: 'u-stuck', auth_id: 'a-3', invited: true }];
    const failing = (options: Parameters<typeof night>[0] = {}) => {
      const h = night({ schools: ['s1'], due: stuck, ...options });
      h.supabase.deleteUser.mockRejectedValue(new Error('Supabase delete failed: 500'));
      return h;
    };
    const warned = () => spies[1]!.mock.calls.map((call) => String(call[0]));

    it('is tried again NEXT NIGHT and not in two hours: the school is finished, the person is counted, and the pass is not a clean one only once a login is parked', async () => {
      const { job, calls, finish, settled } = failing();
      await job.tick();
      // The night is closed (the claim finishes), with the login on the run as waiting.
      expect(finish).toHaveBeenCalledTimes(1);
      const closing = calls.find((c) => c.text.includes('app.gallring_finish('))!;
      expect(JSON.parse(closing.values[1] as string)).toEqual({ DEPARTED_PEOPLE_LOGIN: 1 });
      // One failure for the night, written by the database door, for this person in this run.
      expect(calls.filter((c) => c.text.includes('app.gallring_login_failed(')).map((c) => c.values)).toEqual([['run-s1', 'u-stuck']]);
      // Not a failed pass: a login that fails its first night is a hiccup, and the school is not retried in two hours.
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), { ok: true, counts: expect.objectContaining({ failed: 0, kindsFailed: 0, loginsWaiting: 1, loginsParked: 0 }) });
      const text = warned().join('\n');
      expect(text).toContain('Gallring could not delete a login [school=s1, nights=1, Error]');
      expect(text).not.toContain('Gallring parked a login');
      // Whose login: nobody. A school id, a number of nights and an error class.
      expect(text).not.toMatch(/u-stuck|a-3/);
    });

    it('parks the login on the seventh night: it says so once, stands on the run as something a human does, and the pass is settled as LoginParked', async () => {
      const { job, calls, finish, settled } = failing({ claims: { 'u-stuck': { failures: LOGIN_PARKED_AFTER_NIGHTS - 1 } } });
      await job.tick();
      expect(finish).toHaveBeenCalledTimes(1);
      const closing = calls.find((c) => c.text.includes('app.gallring_finish('))!;
      expect(JSON.parse(closing.values[1] as string)).toEqual({ DEPARTED_PEOPLE_LOGIN_PARKED: 1 });
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), { ok: false, error: LOGIN_PARKED, counts: expect.objectContaining({ failed: 0, loginsWaiting: 0, loginsParked: 1 }) });
      const text = warned().join('\n');
      expect(text).toContain(`Gallring parked a login: a human has to act [school=s1, nights=${LOGIN_PARKED_AFTER_NIGHTS}]`);
      expect(text).not.toMatch(/u-stuck|a-3/);
    });

    it('does not ask the provider about a parked login that was tried within the last fourteen nights (the claim says attempt: false), and still says a human has something to do', async () => {
      const { job, calls, supabase, settled } = failing({ claims: { 'u-stuck': { failures: LOGIN_PARKED_AFTER_NIGHTS + 3, attempt: false } } });
      await job.tick();
      expect(supabase.deleteUser).not.toHaveBeenCalled();
      expect(calls.some((c) => c.text.includes('app.gallring_login_failed('))).toBe(false);
      expect(calls.some((c) => c.text.includes('app.gallring_pseudonymise('))).toBe(false);
      const closing = calls.find((c) => c.text.includes('app.gallring_finish('))!;
      expect(JSON.parse(closing.values[1] as string)).toEqual({ DEPARTED_PEOPLE_LOGIN_PARKED: 1 });
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ ok: false, error: LOGIN_PARKED }));
      // Nothing is said of a try that was not made: the warning is for a failure.
      expect(warned().filter((line) => line.startsWith('Gallring could not delete a login'))).toEqual([]);
    });

    it('does not ask the provider twice in one night: a login that failed tonight already (attempt: false, not parked) is waiting, not parked, and is not counted again', async () => {
      const { job, calls, supabase, settled } = failing({ claims: { 'u-stuck': { failures: 2, attempt: false } } });
      await job.tick();
      expect(supabase.deleteUser).not.toHaveBeenCalled();
      expect(calls.some((c) => c.text.includes('app.gallring_login_failed('))).toBe(false);
      const closing = calls.find((c) => c.text.includes('app.gallring_finish('))!;
      expect(JSON.parse(closing.values[1] as string)).toEqual({ DEPARTED_PEOPLE_LOGIN: 1 });
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), { ok: true, counts: expect.objectContaining({ loginsWaiting: 1, loginsParked: 0 }) });
    });

    it('asks the provider again when the claim says it is time (attempt: true for a parked login), and takes the person when the login goes', async () => {
      const { job, calls, supabase, finish, settled } = night({
        schools: ['s1'],
        due: stuck,
        claims: { 'u-stuck': { failures: LOGIN_PARKED_AFTER_NIGHTS + 3, attempt: true } },
      });
      await job.tick();
      expect(supabase.deleteUser).toHaveBeenCalledWith('a-3');
      expect(calls.filter((c) => c.text.includes('app.gallring_pseudonymise(')).map((c) => c.values[1])).toEqual([['u-stuck']]);
      expect(finish).toHaveBeenCalledTimes(1);
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), { ok: true, counts: expect.objectContaining({ people: 1, loginsWaiting: 0, loginsParked: 0 }) });
    });

    it('says a login was parked once, on the seventh night: a later try that fails (the fourteenth night) counts one more night and stays parked without saying it again', async () => {
      const { job, calls, settled } = failing({ claims: { 'u-stuck': { failures: LOGIN_PARKED_AFTER_NIGHTS + 1, attempt: true } } });
      await job.tick();
      const text = warned().join('\n');
      expect(text).toContain(`Gallring could not delete a login [school=s1, nights=${LOGIN_PARKED_AFTER_NIGHTS + 2}, Error]`);
      expect(text).not.toContain('Gallring parked a login');
      const closing = calls.find((c) => c.text.includes('app.gallring_finish('))!;
      expect(JSON.parse(closing.values[1] as string)).toEqual({ DEPARTED_PEOPLE_LOGIN_PARKED: 1 });
      expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ ok: false, error: LOGIN_PARKED }));
    });

    it('leaves the other people alone: the two that go are pseudonymised whatever happens to the one that sticks', async () => {
      const due = [
        { user_id: 'u1', auth_id: 'a1', invited: true },
        { user_id: 'u-stuck', auth_id: 'a-3', invited: true },
        { user_id: 'u2', auth_id: 'a2', invited: true },
      ];
      const { job, calls, supabase } = night({ schools: ['s1'], due });
      supabase.deleteUser.mockImplementation(async (authId: string) => {
        if (authId === 'a-3') throw new Error('Supabase delete failed: 500');
      });
      await job.tick();
      expect(calls.filter((c) => c.text.includes('app.gallring_pseudonymise(')).map((c) => c.values[1])).toEqual([['u1'], ['u2']]);
    });
  });

  it('finishes the school again when the login went on the retry', async () => {
    const due = [{ user_id: 'u1', auth_id: 'a-1', invited: true }];
    const { job, supabase, finish } = night({ schools: ['s1'], due });
    supabase.deleteUser.mockResolvedValue(undefined);
    await job.tick();
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it('keeps the login of a person the claim no longer answers for, and names them for nothing', async () => {
    const due = [
      { user_id: 'u-reactivated', auth_id: 'a-1', invited: true },
      { user_id: 'u-gone', auth_id: 'a-2', invited: true },
    ];
    const { job, calls, supabase, settled } = night({ schools: ['s1'], due, spared: ['u-reactivated'] });
    await job.tick();
    expect(supabase.deleteUser.mock.calls).toEqual([['a-2']]);
    const pseudonymised = calls.filter((c) => c.text.includes('app.gallring_pseudonymise(')).map((c) => c.values[1]);
    expect(pseudonymised).toEqual([['u-gone']]);
    const finish = calls.find((c) => c.text.includes('app.gallring_finish('))!;
    expect(JSON.parse(finish.values[1] as string)).toEqual({});
    expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ counts: expect.objectContaining({ people: 1 }) }));
  });

  it('says so, by school id alone, when a login went and the person was no longer due a moment later', async () => {
    const due = [{ user_id: 'u-late', auth_id: 'a-1', invited: true }];
    const { job, supabase } = night({ schools: ['s1'], due, gone: ['u-late'] });
    await job.tick();
    expect(supabase.deleteUser.mock.calls).toEqual([['a-1']]);
    expect(spies[1]!.mock.calls.map((call) => call[0])).toContain('Gallring removed the login of a person no longer due [school=s1]');
  });

  it('says so too, with no login to speak of, when a person never invited was no longer due a moment later', async () => {
    const due = [{ user_id: 'u-catalogue', auth_id: 'a-1', invited: false }];
    const { job, supabase, settled } = night({ schools: ['s1'], due, gone: ['u-catalogue'] });
    await job.tick();
    expect(supabase.deleteUser).not.toHaveBeenCalled();
    expect(spies[1]!.mock.calls.map((call) => call[0])).toEqual(['Gallring did not pseudonymise a person no longer due [school=s1]']);
    expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), expect.objectContaining({ counts: expect.objectContaining({ people: 0, failed: 0 }) }));
  });

  it('carries on with the next school when one fails, and leaves the failed one unfinished for the claim to retry', async () => {
    const { job, finish, settled } = night({ schools: ['s1', 's2'], failBegin: 's1' });
    await job.tick();
    expect(finish.mock.calls.map((call) => call[1])).toEqual(['s2']);
    // A school that failed is a failed pass, not an ok one with a count.
    expect(settled).toHaveBeenCalledWith(GALLRING_JOB, expect.any(Date), {
      ok: false,
      error: SCHOOL_NIGHT_FAILED,
      counts: { schools: 2, failed: 1, kindsFailed: 0, rows: 0, people: 0, loginsWaiting: 0, loginsParked: 0 },
    });
    expect(spies[1]!.mock.calls.map((call) => call[0])).toContain('Gallring failed [school=s1, PrismaClientKnownRequestError]');
  });

  it('never overlaps itself, and a failing tick is counted as a failure and does not throw', async () => {
    const { job, prisma, settled } = night({ schools: [] });
    let release!: () => void;
    prisma.withDeliveryService.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve([]))));
    const first = job.tick();
    const second = job.tick();
    await new Promise((resolve) => setImmediate(resolve));
    release();
    await Promise.all([first, second]);
    expect(prisma.withDeliveryService).toHaveBeenCalledTimes(1);

    prisma.withDeliveryService.mockRejectedValueOnce(Object.assign(new Error('db down'), { name: 'PrismaClientInitializationError' }));
    await expect(job.tick()).resolves.toBeUndefined();
    expect(settled).toHaveBeenLastCalledWith(GALLRING_JOB, expect.any(Date), { ok: false, error: 'PrismaClientInitializationError' });
  });
});
