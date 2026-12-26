import { standardWeekWeight } from '../staffing/teacher-load';
import { lessonMinutesOf, shortestLessonOf, weeklyMinutesOf } from './lesson-lengths';
import {
  teachingWeeks,
  type ClosedRange,
  type TeachingPeriod,
  type YearBounds,
} from '../staffing/teaching-weeks';
import { TIMPLAN_ALTERNATIVE_CODES } from './timplan-coverage';
import { planRowOf, type GradeNumbering } from './grade-numbering';
import { keptByOf, leavesLesson, replacedSubjectOf, replacementsOf } from './replacing-groups';

/*
 * Planerat mot timplan — layer 1 of the timplan coverage: what a läsår's
 * timplansposter (TeachingRequirements) give each class and each pupil, set
 * against the lokal timplan the year attaches to the class's årskurs.
 * Computed, never stored.
 *
 * PURE ARITHMETIC. No Prisma, no clock, no school. The gateway reads the year
 * under RLS in one transaction and hands the rows in
 * (src/timplan/timplan-coverage.service.ts); web/lib/timplan-planned.ts
 * mirrors this file so the Timplansposter matrix can repaint a cell while the
 * admin edits, and both replay src/common/__fixtures__/timplan-planned-cases.json
 * (timplan-planned.contract.spec.ts here, .contract.test.ts there).
 *
 * THE YEAR'S NOTICES. TIMPLAN_YEAR_GRADE_UNATTACHED for an årskurs with
 * classes and no plan (up to åk 10 — above it no year can attach one);
 * TIMPLAN_ATTACHED_PLAN_EMPTY for an årskurs attached to a plan that gives it
 * no minutes, which would otherwise read as 0 of 0 and look covered;
 * TIMPLAN_ATTACHED_DRAFT for a draft plan a year follows.
 *
 * EVERY VERDICT IS A WARNING OR A NOTICE. Nothing here refuses anything: the
 * law lets a pupil's anpassade studiegång and prioriterade timplan deviate, so
 * a short class is "under mål", never "fel", and neither saving a requirement
 * nor generating a timetable waits on this module.
 *
 * ## Minutes per week: the standardvecka
 *
 * planned = Σ weeklyMinutesOf(row) × weight over the rows (lesson-lengths.ts:
 * lessonsPerWeek × minutesPerLesson on a uniform row, the sum of the lengths
 * on a split one), where
 * the weight is the load report's standardvecka weight (teacher-load.ts
 * standardWeekWeight, the teaching-hours semantics): an undated row 1 every
 * week and 0.5 varannan vecka, a dated row its share of the year's teaching
 * weeks with lov and studiedagar subtracted from both sides. The grade handed
 * to the lov arithmetic is the årskurs of whoever is being judged — the class
 * for a class cell, the pupil's home class for a pupil — because a lågstadiet
 * studiedag closes school for a pupil in åk 2 whichever group the lesson
 * belongs to. Summed exactly, rounded once to whole minutes per figure; every
 * comparison is made between those whole minutes and the plan's integer
 * target, so a dated row's 179.9997 does not read as "under".
 *
 * Hours per year beside it: Σ lessons × minutes × teachingWeeks(row) / 60 for
 * the planned side and target × teachingWeeks(the whole year) / 60 for the
 * target — the timplan page's figures, to the tenth.
 *
 * ## Lines: a subject, an alternative, or a national subject
 *
 * A comparison is made per LINE. Most lines are one school subject. The two
 * cells P1 hard-codes as alternatives (TIMPLAN_ALTERNATIVE_CODES: SV_SVA and
 * M2 — svenska or svenska som andraspråk; one språkval per pupil) are one line
 * each, holding every counted school subject with that national code: met when
 * the planned minutes ACROSS them reach the HIGHEST target among them. A pupil
 * reads Svenska or SvA, not both, and a class whose pupils read Svenska 200
 * has not left SvA "unplanned" by not planning it. countsTowardTimplan = false
 * subjects are excluded from everything, as P1 excludes them.
 *
 * The third kind is a NATIONAL SUBJECT the school divides into parts: counted
 * subjects that share a national code which is not an alternative (Slöjd,
 * Textilslöjd and Trä- och metallslöjd are all SL) are one line,
 * 'national:<code>'. The parts are read TOGETHER, not instead of one another:
 * the line's target is the SUM of the attached plan's entries over its
 * subjects, and what is planned is the sum of their rows. A class whose halves
 * read textil in the autumn and trä in the spring is met on the one slöjd the
 * plan asks for, whichever of the three subjects carries the target. The cost
 * of summing: a plan with an entry on each part (Textilslöjd 30 and Trä- och
 * metallslöjd 30) is judged as one line of 60, so 60 minutes of textil alone
 * are MET; the cells still print each subject's own entry and rows, and no
 * plan of the pilot schools does this. A subject whose code no other counted
 * subject shares keeps its own line, key and all: for it the sum and the
 * maximum are the same figure.
 *
 * ÄMNESGRUPPER. NO and SO are groups: NationalSubject.parentCode puts BI, FY
 * and KE under NO and GE, HI, RE and SH under SO, and P1 (nationalCellOf,
 * timplan-coverage.ts) and Stadium (P4, timplan-stage.ts) roll a child up to
 * its group's cell. So does this module, for the children the plan does NOT
 * name: they and the group's own subject (a school's "Naturorienterande
 * ämnen", code NO) are one line, 'national:NO', keyed on the TOP code, which
 * nationalTopOf gives (parentCode ?? nationalCode; a test holds it to
 * nationalCellOf's). A plan whose target is on NO is met by posts on Biologi,
 * Fysik and Kemi, and a target on SO by Geografi, Historia, Religion and
 * Samhällskunskap; without it that plan read UNPLANNED on NO beside three
 * NO_TARGET lines. The subject's code and its group's arrive on PlannedSubject
 * (nationalCode, parentCode).
 *
 * A CHILD THE PLAN NAMES KEEPS ITS OWN LINE. A child has an entry of at least
 * a minute in the årskurs's plan (Biologi 60, Fysik 60, Kemi 60: the form P1
 * itself prefers, since it judges a child only where the plan tells them
 * apart) and the plan asks for that child. It is keyed on its own code as any
 * subject is ('subject:<id>', or 'national:<code>' with its entries and rows
 * summed when more than one counted subject carries that child code), and its
 * posts count there and not toward the group's line. Rolled up into one line
 * of 180, a class that gave Kemi nothing would read 180 of 180 MET, and a
 * warning this module gave before the roll-up (TIMPLAN_GROUP_UNPLANNED for the
 * Kemi it was asked for) would be lost on the very plans that state the
 * children. The price, and it is a choice between two: a plan with NO 90 and
 * Biologi 30 holds Biologi's posts to the 30 and the others (Fysik, Kemi, NO
 * itself) to the 90, so a post on Biologi does not help the 90; whichever the
 * plan names is what the timetable is held to. And which lines there are
 * depends on the årskurs's plan, so a child can be on the group's line in
 * åk 7 and on its own in åk 8; a class and its pupils, who read the same plan,
 * always key the same line the same way.
 *
 * A CHILD'S MINIMUM IS NOT JUDGED HERE. P1 holds each child of an ämnesgrupp
 * to the minimum its lydelse prints (TIMPLAN_GROUP_MINIMUM_UNMET), and only
 * where the plan distinguishes the children at all; that is a rule about the
 * PLAN's entries against the statute's hours over a stadium, and Stadium (P4)
 * judges a pupil's minimum per child over the stadium from the classes' posts.
 * This module has neither the lydelse nor the stadium: it compares the posts of
 * a class with the plan's line for one årskurs. So a plan with its target on NO
 * alone is met when the posts of Biologi, Fysik and Kemi add up to it, whatever
 * the split among them, and a class that gives Kemi nothing while Biologi has
 * the time is not flagged for it here — as a class whose slöjd is all textil is
 * not.
 *
 * ## The class
 *
 * Per CLASS group: the group's own rows against the plan attached to its
 * årskurs. Teaching groups are never judged as groups (they have no årskurs of
 * their own to read a target from); their rows reach pupils.
 *
 *   MET          planned ≥ target, any surplus under one lesson
 *   OVER         surplus of at least the line's smallest (weighted) lesson —
 *                a whole lesson could go and the target would still be met.
 *                175 planned as 3 × 60 is +5 and MET: lesson rounding, the
 *                surplus the generator itself reports. 240 is OVER.
 *   UNPLANNED    nothing planned for a target
 *   UNDER        something planned, less than the target
 *   PUPILS       the class's own rows are short, but teaching groups that
 *                plan the line reach AT LEAST HALF of the class's pupils:
 *                the class is not the measure, its pupils are (språkval in
 *                teaching groups across classes is the ordinary case), so no
 *                class verdict — each pupil below target gets their own.
 *                Fewer than half — one SvA pupil in a 7A short of Svenska, one
 *                pupil with anpassad idrott in a class with no Idrott — and
 *                the class keeps its UNDER/UNPLANNED: the class is short for
 *                everybody else, and a teacher's group-level read must still
 *                say so. The carrying groups are named either way
 *                (teachingGroupIds).
 *   NO_TARGET    no plan attached to the årskurs, or no entry for the subject
 *
 * A class line is COVERED (the "n of m" a Täckning pill counts) when every
 * pupil of the class reaches the target — or, for a class with no pupils yet
 * (next year planned in the spring), when its own rows do.
 *
 * ## The pupil
 *
 * Σ over the home class's rows (User.studentGroupId) and the rows of every
 * TEACHING_GROUP the pupil is a member of, against the targets of the home
 * class's årskurs — less the rows an ersättande grupp takes them off
 * (common/replacing-groups.ts, THE RULE there): SvA7 replaces Svenska, so a
 * pupil in SvA7 is credited with SvA7's rows and with no other group's
 * Svenska row, the home class's or a nivågrupp's. Without that, both reached
 * the pupil and the SV_SVA line read 360 against a target of 180. The class's
 * own lines are untouched: 7A's Svenska is still 7A's Svenska; only what
 * reaches the pupil changes, and with it the class's pupil statistics and
 * coverage. A school without a replacing group gets every figure it got
 * before. A pupil getting the SAME subject from two groups (7A
 * matematik and Ma-fördjupning) is TIMPLAN_PUPIL_DOUBLE_PLANNED rather than
 * silently summed into "on target" — unless the two are the home class and
 * one of its halves (halfOfId) in the shape a swap of two subjects leaves:
 * hemkunskap swapped with slöjd takes 6A's hemkunskap off the class and
 * leaves its slöjd, each half reads slöjd in the period it does not read
 * hemkunskap, the other half the other way round, and all four posts have
 * one week. That is the class's planning, and the line's sum is the
 * pupil's figure as for any two rows. Every other pair of the class and a
 * half — the class's post put back after a split, a half's dated post with
 * no swap beside it — is double planned like any two groups. With the
 * alternativeCode set, a pupil getting two DIFFERENT subjects of an
 * alternative line from their teaching groups (Spanska 8 and Tyska 8, a
 * Svenska group and an SvA group) is double planned too, a half among them
 * or not: the line is met on the sum, but the pupil reads one OR the other.
 * The home
 * class's rows are not counted there — class Svenska with an SvA-grupp on top
 * that does not replace it is the support model, an SvA group that replaces
 * Svenska is read instead of the class's Svenska (whose rows then never reach
 * the pupil), and two alternatives on the class are the class's
 * OVER. The parts of a national line are no alternatives: a pupil reading
 * textil from one half in the autumn and trä from it in the spring (or textil
 * from the class and trä from a half) gets both, summed on the line, and is
 * not double planned; the same part from two groups still is, per subject, by
 * the rule above. TIMPLAN_PUPIL_UNDERPLANNED, and a place
 * in the pupil list, are for a pupil's OWN finding: below target where the
 * class's line is not already UNDER/UNPLANNED (the språkval pupil in no
 * group, the nivågrupp that took minutes the class did not give back). A
 * pupil short only because 7A is short is counted — pupilsBelowTarget, and
 * the class line's `below` — but not listed line by line: a short 7A is one
 * finding, and repeating it per pupil made a 600-pupil answer 2,3 MB of the
 * same sentence. Pupils whose home class is not a CLASS group of this year
 * are counted, not judged.
 *
 * The answer carries pupil IDS only. Names are the web's to resolve from data
 * it already holds; a pupil-level answer is for the admin, and `includePupils`
 * false strips every pupil figure and verdict for a teacher's read.
 */

