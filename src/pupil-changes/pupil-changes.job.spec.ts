import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createPrismaMock, createTxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { JobRunner } from '../jobs/job-runner';
import type { NotificationsService } from '../notifications/notifications.service';
import { PUPIL_CHANGES_INTERVAL_MS, PUPIL_CHANGES_JOB, PUPIL_CHANGES_PER_TICK } from './pupil-changes';
import { PupilChangesJob } from './pupil-changes.job';

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const CHANGE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PUPIL = '44444444-4444-4444-8444-444444444444';
const CLASS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const YEAR = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
/** The 12th at noon in Stockholm. */
const NOW = new Date('2027-01-12T11:00:00Z');
const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

const config = (background: boolean) => ({ get: () => ({ background }) }) as unknown as ConfigService;

interface World {
  /** What the door answers. */
  due?: Array<{ id: string; school_id: string }>;
  /** The waiting row as the first, unlocked, read finds it. */
  head?: boolean;
  /** The pupil's row, locked; null when somebody holds it. */
  pupil?: { role: string; isActive: boolean; studentGroupId: string | null } | null;
  /** The plan's row, locked; null when somebody holds it or it is no longer waiting. */
  row?: { studentId: string; kind: string; studentGroupId: string | null; date: Date } | null;
  /** Who the database says a new mentor was told. */
  mentors?: Array<{ notificationId: string; userId: string; email: string | null; meta: Record<string, unknown> }>;
  doorFails?: boolean;
  updateFails?: boolean;
}

const move = { studentId: PUPIL, kind: 'MOVE', studentGroupId: CLASS, date: day('2027-01-12') };

function world(options: World = {}) {
  const tx = createTxMock();
  const prisma = createPrismaMock(tx);
  const events: string[] = [];
  const statements: Array<{ text: string; values: unknown[] }> = [];
  const read = (statement: unknown, rest: unknown[]) => {
    const text = Array.isArray(statement) ? statement.join('?') : (statement as { strings: string[] }).strings.join('?');
    const values = Array.isArray(statement) ? rest : (statement as { values: unknown[] }).values;
    statements.push({ text, values });
    return text;
  };
  tx.$executeRaw = jest.fn(async (statement: unknown, ...rest: unknown[]) => {
    const text = read(statement, rest);
    events.push(text.includes('lock_timeout') ? 'timeout' : 'school lock');
    return 0;
  });
  tx.$queryRaw = jest.fn(async (statement: unknown, ...rest: unknown[]) => {
    const text = read(statement, rest);
    if (text.includes('app.pupil_changes_due')) {
      if (options.doorFails) throw Object.assign(new Error('down'), { name: 'PrismaClientInitializationError' });
      return options.due ?? [{ id: CHANGE, school_id: SCHOOL }];
    }
    if (text.includes('FROM "Users"')) {
      events.push('pupil');
      const pupil = options.pupil === undefined ? { role: 'STUDENT', isActive: true, studentGroupId: 'old' } : options.pupil;
      return pupil ? [pupil] : [];
    }
    if (text.includes('FROM "PupilChanges"')) {
      events.push('plan');
      const row = options.row === undefined ? move : options.row;
      return row ? [row] : [];
    }
    if (text.includes('app.leave_requests_tell_new_mentors')) {
      events.push('mentors');
      return options.mentors ?? [];
    }
    return [];
  });
  tx.pupilChange!.findFirst!.mockResolvedValue(options.head === false ? null : { studentId: PUPIL });
  tx.studentGroup!.findUnique!.mockResolvedValue({ kind: 'CLASS', academicYearId: YEAR });
  tx.academicYear!.findMany!.mockResolvedValue([{ id: YEAR, startDate: day('2026-08-17'), isActive: true, predecessorId: null }]);
  tx.school!.findUnique!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  tx.user!.update!.mockImplementation(async () => {
    if (options.updateFails) throw Object.assign(new Error('deadlock'), { name: 'PrismaClientKnownRequestError' });
    events.push('write');
    return {};
  });
  (prisma.withSyncPrincipal as jest.Mock).mockImplementation(async (school: string, fn: (client: unknown) => Promise<unknown>) => {
    events.push(`as:${school}`);
    const result = await fn(tx);
    events.push('commit');
    return result;
  });
  const runner = new JobRunner();
  const settled = jest.spyOn(runner, 'settled');
  const notifications = {
    deliverCommitted: jest.fn(() => {
      events.push('deliver');
    }),
  };
  const job = new PupilChangesJob(
    prisma as unknown as PrismaService,
    config(true),
    runner,
    notifications as unknown as NotificationsService,
  );
  const counts = () => settled.mock.calls[0]![2];
  return { tx, prisma, job, runner, settled, notifications, events, statements, counts };
}

