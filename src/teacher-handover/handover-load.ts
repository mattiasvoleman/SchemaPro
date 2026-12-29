import type { YearDays } from '../calendar/lesson-weeks';
import { breakCoversGroup, breakDaysOf, type PublishBreak } from '../calendar/publish-days';
import { scopeOfTeacher, type ScopeVersion } from '../staffing/assignment-scope';
import { changesDuringYear } from '../staffing/employment-periods';
import {
  overScopeFinding,
  overTargetFinding,
  overTargetFindingByStretch,
  qualificationFinding,
  scopeModeOf,
  type CheckPolicy,
  type StaffingFinding,
  type StaffingRole,
} from '../staffing/staffing-checks';
import { chargedShift, withSupervision, type KindedDuty, type LoadShift } from '../supervision/supervision-load';
import {
  countedMinutesByTeacher,
  DEFAULT_LOAD_POLICY,
  loadStatus,
  stretchLoads,
  targetMinutesPerWeek,
  worstStretchStatus,
  yearTargetMinutesPerWeek,
  type LoadInput,
  type LoadRequirement,
  type LoadStatus,
} from '../staffing/teacher-load';
import { splitAtHandovers } from './handover-history';
import { dayBefore, datedAction, handoverPost, postRoles, type PostRole } from './handover-plan';

/*
 * WHAT THE TJÄNSTEFÖRDELNING SAYS OF THE SUCCESSOR AFTER THE HANDOVER, twice (V2, beslut A: a post has one teacher without a date, so the whole year's planned time stands on the successor):
 *
 *   - `year`: the läsår as the tjänstefördelning reads it once the posts are changed, the figure a plain change of teacher on the posts would be judged by today;
 *   - `fromDate`: the same läsår from the date, the figure the handover itself should be judged by. A successor who has a period for the autumn is not over for carrying the spring's posts in it.
 *
 * Nothing here is a rule of its own: the questions are staffing-checks.ts's, asked of the year and of the year from the date.
 */

export interface HandoverDutyRow extends KindedDuty {
  id: string;
}

export interface HandoverShiftRow extends LoadShift {
  id: string;
}

export interface HandoverLoadArgs {
  /** The year as read, before anything changes. */
  input: LoadInput;
  fromId: string;
  toId: string;
  /** The posts that change hands. */
  requirementIds: ReadonlySet<string>;
  /** The year's uppdrag and rastvaktspass of BOTH teachers, as stored, and the ids of the ones that change hands. */
  duties: readonly HandoverDutyRow[];
  dutyIds: ReadonlySet<string>;
  shifts: readonly HandoverShiftRow[];
  shiftIds: ReadonlySet<string>;
  /** The school's date a deactivated teacher of the two was deactivated: their pass is charged until the day before (supervision-load.ts chargedShift). */
  inactiveFrom: ReadonlyMap<string, string>;
  /** The date, clamped to the year's first day. */
  fromDate: string;
}

/** A dated row of the leaving teacher as the handover leaves it: kept, the successor's, or ended the day before with a copy of the successor's from the date. */
function handedOver<T extends { id: string; userId: string; validFrom?: string | null; validTo?: string | null }>(
  rows: readonly T[],
  chosen: ReadonlySet<string>,
  args: { fromId: string; toId: string; fromDate: string; yearStart: string },
): T[] {
  return rows.flatMap((row): T[] => {
    if (row.userId !== args.fromId || !chosen.has(row.id)) return [row];
    const action = datedAction(row.validFrom ?? null, row.validTo ?? null, args.fromDate, args.yearStart);
    if (action === 'ENDED') return [row];
    if (action === 'MOVE') return [{ ...row, userId: args.toId }];
    return [
      { ...row, validTo: dayBefore(args.fromDate) },
      { ...row, userId: args.toId, validFrom: args.fromDate },
    ];
  });
}

