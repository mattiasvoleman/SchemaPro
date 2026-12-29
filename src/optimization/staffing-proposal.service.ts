import { createHash, randomUUID } from 'node:crypto';
import { requirementSharesConflict, rethrowPrismaError } from '../common/utils/prisma-errors';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';
import { changesDuringYear } from '../staffing/employment-periods';
import { readLoadInput, type LoadRead } from '../staffing/load-input';
import { lastYearKey, readLastYearTeachers } from '../staffing/last-year-teachers';
import { readActiveStaff } from '../staffing/staff-candidates';
import { newTeachingOf, teachingToday, type NewTeaching } from '../staffing/new-teaching';
import {
  SAME_TEACHER_TWICE,
  enforceRequirementBatch,
  lockEmploymentsOf,
  readCheckPolicy,
  type BatchWarning,
  type EnforcedPolicy,
} from '../staffing/staffing-enforcement';
import { subjectFamiliarTeachers, type LastYearTeachers } from '../staffing/suggest-teachers';
import { readsHr } from '../staffing/hr-visibility';
import { placeSpan, scopeOfTeacher, SCOPE_SCHOOL_FORM, versionInForce, type ScopeVersion } from '../staffing/assignment-scope';
import { readScopeVersions, withScopeAssessments } from '../staffing/assignment-scope-reader';
import { scopeModeOf } from '../staffing/staffing-checks';
import { teachingWeeks } from '../staffing/teaching-weeks';
import {
  DEFAULT_LOAD_POLICY,
  activePercentOf,
  chargedMinutes,
  countedMinutesByTeacher,
  dutyStandardWeekMinutes,
  loadStatus,
  percentOfTarget,
  qualificationCovers,
  stretchLoads,
  strongestCoveringQualification,
  targetMinutesPerWeek,
  yearTargetMinutesPerWeek,
  type GradeSpan,
  type LoadEmployment,
  type LoadInput,
  type LoadModel,
  type LoadQualification,
  type LoadRequirement,
  type LoadStatus,
} from '../staffing/teacher-load';
import type { ApplyStaffingDto, StaffingProposalDto } from './dto/staffing-proposal.dto';
import {
  STAFF_UNSTAFFED_REASONS,
  type AnonymousStaffRequirement,
  type AnonymousStaffTeacher,
  type StaffEligibilitySet,
  type StaffRequest,
  type StaffResponse,
  type StaffSolveStatus,
  type StaffTerms,
  type StaffUnstaffedReason,
  type StaffWeights,
} from './interfaces/staffing.interface';
import { OptimizationProxyService, requirementName, type AnonMaps } from './optimization-proxy.service';
import { weekBasisOf, withWeekBasis } from './staffing-week';
import { lockApplyYearKey } from './regeneration-lock';
import { teacherHandoverRunning, yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import { canonicalShares } from '../common/lesson-shares';
import { carryPlacementTeachers } from '../requirement-placements/placement-teachers';
import { ACADEMIC_YEAR_NOT_FOUND, REQUEST_NOT_VALID, STAFFING_REQUIREMENT_OUTSIDE_YEAR, STAFFING_REQUIREMENT_TWICE, STAFFING_TEACHER_NOT_STAFF, STAFFING_TEACHER_NULL_OUTSIDE_UNDO, STAFFING_TEACHER_UNCHANGED } from '../common/problems';
import { ENGINE_UNAVAILABLE_CODE } from './run-failure';
import { TEACHER_TWICE_ON_POST } from '../common/problems';

/** The engine's route; see optimization-engine/app/api/v1/staffing.py. */
export const STAFF_PATH = '/api/v1/staff';
/** A stale apply: the page recomputes rather than guesses. */
export const STAFF_PROPOSAL_STALE = 'STAFF_PROPOSAL_STALE';
/** An engine that has no /staff yet (an older deploy): not the year's 404. */
export const STAFF_ENGINE_UNAVAILABLE = 'STAFF_ENGINE_UNAVAILABLE';
/** The engine's own refusal of a model it will not build, said here before the call too. */
export const STAFF_MODEL_TOO_LARGE = 'STAFF_MODEL_TOO_LARGE';
/**
 * An apply that gives a teacher a subject or a årskurs they do not teach today, for a row the caller has not confirmed. The
 * dialog lists such changes apart and asks twice; an apply that skips the second answer is refused, with nothing written.
 */
export const STAFF_NEW_TEACHING_UNCONFIRMED = 'STAFF_NEW_TEACHING_UNCONFIRMED';
/**
 * An apply that moves a post whose teacher the school chose and has not released for the engine. A proposal never holds one, and
 * the basis covers the releases, so only a request made by hand gets here.
 */
export const STAFF_ROW_NOT_RELEASED = 'STAFF_ROW_NOT_RELEASED';
/**
 * More staff, or more rows in play, than the engine's lists take. The
 * gateway's own code: STAFF_MODEL_TOO_LARGE's "about N variables against
 * 1 000 000" said nothing true about a school refused for its 1 001st teacher.
 */
export const STAFF_PROPOSAL_TOO_MANY = 'STAFF_PROPOSAL_TOO_MANY';

/**
 * Under the engine's 8 MiB body limit (app/main.py MAX_REQUEST_BODY_BYTES),
 * with room for the headers: past it the engine answers 413, which reaches a
 * school as a generic error. Checked on the serialised payload before the call.
 */
export const MAX_STAFF_BODY_BYTES = 7.5 * 1024 * 1024;
/** The engine's own model-size guard: Σ|E_r| + #y + #teachers. */
const MODEL_VARIABLE_LIMIT = 1_000_000;
/** The engine's list caps (StaffRequest); a school past them is refused, not truncated. */
const MAX_TEACHERS = 1000;
const MAX_REQUIREMENTS = 5000;
const MAX_LAST_YEAR = 20;
/** The engine's field bounds (AnonymousStaffTeacher / AnonymousStaffRequirement). */
const MAX_FIXED_TENTHS = 200_000;
const MAX_CHARGE_TENTHS = 200_000;
const MAX_LESSON_MINUTES = 20_000;
const MAX_GRADE = 12;

/** Every map in AnonMaps, empty: nothing an engine sentence names can be realised by the proxy. */
const emptyAnonMaps = (): AnonMaps => ({
  requirementAnonMap: new Map(),
  roomAnonMap: new Map(),
  groupAnonMap: new Map(),
  roomTypeAnonMap: new Map(),
  constraintAnonMap: new Map(),
  workRuleAnonMap: new Map(),
  nameById: new Map(),
});

// ---------------------------------------------------------------------------
// The answer

export interface TeacherLoadPoint {
  /** Whole minutes, as the matrix prints them. */
  countedMinutesPerWeek: number;
  /** Two decimals: the figure the dialog re-judges a selection from. */
  countedExact: number;
  percentOfTarget: number | null;
  status: LoadStatus;
}

export interface ProposalTeacher {
  userId: string;
  targetMinutesPerWeek: number | null;
  /** floor(target × (1 + tolerance/100)): the most the proposal gives anybody. */
  limitMinutesPerWeek: number | null;
  /**
   * No target, a target of 0, or already over the limit: keeps or gives up
   * only their own rows, and gets nothing new.
   */
  keepOrShed: boolean;
  /**
   * A post that changes during the year (20261022120000) is planned on its
   * tightest stretch: these are its dates, and target, limit, before and
   * after are that stretch's. Absent for a post that is the same all year.
   */
  period?: { from: string; to: string };
  /**
   * The same post stretch by stretch, the planned one at plannedStretch: the
   * apply judges every stretch with weeks and a target, and a selection that
   * leaves some changes out can take another stretch than the planned one
   * over its limit, so the dialog judges them all. Absent with `period`.
   */
  stretches?: ProposalStretch[];
  plannedStretch?: number;
  before: TeacherLoadPoint;
  after: TeacherLoadPoint;
  /**
   * The ordinance's highest level of teaching time (SFS 2026:1487 3 §, assignment-scope.ts), in clock hours over the läsår,
   * before and after the proposal: asked when the school's mode is not OFF, absent otherwise. Whether the teacher is OVER it
   * is the dialog's warning (WARN) or the reason the proposal gave them nothing more (REFUSE). The level itself (the span times the
   * post, which gives the post back) is not sent: no page shows it, and a number nothing reads is a number that can leak the next
   * time somebody touches the line (review of #408, L-6).
   */
  scope?: { hoursBefore: number; hoursAfter: number; overBefore: boolean; overAfter: boolean };
}

/** One stretch of a changing post: its dates, weeks and target, and its minutes before and after, exact to two decimals. */
export interface ProposalStretch {
  from: string;
  to: string;
  weeks: number;
  targetMinutesPerWeek: number | null;
  before: number;
  after: number;
}

export interface ProposalAssignment {
  requirementId: string;
  subjectId: string;
  studentGroupId: string;
  /** The lead the row has now; null for a row nobody teaches. */
  fromTeacherId: string | null;
  toTeacherId: string;
  /** What the row charges its lead, exact to two decimals. */
  chargeMinutesPerWeek: number;
  /**
   * What the row charges each stretch of the side's post, in the order of
   * its `stretches`, where that post changes during the year: a dated row
   * weighs only the weeks it runs, so leaving it out gives back that much
   * to each stretch, not its year charge. Absent for a post the same all
   * year.
   */
  toStretchCharges?: number[];
  fromStretchCharges?: number[];
  /**
   * What the lead gives `toTeacherId` that they do not teach today (leads, co-leads or take lessons of): the subject, and the
   * years (a grade each). Absent when it gives nothing new, which is the usual case. The apply asks the caller to confirm every
   * such row (ApplyStaffingDto.confirmedNewTeaching).
   */
  newTeaching?: NewTeaching;
  reasons: {
    /** The strongest covering behörighet; null when none or none recorded. */
    qualificationKind: LoadQualification['kind'] | null;
    /** Leads or co-teaches another row of the subject, or taught it last year. */
    familiarWithSubject: boolean;
    taughtLastYear: boolean;
    /** Leads or co-teaches another row for the same group, as the proposal leaves it. */
    teachesGroupAlready: boolean;
  };
}

export interface ProposalUnstaffed {
  requirementId: string;
  subjectId: string;
  studentGroupId: string;
  chargeMinutesPerWeek: number;
  reason: StaffUnstaffedReason;
  /** NO_QUALIFIED_TEACHER where the row's own co-teacher is the only one qualified. */
  onlyCoTeacherQualified: boolean;
  /**
   * NO_CAPACITY_LEFT or NO_TEACHER_WITH_TARGET on a dated row: the posts
   * that change during the year which could otherwise have taken it — a
   * target above 0 in some stretch with teaching weeks, and under respect a
   * covering behörighet — and which the row excludes because it does not
   * fit their periods (allowedDatedRows). The engine counts them as candidates without room, or, planned
   * on a stretch with a target of 0 (a leave from January), as having no
   * target at all; this says why, so the dialog does not claim only that.
   * Absent when there are none.
   */
  excludedChanging?: string[];
}

export interface ProposalConflict {
  code: string;
  params: Record<string, string | number>;
  message: string;
  requirementIds: string[];
  /** "Matematik för 7B", in requirementIds' order. */
  requirementNames: string[];
  subjectIds: string[];
  /** Real user ids, in their own field only; the page names them from its staff list. */
  teacherIds: string[];
}

export interface StaffingProposal {
  status: StaffSolveStatus;
  /** No answer staffs more rows (by the first stage's weight): it was proven. */
  unstaffedProven: boolean;
  /** What the proposal was computed from; apply refuses any other state. */
  basisSha256: string;
  options: {
    onlyUnstaffed: boolean;
    /** Effective: on when asked or forced by REFUSE, never without records. */
    respectQualifications: boolean;
    respectForcedByPolicy: boolean;
    qualificationsRecorded: boolean;
    pinnedRequirementIds: string[];
  };
  loadModel: LoadModel;
  counts: {
    freeRequirements: number;
    openRequirements: number;
    keptRequirements: number;
    fixedRequirements: number;
    /** Posts of the year the school has released for the engine (släppt för motorn) that a teacher it chose leads: the ones a release is for. */
    releasedRequirements: number;
    /** Free rows whose lead is no longer active staff. */
    vacated: number;
    /** Rows naming one person as lead and co-teacher: kept as they are. */
    inconsistent: number;
    teachersSent: number;
    teachersWithTarget: number;
    teachersWithZeroTarget: number;
    teachersWithoutTarget: number;
  };
  /** Lead CHANGES only, by requirement id. */
  assignments: ProposalAssignment[];
  teachers: ProposalTeacher[];
  unstaffed: ProposalUnstaffed[];
  conflicts: ProposalConflict[];
  /** The engine's objective terms; null when the engine was not asked. */
  terms: { before: StaffTerms; after: StaffTerms } | null;
  /**
   * Present when the reader may not see when and how a post changes (Roller
   * i skolan, without HR-läs): every teacher is then stated over the year,
   * while the apply still judges a changing post per stretch, so a partial
   * selection can be refused or warned about where the figures show room.
   * Set for the whole answer, never per teacher: a per-teacher mark would
   * say whose post changes.
   */
  hrHidden?: true;
}

export interface StaffingApplyResult {
  updated: number;
  /** The basis AFTER the apply — what an undo must send. */
  basisSha256: string;
  warnings: BatchWarning[];
  /** The ScheduleChangeLogs row the apply wrote. */
  logId: string;
}

// ---------------------------------------------------------------------------
// What a proposal reads, and what it decides before the engine is asked

/** Everything a proposal reads, and so everything its basis covers. */
export interface StaffingState {
  schoolId: string;
  read: LoadRead;
  policy: EnforcedPolicy;
  /** Active TEACHER and SCHOOL_ADMIN ids, sorted: who can lead a post, so a row led by anybody else is vacated. */
  staffIds: string[];
  /**
   * Of them, who may be OFFERED a post: teachers, and administrators who
   * teach (Users.teaches). An administrator without the mark stays in
   * staffIds, so what she leads is not taken from her, but she is offered
   * nothing new (staff-candidates.ts). Not in the basis: an apply asks it
   * again of the state it finds, and a mark moved since the proposal refuses
   * the pick instead of making every earlier digest, an undo's included,
   * stale.
   */
  candidateIds: string[];
  /** Last year's teachers (Fas 5's fold) per requirement id, for rows whose group has a predecessor. */
  lastYear: Map<string, LastYearTeachers>;
  /**
   * The year's posts the school has released for the engine (TeachingRequirementReleases): only these, once they are staffed, may
   * be given to somebody else. In the basis, so an apply is refused as stale when a release has been set or taken back since.
   */
  released: ReadonlySet<string>;
  /**
   * The ordinance's lydelser, read only when the school's assignmentScopeMode is not OFF. Under REFUSE they are in the plan (a
   * teacher's highest level of teaching time is part of their limit) and so in the basis; under WARN they only judge the answer.
   */
  scopeVersions?: readonly ScopeVersion[];
}

type RowKind = 'FIXED' | 'KEPT' | 'OPEN';

export interface RowPlan {
  row: LoadRequirement;
  kind: RowKind;
  inconsistent: boolean;
  vacated: boolean;
  /** The lead as sent: active staff, never the co-teacher; null otherwise. */
  current: string | null;
  /** The co-teacher as sent: active staff; null otherwise. */
  co: string | null;
  chargeExact: number;
  chargeTenths: number;
  lessonMinutes: number;
  /** Free rows only: who may take it (behörighet, or "teaches the subject" without records), sorted. */
  eligible: string[];
  /** Free rows only: last year's teachers among the staff, sorted. */
  lastYear: string[];
  /**
   * Free rows only: never newly given it whatever eligible says, sorted. The
   * posts that change during the year which a dated row does not fit
   * (allowedDatedRows), a teacher who takes some of its lessons, and an
   * administrator without Users.teaches who would have room for it.
   */
  excluded: string[];
}

export interface TeacherPlan {
  userId: string;
  target: number | null;
  targetTenths: number | null;
  limitTenths: number | null;
  floorTenths: number | null;
  fixedTenths: number;
  /** fixedTenths + the kept rows they lead today. */
  currentTenths: number;
  keepOrShed: boolean;
  /**
   * The ordinance's highest level of their teaching time as a standardvecka in tenths (scopeCeilingTenths), when the school's mode is
   * not OFF and the level can be judged. Under REFUSE it is already part of limitTenths (the engine's hard limit); under WARN a search
   * still never takes a teacher over it who was not over it before.
   */
  scopeCeilingTenths?: number;
  /**
   * A post that changes during the year: the post, and the index and dates
   * of the stretch it is planned on (planOf). Absent for one that does not.
   */
  changing?: { employment: LoadEmployment; index: number; from: string; to: string };
}

export interface Plan {
  recorded: boolean;
  respect: boolean;
  respectForcedByPolicy: boolean;
  tolerance: number;
  staff: Set<string>;
  /** Of staff, who may be offered a post (Users.teaches for an administrator). */
  candidates: Set<string>;
  teachers: TeacherPlan[];
  teacherById: Map<string, TeacherPlan>;
  rows: RowPlan[];
  rowById: Map<string, RowPlan>;
  pinned: string[];
}

/**
 * Tjänstefördelningens bemanningsförslag (Fas 4): who should lead every
 * timplanspost, solved — the question Skola24 leaves to the admin and Untis
 * answers heuristically.
 *
 * NOTHING BUT OPAQUE IDS AND MINUTES CROSS. Every active member of staff is
 * sent — not only those already on a row, or a new teacher could never be
 * proposed — as a fresh uuid minted for this request, with integer tenths of
 * a minute: the target, the two edges of loadStatus's band, and what the
 * proposal may not move. Who may teach what is decided HERE, by the one rule
 * that decides it (qualificationCovers), and sent as deduplicated lists of
 * those uuids. The maps are locals of propose() and die with the response; the
 * proxy is handed empty ones, so not even a buggy engine sentence can be
 * turned back into anything (C5). Conflicts are realised below, to subject
 * names and row names only; a teacher returns as a real id in a field of its
 * own, and the page names them from the staff list it already has.
 *
 * THE ARITHMETIC IS FAS 1–3'S. Charges are chargedMinutes (lektionslängder,
 * recurrence, dates, lov, the FACTOR weight), loads countedMinutesByTeacher,
 * targets targetMinutesPerWeek, statuses loadStatus — so the before → after
 * the dialog shows is the matrix's own figure, and an answer that would put
 * a growing teacher OVER is refused here (502) before anybody sees it.
 *
 * APPLY IS ONE TRANSACTION AGAINST ITS BASIS, judged as one write by the
 * staffing policy (enforceRequirementBatch), and leaves one ScheduleChangeLogs
 * row; undo is the same route with the changes swapped and the returned basis.
 */
@Injectable()
export class StaffingProposalService {
  private readonly logger = new Logger(StaffingProposalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly proxy: OptimizationProxyService,
  ) {}

  /**
   * A proposal, and nothing written. The engine is called OUTSIDE the
   * transaction, as the room optimisation's is: a transaction held open across
   * a ten-second solve would pin a pooled connection. Apply trusts nothing from
   * here — it re-reads under its locks and compares the basis.
   */
  async propose(dto: StaffingProposalDto, user: AuthenticatedUser): Promise<StaffingProposal> {
    const requestId = randomUUID();
    const state = await this.prisma.withRls(user, (tx) => this.readState(tx, user, dto.academicYearId));
    const basisSha256 = basisOf(state);
    const plan = planOf(state, dto);
    // Whether the reader may see when and how a post changes (Roller i
    // skolan). The plan is the same either way; only what it says differs.
    const showsPeriods = readsHr(user);

    const free = plan.rows.filter((row) => row.kind !== 'FIXED');
    const open = free.filter((row) => row.kind === 'OPEN');
    const kept = free.filter((row) => row.kind === 'KEPT');

    const answer = (
      status: StaffSolveStatus,
      unstaffedProven: boolean,
      leads: Map<string, string>,
      unstaffed: Map<string, StaffUnstaffedReason>,
      conflicts: ProposalConflict[],
      terms: StaffingProposal['terms'],
    ): StaffingProposal =>
      this.proposalOf({
        state,
        plan,
        onlyUnstaffed: dto.onlyUnstaffed,
        basisSha256,
        showsPeriods,
        status,
        unstaffedProven,
        leads,
        unstaffed,
        conflicts,
        terms,
      });

    // Nothing to decide: every row is fixed (staffed, pinned or inconsistent).
    if (free.length === 0) {
      return answer('OPTIMAL', true, new Map(), new Map(), [], null);
    }
    // Nobody could take a new row: no staff, or nobody with a target above 0
    // and no row anybody keeps. Every open row stays open, provably; asking the
    // engine would only say so in ten more seconds (C9).
    const anyTarget = plan.teachers.some((teacher) => (teacher.target ?? 0) > 0);
    if (plan.teachers.length === 0 || (!anyTarget && kept.length === 0)) {
      const reasons = new Map<string, StaffUnstaffedReason>();
      for (const row of open) {
        reasons.set(
          row.row.id,
          plan.teachers.length === 0
            ? 'NO_CAPACITY_LEFT'
            : plan.respect && row.eligible.every((id) => id === row.co)
              ? 'NO_QUALIFIED_TEACHER'
              : 'NO_TEACHER_WITH_TARGET',
        );
      }
      return answer('OPTIMAL', true, new Map(), reasons, [], null);
    }

    // Counted as the engine's guard counts (estimate_model_size), from above:
    // respected, a row's candidates are its eligibility set; not respected,
    // every teacher is — the set is only a preference then — plus one per
    // teacher. An estimate for the sentence; the engine's own guard decides.
    const variables =
      free.reduce((sum, row) => sum + (plan.respect ? row.eligible.length : plan.teachers.length), 0) +
      plan.teachers.length;
    const tooLarge = (): BadRequestException =>
      new BadRequestException({
        // The catalogue's sentence (engineMessages.STAFF_MODEL_TOO_LARGE), with its numbers.
        message:
          `Det finns för många möjliga lärartilldelningar att väga på en gång: omkring ${variables} modellvariabler ` +
          `mot gränsen ${MODEL_VARIABLE_LIMIT}. Behåll de poster som är klara som de är, eller registrera behörigheter ` +
          'så att färre lärare är kandidater för varje post, och försök igen.',
        code: STAFF_MODEL_TOO_LARGE,
        params: { variables, limit: MODEL_VARIABLE_LIMIT },
      });

    const { payload, maps } = anonymise(requestId, plan, dto.weights);
    const teachersSent = payload.teachers.length;
    const rowsSent = payload.requirements.length;
    if (teachersSent > MAX_TEACHERS || rowsSent > MAX_REQUIREMENTS) {
      throw new BadRequestException({
        message:
          `Förslaget skulle väga ${teachersSent} lärare och ${rowsSent} timplansposter, men motorn tar högst ` +
          `${MAX_TEACHERS} lärare och ${MAX_REQUIREMENTS} poster åt gången. Behåll de poster som är klara som de är ` +
          'och försök igen.',
        code: STAFF_PROPOSAL_TOO_MANY,
        params: {
          teachers: teachersSent,
          requirements: rowsSent,
          limitTeachers: MAX_TEACHERS,
          limitRequirements: MAX_REQUIREMENTS,
        },
      });
    }
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_STAFF_BODY_BYTES) throw tooLarge();

    let response: StaffResponse;
    try {
      response = await this.proxy.callAiEngine<StaffResponse>(STAFF_PATH, payload, emptyAnonMaps());
    } catch (error) {
      // An engine without the route — an older deploy — answers 404 (or 405)
      // with "Not Found", which forwarded as it is reads exactly like the
      // year's own 404. Named, so the page can say "not yet" instead (C4).
      if (error instanceof HttpException && [404, 405].includes(error.getStatus())) {
        throw new ServiceUnavailableException({
          message: 'Motorn kan ännu inte föreslå bemanning. Försök igen om en stund.',
          code: STAFF_ENGINE_UNAVAILABLE,
        });
      }
      throw error;
    }

    const realised = this.realise(response, state, plan, maps);
    this.logger.log(
      `Staffing proposal [requestId=${requestId}, status=${response.status}, teachers=${plan.teachers.length}, ` +
        `rows=${plan.rows.length}, free=${free.length}, staffed=${realised.leads.size}, unstaffed=${realised.unstaffed.size}, ` +
        `conflicts=${realised.conflicts.length}, givenBack=${realised.givenBack}]`,
    );
    // An answer that had rows given back is no longer the engine's optimum: nothing proves what stays unstaffed and its figures
    // describe another answer, so it is a feasible one without them (as a choice a search made is).
    const asAnswered = realised.givenBack === 0;
    return answer(
      asAnswered ? response.status : 'FEASIBLE',
      asAnswered && response.unstaffedProven === true,
      realised.leads,
      realised.unstaffed,
      realised.conflicts,
      asAnswered && response.terms ? { before: terms(response.terms.before), after: terms(response.terms.after) } : null,
    );
  }

  /**
   * Apply a proposal (or a selection of it) — or, with its changes swapped,
   * `undo: true` and the basis the apply returned, undo one. One RLS
   * transaction, all or nothing.
   *
   * THE LOCK ORDER (C6): the year's advisory lock (one apply at a time), the
   * posts of every teacher the changes name (as a PATCH locks them), the
   * changed timplansposter themselves, and only then the read the basis is
   * computed from. A PATCH takes the posts, then its row — the same order, so
   * the two queue rather than deadlock — and one that committed before the row
   * lock is in the read, so its change refuses the apply as stale instead of
   * being judged for a subject the row no longer has.
   */
  async apply(dto: ApplyStaffingDto, user: AuthenticatedUser): Promise<StaffingApplyResult> {
    const seen = new Set<string>();
    for (const change of dto.changes) {
      if (seen.has(change.requirementId)) {
        throw new BadRequestException({ message: `Requirement ${change.requirementId} is changed more than once.`, code: STAFFING_REQUIREMENT_TWICE });
      }
      seen.add(change.requirementId);
      // A proposal never leaves a staffed row with nobody; only reversing one
      // puts back the "nobody" an open row had.
      if (change.toTeacherId === null && dto.undo !== true) {
        throw new BadRequestException(
          { message: `Requirement ${change.requirementId}: toTeacherId may be null only when undoing an apply.`, code: STAFFING_TEACHER_NULL_OUTSIDE_UNDO },
        );
      }
      if (change.toTeacherId === change.fromTeacherId) {
        throw new BadRequestException({ message: `Requirement ${change.requirementId} is changed to the teacher it has.`, code: STAFFING_TEACHER_UNCHANGED });
      }
    }

    const result = await this.prisma.withRls(user, async (tx) => {
      // At most 5 s: a schemaförslag apply holds this key too (regeneration-lock.ts).
      await lockApplyYearKey(tx, 'staffing-proposal', dto.academicYearId);
      // A handover between two teachers writes posts under the same key, one step at a time: the proposal is not written between two of them (V2b2).
      if (await yearHasRunningHandover(tx, dto.academicYearId)) throw teacherHandoverRunning();
      const people = [
        ...new Set(
          dto.changes.flatMap((change) => [change.fromTeacherId, change.toTeacherId]).filter((id): id is string => id !== null),
        ),
      ];
      const postsLocked = await lockEmploymentsOf(tx, dto.academicYearId, people);
      const rowIds = [...seen].sort();
      await tx.$queryRaw`
        SELECT "id"
        FROM "TeachingRequirements"
        WHERE "id" = ANY(${rowIds}::uuid[])
        ORDER BY "id"
        FOR NO KEY UPDATE
      `;

      const state = await this.readState(tx, user, dto.academicYearId);
      // The proposal's own basis, or (coversWeek) that and the week's together: the week is read again only when the caller says
      // it showed it, so every other apply, a stale one included, is judged by the one digest it always was and fetches nothing.
      const basisHolds =
        dto.coversWeek === true
          ? await this.weekBasisHolds(tx, user, dto, basisOf(state))
          : basisOf(state) === dto.basisSha256;
      if (!basisHolds) throw stale();

      const rows = new Map(state.read.input.requirements.map((row) => [row.id, row]));
      const staff = new Set(state.staffIds);
      const candidates = new Set(state.candidateIds);
      const restoring: string[] = [];
      /** A post whose teacher the school chose (active staff) and has not released for the engine. */
      const isChosenAndNotReleased = (row: { id: string; teacherId: string | null }): boolean =>
        row.teacherId !== null && staff.has(row.teacherId) && !state.released.has(row.id);
      for (const change of dto.changes) {
        const row = rows.get(change.requirementId);
        if (!row) throw new BadRequestException({ message: `Requirement ${change.requirementId} is not in this academic year.`, code: STAFFING_REQUIREMENT_OUTSIDE_YEAR });
        if (change.toTeacherId !== null && !candidates.has(change.toTeacherId)) {
          // An undo may put back a lead who has left since, or one who no
          // longer teaches (an administrator whose mark was taken off): that
          // is the state the apply found. Anybody else must be offered the
          // post, which an administrator without the mark is not.
          if (dto.undo === true) {
            if (!staff.has(change.toTeacherId)) restoring.push(change.toTeacherId);
          } else if (staff.has(change.toTeacherId)) {
            // An administrator the school has marked as teaching was offered posts when the proposal was computed, and the mark has
            // been taken off since. The basis holds who is staff and not who is a candidate (a new basis would make every digest,
            // an undo's too, out of date at each change of a mark), so the proposal still passes the basis and is old only here.
            // It is the proposal gone old, as any other change under it is: "calculate again", the flow the dialog already has
            // (review of #340, LÅG-3; it was a 400 with an English sentence and a uuid that the dialog showed as it stood).
            throw stale();
          } else {
            throw new BadRequestException({ message: `Teacher ${change.toTeacherId} is not active staff of this school.`, code: STAFFING_TEACHER_NOT_STAFF });
          }
        }
        if (change.toTeacherId !== null && change.toTeacherId === row.coTeacherId) {
          throw new BadRequestException({ message: SAME_TEACHER_TWICE, code: TEACHER_TWICE_ON_POST });
        }
        // Delade lektioner: a teacher who takes some of the row's lessons
        // cannot also be its lead (the trigger's rule (d)); the plan never
        // proposes it, and an apply naming it is answered by name.
        if (change.toTeacherId !== null && (row.shares ?? []).some((share) => share.teacherId === change.toTeacherId)) {
          throw requirementSharesConflict('TEACHER_ON_POST');
        }
        if (row.teacherId !== change.fromTeacherId) throw stale();
        // A teacher the school chose is moved by nobody who has not been released for the engine. A proposal holds no such row
        // (planOf) and the basis covers the releases, so this is a request made by hand. An undo puts back what an apply moved.
        if (dto.undo !== true && isChosenAndNotReleased(row)) throw rowNotReleased(row);
      }
      if (restoring.length > 0) {
        const wanted = [...new Set(restoring)];
        const found = await tx.user.findMany({
          where: { id: { in: wanted }, role: { in: ['TEACHER', 'SCHOOL_ADMIN'] } },
          select: { id: true },
        });
        if (found.length !== wanted.length) {
          throw new BadRequestException({ message: 'An undo may only put back a teacher of this school.', code: REQUEST_NOT_VALID, params: { reason: 'AN_UNDO_MAY_ONLY_PUT' } });
        }
      }

      const reversal = dto.undo === true ? await this.appliedBefore(tx, dto) : undefined;
      const warnings = enforceRequirementBatch({
        input: state.read.input,
        policy: state.policy,
        postsLocked,
        changes: dto.changes.map((change) => ({ requirementId: change.requirementId, teacherId: change.toTeacherId })),
        rowName: (requirementId) => {
          const row = rows.get(requirementId)!;
          return requirementName(row.subjectName, row.groupName);
        },
        restoring: reversal,
        // The same lydelser the search read, so an apply is judged against the ordinance as the proposal was; absent where the
        // school asks nothing of it.
        ...(state.scopeVersions ? { scopeVersions: state.scopeVersions } : {}),
      });

      // `undo: true` is what a caller says, and the log is what proves it: only a request that reverses the apply the log holds puts
      // back what was, and asks nothing. One that says undo and reverses no apply is judged as any write, here as by the policy above
      // (the REFUSE test "undo:true is no way round REFUSE"), so the two gates of the proposal hold for a call that does not come
      // from the dialog as the manual says they do.
      const reversing = dto.undo === true && reversal !== undefined;
      if (dto.undo === true && !reversing) {
        for (const change of dto.changes) {
          const row = rows.get(change.requirementId)!;
          if (isChosenAndNotReleased(row)) throw rowNotReleased(row);
        }
      }

      if (!reversing) {
        // The second confirmation: a change that gives a teacher a subject or a årskurs they do not teach today (computed from the
        // rows as the basis says they are, as the proposal named them) is written only with the caller's yes for that very change.
        // After the policy's own judgement above, so a change the school's rules refuse is refused as that and not first asked about.
        const teachingNow = teachingToday(state.read.input.requirements);
        const confirmed = new Set((dto.confirmedNewTeaching ?? []).map((entry) => `${entry.requirementId}>${entry.toTeacherId}`));
        const unconfirmed = [...dto.changes]
          .sort((a, b) => compareIds(a.requirementId, b.requirementId))
          .flatMap((change) => {
            if (change.toTeacherId === null) return [];
            const given = newTeachingOf(teachingNow, rows.get(change.requirementId)!, change.toTeacherId);
            return given !== null && !confirmed.has(`${change.requirementId}>${change.toTeacherId}`) ? [{ change, given }] : [];
          });
        if (unconfirmed.length > 0) {
          const first = unconfirmed[0]!;
          throw new ConflictException({
            message:
              `Förslaget ger ${unconfirmed.length} ${unconfirmed.length === 1 ? 'ändring' : 'ändringar'} en lärare ett ämne eller en årskurs ` +
              'som läraren inte undervisar i i dag. Bekräfta dem särskilt innan förslaget tillämpas.',
            code: STAFF_NEW_TEACHING_UNCONFIRMED,
            // Flat: a nested value never reaches the client (http-exception.filter.ts keeps a code and flat params).
            params: {
              count: unconfirmed.length,
              requirementId: first.change.requirementId,
              userId: first.change.toTeacherId!,
              newSubject: first.given.subject ? 1 : 0,
              newYears: first.given.years.join(','),
            },
          });
        }
      }

      // One statement per (from, to) pair, each still carrying the from-lead:
      // the basis says every row has it, and this makes the write itself
      // refuse otherwise rather than trusting the read.
      const byPair = new Map<string, { from: string | null; to: string | null; ids: string[] }>();
      for (const change of dto.changes) {
        const key = `${change.fromTeacherId ?? ''}>${change.toTeacherId ?? ''}`;
        const pair = byPair.get(key);
        if (pair) pair.ids.push(change.requirementId);
        else byPair.set(key, { from: change.fromTeacherId, to: change.toTeacherId, ids: [change.requirementId] });
      }
      for (const pair of byPair.values()) {
        const { count } = await tx.teachingRequirement.updateMany({
          where: { id: { in: pair.ids }, academicYearId: dto.academicYearId, teacherId: pair.from },
          data: { teacherId: pair.to },
        });
        if (count !== pair.ids.length) throw stale();
      }
      // Förlagda poster on a shared post (placement-teachers.ts): only the lead
      // changes, so the new lead's lessons are the old lead's exactly and the
      // old lead's förläggningar follow; an undo that puts back "nobody" is
      // refused by naming the förläggning to change first.
      await carryPlacementTeachers(
        tx,
        dto.changes.map((change) => {
          const row = rows.get(change.requirementId)!;
          const post = {
            lessonsPerWeek: row.lessonsPerWeek,
            minutesPerLesson: row.minutesPerLesson,
            lessonLengths: row.lessonLengths,
            // Read from a NOT NULL column; the load input's type leaves it optional.
            recurrence: row.recurrence ?? 'ALL_WEEKS',
            // Not read by followPlacements: a post in a block has no förläggning (BLOCK).
            blockId: null,
            shares: row.shares ?? [],
          };
          return {
            requirementId: change.requirementId,
            before: { ...post, teacherId: change.fromTeacherId },
            after: { ...post, teacherId: change.toTeacherId },
          };
        }),
      );

      // The basis of what is now stored: what was read with the changes laid
      // over it. Only teacherId was written and the year's lock keeps every
      // other apply out, so a fresh read hashes to exactly this.
      const toById = new Map(dto.changes.map((change) => [change.requirementId, change.toTeacherId]));
      const after: StaffingState = {
        ...state,
        read: {
          ...state.read,
          input: {
            ...state.read.input,
            requirements: state.read.input.requirements.map((row) =>
              toById.has(row.id) ? { ...row, teacherId: toById.get(row.id)! } : row,
            ),
          },
        },
      };
      const basisAfter = basisOf(after);

      // One row of the audit trail for the whole apply: ids only — no load, no
      // target, no name — as the timetable's other writes keep it.
      const ordered = [...dto.changes].sort((a, b) => compareIds(a.requirementId, b.requirementId));
      const log = await tx.scheduleChangeLog.create({
        data: {
          schoolId: state.schoolId,
          academicYearId: dto.academicYearId,
          masterLessonId: null,
          actorId: user.userId ?? null,
          action: 'UPDATE',
          before: {
            kind: 'STAFFING_PROPOSAL',
            changes: ordered.map((change) => ({ requirementId: change.requirementId, teacherId: change.fromTeacherId })),
          },
          after: {
            kind: 'STAFFING_PROPOSAL',
            undo: dto.undo === true,
            basisBefore: dto.basisSha256,
            basisAfter,
            changes: ordered.map((change) => ({ requirementId: change.requirementId, teacherId: change.toTeacherId })),
          },
        },
        select: { id: true },
      });

      return { updated: dto.changes.length, basisSha256: basisAfter, warnings, logId: log.id };
    })
      // A refusal the database makes that the checks above did not foresee (a förläggning written on one of the
      // posts at once, FP409; a deadlock) is the 409 a PATCH would answer, never a 500 (review of #298, LÅG-3).
      .catch((error: unknown) => rethrowPrismaError(error));

    this.logger.log(
      `Staffing applied [academicYearId=${dto.academicYearId}, updated=${result.updated}, undo=${dto.undo === true}, ` +
        `warnings=${result.warnings.length}, log=${result.logId}]`,
    );
    return result;
  }

  // ---------------------------------------------------------------------------

  /**
   * For an undo: the leads the apply it reverses found, row by row — or
   * undefined when it reverses none, and is then judged as any write.
   *
   * The apply is the latest STAFFING_PROPOSAL log row of the year that is not
   * itself an undo, whose basisAfter is the basis this undo was checked
   * against (so nothing has changed since it), and of whose changes every
   * change here is the exact reversal (from its `to`, back to its `from`). A
   * partial undo — a selection of the apply's rows — qualifies; a change the
   * apply did not make does not, and turns the whole batch back into an
   * ordinary one. Read under the year's lock, through RLS (admin only).
   */
  private async appliedBefore(
    tx: PrismaClient,
    dto: ApplyStaffingDto,
  ): Promise<ReadonlyMap<string, string | null> | undefined> {
    const logs = await tx.scheduleChangeLog.findMany({
      where: {
        academicYearId: dto.academicYearId,
        masterLessonId: null,
        action: 'UPDATE',
        after: { path: ['basisAfter'], equals: dto.basisSha256 },
      },
      orderBy: { createdAt: 'desc' },
      select: { before: true, after: true },
    });
    for (const log of logs) {
      const after = log.after as { kind?: unknown; undo?: unknown; basisAfter?: unknown; changes?: unknown } | null;
      const before = log.before as { kind?: unknown; changes?: unknown } | null;
      if (after?.kind !== 'STAFFING_PROPOSAL' || after.undo !== false || after.basisAfter !== dto.basisSha256) continue;
      if (before?.kind !== 'STAFFING_PROPOSAL') continue;
      const leads = (changes: unknown): Map<string, string | null> =>
        new Map(
          (Array.isArray(changes) ? changes : []).map((change: { requirementId: string; teacherId: string | null }) => [
            change.requirementId,
            change.teacherId,
          ]),
        );
      const was = leads(before.changes);
      const became = leads(after.changes);
      const reverses = dto.changes.every(
        (change) =>
          became.has(change.requirementId) &&
          became.get(change.requirementId) === change.fromTeacherId &&
          was.has(change.requirementId) &&
          was.get(change.requirementId) === change.toTeacherId,
      );
      if (reverses) return was;
    }
    return undefined;
  }

  /**
   * An apply that says it covers the week (ApplyStaffingDto.coversWeek) carries the proposal's basis AND the week's together
   * (withWeekBasis, staffing-week.service.ts): this reads the week as Kontrollera veckan reads it, under the same lock and
   * in the same transaction and BEFORE the apply writes, and holds only if both are as they were. A proposal judged against
   * one week is not applied to another, whatever changed it (a room, a reservation, a lunch rule, a pupil).
   *
   * Not a gate on its own: an apply that does not say it covers the week is judged by the proposal's own basis and never
   * gets here, and a week the gateway cannot build (a refusal of its own pre-flight, a year that is not open) is one that
   * has changed since a figure was made of it, so it is stale. A fault that is not a refusal is not "stale": it is thrown.
   */
  private async weekBasisHolds(
    tx: PrismaClient,
    user: AuthenticatedUser,
    dto: ApplyStaffingDto,
    staffingBasis: string,
  ): Promise<boolean> {
    try {
      const prepared = await this.proxy.prepareSchedule(tx, dto.academicYearId, user, { skipUnstaffedRefusal: true });
      return prepared.ready && withWeekBasis(staffingBasis, weekBasisOf(prepared.basisParts)) === dto.basisSha256;
    } catch (error) {
      // A refusal the fetch makes of its own (a year not yet activated) is a week that cannot be judged: stale, not a 500.
      if (error instanceof HttpException) return false;
      throw error;
    }
  }

  /**
   * The basis of the year's tjänstefördelning as it stands in the caller's transaction: what a proposal read earlier is
   * compared with, by the one reader that must not judge a proposal that has gone old (staffing-week.service.ts).
   */
  async currentBasis(tx: PrismaClient, user: AuthenticatedUser, academicYearId: string): Promise<string> {
    return basisOf(await this.readState(tx, user, academicYearId));
  }

  /** One read, in the caller's transaction, of everything the proposal and its basis depend on. */
  private async readState(tx: PrismaClient, user: AuthenticatedUser, academicYearId: string): Promise<StaffingState> {
    const schoolId = requireSchoolId(user);
    const plainRead = await readLoadInput(tx, user, academicYearId, schoolId);
    if (!plainRead) throw new NotFoundException({ message: 'Academic year not found.', code: ACADEMIC_YEAR_NOT_FOUND });
    const policy = await readCheckPolicy(tx, schoolId, readsHr(user));
    // The ordinance's lydelser: only when the school asks the question (OFF reads nothing), so a school that has turned it off sends
    // the statements it always did. With them the rektor's levels and exceptions of the year, for a year the ordinance reaches.
    const scopeVersions = scopeModeOf(policy) === 'OFF' ? undefined : await readScopeVersions(tx, plainRead.input.year.startDate);
    const read = scopeVersions
      ? { ...plainRead, input: await withScopeAssessments(tx, plainRead.input, scopeVersions, academicYearId) }
      : plainRead;
    const { staffIds, candidateIds } = await readActiveStaff(tx, academicYearId);
    const groups = await tx.studentGroup.findMany({
      where: { academicYearId, predecessorId: { not: null } },
      select: { id: true, predecessorId: true },
    });
    const predecessorOf = new Map(
      groups.filter((group) => group.predecessorId !== null).map((group) => [group.id, group.predecessorId!]),
    );
    const keyed = read.input.requirements.flatMap((row) => {
      const predecessorId = predecessorOf.get(row.studentGroupId);
      return predecessorId ? [{ id: row.id, predecessorId, subjectId: row.subjectId }] : [];
    });
    const folded = await readLastYearTeachers(tx, keyed);
    const lastYear = new Map<string, LastYearTeachers>();
    for (const row of keyed) {
      const teachers = folded.get(lastYearKey(row.predecessorId, row.subjectId));
      if (teachers) lastYear.set(row.id, teachers);
    }
    // Släppt för motorn: this year's posts only (the post's own year), through the administrators' read arm.
    const releases = await tx.teachingRequirementRelease.findMany({
      where: { requirement: { academicYearId } },
      select: { requirementId: true },
    });
    const yearPosts = new Set(read.input.requirements.map((row) => row.id));
    const released = new Set(releases.map((release) => release.requirementId).filter((id) => yearPosts.has(id)));
    return { schoolId, read, policy, staffIds, candidateIds, lastYear, released, ...(scopeVersions ? { scopeVersions } : {}) };
  }

  /**
   * The year's plan as a search for a choice of leads reads it (staffing-search.service.ts): the state in the caller's
   * transaction, the plan of the posts the school has released (`onlyUnstaffed` off) with behörighet always respected, and
   * the proposal's own basis. Nothing is asked of the engine.
   */
  async readPlan(
    tx: PrismaClient,
    user: AuthenticatedUser,
    dto: Pick<StaffingProposalDto, 'academicYearId' | 'pinnedRequirementIds'>,
  ): Promise<{ state: StaffingState; plan: Plan; basisSha256: string }> {
    const state = await this.readState(tx, user, dto.academicYearId);
    const plan = planOf(state, {
      onlyUnstaffed: false,
      respectQualifications: true,
      pinnedRequirementIds: dto.pinnedRequirementIds,
    });
    return { state, plan, basisSha256: basisOf(state) };
  }

  /**
   * The proposal a choice of leads makes, in the shape every proposal has (dialog, apply, week before and after), for leads the
   * caller chose and judged itself: it is no answer of the engine, so `terms` is null and the status FEASIBLE. `leads` holds
   * the lead of every free row the choice moved, and the others as they are.
   */
  proposalFromLeads(
    state: StaffingState,
    plan: Plan,
    leads: Map<string, string>,
    basisSha256: string,
    user: AuthenticatedUser,
  ): StaffingProposal {
    return this.proposalOf({
      state,
      plan,
      onlyUnstaffed: false,
      basisSha256,
      showsPeriods: readsHr(user),
      status: 'FEASIBLE',
      unstaffedProven: false,
      leads,
      unstaffed: new Map(),
      conflicts: [],
      terms: null,
    });
  }

  /** The proposal object, from a plan and the leads an answer gives its free rows (what `propose` and a search both return). */
  private proposalOf(args: {
    state: StaffingState;
    plan: Plan;
    onlyUnstaffed: boolean;
    basisSha256: string;
    showsPeriods: boolean;
    status: StaffSolveStatus;
    unstaffedProven: boolean;
    leads: Map<string, string>;
    unstaffed: Map<string, StaffUnstaffedReason>;
    conflicts: ProposalConflict[];
    terms: StaffingProposal['terms'];
  }): StaffingProposal {
    const { state, plan, onlyUnstaffed, basisSha256, showsPeriods, status, unstaffedProven, leads, unstaffed, conflicts, terms } = args;
    const shownTarget = (teacher: TeacherPlan) => shownTargetOf(state.read.input, teacher, showsPeriods);
    const free = plan.rows.filter((row) => row.kind !== 'FIXED');
    const open = free.filter((row) => row.kind === 'OPEN');
    const kept = free.filter((row) => row.kind === 'KEPT');
    return {
      status,
      unstaffedProven,
      basisSha256,
      options: {
        onlyUnstaffed,
        respectQualifications: plan.respect,
        respectForcedByPolicy: plan.respectForcedByPolicy,
        qualificationsRecorded: plan.recorded,
        pinnedRequirementIds: plan.pinned,
      },
      loadModel: state.read.loadModel,
      counts: {
        freeRequirements: free.length,
        openRequirements: open.length,
        keptRequirements: kept.length,
        fixedRequirements: plan.rows.length - free.length,
        // Released AND led by somebody the school chose: the posts the release means anything for. A released post nobody teaches, or
        // whose teacher has left, is open to the proposal with or without it, and counting it would have the dialog say that a post it
        // offers is "left as it is" (releasedSkipped) or that a release is there when no staffed post has one (nothingToDoRelease).
        releasedRequirements: plan.rows.filter(
          (row) => state.released.has(row.row.id) && row.row.teacherId !== null && plan.staff.has(row.row.teacherId),
        ).length,
        vacated: plan.rows.filter((row) => row.vacated).length,
        inconsistent: plan.rows.filter((row) => row.inconsistent).length,
        teachersSent: plan.teachers.length,
        teachersWithTarget: plan.teachers.filter((t) => shownTarget(t) !== null).length,
        teachersWithZeroTarget: plan.teachers.filter((t) => shownTarget(t) === 0).length,
        teachersWithoutTarget: plan.teachers.filter((t) => shownTarget(t) === null).length,
      },
      ...this.compose(state, plan, leads, unstaffed, showsPeriods),
      // A conflict that names a changing post states its plan's stretch (the
      // engine's STAFF_TEACHER_CAPACITY_ZERO: what it carries against the
      // stretch's limit), which would give back the post's level in it. Left
      // out for a reader who may not see that; the rows it would have
      // explained still say why they stay unstaffed.
      conflicts: showsPeriods
        ? conflicts
        : conflicts.filter((conflict) => !conflict.teacherIds.some((id) => plan.teacherById.get(id)?.changing)),
      terms,
      ...(showsPeriods ? {} : { hrHidden: true as const }),
    };
  }

  /**
   * The engine's answer in real ids — refused whole (502) when it is not an
   * answer to the question asked. Every rule the engine was given is checked
   * again here, where the write will be made: a proposal that broke one would
   * have the admin confirm a change that enforcement then refuses, or worse,
   * one that unstaffs a row taught today.
   */
  private realise(
    response: StaffResponse,
    state: StaffingState,
    plan: Plan,
    maps: StaffAnonMaps,
  ): { leads: Map<string, string>; unstaffed: Map<string, StaffUnstaffedReason>; conflicts: ProposalConflict[]; givenBack: number } {
    const bad = (what: string): HttpException => {
      this.logger.error(`Rejected a staffing proposal: ${what}`);
      return new HttpException(
        { message: 'The AI engine returned a staffing proposal that does not match the request.', code: ENGINE_UNAVAILABLE_CODE },
        HttpStatus.BAD_GATEWAY,
      );
    };
    const realRequirement = reverse(maps.requirements);
    const realTeacher = reverse(maps.teachers);
    const realSubject = reverse(maps.subjects);
    if (response.status !== 'OPTIMAL' && response.status !== 'FEASIBLE') throw bad(`status ${String(response.status)}`);

    const leads = new Map<string, string>();
    for (const assignment of response.assignments) {
      const requirementId = realRequirement.get(assignment.requirementId);
      const teacherId = realTeacher.get(assignment.teacherId);
      if (!requirementId || !teacherId) throw bad('an unknown id');
      const row = plan.rowById.get(requirementId)!;
      if (leads.has(requirementId)) throw bad(`row ${assignment.requirementId} assigned twice`);
      const refusal = leadRefusal(plan, row, teacherId);
      if (refusal !== null) throw bad(`row ${assignment.requirementId}: ${refusal}`);
      leads.set(requirementId, teacherId);
    }

    const unstaffed = new Map<string, StaffUnstaffedReason>();
    for (const entry of response.unstaffed) {
      const requirementId = realRequirement.get(entry.requirementId);
      if (!requirementId) throw bad('an unknown id');
      const row = plan.rowById.get(requirementId)!;
      if (row.kind !== 'OPEN') throw bad(`${row.kind.toLowerCase()} row ${entry.requirementId} unstaffed`);
      if (leads.has(requirementId) || unstaffed.has(requirementId)) {
        throw bad(`row ${entry.requirementId} both staffed and unstaffed, or unstaffed twice`);
      }
      if (!STAFF_UNSTAFFED_REASONS.includes(entry.reason)) throw bad(`reason ${String(entry.reason)}`);
      unstaffed.set(requirementId, entry.reason);
    }
    for (const row of plan.rows) {
      if (row.kind === 'FIXED') continue;
      if (!leads.has(row.row.id) && !unstaffed.has(row.row.id)) {
        throw bad(`${row.kind.toLowerCase()} row ${maps.requirements.get(row.row.id)} neither staffed nor unstaffed`);
      }
    }

    // The recount the write will be judged by: nobody whose minutes grow may
    // end OVER (enforcement's question, with its rounding).
    const input = state.read.input;
    const growth = growthRefusal(state, plan, leads);
    if (growth !== null) {
      throw bad(
        growth.kind === 'PERIOD'
          ? `changing post ${maps.teachers.get(growth.userId)} grows past a period`
          : `teacher ${maps.teachers.get(growth.userId)} grows past the limit`,
      );
    }
    // The ordinance's highest level of teaching time, under REFUSE: the apply refuses a teacher who ends over it with more hours. The
    // engine planned against a standardvecka edge (scopeCeilingTenths), which is the ordinance's only where the school charges whole
    // lessons and the teacher keeps the stages they have, so an answer can leave a teacher over the real hours without any fault of
    // the engine's, and asking again gives the same answer. The rows given beyond the edge are given back (giveBackOverScope), not the
    // whole proposal refused as an outage.
    const givenBack = giveBackOverScope(state, plan, leads, unstaffed);
    if (givenBack === null) throw bad("a teacher ends over the ordinance's highest level of teaching time");

    // Conflicts, realised by this service from its own maps — subjects to
    // their names, rows to "Matematik för 7B", teachers to real ids in their
    // own field only — and never by the proxy, which holds no teacher map.
    const subjectName = new Map(input.requirements.map((row) => [row.subjectId, row.subjectName]));
    const real = (map: Map<string, string>, ids: readonly string[]): string[] =>
      ids.map((id) => {
        const found = map.get(id);
        if (!found) throw bad('an unknown id in a conflict');
        return found;
      });
    const conflicts = response.conflicts.map((conflict): ProposalConflict => {
      const params: Record<string, string | number> = {};
      for (const [key, value] of Object.entries(conflict.params ?? {})) {
        if (key === 'subject' && typeof value === 'string') {
          const subjectId = realSubject.get(value);
          if (!subjectId) throw bad('an unknown subject in a conflict');
          params[key] = subjectName.get(subjectId) ?? '';
        } else {
          params[key] = value;
        }
      }
      const requirementIds = real(realRequirement, conflict.requirementIds ?? []);
      return {
        code: conflict.code,
        params,
        // Only whole uuids, and only subjects: the one id an engine sentence names.
        message: String(conflict.message ?? '').replace(UUID, (found) => {
          const subjectId = realSubject.get(found);
          return subjectId ? (subjectName.get(subjectId) ?? found) : found;
        }),
        requirementIds,
        requirementNames: requirementIds.map((id) => {
          const row = plan.rowById.get(id)!.row;
          return requirementName(row.subjectName, row.groupName);
        }),
        subjectIds: real(realSubject, conflict.subjectIds ?? []),
        teacherIds: real(realTeacher, conflict.teacherIds ?? []),
      };
    });

    return { leads, unstaffed, conflicts, givenBack: givenBack.length };
  }

  /**
   * Per-teacher before → after, the changed rows with their reasons, and the
   * unstaffed rest. `showsPeriods` is whether the reader may see when a post
   * changes during the year (Roller i skolan, readsHr): without it a changing
   * post is stated as the year, its target the report's, with no stretch
   * dates, stretches or per-stretch charges, and no row names the changing
   * posts it excluded. The plan itself is the same for every reader.
   */
  private compose(
    state: StaffingState,
    plan: Plan,
    leads: Map<string, string>,
    unstaffed: Map<string, StaffUnstaffedReason>,
    showsPeriods: boolean,
  ): Pick<StaffingProposal, 'assignments' | 'teachers' | 'unstaffed'> {
    const input = state.read.input;
    const afterInput = overlay(input, plan, leads);
    const before = countedMinutesByTeacher(input);
    const after = countedMinutesByTeacher(afterInput);
    const point = (minutes: number, target: number | null): TeacherLoadPoint => ({
      countedMinutesPerWeek: Math.round(minutes),
      countedExact: round2(minutes),
      percentOfTarget: percentOfTarget(minutes, target),
      status: loadStatus(minutes, target, plan.tolerance),
    });

    // A changing post's before and after are its planned stretch's minutes.
    const stretchMinutes = (from: LoadInput, changing: NonNullable<TeacherPlan['changing']>) =>
      stretchLoads(from, changing.employment)[changing.index]?.counted ?? 0;
    const stretchesOf = (changing: NonNullable<TeacherPlan['changing']>): ProposalStretch[] => {
      const is = stretchLoads(afterInput, changing.employment);
      return stretchLoads(input, changing.employment).map((was, index) => ({
        from: was.stretch.from,
        to: was.stretch.to,
        weeks: was.weeks,
        targetMinutesPerWeek: was.target,
        before: round2(was.counted),
        after: round2(is[index]?.counted ?? 0),
      }));
    };
    const scopeOf = (teacher: TeacherPlan): Pick<ProposalTeacher, 'scope'> => {
      if (!state.scopeVersions || scopeModeOf(state.policy) === 'OFF') return {};
      const was = scopeOfTeacher(input, state.scopeVersions, teacher.userId);
      const is = scopeOfTeacher(afterInput, state.scopeVersions, teacher.userId);
      if (!was || !is) return {};
      // Nothing is said of a teacher the ordinance judges neither before nor after: a läsår it does not reach (every one that begins
      // before 2027-07-01: "Enligt förordningen: 129 → 387 h" under a year it does not govern), a teacher with no post, hours in no stage.
      if (was.verdict === 'NOT_JUDGED' && is.verdict === 'NOT_JUDGED') return {};
      return {
        scope: {
          hoursBefore: was.teachingHours,
          hoursAfter: is.teachingHours,
          overBefore: was.verdict === 'OVER_MAX',
          overAfter: is.verdict === 'OVER_MAX',
        },
      };
    };
    const teachers = plan.teachers.map((teacher): ProposalTeacher => {
      if (teacher.changing && !showsPeriods) {
        const target = shownTargetOf(input, teacher, showsPeriods);
        const today = before.get(teacher.userId) ?? 0;
        return {
          userId: teacher.userId,
          targetMinutesPerWeek: target,
          limitMinutesPerWeek: target === null ? null : limitMinutes(target, plan.tolerance),
          // C1 asked of the year: no target above 0, or today over the
          // year's limit. The plan's own answer is the stretch's.
          keepOrShed:
            !plan.candidates.has(teacher.userId) ||
            target === null ||
            target <= 0 ||
            loadStatus(today, target, plan.tolerance) === 'OVER',
          before: point(today, target),
          after: point(after.get(teacher.userId) ?? 0, target),
          ...scopeOf(teacher),
        };
      }
      return {
        userId: teacher.userId,
        targetMinutesPerWeek: teacher.target,
        limitMinutesPerWeek: teacher.target === null ? null : limitMinutes(teacher.target, plan.tolerance),
        keepOrShed: teacher.keepOrShed,
        ...(teacher.changing
          ? {
              period: { from: teacher.changing.from, to: teacher.changing.to },
              stretches: stretchesOf(teacher.changing),
              plannedStretch: teacher.changing.index,
            }
          : {}),
        before: point(
          teacher.changing ? stretchMinutes(input, teacher.changing) : (before.get(teacher.userId) ?? 0),
          teacher.target,
        ),
        after: point(
          teacher.changing ? stretchMinutes(afterInput, teacher.changing) : (after.get(teacher.userId) ?? 0),
          teacher.target,
        ),
        ...scopeOf(teacher),
      };
    });

    // What a row charges each stretch of a changing post, in its stretches'
    // order: the dialog gives that back to each when the row is left out.
    // Not to a reader who may not see the stretches (showsPeriods).
    const stretchCharges = (teacherId: string | null, plannedRow: RowPlan): number[] | undefined => {
      const changing = teacherId === null || !showsPeriods ? undefined : plan.teacherById.get(teacherId)?.changing;
      if (!changing) return undefined;
      return stretchLoads(
        { ...input, requirements: [{ ...plannedRow.row, teacherId: teacherId!, coTeacherId: null }], duties: [] },
        changing.employment,
      ).map((stretch) => round2(stretch.counted));
    };
    const assignments: ProposalAssignment[] = [];
    // What each teacher teaches TODAY, from the rows as they are read: a change that gives a teacher a subject or a årskurs they
    // do not teach is named, so the dialog can ask for a second confirmation (new-teaching.ts).
    const teachingNow = teachingToday(input.requirements);
    for (const plannedRow of plan.rows) {
      const to = leads.get(plannedRow.row.id);
      if (to === undefined || to === plannedRow.row.teacherId) continue;
      const row = plannedRow.row;
      const lastYear = state.lastYear.get(row.id) ?? null;
      const toStretch = stretchCharges(to, plannedRow);
      const fromStretch = stretchCharges(row.teacherId, plannedRow);
      const newTeaching = newTeachingOf(teachingNow, row, to);
      assignments.push({
        requirementId: row.id,
        subjectId: row.subjectId,
        studentGroupId: row.studentGroupId,
        fromTeacherId: row.teacherId,
        toTeacherId: to,
        chargeMinutesPerWeek: round2(plannedRow.chargeExact),
        ...(toStretch !== undefined ? { toStretchCharges: toStretch } : {}),
        ...(fromStretch !== undefined ? { fromStretchCharges: fromStretch } : {}),
        ...(newTeaching !== null ? { newTeaching } : {}),
        reasons: {
          qualificationKind: plan.recorded
            ? strongestCoveringQualification(input.qualifications, to, row, input.year)
            : null,
          familiarWithSubject: subjectFamiliarTeachers(input, row.id, lastYear).has(to),
          taughtLastYear: (lastYear?.teacherIds ?? []).includes(to),
          teachesGroupAlready: afterInput.requirements.some(
            (other) =>
              other.id !== row.id &&
              other.studentGroupId === row.studentGroupId &&
              (other.teacherId === to || other.coTeacherId === to),
          ),
        },
      });
    }

    const unstaffedRows = plan.rows.flatMap((plannedRow): ProposalUnstaffed[] => {
      const reason = unstaffed.get(plannedRow.row.id);
      if (reason === undefined) return [];
      return [
        {
          requirementId: plannedRow.row.id,
          subjectId: plannedRow.row.subjectId,
          studentGroupId: plannedRow.row.studentGroupId,
          chargeMinutesPerWeek: round2(plannedRow.chargeExact),
          reason,
          onlyCoTeacherQualified:
            reason === 'NO_QUALIFIED_TEACHER' && plannedRow.co !== null && plannedRow.eligible.includes(plannedRow.co),
          ...excludedChangingOf(plannedRow, reason),
        },
      ];
    });

    return { assignments, teachers, unstaffed: unstaffedRows };

    function excludedChangingOf(plannedRow: RowPlan, reason: StaffUnstaffedReason): Pick<ProposalUnstaffed, 'excludedChanging'> {
      if (
        !showsPeriods ||
        (reason !== 'NO_CAPACITY_LEFT' && reason !== 'NO_TEACHER_WITH_TARGET') ||
        plannedRow.excluded.length === 0
      ) {
        return {};
      }
      // Delade lektioner: a share's teacher is excluded because they already
      // teach some of the row's lessons, not because their post changes; the
      // dialog's "bemanna för hand" would be refused (TEACHER_ON_POST).
      const sharing = new Set((plannedRow.row.shares ?? []).map((share) => share.teacherId));
      const could = plannedRow.excluded.filter(
        (id) =>
          id !== plannedRow.co &&
          !sharing.has(id) &&
          couldTakeByHand(id, plannedRow) &&
          (!plan.respect || plannedRow.eligible.includes(id)),
      );
      return could.length > 0 ? { excludedChanging: could } : {};
    }

    // Whether the row is a changing post's to take by hand: it adds to a
    // stretch with a target above 0, and to no stretch whose target is 0 by
    // as much as loadStatus calls over — a leave, where the write the dialog
    // advises would be refused or saved on a teacher who is away. Not the
    // planned target, which is the tightest stretch's and 0 for a post on
    // leave from January: an autumn row is still hers to take, a spring row
    // is not, and nor is one that reaches into the leave by a week. A
    // stretch merely tight is still named: the write is judged against it.
    function couldTakeByHand(userId: string, plannedRow: RowPlan): boolean {
      const employment = plan.teacherById.get(userId)?.changing?.employment;
      if (!employment) return (plan.teacherById.get(userId)?.target ?? 0) > 0;
      const row = plannedRow.row;
      const led = { ...row, teacherId: userId };
      const withRow: LoadInput = {
        ...input,
        requirements: input.requirements.some((r) => r.id === row.id)
          ? input.requirements.map((r) => (r.id === row.id ? led : r))
          : [...input.requirements, led],
      };
      const was = stretchLoads(input, employment);
      const added = stretchLoads(withRow, employment).filter(
        (stretch, index) => stretch.weeks > 0 && stretch.counted > (was[index]?.counted ?? 0) + 1e-9,
      );
      const room = added.some((stretch) => (stretch.target ?? 0) > 0);
      const intoLeave = added.some(
        (stretch) => stretch.target !== null && stretch.target <= 0 && loadStatus(stretch.counted, stretch.target, plan.tolerance) === 'OVER',
      );
      return room && !intoLeave;
    }
  }
}

