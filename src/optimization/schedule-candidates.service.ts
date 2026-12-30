import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type PrismaClient, type ScheduleCandidateRunStatus } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import { DEFAULT_CANDIDATES_CONFIG, type CandidatesConfig } from '../config/configuration';
import { DATABASE_BUSY, DATABASE_BUSY_RUN_DETAIL, isConnectionLost, isPoolBusy, retryOnceIfBusyOrConflict, retryOnceIfBusyOrConflictOrConnectionLost } from '../database/pool-wait';
import { PrismaService } from '../database/prisma.service';
import { isWriteConflict } from '../common/utils/prisma-errors';
import { requireSchoolId } from '../common/utils/request-context';
import { teacherHandoverRunning, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import { errorName, JobRunner } from '../jobs/job-runner';
import { enterGrundschemaWrite, isLockTimeout, publishModeOf, type PublishMode } from '../publication/publish-mode';
import { RealtimeService } from '../realtime/realtime.service';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { changedParts, type BasisParts } from './candidate-basis';
import { TEACHER_WORK_DAYS_HIDDEN, WORK_DAYS_HIDDEN_MESSAGE, isDaysBearing } from './work-days';
import { hideConsecutiveNotes, unkeptConsecutiveWishes } from './consecutive-wishes';
import { clockMinutes, timetableWith, unkeptFreeDayWishes, type TimedLesson } from './free-day-wishes';
import { lockedRestNotes } from './locked-rest-notes';
import { candidateMetricsOf, lessonCountOf, metricsViewOf, runUnplacedOf, type CandidateMetrics, type CandidateMetricsView, type RunUnplaced } from './candidate-metrics';
import {
  acceptedDeviationsOf,
  deviationCountOf,
  deviationsDigestOf,
  deviationsViewOf,
  deviationTeachersOf,
  storedDeviationsOf,
} from './deviations';
import {
  BEST_EFFORT_VARIANT,
  callTimeoutMs,
  DEFAULT_CANDIDATE_COUNT,
  isBestEffort,
  leaseSecondsFor,
  refreshWeights,
  searchFor,
  snapshotNameOf,
  variantsFor,
  weightsFor,
  type CallShape,
  type SearchSettings,
} from './candidate-variants';
import type { StartCandidatesDto } from './dto/schedule-candidates.dto';
import type {
  AiEngineConflictAnalysis,
  AiEngineConflictDetail,
  AiEngineLunch,
  DayOfWeek,
  ObjectiveWeights,
} from './interfaces/ai-engine-payload.interface';
import {
  namesOf,
  notedTeachersOf,
  notesViewOf,
  storedOf,
  namesTeachersWhenRead,
  travelNamesOf,
  travelTeachersOf,
  type ConflictView,
  type StoredConflict,
} from './stored-conflicts';
import {
  calendarSweepWhere,
  draftMastersWhere,
  engineMayStillBeSolving,
  ENGINE_LACKS_BEST_EFFORT,
  ENGINE_NOT_REACHED,
  ENGINE_PATH_CLOSED,
  ENGINE_TIMED_OUT,
  ENGINE_WAIT_EXPIRED,
  OptimizationProxyService,
  previousLessonsFrom,
  regenerationSweepDay,
  type CandidateLesson,
  type CandidateSolution,
  type DraftLesson,
  type KeptAnswer,
} from './optimization-proxy.service';
import {
  lockYearForCandidateApply,
  lockYearForRegeneration,
  lockYearForSolveStart,
  lockYearMasters,
  scheduleBusy,
  scheduleCandidateStale,
  SCHEDULE_BUSY,
  SCHEDULE_CANDIDATE_BUSY,
  SCHEDULE_CANDIDATE_STALE,
} from './regeneration-lock';
import { KEPT_ANSWER_LIFETIME_MS } from './generate-runs';
import { startedFromOf } from './start-schedule';
import { suggestionsRunning, yearHasRunningSuggestions } from './suggestions-running';

/*
 * SCHEMAFÖRSLAG (design §3–§5): two to four private candidates of a year's
 * grundschema, solved one after another in the background, compared on a
 * page of their own, and one of them applied the way Generera writes.
 *
 * THE RUN. POST answers 202 with the run's id once the row is inserted, and
 * the work goes on in this process, as an OptimizationJob's does. Unlike a
 * job's, every write the task makes is conditional on the run still being its
 * own: before each engine call a compare-and-set bumps the heartbeat WHERE the
 * run is still PENDING or RUNNING, and a 0 means somebody else decided — a
 * DELETE asked it to stop (CANCELLING), an apply superseded it, the sweep gave
 * it up — and the task stops without writing again. A candidate is stored, and
 * the run finished, under the run row's lock and only while it is RUNNING. So
 * a task that outlived its lease can never write SUCCEEDED over the sweep's
 * FAILED, nor a second batch beside the next run's.
 *
 * THE LEASE. Twice the longest call the run makes (candidate-variants.ts).
 * The task bumps heartbeatAt before every call and after every stored
 * candidate; app.schedule_candidates_sweep() fails a run whose heartbeat is
 * older than its lease, or that began more than half an hour ago, and frees
 * the year. The sweep runs in a short transaction of its own before every
 * start, and every quarter hour as a JobRunner job.
 *
 * ONE FETCH PER RUN. prepareSchedule (the proxy's, the fetch Generera makes)
 * is read once, and every candidate is solved from it: one basis for the
 * batch, and one draft for "moved" and "unplaced". An apply rebuilds the same
 * fetch in its own transaction under the locks and refuses a different basis.
 *
 * NOTHING HERE PUBLISHES, and nothing names a pupil. A candidate's lessons
 * are {requirementId, roomId, dayOfWeek, startTime, endTime}; its lunches
 * {studentGroupId, dayOfWeek, startTime, endTime}; its conflicts the job
 * row's StoredConflict. Applying one replaces the draft exactly as Generera's
 * persist does — in DIRECT that takes the replaced lessons off the calendar
 * until the next publish, which the apply dialog says.
 */

/** A run that holds the year's one active place. */
const ACTIVE: ScheduleCandidateRunStatus[] = ['PENDING', 'RUNNING', 'CANCELLING'];
/** A run whose task has nothing more to do with it. */
const FINISHED: ScheduleCandidateRunStatus[] = ['SUCCEEDED', 'FAILED'];
/** The solver statuses a candidate can be applied from. */
const APPLICABLE = new Set(['OPTIMAL', 'FEASIBLE']);

// Refusals, each a 409 (or 404) whose code the web says in Swedish.
export const CANDIDATES_RUNNING = 'CANDIDATES_RUNNING';
export const GENERATE_RUNNING = 'GENERATE_RUNNING';
export const CANDIDATES_BUSY = 'CANDIDATES_BUSY';
export const CANDIDATES_NEED_A_DRAFT = 'CANDIDATES_NEED_A_DRAFT';
export const REFRESH_GONE = 'REFRESH_GONE';
export const CANDIDATE_GONE = 'CANDIDATE_GONE';
export const PUBLISH_MODE_CHANGED = 'PUBLISH_MODE_CHANGED';
export const SCHEDULE_CANDIDATE_NOT_APPLICABLE = 'SCHEDULE_CANDIDATE_NOT_APPLICABLE';
// Bästa möjliga schema: the school has not turned the mode on (or has turned it off since), and a candidate whose
// rules gave way is applied only when the administrator has accepted exactly the list the page showed.
export const BEST_EFFORT_NOT_ENABLED = 'BEST_EFFORT_NOT_ENABLED';
export const BEST_EFFORT_NO_REFRESH = 'BEST_EFFORT_NO_REFRESH';
export const SCHEDULE_CANDIDATE_DEVIATIONS_NOT_ACCEPTED = 'SCHEDULE_CANDIDATE_DEVIATIONS_NOT_ACCEPTED';

// How a run ends when it does not succeed (ScheduleCandidateRuns.errorCode).
export const CANDIDATE_RUN_CANCELLED = 'CANDIDATE_RUN_CANCELLED';
export const CANDIDATE_RUN_INTERRUPTED = 'CANDIDATE_RUN_INTERRUPTED';
export const CANDIDATE_RUN_ABANDONED = 'CANDIDATE_RUN_ABANDONED';
export const CANDIDATE_ENGINE_TIMEOUT = 'CANDIDATE_ENGINE_TIMEOUT';
export const CANDIDATE_ENGINE_FAILED = 'CANDIDATE_ENGINE_FAILED';
export const CANDIDATES_FIRST_FAILED = 'CANDIDATES_FIRST_FAILED';
export const CANDIDATES_NONE_APPLICABLE = 'CANDIDATES_NONE_APPLICABLE';

/** The sweep's name in the runner and in JobRuns. */
export const SWEEP_JOB = 'schedule-candidates-sweep';
/** Every quarter hour: a lost run already frees its year at the next start, so this is for the ones nobody starts after. */
export const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
/**
 * A Generera job of the year PENDING or RUNNING, younger than this and inside its lease (OptimizationJobs."leaseUntil",
 * 20270222090000) holds candidate runs off, and an apply. The lease is what frees the year when a job's process is gone; this
 * is the age no run reaches, which the lease's column default (what an older API gives a row) never exceeds either.
 */
export const GENERATE_JOB_WINDOW_MS = 15 * 60 * 1000;
/** The sweep's other limit: a run older than this has lost its task whatever its heartbeat says. */
export const RUN_MAX_AGE_MS = 30 * 60 * 1000;
/** The fetch of a run and of a check: Generera's fetch plus the timplan rows "unplaced" needs. */
export const PREPARE_TIMEOUT_MS = 30_000;
/** The apply's whole transaction: the fetch again, a snapshot, and the write (design §4). */
export const APPLY_TIMEOUT_MS = 60_000;

/** The stored errorCode's shape (ScheduleCandidateRuns_errorCode_is_a_name). */
const CODE_SHAPE = /^[A-Z][A-Z0-9_]{0,63}$/;
/** ScheduleCandidateRuns_error_is_short. */
const ERROR_MAX = 2000;

export interface CandidateRunView {
  id: string;
  status: ScheduleCandidateRunStatus;
  requested: number;
  progress: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  errorCode: string | null;
  errorParams: Record<string, string | number> | null;
  createdById: string | null;
  /**
   * Always null. The safety versions this feature leans on name nobody
   * either (ScheduleVersionsService.list), and a name here would be a
   * person read out of Users for every poll of the page.
   */
  createdByName: string | null;
  appliedCandidateId: string | null;
  appliedAt: string | null;
  refreshOfId: string | null;
}

export interface CandidateView {
  id: string;
  ordinal: number;
  variant: string;
  weights: ObjectiveWeights | null;
  solverStatus: string;
  lessonCount: number;
  errorCode: string | null;
  /** errorCode's values (scalars), for its sentence; null when there are none. */
  errorParams: Record<string, string | number> | null;
  /** Null unless OPTIMAL or FEASIBLE. */
  metrics: CandidateMetricsView | null;
  conflicts: StoredConflict[];
  /**
   * The free-day wishes the candidate's timetable breaks (free-day-wishes.ts),
   * as Generera's notes: the teacher named beside each for every reader. With them
   * the nights its locks already break (locked-rest-notes.ts). Null
   * when it was not measured — a candidate with no timetable, or one stored
   * before 20261127090000; empty when every wish is kept.
   */
  notes: ConflictView[] | null;
  /**
   * Bästa möjliga schema: the rules that gave way in the candidate's timetable
   * (deviations.ts), each as a sentence with the teacher a cap is about named
   * beside it for whoever may see a name, and a part-timer's days in the
   * hidden form for every reader. Null when the candidate did not come from
   * the mode (every candidate of an ordinary run, and one with no timetable);
   * empty when the mode ran and nothing gave way.
   */
  deviations: ConflictView[] | null;
  /**
   * What an administrator accepts to apply a candidate with deviations: the
   * digest the apply asks for (`acceptedDeviations`). Null when there is
   * nothing to accept, which is also when the apply asks for none.
   */
  deviationsDigest: string | null;
}

export interface CandidateBatchView {
  run: CandidateRunView;
  candidates: CandidateView[];
}

export interface CandidatesOverview {
  /** The newest run of the year that no discard removed, any status, with what it has stored so far. */
  latest: CandidateBatchView | null;
  /** The newest SUCCEEDED run: the batch a comparison is made of. */
  batch: CandidateBatchView | null;
  /** The batch's unplaced figure beside the draft's, as measured when it was stored. */
  unplaced: RunUnplaced | null;
  /**
   * The free-day wishes the draft the batch was solved from breaks, measured
   * when it was stored, as each candidate's notes are: the comparison's first
   * column. Null when there is no batch or it was stored before 20261127090000.
   */
  draftNotes: ConflictView[] | null;
}

export interface CandidateCheck {
  stale: boolean;
  changed: string[];
  refusalCode: string | null;
  mode: PublishMode;
  futureCalendarLessons: number;
  coverAssignments: number;
  /**
   * The deviations of the run's candidate that has any, as the page would
   * show them at the apply, and their digest. Null for a run of ordinary
   * candidates, and for the mode's run when nothing gave way. A run of the
   * mode has one candidate, so there is never more than one list to say.
   */
  deviations: ConflictView[] | null;
  deviationsDigest: string | null;
}

/** One stored lesson as the compare page reads it: the MasterLesson shape, resolved from the requirement now. */
export interface CandidateLessonView {
  requirementId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  recurrence: string;
  startDate: string | null;
  endDate: string | null;
}

export interface CandidateApplyOutcome {
  lessonsCreated: number;
  versionId: string;
}

/** The answer a run kept is gone: it was written, or it was too old (24 hours), or another click got there first. */
export const KEPT_ANSWER_GONE = 'KEPT_ANSWER_GONE';
/** The school has changed since the engine answered: the answer is no longer a schedule for it, and is thrown away. */
export const KEPT_ANSWER_STALE = 'KEPT_ANSWER_STALE';

/**
 * A run's kept answer (OptimizationJobs.answer), read back; null when it is not wholly the shape the run wrote. The lessons and the sittings are read as a candidate's are
 * (storedLessonsOf, storedLunchesOf), so that what is written is what a candidate of the same lessons would have written.
 */
export function keptAnswerOf(value: unknown): KeptAnswer | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const answer = value as Record<string, unknown>;
  const lessons = storedLessonsOf(answer['lessons']);
  const lunches = answer['lunches'] === null ? null : storedLunchesOf(answer['lunches']);
  const basisParts = answer['basisParts'];
  if (
    answer['version'] !== 1 ||
    typeof answer['academicYearId'] !== 'string' ||
    (answer['mode'] !== 'DIRECT' && answer['mode'] !== 'DRAFT') ||
    typeof answer['solverStatus'] !== 'string' ||
    lessons === null ||
    (answer['lunches'] !== null && lunches === null) ||
    typeof answer['basis'] !== 'string' ||
    typeof basisParts !== 'object' ||
    basisParts === null
  ) {
    return null;
  }
  return {
    version: 1,
    academicYearId: answer['academicYearId'],
    mode: answer['mode'],
    solverStatus: answer['solverStatus'],
    lessons,
    lunches,
    basis: answer['basis'],
    basisParts: basisParts as BasisParts,
    // What the run did with its start, read as the run's own column is (startedFromOf): an answer without one, or with one not wholly well formed, has none (g635 F1).
    ...(startedFromOf(answer['startedFrom']) ? { startedFrom: startedFromOf(answer['startedFrom'])! } : {}),
    // The lessons the engine placed, which is what the run's row says it generated: a whole number or none (g635b).
    ...(typeof answer['lessonsGenerated'] === 'number' && Number.isInteger(answer['lessonsGenerated']) && answer['lessonsGenerated'] >= 0
      ? { lessonsGenerated: answer['lessonsGenerated'] }
      : {}),
  };
}

