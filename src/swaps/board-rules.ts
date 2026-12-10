import type { PrismaClient } from '@prisma/client';
import { toNioarigSpan, type GradeNumbering } from '../common/grade-numbering';
import { gradeSpanOf, loadRosters } from '../optimization/room-eligibility';
import { constraintsOfYear } from '../staffing/duty-slot-year';
import type { RosterBasis } from '../year-rollover/projected-rosters';
import { sittingHoldsDay, sittingMeetsWindow, windowKeysOf, type SittingWindow } from '../common/lunch-window';
import { frameWindow, type GapSpan } from './swap-gaps';
import type { SwapConstraint, SwapFrame, SwapSitting } from './swap-snapshot';
import type { SwapSlot } from './swap-types';

/*
 * THE BOARD'S HARD RULES, ONE JUDGE.
 *
 * Three hard rules are not part of the clash rule (MasterLessonsService.
 * findConflicts: teacher, room, class and pupils, availability) but are held
 * all the same, because the grid paints them red and the generator keeps them:
 *
 *   FRAME       the stage's ramtid (lib/frame-times.ts, the engine's frames.py):
 *               a lesson of any of its groups outside the stage's day
 *   LUNCH       the class's meal: a lesson on top of the group's sitting
 *   GRADE_RULE  a weekly row that closes the hour to whole årskurser
 *
 * G1's swap search (SwapContext) is the first to judge a landing by them; the
 * klasslärare's schedule (G5) is the second, for a lesson of the weekly
 * template and for one date. This file is the single place that says what a
 * breach is. Both build the same BoardFacts and ask `boardCodeOf`; neither has
 * a second reading of a ramtid, a sitting or a rule on årskurser. The fourth
 * board kind, OTHER_SCHOOL (a shared teacher's lessons elsewhere, a room lent
 * out), stays in SwapContext: it reads other schools' holds, which the
 * klasslärare's frame already refuses by name (SHARED_TEACHER, SHARED_ROOM).
 *
 * PURE except `readBoardFacts`, which reads what the judge needs for ONE lesson
 * (the school's frames, the groups' sittings, the rules on årskurser and the
 * groups' years) and nothing of the rest of the week.
 */

export type BoardCode = 'FRAME' | 'LUNCH' | 'GRADE_RULE';

export interface BoardFacts {
  /** The school's ramtider. */
  frames: readonly SwapFrame[];
  /** `group|weekday` -> the group's meal on that day. */
  sittings: ReadonlyMap<string, readonly SwapSitting[]>;
  /** The weekly rows on whole årskurser (resourceType GRADE_LEVEL), each with its weekday. */
  gradeRules: readonly SwapConstraint[];
  /** group -> its years in NIOARIG; a group with no known years is reached by no frame and no rule. */
  spans: ReadonlyMap<string, GapSpan>;
}

const overlaps = (a0: number, a1: number, b0: number, b1: number): boolean => a0 < b1 && b0 < a1;

export const sittingKey = (studentGroupId: string, dayOfWeek: number): string => `${studentGroupId}|${dayOfWeek}`;

/** Sittings indexed the way the judge asks for them. */
export function indexSittings(sittings: Iterable<SwapSitting>): Map<string, SwapSitting[]> {
  const index = new Map<string, SwapSitting[]>();
  for (const sitting of sittings) {
    const key = sittingKey(sitting.studentGroupId, sitting.dayOfWeek);
    const list = index.get(key);
    if (list) list.push(sitting);
    else index.set(key, [sitting]);
  }
  return index;
}

/**
 * The hard rule among FRAME, LUNCH and GRADE_RULE that a lesson of `groups`
 * breaks standing at `to`, or null. In that order: the first found names it.
 *
 * `window` is the weeks the lesson runs in, when it runs only in some. A class
 * may eat at another time in another part of the läsår (a meal holds weeks,
 * 20270209090000), and a lesson of the autumn is clear of a spring meal that
 * would be on top of it. A lesson with no window, and a weekly template read
 * for no lesson at all, is held to every meal of the class that day: the
 * stricter reading, never a lesson on a meal the pupil is served.
 */