describe('PupilChangesJob', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('registers a five minute pass with the runner, and only when its switch is on', () => {
    const runner = new JobRunner();
    const register = jest.spyOn(runner, 'register').mockImplementation(() => undefined);
    const unregister = jest.spyOn(runner, 'unregister').mockImplementation(() => undefined);
    const prisma = createPrismaMock(createTxMock()) as unknown as PrismaService;

    new PupilChangesJob(prisma, config(false), runner).onModuleInit();
    new PupilChangesJob(prisma, undefined, runner).onModuleInit();
    new PupilChangesJob(prisma, config(true)).onModuleInit();
    expect(register).not.toHaveBeenCalled();

    const job = new PupilChangesJob(prisma, config(true), runner);
    job.onModuleInit();
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ name: PUPIL_CHANGES_JOB, intervalMs: PUPIL_CHANGES_INTERVAL_MS }));
    job.onModuleDestroy();
    expect(unregister).toHaveBeenCalledWith(PUPIL_CHANGES_JOB);
    expect(job.scheduled).toBe(false);
  });

  it('asks the door for what is due now, as the job with no login', async () => {
    const { job, statements, prisma } = world({ due: [] });
    await job.tick(NOW);
    expect(prisma.withDeliveryService).toHaveBeenCalledTimes(1);
    expect(statements[0]!.values).toEqual([PUPIL_CHANGES_PER_TICK, NOW]);
    expect(prisma.withSyncPrincipal).not.toHaveBeenCalled();
  });

  it("makes a due move in one transaction of the school's sync identity, the pupil held before the plan", async () => {
    const { job, events, tx, counts } = world();
    await job.tick(NOW);
    expect(events).toEqual([`as:${SCHOOL}`, 'timeout', 'school lock', 'pupil', 'plan', 'write', 'mentors', 'commit']);
    expect(tx.user!.update).toHaveBeenCalledWith({ where: { id: PUPIL }, data: { studentGroupId: CLASS } });
    expect(tx.pupilChange!.findFirst).toHaveBeenCalledWith({
      where: { id: CHANGE, schoolId: SCHOOL, doneAt: null, refusedAt: null },
      select: { studentId: true },
    });
    expect(tx.pupilChange!.update).not.toHaveBeenCalled();
    expect(counts()).toEqual({ ok: true, counts: { due: 1, made: 1, refused: 0, skipped: 0, failed: 0 } });
  });

  it('hands the notices the database wrote to new mentors to the delivery after the commit', async () => {
    const { job, events, notifications } = world({
      mentors: [{ notificationId: 'n1', userId: 'mentor', email: null, meta: { leaveRequestId: 'r1' } }],
    });
    await job.tick(NOW);
    expect(events.slice(-2)).toEqual(['commit', 'deliver']);
    expect(notifications.deliverCommitted).toHaveBeenCalledTimes(1);
  });

  it('keeps the reason on the row when a rule says no, and writes no pupil', async () => {
    const { job, tx, counts } = world({ row: { ...move, studentGroupId: null } });
    await job.tick(NOW);
    expect(tx.pupilChange!.update).toHaveBeenCalledWith({
      where: { id: CHANGE },
      data: { refusedAt: expect.any(Date), refusedCode: 'PUPIL_CHANGE_CLASS_GONE' },
    });
    expect(tx.user!.update).not.toHaveBeenCalled();
    expect(counts()).toEqual({ ok: true, counts: { due: 1, made: 0, refused: 1, skipped: 0, failed: 0 } });
  });

  it.each([
    ['the plan is gone', { head: false }],
    ["the pupil's row is held", { pupil: null }],
    ["the plan's row is held or done", { row: null }],
    ['the day of a move is tomorrow', { row: { ...move, date: day('2027-01-13') } }],
    ['the last day is today', { row: { ...move, kind: 'END', studentGroupId: null, date: day('2027-01-12') } }],
  ])('skips, and writes nothing, when %s', async (_, options) => {
    const { job, tx, counts } = world(options);
    await job.tick(NOW);
    expect(tx.user!.update).not.toHaveBeenCalled();
    expect(tx.pupilChange!.update).not.toHaveBeenCalled();
    expect(counts()).toEqual({ ok: true, counts: { due: 1, made: 0, refused: 0, skipped: 1, failed: 0 } });
  });

  it('ends a pupil the day after their last day', async () => {
    const { job, tx } = world({ row: { ...move, kind: 'END', studentGroupId: null, date: day('2027-01-11') } });
    await job.tick(NOW);
    expect(tx.user!.update).toHaveBeenCalledWith({ where: { id: PUPIL }, data: { isActive: false } });
  });

  it("reads the day in the school's time zone: a move of the 13th is due at half past midnight in Stockholm", async () => {
    const { job, tx } = world({ row: { ...move, date: day('2027-01-13') } });
    await job.tick(new Date('2027-01-12T23:30:00Z'));
    expect(tx.user!.update).toHaveBeenCalled();
  });

  it("counts a technical failure, says so to the runner and goes on with the next school's pupil", async () => {
    const other = '55555555-5555-4555-8555-555555555555';
    const { job, counts, prisma } = world({
      due: [
        { id: CHANGE, school_id: SCHOOL },
        { id: other, school_id: other },
      ],
      updateFails: true,
    });
    await job.tick(NOW);
    expect(prisma.withSyncPrincipal).toHaveBeenCalledTimes(2);
    expect(counts()).toEqual({ ok: false, counts: { due: 2, made: 0, refused: 0, skipped: 0, failed: 2 } });
  });

  it('logs counts and error classes, never an id', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await world({ updateFails: true }).job.tick(NOW);
    await world().job.tick(NOW);
    const said = [...warn.mock.calls, ...log.mock.calls].map((call) => String(call[0])).join('\n');
    expect(said).toContain('[PrismaClientKnownRequestError]');
    expect(said).toContain('made=1');
    for (const id of [SCHOOL, CHANGE, PUPIL, CLASS]) expect(said).not.toContain(id);
  });

  it('says a pass whose door failed to the runner, and never throws', async () => {
    const { job, counts } = world({ doorFails: true });
    await expect(job.tick(NOW)).resolves.toBeUndefined();
    expect(counts()).toEqual({ ok: false, error: 'PrismaClientInitializationError' });
  });

  it('runs one pass at a time: a tick during a pass is that pass', async () => {
    const { job, prisma } = world({ due: [] });
    await Promise.all([job.tick(NOW), job.tick(NOW)]);
    expect(prisma.withDeliveryService).toHaveBeenCalledTimes(1);
    await job.tick(NOW);
    expect(prisma.withDeliveryService).toHaveBeenCalledTimes(2);
  });
});
