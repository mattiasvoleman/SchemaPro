import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException, OnModuleDestroy } from '@nestjs/common';
import { Prisma, type PrismaClient, type TeacherHandover, type TeacherHandoverStatus } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { LessonSplitService } from '../calendar/lesson-split.service';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import {
  ACADEMIC_YEAR_NOT_FOUND,
  TEACHER_HANDOVER_CANNOT_RUN,
  TEACHER_HANDOVER_CHANGED,
  TEACHER_HANDOVER_GENERATE_RUNNING,
  TEACHER_HANDOVER_LATER_HANDOVER,
  TEACHER_HANDOVER_NOTHING_CHOSEN,
  TEACHER_HANDOVER_NOT_ACTIVE,
  TEACHER_HANDOVER_NOT_CONTINUABLE,
  TEACHER_HANDOVER_NOT_FOUND,
  TEACHER_HANDOVER_NOT_UNDOABLE,
  TEACHER_HANDOVER_OTHER_YEAR,
  TEACHER_HANDOVER_PERSON_GONE,
  TEACHER_HANDOVER_TAKEN_OVER_LATER,
} from '../common/problems';
import { isWriteConflict } from '../common/utils/prisma-errors';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { todayInZone, zonedTimeToUtc } from '../common/utils/time';
import { localDateOf, schoolTimezone } from '../cover/cover-context';
import { PrismaService } from '../database/prisma.service';
import { yearHasRunningFirstSchedule, firstScheduleRunning } from '../first-schedule/first-schedule.running';
import { errorName } from '../jobs/job-runner';
import { NotificationsService } from '../notifications/notifications.service';
import { abandonedAt, INSTANCE_NAME, isUniqueViolation } from '../optimization/generate-runs';
import { lockYearForRegeneration, SCHEDULE_BUSY } from '../optimization/regeneration-lock';
import { directReachUnanswered, mustAsk, readDirectReachFacts } from '../publication/direct-reach';
import { isLockTimeout, publishModeOf, PUBLISH_IN_PROGRESS, type PublishMode } from '../publication/publish-mode';
import { handoverHash } from './handover-hash';
import { HandoverStartDto } from './dto/handover-preview.dto';
import { TeacherHandoverService, HANDOVER_PREVIEW_TIMEOUT_MS, type HandoverPreview } from './teacher-handover.service';
import { rowFailureOf, TEACHER_HANDOVER_ABANDONED, TEACHER_HANDOVER_ERRORS, TEACHER_HANDOVER_INTERRUPTED } from './teacher-handover.codes';
import { groupsOf, type GroupLesson, type GroupPost } from './teacher-handover.groups';
import {
  enterStep,
  HANDOVER_LEASE_SECONDS,
  HANDOVER_STEP_TIMEOUT_MS,
  RunGone,
  StepRefused,
  stepsOf,
  writeItems,
  type HandoverRun,
  type HandoverSelection,
} from './teacher-handover.run';
import { compareNames, restCount, type HandoverRest } from './teacher-handover.rest';
import { HANDOVER_ACTIVE, teacherHandoverRunning } from './teacher-handover.running';
import { stepRef, writeStep, type StepDeps, type StepOutcome } from './teacher-handover.step';
import { stepsToUndo, undoRemainingPosts, undoStep } from './teacher-handover.undo';
import { TeacherHandoverSweep } from './teacher-handover.sweep';
import { rowsAwaitingPublication } from './teacher-handover.published';
import { REFUSES_THE_PLACEMENT_TOO } from './teacher-handover.placements';

/** How often a run renews its lease and looks for the school's stop. */
export const HANDOVER_HEARTBEAT_MS = 5_000;
/** The version a run saves before its first write. */
export const HANDOVER_VERSION_NAME = 'Före överlämningen';
/** The runs this process works on at once; the others wait as PENDING with a live lease. */
export const HANDOVER_CONCURRENT = 2;
/** How many times a step that met a lock or a publication is tried. */
const STEP_TRIES = 3;
const STEP_PAUSE_MS = 2_000;
/** How long after a run ended *Ångra allt* is offered once the handover's date has passed: the sweep empties who pressed then. */
const UNDO_DAYS = 30;
/** How many of the year's runs the read looks through, and how many earlier ones it lists. */
const RUNS_READ = 200;
const EARLIER_LISTED = 20;
/** The things left that the view lists by name; the counts are of them all. */
const LEFT_LISTED = 200;

const WRITTEN_KINDS = ['POST', 'LESSON', 'CALENDAR_ROW'];
/** The last step's own (teacher-handover.rest.ts). */
const REST_KINDS = ['DUTY', 'SHIFT', 'CLASS', 'EXAM'];
/** Everything *Ångra allt* can put back. */
const UNDOABLE_KINDS = [...WRITTEN_KINDS, ...REST_KINDS];
/** What the handover did not move, and what *Ångra allt* could not put back: the run's view lists one of them. */
const HANDOVER_LEFT_KINDS = ['POST_LEFT', 'LESSON_LEFT', 'CALENDAR_ROW_LEFT', 'DUTY_LEFT', 'SHIFT_LEFT', 'CLASS_LEFT', 'EXAM_LEFT'];
const UNDO_LEFT_KINDS = ['UNDO_LEFT'];
const LEFT_KINDS = [...HANDOVER_LEFT_KINDS, ...UNDO_LEFT_KINDS];
/** Passes left with nobody because a day's decision keeps the successor off them: the run says how many. */
const OPEN_KIND = 'CALENDAR_ROW_OPEN';

/** How many of the leaving teacher's duties, shifts, classes and exams from the date are still theirs: what was left, or not chosen. */
export interface Staying {
  duties: number;
  shifts: number;
  classes: number;
  exams: number;
}

export interface HandoverLeft {
  kind: string;
  reason: string;
  /** What it is, where the post or the lesson still exists. */
  subjectName: string | null;
  groupName: string | null;
  /** A dated lesson's day. */
  date: string | null;
  /** A lesson of the grundschema, or a pass: the weekday and the clock it starts, which tell them apart. */
  dayOfWeek: number | null;
  startTime: string | null;
  /** A thing of the last step, and what it is called: a duty's label, a pass's area, a class, an exam. */
  thing: 'DUTY' | 'SHIFT' | 'CLASS' | 'EXAM' | null;
  label: string | null;
  /** A placed lesson left with the leaving teacher while its post went over: Generera refuses the year while it stands. Asked at the read, so it ends with the lesson. */
  generateRefused: boolean;
}

export interface HandoverRunView {
  id: string;
  academicYearId: string;
  status: TeacherHandoverStatus;
  /** A run of *Ångra allt*: what is written is being put back. */
  undoing: boolean;
  fromTeacher: { id: string; name: string } | null;
  toTeacher: { id: string; name: string } | null;
  fromDate: string;
  total: number;
  /** How many steps stand: it goes down while *Ångra allt* puts them back. */
  done: number;
  written: { posts: number; lessons: number; rows: number; duties: number; shifts: number; classes: number; exams: number };
  /** The classes the successor was given while the leaving teacher is still their klasslärare: to be taken off by hand, after the date. */
  classesToLeave: string[];
  /**
   * Which list `left` is. HANDOVER: what the run did not move and is still the leaving teacher's. UNDO, once *Ångra allt* has begun: what it could not put back and is
   * still the successor's; what was never moved is as it was, and is not in it.
   */
  leftList: 'HANDOVER' | 'UNDO';
  /** All of the list; `left` is the first LEFT_LISTED of it. */
  leftCount: number;
  /** The passes the run left with no teacher because a day's decision keeps the successor off them (the cover board shows them open). 0 once *Ångra allt* has begun. */
  openCount: number;
  left: HandoverLeft[];
  errorCode: string | null;
  error: string | null;
  errorParams: Record<string, string | number> | null;
  createdAt: string;
  finishedAt: string | null;
  undoneAt: string | null;
  versionId: string | null;
  canContinue: boolean;
  canUndo: boolean;
  /** Why *Ångra allt* is not offered, where it would have been: a later handover has taken over the posts. */
  undoRefused: { code: string; params: Record<string, string | number>; message: string } | null;
  /** The instant *Ångra allt* stops being offered. Null: the run has not finished, or is being put back already. */
  undoUntil: string | null;
  /** Utkast, after *Ångra allt*: passes still to come have the successor in the calendar, until the grundschema is published again. */
  calendarBehind: boolean;
  /** Utkast, nothing published since the run: passes still to come keep the leaving teacher until the grundschema is published, the publication having them (publicationMoves). */
  awaitsPublication: boolean;
  /** The school's publication mode: in Utkast the dated rows of the lessons come with the next publication. */
  mode: PublishMode;
  /** A publication has written what people see since the run began: what *Ångra allt* puts back reaches them at the next one in Utkast. Null: nothing published since. */
  publishedSince: PublishMode | null;
  staying: Staying;
}