export type PlannedStatus = 'MET' | 'OVER' | 'UNDER' | 'UNPLANNED' | 'PUPILS' | 'NO_TARGET';

export type PlannedVerdictCode =
  | 'TIMPLAN_YEAR_GRADE_UNATTACHED'
  | 'TIMPLAN_ATTACHED_DRAFT'
  | 'TIMPLAN_ATTACHED_PLAN_EMPTY'
  | 'TIMPLAN_GROUP_UNPLANNED'
  | 'TIMPLAN_GROUP_UNDERPLANNED'
  | 'TIMPLAN_GROUP_OVERPLANNED'
  | 'TIMPLAN_PUPIL_UNDERPLANNED'
  | 'TIMPLAN_PUPIL_DOUBLE_PLANNED';

export interface PlannedPlan {
  id: string;
  name: string;
  status: 'DRAFT' | 'DECIDED';
  entries: { subjectId: string; gradeLevel: number; minutesPerWeek: number }[];
  /**
   * Whether the plan's lydelse numbers its rows the tioårig way (one applying
   * from HT 2028). With the year's gradeNumbering it says which row an
   * årskurs reads (planRowOf, grade-numbering.ts). Absent: the plan is read
   * in the year's own numbering, row for row, as before the reform.
   */
  tioarig?: boolean;
}

export interface PlannedSubject {
  id: string;
  name: string;
  nationalCode: string | null;
  /**
   * The ämnesgrupp the subject's nationalCode is a child of
   * (NationalSubject.parentCode: BI, FY and KE → NO, GE, HI, RE and SH → SO).
   * Absent or null when the code has none, which is every code but those
   * seven and every input made before the field existed; the readers leave it
   * out then.
   */
  parentCode?: string | null;
  countsTowardTimplan: boolean;
}

