import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { GallringConfig } from '../config/configuration';
import { PrismaService } from '../database/prisma.service';
import { errorName, JobRunner, type JobCounts } from '../jobs/job-runner';
import { NotificationsService } from '../notifications/notifications.service';
import {
  FIXED_CLEANINGS_NOTICE_HOUR_LOCAL,
  FIXED_CLEANINGS_NOTICE_INTERVAL_MS,
  FIXED_CLEANINGS_NOTICE_JOB,
  FIXED_CLEANINGS_NOTICE_SCHOOLS_PER_TICK,
  noticeEntries,
  type NoticeRow,
} from './fixed-cleanings-notice';

/**
 * The notice that the fixed cleanings are paused (P4, 20270407090100), a job of the JobRunner. Off with GALLRING_BACKGROUND=off (the test setup), as the gallring is.
 *
 * From 2027-01-01, the school's own day, the three nightly cleanings that no retention decision reaches are paused for every school that has not decided (20270403090000). A school
 * that never opens Dataskydd would not learn it, so the database says so in the inbox of rektor and the full administrators, once a week ahead (from 2026-12-25) and once when
 * it takes effect (until 2027-01-15), and only to a school that has not decided. Every rule of it, who, when, how many times, is the database's
 * (app.fixed_cleanings_notice_phase, app.fixed_cleanings_notice_at); this job asks it and delivers what it wrote.
 *
 * Each tick:
 *   1. app.fixed_cleanings_notice_schools(): the schools that are due a notice at this moment: none outside the two windows, so on an ordinary day this is one cheap query
 *      every five minutes and nothing else;
 *   2. JobRunner.claimNightly: those of them past 07:00 local time with no run today, at most ten, each claimed by exactly one API instance;
 *   3. per school, one after another: app.fixed_cleanings_notify(school) writes the notices in one statement, once for each person and phase, and gives them back with
 *      the addresses, and they are handed to the delivery after the commit that wrote them, never before (a rolled-back write tells nobody); the claim is marked done.
 *
 * A school that fails is logged by id and error class and left for the claim to retry (two hours later, the same day); the next school still runs. The night is safe to run again:
 * a person is told a phase once whoever asks. Logs carry school ids and counts, never a name.
 */
@Injectable()
export class FixedCleaningsNoticeJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FixedCleaningsNoticeJob.name);
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly jobs?: JobRunner,
  ) {}

  onModuleInit(): void {
    if (this.config?.get<GallringConfig>('gallring')?.background !== true || !this.jobs) return;
    this.jobs.register({ name: FIXED_CLEANINGS_NOTICE_JOB, intervalMs: FIXED_CLEANINGS_NOTICE_INTERVAL_MS, tick: () => this.tick() });
  }

  onModuleDestroy(): void {
    this.jobs?.unregister(FIXED_CLEANINGS_NOTICE_JOB);
  }

  get scheduled(): boolean {
    return this.jobs?.isScheduled(FIXED_CLEANINGS_NOTICE_JOB) ?? false;
  }

  /** One pass; a tick while the last one runs waits for it instead. Never throws. */
  async tick(now?: Date): Promise<void> {
    if (this.running) return this.running;
    const started = new Date();
    this.running = this.pass(now)
      .then((counts) => this.jobs?.settled(FIXED_CLEANINGS_NOTICE_JOB, started, { ok: true, counts }))
      .catch((error: unknown) => {
        this.logger.warn(`Fixed cleanings notice tick failed [${errorName(error)}]`);
        this.jobs?.settled(FIXED_CLEANINGS_NOTICE_JOB, started, { ok: false, error: errorName(error) });
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async pass(now?: Date): Promise<JobCounts> {
    const at = now ?? new Date();
    const due = await this.prisma.withDeliveryService((tx) => tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM app.fixed_cleanings_notice_schools() AS id`));
    const ids = (due ?? []).map((row) => row.id);
    if (ids.length === 0 || !this.jobs) return { schools: 0 };
    const claimed = await this.jobs.claimNightly(FIXED_CLEANINGS_NOTICE_JOB, FIXED_CLEANINGS_NOTICE_HOUR_LOCAL, ids, FIXED_CLEANINGS_NOTICE_SCHOOLS_PER_TICK, at);
    const total: JobCounts = { schools: claimed.length, failed: 0, notices: 0 };
    for (const claim of claimed) {
      try {
        total['notices'] = (total['notices'] ?? 0) + (await this.runSchool(claim.schoolId));
        await this.jobs.finishNightly(FIXED_CLEANINGS_NOTICE_JOB, claim.schoolId, claim.localDay, new Date());
      } catch (error) {
        total['failed'] = (total['failed'] ?? 0) + 1;
        this.logger.warn(`Fixed cleanings notice failed [school=${claim.schoolId}, ${errorName(error)}]`);
      }
    }
    return total;
  }

  /** One school's night: writes the notices once and hands them to the delivery after the commit. Answers how many were written. Throws on a database failure; the claim is then retried. */
  async runSchool(schoolId: string): Promise<number> {
    const written = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<NoticeRow[]>(Prisma.sql`SELECT notification_id, user_id, email, meta FROM app.fixed_cleanings_notify(${schoolId}::uuid)`),
    );
    const rows = written ?? [];
    const entries = noticeEntries(schoolId, rows);
    if (entries.length > 0) this.notifications.deliverCommitted(entries);
    if (rows.length > 0) this.logger.log(`Fixed cleanings notice [school=${schoolId}, notices=${rows.length}]`);
    return rows.length;
  }
}
