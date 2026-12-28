import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../database/prisma.service';
import type { JobRunner } from '../jobs/job-runner';
import { TeacherHandoverModule } from './teacher-handover.module';
import { TEACHER_HANDOVER_SWEEP_INTERVAL_MS, TEACHER_HANDOVER_SWEEP_JOB, TeacherHandoverSweep } from './teacher-handover.sweep';

function harness(background = true) {
  const tx = { $queryRaw: jest.fn(async (_sql: { strings: string[] }) => [{ changed: 2 }]) };
  const prisma = { withDeliveryService: jest.fn(async (fn: (given: typeof tx) => unknown) => fn(tx)) };
  const jobs = { register: jest.fn(), unregister: jest.fn(), settled: jest.fn() };
  const config = { get: jest.fn(() => ({ background })) };
  const sweep = new TeacherHandoverSweep(prisma as unknown as PrismaService, config as unknown as ConfigService, jobs as unknown as JobRunner);
  return { tx, prisma, jobs, sweep };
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

  it('asks the database door with no principal and reports the count', async () => {
    const h = harness();
    h.sweep.onModuleInit();

    await (h.jobs.register.mock.calls[0]![0] as { tick: () => Promise<void> }).tick();

    expect(h.prisma.withDeliveryService).toHaveBeenCalledTimes(1);
    expect(h.tx.$queryRaw.mock.calls[0]![0].strings.join('')).toContain('app.teacher_handover_sweep()');
    expect(h.jobs.settled).toHaveBeenLastCalledWith(TEACHER_HANDOVER_SWEEP_JOB, expect.any(Date), { ok: true, counts: { changed: 2 } });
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
