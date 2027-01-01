import { ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type FirstScheduleRun, type FirstScheduleRunStatus, type PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { BoardTrayService } from '../board-tray/board-tray.service';
import { grundschemaDigests, grundschemaState } from '../calendar/grundschema-state';
import { ScheduleVersionsService, type RestoreResult } from '../calendar/schedule-versions.service';
import { ACADEMIC_YEAR_NOT_FOUND } from '../common/problems';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { errorName, JobRunner } from '../jobs/job-runner';
import { abandonedAt, INSTANCE_NAME, isUniqueViolation } from '../optimization/generate-runs';
import { lockYearForRegeneration, SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { directReachUnanswered, mustAsk, readDirectReachFacts } from '../publication/direct-reach';
import { teacherHandoverRunning, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import { enterGrundschemaWrite, publishModeOf } from '../publication/publish-mode';
import {
  FIRST_SCHEDULE_ABANDONED,
  FIRST_SCHEDULE_ALREADY_RUNNING,
  FIRST_SCHEDULE_ERRORS,
  FIRST_SCHEDULE_GENERATE_RUNNING,
  FIRST_SCHEDULE_INTERRUPTED,
  FIRST_SCHEDULE_NOT_ACTIVE,
  FIRST_SCHEDULE_NOT_CONTINUABLE,
  FIRST_SCHEDULE_NOT_FOUND,
  FIRST_SCHEDULE_NOT_UNDOABLE,
  FIRST_SCHEDULE_NOTHING_TO_LAY,
  FIRST_SCHEDULE_UNDONE,
  FIRST_SCHEDULE_VERSION_GONE,
  rowFailureOf,
} from './first-schedule.codes';
import { recoverOf, refusalCodeOf } from './first-schedule.recover';
import { layableOf, runFirstSchedule, type FirstScheduleOutcome, type Leftover } from './first-schedule.steps';
import { FIRST_SCHEDULE_LEASE_SECONDS, FirstScheduleWriter, frozenOf, RunGone, type RunControl, type RunState, waitedOutPublication } from './first-schedule.writer';

export const FIRST_SCHEDULE_SWEEP_JOB = 'first-schedule-sweep';
export const FIRST_SCHEDULE_SWEEP_INTERVAL_MS = 60_000;
/** How often a run renews its lease and looks for the school's stop, between its steps and during them. */
export const FIRST_SCHEDULE_HEARTBEAT_MS = 5_000;
/** The one version a run saves, before its first write: *Ångra allt* goes back to it, and it stays in Versioner. */
export const FIRST_SCHEDULE_VERSION_NAME = 'Före första schemat';
/** How many times the start of a run waits out a hand edit that holds the year. */
const BEGIN_TRIES = 3;
/**
 * The runs this process works on at once; the others wait as PENDING with a live lease. A proposal of the job holds one of the request pool's connections for as long as it
 * counts (up to 90 s: 60 s of counting, and the reads around it; up to 210 s for the count of the engine's step, where that is switched on), so each run at work takes one of the
 * pool's ten from everybody else (DEPLOYMENT §61).
 */
export const FIRST_SCHEDULE_CONCURRENT = 2;

const ACTIVE: FirstScheduleRunStatus[] = ['PENDING', 'RUNNING', 'STOPPING'];
const FINISHED: FirstScheduleRunStatus[] = ['SUCCEEDED', 'STOPPED', 'FAILED'];

/** A run as the panel reads it: ids and counts, and the names of the two people it may name, read now and never stored. */
export interface FirstScheduleView {
  id: string;
  academicYearId: string;
  status: FirstScheduleRunStatus;
  mayMoveStanding: boolean;
  attempt: number;
  phase: string | null;
  pass: number;
  round: number;
  rounds: number;
  roundGrade: number | null;
  total: number;
  /** The lessons on the board, whoever laid them; `placed` is the run's own. */
  laid: number;
  /** The lessons this run put on the board, those it laid back from the tray among them: what *Ångra allt* takes off it. */
  placed: number;
  moved: number;
  leftover: Leftover[] | null;
  stopReason: string | null;
  errorCode: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  undoneAt: string | null;
  versionId: string | null;
  /** Who pressed, read off the version while it is there. */
  startedBy: string | null;
  canContinue: boolean;
  /** Whether *Ångra allt* is offered: the run ended, its version is there, and the year holds what the run left. Asked only of a run that has ended. */
  canUndo: boolean;
  /** Somebody else has written the year's lessons since the run began: when the last such change was, and who made it, as far as the change log says. */
  changed: { at: string | null; by: string | null } | null;
  /**
   * Something of the year has been published since the run saved its version, so what *Ångra allt* takes away may stand in the calendar of pupils and guardians: the school's
   * publication mode now, which says when it leaves it (DIRECT at once, DRAFT at the next publication). Null: nothing published since, or nothing to undo.
   */
  publishedSince: 'DIRECT' | 'DRAFT' | null;
}

export interface FirstScheduleStart {
  academicYearId: string;
  mayMoveStanding?: boolean;
}

interface Flight {
  state: RunState;
  control: RunControl;
  timer?: ReturnType<typeof setInterval>;
  /** A heartbeat is on its way: the next one is skipped. */
  renewing?: boolean;
  /** Set while the run waits for its turn; calling it takes the run out of the queue (stopped, lost or shut down). */
  leave?: () => void;
}

/**
 * LÄGG ETT FÖRSTA SCHEMA (F1b): the board's own way through an empty week, as a job. A RUN IS A ROW (FirstScheduleRuns, 20270411090000): a lease, a heartbeat, one active
 * per year, a sweep. The task runs in the API process that took the request, as the administrator who pressed (every read and write under row-level security), and the
 * board is its state: a process that goes away fails its runs at once (onModuleDestroy), one that is lost is failed by the sweep, and *Fortsätt* takes what is left from
 * the tray under a new attempt. Nothing is resumed by itself: another process has not got the administrator's login.
 *
 * WHAT IS LAID, IS LAID. Each write is its own transaction (first-schedule.writer.ts); a run that ends early leaves the lessons it wrote, unlocked and the engine's, and
 * *Ångra allt* restores the one version saved before the first write, only while the year still holds what the run left.
 */
@Injectable()
export class FirstScheduleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FirstScheduleService.name);
  private readonly inFlight = new Map<string, Flight>();
  private sweeping: Promise<void> | null = null;
  /** onModuleDestroy has run: a start that comes in before the server has closed is ended at once. */
  private closing = false;
  /** The runs at work (at most FIRST_SCHEDULE_CONCURRENT), and those waiting for a turn in the order they came. */
  private working = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly tray: BoardTrayService,
    private readonly versions: ScheduleVersionsService,
    private readonly writer: FirstScheduleWriter,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly jobs?: JobRunner,
  ) {}

  onModuleInit(): void {
    if (this.config?.get<{ background?: boolean }>('candidates')?.background === false || !this.jobs) return;
    this.jobs.register({ name: FIRST_SCHEDULE_SWEEP_JOB, intervalMs: FIRST_SCHEDULE_SWEEP_INTERVAL_MS, tick: () => this.tick() });
  }

  /**
   * SIGTERM (a deploy): no new step is begun, and every run of this process is failed at once with FIRST_SCHEDULE_INTERRUPTED, so the panel says the run was broken off and
   * can be continued, instead of waiting out the lease. A write that is on its way finds the row no longer active and is taken back whole.
   */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    this.jobs?.unregister(FIRST_SCHEDULE_SWEEP_JOB);
    const flights = [...this.inFlight.values()];
    for (const flight of flights) {
      flight.control.interrupted = true;
      if (flight.timer) clearInterval(flight.timer);
      flight.leave?.();
    }
    this.inFlight.clear();
    await Promise.allSettled(flights.map((flight) => this.fail(flight.state, FIRST_SCHEDULE_INTERRUPTED)));
  }

  /** The runs this instance is working on, by id. */
  get running(): string[] {
    return [...this.inFlight.keys()];
  }

  // ---------------------------------------------------------------------------
  // The sweep

  /** app.first_schedule_sweep() in a short transaction of its own, with no principal. Returns how many rows it changed. */
  async sweep(): Promise<number> {
    const rows = await this.prisma.withDeliveryService((tx) => tx.$queryRaw<{ changed: number }[]>(Prisma.sql`SELECT app.first_schedule_sweep() AS "changed"`));
    return Number(rows?.[0]?.changed ?? 0);
  }

  async tick(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    const started = new Date();
    this.sweeping = this.sweep()
      .then((changed) => this.jobs?.settled(FIRST_SCHEDULE_SWEEP_JOB, started, { ok: true, counts: { changed } }))
      .catch((error: unknown) => {
        this.logger.warn(`First schedule sweep failed [${errorName(error)}]`);
        this.jobs?.settled(FIRST_SCHEDULE_SWEEP_JOB, started, { ok: false, error: errorName(error) });
      })
      .finally(() => {
        this.sweeping = null;
      });
    return this.sweeping;
  }

  private async sweepBeforeStart(): Promise<void> {
    try {
      await this.sweep();
    } catch (error) {
      this.logger.warn(`First schedule sweep before a start failed [${errorName(error)}]`);
    }
  }

  // ---------------------------------------------------------------------------
  // Start, continue, stop, undo

  /**
   * A run, inserted PENDING, and its task started. Refused here, before the 202: 409 FIRST_SCHEDULE_ALREADY_RUNNING beside an active run of the year (and on the unique
   * index, for two starts at once), 409 FIRST_SCHEDULE_GENERATE_RUNNING while Generera goes, 409 DIRECT_REACH_UNANSWERED for a school in Direkt that has not answered the
   * question about published lessons (asked at the click, as Generera's: a run cannot answer it), 409 FIRST_SCHEDULE_NOTHING_TO_LAY when the tray has nothing the fill lays.
   */
  async start(dto: FirstScheduleStart, user: AuthenticatedUser): Promise<{ runId: string }> {
    const schoolId = requireSchoolId(user);
    const userId = requireUserId(user);
    const { academicYearId } = dto;
    await this.sweepBeforeStart();
    const runId = await this.prisma
      .withRls(user, async (tx) => {
        await this.yearIsTheSchools(tx, academicYearId);
        // The year's lock exclusive: a start of Generera takes it shared, so that neither begins beside the other unseen.
        await lockYearForRegeneration(tx, academicYearId, SCHEDULE_BUSY);
        await this.refuseBesideRuns(tx, academicYearId);
        await this.refuseUnansweredReach(tx, schoolId, academicYearId);
        if (layableOf((await this.tray.trayIn(tx, academicYearId, undefined)).bricks).length === 0) {
          throw new ConflictException({ message: 'Det finns ingenting att lägga: alla timplanens lektioner ligger redan, eller går inte att lägga för sig.', code: FIRST_SCHEDULE_NOTHING_TO_LAY });
        }
        const row = await tx.firstScheduleRun.create({
          data: { schoolId, academicYearId, mayMoveStanding: dto.mayMoveStanding === true, claimedBy: INSTANCE_NAME, drivenBy: [userId] },
          select: { id: true },
        });
        return row.id;
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) throw alreadyRunning();
        throw error;
      });
    this.logger.log(`First schedule started [runId=${runId}, academicYearId=${academicYearId}]`);
    this.launch({
      runId,
      attempt: 1,
      user,
      academicYearId,
      versionId: '',
      mayMoveStanding: dto.mayMoveStanding === true,
      boardState: '',
      own: new Map(),
      frozen: new Set(),
      moved: 0,
      laid: 0,
      lessons: 0,
    });
    return { runId };
  }

  /**
   * *Fortsätt*: the year's latest run that stopped or failed, made active again under a new attempt; it goes on from the tray as it stands, with the same version, so that
   * *Ångra allt* still goes back to before the whole run. A run that was undone is not continued, nor one whose version has been removed: a new one is started.
   */
  async continueRun(runId: string, user: AuthenticatedUser): Promise<{ runId: string }> {
    const schoolId = requireSchoolId(user);
    const userId = requireUserId(user);
    await this.sweepBeforeStart();
    const state = await this.prisma
      .withRls(user, async (tx) => {
        const row = await this.latestOfItsYear(tx, runId);
        if (row.run.undoneAt !== null) throw new ConflictException({ message: 'Körningen är ångrad. Starta en ny.', code: FIRST_SCHEDULE_UNDONE });
        if (!row.isLatest || (row.run.status !== 'STOPPED' && row.run.status !== 'FAILED')) throw notContinuable();
        await lockYearForRegeneration(tx, row.run.academicYearId, SCHEDULE_BUSY);
        // Asked under the year's lock, which the removal of a run's version takes too (ScheduleVersionsService.remove).
        if (row.run.versionId !== null && (await tx.scheduleVersion.findUnique({ where: { id: row.run.versionId }, select: { id: true } })) === null) {
          throw new ConflictException({ message: 'Versionen Före första schemat är borttagen, så körningen kan inte fortsätta: det den lade till härnäst skulle inte gå att ångra. Starta en ny körning, som sparar en ny.', code: FIRST_SCHEDULE_VERSION_GONE });
        }
        await this.refuseBesideRuns(tx, row.run.academicYearId);
        await this.refuseUnansweredReach(tx, schoolId, row.run.academicYearId);
        const changed = await tx.$executeRaw(Prisma.sql`
          UPDATE "FirstScheduleRuns"
             SET "status" = 'PENDING', "attempt" = "attempt" + 1, "finishedAt" = NULL, "errorCode" = NULL, "error" = NULL, "errorParams" = NULL,
                 "stopReason" = NULL, "leftover" = NULL, "claimedBy" = ${INSTANCE_NAME}, "heartbeatAt" = now(), "startedAt" = now(),
                 "phase" = NULL, "pass" = 0, "round" = 0, "rounds" = 0, "roundGrade" = NULL,
                 "leaseUntil" = now() + make_interval(secs => ${FIRST_SCHEDULE_LEASE_SECONDS}),
                 "drivenBy" = array_append(array_remove("drivenBy", ${userId}::uuid), ${userId}::uuid)
           WHERE "id" = ${runId}::uuid AND "attempt" = ${row.run.attempt} AND "status" IN ('STOPPED', 'FAILED') AND "undoneAt" IS NULL`);
        if (changed !== 1) throw notContinuable();
        return stateOf(row.run, user);
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) throw alreadyRunning();
        throw error;
      });
    this.logger.log(`First schedule continued [runId=${runId}, attempt=${state.attempt}]`);
    this.launch(state);
    return { runId };
  }

  /** *Stoppa*: the step that is writing finishes, what is laid stays. Asked of the row, which the task reads before every step. */
  async stop(runId: string, user: AuthenticatedUser): Promise<void> {
    await this.prisma.withRls(user, async (tx) => {
      const changed = await tx.firstScheduleRun.updateMany({ where: { id: runId, status: { in: ['PENDING', 'RUNNING'] } }, data: { status: 'STOPPING' } });
      if (changed.count === 1) return;
      const row = await tx.firstScheduleRun.findUnique({ where: { id: runId }, select: { status: true } });
      if (row === null) throw notFound();
      if (row.status !== 'STOPPING') throw new ConflictException({ message: 'Körningen går inte längre.', code: FIRST_SCHEDULE_NOT_ACTIVE });
    });
    const flight = this.inFlight.get(runId);
    if (flight) {
      flight.control.stopping = true;
      flight.leave?.();
    }
  }

  /**
   * *Ångra allt*: the version saved before the first write restored, only while the year holds what the run left (the restore's own `expectedState`), and the run marked
   * undone in the same transaction. In Direkt the restore asks its own question about work done by hand on the calendar (RESTORE_LOSES_HAND_WORK).
   */
  async undo(runId: string, accepted: { confirmHandChanged?: number }, user: AuthenticatedUser): Promise<RestoreResult> {
    // A run whose process is gone is shown as broken off (latest) before the sweep has come round; it is made so here too.
    await this.sweepBeforeStart();
    const { run, isLatest } = await this.prisma.withRls(user, (tx) => this.latestOfItsYear(tx, runId));
    const reason = !isLatest
      ? 'NOT_LATEST'
      : ACTIVE.includes(run.status)
        ? 'ACTIVE'
        : run.versionId === null
          ? 'NO_VERSION'
          : run.undoneAt !== null
            ? 'UNDONE'
            : run.othersWroteAt !== null
              ? 'OTHERS_WROTE'
              : null;
    if (reason !== null) {
      throw new ConflictException({
        message: 'Ångra allt går inte för den här körningen. Versionen Före första schemat finns i Versioner, om den inte har tagits bort.',
        code: FIRST_SCHEDULE_NOT_UNDOABLE,
        params: { reason },
      });
    }
    return this.versions.restore(run.versionId!, user, { expectedState: run.boardState!, ...(accepted.confirmHandChanged !== undefined ? { confirmHandChanged: accepted.confirmHandChanged } : {}) }, async (tx) => {
      const changed = await tx.firstScheduleRun.updateMany({
        where: { id: runId, attempt: run.attempt, versionId: run.versionId, undoneAt: null, status: { in: FINISHED } },
        data: { undoneAt: new Date() },
      });
      if (changed.count !== 1) throw new ConflictException({ message: 'Körningen har ändrats sedan du tryckte. Läs om och försök igen.', code: FIRST_SCHEDULE_NOT_UNDOABLE, params: { reason: 'MOVED_ON' } });
    });
  }

  // ---------------------------------------------------------------------------
  // The panel's read

  /**
   * The year's latest run. While it goes: the row alone. Once it has ended: whether its version is there, and whether the year holds what the run left (a hash of the
   * year's lessons, asked here and at *Ångra allt* and nowhere else).
   */
  async latest(academicYearId: string, user: AuthenticatedUser): Promise<{ run: FirstScheduleView | null }> {
    return this.prisma.withRls(user, async (tx) => {
      const row = await tx.firstScheduleRun.findFirst({ where: { academicYearId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
      if (row === null) return { run: null };
      // A run whose lease has run out before the sweep has come round is shown as what the sweep will make of it.
      const gone = ACTIVE.includes(row.status) && row.leaseUntil.getTime() < Date.now();
      const status: FirstScheduleRunStatus = gone ? 'FAILED' : row.status;
      const ended = FINISHED.includes(status);
      const version =
        row.versionId === null ? null : await tx.scheduleVersion.findUnique({ where: { id: row.versionId }, select: { createdById: true, createdAt: true } });
      const startedBy = version?.createdById ? await nameOf(tx, version.createdById) : null;
      let canUndo = false;
      let changed: FirstScheduleView['changed'] = null;
      let publishedSince: FirstScheduleView['publishedSince'] = null;
      if (ended && row.undoneAt === null && version !== null) {
        const differs = row.othersWroteAt !== null || (await grundschemaState(tx, academicYearId)) !== row.boardState;
        canUndo = !differs;
        if (differs) changed = await lastChangeNotTheRuns(tx, row, version.createdAt);
        else if (await publishedAfter(tx, academicYearId, version.createdAt)) publishedSince = await publishModeOf(tx, requireSchoolId(user));
      }
      return {
        run: {
          id: row.id,
          academicYearId: row.academicYearId,
          status,
          mayMoveStanding: row.mayMoveStanding,
          attempt: row.attempt,
          phase: row.phase,
          pass: row.pass,
          round: row.round,
          rounds: row.rounds,
          roundGrade: row.roundGrade,
          total: row.total,
          laid: row.laid,
          placed: Object.keys((row.ownLessons ?? {}) as Record<string, string>).length,
          moved: row.moved,
          leftover: row.leftover === null ? null : (row.leftover as unknown as Leftover[]),
          stopReason: row.stopReason,
          errorCode: gone ? FIRST_SCHEDULE_ABANDONED : row.errorCode,
          error: gone ? FIRST_SCHEDULE_ERRORS[FIRST_SCHEDULE_ABANDONED]! : row.error,
          createdAt: row.createdAt.toISOString(),
          finishedAt: row.finishedAt?.toISOString() ?? null,
          undoneAt: row.undoneAt?.toISOString() ?? null,
          versionId: version === null ? null : row.versionId,
          startedBy,
          // A run that saved a version needs it still: without it what more it lays could not be taken back.
          canContinue: (status === 'STOPPED' || status === 'FAILED') && row.undoneAt === null && (row.versionId === null || version !== null),
          canUndo,
          changed,
          publishedSince,
        },
      };
    });
  }

  // ---------------------------------------------------------------------------
  // The task

  private launch(state: RunState): void {
    // A start that came in while the process was shutting down: ended at once, so that the panel offers *Fortsätt* and no lease is waited out.
    if (this.closing) {
      void this.fail(state, FIRST_SCHEDULE_INTERRUPTED).catch((error: unknown) => {
        this.logger.warn(`First schedule could not be marked interrupted [runId=${state.runId}, ${errorName(error)}]`);
      });
      return;
    }
    const flight: Flight = { state, control: { stopping: false, lost: false, interrupted: false } };
    this.inFlight.set(state.runId, flight);
    flight.timer = setInterval(() => void this.renew(flight), FIRST_SCHEDULE_HEARTBEAT_MS);
    flight.timer.unref();
    void this.run(flight)
      .catch((error: unknown) => {
        this.logger.error(`First schedule ${state.runId} crashed outside its own error handling [${errorName(error)}]`);
      })
      .finally(() => {
        if (flight.timer) clearInterval(flight.timer);
        if (this.inFlight.get(state.runId) === flight) this.inFlight.delete(state.runId);
      });
  }

  /** Waits for the run's turn (FIRST_SCHEDULE_CONCURRENT at a time) and works it. */
  private async run(flight: Flight): Promise<void> {
    if (!(await this.turn(flight))) return this.leftBeforeItsTurn(flight);
    try {
      await this.work(flight);
    } finally {
      const next = this.waiting.shift();
      // The turn passes on: the number at work is the same.
      if (next) next();
      else this.working -= 1;
    }
  }

  /** True when the run has its turn; false when it left the queue without one. */
  private turn(flight: Flight): Promise<boolean> {
    if (this.working < FIRST_SCHEDULE_CONCURRENT) {
      this.working += 1;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const go = () => {
        flight.leave = undefined;
        resolve(true);
      };
      this.waiting.push(go);
      flight.leave = () => {
        const at = this.waiting.indexOf(go);
        if (at >= 0) this.waiting.splice(at, 1);
        flight.leave = undefined;
        resolve(false);
      };
    });
  }

  /** Stopped while it waited: ended as the school asked, with nothing read or written of the board. A run lost or shut down is ended by whoever took it. */
  private async leftBeforeItsTurn(flight: Flight): Promise<void> {
    const { state, control } = flight;
    if (control.lost || control.interrupted) return;
    try {
      await this.prisma.withRls(state.user, (tx) =>
        tx.firstScheduleRun.updateMany({
          where: { id: state.runId, attempt: state.attempt, status: 'STOPPING' },
          data: { status: 'STOPPED', stopReason: 'ASKED', finishedAt: new Date() },
        }),
      );
    } catch (error) {
      this.logger.warn(`First schedule could not be marked stopped [runId=${state.runId}, ${errorName(error)}]`);
    }
  }

  /** Never throws past its own error handling: the row says how it ended, or the sweep will. */
  private async work(flight: Flight): Promise<void> {
    const { state, control } = flight;
    try {
      await this.begin(state);
      const outcome = await runFirstSchedule(this.writer.doorsFor(state, control));
      if (control.lost || control.interrupted) return;
      await this.finish(state, outcome);
    } catch (error) {
      if (control.lost || control.interrupted || error instanceof RunGone) return;
      const code = refusalCodeOf(error);
      // The code and the error's name, never its message: a refusal names teachers and classes.
      this.logger.warn(`First schedule failed [runId=${state.runId}, ${code ?? errorName(error)}]`);
      try {
        await this.fail(state, code);
      } catch (failure) {
        // The administrator may have lost the right to write: the lease runs out and the sweep ends the run.
        this.logger.warn(`First schedule could not be marked failed [runId=${state.runId}, ${errorName(failure)}]`);
      }
    }
  }

  /**
   * The run's start: PENDING to RUNNING. A new run saves its one version here, under the year's lock, with the state the year was in; a continued run has both already.
   * Either way the lessons the run may not move are read. A hand edit that holds the year is waited out.
   */
  private async begin(state: RunState): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      try {
        return await waitedOutPublication(() => this.beginOnce(state), () => false);
      } catch (error) {
        if (tries >= BEGIN_TRIES || recoverOf(error) !== 'CHANGED') throw error;
      }
    }
  }

  private async beginOnce(state: RunState): Promise<void> {
    const begun = await this.prisma.withRls(state.user, async (tx) => {
      await enterGrundschemaWrite(tx, requireSchoolId(state.user));
      await lockYearForRegeneration(tx, state.academicYearId, SCHEDULE_BUSY);
      await this.refuseBesideGenerate(tx, state.academicYearId);
      const versionId = state.versionId !== '' ? state.versionId : (await this.versions.snapshotInTransaction(tx, state.academicYearId, FIRST_SCHEDULE_VERSION_NAME, state.user)).id;
      const now = await grundschemaDigests(tx, state.academicYearId);
      // A continued run keeps the state it left: what was written since is found at its first write.
      const boardState = state.boardState !== '' ? state.boardState : now.state;
      const changed = await tx.$executeRaw(Prisma.sql`
        UPDATE "FirstScheduleRuns"
           SET "status" = CASE WHEN "status" = 'STOPPING' THEN "status" ELSE 'RUNNING' END, "versionId" = ${versionId}::uuid, "boardState" = ${boardState},
               "claimedBy" = ${INSTANCE_NAME}, "startedAt" = now(), "heartbeatAt" = now(), "leaseUntil" = now() + make_interval(secs => ${FIRST_SCHEDULE_LEASE_SECONDS})
         WHERE "id" = ${state.runId}::uuid AND "attempt" = ${state.attempt} AND "status" IN ('PENDING', 'STOPPING')`);
      if (changed !== 1) throw new RunGone();
      return { versionId, boardState, now };
    });
    state.versionId = begun.versionId;
    state.boardState = begun.boardState;
    frozenOf(state, begun.now);
  }

  private async finish(state: RunState, outcome: FirstScheduleOutcome): Promise<void> {
    const status: FirstScheduleRunStatus = outcome.ended === 'ASKED' ? 'STOPPED' : 'SUCCEEDED';
    const written = await this.prisma.withRls(state.user, (tx) =>
      tx.firstScheduleRun.updateMany({
        where: { id: state.runId, attempt: state.attempt, status: { in: ['RUNNING', 'STOPPING'] } },
        data: {
          status,
          stopReason: outcome.ended,
          leftover: outcome.leftover as unknown as Prisma.InputJsonValue,
          laid: outcome.laid,
          total: outcome.lessons,
          finishedAt: new Date(),
        },
      }),
    );
    if (written.count === 1) this.logger.log(`First schedule ended [runId=${state.runId}, ${outcome.ended}, laid=${outcome.laid}/${outcome.lessons}]`);
    else this.logger.warn(`First schedule was taken from this process before it could say how it ended [runId=${state.runId}]`);
  }

  private async fail(state: RunState, code: string | null): Promise<void> {
    const failure = rowFailureOf(code);
    await this.prisma.withRls(state.user, (tx) =>
      tx.firstScheduleRun.updateMany({
        where: { id: state.runId, attempt: state.attempt, status: { in: ACTIVE } },
        data: { status: 'FAILED', errorCode: failure.errorCode, error: failure.error, errorParams: Prisma.DbNull, finishedAt: new Date() },
      }),
    );
  }

  /** A sign of life, and the school's stop read back. A row that is not this attempt's any more ends the run; a failure to write is logged, and the next step finds out. */
  private async renew(flight: Flight): Promise<void> {
    const { state, control } = flight;
    // A slow database: a beat is skipped while the last one is out, or they queue against the pool.
    if (flight.renewing) return;
    flight.renewing = true;
    try {
      const rows = await this.prisma.withRls(state.user, (tx) =>
        tx.$queryRaw<Array<{ status: string }>>(Prisma.sql`
          UPDATE "FirstScheduleRuns"
             SET "heartbeatAt" = now(), "leaseUntil" = now() + make_interval(secs => ${FIRST_SCHEDULE_LEASE_SECONDS})
           WHERE "id" = ${state.runId}::uuid AND "attempt" = ${state.attempt} AND "status" IN ('PENDING', 'RUNNING', 'STOPPING')
          RETURNING "status"::text AS "status"`),
      );
      if (rows.length === 0) control.lost = true;
      else if (rows[0]!.status === 'STOPPING') control.stopping = true;
      if (control.lost || control.stopping) flight.leave?.();
    } catch (error) {
      this.logger.warn(`First schedule heartbeat failed [runId=${state.runId}, ${errorName(error)}]`);
    } finally {
      flight.renewing = false;
    }
  }

  // ---------------------------------------------------------------------------

  private async yearIsTheSchools(tx: PrismaClient, academicYearId: string): Promise<void> {
    if (!(await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { id: true } }))) {
      throw new NotFoundException({ message: 'Läsåret finns inte.', code: ACADEMIC_YEAR_NOT_FOUND });
    }
  }

  private async refuseBesideGenerate(tx: PrismaClient, academicYearId: string): Promise<void> {
    const jobs = await tx.optimizationJob.findMany({ where: { academicYearId, status: { in: ['PENDING', 'RUNNING'] } }, select: { status: true, leaseUntil: true, createdAt: true } });
    if (jobs.some((job) => abandonedAt(job, new Date()) === null)) {
      throw new ConflictException({ message: 'Generera pågår för läsåret. Vänta tills körningen är klar.', code: FIRST_SCHEDULE_GENERATE_RUNNING });
    }
  }

  private async refuseBesideRuns(tx: PrismaClient, academicYearId: string): Promise<void> {
    await this.refuseBesideGenerate(tx, academicYearId);
    if (await yearHasRunningHandover(tx, academicYearId)) throw teacherHandoverRunning();
    if ((await tx.firstScheduleRun.count({ where: { academicYearId, status: { in: ACTIVE } } })) > 0) throw alreadyRunning();
  }

  /** Generera's question at the click (requireDirectReachBeforeRegeneration), asked of a school in Direkt: a run cannot answer it. */
  private async refuseUnansweredReach(tx: PrismaClient, schoolId: string, academicYearId: string): Promise<void> {
    const mode = await publishModeOf(tx, schoolId);
    if (mode !== 'DIRECT') return;
    const facts = await readDirectReachFacts(tx, academicYearId);
    if (mustAsk(mode, facts)) throw directReachUnanswered(facts!);
  }

  private async latestOfItsYear(tx: PrismaClient, runId: string): Promise<{ run: FirstScheduleRun; isLatest: boolean }> {
    const run = await tx.firstScheduleRun.findUnique({ where: { id: runId } });
    if (run === null) throw notFound();
    const latest = await tx.firstScheduleRun.findFirst({ where: { academicYearId: run.academicYearId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    return { run, isLatest: latest?.id === run.id };
  }
}

function alreadyRunning(): ConflictException {
  return new ConflictException({ message: 'Lägg ett första schema pågår redan för läsåret. Vänta tills det är klart, eller stoppa det.', code: FIRST_SCHEDULE_ALREADY_RUNNING });
}

function notFound(): NotFoundException {
  return new NotFoundException({ message: 'Körningen finns inte.', code: FIRST_SCHEDULE_NOT_FOUND });
}

function notContinuable(): ConflictException {
  return new ConflictException({ message: 'Körningen går inte att fortsätta. Bara läsårets senaste körning, som har stoppats eller avbrutits, kan fortsätta.', code: FIRST_SCHEDULE_NOT_CONTINUABLE });
}

/** What a continued run carries over from its row. */
function stateOf(run: FirstScheduleRun, user: AuthenticatedUser): RunState {
  return {
    runId: run.id,
    attempt: run.attempt + 1,
    user,
    academicYearId: run.academicYearId,
    versionId: run.versionId ?? '',
    mayMoveStanding: run.mayMoveStanding,
    boardState: run.boardState ?? '',
    own: new Map(Object.entries(run.ownLessons as Record<string, string>)),
    frozen: new Set(),
    moved: run.moved,
    laid: run.laid,
    lessons: run.total,
  };
}

/** Whether a publication of the year has written what people see since `since`: a refill writes only what was published before it (PublicationsService.live). */
async function publishedAfter(tx: PrismaClient, academicYearId: string, since: Date): Promise<boolean> {
  return (await tx.timetablePublication.count({ where: { academicYearId, outcome: 'PUBLISHED', kind: { not: 'REFILL' }, publishedAt: { gt: since } } })) > 0;
}

async function nameOf(tx: PrismaClient, userId: string): Promise<string | null> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true } });
  return user ? `${user.firstName} ${user.lastName}`.trim() : null;
}

/**
 * The latest change of the year's lessons that was not the run's own write: after it ended (by anyone), or while it went by another than those who drove an attempt. The run
 * writes as the one who pressed, so while it goes their changes cannot be told from its own writes, and none of them is pointed at. A row that names nobody is never the
 * run's: it is said, with no name.
 */
async function lastChangeNotTheRuns(
  tx: PrismaClient,
  run: Pick<FirstScheduleRun, 'academicYearId' | 'finishedAt' | 'drivenBy'>,
  since: Date,
): Promise<{ at: string | null; by: string | null }> {
  const entry = await tx.scheduleChangeLog.findFirst({
    where: {
      academicYearId: run.academicYearId,
      OR: [
        ...(run.finishedAt !== null ? [{ createdAt: { gt: run.finishedAt } }] : []),
        // `notIn` leaves a NULL actor out, so it is asked for beside it.
        { createdAt: { gt: since }, OR: [{ actorId: null }, { actorId: { notIn: run.drivenBy } }] },
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: { actorId: true, createdAt: true },
  });
  if (entry === null) return { at: null, by: null };
  return { at: entry.createdAt.toISOString(), by: entry.actorId ? await nameOf(tx, entry.actorId) : null };
}