// ---------------------------------------------------------------------------
// Pure helpers, exported for the specs

/** floor(target × (1 + tolerance/100)): overTargetFinding's limit, the same expression. */
export function limitMinutes(target: number, tolerance: number): number {
  return Math.floor(target + (target * tolerance) / 100);
}

/**
 * The model's ceiling in tenths: any load at or under it is a load loadStatus
 * calls OK (C3). Σ ≤ 10L + 4 ⇒ exact ≤ L + 0.4 ⇒ Math.round ≤ L ⇒ not OVER,
 * and the charges and fixed load it is compared with are rounded UP.
 */
export function limitTenthsOf(target: number, tolerance: number): number {
  return 10 * limitMinutes(target, tolerance) + 4;
}

/**
 * The band's lower edge in tenths: any load at or over it rounds to a minute
 * loadStatus does not call UNDER. Not UNDER ⟺ round(x) ≥ target − band ⟺
 * x ≥ ceil(target − band) − 0.5, with loadStatus's own float expression.
 */
export function floorTenthsOf(target: number, tolerance: number): number {
  return Math.max(0, 10 * Math.ceil(target - (target * tolerance) / 100) - 5);
}

/** Minutes to whole tenths, rounded UP so the model never undercharges (C3). */
export function toTenthsUp(minutes: number): number {
  return Math.max(0, Math.ceil(10 * minutes - 1e-6));
}