/** One candidate the task will solve. */
export interface PlannedCandidate {
  ordinal: number;
  variant: string;
  weights: ObjectiveWeights | null;
  seed: number | null;
  /** A refresh's hints, the old candidate's lessons. Null: the draft's own, as Generera's. */
  previous: CandidateLesson[] | null;
  /** Bästa möjliga schema: the call asks the engine to let the school's shaping rules give way. Absent: it does not. */
  bestEffort?: true;
}

/** What the task was started with. */
interface RunPlan {
  runId: string;
  schoolId: string;
  academicYearId: string;
  candidates: PlannedCandidate[];
  settings: SearchSettings;
}

/** How a run failed, as it is stored. */
interface RunFailure {
  code: string | null;
  message: string;
  params: Record<string, string | number> | null;
}

/**
 * Whether the year has a candidate run that is active AND alive — inside its
 * lease and its half hour, the runs app.schedule_candidate_runs_active()
 * counts — for Generera's POST jobs, which refuses to start beside one. A run
 * past its lease no longer holds anybody off: the sweep is about to fail it,
 * and its task is gone. Under the caller's RLS.
 */
export async function yearHasActiveCandidateRun(tx: PrismaClient, academicYearId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ active: number }[]>(
    Prisma.sql`SELECT count(*)::integer AS "active" FROM "ScheduleCandidateRuns"
                WHERE "academicYearId" = ${academicYearId}::uuid
                  AND "status" IN ('PENDING', 'RUNNING', 'CANCELLING')
                  AND "heartbeatAt" + make_interval(secs => "leaseSeconds") >= now()
                  AND "createdAt" >= now() - interval '30 minutes'`,
  );
  return Number(rows?.[0]?.active ?? 0) > 0;
}

/** Generera's own refusal while a candidate run holds the year. */
export function candidatesRunning(): ConflictException {
  return new ConflictException({
    message: 'Schemaförslag tas fram för läsåret just nu. Försök igen när de är klara.',
    code: CANDIDATES_RUNNING,
  });
}

/**
 * The draft's own masters, by the proxy's one rule: everything that is not
 * PRESERVED_FROM_REGENERATION (optimization-proxy.service.ts), never a copy of
 * it, since a lesson in one list and not the other is either counted as a
 * draft that the write would keep or the other way round.
 */
export { draftMastersWhere };

const iso = (value: Date | null | undefined): string | null => (value ? value.toISOString() : null);
const dayString = (value: Date | null | undefined): string | null => (value ? value.toISOString().slice(0, 10) : null);
const truncate = (text: string): string => (text.length > ERROR_MAX ? text.slice(0, ERROR_MAX) : text);
const codeOrNull = (code: unknown): string | null => (typeof code === 'string' && CODE_SHAPE.test(code) ? code : null);

/** Scalars only, as the job row keeps its params (optimization-jobs.service.ts asParams). */
/**
 * A lesson of the draft as the notes read the timetable: its two adults, its
 * weekday and its hour and weeks, as the draft states them (HH:MM, the post's
 * own window). Parked lessons are left out by the caller.
 */
function timedDraftLesson(lesson: DraftLesson): TimedLesson {
  return {
    id: lesson.id,
    teacherId: lesson.teacherId,
    coTeacherId: lesson.coTeacherId,
    dayOfWeek: lesson.dayOfWeek,
    startMinutes: clockMinutes(lesson.startTime),
    endMinutes: clockMinutes(lesson.endTime),
    recurrence: lesson.recurrence ?? 'ALL_WEEKS',
    startDate: lesson.startDate,
    endDate: lesson.endDate,
  };
}

function scalarParams(value: unknown): Record<string, string | number> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const params: Record<string, string | number> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'string' || typeof entry === 'number') params[key] = entry;
  }
  return Object.keys(params).length > 0 ? params : null;
}

const WEIGHT_KEYS = ['preferredFree', 'preferredBusy', 'disruption', 'spread', 'teacherGap'] as const;

/** The five integer weights and nothing else, from a DTO or a stored blob; null when none is set. */
export function plainWeights(value: unknown): ObjectiveWeights | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const weights: ObjectiveWeights = {};
  for (const key of WEIGHT_KEYS) {
    const entry = (value as Record<string, unknown>)[key];
    if (typeof entry === 'number' && Number.isInteger(entry) && entry >= 0 && entry <= 1000) weights[key] = entry;
  }
  return Object.keys(weights).length > 0 ? weights : null;
}

const CLOCK = /^\d{2}:\d{2}$/;

/** A stored lesson list, read back; null when any entry is not the shape the run wrote. */
export function storedLessonsOf(value: unknown): CandidateLesson[] | null {
  if (!Array.isArray(value)) return null;
  const lessons: CandidateLesson[] = [];
  for (const entry of value as unknown[]) {
    const lesson = (entry ?? {}) as Record<string, unknown>;
    const day = lesson['dayOfWeek'];
    const room = lesson['roomId'];
    const teacher = lesson['teacherId'];
    if (
      // Delade lektioner: a lesson of a shared post names its own teacher.
      !(teacher === undefined || teacher === null || typeof teacher === 'string') ||
      typeof lesson['requirementId'] !== 'string' ||
      !(room === null || typeof room === 'string') ||
      typeof day !== 'number' ||
      !Number.isInteger(day) ||
      day < 1 ||
      day > 7 ||
      typeof lesson['startTime'] !== 'string' ||
      !CLOCK.test(lesson['startTime']) ||
      typeof lesson['endTime'] !== 'string' ||
      !CLOCK.test(lesson['endTime'])
    ) {
      return null;
    }
    lessons.push({
      requirementId: lesson['requirementId'],
      roomId: room,
      dayOfWeek: day as DayOfWeek,
      startTime: lesson['startTime'],
      endTime: lesson['endTime'],
      ...(teacher !== undefined ? { teacherId: teacher as string | null } : {}),
    });
  }
  return lessons;
}

/** Stored sittings, read back; null (the stored sittings stand) when none were stored or the shape is not the run's. */
export function storedLunchesOf(value: unknown): AiEngineLunch[] | null {
  if (!Array.isArray(value)) return null;
  const lunches: AiEngineLunch[] = [];
  for (const entry of value as unknown[]) {
    const lunch = (entry ?? {}) as Record<string, unknown>;
    const day = lunch['dayOfWeek'];
    if (
      typeof lunch['studentGroupId'] !== 'string' ||
      typeof day !== 'number' ||
      typeof lunch['startTime'] !== 'string' ||
      typeof lunch['endTime'] !== 'string'
    ) {
      return null;
    }
    const periods = lunch['periods'];
    if (periods !== undefined && !(Array.isArray(periods) && periods.every((held) => typeof held === 'boolean'))) {
      return null;
    }
    lunches.push({
      studentGroupId: lunch['studentGroupId'],
      dayOfWeek: day as DayOfWeek,
      startTime: lunch['startTime'],
      endTime: lunch['endTime'],
      ...(periods !== undefined ? { periods: periods as boolean[] } : {}),
    });
  }
  return lunches;
}

/** The lessons as they are stored: the five fields, built field by field so nothing else rides along. */
function lessonsForStorage(lessons: readonly CandidateLesson[]): CandidateLesson[] {
  return lessons.map((lesson) => ({
    requirementId: lesson.requirementId,
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: lesson.startTime,
    endTime: lesson.endTime,
  }));
}

/**
 * The sittings as they are stored: a class, a day, a clock, and, for a class
 * that eats at several times in a day (lunchPerPeriod), the periods each is
 * for. Without the mask an apply would write two meals of one day as two
 * rows of the whole läsår, which the table refuses.
 */
function lunchesForStorage(lunches: readonly AiEngineLunch[]): AiEngineLunch[] {
  return lunches.map((lunch) => ({
    studentGroupId: lunch.studentGroupId,
    dayOfWeek: lunch.dayOfWeek,
    startTime: lunch.startTime,
    endTime: lunch.endTime,
    ...(lunch.periods !== undefined ? { periods: [...lunch.periods] } : {}),
  }));
}

/**
 * A sentence about a post's days (Lärarens dag), as a candidate keeps it: the
 * hidden one, for every reader. The figure is HR data, and the job row keeps
 * its sentence without it and decides per reader what is shown (work-days.ts,
 * forReader); a candidate is read on a page that has no HR-läs path and
 * writes no Läslogg row, so it keeps what a reader without HR-läs is shown —
 * no figure, no post, no teacher — rektor included. Generera's page names
 * them to whoever may read them.
 */
function hiddenDaysSentence(conflict: Pick<StoredConflict, 'category'>): StoredConflict {
  return { category: conflict.category, code: TEACHER_WORK_DAYS_HIDDEN, params: {}, message: WORK_DAYS_HIDDEN_MESSAGE, resourceNames: [] };
}

/**
 * What of a refusal a candidate keeps: what the job row keeps (StoredConflict),
 * never the id arrays, and a days-bearing sentence hidden, once: two of them
 * say nothing the first did not (forReader's rule).
 */
export function storedConflictsOf(analysis: AiEngineConflictAnalysis | null): StoredConflict[] {
  let hidden = false;
  return (analysis?.conflicts ?? []).flatMap((conflict): StoredConflict[] => {
    if (isDaysBearing(conflict.code)) {
      if (hidden) return [];
      hidden = true;
      return [hiddenDaysSentence(conflict)];
    }
    return [
      {
        category: conflict.category,
        code: conflict.code,
        params: conflict.params ?? {},
        message: conflict.message,
        resourceNames: conflict.resourceNames ?? [],
        // A travel sentence keeps its teachers server-side, named when read,
        // as a note does (stored-conflicts.ts).
        ...(namesTeachersWhenRead(conflict.code) && conflict.subjectIds && conflict.subjectIds.length > 0
          ? { subjectIds: [...conflict.subjectIds] }
          : {}),
      },
    ];
  });
}