export interface PlannedGroup {
  id: string;
  name: string;
  kind: 'CLASS' | 'TEACHING_GROUP';
  gradeLevel: number | null;
  /**
   * Ersättande grupper (StudentGroups.replacesSubjectId): the subject whose
   * other rows and lessons this teaching group's members leave — SvA7
   * replaces Svenska. Absent or null replaces nothing, as for every group of
   * a school that has none; the readers leave it out then.
   */
  replacesSubjectId?: string | null;
  /**
   * The class a half belongs to (Halvklasser), on halves only. Every other
   * teaching group keeps its members on its own rows and lessons
   * (replacing-groups.ts keptByOf); a half is the class's, and does not.
   */
  halfOfId?: string | null;
}

export interface PlannedRequirement extends TeachingPeriod {
  id: string;
  studentGroupId: string;
  subjectId: string;
  lessonsPerWeek: number;
  minutesPerLesson: number;
  /** Lektionslängder, longest first; empty or absent on a uniform row. */
  lessonLengths?: readonly number[];
}

export interface PlannedPupilInput {
  id: string;
  /** User.studentGroupId: the home class, possibly of another year, or none. */
  homeGroupId: string | null;
  /** StudentGroupMember rows; only TEACHING_GROUPs of this year count. */
  groupIds: string[];
}

export interface PlannedCoverageInput {
  year: YearBounds;
  /** The year's numbering (AcademicYears.gradeNumbering); absent is NIOARIG. */
  gradeNumbering?: GradeNumbering;
  closures: ClosedRange[];
  plans: PlannedPlan[];
  attachments: { gradeLevel: number; localTimplanId: string }[];
  subjects: PlannedSubject[];
  groups: PlannedGroup[];
  requirements: PlannedRequirement[];
  pupils: PlannedPupilInput[];
  /** False for a TEACHER's read: no pupil figure and no pupil verdict leaves. */
  includePupils: boolean;
  /**
   * The drill-down: every pupil of this class is listed with every line, not
   * only the lines of a finding of their own, so a pupil who is short because
   * the class is short can be read too. The other classes are listed as
   * before. Ignored without includePupils.
   */
  drillGroupId?: string | null;
  /**
   * Where `pupils` came from: absent for the rosters as every roster reader
   * reads them (projected-rosters.ts); 'ENROLLMENT' for a past year read from
   * the class history (timplan P4), whose rosters are that year's own.
   */
  rostersFrom?: 'ENROLLMENT';
}

export interface PlannedVerdict {
  code: PlannedVerdictCode;
  severity: 'notice' | 'warning';
  gradeLevel?: number;
  gradeLevels?: number[];
  localTimplanId?: string;
  studentGroupId?: string;
  studentGroupIds?: string[];
  subjectIds?: string[];
  alternativeCode?: string;
  pupilId?: string;
  params: Record<string, string | number>;
}

export interface PupilStats {
  min: number;
  median: number;
  max: number;
  /** Pupils of the class under the line's target. */
  below: number;
}

export interface PlannedLine {
  /** 'subject:<id>', 'alt:<code>' or 'national:<code>'. */
  key: string;
  alternativeCode: string | null;
  /**
   * The code a line of parts is keyed on (key 'national:<code>'): SL for the
   * parts of slöjd, NO for the children of NO the plan does not name (with the
   * group's own subject), BI for the subjects of a child the plan names; see
   * Lines in src/common/timplan-planned.ts. Absent on every other line, so a
   * line that is not one reads as it did before the kind existed.
   */
  nationalCode?: string;
  subjectIds: string[];
  targetMinutesPerWeek: number | null;
  plannedMinutesPerWeek: number;
  deltaMinutesPerWeek: number | null;
  targetHours: number | null;
  plannedHours: number;
  status: PlannedStatus;
  covered: boolean;
  /** Teaching groups holding pupils of this class that plan the line. */
  teachingGroupIds: string[];
  pupils?: PupilStats;
}

export interface PlannedCell {
  studentGroupId: string;
  subjectId: string;
  alternativeCode: string | null;
  /** The code of the national line the subject is a part of (see PlannedLine); absent otherwise. */
  nationalCode?: string;
  /** The subject's own entry for the årskurs; null when the plan has none. */
  targetMinutesPerWeek: number | null;
  plannedMinutesPerWeek: number;
  targetHours: number | null;
  plannedHours: number;
  requirementIds: string[];
  /** The line's status: an alternative's cells share it. */
  status: PlannedStatus;
}

export interface PlannedGroupSummary {
  studentGroupId: string;
  gradeLevel: number | null;
  localTimplanId: string | null;
  planStatus: 'DRAFT' | 'DECIDED' | null;
  plannedMinutesPerWeek: number;
  targetMinutesPerWeek: number;
  plannedHours: number;
  targetHours: number;
  linesWithTarget: number;
  linesCovered: number;
  pupilCount: number;
  lines: PlannedLine[];
}

export interface PupilSource {
  studentGroupId: string;
  subjectId: string;
  minutesPerWeek: number;
}

export interface PupilLine {
  key: string;
  alternativeCode: string | null;
  /** As on PlannedLine: set on a national line only. */
  nationalCode?: string;
  subjectIds: string[];
  targetMinutesPerWeek: number | null;
  plannedMinutesPerWeek: number;
  status: 'MET' | 'UNDER' | 'NO_TARGET';
  sources: PupilSource[];
  doublePlannedSubjectIds: string[];
  /**
   * An alternative line (SV_SVA, M2) whose DIFFERENT subjects reach the pupil
   * through two or more of their teaching groups — two språkval, or a
   * Svenska group and an SvA group; empty otherwise.
   */
  alternativeSubjectIds: string[];
}

export interface PlannedPupil {
  pupilId: string;
  homeGroupId: string;
  gradeLevel: number | null;
  lines: PupilLine[];
}

export interface PlannedCoverage {
  pupilLevel: boolean;
  groups: PlannedGroupSummary[];
  cells: PlannedCell[];
  /**
   * The drill-down: pupils with a finding of their OWN — below target where
   * their class is not already flagged, or double planned — each with just
   * those lines and where their minutes come from. With drillGroupId, every
   * pupil of that class, with every line.
   */
  pupils: PlannedPupil[] | null;
  pupilCount: number;
  pupilsBelowTarget: number | null;
  pupilsOutsideClasses: number;
  verdicts: PlannedVerdict[];
}

const VERDICT_ORDER: Record<PlannedVerdictCode, number> = {
  TIMPLAN_YEAR_GRADE_UNATTACHED: 0,
  TIMPLAN_ATTACHED_DRAFT: 1,
  TIMPLAN_ATTACHED_PLAN_EMPTY: 2,
  TIMPLAN_GROUP_UNPLANNED: 3,
  TIMPLAN_GROUP_UNDERPLANNED: 4,
  TIMPLAN_GROUP_OVERPLANNED: 5,
  TIMPLAN_PUPIL_UNDERPLANNED: 6,
  TIMPLAN_PUPIL_DOUBLE_PLANNED: 7,
};

/**
 * The highest årskurs a year can attach a plan to: AcademicYearTimplans'
 * CHECK (0..11 since 20261126090000: specialskolan's eleventh årskurs) and
 * the year PUT's DTO. Classes may go to 12 (StudentGroups allow it); above 11
 * there is nothing to attach, so no notice asks for it.
 */