/**
 * Who leads what, before anything is sent: free or fixed, kept or open, the
 * charges in tenths, the eligibility, and each teacher's target, limit and
 * fixed load. Pure; the order is canonical (rows and teachers by real id).
 */
export function planOf(
  state: Pick<StaffingState, 'read' | 'policy' | 'staffIds' | 'candidateIds' | 'lastYear' | 'released' | 'scopeVersions'>,
  dto: Pick<StaffingProposalDto, 'onlyUnstaffed' | 'respectQualifications' | 'pinnedRequirementIds'>,
): Plan {
  const input = state.read.input;
  const loadPolicy = input.policy ?? DEFAULT_LOAD_POLICY;
  const tolerance = loadPolicy.overAllocationTolerancePercent;
  const staffIds = [...new Set(state.staffIds)].sort(compareIds);
  const staff = new Set(staffIds);
  // Who may be OFFERED a post. Everybody else in staffIds (an administrator
  // without Users.teaches) is staff, so the rows she leads are hers and not
  // vacated, but she is given nothing new: left out of every list of who may
  // take a row, sent as keep-or-shed, and excluded from each free row she
  // would otherwise have room for.
  const candidates = new Set(state.candidateIds);
  const recorded = input.qualifications.length > 0;
  const respect = recorded && (dto.respectQualifications || state.policy.qualificationMode === 'REFUSE');
  const respectForcedByPolicy = recorded && !dto.respectQualifications && state.policy.qualificationMode === 'REFUSE';
  const yearRows = new Set(input.requirements.map((row) => row.id));
  const pinnedAsked = new Set(dto.pinnedRequirementIds ?? []);
  const pinned = [...pinnedAsked].filter((id) => yearRows.has(id)).sort(compareIds);

  // Behörigheter by subject, so a row reads only its subject's.
  const qualificationsBySubject = new Map<string, LoadQualification[]>();
  for (const qualification of input.qualifications) {
    const list = qualificationsBySubject.get(qualification.subjectId);
    if (list) list.push(qualification);
    else qualificationsBySubject.set(qualification.subjectId, [qualification]);
  }

  const employmentByUser = new Map(input.employments.map((row) => [row.userId, row]));
  // Posts that change during the year (20261022120000). The engine counts a
  // year's standardvecka; such a post is held to each stretch. A dated row
  // such a teacher leads stays where it is, so its charge in each stretch is
  // exact, and the plan holds the teacher to the tightest stretch: an
  // undated row charges the same minutes in every stretch, so that one
  // constraint holds them all. A free dated row is offered to the teacher
  // only where it fits the other stretches' slack (allowedDatedRows), and
  // excludes them otherwise — the engine's hard rule whether behörigheter
  // are respected or not, so the eligibility set stays who holds one (or
  // teaches the subject), and a line saying nobody does stays true.
  const changingPost = new Map<string, LoadEmployment>();
  for (const userId of staffIds) {
    const employment = employmentByUser.get(userId);
    if (employment && changesDuringYear(employment, input.year)) changingPost.set(userId, employment);
  }
  const targetOf = new Map(
    staffIds.map((userId) => [userId, targetMinutesPerWeek(employmentByUser.get(userId) ?? null, loadPolicy)]),
  );
  // Whose room is unknown. For a post the same all year, a post with no
  // target. For a changing post, one whose plan has no target: a stretch with
  // teaching weeks and no target (a period saved without its own riktmärke,
  // at a school without one), or no stretch with teaching weeks at all — the
  // rule changingTeacherPlan plans it by. The base row's target says nothing
  // about such a post: it may hold for no week of the year.
  const roomUnknown = new Set(
    staffIds.filter((userId) => {
      const employment = changingPost.get(userId);
      return employment ? changingTargetUnknown(input, employment) : targetOf.get(userId) === null;
    }),
  );

  const rows = [...input.requirements].sort((a, b) => compareIds(a.id, b.id)).map((row): RowPlan => {
    const inconsistent = row.teacherId !== null && row.teacherId === row.coTeacherId;
    // A row led by active staff with NO target stays as it is. Their room is
    // unknown, not zero (Fas 1), so the proposal neither adds to it nor takes
    // from it: as keep-or-shed rows, balance on the receivers always beat
    // keepCurrent, and with "bara obemannade" off such a teacher lost every
    // row they had. A target of 0 is a known room of nothing — a full
    // nedsättning — and its rows stay movable. A changing post counts by its
    // stretches (roomUnknown above).
    const untargetedLead = row.teacherId !== null && staff.has(row.teacherId) && roomUnknown.has(row.teacherId);
    // A dated row led by a changing post stays: see changingPost above.
    const datedOfChanging = isDatedRow(row) && row.teacherId !== null && changingPost.has(row.teacherId);
    // A teacher the school chose is never moved by the engine. Only a post nobody teaches (or whose teacher has left) may be given
    // to somebody, and a post the school has RELEASED (släppt för motorn) once "bara obemannade" is off. Every other staffed post is
    // fixed, as a pinned one is, so the engine's request is what it always was and its contract unchanged.
    const staffedBySchool = row.teacherId !== null && staff.has(row.teacherId);
    const free =
      !inconsistent &&
      !untargetedLead &&
      !datedOfChanging &&
      !pinnedAsked.has(row.id) &&
      (!staffedBySchool || (!dto.onlyUnstaffed && state.released.has(row.id)));
    const current = !inconsistent && row.teacherId !== null && staff.has(row.teacherId) ? row.teacherId : null;
    const co = !inconsistent && row.coTeacherId !== null && staff.has(row.coTeacherId) ? row.coTeacherId : null;
    const charged = chargedMinutes(row, input.year, input.closures);
    let eligible: string[] = [];
    let lastYear: string[] = [];
    // Filled below, once the changing posts are planned (allowedDatedRows).
    const excluded: string[] = [];
    if (free) {
      const holders = recorded
        ? new Set(
            (qualificationsBySubject.get(row.subjectId) ?? [])
              .filter((qualification) => qualificationCovers(qualification, row, input.year))
              .map((qualification) => qualification.userId),
          )
        : subjectFamiliarTeachers(input, row.id, state.lastYear.get(row.id) ?? null);
      eligible = staffIds.filter((id) => holders.has(id) && candidates.has(id));
      const taught = new Set(state.lastYear.get(row.id)?.teacherIds ?? []);
      lastYear = staffIds.filter((id) => taught.has(id) && candidates.has(id)).slice(0, MAX_LAST_YEAR);
    }
    return {
      row,
      kind: !free ? 'FIXED' : current !== null ? 'KEPT' : 'OPEN',
      inconsistent,
      vacated: free && row.teacherId !== null && !staff.has(row.teacherId),
      current,
      co,
      chargeExact: charged.teacher,
      chargeTenths: Math.min(MAX_CHARGE_TENTHS, toTenthsUp(charged.teacher)),
      lessonMinutes: Math.min(MAX_LESSON_MINUTES, Math.max(0, Math.round(charged.lesson))),
      eligible,
      lastYear,
      excluded,
    };
  });

  // What nobody may move: every row with its free rows' leads taken off.
  const freeIds = new Set(rows.filter((row) => row.kind !== 'FIXED').map((row) => row.row.id));
  const fixed = countedMinutesByTeacher({
    ...input,
    requirements: input.requirements.map((row) => (freeIds.has(row.id) ? { ...row, teacherId: null } : row)),
  });
  const keptTenths = new Map<string, number>();
  for (const row of rows) {
    if (row.kind === 'KEPT') keptTenths.set(row.current!, (keptTenths.get(row.current!) ?? 0) + row.chargeTenths);
  }
  const fixedInput: LoadInput = {
    ...input,
    requirements: input.requirements.map((row) => (freeIds.has(row.id) ? { ...row, teacherId: null } : row)),
  };
  // The ordinance's highest level of teaching time (SFS 2026:1487 3 §), as a standardvecka. The engine counts the standardvecka in
  // charged minutes and the ordinance counts clock hours, so the two are the same only where the school charges its lessons
  // whole (MINUTES, 100 %): where they differ the engine plans against a slightly wrong edge and realise() judges the answer by
  // the real one, which is a refusal of the proposal, never a silent breach.
  const scopeMode = scopeModeOf(state.policy);
  const scopeVersions = scopeMode === 'OFF' ? undefined : state.scopeVersions;
  const schoolWeeks = scopeVersions ? teachingWeeks({}, input.year, input.closures, null) : 0;
  // The rows a teacher may be given: every free row they are a candidate for (behörig, when behörigheter are respected).
  const reachableSpans = (userId: string): (GradeSpan | null)[] =>
    candidates.has(userId)
      ? rows.filter((row) => row.kind !== 'FIXED' && (!respect || row.eligible.includes(userId))).map((row) => row.row.gradeSpan)
      : [];
  const withScopeCeiling = (teacher: TeacherPlan): TeacherPlan => {
    if (!scopeVersions || schoolWeeks === 0) return teacher;
    const ceiling = scopeCeilingTenths(input, scopeVersions, teacher.userId, schoolWeeks, reachableSpans(teacher.userId));
    if (ceiling === null) return teacher;
    const noted = { ...teacher, scopeCeilingTenths: ceiling };
    if (scopeMode !== 'REFUSE' || teacher.limitTenths === null || ceiling >= teacher.limitTenths) return noted;
    // The engine's schema wants limit >= target >= floor, so the target and the floor come down under the new limit.
    const targetTenths = Math.min(teacher.targetTenths ?? ceiling, ceiling);
    return {
      ...noted,
      limitTenths: ceiling,
      targetTenths,
      floorTenths: Math.min(teacher.floorTenths ?? targetTenths, targetTenths),
      keepOrShed: teacher.keepOrShed || teacher.currentTenths > ceiling,
    };
  };
  const plannedByLoad = staffIds.map((userId): TeacherPlan => withScopeCeiling(planByLoad(userId)));
  function planByLoad(userId: string): TeacherPlan {
    const employment = changingPost.get(userId);
    if (employment) return changingTeacherPlan(userId, employment, fixedInput, keptTenths.get(userId) ?? 0, tolerance);
    const target = targetOf.get(userId) ?? null;
    const fixedTenths = Math.min(MAX_FIXED_TENTHS, toTenthsUp(fixed.get(userId) ?? 0));
    const currentTenths = fixedTenths + (keptTenths.get(userId) ?? 0);
    const limitTenths = target === null ? null : limitTenthsOf(target, tolerance);
    return {
      userId,
      target,
      targetTenths: target === null ? null : 10 * target,
      limitTenths,
      floorTenths: target === null ? null : floorTenthsOf(target, tolerance),
      fixedTenths,
      currentTenths,
      // C1: a teacher is a candidate for new rows only with a target above 0
      // and today's load inside the limit. Everybody else keeps or sheds.
      keepOrShed: target === null || target <= 0 || currentTenths > limitTenths!,
    };
  }

  // The engine never sees keepOrShed: it follows from the target and the load
  // above, and an administrator without the mark who has room by those would
  // be given rows. So she is excluded from each free row (below), which the
  // engine takes as "never newly given, whatever the room", and sent
  // keep-or-shed, so that a proposal which gave her one anyway is refused
  // whole (realise). One with no room by load needs neither: the engine
  // already gives her nothing, and a school's administrators with no post
  // then add nothing to the payload.
  const notOfferedWithRoom = new Set(
    plannedByLoad.filter((teacher) => !candidates.has(teacher.userId) && !teacher.keepOrShed).map((teacher) => teacher.userId),
  );
  const teachers = plannedByLoad.map((teacher): TeacherPlan =>
    candidates.has(teacher.userId) || teacher.keepOrShed ? teacher : { ...teacher, keepOrShed: true },
  );

  // A changing post is offered a dated row only where the row fits the post
  // on the dates it runs (allowedDatedRows); every other free dated row
  // excludes it, whatever behörighet says. Teachers in staffIds order, so
  // each row's list is sorted.
  //
  // Delade lektioner: a share's teacher already teaches some of the row's
  // lessons, so is never offered its lead (the trigger's rule (d)); the
  // lessons they have are fixed load above (countedMinutesByTeacher with the
  // free rows' leads taken off), and the row charges its lead only the rest
  // (chargedMinutes' lead part). In the same pass, so each list stays in
  // staffIds order. A row nobody shares excludes what it always did.
  for (const teacher of teachers) {
    const allowed = teacher.changing ? allowedDatedRows(teacher, rows, fixedInput, tolerance) : null;
    for (const row of rows) {
      if (row.kind === 'FIXED') continue;
      const datedOut = allowed !== null && isDatedRow(row.row) && !allowed.has(row.row.id);
      const sharesRow = (row.row.shares ?? []).some((share) => share.teacherId === teacher.userId);
      if (datedOut || sharesRow || notOfferedWithRoom.has(teacher.userId)) row.excluded.push(teacher.userId);
    }
  }

  return {
    recorded,
    respect,
    respectForcedByPolicy,
    tolerance,
    staff,
    candidates,
    teachers,
    teacherById: new Map(teachers.map((teacher) => [teacher.userId, teacher])),
    rows,
    rowById: new Map(rows.map((row) => [row.row.id, row])),
    pinned,
  };
}