/** A candidate's or a run's own code and values, a days-bearing one hidden as storedConflictsOf hides it. */
function sentenceCodeOf(
  code: unknown,
  params: unknown,
): { code: string | null; params: Record<string, string | number> | null } {
  if (typeof code === 'string' && isDaysBearing(code)) return { code: TEACHER_WORK_DAYS_HIDDEN, params: null };
  return { code: codeOrNull(code), params: scalarParams(params) };
}

/**
 * The stored sentences as a view, field by field: nothing a row might carry
 * beyond them goes out — a travel sentence's teachers least of all, which go
 * out as the names the school gives them now (`names`) and never as ids.
 */
function conflictsViewOf(value: unknown, names: ReadonlyMap<string, string>): StoredConflict[] {
  if (!Array.isArray(value)) return [];
  return (value as Array<Partial<StoredConflict> & Pick<StoredConflict, 'category' | 'message'>>).map((conflict) => ({
    category: conflict.category,
    ...(conflict.code !== undefined ? { code: conflict.code } : {}),
    ...(conflict.params !== undefined ? { params: conflict.params } : {}),
    message: conflict.message,
    resourceNames: [...(conflict.resourceNames ?? []), ...travelNamesOf(conflict, names)],
  }));
}

function unplacedViewOf(value: unknown): RunUnplaced | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const blob = value as Record<string, unknown>;
  const n = (key: string): number | null =>
    typeof blob[key] === 'number' && Number.isFinite(blob[key] as number) ? (blob[key] as number) : null;
  const [lines, minutes, draftLines, draftMinutes] = [n('lines'), n('minutes'), n('draftLines'), n('draftMinutes')];
  if (lines === null || minutes === null || draftLines === null || draftMinutes === null) return null;
  return { lines, minutes, draftLines, draftMinutes };
}

/**
 * How a failed engine call reads on the run. A call that ran out of time or
 * never reached the engine (the proxy's 503s) is CANDIDATE_ENGINE_TIMEOUT; an
 * engine that broke (another 5xx, or an answer below 400) CANDIDATE_ENGINE_FAILED;
 * anything the engine or the proxy NAMED keeps its name — ENGINE_LACKS_CANDIDATES, and the
 * engine's own 4xx refusals — with its values.
 */
export function engineFailureOf(error: unknown): RunFailure {
  const failure = failureOf(error);
  // The engine's own ceiling, the API's own wait and a call that never arrived have a name of their own for Generera (and the
  // figures of where it was, omgång 13 M2); a candidate run says each as it said every engine 503 before, with no figures: the
  // schemaförslag page has one sentence for them (CANDIDATE_ENGINE_TIMEOUT), and a code it has no text for would show English.
  if (
    failure.code === ENGINE_TIMED_OUT ||
    failure.code === ENGINE_WAIT_EXPIRED ||
    failure.code === ENGINE_NOT_REACHED ||
    failure.code === ENGINE_PATH_CLOSED
  ) {
    return { message: failure.message, code: CANDIDATE_ENGINE_TIMEOUT, params: null };
  }
  if (failure.code !== null || !(error instanceof HttpException)) return failure;
  const status = error.getStatus();
  if (status === 503 || status === 504) return { ...failure, code: CANDIDATE_ENGINE_TIMEOUT };
  // Below 400 is not a refusal either: callAiEngine answers a redirect with a
  // 502, so none arrives, but one that did would be an engine that broke and
  // not a run without a name.
  if (status >= 500 || status < 400) return { ...failure, code: CANDIDATE_ENGINE_FAILED };
  return failure;
}

/**
 * An HttpException's own message, code and values; anything else its message
 * and no code. The engine's refusal about a post's days (a WorkDaysRefusal)
 * is kept as the hidden sentence: see hiddenDaysSentence.
 */
function failureOf(error: unknown): RunFailure {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === 'object' && body !== null) {
      const shape = body as { message?: unknown; code?: unknown; params?: unknown };
      if (typeof shape.code === 'string' && isDaysBearing(shape.code)) {
        return { message: WORK_DAYS_HIDDEN_MESSAGE, code: TEACHER_WORK_DAYS_HIDDEN, params: null };
      }
      return {
        message: typeof shape.message === 'string' ? shape.message : error.message,
        code: codeOrNull(shape.code),
        params: scalarParams(shape.params),
      };
    }
    return { message: typeof body === 'string' ? body : error.message, code: null, params: null };
  }
  // A run that had no connection to the database to save its result with (the pool was full: Prisma's P2028, pg's own wait) says so, with a
  // code the page has a sentence for, and not the driver's own English (g424-L-4): the run took minutes in the engine and its result was lost.
  // So does one whose write the database aborted for another writer, twice (a deadlock, 40P01, or 40001: a write is made once more, store and
  // finish): Prisma's text for it names the source file and the statement, and the page shows a run's text when the run has no code (g622).
  // So does a run whose end or heartbeat lost its connection to the database twice (isConnectionLost): the driver's own text has no code and no sentence of the page's (g623 F6).
  if (isPoolBusy(error) || isWriteConflict(error) || isConnectionLost(error)) return { message: DATABASE_BUSY_RUN_DETAIL, code: DATABASE_BUSY, params: null };
  return { message: error instanceof Error ? error.message : 'The candidate run failed.', code: null, params: null };
}

const RUN_SELECT = {
  id: true,
  status: true,
  requested: true,
  progress: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
  error: true,
  errorCode: true,
  errorParams: true,
  createdById: true,
  appliedCandidateId: true,
  appliedAt: true,
  refreshOfId: true,
  heartbeatAt: true,
  leaseSeconds: true,
  unplaced: true,
  draftNotes: true,
  // Never the lessons: a page that polls every two seconds while a run is
  // going needs the figures, and a candidate's lessons are read once each.
  candidates: {
    orderBy: { ordinal: 'asc' },
    select: {
      id: true,
      ordinal: true,
      variant: true,
      weights: true,
      solverStatus: true,
      errorCode: true,
      errorParams: true,
      metrics: true,
      conflicts: true,
      notes: true,
      deviations: true,
    },
  },
} satisfies Prisma.ScheduleCandidateRunSelect;

type RunRow = Prisma.ScheduleCandidateRunGetPayload<{ select: typeof RUN_SELECT }>;