export const TIMPLAN_MAX_ATTACHABLE_GRADE = 11;

/**
 * Whether a year's årskurs is one a plan can be asked for: F–10 in the
 * nine-year numbering (specialskolan's 10; 11 is no årskurs there), åk 1–11 in
 * the tioårig one, which has no förskoleklass — the year PUT refuses a plan
 * for its årskurs 0 (academic-year-timplans.service.ts).
 */
export function attachableGrade(grade: number, numbering: GradeNumbering): boolean {
  return numbering === 'TIOARIG' ? grade >= 1 && grade <= TIMPLAN_MAX_ATTACHABLE_GRADE : grade >= 0 && grade <= 10;
}

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a: string, b: string): number => a.localeCompare(b, 'sv');

/** Minutes → hours to the tenth. */
const hours = (minutes: number): number => Math.round(minutes / 6) / 10;

/**
 * The national code a subject's minutes roll up under: the ämnesgrupp its
 * code is a child of, else the code itself — P1's nationalCellOf `top`
 * (timplan-coverage.ts), the cell the statute states the hours of. Null for a
 * subject outside the national timplan. The web reads a line's parts by it too
 * (half-class-timplan.ts).
 */
export function nationalTopOf(subject: Pick<PlannedSubject, 'nationalCode' | 'parentCode'>): string | null {
  return subject.nationalCode === null ? null : (subject.parentCode ?? subject.nationalCode);
}

const subjectKey = (id: string): string => `subject:${id}`;
const altKey = (code: string): string => `alt:${code}`;
const nationalKey = (code: string): string => `national:${code}`;

/** What one requirement gives one årskurs, cached per (row, grade). */
interface Contribution {
  week: number;
  year: number;
  /** One lesson at the row's weight: the OVER threshold. */
  lesson: number;
}

/** A line being assembled for one class or one pupil. */
interface LineDraft {
  key: string;
  alternativeCode: string | null;
  nationalCode: string | null;
  subjectIds: Set<string>;
  target: number | null;
  week: number;
  year: number;
  smallestLesson: number;
}

/**
 * The row of `plan` the year's årskurs `grade` reads: the same årskull, in
 * the plan's numbering (8A of a TIOARIG year reads row 7 of a plan on SFS
 * 2023:945). Null for none; `grade` itself for a plan read in the year's own
 * numbering. Lager 3 (timplan-delivered.ts) reads its targets through this too.
 */
export function planRowOfInput(
  input: Pick<PlannedCoverageInput, 'gradeNumbering'>,
  plan: Pick<PlannedPlan, 'tioarig'>,
  grade: number,
): number | null {
  return plan.tioarig === undefined ? grade : planRowOf(plan.tioarig, input.gradeNumbering ?? 'NIOARIG', grade);
}

