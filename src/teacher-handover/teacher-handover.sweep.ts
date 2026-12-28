import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { errorName, JobRunner } from '../jobs/job-runner';
import type { OutboxEntry } from '../notifications/notification-outbox';
import { NotificationsService } from '../notifications/notifications.service';

export const TEACHER_HANDOVER_SWEEP_JOB = 'teacher-handover-sweep';
export const TEACHER_HANDOVER_SWEEP_INTERVAL_MS = 60_000;

/** A row of app.teacher_handover_notify. */
interface NoticeRow {
  notification_id: string;
  user_id: string;
  school_id: string;
  meta: Record<string, unknown>;
}

/**
 * The handovers' sweep (app.teacher_handover_sweep(), 20270413090000), every minute: a run whose lease has run out is marked FAILED, and the list of who pressed is emptied
 * 30 days after a run ended, once its date has passed. Then the two teachers of a run that was interrupted or abandoned after it wrote something are told
 * (app.teacher_handover_notify(), 20270414090000): nobody signed in was left to say it. Switched with CANDIDATES_BACKGROUND, as the sweep of *Första schemat*
 * (app.first_schedule_sweep()).
 */
@Injectable()
export class TeacherHandoverSweep implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TeacherHandoverSweep.name);
  private sweeping: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly jobs?: JobRunner,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  onModuleInit(): void {
    if (this.config?.get<{ background?: boolean }>('candidates')?.background === false || !this.jobs) return;
    this.jobs.register({ name: TEACHER_HANDOVER_SWEEP_JOB, intervalMs: TEACHER_HANDOVER_SWEEP_INTERVAL_MS, tick: () => this.tick() });
  }

  onModuleDestroy(): void {
    this.jobs?.unregister(TEACHER_HANDOVER_SWEEP_JOB);
  }

  /** The door, in a short transaction of its own with no principal. Returns how many rows it changed. */
  async sweep(): Promise<number> {
    const rows = await this.prisma.withDeliveryService((tx) => tx.$queryRaw<{ changed: number }[]>(Prisma.sql`SELECT app.teacher_handover_sweep() AS "changed"`));
    return Number(rows?.[0]?.changed ?? 0);
  }

  /** The notices the database writes for the runs nobody was left to tell of, handed to the delivery after its commit. Returns how many were written. */
  async tell(): Promise<number> {
    const rows =
      (await this.prisma.withDeliveryService((tx) =>
        tx.$queryRaw<NoticeRow[]>(Prisma.sql`SELECT notification_id, user_id, school_id, meta FROM app.teacher_handover_notify()`),
      )) ?? [];
    if (rows.length > 0) this.notifications?.deliverCommitted(noticeEntries(rows));
    return rows.length;
  }

  async tick(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    const started = new Date();
    this.sweeping = this.sweep()
      .then(async (changed) => {
        const notices = await this.tell();
        this.jobs?.settled(TEACHER_HANDOVER_SWEEP_JOB, started, { ok: true, counts: { changed, notices } });
      })
      .catch((error: unknown) => {
        this.logger.warn(`Teacher handover sweep failed [${errorName(error)}]`);
        this.jobs?.settled(TEACHER_HANDOVER_SWEEP_JOB, started, { ok: false, error: errorName(error) });
      })
      .finally(() => {
        this.sweeping = null;
      });
    return this.sweeping;
  }
}

/** One entry for each run's two teachers: the meta is the run's, the recipients theirs. */
function noticeEntries(rows: readonly NoticeRow[]): OutboxEntry[] {
  const byRun = new Map<string, OutboxEntry>();
  for (const row of rows) {
    const key = `${String(row.meta['handoverId'])}:${String(row.meta['direction'])}`;
    const entry = byRun.get(key) ?? { schoolId: row.school_id, type: 'SCHEDULE_CHANGED' as const, meta: row.meta, recipients: [] };
    entry.recipients.push({ userId: row.user_id, notificationId: row.notification_id });
    byRun.set(key, entry);
  }
  return [...byRun.values()];
}
