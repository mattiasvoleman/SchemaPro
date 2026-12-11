import { ServiceUnavailableException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import type { JobRunner } from '../jobs/job-runner';
import { HealthController, READINESS_DATABASE_TIMEOUT_MS, READINESS_JOBS_TIMEOUT_MS, READINESS_SHARE_MS, READINESS_STUCK_MS } from './health.controller';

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

    // docs/DEPLOYMENT.md §5.4 says three seconds for the database and one for the job ledger. The two tests around this one advance the fake
    // clock by the constants themselves, so a constant of 30 s or 300 s passed them (found by mutating it); the numbers are pinned here.
    it('holds the bounds that docs/DEPLOYMENT.md §5.4 states: three seconds for the database, one for the ledger', () => {
      expect(READINESS_DATABASE_TIMEOUT_MS).toBe(3_000);
      expect(READINESS_JOBS_TIMEOUT_MS).toBe(1_000);
    });

    // Every probe starts a timer for its bound; one that has been answered must not leave it running until the bound (harmless for a probe
    // now and then, but a flood of them would hold one live timer each for three seconds; found by mutating the clearing away).
    it('leaves no timer behind once the database and the ledger have answered', async () => {
      jest.useFakeTimers();
      try {
        const jobs = { readiness: jest.fn().mockResolvedValue({ scheduled: 1, failing: 0, overdue: 0 }) };
        const withJobs = new HealthController(prisma as unknown as PrismaService, jobs as unknown as JobRunner);
        await withJobs.readiness();
        expect(jest.getTimerCount()).toBe(0);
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
      const later = new HealthController(prisma as unknown as PrismaService, jobs as unknown as JobRunner);
      await expect(later.readiness()).resolves.toEqual({ status: 'ready', database: 'up' });
    });

    it('asks the database before the jobs, so an outage is still a 503', async () => {
      const jobs = { readiness: jest.fn() };
      prisma.$queryRaw.mockRejectedValue(new Error('ECONNREFUSED'));
      const withJobs = new HealthController(prisma as unknown as PrismaService, jobs as unknown as JobRunner);
      await expect(withJobs.readiness()).rejects.toThrow(ServiceUnavailableException);
      expect(jobs.readiness).not.toHaveBeenCalled();
    });
  });

  // g690 F3: the route is open and not rate limited, and a reading takes one of the pool's ten connections: probes share one.
  describe('readiness, shared by the probes', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('asks the database once for forty probes at once, and gives them all the same answer', async () => {
      let answer: (rows: unknown) => void = () => undefined;
      prisma.$queryRaw.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const probes = Array.from({ length: 40 }, () => controller.readiness());
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      answer([{ '1': 1 }]);
      const answers = await Promise.all(probes);
      expect(new Set(answers.map((one) => JSON.stringify(one)))).toEqual(new Set([JSON.stringify({ status: 'ready', database: 'up' })]));
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('answers the probes of the next two seconds from the same reading, and asks anew after them', async () => {
      await controller.readiness();
      await jest.advanceTimersByTimeAsync(READINESS_SHARE_MS - 1);
      await controller.readiness();
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      await controller.readiness();
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('shares a refusal too, so that a database that is down is not asked by every probe', async () => {
      prisma.$queryRaw.mockRejectedValue(new Error('ECONNREFUSED'));
      await expect(controller.readiness()).rejects.toThrow('Database is unreachable.');
      await expect(controller.readiness()).rejects.toThrow('Database is unreachable.');
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    });

    // The query cannot be cancelled: a database that hangs keeps its connection, and a new one for every window would take the pool.
    it('sends no second query while one is out, and gives it up after half a minute so that a lost connection does not hold the verdict', async () => {
      prisma.$queryRaw.mockReturnValue(new Promise(() => undefined));
      const probe = async () => {
        const verdict = controller.readiness().then(
          () => 'ready',
          () => 'unavailable',
        );
        await jest.advanceTimersByTimeAsync(READINESS_DATABASE_TIMEOUT_MS);
        await expect(verdict).resolves.toBe('unavailable');
        await jest.advanceTimersByTimeAsync(READINESS_SHARE_MS);
      };
      await probe();
      await probe();
      await probe();
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(READINESS_STUCK_MS);
      await probe();
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('asks again at once after an answered query: the next window is not held by the one before', async () => {
      await controller.readiness();
      await jest.advanceTimersByTimeAsync(READINESS_SHARE_MS);
      prisma.$queryRaw.mockRejectedValue(Object.assign(new Error('postgresql://user:hunter2@db/app is down'), { code: 'P1001' }));
      await expect(controller.readiness()).rejects.toMatchObject({ reason: 'the database refused the read (P1001)' });
    });

    it('says that the time ran out when the database does not answer, and never the driver\'s words', async () => {
      prisma.$queryRaw.mockReturnValue(new Promise(() => undefined));
      const reason = controller.readiness().catch((error: { reason: string }) => error.reason);
      await jest.advanceTimersByTimeAsync(READINESS_DATABASE_TIMEOUT_MS);
      await expect(reason).resolves.toBe('the database did not answer: no answer within 3000 ms');
    });
  });
});