@Injectable()
export class ScheduleCandidatesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ScheduleCandidatesService.name);
  /** This instance's runs in flight, run id → the admin who started it: what OnModuleDestroy fails. */
  private readonly inFlight = new Map<string, AuthenticatedUser>();
  private sweeping: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly proxy: OptimizationProxyService,
    private readonly versions: ScheduleVersionsService,
    private readonly realtime: RealtimeService,
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly jobs?: JobRunner,
  ) {}

  onModuleInit(): void {
    if (!this.settings().background || !this.jobs) return;
    this.jobs.register({ name: SWEEP_JOB, intervalMs: SWEEP_INTERVAL_MS, tick: () => this.tick() });
  }

  /**
   * Leaves the runner, and fails this instance's runs in flight with
   * CANDIDATE_RUN_INTERRUPTED, best effort: the year is free at once instead
   * of after the lease, and the page says the service restarted rather than
   * that the run stopped answering. Each under the admin who started it, as
   * every write of the run is.
   *
   * engineBusyUntil is left as the last call set it: the engine solves on
   * after its caller is gone, so the run keeps its place under
   * CANDIDATE_RUNS_MAX until that call could have ended
   * (app.schedule_candidate_runs_active), while the year itself is free.
   */
  async onModuleDestroy(): Promise<void> {
    this.jobs?.unregister(SWEEP_JOB);
    const runs = [...this.inFlight];
    this.inFlight.clear();
    await Promise.allSettled(
      runs.map(([runId, user]) =>
        this.prisma.withRls(user, (tx) =>
          tx.scheduleCandidateRun.updateMany({
            where: { id: runId, status: { in: ACTIVE } },
            data: {
              status: 'FAILED',
              error: 'The service restarted while the candidates were being made.',
              errorCode: CANDIDATE_RUN_INTERRUPTED,
              errorParams: Prisma.DbNull,
              finishedAt: new Date(),
            },
          }),
        ),
      ),
    );
  }

  /** Whether the sweep's interval is set. */
  get scheduled(): boolean {
    return this.jobs?.isScheduled(SWEEP_JOB) ?? false;
  }

  /** The runs this instance is working on, by id. */
  get running(): string[] {
    return [...this.inFlight.keys()];
  }

  private settings(): CandidatesConfig {
    return this.config?.get<CandidatesConfig>('candidates') ?? DEFAULT_CANDIDATES_CONFIG;
  }

  private searchSettings(): SearchSettings {
    const settings = this.settings();
    // The engine's probe and headroom as it last said them: a call's wait follows them, and without
    // them (an older engine, or one not asked yet) it is what it always was.
    const times = this.proxy.engineTimes();
    return { maxSeconds: settings.maxSeconds, workers: settings.solverWorkers, ...(times !== undefined ? { times } : {}) };
  }

  // ---------------------------------------------------------------------------
  // The sweep
  // ---------------------------------------------------------------------------

  /**
   * app.schedule_candidates_sweep() in a short transaction of its own, with no
   * principal: the function is the owner's and takes no argument. Returns how
   * many runs it failed or deleted.
   */
  async sweep(): Promise<number> {
    const rows = await this.prisma.withDeliveryService((tx) =>
      tx.$queryRaw<{ changed: number }[]>(Prisma.sql`SELECT app.schedule_candidates_sweep() AS "changed"`),
    );
    return Number(rows?.[0]?.changed ?? 0);
  }

  /** One pass of the job; a tick while the last one runs waits for it. Never throws. */
  async tick(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    const started = new Date();
    this.sweeping = this.sweep()
      .then((changed) => this.jobs?.settled(SWEEP_JOB, started, { ok: true, counts: { changed } }))
      .catch((error: unknown) => {
        this.logger.warn(`Candidate sweep failed [${errorName(error)}]`);
        this.jobs?.settled(SWEEP_JOB, started, { ok: false, error: errorName(error) });
      })
      .finally(() => {
        this.sweeping = null;
      });
    return this.sweeping;
  }

  // ---------------------------------------------------------------------------
  // POST candidates
  // ---------------------------------------------------------------------------

  /**
   * A run, inserted PENDING, and its task started. Every refusal is answered
   * here, before the 202:
   *
   *   - a year two steps ahead of the active one (rostersOfYear, R6);
   *   - 404 REFRESH_GONE for a refresh of a run that is gone or not SUCCEEDED;
   *   - 409 CANDIDATES_NEED_A_DRAFT when the year has no lesson a
   *     regeneration would replace — "moved" would have nothing to count
   *     against, and Generera is the first step. NOT for Bästa möjliga
   *     schema (`mode`), which is for the week where Generera placed
   *     nothing: it asks for no draft and takes the one it finds;
   *   - 409 BEST_EFFORT_NOT_ENABLED when the mode is asked for (or a batch of
   *     it is refreshed) and the school's switch is off, and 400
   *     BEST_EFFORT_NO_REFRESH for `mode` together with `refreshOf`;
   *   - 409 GENERATE_RUNNING beside a Generera job of the year;
   *   - 409 CANDIDATES_RUNNING beside an active run of the year (and on the
   *     partial unique index, for two starts that pass the check at once);
   *   - 409 CANDIDATES_BUSY when CANDIDATE_RUNS_MAX runs are active across
   *     schools — asked under one advisory lock, so two starts cannot both
   *     see the last place free.
   *
   * The sweep runs first, in its own transaction, so a run whose instance
   * died does not hold the year until the quarter-hour job comes round.
   */
  async start(dto: StartCandidatesDto, user: AuthenticatedUser): Promise<{ runId: string }> {
    const schoolId = requireSchoolId(user);
    const { academicYearId } = dto;
    // A refresh keeps the mode of the batch it refreshes (refreshPlan reads it
    // off the old candidate), so a request that names both says two things and
    // is refused before anything is read. `count` is not read with the mode:
    // the run has one candidate, and a client that sends its default count
    // beside the mode is not wrong.
    if (dto.mode === 'BEST_EFFORT' && dto.refreshOf) {
      throw new BadRequestException({
        message: 'Bästa möjliga schema kan inte kombineras med en uppdatering: uppdatera förslaget utan att ange läge.',
        code: BEST_EFFORT_NO_REFRESH,
      });
    }
    await this.sweepBeforeStart();
    const settings = this.searchSettings();
    const runsMax = this.settings().runsMax;

    const { runId, candidates } = await this.prisma.withRls(user, async (tx) => {
      await rostersOfYear(tx, user, academicYearId);
      const planned = dto.refreshOf
        ? await this.refreshPlan(tx, dto.refreshOf, academicYearId)
        : dto.mode === 'BEST_EFFORT'
          ? { weights: plainWeights(dto.weights), candidates: this.bestEffortPlan(plainWeights(dto.weights)) }
          : { weights: plainWeights(dto.weights), candidates: this.freshPlan(dto.count, plainWeights(dto.weights)) };

      // The school's own switch, for a fresh run of the mode and for the
      // refresh of a batch of it alike: a school that turned it off has said
      // no to a timetable in which its rules give way, however the run began.
      const asksBestEffort = planned.candidates.some((candidate) => candidate.bestEffort === true);
      if (asksBestEffort && !(await this.bestEffortOn(tx, schoolId))) throw bestEffortNotEnabled();

      const drafts = asksBestEffort ? 1 : await tx.masterLesson.count({ where: draftMastersWhere(academicYearId) });
      if (drafts === 0) {
        throw new ConflictException({
          message: 'Generera ett första schema, sedan kan du ta fram förslag utifrån det.',
          code: CANDIDATES_NEED_A_DRAFT,
        });
      }
      // Past any rewrite of the year in progress (an apply, a restore,
      // Generera's write): held until this start commits, so the run's task,
      // whose fetch begins once it has, reads the rewrite's result and not
      // the draft it replaced — and an apply's CANCELLING of newer runs
      // cannot miss a run inserted beside it. At most 5 s, then 409
      // SCHEDULE_BUSY. Order: this, then the start lock, then the global one:
      // the start lock is never held while the year's lock is waited for
      // (g699 L-6), so a start queued behind another is not answered for the
      // other's wait, and nothing waits for the year with the start lock in hand.
      await lockYearForRegeneration(tx, academicYearId, SCHEDULE_BUSY);
      // Before the cross-check with Generera, so a POST jobs at the same
      // moment either sees this run or is seen (regeneration-lock.ts). What
      // is waited for here is another start's few statements, not a run: a
      // wait that runs out is a busy schedule, not a run of schemaförslag.
      await lockYearForSolveStart(tx, academicYearId, SCHEDULE_BUSY);
      if (await this.generateRunning(tx, academicYearId)) throw generateRunning();
      // Nor beside the analysis of a refused run (G6, D2): it holds the engine's cores, and takes the same year start lock.
      if (await yearHasRunningSuggestions(tx, academicYearId)) throw suggestionsRunning();
      if (await yearHasRunningHandover(tx, academicYearId)) throw teacherHandoverRunning();
      const active = await tx.scheduleCandidateRun.findFirst({
        where: { academicYearId, status: { in: ACTIVE } },
        select: { id: true },
      });
      if (active) throw candidatesRunning();

      try {
        await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('schedule-candidates-start'))`;
      } catch (error) {
        if (isLockTimeout(error)) throw candidatesBusy();
        throw error;
      }
      const [counted] = await tx.$queryRaw<{ active: number }[]>(
        Prisma.sql`SELECT app.schedule_candidate_runs_active() AS "active"`,
      );
      if (Number(counted?.active ?? 0) >= runsMax) throw candidatesBusy();

      const calls = planned.candidates.map((candidate, index) => callOf(candidate, index));
      try {
        const run = await tx.scheduleCandidateRun.create({
          data: {
            schoolId,
            academicYearId,
            createdById: user.userId ?? null,
            status: 'PENDING',
            requested: planned.candidates.length,
            leaseSeconds: leaseSecondsFor(calls, settings),
            weights: jsonOrDbNull(planned.weights),
            refreshOfId: dto.refreshOf ?? null,
          },
          select: { id: true },
        });
        return { runId: run.id, candidates: planned.candidates };
      } catch (error) {
        if (isUniqueViolation(error)) throw candidatesRunning();
        throw error;
      }
    });

    this.launch({ runId, schoolId, academicYearId, candidates, settings }, user);
    this.logger.log(
      `Candidate run started [runId=${runId}, candidates=${candidates.length}, refresh=${dto.refreshOf ? 'yes' : 'no'}, mode=${candidates.some((candidate) => candidate.bestEffort) ? 'BEST_EFFORT' : 'ordinary'}]`,
    );
    return { runId };
  }

  private async sweepBeforeStart(): Promise<void> {
    try {
      await this.sweep();
    } catch (error) {
      // Its own transaction, so a failure here costs only what it would have
      // freed; the partial index still refuses a second active run.
      this.logger.warn(`Candidate sweep before a start failed [${errorName(error)}]`);
    }
  }

  /** A new run: the first `count` variants, each over the run's own weights. */
  private freshPlan(count: number | undefined, base: ObjectiveWeights | null): PlannedCandidate[] {
    return variantsFor(count ?? DEFAULT_CANDIDATE_COUNT).map((variant) => ({
      ordinal: variant.ordinal,
      variant: variant.code,
      weights: weightsFor(base, variant),
      seed: variant.seed,
      previous: null,
    }));
  }

  /**
   * Bästa möjliga schema: the run's one candidate. The school's weights as the
   * request gave them (the run's base, with no override of the variant's), no
   * seed, no hints but the draft's own — and the flag that sends the engine
   * `relaxation`. See BEST_EFFORT_VARIANT.
   */
  private bestEffortPlan(base: ObjectiveWeights | null): PlannedCandidate[] {
    return [
      {
        ordinal: BEST_EFFORT_VARIANT.ordinal,
        variant: BEST_EFFORT_VARIANT.code,
        weights: weightsFor(base, BEST_EFFORT_VARIANT),
        seed: BEST_EFFORT_VARIANT.seed,
        previous: null,
        bestEffort: true,
      },
    ];
  }

  /** The school's Skolregler switch for Bästa möjliga schema; false for a school with no row. */
  private async bestEffortOn(tx: PrismaClient, schoolId: string): Promise<boolean> {
    const row = await tx.lunchSetting.findUnique({ where: { schoolId }, select: { generatorBestEffort: true } });
    return row?.generatorBestEffort === true;
  }

  /**
   * "Uppdatera förslagen": the old batch's applicable candidates again, under
   * their own ordinals, variants and seeds, each hinted by its own old lessons
   * and with keeping them weighted at least REFRESH_DISRUPTION_FLOOR — so a
   * candidate the school liked comes back close to what it was, but solved
   * against the draft as it is now. Nothing the engine does not already do.
   */
  private async refreshPlan(
    tx: PrismaClient,
    refreshOf: string,
    academicYearId: string,
  ): Promise<{ weights: ObjectiveWeights | null; candidates: PlannedCandidate[] }> {
    const old = await tx.scheduleCandidateRun.findUnique({
      where: { id: refreshOf },
      select: {
        academicYearId: true,
        status: true,
        weights: true,
        candidates: {
          orderBy: { ordinal: 'asc' },
          select: { ordinal: true, variant: true, weights: true, seed: true, solverStatus: true, lessons: true },
        },
      },
    });
    const candidates = (old?.candidates ?? []).flatMap((candidate): PlannedCandidate[] => {
      const lessons = storedLessonsOf(candidate.lessons);
      if (!APPLICABLE.has(candidate.solverStatus) || lessons === null) return [];
      return [
        {
          ordinal: candidate.ordinal,
          variant: candidate.variant,
          weights: refreshWeights(plainWeights(candidate.weights)),
          seed: candidate.seed ?? null,
          previous: lessons,
          // A batch of the mode is refreshed in the mode: solved strictly it
          // would meet the very week that needed the mode and find nothing.
          ...(isBestEffort(candidate.variant) ? { bestEffort: true as const } : {}),
        },
      ];
    });
    if (!old || old.academicYearId !== academicYearId || old.status !== 'SUCCEEDED' || candidates.length === 0) {
      throw new NotFoundException({
        message: 'Förslagen som skulle uppdateras finns inte längre.',
        code: REFRESH_GONE,
      });
    }
    return { weights: plainWeights(old.weights), candidates };
  }

  private async generateRunning(tx: PrismaClient, academicYearId: string): Promise<boolean> {
    const now = Date.now();
    const jobs = await tx.optimizationJob.count({
      where: {
        academicYearId,
        status: { in: ['PENDING', 'RUNNING'] },
        createdAt: { gte: new Date(now - GENERATE_JOB_WINDOW_MS) },
        // Alive: a job whose lease has run out is one whose process is gone,
        // and the sweep is about to fail it (the same reading as a candidate
        // run's own, yearHasActiveCandidateRun).
        leaseUntil: { gte: new Date(now) },
      },
    });
    return jobs > 0;
  }

  /**
   * Fire and forget, as OptimizationJobsService.start does: run() records its
   * own outcome and is written never to throw, and the catch stays because an
   * unhandled rejection of this unawaited promise would end the process for
   * every school on the instance.
   */
  private launch(plan: RunPlan, user: AuthenticatedUser): void {
    this.inFlight.set(plan.runId, user);
    void this.run(plan, user)
      .catch((error: unknown) => {
        this.logger.error(
          `Candidate run ${plan.runId} crashed outside its own error handling.`,
          error instanceof Error ? error.stack : String(error),
        );
      })
      .finally(() => {
        this.inFlight.delete(plan.runId);
      });
  }

  // ---------------------------------------------------------------------------
  // The task
  // ---------------------------------------------------------------------------

  /**
   * The run, one candidate after another (never two engine calls at once for
   * one run).
   *
   *  1. CAS, then the one fetch (prepareSchedule with the coverage rows); a
   *     refusal — posts without a teacher under a REFUSE policy, a block
   *     partly locked — fails the run with the refusal's code.
   *  2. The basis and its parts, under a CAS of their own.
   *  3. Per candidate: CAS; the engine call with its own timeout; any failure
   *     of the call fails the run at once — the next candidate would meet the
   *     same engine. Candidate 1 INFEASIBLE or TIMEOUT is stored, with its
   *     conflicts, and ends the run CANDIDATES_FIRST_FAILED: every variant
   *     has the same hard constraints, so the others would find nothing
   *     either. An answer the demand guard refuses is stored REJECTED. An
   *     applicable candidate is stored with its metrics and the free-day
   *     wishes its timetable breaks (free-day-wishes.ts), both read off the
   *     run's one fetch.
   *  4. Finished under the row lock: SUCCEEDED with at least one applicable
   *     candidate (and the year's other finished runs removed: one batch is
   *     kept, and only a success replaces it) and the draft's broken wishes
   *     beside its unplaced figure, else CANDIDATES_NONE_APPLICABLE.
   */
  private async run(plan: RunPlan, user: AuthenticatedUser): Promise<void> {
    const { runId, academicYearId } = plan;
    // The failure the task is writing, with whether the engine may still be solving. `fail` makes its write twice; when both are refused, the catch
    // below writes the same failure again, and not the database's own (DATABASE_BUSY) with the deadline of a call that timed out cleared (g623).
    const writing: { current: { failure: RunFailure; keepEngineBusy: boolean } | null } = { current: null };
    const failWith = (failure: RunFailure, keepEngineBusy = false): Promise<void> => {
      writing.current = { failure, keepEngineBusy };
      return this.fail(runId, user, failure, { keepEngineBusy });
    };
    try {
      if (!(await this.heartbeat(runId, user))) return await this.stopped(runId, user);

      const prepared = await this.prisma.withRls(
        user,
        (tx) => this.proxy.prepareSchedule(tx, academicYearId, user, { coverage: true }),
        { timeoutMs: PREPARE_TIMEOUT_MS },
      );
      if (!prepared.ready) {
        await failWith({
          code: codeOrNull(prepared.refusalCode),
          message: truncate(prepared.refusal.conflicts?.summary ?? 'The draft cannot be generated as it stands.'),
          params: scalarParams(prepared.refusal.conflicts?.summaryParams),
        });
        return;
      }
      if (!(await this.heartbeat(runId, user, { basis: prepared.basis, parts: prepared.basisParts }))) {
        return await this.stopped(runId, user);
      }
      // The comparison's first column: the draft the run is solved from, its
      // kept lessons and its own, a parked lesson occupying no day — the
      // timetable Generera's notes would describe had it written this draft.
      const draftTimetable: TimedLesson[] = [
        ...prepared.keptTimetable,
        ...prepared.draftLessons.filter((lesson) => !lesson.isParked).map(timedDraftLesson),
      ];
      // A limit on teaching in a row is HR data: a schemaförslag keeps the
      // hidden note for every reader (consecutive-wishes.ts), as it keeps the
      // hidden sentence for a post's days.
      // The nights the school's own locks already break are the draft's, and every candidate keeps those locks: said beside each, as Generera says them of its run.
      const lockedNights = lockedRestNotes(prepared.lockedRestNights);
      const draftNotes = hideConsecutiveNotes([
        ...unkeptFreeDayWishes(prepared.freeDayWishes, draftTimetable),
        ...unkeptConsecutiveWishes(prepared.consecutiveWishes, draftTimetable),
        ...lockedNights,
      ]);

      const applicable: Array<{ ordinal: number; lessons: CandidateLesson[]; metrics: CandidateMetrics }> = [];
      for (const [index, candidate] of plan.candidates.entries()) {
        const call = callOf(candidate, index);
        // The call's own deadline goes on the run with the heartbeat: until
        // then the engine may be solving for it, whatever becomes of the run.
        const timeoutMs = callTimeoutMs(call, plan.settings);
        if (!(await this.heartbeat(runId, user, undefined, Math.ceil(timeoutMs / 1000)))) {
          return await this.stopped(runId, user);
        }

        let solution: CandidateSolution;
        try {
          solution = await this.proxy.solveCandidate(prepared, {
            weights: candidate.weights,
            search: searchFor(call, plan.settings),
            ...(candidate.previous ? { previousLessons: previousLessonsFrom(prepared, candidate.previous) } : {}),
            ...(candidate.bestEffort ? { bestEffort: true } : {}),
            timeoutMs,
          });
        } catch (error) {
          const failure = engineFailureOf(error);
          this.logger.warn(`Candidate engine call failed [runId=${runId}, ordinal=${candidate.ordinal}, code=${failure.code ?? 'none'}]`);
          // A call that reached the engine and timed out — the gateway's
          // timeout, or the engine's own 503, whose wait does not stop its
          // solve thread — leaves the solve running: the run keeps the call's
          // deadline. An engine never reached, or one that answered, clears it.
          await failWith(failure, engineMayStillBeSolving(error));
          return;
        }

        const status = solution.rejected ? 'REJECTED' : solution.status;
        const metrics = APPLICABLE.has(status)
          ? candidateMetricsOf({
              requirementRows: prepared.requirementRows,
              draftLessons: prepared.draftLessons,
              coverage: prepared.coverage,
              lessons: solution.lessons,
              earlier: applicable,
            })
          : null;
        // What applying it would leave, read as Generera reads what it wrote.
        const left = APPLICABLE.has(status)
          ? timetableWith(prepared.keptTimetable, prepared.requirementRows, solution.lessons)
          : null;
        const notes =
          left === null
            ? null
            : hideConsecutiveNotes([
                ...unkeptFreeDayWishes(prepared.freeDayWishes, left),
                ...unkeptConsecutiveWishes(prepared.consecutiveWishes, left),
                ...lockedNights,
              ]);
        // What gave way, for a timetable the mode placed. A candidate of the
        // mode without its list cannot say that nothing gave way, and stored
        // as clean it would be applied without the school accepting what the
        // engine broke: the proxy never returns one, and this stops one that
        // somehow did.
        if (candidate.bestEffort && APPLICABLE.has(status) && !Array.isArray(solution.deviations)) {
          await failWith({
            code: ENGINE_LACKS_BEST_EFFORT,
            message: 'The engine placed a timetable in the mode without saying what gave way.',
            params: null,
          });
          return;
        }
        const deviations =
          candidate.bestEffort && APPLICABLE.has(status) && solution.deviations
            ? storedDeviationsOf(solution.deviations)
            : null;
        const firstFailed = index === 0 && (status === 'INFEASIBLE' || status === 'TIMEOUT');
        const outcome = await this.store(plan, user, candidate, solution, status, { metrics, notes, deviations }, firstFailed);
        if (outcome !== 'stored') return;
        if (metrics) applicable.push({ ordinal: candidate.ordinal, lessons: solution.lessons, metrics });
      }

      await this.finish(
        plan,
        user,
        { unplaced: runUnplacedOf(prepared.coverage, applicable[0]?.metrics.unplaced ?? null), draftNotes },
        applicable.length > 0,
      );
    } catch (error) {
      this.logger.warn(`Candidate run failed [runId=${runId}, ${errorName(error)}]`);
      const written = writing.current;
      await this.fail(runId, user, written?.failure ?? failureOf(error), { keepEngineBusy: written?.keepEngineBusy ?? false }).catch(() => undefined);
    }
  }

  /**
   * The compare-and-set every step of the task begins with: RUNNING, the
   * heartbeat now (the database's clock, the one the sweep reads), startedAt
   * once, the basis when it is known, and before an engine call the latest
   * that call can still be solving (engineBusyUntil) — WHERE the run is still
   * PENDING or RUNNING. False when nothing was updated: the run is no longer
   * the task's, and the task writes nothing more. Made once more when the pool
   * had no connection for it, the database aborted it or the connection went:
   * a second compare-and-set writes the same thing (heartbeatAt is now() again)
   * or finds the run no longer the task's, so a first try that committed does
   * no harm. Without it a busy pool between two candidates failed the run, and
   * the candidates already made and the calls still to make were thrown away
   * (g622 L-4). No engine answer is in hand at a heartbeat: it comes before the
   * call, so what is lost is the minutes of solving behind it.
   */
  private async heartbeat(
    runId: string,
    user: AuthenticatedUser,
    basis?: { basis: string; parts: BasisParts },
    engineSeconds?: number,
  ): Promise<boolean> {
    const updated = await retryOnceIfBusyOrConflictOrConnectionLost(() => this.prisma.withRls(user, (tx) =>
      basis
        ? tx.$executeRaw(
            Prisma.sql`UPDATE "ScheduleCandidateRuns"
                          SET "status" = 'RUNNING', "heartbeatAt" = now(), "startedAt" = coalesce("startedAt", now()),
                              "basis" = ${basis.basis}, "basisParts" = ${JSON.stringify(basis.parts)}::jsonb
                        WHERE "id" = ${runId}::uuid AND "status" IN ('PENDING', 'RUNNING')`,
          )
        : engineSeconds !== undefined
          ? tx.$executeRaw(
              Prisma.sql`UPDATE "ScheduleCandidateRuns"
                            SET "status" = 'RUNNING', "heartbeatAt" = now(), "startedAt" = coalesce("startedAt", now()),
                                "engineBusyUntil" = now() + make_interval(secs => ${engineSeconds})
                          WHERE "id" = ${runId}::uuid AND "status" IN ('PENDING', 'RUNNING')`,
            )
          : tx.$executeRaw(
              Prisma.sql`UPDATE "ScheduleCandidateRuns"
                            SET "status" = 'RUNNING', "heartbeatAt" = now(), "startedAt" = coalesce("startedAt", now())
                          WHERE "id" = ${runId}::uuid AND "status" IN ('PENDING', 'RUNNING')`,
            ),
    ), (error) => this.logger.warn(`A candidate run's heartbeat was not started or was aborted: trying once more [runId=${runId}, ${errorName(error)}]`));
    return Number(updated) > 0;
  }

  /**
   * The run is no longer the task's. The one write left is a DELETE's: a run
   * it set CANCELLING is the task's to end, now that the task has stopped,
   * and it ends FAILED CANDIDATE_RUN_CANCELLED, which frees the year. A run
   * the sweep or an interruption already failed is left exactly as it is.
   * Made once more as the heartbeat is: the write touches only a CANCELLING
   * run, so a second one after a first that committed writes nothing.
   */
  private async stopped(runId: string, user: AuthenticatedUser): Promise<void> {
    this.logger.log(`Candidate run stopped: it is no longer running [runId=${runId}]`);
    await retryOnceIfBusyOrConflictOrConnectionLost(
      () => this.prisma.withRls(user, (tx) => markCancelled(tx, runId)),
      (error) => this.logger.warn(`A stopped candidate run's end was not started or was aborted: trying once more [runId=${runId}, ${errorName(error)}]`),
    );
  }

  /** The run's lock, and its status under it. */
  private async lockedStatus(tx: PrismaClient, runId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ status: string }[]>(
      Prisma.sql`SELECT "status"::text AS "status" FROM "ScheduleCandidateRuns" WHERE "id" = ${runId}::uuid FOR UPDATE`,
    );
    return rows?.[0]?.status ?? null;
  }

  /**
   * One candidate, in one transaction under the run row's lock: inserted
   * only while the run is RUNNING, with the progress and the heartbeat. The
   * first candidate's INFEASIBLE or TIMEOUT also ends the run, in the same
   * transaction, so the page never shows a stored refusal under a run that
   * still claims to be working. What was `measured` is null for a candidate
   * with no timetable: no lesson to count a move in, and no wish to break.
   *
   * Made once more when the pool had no connection for it or the database
   * aborted it for another writer (a deadlock, 40P01, or 40001): the engine's
   * answer is in memory only, and the run would otherwise fail over it. Either
   * way the first try wrote nothing, so the second starts again from the run
   * row's lock. Not after a lost connection: that try may have committed, and
   * the candidate would be inserted twice (the unique (runId, ordinal) would
   * refuse it, and the run fail as it does now).
   */
  private async store(
    plan: RunPlan,
    user: AuthenticatedUser,
    candidate: PlannedCandidate,
    solution: CandidateSolution,
    status: string,
    measured: { metrics: CandidateMetrics | null; notes: AiEngineConflictDetail[] | null; deviations: StoredConflict[] | null },
    firstFailed: boolean,
  ): Promise<'stored' | 'finished' | 'stopped'> {
    const applicable = APPLICABLE.has(status);
    const summary = sentenceCodeOf(solution.conflicts?.summaryCode, solution.conflicts?.summaryParams);
    const stored = await retryOnceIfBusyOrConflict(() => this.prisma.withRls(user, async (tx) => {
      const current = await this.lockedStatus(tx, plan.runId);
      if (current !== 'RUNNING') {
        await markCancelled(tx, plan.runId);
        return 'stopped';
      }
      await tx.scheduleCandidate.create({
        data: {
          runId: plan.runId,
          schoolId: plan.schoolId,
          ordinal: candidate.ordinal,
          variant: candidate.variant,
          weights: jsonOrDbNull(candidate.weights),
          seed: candidate.seed,
          solverStatus: status,
          lessons: (applicable ? lessonsForStorage(solution.lessons) : []) as unknown as Prisma.InputJsonValue,
          lunches: jsonOrDbNull(applicable && solution.lunches !== null ? lunchesForStorage(solution.lunches) : null),
          metrics: jsonOrDbNull(measured.metrics),
          conflicts: storedConflictsOf(solution.conflicts) as unknown as Prisma.InputJsonValue,
          // As the job row keeps its notes: the teacher's Users id beside each,
          // for the read that names them, and never a name.
          notes: jsonOrDbNull(measured.notes?.map(storedOf) ?? null),
          // The rules that gave way (deviations.ts), stored as the engine's
          // list: [] says the mode ran and nothing gave way, null that the
          // candidate is not the mode's.
          deviations: jsonOrDbNull(measured.deviations),
          errorCode: applicable || status === 'REJECTED' ? null : summary.code,
          // The summary's values, without which its sentence cannot be said
          // (a first candidate that ran out of time has a summary and no list).
          errorParams: jsonOrDbNull(applicable || status === 'REJECTED' ? null : summary.params),
        },
        select: { id: true },
      });
      await tx.$executeRaw(
        Prisma.sql`UPDATE "ScheduleCandidateRuns" SET "progress" = "progress" + 1, "heartbeatAt" = now(), "engineBusyUntil" = NULL WHERE "id" = ${plan.runId}::uuid`,
      );
      if (!firstFailed) return 'stored';
      await tx.scheduleCandidateRun.update({
        where: { id: plan.runId },
        data: {
          status: 'FAILED',
          error: 'The first candidate found no timetable, and the others share its hard constraints.',
          errorCode: CANDIDATES_FIRST_FAILED,
          errorParams: Prisma.DbNull,
          finishedAt: new Date(),
        },
      });
      return 'finished';
    }), (error) => this.logger.warn(`A candidate's write was not started or was aborted: trying once more [runId=${plan.runId}, ordinal=${candidate.ordinal}, ${errorName(error)}]`));
    // Said when the transaction has committed, and not in it: a commit that is refused (a lost connection, a deadlock) must not have been logged as a run that stopped (g622 Obs 1).
    if (stored === 'finished') this.logger.log(`Candidate run stopped at its first candidate [runId=${plan.runId}, status=${status}]`);
    return stored;
  }

  /**
   * The end of a run whose every candidate was asked, under the row lock and
   * only while it is RUNNING. A success removes the year's other finished
   * runs (removeFinished) — one batch is kept, and a failed run never
   * replaces it. The draft's figures are kept on a success only, beside the
   * candidates they are read against. Made once more, as a candidate's write
   * is (store), when the pool had no connection for it or the database aborted
   * it for another writer: every candidate's engine answer is behind it. And,
   * unlike a candidate's write, after a lost connection as well: the first try
   * may have committed, and the second then finds the run no longer RUNNING
   * under its lock and leaves, writing nothing (a candidate's write would
   * insert the candidate again).
   */
  private async finish(
    plan: RunPlan,
    user: AuthenticatedUser,
    draft: { unplaced: RunUnplaced | null; draftNotes: AiEngineConflictDetail[] },
    succeeded: boolean,
  ): Promise<void> {
    const superseded = await retryOnceIfBusyOrConflictOrConnectionLost(() => this.prisma.withRls(user, async (tx) => {
      const current = await this.lockedStatus(tx, plan.runId);
      if (current !== 'RUNNING') {
        await markCancelled(tx, plan.runId);
        // A run found SUCCEEDED is the first try's own write: it committed and its answer was lost, so the run did succeed, and it is said once, by this try (g705 R4). What it superseded it did not see.
        return current === 'SUCCEEDED' ? null : undefined;
      }
      if (!succeeded) {
        await tx.scheduleCandidateRun.update({
          where: { id: plan.runId },
          data: {
            status: 'FAILED',
            error: 'No candidate found a timetable that can be applied.',
            errorCode: CANDIDATES_NONE_APPLICABLE,
            errorParams: Prisma.DbNull,
            engineBusyUntil: null,
            finishedAt: new Date(),
          },
        });
        return undefined;
      }
      await tx.scheduleCandidateRun.update({
        where: { id: plan.runId },
        data: {
          status: 'SUCCEEDED',
          unplaced: jsonOrDbNull(draft.unplaced),
          draftNotes: draft.draftNotes.map(storedOf) as unknown as Prisma.InputJsonValue,
          engineBusyUntil: null,
          finishedAt: new Date(),
        },
      });
      return removeFinished(tx, { academicYearId: plan.academicYearId, id: { not: plan.runId } });
    }), (error) => this.logger.warn(`A candidate run's end was not started or was aborted: trying once more [runId=${plan.runId}, ${errorName(error)}]`));
    // Said when the transaction has committed, and not in it: a commit that is refused must not have been logged as a run that succeeded (g622 Obs 1).
    if (superseded !== undefined) this.logger.log(`Candidate run succeeded [runId=${plan.runId}, superseded=${superseded ?? 'not seen: written by the first try'}]`);
  }

  /**
   * Fails the run, only while it is still the task's (PENDING or RUNNING); a
   * run a DELETE or an apply set CANCELLING ends CANCELLED instead, and one
   * already finished is left alone. keepEngineBusy holds in both: a call
   * that timed out may still be solving, whoever cancelled the run. Made once
   * more as the heartbeat is: both writes are guarded on the status, so a
   * second one after a first that committed writes nothing. Without it a busy
   * pool here sent the run to the task's catch, which failed it again as
   * DATABASE_BUSY: the engine's own failure (a timeout, a named refusal) was
   * lost, and so was keepEngineBusy (g622 L-4).
   */
  private async fail(
    runId: string,
    user: AuthenticatedUser,
    failure: RunFailure,
    options: { keepEngineBusy?: boolean } = {},
  ): Promise<void> {
    await retryOnceIfBusyOrConflictOrConnectionLost(() => this.prisma.withRls(user, async (tx) => {
      const { count } = await tx.scheduleCandidateRun.updateMany({
        where: { id: runId, status: { in: ['PENDING', 'RUNNING'] } },
        data: {
          status: 'FAILED',
          error: truncate(failure.message),
          errorCode: codeOrNull(failure.code),
          errorParams: jsonOrDbNull(failure.params),
          // Cleared when the engine answered (nothing of the run is solving);
          // kept after a timeout, when its solve thread may run on.
          ...(options.keepEngineBusy ? {} : { engineBusyUntil: null }),
          finishedAt: new Date(),
        },
      });
      if (count === 0) await markCancelled(tx, runId, options);
    }), (error) => this.logger.warn(`A candidate run's failure was not started or was aborted: trying once more [runId=${runId}, ${errorName(error)}]`));
  }

  // ---------------------------------------------------------------------------
  // GET candidates, GET candidates/:id/lessons, GET candidates/runs/:runId/check
  // ---------------------------------------------------------------------------

  /**
   * The year's newest run and newest batch, with no basis rebuilt: a page
   * polls this every two seconds while a run is going. A run whose heartbeat
   * is past its lease is shown as what the sweep will make it, FAILED
   * CANDIDATE_RUN_ABANDONED, so a page never polls a dead run for ever.
   *
   * The teachers whose free-day wish a candidate or the draft breaks are
   * named here, for every reader, as Generera's run names them
   * (OptimizationJobsService): one more read, of Users by id, only when a
   * stored note is about somebody, and no Läslogg row — a name beside the
   * work rule's wish, which every member of staff reads, not the post's
   * days (access-log.ts, NOT RECORDED).
   */
  async overview(academicYearId: string, user: AuthenticatedUser, now: Date = new Date()): Promise<CandidatesOverview> {
    const { latest, batch, names, deviationNames } = await this.prisma.withRls(user, async (tx) => {
      const order = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
      // A run a discard removed is not shown, whatever is left of its row.
      const newest = await tx.scheduleCandidateRun.findFirst({
        where: { academicYearId, discardedAt: null },
        orderBy: order,
        select: RUN_SELECT,
      });
      const succeeded =
        newest?.status === 'SUCCEEDED'
          ? newest
          : await tx.scheduleCandidateRun.findFirst({
              where: { academicYearId, status: 'SUCCEEDED', discardedAt: null },
              orderBy: order,
              select: RUN_SELECT,
            });
      const noted = new Set<string>();
      // The teachers whose cap gave way (deviations.ts): read with the rest,
      // and named only if the person is not marked (below).
      const capped = new Set<string>();
      for (const run of [newest, succeeded]) {
        if (!run) continue;
        for (const id of notedTeachersOf(run.draftNotes)) noted.add(id);
        for (const candidate of run.candidates) {
          for (const id of notedTeachersOf(candidate.notes)) noted.add(id);
          for (const id of travelTeachersOf(candidate.conflicts)) noted.add(id);
          for (const id of deviationTeachersOf(candidate.deviations)) {
            noted.add(id);
            capped.add(id);
          }
        }
      }
      const people =
        noted.size === 0
          ? []
          : await tx.user.findMany({ where: { id: { in: [...noted] } }, select: { id: true, firstName: true, lastName: true } });
      const named = namesOf(people);
      return { latest: newest, batch: succeeded, names: named, deviationNames: await this.unmarkedNames(tx, named, capped) };
    });
    return {
      latest: latest ? batchViewOf(latest, now, names, deviationNames) : null,
      batch: batch ? batchViewOf(batch, now, names, deviationNames) : null,
      unplaced: batch ? unplacedViewOf(batch.unplaced) : null,
      draftNotes: batch ? measuredNotesOf(batch.draftNotes, names) : null,
    };
  }

  /**
   * The names a deviation may carry: the school's names for `teachers`, less
   * anyone with a protected identity. A marked person is named in no list
   * outside the register (src/users/person-protections.ts), and a candidate
   * page is a list; the deviation then says what it says of every teacher
   * whose name is not known, with the row's id where a name would be. One more
   * read, only when a cap gave way for somebody.
   */
  private async unmarkedNames(
    tx: PrismaClient,
    names: ReadonlyMap<string, string>,
    teachers: ReadonlySet<string>,
  ): Promise<ReadonlyMap<string, string>> {
    if (teachers.size === 0) return names;
    const marked = await tx.personProtection.findMany({ where: { userId: { in: [...teachers] } }, select: { userId: true } });
    if (marked.length === 0) return names;
    const hidden = new Set(marked.map((row) => row.userId));
    return new Map([...names].filter(([id]) => !hidden.has(id)));
  }

  /**
   * One candidate's lessons, each resolved from its timplanspost as it reads
   * now — subject, class, teachers, weeks — the MasterLesson shape the
   * compare page feeds to its week sheet and gaps.ts. A lesson whose post was
   * deleted since is left out; the batch is stale then anyway. Teachers by
   * id, as MasterLessons have them; never a pupil.
   */
  async lessons(candidateId: string, user: AuthenticatedUser): Promise<CandidateLessonView[]> {
    return this.prisma.withRls(user, async (tx) => {
      const candidate = await tx.scheduleCandidate.findUnique({ where: { id: candidateId }, select: { lessons: true } });
      if (!candidate) throw candidateGone();
      const lessons = storedLessonsOf(candidate.lessons) ?? [];
      const ids = [...new Set(lessons.map((lesson) => lesson.requirementId))];
      const rows =
        ids.length === 0
          ? []
          : await tx.teachingRequirement.findMany({
              where: { id: { in: ids } },
              select: {
                id: true,
                subjectId: true,
                studentGroupId: true,
                teacherId: true,
                coTeacherId: true,
                recurrence: true,
                startDate: true,
                endDate: true,
              },
            });
      const byId = new Map(rows.map((row) => [row.id, row]));
      return lessons.flatMap((lesson): CandidateLessonView[] => {
        const row = byId.get(lesson.requirementId);
        if (!row) return [];
        return [
          {
            requirementId: lesson.requirementId,
            subjectId: row.subjectId,
            studentGroupId: row.studentGroupId,
            // Delade lektioner: a shared post's lesson is its own teacher's,
            // as the apply writes it.
            teacherId: lesson.teacherId !== undefined ? lesson.teacherId : (row.teacherId ?? null),
            coTeacherId: row.coTeacherId ?? null,
            roomId: lesson.roomId,
            dayOfWeek: lesson.dayOfWeek,
            startTime: lesson.startTime,
            endTime: lesson.endTime,
            recurrence: row.recurrence,
            startDate: dayString(row.startDate),
            endDate: dayString(row.endDate),
          },
        ];
      });
    });
  }

  /**
   * The batch against today's draft, before an apply: one rebuild of the
   * fetch, and the parts that differ. It writes nothing of the timetable; the
   * one row the fetch may write is the Läslogg's, for the posts' day limits
   * it reads to send (Lärarens dag, in the proxy's fetchAndAnonymize), so the
   * transaction is not READ ONLY. The mode is the school's now, which the
   * apply must name back; in DIRECT the dated lessons the write would take
   * off the calendar are counted by the write's own where-clause, and the
   * vikarier booked on them.
   */
  async check(runId: string, user: AuthenticatedUser): Promise<CandidateCheck> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(
      user,
      async (tx) => {
        const run = await tx.scheduleCandidateRun.findUnique({
          where: { id: runId },
          select: {
            academicYearId: true,
            basis: true,
            basisParts: true,
            discardedAt: true,
            candidates: { orderBy: { ordinal: 'asc' }, select: { id: true, solverStatus: true, deviations: true } },
          },
        });
        if (!run || run.discardedAt) throw candidateGone();
        const mode = await publishModeOf(tx, schoolId);
        // What the apply dialog must show and the administrator accept: the
        // list of the run's candidate whose rules gave way, if it has one.
        const deviating = (run.candidates ?? []).find(
          (candidate) => APPLICABLE.has(candidate.solverStatus) && deviationCountOf(candidate.deviations) > 0,
        );
        const accepting = await this.acceptingOf(tx, deviating);
        const prepared = await this.proxy.prepareSchedule(tx, run.academicYearId, user);
        if (!prepared.ready) {
          return {
            stale: true,
            changed: [],
            refusalCode: prepared.refusalCode,
            mode,
            futureCalendarLessons: 0,
            coverAssignments: 0,
            ...accepting,
          };
        }
        const stale = run.basis !== prepared.basis;
        const changed = stale ? changedParts(run.basisParts, prepared.basisParts) : [];
        if (mode === 'DRAFT') {
          return { stale, changed, refusalCode: null, mode, futureCalendarLessons: 0, coverAssignments: 0, ...accepting };
        }
        // The write's day as well as its clause, the school's today: the
        // dialog counts what the apply takes, and not yesterday's lessons for
        // the hour or two after local midnight.
        const swept = calendarSweepWhere(
          schoolId,
          { kind: 'IDS', ids: prepared.draftIds },
          run.academicYearId,
          await regenerationSweepDay(tx, schoolId),
        );
        const futureCalendarLessons = await tx.calendarLesson.count({ where: swept });
        const coverAssignments =
          futureCalendarLessons === 0
            ? 0
            : await tx.calendarLessonTeacher.count({ where: { role: 'SUBSTITUTE', calendarLesson: { is: swept } } });
        return { stale, changed, refusalCode: null, mode, futureCalendarLessons, coverAssignments, ...accepting };
      },
      { timeoutMs: PREPARE_TIMEOUT_MS },
    );
  }

  /**
   * The check's two fields for the run's candidate with deviations: the list
   * as the page shows it (the teacher a cap is about named, unless marked) and
   * the digest the apply will ask for. Both null when there is none.
   */
  private async acceptingOf(
    tx: PrismaClient,
    candidate: { id: string; deviations: unknown } | undefined,
  ): Promise<{ deviations: ConflictView[] | null; deviationsDigest: string | null }> {
    if (!candidate) return { deviations: null, deviationsDigest: null };
    const teachers = new Set(deviationTeachersOf(candidate.deviations));
    const people =
      teachers.size === 0
        ? []
        : await tx.user.findMany({ where: { id: { in: [...teachers] } }, select: { id: true, firstName: true, lastName: true } });
    const names = await this.unmarkedNames(tx, namesOf(people), teachers);
    return {
      deviations: deviationsViewOf(candidate.deviations, names),
      deviationsDigest: deviationsDigestOf(candidate.id, candidate.deviations),
    };
  }

  // ---------------------------------------------------------------------------
  // POST candidates/:id/apply
  // ---------------------------------------------------------------------------

  /**
   * THE APPLY (design §4), one transaction of at most a minute:
   *
   *   1. the candidate and its run's year, without a lock (404 CANDIDATE_GONE);
   *   2. the publication lock and the mode (publish-mode.ts), which must be
   *      the one the dialog was confirmed in (409 PUBLISH_MODE_CHANGED);
   *   3. the year's three rewrite locks in their one order, each waited for
   *      5 s (409 SCHEDULE_CANDIDATE_BUSY);
   *   4. the run again, FOR UPDATE: SUCCEEDED and the candidate OPTIMAL or
   *      FEASIBLE (409 SCHEDULE_CANDIDATE_NOT_APPLICABLE), no Generera job of
   *      the year running (409 GENERATE_RUNNING), and a newer active run of
   *      the year asked to stop — it was solving from the draft this replaces;
   *   5. every master of the year FOR UPDATE, so no hand edit can make a
   *      lesson preserved, or stop it being, under the apply;
   *   6. the fetch rebuilt and its basis compared with the run's (409
   *      SCHEDULE_CANDIDATE_STALE naming the parts, or the refusal the draft
   *      now meets);
   *   7–10. the proxy's write: the safety version "Före schemaförslag N – …",
   *      the shared regeneration write scoped to exactly the ids just read,
   *      the asserts, the REGENERATE entry;
   *  11. the run marked applied. The batch is kept: its candidates are stale
   *      now, and "Uppdatera förslagen" solves them again on the new draft;
   *  12. after the commit, the timetable's realtime notice, as Generera's
   *      and the room apply's.
   *
   * A deadlock, a key the write met, or a lock wait past 5 s anywhere after
   * step 2 is 409 SCHEDULE_CANDIDATE_BUSY: nothing was written.
   *
   * BÄSTA MÖJLIGA SCHEMA adds one step between 4's first check and its write: a
   * candidate with at least one deviation is applied only if the school's
   * switch is still on (409 BEST_EFFORT_NOT_ENABLED) and `acceptedDeviations`
   * is the digest of exactly the list stored on the row (409
   * SCHEDULE_CANDIDATE_DEVIATIONS_NOT_ACCEPTED, with the count). Nothing is
   * written before it, and the accepted list, its digest and the moment go in
   * the REGENERATE entry (deviations.ts). A candidate with none takes no
   * digest, and one that is sent is not read.
   */
  async apply(
    candidateId: string,
    expectedMode: PublishMode,
    user: AuthenticatedUser,
    acceptedDeviations?: string,
  ): Promise<CandidateApplyOutcome> {
    const schoolId = requireSchoolId(user);
    let outcome: { lessonsCreated: number; versionId: string; mode: PublishMode; runId: string };
    try {
      outcome = await this.prisma.withRls(
        user,
        async (tx) => {
          const candidate = await tx.scheduleCandidate.findUnique({
            where: { id: candidateId },
            select: {
              id: true,
              runId: true,
              ordinal: true,
              variant: true,
              solverStatus: true,
              lessons: true,
              lunches: true,
              metrics: true,
              deviations: true,
              run: { select: { academicYearId: true } },
            },
          });
          if (!candidate) throw candidateGone();
          const academicYearId = candidate.run.academicYearId;

          const mode = await enterGrundschemaWrite(tx, schoolId);
          if (mode !== expectedMode) {
            throw new ConflictException({
              message: 'Skolans publiceringsläge har ändrats sedan förslaget öppnades.',
              code: PUBLISH_MODE_CHANGED,
              params: { mode },
            });
          }
          await lockYearForCandidateApply(tx, academicYearId);

          await this.lockedStatus(tx, candidate.runId);
          const run = await tx.scheduleCandidateRun.findUnique({
            where: { id: candidate.runId },
            select: { id: true, status: true, basis: true, basisParts: true, createdAt: true },
          });
          const lessons = storedLessonsOf(candidate.lessons);
          if (!run || run.status !== 'SUCCEEDED' || !APPLICABLE.has(candidate.solverStatus) || lessons === null) {
            throw new ConflictException({
              message: 'Förslaget går inte att tillämpa: körningen är inte klar, eller förslaget fick inget schema.',
              code: SCHEDULE_CANDIDATE_NOT_APPLICABLE,
            });
          }
          // The school accepts what gave way before anything is written. The
          // digest is recomputed from the row this write is about to use, so a
          // value copied from another candidate, from an older read, or from a
          // row since changed by hand, is not the one.
          const deviationCount = deviationCountOf(candidate.deviations);
          const digest = deviationsDigestOf(candidate.id, candidate.deviations);
          if (deviationCount > 0) {
            if (!(await this.bestEffortOn(tx, schoolId))) throw bestEffortNotEnabled();
            if (digest === null || acceptedDeviations !== digest) throw deviationsNotAccepted(deviationCount);
          }
          if (await this.generateRunning(tx, academicYearId)) throw generateRunning();
          await tx.scheduleCandidateRun.updateMany({
            where: { academicYearId, status: { in: ['PENDING', 'RUNNING'] }, createdAt: { gt: run.createdAt } },
            data: { status: 'CANCELLING' },
          });

          await lockYearMasters(tx, academicYearId);
          const prepared = await this.proxy.prepareSchedule(tx, academicYearId, user);
          if (!prepared.ready) throw scheduleCandidateStale([], prepared.refusalCode);
          if (prepared.basis !== run.basis) {
            throw scheduleCandidateStale(changedParts(run.basisParts, prepared.basisParts));
          }

          const written = await this.proxy.applyCandidateWrite(tx, {
            user,
            prepared,
            mode,
            lessons,
            lunches: storedLunchesOf(candidate.lunches),
            solverStatus: candidate.solverStatus,
            snapshot: { versions: this.versions, name: snapshotNameOf(candidate.ordinal, candidate.variant) },
            after: {
              source: 'CANDIDATE',
              runId: run.id,
              ordinal: candidate.ordinal,
              variant: candidate.variant,
              metrics: (metricsBlobOf(candidate.metrics) ?? null) as Prisma.InputJsonValue | null,
              // The acceptance, kept in the entry the apply writes anyway: the
              // list the administrator accepted, WITHOUT the teacher ids of the
              // candidate's copy (acceptedDeviationsOf), its digest, and when.
              // Who is the entry's own actorId. A mode that ran and found
              // nothing to accept leaves its empty list and no acceptance.
              ...(Array.isArray(candidate.deviations)
                ? {
                    deviations: acceptedDeviationsOf(candidate.deviations) as unknown as Prisma.InputJsonValue,
                    ...(deviationCount > 0 && digest !== null
                      ? { deviationsDigest: digest, acceptedAt: new Date().toISOString() }
                      : {}),
                  }
                : {}),
            },
          });

          await tx.scheduleCandidateRun.update({
            where: { id: run.id },
            data: { appliedCandidateId: candidate.id, appliedAt: new Date() },
          });
          return { lessonsCreated: written.lessonsCreated, versionId: written.versionId, mode, runId: run.id };
        },
        { timeoutMs: APPLY_TIMEOUT_MS },
      );
    } catch (error) {
      if (error instanceof HttpException) throw withStaleParams(error);
      if (isLockTimeout(error) || isWriteConflict(error)) throw scheduleBusy(SCHEDULE_CANDIDATE_BUSY);
      throw error;
    }

    this.logger.log(
      `Candidate applied [runId=${outcome.runId}, candidateId=${candidateId}, lessons=${outcome.lessonsCreated}, version=${outcome.versionId}]`,
    );
    if (outcome.mode === 'DRAFT') this.realtime.notifyMasterTimetableChanged(schoolId, { draft: true });
    else this.realtime.notifyMasterTimetableChanged(schoolId);
    return { lessonsCreated: outcome.lessonsCreated, versionId: outcome.versionId };
  }

  /**
   * "SKRIV IN DET": a run that ended after the engine had answered and before its week was written (ENGINE_ANSWER_KEPT) has its answer in the row for 24 hours
   * (OptimizationProxyService.keepAnswer), and an administrator writes it here, by the path a candidate's "Använd" takes (apply): the year's locks, the school read again and its
   * basis against the one the engine was sent, the shared regeneration write scoped to exactly the draft the fetch saw, the safety version "Före körningens sparade svar", and the
   * REGENERATE entry. A school that has changed since is told so (409 KEPT_ANSWER_STALE, what changed in its params) and the answer is thrown away: it is no schedule for the school
   * that is there. The year's locks hold two clicks at once apart: one write and one 409 KEPT_ANSWER_GONE. The run becomes SUCCEEDED, as a run that wrote its week is.
   *
   * A candidate run still going over the year is told to stop (CANCELLING), as an apply of a candidate does: its answers are for a draft that is gone.
   */
  async applyKeptAnswer(jobId: string, user: AuthenticatedUser): Promise<CandidateApplyOutcome> {
    const schoolId = requireSchoolId(user);
    let outcome: { lessonsCreated: number; versionId: string; mode: PublishMode };
    try {
      outcome = await this.prisma.withRls(
        user,
        async (tx) => {
          // In the order every writer of the grundschema takes them (the publication lock, the year's locks, then the rows): the year is read first, without a lock, to know whose it is.
          const probe = await tx.optimizationJob.findUnique({ where: { id: jobId }, select: { academicYearId: true } });
          if (!probe) throw new NotFoundException({ message: 'Körningen finns inte.', code: KEPT_ANSWER_GONE });
          const academicYearId = probe.academicYearId;
          const mode = await enterGrundschemaWrite(tx, schoolId);
          await lockYearForCandidateApply(tx, academicYearId);
          // Read after the year's locks: two clicks on one run meet there (a run belongs to one year), and the second reads the row when the first has committed, and finds the answer gone.
          const job = await tx.optimizationJob.findUnique({ where: { id: jobId }, select: { status: true, answer: true, answerStoredAt: true } });
          // Younger than the 24 hours the sweep keeps it: the sweep comes every five minutes (and not at all where background jobs are off), and an answer it has not yet reached is as gone as one it has.
          const young = job?.answerStoredAt != null && Date.now() - job.answerStoredAt.getTime() <= KEPT_ANSWER_LIFETIME_MS;
          const answer = job && job.status === 'FAILED' && young ? keptAnswerOf(job.answer) : null;
          if (answer === null) throw keptAnswerGone();
          if (mode !== answer.mode) {
            throw new ConflictException({
              message: 'Skolans publiceringsläge har ändrats sedan körningen.',
              code: PUBLISH_MODE_CHANGED,
              params: { mode },
            });
          }
          if (await this.generateRunning(tx, academicYearId)) throw generateRunning();
          await tx.scheduleCandidateRun.updateMany({
            where: { academicYearId, status: { in: ['PENDING', 'RUNNING'] } },
            data: { status: 'CANCELLING' },
          });

          await lockYearMasters(tx, academicYearId);
          const prepared = await this.proxy.prepareSchedule(tx, academicYearId, user);
          if (!prepared.ready) throw scheduleCandidateStale([], prepared.refusalCode);
          if (prepared.basis !== answer.basis) throw scheduleCandidateStale(changedParts(answer.basisParts, prepared.basisParts));

          const written = await this.proxy.applyCandidateWrite(tx, {
            user,
            prepared,
            mode,
            lessons: answer.lessons,
            lunches: answer.lunches,
            solverStatus: answer.solverStatus,
            snapshot: { versions: this.versions, name: KEPT_ANSWER_SNAPSHOT },
            after: { source: 'KEPT_ANSWER', jobId },
          });
          // The free-day wishes and the limits on teaching in a row the week just written does not keep, read off the timetable the write left, as Generera's own
          // write reads them (OptimizationProxyService.triggerScheduling): a run written from its kept answer says of its week what it would have said (g635 F1).
          const unkept = [
            ...unkeptFreeDayWishes(prepared.freeDayWishes, written.timetable),
            ...unkeptConsecutiveWishes(prepared.consecutiveWishes, written.timetable),
            ...lockedRestNotes(prepared.lockedRestNights),
          ];
          // The run wrote its week now, and the answer is spent: the same transaction. Its row is what a run that wrote its week leaves (OptimizationJobsService.run):
          // no conflicts (an answer is kept only of a FEASIBLE or OPTIMAL run, and the engine sends none with one), the wishes it did not keep, and its start.
          await tx.optimizationJob.update({
            where: { id: jobId },
            data: {
              status: 'SUCCEEDED',
              solverStatus: answer.solverStatus,
              // As the run's row says it when it wrote its week itself: the lessons the engine placed, and not the ones the write created (an answer kept before this existed says the latter).
              lessonsGenerated: answer.lessonsGenerated ?? written.lessonsCreated,
              conflictSummary: null,
              conflictSummaryCode: null,
              conflictSummaryParams: Prisma.DbNull,
              conflicts: [],
              notes: unkept.length > 0 ? (unkept.map(storedOf) as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
              report: Prisma.DbNull,
              ...(answer.startedFrom ? { startedFrom: answer.startedFrom as unknown as Prisma.InputJsonValue } : {}),
              error: null,
              errorCode: null,
              errorParams: Prisma.DbNull,
              answer: Prisma.DbNull,
              answerStoredAt: null,
              finishedAt: new Date(),
            },
          });
          return { lessonsCreated: written.lessonsCreated, versionId: written.versionId, mode };
        },
        { timeoutMs: APPLY_TIMEOUT_MS },
      );
    } catch (error) {
      if (error instanceof HttpException) {
        const body = error.getResponse() as { code?: unknown } | string;
        if (typeof body === 'object' && body.code === SCHEDULE_CANDIDATE_STALE) {
          // The school is not the school the engine was sent: the answer is no schedule for it, and goes (a transaction of its own: the one that refused is rolled back).
          await this.discardKeptAnswer(jobId, user);
          throw keptAnswerStale(withStaleParams(error));
        }
        throw error;
      }
      if (isLockTimeout(error) || isWriteConflict(error)) throw scheduleBusy(SCHEDULE_CANDIDATE_BUSY);
      throw error;
    }
    this.logger.log(`Kept answer written [jobId=${jobId}, lessons=${outcome.lessonsCreated}, version=${outcome.versionId}]`);
    if (outcome.mode === 'DRAFT') this.realtime.notifyMasterTimetableChanged(schoolId, { draft: true });
    else this.realtime.notifyMasterTimetableChanged(schoolId);
    return { lessonsCreated: outcome.lessonsCreated, versionId: outcome.versionId };
  }

  /** The kept answer of a run, taken away: the school it was solved for is gone. Best effort. */
  private async discardKeptAnswer(jobId: string, user: AuthenticatedUser): Promise<void> {
    try {
      await this.prisma.withRls(user, (tx) =>
        tx.$executeRaw(Prisma.sql`UPDATE "OptimizationJobs" SET "answer" = NULL, "answerStoredAt" = NULL WHERE "id" = ${jobId}::uuid AND "answer" IS NOT NULL`),
      );
    } catch (error) {
      this.logger.warn(`A stale kept answer could not be removed [jobId=${jobId}, ${errorName(error)}]`);
    }
  }

  // ---------------------------------------------------------------------------
  // DELETE candidates
  // ---------------------------------------------------------------------------

  /**
   * "Ta bort förslagen": the year's finished runs are removed with their
   * candidates (removeFinished: one whose engine call can still be solving
   * keeps an empty, hidden row until the sweep deletes it); an active run is
   * asked to stop (CANCELLING) and never deleted under its task, which stops
   * at its next step and ends it CANDIDATE_RUN_CANCELLED — or, if the task
   * is gone, the sweep does.
   */
  async discard(academicYearId: string, user: AuthenticatedUser): Promise<void> {
    requireSchoolId(user);
    await this.prisma.withRls(user, async (tx) => {
      await tx.scheduleCandidateRun.updateMany({
        where: { academicYearId, status: { in: ['PENDING', 'RUNNING'] } },
        data: { status: 'CANCELLING' },
      });
      await removeFinished(tx, { academicYearId });
    });
  }
}