/**
 * The target a reader is told a teacher has: the plan's, or, for a post that
 * changes during the year and a reader who may not see how
 * (showsPeriods false), the year's as the load report states it — not the
 * tightest stretch the plan is made on.
 */
function shownTargetOf(input: LoadInput, teacher: TeacherPlan, showsPeriods: boolean): number | null {
  return teacher.changing && !showsPeriods
    ? yearTargetMinutesPerWeek(input, teacher.changing.employment)
    : teacher.target;
}

/**
 * Whether a changing post's room is unknown: a stretch with teaching weeks
 * has no target, or no stretch has teaching weeks. changingTeacherPlan then
 * plans it without a target, and planOf keeps every row it leads where it is
 * (untargetedLead), as for a post without a target.
 */
function changingTargetUnknown(input: LoadInput, employment: LoadEmployment): boolean {
  const judged = stretchLoads(input, employment).filter((stretch) => stretch.weeks > 0);
  return judged.length === 0 || judged.some((stretch) => stretch.target === null);
}

/**
 * A post that changes during the year, planned on its TIGHTEST stretch: the
 * stretch with teaching weeks whose limit leaves the least room over what it
 * already carries without the free rows. Every row the plan lets this teacher
 * gain or lose is undated (planOf), and an undated row charges the same in
 * every stretch, so keeping the tightest stretch inside its limit keeps every
 * stretch inside its own — the question enforcement asks the apply. A stretch
 * with teaching weeks and no target makes the room unknown
 * (changingTargetUnknown): the teacher is sent without one, and planOf has
 * already fixed every row they lead, so they keep what they have, as a post
 * without a target does.
 */
