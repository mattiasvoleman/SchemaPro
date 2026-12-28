import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { errorName, JobRunner } from '../jobs/job-runner';

export const TEACHER_HANDOVER_SWEEP_JOB = 'teacher-handover-sweep';
export const TEACHER_HANDOVER_SWEEP_INTERVAL_MS = 60_000;

/**
 * The handovers' sweep (app.teacher_handover_sweep(), 20270413090000), every minute: a run whose lease has run out is marked FAILED, and the list of who pressed is emptied
 * 30 days after a run ended, once its date has passed. Switched with CANDIDATES_BACKGROUND, as the sweep of *Första schemat* (app.first_schedule_sweep()).
 */
@Injectable()
export class TeacherHandoverSweep implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TeacherHandoverSweep.name);
  private sweeping: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly jobs?: JobRunner,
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

  async tick(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    const started = new Date();
    this.sweeping = this.sweep()
      .then((changed) => this.jobs?.settled(TEACHER_HANDOVER_SWEEP_JOB, started, { ok: true, counts: { changed } }))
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