/** The CallShape of a run's candidate at `index`: the first call is the lead, the one that probes. */
function callOf(candidate: PlannedCandidate, index: number): CallShape {
  return { variant: candidate.variant, seed: candidate.seed, lead: index === 0 };
}

/**
 * A run a DELETE or an apply set CANCELLING, ended now that its task has
 * stopped. Touches no other status. The engine deadline is cleared — the
 * task's last call returned, or it made none — unless that call timed out
 * (fail's keepEngineBusy): then the solve may run on, and the run keeps its
 * place under CANDIDATE_RUNS_MAX until it could have ended.
 */
async function markCancelled(tx: PrismaClient, runId: string, options: { keepEngineBusy?: boolean } = {}): Promise<void> {
  await tx.scheduleCandidateRun.updateMany({
    where: { id: runId, status: 'CANCELLING' },
    data: {
      status: 'FAILED',
      error: 'The run was cancelled before it finished.',
      errorCode: CANDIDATE_RUN_CANCELLED,
      errorParams: Prisma.DbNull,
      ...(options.keepEngineBusy ? {} : { engineBusyUntil: null }),
      finishedAt: new Date(),
    },
  });
}

/** Rows no engine call of theirs can still be solving for: no deadline, or one passed. */
function noCallOut(now: Date): Prisma.ScheduleCandidateRunWhereInput {
  return { OR: [{ engineBusyUntil: null }, { engineBusyUntil: { lte: now } }] };
}