/** The year once the chosen posts, uppdrag and passes are the successor's. */
export function handoverInput(args: HandoverLoadArgs): LoadInput {
  const { input, fromId, toId, fromDate } = args;
  const requirements = input.requirements.map((row) => (args.requirementIds.has(row.id) ? handoverPost(row, fromId, toId) : row));
  const dated = { fromId, toId, fromDate, yearStart: input.year.startDate };
  const duties = handedOver(args.duties, args.dutyIds, dated).map(({ id: _id, ...duty }): KindedDuty => duty);
  const shifts = handedOver(args.shifts, args.shiftIds, dated).flatMap(({ id: _id, ...shift }) => {
    const charged = chargedShift(shift, args.inactiveFrom.get(shift.userId) ?? null, input.year);
    return charged === null ? [] : [charged];
  });
  // Both teachers' uppdrag and passes are built again, by the rule that reads them; everybody else's stand as they were read.
  const others = input.duties.filter((duty) => duty.userId !== fromId && duty.userId !== toId);
  return { ...input, requirements, duties: [...others, ...withSupervision(duties, shifts, input.year)] };
}

/** The year of `input` from the date: what the standardvecka, the stretches and a behörighet's window are read in. */
export const fromDateInput = (input: LoadInput, fromDate: string): LoadInput => ({ ...input, year: { ...input.year, startDate: fromDate } });

/**
 * The whole year as the handover really leaves it: a row that changes hands is the old one up to the day before the date and the new one from it. Split by the
 * function the report splits with (splitAtHandovers), so that this is what the report says once the handover is written: the same Monday, and a part of a post
 * that runs the whole year weighed as its share of the post.
 */
export function splitYearInput(before: LoadInput, after: LoadInput, requirementIds: ReadonlySet<string>, fromDate: string): LoadInput {
  const changed = new Map(after.requirements.filter((row) => requirementIds.has(row.id)).map((row) => [row.id, row]));
  const past: LoadRequirement[] = [];
  const requirements = before.requirements.map((row): LoadRequirement => {
    const next = changed.get(row.id);
    if (!next) return row;
    const split = splitAtHandovers(next, [
      {
        requirementId: row.id,
        fromDate,
        // Only the history's readers of lessons ask who it went between; the split reads what the post was before.
        fromTeacherId: row.teacherId,
        toTeacherId: next.teacherId,
        beforeTeacherId: row.teacherId,
        beforeCoTeacherId: row.coTeacherId,
        beforeShares: row.shares ?? [],
      },
    ]);
    past.push(...split.past);
    return split.current;
  });
  // Where readLoadInput puts them: the posts as they are, and beside them the earlier versions.
  return { ...after, year: before.year, requirements, pastRequirements: [...(after.pastRequirements ?? []), ...past] };
}

export interface LoadFigure {
  /** The counted minutes a week. */
  minutes: number;
  /** Null when the teacher has no tjänst or the school states no full-time figure. */
  target: number | null;
  status: LoadStatus;
}

/**
 * One teacher's figure over `input`'s year. A post that changes during the year answers for its worst stretch: the one furthest over its own target. A reader who may not see how the post
 * changes (hr-visibility.ts) gets what the matrix's row gives them: the standardvecka, the year's weighted target and the worst stretch's verdict.
 */
export function loadFigureOf(input: LoadInput, userId: string, showsPeriods: boolean): LoadFigure {
  const policy = input.policy ?? DEFAULT_LOAD_POLICY;
  const tolerance = policy.overAllocationTolerancePercent;
  const employment = input.employments.find((row) => row.userId === userId) ?? null;
  const counted = countedMinutesByTeacher(input).get(userId) ?? 0;
  if (employment === null || !changesDuringYear(employment, input.year)) {
    const target = targetMinutesPerWeek(employment, policy);
    return { minutes: Math.round(counted), target, status: loadStatus(counted, target, tolerance) };
  }
  const stretches = stretchLoads(input, employment);
  if (!showsPeriods) {
    const target = yearTargetMinutesPerWeek({ ...input, policy }, employment);
    return {
      minutes: Math.round(counted),
      target: target === null ? null : Math.round(target),
      status: worstStretchStatus(stretches, tolerance) ?? loadStatus(counted, target, tolerance),
    };
  }
  const excess = (stretch: (typeof stretches)[number]): number => (stretch.target === null ? Number.NEGATIVE_INFINITY : stretch.counted - stretch.target);
  const worst = stretches.filter((stretch) => stretch.weeks > 0).reduce<(typeof stretches)[number] | null>((known, stretch) => (known === null || excess(stretch) > excess(known) ? stretch : known), null);
  if (worst === null) return { minutes: Math.round(counted), target: null, status: 'NO_TARGET' };
  return { minutes: Math.round(worst.counted), target: worst.target === null ? null : Math.round(worst.target), status: loadStatus(worst.counted, worst.target, tolerance) };
}