/** An earlier run of the year that something can still be done about: *Fortsätt*, *Ångra allt*, or why not. */
export type HandoverEarlierRun = Pick<
  HandoverRunView,
  'id' | 'status' | 'undoing' | 'fromTeacher' | 'toTeacher' | 'fromDate' | 'createdAt' | 'canContinue' | 'canUndo' | 'undoRefused' | 'undoUntil'
>;

export interface HandoverRead {
  run: HandoverRunView | null;
  /** The newest first, at most twenty. */
  earlier: HandoverEarlierRun[];
  earlierMore: boolean;
}

interface Flight {
  run: HandoverRun;
  undo: boolean;
  control: { stopping: boolean; lost: boolean; interrupted: boolean };
  timer?: ReturnType<typeof setInterval>;
  renewing?: boolean;
  leave?: () => void;
}

/** A failure met in a step, with the step it was met at. */
class StepFailure extends Error {
  constructor(
    readonly cause: unknown,
    readonly index: number,
  ) {
    super('A step failed');
  }
}

const takenOverSentence = (posts: string): string => `En senare överlämning har tagit över ${posts}. Ångra den först.`;

/**
 * EN NY LÄRARE TAR ÖVER, the job (V2b2). A RUN IS A ROW (TeacherHandovers): a lease, a heartbeat, one active per school and year, a sweep, as Lägg ett första schema. A
 * step is one transaction (teacher-handover.step.ts, teacher-handover.undo.ts) whose last statement is the run's row, so a run given up takes its step back with it. A
 * process that goes away fails its runs at once; one that is lost is failed by the sweep; *Fortsätt* goes on under a new attempt, as the one who pressed.
 */