/**
 * Removes the finished runs `where` names: deleted with their candidates,
 * except a run whose engine call can still be solving, whose row is its
 * place under CANDIDATE_RUNS_MAX (app.schedule_candidate_runs_active). That
 * one loses its candidates and is marked discardedAt: no overview shows it,
 * no check or apply finds it, and the sweep deletes it once its call could
 * have ended. One clock for both halves, so a row is in exactly one.
 */
async function removeFinished(tx: PrismaClient, where: Prisma.ScheduleCandidateRunWhereInput): Promise<number> {
  const now = new Date();
  const finished = { ...where, status: { in: FINISHED } };
  const { count } = await tx.scheduleCandidateRun.deleteMany({ where: { ...finished, ...noCallOut(now) } });
  const kept = await tx.scheduleCandidateRun.findMany({
    where: { ...finished, engineBusyUntil: { gt: now } },
    select: { id: true },
  });
  if (kept.length > 0) {
    const ids = kept.map((run) => run.id);
    await tx.scheduleCandidate.deleteMany({ where: { runId: { in: ids } } });
    await tx.scheduleCandidateRun.updateMany({ where: { id: { in: ids }, discardedAt: null }, data: { discardedAt: now } });
  }
  return count;
}

/** A nullable Json column's value: the blob, or SQL NULL (never the JSON literal null). */
function jsonOrDbNull(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null || value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue);
}