/** A finding about a post of the handover (behörighet) or about the successor's load, as the write would give it. */
export interface HandoverFinding extends StaffingFinding {
  /** The posts it is about: the one row for behörighet, every row the successor gains for load and scope. */
  requirementIds: string[];
}

/**
 * The questions of a write that put the successor on `after`'s rows, over the year `after` holds (give both inputs the same year: the whole one, or the one from the date). The
 * behörighet of each row the successor gains a part of, then the load and the ordinance's span, once, each only when it grew.
 */
export function judgeHandover(args: {
  before: LoadInput;
  after: LoadInput;
  toId: string;
  requirementIds: ReadonlySet<string>;
  policy: CheckPolicy;
  scopeVersions?: readonly ScopeVersion[];
  /**
   * The inputs the ordinance's span is judged on. The span is a limit on the YEAR's hours, so it cannot be asked of a year cut short at the date: what the successor has before the date
   * would be gone from the sum. Absent: `before` and `after`.
   */
  scopeYear?: { before: LoadInput; after: LoadInput };
}): HandoverFinding[] {
  const { before, after, toId, policy } = args;
  const findings: HandoverFinding[] = [];
  const beforeById = new Map(before.requirements.map((row) => [row.id, row]));
  const gained: string[] = [];
  const rows = after.requirements.filter((row) => args.requirementIds.has(row.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const row of rows) {
    const had = rolesOn(beforeById.get(row.id), toId);
    const added = rolesOn(row, toId).filter((role) => !had.includes(role));
    if (added.length === 0) continue;
    gained.push(row.id);
    // One behörighet question for the row, in the largest role: a lead or a share of it, else the co-teacher.
    const role: StaffingRole = added.includes('LEAD') || added.includes('SHARE') ? 'TEACHER' : 'CO_TEACHER';
    const finding = qualificationFinding({
      policy,
      qualifications: after.qualifications,
      userId: toId,
      role,
      subject: { id: row.subjectId, name: row.subjectName },
      span: row.gradeSpan,
      window: after.year,
    });
    if (finding) findings.push({ ...finding, requirementIds: [row.id] });
  }
  if (gained.length === 0) return findings;

  const employment = after.employments.find((row) => row.userId === toId) ?? null;
  if (policy.overAllocationMode !== 'OFF') {
    const load =
      employment !== null && changesDuringYear(employment, after.year)
        ? overTargetFindingByStretch({ policy, employment, userId: toId, role: 'TEACHER', before: stretchLoads(before, employment), after: stretchLoads(after, employment) })
        : overTargetFinding({
            policy,
            employment,
            userId: toId,
            role: 'TEACHER',
            before: countedMinutesByTeacher(before).get(toId) ?? 0,
            after: countedMinutesByTeacher(after).get(toId) ?? 0,
          });
    if (load) findings.push({ ...load, requirementIds: gained });
  }
  if (args.scopeVersions && scopeModeOf(policy) !== 'OFF') {
    const scope = overScopeFinding({
      policy,
      userId: toId,
      role: 'TEACHER',
      before: scopeOfTeacher(args.scopeYear?.before ?? before, args.scopeVersions, toId),
      after: scopeOfTeacher(args.scopeYear?.after ?? after, args.scopeVersions, toId),
    });
    if (scope) findings.push({ ...scope, requirementIds: gained });
  }
  return findings;
}

const rolesOn = (row: LoadRequirement | undefined, userId: string): PostRole[] => (row ? postRoles(row, userId) : []);

/** The mapping of the two teachers' stored uppdrag and passes to what the load is judged from: the write and Pröva read the same columns. */
export const handoverDutyRow = (duty: {
  id: string;
  userId: string;
  kind: KindedDuty['kind'];
  minutesPerWeek: number;
  countsAsTeaching: boolean;
  validFrom: Date | null;
  validTo: Date | null;
}): HandoverDutyRow => ({
  id: duty.id,
  userId: duty.userId,
  kind: duty.kind,
  minutesPerWeek: duty.minutesPerWeek,
  countsAsTeaching: duty.countsAsTeaching,
  validFrom: duty.validFrom === null ? null : duty.validFrom.toISOString().slice(0, 10),
  validTo: duty.validTo === null ? null : duty.validTo.toISOString().slice(0, 10),
});

export const handoverShiftRow = (shift: {
  id: string;
  userId: string;
  startTime: Date;
  endTime: Date;
  validFrom: Date | null;
  validTo: Date | null;
  area: { countsAsTeaching: boolean };
}): HandoverShiftRow => ({
  id: shift.id,
  userId: shift.userId,
  start: shift.startTime.getUTCHours() * 60 + shift.startTime.getUTCMinutes(),
  end: shift.endTime.getUTCHours() * 60 + shift.endTime.getUTCMinutes(),
  validFrom: shift.validFrom === null ? null : shift.validFrom.toISOString().slice(0, 10),
  validTo: shift.validTo === null ? null : shift.validTo.toISOString().slice(0, 10),
  countsAsTeaching: shift.area.countsAsTeaching,
});

export interface PostsJudgement {
  /** The year once the chosen are the successor's. */
  after: LoadInput;
  /** What a change of teacher on the posts is told over the whole year. */
  yearFindings: HandoverFinding[];
  /** The same questions over the year from the date: what the handover is judged by. */
  fromDateFindings: HandoverFinding[];
}

/**
 * The behörighet, the tjänst and the ordinance's span of a handover of posts, as Pröva says them and the write refuses them: the same function, so that what Pröva says goes
 * is what is written. Without HR-läs (`showsPeriods` false) the load is the year's as a handover on its first day would leave it: a figure that moved with the date would move
 * a verdict where one of the tjänst's periods ends, and say when that is.
 */
export function judgePostsOfHandover(
  args: Omit<HandoverLoadArgs, 'dutyIds' | 'shiftIds'> & {
    dutyIds: ReadonlySet<string>;
    shiftIds: ReadonlySet<string>;
    yearStart: string;
    policy: CheckPolicy;
    scopeVersions?: readonly ScopeVersion[];
    showsPeriods: boolean;
  },
): PostsJudgement {
  const { input, fromDate, yearStart, showsPeriods, toId, requirementIds, policy, scopeVersions } = args;
  // What is over before the date changes hands to nobody and is not counted: its end is a date the reader sees, so leaving it out says nothing a choice by id would not. An
  // uppdrag and a pass are judged by their end date alone: a pass with no weekday left before the year ends is still counted, as that would otherwise move the figure in the
  // year's last week.
  const stillOn = (end: string | null | undefined): boolean => !end || end >= fromDate;
  const after = handoverInput(
    showsPeriods
      ? args
      : {
          ...args,
          dutyIds: new Set(args.duties.filter((duty) => args.dutyIds.has(duty.id) && stillOn(duty.validTo)).map((duty) => duty.id)),
          shiftIds: new Set(args.shifts.filter((shift) => args.shiftIds.has(shift.id) && stillOn(shift.validTo)).map((shift) => shift.id)),
          fromDate: yearStart,
        },
  );
  const scoped = { toId, requirementIds, policy, ...(scopeVersions ? { scopeVersions } : {}) };
  const notQualified = (finding: { code: string }): boolean => finding.code.startsWith('STAFF_TEACHER_NOT_QUALIFIED');
  const yearFindings = judgeHandover({ before: input, after, ...scoped });
  const judged = judgeHandover({
    before: fromDateInput(input, fromDate),
    after: fromDateInput(after, fromDate),
    ...scoped,
    scopeYear: { before: input, after: splitYearInput(input, after, requirementIds, fromDate) },
  });
  // A reader who may not see the post's percentages gets load and span from the whole year: where a verdict appears as the date moves says the percentage (and when a period ends).
  const fromDateFindings = showsPeriods ? judged : [...judged.filter(notQualified), ...yearFindings.filter((finding) => !notQualified(finding))];
  return { after, yearFindings, fromDateFindings };
}

/** The year's school days as a class of each grade sees them: the lov that cover it closed. One object per grade, made when first asked. */
export function yearDaysReader(breaks: readonly PublishBreak[], startDate: string, endDate: string): (grade: number | null) => YearDays {
  const byGrade = new Map<number | null, YearDays>();
  return (grade) => {
    let days = byGrade.get(grade);
    if (!days) {
      const covering = breaks.filter((entry) => breakCoversGroup(entry, grade));
      days = { startDate, endDate, closed: new Set(breakDaysOf(covering, startDate, endDate).keys()) };
      byGrade.set(grade, days);
    }
    return days;
  };
}
