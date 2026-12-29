import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../database/prisma.service';
import type { JobRunner } from '../jobs/job-runner';
import type { NotificationsService } from '../notifications/notifications.service';
import { TeacherHandoverModule } from './teacher-handover.module';
import { TEACHER_HANDOVER_SWEEP_INTERVAL_MS, TEACHER_HANDOVER_SWEEP_JOB, TeacherHandoverSweep } from './teacher-handover.sweep';

const notice = (user: string, direction = 'HANDOVER', run = 'run-1') => ({ notification_id: `n-${run}-${user}`, user_id: user, school_id: 'school', meta: { handoverId: run, direction, subjectName: 'Matematik' } });

function harness(background = true, notices: Array<ReturnType<typeof notice>> = []) {
  const tx = { $queryRaw: jest.fn(async (sql: { strings: string[] }): Promise<unknown[]> => (sql.strings.join('').includes('teacher_handover_notify') ? notices : [{ changed: 2 }])) };
  const prisma = { withDeliveryService: jest.fn(async (fn: (given: typeof tx) => unknown) => fn(tx)) };
  const jobs = { register: jest.fn(), unregister: jest.fn(), settled: jest.fn() };
  const config = { get: jest.fn(() => ({ background })) };
  const delivery = { deliverCommitted: jest.fn() };
  const sweep = new TeacherHandoverSweep(prisma as unknown as PrismaService, config as unknown as ConfigService, jobs as unknown as JobRunner, delivery as unknown as NotificationsService);
  return { tx, prisma, jobs, delivery, sweep };
}

describe('the handovers’ sweep', () => {
  it('is a provider of the handovers’ module, so it is run by the API', () => {
    expect(Reflect.getMetadata('providers', TeacherHandoverModule)).toContain(TeacherHandoverSweep);
  });

  it('registers itself every minute, leaves the runner on shutdown, and stays out when background jobs are off', () => {
    const on = harness();
    on.sweep.onModuleInit();
    expect(on.jobs.register.mock.calls[0]![0]).toMatchObject({ name: TEACHER_HANDOVER_SWEEP_JOB, intervalMs: TEACHER_HANDOVER_SWEEP_INTERVAL_MS });
    expect(TEACHER_HANDOVER_SWEEP_INTERVAL_MS).toBe(60_000);
    on.sweep.onModuleDestroy();
    expect(on.jobs.unregister).toHaveBeenCalledWith(TEACHER_HANDOVER_SWEEP_JOB);
    const off = harness(false);
    off.sweep.onModuleInit();
    expect(off.jobs.register).not.toHaveBeenCalled();
    new TeacherHandoverSweep({} as never).onModuleInit();
  });

  it('asks the two database doors with no principal, each in its own transaction, and reports the counts', async () => {
    const h = harness();
    h.sweep.onModuleInit();

    await (h.jobs.register.mock.calls[0]![0] as { tick: () => Promise<void> }).tick();

    expect(h.prisma.withDeliveryService).toHaveBeenCalledTimes(2);
    expect(h.tx.$queryRaw.mock.calls.map((call) => call[0].strings.join(''))).toEqual([expect.stringContaining('app.teacher_handover_sweep()'), expect.stringContaining('app.teacher_handover_notify()')]);
    expect(h.jobs.settled).toHaveBeenLastCalledWith(TEACHER_HANDOVER_SWEEP_JOB, expect.any(Date), { ok: true, counts: { changed: 2, notices: 0 } });
    expect(h.delivery.deliverCommitted).not.toHaveBeenCalled();
  });

  it('hands the notices the database wrote to the delivery, one entry for each run and direction', async () => {
    const h = harness(true, [notice('a'), notice('b'), notice('a', 'UNDO', 'run-2')]);

    await h.sweep.tick();

    expect(h.delivery.deliverCommitted).toHaveBeenCalledWith([
      { schoolId: 'school', type: 'SCHEDULE_CHANGED', meta: notice('a').meta, recipients: [{ userId: 'a', notificationId: 'n-run-1-a' }, { userId: 'b', notificationId: 'n-run-1-b' }] },
      { schoolId: 'school', type: 'SCHEDULE_CHANGED', meta: notice('a', 'UNDO', 'run-2').meta, recipients: [{ userId: 'a', notificationId: 'n-run-2-a' }] },
    ]);
    expect(h.jobs.settled).toHaveBeenLastCalledWith(TEACHER_HANDOVER_SWEEP_JOB, expect.any(Date), { ok: true, counts: { changed: 2, notices: 3 } });
  });

  it('runs one pass at a time, and a failed one is reported by its name', async () => {
    const h = harness();
    h.tx.$queryRaw.mockRejectedValue(new TypeError('down'));

    await Promise.all([h.sweep.tick(), h.sweep.tick()]);

    expect(h.tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(h.jobs.settled).toHaveBeenCalledTimes(1);
    expect(h.jobs.settled).toHaveBeenCalledWith(TEACHER_HANDOVER_SWEEP_JOB, expect.any(Date), { ok: false, error: 'TypeError' });
  });
});