export function boardCodeOf(
  facts: BoardFacts,
  groups: readonly string[],
  to: SwapSlot,
  window?: SittingWindow | null,
): BoardCode | null {
  const day = to.dayOfWeek;
  // FRAME: any group outside its stage's day is enough (breaksFrame).
  if (facts.frames.length > 0) {
    for (const groupId of groups) {
      const span = facts.spans.get(groupId);
      if (!span) continue;
      const window = frameWindow(facts.frames, span, day);
      if (window === null || to.startMinutes < window[0] || to.endMinutes > window[1]) return 'FRAME';
    }
  }
  for (const groupId of groups) {
    for (const sitting of facts.sittings.get(sittingKey(groupId, day)) ?? []) {
      if (!sittingMeetsWindow(sitting, window)) continue;
      if (overlaps(to.startMinutes, to.endMinutes, sitting.startMinutes, sitting.endMinutes)) return 'LUNCH';
    }
  }
  for (const row of facts.gradeRules) {
    if (row.resourceType !== 'GRADE_LEVEL' || row.dayOfWeek !== day) continue;
    const meets = groups.some((groupId) => {
      const span = facts.spans.get(groupId);
      if (!span) return false;
      if (row.minGradeLevel !== null && span[1] < row.minGradeLevel) return false;
      return !(row.maxGradeLevel !== null && span[0] > row.maxGradeLevel);
    });
    if (meets && overlaps(to.startMinutes, to.endMinutes, row.startMinutes, row.endMinutes)) return 'GRADE_RULE';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Rows as facts. One mapping, used by the swap snapshot and by the reader below.
// ---------------------------------------------------------------------------

export const minutesOfTime = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();

export const frameOf = (row: { minGradeLevel: number; maxGradeLevel: number; dayOfWeek: number | null; startTime: Date; endTime: Date; changeoverMinutes?: number }): SwapFrame => ({
  min: row.minGradeLevel,
  max: row.maxGradeLevel,
  day: row.dayOfWeek,
  start: minutesOfTime(row.startTime),
  end: minutesOfTime(row.endTime),
  // Only a frame that has a corridor says so: the frames of a school without one are what they were, and every spec that compares frames keeps passing.
  ...(row.changeoverMinutes !== undefined && row.changeoverMinutes > 0 ? { changeover: row.changeoverMinutes } : {}),
});

export const sittingOf = (row: {
  studentGroupId: string;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  startDate?: Date | null;
  endDate?: Date | null;
  isGenerated?: boolean;
}): SwapSitting => ({
  studentGroupId: row.studentGroupId,
  dayOfWeek: row.dayOfWeek,
  startMinutes: minutesOfTime(row.startTime),
  endMinutes: minutesOfTime(row.endTime),
  ...windowKeysOf(row),
  // Only a row that says it (isGenerated false) is a meal the school placed: a row that says nothing is read as loose, as it always was.
  ...(row.isGenerated === false ? { placed: true } : {}),
});

export const constraintOf = (row: {
  resourceType: string;
  userId: string | null;
  roomId: string | null;
  studentGroupId: string | null;
  minGradeLevel: number | null;
  maxGradeLevel: number | null;
  dayOfWeek: number | null;
  startTime: Date;
  endTime: Date;
}): SwapConstraint => ({
  resourceType: row.resourceType,
  userId: row.userId,
  roomId: row.roomId,
  studentGroupId: row.studentGroupId,
  minGradeLevel: row.minGradeLevel,
  maxGradeLevel: row.maxGradeLevel,
  dayOfWeek: row.dayOfWeek,
  startMinutes: minutesOfTime(row.startTime),
  endMinutes: minutesOfTime(row.endTime),
});

// ---------------------------------------------------------------------------
// The reader: what the judge needs for one lesson.
// ---------------------------------------------------------------------------

export interface BoardReadInput {
  academicYearId: string;
  schoolId: string;
  gradeNumbering: GradeNumbering;
  basis: RosterBasis;
  /** The groups attending the lesson, its class first. */
  groupIds: readonly string[];
  /** ISO weekday the lesson stands on. */
  weekday: number;
  /**
   * One date (YYYY-MM-DD) and the school's clock for it, or absent for the
   * week's template. A date has its own meal (CalendarLunches, where the
   * publication laid one for the class; the weekly sitting otherwise) and its
   * own closures (a dated row on årskurser counts besides the weekly one).
   */
  date?: { day: string; localMinutes: (instant: Date) => number };
  /**
   * Förlagda poster: hold the lesson to the meals the SCHOOL placed only
   * (LunchSittings with isGenerated false), and not to the ones Generera
   * itself laid, which the next Generera deletes and lays again around the
   * förläggning (review of #293, MEDEL-1): a förläggning in the lunch window
   * is the engine's to fit a meal around, or to refuse by name. Absent for
   * the swaps and the klasslärare, for whom the week's meals are as they lie.
   */
  handPlacedSittingsOnly?: boolean;
  /** The school's frames, when the caller has read them (lesson-judge.ts, for the corridor between two lessons). */
  frames?: BoardRaw['frames'];
}

/**
 * What the judge reads for a SET of lessons of one year, wide enough for each of them: the asked groups of all of them, every weekday and every date they stand on. `readBoardFacts` is
 * this for one lesson (one weekday, at most one date, so the statements are the ones it always sent); the klasslärare's list of waiting drafts reads it once for all of its drafts
 * (class-teacher/evaluate-scope.ts) and `boardFactsFrom` takes from it what each lesson would have read for itself.
 */
export interface BoardRaw {
  groupRows: Array<{ id: string; gradeLevel: number | null; halfOfId: string | null }>;
  frames: Array<{ minGradeLevel: number; maxGradeLevel: number; dayOfWeek: number | null; startTime: Date; endTime: Date; changeoverMinutes?: number }>;
  weeklySittings: Array<{ studentGroupId: string; dayOfWeek: number; startTime: Date; endTime: Date; startDate: Date | null; endDate: Date | null }>;
  rules: Array<{
    resourceType: string;
    userId: string | null;
    roomId: string | null;
    studentGroupId: string | null;
    minGradeLevel: number | null;
    maxGradeLevel: number | null;
    dayOfWeek: number | null;
    date: Date | null;
    startTime: Date;
    endTime: Date;
  }>;
  lunches: Array<{ studentGroupId: string; date: Date; startsAt: Date; endsAt: Date }>;
  rosters: Awaited<ReturnType<typeof loadRosters>>;
}

/** What every reader of the school's ramtider selects: the hours, and the corridor between two lessons (changeover.ts). */
export const FRAME_SELECT = { minGradeLevel: true, maxGradeLevel: true, dayOfWeek: true, startTime: true, endTime: true, changeoverMinutes: true } as const;

export interface BoardRawInput {
  /** The school's frames, when the caller has read them (lesson-judge.ts reads them for the corridor): not asked of the database again. */
  frames?: BoardRaw['frames'];
  academicYearId: string;
  schoolId: string;
  basis: RosterBasis;
  /** The groups attending any of the lessons. */
  groupIds: readonly string[];
  /** Every ISO weekday a lesson stands on. */
  weekdays: readonly number[];
  /** Every date (YYYY-MM-DD) a dated lesson stands on; none for the week's template. */
  days: readonly string[];
  handPlacedSittingsOnly?: boolean;
}

const dayDate = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

export async function readBoardRaw(tx: PrismaClient, input: BoardRawInput): Promise<BoardRaw> {
  const { academicYearId, schoolId, groupIds } = input;
  // The asked groups AND the year's classes: a teaching group has no årskurs of its own, its years are those of its pupils' home classes
  // (gradeSpanOf), and the rosters know a class's year only when it is among the groups they are given. A swap's snapshot reads every
  // group of the year; asked for the group alone, this said no year for a teaching group, so a lesson of one was never held to a ramtid
  // or to a rule on årskurser (found by the richer worlds of the fall file, probe-domaren.ts).
  const groupRows = await tx.studentGroup.findMany({
    where: { OR: [{ id: { in: [...groupIds] } }, { academicYearId, kind: 'CLASS' }] },
    select: { id: true, gradeLevel: true, halfOfId: true },
  });
  const weekday = input.weekdays.length === 1 ? input.weekdays[0]! : { in: [...input.weekdays] };
  const [frames, weeklySittings, rules] = [
    input.frames ?? (await tx.frameTime.findMany({ where: { schoolId }, select: FRAME_SELECT })),
    await tx.lunchSitting.findMany({
      where: {
        academicYearId,
        studentGroupId: { in: [...groupIds] },
        dayOfWeek: weekday,
        ...(input.handPlacedSittingsOnly ? { isGenerated: false } : {}),
      },
      select: { studentGroupId: true, dayOfWeek: true, startTime: true, endTime: true, startDate: true, endDate: true },
    }),
    await tx.availabilityConstraint.findMany({
      where: {
        type: 'UNAVAILABLE',
        resourceType: 'GRADE_LEVEL',
        AND: [constraintsOfYear(academicYearId)],
        OR: [
          { date: null, dayOfWeek: weekday },
          ...(input.days.length > 0 ? [{ date: input.days.length === 1 ? dayDate(input.days[0]!) : { in: input.days.map(dayDate) } }] : []),
        ],
      },
      select: {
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
      },
    }),
  ];
  // A dated board holds the meal the class has ON that date; the week's template, read for no date, holds every meal the class has that weekday.
  const lunches =
    input.days.length > 0
      ? await tx.calendarLunch.findMany({
          where: { studentGroupId: { in: [...groupIds] }, date: input.days.length === 1 ? dayDate(input.days[0]!) : { in: input.days.map(dayDate) } },
          select: { studentGroupId: true, date: true, startsAt: true, endsAt: true },
        })
      : [];
  const rosters = await loadRosters(tx, input.basis, [...groupIds], groupRows);
  return { groupRows, frames, weeklySittings, rules, lunches, rosters };
}

/** What one lesson of the set reads of what was read for all of them: its groups, its weekday and its date, and nothing of the others. */
export function boardFactsFrom(raw: BoardRaw, input: BoardReadInput): BoardFacts {
  const { groupIds, weekday } = input;
  const asked = new Set(groupIds);
  let sittings = raw.weeklySittings
    .filter((row) => asked.has(row.studentGroupId) && row.dayOfWeek === weekday)
    .map(sittingOf)
    .filter((sitting) => !input.date || sittingHoldsDay(sitting, input.date.day));
  if (input.date) {
    const day = dayDate(input.date.day).getTime();
    const lunches = raw.lunches.filter((lunch) => asked.has(lunch.studentGroupId) && lunch.date.getTime() === day);
    // The meal laid for the date replaces the weekly one of the same class.
    const dated = new Map(lunches.map((lunch) => [lunch.studentGroupId, lunch]));
    sittings = [
      ...sittings.filter((sitting) => !dated.has(sitting.studentGroupId)),
      ...lunches.map((lunch) => ({
        studentGroupId: lunch.studentGroupId,
        dayOfWeek: weekday,
        startMinutes: input.date!.localMinutes(lunch.startsAt),
        endMinutes: input.date!.localMinutes(lunch.endsAt),
      })),
    ];
  }

  const spans = new Map<string, GapSpan>();
  for (const group of raw.groupRows) {
    // The years of the groups asked about, not of every class read for its grade.
    if (!asked.has(group.id)) continue;
    const span = toNioarigSpan(gradeSpanOf(raw.rosters, [group.id]), input.gradeNumbering);
    if (span) spans.set(group.id, [span.min, span.max]);
  }
  const rules = raw.rules.filter((row) => (row.date === null ? row.dayOfWeek === weekday : !!input.date && row.date.getTime() === dayDate(input.date.day).getTime()));
  return {
    frames: raw.frames.map(frameOf),
    sittings: indexSittings(sittings),
    // A dated row stands on the weekday of its date.
    gradeRules: rules.map((row) => constraintOf({ ...row, dayOfWeek: row.date ? weekday : row.dayOfWeek })),
    spans,
  };
}

export async function readBoardFacts(tx: PrismaClient, input: BoardReadInput): Promise<BoardFacts> {
  const raw = await readBoardRaw(tx, {
    academicYearId: input.academicYearId,
    schoolId: input.schoolId,
    basis: input.basis,
    groupIds: input.groupIds,
    weekdays: [input.weekday],
    days: input.date ? [input.date.day] : [],
    ...(input.handPlacedSittingsOnly ? { handPlacedSittingsOnly: true } : {}),
    ...(input.frames ? { frames: input.frames } : {}),
  });
  return boardFactsFrom(raw, input);
}
