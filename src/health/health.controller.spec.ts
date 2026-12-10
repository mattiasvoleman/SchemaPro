import { ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import type { JobRunner } from '../jobs/job-runner';
import { HealthController, READINESS_DATABASE_TIMEOUT_MS, READINESS_JOBS_TIMEOUT_MS } from './health.controller';

describe('HealthController', () => {
  let prisma: { $queryRaw: jest.Mock };
  let controller: HealthController;

  beforeEach(() => {
    prisma = { $queryRaw: jest.fn().mockResolvedValue([{ '1': 1 }]) };
    controller = new HealthController(prisma as unknown as PrismaService);
  });

  describe('liveness', () => {
    it('reports ok without touching the database', () => {
      expect(controller.liveness()).toEqual({
        status: 'ok',
        uptimeSeconds: expect.any(Number),
      });
      // The whole point of a separate liveness probe: a database outage must
      // not make every container look dead.
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('reports uptime as whole seconds', () => {
      jest.spyOn(process, 'uptime').mockReturnValue(42.987);
      expect(controller.liveness().uptimeSeconds).toBe(42);
    });
  });

  describe('readiness', () => {
    it('reports ready when the database answers', async () => {
      await expect(controller.readiness()).resolves.toEqual({
        status: 'ready',
        database: 'up',
      });
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('returns 503 when the database is unreachable', async () => {
      prisma.$queryRaw.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(controller.readiness()).rejects.toThrow(
        ServiceUnavailableException,
      );
    });

    // Railway's healthcheck asks this route before it swaps a deployment in (docs/DEPLOYMENT.md §5.4): a database that does not answer must
    // end in a 503, never in a request that hangs until the client gives up.
    it('answers 503 when the database does not answer within three seconds', async () => {
      jest.useFakeTimers();
      try {
        prisma.$queryRaw.mockReturnValue(new Promise(() => undefined));
        const verdict = controller.readiness().then(
          () => 'ready',
          (error: unknown) => error,
        );
        await jest.advanceTimersByTimeAsync(READINESS_DATABASE_TIMEOUT_MS - 1);
        await expect(Promise.race([verdict, Promise.resolve('still waiting')])).resolves.toBe('still waiting');
        await jest.advanceTimersByTimeAsync(1);
        await expect(verdict).resolves.toBeInstanceOf(ServiceUnavailableException);
      } finally {
        jest.useRealTimers();
      }
    });

    it('answers ready without the job counts when the ledger does not answer within a second', async () => {
      jest.useFakeTimers();
      try {
        const jobs = { readiness: jest.fn().mockReturnValue(new Promise(() => undefined)) };
        const withJobs = new HealthController(prisma as unknown as PrismaService, jobs as unknown as JobRunner);
        const verdict = withJobs.readiness();
        await jest.advanceTimersByTimeAsync(READINESS_JOBS_TIMEOUT_MS);
        await expect(Promise.race([verdict, Promise.resolve('still waiting')])).resolves.toEqual({ status: 'ready', database: 'up' });
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not leak the driver error to the caller', async () => {
      // Driver errors embed the connection string, including credentials.
      prisma.$queryRaw.mockRejectedValue(
        new Error('connect ECONNREFUSED postgresql://user:hunter2@db:5432/app'),
      );

      await expect(controller.readiness()).rejects.toThrow(
        'Database is unreachable.',
      );
      await expect(controller.readiness()).rejects.not.toThrow(/hunter2/);
    });

    it('adds the background jobs as three counts, and nothing when the ledger cannot be read', async () => {
      const jobs = { readiness: jest.fn().mockResolvedValue({ scheduled: 4, failing: 1, overdue: 0 }) };
      const withJobs = new HealthController(prisma as unknown as PrismaService, jobs as unknown as JobRunner);
      await expect(withJobs.readiness()).resolves.toEqual({
        status: 'ready',
        database: 'up',
        jobs: { scheduled: 4, failing: 1, overdue: 0 },
      });
      // A failing job is not a reason to drain the instance.
      jobs.readiness.mockResolvedValueOnce(null);
      await expect(withJobs.readiness()).resolves.toEqual({ status: 'ready', database: 'up' });
    });

    it('asks the database before the jobs, so an outage is still a 503', async () => {
      const jobs = { readiness: jest.fn() };
      prisma.$queryRaw.mockRejectedValue(new Error('ECONNREFUSED'));
      const withJobs = new HealthController(prisma as unknown as PrismaService, jobs as unknown as JobRunner);
      await expect(withJobs.readiness()).rejects.toThrow(ServiceUnavailableException);
      expect(jobs.readiness).not.toHaveBeenCalled();
    });
  });
});