function changingTeacherPlan(
  userId: string,
  employment: LoadEmployment,
  fixedInput: LoadInput,
  keptTenths: number,
  tolerance: number,
): TeacherPlan {
  const stretches = stretchLoads(fixedInput, employment);
  let chosen: { index: number; target: number | null; fixedTenths: number; room: number } | null = null;
  for (const [index, stretch] of stretches.entries()) {
    if (stretch.weeks === 0) continue;
    const fixedTenths = Math.min(MAX_FIXED_TENTHS, toTenthsUp(stretch.counted));
    if (stretch.target === null) {
      chosen = { index, target: null, fixedTenths, room: -Infinity };
      break;
    }
    const room = limitTenthsOf(stretch.target, tolerance) - fixedTenths;
    if (chosen === null || room < chosen.room) chosen = { index, target: stretch.target, fixedTenths, room };
  }
  const index = chosen?.index ?? 0;
  const target = chosen ? chosen.target : null;
  const fixedTenths = chosen?.fixedTenths ?? 0;
  const currentTenths = fixedTenths + keptTenths;
  const limitTenths = target === null ? null : limitTenthsOf(target, tolerance);
  return {
    userId,
    target,
    targetTenths: target === null ? null : 10 * target,
    limitTenths,
    floorTenths: target === null ? null : floorTenthsOf(target, tolerance),
    fixedTenths,
    currentTenths,
    keepOrShed: target === null || target <= 0 || currentTenths > limitTenths!,
    changing: {
      employment,
      index,
      from: stretches[index]?.stretch.from ?? fixedInput.year.startDate,
      to: stretches[index]?.stretch.to ?? fixedInput.year.endDate,
    },
  };
}