/** The stored metrics blob as an object, for the change log; null when there is none. */
function metricsBlobOf(value: unknown): Prisma.InputJsonObject | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Prisma.InputJsonObject;
}

/**
 * A stale refusal with what it names as params too. The problem filter
 * (http-exception.filter.ts) forwards a refusal's code and its flat params
 * and nothing else of its body, so `changed` travels as "requirements,rosters"
 * and the refusal the draft now meets beside it — what the web's staleParts
 * reads. Every other refusal passes as it is.
 */
export function withStaleParams(error: HttpException): HttpException {
  const body = error.getResponse();
  if (typeof body !== 'object' || body === null) return error;
  const shape = body as { code?: unknown; changed?: unknown; refusalCode?: unknown; params?: unknown };
  if (shape.code !== SCHEDULE_CANDIDATE_STALE || shape.params !== undefined) return error;
  const changed = Array.isArray(shape.changed) ? shape.changed.filter((part): part is string => typeof part === 'string') : [];
  const params: Record<string, string> = {
    ...(changed.length > 0 ? { changed: changed.join(',') } : {}),
    ...(typeof shape.refusalCode === 'string' ? { refusalCode: shape.refusalCode } : {}),
  };
  return new ConflictException({ ...shape, params });
}

/** P2002, or 23505 under the adapter: here, the partial unique index on the year's active run. */
function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === 'P2002') return true;
  const cause = (error.meta as { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined)
    ?.driverAdapterError?.cause;
  return cause?.originalCode === '23505';
}

