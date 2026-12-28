import { ConflictException } from '@nestjs/common';
import type { LessonShare } from '../common/lesson-shares';
import type { LessonRecurrence, PrismaClient, UnstaffedGenerationMode } from '@prisma/client';
import { gradeSpanOf, loadRosters } from '../optimization/room-eligibility';
import { asDay, readLoadInput } from './load-input';
import { readHeldQualifications } from './qualification-inheritance';
import { readScopeVersions, withScopeAssessments } from './assignment-scope-reader';
import type { ScopeVersion } from './assignment-scope';
import { rostersOfYear, type BasisOrYear, type RosterViewer } from '../year-rollover/projected-rosters';
import {
  DEFAULT_CHECK_POLICY,
  checksAnything,
  judgeRequirementBatch,
  judgeRequirementWrite,
  qualificationFinding,
  scopeModeOf,
  settleFindings,
  staffingSentence,
  type BatchChange,
  type CheckPolicy,
  type StaffingFinding,
  type StaffingRole,
  type StaffingWarning,
} from './staffing-checks';
import type { JudgedYear, LoadInput, LoadModel, LoadQualification, LoadRequirement } from './teacher-load';
import { yearNumberingOf } from '../common/year-numbering';
import type { GradeNumbering } from '../common/grade-numbering';
import type { YearBounds } from './teaching-weeks';

/**
 * One person as both of a row's teachers. Nothing in the schema refuses it,
 * and every reader assumes it cannot happen: the load report charges the
 * person the lead's share AND the co-teacher's (200 % of a row at 100/100),
 * judgeRequirementWrite asks the over-target question once per role and so
 * answers twice for one person, and suggest-teachers drops the co-teacher
 * from the candidates — the lead with them. So every writer that names
 * teachers refuses it: the timplanspost's POST and PATCH (as the row will end
 * up, the stored half included) and the requirements import, per row.
 * Not a CHECK yet: rows written before this may hold it, and a CHECK on a
 * table nobody has audited would stop the deploy rather than the mistake.
 */
export const SAME_TEACHER_TWICE =
  'coTeacherId: medläraren kan inte vara samma person som läraren — en lärare står en gång per timplanspost.';
export const SAME_TEACHER_TWICE_IN_FILE =
  'Läraren och medläraren är samma person. En lärare står en gång per timplanspost — lämna medlärare tom eller ange en annan.';
/**
 * Delade lektioner: a row whose new lessons or teachers the post's stored
 * shares would no longer fit (sharesProblem). The file has no column for the
 * shares, so they are changed in the post's dialog.
 */
export const SHARES_DO_NOT_FIT_IN_FILE =
  'Postens lektioner är delade mellan lärare, och raden ryms inte med dem: en lärare med en andel kan inte bli postens lärare eller medlärare, och postens lärare behåller minst en lektion av de längder andelarna tar. Ändra delningen i postens dialog först.';

export const sameTeacherTwice = (
  teacherId: string | null | undefined,
  coTeacherId: string | null | undefined,
): boolean => Boolean(teacherId) && teacherId === coTeacherId;