/**
 * The free dated rows a changing post may be offered: the post read on the
 * dates each row runs.
 *
 * The plan holds the post to its tightest stretch S with every row at its
 * charge over the year (changingTeacherPlan), so whatever the engine gives
 * it, the year charges it keeps and gains add up to at most S's room. For an
 * undated row that is exact in every stretch. A dated row charges a stretch
 * by the share of the stretch's weeks it runs, which can be more than its
 * share of the year. Every other stretch s has slack, its own room less
 * S's. A dated row is offered while what it could charge each stretch above
 * its year charge, added to the rows offered before it, fits in that
 * stretch's slack; then no choice of rows the engine makes takes a stretch
 * past its limit, and the realise guard (growsPastAStretch) only confirms
 * it. In S itself the slack is 0, so a row that runs more of S than of the
 * year is not offered: a spring course to a post that halves in January. An
 * autumn course is, while the autumn has room. Rows are taken by id, so the
 * answer is the same for the same school. A post that keeps or sheds, or
 * whose room is unknown, gains nothing and is offered none.
 */
function allowedDatedRows(
  teacher: TeacherPlan,
  rows: readonly RowPlan[],
  fixedInput: LoadInput,
  tolerance: number,
): Set<string> {
  const allowed = new Set<string>();
  const changing = teacher.changing;
  if (!changing || teacher.keepOrShed || teacher.limitTenths === null) return allowed;
  const room = teacher.limitTenths - teacher.fixedTenths;
  const slack = stretchLoads(fixedInput, changing.employment).map((stretch) =>
    stretch.weeks > 0 && stretch.target !== null
      ? limitTenthsOf(stretch.target, tolerance) - Math.min(MAX_FIXED_TENTHS, toTenthsUp(stretch.counted)) - room
      : null,
  );
  const used = slack.map(() => 0);
  for (const row of rows) {
    if (row.kind === 'FIXED' || !isDatedRow(row.row) || row.co === teacher.userId) continue;
    // The row alone, led by this teacher: what it charges each stretch.
    const alone = stretchLoads(
      { ...fixedInput, requirements: [{ ...row.row, teacherId: teacher.userId, coTeacherId: null }], duties: [] },
      changing.employment,
    );
    const over = alone.map((stretch, index) =>
      slack[index] === null ? 0 : Math.max(0, toTenthsUp(stretch.counted) - row.chargeTenths),
    );
    if (over.every((tenths, index) => slack[index] === null || used[index]! + tenths <= slack[index]!)) {
      over.forEach((tenths, index) => {
        used[index] = used[index]! + tenths;
      });
      allowed.add(row.row.id);
    }
  }
  return allowed;
}

