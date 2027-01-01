import { randomUUID } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { AxiosError } from 'axios';
import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import { firstValueFrom, TimeoutError } from 'rxjs';
import { timeout, catchError } from 'rxjs/operators';
import type { AiEngineConfig } from '../config/configuration';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { ScheduleVersionsService } from '../calendar/schedule-versions.service';
import { retryOnceIfBusyOrConflict } from '../database/pool-wait';
import { PrismaService } from '../database/prisma.service';
import { forBigKeyWrite, ROWS_PER_LESSON } from '../database/plan-hygiene';
import { clientGone } from '../common/utils/client-gone';
import { requireSchoolId } from '../common/utils/request-context';
import { isWriteConflict } from '../common/utils/prisma-errors';
import { todayInZone } from '../common/utils/time';
import { schoolTimezone } from '../cover/cover-context';
import { firstScheduleRunning, yearHasRunningFirstSchedule } from '../first-schedule/first-schedule.running';
import { teacherHandoverRunning, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import { gradeSpanOf, loadRosters, roomNeedsOf, type RoomNeeds } from './room-eligibility';
import { EngineTimingService } from './engine-timing.service';
import {
  FALLBACK_WAIT_MS,
  clampToPath,
  closedByRoad,
  deadlineSecondsOf,
  engineCeilingParams,
  isEngineCeilingBody,
  routeOf,
  waitMsAtLeast,
  type EngineRoute,
} from './engine-timing';
import { fromNioarig, toNioarig, toNioarigSpan, type GradeNumbering } from '../common/grade-numbering';
import { dayNumberingOf, yearNumberingOf } from '../common/year-numbering';
import { answeringOrOwn, coveringGroups, lessonKindOf } from './locked-coverage';
import { besideInYear, besidePostView, lessonsBesidePost, type SharedWeeks, type WeeklyLesson } from './lessons-beside-post';
import type { BesidePostView, HandoverPostView, OtherTeacherPostView, OverPostView } from './interfaces/week-check.interface';
import { demandLeftOf, judgeDemandOf } from './post-demand';
import { generatedMastersWhere, keptMastersWhere, PRESERVED_FROM_REGENERATION } from './preserved-lessons';
import { chooseHeldLessons, type HoldChoice, type HoldLesson, type HoldPost } from './held-lessons';
import { handoverViews } from '../teacher-handover/handover-history';
import { readHandoverHistory } from '../teacher-handover/handover-history.read';
import { requirementName } from '../common/requirement-name';
import {
  lockedRowsOf,
  pinnedPlacesOf,
  pinnedRowsOf,
  blockPlacedLessonRowsOf,
  blockPlacementsKeyOf,
  placedLessonRowsOf,
  placedLessonWritesOf,
  placedMinutesOf,
  placedTaughtByPost,
  placementIdsOf,
  placementsKeyOf,
  placementsRefusalOf,
  marginCausesOf,
  withMarginCauses,
  PIN_REFUSAL_CODES,
  storedPlacementsOf,
  writtenFromPins,
  type PlacedLessonRow,
} from './placed-lessons';
import { judgedRowOf, judgePlacements, type PlacementDemand, type TooClose } from '../requirement-placements/placement-judge';
import { sharedIntoLocksOf } from '../requirement-placements/placement-board';
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { judgeBlocks, partlyLockedRefusal, type SharedLessonNamed } from './parallel-blocks';
import {
  BLOCK_MEMBERS_SHARE_TEACHER,
  BLOCK_SAME_TIMES_DIFFER,
  BLOCK_SAME_TIMES_SPLIT_LESSONS,
  BLOCK_MEMBERS_SPLIT,
  mirrorLessons,
  planMirror,
  sameTimesLinks,
  type Mirror,
  type MirrorPlan,
  type SameTimesLink,
  type SameTimesRow,
} from './same-times';
import { canonicalShape } from '../common/lesson-lengths';
import { heldByOtherTeacher, isSharedInto, lessonsByPost, overBySharing } from '../common/lesson-posts';
import {
  startLessonsOf,
  startOutcomeOf,
  type StartDropped,
  type StartedFrom,
  type StartMapping,
  type StartPost,
  type StartRequest,
} from './start-schedule';
import { nothingToStartFrom, readStartSource } from './start-sources';
import { canonicalShares, type LessonShare } from '../common/lesson-shares';
import { effectiveDistribution, hasDistributionRule, type DistributionRule } from '../common/subject-distribution';
import { minutesOf } from '../common/solver-grid';
import {
  keptByOf,
  parseDerivedKey,
  pupilKeyOf,
  pupilKeysOf,
  replacedSubjectOf,
  replacementPairs,
  replacingBySubject,
  replacingGroupsOfNamed,
} from '../common/replacing-groups';
import { lockedWeekdaySets, lockedWeekdaySetsByPeriod, type TeachingLesson, type YearSpan } from '../common/teacher-day';
import {
  lunchLocksSentence,
  periodSentence,
  weekPeriodsOfUndatedYear,
  withLockPeriodDates,
  withPeriodDates,
  yearPeriodsOf,
  type HeldWindow,
  type PeriodStretch,
  type SchoolDays,
  type YearPeriods,
} from './year-periods';
import { datedMeals, MealPartsError, type DatedMeal } from './lunch-parts';
import { exemptFromLunch } from '../calendar/lesson-exemption';
import { computeScheduledCoverage, type ScheduledLessonInput } from '../common/timplan-scheduled';
import type { PlannedGroup, PlannedRequirement, PlannedSubject } from '../common/timplan-planned';
import type { ClosedRange, YearBounds } from '../staffing/teaching-weeks';
import { readPlannedRows } from '../timplan/timplan-coverage.service';
import {
  basisInputsOf,
  basisOf,
  basisPartsOf,
  changedPartsForWrite,
  clockOf,
  dayOf,
  preservedPartOf,
  type BasisParts,
  type DraftContent,
  type MirroredRow,
} from './candidate-basis';
import {
  generateStale,
  GenerateStaleAtWrite,
  lockYearForRegeneration,
  scheduleBusy,
  scheduleCandidateStale,
  SCHEDULE_BUSY,
  SCHEDULE_CANDIDATE_BUSY,
  scheduleBusyUnnamed,
} from './regeneration-lock';
import { regenerationWriteBudgetMs } from './regeneration-write-budget';

/** A @db.Time column (midnight-anchored UTC) as minutes since midnight. */
const clockMinutes = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();

/** A hand-placed lesson's length, from its two @db.Time columns (midnight-anchored UTC). */
const lessonMinutes = (start: Date, end: Date): number => {
  const clock = (time: Date): number =>
    time instanceof Date ? time.getUTCHours() * 60 + time.getUTCMinutes() : 0;
  return clock(end) - clock(start);
};
import { readUnstaffedRequirements } from '../staffing/unstaffed-requirements';
import { enterGrundschemaWrite, isLockTimeout, publishModeOf, type PublishMode } from '../publication/publish-mode';
import { directReachUnanswered, mustAsk, readDirectReachFacts, requireDirectReachAnswered } from '../publication/direct-reach';
import { RealtimeService } from '../realtime/realtime.service';
import { STAFF_UNSTAFFED_REQUIREMENTS } from '../staffing/staffing-checks';
import { recordRead, type AccessChannel } from '../access-log/access-log';
import type { Realiser } from './suggestions';
import { DEVIATION_WORK_DAYS_HIDDEN_MESSAGE, WORK_DAYS_HIDDEN_MESSAGE, WorkDaysRefusal, isDaysBearing, withoutDays } from './work-days';
import { DEVIATION_TEACHER_DAILY_CAP } from './deviations';
import {
  dateColumnDay,
  timeColumnMinutes,
  unkeptFreeDayWishes,
  type FreeDayWish,
  type TimedLesson,
} from './free-day-wishes';
import { unkeptConsecutiveWishes, type ConsecutiveWish } from './consecutive-wishes';
import { lockedRestNotes, type LockedRestNight } from './locked-rest-notes';
import { lockedNightsShort } from '../common/teacher-times';
import { TRAVEL_TEACHERS_CODE } from './stored-conflicts';
import { holdMessage, readOtherSchoolHolds, HOLD_CODES, type OtherSchoolHold } from './other-school-holds';
import { pupilGapsOf } from './pupil-cohorts';
import {
  MAX_EDGE_SUBJECTS,
  PLACEMENT_SETTINGS_SELECT,
  limitsBuildings,
  placementModesOf,
  placementRulesOf,
  roomPlacementOf,
} from './placement-rules';
import type {
  AiEngineConflictAnalysis,
  AiEngineConflictDetail,
  AiEngineLesson,
  AiEngineScheduleRequest,
  AiEngineScheduleResponse,
  AnonymousConstraint,
  AiEngineLunch,
  AlternatingWeeks,
  AnonymousFixedLesson,
  AnonymousFrameTime,
  AnonymousLunchPlacement,
  AnonymousLunchServing,
  AnonymousRast,
  AnonymousGroup,
  AnonymousPreviousLesson,
  AnonymousRequirement,
  AnonymousRoom,
  AnonymousRoomPreference,
  AnonymousTeacherDayLimit,
  AnonymousSiteTravelTime,
  AnonymousTeacherWorkRule,
  AnonymousPupilGaps,
  AnonymousPlacementRules,
  AnonymousPlacements,
  ConstraintKind,
  DayOfWeek,
  ObjectiveWeights,
  ResourceKind,
  ScheduleRules,
  SearchOptions,
} from './interfaces/ai-engine-payload.interface';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import { rostersOfYear, type RosterBasis } from '../year-rollover/projected-rosters';
import { ENGINE_UNAVAILABLE_CODE } from './run-failure';
import { insertInPieces } from '../common/insert-pieces';

/**
 * Masking proxy between NestJS and the Python AI engine.
 *
 * ## PII stripping contract
 *
 * 1. Fetch raw scheduling data from Prisma under the caller's RLS session.
 * 2. Re-map every record to a **new anonymous UUID** — never use real DB ids
 *    for resources that could be correlated back to a person (teachers are
 *    Users, and Users is the PII table). A fresh `anonymousId` map is built
 *    per-request and discarded after the response is processed.
 * 3. Drop every text field (names, codes, reasons, notes).
 * 4. Forward the sanitized payload to the AI engine over HTTPS with a
 *    pre-shared service API key (never the caller's JWT).
 * 5. Map the AI engine's anonymous response back to real DB ids using the
 *    retained anon→real id map before persisting master lessons.
 */
// PRESERVED_FROM_REGENERATION: see preserved-lessons.ts, where the rule and its reasons are.

/** The maps an engine refusal can name something through. */
export interface AnonMaps {
  /** The cause of a placed lesson the engine may name in the way: the ramtid's minutes (placed-lessons.ts marginCausesOf). */
  marginCauses?: Map<string, AiEngineConflictDetail>;
  /**
   * The scheduled läsår's numbering. The payload states every class span in
   * NIOARIG (grade-numbering.ts), so a refusal that echoes one in `grades`
   * names it in the year's own numbering again (yearGrades). Absent is NIOARIG.
   */
  gradeNumbering?: GradeNumbering;
  /**
   * The numbering of the läsår a day falls in, for a dated årskursregel: sent
   * in NIOARIG too, and stated in its own day's läsår (dayNumberingOf), so a
   * refusal that echoes its span names it so again (yearGrades). Absent reads
   * every day as NIOARIG.
   */
  numberingOnDay?: (day: string) => GradeNumbering;
  requirementAnonMap: Map<string, string>;
  roomAnonMap: Map<string, string>;
  groupAnonMap: Map<string, string>;
  /**
   * Room types too. "No room satisfies capacity/type/years for requirement X
   * (…, required type Y, …)" names an anonymised TYPE, and leaving it out left
   * the one part of that sentence a school would actually look up untranslated.
   */
  roomTypeAnonMap: Map<string, string>;
  /** And the reservation an engine refusal names. */
  constraintAnonMap: Map<string, string>;
  /**
   * And the teacher's arbetstid one names.
   *
   * REQUIRED, not optional like `lessonAnonMap` below, although the room route
   * sends no work rules and passes an empty map. A refusal here says "this
   * teacher's lunch has nowhere to go" and can name nobody — the teacher map is
   * discarded on purpose, because no person's name may enter the stored
   * conflicts (the walk's line, which names teachers when it is read, gets
   * only the teachers' Users ids: travelTeacherIds) — so the RULE's id is the
   * only thing a school can look the refusal up by. Left optional, a route that forgot it would answer with a uuid that
   * exists in no table and nothing would report it.
   */
  workRuleAnonMap: Map<string, string>;
  /**
   * And the parallel block a refusal names (BLOCK_CANNOT_BE_PLACED and the
   * block's other sentences). Optional like `lessonAnonMap`: only the
   * generator's route sends blocks, and a route that sends none has no block
   * a refusal could name.
   */
  blockAnonMap?: Map<string, string>;
  /**
   * A post's real id -> the real id of the block it is a member of, for the link back to the week that a refusal about a
   * förläggning carries (placementIdsOf). Never sent and never reversed into text. Optional like `blockAnonMap`.
   */
  blockOfPost?: Map<string, string>;
  /**
   * And the post a deltid sentence names (TEACHER_WORK_DAYS_*): the post's
   * real id -> its anonymous one, kept and reversed like the work rule's, so
   * `limit` comes back as a row and not as a uuid in no table. Optional like
   * `blockAnonMap`, for its reason: only the generator's route sends a days
   * limit, and a route that sends none has none a refusal could name.
   */
  dayLimitAnonMap?: Map<string, string>;
  /**
   * The post's real id -> its teacher's Users id. Never reversed into text:
   * it is how a days sentence's `subjectIds` and `resourceIds` come to say
   * WHOSE post it is (work-days.ts) — which the gateway must know to show the
   * days to a reader with HR-läs and to write that read to the Läslogg, and
   * which no answer carries.
   */
  dayLimitTeacherIds?: Map<string, string>;
  /**
   * The work rule's real id -> its teacher's Users id, for the rules that set a
   * cap on a day's teaching. Never reversed into text and never sent: it is how
   * a deviation of the cap (DEVIATION_TEACHER_DAILY_CAP, deviations.ts) says
   * WHOSE cap gave way, as a server-only `subjectIds` the page names when it
   * reads, where a refusal about the same rule can only name the rule. Optional
   * like `blockAnonMap`: a route that sends no work rules has none to name.
   */
  workRuleTeacherIds?: Map<string, string>;
  /**
   * Restid i generatorn: a teacher's anonymous id -> their Users id, for the
   * one sentence that names teachers (TEACHER_TRAVEL_CANNOT_BE_KEPT). Turned
   * into the sentence's server-only `subjectIds` and never into text: the
   * view names them when read, as a free-day note's teacher is
   * (stored-conflicts.ts). Optional and empty unless the walk was sent.
   */
  travelTeacherIds?: Map<string, string>;
  /**
   * Delade lokaler och lärare: the other schools' holds sent as
   * reservations, by the id the constraint map carries for each (holdId).
   * A refusal that names one is read as the other school's (OTHER_SCHOOL_*),
   * never as a reservation of the school's own. Absent or empty for a school
   * without another school of its huvudman.
   */
  otherSchoolHolds?: Map<string, OtherSchoolHold>;
  /** Real group id -> the school's own name, the last step out of id space. */
  nameById: Map<string, string>;
  /**
   * Terminer: each period of the läsår the payload was cut into, as stretches
   * of days (year-periods.ts). A refusal counted in one period names it by
   * its index, which is all the engine has; this is what turns the index into
   * dates a school can read (withPeriodDates). Absent for a payload without
   * periods, whose refusals name none.
   */
  periods?: PeriodStretch[][];
  /**
   * Master lessons, for the room optimisation: its payload names placed
   * lessons rather than requirements, and a refusal that names one should come
   * back naming the row the school can find.
   */
  lessonAnonMap?: Map<string, string>;
}

// requirementName lives in common/requirement-name.ts (see there why), and is
// re-exported for the callers that have always imported it from here.
export { requirementName };

/*
 * ---------------------------------------------------------------------------
 * The shared steps of a regeneration (Generera and Schemaförslag, design §3–§4)
 * ---------------------------------------------------------------------------
 *
 * Generera is one fetch, one engine call and one write. A schemaförslag run is
 * one fetch, two to four engine calls whose answers are stored, and — days
 * later, perhaps — one write of the answer an administrator picked. The three
 * steps are the same code in both: prepareSchedule (the fetch, its refusals and
 * the basis), the engine call, and writeRegeneration (the guard, the deletes,
 * the creates, the sittings, the change log). What differs is passed in: the
 * weights and search of a call, and the DELETE SCOPE of a write.
 */

/** A timplanspost as a regeneration stamps its lessons from it. */
export interface RegenerationRequirementRow {
  id: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  /**
   * Delade lektioner: the row's shares as this read found them, longest
   * first. Absent on a row nobody shares. A write compares them with the
   * ones its answer was asked for (RegenerationDemand.shareKey).
   */
  shares?: LessonShare[];
}

/** What an answer must place for one timplanspost, in real ids. */
export interface RegenerationDemand {
  requirementId: string;
  lessonsPerWeek: number;
  /** A split remainder's lengths; the placed lengths must equal them. Absent when uniform. */
  lessonLengths?: number[];
  /**
   * Delade lektioner: each remaining lesson's teacher, as sent
   * (lessonTeacherIds) in real ids; the placed lessons' teachers must be
   * exactly these. Absent on every entry sent without the list.
   */
  lessonTeachers?: (string | null)[];
  /**
   * The row's shares as the fetch read them (shareKeyOf), present only on a
   * shared row: a write whose rows say otherwise — shares changed while the
   * solver ran — is answering another request.
   */
  shareKey?: string;
  /**
   * Terminer: the row's weeks as the fetch read them (weeksKeyOf) — its parity
   * and its dates, which are what the engine was told it runs in (recurrence,
   * periods) and what its lessons are stamped with when written. Present only
   * on a row that does not run every week of the läsår. A write whose row
   * says otherwise — a post moved to another term while the solver ran, or
   * dated at all — would lay the spring's lessons on hours the answer held
   * free in the autumn only, and is answering another request.
   */
  weeksKey?: string;
}

/** A placed lesson in real ids: what a candidate stores and an apply writes. */
export interface CandidateLesson {
  requirementId: string;
  roomId: string | null;
  dayOfWeek: DayOfWeek;
  /** HH:MM */
  startTime: string;
  /** HH:MM */
  endTime: string;
  /**
   * Delade lektioner: the lesson's own teacher, null for one whose teacher was
   * deleted. Only on a lesson of a post sent with lessonTeacherIds; every
   * other lesson takes its post's teachers, as it always did.
   */
  teacherId?: string | null;
}

/**
 * A placed lesson on its way to being checked: the requirement is null when
 * the engine named one this request never sent, and stays in the list so the
 * guard counts it as unmatched rather than never seeing it.
 */
interface ResolvedLesson {
  requirementId: string | null;
  roomId: string | null;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  /** See CandidateLesson.teacherId. */
  teacherId?: string | null;
}

/**
 * Delade lektioner: the posts sent with lessonTeacherIds, by anonymous id,
 * and the teachers those lists name, anonymous → real — the one part of the
 * teacher map an answer is turned back through. Not in AnonMaps, which keeps
 * no teacher map at all (see there); empty for a school that shares nothing.
 */
export interface SplitLessons {
  requirementIds: ReadonlySet<string>;
  realTeacher: ReadonlyMap<string, string>;
  /**
   * A shared post sent without the list, its lessons left all one teacher's
   * (the lead's locked, say): anonymous post → that teacher in real ids.
   * Every lesson of it is that teacher's, which the engine is not asked to say.
   */
  soleTeacher: ReadonlyMap<string, string | null>;
}

const NO_SPLIT: SplitLessons = { requirementIds: new Set(), realTeacher: new Map(), soleTeacher: new Map() };

/** The SplitLessons of a payload, through the fetch's teacher map. */
function splitLessonsOf(
  sent: readonly AnonymousRequirement[],
  teacherAnonMap: ReadonlyMap<string, string>,
  soleTeacher: ReadonlyMap<string, string | null>,
): SplitLessons {
  const split = sent.filter((requirement) => requirement.lessonTeacherIds !== undefined);
  if (split.length === 0 && soleTeacher.size === 0) return NO_SPLIT;
  const real = reversed(teacherAnonMap);
  const realTeacher = new Map<string, string>();
  for (const requirement of split) {
    for (const anon of requirement.lessonTeacherIds ?? []) {
      if (anon !== null && real.has(anon)) realTeacher.set(anon, real.get(anon)!);
    }
  }
  return { requirementIds: new Set(split.map((requirement) => requirement.id)), realTeacher, soleTeacher };
}

/**
 * A row's shares as one string, '' for none: what a write compares with its
 * demand's. Canonical first (canonicalShares), since the read's order does not
 * decide between two teacherless shares of one length, which two deleted
 * teachers leave behind: two reads of the same rows must give one key.
 */
export function shareKeyOf(shares: readonly LessonShare[] | undefined): string {
  return canonicalShares(shares ?? [])
    .map((share) => `${share.teacherId ?? '-'}:${share.lessons}x${share.minutes}`)
    .join(',');
}

/**
 * A row's weeks as one string, its parity and its dates; '' for a row of
 * every week of the läsår, as shareKeyOf is for a row nobody shares. What a
 * write compares with its demand's.
 */
export function weeksKeyOf(row: {
  recurrence?: LessonRecurrence | null;
  startDate?: Date | null;
  endDate?: Date | null;
}): string {
  const recurrence = row.recurrence ?? 'ALL_WEEKS';
  const start = dayOf(row.startDate) ?? '';
  const end = dayOf(row.endDate) ?? '';
  return recurrence === 'ALL_WEEKS' && start === '' && end === '' ? '' : `${recurrence}|${start}|${end}`;
}

/** A preserved master as the fetch reads it, minus its named pupils. */
interface PreservedLessonRow {
  id: string;
  subjectId: string;
  studentGroupId: string;
  /** The two adults and the weekday: what the free-day wishes are read against (timetableWith). */
  teacherId: string | null;
  coTeacherId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  extraGroups: { studentGroupId: string }[];
}

/**
 * Generera's answer: the engine's, with what the gateway adds to it. `startedFrom` is present only when the run was asked
 * to start from a schedule (Ett schema som start, M9), and it carries the name the school gave a saved version, which the
 * payload types keep out of the engine's sight: nothing here is ever sent to it.
 */
export interface GeneratedSchedule extends AiEngineScheduleResponse {
  startedFrom?: StartedFrom;
}

/** One of the draft's own (non-preserved) lessons: what "moved" and the draft's coverage read. */
export interface DraftLesson extends DraftContent {
  id: string;
  isParked: boolean;
}

/** The payload a fetch builds, before a request adds its weights, rules and search. */
export type PreparedPayload = Omit<AiEngineScheduleRequest, 'weights' | 'rules' | 'search' | 'relaxation'>;

/**
 * What computeScheduledCoverage needs to say what a timetable leaves
 * unplaced (timplan layer 2, the PUB_UNPLACED figure), minus the lessons whose
 * placement is the question. Group lines only: no pupils are read or carried.
 */
export interface CoverageBase {
  year: YearBounds;
  closures: ClosedRange[];
  subjects: PlannedSubject[];
  groups: PlannedGroup[];
  requirements: PlannedRequirement[];
  /** The preserved, non-parked masters, which every candidate keeps as they are. */
  preservedLessons: ScheduledLessonInput[];
  /** The draft's own lessons, parked ones flagged: the "Nuvarande" figure's other half. */
  draftLessons: ScheduledLessonInput[];
}

/** The pre-flight refused: nothing to solve, and the refusal is the answer. */
export interface PreparedRefusal {
  ready: false;
  requestId: string;
  academicYearId: string;
  /** INFEASIBLE with no lessons and the refusal realised, as triggerScheduling answers it. */
  refusal: AiEngineScheduleResponse;
  /**
   * STAFF_UNSTAFFED_REQUIREMENTS or BLOCK_PARTLY_LOCKED_SUMMARY: the
   * refusal's summary code; or one of two blocks on the same times that no
   * longer fit together (BLOCK_SAME_TIMES_DIFFER, BLOCK_SAME_TIMES_TEACHERS,
   * BLOCK_MEMBERS_SHARE_TEACHER), which also carries `error`.
   */
  refusalCode: string;
  /**
   * The 400 the engine answers a block it cannot hold with, for a refusal
   * that is one: Generera throws it once its transaction has committed, so
   * the run fails with the sentence's code and values as the engine's own
   * block refusals do. A schemaförslag reads the code and the summary.
   */
  error?: HttpException;
}

/** One fetch, ready to be solved once or several times, and written from. */
export interface PreparedSchedule {
  ready: true;
  requestId: string;
  academicYearId: string;
  schoolId: string;
  payload: PreparedPayload;
  /** The school's saved lunch rules; a request's own rules win over them (Generera only). */
  storedRules: ScheduleRules | null;
  /** The maps an engine answer and a refusal are turned back through. No teacher map: see AnonMaps. */
  anonMaps: AnonMaps;
  /**
   * A teacher's real id -> the id the payload names them by, for the teachers the payload names at all (a post's lead,
   * co-teacher or lesson teacher, a lock's teacher, a reservation's). NOT in anonMaps, for the reason AnonMaps gives:
   * no refusal is turned back through it and no sentence may name a person. It is here for the one reader that lays a
   * lead over the payload before the engine is asked (staffing-week.ts, Föreslå bemanning's week before and after),
   * which has real ids to translate and sends the engine nothing but the payload's own ids. It never leaves the gateway.
   */
  teacherAnonMap: ReadonlyMap<string, string>;
  /** Every id of the payload, real → anon (the maps the basis is turned back through). It never leaves the gateway. */
  idMaps: ReadonlyArray<ReadonlyMap<string, string>>;
  /** Every free-day wish of the school's teachers, in real ids, for Generera's notes. Never sent. */
  freeDayWishes: FreeDayWish[];
  /** The nights two locked lessons already leave short of a teacher's rest, said after the run (locked-rest-notes.ts). */
  lockedRestNights: LockedRestNight[];
  /** The posts with lessons Generera keeps and does not count (lessons-beside-post.ts), for the check before a run. Never sent. */
  besidePosts: BesidePostView[];
  /** The posts whose class gets more lessons than they give through a lesson of another class, for the check before a run. Never sent. */
  overPosts: OverPostView[];
  /** The posts a shared lesson answers while none of their teachers holds it, for the check before a run. Never sent. */
  otherTeacherPosts: OtherTeacherPostView[];
  /** The posts that change teacher after today (handover-history.ts), for the check before a run. Never sent. */
  handovers: HandoverPostView[];
  /**
   * Every limit on teaching in a row the generator was asked to try to keep
   * (the school has the switch on and the teacher's rule has both figures), in
   * real ids, for Generera's notes. Empty when the switch is off. Never sent
   * as such: the engine gets the figures on the anonymous work rules.
   */
  consecutiveWishes: ConsecutiveWish[];
  /**
   * The preserved, non-parked masters as this fetch read them, by teacher,
   * weekday and hour: the half of a candidate's timetable every candidate
   * keeps, which a schemaförslag reads the wishes against (timetableWith).
   * Generera reads its own after its delete instead (RegenerationWritten).
   */
  keptTimetable: TimedLesson[];
  /** groupId → children who eat AS this group, for the stored sittings. */
  headcountByGroup: Map<string, number>;
  /**
   * The demand sent, in real ids, and each mirrored post's beside its leader
   * post's: what an answer must place exactly once mirrorLessons has written
   * the followers' lessons.
   */
  demand: RegenerationDemand[];
  /**
   * The posts of a block on another block's times, each with the post whose
   * times it takes (same-times.ts): an answer's lessons are mirrored through
   * these before they are judged, stored or written. Empty for a school with
   * no such block.
   */
  mirrors: Mirror[];
  /** The timplansposter as this fetch read them; an apply stamps its lessons from these. */
  requirementRows: RegenerationRequirementRow[];
  /** Delade lektioner: the posts sent with their lessons' teachers (SplitLessons). */
  splitLessons: SplitLessons;
  /** sha256 hex over the six parts (candidate-basis.ts). */
  basis: string;
  basisParts: BasisParts;
  /** The non-preserved masters' ids, sorted: exactly what a regeneration deletes. Less the lessons held (Håll resten): those stay. */
  draftIds: string[];
  /**
   * The machine's own lessons the run HELD (Håll resten): kept where they stand as fixed lessons, sent to the engine as such and taken off their posts' demand, and neither in `draftIds` nor deleted
   * by the write. Sorted. Empty for every other run.
   */
  heldIds: string[];
  /**
   * How many lessons that is as the board counts them (g669b L-3): the halves of a lesson cut from a week are one. What the run says of itself (StartedFrom) counts these, and so does `released`;
   * `heldIds` is the rows.
   */
  heldLessons: number;
  /**
   * The machine's lessons Håll resten did NOT hold, by why (StartedFrom.dropped): the post is gone, its teacher or its weeks are other, it asks for fewer, or its parallel block is not complete.
   * They are in the draft, so the write replaces them. Empty for every other run.
   */
  released: StartDropped;
  /**
   * The same masters by content, less the lessons a run wrote from a
   * förläggning (fromPlacement): those are written again from the
   * förläggningar (placedRows) by every candidate, so they are kept, not moved.
   */
  draftLessons: DraftLesson[];
  /** Förlagda poster: the förläggningar as this fetch read them, which every write writes again. */
  placedRows: PlacedLessonRow[];
  /** Förlagda block: the block's förläggningar as this fetch read them, built from the rows themselves (blockPlacementsKeyOf). */
  blockPlacementsKey: string;
  /**
   * Terminer: each preserved master's weeks as this fetch read them, by its id
   * (weeksKeyOf): its parity and its dates, which are what the engine was told
   * the lock holds its hour in (recurrence, periods). Generera's write reads
   * them again and refuses when one has moved (persistMasterLessons); an apply
   * has the same from its basis, which hashes the locks' dates.
   */
  lockWeeks: Map<string, string>;
  /**
   * Klassens måltid per del av läsåret: each period's weeks as stretches of
   * days (YearPeriods.stretches), which a meal's mask is written as dates by
   * (lunch-parts.ts). Null for a school whose year is not cut into periods,
   * and then every meal is the whole läsår, as it was.
   */
  periodStretches: PeriodStretch[][] | null;
  /** Only when asked for ({ coverage: true }): it costs six more reads. */
  coverage: CoverageBase | null;
}

export type PrepareResult = PreparedSchedule | PreparedRefusal;

export interface SolveCandidateOptions {
  /** The candidate's own weights (the run's base with its variant's overrides); null for engine defaults. */
  weights?: ObjectiveWeights | null;
  search?: SearchOptions;
  /**
   * Hints in place of the fetch's own previousLessons — a refresh's old
   * candidate, through previousLessonsFrom. Absent: the draft's, as Generera.
   */
  previousLessons?: readonly AnonymousPreviousLesson[];
  /** This call's whole wait for the engine, overriding AI_ENGINE_TIMEOUT_MS. */
  timeoutMs: number;
  /**
   * Bästa möjliga schema: ask the engine to place the week with the school's
   * five shaping rules priced instead of hard (`relaxation`), and bring back
   * what gave way. Absent: the request is today's byte for byte.
   */
  bestEffort?: boolean;
}

export interface CandidateSolution {
  status: AiEngineScheduleResponse['status'];
  /** Real ids, HH:MM; empty unless OPTIMAL or FEASIBLE and accepted. */
  lessons: CandidateLesson[];
  /** Real group ids; null when the engine was not asked, which leaves the stored sittings standing. */
  lunches: AiEngineLunch[] | null;
  conflicts: AiEngineConflictAnalysis | null;
  /** The answer did not carry exactly the demand sent: the guard persist applies refused it. */
  rejected?: true;
  /**
   * Bästa möjliga schema: what gave way, realised (ids turned back into names,
   * a cap's teacher in `subjectIds`). A list, EMPTY WHEN NOTHING GAVE WAY, only
   * on a timetable the mode placed; null for a call that did not ask for the
   * mode and for an answer with no timetable (a refusal names a hard rule
   * under `conflicts`). Absent reads as null.
   */
  deviations?: AiEngineConflictDetail[] | null;
}

export interface CandidateApplyInput {
  user: AuthenticatedUser;
  /**
   * The prepare step rebuilt IN THIS TRANSACTION, after the locks, whose basis
   * the caller has already found equal to the run's. Its draftIds are the
   * delete scope and its requirement rows what the lessons are stamped from.
   */
  prepared: PreparedSchedule;
  mode: PublishMode;
  lessons: readonly CandidateLesson[];
  lunches: AiEngineLunch[] | null;
  solverStatus: string;
  /** The safety version, taken first in the same transaction ("Före schemaförslag …"). */
  snapshot: { versions: Pick<ScheduleVersionsService, 'snapshotInTransaction'>; name: string };
  /**
   * Merged into the REGENERATE entry's after: source, runId, ordinal, variant,
   * metrics. The safety version's id is added here as safetyVersionId, so a
   * later RESTORE of it is known to undo this apply (OptimizationJobsService's
   * supersededBy).
   */
  after: Prisma.InputJsonObject;
}

export interface RegenerationCounts {
  lessonsCreated: number;
  unlockedReplaced: number;
  lockedPreserved: number;
  calendarLessonsRemoved: number;
}

/**
 * What a regeneration wrote, and the timetable it leaves by teacher, weekday
 * and hour — the lessons it kept, as they stand after its delete, and the ones
 * it wrote — which Generera reads the free-day wishes and the limits on
 * teaching in a row against (unkeptFreeDayWishes, unkeptConsecutiveWishes).
 * Not logged: the counts are the REGENERATE entry.
 */
export interface RegenerationWritten extends RegenerationCounts {
  timetable: TimedLesson[];
}

export interface CandidateApplyResult extends RegenerationCounts {
  versionId: string;
  /** The timetable the write leaves (RegenerationWritten): what a kept answer's write reads the wishes it did not keep against, as Generera's own write does. */
  timetable: TimedLesson[];
}

/**
 * Which masters a regeneration replaces, said once for the master delete AND
 * the calendar sweep. Generera's is the rule itself — everything not
 * PRESERVED_FROM_REGENERATION — and an apply's is the exact ids its basis
 * saw, so a lesson that changed hands under it is never swept by a rule the
 * apply did not check.
 */
export type RegenerationScope = { kind: 'NOT_PRESERVED' } | { kind: 'IDS'; ids: readonly string[] };

/** callAiEngine's 503 when no connection was made: the engine never had the request. */
const ENGINE_UNREACHABLE = 'The AI engine could not be reached.';
/** callAiEngine's 503 for a failure before or outside the HTTP call itself. */
const ENGINE_UNAVAILABLE = 'AI engine unavailable.';
/** callAiEngine's sentence when the engine answered, and the answer says nothing a school may read. */
const ENGINE_ERROR = 'The AI engine returned an error.';

/**
 * The engine stopped waiting for its own solve (optimize.solve_ceiling_seconds)
 * and answered 503. Not a fault in the engine and not a refusal of the week: the
 * run took longer than the engine waits, so nothing came back to save, not even
 * a TIMEOUT's explanation. Its own code, so the page says that and not "the AI
 * engine returned an error", which is what three runs said on 2026-11-17. The
 * solve thread can still be running (engineMayStillBeSolving: a 503 that is not
 * "unreachable"). A schemaförslag run reads it as CANDIDATE_ENGINE_TIMEOUT
 * (engineFailureOf), as it read every engine 503 before.
 */
export const ENGINE_TIMED_OUT = 'ENGINE_TIMED_OUT';
/**
 * The API's own wait for the engine ran out before the engine answered (a call's timeout): the run says it, and
 * for how long the API waited, so that a wait set shorter than the engine needs is read off the page. It was an
 * English sentence with no code, which a Swedish page showed as it stood. The sentence is kept beside the code.
 */
export const ENGINE_WAIT_EXPIRED = 'ENGINE_WAIT_EXPIRED';
/**
 * The call never reached the engine (a refused or reset connection, an address that does not resolve): the engine
 * was down or restarted, and nothing was solved. Its own code, for the same reason; the sentence is unchanged,
 * since engineMayStillBeSolving reads it.
 */
export const ENGINE_NOT_REACHED = 'ENGINE_NOT_REACHED';
/**
 * The road between the API and the engine closed the call before the engine answered (omgång 15, the 2026-11-23
 * incident): Railway's edge closes a request that sends nothing after 300 s, and the engine sends nothing while it
 * solves. Either the road closed it (a 502 or 504 that is not the engine's, or a socket closed with no answer, near
 * the road's limit: closedByRoad), or the API's own wait ran out at the cap the road's limit puts on it. The run's
 * own code, with how long the call went on and what the road holds, because the sentence a school read before was
 * "The AI engine returned an error." with nothing to act on, and the fault is the service's road and not the
 * timetable. The engine may still be solving (engineMayStillBeSolving: a 503 that is not "unreachable"), so the sentence
 * is the one the message has never been: kept apart from ENGINE_UNREACHABLE and ENGINE_UNAVAILABLE.
 */
export const ENGINE_PATH_CLOSED = 'ENGINE_PATH_CLOSED';
const ENGINE_PATH_CLOSED_MESSAGE =
  'The connection to the AI engine was closed on the way before the engine answered. The engine may still be working.';

/**
 * The HTTP client's own timeout, as opposed to a connection that failed: axios words it "timeout of Nms exceeded",
 * with code ECONNABORTED (ETIMEDOUT when `clarifyTimeoutError` is on). A refused connection, a reset one and a
 * connect timeout of the operating system ("connect ETIMEDOUT 10.0.0.1:8000") are not this: the engine was never
 * reached, and say nothing about how long a call waited.
 */
export function isAxiosTimeout(error: AxiosError): boolean {
  return (
    error.response === undefined &&
    (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') &&
    /^timeout of \d+ms exceeded/.test(error.message)
  );
}
const ENGINE_TIMED_OUT_MESSAGE =
  'The scheduling engine did not answer within its longest wait, so no timetable was saved. It may go on working in the background for a while, so wait a few minutes before you run Generate again.';
/**
 * The same, for the engine's other routes (rooms, staffing, exams): they save
 * nothing a school is waiting for either, and Generate is not what they run again.
 * Their pages read the 503 as "the engine cannot just now" and show their own text.
 */
const ENGINE_TIMED_OUT_OTHER_MESSAGE =
  'The scheduling engine did not answer within its longest wait. It may go on working in the background for a while, so wait a few minutes before you try again.';

/**
 * Whether a failed engine call may have left the engine solving. It did when
 * the call reached the engine and ran out of time: this gateway's own timeout
 * ("did not respond in time"), or the engine's 503/504, whose wait does not
 * stop the solve thread. A call that never connected, or failed before it was
 * sent, left nothing running; neither did an engine that answered anything
 * else. A schemaförslag run keeps its call's deadline on the first kind only.
 */
export function engineMayStillBeSolving(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const status = error.getStatus();
  if (status !== HttpStatus.SERVICE_UNAVAILABLE && status !== HttpStatus.GATEWAY_TIMEOUT) return false;
  const body = error.getResponse();
  const shape = typeof body === 'object' && body !== null ? (body as { message?: unknown; code?: unknown }) : { message: body };
  if (
    shape.code === ENGINE_LACKS_CANDIDATES ||
    shape.code === ENGINE_LACKS_BEST_EFFORT ||
    shape.code === ENGINE_LACKS_PERIODS ||
    shape.code === ENGINE_LACKS_PINNED_LESSONS
  ) {
    return false;
  }
  return shape.message !== ENGINE_UNREACHABLE && shape.message !== ENGINE_UNAVAILABLE;
}

/**
 * The year's machine-owned masters: everything a regeneration replaces, by
 * PRESERVED_FROM_REGENERATION. The one statement of that rule outside the
 * write, for the candidate service's counts, so a lesson cannot be a draft
 * lesson in one place and a kept one in another.
 */
export function draftMastersWhere(academicYearId: string): Prisma.MasterLessonWhereInput {
  return { academicYearId, NOT: { OR: PRESERVED_FROM_REGENERATION } };
}

/**
 * The dated lessons a regeneration of this scope removes in DIRECT mode: from
 * `today` on, still SCHEDULED, no attendance, of the masters the scope
 * replaces. The write's own where-clause, exported so a check can count
 * exactly the rows an apply would take off the calendar (design §3,
 * futureCalendarLessons). `today` has no default: it is regenerationSweepDay's,
 * for the write and the check alike, and a default here once handed every
 * caller the UTC day.
 */
export function calendarSweepWhere(
  schoolId: string,
  scope: RegenerationScope,
  academicYearId: string,
  today: Date,
): Prisma.CalendarLessonWhereInput {
  return {
    schoolId,
    ...(scope.kind === 'IDS'
      ? { masterLessonId: { in: [...scope.ids] } }
      : { masterLesson: { is: draftMastersWhere(academicYearId) } }),
    status: 'SCHEDULED',
    date: { gte: today },
    attendanceRecords: { none: {} },
  };
}

/**
 * The first day a DIRECT regeneration sweeps, its lessons and its meals alike:
 * the SCHOOL's today. It was midnight UTC, and for the hour or two after local
 * midnight that is yesterday in Stockholm: a regeneration then took yesterday's
 * lessons that had no attendance — lessons already held, the lektionslogg
 * written for them, the minutes the timplan's genomförd tid counts — and
 * yesterday's meals with them.
 *
 * A day and not an instant, so today goes whole, its lessons already held
 * among them. reconcilableLessons (propagate-template.ts) asks by instant and
 * keeps this morning, and can: its master survives the edit, so a publish's
 * idempotency key (masterLessonId, date) still finds the row it kept. A
 * regeneration replaces the masters, and nothing finds a kept row. The DIRECT
 * publish that refills the calendar starts on the school's today
 * (defaultPublishWindow) and writes the whole day, the hours already past
 * included, so a morning kept here would stand beside the new timetable's
 * morning: each class's morning twice, once as held and once as the new
 * timetable has it, and the genomförd tid counting both. The sweep clears the
 * days the publish fills, and no part of one. What that costs, this morning's
 * lessons without attendance and their logs, the manual says (6.11). A lov's
 * purge (SchoolBreaksService) asks by instant for the opposite reason: publish
 * skips a lov's days, so nothing writes back what it keeps.
 *
 * The timezone is read in the caller's transaction by schoolTimezone, as the
 * vikarie and lektionslogg paths read it, Stockholm for a school the caller
 * cannot read (it is their own).
 */
export async function regenerationSweepDay(
  tx: PrismaClient,
  schoolId: string,
  now: Date = new Date(),
): Promise<Date> {
  return todayInZone(await schoolTimezone(tx, schoolId), now);
}

/**
 * THE QUESTION AT THE CLICK (g502 L-7). A Generera in Direkt takes the coming published lessons of the masters it replaces off the calendar (calendarSweepWhere), and families
 * see the hours go until somebody publishes again, so the school is asked first, as it is before a hand edit (direct-reach.ts). Asked here before the engine is woken: a
 * school that has not answered is told at once and not after minutes of solving. The write asks again with what it removed (writeRegeneration), for a year that changed
 * while the engine solved. Nothing is counted for a school that has answered, is in Utkast or has no publication that still holds. Håll resten is asked too, though it removes only
 * what it lets go and may let go of nothing: a school answers once, and the other way round was a no after the whole solve, with no answer kept (g742, finding 3).
 */
export async function requireDirectReachBeforeRegeneration(
  tx: PrismaClient,
  schoolId: string,
  academicYearId: string,
): Promise<void> {
  const mode = await publishModeOf(tx, schoolId);
  if (mode !== 'DIRECT') return;
  const facts = await readDirectReachFacts(tx, academicYearId);
  if (facts === null || !mustAsk(mode, facts)) return;
  const coming = await tx.calendarLesson.count({
    where: calendarSweepWhere(schoolId, { kind: 'NOT_PRESERVED' }, academicYearId, await regenerationSweepDay(tx, schoolId)),
  });
  if (coming > 0) throw directReachUnanswered(facts);
}

/**
 * A stored candidate's lessons as the engine's previousLessons, for a refresh:
 * each lesson under its requirement's anonymous id in THIS fetch. A lesson whose
 * requirement this fetch does not send (deleted since, or now wholly covered by
 * locks) has nothing to be a hint for and is left out, as the fetch leaves out a
 * draft lesson without a requirement.
 */
export function previousLessonsFrom(
  prepared: PreparedSchedule,
  lessons: readonly Pick<CandidateLesson, 'requirementId' | 'dayOfWeek' | 'startTime'>[],
): AnonymousPreviousLesson[] {
  const sent = new Set(prepared.payload.requirements.map((requirement) => requirement.id));
  return lessons.flatMap((lesson) => {
    const anonId = prepared.anonMaps.requirementAnonMap.get(lesson.requirementId);
    if (anonId === undefined || !sent.has(anonId)) return [];
    return [{ requirementId: anonId, dayOfWeek: lesson.dayOfWeek, startTime: withSeconds(lesson.startTime) }];
  });
}

/**
 * Lessons in real ids as timplan coverage counts them: subject, group and
 * window from the requirement, as the write stamps them. A lesson whose
 * requirement the fetch did not read counts nothing.
 */
export function coverageLessonsOf(
  prepared: Pick<PreparedSchedule, 'requirementRows'>,
  lessons: readonly CandidateLesson[],
): ScheduledLessonInput[] {
  const rows = new Map(prepared.requirementRows.map((row) => [row.id, row]));
  return lessons.flatMap((lesson, index) => {
    const row = rows.get(lesson.requirementId);
    if (row === undefined) return [];
    return [
      {
        id: `candidate-${index}`,
        studentGroupId: row.studentGroupId,
        subjectId: row.subjectId,
        startTime: lesson.startTime,
        endTime: lesson.endTime,
        recurrence: row.recurrence,
        startDate: dayOf(row.startDate),
        endDate: dayOf(row.endDate),
        isParked: false,
        extraGroupIds: [],
        studentIds: [],
      },
    ];
  });
}

/** Lines left UNSCHEDULED or SHORT, and the minutes a week they are short by. */
export interface UnplacedTally {
  lines: number;
  minutes: number;
}

/**
 * What a timetable of the preserved lessons plus `lessons` leaves unplaced, by
 * the rule the PUB_UNPLACED gate reads (publications.service.ts): timplan
 * layer 2's group lines UNSCHEDULED or SHORT, and Σ planned − scheduled over
 * them. `unplacedOf(base, base.draftLessons)` is the current draft's figure.
 */
export function unplacedOf(base: CoverageBase, lessons: readonly ScheduledLessonInput[]): UnplacedTally {
  const coverage = computeScheduledCoverage({
    year: base.year,
    closures: base.closures,
    subjects: base.subjects,
    groups: base.groups,
    requirements: base.requirements,
    lessons: [...base.preservedLessons, ...lessons],
    pupils: [],
    includePupils: false,
  });
  let lines = 0;
  let minutes = 0;
  for (const group of coverage.groups) {
    for (const line of group.lines) {
      if (line.status !== 'UNSCHEDULED' && line.status !== 'SHORT') continue;
      lines++;
      minutes += Math.max(0, line.plannedMinutesPerWeek - line.scheduledMinutesPerWeek);
    }
  }
  return { lines, minutes };
}

/** The guard's tally: see writeRegeneration. */
interface DemandVerdict {
  requested: number;
  placed: number;
  unmatched: number;
  offTarget: number;
}

/**
 * Whether an answer carries exactly the demand it was sent: per requirement
 * the count, and for a split one the lengths. A lesson naming a requirement
 * the demand does not hold, or one the rows no longer hold (deleted while the
 * solver ran), is unmatched — and one unmatched lesson refuses the answer even
 * when every count is right, because it is then an answer to some other
 * request. Pure, so a candidate run judges its answers by the same rule the
 * write refuses them by.
 */
function checkAgainstDemand(
  lessons: readonly ResolvedLesson[],
  demand: readonly RegenerationDemand[],
  rowIds: ReadonlySet<string>,
): DemandVerdict {
  const wanted = new Map(demand.map((entry) => [entry.requirementId, entry.lessonsPerWeek]));
  const lengths = new Map(
    demand.flatMap((entry) => (entry.lessonLengths ? [[entry.requirementId, entry.lessonLengths] as const] : [])),
  );
  const teachers = new Map(
    demand.flatMap((entry) => (entry.lessonTeachers ? [[entry.requirementId, entry.lessonTeachers] as const] : [])),
  );
  const placedBy = new Map<string, number>();
  const minutesBy = new Map<string, number[]>();
  const teachersBy = new Map<string, (string | null)[]>();
  let unmatched = 0;
  let placed = 0;
  for (const lesson of lessons) {
    const id = lesson.requirementId;
    if (id === null || !rowIds.has(id) || !wanted.has(id)) {
      unmatched++;
      continue;
    }
    placed++;
    placedBy.set(id, (placedBy.get(id) ?? 0) + 1);
    if (lengths.has(id)) {
      const list = minutesBy.get(id) ?? [];
      list.push(minutesOf(lesson.endTime) - minutesOf(lesson.startTime));
      minutesBy.set(id, list);
    }
    if (teachers.has(id)) {
      const list = teachersBy.get(id) ?? [];
      list.push(lesson.teacherId ?? null);
      teachersBy.set(id, list);
    }
  }
  // Delade lektioner: the same teachers as sent, as many lessons each.
  const sameTeachers = (sent: readonly (string | null)[], got: readonly (string | null)[]): boolean => {
    const key = (list: readonly (string | null)[]) => list.map((id) => id ?? '').sort().join(',');
    return sent.length === got.length && key(sent) === key(got);
  };
  const sameLengths = (sent: readonly number[], got: readonly number[]): boolean => {
    const a = [...sent].sort((x, y) => y - x);
    const b = [...got].sort((x, y) => y - x);
    return a.length === b.length && a.every((minutes, i) => minutes === b[i]);
  };
  const offTarget = [...wanted].filter(
    ([id, count]) =>
      (placedBy.get(id) ?? 0) !== count ||
      (lengths.has(id) && !sameLengths(lengths.get(id)!, minutesBy.get(id) ?? [])) ||
      (teachers.has(id) && !sameTeachers(teachers.get(id)!, teachersBy.get(id) ?? [])),
  ).length;
  const requested = [...wanted.values()].reduce((sum, count) => sum + count, 0);
  return { requested, placed, unmatched, offTarget };
}

/**
 * The demand sent, in real ids, and each mirrored post's beside it: the
 * lessons its leader post was sent with, which an answer places once for the
 * leader and mirrorLessons once more for each follower. Every sent entry's
 * anonymous id came out of the map, so each has a real one; the fallback can
 * only be reached by a broken map, and then names nothing an answer could
 * match, which refuses the answer.
 */
function demandOf(
  sent: readonly AnonymousRequirement[],
  realRequirement: ReadonlyMap<string, string>,
  mirrors: readonly Mirror[],
  /** SplitLessons.realTeacher: anonymous → real, for the lists sent. */
  realTeacher: ReadonlyMap<string, string> = new Map(),
  rows: readonly RegenerationRequirementRow[] = [],
): RegenerationDemand[] {
  const sharesOf = new Map(rows.flatMap((row) => (row.shares && row.shares.length > 0 ? [[row.id, row.shares] as const] : [])));
  // Terminer: each row's weeks as read, the follower's own beside its leader's.
  const weeksOf = new Map(rows.map((row) => [row.id, weeksKeyOf(row)] as const));
  const weeks = (requirementId: string) =>
    weeksOf.get(requirementId) ? { weeksKey: weeksOf.get(requirementId)! } : {};
  const demand: RegenerationDemand[] = sent.map((requirement) => {
    const requirementId = realRequirement.get(requirement.id) ?? `unsent:${requirement.id}`;
    const shares = sharesOf.get(requirementId);
    return {
      requirementId,
      lessonsPerWeek: requirement.lessonsPerWeek,
      ...(requirement.lessonLengths ? { lessonLengths: requirement.lessonLengths } : {}),
      ...(requirement.lessonTeacherIds
        ? {
            lessonTeachers: requirement.lessonTeacherIds.map((anon) =>
              anon === null ? null : (realTeacher.get(anon) ?? `unsent:${anon}`),
            ),
          }
        : {}),
      ...(shares ? { shareKey: shareKeyOf(shares) } : {}),
      ...weeks(requirementId),
    };
  });
  const byId = new Map(demand.map((entry) => [entry.requirementId, entry]));
  for (const mirror of mirrors) {
    const leader = byId.get(mirror.leaderId);
    if (!leader) continue;
    if (!mirror.lessons) {
      const { weeksKey: _leaderWeeks, ...asLeader } = leader;
      demand.push({ ...asLeader, requirementId: mirror.followerId, ...weeks(mirror.followerId) });
      continue;
    }
    // Delade lektioner: a pair with a pairing (same-times.ts). The follower is
    // written on the leader's times, so it has the leader's count and lengths,
    // but its own teachers and its own shares: the leader's list is the
    // leader's, and its shareKey is compared with the leader's row.
    const followerLeads = mirror.lessons.flatMap((lesson) =>
      lesson.followerTeacherId !== undefined ? [lesson.followerTeacherId] : [],
    );
    const followerShares = sharesOf.get(mirror.followerId);
    demand.push({
      requirementId: mirror.followerId,
      lessonsPerWeek: leader.lessonsPerWeek,
      ...(leader.lessonLengths ? { lessonLengths: leader.lessonLengths } : {}),
      ...(new Set(followerLeads).size > 1 ? { lessonTeachers: followerLeads } : {}),
      ...(followerShares ? { shareKey: shareKeyOf(followerShares) } : {}),
      ...weeks(mirror.followerId),
    });
  }
  return demand;
}

/**
 * The mirrored posts as the basis reads them: which post's times each takes,
 * and what it is written with — its group and teachers — none of which the
 * payload carries for a post it does not send.
 */
function mirroredRowsOf(
  mirrors: readonly Mirror[],
  rows: readonly RegenerationRequirementRow[],
): MirroredRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return mirrors.flatMap((mirror) => {
    const row = byId.get(mirror.followerId);
    return row
      ? [
          {
            id: row.id,
            mirrorOf: mirror.leaderId,
            subjectId: row.subjectId,
            studentGroupId: row.studentGroupId,
            teacherId: row.teacherId,
            coTeacherId: row.coTeacherId,
            // Delade lektioner: who has which of its lessons, written with it.
            ...((row.shares ?? []).length > 0
              ? { shares: canonicalShares(row.shares!).map(({ teacherId, lessons, minutes }) => ({ teacherId, lessons, minutes })) }
              : {}),
          },
        ]
      : [];
  });
}

/**
 * The engine's lessons in real ids. An unknown requirement id becomes null —
 * kept, so the guard counts it — and an unknown room no room, as persist has
 * always read it.
 */
export function resolveLessons(
  lessons: readonly AiEngineLesson[],
  requirementAnonMap: ReadonlyMap<string, string>,
  roomAnonMap: ReadonlyMap<string, string>,
  split: SplitLessons = NO_SPLIT,
): ResolvedLesson[] {
  const realRequirement = reversed(requirementAnonMap);
  const realRoom = reversed(roomAnonMap);
  const { requirementIds: splitIds, realTeacher, soleTeacher } = split;
  return lessons.map((lesson) => ({
    requirementId: realRequirement.get(lesson.requirementId) ?? null,
    roomId: lesson.roomId ? (realRoom.get(lesson.roomId) ?? null) : null,
    dayOfWeek: lesson.dayOfWeek,
    startTime: lesson.startTime,
    endTime: lesson.endTime,
    // Delade lektioner: a lesson of a post sent with its teachers carries its
    // own — null where the engine named none (that lesson's teacher was
    // deleted), and an id this request never sent as one it cannot match.
    ...(splitIds.has(lesson.requirementId)
      ? {
          teacherId:
            lesson.teacherId === undefined ? null : (realTeacher.get(lesson.teacherId) ?? `unsent:${lesson.teacherId}`),
        }
      : soleTeacher.has(lesson.requirementId)
        ? { teacherId: soleTeacher.get(lesson.requirementId)! }
        : {}),
  }));
}

/** realId → anonId, turned round. */
function reversed(map: ReadonlyMap<string, string>): Map<string, string> {
  return new Map([...map].map(([realId, anonId]) => [anonId, realId]));
}

/**
 * What a run keeps of the engine's answer until its week is written (OptimizationJobs.answer, 20270326090000): a candidate's lessons and sittings, in real ids and with no person's name, and what
 * the apply is judged against, the publish mode and the basis the answer was solved against. `basisParts` says what changed when the basis does not match.
 */
export interface KeptAnswer {
  version: 1;
  academicYearId: string;
  mode: PublishMode;
  solverStatus: string;
  /**
   * What the run's row says it generated (OptimizationJobs.lessonsGenerated): the lessons the engine placed, and not the lessons the write created, which are more where a week has
   * posts that mirror another's times or förläggningar written as the run's own locked lessons. A run written from its kept answer says the same number (g635b).
   */
  lessonsGenerated?: number;
  lessons: CandidateLesson[];
  lunches: AiEngineLunch[] | null;
  basis: string;
  basisParts: BasisParts;
  /**
   * What the run did with the schedule it was asked to start from, as a run that wrote its week stores it (OptimizationJobs.startedFrom), so a run written from its kept answer
   * says the same of its start. Only on a run that asked for one. No person in it but what the school wrote itself: the source, the name the school gave a saved version (its own text, cut to 120 characters, as the run's column keeps it), and counts (g635 F1).
   */
  startedFrom?: StartedFrom;
}

/** The lessons a candidate is stored as, and a kept answer: the guarded answer in real ids, the clocks without seconds, a shared post's own teacher where it has one. */
export function storedLessonsOfAnswer(resolved: readonly ResolvedLesson[]): CandidateLesson[] {
  return resolved.map((lesson) => ({
    requirementId: lesson.requirementId as string,
    roomId: lesson.roomId,
    dayOfWeek: lesson.dayOfWeek,
    startTime: withoutSeconds(lesson.startTime),
    endTime: withoutSeconds(lesson.endTime),
    // Only on a lesson of a shared post, so a candidate of a school that shares nothing is stored byte for byte as it always was.
    ...(lesson.teacherId !== undefined ? { teacherId: lesson.teacherId } : {}),
  }));
}

/** The engine's HH:MM:SS as the HH:MM a candidate is stored in (the solver's grid has no seconds). */
function withoutSeconds(clock: string): string {
  return /^\d{2}:\d{2}/.test(clock) ? clock.slice(0, 5) : clock;
}

/** HH:MM as the HH:MM:SS the payload's clocks carry. */
function withSeconds(clock: string): string {
  return /^\d{2}:\d{2}$/.test(clock) ? `${clock}:00` : clock;
}

/** A foreign key the write met that no longer holds (a room deleted under it, say). */
function isForeignKeyViolation(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === 'P2003') return true;
  const cause = (error.meta as { driverAdapterError?: { cause?: { originalCode?: unknown } } } | undefined)
    ?.driverAdapterError?.cause;
  return cause?.originalCode === '23503';
}

/**
 * The engine's validation refusal of exactly one top-level field as an
 * unknown one: {details: {errors: [{type: 'extra_forbidden', loc: ['body',
 * <field>]}]}}. `search` and `relaxation` are the two an older engine meets.
 */
function refusesField(body: { details?: { errors?: unknown } | null } | null, field: string): boolean {
  const errors = body?.details?.errors;
  return (
    Array.isArray(errors) &&
    errors.some((entry: unknown) => {
      const { type, loc } = (entry ?? {}) as { type?: unknown; loc?: unknown };
      return (
        type === 'extra_forbidden' &&
        Array.isArray(loc) &&
        loc.length === 2 &&
        loc[0] === 'body' &&
        loc[1] === field
      );
    })
  );
}

/** Two sorted id lists, element by element. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * What a run that HELD the machine's lessons (Håll resten) says of itself, in the shape the page reads of every start: how many lessons it held where they stood, none moved (a held lesson is a fixed
 * one), and how many the engine laid beside them. Null counts when nothing was written (a refusal, a TIMEOUT), as for a schedule started from.
 */
function heldStartedFrom(held: number, laid: number, written: boolean, released: StartDropped): StartedFrom {
  const letGo = Object.values(released).reduce((sum, count) => sum + (count ?? 0), 0);
  return {
    source: 'HOLD_REST',
    versionName: null,
    engine: 'USED',
    // What the grundschema offered of the machine's lessons, held or not: the held ones are what was given the engine.
    offered: held + letGo,
    used: held,
    held: written ? held : null,
    moved: written ? 0 : null,
    laid: written ? laid : null,
    dropped: released,
  };
}

function sortedIds(ids: readonly string[]): string[] {
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The engine refuses a request carrying `search` — it is older than the field. */
export const ENGINE_LACKS_CANDIDATES = 'ENGINE_LACKS_CANDIDATES';

/**
 * The engine refuses a request carrying `relaxation` — it is older than Bästa
 * möjliga schema, which the engine and the API reach production together but
 * not in the same second. Said as what it is, so a run asked for the mode
 * fails with a sentence a school can wait out, and never as a refusal of the
 * week: nothing was placed or proven.
 */
export const ENGINE_LACKS_BEST_EFFORT = 'ENGINE_LACKS_BEST_EFFORT';

/**
 * The engine refuses a request carrying `periods` and `periodWeeks` — it is
 * older than terminer (year-periods.ts). The gateway's release must follow the
 * engine's (docs/DEPLOYMENT.md, 19.1), so this is met only when that order is
 * broken or the engine is rolled back alone: a Generera or a schemaförslag run
 * of a school that dates a post or a preserved lesson then fails with a
 * sentence it can wait out, not with "validation failed". Never sent again
 * without the fields: a week laid without them would be the older, stricter
 * one, and the school would not be told.
 */
export const ENGINE_LACKS_PERIODS = 'ENGINE_LACKS_PERIODS';

/**
 * The engine refuses `pinnedLessons` on a requirement as a field it does not know:
 * it is older than fästa lektioner (#317), which the gateway that sends the key
 * (förläggning utan sal, 20270213090000) must follow. A refusal and not a quiet
 * second attempt without the key: sending the week again without it would lay the
 * lesson the school pinned wherever the solver liked, and nobody would be told. So
 * the run stops, nothing is written, and the school is told to try again when the
 * engine has caught up (DEPLOYMENT.md 22.1: the engine is deployed first, so this is
 * the minutes between the two).
 */
export const ENGINE_LACKS_PINNED_LESSONS = 'ENGINE_LACKS_PINNED_LESSONS';

/**
 * The engine's refusal of `pinnedLessons` as an unknown field of a requirement:
 * {type: 'extra_forbidden', loc: ['body', 'requirements', <index>, 'pinnedLessons']}.
 */
function refusesPinnedLessons(body: { details?: { errors?: unknown } | null } | null): boolean {
  const errors = body?.details?.errors;
  return (
    Array.isArray(errors) &&
    errors.some((entry: unknown) => {
      const { type, loc } = (entry ?? {}) as { type?: unknown; loc?: unknown };
      return type === 'extra_forbidden' && Array.isArray(loc) && loc[0] === 'body' && loc.length > 2 && loc[loc.length - 1] === 'pinnedLessons';
    })
  );
}

function engineLacksPinnedLessons(): HttpException {
  return new HttpException(
    {
      message:
        'Schemamotorn är äldre än API:t och kan inte hålla förlagda lektioner utan sal ännu. Försök igen om några minuter.',
      code: ENGINE_LACKS_PINNED_LESSONS,
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/**
 * The engine answered a meal per period whose masks are not a partition of
 * the year's periods (lunch-parts.ts): the gateway and the engine read the
 * year differently, and nothing is written.
 */
export const ENGINE_MEALS_INCONSISTENT = 'ENGINE_MEALS_INCONSISTENT';

/**
 * The engine's refusal of terminer's fields as unknown ones: `periodWeeks` on
 * the request, or `periods` wherever an entry carries it (a requirement, a
 * fixed lesson, a released post under `placements`), and `periodOddWeeks` beside
 * it (which periods have an odd week). An older engine names every one of them;
 * any is enough. And `lockedWeekdayPeriods` on a day limit, which an engine that
 * knows periods but not a post's days by period names alone, and `recurrence`
 * on one of its entries (the days of a post by parity), which an engine that
 * knows the days by period but not the parity names alone.
 */
function refusesPeriods(body: { details?: { errors?: unknown } | null } | null): boolean {
  const errors = body?.details?.errors;
  return (
    Array.isArray(errors) &&
    errors.some((entry: unknown) => {
      const { type, loc } = (entry ?? {}) as { type?: unknown; loc?: unknown };
      if (type !== 'extra_forbidden' || !Array.isArray(loc) || loc[0] !== 'body') return false;
      const last = loc[loc.length - 1];
      return (
        (loc.length === 2 &&
          (last === 'periodWeeks' || last === 'periodOddWeeks' || last === 'lunchPerPeriod')) ||
        (loc.length > 2 &&
          (last === 'periods' ||
            last === 'lockedWeekdayPeriods' ||
            (last === 'recurrence' && loc.includes('lockedWeekdayPeriods'))))
      );
    })
  );
}

/** Whether the rules plan a class's meal: the window and its length, which is what the engine reads as a lunch. */
export function hasLunchRule(rules: ScheduleRules | null | undefined): boolean {
  return Boolean(rules?.lunchStartTime && rules.lunchEndTime && rules.lunchMinutes);
}

function engineLacksPeriods(): HttpException {
  return new HttpException(
    {
      message:
        'Schemamotorn är äldre än API:t och kan inte planera poster med datum ännu. Försök igen om några minuter.',
      code: ENGINE_LACKS_PERIODS,
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/**
 * The engine refused `placements` as a field it does not know: it is older
 * than Förlagda poster. Never a refusal the school sees. The field only names
 * the förläggningar in a refusal — they are fixed lessons the engine has always
 * known — so callAiEngine sends the same request without it, and the week is
 * laid as it would have been; only a refusal of it cannot name them.
 */
class EngineLacksPlacements extends Error {}

/**
 * The engine refused `startLessons` as a field it does not know: it is older than Ett schema som start (M9). Never a
 * refusal the school sees as a failure: a schedule to start from is a way of laying the week, not part of what the week is,
 * so callAiEngine sends the same request without it and the run says that it did (StartedFrom.engine 'OLDER'), where a
 * school that asked to start from a schedule reads it.
 */
class EngineLacksStartLessons extends Error {}

/**
 * The engine refused `exemptFromLunch` on a lock as a field it does not know: it is older than Undantag med flit (E1b, the engine's
 * second PR), which the gateway that sends the key must follow. The API and the engine deploy within minutes of each other and not
 * atomically, so a school that has given an exemption meets it in that window (and whenever the engine alone is rolled back), and
 * without this its Generera, whole, is refused as "validation failed". The key only releases a refusal (a meal the school placed on the
 * lock, LUNCH_PLACEMENT_COLLIDES) and changes nothing else, so callAiEngine sends the same request without it: a week the exemption was
 * never needed for is laid as it would have been, and one it was needed for is refused by the engine by name, as before the exemption.
 */
class EngineLacksLunchExemption extends Error {}

/**
 * The engine's refusal of `exemptFromLunch` as an unknown field of a lock:
 * {type: 'extra_forbidden', loc: ['body', 'fixedLessons', <index>, 'exemptFromLunch']}.
 */
function refusesLunchExemption(body: { details?: { errors?: unknown } | null } | null): boolean {
  const errors = body?.details?.errors;
  return (
    Array.isArray(errors) &&
    errors.some((entry: unknown) => {
      const { type, loc } = (entry ?? {}) as { type?: unknown; loc?: unknown };
      return (
        type === 'extra_forbidden' &&
        Array.isArray(loc) &&
        loc.length === 4 &&
        loc[0] === 'body' &&
        loc[1] === 'fixedLessons' &&
        loc[3] === 'exemptFromLunch'
      );
    })
  );
}

/**
 * The engine refused `deadlineSeconds` as a field it does not know. It said it
 * could take it when its times were read, so it was rolled back since: the
 * request is sent again without it, and the times are read again.
 */
class EngineLacksDeadline extends Error {}

function engineLacksBestEffort(): HttpException {
  return new HttpException(
    {
      message:
        'Schemamotorn är äldre än API:t och kan inte ta fram bästa möjliga schema ännu. Försök igen om några minuter.',
      code: ENGINE_LACKS_BEST_EFFORT,
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/**
 * The most groupConflicts pairs the engine takes in one request
 * (OptimizeScheduleRequest.group_conflicts, max_length in
 * optimization-engine/app/schemas/schedule.py). Ersättande grupper adds pairs
 * for each derived key, and a large school's week could pass the limit; the
 * engine would then answer a nameless 422. The gateway refuses it first, by
 * name (GROUP_CONFLICTS_OVER_ENGINE_LIMIT), with nothing sent or written.
 */
export const ENGINE_GROUP_CONFLICTS_LIMIT = 5000;
export const GROUP_CONFLICTS_OVER_ENGINE_LIMIT = 'GROUP_CONFLICTS_OVER_ENGINE_LIMIT';

/** The refusal for a week whose pairs pass the engine's limit; English as in messages.py. */
export function groupConflictsRefusal(pairs: number): AiEngineConflictAnalysis {
  return {
    summary:
      `The groups that share pupils make ${pairs} pairs, more than the ${ENGINE_GROUP_CONFLICTS_LIMIT} the ` +
      'timetable engine takes in one run, so the week was not sent. Fewer groups that share pupils, or fewer ' +
      'replacing groups, bring the number down.',
    summaryCode: GROUP_CONFLICTS_OVER_ENGINE_LIMIT,
    summaryParams: { pairs, limit: ENGINE_GROUP_CONFLICTS_LIMIT },
    conflicts: [],
  };
}

/**
 * A/B-veckor: the parity a post's or a lock's times are held in, as the engine
 * is told (AnonymousRequirement.recurrence, AnonymousFixedLesson.recurrence);
 * undefined is every week, and the key is then left out.
 *
 * A LEADER POST CARRIES THE WHOLE LINK'S WEEKS (same-times.ts), `held` being
 * every post of both blocks. They all sit at the block's times, each in its
 * own weeks, and the engine holds a follower's pieces through DIFFERENT
 * leader posts: its group through the post on that group (or the one sent as
 * the class), its teacher through whichever post seats them, its room through
 * the post in its subject. Swapped halves put 7A:1's spring trä, on even
 * weeks, on the same group as its autumn textil, on odd weeks: told "odd
 * weeks" for that post, the engine handed 7A:1's even weeks at those times to
 * hemkunskap while the trä sat there (review of #221, H1), and a follower's
 * teacher seated on an odd post was held in odd weeks while teaching every
 * week. So the link keeps a parity only when every post of it has the same
 * one; anything else is every week, which is what the engine held for every
 * link before it knew weeks.
 */
export function alternatingWeeksOf(
  row: { recurrence: LessonRecurrence },
  held: readonly { recurrence: LessonRecurrence }[] = [],
): AlternatingWeeks | undefined {
  if (row.recurrence === 'ALL_WEEKS') return undefined;
  if (held.some((other) => other.recurrence !== row.recurrence)) return undefined;
  return row.recurrence;
}

@Injectable()
export class OptimizationProxyService {
  private readonly logger = new Logger(OptimizationProxyService.name);
  private readonly aiConfig: AiEngineConfig;

  /**
   * The longest a run can take, in whole seconds: how long the API waits for
   * the engine before it gives the call up (AI_ENGINE_TIMEOUT_MS). The engine
   * answers a timed-out solve after its own budget and its probe, which this
   * must exceed (docs/DEPLOYMENT.md), so it is the honest upper bound to put
   * in front of someone watching the spinner — read from the configuration the
   * wait is enforced by, not written into a sentence that outlives it.
   */
  get waitSeconds(): number {
    return Math.ceil(this.waitMsFor('optimize') / 1000);
  }

  /**
   * How long the engine says its generator may take to answer a plain request,
   * in seconds, or undefined while it has not said (an engine older than
   * GET /api/v1/timing, or one that was not up when this was asked). What a run
   * can still be solving for after the API has stopped waiting (the engine's
   * answer at its ceiling stops its wait, and the solve ends by its clock), for
   * a lease that wants it exact (M4 reads waitSeconds, which is never less).
   */
  get engineCeilingSeconds(): number | undefined {
    return this.timing?.current()?.routes.optimize?.ceilingSeconds;
  }

  /**
   * The wait of one call to `route`, in milliseconds: AI_ENGINE_TIMEOUT_MS if it
   * is set, else the engine's own ceiling for the route and a margin (the engine
   * answers first), else 120 s for an engine that has said nothing; and in every
   * case no longer than the road to the engine holds a request that sends nothing,
   * less a margin (AI_ENGINE_PATH_IDLE_LIMIT_SECONDS, engine-path.ts), so that the
   * API and the engine answer before the road closes the call without a word.
   */
  private waitMsFor(route: EngineRoute | null): number {
    const configured = this.aiConfig.timeoutMs;
    return this.timing !== undefined
      ? this.timing.waitMs(route)
      : clampToPath(configured ?? FALLBACK_WAIT_MS, this.aiConfig.pathIdleLimitSeconds);
  }

  /** `waitMsFor` before the road's limit holds it: what a call would wait on a road with none. */
  private unclampedWaitMsFor(route: EngineRoute | null): number {
    return this.timing !== undefined ? this.timing.unclampedWaitMs(route) : (this.aiConfig.timeoutMs ?? FALLBACK_WAIT_MS);
  }

  /**
   * The run's error when the road ended the call (ENGINE_PATH_CLOSED), saying how long the call went on, what the
   * road holds, and what the engine says it can need when it has said. Logged once, here, with the same figures: the
   * log is where whoever runs the service reads which of the two ways out (DEPLOYMENT.md 5.3) is theirs.
   */
  private pathClosed(
    elapsedMs: number,
    pathLimitSeconds: number,
    engineCeilingSeconds: number | undefined,
    endedBy: 'WAIT' | 'ROAD',
  ): ServiceUnavailableException {
    const elapsedSeconds = Math.round(elapsedMs / 1000);
    // Two ways in, and the log says which (g421 L-2): the API's own wait ran out at the cap the road's limit puts on it, a little under the road's own (clampToPath), so that this service answers first; or an
    // answer that is the road's came back near the road's limit (closedByRoad: an edge 502 or 504, or a socket closed with nothing on it). The first is not the road closing a call, and the second is.
    const how =
      endedBy === 'WAIT'
        ? `The wait for the AI engine at ${this.aiConfig.baseUrl} ended after ${elapsedSeconds} s without an answer, at the service's own limit, which is held a little under what the road to it allows `
        : `The road to the AI engine at ${this.aiConfig.baseUrl} closed a call after ${elapsedSeconds} s without an answer `;
    this.logger.error(
      how +
        `(it holds a silent request for ${pathLimitSeconds} s: AI_ENGINE_PATH_IDLE_LIMIT_SECONDS). The engine may still be working. ` +
        `Let the API reach it over the private network (docs/DEPLOYMENT.md 5.3), or lower SOLVER_MAX_TIME_SECONDS.`,
    );
    return new ServiceUnavailableException({
      message: ENGINE_PATH_CLOSED_MESSAGE,
      code: ENGINE_PATH_CLOSED,
      params: {
        elapsedSeconds,
        pathLimitSeconds,
        ...(engineCeilingSeconds !== undefined ? { engineCeilingSeconds: Math.round(engineCeilingSeconds) } : {}),
      },
    });
  }

  /**
   * The wait of a caller that has a floor of its own, for a route: the floor, or what the engine says
   * the route needs and a margin if that is more (the exam planner's 90 s, when the exam budget is
   * raised past what 90 s holds).
   */
  waitMsAtLeast(path: string, floorMs: number): number {
    return waitMsAtLeast(routeOf(path), this.timing?.current() ?? null, floorMs);
  }

  /** The engine's times as it last said them, for a schemaförslag call's wait; undefined before it has. */
  engineTimes(): { probeSeconds: number; headroomSeconds: number } | undefined {
    return this.timing?.candidateTimes();
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly http: HttpService,
    private readonly configService: ConfigService,
    /**
     * Förlagda poster: the hand edit's clash rule, which a förläggning is
     * judged by at every Generera (placement-judge.ts). REQUIRED of Nest, so
     * no @Optional(): a graph that cannot give it fails at boot, where a
     * missing one used to be injected as nothing and failed the first Generera
     * of a school with a förläggning with a 500 (review of #293, HÖG-1, an
     * import cycle that decorated this parameter with `undefined`; see
     * common/requirement-name.ts and optimization-module.di.spec.ts). Optional
     * in the signature only for the callers that build this service by hand
     * for a route that never meets a förläggning (the room and staffing
     * proposals, the specs, the probes); a fetch that finds one without it is
     * refused loudly rather than sent unjudged.
     */
    private readonly masters?: MasterLessonsService,
    /**
     * The engine's times, read from the engine (M1, Tidskedjan): the wait of every
     * call, and whether the engine can be sent a deadline. REQUIRED of Nest, so no
     * @Optional(), like `masters`; optional in the signature only for the callers
     * that build this service by hand (the specs, the probes), which then wait by
     * AI_ENGINE_TIMEOUT_MS, or 120 s, as the gateway always did.
     */
    private readonly timing?: EngineTimingService,
    /**
     * Tells the staff room that the master timetable changed, after a run has written it (E9, g465 L-4). REQUIRED of Nest, like `masters` and `timing`;
     * optional in the signature only for the callers that build this service by hand (the specs, the probes), whose run then tells nobody.
     */
    private readonly realtime?: RealtimeService,
  ) {
    this.aiConfig = this.configService.getOrThrow<AiEngineConfig>('aiEngine');
  }

  async triggerScheduling(
    academicYearId: string,
    user: AuthenticatedUser,
    weights?: ObjectiveWeights | null,
    rules?: ScheduleRules | null,
    startFrom?: StartRequest | null,
    /** The run's row, when it keeps the engine's answer until the week is written (keepAnswer). A caller with no row of its own (a probe, a script) passes none. */
    keep?: { jobId: string },
  ): Promise<GeneratedSchedule> {
    const requestId = randomUUID();

    this.logger.log(
      `Optimization requested [requestId=${requestId}, academicYearId=${academicYearId}]`,
    );

    // Step 1: Fetch raw data under the authenticated user's RLS session —
    // prepareSchedule, the step a schemaförslag run shares. The staffing
    // pre-flight and the block judgement run in it, in the same transaction:
    // a school whose policy refuses to generate around a teacherless row, or
    // a block whose lessons are partly locked, is answered before the engine
    // is woken, and nothing is written — see unstaffedRefusal and judgeBlocks.
    // Håll resten: the machine's own lessons are held as fixed lessons by the fetch itself (prepareSchedule, holdGenerated), and not as a start.
    const holding = startFrom?.source === 'HOLD_REST';
    const prepared = await this.prisma.withRls(user, (tx) =>
      this.prepareSchedule(tx, academicYearId, user, { requestId, ...(holding ? { holdGenerated: true } : {}) }),
    );
    if (!prepared.ready) {
      if (prepared.error) {
        this.logger.warn(
          `Optimization refused before the engine: two blocks on the same times no longer fit together (${prepared.refusalCode}) [requestId=${requestId}, academicYearId=${academicYearId}]`,
        );
        throw prepared.error;
      }
      if (prepared.refusalCode === STAFF_UNSTAFFED_REQUIREMENTS) {
        this.logger.warn(
          `Optimization refused before the engine: ${prepared.refusal.conflicts?.summaryParams?.count ?? 0} requirement(s) without a teacher [requestId=${requestId}, academicYearId=${academicYearId}]`,
        );
      } else {
        this.logger.warn(
          `Optimization refused before the engine: ${prepared.refusal.conflicts?.conflicts.length ?? 0} block(s) partly locked [requestId=${requestId}, academicYearId=${academicYearId}]`,
        );
      }
      return prepared.refusal;
    }
    const { anonMaps } = prepared;
    // Nothing to hold (the grundschema has no lesson of the machine's, or every one is locked or laid by hand) is a week laid from the start, which is what Håll resten comes to then: the run is not
    // refused, and says that it held none (heldStartedFrom). The school stands there with an empty grundschema, and a "no" would be to the one who asked for the way that exists.

    // The school's saved lunch rules, unless this caller brought their own.
    // Body-wins rather than merge-per-field: two half-specified rule sets
    // silently combining into a third nobody wrote is worse than either.
    const effectiveRules = rules ?? prepared.storedRules;

    // Ett schema som start (M9): the schedule the school chose, read and given to the engine as where the week starts. A
    // week with nothing to lay (every post locked) has nothing to start, and the engine is not asked for it either.
    const start =
      startFrom && !holding && prepared.payload.requirements.length > 0
        ? await this.startPlanOf(academicYearId, user, prepared, startFrom, requestId)
        : null;

    const payload: AiEngineScheduleRequest = {
      ...prepared.payload,
      ...(weights ? { weights } : {}),
      ...(effectiveRules ? { rules: effectiveRules } : {}),
      ...(start?.mapping ? { startLessons: start.mapping.entries } : {}),
    };

    // Step 2: Call the AI engine with the stripped payload. When every
    // requirement is already covered by locked lessons there is nothing left
    // to solve — skip the engine and just clean up unlocked leftovers.
    const fellBack: { startLessons?: boolean } = {};
    const response: AiEngineScheduleResponse =
      payload.requirements.length > 0
        ? await this.callAiEngine<AiEngineScheduleResponse>('/v1/schedule', payload, anonMaps, { fellBack })
        : { requestId, status: 'FEASIBLE', lessons: [], conflicts: null };

    // The sittings, with real group ids, computed once: they are both written
    // below and returned to the caller. Null when the engine was not asked.
    const realisedLunches = this.realiseLunches(response, anonMaps.groupAnonMap);
    if (realisedLunches === null) {
      this.logger.warn(
        `Engine skipped (every requirement is hand-placed); the previous run's sittings stand [academicYearId=${academicYearId}].`,
      );
    }

    // The answer is kept before the write that can fail (keepAnswer).
    // With what the run did with its start, as its write would have stored it (startedFromOf, the week written): a run written from the kept answer says the same (g635 F1).
    // Not for a run that held lessons: the kept answer is written by the apply of a schemaförslag, whose fetch holds nothing, so the lessons this run held would be in its draft and go (and its basis
    // would not match the one the answer was solved against). Such a run that ends before its write ends without an answer to write, and is run again. A run that held none is any run from the start.
    if (keep && prepared.heldIds.length === 0) {
      const startedFrom = start ? this.startedFromOf(start, response, true, fellBack.startLessons === true) : null;
      await this.keepAnswer(user, keep.jobId, prepared, response, anonMaps, realisedLunches, startedFrom);
    }

    // Step 3: Persist the master-lesson output, translating anon ids back.
    // The demand rides along as what the response is checked against before
    // anything is deleted, the mirrors as the posts written at their leader
    // posts' times, and the draft's ids as what the fetch saw — see
    // persistMasterLessons.
    let written: TimedLesson[] | null;
    try {
      // The write is one transaction, and the engine's answer, minutes of it, is lost if the pool has no connection
      // for that transaction within its wait: a refusal that never started it is tried once more (pool-wait.ts).
      written = await retryOnceIfBusyOrConflict(
        () =>
          this.prisma.withRls(
            user,
            async (tx) => {
              const timetable = await this.persistMasterLessons(
                tx,
                academicYearId,
                user,
                response,
                prepared.demand,
                prepared.mirrors,
                anonMaps.requirementAnonMap,
                anonMaps.roomAnonMap,
                realisedLunches,
                prepared.headcountByGroup,
                prepared.draftIds,
                prepared.basisParts,
                prepared.splitLessons,
                prepared.placedRows,
                prepared.lockWeeks,
                prepared.periodStretches,
                prepared.blockPlacementsKey,
                prepared.heldIds,
              );
              // The answer that was kept goes with the write that has used it, in the same transaction: a write that rolls back leaves it.
              if (keep) await this.clearKeptAnswer(tx, keep.jobId);
              return timetable;
            },
            // The write's time grows with the school (every published row of a lesson it deletes is recorded in Utkast): 15 s for a small one, and from the number of lessons for a big one.
            { timeoutMs: regenerationWriteBudgetMs(prepared.draftIds.length) },
          ),
        () =>
          this.logger.warn(
            `The write after the engine found no database connection in time, or was ended by a concurrent writer (deadlock); trying it once more [requestId=${requestId}, academicYearId=${academicYearId}]`,
          ),
      );
    } catch (error) {
      // The write's own read of the school read a post's days (HR data) and
      // then refused, which rolled the transaction back and the Läslogg row
      // with it. The read happened, so it is logged in a transaction of its own.
      if (error instanceof GenerateStaleAtWrite) await this.logRolledBackReads(user, error.employmentReads);
      // The 5 s of lockYearForRegeneration hold to the COMMIT too (the rule against a double booking, ML409, takes the year's lesson lock there): the catch inside persistMasterLessons
      // never sees a 55P03 from the commit. 409 SCHEDULE_BUSY with nothing written, as the other writers of the year answer it (U18, g748).
      if (isLockTimeout(error)) throw scheduleBusyUnnamed();
      throw error;
    }

    this.logger.log(
      `Optimization complete [requestId=${requestId}, status=${response.status}, ` +
        `lessons=${response.lessons.length}, lunches=${response.lunches?.length ?? 0}]`,
    );
    // A run that wrote the week has changed the master timetable under everyone who has it open (E9, g465 L-4): they are told, after the write has
    // committed, and read the year again (the event names no lesson, since a run replaces them all). One that wrote nothing left it as it was.
    if (written !== null) await this.announceWritten(user, academicYearId);

    // The sittings and the refusal leave this method carrying REAL ids and
    // the school's own names. Everything the engine sees is anonymised, so a
    // caller handed the raw reply would get uuids that exist in no table.
    //
    // And the free-day wishes and the limits on teaching in a row the
    // timetable just written does not keep, read off the timetable persist
    // left: what it wrote and what it kept, as they stood when it wrote — see
    // unkeptFreeDayWishes and unkeptConsecutiveWishes. None when nothing was
    // written: a refused week keeps last week's timetable, and the wishes it
    // broke were said when it was made.
    return {
      ...response,
      lunches: realisedLunches ?? [],
      conflicts: this.realiseConflicts(response.conflicts, anonMaps),
      notes:
        written === null
          ? []
          : [
              ...unkeptFreeDayWishes(prepared.freeDayWishes, written),
              ...unkeptConsecutiveWishes(prepared.consecutiveWishes, written),
              ...lockedRestNotes(prepared.lockedRestNights),
            ],
      ...(start
        ? { startedFrom: this.startedFromOf(start, response, written !== null, fellBack.startLessons === true) }
        : holding
          ? { startedFrom: heldStartedFrom(prepared.heldLessons, response.lessons.length, written !== null, prepared.released) }
          : {}),
    };
  }

  /**
   * Tells the staff room that a run has written the master timetable. In DRAFT mode the grundschema is the draft and only the administrators are told (as
   * every writer of it does), otherwise everyone who reads it. Best effort and after the commit: a failure here is logged and never fails a run that has
   * written the week. The mode is read in a transaction of its own, so that the run's own transaction keeps the statements it has. A mode that cannot be
   * read (a pool with no connection in time, which is when a run has just spent minutes on the engine) is told to everyone, as a restore's is
   * (ScheduleVersionAnnouncer): a client that is told too much reads the year and finds what it had, and one that is told nothing keeps the old week.
   */
  private async announceWritten(user: AuthenticatedUser, academicYearId: string): Promise<void> {
    if (!this.realtime || !user.schoolId) return;
    let draft = false;
    try {
      const settings = await this.prisma.queryWithRls(user, (db) => db.publicationSettings.findUnique({ where: { schoolId: user.schoolId! }, select: { publishMode: true } }));
      draft = settings?.publishMode === 'DRAFT';
    } catch (error) {
      this.logger.warn(`The publish mode was not read to tell the staff room that a run wrote the timetable; everyone is told [academicYearId=${academicYearId}]: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.realtime.notifyMasterTimetableChanged(user.schoolId, draft ? { draft: true } : {});
  }

  /**
   * The schedule a run was asked to start from, read and mapped to the posts of this week, or a plan that says the engine
   * is too old to be given one. Throws, with the engine not woken and nothing written, when the schedule has no lesson that
   * belongs to a post of the week: a week laid from nothing is not what the school asked for.
   *
   * An engine that SAID it cannot take the field (its capabilities, GET /api/v1/timing) is not sent it and the schedule is
   * not read; one that said nothing is sent it, and answers with its own 422 if it is older (EngineLacksStartLessons).
   */
  private async startPlanOf(
    academicYearId: string,
    user: AuthenticatedUser,
    prepared: PreparedSchedule,
    request: StartRequest,
    requestId: string,
  ): Promise<{ request: StartRequest; mapping: StartMapping | null; versionName: string | null }> {
    await this.timing?.ensure();
    if (this.timing?.startLessonsCapability() === 'NO') {
      this.logger.warn(
        `AI engine at ${this.aiConfig.baseUrl} does not list startLessons; the week is laid without a start [requestId=${requestId}, academicYearId=${academicYearId}]`,
      );
      return { request, mapping: null, versionName: null };
    }
    const read = await this.prisma.withRls(user, (tx) =>
      readStartSource(tx, academicYearId, request, prepared.draftLessons),
    );
    const posts: StartPost[] = prepared.requirementRows.map((row) => ({
      id: row.id,
      subjectId: row.subjectId,
      studentGroupId: row.studentGroupId,
      recurrence: row.recurrence,
      startDate: dayOf(row.startDate),
      endDate: dayOf(row.endDate),
    }));
    const mapping = startLessonsOf(
      posts,
      prepared.anonMaps.requirementAnonMap,
      prepared.payload.requirements,
      read.lessons,
      read.already,
    );
    if (mapping.entries.length === 0) {
      this.logger.warn(
        `Optimization refused before the engine: the schedule to start from (${request.source}) has no lesson that belongs to a post of the week [requestId=${requestId}, academicYearId=${academicYearId}]`,
      );
      throw nothingToStartFrom(request.source, mapping);
    }
    return { request, mapping, versionName: read.versionName };
  }

  /** What the run stores and the page says of its start: the answer's lessons set against the entries. */
  private startedFromOf(
    start: { request: StartRequest; mapping: StartMapping | null; versionName: string | null },
    response: AiEngineScheduleResponse,
    written: boolean,
    engineRefused: boolean,
  ): StartedFrom {
    const used = start.mapping?.entries.length ?? 0;
    // Laid from nothing: the engine said it cannot take the field, or took it back with its 422.
    const older = start.mapping === null || engineRefused;
    const outcome =
      !older && written && start.mapping !== null ? startOutcomeOf(start.mapping.entries, response.lessons) : null;
    return {
      source: start.request.source,
      versionName: start.versionName,
      engine: older ? 'OLDER' : 'USED',
      offered: start.mapping?.offered ?? 0,
      used: older ? 0 : used,
      held: outcome?.held ?? null,
      moved: outcome?.moved ?? null,
      laid: outcome?.laid ?? null,
      dropped: start.mapping?.dropped ?? {},
    };
  }


  /**
   * Håll resten: which of the machine's own lessons the run holds (held-lessons.ts). Read in the transaction of the fetch, from the lessons Generera would replace, the ones it keeps (which
   * answer their posts first) and the posts as they stand now. `keyOf` is each candidate's group and subject, for the fetch's block judgement to name the posts a block is made of.
   */
  private async chooseHeld(tx: PrismaClient, academicYearId: string): Promise<HoldChoice & { keyOf: Map<string, string> }> {
    const select = {
      id: true,
      studentGroupId: true,
      subjectId: true,
      teacherId: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      recurrence: true,
      startDate: true,
      endDate: true,
    } as const;
    const [candidates, byHand, requirements] = await Promise.all([
      tx.masterLesson.findMany({ where: generatedMastersWhere(academicYearId), select }),
      // Only the school's own lessons can have a second class (preserved-lessons.ts), which a lesson of the machine's never has.
      tx.masterLesson.findMany({ where: keptMastersWhere(academicYearId), select: { ...select, extraGroups: { select: { studentGroupId: true } } } }),
      tx.teachingRequirement.findMany({
        where: { academicYearId },
        select: {
          id: true,
          studentGroupId: true,
          subjectId: true,
          teacherId: true,
          coTeacherId: true,
          // Överlämningen: a half before its date counts as the successor's place (handover-history.ts).
          _count: { select: { handoverPosts: true } },
          lessonsPerWeek: true,
          minutesPerLesson: true,
          lessonLengths: true,
          shares: { select: { teacherId: true, lessons: true, minutes: true } },
          recurrence: true,
          startDate: true,
          endDate: true,
        },
      }),
    ]);
    const lessonOf = (row: (typeof candidates)[number] & { extraGroups?: { studentGroupId: string }[] }): HoldLesson => ({
      id: row.id,
      ...(row.extraGroups && row.extraGroups.length > 0 ? { extraGroups: row.extraGroups } : {}),
      studentGroupId: row.studentGroupId,
      subjectId: row.subjectId,
      teacherId: row.teacherId ?? null,
      dayOfWeek: row.dayOfWeek,
      startMinutes: timeColumnMinutes(row.startTime),
      minutes: lessonMinutes(row.startTime, row.endTime),
      recurrence: row.recurrence,
      startDate: row.startDate,
      endDate: row.endDate,
    });
    const posts: HoldPost[] = requirements.map((row) => ({
      studentGroupId: row.studentGroupId,
      subjectId: row.subjectId,
      teacherId: row.teacherId ?? null,
      lessonsPerWeek: row.lessonsPerWeek,
      minutesPerLesson: row.minutesPerLesson,
      lessonLengths: row.lessonLengths,
      shares: row.shares,
      recurrence: row.recurrence,
      startDate: row.startDate,
      endDate: row.endDate,
    }));
    const history = await readHandoverHistory(tx, requirements);
    const choice = chooseHeldLessons(
      candidates.map((row) => history.seenAsNow(lessonOf(row))),
      byHand.map(lessonOf),
      posts,
      (lesson, studentGroupId) => history.seenAsNow(lesson, studentGroupId),
    );
    return { ...choice, keyOf: new Map(candidates.map((row) => [row.id, `${row.studentGroupId}:${row.subjectId}`])) };
  }

  /**
   * THE FETCH OF A REGENERATION, shared by Generera and a schemaförslag run
   * (and rebuilt by the apply, and by its staleness check): the year's
   * rosters, the staffing pre-flight, the anonymised payload, the block
   * judgement, the draft's own lessons and the basis over all of it, in the
   * caller's transaction.
   *
   * A refusal comes back as one ({ ready: false }), realised exactly as
   * triggerScheduling has always answered it, so a candidate run and an apply
   * read the same code the job row stores.
   *
   * `coverage: true` adds the timplan rows the "unplaced" figure needs; only a
   * candidate run asks, since it is six more reads. `employmentReads` collects
   * the Users ids of the posts the fetch read, for a caller that may roll its
   * transaction (and the Läslogg row the read wrote) back.
   */
  async prepareSchedule(
    tx: PrismaClient,
    academicYearId: string,
    user: AuthenticatedUser,
    options: {
      requestId?: string;
      coverage?: boolean;
      employmentReads?: string[];
      /**
       * Build the week although posts have no teacher and the school's policy refuses to generate then
       * (StaffingPolicy.unstaffedGeneration REFUSE). For a reader that asks what the week would be with a teacher on
       * them (Föreslå bemanning's week before and after): its question is about those very posts. Never set by a run.
       */
      skipUnstaffedRefusal?: boolean;
      /**
       * Master lessons the engine is told to keep exactly where they stand although Generera would replace them (E7b, Fråga motorn): the lessons of the week that stand and
       * that the question cannot hold as a pin of their post (posts with a teacher for each lesson, posts with the school's own pins, lessons the week has no post or no place
       * for). They are sent as fixed lessons and taken off their posts' demand as any kept lesson is. Never set by a run of Generera.
       * Lägg ett första schema's engine step (M15 B) keeps every lesson that stands by it.
       */
      alsoKeepLessonIds?: readonly string[];
      /**
       * Håll resten (Generera): the lessons Generera would replace (the machine's own, unlocked, not parked and not written from a förläggning: `generatedMastersWhere`) are KEPT as
       * hand-made ones are: sent as fixed lessons, taken off their posts' demand, and left out of the draft, so that the write replaces only what the engine lays now. Read in this
       * transaction, so that the set the fetch holds is the set the write checks again.
       */
      holdGenerated?: boolean;
    } = {},
  ): Promise<PrepareResult> {
    const requestId = options.requestId ?? randomUUID();
    // Whose classes these are: for a rolled year not yet activated, the
    // pupils its activation would place (projected-rosters.ts), so next
    // year's timetable can be generated in spring. A year two steps ahead
    // is still refused there (ROLLOVER_NOT_ACTIVATED, R6): walking straight
    // through an unactivated year is not what activating it does.
    const rosterBasis = await rostersOfYear(tx, user, academicYearId);
    const schoolId = requireSchoolId(user);
    const unstaffed = options.skipUnstaffedRefusal
      ? null
      : await this.unstaffedRefusal(tx, academicYearId, schoolId, requestId);
    if (unstaffed) {
      return {
        ready: false,
        requestId,
        academicYearId,
        refusal: unstaffed,
        refusalCode: unstaffed.conflicts?.summaryCode ?? STAFF_UNSTAFFED_REQUIREMENTS,
      };
    }
    // Håll resten: the machine's lessons that still answer their post (held-lessons.ts). The others are let go, and are in the draft the write replaces.
    const choice = options.holdGenerated === true ? await this.chooseHeld(tx, academicYearId) : null;
    let heldIds = choice ? sortedIds(choice.held) : [];
    // Counted by lesson as the board shows it, not by row: the halves of a lesson cut from a week are one (g669b L-3).
    let heldLessons = choice?.heldLessons ?? [];
    const released: StartDropped = { ...(choice?.releasedLessons ?? {}) };
    const fetchHolding = (held: readonly string[]) =>
      this.fetchAndAnonymize(
        tx,
        academicYearId,
        schoolId,
        rosterBasis,
        user.channel,
        options.employmentReads,
        held.length > 0 ? [...(options.alsoKeepLessonIds ?? []), ...held] : options.alsoKeepLessonIds,
      );
    let data = await fetchHolding(heldIds);
    // A parallel block is held whole or not at all (the review of #669, M1). A block that is not complete (a member asks for a lesson more, or one is missing) with lessons of the machine's held
    // in it would be refused as partly locked, which is a refusal for what the school locked; these are the machine's own. They are let go, and the engine lays the whole block as it does for
    // Årets grundschema som det är. A block that is partly locked by the school's own lessons is refused still: the fetch says so, and the school unlocks or locks them.
    // Read again until no block that holds the machine's lessons is partial: letting a block go can leave the block on its times (sameTimesAsBlockId) all placed beside it, which the next read
    // says as a pair locked apart (judgeBlocks names only the partly locked block when one of the two is, and its pair when neither is), so that block's lessons go too. Two blocks make one
    // pair, so the third read finds none; the bound is for what the judgement may one day find, and a read that lets nothing more go ends the loop.
    for (let round = 0; round < 3 && heldIds.length > 0 && data.partialBlockKeys.length > 0; round += 1) {
      const partial = new Set(data.partialBlockKeys);
      const keyOfHeld = choice!.keyOf;
      const stay = heldIds.filter((id) => !partial.has(keyOfHeld.get(id) ?? ''));
      if (stay.length === heldIds.length) break;
      // The halves of a lesson share a post, so a lesson stays or goes whole.
      const stayLessons = heldLessons.filter((lesson) => !partial.has(keyOfHeld.get(lesson[0]!) ?? ''));
      released['BLOCK_OPEN'] = (released['BLOCK_OPEN'] ?? 0) + heldLessons.length - stayLessons.length;
      heldIds = stay;
      heldLessons = stayLessons;
      data = await fetchHolding(heldIds);
    }
    const anonMaps: AnonMaps = {
      // The numberings a refusal's årskurser are named back in (yearGrades).
      gradeNumbering: data.gradeNumbering,
      numberingOnDay: data.numberingOnDay,
      requirementAnonMap: data.requirementAnonMap,
      roomAnonMap: data.roomAnonMap,
      groupAnonMap: data.groupAnonMap,
      roomTypeAnonMap: data.roomTypeAnonMap,
      constraintAnonMap: data.constraintAnonMap,
      workRuleAnonMap: data.workRuleAnonMap,
      blockAnonMap: data.blockAnonMap,
      blockOfPost: data.blockOfPost,
      dayLimitAnonMap: data.dayLimitAnonMap,
      dayLimitTeacherIds: data.dayLimitTeacherIds,
      workRuleTeacherIds: data.workRuleTeacherIds,
      // Only when the walk was sent: no other sentence names a teacher.
      travelTeacherIds:
        data.siteTravelTimes.length > 0 ? reversed(data.teacherAnonMap) : new Map<string, string>(),
      otherSchoolHolds: data.otherSchoolHolds,
      nameById: data.nameById,
      ...(data.yearPeriods ? { periods: data.yearPeriods.stretches } : {}),
      ...(data.marginCauses.size > 0 ? { marginCauses: data.marginCauses } : {}),
    };

    // A block whose lessons are partly locked is refused here, by name, for
    // the reason unstaffedRefusal gives for its own: the engine is not woken,
    // nothing is written, and the grundschema stands. See judgeBlocks.
    if (data.blockRefusal) {
      return {
        ready: false,
        requestId,
        academicYearId,
        refusal: {
          requestId,
          status: 'INFEASIBLE',
          lessons: [],
          lunches: [],
          conflicts: this.realiseConflicts(data.blockRefusal, anonMaps),
        },
        refusalCode: data.blockRefusal.summaryCode,
      };
    }
    // A förläggning that can no longer stand where it is placed: refused here
    // by name, as a partly locked block is, nothing sent or written.
    if (data.placementsRefusal) {
      return {
        ready: false,
        requestId,
        academicYearId,
        refusal: {
          requestId,
          status: 'INFEASIBLE',
          lessons: [],
          lunches: [],
          conflicts: this.realiseConflicts(data.placementsRefusal, anonMaps),
        },
        refusalCode: data.placementsRefusal.summaryCode,
      };
    }
    // More pairs than the engine takes: refused here by name, as above, so a
    // large school meets a sentence and not the engine's nameless 422.
    if (data.pairsRefusal) {
      return {
        ready: false,
        requestId,
        academicYearId,
        refusal: {
          requestId,
          status: 'INFEASIBLE',
          lessons: [],
          lunches: [],
          conflicts: this.realiseConflicts(data.pairsRefusal, anonMaps),
        },
        refusalCode: data.pairsRefusal.summaryCode,
      };
    }
    // Two blocks on the same times that no longer fit together: refused as
    // the engine refuses a block it cannot hold, nothing solved or written.
    // Returned, as the refusals above are, so the transaction commits what it
    // read (the Läslogg's row) and a schemaförslag's check and apply answer
    // with the code; Generera throws the 400.
    if (data.sameTimesRefusal) {
      const body = data.sameTimesRefusal.getResponse() as {
        message: string;
        code: string;
        params: Record<string, string | number>;
      };
      return {
        ready: false,
        requestId,
        academicYearId,
        refusal: {
          requestId,
          status: 'INFEASIBLE',
          lessons: [],
          lunches: [],
          conflicts: { summary: body.message, summaryCode: body.code, summaryParams: body.params, conflicts: [] },
        },
        refusalCode: body.code,
        error: data.sameTimesRefusal,
      };
    }

    // The draft's own lessons: the machine-owned masters a regeneration
    // replaces (the complement of PRESERVED_FROM_REGENERATION, parked ones
    // included, since the delete takes them too). Their ids are what Generera
    // checks again under the year lock before it deletes (GENERATE_STALE) and
    // what an apply deletes by; their content is what "moved" is counted
    // against and part of the basis.
    const draftRows = await tx.masterLesson.findMany({
      where: { academicYearId, NOT: { OR: PRESERVED_FROM_REGENERATION }, ...(heldIds.length > 0 ? { id: { notIn: heldIds } } : {}) },
      select: {
        id: true,
        subjectId: true,
        studentGroupId: true,
        teacherId: true,
        coTeacherId: true,
        roomId: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        recurrence: true,
        startDate: true,
        endDate: true,
        isParked: true,
        fromPlacement: true,
      },
    });
    // Förlagda poster: a lesson a run wrote from a förläggning is the draft's
    // (it goes with it), but not the draft's CONTENT: every write puts it back
    // from the förläggning, so "moved" and the draft's coverage do not count it.
    const draftLessons: DraftLesson[] = draftRows.filter((row) => !row.fromPlacement).map((row) => ({
      id: row.id,
      subjectId: row.subjectId,
      studentGroupId: row.studentGroupId,
      teacherId: row.teacherId ?? null,
      coTeacherId: row.coTeacherId ?? null,
      roomId: row.roomId ?? null,
      dayOfWeek: row.dayOfWeek,
      startTime: clockOf(row.startTime) ?? '',
      endTime: clockOf(row.endTime) ?? '',
      recurrence: row.recurrence ?? null,
      startDate: dayOf(row.startDate),
      endDate: dayOf(row.endDate),
      isParked: row.isParked ?? false,
    }));

    const payload: PreparedPayload = {
      requestId,
      academicYearId,
      requirements: data.requirements,
      rooms: data.rooms,
      constraints: data.constraints,
      frameTimes: data.frameTimes,
      lunchServings: data.lunchServings,
      lunchPlacements: data.lunchPlacements,
      rasts: data.rasts,
      roomPreferences: data.roomPreferences,
      teacherWorkRules: data.teacherWorkRules,
      // Only when somebody's post limits their days: see AiEngineScheduleRequest.
      ...(data.teacherDayLimits.length > 0 ? { teacherDayLimits: data.teacherDayLimits } : {}),
      fixedLessons: data.fixedLessons,
      groups: data.groups,
      previousLessons: data.previousLessons,
      groupConflicts: data.groupConflicts,
      // Restid i generatorn: only when the school turned the walk on and has a
      // figure, the rooms then carrying their sites. See AiEngineScheduleRequest.
      ...(data.siteTravelTimes.length > 0 ? { siteTravelTimes: data.siteTravelTimes } : {}),
      // Elevernas håltimmar: only when the school turned it on and has pupils.
      ...(data.pupilGaps ? { pupilGaps: data.pupilGaps } : {}),
      // Placeringsregler: only when the school turned a rule on and it has
      // something to apply to; the rooms and locks then carry their part.
      ...(data.placementRules ? { placementRules: data.placementRules } : {}),
      // Förlagda poster: only when a post of the week has one. See
      // AnonymousPlacements; callAiEngine sends the request without it to an
      // engine that predates it.
      ...(data.placements ? { placements: data.placements } : {}),
      // Terminer: only when a post or a lock of the week is dated, the entries
      // then carrying their periods. See AiEngineScheduleRequest.
      ...(data.yearPeriods
        ? {
            periodWeeks: data.yearPeriods.weeks,
            // How many of them are odd, so that a cell no week is in is not read as one.
            periodOddWeeks: data.yearPeriods.oddWeeks,
          }
        : {}),
      // Klassens måltid per del av läsåret: beside the periods, and only for
      // a school that has a lunch rule to plan a meal by. The rules a call
      // brings of its own win over the stored ones at the call (Generera's
      // body); a flag on a request whose rules have no lunch plans nothing,
      // and a request that has lunch only in its body is planned as before.
      ...(data.yearPeriods && hasLunchRule(data.storedRules) ? { lunchPerPeriod: true } : {}),
    };

    // Over the payload turned back to real ids — the teacher's and the
    // subject's maps too, which leave this method no further — so two reads of
    // an unchanged school agree although every anonymous id differs.
    // Every id of the payload, real → anon: what turns it back, for the basis below and for a reader that asks in the school's own order (lay-what-fits.ts).
    const idMaps = [
      data.requirementAnonMap,
      data.subjectAnonMap,
      data.groupAnonMap,
      data.teacherAnonMap,
      data.roomAnonMap,
      data.roomTypeAnonMap,
      data.constraintAnonMap,
      data.workRuleAnonMap,
      data.blockAnonMap,
      data.dayLimitAnonMap,
      data.siteAnonMap,
      data.buildingAnonMap,
      data.fixedIdByLesson,
    ];
    const basisParts = basisPartsOf(
      basisInputsOf({
        payload,
        maps: idMaps,
        storedRules: data.storedRules,
        draftLessons,
        mirrors: mirroredRowsOf(data.mirrors, data.requirementRows),
        // Terminer: each fixed lesson's own dates, by the id it was sent
        // under: the kept masters' and the förläggningar's (their posts').
        lockDates: new Map(
          [...data.preservedRows, ...lockedRowsOf(data.placedRows)].flatMap((row) => {
            const fixedId = data.fixedIdByLesson.get(row.id);
            return fixedId === undefined
              ? []
              : [[fixedId, { startDate: dayOf(row.startDate), endDate: dayOf(row.endDate) }] as const];
          }),
        ),
      }),
    );

    const realRequirement = reversed(data.requirementAnonMap);
    const splitLessons = splitLessonsOf(data.requirements, data.teacherAnonMap, data.soleTeachers);
    return {
      ready: true,
      requestId,
      academicYearId,
      schoolId,
      payload,
      storedRules: data.storedRules,
      anonMaps,
      teacherAnonMap: data.teacherAnonMap,
      idMaps,
      freeDayWishes: data.freeDayWishes,
      lockedRestNights: data.lockedRestNights,
      besidePosts: data.besidePosts,
      overPosts: data.overPosts,
      otherTeacherPosts: data.otherTeacherPosts,
      handovers: data.handovers,
      consecutiveWishes: data.consecutiveWishes,
      // The förläggningar that are locks too: every candidate writes them where they stand. A pinned
      // lesson (a förläggning with no room) is in the answer, at its time, and is counted there.
      keptTimetable: [...data.preservedRows, ...lockedRowsOf(data.placedRows)].map(
        (row): TimedLesson => ({
          id: row.id,
          teacherId: row.teacherId,
          coTeacherId: row.coTeacherId,
          dayOfWeek: row.dayOfWeek,
          startMinutes: timeColumnMinutes(row.startTime),
          endMinutes: timeColumnMinutes(row.endTime),
          recurrence: row.recurrence,
          startDate: dateColumnDay(row.startDate),
          endDate: dateColumnDay(row.endDate),
        }),
      ),
      headcountByGroup: data.headcountByGroup,
      demand: demandOf(data.requirements, realRequirement, data.mirrors, splitLessons.realTeacher, data.requirementRows),
      mirrors: data.mirrors,
      requirementRows: data.requirementRows,
      splitLessons,
      basis: basisOf(basisParts),
      basisParts,
      // Every machine-owned master, the ones written from a förläggning
      // included: the write deletes them all and writes the förläggningar again.
      draftIds: sortedIds(draftRows.map((row) => row.id)),
      heldIds,
      heldLessons: heldLessons.length,
      released,
      draftLessons,
      placedRows: data.placedRows,
      blockPlacementsKey: data.blockPlacementsKey,
      lockWeeks: new Map(data.preservedRows.map((row) => [row.id, weeksKeyOf(row)] as const)),
      periodStretches: data.yearPeriods ? data.yearPeriods.stretches : null,
      coverage: options.coverage
        ? await this.readCoverageBase(tx, academicYearId, [...data.preservedRows, ...lockedRowsOf(data.placedRows)], draftLessons)
        : null,
    };
  }

  /**
   * What takes a week with no school day out of the läsår's periods
   * (year-periods.ts, SchoolDays): the year's breaks, and the årskurs of every
   * group of the year, a group with no year (a nivågrupp) null — which only a
   * break of the whole school closes, as publish keeps its lessons. All the
   * year's groups and not the payload's, so that every payload of a school is
   * cut at the same weeks.
   *
   * `kind` is not selected, for publish's reason (calendar.service.ts): a lov
   * and a studiedag close a day alike. Read for a payload that has dates only,
   * so a school that dates nothing reads what it read.
   */
  private async schoolDaysOf(
    tx: PrismaClient,
    academicYearId: string,
    groups: readonly { gradeLevel: number | null }[],
  ): Promise<SchoolDays> {
    const breaks = await tx.schoolBreak.findMany({
      where: { academicYearId },
      select: { startDate: true, endDate: true, minGradeLevel: true, maxGradeLevel: true },
    });
    return { breaks, grades: groups.map((group) => group.gradeLevel) };
  }

  /**
   * The timplan rows layer 2 judges against (readPlannedRows, the reader the
   * coverage page and the publish gate share), with the year's own lessons
   * split into what every candidate keeps and what the draft has now. No
   * roster is read: group lines need none, and no pupil id is carried.
   */
  private async readCoverageBase(
    tx: PrismaClient,
    academicYearId: string,
    preservedRows: PreservedLessonRow[],
    draftLessons: readonly DraftLesson[],
  ): Promise<CoverageBase | null> {
    const year = await tx.academicYear.findUnique({
      where: { id: academicYearId },
      select: { startDate: true, endDate: true },
    });
    if (!year) return null;
    const rows = await readPlannedRows(tx, academicYearId);
    return {
      year: { startDate: dayOf(year.startDate) ?? '', endDate: dayOf(year.endDate) ?? '' },
      closures: rows.closures,
      subjects: rows.subjects,
      groups: rows.groups,
      requirements: rows.requirements,
      preservedLessons: preservedRows.map((row) => ({
        id: row.id,
        studentGroupId: row.studentGroupId,
        subjectId: row.subjectId,
        startTime: clockOf(row.startTime) ?? '',
        endTime: clockOf(row.endTime) ?? '',
        recurrence: row.recurrence ?? null,
        startDate: dayOf(row.startDate),
        endDate: dayOf(row.endDate),
        isParked: false,
        extraGroupIds: (row.extraGroups ?? []).map((entry) => entry.studentGroupId),
        studentIds: [],
      })),
      // No extra groups and no named pupils: a lesson with either is preserved.
      draftLessons: draftLessons.map((lesson) => ({
        id: lesson.id,
        studentGroupId: lesson.studentGroupId,
        subjectId: lesson.subjectId,
        startTime: lesson.startTime,
        endTime: lesson.endTime,
        recurrence: lesson.recurrence,
        startDate: lesson.startDate,
        endDate: lesson.endDate,
        isParked: lesson.isParked,
        extraGroupIds: [],
        studentIds: [],
      })),
    };
  }

  /**
   * ONE CANDIDATE: the prepared fetch sent with this candidate's weights,
   * search and hints, and the answer brought back in real ids.
   *
   * No transaction and no write: a candidate is stored by its run, and only an
   * apply writes. The answer is judged by the guard persist applies
   * (checkAgainstDemand) — one that does not carry exactly the demand sent
   * comes back `rejected` with no lessons, and the run stores it as REJECTED
   * instead of a timetable that answers some other request.
   *
   * Every failure of the call itself is callAiEngine's: a timeout or an
   * unreachable engine is a 503, an engine older than `search` a 503
   * ENGINE_LACKS_CANDIDATES, a refusal its own status and code.
   */
  async solveCandidate(
    prepared: PreparedSchedule,
    options: SolveCandidateOptions,
  ): Promise<CandidateSolution> {
    const { storedRules, anonMaps } = prepared;
    const payload: AiEngineScheduleRequest = {
      ...prepared.payload,
      // Its own correlation id per call: several requests of one fetch.
      requestId: randomUUID(),
      previousLessons: options.previousLessons
        ? [...options.previousLessons]
        : prepared.payload.previousLessons,
      ...(options.weights ? { weights: options.weights } : {}),
      ...(storedRules ? { rules: storedRules } : {}),
      ...(options.search ? { search: options.search } : {}),
      // Only when the school asked for the mode: every other call is the
      // request it always was, and an older engine is never sent the field.
      ...(options.bestEffort ? { relaxation: { mode: 'BEST_EFFORT' as const } } : {}),
    };
    // Nothing left to place: the same shortcut Generera takes, and the same
    // answer — no lessons, and no sittings to replace the stored ones with.
    // The mode ran, trivially, and nothing gave way.
    if (payload.requirements.length === 0) {
      return {
        status: 'FEASIBLE',
        lessons: [],
        lunches: null,
        conflicts: null,
        ...(options.bestEffort ? { deviations: [] } : {}),
      };
    }

    const response = await this.callAiEngine<AiEngineScheduleResponse>(
      '/v1/schedule',
      payload,
      anonMaps,
      { timeoutMs: options.timeoutMs },
    );
    const conflicts = this.realiseConflicts(response.conflicts, anonMaps);
    if (response.status === 'INFEASIBLE' || response.status === 'TIMEOUT') {
      return { status: response.status, lessons: [], lunches: null, conflicts };
    }
    // A timetable the mode placed ALWAYS carries its list, empty when nothing
    // gave way. An answer to a request for the mode without one cannot say
    // that nothing gave way, and storing it as a clean timetable would let a
    // candidate that broke a rule be applied without the school accepting it:
    // it is an engine that does not do what was asked, said as the older one.
    if (options.bestEffort && !Array.isArray(response.deviations)) {
      this.logger.error(`AI engine answered a best-effort request without a list of deviations [academicYearId=${prepared.academicYearId}].`);
      throw engineLacksBestEffort();
    }

    const { resolved, verdict } = this.judgedAnswer(prepared, response, anonMaps);
    if (verdict.unmatched > 0 || verdict.offTarget > 0) {
      this.logger.warn(
        `Rejected AI engine candidate [academicYearId=${prepared.academicYearId}, status=${response.status}, requestedLessons=${verdict.requested}, placedLessons=${verdict.placed}, unmatchedLessons=${verdict.unmatched}, requirementsOffTarget=${verdict.offTarget}].`,
      );
      return { status: response.status, lessons: [], lunches: null, conflicts, rejected: true };
    }
    return {
      status: response.status,
      lessons: storedLessonsOfAnswer(resolved),
      lunches: this.realiseLunches(response, anonMaps.groupAnonMap),
      conflicts,
      ...(options.bestEffort ? { deviations: this.realiseDeviations(response.deviations ?? [], anonMaps) } : {}),
    };
  }

  /** The engine's lessons in real ids, the mirrored posts' written, and the guard's verdict on them (checkAgainstDemand): what a candidate is stored by and a run's write is checked by. */
  private judgedAnswer(
    prepared: PreparedSchedule,
    response: AiEngineScheduleResponse,
    anonMaps: AnonMaps,
  ): { resolved: ResolvedLesson[]; verdict: ReturnType<typeof checkAgainstDemand> } {
    const resolved = mirrorLessons(
      resolveLessons(response.lessons, anonMaps.requirementAnonMap, anonMaps.roomAnonMap, prepared.splitLessons),
      prepared.mirrors,
    );
    const verdict = checkAgainstDemand(resolved, prepared.demand, new Set(prepared.requirementRows.map((row) => row.id)));
    return { resolved, verdict };
  }

  /**
   * THE ENGINE'S ANSWER, KEPT UNTIL THE WEEK IS WRITTEN (E9, omgång 15, beslutet ~06:55). A run is three steps: the read, the engine's solve (up to minutes) and the write. The answer lived only in
   * this process until the write had committed: a write that failed twice, a restart that came while it ran, a process that died between the answer and the write, and the solve was lost, and
   * with it the run. Here it is stored in the run's row, in a transaction of its own and before the write: the lessons in real ids as a candidate stores them (the same function), the sittings,
   * the solver's status, the publish mode, the year and the basis it was solved against, and what the run did with its start (no person's name). The write clears it in its own transaction (clearKeptAnswer); one that is left when the
   * run ends is written by an administrator through a candidate's apply path (ScheduleCandidatesService.applyKeptAnswer), which refuses it when the school has changed.
   *
   * The row is written whatever its status: a run the sweep or a restart has already given up (FAILED, abandoned) goes on to its own end, whose write is the truth (OptimizationJobsService.run), and
   * an answer that arrives after it is the more worth keeping if that write is lost too.
   *
   * Best effort: an answer that cannot be kept is said in the log and the run goes on to the write it always made. An answer that would not pass the write's own guard is not kept (nothing could be
   * written from it), nor one that has no lessons.
   */
  private async keepAnswer(
    user: AuthenticatedUser,
    jobId: string,
    prepared: PreparedSchedule,
    response: AiEngineScheduleResponse,
    anonMaps: AnonMaps,
    lunches: AiEngineLunch[] | null,
    startedFrom: StartedFrom | null,
  ): Promise<void> {
    if (response.status === 'INFEASIBLE' || response.status === 'TIMEOUT' || response.lessons.length === 0) return;
    try {
      const { resolved, verdict } = this.judgedAnswer(prepared, response, anonMaps);
      if (verdict.unmatched > 0 || verdict.offTarget > 0) return;
      const schoolId = requireSchoolId(user);
      await this.prisma.withRls(user, async (tx) => {
        const answer: KeptAnswer = {
          version: 1,
          academicYearId: prepared.academicYearId,
          mode: await publishModeOf(tx, schoolId),
          solverStatus: response.status,
          lessons: storedLessonsOfAnswer(resolved),
          lunches,
          basis: prepared.basis,
          basisParts: prepared.basisParts,
          ...(startedFrom ? { startedFrom } : {}),
          lessonsGenerated: response.lessons.length,
        };
        await tx.$executeRaw(Prisma.sql`
          UPDATE "OptimizationJobs" SET "answer" = ${JSON.stringify(answer)}::jsonb, "answerStoredAt" = now()
           WHERE "id" = ${jobId}::uuid
        `);
      });
    } catch (error) {
      this.logger.warn(`The engine's answer could not be kept before the write [jobId=${jobId}, ${error instanceof Error ? error.name : 'error'}]; the run goes on to the write.`);
    }
  }

  /** The answer a run kept, taken away in the transaction that has written it (or that wrote nothing: nothing there was kept for it). */
  private async clearKeptAnswer(tx: PrismaClient, jobId: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`UPDATE "OptimizationJobs" SET "answer" = NULL, "answerStoredAt" = NULL WHERE "id" = ${jobId}::uuid AND "answer" IS NOT NULL`);
  }

  /**
   * THE APPLY'S WRITE (design §4 steps 7–10), in the caller's transaction,
   * after the caller has taken the locks (enterGrundschemaWrite, then
   * lockYearForCandidateApply, then lockYearMasters), re-loaded its run and
   * found the rebuilt basis equal to the stored one.
   *
   *  7. The safety version, before the first write and in this transaction,
   *     so a refused apply leaves no version promising a change that never
   *     happened.
   *  8. The shared write, scoped to exactly the ids the rebuilt fetch saw; a
   *     different number deleted means the draft moved under the apply.
   *  9. Before the change log: no machine-owned lesson of the year is left
   *     but the ones just created, and the preserved lessons are still, by
   *     content, the ones the candidate was solved around. Either failing is
   *     409 SCHEDULE_CANDIDATE_STALE, and the transaction rolls back whole.
   *     What is left open is a hand INSERT committing after these reads and
   *     before the commit — the window Generera has always had.
   * 10. The REGENERATE entry, with the caller's `after` (source, run,
   *     candidate, metrics) under the counts.
   *
   * A deadlock or a foreign key the write meets (40P01, P2003/23503) and a
   * lock wait past the 5 s are 409 SCHEDULE_CANDIDATE_BUSY.
   */
  async applyCandidateWrite(tx: PrismaClient, input: CandidateApplyInput): Promise<CandidateApplyResult> {
    const { prepared, user } = input;
    const schoolId = requireSchoolId(user);
    const { academicYearId } = prepared;
    try {
      // Both Tillämpa and *Skriv in det* replace the whole week: not while Lägg ett första schema holds the year (the caller holds the year's lock).
      if (await yearHasRunningFirstSchedule(tx, academicYearId)) throw firstScheduleRunning();
      if (await yearHasRunningHandover(tx, academicYearId)) throw teacherHandoverRunning();
      const version = await input.snapshot.versions.snapshotInTransaction(
        tx,
        academicYearId,
        input.snapshot.name,
        user,
      );
      const { timetable, ...counts } = await this.writeRegeneration(tx, {
        schoolId,
        academicYearId,
        actorId: user.userId ?? null,
        mode: input.mode,
        solverStatus: input.solverStatus,
        lessons: input.lessons,
        demand: prepared.demand,
        requirementRows: prepared.requirementRows,
        lunches: input.lunches,
        headcountByGroup: prepared.headcountByGroup,
        periodStretches: prepared.periodStretches,
        scope: { kind: 'IDS', ids: prepared.draftIds },
        placed: prepared.placedRows,
        after: { ...input.after, safetyVersionId: version.id },
        // A basis that matched cannot meet either; if one is met anyway, the
        // draft is not what the basis says it is.
        refusals: {
          mismatch: () => scheduleCandidateStale(['requirements']),
          scopeChanged: () => scheduleCandidateStale(['draft']),
        },
        verify: async (created) => {
          const machineOwned = await tx.masterLesson.count({
            where: { academicYearId, NOT: { OR: PRESERVED_FROM_REGENERATION } },
          });
          if (machineOwned !== created) throw scheduleCandidateStale(['draft']);
          const preserved = await tx.masterLesson.findMany({
            where: keptMastersWhere(academicYearId),
            select: {
              studentGroupId: true,
              teacherId: true,
              coTeacherId: true,
              roomId: true,
              dayOfWeek: true,
              startTime: true,
              endTime: true,
              extraGroups: { select: { studentGroupId: true } },
              // A/B-veckor: the parity the payload sent (fixedLessonContent).
              recurrence: true,
              // Terminer: and the dates its periods were read from.
              startDate: true,
              endDate: true,
            },
          });
          if (preservedPartOf(preserved) !== prepared.basisParts.preserved) {
            throw scheduleCandidateStale(['preserved']);
          }
        },
      });
      return { versionId: version.id, ...counts, timetable };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (isLockTimeout(error) || isWriteConflict(error) || isForeignKeyViolation(error)) {
        throw scheduleBusy(SCHEDULE_CANDIDATE_BUSY);
      }
      throw error;
    }
  }

  /** The `requirement` a refusal's params name, as the engine said it (an anonymous id), or nothing. */
  private anonRequirementOf(params: unknown): string | undefined {
    const value = (params as { requirement?: unknown } | null | undefined)?.requirement;
    return typeof value === 'string' ? value : undefined;
  }

  /**
   * The school's posts behind the payload's anonymous entry ids, with the names the sentences use ("Matematik för 7A"). An id that is no post of the payload, or
   * one the school has no name for, is left out. For what is shown to the administrator who asked (Kontrollera veckan); nothing of a teacher.
   */
  postsOf(anonIds: readonly string[], maps: AnonMaps): Map<string, { id: string; name: string }> {
    const realByAnon = new Map([...maps.requirementAnonMap].map(([real, anon]) => [anon, real]));
    const found = new Map<string, { id: string; name: string }>();
    for (const anon of anonIds) {
      const real = realByAnon.get(anon);
      const name = real === undefined ? undefined : maps.nameById.get(real);
      if (real !== undefined && name !== undefined) found.set(anon, { id: real, name });
    }
    return found;
  }

  /**
   * Every anonymous id of the payload, back to the real one.
   *
   * EVERY id space, not only the groups'. `resourceIds` is mixed: the lunch
   * lines put classes in it, and the reservation line puts whatever the
   * reservation is about — a teacher, a room or a class. Reversing the
   * group map alone left a teacher's anonymous uuid in the response and
   * silently gave that detail fewer names than ids.
   */
  private realIdsByAnon(maps: AnonMaps): Map<string, string> {
    const realByAnon = new Map<string, string>();
    for (const map of [
      maps.groupAnonMap,
      maps.roomAnonMap,
      maps.requirementAnonMap,
      maps.roomTypeAnonMap,
      maps.constraintAnonMap,
      // The arbetstid a "teacher's lunch has nowhere to go" refusal names. It
      // belongs in this list and not only in deanonymise's: the rule's id also
      // travels in `resourceIds`, where an untranslated one is a uuid the school
      // can look up in no table — and no NAME will ever fill that slot for it,
      // since the teacher map is discarded by design.
      maps.workRuleAnonMap,
      // The block a block's sentence names, which `resourceIds` carries too.
      maps.blockAnonMap ?? new Map<string, string>(),
      // The post a deltid sentence names. In `resourceIds` it goes one step
      // further, to the post's teacher, below.
      maps.dayLimitAnonMap ?? new Map<string, string>(),
    ]) {
      for (const [realId, anonId] of map) realByAnon.set(anonId, realId);
    }
    return realByAnon;
  }

  /**
   * Bästa möjliga schema: the engine's `deviations` with their ids turned back
   * and their names put beside them, ready for deviations.ts to store.
   *
   * A deviation is a conflict in shape, and is realised as the refusals are —
   * `{requirement}` becomes the name the Timplan page gives the cell, a room
   * the school's name for it, `rule` and `limit` the real id of the row —
   * with two differences. A cap that gave way names its teacher in
   * `subjectIds` (the work rule's Users id, from workRuleTeacherIds), for the
   * page to name when it reads, and no person's name is written here. And a
   * sentence about a part-timer's days (isDaysBearing) leaves in its hidden
   * form WHOLE: the refusals strip `days` only, but a deviation's `taught`
   * and `over` say the limit too, so nothing of it is kept, not even the
   * post.
   */
  private realiseDeviations(details: readonly AiEngineConflictDetail[], maps: AnonMaps): AiEngineConflictDetail[] {
    const realByAnon = this.realIdsByAnon(maps);
    const real = (anonId: string): string => realByAnon.get(anonId) ?? anonId;
    return details.map((detail): AiEngineConflictDetail => {
      if (isDaysBearing(detail.code)) {
        return {
          ...detail,
          params: {},
          message: DEVIATION_WORK_DAYS_HIDDEN_MESSAGE,
          requirementIds: [],
          roomIds: [],
          constraintIds: [],
          resourceIds: [],
          resourceNames: [],
          subjectIds: [],
        };
      }
      const resourceIds = detail.resourceIds.map(real);
      const roomIds = detail.roomIds.map(real);
      const teachers =
        detail.code === DEVIATION_TEACHER_DAILY_CAP
          ? resourceIds.flatMap((id) => {
              const teacher = maps.workRuleTeacherIds?.get(id);
              return teacher === undefined ? [] : [teacher];
            })
          : [];
      return {
        ...detail,
        message: this.named(detail.message, maps),
        params: this.namedParams(detail.params ?? {}, maps),
        requirementIds: detail.requirementIds.map(real),
        roomIds,
        constraintIds: [],
        resourceIds,
        // The rooms the lessons ended up in, by the school's name for each.
        resourceNames: roomIds.flatMap((id) => {
          const name = maps.nameById.get(id);
          return name === undefined ? [] : [name];
        }),
        subjectIds: teachers,
      };
    });
  }

  /**
   * How a suggestion's anonymous ids are turned back (suggestions.ts, Åtgärdsförslag vid vägran): the same maps a deviation is
   * realised through, as three questions. An id the maps do not know is returned as it was, for the reason realiseDeviations gives.
   * The teacher of a work rule is a Users id and never a name: the page names the teacher when it reads.
   */
  realiserOf(maps: AnonMaps): Realiser {
    const realByAnon = this.realIdsByAnon(maps);
    return {
      real: (anonId) => realByAnon.get(anonId) ?? anonId,
      nameOf: (realId) => maps.nameById.get(realId),
      teacherOfRule: (realRuleId) => maps.workRuleTeacherIds?.get(realRuleId),
    };
  }

  /**
   * The engine's refusal with its ids turned back and its classes named.
   *
   * Ids inside the text go back to real ones through deanonymise, and a
   * group's real id goes one step further, to the name the school gave it:
   * "student group 4A", not a uuid in either id space. The ids in
   * resourceIds are mapped back the same way and, for groups, ALSO returned
   * as resourceNames. The lunch stage's lines say "the classes named here"
   * and carry the classes only in that field — which, until this, no layer
   * mapped back and no screen showed, so a school read "0 class(es)" one
   * week and "the classes named here" with nobody named the next.
   */
  realiseConflicts(
    conflicts: AiEngineConflictAnalysis | null | undefined,
    maps: AnonMaps,
  ): AiEngineConflictAnalysis | null {
    if (!conflicts) return null;
    const realByAnon = this.realIdsByAnon(maps);
    const teacherOfPost = maps.dayLimitTeacherIds ?? new Map<string, string>();
    // A summary that echoes a year does so in the läsår's own numbering too,
    // like the lines under it (yearGrades).
    const summaryParams = yearGrades(
      conflicts.summaryCode,
      this.namedParams(conflicts.summaryParams ?? {}, maps),
      maps,
    );
    const summaryBearsDays = isDaysBearing(conflicts.summaryCode);
    return {
      // A days-bearing sentence leaves without its figure: see work-days.ts.
      // The summary never is one today — the engine's summaries count causes
      // and name none — and is held to the same rule all the same, since it
      // is stored and shown like every line under it.
      // Terminer: and says where in the year it was counted, once, for a
      // reader with no catalogue (the web renders the same from the params).
      summary: summaryBearsDays
        ? WORK_DAYS_HIDDEN_MESSAGE
        : this.named(conflicts.summary, maps) + periodSentence(summaryParams),
      summaryCode: conflicts.summaryCode,
      summaryParams: summaryBearsDays ? withoutDays(summaryParams) : summaryParams,
      ...(summaryBearsDays ? { summarySubjectIds: this.limitSubjects(summaryParams, maps) } : {}),
      conflicts: withMarginCauses(conflicts.conflicts, maps.marginCauses).map((detail) => {
        // A post's id goes on to its teacher's: the resource a deltid
        // sentence is about is the person, and so is the travel line's (just
        // below); nothing else in this list is ever a Users id. Never named
        // here — see nameById — and never stored: the stored refusal keeps no
        // resourceIds, and the reader is told whose post it is only when they
        // read HR, whose walk it is when anyone reads it
        // (OptimizationJobsService).
        // Delade lokaler och lärare: a reservation the gateway sent for
        // another school's hold (other-school-holds.ts) is that school's, and
        // its line says so. The hold's id is in no table, so it leaves as no
        // constraint; a teacher is named when the line is read, as the walk's
        // teachers are, and a room by the school's own name for it.
        const hold =
          detail.code === 'AVAIL_CONSTRAINT_BLOCKS_LESSONS'
            ? detail.constraintIds.map((anonId) => maps.otherSchoolHolds?.get(realByAnon.get(anonId) ?? anonId)).find(Boolean)
            : undefined;
        if (hold) {
          const room = hold.resourceKind === 'ROOM' ? (maps.nameById.get(hold.resourceId) ?? '') : null;
          const params: Record<string, string | number> = {
            schools: hold.schools.join(', '),
            day: hold.dayOfWeek,
            start: hold.startTime.slice(0, 5),
            end: hold.endTime.slice(0, 5),
            ...(room !== null ? { room } : { travel: hold.walked ? 'yes' : 'no' }),
          };
          const teachers = hold.resourceKind === 'TEACHER' ? [hold.resourceId] : [];
          return {
            ...detail,
            code: HOLD_CODES[hold.kind],
            message: holdMessage(hold.kind, params),
            params,
            constraintIds: [],
            resourceIds: hold.resourceKind === 'ROOM' ? [hold.resourceId] : teachers,
            resourceNames: room ? [room] : [],
            subjectIds: teachers,
          };
        }
        const travelTeachers = maps.travelTeacherIds ?? new Map<string, string>();
        if (detail.code === TRAVEL_TEACHERS_CODE) {
          // The teachers who cannot make the walk, as Users ids kept beside
          // the sentence and named when it is read; never a name stored here.
          const teachers = detail.resourceIds
            .map((anonId) => travelTeachers.get(anonId))
            .filter((id): id is string => id !== undefined);
          return {
            ...detail,
            message: this.named(detail.message, maps),
            params: this.namedParams(detail.params ?? {}, maps),
            resourceIds: teachers,
            resourceNames: [],
            subjectIds: teachers,
          };
        }
        const resourceIds = detail.resourceIds.map((anonId) => {
          const realId = realByAnon.get(anonId) ?? anonId;
          return teacherOfPost.get(realId) ?? realId;
        });
        const params = this.namedParams(detail.params ?? {}, maps);
        const realised = {
          ...detail,
          // Klassens lunch: the line that says locked lessons leave a class
          // no lunch says which parts of the year they are in, where they are
          // in several (the web renders the same from the params).
          message: this.named(detail.message, maps) + lunchLocksSentence(params),
          params: {
            ...yearGrades(detail.code, params, maps),
            // A line about a förläggning says which post (and block) it is, for the link back to the week. AFTER namedParams,
            // which turns every anonymous id into the school's name for it and would make these two names.
            ...(detail.category === 'PLACEMENT'
              ? placementIdsOf(detail.requirementIds[0], realByAnon, maps.blockOfPost)
              : {}),
          },
          resourceIds,
          // Only the ones there IS a name for. A teacher is deliberately
          // absent — see nameById — so a reservation about one names the
          // reservation in its sentence and nobody in this list.
          resourceNames: resourceIds
            .map((realId) => maps.nameById.get(realId))
            .filter((name): name is string => name !== undefined),
        };
        if (!isDaysBearing(detail.code)) return realised;
        return {
          ...realised,
          params: withoutDays(params),
          message: WORK_DAYS_HIDDEN_MESSAGE,
          subjectIds: this.limitSubjects(params, maps),
        };
      }),
    };
  }

  /**
   * The teacher whose post a days sentence names, by its `limit` param once
   * that is the post's real id again: the Users id the Läslogg records and
   * the job store keeps beside the sentence. Empty when the sentence names no
   * post this run sent, which then stays hidden from every reader.
   */
  private limitSubjects(params: Record<string, string | number>, maps: AnonMaps): string[] {
    const teacher = maps.dayLimitTeacherIds?.get(String(params['limit']));
    return teacher === undefined ? [] : [teacher];
  }

  /**
   * The generate pre-flight: STAFF_UNSTAFFED_REQUIREMENTS, or null to go on.
   *
   * A week solved for a timplanspost with no teacher is a week nobody can
   * teach: the engine places the row with no teacher constraint at all, and the
   * school finds out on the first Monday. Whether to start anyway is the
   * school's call — StaffingPolicy.unstaffedGeneration, ALLOW by default, which
   * is today's behaviour — and REFUSE answers here, before the payload is built
   * or the engine is woken.
   *
   * THROUGH realiseConflicts, AS AN ENGINE REFUSAL WOULD COME BACK. The rows
   * get anonymous ids and the refusal names them by those, exactly as the
   * engine's own refusals do, and the same path that turns an engine refusal
   * into the school's words turns these into "Matematik för 7B" in
   * resourceNames — the name the Timplan page gives the cell. So the job row,
   * the generate page and the history read this refusal the way they read
   * every other, with no second route for one code. Never a person: the
   * sentence counts rows, and the names are a subject and a group.
   *
   * Status INFEASIBLE because that is what the reply means to everything
   * downstream — no lessons came back, persistMasterLessons writes nothing and
   * the school's grundschema stands — and the summaryCode says why it was not
   * the solver that decided.
   */
  private async unstaffedRefusal(
    tx: PrismaClient,
    academicYearId: string,
    schoolId: string,
    requestId: string,
  ): Promise<AiEngineScheduleResponse | null> {
    const policy = await tx.staffingPolicy.findUnique({
      where: { schoolId },
      select: { unstaffedGeneration: true },
    });
    if (policy?.unstaffedGeneration !== 'REFUSE') return null;
    const unstaffed = await readUnstaffedRequirements(tx, academicYearId);
    if (unstaffed.length === 0) return null;

    const requirementAnonMap = new Map<string, string>();
    const nameById = new Map<string, string>();
    const named = unstaffed
      .map((row) => ({ id: row.id, name: requirementName(row.subject.name, row.studentGroup.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'sv') || a.id.localeCompare(b.id));
    for (const row of named) {
      requirementAnonMap.set(row.id, randomUUID());
      nameById.set(row.id, row.name);
    }
    const anonIds = [...requirementAnonMap.values()];
    const params = { count: named.length };
    // The catalogue's English (optimization-engine/app/messages.py), rendered
    // here because the engine never sees this refusal; the web renders the
    // Swedish from the code and params.
    const message =
      `${named.length === 1 ? '1 requirement has' : `${named.length} requirements have`} no teacher, ` +
      `and the school's staffing policy refuses to generate a timetable until every requirement has one. ` +
      `Staff the requirements named here, or allow generation without a teacher in the staffing settings.`;
    const conflicts: AiEngineConflictAnalysis = {
      summary: message,
      summaryCode: STAFF_UNSTAFFED_REQUIREMENTS,
      summaryParams: params,
      conflicts: [
        {
          category: 'INSUFFICIENT_RESOURCES',
          code: STAFF_UNSTAFFED_REQUIREMENTS,
          params,
          message,
          requirementIds: anonIds,
          roomIds: [],
          constraintIds: [],
          resourceIds: anonIds,
        },
      ],
    };
    return {
      requestId,
      status: 'INFEASIBLE',
      lessons: [],
      lunches: [],
      conflicts: this.realiseConflicts(conflicts, {
        requirementAnonMap,
        roomAnonMap: new Map(),
        groupAnonMap: new Map(),
        roomTypeAnonMap: new Map(),
        constraintAnonMap: new Map(),
        workRuleAnonMap: new Map(),
        nameById,
      }),
    };
  }

  /** An engine sentence with its ids turned back and its groups named. */
  private named(text: string, maps: AnonMaps): string {
    let out = this.deanonymise(text, maps);
    for (const [realId, name] of maps.nameById) out = out.split(realId).join(name);
    return out;
  }

  /**
   * The same substitution over the values a sentence carries.
   *
   * A param holding a group's id is an anonymous uuid, and the Swedish
   * sentence rendering it would otherwise name a row that exists in no table.
   * Numbers pass through untouched.
   *
   * TERMINER: a refusal counted in one period of the läsår names it by its
   * index (`period`), and the days of that period are added here beside it
   * (withPeriodDates) — on every route a sentence's params leave by, so the
   * summary, each line under it and a refusal before the model all say the
   * same stretch of the year.
   *
   * KLASSENS LUNCH: and a refusal about locked lessons of several periods
   * that close a class's lunch window between them names those periods
   * (`lockPeriods`); their days are added the same way (withLockPeriodDates).
   */
  private namedParams(
    params: Record<string, string | number>,
    maps: AnonMaps,
  ): Record<string, string | number> {
    return withLockPeriodDates(
      withPeriodDates(
        Object.fromEntries(
          Object.entries(params).map(([key, value]) => [
            key,
            typeof value === 'string' ? this.named(value, maps) : value,
          ]),
        ),
        maps.periods,
      ),
      maps.periods,
    );
  }

  /**
   * The engine's sittings with their anonymous group ids turned back.
   *
   * A sitting whose group cannot be resolved is DROPPED, not passed through
   * with the anonymous id: the map is built from the same groups the payload
   * was assembled from, so an unresolvable id means the engine invented one,
   * and a lunch pointing at a group that does not exist is worse than no lunch
   * at all — it would be stored, drawn, and unexplainable.
   */
  private realiseLunches(
    response: AiEngineScheduleResponse,
    groupAnonMap: Map<string, string>,
  ): AiEngineLunch[] | null {
    // No `lunches` at all is not the same as none: the engine answers with
    // a list — empty when the school has no lunch rule — and only a reply
    // built here without calling it carries none. That reply must not wipe
    // the sittings: a week that is wholly hand-placed skips the engine, and
    // its classes still eat where the last run put them. (A panel found the
    // rows being deleted and nothing written.) Placing lunches around locked
    // lessons alone would need the engine to accept an empty timplan; until
    // it does, the last run's sittings stand and the log says so.
    if (response.lunches === undefined) return null;
    if (response.lunches.length === 0) return [];

    const realIdOf = new Map(
      [...groupAnonMap].map(([realId, anonId]) => [anonId, realId]),
    );
    const realised: AiEngineLunch[] = [];
    for (const lunch of response.lunches) {
      const studentGroupId = realIdOf.get(lunch.studentGroupId);
      if (!studentGroupId) {
        this.logger.warn(
          `Dropping a sitting for unknown group ${lunch.studentGroupId}.`,
        );
        continue;
      }
      realised.push({ ...lunch, studentGroupId });
    }
    return realised;
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private async fetchAndAnonymize(
    tx: PrismaClient,
    academicYearId: string,
    schoolId: string,
    basis: RosterBasis,
    /** The reader's client, for the Läslogg row the days limits write. */
    channel?: AccessChannel | null,
    /**
     * Where to put the Users ids of the posts this read read (the EMPLOYMENT
     * row it logs), for a caller whose transaction may be rolled back: the
     * write's own read of the school (persistMasterLessons) logs them itself
     * when its refusal takes the row with it.
     */
    employmentReads?: string[],
    /** Lessons kept as if they were hand-made (E7b): see prepareSchedule's `alsoKeepLessonIds`. */
    alsoKeepLessonIds?: readonly string[],
  ): Promise<{
    requirements: AnonymousRequirement[];
    rooms: AnonymousRoom[];
    constraints: AnonymousConstraint[];
    frameTimes: AnonymousFrameTime[];
    lunchServings: AnonymousLunchServing[];
    lunchPlacements: AnonymousLunchPlacement[];
    rasts: AnonymousRast[];
    roomPreferences: AnonymousRoomPreference[];
    teacherWorkRules: AnonymousTeacherWorkRule[];
    /** Deltid in days; empty when no post the payload reaches sets it. */
    teacherDayLimits: AnonymousTeacherDayLimit[];
    fixedLessons: AnonymousFixedLesson[];
    groups: AnonymousGroup[];
    previousLessons: AnonymousPreviousLesson[];
    groupConflicts: [string, string][];
    /** Restid i generatorn: the walks, empty unless the school turned them on. */
    siteTravelTimes: AnonymousSiteTravelTime[];
    /** Elevernas håltimmar: the pupils' cohorts, null unless the school turned it on. */
    pupilGaps: AnonymousPupilGaps | null;
    /** Placeringsregler: the rules the school turned on, undefined while none is on or has anything to apply to. */
    placementRules: AnonymousPlacementRules | undefined;
    /** Förlagda poster: which fixed lessons are förläggningar, and their posts released; undefined with none. */
    placements: AnonymousPlacements | undefined;
    /** PLACEMENTS_REFUSED_SUMMARY, in anonymous ids, or null to go on. */
    placementsRefusal: AiEngineConflictAnalysis | null;
    marginCauses: Map<string, AiEngineConflictDetail>;
    /** The förläggningar as locks, for the write (placed-lessons.ts). */
    placedRows: PlacedLessonRow[];
    /** Förlagda block: the block's förläggningar as this fetch read them (blockPlacementsKeyOf), which the write compares. */
    blockPlacementsKey: string;
    /** The buildings the rooms name, real name -> token; empty unless a building limit was sent. Nothing in an answer names one. */
    buildingAnonMap: Map<string, string>;
    /** A lock's payload id by its own: the cohorts name locks by it. */
    fixedIdByLesson: Map<string, string>;
    /** The sites the walks and the rooms name. Nothing in an answer names one. */
    siteAnonMap: Map<string, string>;
    roomAnonMap: Map<string, string>;
    requirementAnonMap: Map<string, string>;
    /**
     * Needed to read the sittings back. The comment above says only the room
     * and requirement maps are used to reverse the response — that was true
     * until the engine began returning lunches, which name a student group.
     */
    groupAnonMap: Map<string, string>;
    /** groupId → children who eat AS this group, for the stored sittings. */
    headcountByGroup: Map<string, number>;
    /** Needed to translate "required type X" in an engine refusal. */
    roomTypeAnonMap: Map<string, string>;
    /** And the reservation one names. */
    constraintAnonMap: Map<string, string>;
    /** Delade lokaler och lärare: the other schools' holds sent as reservations, by hold id. */
    otherSchoolHolds: Map<string, OtherSchoolHold>;
    /** And the arbetstid one names, which is the ONLY way back to that row. */
    workRuleAnonMap: Map<string, string>;
    /** And the post a days sentence names, back to the row. */
    dayLimitAnonMap: Map<string, string>;
    /** The post → its teacher, for whom a days sentence is about. Never sent. */
    dayLimitTeacherIds: Map<string, string>;
    /** The work rule that caps a day → its teacher, for whom a deviation of the cap is about. Never sent. */
    workRuleTeacherIds: Map<string, string>;
    /** Real group id → the school's name for it, for realiseConflicts. */
    nameById: Map<string, string>;
    /** Terminer: the periods the year was cut into, or null for a week nothing dates (year-periods.ts). */
    yearPeriods: YearPeriods | null;
    /** Parallella block: the block a refusal names, back to the real one. */
    blockAnonMap: Map<string, string>;
    /** A post → its block, both real, for a refusal's link back to the week (placementIdsOf). Never sent. */
    blockOfPost: Map<string, string>;
    /** BLOCK_PARTLY_LOCKED, in anonymous ids, or null to go on. */
    blockRefusal: AiEngineConflictAnalysis | null;
    /** The posts (group:subject, real ids) of every block that judgeBlocks found partly locked or locked apart from its pair: the blocks Håll resten lets go of rather than hold in part. */
    partialBlockKeys: string[];
    /** GROUP_CONFLICTS_OVER_ENGINE_LIMIT, or null to go on. */
    pairsRefusal: AiEngineConflictAnalysis | null;
    /** The follower posts written at their leader posts' times, in real ids (same-times.ts). */
    mirrors: Mirror[];
    /** Two blocks on the same times that no longer fit together, named; null to go on. */
    sameTimesRefusal: HttpException | null;
    storedRules: ScheduleRules | null;
    /** Every free-day wish of the school's teachers, in real ids. Never sent. */
    freeDayWishes: FreeDayWish[];
    /** The nights two locked lessons already leave short of a teacher's rest, in real ids. Never sent: the engine is given the locks. */
    lockedRestNights: LockedRestNight[];
    /** Every limit on teaching in a row the generator was asked to try to keep, in real ids. Never sent as such. */
    consecutiveWishes: ConsecutiveWish[];
    /**
     * The teacher's and the subject's maps, which nothing turns an engine
     * answer back through. Returned for the basis alone (prepareSchedule),
     * which has to read the payload in real ids, and dropped there: a refusal
     * may name no person, so the teacher map never reaches AnonMaps. Its
     * reverse does, as travelTeacherIds, only when walks were sent: the walk's
     * line is turned into Users ids, which the job and candidate views name
     * at read time, never a name stored.
     */
    teacherAnonMap: Map<string, string>;
    subjectAnonMap: Map<string, string>;
    /** The timplansposter as read, for the lessons a write stamps from them. */
    requirementRows: RegenerationRequirementRow[];
    /**
     * Delade lektioner: a shared post sent WITHOUT lessonTeacherIds, because
     * the lessons left to place have one teacher — anonymous post → that
     * teacher, real id or null. Its lessons are that teacher's, not the lead's.
     */
    soleTeachers: Map<string, string | null>;
    /** The preserved, non-parked masters as read, without their named pupils. */
    preservedRows: PreservedLessonRow[];
    /** The posts with lessons Generera keeps and does not count (lessons-beside-post.ts). */
    besidePosts: BesidePostView[];
    overPosts: OverPostView[];
    otherTeacherPosts: OtherTeacherPostView[];
    /** The posts that change teacher after today. */
    handovers: HandoverPostView[];
    /** The läsår's numbering, for the refusals that echo a class span (yearGrades). */
    gradeNumbering: GradeNumbering;
    /** A day's läsår's numbering, for a dated årskursregel's echo (yearGrades). */
    numberingOnDay: (day: string) => GradeNumbering;
  }> {
    // Anonymous-id lookup tables: realId → anonId.
    const teacherAnonMap = new Map<string, string>();
    const roomAnonMap = new Map<string, string>();
    const groupAnonMap = new Map<string, string>();
    const subjectAnonMap = new Map<string, string>();
    const requirementAnonMap = new Map<string, string>();
    // Room types are school-authored names ("Trä- och metallslöjd"), so they
    // are anonymised like every other identifier: the solver only ever needs
    // to know that a room's type and a requirement's required type are the
    // SAME token, never what the school calls it.
    const roomTypeAnonMap = new Map<string, string>();
    const constraintAnonMap = new Map<string, string>();
    // The teacher's arbetstid. A map rather than a fresh uuid per row, and for
    // the reason spelled out where the constraint map is used: the engine puts
    // this id in the refusal it writes, and an id minted on the way out exists
    // in no table in either id space — not lookupable by the school, by this
    // gateway, or by a developer holding the database. It is the more important
    // here than anywhere else, because the refusal is about a PERSON and the
    // person's own map is deliberately thrown away.
    const workRuleAnonMap = new Map<string, string>();
    // Parallella block. A map for the reason the work rules have one: the
    // engine names the block in every sentence about it, and the id has to
    // come back to the row the school wrote.
    const blockAnonMap = new Map<string, string>();
    // Deltid in days, by the post that sets it. A map for the work rules'
    // reason, and a second one beside it for whose post it is: see the read.
    const dayLimitAnonMap = new Map<string, string>();
    const dayLimitTeacherIds = new Map<string, string>();
    // Bästa möjliga schema: whose cap a deviation of it is about (kept, never sent).
    const workRuleTeacherIds = new Map<string, string>();
    const soleTeachers = new Map<string, string | null>();

    const anonId = (map: Map<string, string>, realId: string): string => {
      const existing = map.get(realId);
      if (existing) return existing;
      const id = randomUUID();
      map.set(realId, id);
      return id;
    };

    // Fetch teaching requirements (no PII fields selected). The subject's
    // required room type is an enum (not PII) and rides along for room
    // eligibility in the engine.
    const rawRequirements = await tx.teachingRequirement.findMany({
      where: { academicYearId },
      select: {
        id: true,
        subjectId: true,
        studentGroupId: true,
        teacherId: true,
        coTeacherId: true,
        lessonsPerWeek: true,
        minutesPerLesson: true,
        // Lektionslängder: one length per lesson when they differ. Sent only
        // when the lessons still to be placed have two or more lengths.
        lessonLengths: true,
        // The pupil buffers. Numbers, not names, so they cross to the engine
        // like the lesson length beside them — and they are the class's own
        // occupancy, never the teacher's or the room's.
        minutesBefore: true,
        minutesAfter: true,
        // Ämnesfördelning: the row's own rule, when it carries one. The
        // subject's default rides on the subject join below.
        ownDistribution: true,
        maxLessonsPerDay: true,
        minDaysBetween: true,
        // Parallella block: the block the row runs in. Forwarded as an
        // anonymous id, and only for a block the engine can hold together —
        // see judgeBlocks.
        blockId: true,
        // Överlämningen: how many versions of the post there were, for the lessons' teachers below.
        _count: { select: { handoverPosts: true } },
        // Delade lektioner: the lessons other teachers take. Each lesson is
        // sent with its own teacher when the ones left to place have two or
        // more (lessonTeacherIds); a row nobody shares sends what it did.
        shares: {
          select: { teacherId: true, lessons: true, minutes: true },
          orderBy: [{ minutes: 'desc' }, { teacherId: 'asc' }],
        },
        // The parity is forwarded (A/B-veckor, alternatingWeeksOf): the engine
        // plans an odd and an even week. The dates are forwarded as what they
        // amount to, the periods of the läsår the post runs in (terminer,
        // year-periods.ts): the engine has no dates. Both are read here for
        // that, because the subtraction below compares a preserved lesson's
        // weeks against these, and because both are stamped on the lessons
        // the run produces, so a spring-only requirement yields spring-only
        // lessons.
        recurrence: true,
        startDate: true,
        endDate: true,
        // The names ride along on joins that were already being made. They
        // are never forwarded to the engine, which sees anonymous tokens
        // throughout; they are what a refusal is turned back into on its way
        // to the school — see realiseConflicts.
        subject: {
          select: {
            requiredRoomTypeId: true,
            name: true,
            requiredRoomType: { select: { name: true } },
            maxLessonsPerDay: true,
            minDaysBetween: true,
          },
        },
      },
    });

    // See PRESERVED_FROM_REGENERATION: these are the lessons regeneration must
    // not touch and must plan around. Those that cover a requirement's whole
    // period are subtracted from its weekly demand, so the solver re-places
    // only the machine-owned remainder.
    const keptLessons = await tx.masterLesson.findMany({
      // A parked lesson is preserved like any hand-made one — regeneration
      // does not own it — but it is NOT sent as a fixed placement: it occupies
      // nothing, and blocking the engine out of a slot nobody is in would be
      // reading its memory of where it was as where it is.
      where:
        alsoKeepLessonIds !== undefined && alsoKeepLessonIds.length > 0
          ? { OR: [keptMastersWhere(academicYearId), { academicYearId, isParked: false, id: { in: [...alsoKeepLessonIds] } }] }
          : keptMastersWhere(academicYearId),
      select: {
        id: true,
        subjectId: true,
        studentGroupId: true,
        teacherId: true,
        coTeacherId: true,
        roomId: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        // The parity is forwarded (A/B-veckor): a lock of the odd weeks
        // leaves its hour to the even ones. The dates are forwarded as the
        // periods the lock runs in (terminer, year-periods.ts): a lock of the
        // autumn leaves its hour to the spring. Both are read for that, and
        // because the subtraction below has to
        // know which weeks a preserved lesson is really there before it
        // cancels any of a requirement's demand, and because a post's day
        // limit is sent with the weekdays these lessons hold week by week
        // (lockedWeekdays).
        recurrence: true,
        startDate: true,
        endDate: true,
        // Undantag med flit: a lock whose lesson stands over its class's meal on purpose is told to the engine (FixedLesson.exemptFromLunch).
        exemptFrom: true,
        extraGroups: { select: { studentGroupId: true } },
        // The pupils a hand-placed lesson names one by one. Not forwarded —
        // the engine plans around the lesson's groups — but a pupil who is
        // in the building for it puts their home class at lunch (see
        // atSchool), and a panel found that class going without.
        participants: { select: { studentId: true } },
      },
    });
    /*
     * FÖRLAGDA POSTER (placed-lessons.ts): each förläggning as the lock it is
     * to the week, read beside the preserved masters and by every reader of
     * them below — the fixed lessons, the groups at school, the pupils'
     * cohorts and buffers, a shared room's seats, a post's locked days, a
     * teacher's weekdays — with no second path. Two things set them apart and
     * are said where they matter: what they take off a post (placedMinutes,
     * never as a covering lock), and that they are no preserved row (the
     * basis, an apply's check and the write keep them apart). A school with
     * none reads one empty answer and sends the payload it always sent.
     */
    const placementReads = await tx.teachingRequirementPlacement.findMany({
      where: { requirement: { academicYearId } },
      select: {
        id: true,
        requirementId: true,
        dayOfWeek: true,
        startTime: true,
        minutes: true,
        roomId: true,
        recurrence: true,
        teacherId: true,
      },
    });
    const postById = new Map(rawRequirements.map((r) => [r.id, r]));
    /*
     * FÖRLAGDA BLOCK (20270218090000): each lesson of a block the school placed is a pinned lesson of every member, with the room
     * the member chose or none (placed-lessons.ts, blockPlacedLessonRowsOf). Never a lock: a lock in a block is refused as a partly
     * locked block. Read beside the posts' rows, and everything below that reads "the förläggningar as locks" reads lockedRowsOf,
     * which leaves a block row out. A school with no block placed reads one empty answer and sends the payload it always sent.
     */
    const blockPlacementReads = await tx.teachingBlockPlacement.findMany({
      where: { academicYearId },
      select: {
        id: true,
        blockId: true,
        dayOfWeek: true,
        startTime: true,
        minutes: true,
        recurrence: true,
        block: { select: { sameTimesAsBlockId: true } },
        rooms: { select: { requirementId: true, roomId: true } },
      },
    });
    const placedRows = [
      ...(placementReads.length === 0 ? [] : placedLessonRowsOf(placementReads, postById)),
      ...(blockPlacementReads.length === 0 ? [] : blockPlacedLessonRowsOf(blockPlacementReads, rawRequirements)),
    ];
    const blockPlacementsKey = blockPlacementsKeyOf(blockPlacementReads);
    /*
     * A förläggning WITH a room is the lock it has always been; one WITHOUT is a
     * pinned lesson of its post and is no lock at all (placed-lessons.ts): no
     * fixed lesson, nothing taken off the post, no weekday told to the post's
     * `lockedDays` or the teacher's `lockedWeekdays`, no word in `placements`.
     * Everything below that reads "the förläggningar" as locks reads the first;
     * the judge, the write and the staleness key read both.
     */
    const lockedPlaced = lockedRowsOf(placedRows);
    const pinnedPlaced = pinnedRowsOf(placedRows);
    const placedIds = new Set(lockedPlaced.map((row) => row.id));
    const placedMinutes = placedMinutesOf(lockedPlaced, postById);
    // Delade lektioner: a shared post's förläggningar, each its teacher's lesson.
    const placedTaught = placedTaughtByPost(lockedPlaced, postById);
    // What the judge's OVER_DEMAND asks of a post is what ALL its förläggningar place, a pinned lesson too: it takes one of the post's lessons.
    const judgedMinutes = placedMinutesOf(placedRows, postById);
    const judgedTaught = placedTaughtByPost(placedRows, postById);
    const pinnedByPost = new Map<string, PlacedLessonRow[]>();
    for (const row of pinnedPlaced) {
      const list = pinnedByPost.get(row.requirementId);
      if (list) list.push(row);
      else pinnedByPost.set(row.requirementId, [row]);
    }
    const preservedLessons = [...keptLessons, ...lockedPlaced];
    const participantIds = new Set(
      preservedLessons.flatMap((lesson) =>
        (lesson.participants ?? []).map((entry) => entry.studentId),
      ),
    );

    // Student -> groups, from BOTH membership kinds: the home class
    // (Users.studentGroupId) and teaching groups (StudentGroupMembers). Only
    // aggregates and id-relations derived from this ever leave this method —
    // student ids themselves are never sent to the engine.
    /*
     * Every group the week concerns — not only the ones with a requirement.
     *
     * A class whose lessons are every one of them placed by hand has no
     * requirement left after the subtraction below, and used to fall out of the
     * payload entirely. Its children are still in the building, and a class that
     * books no seats while its children eat is the one error direction the seat
     * rule cannot afford.
     */
    /*
     * AND EVERY HOME CLASS, whether or not the timplan names it.
     *
     * The paragraph above covers a class whose lessons are hand-placed. It did
     * not cover the school in the screenshot: every lesson on a teaching group
     * (4ma1, 4sv1, 4no1 …) and not one on the class itself. Such a class has no
     * requirement, no preserved lesson, and so no entry here — and a group not
     * in `groups` is a group the engine owes no lunch. Its children were in the
     * building all along; their meal was never placed, and the sittings the
     * engine DID place — for the teaching groups, headcount 0 — were dropped at
     * persist because a pupil eats with their class. Zero rows, and a notice
     * saying no lunch had been placed for the year.
     *
     * A class is a class by `kind`, read here once and reused for the spans
     * below. Fetched before the membership queries because those are scoped to
     * this list, and a class's pupils have to be counted for its headcount.
     */
    const allGroups = await tx.studentGroup.findMany({
      where: { academicYearId },
      select: { id: true, gradeLevel: true, kind: true, name: true, halfOfId: true, replacesSubjectId: true },
    });
    // What the school calls each thing, for the refusal on its way back.
    //
    // ONE MAP OVER EVERY KIND OF ID, because a refusal names whatever it is
    // about and the ids are unique across the tables. A class is its own
    // name; a timplan row has none of its own and is named the way the
    // Timplan page names it, by subject and group. Nothing here is ever sent
    // to the engine, which sees anonymous tokens throughout.
    //
    // NO PERSON'S NAME GOES IN. firstName/lastName are marked PII in the
    // schema, and this map ends up denormalised into OptimizationJobs.conflicts
    // — a copy that no rename or deletion would ever reach. A reservation is
    // named by what it reserves and when, below.
    const nameById = new Map<string, string>();
    for (const group of allGroups) {
      if (typeof group.name === 'string' && group.name.length > 0) {
        nameById.set(group.id, group.name);
      }
    }
    // A timplan row carries no name of its own, and is named the way the app
    // already speaks it: `requirements.cellLabel` is "{subject} för {group}",
    // the aria-label on exactly this cell. Unique by construction — the
    // schema's @@unique(schoolId, academicYearId, studentGroupId, subjectId)
    // means group + subject names one row inside a läsår. The groups go in
    // first, above, because this reads them.
    for (const requirement of rawRequirements) {
      const subject = requirement.subject?.name;
      if (!subject) continue;
      nameById.set(requirement.id, requirementName(subject, nameById.get(requirement.studentGroupId)));
      const roomTypeId = requirement.subject.requiredRoomTypeId;
      const roomType = requirement.subject.requiredRoomType?.name;
      if (roomTypeId && roomType) nameById.set(roomTypeId, roomType);
    }
    // A block is named by the name the school gave it ("Språkval åk 7"), like a
    // class. Read only when a row of the year is in one, so a school that has
    // written no block asks the database nothing more than it did.
    //
    // And the block each takes the times of (same-times.ts), read with it: a
    // spring block on its autumn block's times is a link only while both hold
    // a row of the year.
    const blockIds = [
      ...new Set(rawRequirements.flatMap((r) => (r.blockId ? [r.blockId] : []))),
    ];
    let links: SameTimesLink[] = [];
    if (blockIds.length > 0) {
      const blocks = await tx.teachingBlock.findMany({
        where: { id: { in: blockIds } },
        select: { id: true, name: true, sameTimesAsBlockId: true },
      });
      for (const block of blocks) nameById.set(block.id, block.name);
      links = sameTimesLinks(blocks.map((block) => ({ id: block.id, sameTimesAsBlockId: block.sameTimesAsBlockId ?? null })));
    }
    const homeClassIds = allGroups
      .filter((group) => group.kind === 'CLASS')
      .map((group) => group.id);

    const scheduledGroupIds = [
      ...new Set([
        ...rawRequirements.map((r) => r.studentGroupId),
        ...preservedLessons.map((lesson) => lesson.studentGroupId),
        ...preservedLessons.flatMap((lesson) =>
          lesson.extraGroups.map((entry) => entry.studentGroupId),
        ),
        ...homeClassIds,
      ]),
    ];
    // Who sits where, and so how big each group is and which years it holds.
    // Read through room-eligibility.ts because the room optimisation reads it
    // the same way: a lesson it moves may only land where this run could have
    // put it, and that holds only while both count 7A with one piece of code.
    const rosters = await loadRosters(tx, basis, scheduledGroupIds, allGroups, participantIds);
    const { groupsByStudent, membersByGroup, homeMembers, homeClassOf } = rosters;

    /*
     * Dining-hall headcount, which is deliberately NOT the same number.
     *
     * A child eats once. Ma71's students are already counted in 7A, where their
     * home class is, so Ma71 itself brings nobody to the hall — send its size
     * here and the hall fills up twice over with the same children, and the
     * school is told to build a bigger one.
     *
     * Home-class membership only, therefore: Users.studentGroupId, never
     * StudentGroupMembers. That alone is the whole rule — a teaching group is
     * nobody's home class, so it counts nought without being asked about its
     * kind. Checking the kind as well was strictly worse: it would count a
     * student whose home class had been set to a teaching group nowhere at all,
     * and an undercounted hall sends children to a room with no chairs in it.
     */
    const homeCountByGroup = new Map<string, number>();
    for (const row of homeMembers) {
      if (!row.studentGroupId) continue;
      homeCountByGroup.set(
        row.studentGroupId,
        (homeCountByGroup.get(row.studentGroupId) ?? 0) + 1,
      );
    }

    // Year span per scheduled group, for rooms limited to a stage and for the
    // frames, rasts and sittings that reach a stage. See gradeSpanOf for why it
    // is read off the pupils' home classes rather than off the group.
    //
    // In the nine-year numbering (grade-numbering.ts): frames, rasts, sittings,
    // rooms and årskursregler are school-wide and stated that way for good,
    // so a tioårig läsår's 10A is sent as the 9 a "7–9" frame binds, and the
    // engine compares like with like. The engine contract does not change.
    const numbering = await yearNumberingOf(tx, academicYearId);
    const gradeSpanByGroup = new Map<string, { min: number; max: number }>();
    for (const groupId of scheduledGroupIds) {
      const span = toNioarigSpan(gradeSpanOf(rosters, [groupId]), numbering);
      if (span) gradeSpanByGroup.set(groupId, span);
    }
    // A group the timplan names but whose year cannot be derived is bound by
    // NO frame and NO rast — the engine reads "unknown" as "unrestricted", on
    // purpose. That is how a slöjd group with no members and no gradeLevel of
    // its own gets a lesson laid straight across förmiddagsrasten. Said in the
    // log here and on the generate page, because the grid only ever shows the
    // band and the lesson on top of it, never why.
    const spanless = rawRequirements
      .map((r) => r.studentGroupId)
      .filter((groupId, index, all) => all.indexOf(groupId) === index)
      .filter((groupId) => !gradeSpanByGroup.has(groupId));
    if (spanless.length > 0) {
      this.logger.warn(
        `${spanless.length} group(s) with requirements have no derivable year; frame times and rasts will not bind their lessons [academicYearId=${academicYearId}].`,
      );
    }

    // Groups sharing at least one student can never hold overlapping lessons —
    // that is the whole point of teaching groups being real sets of students
    // rather than labels. One pass over students; each contributes the pairs
    // among its own groups, deduplicated by ordered key.
    const conflictPairKeys = new Set<string>();
    const realGroupConflicts: [string, string][] = [];
    for (const groups of groupsByStudent.values()) {
      if (groups.size < 2) continue;
      const list = [...groups].sort();
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const key = `${list[i]}:${list[j]}`;
          if (!conflictPairKeys.has(key)) {
            conflictPairKeys.add(key);
            realGroupConflicts.push([list[i], list[j]]);
          }
        }
      }
    }
    // A class's halves answer for the pupils they MAY hold (class-halves.ts):
    // each half pairs with its class, and with every group of the class's
    // pupils still placed in no half, and never with its sibling. That is the
    // whole of Halvklasser as the engine sees it — the same pairwise
    // no-overlap it keeps for any two groups, so 7A:1's slöjd and 7A:2's NO
    // may share an hour while nothing else of 7A's may. No new field.
    for (const [first, second] of rosters.halfPairs) {
      const key = `${first}:${second}`;
      if (!conflictPairKeys.has(key)) {
        conflictPairKeys.add(key);
        realGroupConflicts.push([first, second]);
      }
    }

    /*
     * Ersättande grupper (common/replacing-groups.ts): a group's lessons in a
     * subject a replacing group replaces are sat by the group's pupils LESS
     * the replacing group's members — SvA7's pupils are at SvA, not at 7A's
     * svenska. Such a requirement (and such a locked lesson, group by group)
     * answers for a derived key, "7A without SvA7", sent as its pupilGroupId
     * (pupilGroupIds); the key pairs with 7A and everything 7A pairs with but
     * SvA7, so the engine may put SvA7's lessons beside 7A's svenska and
     * nowhere else in 7A's week. Every rule about the class itself — its
     * daily maximum, its unavailable hours, its lunch — still reads the
     * requirement's studentGroupId.
     *
     * A school with no replacing group sends no pupilGroupId and no new
     * pair: the payload is byte for byte what it was.
     */
    const replacedSubjects = replacedSubjectOf(allGroups);
    const replacingOf = replacingBySubject(replacedSubjects);
    const pupilKeyByRequirement = new Map<string, string>();
    const pupilKeysByLesson = new Map<string, string[]>();
    if (replacingOf.size > 0) {
      const partners = new Map<string, Set<string>>();
      for (const [first, second] of realGroupConflicts) {
        for (const [a, b] of [[first, second], [second, first]] as const) {
          const set = partners.get(a);
          if (set) set.add(b);
          else partners.set(a, new Set([b]));
        }
      }
      const shares = (a: string, b: string) => partners.get(a)?.has(b) ?? false;
      // A teaching group (not a half) keeps its members on its own lessons
      // (keptByOf): Svenska fördjupning answers for itself, SvA pupils and all.
      const groupById = new Map(allGroups.map((group) => [group.id, group]));
      const scopeOf = (subjectId: string, groupIds: string[]) => {
        const keptBy = keptByOf(groupById.get(groupIds[0]!));
        return { subjectId, groupIds, ...(keptBy === undefined ? {} : { keptBy }) };
      };
      for (const r of rawRequirements) {
        const key = pupilKeyOf(r.studentGroupId, scopeOf(r.subjectId, [r.studentGroupId]), replacingOf, shares);
        if (key !== r.studentGroupId) pupilKeyByRequirement.set(r.id, key);
      }
      for (const lesson of preservedLessons) {
        const groupIds = [lesson.studentGroupId, ...lesson.extraGroups.map((entry) => entry.studentGroupId)];
        // A pupil named on the lesson stays on it, so their replacing group
        // is not left out of it (the engine is told nothing else of them).
        const namedIn = replacingGroupsOfNamed(
          (lesson.participants ?? []).map((entry) => entry.studentId),
          (pupil) => groupsByStudent.get(pupil) ?? [],
          replacedSubjects,
        );
        const keys = pupilKeysOf(scopeOf(lesson.subjectId, groupIds), replacingOf, shares, namedIn);
        if (keys.some((key, index) => key !== groupIds[index])) pupilKeysByLesson.set(lesson.id, keys);
      }
      const derived = [...pupilKeyByRequirement.values(), ...[...pupilKeysByLesson.values()].flat()];
      for (const [first, second] of replacementPairs(derived, (groupId) => partners.get(groupId) ?? [])) {
        const key = `${first}:${second}`;
        if (!conflictPairKeys.has(key)) {
          conflictPairKeys.add(key);
          realGroupConflicts.push([first, second]);
        }
      }
      // Named for a refusal that reaches the school through one: "7A utan SvA7".
      for (const key of derived) {
        const parsed = parseDerivedKey(key);
        if (!parsed || nameById.has(key)) continue;
        const base = nameById.get(parsed.groupId);
        const without = parsed.replacing.map((id) => nameById.get(id)).filter((name): name is string => !!name);
        if (base) nameById.set(key, without.length > 0 ? `${base} utan ${without.join(' och ')}` : base);
      }
    }

    // How much of the weekly demand is already placed by hand: coveringLessons
    // (locked-coverage.ts, over lockCoversDemand), where the rule and both
    // directions of its error are.

    // Keyed on the demand a lesson answers, which one requirement per (year,
    // group, subject) — TeachingRequirement's own unique key — makes
    // unambiguous. The lessons themselves rather than a count, because whether
    // any of them cancels anything is a question about the requirement's
    // period and cannot be answered until the requirement is in hand.
    // A lesson of two classes answers both their posts (lesson-posts.ts): 7B's
    // is not laid once more beside the lesson 7B already sits in with 7A.
    // Överlämningen: the half of a lesson before a handover's date is still the earlier teacher's, and answers the post as the successor's (handover-history.ts).
    // For the DEMAND only: the fixed lessons the engine plans around keep the teachers on their rows, who are the ones in those weeks.
    const history = await readHandoverHistory(tx, rawRequirements);
    const preservedByDemand = lessonsByPost(preservedLessons, (lesson, studentGroupId) => history.seenAsNow(lesson, studentGroupId));
    const kindOfPreserved = (lesson: (typeof preservedLessons)[number]): string => lessonKindOf(lessonMinutes(lesson.startTime, lesson.endTime), lesson.teacherId);

    // The lessons still to place, one length each (locked-coverage.ts): a
    // uniform requirement loses one lesson per covering lock, as it always
    // did; a split one loses the length each lock answers. Worked out for
    // every row before any is sent, because a block is judged over all its
    // members.
    const remainingOf = new Map<string, number[]>();
    // Delade lektioner: on a shared row, the teacher of each lesson left, in
    // remainingOf's order (coverLockedSharedLessons); absent on every other.
    const teachersLeftOf = new Map<string, (string | null)[]>();
    // Förlagda poster: what the judge asks of each post with förläggningar for
    // OVER_DEMAND (its locks and the lessons its rows place, per teacher on a
    // shared post: judgeDemandOf, the one function every judge of a row asks),
    // and its lessons with nothing förlagt, for the engine's released week
    // (AnonymousPlacements).
    const judgeDemandOfPost = new Map<string, PlacementDemand>();
    // Fästa lektioner: pinned förläggningar no lesson of the post's entry was left for (placed-lessons.ts, pinnedPlacesOf).
    const unplacedPins: PlacedLessonRow[] = [];
    const releasedOf = new Map<string, number[]>();
    // Delade lektioner: the released lessons' teachers (the released entry's
    // lessonTeacherIds).
    const releasedTeachersOf = new Map<string, (string | null)[]>();
    // The kept lessons that run some of their post's weeks and answer none of it: the post is laid in full beside them, and the check before a run says so.
    const besideOfPosts: {
      groupName: string;
      subjectName: string;
      studentGroupId: string;
      beside: { lesson: WeeklyLesson & { studentGroupId: string; startTime: Date; endTime: Date }; weeks: SharedWeeks }[];
    }[] = [];
    const overPosts: OverPostView[] = [];
    const otherTeacherPosts: OtherTeacherPostView[] = [];
    for (const r of rawRequirements) {
      // A förläggning never covers as a lock does: a pair of odd and even
      // rows is one lesson between them (placedMinutes, below).
      // Halvor av en lektion som delats från en vecka svarar posten tillsammans (coveringGroups).
      const kept = (preservedByDemand.get(`${r.studentGroupId}:${r.subjectId}`) ?? []).filter((lesson) => !placedIds.has(lesson.id));
      const answering = coveringGroups(kept, r, kindOfPreserved);
      const covering = answering.map((group) => group[0]!);
      const beside = lessonsBesidePost(kept, answering, r);
      if (beside.length > 0) besideOfPosts.push({ groupName: nameById.get(r.studentGroupId) ?? '', subjectName: r.subject?.name ?? '', studentGroupId: r.studentGroupId, beside });
      const over = overBySharing(covering, r);
      if (over) {
        overPosts.push({
          groupName: nameById.get(r.studentGroupId) ?? '',
          subjectName: r.subject?.name ?? '',
          has: covering.length,
          gives: r.lessonsPerWeek,
          shared: over
            .map((lesson) => ({ className: nameById.get(lesson.studentGroupId) ?? '', dayOfWeek: lesson.dayOfWeek, startTime: lesson.startTime.toISOString().slice(11, 16), endTime: lesson.endTime.toISOString().slice(11, 16) }))
            .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime)),
        });
      }
      // Samläsning: a lesson of another class that none of the post's teachers holds takes one of their lessons; where that leaves them fewer than the post gives, the check says it.
      const byOthers = answering.flatMap((group) => group.find((lesson) => isSharedInto(lesson, r) && heldByOtherTeacher(lesson, r)) ?? []);
      if (byOthers.length > 0 && answering.length - byOthers.length < r.lessonsPerWeek) {
        otherTeacherPosts.push({
          groupName: nameById.get(r.studentGroupId) ?? '',
          subjectName: r.subject?.name ?? '',
          lessons: byOthers
            .map((lesson) => ({ className: nameById.get(lesson.studentGroupId) ?? '', dayOfWeek: lesson.dayOfWeek, startTime: lesson.startTime.toISOString().slice(11, 16), endTime: lesson.endTime.toISOString().slice(11, 16) }))
            .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime)),
        });
      }
      // The post's lessons less the locks and then the förläggningar, counted in post-demand.ts: the figure the
      // week of förläggningar shows the school before a run is the one this sends.
      const coveringLocks = covering.map((lesson) => ({
        minutes: lessonMinutes(lesson.startTime, lesson.endTime),
        teacherId: lesson.teacherId ?? null,
      }));
      // What the post asks of the engine is its lessons less the locks and the förläggningar that are locks; a pinned lesson stays in it.
      const placedOfPost = { minutes: placedMinutes.get(r.id), taught: placedTaught.get(r.id) };
      const demand = demandLeftOf(r, coveringLocks, placedOfPost);
      remainingOf.set(r.id, demand.left.map((lesson) => lesson.minutes));
      // Delade lektioner: the teacher of each lesson left, in remainingOf's order.
      if (demand.shared) teachersLeftOf.set(r.id, demand.left.map((lesson) => lesson.teacherId));
      const judgedOfPost = { minutes: judgedMinutes.get(r.id), taught: judgedTaught.get(r.id) };
      if (judgedOfPost.minutes !== undefined) {
        const shared = sharedIntoLocksOf(r, kept.map((lesson) => ({ ...lesson, minutes: lessonMinutes(lesson.startTime, lesson.endTime) })));
        judgeDemandOfPost.set(r.id, judgeDemandOf(r, coveringLocks, judgedOfPost, shared));
      }
      if (demand.placed) {
        releasedOf.set(r.id, demand.afterLocks.map((lesson) => lesson.minutes));
        if (demand.shared) releasedTeachersOf.set(r.id, demand.afterLocks.map((lesson) => lesson.teacherId));
      }
    }
    // The läsår's days are read only when there is such a lesson: one with no week of its own in the year gives no week too many.
    const daysOfYear = besideOfPosts.length > 0 ? await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { startDate: true, endDate: true } }) : null;
    const besidePosts: BesidePostView[] = besideOfPosts.flatMap(({ groupName, subjectName, studentGroupId, beside }) => {
      const inYear = daysOfYear ? besideInYear(beside, daysOfYear) : beside;
      const filedUnder = (lesson: { studentGroupId: string }) => (isSharedInto(lesson, { studentGroupId }) ? (nameById.get(lesson.studentGroupId) ?? '') : undefined);
      return inYear.length > 0 ? [besidePostView(groupName, subjectName, inYear, filedUnder)] : [];
    });
    // Överlämningen: the posts that change teacher ahead, by name. The school's day is read only for a year that has a handed-over post.
    let handovers: HandoverPostView[] = [];
    if (!history.isEmpty) {
      const today = todayInZone(await schoolTimezone(tx, schoolId)).toISOString().slice(0, 10);
      const subjectNames = new Map(rawRequirements.map((r) => [r.subjectId, r.subject?.name ?? '']));
      handovers = handoverViews(history, today, (id) => nameById.get(id) ?? '', (id) => subjectNames.get(id) ?? '');
    }
    const demandOf = new Map(rawRequirements.map((r) => [r.id, `${r.studentGroupId}:${r.subjectId}`]));
    const rowById = new Map(rawRequirements.map((r) => [r.id, r]));
    // The lessons that hold a member's post back in its block (answeringOrOwn): what judgeBlocks counts and what the refusal may name.
    const holding = (id: string) => answeringOrOwn(preservedByDemand.get(demandOf.get(id) ?? '') ?? [], rowById.get(id)!, kindOfPreserved);
    const blocks = judgeBlocks(
      rawRequirements,
      (id) => remainingOf.get(id)?.length ?? 0,
      (id) => holding(id).length,
      links,
    );

    /*
     * Two blocks on the same times, both with every lesson to place
     * (blocks.mirrored): the leader's posts are sent and the follower's are
     * not; each follower post is written at the times of its leader post in
     * the same subject once the answer is back (mirrorLessons). Whether they
     * still fit together is judged here, and a pair that does not refuses the
     * run by name (sameTimesRefusal, which prepareSchedule answers after
     * the partly locked blocks, which answer first).
     */
    const mirrors: Mirror[] = [];
    const mirroredIds = new Set<string>();
    const leaderPlans = new Map<string, MirrorPlan>();
    // A/B-veckor: every post of a sent link, by leader post (alternatingWeeksOf).
    const linkRowsOf = new Map<string, (typeof rawRequirements)[number][]>();
    let sameTimesRefusal: HttpException | null = null;
    const followerIds = new Set(links.map((link) => link.followerBlockId));
    // Halvklasser: a half's class, so one subject read by the halves in turn
    // can be held for the whole class (same-times.ts, holdsClass).
    const halfOfById = new Map(allGroups.map((group) => [group.id, group.halfOfId ?? null]));
    const sameTimesRow = (r: (typeof rawRequirements)[number]) => sameTimesRowOf(r, halfOfById);
    for (const link of blocks.mirrored.values()) {
      const membersOf = (blockId: string) => rawRequirements.filter((r) => r.blockId === blockId);
      const followers = membersOf(link.followerBlockId);
      const judgement = planMirror(
        membersOf(link.leaderBlockId).map(sameTimesRow),
        followers.map(sameTimesRow),
        followerIds.has(link.leaderBlockId),
      );
      if (!judgement.ok) {
        sameTimesRefusal ??= sameTimesRefusalOf(judgement, link, nameById);
        continue;
      }
      mirrors.push(...judgement.plan.mirrors);
      for (const follower of followers) mirroredIds.add(follower.id);
      const linkRows = [...membersOf(link.leaderBlockId), ...followers];
      for (const leaderId of judgement.plan.adults.keys()) {
        leaderPlans.set(leaderId, judgement.plan);
        linkRowsOf.set(leaderId, linkRows);
      }
    }

    /*
     * Delade lektioner in a parallel block: the engine starts the k-th lesson
     * of each member with the k-th of the others, which loses nothing while a
     * member's lessons are interchangeable — one teacher's, or one member
     * split and the rest each one teacher's, whose lessons can be laid
     * against the split one's in any order. Two members split between
     * teachers are not: Anna's lesson tied to Carl's where only Anna's beside
     * Dana's fits refuses a week that has a timetable. So such a block is
     * refused by name before anything is sent, as the engine refuses a block
     * it cannot hold.
     */
    let splitBlockRefusal: HttpException | null = null;
    for (const blockId of blocks.sent) {
      const split = rawRequirements.filter(
        (r) => r.blockId === blockId && new Set(teachersLeftOf.get(r.id) ?? []).size > 1,
      );
      if (split.length < 2) continue;
      const [first, second] = [...split].sort((a, b) => (a.id < b.id ? -1 : 1));
      const params = {
        block: nameById.get(blockId) ?? blockId,
        requirement: nameById.get(first!.id) ?? first!.id,
        other: nameById.get(second!.id) ?? second!.id,
      };
      splitBlockRefusal ??= new HttpException(
        {
          message:
            `${params.block}: ${params.requirement} and ${params.other} both have their lessons split between ` +
            'teachers, and the lessons of a block are placed together one by one. Give one of them one teacher ' +
            'again, or take it out of the block.',
          code: BLOCK_MEMBERS_SPLIT,
          params,
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    // The pupil keys the requirements below are sent with, for the pupils'
    // cohorts (pupilGapsOf): a derived key's pupils sit its lessons.
    const sentPupilKeys = new Set<string>();
    /*
     * Terminer: when each entry's times are held, by its anonymous id — its
     * post's own dates, and for a leader post those of every post of its link
     * too, for alternatingWeeksOf's reason: the engine holds a follower's
     * teacher, group and room through DIFFERENT leader posts, so each of them
     * is held wherever any post of the link runs. Left to its own dates, the
     * autumn's leader post would hand its hour back in the spring while the
     * follower sat there. Read into periods further down (yearPeriodsOf).
     */
    const heldWindowsOf = new Map<string, HeldWindow[]>();
    const windowOf = (row: { startDate: Date | null; endDate: Date | null }): HeldWindow => ({
      startDate: dayOf(row.startDate),
      endDate: dayOf(row.endDate),
    });
    /*
     * One post's entry: the lessons left to place, and the locks whose
     * weekdays the post's rule counts. `sent` is the entry the engine places;
     * the other is a förlagd post's released form (AnonymousPlacements), the
     * same entry with the förläggningar's lessons back and their weekdays out,
     * which the engine places only to explain a refusal — so it records
     * nothing the sent payload's readers (the cohorts, the sole teachers) use.
     */
    const entryOf = (
      r: (typeof rawRequirements)[number],
      remainingLengths: readonly number[],
      locks: NonNullable<ReturnType<typeof preservedByDemand.get>>,
      sent: boolean,
      // A shared post's lessons' teachers in remainingLengths' order, when not teachersLeftOf's (the released form).
      teachersOf?: readonly (string | null)[],
    ): AnonymousRequirement[] => {
      // A mirrored post is written at its leader post's times, never sent.
      if (mirroredIds.has(r.id)) return [];
      const remaining = remainingLengths.length;
      if (remaining <= 0) return [];
      // A uniform remainder is today's entry exactly — no list, and the one
      // length as minutesPerLesson. Only a remainder of two or more lengths
      // carries the list, with its count and its longest as the scalars.
      const split = canonicalShape(remainingLengths);
      // A leader post holds its follower's lessons too (same-times.ts): the
      // room the larger of its half and the follower's in its subject needs,
      // the longer buffers of its own group's two posts, the stricter rule,
      // and the follower's teachers the leader block lacks in an empty place.
      const plan = leaderPlans.get(r.id);
      const bySubject = plan ? rowById.get(plan.sameSubject.get(r.id) ?? '') : undefined;
      const byGroup = plan ? rowById.get(plan.sameGroup.get(r.id) ?? '') : undefined;
      // One subject read by the halves in turn: the first half's post is sat
      // by the whole class as far as the engine knows, so the second half is
      // free at its times for its own lessons there (same-times.ts). This
      // overrides a replacing group's derived key: the class pairs with the
      // replacing group too, so its lessons are kept off these times as
      // well. That costs the week room, never puts a pupil in two places.
      const heldClass = plan?.holdsClass.get(r.id);
      const pupilKey = heldClass ?? pupilKeyByRequirement.get(r.id);
      if (pupilKey !== undefined && sent) sentPupilKeys.add(pupilKey);
      const adults = plan?.adults.get(r.id) ?? { teacherId: r.teacherId, coTeacherId: r.coTeacherId };
      // Delade lektioner: each lesson left with its own teacher. Two or more
      // teachers send the list, and the scalar is its first; one sends that
      // teacher alone — a share's, when the lead's lessons are all locked —
      // and no list, the entry a post with one teacher always had. A shared
      // post in a mirrored pair keeps its list, and its co-teacher place holds
      // at most the one extra teacher the follower needs (same-times.ts); its
      // teacher place is the list, which `adults` never fills.
      const teachersLeft = teachersOf ?? teachersLeftOf.get(r.id);
      /*
       * FÄSTA LEKTIONER: the post's förläggningar with no room, as the places of the lessons this entry sends
       * (pinnedPlacesOf), in the order the engine reads them. Never on the released form of a post (the engine
       * releases the pins with the locks and places that form only to explain a refusal). A post in a parallel
       * block has its block's lessons here, one for each lesson of the block, in the same order for every member and
       * so at the same place k in every member's lessons, which is what the engine asks of a block (PLACED_LESSONS_OF_BLOCK_DIFFER);
       * a row of the post's own in a block is refused by name (BLOCK) before the engine is woken. A block that is not
       * sent as a block (one member) sends them as the pins they are.
       */
      const pinRows = sent ? (pinnedByPost.get(r.id) ?? []) : [];
      const pinned =
        pinRows.length > 0
          ? pinnedPlacesOf(
              remainingLengths.map((minutes, index) => ({
                minutes,
                teacherId: teachersLeft ? (teachersLeft[index] ?? null) : null,
              })),
              pinRows,
              (roomId) => anonId(roomAnonMap, roomId),
            )
          : null;
      if (pinned) unplacedPins.push(...pinned.unplaced);
      const lessonTeacherIds =
        teachersLeft && new Set(teachersLeft).size > 1
          ? teachersLeft.map((id) => (id === null ? null : anonId(teacherAnonMap, id)))
          : null;
      const leadTeacher = teachersLeft ? teachersLeft[0]! : adults.teacherId;
      if (teachersLeft && !lessonTeacherIds && sent) soleTeachers.set(anonId(requirementAnonMap, r.id), leadTeacher);
      const needs = widerNeeds(
        roomNeedsOf(rosters, { groupIds: [r.studentGroupId] }, r.subject, numbering),
        bySubject ? roomNeedsOf(rosters, { groupIds: [bySubject.studentGroupId] }, bySubject.subject, numbering) : null,
      );
      // Ämnesfördelning: the row's own rule or its subject's, each half sent
      // only when set — see AnonymousRequirement.maxLessonsPerDay. The locked
      // weekdays go with a rule and never without one, and they are EVERY
      // preserved lesson of the row, not only the ones that cancel demand
      // above: a lesson locked on odd weeks is still on Monday in the weeks it
      // runs, and the engine, which reads lockedDays with no weeks, counts it
      // there in both — the stricter reading.
      const rule = stricterRule(
        effectiveDistribution(r, r.subject),
        bySubject ? effectiveDistribution(bySubject, bySubject.subject) : null,
      );
      // Samläsning: a lesson of another class that answers nothing of the post is no locked day of it (answeringOrOwn).
      const lockedDays = hasDistributionRule(rule)
        ? answeringOrOwn(locks, r, kindOfPreserved).map((lesson) => lesson.dayOfWeek as DayOfWeek).sort((a, b) => a - b)
        : [];
      heldWindowsOf.set(anonId(requirementAnonMap, r.id), [r, ...(linkRowsOf.get(r.id) ?? [])].map(windowOf));
      return [
        {
          id: anonId(requirementAnonMap, r.id),
          subjectId: anonId(subjectAnonMap, r.subjectId),
          studentGroupId: anonId(groupAnonMap, r.studentGroupId),
          // Ersättande grupper: who sits it, when not all of the group (above);
          // the whole class, for a half's post that holds its sibling (above).
          ...(pupilKey !== undefined ? { pupilGroupId: anonId(groupAnonMap, pupilKey) } : {}),
          // A/B-veckor: the weeks the post's times are held in, for every
          // post of its link too (alternatingWeeksOf). Sent only on an
          // alternating post, so every other entry is what it was.
          ...((weeks) => (weeks ? { recurrence: weeks } : {}))(alternatingWeeksOf(r, linkRowsOf.get(r.id))),
          teacherId: leadTeacher ? anonId(teacherAnonMap, leadTeacher) : null,
          lessonsPerWeek: remaining,
          // The longest REMAINING length: r.minutesPerLesson for a uniform
          // requirement, as before, and 40 for 1 × 80 + 1 × 40 with the 80
          // locked — the lesson the engine is actually asked to place.
          minutesPerLesson: split.minutesPerLesson,
          ...(split.lessonLengths.length > 0 ? { lessonLengths: split.lessonLengths } : {}),
          // Forwarded as they stand, beside the length and not folded into it:
          // the engine has to place 60 minutes of teaching and keep the class
          // clear for 90, and a sum would lose which of the two it was told.
          minutesBefore: byGroup ? Math.max(r.minutesBefore, byGroup.minutesBefore) : r.minutesBefore,
          minutesAfter: byGroup ? Math.max(r.minutesAfter, byGroup.minutesAfter) : r.minutesAfter,
          ...(rule.maxLessonsPerDay !== null ? { maxLessonsPerDay: rule.maxLessonsPerDay } : {}),
          ...(rule.minDaysBetween !== null ? { minDaysBetween: rule.minDaysBetween } : {}),
          ...(lockedDays.length > 0 ? { lockedDays } : {}),
          // Sent only for a block of two or more with every lesson to place —
          // see judgeBlocks — so a school without blocks sends the payload it
          // always sent, and an engine that predates the key never meets it.
          ...(r.blockId && blocks.sent.has(r.blockId)
            ? { blockId: anonId(blockAnonMap, r.blockId) }
            : {}),
          studentGroupSize: needs.studentGroupSize,
          minGradeLevel: needs.minGradeLevel,
          maxGradeLevel: needs.maxGradeLevel,
          requiredRoomType: needs.requiredRoomTypeId
            ? anonId(roomTypeAnonMap, needs.requiredRoomTypeId)
            : null,
          coTeacherId: adults.coTeacherId ? anonId(teacherAnonMap, adults.coTeacherId) : null,
          ...(lessonTeacherIds ? { lessonTeacherIds } : {}),
          // Sent only on a post with a pinned lesson, so every other entry is byte for byte what it was.
          ...(pinned?.places ? { pinnedLessons: pinned.places } : {}),
        },
      ];
    };
    const requirements: AnonymousRequirement[] = rawRequirements.flatMap((r) =>
      entryOf(r, remainingOf.get(r.id) ?? [], preservedByDemand.get(`${r.studentGroupId}:${r.subjectId}`) ?? [], true),
    );
    // Förlagda poster: each post with förläggningar as it would be with none —
    // its locks counted, its förläggningar's lessons back, their weekdays out.
    const releasedRequirements: AnonymousRequirement[] = rawRequirements.flatMap((r) => {
      const released = releasedOf.get(r.id);
      if (!released) return [];
      const locks = (preservedByDemand.get(`${r.studentGroupId}:${r.subjectId}`) ?? []).filter(
        (lesson) => !placedIds.has(lesson.id),
      );
      return entryOf(r, released, locks, false, releasedTeachersOf.get(r.id));
    });

    // Previous (unlocked) placements → minimal-disruption re-optimization.
    // Mapped to their requirement via (group, subject); lessons whose
    // requirement no longer exists (or is fully locked) are skipped.
    const anonReqByDemand = new Map<string, string>();
    for (const r of rawRequirements) {
      const anon = requirementAnonMap.get(r.id);
      if (anon) anonReqByDemand.set(`${r.studentGroupId}:${r.subjectId}`, anon);
    }
    const unlockedLessons = await tx.masterLesson.findMany({
      where: { academicYearId, isLocked: false },
      select: {
        subjectId: true,
        studentGroupId: true,
        dayOfWeek: true,
        startTime: true,
      },
    });
    const previousLessons: AnonymousPreviousLesson[] = unlockedLessons.flatMap(
      (lesson) => {
        const anonReq = anonReqByDemand.get(
          `${lesson.studentGroupId}:${lesson.subjectId}`,
        );
        if (!anonReq) return [];
        return [
          {
            requirementId: anonReq,
            dayOfWeek: lesson.dayOfWeek as DayOfWeek,
            startTime: this.timeToString(lesson.startTime),
          },
        ];
      },
    );

    // The payload's id for each lock, by the lesson's own: the pupils' cohorts
    // name the locks they sit by it (pupilGapsOf), and nothing else reads it.
    const fixedIdByLesson = new Map<string, string>();
    const fixedLessons: AnonymousFixedLesson[] = preservedLessons.map((lesson) => ({
      id: anonId(fixedIdByLesson, lesson.id),
      teacherId: lesson.teacherId ? anonId(teacherAnonMap, lesson.teacherId) : null,
      coTeacherId: lesson.coTeacherId
        ? anonId(teacherAnonMap, lesson.coTeacherId)
        : null,
      studentGroupId: anonId(groupAnonMap, lesson.studentGroupId),
      roomId: lesson.roomId ? anonId(roomAnonMap, lesson.roomId) : null,
      dayOfWeek: lesson.dayOfWeek as DayOfWeek,
      startTime: this.timeToString(lesson.startTime),
      endTime: this.timeToString(lesson.endTime),
      extraGroupIds: lesson.extraGroups.map((entry) =>
        anonId(groupAnonMap, entry.studentGroupId),
      ),
      // Ersättande grupper: who sits it, group by group, when a replacing
      // group takes some of them elsewhere (above).
      ...(pupilKeysByLesson.has(lesson.id)
        ? { pupilGroupIds: pupilKeysByLesson.get(lesson.id)!.map((key) => anonId(groupAnonMap, key)) }
        : {}),
      // A/B-veckor: a lock of odd or even weeks only holds its window then.
      // Sent only on such a lock. A dated lock's periods are added further
      // down, once the läsår is read (yearPeriodsOf).
      ...((weeks) => (weeks ? { recurrence: weeks } : {}))(alternatingWeeksOf(lesson)),
      // Undantag med flit: sent only on a lock whose lesson an administrator let stand over the class's meal.
      ...(exemptFromLunch(lesson) ? { exemptFromLunch: true as const } : {}),
    }));

    /*
     * Who the dining hall has to seat.
     *
     * One entry per group the week concerns, carrying only how many children it
     * brings to lunch. Its own list rather than a field on each requirement,
     * because the fact belongs to the group: hanging it off requirements meant a
     * class whose lessons were all placed by hand disappeared from the count
     * along with its requirements, while its children kept eating.
     */
    // HOME CLASSES ONLY. `groups` is who eats, and a pupil eats once, with their
    // class. A teaching group here would be a second mandatory meal for the
    // same children — thirty minutes reserved on Ma71's day for a lunch nobody
    // takes there, and an INFEASIBLE with a lunch cause on the day it does not
    // fit. Its lessons still keep the class's meal clear, through the shared-
    // pupil pairs below.
    //
    // AND ONLY THE CLASSES THAT ARE AT SCHOOL THIS WEEK: a class eats when the
    // week holds a lesson its pupils sit in — a requirement or a locked lesson
    // on the class itself, or on a teaching group one of its pupils belongs
    // to. For one release every class of the year was sent, on the argument
    // that a class in the register is a class in the building. A school that
    // was scheduling two classes as a trial, with the other eighteen entered
    // and full of pupils but without a single lesson, had all twenty sent
    // to the hall: 480 children in 100 seats, and it was told, in a second, by
    // arithmetic, that its dining hall could not feed two classes of twenty-four.
    // The register says who exists; the timplan says who is here.
    const lessonGroupIds = new Set<string>([
      ...rawRequirements.map((r) => r.studentGroupId),
      ...preservedLessons.map((lesson) => lesson.studentGroupId),
      ...preservedLessons.flatMap((lesson) =>
        lesson.extraGroups.map((entry) => entry.studentGroupId),
      ),
    ]);
    // A half's lessons are its class's pupils' lessons, placed in it or not:
    // a class whose week is only its halves' slöjd still eats.
    for (const group of allGroups) {
      if (group.halfOfId && lessonGroupIds.has(group.id)) lessonGroupIds.add(group.halfOfId);
    }
    const classesWithAParticipant = new Set<string>();
    for (const studentId of participantIds) {
      const homeClass = homeClassOf.get(studentId);
      if (homeClass) classesWithAParticipant.add(homeClass);
    }
    const atSchool = (classId: string): boolean => {
      if (lessonGroupIds.has(classId)) return true;
      if (classesWithAParticipant.has(classId)) return true;
      for (const studentId of membersByGroup.get(classId) ?? []) {
        for (const groupId of groupsByStudent.get(studentId) ?? []) {
          if (lessonGroupIds.has(groupId)) return true;
        }
      }
      return false;
    };
    const homeClassSet = new Set(homeClassIds);
    const groups: AnonymousGroup[] = scheduledGroupIds
      .filter((groupId) => homeClassSet.has(groupId) && atSchool(groupId))
      .map((groupId) => ({
      id: anonId(groupAnonMap, groupId),
      lunchHeadcount: homeCountByGroup.get(groupId) ?? 0,
      // The same span the requirements carry, sent on the group as well: a
      // sitting and a frame both reach a stage, and a MEAL has no requirement
      // to read one off. Null for a group whose years cannot be derived — the
      // engine reads that as "unknown" and leaves it the school-wide window.
      minGradeLevel: gradeSpanByGroup.get(groupId)?.min ?? null,
      maxGradeLevel: gradeSpanByGroup.get(groupId)?.max ?? null,
    }));

    // Fetch rooms. The name and the type's name are read for the way BACK —
    // a refusal that names a room should name it the way the Salar page does
    // — and never forwarded: what the engine gets is capacity, an anonymous
    // type token and the year span.
    const rawRooms = await tx.room.findMany({
      where: {
        school: {
          academicYears: { some: { id: academicYearId } },
        },
      },
      select: {
        id: true,
        capacity: true,
        roomTypeId: true,
        minGradeLevel: true,
        maxGradeLevel: true,
        // Restid i generatorn: sent only when the walk is on, below.
        siteId: true,
        // Placeringsregler: the building (a token, only when a school limits
        // buildings a day holds) and the shared mark (only while rule 3 is on),
        // both below.
        building: true,
        canBeShared: true,
        // Same reason as the subject's name above: for the way back, never
        // for the engine.
        name: true,
        roomType: { select: { name: true } },
      },
    });
    for (const room of rawRooms) {
      if (room.name) nameById.set(room.id, room.name);
      if (room.roomTypeId && room.roomType?.name) {
        nameById.set(room.roomTypeId, room.roomType.name);
      }
    }

    /*
     * The school's lunch rules, read inside this same RLS transaction.
     *
     * They used to live in one administrator's browser, so a colleague
     * generating the schedule ran under different rules without knowing it. A
     * disabled row is read as no rule at all rather than as a lunch of zero
     * minutes — "we have not decided" and "we decided against" both mean the
     * engine should not reserve anything.
     */
    const lunchSettings = await tx.lunchSetting.findUnique({
      where: { schoolId },
      select: {
        lunchEnabled: true,
        lunchStartTime: true,
        lunchEndTime: true,
        lunchMinutes: true,
        diningSeats: true,
        maxLessonsPerDayPerGroup: true,
        generatorKeepsTravelTime: true,
        generatorKeepsPupilGapsDown: true,
        generatorKeepsConsecutiveTeaching: true,
        ...PLACEMENT_SETTINGS_SELECT,
      },
    });
    const storedRules: ScheduleRules | null = !lunchSettings
      ? null
      : {
          ...(lunchSettings.lunchEnabled
            ? {
                lunchStartTime: this.timeToString(lunchSettings.lunchStartTime),
                lunchEndTime: this.timeToString(lunchSettings.lunchEndTime),
                lunchMinutes: lunchSettings.lunchMinutes,
                ...(lunchSettings.diningSeats !== null
                  ? { diningSeats: lunchSettings.diningSeats }
                  : {}),
              }
            : {}),
          ...(lunchSettings.maxLessonsPerDayPerGroup !== null
            ? {
                maxLessonsPerDayPerGroup:
                  lunchSettings.maxLessonsPerDayPerGroup,
              }
            : {}),
        };

    // Soft room wishes. Anonymised like everything else: the engine sees ids
    // it cannot resolve, and the weights that order them.
    const rawPreferences = await tx.roomPreference.findMany({
      select: {
        id: true,
        subjectId: true,
        kind: true,
        minGradeLevel: true,
        maxGradeLevel: true,
        roomTypeId: true,
        weight: true,
        rooms: { select: { roomId: true } },
      },
    });

    /*
     * Restid i generatorn: the walk between the school's skolområden, kept by
     * the generator only when the school's Skolregler say so. Read only then —
     * a school that has not turned it on asks nothing more than it did — and
     * sent only when there is a figure: the walks, and each room's site
     * beside them, every site anonymised like a room type. Off, or on without
     * a figure, the payload is the one it was (no `siteTravelTimes`, no
     * `siteId`), and so is the engine's model.
     *
     * Every row as stored, a 0 included: the engine counts a walk the way
     * common/site-travel.ts does (a figure above zero between two different
     * sites), and one reading of the rule is enough.
     */
    const siteAnonMap = new Map<string, string>();
    const travelRows = lunchSettings?.generatorKeepsTravelTime
      ? await tx.siteTravelTime.findMany({
          where: { schoolId },
          select: { siteAId: true, siteBId: true, minutes: true },
          orderBy: [{ siteAId: 'asc' }, { siteBId: 'asc' }],
        })
      : [];
    const siteTravelTimes: AnonymousSiteTravelTime[] = travelRows.map((row) => ({
      siteAId: anonId(siteAnonMap, row.siteAId),
      siteBId: anonId(siteAnonMap, row.siteBId),
      minutes: row.minutes,
    }));


    /*
     * Placeringsregler: which rules are on, and what each room says of them.
     * The building of a room is an opaque token (one per distinct name, per
     * request; the school's own words never leave) and is sent only by a
     * school that limits the buildings a day holds, and only on a room that has one:
     * no building is itself a value, the main house, told by the key's
     * absence. A room is `shareable` only while rule 3 is on, when the room is
     * marked and has a capacity. All off, nothing is added to any room.
     */
    const placementModes = placementModesOf(lunchSettings);
    const buildingAnonMap = new Map<string, string>();
    const roomsOn = { buildings: limitsBuildings(lunchSettings), shared: placementModes.shared !== null };
    const rooms: AnonymousRoom[] = rawRooms.map((r) => ({
      id: anonId(roomAnonMap, r.id),
      capacity: r.capacity,
      type: r.roomTypeId ? anonId(roomTypeAnonMap, r.roomTypeId) : null,
      minGradeLevel: r.minGradeLevel,
      maxGradeLevel: r.maxGradeLevel,
      ...(siteTravelTimes.length > 0 && r.siteId !== null
        ? { siteId: anonId(siteAnonMap, r.siteId) }
        : {}),
      ...roomPlacementOf(r, roomsOn, (building) => anonId(buildingAnonMap, building)),
    }));
    const shareableRoomIds = new Set(
      rawRooms
        .filter((r) => roomPlacementOf(r, { buildings: false, shared: roomsOn.shared }, () => '').shareable === true)
        .map((r) => r.id),
    );

    const roomPreferences: AnonymousRoomPreference[] = rawPreferences.map((p) => {
      // Only rooms the payload actually carries: one no longer scheduled points
      // at nothing the engine can see.
      //
      // Dropping them is right for a WISH and a silent weakening for a LOCK: a
      // lock whose rooms all vanish here becomes a rule naming nothing, and the
      // engine reads that as "no restriction" rather than as "impossible". Kept
      // and reported instead — the unresolved count rides along so the caller
      // can say which rule stopped meaning what it says.
      const roomIds = p.rooms
        .map((entry) => roomAnonMap.get(entry.roomId))
        .filter((id): id is string => Boolean(id));
      if (p.kind === 'LOCK' && roomIds.length < p.rooms.length) {
        this.logger.warn(
          `Room lock ${p.id} names ${p.rooms.length - roomIds.length} room(s) ` +
            `no longer in the payload; the lock is narrower than it reads.`,
        );
      }
      return {
        id: anonId(requirementAnonMap, p.id),
        subjectId: anonId(subjectAnonMap, p.subjectId),
        kind: p.kind,
        minGradeLevel: p.minGradeLevel,
        maxGradeLevel: p.maxGradeLevel,
        roomType: p.roomTypeId ? anonId(roomTypeAnonMap, p.roomTypeId) : null,
        roomIds,
        weight: p.weight,
      };
    });

    // Fetch availability constraints (drop reason text field). An uppdrag's
    // slot only in its own läsår — see constraintsOfYear.
    const rawConstraints = await tx.availabilityConstraint.findMany({
      where: {
        school: {
          academicYears: { some: { id: academicYearId } },
        },
        AND: [constraintsOfYear(academicYearId)],
      },
      select: {
        id: true,
        resourceType: true,
        userId: true,
        roomId: true,
        studentGroupId: true,
        minGradeLevel: true,
        maxGradeLevel: true,
        dayOfWeek: true,
        date: true,
        startTime: true,
        endTime: true,
        type: true,
      },
    });

    // A dated årskursregel is stated in the numbering of the läsår its own day
    // falls in. The read above has no date window, so last year's prao is
    // here beside this year's, each read by its own läsår.
    const numberingOnDay = rawConstraints.some((c) => c.resourceType === 'GRADE_LEVEL' && c.date)
      ? await dayNumberingOf(tx, academicYearId)
      : () => 'NIOARIG' as const;

    const constraints: AnonymousConstraint[] = rawConstraints.flatMap(
      (c): AnonymousConstraint[] => {
        const common = {
          // Through the map, not a fresh uuid. A bare randomUUID() here was an
          // id that existed in no table in either id space: the engine put it
          // in `constraintIds` and in the sentence it wrote, and what came out
          // the other end could not be looked up by the school, by this
          // gateway, or by a developer holding the database.
          id: anonId(constraintAnonMap, c.id),
          resourceKind: c.resourceType as ResourceKind,
          dayOfWeek: c.dayOfWeek as DayOfWeek | null,
          date: c.date ? c.date.toISOString().slice(0, 10) : null,
          startTime: this.timeToString(c.startTime),
          endTime: this.timeToString(c.endTime),
          kind: c.type as ConstraintKind,
        };

        // A year range names no resource, so it carries its bounds instead and
        // the engine matches them against each group's own span. Fanning it out
        // to one rule per class here was the alternative: twelve classes across
        // five weekdays is sixty rows for what an admin wrote as one line, and
        // the payload is capped at five thousand.
        //
        // The group spans are sent in NIOARIG (gradeSpanByGroup). A weekly
        // årskursregel is school-wide and NIOARIG already; a dated one (a
        // prao day) is stated in the numbering of the läsår its day falls in
        // (numberingOnDay) and is read into NIOARIG here.
        if (c.resourceType === 'GRADE_LEVEL') {
          const stated = common.date === null ? 'NIOARIG' : numberingOnDay(common.date);
          return [
            {
              ...common,
              minGradeLevel: toNioarig(c.minGradeLevel, stated),
              maxGradeLevel: toNioarig(c.maxGradeLevel, stated),
            },
          ];
        }

        const resourceId = c.userId
          ? anonId(teacherAnonMap, c.userId)
          : c.roomId
            ? anonId(roomAnonMap, c.roomId)
            : c.studentGroupId
              ? anonId(groupAnonMap, c.studentGroupId)
              : null;

        // A row whose declared type has no matching id used to be forwarded
        // with a freshly minted uuid the engine could never match against
        // anything: the rule saved, listed and constrained nothing, silently.
        // The API refuses to write one now; a survivor from before that check
        // is dropped here rather than sent as a lie.
        if (resourceId === null) {
          this.logger.warn(
            `Skipping constraint ${c.id}: ${c.resourceType} names no resource.`,
          );
          return [];
        }

        return [{ ...common, resourceId }];
      },
    );

    // Delade lokaler och lärare: the other schools' hold on this school's
    // teachers and rooms, as reservations beside the school's own
    // (other-school-holds.ts). Only on a teacher or room this payload already
    // carries: a hold on anybody else holds nothing the engine places. A
    // school without another school of its huvudman adds none, and its
    // payload is what it was.
    const otherSchoolHolds = new Map<string, OtherSchoolHold>();
    for (const hold of (await readOtherSchoolHolds(tx, academicYearId, schoolId)).holds) {
      const resourceId = hold.resourceKind === 'TEACHER' ? teacherAnonMap.get(hold.resourceId) : roomAnonMap.get(hold.resourceId);
      if (resourceId === undefined) continue;
      otherSchoolHolds.set(hold.holdId, hold);
      constraints.push({
        id: anonId(constraintAnonMap, hold.holdId),
        resourceKind: hold.resourceKind,
        resourceId,
        dayOfWeek: hold.dayOfWeek as DayOfWeek,
        date: null,
        startTime: hold.startTime,
        endTime: hold.endTime,
        kind: 'UNAVAILABLE',
      });
    }

    // Ramtider. School-scoped like the constraints above, and read through the
    // same year -> school hop rather than a schoolId the caller supplied, so a
    // request for another school's year cannot pull this school's rows.
    //
    // Nothing to anonymise: a frame names a span of years, which is a property
    // of the timetable and not of a person or a room.
    const rawFrames = await tx.frameTime.findMany({
      where: { school: { academicYears: { some: { id: academicYearId } } } },
      select: {
        minGradeLevel: true,
        maxGradeLevel: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        changeoverMinutes: true,
      },
    });

    const frameTimes: AnonymousFrameTime[] = rawFrames.map((frame) => ({
      minGradeLevel: frame.minGradeLevel,
      maxGradeLevel: frame.maxGradeLevel,
      dayOfWeek: frame.dayOfWeek as DayOfWeek | null,
      startTime: this.timeToString(frame.startTime),
      endTime: this.timeToString(frame.endTime),
      changeoverMinutes: frame.changeoverMinutes,
    }));

    // Lunchsittningar. School-scoped like the frames above and read through the
    // same year -> school hop, so a request for another school's year cannot
    // pull this school's rows. Nothing to anonymise: a sitting names a span of
    // years, not a person or a room.
    const rawServings = await tx.lunchServing.findMany({
      where: { school: { academicYears: { some: { id: academicYearId } } } },
      select: {
        minGradeLevel: true,
        maxGradeLevel: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        seats: true,
      },
    });

    const lunchServings: AnonymousLunchServing[] = rawServings.map((serving) => ({
      minGradeLevel: serving.minGradeLevel,
      maxGradeLevel: serving.maxGradeLevel,
      dayOfWeek: serving.dayOfWeek as DayOfWeek | null,
      startTime: this.timeToString(serving.startTime),
      endTime: this.timeToString(serving.endTime),
      seats: serving.seats,
    }));

    // Meals the school placed by hand. YEAR-scoped, like every sitting: this
    // is what the school decided against one läsår's lessons. Anonymised
    // through the group map, and a row whose class the map does not know is
    // left out — the engine would have no lunch variable to pin for it.
    const handSittings = await tx.lunchSitting.findMany({
      where: { academicYearId, isGenerated: false },
      select: { studentGroupId: true, dayOfWeek: true, startTime: true },
    });
    const lunchPlacements: AnonymousLunchPlacement[] = handSittings.flatMap((sitting) => {
      const anonymous = groupAnonMap.get(sitting.studentGroupId);
      return anonymous === undefined
        ? []
        : [
            {
              studentGroupId: anonymous,
              dayOfWeek: sitting.dayOfWeek as DayOfWeek,
              startTime: this.timeToString(sitting.startTime),
            },
          ];
    });

    // Raster. School-scoped and read through the same year -> school hop as the
    // frames and the sittings above, so a request for another school's year
    // cannot pull this school's rows. The NAME is deliberately not sent: the
    // engine subtracts minutes and has nothing to say about what they are
    // called, and every field that reaches it is one more thing that could
    // identify a school in a payload built to be anonymous.
    const rawRasts = await tx.rast.findMany({
      where: { school: { academicYears: { some: { id: academicYearId } } } },
      select: {
        minGradeLevel: true,
        maxGradeLevel: true,
        dayOfWeek: true,
        startTime: true,
        endTime: true,
        requiresLessonBefore: true,
      },
    });

    const rasts: AnonymousRast[] = rawRasts.map((rast) => ({
      minGradeLevel: rast.minGradeLevel,
      maxGradeLevel: rast.maxGradeLevel,
      dayOfWeek: rast.dayOfWeek as DayOfWeek | null,
      startTime: this.timeToString(rast.startTime),
      endTime: this.timeToString(rast.endTime),
      requiresLessonBefore: rast.requiresLessonBefore,
    }));

    /*
     * Lärarnas arbetstid. School-scoped and read through the same year -> school
     * hop as the frames, the sittings and the rasts above, so a request for
     * another school's year cannot pull this school's rows.
     *
     * BOTH IDS ARE ANONYMISED, and they are anonymised differently on purpose.
     * The teacher goes through `teacherAnonMap`, the same map the requirements
     * and the fixed lessons use, so the engine can tell that this rule and that
     * lesson concern one person — and that map is DISCARDED when the request
     * ends, because a refusal about a teacher must never be able to name them.
     * The rule's own id goes through `workRuleAnonMap`, which is kept and
     * reversed on the way back, because the refusal has to name SOMETHING the
     * school can open, and with the person unnameable the row is all there is.
     *
     * A rule whose teacher is not already in the map is LEFT OUT. That teacher
     * appears in no requirement, no fixed lesson and no reservation this year, so
     * the engine has no lesson of theirs to hang an assumption on — and minting a
     * teacher token here would send a rule about somebody the payload never
     * mentions, which is a fresh uuid the engine can match against nothing. Said
     * in the log, because "my lunch rule did nothing" is otherwise invisible.
     *
     * No name, and nothing but numbers and clocks. The engine has nothing to say
     * about what a teacher is called, and every field that reaches it is one more
     * thing that could identify a school in a payload built to be anonymous.
     */
    const rawWorkRules = await tx.teacherWorkRule.findMany({
      where: { school: { academicYears: { some: { id: academicYearId } } } },
      select: {
        id: true,
        userId: true,
        lunchMinutes: true,
        lunchStartTime: true,
        lunchEndTime: true,
        minDailyRestMinutes: true,
        // Lärarens dag: the cap and the wish, set by an administrator who
        // plans (20261123090000). Numbers, like the rest above.
        maxTeachingMinutesPerDay: true,
        preferredFreeDayOfWeek: true,
      },
    });

    let teacherWorkRules: AnonymousTeacherWorkRule[] = rawWorkRules.flatMap(
      (rule): AnonymousTeacherWorkRule[] => {
        const teacherId = teacherAnonMap.get(rule.userId);
        if (teacherId === undefined) {
          this.logger.warn(
            `Skipping work rule ${rule.id}: its teacher has no lesson, reservation ` +
              `or requirement in this year, so there is nothing to hold it against.`,
          );
          return [];
        }
        // A rule that caps a day: the teacher a deviation of the cap is about.
        if (rule.maxTeachingMinutesPerDay !== null) workRuleTeacherIds.set(rule.id, rule.userId);
        return [
          {
            id: anonId(workRuleAnonMap, rule.id),
            teacherId,
            lunchMinutes: rule.lunchMinutes,
            lunchStartTime: rule.lunchStartTime
              ? this.timeToString(rule.lunchStartTime)
              : null,
            lunchEndTime: rule.lunchEndTime
              ? this.timeToString(rule.lunchEndTime)
              : null,
            minDailyRestMinutes: rule.minDailyRestMinutes,
            // Each only when set, never as null: the four above have been
            // on the wire since the list existed, these have not, and a school
            // that sets neither sends what it always sent. A rule holding only
            // one of them (no lunch, no rest) is a rule all the same, and is
            // sent with the four as nulls.
            ...(rule.maxTeachingMinutesPerDay !== null
              ? { maxTeachingMinutesPerDay: rule.maxTeachingMinutesPerDay }
              : {}),
            ...(rule.preferredFreeDayOfWeek !== null
              ? { preferredFreeDay: rule.preferredFreeDayOfWeek as DayOfWeek }
              : {}),
          },
        ];
      },
    );

    /*
     * Deltid in days (TeacherEmployments.maxTeachingDaysPerWeek): the year's
     * posts that set it, and only those. Read the way every other row here is,
     * under the starter's own session, and NOT filtered by whether the starter
     * reads HR: every administrator's arm reads the posts, and a week generated
     * by a schemaläggare without HR-läs must hold the same limits as one
     * generated by rektor, or the timetable would depend on who pressed the
     * button. What a reader is SHOWN of a refusal about it is decided when the
     * run is read (work-days.ts); the rule itself is the same for everybody.
     *
     * The teacher through `teacherAnonMap` and the post through its own kept
     * map, exactly as the work rules above go — and a limit whose teacher
     * this year never mentions is left out and said in the log, for their
     * reason. Whose post it is is kept beside the map (`dayLimitTeacherIds`)
     * and never sent: it is how a refusal about the post can be put in front
     * of a reader with HR-läs with the teacher named, and written to the
     * Läslogg by a Users id.
     */
    /*
     * AND THE WEEKDAYS THE TEACHER'S FIXED LESSONS HOLD, WEEK BY WEEK
     * (lockedWeekdaySets): the lessons sent as fixed placements that the
     * teacher leads or co-teaches, read by their recurrence and dates, which
     * the fixed placement itself does not carry. The engine counts a lesson
     * it places as taught every week, and a weekday as already taught only
     * in the weeks one of these runs on it — not, as it did, every weekday
     * any of them holds as taught in every week, which read a part-timer's
     * Monday and Tuesday in odd weeks and Wednesday and Thursday in even ones
     * as four days spent, and placed a weekly Monday and Wednesday on top.
     * The lessons were read above. The läsår's first and last day bound the
     * weeks read — a null date is the year's own bound, and a week outside it
     * is no week the school has — and are read only when a post has a limit:
     * one statement then, none for a school that sets no days.
     */
    const fixedLessonsOf = (userId: string): TeachingLesson[] =>
      preservedLessons
        .filter((lesson) => lesson.teacherId === userId || lesson.coTeacherId === userId)
        .map((lesson) => ({
          id: lesson.id,
          dayOfWeek: lesson.dayOfWeek,
          startMinutes: clockMinutes(lesson.startTime),
          endMinutes: clockMinutes(lesson.endTime),
          recurrence: lesson.recurrence,
          startDate: lesson.startDate ? lesson.startDate.toISOString().slice(0, 10) : null,
          endDate: lesson.endDate ? lesson.endDate.toISOString().slice(0, 10) : null,
        }));
    const lockedWeekdaysOf = (userId: string, maxDays: number, year: YearSpan | undefined): DayOfWeek[][] =>
      lockedWeekdaySets(fixedLessonsOf(userId), maxDays, year) as DayOfWeek[][];
    /** Whose limit each entry is, by the id it is sent under: for the periods' read below. */
    const dayLimitUsers = new Map<string, string>();
    /*
     * SAMMANHÄNGANDE UNDERVISNING rides on the same read: the limit on
     * teaching in a row is the post's too (20261218090000), HR data beside the
     * days, so it is read here, in the same statement (an OR in the filter, no
     * extra read), under the starter's own session and not filtered by whether
     * the starter reads HR, for the reason the days are not: the week must not
     * depend on who pressed the button. It is the generator's EFFORT and the
     * school's to turn on (LunchSettings.generatorKeepsConsecutiveTeaching,
     * off by default): off, the posts are asked only for their days, and the
     * payload, the model and the Läslogg are the ones a school without the
     * limit gets. On, a limit rides to the engine on the teacher's work-rule
     * entry — the one they have, or one made for the purpose, since the
     * limit sits on no work rule any more — and the notes name the teachers
     * it did not manage (consecutive-wishes.ts), worded per reader
     * (work-days.ts).
     */
    const keepsConsecutive = lunchSettings?.generatorKeepsConsecutiveTeaching === true;
    const rawPosts = await tx.teacherEmployment.findMany({
      where: keepsConsecutive
        ? {
            academicYearId,
            OR: [{ maxTeachingDaysPerWeek: { not: null } }, { maxConsecutiveTeachingMinutes: { not: null } }],
          }
        : { academicYearId, maxTeachingDaysPerWeek: { not: null } },
      select: {
        id: true,
        userId: true,
        maxTeachingDaysPerWeek: true,
        maxConsecutiveTeachingMinutes: true,
        consecutiveBreakMinutes: true,
      },
    });
    const rawDayLimits = rawPosts.filter((post) => post.maxTeachingDaysPerWeek !== null);
    /*
     * TERMINER read the läsår too: its weeks are what the entries' dates are
     * read against (year-periods.ts). Only when some entry sent HAS a date —
     * a post, a post it holds the times of, a lesson kept or förlagd — so a
     * school that dates nothing reads what it read, one statement fewer than
     * this when it sets no days either.
     */
    const lockWindows = preservedLessons.map((lesson) => [windowOf(lesson)]);
    const someEntryIsDated = [...heldWindowsOf.values(), ...lockWindows].some((windows) =>
      windows.some((window) => window.startDate !== null || window.endDate !== null),
    );
    const yearRow =
      rawDayLimits.length > 0 || someEntryIsDated
        ? await tx.academicYear.findUnique({
            where: { id: academicYearId },
            select: { startDate: true, endDate: true },
          })
        : null;
    const yearSpan: YearSpan | undefined = yearRow
      ? { startDate: yearRow.startDate.toISOString().slice(0, 10), endDate: yearRow.endDate.toISOString().slice(0, 10) }
      : undefined;
    const teacherDayLimits: AnonymousTeacherDayLimit[] = rawDayLimits.flatMap(
      (post): AnonymousTeacherDayLimit[] => {
        const teacherId = teacherAnonMap.get(post.userId);
        if (teacherId === undefined) {
          this.logger.warn(
            `Skipping the day limit on post ${post.id}: its teacher has no lesson, reservation ` +
              `or requirement in this year, so there is nothing to hold it against.`,
          );
          return [];
        }
        dayLimitTeacherIds.set(post.id, post.userId);
        // The where admits no null.
        const maxTeachingDaysPerWeek = post.maxTeachingDaysPerWeek as number;
        const id = anonId(dayLimitAnonMap, post.id);
        dayLimitUsers.set(id, post.userId);
        return [
          {
            id,
            teacherId,
            maxTeachingDaysPerWeek,
            lockedWeekdays: lockedWeekdaysOf(post.userId, maxTeachingDaysPerWeek, yearSpan),
          },
        ];
      },
    );
    /*
     * The limits on teaching in a row, for the teachers this year mentions
     * (a limit whose teacher it never mentions is left out and said in the
     * log, for the days' reason). Each is merged into that teacher's work-rule
     * entry or, when they have none, becomes an entry of its own with the
     * lunch and rest as nulls — the contract is the engine's, unchanged. Whose
     * limit it is is kept in real ids for the notes (consecutiveWishes) and
     * never sent.
     */
    const consecutiveWishes: ConsecutiveWish[] = [];
    const consecutiveTeacherIds: string[] = [];
    for (const post of keepsConsecutive ? rawPosts : []) {
      if (post.maxConsecutiveTeachingMinutes === null || post.consecutiveBreakMinutes === null) continue;
      const teacherId = teacherAnonMap.get(post.userId);
      if (teacherId === undefined) {
        this.logger.warn(
          `Skipping the limit on teaching in a row on post ${post.id}: its teacher has no lesson, ` +
            `reservation or requirement in this year, so there is nothing to hold it against.`,
        );
        continue;
      }
      const limit = {
        maxConsecutiveTeachingMinutes: post.maxConsecutiveTeachingMinutes,
        consecutiveBreakMinutes: post.consecutiveBreakMinutes,
      };
      const existing = teacherWorkRules.find((rule) => rule.teacherId === teacherId);
      teacherWorkRules = existing
        ? teacherWorkRules.map((rule) => (rule === existing ? { ...rule, ...limit } : rule))
        : [
            ...teacherWorkRules,
            {
              // The engine never refuses a week over the limit, so nothing is
              // read back by this id; it is in the work-rule map all the same,
              // because the candidate basis turns every id in the payload back
              // into a real one (candidate-basis.ts) and the post is the row
              // this entry stands for.
              id: anonId(workRuleAnonMap, post.id),
              teacherId,
              lunchMinutes: null,
              lunchStartTime: null,
              lunchEndTime: null,
              minDailyRestMinutes: null,
              ...limit,
            },
          ];
      consecutiveWishes.push({
        userId: post.userId,
        maxMinutes: post.maxConsecutiveTeachingMinutes,
        breakMinutes: post.consecutiveBreakMinutes,
      });
      consecutiveTeacherIds.push(post.userId);
    }
    // A post's days and its limit on teaching in a row are HR data, and this
    // transaction read them for every teacher whose limit it sends: written to
    // the Läslogg in the read's own transaction, as every read of a post is.
    // Nobody shown them — the engine gets anonymous numbers — but the starter's
    // session read them, and the log is of reads. No limit sent, nothing written.
    const readPosts = [...dayLimitTeacherIds.values(), ...consecutiveTeacherIds];
    await recordRead(tx, 'EMPLOYMENT', readPosts, channel);
    employmentReads?.push(...readPosts);

    /*
     * Elevernas håltimmar: the pupils, as the sets the håltimmesrapport counts
     * a hole for (pupil-cohorts.ts), only when the school's Skolregler say
     * so. Off, nothing is derived and the payload is the one it was. No pupil
     * id is sent: a cohort is a count and the anonymous keys its pupils sit.
     * After the rules and before the pairs, and minting nothing: a group no
     * lesson, lock, meal or rule reached is nothing the engine can read, and
     * an id minted for it here would add pairs below that keep nothing apart.
     */
    const pupilGaps: AnonymousPupilGaps | null = lunchSettings?.generatorKeepsPupilGapsDown
      ? pupilGapsOf({
          rosters,
          homeClassIds,
          groups: allGroups,
          sentPupilKeys,
          locks: preservedLessons.map((lesson) => ({
            id: lesson.id,
            groupIds: [lesson.studentGroupId, ...lesson.extraGroups.map((entry) => entry.studentGroupId)],
            subjectId: lesson.subjectId,
            pupilIds: (lesson.participants ?? []).map((entry) => entry.studentId),
          })),
          buffers: rawRequirements,
          groupId: (realId) => groupAnonMap.get(realId),
          fixedId: (lessonId) => fixedIdByLesson.get(lessonId),
        })
      : null;

    /*
     * Placeringsregler. Rule 1 names the subjects the school marked, by the
     * payload's own subject ids: a subject no sent requirement carries is no
     * rule (the engine would meet an id it has no lesson for), so only marks
     * on subjects of the week are read, and only while rule 1 is on. Rule 3
     * reads the locks too: a lock in a shareable room takes SEATS and not the
     * room, so it says how many pupils sit it, each counted once whatever
     * groups and named pupils it holds (roomNeedsOf, the count the room
     * eligibility uses for a requirement). Rule 2 reads nothing more.
     */
    const subjectsSent = new Set(requirements.map((requirement) => requirement.subjectId));
    const markedSubjects =
      placementModes.edge !== null
        ? await tx.subject.findMany({
            where: { schoolId, OR: [{ notFirstInDay: true }, { notLastInDay: true }] },
            select: { id: true, notFirstInDay: true, notLastInDay: true },
            orderBy: { id: 'asc' },
          })
        : [];
    const placementRules = placementRulesOf({
      settings: lunchSettings,
      markedSubjects,
      subjectId: (realId) => {
        const id = subjectAnonMap.get(realId);
        return id !== undefined && subjectsSent.has(id) ? id : undefined;
      },
      anyShareableRoom: shareableRoomIds.size > 0,
    });
    if (markedSubjects.length > MAX_EDGE_SUBJECTS) {
      this.logger.warn(
        `${markedSubjects.length} subjects are marked for the first/last-lesson rule; the engine takes ${MAX_EDGE_SUBJECTS}, the rest are left out [academicYearId=${academicYearId}].`,
      );
    }
    const fixedLessonsSent: AnonymousFixedLesson[] =
      placementRules?.sharedRooms !== undefined
        ? fixedLessons.map((fixed, index) => {
            const lesson = preservedLessons[index]!;
            if (lesson.roomId === null || !shareableRoomIds.has(lesson.roomId)) return fixed;
            const { studentGroupSize } = roomNeedsOf(
              rosters,
              {
                groupIds: [lesson.studentGroupId, ...lesson.extraGroups.map((entry) => entry.studentGroupId)],
                studentIds: (lesson.participants ?? []).map((entry) => entry.studentId),
              },
              { requiredRoomTypeId: null },
              numbering,
            );
            return { ...fixed, studentCount: Math.min(1000, studentGroupSize) };
          })
        : fixedLessons;

    /*
     * TERMINER: the läsår cut into periods by what is sent, and each entry
     * given the periods it runs in (year-periods.ts has the reading). Over
     * exactly the entries of the payload, in its order — the posts to place,
     * the lessons kept and förlagda, and the förlagda posts as they would be
     * released — so no period is told apart by something the engine never
     * sees. A förläggning carries its post's dates (placedLessonRowsOf), and
     * so its post's periods.
     *
     * Null for a week nothing dates, and then every entry is the object it
     * was: the payload of a school without dated posts is byte for byte what
     * it always sent. The school's breaks are read only here, for a payload
     * that has dates, and take a week with no school day out of the cut
     * (year-periods.ts, weeksWithSchool): a jullov between two terms is no
     * period for the engine to solve.
     */
    const yearPeriods =
      yearSpan && someEntryIsDated
        ? yearPeriodsOf(
            yearSpan,
            [
              ...requirements.map((entry) => heldWindowsOf.get(entry.id)!),
              ...lockWindows,
              ...releasedRequirements.map((entry) => heldWindowsOf.get(entry.id)!),
            ],
            await this.schoolDaysOf(tx, academicYearId, allGroups),
          )
        : null;
    const inPeriods = <E extends object>(entries: readonly E[], offset: number): E[] =>
      entries.map((entry, index) => {
        const mask = yearPeriods?.masks[offset + index];
        return mask ? { ...entry, periods: mask } : entry;
      });
    const requirementsInPeriods = inPeriods(requirements, 0);
    /*
     * LÄRARENS DAG, PERIOD BY PERIOD. A post's days are held against the
     * weekdays the teacher's fixed lessons hold, and with periods those are
     * each period's own (lockedWeekdaySetsByPeriod): a Monday kept in the
     * autumn takes a day of the autumn's weeks and none of the spring's.
     * Sent beside `lockedWeekdays`, which stays what it was, and only for a
     * teacher whose periods or whose odd and even weeks differ — every other
     * limit is the object it was. A year without periods is ONE period, whose
     * sets are told apart by parity alone (a mask of length one): a school with
     * A/B-weeks that dates nothing is held to each week's own days as one that
     * does is (the review of #320, MEDEL-1).
     */
    const teacherDayLimitsInPeriods: AnonymousTeacherDayLimit[] = yearSpan
      ? teacherDayLimits.map((limit) => {
          const lockedWeekdayPeriods = lockedWeekdaySetsByPeriod(
            fixedLessonsOf(dayLimitUsers.get(limit.id)!),
            limit.maxTeachingDaysPerWeek,
            yearSpan,
            yearPeriods?.weekPeriods ?? weekPeriodsOfUndatedYear(yearSpan),
          );
          return lockedWeekdayPeriods
            ? { ...limit, lockedWeekdayPeriods: lockedWeekdayPeriods as AnonymousTeacherDayLimit['lockedWeekdayPeriods'] }
            : limit;
        })
      : teacherDayLimits;
    const fixedLessonsInPeriods = inPeriods(fixedLessonsSent, requirements.length);
    const releasedInPeriods = inPeriods(releasedRequirements, requirements.length + fixedLessonsSent.length);

    /*
     * Förlagda poster: which fixed lessons are förläggningar, and their posts
     * released (AnonymousPlacements) — read by the engine only to name them in
     * a refusal. And the pre-flight: every förläggning judged again with the
     * hand edit's rules (placement-judge.ts), against the lessons this run
     * keeps and against each other, since the week moves under a row after it
     * was saved. One that cannot stand refuses the run by name, before the
     * engine is woken, as a partly locked block does.
     */
    const placements: AnonymousPlacements | undefined =
      lockedPlaced.length === 0
        ? undefined
        : {
            lessons: lockedPlaced.map((row) => ({
              fixedLessonId: fixedIdByLesson.get(row.id)!,
              requirementId: anonId(requirementAnonMap, row.requirementId),
            })),
            requirements: releasedInPeriods,
          };
    let placementsRefusal: AiEngineConflictAnalysis | null = null;
    // The rows that stand closer than the ramtid's minutes, which the pre-flight refuses none of: the cause of a line the engine may answer with (marginCausesOf).
    let marginCauses = new Map<string, AiEngineConflictDetail>();
    if (placedRows.length > 0) {
      if (!this.masters) throw new Error('Förlagda poster need MasterLessonsService to be judged.');
      const tight: TooClose[] = [];
      const verdicts = await judgePlacements(tx, this.masters, {
        academicYearId,
        schoolId,
        gradeNumbering: numbering,
        basis,
        // Each row as every judge of one reads it (judgedRowOf), from its post and its own slot.
        rows: placedRows.map((row) => {
          const slot = {
            dayOfWeek: row.dayOfWeek,
            startMinutes: clockMinutes(row.startTime),
            minutes: row.minutes,
            roomId: row.roomId,
            recurrence: row.recurrence,
            teacherId: row.placementTeacherId,
          };
          // A member's lesson of a block's förläggning is read as the lesson of a post in no block (the judge refuses a
          // row of a post's own in a block), asked whether the block's lessons still fit it (block-placement-judge.ts).
          return row.blockPlacementId !== undefined
            ? { ...judgedRowOf({ ...postById.get(row.requirementId)!, blockId: null }, slot, row.id), blockFit: row.blockFit ?? null }
            : judgedRowOf(postById.get(row.requirementId)!, slot, row.id);
        }),
        beside: [],
        demand: judgeDemandOfPost,
        tooClose: (found) => void tight.push(found),
      });
      marginCauses = marginCausesOf(placedRows, tight, {
        requirement: (realId) => anonId(requirementAnonMap, realId),
        block: (realId) => anonId(blockAnonMap, realId),
      });
      // A pinned lesson the post had no lesson of its length left for: refused by name, as OVER_DEMAND does (the judge says it before).
      for (const row of unplacedPins) {
        const index = placedRows.indexOf(row);
        if (index >= 0 && verdicts[index]?.ok) verdicts[index] = { index, ok: false, reason: 'OVER_DEMAND' };
      }
      placementsRefusal = placementsRefusalOf(placedRows, verdicts, {
        requirement: (realId) => anonId(requirementAnonMap, realId),
        room: (realId) => anonId(roomAnonMap, realId),
        block: (realId) => anonId(blockAnonMap, realId),
      });
    }

    // Anonymize the conflict pairs with the same group map the requirements
    // used, so the engine sees a consistent id space. Pairs whose groups never
    // reached the payload (no requirement and no fixed lesson references them)
    // are dropped — the engine would have nothing to constrain.
    const groupConflicts: [string, string][] = realGroupConflicts.flatMap(
      ([a, b]) => {
        const anonA = groupAnonMap.get(a);
        const anonB = groupAnonMap.get(b);
        return anonA && anonB ? [[anonA, anonB] as [string, string]] : [];
      },
    );

    // A block whose lessons are partly locked, in the ids the payload uses, so
    // it reaches the school through realiseConflicts as the engine's own
    // refusals do. Every member is named, sent or not.
    // And two blocks on the same times one of which the school placed, the
    // two named, under the same summary.
    // Samläsning: a lesson a member's class sits as an extra group is one the block counts, and the class does not see it under itself; the first of them is named.
    const sharedOfBlock = (memberIds: readonly string[]): SharedLessonNamed | undefined => {
      const into = memberIds
        .flatMap((id) => {
          const member = rowById.get(id)!;
          return holding(id).filter((lesson) => isSharedInto(lesson, member)).map((lesson) => ({ member, lesson }));
        })
        .sort((a, b) => a.lesson.dayOfWeek - b.lesson.dayOfWeek || a.lesson.startTime.getTime() - b.lesson.startTime.getTime() || (a.member.studentGroupId < b.member.studentGroupId ? -1 : 1));
      const [first] = into;
      if (!first) return undefined;
      return {
        forClass: nameById.get(first.member.studentGroupId) ?? '',
        sharedSubject: first.member.subject?.name ?? '',
        sharedClass: nameById.get(first.lesson.studentGroupId) ?? '',
        sharedDay: first.lesson.dayOfWeek,
        sharedStart: clockOf(first.lesson.startTime) ?? '',
        sharedEnd: clockOf(first.lesson.endTime) ?? '',
        sharedMore: new Set(into.map((entry) => entry.lesson.id)).size - 1,
      };
    };
    const sharedNamed = (memberIds: readonly string[]) => {
      const shared = sharedOfBlock(memberIds);
      return shared ? { shared } : {};
    };
    const blockRefusal =
      blocks.partlyLocked.length === 0 && blocks.lockedApart.length === 0
        ? null
        : partlyLockedRefusal([
            ...blocks.partlyLocked.map((block) => ({
              block: anonId(blockAnonMap, block.blockId),
              members: block.memberIds.map((id) => anonId(requirementAnonMap, id)),
              locked: block.locked,
              ...sharedNamed(block.memberIds),
            })),
            ...blocks.lockedApart.map((pair) => ({
              block: anonId(blockAnonMap, pair.blockId),
              other: anonId(blockAnonMap, pair.otherBlockId),
              members: pair.memberIds.map((id) => anonId(requirementAnonMap, id)),
              locked: pair.locked,
              ...sharedNamed(pair.memberIds),
            })),
          ]);

    return {
      requirements: requirementsInPeriods,
      rooms,
      constraints,
      frameTimes,
      lunchServings,
      lunchPlacements,
      rasts,
      roomPreferences,
      teacherWorkRules,
      teacherDayLimits: teacherDayLimitsInPeriods,
      fixedLessons: fixedLessonsInPeriods,
      groups,
      previousLessons,
      groupConflicts,
      siteTravelTimes,
      pupilGaps,
      placementRules,
      placements,
      placementsRefusal,
      marginCauses,
      placedRows,
      blockPlacementsKey,
      buildingAnonMap,
      fixedIdByLesson,
      siteAnonMap,
      roomAnonMap,
      requirementAnonMap,
      groupAnonMap,
      headcountByGroup: homeCountByGroup,
      roomTypeAnonMap,
      constraintAnonMap,
      workRuleAnonMap,
      dayLimitAnonMap,
      dayLimitTeacherIds,
      workRuleTeacherIds,
      otherSchoolHolds,
      nameById,
      yearPeriods,
      blockAnonMap,
      blockOfPost: new Map(rawRequirements.flatMap((r): [string, string][] => (r.blockId ? [[r.id, r.blockId]] : []))),
      blockRefusal,
      partialBlockKeys: [...blocks.partlyLocked.flatMap((block) => block.memberIds), ...blocks.lockedApart.flatMap((pair) => pair.memberIds)].flatMap((id) => {
        const key = demandOf.get(id);
        return key === undefined ? [] : [key];
      }),
      pairsRefusal: groupConflicts.length > ENGINE_GROUP_CONFLICTS_LIMIT ? groupConflictsRefusal(groupConflicts.length) : null,
      mirrors,
      // The two ways a block cannot be held, answered the same way.
      sameTimesRefusal: sameTimesRefusal ?? splitBlockRefusal,
      // The free-day wishes, for what the finished timetable is read against
      // (unkeptFreeDayWishes): every rule that states one, sent to the engine
      // or not — a teacher who teaches nothing keeps theirs trivially. The
      // lessons Generera's regeneration keeps are NOT taken from here: they
      // are read by persistMasterLessons, after its delete, as the timetable
      // it leaves. A schemaförslag, which writes nothing, reads them from
      // preservedRows (keptTimetable), which the basis holds still to apply.
      // The nights the locks sent already break, for the line after the run (lockedRestNotes): read off the same lessons the engine is given as locks.
      lockedRestNights: rawWorkRules.flatMap((rule): LockedRestNight[] => {
        const minutes = rule.minDailyRestMinutes;
        if (minutes === null) return [];
        const locks = preservedLessons
          .filter((lesson) => lesson.teacherId === rule.userId || lesson.coTeacherId === rule.userId)
          .map((lesson) => ({
            id: lesson.id,
            dayOfWeek: lesson.dayOfWeek,
            startMinutes: timeColumnMinutes(lesson.startTime),
            endMinutes: timeColumnMinutes(lesson.endTime),
            recurrence: lesson.recurrence,
            startDate: dateColumnDay(lesson.startDate ?? null),
            endDate: dateColumnDay(lesson.endDate ?? null),
          }));
        return lockedNightsShort(minutes, locks, yearSpan).map((night) => ({ ...night, ruleId: rule.id, userId: rule.userId, minutes }));
      }),
      freeDayWishes: rawWorkRules.flatMap((rule): FreeDayWish[] =>
        rule.preferredFreeDayOfWeek === null
          ? []
          : [{ ruleId: rule.id, userId: rule.userId, day: rule.preferredFreeDayOfWeek }],
      ),
      // The limits on teaching in a row the generator was asked to try to
      // keep, in real ids, read against the finished timetable like the wishes
      // above. Empty with the switch off: nothing was asked, so nothing is
      // reported. HR data: they leave this service only as a hidden note or
      // as a note read back from the post for a reader with HR-läs.
      consecutiveWishes,
      gradeNumbering: numbering,
      numberingOnDay,
      // An empty object would send `rules: {}` and read as "rules were
      // considered and came to nothing", which the engine treats the same but
      // a reader of the payload would not.
      storedRules:
        storedRules !== null && Object.keys(storedRules).length > 0
          ? storedRules
          : null,
      teacherAnonMap,
      subjectAnonMap,
      besidePosts: besidePosts.sort((a, b) => a.groupName.localeCompare(b.groupName, 'sv') || a.subjectName.localeCompare(b.subjectName, 'sv')),
      overPosts: overPosts.sort((a, b) => a.groupName.localeCompare(b.groupName, 'sv') || a.subjectName.localeCompare(b.subjectName, 'sv')),
      otherTeacherPosts: otherTeacherPosts.sort((a, b) => a.groupName.localeCompare(b.groupName, 'sv') || a.subjectName.localeCompare(b.subjectName, 'sv')),
      handovers,
      soleTeachers,
      requirementRows: rawRequirements.map((r) => ({
        id: r.id,
        subjectId: r.subjectId,
        studentGroupId: r.studentGroupId,
        teacherId: r.teacherId ?? null,
        coTeacherId: r.coTeacherId ?? null,
        recurrence: r.recurrence,
        startDate: r.startDate ?? null,
        endDate: r.endDate ?? null,
        // Only when there are any: a row nobody shares is the object it always was.
        ...((r.shares ?? []).length > 0 ? { shares: r.shares } : {}),
      })),
      // Named field by field: the participants' pupil ids stay in here. The
      // preserved masters only: a förläggning is no preserved row (placedRows).
      preservedRows: keptLessons.map((lesson) => ({
        id: lesson.id,
        subjectId: lesson.subjectId,
        studentGroupId: lesson.studentGroupId,
        teacherId: lesson.teacherId ?? null,
        coTeacherId: lesson.coTeacherId ?? null,
        dayOfWeek: lesson.dayOfWeek,
        startTime: lesson.startTime,
        endTime: lesson.endTime,
        recurrence: lesson.recurrence,
        startDate: lesson.startDate,
        endDate: lesson.endDate,
        extraGroups: lesson.extraGroups ?? [],
      })),
    };
  }

  /**
   * Turn the anonymous ids in an engine refusal back into real ones.
   *
   * Every named refusal the engine can produce — "A room lock leaves
   * requirement 8f2c… nowhere to go", "No room satisfies capacity/type/years
   * for requirement …" — names an id the engine minted. Forwarded verbatim it
   * is a uuid that exists in no table, which is the state the engine's conflict
   * MESSAGES are still in.
   *
   * A substitution rather than a second implementation of the rule: rebuilding
   * the lock resolution here in TypeScript to phrase a nicer sentence would be
   * two implementations of one meaning, and the one that drifts is the one
   * nobody runs. The engine keeps saying what is wrong; this only restores who
   * it is about.
   */
  private deanonymise(message: string, maps: AnonMaps): string {
    const real = new Map<string, string>();
    for (const map of [
      maps.requirementAnonMap,
      maps.roomAnonMap,
      maps.groupAnonMap,
      maps.roomTypeAnonMap,
      maps.constraintAnonMap,
      maps.workRuleAnonMap,
      maps.lessonAnonMap ?? new Map<string, string>(),
      maps.blockAnonMap ?? new Map<string, string>(),
      maps.dayLimitAnonMap ?? new Map<string, string>(),
    ]) {
      for (const [realId, anonId] of map) real.set(anonId, realId);
    }
    // Only whole uuids are replaced, so a message that happens to contain a
    // uuid-shaped substring of something else is left alone.
    return message.replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      (found) => real.get(found) ?? found,
    );
  }

  /**
   * POST an anonymised payload to one of the engine's routes.
   *
   * Public, and taking the path, because the room optimisation calls a second
   * route with exactly the same needs: the service key, the timeout, and the
   * three failures told apart below. A copy of this method would be a second
   * place that forgets one of them — which is how "unreachable" and "answered
   * with an error" were once the same sentence.
   *
   * `maps` turns ids in a refusal back into ones the school can look up; pass
   * the maps the payload was built with.
   *
   * `timeoutMs` is this call's whole wait, in place of AI_ENGINE_TIMEOUT_MS —
   * for the rxjs timeout AND the module's axios timeout, which would otherwise
   * cut a longer call off at the default first. A schemaförslag sets it from
   * the budget it gives the solver; every other caller passes nothing and
   * waits exactly as before.
   */
  async callAiEngine<TResponse>(
    path: string,
    payload: object,
    maps: AnonMaps,
    /**
     * `fellBack` is filled in, for a caller that wants to say so, when the call had to be sent again without a field the
     * engine is too old for and the answer is the same week laid without it (startLessons, M9).
     * `signal` aborts the call when whoever it is made for has gone: the connection is closed, which the engine reads and
     * stops its search by, and the call ends as clientGone() and not as an engine that could not be reached (g711 M1).
     */
    options: { timeoutMs?: number; fellBack?: { startLessons?: boolean }; signal?: AbortSignal } = {},
  ): Promise<TResponse> {
    const url = `${this.aiConfig.baseUrl}${path}`;
    // THE CALL'S WAIT, stated for the module's client AND for rxjs below, from one number: the caller's
    // own (a schemaförslag call, a plan), else the engine's ceiling for the route and a margin, else
    // AI_ENGINE_TIMEOUT_MS as it was set. It was the module's default for every call that stated none.
    const route = routeOf(path);
    // An engine that has said nothing yet (it was not up when the API started) is asked again, at most
    // every half minute, before a call is waited for: the wait of an API with no AI_ENGINE_TIMEOUT_MS is
    // counted from what the engine says, and 120 s is not what a 180 s budget needs.
    await this.timing?.ensure();
    // A wait the caller stated is held to the road's limit too: the road closes a call that sends nothing
    // whoever chose its length (a candidate's, a plan's), and the engine's answer must be inside it.
    const pathLimitSeconds = this.aiConfig.pathIdleLimitSeconds;
    const neededMs = options.timeoutMs ?? this.unclampedWaitMsFor(route);
    const waitMs = clampToPath(neededMs, pathLimitSeconds);
    // A wait the road's limit shortened: if it runs out, the road is why, and the run says so (ENGINE_PATH_CLOSED).
    const heldByRoad = waitMs < neededMs;
    if (options.timeoutMs === undefined) this.timing?.noteWait(route);
    // THE REQUEST CARRIES ITS DEADLINE, to an engine that said it can take it: the engine then answers
    // inside this wait (a shorter search if its settings need more) and not by a 503 this call has
    // stopped waiting for. Never to an engine that did not say: its models forbid fields they do not know.
    if (
      route === 'optimize' &&
      this.timing?.supportsDeadline() === true &&
      (payload as { deadlineSeconds?: unknown }).deadlineSeconds === undefined
    ) {
      payload = { ...payload, deadlineSeconds: deadlineSecondsOf(waitMs) };
    }
    // A deadline the caller stated for itself (the analysis of a refusal asks for 195 s of a wait of 200 s) is held to the
    // wait too: a road that leaves less than that shortens the wait, and an engine told to answer after it has gone
    // answers nobody. It is only ever made shorter.
    const statedDeadline = (payload as { deadlineSeconds?: unknown }).deadlineSeconds;
    if (typeof statedDeadline === 'number' && statedDeadline > deadlineSecondsOf(waitMs)) {
      payload = { ...payload, deadlineSeconds: deadlineSecondsOf(waitMs) };
    }
    const carriesDeadline = (payload as { deadlineSeconds?: unknown }).deadlineSeconds !== undefined;
    const carriesSearch = (payload as { search?: unknown }).search !== undefined;
    const carriesRelaxation = (payload as { relaxation?: unknown }).relaxation !== undefined;
    const carriesPlacements = (payload as { placements?: unknown }).placements !== undefined;
    const carriesStartLessons = (payload as { startLessons?: unknown }).startLessons !== undefined;
    // Undantag med flit: a lock that carries the key. Sent only on a lock whose lesson stands over its class's meal on purpose.
    const carriesLunchExemption = ((payload as { fixedLessons?: { exemptFromLunch?: unknown }[] }).fixedLessons ?? []).some(
      (lock) => lock.exemptFromLunch !== undefined,
    );
    // Fästa lektioner: a requirement that carries the key. The released forms under `placements` never do.
    const carriesPins = ((payload as { requirements?: { pinnedLessons?: unknown }[] }).requirements ?? []).some(
      (requirement) => requirement.pinnedLessons !== undefined,
    );
    // Terminer: a payload with a mask always carries the periods' lengths too. A day limit's sets by
    // period (and by parity: in a year nothing dates they are a mask of one period, with no lengths) are
    // as new to an older engine, which refuses them as an unknown field.
    const carriesPeriods =
      (payload as { periodWeeks?: unknown }).periodWeeks !== undefined ||
      ((payload as { teacherDayLimits?: { lockedWeekdayPeriods?: unknown }[] }).teacherDayLimits ?? []).some(
        (limit) => limit.lockedWeekdayPeriods !== undefined,
      );

    // When the call began, for how long it had gone on when it ended (closedByRoad, ENGINE_PATH_CLOSED's figures).
    const startedAt = Date.now();
    try {
      const response = await firstValueFrom(
        this.http
          .post<TResponse>(url, payload, {
            headers: {
              'X-API-Key': this.aiConfig.apiKey,
              'Content-Type': 'application/json',
            },
            // The engine answers where it is configured and nowhere else. A 3xx
            // is followed by default, with the headers, so the service key
            // would leave for whatever address the redirect named. With none
            // followed a 3xx is an answer axios rejects like any other
            // non-2xx, and lands in the branch below that says the engine
            // answered with an error.
            maxRedirects: 0,
            // The module's own client waits what AI_ENGINE_TIMEOUT_MS says (120 s when it is unset), and a
            // call that waits by that adds nothing: Generera's call has always been exactly that. One that
            // waits by anything else (the engine's own ceiling, a candidate's budget) states it, or the
            // client would cut it off at the default first.
            ...(waitMs !== (this.aiConfig.timeoutMs ?? FALLBACK_WAIT_MS) ? { timeout: waitMs } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          })
          .pipe(
            timeout(waitMs),
            /*
             * Three different failures, told apart, because they need three
             * different things done about them.
             *
             * "Returned an error" used to cover two of them. An AxiosError with
             * no `response` is a request that never arrived — the engine
             * refused the connection, or the host does not resolve — and
             * reporting that as the engine having answered sent whoever read
             * the log looking at the engine's own logs, which are empty because
             * it was never running. That is the ordinary case locally: the
             * engine is a separate service and it is easy to forget to start.
             *
             * The status is kept from the response where there is one, because
             * a 400 from the engine means this request was wrong and a 500
             * means the engine broke, and flattening both into 502 loses the
             * only thing that separates them.
             */
            catchError((error: unknown) => {
              // THE CALL WAS ABORTED BY US: its caller has gone. First, since an aborted request has no response and would be read as an engine that could not be reached.
              if (options.signal?.aborted) throw clientGone();
              // THE WAIT RAN OUT, by either clock. rxjs's timeout() and the HTTP client's own `timeout` are given
              // the same number of milliseconds (above), and the client's fires first: measured against a server
              // that never answers, 40 of 40 calls ended in an AxiosError "timeout of Nms exceeded" (ECONNABORTED,
              // no response) and none in a TimeoutError. Read as "unreachable" it told a school that the engine was
              // never reached, and that it may have been restarted, after a wait of four minutes it had answered
              // nothing in; and engineMayStillBeSolving said nothing was running.
              if (error instanceof TimeoutError || (error instanceof AxiosError && isAxiosTimeout(error))) {
                // How long this call waited, and how long the engine says a plain request can take when it has
                // said: both go with the run's error. ENGINE_PATH_CLOSED (pathClosed) carries elapsedSeconds, pathLimitSeconds and
                // engineCeilingSeconds; ENGINE_WAIT_EXPIRED, below, carries waitSeconds and engineCeilingSeconds (g705, g434 L-3).
                const engineSays = route === 'optimize' ? this.engineCeilingSeconds : undefined;
                // A wait the road's limit had shortened is the road's doing, whatever the engine was still doing:
                // the run says what the road holds and not that "the wait is a setting of the service".
                if (heldByRoad && pathLimitSeconds !== undefined) {
                  throw this.pathClosed(Date.now() - startedAt, pathLimitSeconds, engineSays, 'WAIT');
                }
                throw new ServiceUnavailableException({
                  message: 'The AI engine did not respond in time.',
                  code: ENGINE_WAIT_EXPIRED,
                  params: {
                    waitSeconds: Math.round(waitMs / 1000),
                    ...(engineSays !== undefined ? { engineCeilingSeconds: Math.round(engineSays) } : {}),
                  },
                });
              }
              if (error instanceof AxiosError) {
                // THE ROAD CLOSED IT, near the limit it is known to close a silent call at: before "unreachable" and
                // before "returned an error", which is what the school read on 2026-11-23 and could do nothing with.
                if (
                  closedByRoad(
                    {
                      status: error.response?.status,
                      bodyCode: (error.response?.data as { code?: unknown } | null | undefined)?.code,
                      errorCode: error.code,
                    },
                    Date.now() - startedAt,
                    pathLimitSeconds,
                  ) &&
                  pathLimitSeconds !== undefined
                ) {
                  throw this.pathClosed(Date.now() - startedAt, pathLimitSeconds, route === 'optimize' ? this.engineCeilingSeconds : undefined, 'ROAD');
                }
                if (error.response === undefined) {
                  this.logger.error(
                    `AI engine unreachable at ${this.aiConfig.baseUrl} [${error.code ?? 'no code'}]`,
                  );
                  throw new ServiceUnavailableException({ message: ENGINE_UNREACHABLE, code: ENGINE_NOT_REACHED });
                }
                /*
                 * A 3xx is no answer to this request. None is followed
                 * (maxRedirects above), and an engine that redirects is one
                 * the address points at wrongly, which is the gateway's
                 * trouble and not the client's: 502, the status this file
                 * already gives a bad answer from upstream. Forwarding the
                 * engine's own 302 would tell the client to go somewhere
                 * else, for a place it never asked for, with no Location to
                 * go to. The status is logged and the Location is not, and
                 * the engine's body is not read: it is the generic sentence
                 * whatever it says.
                 */
                if (error.response.status < 400) {
                  this.logger.error(
                    `AI engine at ${this.aiConfig.baseUrl} answered ${error.response.status}; a redirect is not followed`,
                  );
                  throw new HttpException({ message: ENGINE_ERROR, code: ENGINE_UNAVAILABLE_CODE }, HttpStatus.BAD_GATEWAY);
                }
                // What came back when it says nothing a school may read: the status alone tells an edge's 502 from the
                // engine's own 500, and nothing logged it, so the run of 2026-11-23 left no number to read. The body's
                // code is logged only as being a string (the engine's are) or not (an edge's is a number or none).
                if (error.response.status >= 500) {
                  const bodyCode = (error.response.data as { code?: unknown } | null | undefined)?.code;
                  this.logger.warn(
                    `AI engine at ${this.aiConfig.baseUrl} answered ${error.response.status}` +
                      (typeof bodyCode === 'string' ? ` (${bodyCode})` : ', with no code of the engine in the body'),
                  );
                }
                /*
                 * The engine's own sentence, not a generic one.
                 *
                 * Every named refusal the engine can produce — a lesson length
                 * off the grid, a lunch an availability rule leaves no room
                 * for, a frame too tight for its own stage — arrived here and
                 * was replaced by "The AI engine returned an error.", which
                 * tells a school nothing it can act on. The messages exist and
                 * name the requirement, the group and the day; they were simply
                 * thrown away one layer below the screen that shows them.
                 *
                 * Only the message is forwarded, and only when it is a string:
                 * the engine's error body is {code, message}, and passing the
                 * object through would put a JSON blob in a toast. A 5xx from
                 * the engine keeps the generic text — an internal failure's
                 * detail is ours to read in the logs, not the school's.
                 */
                const body = error.response.data as {
                  message?: unknown;
                  details?: { code?: unknown; params?: unknown; errors?: unknown } | null;
                } | null;
                /*
                 * An engine older than `search`. Its models forbid fields they
                 * do not know, so the request is refused whole with a 422 that
                 * names the field — the deploy order the contract allows (the
                 * engine ships with the API, from the same merge) leaves a few
                 * minutes in which a schemaförslag run meets one. Said as what
                 * it is, so the run fails with a sentence a school can wait
                 * out rather than "validation failed". Only a request that
                 * carried `search`, and only that exact refusal: any other
                 * 422 is this gateway's mistake and keeps its own sentence.
                 */
                // An engine older than `deadlineSeconds`, though it said it can take it: it was rolled back
                // after the times were read. Sent again below without the field, and the times read again.
                if (error.response.status === 422 && carriesDeadline && refusesField(body, 'deadlineSeconds')) {
                  throw new EngineLacksDeadline();
                }
                if (error.response.status === 422 && carriesSearch && refusesField(body, 'search')) {
                  throw new HttpException(
                    {
                      message:
                        'Schemamotorn är äldre än API:t och kan inte ta fram schemaförslag ännu. Försök igen om några minuter.',
                      code: ENGINE_LACKS_CANDIDATES,
                    },
                    HttpStatus.SERVICE_UNAVAILABLE,
                  );
                }
                /*
                 * The same for an engine older than `relaxation` (Bästa möjliga
                 * schema). A request that carries it carries `search` too, so an
                 * engine that predates only the newer field is told apart by the
                 * field the 422 names.
                 */
                if (error.response.status === 422 && carriesRelaxation && refusesField(body, 'relaxation')) {
                  throw engineLacksBestEffort();
                }
                /*
                 * An engine older than fästa lektioner: before the others, because its refusal names the
                 * key beside whatever else it predates, and the week must not be sent again without a
                 * pin the school laid (ENGINE_LACKS_PINNED_LESSONS).
                 */
                if (error.response.status === 422 && carriesPins && refusesPinnedLessons(body)) {
                  throw engineLacksPinnedLessons();
                }
                /*
                 * And for an engine older than terminer (`periods`,
                 * `periodWeeks`): before `placements`, because sending the
                 * request again without the förläggningar' names would only
                 * meet this refusal a second time.
                 */
                if (error.response.status === 422 && carriesPeriods && refusesPeriods(body)) {
                  throw engineLacksPeriods();
                }
                // And older than `placements`: sent again without it, below.
                if (error.response.status === 422 && carriesPlacements && refusesField(body, 'placements')) {
                  throw new EngineLacksPlacements();
                }
                // And older than `startLessons` (Ett schema som start): sent again without it, below, and the run says so.
                if (error.response.status === 422 && carriesStartLessons && refusesField(body, 'startLessons')) {
                  throw new EngineLacksStartLessons();
                }
                // And older than `exemptFromLunch` on a lock: sent again without it, below. Each of the two sends the week again without what
                // it names and nothing else, and each reads `carries…` off the payload it is sent, so an engine older than both is answered
                // once for each and the third call carries neither: the two never send each other's field again.
                if (error.response.status === 422 && carriesLunchExemption && refusesLunchExemption(body)) {
                  throw new EngineLacksLunchExemption();
                }
                // The engine's own ceiling, from any of its four routes: said as what it is
                // (ENGINE_TIMED_OUT). By the code, or by the sentence for an engine older than the code.
                if (error.response.status === HttpStatus.SERVICE_UNAVAILABLE && isEngineCeilingBody(body)) {
                  // What the engine said of its times may have changed, which is what a ceiling that was not
                  // expected says: read them again, and do not wait for it.
                  void this.timing?.refresh();
                  // Where the engine's solve was when its ceiling fell, said in the run's params (flat, as a
                  // refusal's are): an engine older than the field sends none, and the error is then as it was.
                  const where = engineCeilingParams(body);
                  throw new HttpException(
                    {
                      message: route === 'optimize' || route === null ? ENGINE_TIMED_OUT_MESSAGE : ENGINE_TIMED_OUT_OTHER_MESSAGE,
                      code: ENGINE_TIMED_OUT,
                      ...(where !== undefined ? { params: where } : {}),
                    },
                    HttpStatus.SERVICE_UNAVAILABLE,
                  );
                }
                const readable =
                  error.response.status < 500 && typeof body?.message === 'string';
                const detail = readable
                  ? this.deanonymise(body.message as string, maps)
                  : ENGINE_ERROR;
                // The refusal's own name and values travel with it, so the
                // screen can say in Swedish what the engine said in English.
                // An object body rather than a string: Nest returns it as the
                // response body, where `message` is still where every reader
                // of this API already looks.
                const named: { code?: string; params?: Record<string, string | number> } =
                  readable && body?.details && typeof body.details.code === 'string'
                    ? {
                        code: body.details.code,
                        params: {
                          ...yearGrades(
                            body.details.code,
                            this.namedParams((body.details.params ?? {}) as Record<string, string | number>, maps),
                            maps,
                          ),
                          // The refusals of a pinned lesson by its own name leave as an error: the link back to the week is built
                          // from the same two ids as a refusal's line (placementIdsOf), taken from `requirement` before it is named.
                          ...(PIN_REFUSAL_CODES.has(body.details.code)
                            ? placementIdsOf(
                                this.anonRequirementOf(body.details.params),
                                this.realIdsByAnon(maps),
                                maps.blockOfPost,
                              )
                            : {}),
                        },
                      }
                    : {};
                // A pre-flight about a post's days (TEACHER_WORK_DAYS_TOO_FEW_
                // FOR_WEEK) leaves as a realised 200 does, without its figure,
                // and with its teacher where no answer reaches: see
                // WorkDaysRefusal.
                if (isDaysBearing(named.code)) {
                  const params = named.params ?? {};
                  throw new WorkDaysRefusal(
                    { message: WORK_DAYS_HIDDEN_MESSAGE, code: named.code as string, params: withoutDays(params) },
                    error.response.status,
                    this.limitSubjects(params, maps),
                  );
                }
                throw new HttpException(
                  // Terminer: a count made in one period says which, as a refused 200's summary does.
                  // Klassens lunch: and locks of several periods say which parts of the year they are in.
                  {
                    message: detail + periodSentence(named.params ?? {}) + lunchLocksSentence(named.params ?? {}),
                    ...named,
                  },
                  error.response.status,
                );
              }
              throw new ServiceUnavailableException({ message: ENGINE_UNAVAILABLE, code: ENGINE_UNAVAILABLE_CODE });
            }),
          ),
      );

      return response.data;
    } catch (error) {
      if (error instanceof EngineLacksDeadline) {
        this.logger.warn(`AI engine at ${this.aiConfig.baseUrl} predates deadlineSeconds; sent again without it.`);
        this.timing?.forget();
        void this.timing?.refresh();
        const { deadlineSeconds: _deadline, ...without } = payload as { deadlineSeconds?: unknown };
        return this.callAiEngine<TResponse>(path, without, maps, options);
      }
      if (error instanceof EngineLacksStartLessons) {
        this.logger.warn(`AI engine at ${this.aiConfig.baseUrl} predates startLessons; sent again without it.`);
        // It said it could take the field when its times were read, or it said nothing: either way what it said is
        // no longer to be believed, and the next call reads it again.
        this.timing?.forget();
        void this.timing?.refresh();
        if (options.fellBack) options.fellBack.startLessons = true;
        const { startLessons: _startLessons, ...without } = payload as { startLessons?: unknown };
        return this.callAiEngine<TResponse>(path, without, maps, options);
      }
      if (error instanceof EngineLacksPlacements) {
        this.logger.warn(`AI engine at ${this.aiConfig.baseUrl} predates placements; sent again without them.`);
        const { placements: _placements, ...without } = payload as { placements?: unknown };
        return this.callAiEngine<TResponse>(path, without, maps, options);
      }
      if (error instanceof EngineLacksLunchExemption) {
        this.logger.warn(`AI engine at ${this.aiConfig.baseUrl} predates exemptFromLunch; sent again without it.`);
        const { fixedLessons, ...rest } = payload as { fixedLessons?: Record<string, unknown>[] };
        const without = { ...rest, fixedLessons: (fixedLessons ?? []).map(({ exemptFromLunch: _exempt, ...lock }) => lock) };
        return this.callAiEngine<TResponse>(path, without, maps, options);
      }
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException({ message: ENGINE_UNAVAILABLE, code: ENGINE_UNAVAILABLE_CODE });
    }
  }

  /**
   * The write's own read of the school: the fetch again, in the write's
   * transaction, and its basis against the one the engine's request was hashed
   * into (changedPartsForWrite). A difference, or a refusal the school did not
   * meet when it was asked, is GENERATE_STALE with what changed in its params,
   * and the caller's transaction is rolled back; what the read read of a
   * person's data travels with the refusal (GenerateStaleAtWrite), since the
   * rollback takes its Läslogg row.
   */
  private async refuseIfSchoolChanged(
    tx: PrismaClient,
    academicYearId: string,
    user: AuthenticatedUser,
    startBasis: BasisParts,
    employmentReads: string[],
    /**
     * Håll resten: the fetch is rebuilt as the run's was, with the same lessons held, or its payload (their fixed lessons) is not the one the basis was hashed from. The ids the run held, and not
     * "the machine's lessons now": after the write the machine's lessons include the ones just laid, which the run did not hold.
     */
    heldIds: readonly string[] = [],
  ): Promise<void> {
    const rebuilt = await this.prepareSchedule(tx, academicYearId, user, { employmentReads, ...(heldIds.length > 0 ? { alsoKeepLessonIds: heldIds } : {}) });
    if (!rebuilt.ready) {
      this.logger.warn(
        `Generated timetable not written: the school now meets a refusal it did not (${rebuilt.refusalCode}) [academicYearId=${academicYearId}].`,
      );
      throw new GenerateStaleAtWrite([], rebuilt.refusalCode, employmentReads);
    }
    const changed = changedPartsForWrite(startBasis, rebuilt.basisParts);
    if (changed.length > 0) {
      this.logger.warn(
        `Generated timetable not written: what the engine was sent changed while the solver ran (${changed.join(', ')}) [academicYearId=${academicYearId}].`,
      );
      throw new GenerateStaleAtWrite(changed, null, employmentReads);
    }
  }

  /**
   * The Läslogg row of a read whose transaction was rolled back: the refusal
   * of the write's own read of the school (GenerateStaleAtWrite). The log is of
   * reads, and the read happened. Best effort, as the 409 it rides beside is
   * the answer: a log that cannot be written is said and does not hide it.
   */
  private async logRolledBackReads(user: AuthenticatedUser, employmentReads: readonly string[]): Promise<void> {
    if (employmentReads.length === 0) return;
    try {
      await this.prisma.withRls(user, (tx) => recordRead(tx, 'EMPLOYMENT', employmentReads, user.channel));
    } catch (error) {
      this.logger.warn(
        `The Läslogg row of a refused Generera's read of posts could not be written: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Writes the engine's week in place of the machine's last one, and answers
   * with the timetable that leaves, by its lessons' teachers and weekday: the
   * lessons it kept, as they stand after its delete, and the ones it wrote —
   * what the free-day wishes are read against (unkeptFreeDayWishes) — or with
   * null when it wrote nothing and left the timetable as it was.
   */
  private async persistMasterLessons(
    tx: PrismaClient,
    academicYearId: string,
    user: AuthenticatedUser,
    response: AiEngineScheduleResponse,
    /** What the answer must place, in real ids, the mirrored posts' included (prepareSchedule). */
    demand: readonly RegenerationDemand[],
    /** The posts written at their leader posts' times (same-times.ts). */
    mirrors: readonly Mirror[],
    requirementAnonMap: Map<string, string>,
    roomAnonMap: Map<string, string>,
    /**
     * Sittings carrying REAL group ids — realiseLunches has already run. Null
     * when the engine was never asked, and then the stored sittings are left
     * exactly as they were.
     */
    lunches: AiEngineLunch[] | null,
    /** groupId → children seated, so the kitchen's list needs no re-derivation. */
    headcountByGroup: Map<string, number>,
    /** The draft's own masters as the fetch saw them, sorted (prepareSchedule). */
    draftIds: readonly string[],
    /**
     * What the engine was sent, by the basis the fetch hashed it into
     * (PreparedSchedule.basisParts): read again under the year lock before the
     * write and once more before the commit, and a difference is
     * GENERATE_STALE. Required, so that a caller who has no fetch of its own
     * says so (null) and a new caller cannot leave the protection out by
     * leaving the argument out.
     */
    startBasis: BasisParts | null,
    /** Delade lektioner: the posts sent with their lessons' teachers. */
    splitLessons: SplitLessons = NO_SPLIT,
    /** Förlagda poster: the förläggningar as the fetch read them, written beside the answer. */
    placedRows: readonly PlacedLessonRow[] = [],
    /** Terminer: the preserved masters' weeks as the fetch read them, by id (PreparedSchedule.lockWeeks). */
    lockWeeks: ReadonlyMap<string, string> = new Map(),
    /** Klassens måltid per del av läsåret: PreparedSchedule.periodStretches. */
    periodStretches: PeriodStretch[][] | null = null,
    /** Förlagda block: PreparedSchedule.blockPlacementsKey; null for a caller with no fetch of its own. */
    blockPlacementsKey: string | null = null,
    /** Håll resten: the machine's lessons the run held (PreparedSchedule.heldIds), which the write leaves where they stand and the check of the draft counts as part of it. */
    heldIds: readonly string[] = [],
  ): Promise<TimedLesson[] | null> {
    // The type says it, and a caller that is not typed (a probe, a script) must
    // not read the missing argument as "no basis": loud, before anything is
    // locked or read.
    if (startBasis === undefined) {
      throw new TypeError('persistMasterLessons: startBasis is required (null for a caller with no fetch of its own).');
    }
    // First, before anything is read: the publication lock and the mode
    // (publish-mode.ts). In DRAFT the regenerated grundschema is a draft.
    // A principal with no tenant is refused below, before anything is
    // deleted, with the message it has always had; it takes no lock.
    const mode = user.schoolId ? await enterGrundschemaWrite(tx, user.schoolId) : 'DIRECT';

    // Neither verdict yields lessons, so both must bail out *before* the
    // delete-and-recreate below — otherwise a run that produced nothing would
    // wipe the school's existing unlocked timetable.
    if (response.status === 'INFEASIBLE' || response.status === 'TIMEOUT') {
      this.logger.warn(
        `AI engine returned ${response.status} for academicYearId=${academicYearId}. No master lessons written.`,
      );
      return null;
    }

    try {
      // One wholesale rewrite of a year at a time (regeneration-lock.ts): an
      // apply or a restore in progress is waited for 5 s, then 409
      // SCHEDULE_BUSY. After the early return, so a run with nothing to write
      // waits for nobody.
      await lockYearForRegeneration(tx, academicYearId, SCHEDULE_BUSY);
      // A start of Generera is refused beside a run of Lägg ett första schema, and a run beside a Generera run; `POST /optimization/trigger` keeps no run row,
      // so the write asks again.
      if (await yearHasRunningFirstSchedule(tx, academicYearId)) throw firstScheduleRunning();
      // And a handover between two teachers, which this run would write over (V2b2).
      if (await yearHasRunningHandover(tx, academicYearId)) throw teacherHandoverRunning();

      // The lost update the lock alone does not stop. The fetch was a minute
      // ago; if a lesson was locked, unlocked or deleted since, a candidate
      // applied or another run written, this answer was solved for a draft
      // that no longer exists, and writing it would silently throw away
      // whatever replaced it. The set of the draft's own lessons is what this
      // write deletes, so that set is what is compared.
      const now = await tx.masterLesson.findMany({
        where: { academicYearId, NOT: { OR: PRESERVED_FROM_REGENERATION } },
        select: { id: true },
      });
      // The held lessons are the machine's still, and part of the set the fetch saw (a held lesson that was locked, moved or deleted since is a change of it).
      if (!sameIds(sortedIds(now.map((row) => row.id)), sortedIds([...draftIds, ...heldIds]))) {
        this.logger.warn(
          `Generated timetable not written: the draft changed while the solver ran [academicYearId=${academicYearId}].`,
        );
        throw generateStale();
      }
      // And the förläggningar, which the answer was laid around: one moved,
      // added or removed while the solver ran is a week for another timplan.
      const placementsNow = await tx.teachingRequirementPlacement.findMany({
        where: { requirement: { academicYearId } },
        select: {
          id: true,
          requirementId: true,
          dayOfWeek: true,
          startTime: true,
          minutes: true,
          roomId: true,
          recurrence: true,
          teacherId: true,
        },
      });
      if (placementsKeyOf(placementsNow) !== placementsKeyOf(storedPlacementsOf(placedRows))) {
        this.logger.warn(
          `Generated timetable not written: a förläggning changed while the solver ran [academicYearId=${academicYearId}].`,
        );
        throw generateStale();
      }
      // And a block's förläggningar, and the rooms its members chose for them: built from the rows themselves, since a
      // member's lesson of a block has no row of its own (blockPlacementsKeyOf).
      if (blockPlacementsKey !== null) {
        const blockPlacementsNow = await tx.teachingBlockPlacement.findMany({
          where: { academicYearId },
          select: {
            id: true,
            blockId: true,
            dayOfWeek: true,
            startTime: true,
            minutes: true,
            recurrence: true,
            rooms: { select: { requirementId: true, roomId: true } },
          },
        });
        if (blockPlacementsKeyOf(blockPlacementsNow) !== blockPlacementsKey) {
          this.logger.warn(
            `Generated timetable not written: a block's förläggning changed while the solver ran [academicYearId=${academicYearId}].`,
          );
          throw generateStale();
        }
      }

      // Terminer: and the preserved lessons' weeks. The engine held each
      // lock's hour in the weeks the fetch read — its parity, and the periods
      // its dates came to — and left the hour to others in the rest. A lock
      // moved to another term while the solver ran, or widened to the whole
      // läsår, now sits in weeks where the answer may have laid a lesson on
      // its hour. Read only for a school that has preserved lessons. A lock
      // removed since holds nobody's hour and refuses nothing, and one
      // unlocked since has already changed the draft above.
      if (lockWeeks.size > 0) {
        const locksNow = await tx.masterLesson.findMany({
          where: { academicYearId, id: { in: [...lockWeeks.keys()] } },
          select: { id: true, recurrence: true, startDate: true, endDate: true },
        });
        if (locksNow.some((row) => weeksKeyOf(row) !== lockWeeks.get(row.id))) {
          this.logger.warn(
            `Generated timetable not written: a preserved lesson's weeks or dates changed while the solver ran [academicYearId=${academicYearId}].`,
          );
          throw generateStale();
        }
      }

      if (!user.schoolId) {
        throw new Error('Cannot persist master lessons: schoolId missing from JWT.');
      }

      // Fetch requirement details needed for the MasterLesson record. Read again
      // rather than carried from the fetch phase: the solver has been running in
      // between, and every other field written below comes from this same row.
      const requirementRows = (
        await tx.teachingRequirement.findMany({
          where: { academicYearId },
          select: {
            id: true,
            subjectId: true,
            studentGroupId: true,
            teacherId: true,
            coTeacherId: true,
            recurrence: true,
            startDate: true,
            endDate: true,
            // Delade lektioner: compared with the ones the answer was asked
            // for, so shares changed while the solver ran refuse the write.
            shares: {
              select: { teacherId: true, lessons: true, minutes: true },
              orderBy: [{ minutes: 'desc' }, { teacherId: 'asc' }],
            },
          },
        })
      ).map(({ shares, ...row }) => ({ ...row, ...((shares ?? []).length > 0 ? { shares } : {}) }));

      // Terminer: and a förlagd post's dates. Its förläggningar were held in
      // the periods the post's dates came to at the fetch, and are written
      // below with the dates the post has now. A post with lessons left to
      // place is in the demand, and writeRegeneration compares its weeks; one
      // whose förläggningar are all of it is in no demand, so it is compared
      // here. The förläggning's own parity is in its key, above.
      const postNow = new Map(requirementRows.map((row) => [row.id, row] as const));
      const placedPostMoved = placedRows.some((placed) => {
        const post = postNow.get(placed.requirementId);
        return (
          post !== undefined &&
          (dayOf(post.startDate) !== dayOf(placed.startDate) || dayOf(post.endDate) !== dayOf(placed.endDate))
        );
      });
      if (placedPostMoved) {
        this.logger.warn(
          `Generated timetable not written: a förlagd post's dates changed while the solver ran [academicYearId=${academicYearId}].`,
        );
        throw generateStale();
      }

      // And everything else the engine was sent. The checks above each name
      // one thing the write reads again, and a lock made, moved or removed,
      // a post's days cut, a work rule, a reservation or a sitting changed
      // was in none of them: the answer was solved around hours that are no
      // longer the school's, and was written all the same (clashes in a
      // timetable nobody was told to doubt). The fetch is read again here —
      // under the year lock, the same code, in this transaction — and its
      // basis is compared with the one the engine's request was hashed into,
      // so what the request read and what the write checks cannot part ways:
      // a field the payload gains is a field this refuses a change in, the
      // day it is added (candidate-basis.ts, ai-engine-contract.spec.ts).
      //
      // Not the draft's part, which is what this write replaces. A change in
      // either direction is refused, a looser limit too: the answer was to
      // another question, and a run to ask the right one costs a minute where
      // a miss costs a timetable that breaks the school's own rules.
      //
      // Before the write, so that what the write cannot survive (a post, a
      // room or a teacher deleted since: a mismatch or a foreign key) is said
      // as what it is, a school that changed, and not as the engine's fault.
      // And again after it, below.
      const employmentReads: string[] = [];
      if (startBasis !== null) {
        await this.refuseIfSchoolChanged(tx, academicYearId, user, startBasis, employmentReads, heldIds);
      }

      // The answer in real ids, each mirrored post's lessons written beside
      // its leader post's, judged against the demand by the shared write.
      const written = await this.writeRegeneration(tx, {
        schoolId: user.schoolId,
        academicYearId,
        actorId: user.userId ?? null,
        mode,
        solverStatus: response.status,
        lessons: mirrorLessons(resolveLessons(response.lessons, requirementAnonMap, roomAnonMap, splitLessons), mirrors),
        demand,
        requirementRows,
        lunches,
        headcountByGroup,
        periodStretches,
        // With lessons held, only the draft the fetch saw goes (its ids, counted at the delete): the held ones stand with their ids, and so do their dated lessons.
        scope: heldIds.length > 0 ? { kind: 'IDS', ids: draftIds } : { kind: 'NOT_PRESERVED' },
        ...(heldIds.length > 0 ? { after: { held: heldIds.length } } : {}),
        placed: placedRows,
      });
      // The same read once more, as the last thing before the commit. The
      // first was made before the write, which takes tens to hundreds of
      // milliseconds, and a reservation, a post's days or a room saved in that
      // time was in neither the engine's question nor that check. Hand edits of
      // lessons cannot meet this write (they take the year lock shared); the
      // services that write the rest take none, and are left without one on
      // purpose: waiting for a Generera's write on every one of them is a wait
      // for every edit of a school, and for every import, to guard a window of
      // this length. What is left is the time from this read of a table to the
      // commit: tens of milliseconds on a quiet database.
      if (startBasis !== null) {
        await this.refuseIfSchoolChanged(tx, academicYearId, user, startBasis, employmentReads, heldIds);
      }
      return written.timetable;
    } catch (error) {
      // lock_timeout stays 5 s for the rest of the transaction, so a row a
      // hand edit holds is waited for as long as the lock was, and answered
      // the same way.
      if (isLockTimeout(error)) throw scheduleBusy(SCHEDULE_BUSY);
      throw error;
    }
  }

  /**
   * THE REGENERATION WRITE, one body for Generera and for an apply: the
   * guard, the dated lessons of the masters going, the masters, the new
   * lessons, the sittings and the REGENERATE entry, in the caller's
   * transaction and in that order.
   *
   * The scope is the one difference that matters, and it is used IDENTICALLY
   * by the calendar sweep and the master delete: a lesson whose master stays
   * must keep its dated lessons, and one whose master goes must lose them.
   * Generera's is today's rule (NOT preserved); an apply's is the ids its
   * basis saw (`id IN`, `masterLessonId IN`), with the number deleted checked.
   *
   * The requirement rows are passed in: Generera passes the ones it re-read
   * after the solve, an apply the ones its basis was hashed from, so no second
   * read can hand the lessons a teacher the basis never saw.
   */
  private async writeRegeneration(
    tx: PrismaClient,
    input: {
      schoolId: string;
      academicYearId: string;
      actorId: string | null;
      mode: PublishMode;
      solverStatus: string;
      lessons: readonly ResolvedLesson[];
      demand: readonly RegenerationDemand[];
      requirementRows: readonly RegenerationRequirementRow[];
      lunches: AiEngineLunch[] | null;
      headcountByGroup: Map<string, number>;
      /** Klassens måltid per del av läsåret: what a meal's mask is written as dates by (null: no periods). */
      periodStretches: PeriodStretch[][] | null;
      scope: RegenerationScope;
      /** Merged into the entry's `after`, under the counts (which it cannot override). */
      after?: Prisma.InputJsonObject;
      /** What a guard failure throws, when not Generera's 502 / a plain error. */
      refusals?: { mismatch?: () => Error; scopeChanged?: () => Error };
      /** Run after the writes and before the change log; throw to roll back. */
      verify?: (lessonsCreated: number) => Promise<void>;
      /**
       * Förlagda poster: the förläggningar, written as locked lessons marked
       * as the run's own beside the answer's (placedLessonWritesOf). Absent
       * or empty for a school with none.
       */
      placed?: readonly PlacedLessonRow[];
    },
  ): Promise<RegenerationWritten> {
    const { schoolId, academicYearId, mode, scope } = input;
    const rowById = new Map(input.requirementRows.map((row) => [row.id, row]));

    /*
     * The whole replacement is built and checked here, BEFORE a single row is
     * deleted — the ordering is the guard, not an optimization.
     *
     * The engine places every lesson it is asked for or none at all: one
     * decision variable per lesson-per-week, all of them extracted into the
     * response. So a solution that does not carry exactly the demand it was
     * sent is not an answer to this request, whatever its status says, and the
     * timetable must not be replaced by it. A well-formed but empty
     * `{status:"FEASIBLE", lessons:[]}` used to reach the delete below and
     * leave the school's year with nothing in it — and no snapshot is taken
     * before a regeneration, so there was nothing to put back.
     *
     * Lektionslängder: an entry sent WITH a list must come back as exactly
     * those lengths — an engine placing 1 × 80 + 1 × 40 as two 80s answered
     * another request. Only those entries: a uniform one is checked by count
     * as it always was, so no school that never splits meets a new 502.
     */
    const verdict = checkAgainstDemand(input.lessons, input.demand, new Set(rowById.keys()));
    // Delade lektioner: the rows' shares must be the ones the answer was
    // asked for. Equal ('' and '') for every row nobody shares, so a school
    // that shares nothing meets no new refusal here; a row shared, unshared or
    // shared differently while the solver ran is an answer to another request.
    const sharesMoved = input.demand.some((entry) => {
      const row = rowById.get(entry.requirementId);
      return row !== undefined && (entry.shareKey ?? '') !== shareKeyOf(row.shares);
    });
    // Terminer: and its weeks. The engine held each post's hours in the weeks
    // the fetch read — its parity, and the periods its dates came to — and the
    // lessons are stamped with the row's weeks as they stand NOW. A post moved
    // from the autumn to the spring while the solver ran would be written on
    // hours nothing kept free for it in the spring. Equal for every row nobody
    // touched: '' and '' for every row of every week, so a school that dates
    // nothing meets no new refusal here.
    const weeksMoved = input.demand.some((entry) => {
      const row = rowById.get(entry.requirementId);
      return row !== undefined && (entry.weeksKey ?? '') !== weeksKeyOf(row);
    });
    if (weeksMoved) {
      this.logger.warn(
        `Generated timetable not written: a timplanspost's weeks or dates changed while the solver ran [academicYearId=${academicYearId}].`,
      );
      throw input.refusals?.mismatch?.() ?? generateStale();
    }
    if (sharesMoved) {
      // Not the engine's fault, so no 502: the school changed a post's shares
      // while the solver ran, and the answer is to a request that no longer
      // stands — said as a draft that moved (GENERATE_STALE, run again), or
      // as the caller's own stale basis (a schemaförslag's apply).
      this.logger.warn(
        `Generated timetable not written: a timplanspost's shares changed while the solver ran [academicYearId=${academicYearId}].`,
      );
      throw input.refusals?.mismatch?.() ?? generateStale();
    }
    if (verdict.unmatched > 0 || verdict.offTarget > 0) {
      this.logger.error(
        `Rejected AI engine solution [academicYearId=${academicYearId}, status=${input.solverStatus}, requestedLessons=${verdict.requested}, placedLessons=${verdict.placed}, unmatchedLessons=${verdict.unmatched}, requirementsOffTarget=${verdict.offTarget}]. Timetable left untouched.`,
      );
      throw (
        input.refusals?.mismatch?.() ??
        new HttpException(
          {
            message: 'The AI engine returned a solution that does not match the requested timetable. The existing timetable was left unchanged.',
            code: ENGINE_UNAVAILABLE_CODE,
          },
          HttpStatus.BAD_GATEWAY,
        )
      );
    }

    /*
     * FÄSTA LEKTIONER: the lesson of the answer that is a pinned förläggning's (a
     * förläggning with no room) is written as that förläggning's — locked, the
     * run's own and marked — in the room the engine chose, and is no lesson of the
     * engine's beside it (writtenFromPins). The answer has no lesson index, so it
     * is known by post, weekday, start, length and teacher. One the answer lacks
     * means the engine did not hold what it was asked to hold: an answer to
     * another request, refused as one that does not match the demand is.
     */
    const fromPins = writtenFromPins(pinnedRowsOf(input.placed ?? []), input.lessons);
    if (fromPins.missing.length > 0) {
      this.logger.error(
        `Rejected AI engine solution [academicYearId=${academicYearId}, status=${input.solverStatus}, pinnedLessonsMissing=${fromPins.missing.length}]. Timetable left untouched.`,
      );
      throw (
        input.refusals?.mismatch?.() ??
        new HttpException(
          {
            message: 'The AI engine returned a solution that does not hold the lessons the school pinned. The existing timetable was left unchanged.',
            code: ENGINE_UNAVAILABLE_CODE,
          },
          HttpStatus.BAD_GATEWAY,
        )
      );
    }

    // Every lesson matched a row above, so every lookup below finds one.
    const creates = fromPins.rest.map((lesson) => {
      const req = rowById.get(lesson.requirementId as string)!;
      return {
        schoolId,
        academicYearId,
        subjectId: req.subjectId,
        studentGroupId: req.studentGroupId,
        // Delade lektioner: a lesson of a shared post is its own teacher's;
        // every other lesson is its post's lead's, as it always was.
        teacherId: lesson.teacherId !== undefined ? lesson.teacherId : (req.teacherId ?? null),
        coTeacherId: req.coTeacherId ?? null,
        roomId: lesson.roomId ?? null,
        dayOfWeek: lesson.dayOfWeek,
        startTime: this.parseTime(lesson.startTime),
        endTime: this.parseTime(lesson.endTime),
        // The window comes from the requirement, never from the engine. The
        // engine is told the parity — an odd-week post's lessons may share
        // their hour with an even one's, and so must come back as odd-week
        // lessons — but not the dates, and packs a spring-only course as if
        // it ran all year. Stamping the period on afterwards over-provisions
        // (two half-year subjects get separate slots where one would have
        // done) and that is the visible kind of wrong; a lesson that came back
        // as an ordinary weekly one would silently turn "kemi bara på
        // vårterminen" into a year-long course.
        recurrence: req.recurrence,
        startDate: req.startDate,
        endDate: req.endDate,
        // What makes the next run allowed to delete this row again: the one
        // place in the codebase that sets it true, and the column
        // PRESERVED_FROM_REGENERATION asks to tell whose lesson this is.
        isGenerated: true,
      };
    });

    // Förlagda poster: each förläggning as its post's lesson, locked and the
    // run's own, stamped from the rows this write reads like the answer's
    // lessons above. A förläggning whose post is gone is a request that no
    // longer stands, refused as a moved draft is.
    const placedCreates = placedLessonWritesOf([...lockedRowsOf(input.placed ?? []), ...fromPins.pinned], rowById, {
      schoolId,
      academicYearId,
    });
    if (placedCreates === null) {
      this.logger.warn(
        `Generated timetable not written: a förlagd timplanspost is gone [academicYearId=${academicYearId}].`,
      );
      throw input.refusals?.mismatch?.() ?? generateStale();
    }
    const written = [...creates, ...placedCreates];

    // Non-destructive regeneration: handmade lessons, locked lessons AND
    // participant lessons (manual multi-class / individual-student constructs)
    // are preserved verbatim; only lessons this optimizer wrote are replaced by
    // the new solution. The same four shapes the fetch above shares — and the
    // rows about to be deleted are exactly the ones a previous run stamped
    // `isGenerated`; see the constant for why that is a column and not a guess.
    const preservedWhere = { OR: PRESERVED_FROM_REGENERATION };
    const ids = scope.kind === 'IDS' ? [...scope.ids] : [];

    /*
     * The dated lessons of the templates about to go, removed before the
     * templates themselves.
     *
     * CalendarLessons.masterLessonId is ON DELETE SET NULL, so they would
     * otherwise outlive their template as orphans — and publish keys its
     * idempotency set on (masterLessonId, date), which an orphan matches
     * nothing in. Publishing again after a regeneration then materialized the
     * same week a second time: one lesson a week over four weeks came back as
     * eight, half of them at a slot no timetable mentions any more.
     *
     * Still-SCHEDULED, no attendance recorded, from the school's today: the
     * single-lesson delete's rule (master-lessons.service.ts) but by the day
     * where that one asks by instant, because the publish that follows a
     * regeneration refills whole days (regenerationSweepDay). What has already
     * happened stays exactly as it happened, orphaned but intact.
     */
    // Not in DRAFT: the regeneration is a draft, its published rows stay, and
    // the delete below records them (PublicationPendingRemovals) for the next
    // publish to adopt or remove. Nor its meals (replaceSittings), so there is
    // no day to read.
    const sweepFrom = mode === 'DRAFT' ? null : await regenerationSweepDay(tx, schoolId);
    // The two removals take the dated rows with them or let go of them (ON DELETE CASCADE and SET NULL, with what hangs on the rows): a connection that has checked or removed a few
    // lessons while the tables were empty keeps a plan for each of those keys that reads the whole table, so the plans are made again right before (plan-hygiene.ts, L-1).
    // What counts is what goes, not what is written (g580): a regeneration of a few classes writes fewer than KEY_PLAN_ROWS lessons and takes thousands of dated rows with it in Direkt
    // (each lesson that goes is some forty rows of its year, each cascading by key), and in Utkast the trigger that records the published rows reads them once for each lesson that goes.
    const lessonsGoing = Math.max(written.length, ids.length);
    const rowsGoing = sweepFrom === null ? lessonsGoing : lessonsGoing * ROWS_PER_LESSON;
    const [{ count: removedCalendarLessons }, { count: removedUnlocked }] = await forBigKeyWrite(tx, rowsGoing, async () => {
      const calendar =
        sweepFrom === null
          ? { count: 0 }
          : await tx.calendarLesson.deleteMany({ where: calendarSweepWhere(schoolId, scope, academicYearId, sweepFrom) });
      const masters = await tx.masterLesson.deleteMany({
        where:
          scope.kind === 'IDS'
            ? { academicYearId, id: { in: ids } }
            : { academicYearId, NOT: preservedWhere },
      });
      return [calendar, masters] as const;
    });
    // An id the basis saw that is gone, or no longer the year's: the draft
    // moved under the write, and the scope no longer says what it said.
    if (scope.kind === 'IDS' && removedUnlocked !== ids.length) {
      throw (
        input.refusals?.scopeChanged?.() ??
        new Error(`Regeneration scope changed: ${ids.length} expected, ${removedUnlocked} deleted.`)
      );
    }
    // Direkt: the write took published lessons off the calendar. The school is asked before the first change that does (g502 L-7); the throw rolls the whole write back,
    // so nothing has gone. Zero in DRAFT, and for a year with nothing published ahead.
    await requireDirectReachAnswered(tx, { academicYearId, mode, reached: removedCalendarLessons });
    /*
     * What the delete left: the audit's count, and the kept half of the
     * timetable the free-day wishes are read against — the timetable this
     * write leaves, so it is read after the delete rather than carried from
     * the fetch. For Generera the solver ran in between: a handmade lesson
     * placed meanwhile is kept and read here, while a lesson that became the
     * machine's or stopped being it never reaches this point (GENERATE_STALE,
     * under the year lock). An apply rebuilt its fetch in this transaction.
     * (A hand edit through MasterLessonsService takes its share of the year's
     * regeneration lock before it writes, and this write holds that lock, so
     * none lands between this read and the commit.) One read for both, where a
     * count stood: the transaction, which holds that lock, sends no more
     * statements than it did. A parked lesson is kept and counted, and
     * occupies no day.
     */
    // A scope of ids deletes exactly those, so what stands is everything else: the preserved lessons, and for a run that held the machine's own (Håll resten) those too. An apply's ids are
    // every machine-owned lesson, so for it the two reads are the same.
    const preserved = await tx.masterLesson.findMany({
      where: scope.kind === 'IDS' ? { academicYearId } : { academicYearId, ...preservedWhere },
      select: {
        id: true,
        teacherId: true,
        coTeacherId: true,
        dayOfWeek: true,
        isParked: true,
        startTime: true,
        endTime: true,
        recurrence: true,
        startDate: true,
        endDate: true,
      },
    });
    const lockedPreserved = preserved.length;

    // Written in pieces (insert-pieces.ts): no create carries a nested write, and the rules on the lessons are judged row by row or at the COMMIT.
    await insertInPieces(written, (data) => tx.masterLesson.createMany({ data }));

    /*
     * The sittings, in the same transaction and with the same all-or-nothing
     * shape as the lessons above.
     *
     * The solver's rows are replaced; the school's are kept. A hand-placed
     * sitting went to the engine as a pin on the lunch variable it builds, not
     * as a fixed lesson beside it, so there is one reservation per meal and the
     * row survives the run that honoured it. See replaceSittings.
     *
     * Reached only after the guards above, so a run the gateway refused leaves
     * last week's flow exactly where it was — and so does a run that never
     * asked the engine, which has no sittings to replace them with.
     */
    if (input.lunches !== null) {
      await this.replaceSittings(
        tx,
        schoolId,
        academicYearId,
        input.lunches,
        input.headcountByGroup,
        input.periodStretches,
        sweepFrom,
      );
    }

    await input.verify?.(written.length);

    // Append a REGENERATE entry to the schedule audit trail.
    const counts: RegenerationCounts = {
      lessonsCreated: written.length,
      unlockedReplaced: removedUnlocked,
      lockedPreserved,
      calendarLessonsRemoved: removedCalendarLessons,
    };
    await tx.scheduleChangeLog.create({
      data: {
        schoolId,
        academicYearId,
        masterLessonId: null,
        actorId: input.actorId,
        action: 'REGENERATE',
        after: {
          ...(input.after ?? {}),
          solverStatus: input.solverStatus,
          ...counts,
        },
      },
    });
    return {
      ...counts,
      timetable: [
        ...preserved.filter((lesson) => !lesson.isParked),
        ...written.map((lesson, index) => ({ ...lesson, id: `written:${index}` })),
      ].map(
        (lesson): TimedLesson => ({
          id: lesson.id,
          teacherId: lesson.teacherId,
          coTeacherId: lesson.coTeacherId,
          dayOfWeek: lesson.dayOfWeek,
          startMinutes: timeColumnMinutes(lesson.startTime),
          endMinutes: timeColumnMinutes(lesson.endTime),
          recurrence: lesson.recurrence,
          startDate: dateColumnDay(lesson.startDate ?? null),
          endDate: dateColumnDay(lesson.endDate ?? null),
        }),
      ),
    };
  }

  /**
   * Replace the stored sittings with the engine's, classes only, and clear
   * the calendar's future meals so publish re-derives them. The body that
   * used to sit inline in persistMasterLessons; lifted out so a run that
   * never asked the engine can skip it whole.
   */
  private async replaceSittings(
    tx: PrismaClient,
    schoolId: string,
    academicYearId: string,
    lunches: AiEngineLunch[],
    headcountByGroup: Map<string, number>,
    /** Klassens måltid per del av läsåret: each period's stretches, null when the year has none. */
    periodStretches: PeriodStretch[][] | null,
    /** The lessons' first swept day (regenerationSweepDay); null in DRAFT. */
    sweepFrom: Date | null,
  ): Promise<void> {
    /*
     * The solver's rows only. A meal the school placed by hand is an
     * instruction, not an output: it went to the engine as a pin, and a run
     * that deleted it would honour it once and forget it for the next.
     */
    await tx.lunchSitting.deleteMany({ where: { academicYearId, isGenerated: true } });
    const handPlaced = await tx.lunchSitting.findMany({
      where: { academicYearId, isGenerated: false },
      select: { id: true, studentGroupId: true, dayOfWeek: true, startTime: true },
    });
    const handByKey = new Map(
      handPlaced.map((row) => [`${row.studentGroupId}:${row.dayOfWeek}`, row]),
    );

    /*
     * Classes eat. Teaching groups do not.
     *
     * The engine gives a lunch interval to every group that carries a
     * requirement — its own comment says so, EVERY HOME CLASS EATS EVERY SCHOOL
     * DAY — and the set it iterates unions the groups with lessons, so Ma71
     * arrives with headcount 0 and gets a sitting every school day. Those rows
     * are not wrong in the engine, where the interval is what keeps a teaching
     * group's lessons out of its members' meal; they are wrong in this table,
     * which is the kitchen's list and the pupil's band. A pupil eats once, with
     * their class.
     */
    const classIds = new Set(
      (
        await tx.studentGroup.findMany({
          where: { academicYearId, kind: 'CLASS' },
          select: { id: true },
        })
      ).map((group) => group.id),
    );
    const classSittings = lunches.filter((lunch) => classIds.has(lunch.studentGroupId));
    // A class that eats at another time in another part of the year has
    // several meals a day, each for the periods it holds (lunchPerPeriod);
    // a meal is written as a row for each run of neighbouring weeks it is
    // for (lunch-parts.ts). An answer that is not a partition of the periods
    // is not written at all: the school would be served twice or not at all.
    let datedSittings: DatedMeal[];
    try {
      datedSittings = datedMeals(classSittings, periodStretches);
    } catch (error) {
      if (!(error instanceof MealPartsError)) throw error;
      this.logger.error(`The engine's meals cannot be written: ${error.message}`);
      throw new HttpException(
        { message: 'The AI engine returned meals that do not fit the school year.', code: ENGINE_MEALS_INCONSISTENT },
        HttpStatus.BAD_GATEWAY,
      );
    }

    /*
     * The engine reports a pinned meal back like any other, so the answer for a
     * hand-placed day lands on a row that already exists — and creating over it
     * would break the exclusion constraint LunchSittings_one_meal_at_a_time
     * (a class has one meal on a date) inside this transaction, after a
     * solve the school watched succeed. So a hand row keeps its start, the one
     * thing the school said, and takes the rest from the answer: the length,
     * because lunchMinutes may have changed since it was placed, and the
     * headcount, because the class may have. If the answer's start is not the
     * school's, the pin did not bind — two halves of one seam have drifted, and
     * that is said loudly rather than papered over.
     */
    const fresh = datedSittings.filter(
      ({ lunch }) => !handByKey.has(`${lunch.studentGroupId}:${lunch.dayOfWeek}`),
    );
    for (const lunch of classSittings) {
      const hand = handByKey.get(`${lunch.studentGroupId}:${lunch.dayOfWeek}`);
      if (hand === undefined) continue;
      // A meal placed by hand is the whole läsår (no dates are written by
      // hand yet) and went to the engine as a pin in every period, so it
      // comes back as one meal. Several would be the pin not binding in some
      // part of the year, which is said and not written over.
      if (lunch.periods !== undefined) {
        this.logger.error(
          `A hand-placed lunch came back for some periods only: group ${lunch.studentGroupId} day ${lunch.dayOfWeek}.`,
        );
      }
      if (this.timeToString(hand.startTime) !== lunch.startTime) {
        this.logger.error(
          `A hand-placed lunch did not bind: group ${lunch.studentGroupId} day ${lunch.dayOfWeek} ` +
            `was placed at ${this.timeToString(hand.startTime)} and the engine answered ${lunch.startTime}.`,
        );
      }
      await tx.lunchSitting.update({
        where: { id: hand.id },
        data: {
          endTime: this.parseTime(lunch.endTime),
          headcount: headcountByGroup.get(lunch.studentGroupId) ?? 0,
        },
      });
    }
    /*
     * A hand-placed row the engine did not answer for was not honoured: the
     * school switched lunch off, or the class is not at school this week. It
     * goes, for the rule the spec states for the solver's rows — a school that
     * switched lunch off must not keep last term's flow on the grid — and here
     * with a sharper reason: with no meal in the model the lessons were placed
     * straight across it, and kept it would reach the pupil's calendar on top
     * of one.
     */
    const answered = new Set(
      classSittings.map((lunch) => `${lunch.studentGroupId}:${lunch.dayOfWeek}`),
    );
    const unanswered = handPlaced.filter(
      (row) => !answered.has(`${row.studentGroupId}:${row.dayOfWeek}`),
    );
    if (unanswered.length > 0) {
      await tx.lunchSitting.deleteMany({
        where: { id: { in: unanswered.map((row) => row.id) } },
      });
    }

    if (fresh.length > 0) {
      await tx.lunchSitting.createMany({
        data: fresh.map(({ lunch, startDate, endDate }) => ({
          schoolId,
          academicYearId,
          studentGroupId: lunch.studentGroupId,
          dayOfWeek: lunch.dayOfWeek,
          startTime: this.parseTime(lunch.startTime),
          endTime: this.parseTime(lunch.endTime),
          headcount: headcountByGroup.get(lunch.studentGroupId) ?? 0,
          isGenerated: true,
          // The weeks of the row, a Monday and a Sunday or null for the
          // läsår's own bound. Absent for a meal of the whole läsår, which
          // is then the row it always was (no key in the insert).
          ...(startDate !== null ? { startDate: new Date(`${startDate}T00:00:00.000Z`) } : {}),
          ...(endDate !== null ? { endDate: new Date(`${endDate}T00:00:00.000Z`) } : {}),
        })),
      });
    }

    /*
     * And the meals already on the calendar go with them.
     *
     * This file's own header states the rule: whoever replaces a generated
     * timetable deletes its future materializations in the same transaction.
     * The half for the lessons was written; the half for the meal was not, and
     * publish then skipped every (group, date) that already existed — so a
     * republished week kept last month's lunch times for ever, and no screen
     * anywhere said the two disagreed.
     *
     * No academicYearId column is needed to find them: a CalendarLunch belongs
     * to a StudentGroup and a StudentGroup belongs to a year, so the relation
     * filter reaches them. Adding the column and backfilling it from
     * LunchSittings — the obvious alternative — joins on
     * (schoolId, studentGroupId, dayOfWeek) while that table's unique key
     * includes the year, so a school in its second läsår has two matching rows
     * and the backfill is ambiguous.
     *
     * The same three-part guard the lessons use does NOT apply. A CalendarLesson
     * may carry attendance, and rewriting one would be rewriting what happened;
     * a CalendarLunch carries no attendance, no status and no participants, so
     * there is nothing to preserve and no reason to keep the past. Only the
     * lessons' days are deleted all the same, from the school's today, because
     * a meal that was eaten is a fact about a day that has been.
     */
    // Not in DRAFT. The regeneration is a draft, and the meals on the
    // calendar are the published ones that pupils, guardians and the viewer
    // read; the sittings written above are the draft's, hidden from them by
    // RLS until a publish, which replaces the meals of its own window from
    // them (PublicationsService.attempt).
    if (sweepFrom === null) return;
    await tx.calendarLunch.deleteMany({
      where: {
        studentGroup: { is: { academicYearId } },
        date: { gte: sweepFrom },
      },
    });
  }

  /** Converts a Prisma `Time` value (a JS Date with time component) to HH:MM:SS. */
  private timeToString(date: Date): string {
    const h = date.getUTCHours().toString().padStart(2, '0');
    const m = date.getUTCMinutes().toString().padStart(2, '0');
    const s = date.getUTCSeconds().toString().padStart(2, '0');
    return `${h}:${m}:${s}`;
  }

  /** Parses HH:MM:SS from the AI engine response into a Date for Prisma Time fields. */
  private parseTime(timeStr: string): Date {
    const [h, m, s] = timeStr.split(':').map(Number);
    const d = new Date(0);
    d.setUTCHours(h ?? 0, m ?? 0, s ?? 0, 0);
    return d;
  }
}

/** A timplanspost as same-times.ts plans it, with its group's class when the group is a half. */
function sameTimesRowOf(
  row: {
    id: string;
    subjectId: string;
    studentGroupId: string;
    teacherId: string | null;
    coTeacherId: string | null;
    lessonsPerWeek: number;
    minutesPerLesson: number;
    lessonLengths: number[];
    recurrence: LessonRecurrence;
    startDate: Date | null;
    endDate: Date | null;
    shares?: readonly LessonShare[];
  },
  halfOfById: ReadonlyMap<string, string | null> = new Map(),
): SameTimesRow {
  const halfOfId = halfOfById.get(row.studentGroupId) ?? null;
  return {
    id: row.id,
    subjectId: row.subjectId,
    studentGroupId: row.studentGroupId,
    teacherId: row.teacherId ?? null,
    coTeacherId: row.coTeacherId ?? null,
    lessonsPerWeek: row.lessonsPerWeek,
    minutesPerLesson: row.minutesPerLesson,
    lessonLengths: row.lessonLengths ?? [],
    recurrence: row.recurrence,
    startDate: row.startDate ?? null,
    endDate: row.endDate ?? null,
    ...((row.shares ?? []).length > 0 ? { shares: row.shares } : {}),
    ...(halfOfId !== null ? { halfOfId } : {}),
  };
}

/**
 * A pair of blocks on the same times that planMirror refused, as the engine
 * refuses a block it cannot hold (a 400 with the sentence's code and values,
 * which a run stores and the page says in Swedish), named by the names the
 * school gave them: the follower is `block`, the block whose times it takes
 * `other`. The English is the catalogue's (optimization-engine/app/
 * messages.py), rendered here because the engine never sees the pair.
 */
function sameTimesRefusalOf(
  judgement: Exclude<ReturnType<typeof planMirror>, { ok: true }>,
  link: SameTimesLink,
  nameById: ReadonlyMap<string, string>,
): HttpException {
  const name = (id: string): string => nameById.get(id) ?? id;
  const block = name(link.followerBlockId);
  const other = name(link.leaderBlockId);
  if (judgement.code === BLOCK_SAME_TIMES_SPLIT_LESSONS) {
    const params = { block, other, requirement: name(judgement.requirementId) };
    return new HttpException(
      {
        message:
          `${block} takes the times of ${other}, but the lessons of ${params.requirement} cannot be placed on ` +
          `the lessons of ${other}. Each lesson is written on a lesson of ${other} of the same length, and its ` +
          `teacher is held there when that teacher has the same lesson in ${other}. One more teacher can be ` +
          `held, at all of the lessons of ${other}, if the co-teacher place of the entry there is empty and the ` +
          `teacher leads none of its lessons. That does not hold here: ${block} has more than one teacher who is ` +
          `not on the same lesson in ${other}, or its one other teacher has no place there (the co-teacher place ` +
          `is taken, or the teacher leads another lesson of ${other}), or the lessons are not the same lengths. ` +
          `Give the lessons of ${params.requirement} the same teachers as ${other} has on lessons of the same ` +
          `length, except for one teacher, or delete ${block} to place its lessons at times of their own.`,
        code: judgement.code,
        params,
      },
      HttpStatus.BAD_REQUEST,
    );
  }
  if (judgement.code === BLOCK_MEMBERS_SHARE_TEACHER) {
    const params = { block, requirement: name(judgement.requirementId), other: name(judgement.otherId) };
    return new HttpException(
      {
        message:
          `${block}: ${params.requirement} and ${params.other} have the same teacher, who cannot teach both at the ` +
          'same time. Give one of them another teacher, or take it out of the block.',
        code: judgement.code,
        params,
      },
      HttpStatus.BAD_REQUEST,
    );
  }
  const message =
    judgement.code === BLOCK_SAME_TIMES_DIFFER
      ? `${block} takes the times of ${other}, and the two no longer fit together: they need the same subjects ` +
        "for the same groups (or, for a subject a class's halves take in turn, one entry on each half), with the " +
        'same lessons, in weeks that never meet. Make them match again, where Change lessons on either block ' +
        `changes both, or delete ${block} to place its lessons at times of their own.`
      : `${block} takes the times of ${other}, and has more teachers that ${other} does not than the entries of ` +
        `${other} have room for beside their own. Give the entries of ${block} the teachers of ${other}, or take a ` +
        `co-teacher off ${other}.`;
  return new HttpException({ message, code: judgement.code, params: { block, other } }, HttpStatus.BAD_REQUEST);
}

/**
 * The room a lesson of both posts needs: the larger group, and both spans.
 * Null (no follower) is the post's own needs.
 */
function widerNeeds(own: RoomNeeds, other: RoomNeeds | null): RoomNeeds {
  if (other === null) return own;
  const bound = (a: number | null, b: number | null, pick: (x: number, y: number) => number) =>
    a === null ? b : b === null ? a : pick(a, b);
  return {
    studentGroupSize: Math.max(own.studentGroupSize, other.studentGroupSize),
    minGradeLevel: bound(own.minGradeLevel, other.minGradeLevel, Math.min),
    maxGradeLevel: bound(own.maxGradeLevel, other.maxGradeLevel, Math.max),
    requiredRoomTypeId: own.requiredRoomTypeId,
  };
}

/** The stricter of two ämnesfördelningar, each half on its own; null is no second rule. */
function stricterRule(own: DistributionRule, other: DistributionRule | null): DistributionRule {
  if (other === null) return own;
  const bound = (a: number | null, b: number | null, pick: (x: number, y: number) => number) =>
    a === null ? b : b === null ? a : pick(a, b);
  return {
    maxLessonsPerDay: bound(own.maxLessonsPerDay, other.maxLessonsPerDay, Math.min),
    minDaysBetween: bound(own.minDaysBetween, other.minDaysBetween, Math.max),
  };
}

/**
 * The refusals whose `grades` is the span of a timplanspost's or a group's
 * classes — sent in NIOARIG (fetchAndAnonymize), so named back in the year's
 * own numbering. Not a lunch serving's or a weekly reservation's span, which
 * the school stated in NIOARIG and reads so (LUNCH_SERVING_CANNOT_FEED_STAGE);
 * a dated årskursregel's is its own day's läsår's (yearGrades).
 */
const CLASS_SPAN_CODES = new Set([
  'FRAME_NO_WINDOW_FOR_REQUIREMENT',
  'MARGIN_NO_WINDOW_FOR_REQUIREMENT',
  'RAST_NO_STRETCH_FOR_REQUIREMENT',
  'RAST_MARGIN_NO_STRETCH_FOR_REQUIREMENT',
  'LESSON_NO_START_FOR_REQUIREMENT',
  'ROOM_NONE_ELIGIBLE_FOR_REQUIREMENT',
  'ROOM_LOCK_LEAVES_NO_ROOM',
  'RAST_DEMANDS_A_LESSON_THAT_CANNOT_FIT',
  'RAST_DEMANDS_MORE_LESSONS_THAN_FIT_BEFORE_IT',
  // A year's least week (week_load.py): `grades` is the year the entries of the
  // count were sent for, read off their classes' spans like the rest.
  'DEMAND_YEAR_WEEK_SHORT',
  'TEACHER_SHARED_BY_PARALLEL_GROUPS',
  'TIGHT_WEEK_LOAD',
  'TIGHT_WEEK_TIMEOUT',
]);

/**
 * A refusal's params with the span in `grades` ("7", "7–9") in the numbering
 * the school reads it in: a class span (CLASS_SPAN_CODES) in the scheduled
 * läsår's, a dated årskursregel's (a reservation's params: kind GRADE_LEVEL
 * and a date, INPUT_CONSTRAINT_TIME_OFF_GRID) in its own day's läsår's.
 * Everything else is stated in NIOARIG and left as sent.
 */
export function yearGrades(
  code: string | undefined,
  params: Record<string, string | number>,
  maps: Pick<AnonMaps, 'gradeNumbering' | 'numberingOnDay'>,
): Record<string, string | number> {
  const grades = params['grades'];
  const date = params['date'];
  if (!code || typeof grades !== 'string') return params;
  const numbering = CLASS_SPAN_CODES.has(code)
    ? maps.gradeNumbering
    : params['kind'] === 'GRADE_LEVEL' && typeof date === 'string' && date !== ''
      ? maps.numberingOnDay?.(date)
      : undefined;
  if (numbering !== 'TIOARIG') return params;
  return { ...params, grades: grades.replace(/\d+/g, (grade) => String(fromNioarig(Number(grade), numbering))) };
}