/*
 * Where the two staffing questions (staffing-checks.ts) meet the database.
 *
 * CHECK, THEN WRITE, IN THE WRITE'S OWN TRANSACTION. Every caller runs these
 * inside the RLS transaction its write runs in, BEFORE the write: the year is
 * read once, the row is judged as it would end up, and a REFUSE throws before
 * anything is written, so a refused write leaves the table as it was without
 * leaning on a rollback.
 *
 * THE LOAD QUESTION TAKES A LOCK, AND THE LOCK COMES FIRST. "Would Anna be over
 * after this?" is a read of every row Anna carries followed by a write that adds
 * one; at READ COMMITTED two admins assigning Anna two different rows would each
 * read her at 1 000 minutes, each pass, and together leave her at 1 300. So the
 * TeacherEmployment row of every teacher the write ends up with is locked FOR NO
 * KEY UPDATE before the year is read: the second admin waits for the first to
 * commit, and — READ COMMITTED taking a fresh snapshot per statement — then
 * reads the row the first one wrote, and is judged against it. In id order, so
 * two writes locking the same two teachers queue rather than deadlock (and a
 * deadlock that happens anyway is P2034/40P01, which rethrowPrismaError answers
 * as 409 WRITE_CONFLICT).
 *
 * FOR NO KEY UPDATE rather than FOR UPDATE: nothing references TeacherEmployments
 * today, but the Users lock (staff-lock.ts) argues the same choice and the two
 * should not differ for no reason. The employment row rather than the Users
 * row: a target belongs to the post, and a PUT changing the post (a lower
 * tjänstgöringsgrad) updates exactly this row, so it queues behind an
 * assignment judged against the old figure instead of interleaving with it.
 *
 * ONLY TEACHERS WITH A POST ARE LOCKED, as decided: without a TeacherEmployment
 * row there is no target, the question is inert, and there is nothing to lock.
 * The rows are found with a plain read and then locked by id; a post created in
 * the moment between the two is not locked, and its teacher is judged by the
 * year read after — the window is one admin creating a post while another
 * staffs that very teacher, and its worst case is a WARN-able over-allocation.
 *
 * Under RLS a locking read needs the table's UPDATE policy, which on
 * TeacherEmployments only teacher_employments_admin_all grants. Every write that
 * reaches here sits behind a SCHOOL_ADMIN route.
 */

/** The policy as the checks and the generate pre-flight read it. */
export interface EnforcedPolicy extends CheckPolicy {
  unstaffedGeneration: UnstaffedGenerationMode;
}

/**
 * The school's policy, for one reader: `showsPeriods` is whether they may see
 * when a post changes during the year (readsHr), which the findings' wording
 * follows (CheckPolicy.showsPeriods).
 */
export async function readCheckPolicy(
  tx: PrismaClient,
  schoolId: string,
  showsPeriods: boolean,
): Promise<EnforcedPolicy> {
  const row = await tx.staffingPolicy.findUnique({
    where: { schoolId },
    select: {
      qualificationMode: true,
      overAllocationMode: true,
      overAllocationTolerancePercent: true,
      fullTimeTeachingMinutesPerWeek: true,
      unstaffedGeneration: true,
      assignmentScopeMode: true,
    },
  });
  return { ...(row ?? { ...DEFAULT_CHECK_POLICY, unstaffedGeneration: 'ALLOW' as const }), showsPeriods };
}

/**
 * Locks the year's TeacherEmployment rows of these teachers FOR NO KEY UPDATE,
 * in id order, and says how many it locked. See the header.
 */