/** A row with dates of its own: it runs part of the year. */
function isDatedRow(row: LoadRequirement): boolean {
  return Boolean(row.startDate) || Boolean(row.endDate);
}

/**
 * Whether the batch takes a changing post past the limit of a stretch it adds
 * to: the realise guard's question for such a teacher, the same as
 * overTargetFindingByStretch's.
 */
function growsPastAStretch(
  before: LoadInput,
  after: LoadInput,
  employment: LoadEmployment,
  tolerance: number,
): boolean {
  const was = stretchLoads(before, employment);
  return stretchLoads(after, employment).some(
    (stretch, index) =>
      stretch.weeks > 0 &&
      stretch.counted > (was[index]?.counted ?? 0) + 1e-9 &&
      loadStatus(stretch.counted, stretch.target, tolerance) === 'OVER',
  );
}

/** realId -> anonymous id, one map per id space, minted per request. */
interface StaffAnonMaps {
  teachers: Map<string, string>;
  requirements: Map<string, string>;
  groups: Map<string, string>;
  subjects: Map<string, string>;
}

/**
 * The payload, in canonical order — rows and teachers by real id, eligibility
 * sets in the order their first row names them — with fresh uuids. Accepted
 * and documented (C16): the order makes a teacher's POSITION the same across
 * two requests; the engine stores nothing, and the minutes link anyway.
 */
export function anonymise(
  requestId: string,
  plan: Plan,
  weights: StaffWeights | undefined,
): { payload: StaffRequest; maps: StaffAnonMaps } {
  const maps: StaffAnonMaps = { teachers: new Map(), requirements: new Map(), groups: new Map(), subjects: new Map() };
  const anon = (map: Map<string, string>, realId: string): string => {
    const existing = map.get(realId);
    if (existing) return existing;
    const id = randomUUID();
    map.set(realId, id);
    return id;
  };
  const teacher = (realId: string): string => {
    // Every id a row names was filtered through the staff set, and every staff
    // member is minted below first, so a miss is a programming error.
    const id = maps.teachers.get(realId);
    if (!id) throw new Error('staffing proposal: a row names a teacher who is not sent');
    return id;
  };

  const teachers: AnonymousStaffTeacher[] = plan.teachers.map((row) => ({
    id: anon(maps.teachers, row.userId),
    targetTenths: row.targetTenths,
    limitTenths: row.limitTenths,
    floorTenths: row.floorTenths,
    fixedTenths: row.fixedTenths,
  }));

  // A fixed row tells the engine only who is already in its class (its lead,
  // its co-teacher): its load is in fixedTenths. So only the classes the
  // proposal can touch need theirs — a year of thousands of settled rows and
  // three open ones is not refused for the engine's 5 000-row list.
  const inPlay = new Set(plan.rows.filter((row) => row.kind !== 'FIXED').map((row) => row.row.studentGroupId));
  const sent = plan.rows.filter((row) => row.kind !== 'FIXED' || inPlay.has(row.row.studentGroupId));

  const sets = new Map<string, StaffEligibilitySet>();
  const requirements: AnonymousStaffRequirement[] = sent.map((planned) => {
    const free = planned.kind !== 'FIXED';
    let eligibilitySetId: string | null = null;
    if (free && planned.eligible.length > 0) {
      const key = planned.eligible.join(',');
      let set = sets.get(key);
      if (!set) {
        set = { id: randomUUID(), teacherIds: planned.eligible.map(teacher) };
        sets.set(key, set);
      }
      eligibilitySetId = set.id;
    }
    const span = planned.row.gradeSpan;
    const sane = span !== null && span.min >= 0 && span.max <= MAX_GRADE && span.min <= span.max;
    return {
      id: anon(maps.requirements, planned.row.id),
      subjectId: anon(maps.subjects, planned.row.subjectId),
      studentGroupId: anon(maps.groups, planned.row.studentGroupId),
      chargeTenths: planned.chargeTenths,
      lessonMinutes: planned.lessonMinutes,
      minGradeLevel: sane ? span.min : null,
      maxGradeLevel: sane ? span.max : null,
      fixed: !free,
      currentTeacherId: planned.current === null ? null : teacher(planned.current),
      coTeacherId: planned.co === null ? null : teacher(planned.co),
      eligibilitySetId,
      lastYearTeacherIds: free ? planned.lastYear.map(teacher) : [],
      // Only when it names somebody: an engine that predates the field
      // forbids it, and a school without changing posts never needs it.
      ...(free && planned.excluded.length > 0 ? { excludedTeacherIds: planned.excluded.map(teacher) } : {}),
    };
  });

  return {
    payload: {
      requestId,
      respectQualifications: plan.respect,
      qualificationsRecorded: plan.recorded,
      weights: weightsOf(weights),
      teachers,
      requirements,
      eligibilitySets: [...sets.values()],
    },
    maps,
  };
}

/** The weights the caller set, and nothing else: an absent one is the engine's default. */
function weightsOf(weights: StaffWeights | undefined): StaffWeights {
  const out: StaffWeights = {};
  for (const key of ['balance', 'classTeachers', 'continuity', 'keepCurrent', 'unqualified'] as const) {
    const value = weights?.[key];
    if (typeof value === 'number') out[key] = value;
  }
  return out;
}

/**
 * Whether a lead may be given to a free row: the engine's answer is judged by it (realise), and so is a choice a search made
 * (staffing-search.ts), so that one rule decides it and not two. Null when it may; else why not, in words for a log.
 *
 * The row is not fixed (planOf never lets a fixed row move), the teacher is not its co-teacher, and unless it is the lead the
 * row has: not a teacher who only keeps or sheds, and (when behörigheter are respected) a covering behörighet, and not a teacher
 * the row excludes (a share's teacher, an administrator without Users.teaches, a dated post the row does not fit).
 */
export function leadRefusal(plan: Plan, row: RowPlan, teacherId: string): string | null {
  if (row.kind === 'FIXED') return 'a fixed row was given a lead';
  if (teacherId === row.co) return 'given its co-teacher';
  const teacher = plan.teacherById.get(teacherId);
  if (!teacher) return 'given somebody who is not staff';
  const keeps = teacherId === row.current;
  if (!keeps && teacher.keepOrShed) return 'a keep-or-shed teacher was given it';
  if (!keeps && plan.respect && !row.eligible.includes(teacherId)) return 'given an unqualified teacher';
  if (!keeps && row.excluded.includes(teacherId)) return 'given a teacher it excludes';
  return null;
}

/**
 * The recount the write is judged by: nobody whose minutes grow may end OVER (enforcement's question, with its rounding), and
 * a post that changes during the year is judged on every stretch with teaching weeks. Null when nobody does; else who.
 */
export function growthRefusal(
  state: Pick<StaffingState, 'read'>,
  plan: Plan,
  leads: Map<string, string>,
): { kind: 'PERIOD' | 'LIMIT'; userId: string } | null {
  const input = state.read.input;
  const afterInput = overlay(input, plan, leads);
  const before = countedMinutesByTeacher(input);
  const after = countedMinutesByTeacher(afterInput);
  for (const teacher of plan.teachers) {
    if (teacher.changing) {
      // A post that changes during the year: every stretch with teaching
      // weeks, as overTargetFindingByStretch asks the apply. planOf planned
      // it on its tightest stretch, and offered it only the dated rows that
      // fit each stretch's slack (allowedDatedRows). An undated row charges
      // every stretch the flat figure it charges the year — stretchWeight
      // and standardWeekWeight both give 1, or 0.5 on odd or even weeks —
      // and both sides of the room are rounded up. So an answer inside the
      // tightest stretch's limit is inside every stretch's, and one past a
      // stretch broke the question it was asked, as for any teacher.
      if (growsPastAStretch(input, afterInput, teacher.changing.employment, plan.tolerance)) {
        return { kind: 'PERIOD', userId: teacher.userId };
      }
      continue;
    }
    const was = before.get(teacher.userId) ?? 0;
    const is = after.get(teacher.userId) ?? 0;
    if (is > was + 1e-9 && loadStatus(is, teacher.target, plan.tolerance) === 'OVER') {
      return { kind: 'LIMIT', userId: teacher.userId };
    }
  }
  return null;
}

