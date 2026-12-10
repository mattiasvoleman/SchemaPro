import { Controller, Get, Optional, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import { PrismaService } from '../database/prisma.service';
import { JobRunner, type JobsReadiness } from '../jobs/job-runner';

export interface LivenessResult {
  status: 'ok';
  uptimeSeconds: number;
}

export interface ReadinessResult {
  status: 'ready';
  database: 'up';
  /**
   * The background jobs, as counts (src/jobs): how many this process runs,
   * how many failed their last pass and how many no instance has finished a
   * pass of in three intervals. Absent when the job ledger cannot be read.
   * Never part of the verdict: a stuck nightly job does not stop the API
   * from serving.
   */
  jobs?: JobsReadiness;
}

/**
 * How long readiness waits for the database, and for the job ledger beside it, before it answers without them. A probe must not hang:
 * Railway asks `/health/ready` before it swaps a deployment in, and a pool that is taken or a database that does not answer would hold the
 * request until the client gave up.
 */
export const READINESS_DATABASE_TIMEOUT_MS = 3_000;
export const READINESS_JOBS_TIMEOUT_MS = 1_000;

/** `work`, or a rejection after `ms`. The query itself is not cancelled (Prisma has no way to): it ends when the database answers or gives up. */
function within<T>(work: Promise<T> | PromiseLike<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    Promise.resolve(work),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Container and load-balancer probes.
 *
 * Liveness and readiness are deliberately separate:
 *
 *   GET /health        — is this process alive? Touches nothing external.
 *   GET /health/ready  — can it serve traffic? Requires the database.
 *
 * Conflating them is a self-inflicted outage: if liveness depended on the
 * database, a brief Postgres blip would make every orchestrator kill every
 * container simultaneously, turning a recoverable dependency failure into a
 * full restart storm. Readiness is the probe that should drain a pod.
 *
 * Both routes are `@Public()` (no bearer token — a probe has no principal) and
 * `@SkipThrottle()` (a 15-second probe interval must never consume a tenant's
 * rate-limit budget or start failing under load).
 *
 * Railway's healthcheck (docs/DEPLOYMENT.md §5.4) asks `/health/ready` once for
 * each deployment, before it takes the traffic from the one that is running, and
 * never again after: a start that is refused, or one that cannot reach its
 * database, leaves the previous deployment serving.
 *
 * Neither response carries version, hostname, or dependency detail: these
 * endpoints are typically reachable from outside the cluster, and there is no
 * reason to hand an unauthenticated caller a fingerprint of the deployment.
 * The jobs line on readiness is three numbers for the same reason: no job
 * name, school, time or error.
 */
@Controller('health')
@Public()
@SkipThrottle()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly jobs?: JobRunner,
  ) {}

  @Get()
  liveness(): LivenessResult {
    return { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) };
  }

  @Get('ready')
  async readiness(): Promise<ReadinessResult> {
    try {
      // Cheapest possible round trip that proves the pool can reach Postgres
      // and get a row back. Deliberately not a table read: an empty or
      // RLS-filtered result would be indistinguishable from a healthy one.
      await within(this.prisma.$queryRaw`SELECT 1`, READINESS_DATABASE_TIMEOUT_MS);
    } catch {
      // The underlying driver error can contain the connection string; never
      // surface it on an unauthenticated endpoint.
      throw new ServiceUnavailableException('Database is unreachable.');
    }
    // The job ledger is a read of its own on the same pool; it is no part of the verdict, so one that does not come back is left out.
    const jobs = this.jobs ? await within(this.jobs.readiness(), READINESS_JOBS_TIMEOUT_MS).catch(() => null) : null;
    return jobs ? { status: 'ready', database: 'up', jobs } : { status: 'ready', database: 'up' };
  }
}
