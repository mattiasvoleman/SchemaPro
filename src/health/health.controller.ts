import { Controller, Get, Optional } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators/public.decorator';
import { ProbeUnavailableException } from '../common/probe-unavailable';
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
/**
 * A reading answers every probe that asks while it is out and for this long after it: the route is open and not rate limited, and each reading takes one of the
 * pool's ten connections.
 */
export const READINESS_SHARE_MS = 2_000;
/** A read the database has not answered for this long is given up, and the next probe asks anew: a connection that is gone must not keep the verdict at 503 for ever. */
export const READINESS_STUCK_MS = 30_000;

/** The time ran out before `work` answered. */
class TimedOut extends Error {}

/** `work`, or a rejection after `ms`. The query itself is not cancelled (Prisma has no way to): it ends when the database answers or gives up. */
function within<T>(work: Promise<T> | PromiseLike<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    Promise.resolve(work),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimedOut(`no answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Why a read of the database failed, as the log may say it: never the driver's message, which can hold the connection string. */
function reasonOf(error: unknown): string {
  if (error instanceof TimedOut) return `the database did not answer: ${error.message}`;
  const code = (error as { code?: unknown } | null)?.code;
  const name = error instanceof Error ? error.name : typeof error;
  return `the database refused the read (${typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : name})`;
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
 * Railway's healthcheck (docs/DEPLOYMENT.md §5.4) asks `/health/ready` until it
 * gets a 2xx or its time runs out, before it takes the traffic from the one that
 * is running, and not after the deployment is live: a start that is refused, or
 * one that cannot reach its database, leaves the previous deployment serving.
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
  /** The verdict the probes share, and when it stops being shared (not while it is being made). */
  private shared?: { until: number; verdict: Promise<ReadinessResult> };
  /** The read of the database that is out, if one is: never a second one beside it. */
  private reading?: { since: number; answer: Promise<unknown> };

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly jobs?: JobRunner,
  ) {}

  @Get()
  liveness(): LivenessResult {
    return { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) };
  }

  @Get('ready')
  readiness(): Promise<ReadinessResult> {
    if (this.shared && Date.now() < this.shared.until) return this.shared.verdict;
    const verdict = this.judge();
    const shared = { until: Number.POSITIVE_INFINITY, verdict };
    this.shared = shared;
    const settled = () => {
      shared.until = Date.now() + READINESS_SHARE_MS;
    };
    void verdict.then(settled, settled);
    return verdict;
  }

  private async judge(): Promise<ReadinessResult> {
    try {
      await within(this.askTheDatabase(), READINESS_DATABASE_TIMEOUT_MS);
    } catch (error) {
      // The underlying driver error can contain the connection string; never
      // surface it on an unauthenticated endpoint.
      throw new ProbeUnavailableException('Database is unreachable.', reasonOf(error));
    }
    // The job ledger is a read of its own on the same pool; it is no part of the verdict, so one that does not come back is left out.
    const jobs = this.jobs ? await within(this.jobs.readiness(), READINESS_JOBS_TIMEOUT_MS).catch(() => null) : null;
    return jobs ? { status: 'ready', database: 'up', jobs } : { status: 'ready', database: 'up' };
  }

  /**
   * Cheapest possible round trip that proves the pool can reach Postgres and get a row back. Deliberately not a table read: an empty or RLS-filtered result would be
   * indistinguishable from a healthy one. The query cannot be cancelled, so while one is out (and not yet given up) the probes wait for that one.
   */
  private askTheDatabase(): Promise<unknown> {
    if (this.reading && Date.now() - this.reading.since < READINESS_STUCK_MS) return this.reading.answer;
    const answer = Promise.resolve(this.prisma.$queryRaw`SELECT 1`);
    const reading = { since: Date.now(), answer };
    this.reading = reading;
    const done = () => {
      if (this.reading === reading) this.reading = undefined;
    };
    void answer.then(done, done);
    return answer;
  }
}