/**
 * The ordinance's highest level of a teacher's teaching time as a standardvecka in tenths of a minute: the level in clock hours over
 * the läsår (scopeOfTeacher, scaled by the post), over the school's teaching weeks, floored so the model never allows more than the
 * ordinance does.
 *
 * THE LEVEL FOLLOWS THE STAGES A TEACHER ENDS IN, not the ones they teach in today: the ordinance's edge is blended over the stages by
 * hours, so a teacher with 435 hours in åk 6 who is given åk 7 has a lower edge than the 650 hours they began with (review of #408:
 * the engine filled such a teacher to 650 and the proposal was refused whole). `reachable` is the grade span of every row the teacher
 * may be given; the edge is held to the strictest band any of them lies in, scaled by the post as the report scales it (a post that
 * changes during the year by its stretches, not by its base row). A teacher with no teaching today is held to the strictest of those,
 * or of every band of the lydelse when nothing is known of what they may be given; one whose level cannot be judged (no post, the
 * numbering the ordinance has no band for, a year before it) has none. Null: no ceiling.
 */
export function scopeCeilingTenths(
  input: LoadInput,
  versions: readonly ScopeVersion[],
  userId: string,
  schoolWeeks: number,
  reachable: readonly (GradeSpan | null)[] = [],
): number | null {
  if (schoolWeeks <= 0) return null;
  const scope = scopeOfTeacher(input, versions, userId);
  if (scope === null) return null;
  // A registered exception under 11 § (their own initiative, a single pupil or a small group) lets the teacher past the edge: the
  // engine is not held to it for them, and the answer is not refused for them (scopeGrowthRefusal).
  if (scope.assessment?.exceptionKind) return null;
  const strictest = strictestEdgeHours(input, versions, userId, reachable);
  const hours =
    scope.ordinanceHighestHours === null
      ? scope.notJudged === 'NO_TEACHING'
        ? strictest
        : null
      : reachable.length === 0 || strictest === null
        ? scope.ordinanceHighestHours
        : Math.min(scope.ordinanceHighestHours, strictest);
  if (hours === null) return null;
  return Math.floor((10 * hours * 60) / schoolWeeks);
}

/**
 * The lowest upper edge of the bands the rows in `reachable` lie in (placeSpan: a span over two stages is the stricter), scaled by the
 * teacher's post; of every band of the lydelse when `reachable` is empty. Null where it cannot be judged: no post, no band.
 */
function strictestEdgeHours(
  input: LoadInput,
  versions: readonly ScopeVersion[],
  userId: string,
  reachable: readonly (GradeSpan | null)[],
): number | null {
  const employment = input.employments.find((row) => row.userId === userId);
  if (!employment) return null;
  const numbering = input.year.gradeNumbering ?? 'NIOARIG';
  const version = versionInForce(versions, input.year.startDate);
  const bands = (version?.bands ?? []).filter((band) => band.schoolForm === SCOPE_SCHOOL_FORM && band.gradeNumbering === numbering);
  const touched = reachable.flatMap((span) => {
    const placed = placeSpan(span, bands);
    return placed.kind === 'BAND' ? [placed.band.teachingHoursHigh] : [];
  });
  const edges = reachable.length === 0 ? bands.map((band) => band.teachingHoursHigh) : touched;
  if (edges.length === 0) return null;
  // The share the report uses (buildScopeReport): tjänst minus nedsättning, a post that changes during the year by its stretches.
  const stretches = changesDuringYear(employment, input.year) ? stretchLoads({ ...input, requirements: [], duties: [] }, employment) : null;
  const active = activePercentOf(employment, stretches);
  return active === null ? null : Math.min(...edges) * (active / 100);
}

/** The teachers with a registered exception under 11 §, sorted, as a basis part; nothing where there is none. */
function exceptedOf(state: { read: Pick<StaffingState['read'], 'input'> }): { excepted?: string[] } {
  const excepted = [...(state.read.input.scopeAssessments?.entries() ?? [])]
    .filter(([, assessment]) => assessment.exceptionKind !== null)
    .map(([userId]) => userId)
    .sort();
  return excepted.length === 0 ? {} : { excepted };
}

/**
 * The ordinance's question over a whole answer (REFUSE only): who ends OVER the highest level of teaching time with more hours than
 * they began with, the same question the apply asks. Null when nobody; else the first teacher, in id order.
 */
export function scopeGrowthRefusal(
  state: Pick<StaffingState, 'read' | 'policy' | 'scopeVersions'>,
  plan: Plan,
  leads: Map<string, string>,
): string | null {
  if (scopeModeOf(state.policy) !== 'REFUSE' || !state.scopeVersions) return null;
  const input = state.read.input;
  const afterInput = overlay(input, plan, leads);
  for (const teacher of [...plan.teachers].sort((a, b) => compareIds(a.userId, b.userId))) {
    const before = scopeOfTeacher(input, state.scopeVersions, teacher.userId);
    const after = scopeOfTeacher(afterInput, state.scopeVersions, teacher.userId);
    if (after?.assessment?.exceptionKind) continue;
    if (after?.verdict === 'OVER_MAX' && after.teachingHours > (before?.teachingHours ?? 0) + 1e-9) return teacher.userId;
  }
  return null;
}

/**
 * Gives back, one row at a time, what an answer gave a teacher who then ends over the ordinance's highest level of teaching time with
 * more hours than they began with (scopeGrowthRefusal): the largest row they were given first, so that as few as possible go back. A
 * kept row goes back to the lead it has today and an open one to nobody (NO_CAPACITY_LEFT: no teacher has room left for it). The
 * maps are changed in place; the ids of the rows given back, in the order they went, or null when somebody is over and was given
 * no row (which no answer can be). Nothing is done when nobody is over, so a school that warns or asks nothing is never touched.
 */
export function giveBackOverScope(
  state: Pick<StaffingState, 'read' | 'policy' | 'scopeVersions'>,
  plan: Plan,
  leads: Map<string, string>,
  unstaffed: Map<string, StaffUnstaffedReason>,
): string[] | null {
  const back: string[] = [];
  for (let over = scopeGrowthRefusal(state, plan, leads); over !== null; over = scopeGrowthRefusal(state, plan, leads)) {
    const given = plan.rows
      .filter((row) => row.kind !== 'FIXED' && leads.get(row.row.id) === over && row.current !== over)
      .sort((a, b) => b.chargeTenths - a.chargeTenths || compareIds(a.row.id, b.row.id))[0];
    if (!given) return null;
    if (given.kind === 'KEPT' && given.current !== null) {
      leads.set(given.row.id, given.current);
    } else {
      leads.delete(given.row.id);
      unstaffed.set(given.row.id, 'NO_CAPACITY_LEFT');
    }
    back.push(given.row.id);
  }
  return back;
}

/** The year with the proposal's leads laid over its free rows. */
function overlay(input: LoadInput, plan: Plan, leads: Map<string, string>): LoadInput {
  return {
    ...input,
    requirements: input.requirements.map((row) => {
      const planned = plan.rowById.get(row.id)!;
      if (planned.kind === 'FIXED') return row;
      return { ...row, teacherId: leads.get(row.id) ?? null };
    }),
  };
}

/**
 * The digest of everything a proposal read (§3.2): sorted by id, fields in a
 * fixed order, as arrays — a basis that moved with the query plan would refuse
 * every apply. The options are not in it: they are the question, not the
 * state. Names are not in it: a renamed group asks nothing new.
 */
export function basisOf(
  state: Pick<StaffingState, 'read' | 'policy' | 'staffIds' | 'lastYear' | 'released'> & { scopeVersions?: StaffingState['scopeVersions'] },
): string {
  const input = state.read.input;
  const loadPolicy = input.policy ?? DEFAULT_LOAD_POLICY;
  const counted = new Map<string, number>();
  for (const duty of input.duties) {
    // Its standardvecka: an undated duty's minutes as they always were, a
    // dated one's over the weeks it runs, so moving Till moves the basis.
    if (duty.countsAsTeaching) {
      counted.set(
        duty.userId,
        (counted.get(duty.userId) ?? 0) + dutyStandardWeekMinutes(duty, input.year, input.closures),
      );
    }
  }
  const byFirst = (a: unknown[], b: unknown[]) => compareIds(JSON.stringify(a), JSON.stringify(b));
  const canonical = {
    year: [input.year.startDate, input.year.endDate],
    policy: [
      state.policy.fullTimeTeachingMinutesPerWeek,
      state.policy.overAllocationTolerancePercent,
      loadPolicy.loadModel ?? 'MINUTES',
      state.policy.qualificationMode,
      state.policy.overAllocationMode,
    ],
    requirements: [...input.requirements]
      .sort((a, b) => compareIds(a.id, b.id))
      .map((row) => [
        row.id,
        row.subjectId,
        row.studentGroupId,
        row.teacherId,
        row.coTeacherId,
        row.lessonsPerWeek,
        row.minutesPerLesson,
        [...(row.lessonLengths ?? [])],
        row.teacherLoadPercent,
        row.coTeacherLoadPercent,
        row.recurrence ?? 'ALL_WEEKS',
        row.startDate ?? null,
        row.endDate ?? null,
        row.gradeSpan ? [row.gradeSpan.min, row.gradeSpan.max] : null,
        row.loadWeight ?? 1,
        state.lastYear.get(row.id)?.teacherIds ?? null,
        // Delade lektioner only when the row has any, so the basis of a
        // school that shares nothing is the digest it always was. Canonical
        // first (canonicalShares, as the generator's shareKeyOf): the read's
        // order does not decide between two teacherless shares of one
        // length, and two reads of the same rows must give one basis.
        ...((row.shares ?? []).length > 0
          ? [canonicalShares(row.shares!).map((share) => [share.teacherId, share.lessons, share.minutes])]
          : []),
      ]),
    // A post's periods (20261022120000) only when it has any, so the basis of
    // a school without them is the digest it always was.
    employments: input.employments
      .map((row) => [
        row.userId,
        row.employmentPercent,
        row.reductionPercent,
        row.teachingTargetMinutesPerWeek,
        ...((row.periods ?? []).length > 0
          ? [
              [...(row.periods ?? [])]
                .sort((a, b) => compareIds(a.validFrom, b.validFrom))
                .map((period) => [
                  period.validFrom,
                  period.validTo,
                  period.employmentPercent,
                  period.reductionPercent,
                  period.teachingTargetMinutesPerWeek,
                ]),
            ]
          : []),
      ])
      .sort(byFirst),
    countedDuties: [...counted.entries()].sort((a, b) => compareIds(a[0], b[0])),
    qualifications: input.qualifications
      .map((row) => [row.userId, row.subjectId, row.minGradeLevel, row.maxGradeLevel, row.kind, row.validFrom, row.validTo])
      .sort(byFirst),
    closures: input.closures
      .map((row) => [row.startDate, row.endDate, row.minGradeLevel ?? null, row.maxGradeLevel ?? null])
      .sort(byFirst),
    staff: [...state.staffIds].sort(compareIds),
    // Släppt för motorn (20270226090000) only when the year has any, so the basis of a school that releases nothing is the digest
    // it always was. The ids of the released posts: who released them and when decides nothing, and the proposal that read them
    // is refused as stale when a post is released or taken back before it is applied.
    ...(state.released.size > 0 ? { released: [...state.released].sort(compareIds) } : {}),
    // The ordinance's highest level is part of the PLAN only under REFUSE (it is a teacher's limit), so only then is it part of what a
    // proposal read: the basis of a school that warns or asks nothing is the digest it always was, and an undo logged before the
    // check existed is judged against it still. The lydelser by code and dates: a new lydelse (a migration) makes an old proposal stale.
    ...(scopeModeOf(state.policy) === 'REFUSE' && state.scopeVersions
      ? {
          scope: [...state.scopeVersions].map((version) => [version.code, version.validFrom, version.validTo]).sort(byFirst),
          // Who holds a registered exception: they are given no edge, so the plan is not the one it was without it. Only where
          // there is one, so a school that registers none has the digest it would have had.
          ...exceptedOf(state),
        }
      : {}),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function rowNotReleased(row: { id: string; subjectName: string; groupName: string }): ConflictException {
  return new ConflictException({
    message:
      `${requirementName(row.subjectName, row.groupName)} har en lärare som skolan valt och är inte släppt för motorn. ` +
      'Släpp posten först, eller ändra läraren för hand.',
    code: STAFF_ROW_NOT_RELEASED,
    params: { requirementId: row.id },
  });
}

export function stale(): ConflictException {
  return new ConflictException({
    message: 'Tjänstefördelningen har ändrats sedan förslaget beräknades. Beräkna ett nytt förslag.',
    code: STAFF_PROPOSAL_STALE,
  });
}

/** The engine's terms, copied field by field so an added field cannot ride through unannounced. */
function terms(value: StaffTerms): StaffTerms {
  return {
    unstaffedRows: value.unstaffedRows,
    unstaffedMinutes: value.unstaffedMinutes,
    deviationTenths: value.deviationTenths,
    underBandTenths: value.underBandTenths,
    newClassTeachers: value.newClassTeachers,
    continuityChanges: value.continuityChanges,
    currentChanges: value.currentChanges,
    unqualifiedAssignments: value.unqualifiedAssignments,
  };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function reverse(map: Map<string, string>): Map<string, string> {
  return new Map([...map].map(([realId, anonId]) => [anonId, realId]));
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