export function computePlannedCoverage(input: PlannedCoverageInput): PlannedCoverage {
  const { year, closures } = input;
  const subjects = new Map(
    input.subjects.filter((s) => s.countsTowardTimplan).map((s) => [s.id, s]),
  );
  const subjectOrder = (a: string, b: string): number =>
    byName(subjects.get(a)?.name ?? '', subjects.get(b)?.name ?? '') || byCode(a, b);
  const groupsById = new Map(input.groups.map((g) => [g.id, g]));
  const groupOrder = (a: string, b: string): number =>
    byName(groupsById.get(a)?.name ?? '', groupsById.get(b)?.name ?? '') || byCode(a, b);
  // Ersättande grupper: groupId -> the subject it replaces. Empty for a
  // school without one, and then no pupil's rows are filtered at all.
  const replaced = replacedSubjectOf(input.groups);
  const plans = new Map(input.plans.map((p) => [p.id, p]));
  const planOfGrade = new Map<number, PlannedPlan>();
  for (const row of input.attachments) {
    const plan = plans.get(row.localTimplanId);
    if (plan) planOfGrade.set(row.gradeLevel, plan);
  }

  // Targets per årskurs: subjectId → minutes, counted subjects only.
  const targetsByGrade = new Map<number, Map<string, number>>();
  const targetsOf = (grade: number | null): Map<string, number> | null => {
    if (grade === null) return null;
    const plan = planOfGrade.get(grade);
    if (!plan) return null;
    let targets = targetsByGrade.get(grade);
    if (!targets) {
      targets = new Map();
      const row = planRowOfInput(input, plan, grade);
      for (const entry of plan.entries) {
        if (entry.gradeLevel === row && subjects.has(entry.subjectId)) {
          targets.set(entry.subjectId, entry.minutesPerWeek);
        }
      }
      targetsByGrade.set(grade, targets);
    }
    return targets;
  };

  const yearWeeksByGrade = new Map<string, number>();
  const yearWeeks = (grade: number | null): number => {
    const key = String(grade);
    let weeks = yearWeeksByGrade.get(key);
    if (weeks === undefined) {
      weeks = teachingWeeks({}, year, closures, grade);
      yearWeeksByGrade.set(key, weeks);
    }
    return weeks;
  };

  // Most rows of a year share their window, and teachingWeeks walks the year day by day: one walk for each window and grade, not one for each row
  // (904 rows held the loop 0.2 s on every publication preview).
  const weeksByWindow = new Map<string, number>();
  const weeksOf = (row: PlannedRequirement, grade: number | null): number => {
    const key = `${row.recurrence}:${row.startDate}:${row.endDate}:${grade}`;
    let weeks = weeksByWindow.get(key);
    if (weeks === undefined) {
      weeks = teachingWeeks(row, year, closures, grade);
      weeksByWindow.set(key, weeks);
    }
    return weeks;
  };

  const contributions = new Map<string, Contribution>();
  const contributionOf = (row: PlannedRequirement, grade: number | null): Contribution => {
    const key = `${row.id}:${grade}`;
    let found = contributions.get(key);
    if (!found) {
      const span = grade === null ? null : { min: grade, max: grade };
      const weight = standardWeekWeight({ ...row, gradeSpan: span }, year, closures);
      // The row's lessons' minutes (1 × 80 + 1 × 40 is 120), and the OVER
      // threshold at its SHORTEST lesson: OVER means a whole lesson could go
      // and the target still be met, and the lesson that could go is the
      // shortest one. A uniform row reads lessonsPerWeek × minutesPerLesson
      // and minutesPerLesson, as before.
      const perWeek = weeklyMinutesOf(row);
      found = {
        week: perWeek * weight,
        year: perWeek * weeksOf(row, grade),
        lesson: shortestLessonOf(row) * weight,
      };
      contributions.set(key, found);
    }
    return found;
  };

  // The rows per group, counted subjects only, in input order.
  const rowsByGroup = new Map<string, PlannedRequirement[]>();
  for (const row of input.requirements) {
    if (!subjects.has(row.subjectId) || !groupsById.has(row.studentGroupId)) continue;
    const list = rowsByGroup.get(row.studentGroupId) ?? [];
    list.push(row);
    rowsByGroup.set(row.studentGroupId, list);
  }

  // Which line a subject is on. A line is the school's one national subject in
  // parts (SL on Slöjd, Textilslöjd and Trä- och metallslöjd) or one ämnesgrupp
  // in its children (NO on Biologi, Fysik and Kemi) when more than one counted
  // subject is keyed on the same code, and the alternatives are keyed first.
  // Which code a subject is keyed on depends on the årskurs's plan: a child of
  // an ämnesgrupp the plan NAMES (an entry of at least a minute on a subject
  // with its code) is keyed on its own code, as any subject is, and one it does
  // not name is keyed on the group's, with the group's own subject. Read from
  // the counted subjects of the school and the plan's entries, and not from
  // what a class has rows in, so a class and its pupils key the same line the
  // same way; the keys are per set of targets, which is per årskurs.
  interface LineKey {
    key: string;
    alternativeCode: string | null;
    nationalCode: string | null;
  }
  const isChild = (subject: PlannedSubject): boolean =>
    subject.nationalCode !== null && nationalTopOf(subject) !== subject.nationalCode;
  const keyers = new Map<Map<string, number> | null, (subjectId: string) => LineKey>();
  const keyerFor = (targets: Map<string, number> | null): ((subjectId: string) => LineKey) => {
    let keyer = keyers.get(targets);
    if (keyer) return keyer;
    const named = new Set<string>();
    for (const [subjectId, minutes] of targets ?? []) {
      const subject = subjects.get(subjectId);
      if (minutes > 0 && subject !== undefined && isChild(subject)) named.add(subject.nationalCode!);
    }
    const keyedOn = (subject: PlannedSubject): string | null =>
      isChild(subject) && named.has(subject.nationalCode!) ? subject.nationalCode : nationalTopOf(subject);
    const sharing = new Map<string, number>();
    for (const subject of subjects.values()) {
      const code = keyedOn(subject);
      if (code !== null) sharing.set(code, (sharing.get(code) ?? 0) + 1);
    }
    keyer = (subjectId) => {
      const subject = subjects.get(subjectId);
      const code = subject === undefined ? null : keyedOn(subject);
      if (code !== null && TIMPLAN_ALTERNATIVE_CODES.includes(code)) {
        return { key: altKey(code), alternativeCode: code, nationalCode: null };
      }
      return code !== null && (sharing.get(code) ?? 0) > 1
        ? { key: nationalKey(code), alternativeCode: null, nationalCode: code }
        : { key: subjectKey(subjectId), alternativeCode: null, nationalCode: null };
    };
    keyers.set(targets, keyer);
    return keyer;
  };

  /** Lines for one årskurs from its targets and the rows that reach it. */
  const buildLines = (
    targets: Map<string, number> | null,
    rows: PlannedRequirement[],
    grade: number | null,
  ): Map<string, LineDraft> => {
    const lines = new Map<string, LineDraft>();
    const keyOf = keyerFor(targets);
    const lineFor = (subjectId: string): LineDraft => {
      const { key, alternativeCode, nationalCode } = keyOf(subjectId);
      let line = lines.get(key);
      if (!line) {
        line = {
          key,
          alternativeCode,
          nationalCode,
          subjectIds: new Set(),
          target: null,
          week: 0,
          year: 0,
          smallestLesson: Infinity,
        };
        lines.set(key, line);
      }
      line.subjectIds.add(subjectId);
      return line;
    };
    for (const [subjectId, minutes] of targets ?? []) {
      const line = lineFor(subjectId);
      // The alternatives are read one OR the other, so the highest entry is
      // the line, the parts of a national subject are read together, so
      // theirs add up — an ämnesgrupp's entry and its children's too, as P1
      // sums its cell. A line of one subject is the same figure either way.
      line.target =
        line.alternativeCode !== null ? Math.max(line.target ?? 0, minutes) : (line.target ?? 0) + minutes;
    }
    for (const row of rows) {
      const share = contributionOf(row, grade);
      const line = lineFor(row.subjectId);
      line.week += share.week;
      line.year += share.year;
      if (share.lesson > 0) line.smallestLesson = Math.min(line.smallestLesson, share.lesson);
    }
    for (const [key, line] of lines) {
      if (!(line.target !== null && line.target > 0) && Math.round(line.week) === 0) lines.delete(key);
    }
    return lines;
  };

  const lineOrder = (a: LineDraft, b: LineDraft): number => {
    const first = (line: LineDraft) => [...line.subjectIds].sort(subjectOrder)[0] ?? '';
    return subjectOrder(first(a), first(b)) || byCode(a.key, b.key);
  };

  const classes = input.groups
    .filter((g) => g.kind === 'CLASS')
    .map((g) => g.id)
    .sort(groupOrder);
  const classIds = new Set(classes);

  // ---- Pupils, computed always: a class's coverage is its pupils'.
  const pupilsByClass = new Map<string, PlannedPupilInput[]>();
  let pupilsOutsideClasses = 0;
  for (const pupil of input.pupils) {
    if (pupil.homeGroupId === null || !classIds.has(pupil.homeGroupId)) {
      pupilsOutsideClasses += 1;
      continue;
    }
    const list = pupilsByClass.get(pupil.homeGroupId) ?? [];
    list.push(pupil);
    pupilsByClass.set(pupil.homeGroupId, list);
  }

  interface PupilResult {
    pupil: PlannedPupilInput;
    grade: number | null;
    /** The pupil's teaching groups of this year. */
    teachingGroupIds: string[];
    lines: Map<string, LineDraft>;
    perSource: Map<string, Map<string, number>>; // subjectId → groupId → week minutes
    /**
     * The lines whose class rows the rule took the pupil off (an SvA pupil's
     * SV_SVA line): the class's shortfall there is not theirs.
     */
    classTakenOff: Set<string>;
    /** The rows that reach the pupil: their groups', less those THE RULE takes them off. */
    rows: PlannedRequirement[];
  }
  const teachingGroupsOf = (pupil: PlannedPupilInput): string[] =>
    [...new Set(pupil.groupIds)].filter((id) => groupsById.get(id)?.kind === 'TEACHING_GROUP');

  const pupilResults = new Map<string, PupilResult[]>();
  const carriersByClass = new Map<string, Set<string>>();
  for (const classId of classes) {
    const grade = groupsById.get(classId)!.gradeLevel;
    const targets = targetsOf(grade);
    const results: PupilResult[] = [];
    const carriers = new Set<string>();
    const ordered = [...(pupilsByClass.get(classId) ?? [])].sort((a, b) => byCode(a.id, b.id));
    for (const pupil of ordered) {
      const own = teachingGroupsOf(pupil).sort(groupOrder);
      const groups = [classId, ...own];
      for (const id of own) carriers.add(id);
      const reaching = groups.flatMap((id) => rowsByGroup.get(id) ?? []);
      // THE RULE for a row: its one group is all it carries. A row the rule
      // takes the pupil off adds nothing to their line, their sources or the
      // double-planning check — SvA7's pupil has no class Svenska row at all.
      const replacements = replaced.size === 0 ? [] : replacementsOf(own, replaced);
      const rows =
        replacements.length === 0
          ? reaching
          : reaching.filter(
              (row) => {
                const keptBy = keptByOf(groupsById.get(row.studentGroupId));
                const scope = { subjectId: row.subjectId, groupIds: [row.studentGroupId], ...(keptBy ? { keptBy } : {}) };
                return !leavesLesson(replacements, scope, false, own);
              },
            );
      const perSource = new Map<string, Map<string, number>>();
      for (const row of rows) {
        const bySubject = perSource.get(row.subjectId) ?? new Map<string, number>();
        bySubject.set(
          row.studentGroupId,
          (bySubject.get(row.studentGroupId) ?? 0) + contributionOf(row, grade).week,
        );
        perSource.set(row.subjectId, bySubject);
      }
      const classTakenOff = new Set(
        rows.length === reaching.length
          ? []
          : reaching
              .filter((row) => row.studentGroupId === classId && !rows.includes(row))
              .map((row) => keyerFor(targets)(row.subjectId).key),
      );
      results.push({ pupil, grade, teachingGroupIds: own, lines: buildLines(targets, rows, grade), perSource, classTakenOff, rows });
    }
    pupilResults.set(classId, results);
    carriersByClass.set(classId, carriers);
  }

  const verdicts: PlannedVerdict[] = [];
  const nameOf = (subjectIds: Iterable<string>): string =>
    [...subjectIds]
      .sort(subjectOrder)
      .map((id) => subjects.get(id)?.name ?? id)
      .join(' / ');

  // ---- Grade-level notices.
  const classGrades = new Map<number, string[]>();
  for (const classId of classes) {
    const grade = groupsById.get(classId)!.gradeLevel;
    if (grade === null) continue;
    const list = classGrades.get(grade) ?? [];
    list.push(classId);
    classGrades.set(grade, list);
  }
  for (const grade of [...classGrades.keys()].sort((a, b) => a - b)) {
    if (grade > TIMPLAN_MAX_ATTACHABLE_GRADE) continue;
    const ids = classGrades.get(grade)!;
    const attached = planOfGrade.get(grade);
    if (attached) {
      // Attached to a plan that gives this årskurs no minutes at all — the
      // åk 7–9 plan chosen for åk 3 by mistake: every line would read
      // NO_TARGET and the class 0 of 0, which looks covered.
      if ([...targetsOf(grade)!.values()].some((minutes) => minutes > 0)) continue;
      verdicts.push({
        code: 'TIMPLAN_ATTACHED_PLAN_EMPTY',
        severity: 'notice',
        gradeLevel: grade,
        localTimplanId: attached.id,
        studentGroupIds: ids,
        params: {
          gradeLevel: grade,
          planName: attached.name,
          groupCount: ids.length,
          groupNames: ids.map((id) => groupsById.get(id)!.name).join(', '),
        },
      });
      continue;
    }
    // A plan is asked only of an årskurs the year can attach one to.
    if (!attachableGrade(grade, input.gradeNumbering ?? 'NIOARIG')) continue;
    verdicts.push({
      code: 'TIMPLAN_YEAR_GRADE_UNATTACHED',
      severity: 'notice',
      gradeLevel: grade,
      studentGroupIds: ids,
      params: {
        gradeLevel: grade,
        groupCount: ids.length,
        groupNames: ids.map((id) => groupsById.get(id)!.name).join(', '),
      },
    });
  }
  const draftGrades = new Map<string, number[]>();
  for (const [grade, plan] of planOfGrade) {
    if (plan.status !== 'DRAFT') continue;
    const list = draftGrades.get(plan.id) ?? [];
    list.push(grade);
    draftGrades.set(plan.id, list);
  }
  const draftIds = [...draftGrades.keys()].sort(
    (a, b) => byName(plans.get(a)!.name, plans.get(b)!.name) || byCode(a, b),
  );
  for (const planId of draftIds) {
    const grades = draftGrades.get(planId)!.sort((a, b) => a - b);
    verdicts.push({
      code: 'TIMPLAN_ATTACHED_DRAFT',
      severity: 'notice',
      localTimplanId: planId,
      gradeLevels: grades,
      params: { planName: plans.get(planId)!.name, gradeLevels: grades.join(', ') },
    });
  }

  // ---- Classes.
  const summaries: PlannedGroupSummary[] = [];
  const cells: PlannedCell[] = [];
  const flaggedClassLines = new Map<string, Set<string>>();
  for (const classId of classes) {
    const group = groupsById.get(classId)!;
    const grade = group.gradeLevel;
    const targets = targetsOf(grade);
    const plan = grade === null ? undefined : planOfGrade.get(grade);
    const rows = rowsByGroup.get(classId) ?? [];
    const drafts = [...buildLines(targets, rows, grade).values()].sort(lineOrder);
    const results = pupilResults.get(classId) ?? [];
    const carriers = carriersByClass.get(classId) ?? new Set<string>();
    const weeks = yearWeeks(grade);
    const flagged = new Set<string>();

    let totalWeek = 0;
    let totalYear = 0;
    let totalTarget = 0;
    let withTarget = 0;
    let covered = 0;
    const lines: PlannedLine[] = [];
    for (const draft of drafts) {
      const planned = Math.round(draft.week);
      const target = draft.target;
      const carriedBy = [...carriers]
        .filter((id) =>
          (rowsByGroup.get(id) ?? []).some((row) => keyerFor(targets)(row.subjectId).key === draft.key),
        )
        .sort(groupOrder);
      // Pupils of the class a carrying group reaches: the class stops being
      // the measure only when that is at least half of it.
      const reached =
        carriedBy.length === 0
          ? 0
          : results.filter((result) => result.teachingGroupIds.some((id) => carriedBy.includes(id)))
              .length;
      let status: PlannedStatus;
      if (target === null) status = 'NO_TARGET';
      else if (planned >= target) {
        const surplus = planned - target;
        status =
          surplus > 0 && (target === 0 || surplus >= Math.round(draft.smallestLesson)) ? 'OVER' : 'MET';
      } else if (reached > 0 && reached * 2 >= results.length) status = 'PUPILS';
      else status = planned === 0 ? 'UNPLANNED' : 'UNDER';

      const values = results.map((result) => Math.round(result.lines.get(draft.key)?.week ?? 0));
      const below = target === null ? 0 : values.filter((value) => value < target).length;
      const isCovered =
        target !== null && target > 0
          ? results.length > 0
            ? below === 0
            : planned >= target
          : false;
      if (target !== null && target > 0) {
        withTarget += 1;
        if (isCovered) covered += 1;
      }
      if (target !== null) totalTarget += target;

      const subjectIds = [...draft.subjectIds].sort(subjectOrder);
      const line: PlannedLine = {
        key: draft.key,
        alternativeCode: draft.alternativeCode,
        ...(draft.nationalCode !== null ? { nationalCode: draft.nationalCode } : {}),
        subjectIds,
        targetMinutesPerWeek: target,
        plannedMinutesPerWeek: planned,
        deltaMinutesPerWeek: target === null ? null : planned - target,
        targetHours: target === null ? null : hours(target * weeks),
        plannedHours: hours(draft.year),
        status,
        covered: isCovered,
        teachingGroupIds: carriedBy,
      };
      if (input.includePupils && results.length > 0) {
        const sorted = [...values].sort((a, b) => a - b);
        const middle = sorted.length >> 1;
        line.pupils = {
          min: sorted[0]!,
          median:
            sorted.length % 2 === 1
              ? sorted[middle]!
              : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2),
          max: sorted[sorted.length - 1]!,
          below,
        };
      }
      lines.push(line);

      const where = {
        studentGroupId: classId,
        subjectIds,
        ...(draft.alternativeCode ? { alternativeCode: draft.alternativeCode } : {}),
      };
      const named = {
        groupName: group.name,
        gradeLevel: grade ?? '',
        subjectName: nameOf(subjectIds),
        targetMinutesPerWeek: target ?? 0,
        plannedMinutesPerWeek: planned,
      };
      if (status === 'UNPLANNED' || status === 'UNDER') {
        flagged.add(draft.key);
        verdicts.push({
          code: status === 'UNPLANNED' ? 'TIMPLAN_GROUP_UNPLANNED' : 'TIMPLAN_GROUP_UNDERPLANNED',
          severity: 'warning',
          ...where,
          params: { ...named, deficitMinutesPerWeek: (target ?? 0) - planned },
        });
      } else if (status === 'OVER') {
        verdicts.push({
          code: 'TIMPLAN_GROUP_OVERPLANNED',
          severity: 'notice',
          ...where,
          params: { ...named, surplusMinutesPerWeek: planned - (target ?? 0) },
        });
      }

      // The matrix cells: one per subject of the line.
      for (const subjectId of subjectIds) {
        const own = rows.filter((row) => row.subjectId === subjectId);
        const week = own.reduce((sum, row) => sum + contributionOf(row, grade).week, 0);
        const yearMinutes = own.reduce((sum, row) => sum + contributionOf(row, grade).year, 0);
        const ownTarget = targets?.get(subjectId) ?? null;
        cells.push({
          studentGroupId: classId,
          subjectId,
          alternativeCode: draft.alternativeCode,
          ...(draft.nationalCode !== null ? { nationalCode: draft.nationalCode } : {}),
          targetMinutesPerWeek: ownTarget,
          plannedMinutesPerWeek: Math.round(week),
          targetHours: ownTarget === null ? null : hours(ownTarget * weeks),
          plannedHours: hours(yearMinutes),
          requirementIds: own.map((row) => row.id),
          status,
        });
      }
    }
    for (const row of rows) {
      const share = contributionOf(row, grade);
      totalWeek += share.week;
      totalYear += share.year;
    }
    flaggedClassLines.set(classId, flagged);
    summaries.push({
      studentGroupId: classId,
      gradeLevel: grade,
      localTimplanId: plan?.id ?? null,
      planStatus: plan?.status ?? null,
      plannedMinutesPerWeek: Math.round(totalWeek),
      targetMinutesPerWeek: totalTarget,
      plannedHours: hours(totalYear),
      targetHours: hours(totalTarget * weeks),
      linesWithTarget: withTarget,
      linesCovered: covered,
      pupilCount: results.length,
      lines,
    });
  }

  // ---- Pupils: the list and their verdicts.
  const listed: PlannedPupil[] = [];
  let pupilsBelow = 0;
  const drill = input.includePupils ? (input.drillGroupId ?? null) : null;
  for (const classId of classes) {
    const drilled = drill === classId;
    const group = groupsById.get(classId)!;
    const flagged = flaggedClassLines.get(classId)!;
    // The one shape in which a subject reaching a pupil from the home class
    // and from one of its halves is a single planning: Dela i halvklass
    // swapping two subjects (term-halves.service.ts). The split takes 6A's
    // hemkunskap post off the class and leaves its slöjd, so 6A:1 reads
    // hemkunskap in the autumn and slöjd in the spring on top of 6A's slöjd,
    // 6A:2 the other way round, and the line sums both against the target.
    // A kept row x (the half's one row in a subject the class has) and a
    // partner y (its row in a subject the class has none of: the one the
    // split took off the class) make the swap when
    //   1. y's period does not meet x's — both are then dated, since a row
    //      without dates meets every period;
    //   2. another half of the class mirrors them: a row in x's subject whose
    //      period meets y's, and one in y's subject whose period meets x's
    //      (the half itself cannot, by 1);
    //   3. x and y have the same lessons and weeks, as the swap's four posts
    //      do (one week for the halves; TB409 within each period's block).
    // And 4, x is exempt only when every way of giving the half's kept rows
    // partners of their own gives x one: x is in every maximum matching of
    // kept rows to partners, so its rivals (the half's other kept rows) match
    // fewer without it than with it. Two swaps on
    // the same halves in one week (hemkunskap for slöjd, bild for teknik, the
    // dialog's proposal for both) give each kept subject a partner: both are
    // exempt. Teknik split in turn in the swap's very week beside the class's
    // teknik put back gives two kept subjects one partner, and nothing tells
    // which the split swapped: neither is. The kept rows are the pupil's own
    // (an SvA pupil's svenska, which SvA6 replaces, is not one of theirs); the
    // partners and the mirror are the halves' rows as planned.
    // Anything else stays double planned, whatever the sum: the class's post
    // put back after a split, a half's dated post with no swap beside it, a
    // second post of the half in the subject, a split in another subject
    // (slöjd in turn) beside one in this subject, a teaching group of the
    // same shape, another class's half, two halves at once. Periods are
    // compared by their dates, a missing one the year's open end.
    const classSubjects = new Set((rowsByGroup.get(classId) ?? []).map((row) => row.subjectId));
    const classHalves = input.groups.filter((candidate) => candidate.halfOfId === classId).map((half) => half.id);
    const rowsIn = (groupId: string, subjectId: string): PlannedRequirement[] =>
      (rowsByGroup.get(groupId) ?? []).filter((row) => row.subjectId === subjectId);
    const meets = (a: PlannedRequirement, b: PlannedRequirement): boolean =>
      (a.startDate ?? '0000-01-01') <= (b.endDate ?? '9999-12-31') &&
      (b.startDate ?? '0000-01-01') <= (a.endDate ?? '9999-12-31');
    const sameWeek = (a: PlannedRequirement, b: PlannedRequirement): boolean =>
      lessonMinutesOf(a).join() === lessonMinutesOf(b).join() &&
      (a.recurrence ?? 'ALL_WEEKS') === (b.recurrence ?? 'ALL_WEEKS');
    // Conditions 1 to 3: a kept row and a partner as a swap's two posts.
    const swapped = (x: PlannedRequirement, y: PlannedRequirement): boolean =>
      !meets(x, y) &&
      sameWeek(x, y) &&
      classHalves.some(
        (other) =>
          rowsIn(other, x.subjectId).some((row) => meets(row, y)) &&
          rowsIn(other, y.subjectId).some((row) => meets(row, x)),
      );
    // The swap graph is the class's, not the pupil's: a kept row's partners
    // (rows of its half in a subject the class has none of, as planned) are
    // found once.
    const partnersOf = new Map<PlannedRequirement, PlannedRequirement[]>();
    const edgesOf = (row: PlannedRequirement): PlannedRequirement[] => {
      let found = partnersOf.get(row);
      if (found === undefined) {
        found = (rowsByGroup.get(row.studentGroupId) ?? []).filter(
          (partner) => !classSubjects.has(partner.subjectId) && swapped(row, partner),
        );
        partnersOf.set(row, found);
      }
      return found;
    };
    // How many of `kept` can each have a partner of their own (augmenting
    // paths; a half has a handful of rows).
    const matched = (kept: readonly PlannedRequirement[]): number => {
      const holderOf = new Map<PlannedRequirement, PlannedRequirement>();
      const place = (row: PlannedRequirement, tried: Set<PlannedRequirement>): boolean => {
        for (const partner of edgesOf(row)) {
          if (tried.has(partner)) continue;
          tried.add(partner);
          const holder = holderOf.get(partner);
          if (holder === undefined || place(holder, tried)) {
            holderOf.set(partner, row);
            return true;
          }
        }
        return false;
      };
      let count = 0;
      for (const row of kept) if (place(row, new Set())) count += 1;
      return count;
    };
    const classAndItsHalf = (
      groupIds: readonly string[],
      subjectId: string,
      pupilRows: readonly PlannedRequirement[],
    ): boolean => {
      if (groupIds.length !== 2 || !groupIds.includes(classId)) return false;
      const half = groupIds.find((id) => id !== classId)!;
      if (groupsById.get(half)?.halfOfId !== classId) return false;
      const own = rowsIn(half, subjectId);
      if (own.length !== 1) return false;
      const x = own[0]!;
      const rivals = pupilRows.filter((row) => row !== x && row.studentGroupId === half && classSubjects.has(row.subjectId));
      return matched([x, ...rivals]) > matched(rivals);
    };
    for (const result of pupilResults.get(classId) ?? []) {
      let isBelow = false;
      const lines: PupilLine[] = [];
      for (const draft of [...result.lines.values()].sort(lineOrder)) {
        const planned = Math.round(draft.week);
        const target = draft.target;
        const status: PupilLine['status'] =
          target === null ? 'NO_TARGET' : planned < target ? 'UNDER' : 'MET';
        const subjectIds = [...draft.subjectIds].sort(subjectOrder);
        const sources: PupilSource[] = [];
        const doubles: string[] = [];
        for (const subjectId of subjectIds) {
          const bySource = result.perSource.get(subjectId);
          if (!bySource) continue;
          const groupIds = [...bySource.keys()].sort(groupOrder);
          for (const groupId of groupIds) {
            sources.push({
              studentGroupId: groupId,
              subjectId,
              minutesPerWeek: Math.round(bySource.get(groupId)!),
            });
          }
          if (groupIds.length > 1 && !classAndItsHalf(groupIds, subjectId, result.rows)) {
            doubles.push(subjectId);
            verdicts.push({
              code: 'TIMPLAN_PUPIL_DOUBLE_PLANNED',
              severity: 'warning',
              pupilId: result.pupil.id,
              studentGroupId: classId,
              studentGroupIds: groupIds,
              subjectIds: [subjectId],
              params: {
                groupName: group.name,
                subjectName: nameOf([subjectId]),
                groupNames: groupIds.map((id) => groupsById.get(id)!.name).join(', '),
                plannedMinutesPerWeek: Math.round(
                  groupIds.reduce((sum, id) => sum + bySource.get(id)!, 0),
                ),
              },
            });
          }
        }
        // An alternative is read INSTEAD of its partner: two of its subjects
        // from the pupil's teaching groups (Spanska 8 and Tyska 8 on one
        // roster) is a roster to check, not a pupil comfortably on target.
        // The home class's rows are left out: a class Svenska with an
        // SvA-grupp on top is the support model the plan allows ("Svenska 200
        // + SvA-grupp 60") — an SvA group that does not replace Svenska. One
        // that does is read instead of the class's Svenska, whose rows the
        // rule above already kept from this pupil, so they are not here to
        // leave out. A class planning two alternatives is the class's own
        // OVER.
        const alternatives: string[] = [];
        if (draft.alternativeCode !== null) {
          const fromGroups = new Map<string, string[]>();
          for (const subjectId of subjectIds) {
            const groupIds = [...(result.perSource.get(subjectId)?.entries() ?? [])]
              .filter(([groupId, minutes]) => groupId !== classId && Math.round(minutes) > 0)
              .map(([groupId]) => groupId);
            if (groupIds.length > 0) fromGroups.set(subjectId, groupIds);
          }
          if (fromGroups.size > 1) {
            alternatives.push(...fromGroups.keys());
            const groupIds = [...new Set([...fromGroups.values()].flat())].sort(groupOrder);
            verdicts.push({
              code: 'TIMPLAN_PUPIL_DOUBLE_PLANNED',
              severity: 'warning',
              pupilId: result.pupil.id,
              studentGroupId: classId,
              studentGroupIds: groupIds,
              subjectIds: alternatives,
              alternativeCode: draft.alternativeCode,
              params: {
                groupName: group.name,
                subjectName: nameOf(alternatives),
                groupNames: groupIds.map((id) => groupsById.get(id)!.name).join(', '),
                plannedMinutesPerWeek: planned,
              },
            });
          }
        }
        // Short because the class is short: the class verdict and its pupil
        // statistics say it, and the line is not repeated per pupil — unless
        // a replacing group took the pupil off the class's rows on this line
        // (SvA7 instead of 7A's svenska): then the shortfall is the pupil's
        // own, and fixing the class would not fix it.
        const ownFinding = status === 'UNDER' && (!flagged.has(draft.key) || result.classTakenOff.has(draft.key));
        if (status === 'UNDER') {
          isBelow = true;
          if (ownFinding) {
            verdicts.push({
              code: 'TIMPLAN_PUPIL_UNDERPLANNED',
              severity: 'warning',
              pupilId: result.pupil.id,
              studentGroupId: classId,
              subjectIds,
              ...(draft.alternativeCode ? { alternativeCode: draft.alternativeCode } : {}),
              params: {
                groupName: group.name,
                gradeLevel: result.grade ?? '',
                subjectName: nameOf(subjectIds),
                targetMinutesPerWeek: target!,
                plannedMinutesPerWeek: planned,
                deficitMinutesPerWeek: target! - planned,
              },
            });
          }
        }
        if (!ownFinding && doubles.length === 0 && alternatives.length === 0 && !drilled) continue;
        lines.push({
          key: draft.key,
          alternativeCode: draft.alternativeCode,
          ...(draft.nationalCode !== null ? { nationalCode: draft.nationalCode } : {}),
          subjectIds,
          targetMinutesPerWeek: target,
          plannedMinutesPerWeek: planned,
          status,
          sources,
          doublePlannedSubjectIds: doubles,
          alternativeSubjectIds: alternatives,
        });
      }
      if (isBelow) pupilsBelow += 1;
      if (lines.length > 0 || drilled) {
        listed.push({ pupilId: result.pupil.id, homeGroupId: classId, gradeLevel: result.grade, lines });
      }
    }
  }

  verdicts.sort((a, b) => VERDICT_ORDER[a.code] - VERDICT_ORDER[b.code]);
  const pupilCount = [...pupilResults.values()].reduce((sum, list) => sum + list.length, 0);
  return {
    pupilLevel: input.includePupils,
    groups: summaries,
    cells,
    pupils: input.includePupils ? listed : null,
    pupilCount,
    pupilsBelowTarget: input.includePupils ? pupilsBelow : null,
    pupilsOutsideClasses,
    verdicts: input.includePupils
      ? verdicts
      : verdicts.filter((verdict) => verdict.pupilId === undefined),
  };
}