export async function lockEmploymentsOf(
  tx: PrismaClient,
  academicYearId: string,
  userIds: readonly string[],
): Promise<number> {
  const wanted = [...new Set(userIds)];
  if (wanted.length === 0) return 0;
  const posts = await tx.teacherEmployment.findMany({
    where: { academicYearId, userId: { in: wanted } },
    select: { id: true },
  });
  const ids = posts.map((post) => post.id).sort();
  if (ids.length === 0) return 0;
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id"
    FROM "TeacherEmployments"
    WHERE "id" = ANY(${ids}::uuid[])
    ORDER BY "id"
    FOR NO KEY UPDATE
  `;
  return locked.length;
}

/** What a timplanspost write sets; an absent field keeps the stored value. */
export interface RequirementPatch {
  teacherId?: string | null;
  coTeacherId?: string | null;
  lessonsPerWeek?: number;
  minutesPerLesson?: number;
  /**
   * The row's lektionslängder, [] when uniform. Writers that touch the shape
   * hand in the RESOLVED shape (src/resources/lesson-shape-merge.ts) — all
   * three fields together — so this overlay never has to merge a split.
   */
  lessonLengths?: readonly number[];
  teacherLoadPercent?: number;
  coTeacherLoadPercent?: number;
  /**
   * Delade lektioner: the row's shares as the write leaves them, the whole
   * list ([] for none). Absent keeps the stored ones.
   */
  shares?: readonly LessonShare[];
  recurrence?: LessonRecurrence;
  /** YYYY-MM-DD, or null for "the year's own bound". */
  startDate?: string | null;
  endDate?: string | null;
}

/** The fields whose change can change who teaches a row or what it charges them. */
export const STAFFING_FIELDS: readonly (keyof RequirementPatch)[] = [
  'teacherId',
  'coTeacherId',
  'lessonsPerWeek',
  'minutesPerLesson',
  'lessonLengths',
  'teacherLoadPercent',
  'coTeacherLoadPercent',
  'shares',
  'recurrence',
  'startDate',
  'endDate',
];

export function touchesStaffing(patch: object): boolean {
  return STAFFING_FIELDS.some(
    (field) => (patch as Record<string, unknown>)[field] !== undefined,
  );
}

/**
 * A row as the write leaves it: `patch` over `before`, or over a create's
 * defaults. `base` carries what the patch cannot set — and the row's load
 * weight for the subject it ends up in (loadWeightOf, LoadRead.weightOf): the
 * result is a fresh object, and a weight left behind would judge a FACTOR
 * school's write unweighted, so the load would seem to drop and
 * STAFF_TEACHER_OVER_TARGET could never fire.
 */
export function mergeRequirement(
  before: LoadRequirement | null,
  base: Pick<LoadRequirement, 'id' | 'subjectId' | 'subjectName' | 'studentGroupId' | 'groupName' | 'gradeSpan' | 'loadWeight'>,
  patch: RequirementPatch,
): LoadRequirement {
  const field = <K extends keyof RequirementPatch & keyof LoadRequirement>(
    name: K,
    fallback: LoadRequirement[K],
  ): LoadRequirement[K] =>
    patch[name] !== undefined
      ? (patch[name] as LoadRequirement[K])
      : before
        ? before[name]
        : fallback;
  const shares = patch.shares !== undefined ? patch.shares : (before?.shares ?? []);
  return {
    ...base,
    teacherId: field('teacherId', null),
    coTeacherId: field('coTeacherId', null),
    // Only when there are any: a row nobody shares is the object it always was.
    ...(shares.length > 0 ? { shares } : {}),
    lessonsPerWeek: field('lessonsPerWeek', 1),
    minutesPerLesson: field('minutesPerLesson', 60),
    lessonLengths: field('lessonLengths', []),
    teacherLoadPercent: field('teacherLoadPercent', 100),
    coTeacherLoadPercent: field('coTeacherLoadPercent', 100),
    recurrence: field('recurrence', 'ALL_WEEKS'),
    startDate: clampedStart(field('startDate', null), before),
    endDate: field('endDate', null),
    ...(before?.handoverFrom ? { handoverFrom: before.handoverFrom } : {}),
    // A post given dates of its own by this write is no longer a part of a whole year.
    ...(before?.partOfWholeYear && !patch.startDate && !patch.endDate ? { partOfWholeYear: true } : {}),
  };
}

/** A start set earlier than the date a handover split the post at keeps that date: the weeks before it are the earlier teachers' (pastRequirements). */
function clampedStart(startDate: LoadRequirement['startDate'], before: LoadRequirement | null): LoadRequirement['startDate'] {
  const from = before?.handoverFrom;
  if (from === undefined) return startDate;
  return startDate != null && startDate > from ? startDate : from;
}

/**
 * Both questions for one timplanspost create or PATCH. Returns the WARNs;
 * throws the first REFUSE as a 409. `before` is the stored row's teachers (null
 * for a create) — the cheap read that decides whether anything needs asking
 * before the year is read at all.
 */
export async function enforceRequirementWrite(
  tx: PrismaClient,
  args: {
    /** Whoever writes: the year's roster basis is computed for them (projected-rosters.ts). */
    viewer: RosterViewer;
    /** Whether they may see when a post changes during the year (readsHr). */
    showsPeriods: boolean;
    schoolId: string;
    academicYearId: string;
    /** Null for a create. */
    requirementId: string | null;
    subjectId: string;
    studentGroupId: string;
    /**
     * The stored row's teachers: its lead, its medlärare and, on a shared row,
     * the teachers of its shares (absent: none).
     */
    before: {
      teacherId: string | null;
      coTeacherId: string | null;
      shareTeacherIds?: readonly (string | null)[];
    } | null;
    patch: RequirementPatch;
  },
): Promise<StaffingWarning[]> {
  const { patch, before } = args;
  if (!touchesStaffing(patch)) return [];
  // A row nobody teaches after the write asks nothing — not even the policy.
  const teacherAfter = patch.teacherId !== undefined ? patch.teacherId : (before?.teacherId ?? null);
  const coTeacherAfter =
    patch.coTeacherId !== undefined ? patch.coTeacherId : (before?.coTeacherId ?? null);
  const sharedBefore = new Set((before?.shareTeacherIds ?? []).filter((id): id is string => id !== null));
  const sharedAfter =
    patch.shares !== undefined
      ? patch.shares.map((share) => share.teacherId).filter((id): id is string => id !== null)
      : [...sharedBefore];
  const assignees = [teacherAfter, coTeacherAfter, ...sharedAfter].filter((id): id is string => id !== null);
  if (assignees.length === 0) return [];
  const policy = await readCheckPolicy(tx, args.schoolId, args.showsPeriods);
  if (!checksAnything(policy)) return [];

  const newlyAssigned =
    (teacherAfter !== null && teacherAfter !== (before?.teacherId ?? null)) ||
    (coTeacherAfter !== null && coTeacherAfter !== (before?.coTeacherId ?? null)) ||
    sharedAfter.some((id) => !sharedBefore.has(id));
  const asksQualification = policy.qualificationMode !== 'OFF' && newlyAssigned;
  // The load and the ordinance's highest level are both read off the teacher's own rows and post, so either asks for the lock:
  // two admins each giving Anna a row would each see her under the edge and together leave her over it. No post, nothing to
  // judge (no target, and no span to scale), so neither question is asked.
  const postsLocked =
    policy.overAllocationMode !== 'OFF' || scopeModeOf(policy) !== 'OFF'
      ? await lockEmploymentsOf(tx, args.academicYearId, assignees)
      : 0;
  const asksLoad = policy.overAllocationMode !== 'OFF' && postsLocked > 0;
  const asksScope = scopeModeOf(policy) !== 'OFF' && postsLocked > 0;
  if (!asksQualification && !asksLoad && !asksScope) return [];

  const read = await readLoadInput(tx, args.viewer, args.academicYearId, args.schoolId, {
    alsoGroupIds: [args.studentGroupId],
  });
  if (!read) return [];
  const stored = args.requirementId
    ? (read.input.requirements.find((row) => row.id === args.requirementId) ?? null)
    : null;
  // An update RLS hides from the year read is one its own statement answers 404.
  if (args.requirementId && !stored) return [];
  const subjectName =
    stored?.subjectName ??
    (
      await tx.subject.findUnique({ where: { id: args.subjectId }, select: { name: true } })
    )?.name;
  // A subject the caller cannot see is a create the foreign key refuses.
  if (subjectName === undefined) return [];

  const after = mergeRequirement(
    stored,
    {
      id: args.requirementId ?? 'new-requirement',
      subjectId: args.subjectId,
      subjectName,
      studentGroupId: args.studentGroupId,
      groupName: stored?.groupName ?? read.groupName(args.studentGroupId) ?? '',
      gradeSpan: stored?.gradeSpan ?? read.spanOf([args.studentGroupId]),
      ...weightField(read.loadModel, read.weightOf(args.subjectId)),
    },
    patch,
  );
  // The ordinance's lydelser, and with them the rektor's levels and exceptions of the year (a teacher with a registered exception
  // is warned, not refused: overScopeFinding). Neither is read for a school that does not ask the question, nor for a year the
  // ordinance does not reach.
  const scopeVersions = asksScope ? await readScopeVersions(tx, read.input.year.startDate) : undefined;
  const findings = judgeRequirementWrite({
    input: scopeVersions ? await withScopeAssessments(tx, read.input, scopeVersions, args.academicYearId) : read.input,
    policy: asksPolicy(policy, asksLoad, asksScope),
    before: stored,
    after,
    subjectName,
    ...(scopeVersions ? { scopeVersions } : {}),
  });
  return settleFindings(findings);
}

/** The policy with the questions that are not asked switched OFF, so the pure judge asks exactly the gated ones. */
function asksPolicy(policy: CheckPolicy, asksLoad: boolean, asksScope: boolean): CheckPolicy {
  return {
    ...policy,
    ...(asksLoad ? {} : { overAllocationMode: 'OFF' as const }),
    ...(asksScope ? {} : { assignmentScopeMode: 'OFF' as const }),
  };
}

/**
 * The same two questions over a requirements file, one row at a time, with the
 * year's load carried forward between rows: a file assigning Anna three rows is
 * judged on the third with the first two counted. Opened once per upload, after
 * the teachers' posts are locked; null when nothing would be asked.
 */
export class RequirementImportChecks {
  private constructor(
    private readonly policy: CheckPolicy,
    private readonly input: LoadInput,
    private readonly spanOf: (groupIds: string[]) => ReturnType<typeof gradeSpanOf>,
    private readonly weight: (subjectId: string) => Pick<LoadRequirement, 'loadWeight'>,
    /** The ordinance's lydelser, read once per upload when the school asks the question (assignmentScopeMode). */
    private readonly scopeVersions?: readonly ScopeVersion[],
  ) {}

  static async open(
    tx: PrismaClient,
    args: {
      viewer: RosterViewer;
      /** Whether the uploader may see when a post changes during the year (readsHr). */
      showsPeriods: boolean;
      schoolId: string;
      academicYearId: string;
      /** Every teacher a row of the file can end up with. */
      teacherIds: readonly string[];
      /** Every group the file names. */
      groupIds: readonly string[];
    },
  ): Promise<RequirementImportChecks | null> {
    if (args.teacherIds.length === 0) return null;
    const policy = await readCheckPolicy(tx, args.schoolId, args.showsPeriods);
    if (!checksAnything(policy)) return null;
    const postsLocked =
      policy.overAllocationMode !== 'OFF' || scopeModeOf(policy) !== 'OFF'
        ? await lockEmploymentsOf(tx, args.academicYearId, args.teacherIds)
        : 0;
    const asksLoad = policy.overAllocationMode !== 'OFF' && postsLocked > 0;
    const asksScope = scopeModeOf(policy) !== 'OFF' && postsLocked > 0;
    if (policy.qualificationMode === 'OFF' && !asksLoad && !asksScope) return null;
    const read = await readLoadInput(tx, args.viewer, args.academicYearId, args.schoolId, {
      alsoGroupIds: [...args.groupIds],
    });
    if (!read) return null;
    const scopeVersions = asksScope ? await readScopeVersions(tx, read.input.year.startDate) : undefined;
    const input = scopeVersions ? await withScopeAssessments(tx, read.input, scopeVersions, args.academicYearId) : read.input;
    return new RequirementImportChecks(
      asksPolicy(policy, asksLoad, asksScope),
      { ...input, requirements: [...input.requirements] },
      (groupIds) => read.spanOf(groupIds),
      (subjectId) => weightField(read.loadModel, read.weightOf(subjectId)),
      scopeVersions,
    );
  }

  /** The row as stored before this upload (or an earlier row of it), by id. */
  stored(requirementId: string): LoadRequirement | null {
    return this.input.requirements.find((row) => row.id === requirementId) ?? null;
  }

  /**
   * Findings for one row of the file, judged against the year as the rows
   * before it left it. `requirementId` is the stored row's id, or null for a
   * row the upload creates.
   */
  judge(args: {
    requirementId: string | null;
    rowNumber: number;
    subjectId: string;
    subjectName: string;
    studentGroupId: string;
    groupName: string;
    patch: RequirementPatch;
  }): { findings: StaffingFinding[]; after: LoadRequirement } {
    const before = args.requirementId ? this.stored(args.requirementId) : null;
    const after = mergeRequirement(
      before,
      {
        id: args.requirementId ?? `import-row-${args.rowNumber}`,
        subjectId: args.subjectId,
        subjectName: args.subjectName,
        studentGroupId: args.studentGroupId,
        groupName: args.groupName,
        gradeSpan: before?.gradeSpan ?? this.spanOf([args.studentGroupId]),
        ...this.weight(args.subjectId),
      },
      args.patch,
    );
    const findings = judgeRequirementWrite({
      input: this.input,
      policy: this.policy,
      before,
      after,
      subjectName: args.subjectName,
      ...(this.scopeVersions ? { scopeVersions: this.scopeVersions } : {}),
    });
    return { findings, after };
  }

  /** Counts a written row for the rows after it. */
  apply(after: LoadRequirement): void {
    const index = this.input.requirements.findIndex((row) => row.id === after.id);
    if (index === -1) this.input.requirements.push(after);
    else this.input.requirements[index] = after;
  }
}

/** A WARN of a batch: whom it is about, and which rows. */
export interface BatchWarning extends StaffingWarning {
  userId: string;
  requirementIds: string[];
}

/**
 * The two questions for a batch of lead changes, settled: the first REFUSE
 * throws, the WARNs come back with whom and which rows they are about.
 *
 * For a caller that has ALREADY locked the teachers' posts and read the year
 * under the lock (the staffing proposal's apply, whose lock order puts the
 * requirement rows between the two): `postsLocked` is what lockEmploymentsOf
 * answered. The gating is RequirementImportChecks.open's — nothing when the
 * policy asks nothing, the load question only when it is asked and a post was
 * locked (no post, no target, nothing to be over).
 *
 * A REFUSE answers 409 with the finding's code, its params plus `userId` and
 * `requirementId` — the row it is about, so a page naming thirty changes can
 * say which — and the Swedish sentence prefixed with that row's name. The
 * http filter forwards flat params, so both ids reach the page.
 */
export function enforceRequirementBatch(args: {
  input: LoadInput;
  policy: CheckPolicy;
  postsLocked: number;
  changes: readonly BatchChange[];
  /** The school's name for a row ("Matematik för 7B"), for the refusal's sentence. */
  rowName: (requirementId: string) => string;
  /** For an undo: the leads the batch it reverses found (judgeRequirementBatch). */
  restoring?: ReadonlyMap<string, string | null>;
  /**
   * The ordinance's lydelser, for the highest level of teaching time (STAFF_TEACHER_OVER_SCOPE). Absent: the question is not
   * asked, whatever the mode says. Like the load question it is asked only of a policy that asks it and when a post was locked.
   */
  scopeVersions?: readonly ScopeVersion[];
}): BatchWarning[] {
  const { policy } = args;
  if (!checksAnything(policy)) return [];
  const asksLoad = policy.overAllocationMode !== 'OFF' && args.postsLocked > 0;
  const asksScope = scopeModeOf(policy) !== 'OFF' && args.postsLocked > 0 && args.scopeVersions !== undefined;
  if (policy.qualificationMode === 'OFF' && !asksLoad && !asksScope) return [];
  const findings = judgeRequirementBatch({
    input: args.input,
    policy: asksPolicy(policy, asksLoad, asksScope),
    changes: args.changes,
    restoring: args.restoring,
    ...(asksScope ? { scopeVersions: args.scopeVersions } : {}),
  });
  const refusal = findings.find((finding) => finding.mode === 'REFUSE');
  if (refusal) {
    const requirementId = refusal.requirementIds[0]!;
    throw new ConflictException({
      message: `${args.rowName(requirementId)}: ${staffingSentence(refusal)}`,
      code: refusal.code,
      params: { ...refusal.params, userId: refusal.userId, requirementId },
    });
  }
  return findings.map(({ code, params, userId, requirementIds }) => ({
    code,
    params,
    userId,
    requirementIds,
  }));
}

/**
 * A merged row's weight, as readLoadInput sets it on the stored rows: present
 * only under FACTOR, so a MINUTES school's rows stay the objects they were.
 */
function weightField(model: LoadModel, weight: number): Pick<LoadRequirement, 'loadWeight'> {
  return model === 'FACTOR' ? { loadWeight: weight } : {};
}

/**
 * A lesson's grade span from its whole attendance — its groups and its named
 * pupils — derived over every group of the year, as the proxy derives a
 * lesson's (roomNeedsOf): a pupil's home class need not be on the lesson to
 * give them their grade. The one derivation the vikarie warning, the vikarie
 * picker's badge and the master-lesson PATCH share, so they cannot disagree
 * about one teacher on one lesson.
 */
export async function attendanceSpan(
  tx: PrismaClient,
  args: {
    academicYearId: string;
    groupIds: string[];
    studentIds?: string[];
    /**
     * The year's roster basis, or the viewer and the year's flags to compute
     * it from (projected-rosters.ts). Required: a span read without one would
     * read a rolled year's empty classes and judge every teacher against the
     * groups' own grades.
     */
    rosters: BasisOrYear;
  },
): Promise<{ min: number; max: number } | null> {
  const basis =
    'kind' in args.rosters
      ? args.rosters
      : await rostersOfYear(tx, args.rosters.viewer, args.academicYearId, args.rosters.known);
  const groups = await tx.studentGroup.findMany({
    where: { academicYearId: args.academicYearId },
    select: { id: true, gradeLevel: true },
  });
  const rosters = await loadRosters(tx, basis, args.groupIds, groups ?? [], args.studentIds ?? []);
  return gradeSpanOf(rosters, args.groupIds, args.studentIds ?? []);
}

/**
 * Where lessonQualificationFindings reads what it judges by. The transaction itself by default (qualificationSourceOf, the
 * statements it has always sent); a day's apply gives the same answers from facts it read once for all its lessons
 * (batchedQualificationSource), so that one judgement serves both.
 */
export interface QualificationSource {
  policy(): Promise<EnforcedPolicy>;
  held(): Promise<Awaited<ReturnType<typeof readHeldQualifications>>>;
  subject(subjectId: string): Promise<{ name: string } | null>;
  span(args: SpanArgs): Promise<{ min: number; max: number } | null>;
}

type SpanArgs = Parameters<typeof attendanceSpan>[1];

export function qualificationSourceOf(tx: PrismaClient, schoolId: string): QualificationSource {
  return {
    // Behörighet only: no load question, so no stretch to word.
    policy: () => readCheckPolicy(tx, schoolId, true),
    held: () => readHeldQualifications(tx),
    subject: (subjectId) => tx.subject.findUnique({ where: { id: subjectId }, select: { name: true } }),
    span: (args) => attendanceSpan(tx, args),
  };
}

/**
 * The same answers for many lessons from one read of each: the policy, the behörigheter, the subjects' names, and per läsår
 * the attendance of every group and named pupil among `lessons` (a span is judged per lesson from it: its own groups'
 * members and its own named pupils, exactly what reading it alone would have held). Nothing is read until it is first asked
 * for, so a school that asks nothing (the policy off, or no behörighet recorded) reads what it read before.
 */
export function batchedQualificationSource(
  tx: PrismaClient,
  schoolId: string,
  lessons: ReadonlyArray<{ subjectId: string; groupIds: readonly string[]; studentIds: readonly string[] }>,
): QualificationSource {
  const direct = qualificationSourceOf(tx, schoolId);
  const once = <T>(read: () => Promise<T>) => {
    let value: Promise<T> | undefined;
    return () => (value ??= read());
  };
  const subjects = once(async () => {
    const rows = await tx.subject.findMany({ where: { id: { in: [...new Set(lessons.map((lesson) => lesson.subjectId))] } }, select: { id: true, name: true } });
    return new Map((rows ?? []).map((row) => [row.id, { name: row.name }]));
  });
  const years = new Map<string, Promise<(groupIds: string[], studentIds: string[]) => { min: number; max: number } | null>>();
  const year = (args: SpanArgs) => {
    let known = years.get(args.academicYearId);
    if (!known) {
      known = (async () => {
        const basis = 'kind' in args.rosters ? args.rosters : await rostersOfYear(tx, args.rosters.viewer, args.academicYearId, args.rosters.known);
        const groups = await tx.studentGroup.findMany({ where: { academicYearId: args.academicYearId }, select: { id: true, gradeLevel: true } });
        const rosters = await loadRosters(
          tx,
          basis,
          [...new Set(lessons.flatMap((lesson) => lesson.groupIds))],
          groups ?? [],
          new Set(lessons.flatMap((lesson) => lesson.studentIds)),
        );
        return (groupIds: string[], studentIds: string[]) => gradeSpanOf(rosters, groupIds, studentIds);
      })();
      years.set(args.academicYearId, known);
    }
    return known;
  };
  return {
    policy: once(direct.policy),
    held: once(direct.held),
    subject: async (subjectId) => (await subjects()).get(subjectId) ?? direct.subject(subjectId),
    span: async (args) => (await year(args))(args.groupIds, args.studentIds ?? []),
  };
}

/**
 * The qualification question alone, for a write that puts teachers on LESSONS
 * rather than on the timplan: a master lesson re-teachered, a vikarie. The load
 * report is computed from the timplan, so a lesson has no load to be over.
 *
 * The span is the lesson's attendance — its groups and named pupils — derived
 * over every group of the year, as the proxy derives a lesson's (roomNeedsOf).
 * `window` defaults to the läsår; a vikarie passes the lesson's date.
 */
export async function lessonQualificationFindings(
  tx: PrismaClient,
  args: {
    schoolId: string;
    academicYearId: string;
    subjectId: string;
    groupIds: string[];
    studentIds?: string[];
    assignees: { userId: string; role: StaffingRole }[];
    window?: YearBounds;
    /** The year's numbering when the caller has read it; else it is read with the window. */
    gradeNumbering?: GradeNumbering;
    /** For the span: see attendanceSpan. Resolved only when the span is asked. */
    rosters: BasisOrYear;
  },
  given?: QualificationSource,
): Promise<StaffingFinding[]> {
  if (args.assignees.length === 0) return [];
  // In the body, not a parameter's default: the roster-reader inventory follows calls made in bodies.
  const source = given ?? qualificationSourceOf(tx, args.schoolId);
  const policy = await source.policy();
  if (policy.qualificationMode === 'OFF') return [];
  // The derived rows of a subject that uses another's behörighet are in
  // (qualification-inheritance.ts), as in the report this check agrees with.
  const rows = await source.held();
  // Nothing recorded, nothing asked — see staffing-checks.ts.
  if (rows.length === 0) return [];
  const qualifications: LoadQualification[] = rows.map((row) => ({
    userId: row.userId,
    subjectId: row.subjectId,
    minGradeLevel: row.minGradeLevel,
    maxGradeLevel: row.maxGradeLevel,
    kind: row.kind,
    validFrom: row.validFrom ? asDay(row.validFrom) : null,
    validTo: row.validTo ? asDay(row.validTo) : null,
  }));

  // In sequence: one transaction is one connection (see load-input.ts).
  const subject = await source.subject(args.subjectId);
  const year = args.window
    ? null
    : await tx.academicYear.findUnique({
        where: { id: args.academicYearId },
        select: { startDate: true, endDate: true, gradeNumbering: true },
      });
  if (!subject) return [];
  const bounds = args.window ?? (year ? { startDate: asDay(year.startDate), endDate: asDay(year.endDate) } : null);
  if (!bounds) return [];
  // The span is the lesson's year's; the behörighet reads it in NIOARIG
  // through the year's numbering (qualificationCovers).
  const numbering =
    args.gradeNumbering ?? (year ? (year.gradeNumbering ?? 'NIOARIG') : await yearNumberingOf(tx, args.academicYearId));
  const window: JudgedYear = numbering === 'TIOARIG' ? { ...bounds, gradeNumbering: numbering } : bounds;

  const span = await source.span(args);
  return args.assignees
    .map(({ userId, role }) =>
      qualificationFinding({
        policy,
        qualifications,
        userId,
        role,
        subject: { id: args.subjectId, name: subject.name },
        span,
        window,
      }),
    )
    .filter((finding): finding is StaffingFinding => finding !== null);
}
