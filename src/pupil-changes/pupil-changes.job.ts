import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type PrismaClient } from '@prisma/client';
import { holdTheSchoolsPeople } from '../common/lock-order';
import { todayInZone } from '../common/utils/time';
import type { PupilChangesConfig } from '../config/configuration';
import { schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { askNewMentors, leaveNoticeEntries, type LeaveNoticeRow } from '../family/leave-notices';
import { errorName, JobRunner, type JobCounts } from '../jobs/job-runner';
import { NotificationsService } from '../notifications/notifications.service';
import { applyPupilChange, type PlannedChange, type PupilRow } from './apply';
import { PUPIL_CHANGES_INTERVAL_MS, PUPIL_CHANGES_JOB, PUPIL_CHANGES_PER_TICK } from './pupil-changes';

interface Outcome {
  result: 'made' | 'refused' | 'skipped';
  /** Notices the database wrote to new mentors, handed to the delivery when the transaction has committed. */
  told?: LeaveNoticeRow[];
}

/**
 * Makes the planned class changes and ends whose day has come (20270508090000), a job of the JobRunner, off when
 * PUPIL_CHANGES_BACKGROUND=off. No nightly claim: every pass takes what is due, one pupil per transaction, so two API
 * instances, a restart and a retry need nothing more, and one pupil's failure holds none of the others.
 *
 * The writes are the SS12000 sync's identity (app.sync_school_id), which may change a pupil's class and deactivate a
 * pupil, and no more: never the service key, and never the person who planned, whose right was asked then.
 *
 * A rule's no (the class gone, the läsår changed) is kept on the row, and the job leaves it for a person. A technical
 * failure is tried again at the next pass. Logs carry counts and error classes, never an id or a name.
 */
@Injectable()
export class PupilChangesJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PupilChangesJob.name);
  private running: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly jobs?: JobRunner,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  onModuleInit(): void {
    if (this.config?.get<PupilChangesConfig>('pupilChanges')?.background !== true || !this.jobs) return;
    this.jobs.register({ name: PUPIL_CHANGES_JOB, intervalMs: PUPIL_CHANGES_INTERVAL_MS, tick: () => this.tick() });
  }

  onModuleDestroy(): void {
    this.jobs?.unregister(PUPIL_CHANGES_JOB);
  }

  get scheduled(): boolean {
    return this.jobs?.isScheduled(PUPIL_CHANGES_JOB) ?? false;
  }

  /** One pass; a tick while the last one runs waits for it instead. Never throws. */
  async tick(now?: Date): Promise<void> {
    if (this.running) return this.running;
    const started = new Date();
    this.running = this.pass(now)
      .then((counts) => this.jobs?.settled(PUPIL_CHANGES_JOB, started, { ok: !counts['failed'], counts }))
      .catch((error: unknown) => {
        this.logger.warn(`Pupil changes tick failed [${errorName(error)}]`);
        this.jobs?.settled(PUPIL_CHANGES_JOB, started, { ok: false, error: errorName(error) });
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async pass(now?: Date): Promise<JobCounts> {
    const at = now ?? new Date();
    const due = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<Array<{ id: string; school_id: string }>>(
        Prisma.sql`SELECT id, school_id FROM app.pupil_changes_due(${PUPIL_CHANGES_PER_TICK}::integer, ${at}::timestamptz)`,
      ),
    );
    const total = { due: (due ?? []).length, made: 0, refused: 0, skipped: 0, failed: 0 };
    for (const change of due ?? []) {
      try {
        const { result, told } = await this.prisma.withSyncPrincipal(change.school_id, (tx) => this.make(tx, change.school_id, change.id, at));
        total[result] += 1;
        if (this.notifications && told && told.length > 0) this.notifications.deliverCommitted(leaveNoticeEntries(change.school_id, told));
      } catch (error) {
        total.failed += 1;
        this.logger.warn(`Pupil change failed [${errorName(error)}]`);
      }
    }
    if (total.made > 0 || total.refused > 0) {
      this.logger.log(`Pupil changes [made=${total.made}, refused=${total.refused}, failed=${total.failed}]`);
    }
    return total;
  }

  private async make(tx: PrismaClient, schoolId: string, id: string, at: Date): Promise<Outcome> {
    await tx.$executeRaw`SET LOCAL lock_timeout = '10s'`;
    await holdTheSchoolsPeople(tx, schoolId);
    const waiting = { id, schoolId, doneAt: null, refusedAt: null };
    const head = await tx.pupilChange.findFirst({ where: waiting, select: { studentId: true } });
    if (!head) return { result: 'skipped' };
    // The pupil's row before the plan's, as a hand change takes them (its trigger writes the plan). A row somebody holds
    // is left for the next pass.
    const [pupil] = await tx.$queryRaw<PupilRow[]>`
      SELECT "role"::text AS "role", "isActive", "studentGroupId"
        FROM "Users"
       WHERE "id" = ${head.studentId}::uuid AND "schoolId" = ${schoolId}::uuid
         FOR NO KEY UPDATE SKIP LOCKED`;
    if (!pupil) return { result: 'skipped' };
    const [row] = await tx.$queryRaw<Array<PlannedChange & { date: Date }>>`
      SELECT "studentId", "kind"::text AS "kind", "studentGroupId", "date"
        FROM "PupilChanges"
       WHERE "id" = ${id}::uuid AND "schoolId" = ${schoolId}::uuid AND "doneAt" IS NULL AND "refusedAt" IS NULL
         FOR UPDATE SKIP LOCKED`;
    if (!row) return { result: 'skipped' };
    // Asked again under the lock: the day may have been changed since the door answered.
    const today = todayInZone(await schoolTimezone(tx, schoolId), at);
    if (row.kind === 'END' ? row.date >= today : row.date > today) return { result: 'skipped' };

    const outcome = await applyPupilChange(tx, schoolId, row, pupil);
    if (outcome.refused) {
      await tx.pupilChange.update({ where: { id }, data: { refusedAt: new Date(), refusedCode: outcome.refused } });
      return { result: 'refused' };
    }
    return { result: 'made', told: await askNewMentors(tx) };
  }
}