@Injectable()
export class TeacherHandoverJobService implements OnModuleDestroy {
  private readonly logger = new Logger(TeacherHandoverJobService.name);
  private readonly inFlight = new Map<string, Flight>();
  private closing = false;
  private working = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly handovers: TeacherHandoverService,
    private readonly masters: MasterLessonsService,
    private readonly splits: LessonSplitService,
    private readonly versions: ScheduleVersionsService,
    private readonly notifications: NotificationsService,
    private readonly sweeper: TeacherHandoverSweep,
  ) {}

  private get deps(): StepDeps {
    return { lessons: this.masters, splits: this.splits, notifications: this.notifications };
  }

  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    const flights = [...this.inFlight.values()];
    for (const flight of flights) {
      flight.control.interrupted = true;
      if (flight.timer) clearInterval(flight.timer);
      flight.leave?.();
    }
    this.inFlight.clear();
    await Promise.allSettled(flights.map((flight) => this.fail(flight, TEACHER_HANDOVER_INTERRUPTED, null)));
  }

  /** The runs this instance is working on, by id. */
  get running(): string[] {
    return [...this.inFlight.keys()];
  }

  // ------------------------------------------------------------------------------------------------------------------ start, continue, stop, undo

  /**
   * A run, inserted PENDING, and its task started. Under the year's lock: Pröva's own read is run again and its hash compared (409 TEACHER_HANDOVER_CHANGED), and what
   * the run does not do is refused before anything is written.
   */
  async start(dto: HandoverStartDto, user: AuthenticatedUser): Promise<{ runId: string; staying: Staying }> {
    const schoolId = requireSchoolId(user);
    const userId = requireUserId(user);
    await this.sweepBeforeStart();
    const { run, staying } = await this.prisma
      .withRls(
        user,
        async (tx) => {
          if (!(await tx.academicYear.findUnique({ where: { id: dto.academicYearId }, select: { id: true } }))) {
            throw new NotFoundException({ message: `Academic year ${dto.academicYearId} not found.`, code: ACADEMIC_YEAR_NOT_FOUND });
          }
          await lockYearForRegeneration(tx, dto.academicYearId, SCHEDULE_BUSY);
          await this.refuseBesideRuns(tx, dto.academicYearId);
          const preview = await this.handovers.readIn(tx, dto, user);
          if (handoverHash(preview) !== dto.hash) {
            throw new ConflictException({ message: 'Något har ändrats sedan du prövade. Pröva igen och läs svaret.', code: TEACHER_HANDOVER_CHANGED });
          }
          await this.refuseUnansweredReach(tx, dto.academicYearId, preview.mode);
          const selection = await this.selectionOf(tx, dto, preview);
          await this.refuseLaterHandover(tx, preview);
          const fromDate = preview.fromDate;
          const row = await tx.teacherHandover.create({
            data: {
              schoolId,
              academicYearId: dto.academicYearId,
              fromTeacherId: dto.fromTeacherId,
              toTeacherId: dto.toTeacherId,
              fromDate: new Date(`${fromDate}T00:00:00.000Z`),
              selection: selection as unknown as Prisma.InputJsonObject,
              total: stepsOf(selection),
              claimedBy: INSTANCE_NAME,
              drivenBy: [userId],
            },
          });
          return { run: runOf(row, user), staying: await this.stayingOf(tx, dto.academicYearId, dto.fromTeacherId, fromDate) };
        },
        { timeoutMs: HANDOVER_PREVIEW_TIMEOUT_MS },
      )
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) throw teacherHandoverRunning();
        throw error;
      });
    this.logger.log(`Teacher handover started [runId=${run.runId}, academicYearId=${run.academicYearId}]`);
    this.launch(run, false);
    return { runId: run.runId, staying };
  }

  /** *Fortsätt*: the year's latest run that stopped or failed, under a new attempt. A run of *Ångra allt* goes on undoing, whenever it stopped. */
  async continueRun(runId: string, user: AuthenticatedUser): Promise<{ runId: string }> {
    const schoolId = requireSchoolId(user);
    const userId = requireUserId(user);
    await this.sweepBeforeStart();
    const { run, undo } = await this.prisma
      .withRls(user, async (tx) => {
        const row = await this.rowOf(tx, runId);
        const latest = await tx.teacherHandover.findFirst({ where: { academicYearId: row.academicYearId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
        if (latest?.id !== row.id || (row.status !== 'STOPPED' && row.status !== 'FAILED')) throw notContinuable();
        if (row.fromTeacherId === null) throw personGone('FROM');
        if (row.toTeacherId === null) throw personGone('TO');
        await lockYearForRegeneration(tx, row.academicYearId, SCHEDULE_BUSY);
        await this.refuseBesideRuns(tx, row.academicYearId);
        await this.refuseUnansweredReach(tx, row.academicYearId, await publishModeOf(tx, schoolId));
        const changed = await tx.$executeRaw(Prisma.sql`
          UPDATE "TeacherHandovers"
             SET "status" = (CASE WHEN "undoStartedAt" IS NULL THEN 'PENDING' ELSE 'UNDOING' END)::"TeacherHandoverStatus",
                 "finishedAt" = CASE WHEN "undoStartedAt" IS NULL THEN NULL ELSE "finishedAt" END,
                 "attempt" = "attempt" + 1, "errorCode" = NULL, "error" = NULL, "errorParams" = NULL, "phase" = NULL,
                 "claimedBy" = ${INSTANCE_NAME}, "heartbeatAt" = now(), "startedAt" = now(), "leaseUntil" = now() + make_interval(secs => ${HANDOVER_LEASE_SECONDS}),
                 "drivenBy" = array_append(array_remove("drivenBy", ${userId}::uuid), ${userId}::uuid)
           WHERE "id" = ${runId}::uuid AND "attempt" = ${row.attempt} AND "status" IN ('STOPPED', 'FAILED')`);
        if (changed !== 1) throw notContinuable();
        return { run: { ...runOf(row, user), attempt: row.attempt + 1 }, undo: row.undoStartedAt !== null };
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) throw teacherHandoverRunning();
        throw error;
      });
    this.logger.log(`Teacher handover continued [runId=${runId}, attempt=${run.attempt}]`);
    this.launch(run, undo);
    return { runId };
  }

  /** *Stoppa*: the step being written finishes. Not asked of an undo. */
  async stop(runId: string, user: AuthenticatedUser): Promise<void> {
    await this.prisma.withRls(user, async (tx) => {
      const changed = await tx.teacherHandover.updateMany({ where: { id: runId, status: { in: ['PENDING', 'RUNNING'] } }, data: { status: 'STOPPING' } });
      if (changed.count === 1) return;
      const row = await tx.teacherHandover.findUnique({ where: { id: runId }, select: { status: true } });
      if (row === null) throw notFound();
      if (row.status !== 'STOPPING') throw new ConflictException({ message: 'Körningen går inte längre.', code: TEACHER_HANDOVER_NOT_ACTIVE });
    });
    const flight = this.inFlight.get(runId);
    if (flight) {
      flight.control.stopping = true;
      flight.leave?.();
    }
  }

  /** *Ångra allt*: the steps put back in reverse order, as a job of its own. A failed undo pressed again goes on. */
  async undo(runId: string, user: AuthenticatedUser): Promise<{ runId: string }> {
    const schoolId = requireSchoolId(user);
    const userId = requireUserId(user);
    await this.sweepBeforeStart();
    const run = await this.prisma
      .withRls(user, async (tx) => {
        const row = await this.rowOf(tx, runId);
        if (row.status === 'UNDONE') throw notUndoable('UNDONE');
        if (HANDOVER_ACTIVE.includes(row.status)) throw notUndoable('ACTIVE');
        if (row.fromTeacherId === null) throw personGone('FROM');
        if (row.toTeacherId === null) throw personGone('TO');
        if (row.undoStartedAt === null) {
          if ((await tx.teacherHandoverItem.count({ where: { handoverId: runId, kind: { in: UNDOABLE_KINDS } } })) === 0) throw notUndoable('NOTHING_WRITTEN');
          if (await this.tooLate(tx, schoolId, row)) throw notUndoable('TOO_LATE');
        }
        // Also for an undo that fell: a handover made since holds posts this one has not yet put back, and finishing it would write over that one.
        await this.refuseTakenOverLater(tx, row);
        await lockYearForRegeneration(tx, row.academicYearId, SCHEDULE_BUSY);
        await this.refuseBesideRuns(tx, row.academicYearId);
        await this.refuseUnansweredReach(tx, row.academicYearId, await publishModeOf(tx, schoolId));
        const changed = await tx.$executeRaw(Prisma.sql`
          UPDATE "TeacherHandovers"
             SET "status" = 'UNDOING', "undoStartedAt" = COALESCE("undoStartedAt", now()), "attempt" = "attempt" + 1,
                 "errorCode" = NULL, "error" = NULL, "errorParams" = NULL, "phase" = NULL,
                 "claimedBy" = ${INSTANCE_NAME}, "heartbeatAt" = now(), "startedAt" = now(), "leaseUntil" = now() + make_interval(secs => ${HANDOVER_LEASE_SECONDS}),
                 "drivenBy" = array_append(array_remove("drivenBy", ${userId}::uuid), ${userId}::uuid)
           WHERE "id" = ${runId}::uuid AND "attempt" = ${row.attempt} AND "status" IN ('DONE', 'STOPPED', 'FAILED')`);
        if (changed !== 1) throw notUndoable('MOVED_ON');
        return { ...runOf(row, user), attempt: row.attempt + 1 };
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) throw teacherHandoverRunning();
        throw error;
      });
    this.logger.log(`Teacher handover undo started [runId=${runId}, attempt=${run.attempt}]`);
    this.launch(run, true);
    return { runId };
  }

  // ------------------------------------------------------------------------------------------------------------------ the read

  /**
   * The year's run that was worked on last, with what of the leaving teacher's is still theirs; and the earlier ones something can still be done about. `run` is the one
   * going, if one is; else the latest made or put back, so that an earlier run being undone is read while it goes, and afterwards, with what could not be put back.
   */
  async latest(academicYearId: string, user: AuthenticatedUser): Promise<HandoverRead> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const rows = await tx.teacherHandover.findMany({ where: { academicYearId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: RUNS_READ });
      if (rows.length === 0) return { run: null, earlier: [], earlierMore: false };
      const workedAt = (row: TeacherHandover) => (row.undoStartedAt ?? row.createdAt).getTime();
      const row = rows.find((candidate) => HANDOVER_ACTIVE.includes(candidate.status)) ?? rows.reduce((last, candidate) => (workedAt(candidate) > workedAt(last) ? candidate : last));
      // Only the newest run can be continued (continueRun), whichever is read as the run.
      const newest = rows[0]!.id;
      const timezone = await schoolTimezone(tx, schoolId);
      const today = todayInZone(timezone).toISOString().slice(0, 10);

      const others = rows.filter((candidate) => candidate.id !== row.id && candidate.status !== 'UNDONE');
      const wrote = new Set(
        others.length === 0
          ? []
          : (
              await tx.teacherHandoverItem.groupBy({ by: ['handoverId'], where: { handoverId: { in: others.map((other) => other.id) }, kind: { in: UNDOABLE_KINDS } } })
            ).map((group) => group.handoverId),
      );
      const standing = others.map((other) => ({ row: other, ...standingOf(other, other.id === newest, wrote.has(other.id), today) }));
      const actionable = standing.filter((other) => other.canContinue || other.offered);
      const listed = actionable.slice(0, EARLIER_LISTED);

      const people = await tx.user.findMany({
        where: { id: { in: [row, ...listed.map((other) => other.row)].flatMap((run) => [run.fromTeacherId, run.toTeacherId]).filter((id): id is string => id !== null) } },
        select: { id: true, firstName: true, lastName: true },
      });
      const teacher = (id: string | null) => {
        const person = people.find((candidate) => candidate.id === id);
        return person ? { id: person.id, name: `${person.firstName} ${person.lastName}`.trim() } : null;
      };

      const earlier: HandoverEarlierRun[] = [];
      for (const other of listed) {
        earlier.push({
          id: other.row.id,
          status: other.status,
          undoing: other.undoing,
          fromTeacher: teacher(other.row.fromTeacherId),
          toTeacher: teacher(other.row.toTeacherId),
          fromDate: other.row.fromDate.toISOString().slice(0, 10),
          createdAt: other.row.createdAt.toISOString(),
          canContinue: other.canContinue,
          ...(await this.undoOf(tx, other.row, other.offered)),
          undoUntil: undoUntilOf(other.row, timezone),
        });
      }

      const items = await tx.teacherHandoverItem.findMany({
        where: { handoverId: row.id, kind: { in: [...UNDOABLE_KINDS, ...LEFT_KINDS, OPEN_KIND, 'REST'] } },
        select: { kind: true, refId: true, reason: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const count = (kind: string) => items.filter((item) => item.kind === kind).length;
      const { gone, status, undoing, canContinue, offered } = standingOf(row, row.id === newest, items.some((item) => UNDOABLE_KINDS.includes(item.kind)), today);
      const left = items.filter((item) => (undoing ? UNDO_LEFT_KINDS : HANDOVER_LEFT_KINDS).includes(item.kind));
      const mode = await publishModeOf(tx, schoolId);
      const fromDate = row.fromDate.toISOString().slice(0, 10);
      const published =
        (await tx.timetablePublication.count({ where: { academicYearId, outcome: 'PUBLISHED', kind: { not: 'REFILL' }, publishedAt: { gt: row.createdAt } } })) > 0;
      // Who is still to be taken off as klasslärare: asked of the appointments as they stand, so that it goes away when somebody has done it.
      const rest = (row.selection as unknown as HandoverSelection).rest;
      const classesToLeave =
        !undoing && items.some((item) => item.kind === 'REST') && rest && rest.classes.length > 0 && row.fromTeacherId !== null && row.toTeacherId !== null
          ? await this.classesToLeave(tx, rest.classes, row.fromTeacherId, row.toTeacherId)
          : [];
      return {
        run: {
          id: row.id,
          academicYearId: row.academicYearId,
          status,
          undoing,
          fromTeacher: teacher(row.fromTeacherId),
          toTeacher: teacher(row.toTeacherId),
          fromDate,
          total: row.total,
          done: row.done,
          written: { posts: count('POST'), lessons: count('LESSON'), rows: count('CALENDAR_ROW'), duties: count('DUTY'), shifts: count('SHIFT'), classes: count('CLASS'), exams: count('EXAM') },
          classesToLeave,
          leftList: undoing ? 'UNDO' : 'HANDOVER',
          leftCount: left.length,
          openCount: undoing ? 0 : count(OPEN_KIND),
          left: await this.named(tx, left.slice(0, LEFT_LISTED), row.fromTeacherId),
          errorCode: gone ? TEACHER_HANDOVER_ABANDONED : row.errorCode,
          error: gone ? TEACHER_HANDOVER_ERRORS[TEACHER_HANDOVER_ABANDONED]! : row.error,
          errorParams: (row.errorParams as Record<string, string | number> | null) ?? null,
          createdAt: row.createdAt.toISOString(),
          finishedAt: row.finishedAt?.toISOString() ?? null,
          undoneAt: row.undoneAt?.toISOString() ?? null,
          versionId: row.versionId,
          canContinue,
          ...(await this.undoOf(tx, row, offered)),
          undoUntil: undoUntilOf(row, timezone),
          calendarBehind: status === 'UNDONE' && mode === 'DRAFT' && published && (await this.calendarBehind(tx, row)),
          awaitsPublication: mode === 'DRAFT' && !published && status === 'DONE' && (await this.awaitsPublication(tx, row)),
          mode,
          publishedSince: published ? mode : null,
          staying: row.fromTeacherId === null ? { duties: 0, shifts: 0, classes: 0, exams: 0 } : await this.stayingOf(tx, academicYearId, row.fromTeacherId, fromDate, classesToLeave.length),
        },
        earlier,
        earlierMore: actionable.length > listed.length,
      };
    });
  }

  /** Whether *Ångra allt* is offered for a run it could be, and why not where a later handover holds its posts. */
  private async undoOf(tx: PrismaClient, row: TeacherHandover, offered: boolean): Promise<Pick<HandoverRunView, 'canUndo' | 'undoRefused'>> {
    const takenOver = offered ? await this.takenOverLater(tx, row) : null;
    return {
      canUndo: offered && takenOver === null,
      undoRefused: takenOver === null ? null : { code: TEACHER_HANDOVER_TAKEN_OVER_LATER, params: { posts: takenOver }, message: takenOverSentence(takenOver) },
    };
  }

  /**
   * Passes still to come of the run's lessons that the successor still has, though the lesson itself no longer is theirs, where the last publication gave it to them: what the next
   * publication takes back. A pass somebody has given the successor by hand is not one of them.
   */
  private async calendarBehind(tx: PrismaClient, row: TeacherHandover): Promise<boolean> {
    const toId = row.toTeacherId;
    if (toId === null) return false;
    const items = await tx.teacherHandoverItem.findMany({ where: { handoverId: row.id, kind: 'LESSON' }, select: { refId: true, newRefId: true } });
    const ids = items.flatMap((item) => [item.refId, ...(item.newRefId === null ? [] : [item.newRefId])]);
    const publication = await tx.timetablePublication.findFirst({
      where: { academicYearId: row.academicYearId, outcome: 'PUBLISHED', kind: { not: 'REFILL' } },
      select: { id: true },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    });
    if (ids.length === 0 || publication === null) return false;
    const published = await tx.publishedLesson.findMany({
      where: { publicationId: publication.id, masterLessonId: { in: ids }, OR: [{ teacherId: toId }, { coTeacherId: toId }] },
      select: { masterLessonId: true, subjectId: true, studentGroupId: true },
    });
    if (published.length === 0) return false;
    const standing = new Set(
      (await tx.masterLesson.findMany({ where: { id: { in: published.map((lesson) => lesson.masterLessonId) } }, select: { id: true } })).map((lesson) => lesson.id),
    );
    // A cut part the undo has put back together is gone, and its rows hold no lesson until a publication takes them up: they are told by the class and the subject.
    const gone = published.filter((lesson) => !standing.has(lesson.masterLessonId));
    const behind = await tx.calendarLesson.count({
      where: {
        schoolId: row.schoolId,
        startsAt: { gte: new Date() },
        teachers: { some: { teacherId: toId } },
        OR: [
          {
            masterLessonId: { in: [...standing] },
            masterLesson: { AND: [{ OR: [{ teacherId: null }, { teacherId: { not: toId } }] }, { OR: [{ coTeacherId: null }, { coTeacherId: { not: toId } }] }] },
          },
          // Not an extra lesson somebody added for its day: it never had a template.
          ...gone.map((lesson) => ({ masterLessonId: null, addedAt: null, subjectId: lesson.subjectId, studentGroupId: lesson.studentGroupId })),
        ],
      },
    });
    return behind > 0;
  }

  /** Whether a pass to come, of those the draft no longer gives the leaving teacher, is one the publication moves them off (rowsAwaitingPublication). */
  private async awaitsPublication(tx: PrismaClient, row: TeacherHandover): Promise<boolean> {
    const fromId = row.fromTeacherId;
    if (fromId === null) return false;
    const notTheirs = { AND: [{ OR: [{ teacherId: null }, { teacherId: { not: fromId } }] }, { OR: [{ coTeacherId: null }, { coTeacherId: { not: fromId } }] }] };
    const year = await tx.academicYear.findUniqueOrThrow({ where: { id: row.academicYearId }, select: { endDate: true } });
    const rows = await tx.calendarLesson.findMany({
      where: {
        schoolId: row.schoolId,
        date: { gte: row.fromDate, lte: year.endDate },
        startsAt: { gte: new Date() },
        status: 'SCHEDULED',
        teachers: { some: { teacherId: fromId } },
        OR: [{ masterLessonId: null }, { masterLesson: notTheirs }],
      },
      select: { id: true, date: true, movedFromDate: true, status: true, subjectId: true, studentGroupId: true, masterLessonId: true, teachers: { select: { teacherId: true, role: true } } },
    });
    return (await rowsAwaitingPublication(tx, row, fromId, rows)).size > 0;
  }

  private async named(tx: PrismaClient, items: ReadonlyArray<{ kind: string; refId: string; reason: string | null }>, fromId: string | null): Promise<HandoverLeft[]> {
    if (items.length === 0) return [];
    const ids = items.map((item) => item.refId);
    const posts = await tx.teachingRequirement.findMany({ where: { id: { in: ids } }, select: { id: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } } });
    const lessons = await tx.masterLesson.findMany({ where: { id: { in: ids } }, select: { id: true, dayOfWeek: true, startTime: true, fromPlacement: true, teacherId: true, coTeacherId: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } } });
    const stillPlaced = new Set(lessons.filter((lesson) => lesson.fromPlacement && fromId !== null && (lesson.teacherId === fromId || lesson.coTeacherId === fromId)).map((lesson) => lesson.id));
    const rows = await tx.calendarLesson.findMany({ where: { id: { in: ids } }, select: { id: true, date: true, subject: { select: { name: true } }, studentGroup: { select: { name: true } } } });
    const nothing = { subjectName: null, groupName: null, date: null, dayOfWeek: null, startTime: null, thing: null, label: null };
    const nameOf = (row: { subject: { name: string }; studentGroup: { name: string } }, date: string | null) => ({ ...nothing, subjectName: row.subject.name, groupName: row.studentGroup.name, date });
    // The last step's things are asked only where an item is none of the above: a run of posts and lessons asks nothing of them.
    const others = ids.filter((id) => !posts.some((row) => row.id === id) && !lessons.some((row) => row.id === id) && !rows.some((row) => row.id === id));
    const duties = others.length === 0 ? [] : await tx.teacherDuty.findMany({ where: { id: { in: others } }, select: { id: true, label: true } });
    const shifts = others.length === 0 ? [] : await tx.supervisionShift.findMany({ where: { id: { in: others } }, select: { id: true, dayOfWeek: true, startTime: true, area: { select: { name: true } } } });
    const groups = others.length === 0 ? [] : await tx.studentGroup.findMany({ where: { id: { in: others } }, select: { id: true, name: true } });
    const exams = others.length === 0 ? [] : await tx.exam.findMany({ where: { id: { in: others } }, select: { id: true, name: true } });
    const found = new Map<string, Pick<HandoverLeft, 'subjectName' | 'groupName' | 'date' | 'dayOfWeek' | 'startTime' | 'thing' | 'label'>>([
      ...posts.map((row) => [row.id, nameOf(row, null)] as const),
      ...lessons.map((row) => [row.id, { ...nameOf(row, null), dayOfWeek: row.dayOfWeek, startTime: row.startTime.toISOString().slice(11, 16) }] as const),
      ...rows.map((row) => [row.id, nameOf(row, row.date.toISOString().slice(0, 10))] as const),
      ...duties.map((row) => [row.id, { ...nothing, thing: 'DUTY' as const, label: row.label }] as const),
      ...shifts.map((row) => [row.id, { ...nothing, thing: 'SHIFT' as const, label: row.area.name, dayOfWeek: row.dayOfWeek, startTime: row.startTime.toISOString().slice(11, 16) }] as const),
      ...groups.map((row) => [row.id, { ...nothing, thing: 'CLASS' as const, label: row.name }] as const),
      ...exams.map((row) => [row.id, { ...nothing, thing: 'EXAM' as const, label: row.name }] as const),
    ]);
    return items.map((item) => ({
      kind: item.kind,
      reason: item.reason ?? 'UNKNOWN',
      ...(found.get(item.refId) ?? nothing),
      generateRefused: item.kind === 'LESSON_LEFT' && stillPlaced.has(item.refId) && REFUSES_THE_PLACEMENT_TOO.has(item.reason ?? ''),
    }));
  }

  /** The classes among `groupIds` where both now stand as klasslärare, by name. */
  private async classesToLeave(tx: PrismaClient, groupIds: readonly string[], fromId: string, toId: string): Promise<string[]> {
    const appointments = await tx.classTeacherAppointment.findMany({ where: { studentGroupId: { in: [...groupIds] }, userId: { in: [fromId, toId] } }, select: { studentGroupId: true, userId: true } });
    const both = groupIds.filter((id) => [fromId, toId].every((userId) => appointments.some((row) => row.studentGroupId === id && row.userId === userId)));
    if (both.length === 0) return [];
    const groups = await tx.studentGroup.findMany({ where: { id: { in: both } }, select: { name: true } });
    return groups.map((row) => row.name).sort(compareNames);
  }

  /** `listed` klasslärarskap are said on a line of their own (classesToLeave). */
  private async stayingOf(tx: PrismaClient, academicYearId: string, fromId: string, fromDate: string, listed = 0): Promise<Staying> {
    const date = new Date(`${fromDate}T00:00:00.000Z`);
    const onFromDate = { OR: [{ validTo: null }, { validTo: { gte: date } }] };
    const duties = await tx.teacherDuty.count({ where: { academicYearId, userId: fromId, ...onFromDate } });
    const shifts = await tx.supervisionShift.count({ where: { academicYearId, userId: fromId, ...onFromDate } });
    const classes = Math.max(0, (await tx.classTeacherAppointment.count({ where: { academicYearId, userId: fromId } })) - listed);
    // A sitting booked before the date is not one to be taken over: the same rule as Pröva's and the step's (teacher-handover.rest.ts).
    const invigilations = await tx.examInvigilator.findMany({
      where: { teacherId: fromId, sitting: { exam: { academicYearId, windowTo: { gte: date } } } },
      select: { examId: true, sitting: { select: { bookingId: true } } },
    });
    const bookingIds = invigilations.flatMap((row) => (row.sitting.bookingId ? [row.sitting.bookingId] : []));
    const bookings = bookingIds.length === 0 ? [] : await tx.roomBooking.findMany({ where: { id: { in: bookingIds } }, select: { id: true, startsAt: true } });
    const timezone = bookings.length === 0 ? 'Europe/Stockholm' : await schoolTimezone(tx, (await tx.academicYear.findUniqueOrThrow({ where: { id: academicYearId }, select: { schoolId: true } })).schoolId);
    const past = new Set(bookings.filter((booking) => localDateOf(booking.startsAt, timezone) < fromDate).map((booking) => booking.id));
    const exams = new Set(invigilations.filter((row) => row.sitting.bookingId === null || !past.has(row.sitting.bookingId)).map((row) => row.examId));
    return { duties, shifts, classes, exams: exams.size };
  }

  // ------------------------------------------------------------------------------------------------------------------ what is refused

  /** A run that is going anywhere the handover writes: another handover, Generera or its candidates, Lägg ett första schema. */
  private async refuseBesideRuns(tx: PrismaClient, academicYearId: string): Promise<void> {
    if ((await tx.teacherHandover.count({ where: { academicYearId, status: { in: HANDOVER_ACTIVE } } })) > 0) throw teacherHandoverRunning();
    const jobs = await tx.optimizationJob.findMany({ where: { academicYearId, status: { in: ['PENDING', 'RUNNING'] } }, select: { status: true, leaseUntil: true, createdAt: true } });
    const candidates = await tx.scheduleCandidateRun.findMany({
      where: { academicYearId, status: { in: ['PENDING', 'RUNNING', 'CANCELLING'] } },
      select: { heartbeatAt: true, leaseSeconds: true },
    });
    const working = candidates.some((run) => run.heartbeatAt.getTime() + run.leaseSeconds * 1000 > Date.now());
    if (working || jobs.some((job) => abandonedAt(job, new Date()) === null)) {
      throw new ConflictException({ message: 'Generera räknar för läsåret. Vänta tills det är klart.', code: TEACHER_HANDOVER_GENERATE_RUNNING });
    }
    if (await yearHasRunningFirstSchedule(tx, academicYearId)) throw firstScheduleRunning();
  }

  /** Generera's question at the click: a run that writes the published calendar cannot answer it. */
  private async refuseUnansweredReach(tx: PrismaClient, academicYearId: string, mode: PublishMode): Promise<void> {
    if (mode !== 'DIRECT') return;
    const facts = await readDirectReachFacts(tx, academicYearId);
    if (mustAsk(mode, facts)) throw directReachUnanswered(facts!);
  }

  /** What the run does, from the answer the school read: the groups of the posts and lessons that go, and whether the whole tjänst does. */
  private async selectionOf(tx: PrismaClient, dto: HandoverStartDto, preview: HandoverPreview): Promise<HandoverSelection> {
    if (!preview.canRun) throw new ConflictException({ message: 'Överlämningen går inte att göra: se vad Pröva säger om efterträdaren.', code: TEACHER_HANDOVER_CANNOT_RUN });
    // The last step takes what is chosen, the things that cannot go among it: they are left and named there, as a lesson that clashes is.
    const rest: HandoverRest = {
      duties: preview.duties.filter((entry) => entry.selected && entry.action !== 'ENDED').map((entry) => entry.dutyId),
      shifts: preview.shifts.filter((entry) => entry.selected && entry.action !== 'ENDED').map((entry) => entry.shiftId),
      classes: preview.classes.filter((entry) => entry.selected).map((entry) => entry.groupId),
      exams: preview.exams.filter((entry) => entry.selected && entry.status !== 'ENDED').map((entry) => entry.examId),
    };
    const restMoves = preview.summary.duties + preview.summary.shifts + preview.summary.classes + preview.summary.exams > 0;
    const postIds = preview.posts.filter((post) => post.selected && post.status === 'GOES').map((post) => post.requirementId);
    const lessonIds = preview.lessons.filter((lesson) => lesson.selected && lesson.status !== 'ON_POST').map((lesson) => lesson.lessonId);
    const posts: GroupPost[] = await tx.teachingRequirement.findMany({
      where: { id: { in: postIds }, academicYearId: dto.academicYearId },
      select: { id: true, studentGroupId: true, subjectId: true },
      orderBy: { id: 'asc' },
    });
    const lessons: GroupLesson[] = (
      await tx.masterLesson.findMany({
        where: { id: { in: lessonIds }, academicYearId: dto.academicYearId },
        select: { id: true, studentGroupId: true, subjectId: true, extraGroups: { select: { studentGroupId: true } } },
        orderBy: { id: 'asc' },
      })
    ).map((lesson) => ({ id: lesson.id, studentGroupId: lesson.studentGroupId, subjectId: lesson.subjectId, extraGroupIds: lesson.extraGroups.map((extra) => extra.studentGroupId) }));
    // A choice that names another year's post is refused, never carried: a run takes only its own year's.
    if (posts.length !== postIds.length) throw new ConflictException({ message: 'En post hör inte till läsåret.', code: TEACHER_HANDOVER_OTHER_YEAR });
    const hand = dto.requirementIds === undefined || (preview.posts.length > 0 && preview.posts.every((post) => post.selected));
    const groups = groupsOf(posts, lessons);
    if (groups.length === 0 && !(hand && preview.calendar.manual > 0) && !restMoves) {
      throw new BadRequestException({ message: 'Det finns ingenting att lämna över.', code: TEACHER_HANDOVER_NOTHING_CHOSEN });
    }
    return { groups, hand, ...(restCount(rest) > 0 ? { rest } : {}) };
  }

  /** A post that changes teacher again after the date is not handed over from before it: the history would run backwards. */
  private async refuseLaterHandover(tx: PrismaClient, preview: HandoverPreview): Promise<void> {
    const chosen = preview.posts.filter((post) => post.selected && post.status === 'GOES');
    if (chosen.length === 0) return;
    const later = await tx.teacherHandoverPost.findFirst({
      where: { requirementId: { in: chosen.map((post) => post.requirementId) }, fromDate: { gt: new Date(`${preview.fromDate}T00:00:00.000Z`) } },
      select: { requirementId: true, fromDate: true },
      orderBy: [{ fromDate: 'asc' }, { requirementId: 'asc' }],
    });
    if (!later) return;
    const post = chosen.find((entry) => entry.requirementId === later.requirementId)!;
    const date = later.fromDate.toISOString().slice(0, 10);
    throw new ConflictException({
      message: `${post.groupName} ${post.subjectName} byter redan lärare ${date}. Överlämningen kan inte börja före det.`,
      code: TEACHER_HANDOVER_LATER_HANDOVER,
      params: { group: post.groupName, subject: post.subjectName, date },
    });
  }

  private async tooLate(tx: PrismaClient, schoolId: string, row: Pick<TeacherHandover, 'finishedAt' | 'fromDate'>): Promise<boolean> {
    return tooLateOn(row, todayInZone(await schoolTimezone(tx, schoolId)).toISOString().slice(0, 10));
  }

  /** A later run that took one of this run's posts over: putting this one back would write over it. */
  private async refuseTakenOverLater(tx: PrismaClient, row: Pick<TeacherHandover, 'id' | 'createdAt' | 'academicYearId' | 'toTeacherId'>): Promise<void> {
    const posts = await this.takenOverLater(tx, row);
    if (posts === null) return;
    throw new ConflictException({ message: takenOverSentence(posts), code: TEACHER_HANDOVER_TAKEN_OVER_LATER, params: { posts } });
  }

  /** The uppdrag, passes, klasslärarskap and exams of this run that a handover made after it has taken on from its successor and not given back, by name. */
  private async restTakenOverLater(tx: PrismaClient, row: Pick<TeacherHandover, 'id' | 'createdAt' | 'academicYearId' | 'toTeacherId'>): Promise<string[]> {
    if (row.toTeacherId === null) return [];
    const mine = await tx.teacherHandoverItem.findMany({ where: { handoverId: row.id, kind: { in: REST_KINDS } }, select: { refId: true, newRefId: true, wrote: true } });
    const ids = mine.filter((item) => (item.wrote as { u?: boolean } | null | undefined)?.u !== true).flatMap((item) => [item.refId, ...(item.newRefId === null ? [] : [item.newRefId])]);
    if (ids.length === 0) return [];
    const later = await tx.teacherHandover.findMany({
      where: { academicYearId: row.academicYearId, fromTeacherId: row.toTeacherId, createdAt: { gt: row.createdAt }, status: { not: 'UNDONE' } },
      select: { id: true },
    });
    if (later.length === 0) return [];
    const taken = (
      await tx.teacherHandoverItem.findMany({ where: { handoverId: { in: later.map((run) => run.id) }, kind: { in: REST_KINDS }, refId: { in: ids } }, select: { kind: true, refId: true, wrote: true } })
    ).filter((item) => (item.wrote as { u?: boolean } | null | undefined)?.u !== true);
    const of = (kind: string) => taken.filter((item) => item.kind === kind).map((item) => item.refId);
    // By name within each kind: the database answers in no order, and these are words of a sentence.
    return [
      ...(of('DUTY').length === 0 ? [] : (await tx.teacherDuty.findMany({ where: { id: { in: of('DUTY') } }, select: { label: true } })).map((duty) => duty.label).sort(compareNames)),
      ...(of('SHIFT').length === 0 ? [] : (await tx.supervisionShift.findMany({ where: { id: { in: of('SHIFT') } }, select: { area: { select: { name: true } } } })).map((shift) => shift.area.name).sort(compareNames)),
      ...(of('CLASS').length === 0 ? [] : (await tx.studentGroup.findMany({ where: { id: { in: of('CLASS') } }, select: { name: true } })).map((group) => group.name).sort(compareNames)),
      ...(of('EXAM').length === 0 ? [] : (await tx.exam.findMany({ where: { id: { in: of('EXAM') } }, select: { name: true } })).map((exam) => exam.name).sort(compareNames)),
    ];
  }

  /** The posts and things of this run that a handover made after it has taken over and not given back, as the sentence names them; null when there is none. */
  private async takenOverLater(tx: PrismaClient, row: Pick<TeacherHandover, 'id' | 'createdAt' | 'academicYearId' | 'toTeacherId'>): Promise<string | null> {
    const things = await this.restTakenOverLater(tx, row);
    const rest = things.length === 0 ? null : [...new Set(things)].join(', ').slice(0, 200);
    const mine = await tx.teacherHandoverPost.findMany({ where: { handoverId: row.id }, select: { requirementId: true } });
    if (mine.length === 0) return rest;
    const later = await tx.teacherHandoverPost.findMany({
      where: { requirementId: { in: mine.map((entry) => entry.requirementId) }, handoverId: { not: row.id }, createdAt: { gt: row.createdAt } },
      select: { requirement: { select: { subject: { select: { name: true } }, studentGroup: { select: { name: true } } } } },
      orderBy: { requirementId: 'asc' },
    });
    if (later.length === 0) return rest;
    return [...new Set([...later.map((entry) => `${entry.requirement.studentGroup.name} ${entry.requirement.subject.name}`), ...things])].join(', ').slice(0, 200);
  }

  private async rowOf(tx: PrismaClient, runId: string): Promise<TeacherHandover> {
    const row = await tx.teacherHandover.findUnique({ where: { id: runId } });
    if (row === null) throw notFound();
    return row;
  }

  private async sweepBeforeStart(): Promise<void> {
    try {
      await this.sweeper.sweep();
    } catch (error) {
      this.logger.warn(`Teacher handover sweep before a start failed [${errorName(error)}]`);
    }
  }

  // ------------------------------------------------------------------------------------------------------------------ the task

  private launch(run: HandoverRun, undo: boolean): void {
    const flight: Flight = { run, undo, control: { stopping: false, lost: false, interrupted: false } };
    // A start that came in while the process was shutting down: ended at once, so that *Fortsätt* is offered and no lease is waited out.
    if (this.closing) {
      void this.fail(flight, TEACHER_HANDOVER_INTERRUPTED, null).catch((error: unknown) => {
        this.logger.warn(`Teacher handover could not be marked interrupted [runId=${run.runId}, ${errorName(error)}]`);
      });
      return;
    }
    this.inFlight.set(run.runId, flight);
    flight.timer = setInterval(() => void this.renew(flight), HANDOVER_HEARTBEAT_MS);
    flight.timer.unref();
    void this.turnAndWork(flight)
      .catch((error: unknown) => {
        this.logger.error(`Teacher handover ${run.runId} crashed outside its own error handling [${errorName(error)}]`);
      })
      .finally(() => {
        if (flight.timer) clearInterval(flight.timer);
        if (this.inFlight.get(run.runId) === flight) this.inFlight.delete(run.runId);
      });
  }

  private async turnAndWork(flight: Flight): Promise<void> {
    if (!(await this.turn(flight))) return this.leftBeforeItsTurn(flight);
    try {
      await this.work(flight);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.working -= 1;
    }
  }

  /** True when the run has its turn; false when it left the queue without one. */
  private turn(flight: Flight): Promise<boolean> {
    if (this.working < HANDOVER_CONCURRENT) {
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

  private async leftBeforeItsTurn(flight: Flight): Promise<void> {
    if (flight.control.lost || flight.control.interrupted) return;
    try {
      await this.prisma.withRls(flight.run.user, (tx) =>
        tx.teacherHandover.updateMany({ where: { id: flight.run.runId, attempt: flight.run.attempt, status: 'STOPPING' }, data: { status: 'STOPPED', finishedAt: new Date() } }),
      );
    } catch (error) {
      this.logger.warn(`Teacher handover could not be marked stopped [runId=${flight.run.runId}, ${errorName(error)}]`);
    }
  }

  /** Never throws past its own error handling: the row says how it ended, or the sweep will. */
  private async work(flight: Flight): Promise<void> {
    const { run, control } = flight;
    try {
      await this.withRetry(() => this.begin(flight));
      if (flight.undo) await this.backwards(flight);
      else await this.forwards(flight);
    } catch (error) {
      const cause = error instanceof StepFailure ? error.cause : error;
      if (control.lost || control.interrupted || cause instanceof RunGone) return;
      const { code, params } = failureOf(cause);
      // The code and the error's name, never its message: a refusal names teachers and classes.
      this.logger.warn(`Teacher handover failed [runId=${run.runId}, ${code ?? errorName(cause)}]`);
      try {
        const place = error instanceof StepFailure && !params?.atGroup ? await this.placeOfStep(flight.run, error.index) : {};
        await this.fail(flight, code, { ...params, ...place });
      } catch (failure) {
        this.logger.warn(`Teacher handover could not be marked failed [runId=${run.runId}, ${errorName(failure)}]`);
      }
    }
  }

  /** PENDING to RUNNING (UNDOING stays): under the year's lock, the version saved before the first write, and what the attempt already told. */
  private async begin(flight: Flight): Promise<void> {
    const { run } = flight;
    const begun = await this.prisma.withRls(run.user, async (tx) => {
      await enterStep(tx, run);
      const row = await tx.teacherHandover.findUnique({ where: { id: run.runId }, select: { attempt: true, versionId: true } });
      if (row === null || row.attempt !== run.attempt) throw new RunGone();
      const from = await tx.user.findUnique({ where: { id: run.fromId }, select: { isActive: true } });
      const versionId =
        row.versionId ?? (flight.undo ? null : (await this.versions.snapshotInTransaction(tx, run.academicYearId, HANDOVER_VERSION_NAME, run.user)).id);
      const told = await this.toldBefore(tx, run, flight.undo);
      const changed = await tx.$executeRaw(Prisma.sql`
        UPDATE "TeacherHandovers"
           SET "status" = (CASE WHEN "status" IN ('STOPPING', 'UNDOING') THEN "status"::text ELSE 'RUNNING' END)::"TeacherHandoverStatus",
               "versionId" = ${versionId}::uuid, "claimedBy" = ${INSTANCE_NAME}, "startedAt" = now(), "heartbeatAt" = now(),
               "leaseUntil" = now() + make_interval(secs => ${HANDOVER_LEASE_SECONDS})
         WHERE "id" = ${run.runId}::uuid AND "attempt" = ${run.attempt} AND "status" IN ('PENDING', 'STOPPING', 'UNDOING')`);
      if (changed !== 1) throw new RunGone();
      return { fromWasActive: from?.isActive ?? false, told };
    });
    run.fromWasActive = begun.fromWasActive;
    run.told = begun.told;
  }

  /** The pupils and guardians the run has told already, from the dated rows it wrote: *Fortsätt* does not tell them again, and someone new is told. */
  private async toldBefore(tx: PrismaClient, run: HandoverRun, undo: boolean): Promise<Set<string>> {
    const items = await tx.teacherHandoverItem.findMany({ where: { handoverId: run.runId, kind: 'CALENDAR_ROW' }, select: { refId: true, wrote: true } });
    const ids = items.filter((item) => !undo || (item.wrote as { u?: boolean }).u === true).map((item) => item.refId);
    if (ids.length === 0) return new Set();
    const rows = await tx.calendarLesson.findMany({ where: { id: { in: ids } }, select: { masterLessonId: true } });
    const lessons = await tx.masterLesson.findMany({
      where: { id: { in: [...new Set(rows.map((row) => row.masterLessonId).filter((id): id is string => id !== null))] } },
      select: { subjectId: true, studentGroupId: true, extraGroups: { select: { studentGroupId: true } }, participants: { select: { studentId: true } } },
    });
    if (lessons.length === 0) return new Set();
    const recipients = await this.notifications.recipientsPerLesson(
      tx,
      lessons.map((lesson) => ({
        subjectId: lesson.subjectId,
        groupIds: [lesson.studentGroupId, ...lesson.extraGroups.map((extra) => extra.studentGroupId)],
        participantIds: lesson.participants.map((participant) => participant.studentId),
      })),
    );
    return new Set(recipients.flat());
  }

  private async forwards(flight: Flight): Promise<void> {
    const { run, control } = flight;
    const done = await this.prisma.withRls(run.user, async (tx) => {
      const items = await tx.teacherHandoverItem.findMany({ where: { handoverId: run.runId, kind: { in: ['GROUP', 'HAND', 'REST'] } }, select: { kind: true, refId: true } });
      return new Set(items.map((item) => `${item.kind}:${item.refId}`));
    });
    for (let index = 0; index < stepsOf(run.selection); index += 1) {
      if (control.lost || control.interrupted) return;
      const ref = stepRef(run, index);
      if (done.has(`${ref.kind}:${ref.refId}`)) continue;
      if (control.stopping) return this.finish(flight, 'STOPPED');
      await this.step(flight, index, (tx) => writeStep(tx, this.deps, run, index));
    }
    await this.finish(flight, 'DONE');
  }

  private async backwards(flight: Flight): Promise<void> {
    const { run, control } = flight;
    const steps = await this.prisma.withRls(run.user, (tx) => stepsToUndo(tx, run.runId));
    for (const index of steps) {
      if (control.lost || control.interrupted) return;
      await this.step(flight, index, (tx) => undoStep(tx, this.deps, run, index));
    }
    if (control.lost || control.interrupted) return;
    await this.step(flight, stepsOf(run.selection), async (tx) => {
      await undoRemainingPosts(tx, run);
      return { told: run.told };
    });
    await this.finish(flight, 'UNDONE');
  }

  /** One step in its transaction; what it told is kept once it has committed. */
  private async step(flight: Flight, index: number, write: (tx: PrismaClient) => Promise<StepOutcome>): Promise<void> {
    try {
      const outcome = await this.withRetry(() => this.prisma.withRls(flight.run.user, write, { timeoutMs: HANDOVER_STEP_TIMEOUT_MS }));
      flight.run.told = outcome.told;
    } catch (error) {
      throw new StepFailure(error, index);
    }
  }

  /** A lock not got in time or a publication going on is waited out a couple of times. */
  private async withRetry<T>(write: () => Promise<T>): Promise<T> {
    for (let tries = 1; ; tries += 1) {
      try {
        return await write();
      } catch (error) {
        const code = failureOf(error).code;
        if (tries >= STEP_TRIES || !(isWriteConflict(error) || isLockTimeout(error) || code === SCHEDULE_BUSY || code === PUBLISH_IN_PROGRESS)) throw error;
        await new Promise((resolve) => setTimeout(resolve, STEP_PAUSE_MS));
      }
    }
  }

  /** The post the step was about, for the row to say where it stopped (beslut 4). */
  private async placeOfStep(run: HandoverRun, index: number): Promise<Record<string, string>> {
    const group = run.selection.groups[index];
    if (!group) return {};
    return this.prisma.withRls(run.user, async (tx) => {
      const select = { subject: { select: { name: true } }, studentGroup: { select: { name: true } } } as const;
      const found = group.posts[0]
        ? await tx.teachingRequirement.findUnique({ where: { id: group.posts[0] }, select })
        : await tx.masterLesson.findUnique({ where: { id: group.lessons[0]! }, select });
      return found ? { atGroup: found.studentGroup.name, atSubject: found.subject.name } : ({} as Record<string, string>);
    });
  }

  private async finish(flight: Flight, status: 'DONE' | 'STOPPED' | 'UNDONE'): Promise<void> {
    const { run } = flight;
    const written = await this.prisma.withRls(run.user, async (tx) => {
      const changed = await tx.teacherHandover.updateMany({
        where: { id: run.runId, attempt: run.attempt, status: { in: status === 'UNDONE' ? ['UNDOING'] : ['RUNNING', 'STOPPING'] } },
        data: status === 'UNDONE' ? { status, undoneAt: new Date() } : { status, finishedAt: new Date() },
      });
      if (changed.count !== 1) return false;
      await this.tellTeachers(tx, run, status === 'UNDONE' ? 'UNDO' : 'HANDOVER');
      return true;
    });
    if (written) this.logger.log(`Teacher handover ended [runId=${run.runId}, ${status}]`);
    else this.logger.warn(`Teacher handover was taken from this process before it could say how it ended [runId=${run.runId}]`);
  }

  private async fail(flight: Flight, code: string | null, params: Record<string, unknown> | null): Promise<void> {
    const { run } = flight;
    const failure = rowFailureOf(code, params);
    await this.prisma.withRls(run.user, async (tx) => {
      const changed = await tx.teacherHandover.updateMany({
        where: { id: run.runId, attempt: run.attempt, status: { in: HANDOVER_ACTIVE } },
        data: {
          status: 'FAILED',
          errorCode: failure.errorCode,
          error: failure.error,
          errorParams: failure.errorParams ?? Prisma.DbNull,
          // An undo keeps the date its run ended, which its 30 days are counted from.
          ...(flight.undo ? {} : { finishedAt: new Date() }),
        },
      });
      if (changed.count === 1 && failure.errorCode !== TEACHER_HANDOVER_INTERRUPTED) await this.tellTeachers(tx, run, flight.undo ? 'UNDO' : 'HANDOVER');
    });
  }

  /**
   * A notice to the two teachers each time a run ends having written something the last one did not cover (beslut 6, and the review's M3): a run that stopped and was continued
   * says its rest. The TOLD item holds the attempt and how much was written when it spoke, and is what stops a second: the inbox row is deduplicated by its key, a push would
   * not be. A run nobody was left to end is told of by the sweep, by the count of posts and lessons (app.teacher_handover_notify()), which is why the two counts are apart.
   * The things of the last step are named beside the subjects, by what each is called.
   */
  private async tellTeachers(tx: PrismaClient, run: HandoverRun, direction: 'HANDOVER' | 'UNDO'): Promise<void> {
    const kind = direction === 'UNDO' ? 'TOLD_UNDO' : 'TOLD_HANDOVER';
    const stored = await tx.teacherHandoverItem.findMany({ where: { handoverId: run.runId, kind: { in: [...UNDOABLE_KINDS, 'UNDO_LEFT'] } }, select: { kind: true, refId: true, newRefId: true, wrote: true } });
    // What *Ångra allt* could not put back has not changed again.
    const stands = new Set(direction === 'UNDO' ? stored.filter((item) => item.kind === 'UNDO_LEFT').map((item) => item.refId) : []);
    const items = stored.filter((item) => item.kind !== 'UNDO_LEFT' && (direction === 'HANDOVER' || (item.wrote as { u?: boolean }).u === true));
    const lessons = items.filter((item) => WRITTEN_KINDS.includes(item.kind));
    const things = items.filter((item) => REST_KINDS.includes(item.kind) && !stands.has(item.refId));
    const before = await tx.teacherHandoverItem.findFirst({ where: { handoverId: run.runId, kind }, select: { id: true, wrote: true } });
    const said = (before?.wrote ?? {}) as { n?: number; r?: number };
    if (lessons.length <= (said.n ?? 0) && things.length <= (said.r ?? 0)) return;
    // A card's sibling that was only cut is neither of the two teachers': its subject is not in their notice.
    const idsOf = (wanted: string) =>
      [...lessons, ...things]
        .filter((item) => item.kind === wanted && !(wanted === 'LESSON' && (item.wrote as { a?: unknown }).a === null))
        .flatMap((item) => [item.refId, ...(item.newRefId === null ? [] : [item.newRefId])]);
    const select = { subject: { select: { name: true } } } as const;
    const subjects = [
      ...(await tx.teachingRequirement.findMany({ where: { id: { in: idsOf('POST') } }, select })),
      ...(await tx.masterLesson.findMany({ where: { id: { in: idsOf('LESSON') } }, select })),
      ...(await tx.calendarLesson.findMany({ where: { id: { in: idsOf('CALENDAR_ROW') } }, select })),
    ].map((row) => row.subject.name);
    const called = things.length === 0
      ? []
      : [
          ...(await tx.teacherDuty.findMany({ where: { id: { in: idsOf('DUTY') } }, select: { label: true } })).map((row) => row.label),
          ...(await tx.supervisionShift.findMany({ where: { id: { in: idsOf('SHIFT') } }, select: { area: { select: { name: true } } } })).map((row) => row.area.name),
          ...(await tx.studentGroup.findMany({ where: { id: { in: idsOf('CLASS') } }, select: { name: true } })).map((row) => row.name),
          ...(await tx.exam.findMany({ where: { id: { in: idsOf('EXAM') } }, select: { name: true } })).map((row) => row.name),
        ];
    const names = [...new Set([...subjects, ...called])].sort(compareNames);
    if (names.length === 0) return;
    const teachers = await tx.user.findMany({ where: { id: { in: [run.fromId, run.toId] }, isActive: true }, select: { id: true } });
    await this.notifications.notifyUsers(tx, {
      schoolId: run.schoolId,
      userIds: teachers.map((row) => row.id),
      type: 'SCHEDULE_CHANGED',
      meta: { subjectName: names.join(', ').slice(0, 200), handoverId: run.runId, direction, fromDate: run.fromDate },
      idempotencyKey: `teacher-handover:${run.runId}:${direction}:${run.attempt}`,
    });
    const wrote = { attempt: run.attempt, n: lessons.length, r: things.length };
    if (before) await tx.teacherHandoverItem.update({ where: { id: before.id }, data: { wrote } });
    else await writeItems(tx, run, [{ kind, refId: run.runId, wrote }]);
  }

  private async renew(flight: Flight): Promise<void> {
    const { run, control } = flight;
    if (flight.renewing) return;
    flight.renewing = true;
    try {
      const rows = await this.prisma.withRls(run.user, (tx) =>
        tx.$queryRaw<Array<{ status: string }>>(Prisma.sql`
          UPDATE "TeacherHandovers"
             SET "heartbeatAt" = now(), "leaseUntil" = now() + make_interval(secs => ${HANDOVER_LEASE_SECONDS})
           WHERE "id" = ${run.runId}::uuid AND "attempt" = ${run.attempt} AND "status" IN ('PENDING', 'RUNNING', 'STOPPING', 'UNDOING')
          RETURNING "status"::text AS "status"`),
      );
      if (rows.length === 0) control.lost = true;
      else if (rows[0]!.status === 'STOPPING') control.stopping = true;
      if (control.lost || control.stopping) flight.leave?.();
    } catch (error) {
      this.logger.warn(`Teacher handover heartbeat failed [runId=${run.runId}, ${errorName(error)}]`);
    } finally {
      flight.renewing = false;
    }
  }
}

function runOf(row: TeacherHandover, user: AuthenticatedUser): HandoverRun {
  return {
    runId: row.id,
    attempt: row.attempt,
    user,
    schoolId: row.schoolId,
    academicYearId: row.academicYearId,
    fromId: row.fromTeacherId!,
    toId: row.toTeacherId!,
    fromDate: row.fromDate.toISOString().slice(0, 10),
    selection: row.selection as unknown as HandoverSelection,
    fromWasActive: true,
    told: new Set(),
  };
}

/** A code and the flat values it carries, from a step's refusal or a gateway's; null when it is neither. */
function failureOf(error: unknown): { code: string | null; params: Record<string, unknown> | null } {
  if (error instanceof StepRefused) return { code: error.code, params: error.params };
  if (!(error instanceof HttpException)) return { code: null, params: null };
  const body = error.getResponse();
  if (typeof body !== 'object' || body === null) return { code: null, params: null };
  const { code, params } = body as { code?: unknown; params?: unknown };
  return { code: typeof code === 'string' ? code : null, params: typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : null };
}

/** Thirty days after a run finished *Ångra allt* is no longer offered, once its date has come. */
function tooLateOn(row: Pick<TeacherHandover, 'finishedAt' | 'fromDate'>, today: string): boolean {
  if (row.finishedAt === null || row.finishedAt.getTime() > Date.now() - UNDO_DAYS * 24 * 60 * 60 * 1000) return false;
  return row.fromDate.toISOString().slice(0, 10) <= today;
}

/** The same rule as an instant, for the page to say before it has passed. */
function undoUntilOf(row: Pick<TeacherHandover, 'finishedAt' | 'fromDate' | 'undoStartedAt'>, timezone: string): string | null {
  if (row.finishedAt === null || row.undoStartedAt !== null) return null;
  const month = row.finishedAt.getTime() + UNDO_DAYS * 24 * 60 * 60 * 1000;
  const date = zonedTimeToUtc(row.fromDate.toISOString().slice(0, 10), '00:00', timezone).getTime();
  return new Date(Math.max(month, date)).toISOString();
}

/** What a run is as it stands, and what can be done with it. A run whose lease has run out before the sweep has come round is shown as what the sweep will make of it. */
function standingOf(row: TeacherHandover, isNewest: boolean, wrote: boolean, today: string) {
  const gone = HANDOVER_ACTIVE.includes(row.status) && row.leaseUntil.getTime() < Date.now();
  const status: TeacherHandoverStatus = gone ? 'FAILED' : row.status;
  const undoing = row.undoStartedAt !== null;
  const people = row.fromTeacherId !== null && row.toTeacherId !== null;
  const ended = status === 'DONE' || status === 'STOPPED' || status === 'FAILED';
  return {
    gone,
    status,
    undoing,
    canContinue: isNewest && (status === 'STOPPED' || status === 'FAILED') && people,
    offered: ended && people && (undoing || (wrote && !tooLateOn(row, today))),
  };
}

function notFound(): NotFoundException {
  return new NotFoundException({ message: 'Körningen finns inte.', code: TEACHER_HANDOVER_NOT_FOUND });
}

function notContinuable(): ConflictException {
  return new ConflictException({ message: 'Körningen går inte att fortsätta. Bara läsårets senaste körning, som har stoppats eller avbrutits, kan fortsätta.', code: TEACHER_HANDOVER_NOT_CONTINUABLE });
}

function notUndoable(reason: 'UNDONE' | 'ACTIVE' | 'NOTHING_WRITTEN' | 'TOO_LATE' | 'MOVED_ON'): ConflictException {
  return new ConflictException({ message: 'Ångra allt går inte för den här överlämningen.', code: TEACHER_HANDOVER_NOT_UNDOABLE, params: { reason } });
}

function personGone(who: 'FROM' | 'TO'): ConflictException {
  return new ConflictException({ message: 'En av de två lärarna finns inte kvar, så körningen kan inte fortsätta eller ångras.', code: TEACHER_HANDOVER_PERSON_GONE, params: { who } });
}