function generateRunning(): ConflictException {
  return new ConflictException({
    message: 'Generera kör för läsåret just nu. Försök igen när körningen är klar.',
    code: GENERATE_RUNNING,
  });
}

function keptAnswerGone(): ConflictException {
  return new ConflictException({
    message: 'Svaret finns inte längre: det är redan skrivet, för gammalt eller kastat. Kör Generera igen.',
    code: KEPT_ANSWER_GONE,
  });
}

/** The stale refusal of a candidate, said for a kept answer: the same parts of the school that changed, and the answer thrown away. */
function keptAnswerStale(stale: HttpException): ConflictException {
  const body = stale.getResponse() as { params?: Record<string, string> };
  return new ConflictException({
    message: 'Skolan har ändrats sedan motorn svarade, så svaret passar inte längre. Det har kastats. Kör Generera igen.',
    code: KEPT_ANSWER_STALE,
    params: body.params ?? {},
  });
}

const KEPT_ANSWER_SNAPSHOT = 'Före körningens sparade svar';

function candidatesBusy(): ConflictException {
  return new ConflictException({
    message: 'Många skolor tar fram förslag just nu. Försök igen om några minuter.',
    code: CANDIDATES_BUSY,
  });
}

function bestEffortNotEnabled(): ConflictException {
  return new ConflictException({
    message: 'Skolan har inte slagit på bästa möjliga schema. Slå på det under Skolregler först.',
    code: BEST_EFFORT_NOT_ENABLED,
  });
}

function deviationsNotAccepted(count: number): ConflictException {
  return new ConflictException({
    message: 'Förslaget har avsteg från skolans regler som inte är godtagna. Läs avstegen och godta dem för att tillämpa förslaget.',
    code: SCHEDULE_CANDIDATE_DEVIATIONS_NOT_ACCEPTED,
    params: { count },
  });
}

function candidateGone(): NotFoundException {
  return new NotFoundException({
    message: 'Förslaget finns inte längre.',
    code: CANDIDATE_GONE,
  });
}

/**
 * A run as the page reads it. An active run past its lease (or its half hour)
 * is shown FAILED CANDIDATE_RUN_ABANDONED, finished when its lease ran out —
 * what the sweep will write — so a dead task never keeps a page polling.
 */
export function runViewOf(row: Omit<RunRow, 'candidates' | 'unplaced' | 'draftNotes'>, now: Date): CandidateRunView {
  const leaseEnds = row.heartbeatAt.getTime() + row.leaseSeconds * 1000;
  const abandoned =
    ACTIVE.includes(row.status) && (leaseEnds < now.getTime() || row.createdAt.getTime() < now.getTime() - RUN_MAX_AGE_MS);
  return {
    id: row.id,
    status: abandoned ? 'FAILED' : row.status,
    requested: row.requested,
    progress: row.progress,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: abandoned ? new Date(Math.min(leaseEnds, now.getTime())).toISOString() : iso(row.finishedAt),
    error: abandoned ? 'The run stopped before it finished.' : row.error,
    errorCode: abandoned ? CANDIDATE_RUN_ABANDONED : (row.errorCode ?? null),
    errorParams: abandoned ? null : scalarParams(row.errorParams),
    createdById: row.createdById ?? null,
    createdByName: null,
    appliedCandidateId: row.appliedCandidateId ?? null,
    appliedAt: iso(row.appliedAt),
    refreshOfId: row.refreshOfId ?? null,
  };
}

/**
 * Stored notes as their reader is shown them (stored-conflicts.ts), or null
 * when nothing was measured: the column is null on a candidate with no
 * timetable and on every row stored before it existed, and a hand-edited
 * value that is not a list says nothing either.
 */
function measuredNotesOf(stored: unknown, names: ReadonlyMap<string, string>): ConflictView[] | null {
  return Array.isArray(stored) ? notesViewOf(stored, names) : null;
}

function batchViewOf(
  row: RunRow,
  now: Date,
  names: ReadonlyMap<string, string>,
  deviationNames: ReadonlyMap<string, string> = names,
): CandidateBatchView {
  return {
    run: runViewOf(row, now),
    candidates: row.candidates.map((candidate) => {
      const applicable = APPLICABLE.has(candidate.solverStatus);
      return {
        id: candidate.id,
        ordinal: candidate.ordinal,
        variant: candidate.variant,
        weights: plainWeights(candidate.weights),
        solverStatus: candidate.solverStatus,
        lessonCount: applicable ? lessonCountOf(candidate.metrics) : 0,
        errorCode: candidate.errorCode ?? null,
        errorParams: scalarParams(candidate.errorParams),
        metrics: applicable ? metricsViewOf(candidate.metrics) : null,
        conflicts: conflictsViewOf(candidate.conflicts, names),
        notes: applicable ? measuredNotesOf(candidate.notes, names) : null,
        deviations: applicable ? deviationsViewOf(candidate.deviations, deviationNames) : null,
        deviationsDigest: applicable ? deviationsDigestOf(candidate.id, candidate.deviations) : null,
      };
    }),
  };
}
