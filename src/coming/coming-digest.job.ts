import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { ComingDigestConfig } from '../config/configuration';
import { PrismaService } from '../database/prisma.service';
import { errorName, JobRunner, type JobCounts } from '../jobs/job-runner';
import { NotificationsService } from '../notifications/notifications.service';
import {
  COMING_DIGEST_HOUR_LOCAL,
  COMING_DIGEST_INTERVAL_MS,
  COMING_DIGEST_JOB,
  COMING_DIGEST_SCHOOLS_PER_TICK,
} from './coming-digest';
import { comingDigestEntries, type ComingDigestRow } from './coming-digest-notices';

/**
 * Kommande's daily summary, a job of the JobRunner. Off when COMING_DIGEST_BACKGROUND=off (the test setup), and nothing for a school that
 * has not turned it on.
 *
 * Each tick:
 *   1. app.coming_digest_schools(): the schools that have it on;
 *   2. JobRunner.claimNightly: those of them past 17:00 local time with no run today, at most ten, each claimed by exactly one API instance;
 *   3. per school, app.coming_digest(school, today): the database compares the school's coming items with the picture of the last run, writes
 *      the notices and the new picture in one transaction and answers the notices. They are handed to the delivery after that commit, never
 *      before: a rolled-back run tells nobody.
 *
 * A school that fails is logged by id and error class and left for the claim to retry (two hours later, the same day); the next school still
 * runs. A second run of a day writes nothing. A process that stops between the commit and the hand-over leaves the notice in the app without a
 * push or an e-mail: one too few, never two.
 */
@Injectable()
export class ComingDigestJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ComingDigestJob.name);
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly jobs?: JobRunner,
  ) {}

  onModuleInit(): void {
    if (this.config?.get<ComingDigestConfig>('comingDigest')?.background !== true || !this.jobs) return;
    this.jobs.register({ name: COMING_DIGEST_JOB, intervalMs: COMING_DIGEST_INTERVAL_MS, tick: () => this.tick() });
  }

  onModuleDestroy(): void {
    this.jobs?.unregister(COMING_DIGEST_JOB);
  }

  get scheduled(): boolean {
    return this.jobs?.isScheduled(COMING_DIGEST_JOB) ?? false;
  }

  /** One pass; a tick while the last one runs waits for it instead. Never throws. */
  async tick(now?: Date): Promise<void> {
    if (this.running) return this.running;
    const started = new Date();
    this.running = this.pass(now)
      .then((counts) => this.jobs?.settled(COMING_DIGEST_JOB, started, { ok: true, counts }))
      .catch((error: unknown) => {
        this.logger.warn(`Coming digest tick failed [${errorName(error)}]`);
        this.jobs?.settled(COMING_DIGEST_JOB, started, { ok: false, error: errorName(error) });
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async pass(now?: Date): Promise<JobCounts> {
    const at = now ?? new Date();
    const candidates = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM app.coming_digest_schools() AS id`),
    );
    const ids = (candidates ?? []).map((row) => row.id);
    if (ids.length === 0 || !this.jobs) return { schools: 0 };
    const claimed = await this.jobs.claimNightly(COMING_DIGEST_JOB, COMING_DIGEST_HOUR_LOCAL, ids, COMING_DIGEST_SCHOOLS_PER_TICK, at);
    const total: JobCounts = { schools: claimed.length, failed: 0, notices: 0 };
    for (const claim of claimed) {
      try {
        total['notices']! += await this.runSchool(claim.schoolId, claim.localDay);
        await this.jobs.finishNightly(COMING_DIGEST_JOB, claim.schoolId, claim.localDay, new Date());
      } catch (error) {
        total['failed']! += 1;
        this.logger.warn(`Coming digest failed [school=${claim.schoolId}, ${errorName(error)}]`);
      }
    }
    return total;
  }

  /**
   * One school's run, for `localDay` (a DATE read as UTC midnight): the day the claim was made on, in the school's own dates. Answers how many
   * notices were written. Throws on a database failure; the claim is then retried.
   */
  async runSchool(schoolId: string, localDay: Date): Promise<number> {
    const day = localDay.toISOString().slice(0, 10);
    const written = await this.prisma.withDeliveryService(async (tx) => {
      // The delivery's door gives a statement 5 s; the run reads every coming item of the school, so it asks for the most the door's 10 s transaction leaves.
      await tx.$executeRaw`SET LOCAL statement_timeout = '9s'`;
      return tx.$queryRaw<ComingDigestRow[]>(
        Prisma.sql`SELECT notification_id, user_id, email, meta FROM app.coming_digest(${schoolId}::uuid, ${day}::date)`,
      );
    });
    const entries = comingDigestEntries(schoolId, written ?? []);
    if (entries.length > 0) this.notifications.deliverCommitted(entries);
    if ((written ?? []).length > 0) this.logger.log(`Coming digest [school=${schoolId}, notices=${written!.length}]`);
    return (written ?? []).length;
  }
}
