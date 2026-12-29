import type { LessonRecurrence, PrismaClient } from '@prisma/client';
import type { Breathe } from '../common/breather';
import type { GradeNumbering } from '../common/grade-numbering';
import { windowOf } from '../common/lunch-window';
import { byPlace, isRowId, rowParams, type PlacedRows, type PlacementLock, type RowResource } from '../common/placement-locks';
import { readOtherSchoolHolds, type OtherSchoolHold, type OtherSchoolHolds } from '../optimization/other-school-holds';
import { toNioarigSpan } from '../common/grade-numbering';
import { gradeSpanOf, loadRosters } from '../optimization/room-eligibility';
import { corridorOfSpan, widestCorridor } from '../swaps/changeover';
import { memoOf } from './read-memo';
import { batchOf, type WriteBatch } from './write-batch';
import { boardCodeOf, boardFactsFrom, FRAME_SELECT, readBoardFacts, readBoardRaw, type BoardCode, type BoardFacts } from '../swaps/board-rules';
import type { LunchBreakVerdict, LunchLanding, LunchWindow } from '../swaps/lunch-break';
import type { SwapSlot } from '../swaps/swap-types';
import { ConflictException } from '@nestjs/common';
import { CURRENT, rostersOfYear, type RosterBasis, type RosterViewer } from '../year-rollover/projected-rosters';
import { lunchRuleOfSetting } from '../swaps/swap-snapshot';
import { ConflictReads } from './conflict-reads';
import { DAY_CAP_PASSED, dayRulesOfItems, LESSON_ON_PLACEMENT, LESSON_ON_RAST, type DayRuleWarning } from './day-rules-judge';
import { LUNCH_SETTING_SELECT, readLunchBreakRule, readStandingDays, readsOfTransaction } from './lunch-break-reads';
import { exemptionsOf, isExemptable, type ExemptableRule } from './lesson-exemption';
import type { DayLesson, MasterLessonConflict, MasterLessonsService } from './master-lessons.service';

/*
 * E1, EN DOMARE MED ORD: IS THIS LESSON ALLOWED TO STAND HERE?
 *
 * The grundschema's lessons are written by hand along four roads (create, the
 * PATCH, a block's card, and the swaps' apply), and until now three of them
 * held a lesson to less than the fourth and the förläggning did: the clash rule
 * (findConflicts) and nothing else. A lesson could be saved through the dialog
 * onto the class's lunch, out of the stage's ramtid, on an hour closed to the
 * årskurs, or on top of a shared teacher's lesson at another school, which a
 * swap and a förläggning would have refused by name.
 *
 * This is the one place the hand edit asks. It holds a candidate to:
 *
 *   TEACHER, ROOM, GROUP, PUPILS, AVAILABILITY
 *                 MasterLessonsService.findConflicts, the clash rule itself, and
 *                 its answer named: the other lesson by class, subject, day and
 *                 time, never a person
 *   FRAME, LUNCH, GRADE_RULE
 *                 the board's rules (swaps/board-rules.ts), as the swaps and the
 *                 klasslärare hold a landing to them
 *   OTHER_SCHOOL  a shared teacher's lessons at another school of the huvudman,
 *                 a room lent out or borrowed (optimization/other-school-holds.ts)
 *
 * and answers every reason it finds, the heaviest first, in the order the
 * förläggning's judge gives a person its reason (requirement-placements/
 * placement-judge.ts). It reads; it writes nothing.
 *
 * "LÅT STÅ" (the user's decision 4). A lesson that already stands against FRAME,
 * LUNCH, GRADE_RULE or OTHER_SCHOOL (a timetable read in from a file, a rule
 * written after the lesson was) may be changed on anything but where it stands,
 * as a förläggning that has stopped holding may (placement-unchanged.ts): the
 * rule is asked of a candidate whose slot, weeks or classes moved, and for
 * OTHER_SCHOOL also one whose teacher or room did. A caller that gives no
 * `stands` has a lesson that stands nowhere yet (a new lesson, one back from the
 * tray) and gets every rule. The clash arm is NOT eased: findConflicts has always
 * judged the whole candidate, and a PATCH that only changes a room on a lesson in
 * a clash is refused as it was.
 *
 * WHICH MEALS. The class's meals as they lie, those Generera laid as well as
 * those the school placed: the grid paints them all and a swap holds a landing to
 * them all. A förläggning is held to the school's own only (it is laid again
 * around the engine's meals), which is the one difference the property probe
 * (scripts/test/probe-domaren.ts) names.
 *
 * ONE READ PER FACT. The board's facts are read once per weekday for every group
 * the items name, the other schools' holds once, the names of the lessons a clash
 * names once, however many items are asked. A call that finds nothing wrong sends
 * the clash rule's own reads, the board's, and the holds'.
 */

export type LessonRefusalReason =
  /** The day is not a school day (Monday to Friday): the förläggning's own first question, asked here of the day alone. */
  | 'SCHOOL_DAY'
  | 'TEACHER'
  | 'ROOM'
  | 'GROUP'
  | 'PUPILS'
  | 'AVAILABILITY'
  /** Only the corridor between two lessons (the ramtid's `changeoverMinutes`, F1): no overlap, and Generera keeps the minutes. */
  | 'CHANGEOVER'
  | BoardCode
  /** A rast of the class's years, and "Max lektioner per dag": the machine's proposals are refused them, a person's own change is told (day-rules-judge.ts). */
  | 'RAST'
  | 'DAY_CAP'
  /** A day left with no lesson before a rast that asks for one (board-rast-before.ts): the machine's proposals are refused it, a person's own change is warned. */
  | 'RAST_BEFORE'
  /** The post's ämnesfördelning, a teacher's day, lunch or rest made worse: the machine's proposals are refused it (common/week-rules.ts, teacher-times.ts), a person's own change is warned. */
  | 'DISTRIBUTION'
  | 'TEACHER_DAY_MINUTES'
  | 'TEACHER_DAYS'
  | 'TEACHER_LUNCH'
  | 'TEACHER_DAILY_REST'
  | 'OTHER_SCHOOL'
  /** A förläggning holds the teacher, the room or the pupils then (common/placement-locks.ts): a proposal of the machine's is refused it, a person's own change is warned (LESSON_ON_PLACEMENT). */
  | 'PLACEMENT';

/** Flat, as the exception filter forwards it: strings and numbers only. */
export type LessonRefusalParams = Record<string, string | number>;

export interface LessonRefusal {
  reason: LessonRefusalReason;
  params: LessonRefusalParams;
}

export interface LessonVerdict {
  ok: boolean;
  /** Every reason found, the heaviest first. Empty when `ok`. */
  refusals: LessonRefusal[];
  /**
   * The rules the request named (`exempt`) that the time really breaks: what the answer yes gives, and what is saved on the lesson. A rule
   * that is named and not broken is not here (a time that holds carries no exemption). Empty when nothing was named.
   */
  exempted: ExemptableRule[];
  /**
   * The refusals are the ramtid and the class's meal and nothing else: the answer "Lägg ändå" can let the time through. False when
   * the time is let through, and false when anything else (a clash, a closed årskurs, another school's time, the school day) refuses.
   */
  exemptable: boolean;
  /**
   * A person's own edit that takes a class's lunch break of the week as it stands and not of the lessons Generera keeps (lunch-break.ts): it goes through, and the edit says it. The params of
   * the warning LUNCH_BREAK_TAKEN. Absent: it takes none, or the edit is refused or answered "Lägg ändå" for the lunch already, or it is a proposal of the machine's (refused, never warned).
   */
  lunchTaken?: LessonRefusalParams;
  /** The other class-days the same lesson takes: a lesson of a group that sits in several classes can take more than one. Absent with one. */
  lunchAlsoTaken?: LessonRefusalParams[];
  /** A person's own edit that goes through and lays the lesson on a rast, or brings a day past "Max lektioner per dag": what the edit is told. A proposal is refused instead. */
  dayRules?: DayRuleWarning[];
}

/** The warning a person's own edit is told when it takes a class's lunch break that Generera would not be refused for. */
export const LUNCH_BREAK_TAKEN = 'LUNCH_BREAK_TAKEN';

/** The edit takes a class's lunch break of the week as it stands, and not one Generera would be refused for: the params are the refusal LUNCH's. */
export interface LunchWarning {
  code: typeof LUNCH_BREAK_TAKEN;
  params: LessonRefusalParams;
}

/** The lunch warnings of an edit, each class and day once: the members of a card take the same, and a break lacking in two periods is one statement. */
export function lunchWarningsOf(verdicts: ReadonlyArray<{ lunchTaken?: LessonRefusalParams; lunchAlsoTaken?: readonly LessonRefusalParams[] }>): LunchWarning[] {
  const seen = new Map<string, LunchWarning>();
  for (const { lunchTaken, lunchAlsoTaken } of verdicts) {
    for (const params of lunchTaken ? [lunchTaken, ...(lunchAlsoTaken ?? [])] : []) seen.set(JSON.stringify(params), { code: LUNCH_BREAK_TAKEN, params });
  }
  return oneAClassDay([...seen.values()]);
}

/*
 * THE BREAK AFTER A CHANGE OF MANY LESSONS (L1b, g784 LÅG 5 and 6). A change that judges one lesson at a time, or none at all (a restore, a removal put back, the förläggningar written in), says
 * of the class's break what the finished week says: the class-days that have none on the board, read with reads of their own, since the transaction's are of the week as it was.
 */

/** The days a school week has lessons on (the grundschema's: Monday to Friday, as the publication's check reads them). */
export const SCHOOL_WEEKDAYS = [1, 2, 3, 4, 5] as const;

const sameClassDay = (a: LessonRefusalParams, b: LessonRefusalParams): boolean => a['className'] === b['className'] && a['day'] === b['day'] && (a['noBreak'] === undefined) === (b['noBreak'] === undefined);

/**
 * One warning for each class and day: a class that lacks the break in two periods of the läsår is told once, from the first of its days on and "under several parts of the läsår" (`periodMany`),
 * and once without dates when one of its statements holds every week.
 */
export function oneAClassDay(warnings: readonly LunchWarning[]): LunchWarning[] {
  const groups: LunchWarning[][] = [];
  for (const warning of warnings) {
    const group = groups.find((found) => sameClassDay(found[0]!.params, warning.params));
    if (group) group.push(warning);
    else groups.push([warning]);
  }
  return groups.map((group) => {
    const [first] = group as [LunchWarning];
    if (group.every((entry) => JSON.stringify(entry.params) === JSON.stringify(first.params))) return first;
    const undated = group.find((entry) => entry.params['periodFrom'] === undefined);
    const { dated: _dated, periodFrom: _from, periodTo: _to, periodMany: _many, ...plain } = first.params;
    if (undated) return { code: first.code, params: plain };
    const starts = group.map((entry) => String(entry.params['periodFrom'])).sort();
    const ends = group.map((entry) => String(entry.params['periodTo'])).sort();
    return { code: first.code, params: { ...plain, dated: 1, periodFrom: starts[0]!, periodTo: ends[ends.length - 1]!, periodMany: 1 } };
  });
}

/**
 * The world such a read is asked of, or null at a school with no lunch rule, for which nothing more is asked. A year two steps ahead has no roster basis (R6): its classes are read as they stand,
 * as the publication's check reads them, and no change is refused for this.
 */
export async function lunchWorldOf(tx: PrismaClient, viewer: RosterViewer, academicYearId: string, schoolId: string): Promise<JudgeWorld | null> {
  const setting = await readsOfTransaction(tx).once(`lunchSetting|${schoolId}`, async () =>
    tx.lunchSetting.findUnique({ where: { schoolId }, select: LUNCH_SETTING_SELECT }),
  );
  if (lunchRuleOfSetting(setting) === null) return null;
  try {
    return { academicYearId, schoolId, basis: await rostersOfYear(tx, viewer, academicYearId) };
  } catch (error) {
    if (!(error instanceof ConflictException)) throw error;
    return { academicYearId, schoolId, basis: CURRENT };
  }
}

/**
 * A class-day that lacks the break, as the warning says it, and the weeks it lacks it in (the statement names only the first stretch of days of one period): the weeks of its period and how many
 * school weeks the läsår has. Neither, in a läsår that is not cut into periods: what lacks there lacks every week.
 */
export type LunchLacking = LunchWarning & { weeks?: readonly number[]; schoolWeeks?: number };

/** The class-days of these weekdays that have no break on the board, every lesson counted, locked or not: each as the warning LUNCH_BREAK_TAKEN says it, with its weeks. */
export async function lunchLackingOnBoard(tx: PrismaClient, world: JudgeWorld, weekdays: Iterable<number>, lessonsOnly = false, reads = new ConflictReads()): Promise<LunchLacking[]> {
  const lacking: LunchLacking[] = [];
  const days = [...new Set(weekdays)].sort((a, b) => a - b);
  if (days.length > 0) await readStandingDays(tx, reads, world.academicYearId, days);
  for (const weekday of days) {
    const rule = await readLunchBreakRule(tx, { academicYearId: world.academicYearId, schoolId: world.schoolId, basis: world.basis, weekday, groupIds: [], lessonsOnly }, reads, true);
    if (rule === null) return [];
    for (const verdict of rule.standingOnBoard()) {
      if (verdict.dayOfWeek !== weekday) continue;
      lacking.push({ code: LUNCH_BREAK_TAKEN, params: lunchParamsOf(verdict, rule.rule), ...(verdict.weeks ? { weeks: verdict.weeks, schoolWeeks: rule.schoolWeeksOnBoard() } : {}) });
    }
  }
  return lacking;
}

/** What a change took: the class-days that lack the break after it and did not before. A class that had none already is blamed for nothing ("låt stå"). */
export function lunchTakenBy(before: readonly LunchLacking[], after: readonly LunchLacking[]): LunchWarning[] {
  const taken = after
    .filter((now) => {
      // Asked week by week: the two weeks may be cut into periods of their own, or one into none, and a period's first stretch says nothing of the rest of it.
      const lacked = before.filter((was) => sameClassDay(was.params, now.params));
      if (lacked.length === 0) return true;
      if (lacked.some((was) => was.weeks === undefined)) return false;
      const weeks = new Set(lacked.flatMap((was) => was.weeks ?? []));
      return now.weeks === undefined ? weeks.size < (lacked[0]!.schoolWeeks ?? 0) : now.weeks.some((week) => !weeks.has(week));
    })
    .map(({ code, params }) => ({ code, params }));
  return oneAClassDay(taken);
}

/** What the class's break says of a change: the refusal it is (LUNCH), or what the person is told beside the write. */
export interface LunchAnswer {
  refusal: LessonRefusal | null;
  taken: LessonRefusalParams | null;
  /** The class-days past the first that are taken (LessonVerdict.lunchAlsoTaken). */
  also?: LessonRefusalParams[];
}

/** The läsande frågan's answer for one tänkt drag: the verdict, each reason with its sentence, and whether the lesson may be moved at all. */
export interface MoveJudgement {
  lessonId: string;
  ok: boolean;
  /** The lesson is a förläggning's, written by Generera: it is changed on the timplan, and no drag of it stands (LESSON_IS_PLACED). */
  placed?: true;
  refusals: Array<LessonRefusal & { text: string }>;
  /** What the answer yes to the request's `exempt` would save, and whether a refusal could be let through by one (LessonVerdict). */
  exempted: ExemptableRule[];
  exemptable: boolean;
}

export interface LessonJudgement {
  /** Every drag stands. */
  ok: boolean;
  moves: MoveJudgement[];
}

/** Where a lesson stands, or is asked to stand: findConflicts' candidate. */
export interface JudgedCandidate {
  dayOfWeek: number;
  startMinutes: number;
  endMinutes: number;
  teacherId: string | null;
  coTeacherId?: string | null;
  roomId: string | null;
  extraGroupIds?: string[];
  studentIds?: string[];
  recurrence?: LessonRecurrence;
  startDate?: Date | null;
  endDate?: Date | null;
}

export interface JudgeItem {
  lesson: {
    /** Null for a lesson that is not stored yet. */
    id: string | null;
    studentGroupId: string;
    subjectId: string;
  };
  candidate: JudgedCandidate;
  /**
   * Where the lesson stands now, for "låt stå". Absent: it stands nowhere, and
   * every rule is asked.
   */
  stands?: JudgedCandidate | null;
  /** A block card's move: the lessons not where they stood, and the ones moved with this. */
  excludeIds?: readonly string[];
  alongside?: readonly DayLesson[];
  /**
   * The rules an administrator has answered yes to ("Lägg ändå") for THIS candidate: they are let through, and no other. Naming a rule that
   * the time does not break is no error and saves nothing. A lesson that stands (`stands` unchanged) is asked nothing of the board, except
   * to find out which of these rules it stands against.
   */
  exempt?: readonly ExemptableRule[];
  /**
   * The lesson becomes a lock where it stands: its lock is set, and it is a lesson Generera laid and nobody has taken over. It moves nothing, so the board's rules are not asked
   * of it, but from now on it is one of the locked lessons the engine counts (swaps/lunch-break.ts): the class's break is asked of it as of a landing. No way may leave a week
   * that Generera refuses for the lunch without saying so.
   */
  locks?: boolean;
  /** The edit is that lock and nothing else: the clash rule is not asked either (a lesson that is double-booked may be locked all the same, g461 L-5). */
  lockOnly?: boolean;
  /**
   * The lesson is no lock to the engine once the edit is written, so the class's break is not asked of where it lands; every other rule is. Either it is a lesson Generera lays again (it was
   * locked, is Generera's own, and the edit unlocks it and takes it nowhere else: no other classes, no named pupils, no window of its own, no block; g557 L-4), or it is one only its förläggning
   * keeps, which the engine is sent the row of instead (placement-locks.ts, g568 M-5).
   */
  loose?: boolean;
}

export interface JudgeWorld {
  academicYearId: string;
  schoolId: string;
  /** The year's roster basis: every pupil read is read through it. */
  basis: RosterBasis;
  /** The year's numbering of its stages, when the caller has read the year already: spares the judge one statement. */
  gradeNumbering?: GradeNumbering;
  /**
   * The year's förläggningar (common/placement-locks.ts), held against every item beside the lessons: a proposal of the machine's is refused one (PLACEMENT) and a person's own change is told
   * (LESSON_ON_PLACEMENT). A caller gives it where it knows the year has any (a count its own read carries, or rows it has read already), and it is asked once a call; absent, the clash
   * rule is asked of the lessons alone, at the same statements as before.
   */
  placed?: () => Promise<PlacedRows>;
}

const framesKey = (schoolId: string): string => `frames|${schoolId}`;

/** The school's ramtider as the corridor and the board's facts read them, once for `facts`. */
export function frameRowsOf(tx: PrismaClient, schoolId: string, facts: ConflictReads) {
  return facts.once(framesKey(schoolId), () => tx.frameTime.findMany({ where: { schoolId }, select: FRAME_SELECT }));
}

/**
 * The other schools' holds on teachers and rooms, as the judges of a hand edit and of one of many ask them. A transaction that writes many lessons one by one (Ta in's batch, or
 * the read memo of Flera på en gång and of a swap) reads them once: nothing it writes changes another school's lessons or a loan, and a read for each lesson is statements the
 * mass edit's budget has no room for.
 */
export function holdsOfOtherSchools(tx: PrismaClient, world: { academicYearId: string; schoolId: string }, batch: WriteBatch | null = batchOf(tx)): Promise<OtherSchoolHolds> {
  const read = () => readOtherSchoolHolds(tx, world.academicYearId, world.schoolId);
  const kept = batch ?? memoOf(tx);
  return kept ? kept.once(`holds|${world.academicYearId}|${world.schoolId}`, read) : read();
}

/**
 * THE CORRIDOR OF A YEAR'S GROUPS (changeover.ts, F1), as the clash rule asks it (findConflicts' `corridor`): the minutes a group's lessons need after them, by its own years (a group no
 * frame covers has none, as in the engine and the swaps). Read only when the rule asks, and once for `facts`: the frames, and with minutes written the year's classes and their pupils.
 * No write that judges a lesson writes any of them, so a caller with no memory of its own gets the transaction's, and a block's card or Flera på en gång, which judge sixteen lessons in one,
 * read them once and not once a lesson (probe-mangd (mg-ao) holds the statements). A school whose frames write no minutes reads the frames and nothing more.
 */
export function corridorOfYear(tx: PrismaClient, world: JudgeWorld, facts: ConflictReads = readsOfTransaction(tx)): () => Promise<(groupId: string) => number> {
  const read = async (): Promise<(groupId: string) => number> => {
    const rows = (await frameRowsOf(tx, world.schoolId, facts)).map((frame) => ({ min: frame.minGradeLevel, max: frame.maxGradeLevel, changeover: frame.changeoverMinutes }));
    if (widestCorridor(rows) === 0) return () => 0;
    const groupRows = await tx.studentGroup.findMany({ where: { academicYearId: world.academicYearId }, select: { id: true, gradeLevel: true, halfOfId: true } });
    const rosters = await loadRosters(tx, world.basis, groupRows.map((group) => group.id), groupRows);
    const numbering = world.gradeNumbering ?? (await gradeNumberingOf(tx, world.academicYearId));
    const known = new Map<string, number>();
    return (groupId) => {
      let minutes = known.get(groupId);
      if (minutes === undefined) {
        const span = toNioarigSpan(gradeSpanOf(rosters, [groupId]), numbering);
        minutes = corridorOfSpan(rows, span ? [span.min, span.max] : null);
        known.set(groupId, minutes);
      }
      return minutes;
    };
  };
  return () => facts.once(`corridor|${world.academicYearId}`, read);
}

/**
 * The items' own ids and those they set aside, each once, in ascending order. A list the items share is read once and not once an item: a version's 1 776 lessons all name the year's 1 776
 * rows, and three million ids held the loop 0.1 s before the first lesson was asked (docs/DEPLOYMENT.md §5.5).
 */
function idsOfTheEdit(items: readonly JudgeItem[]): string[] {
  const ids = new Set<string>();
  for (const excluded of new Set(items.map((entry) => entry.excludeIds))) for (const id of excluded ?? []) ids.add(id);
  for (const entry of items) if (entry.lesson.id !== null) ids.add(entry.lesson.id);
  return [...ids].sort();
}

/** The order a person is told the reason in when a lesson breaks several (placement-judge.ts CLASH_RANK). */
const CLASH_RANK: Readonly<Record<string, number>> = { TEACHER: 0, ROOM: 1, GROUP: 2, PUPILS: 3, AVAILABILITY: 4, CHANGEOVER: 5 };

/** A name in a refusal's params: the exception filter drops the whole member past 200 characters. */
const NAME_LIMIT = 120;
const shortened = (text: string, limit: number): string => (text.length <= limit ? text : `${text.slice(0, limit - 1)}…`);

const pad = (value: number): string => String(value).padStart(2, '0');
const clockText = (minutes: number): string => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const minutesOfTime = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const holdMinutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const overlaps = (a0: number, a1: number, b0: number, b1: number): boolean => a0 < b1 && b0 < a1;

/** The sentences findConflicts gives an AVAILABILITY hit, one per resource it names. */
export function availabilityResourceOf(message: string): 'TEACHER' | 'ROOM' | 'GROUP' {
  if (/\bteacher\b/i.test(message)) return 'TEACHER';
  if (/\broom\b/i.test(message)) return 'ROOM';
  return 'GROUP';
}

// The dates a lesson runs in, and not which weeks of them (`recurrence`): a meal is read by dates (lunch-window.ts windowOf) and an
// other school's hold has no weeks, so every week, the odd ones and the even ones stand in the same place as far as a rule can see.
const sameWindow = (a: JudgedCandidate, b: JudgedCandidate): boolean =>
  (a.startDate?.getTime() ?? null) === (b.startDate?.getTime() ?? null) &&
  (a.endDate?.getTime() ?? null) === (b.endDate?.getTime() ?? null);
const sameGroups = (a: JudgedCandidate, b: JudgedCandidate): boolean => {
  const left = [...new Set(a.extraGroupIds ?? [])].sort().join(',');
  const right = [...new Set(b.extraGroupIds ?? [])].sort().join(',');
  return left === right;
};

const LAST_SCHOOL_DAY = 5;

/**
 * The weeks a landing (or a lesson that lies alongside it) runs in, for the class lunch rule: its dates and its parity, and undefined for a lesson that runs every week of the läsår, which
 * is nearly every one and asks the rule as it always did.
 */
function lunchWindowOf(entry: { startDate?: Date | null; endDate?: Date | null; recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS' | null }): LunchWindow | undefined {
  const dated = (entry.startDate ?? null) !== null || (entry.endDate ?? null) !== null;
  if (!dated && (entry.recurrence === undefined || entry.recurrence === null || entry.recurrence === 'ALL_WEEKS')) return undefined;
  return { startDate: entry.startDate?.toISOString().slice(0, 10) ?? null, endDate: entry.endDate?.toISOString().slice(0, 10) ?? null, recurrence: entry.recurrence ?? null };
}

/**
 * Whether the edit changes what a corridor hit of this resource is made of (F1). A week laid before the corridor was held has
 * lessons back to back, and LÅT STÅ: a lesson that stays when and where it is may be given another room or lock without the minutes
 * it already lacks being refused again. A lesson that moves, a new teacher or room, or new pupils are asked as always.
 */
function corridorChanged(kind: MasterLessonConflict['kind'], now: JudgedCandidate, was: JudgedCandidate): boolean {
  if (placementChanged(now, was)) return true;
  // The day's edge is the lesson's own clock and nobody else's.
  if (kind === 'DAY') return false;
  if (kind === 'TEACHER') return now.teacherId !== was.teacherId || (now.coTeacherId ?? null) !== (was.coTeacherId ?? null);
  const named = (entry: JudgedCandidate): string => [...new Set(entry.studentIds ?? [])].sort().join(',');
  return named(now) !== named(was);
}

/** Whether a change touches what a förläggning is met by: the hour, the weeks and the classes for every kind, and besides that the resource the two share. */
function meetsRowAnew(kind: MasterLessonConflict['kind'], now: JudgedCandidate, was: JudgedCandidate): boolean {
  if (placementChanged(now, was) || (now.recurrence ?? 'ALL_WEEKS') !== (was.recurrence ?? 'ALL_WEEKS')) return true;
  if (kind === 'TEACHER') return now.teacherId !== was.teacherId || (now.coTeacherId ?? null) !== (was.coTeacherId ?? null);
  if (kind === 'ROOM') return now.roomId !== was.roomId;
  const named = (entry: JudgedCandidate): string => [...new Set(entry.studentIds ?? [])].sort().join(',');
  return named(now) !== named(was);
}

/** A hit that the changeover alone makes, against a förläggning with a room: the engine lays none between two fixed lessons. A row it is sent as a pinned lesson (no room, a block's) it pads. */
export const changeoverAlone = (hit: MasterLessonConflict, row: PlacementLock): boolean => hit.corridorMinutes !== undefined && row.pinned !== true;

/** One entry a förläggning a candidate meets, with the heaviest thing the two share (common/placement-locks.ts rowParams). */
export function rowParamsOf(
  hits: readonly MasterLessonConflict[],
  rows: ReadonlyMap<string, PlacementLock>,
  groups: ReadonlySet<string>,
  slot: { startMinutes: number; endMinutes: number },
  academicYearId: string,
): LessonRefusalParams[] {
  const byRow = new Map<string, { resource: RowResource; near: boolean }>();
  for (const hit of hits) {
    const row = rows.get(hit.masterLessonId!)!;
    const resource: RowResource = hit.kind === 'TEACHER' || hit.kind === 'ROOM' ? hit.kind : row.groupIds.some((id) => groups.has(id)) ? 'GROUP' : 'PUPILS';
    const had = byRow.get(row.id);
    if (had && CLASH_RANK[had.resource]! <= CLASH_RANK[resource]!) continue;
    byRow.set(row.id, { resource, near: hit.corridorMinutes !== undefined || !overlaps(slot.startMinutes, slot.endMinutes, row.startMinutes, row.endMinutes) });
  }
  return [...byRow].map(([id, found]) => rowParams(rows.get(id)!, found.resource, found.near, academicYearId)).sort(byPlace);
}

/** Whether an edit puts a lesson on a day that is no school day: asked of an edit that changes the day (låt stå). */
function outsideSchoolDay(item: JudgeItem): boolean {
  const day = item.candidate.dayOfWeek;
  return (day < 1 || day > LAST_SCHOOL_DAY) && (!item.stands || item.stands.dayOfWeek !== day);
}

/**
 * The params of a LUNCH refusal that is the class's break (swaps/lunch-break.ts), flat as the exception filter forwards them: the class, the weekday and the school's
 * figures for a class that has no break, and the class for a meal the school placed. Written here, where the refusal is made, as every other reason's params are.
 */
export function lunchParamsOf(verdict: LunchBreakVerdict, rule: { startMinutes: number; endMinutes: number; minutes: number }, change?: 'CUT' | 'MERGED'): LessonRefusalParams {
  const clock = (minutes: number): string => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  // The period of the läsår it holds in, when the school has periods: the first stretch of days (`periodFrom`, `periodTo`), and `periodMany` when it has more than one. Flat, as the filter forwards.
  const period: LessonRefusalParams =
    verdict.periodFrom !== undefined && verdict.periodTo !== undefined
      ? { dated: 1, periodFrom: verdict.periodFrom, periodTo: verdict.periodTo, ...((verdict.periodStretches ?? 1) > 1 ? { periodMany: 1 } : {}) }
      : {};
  // What the change is when it is a lesson cut in two or three or two halves put together: the sentence says `delningen` or `sammanslagningen` and not `lektionen`.
  const said: LessonRefusalParams = change === 'CUT' ? { cut: 1 } : change === 'MERGED' ? { merged: 1 } : {};
  // What takes part beside the locked lessons when they do not leave the class no break alone (class-lunch.ts `causes`): the class's own reservations, the stage's frame and its servings (`also`: closed, declared, served, and their combinations).
  const also: LessonRefusalParams = verdict.also !== undefined && verdict.also !== '' ? { also: verdict.also } : {};
  // Lessons of the odd weeks and of the even weeks are counted together, and the sentence says so: each week on its own may have a break (g784 LÅG 3).
  const bothWeeks: LessonRefusalParams = verdict.bothWeeks ? { bothWeeks: 1 } : {};
  return verdict.kind === 'NO_BREAK'
    ? { noBreak: 1, className: verdict.className, day: verdict.dayOfWeek, minutes: rule.minutes, windowStart: clock(rule.startMinutes), windowEnd: clock(rule.endMinutes), ...also, ...period, ...said, ...bothWeeks }
    : { onMeal: 1, className: verdict.className, day: verdict.dayOfWeek, ...period, ...said };
}

/** What the board's three rules read of a candidate: where it stands, in which weeks, for which classes. */
export function placementChanged(now: JudgedCandidate, was: JudgedCandidate): boolean {
  return (
    now.dayOfWeek !== was.dayOfWeek ||
    now.startMinutes !== was.startMinutes ||
    now.endMinutes !== was.endMinutes ||
    !sameWindow(now, was) ||
    !sameGroups(now, was)
  );
}

/** What the other schools' holds read besides that: who teaches it, and in which room. */
function holdsChanged(now: JudgedCandidate, was: JudgedCandidate): boolean {
  return (
    placementChanged(now, was) ||
    now.teacherId !== was.teacherId ||
    (now.coTeacherId ?? null) !== (was.coTeacherId ?? null) ||
    now.roomId !== was.roomId
  );
}

/**
 * What the other schools' holds are asked of. A lesson that moved, or stands nowhere yet, is asked of all its teachers and its room.
 * One that stays where it stands is asked only of what the edit CHANGED (låt stå): a lesson whose teacher is held at another school
 * may be given another room, and one whose room is lent out may be given another teacher, without the hold it already stands in
 * being said again. A teacher or a room that is itself held in that hour is refused as before.
 */
function heldOf({ candidate, stands }: Pick<JudgeItem, 'candidate' | 'stands'>): JudgedCandidate {
  if (!stands || placementChanged(candidate, stands)) return candidate;
  const taught = new Set([stands.teacherId, stands.coTeacherId ?? null]);
  const kept = (id: string | null | undefined): boolean => id !== null && id !== undefined && taught.has(id);
  return {
    ...candidate,
    teacherId: kept(candidate.teacherId) ? null : candidate.teacherId,
    coTeacherId: kept(candidate.coTeacherId) ? null : (candidate.coTeacherId ?? null),
    roomId: candidate.roomId === stands.roomId ? null : candidate.roomId,
  };
}

/** What a lesson that a clash names is called: its class, its subject, and where it stands. */
export interface NamedLesson {
  groupIds: ReadonlySet<string>;
  className: string;
  subjectName: string;
  day: number;
  start: number;
  end: number;
}

/**
 * A hit of the clash rule as a refusal: the reason it is told as (a class that holds the other lesson is GROUP, one that only
 * shares a pupil with it PUPILS) and the other lesson by class, subject, day and clock, never a person. One mapping, for the hand
 * edit's judge and for the swaps' apply (lesson-refusal.ts clashRefusedConflict), so that a clash is worded alike wherever it is found.
 *
 * `groups` are the classes the candidate is for; `slot` is where it stands.
 */
export function clashRefusalOf(
  hit: MasterLessonConflict,
  other: NamedLesson | undefined,
  groups: ReadonlySet<string>,
  slot: { startMinutes: number; endMinutes: number },
): LessonRefusal {
  const reason: LessonRefusalReason =
    hit.corridorMinutes || hit.kind === 'DAY' ? 'CHANGEOVER' : hit.kind === 'GROUP' ? ([...(other?.groupIds ?? [])].some((id) => groups.has(id)) ? 'GROUP' : 'PUPILS') : hit.kind;
  const params: LessonRefusalParams =
    reason === 'AVAILABILITY'
      ? { resource: availabilityResourceOf(hit.message) }
      : hit.kind === 'DAY'
        ? { resource: 'DAY', minutes: hit.corridorMinutes! }
        : other
          ? {
              otherKind: 'LESSON',
              className: other.className,
              subjectName: other.subjectName,
              day: other.day,
              start: clockText(other.start),
              end: clockText(other.end),
              // A clash the pupils' ombyte or dusch made alone (the two lessons share no minute): the rule's own
              // sentence says whose ombyte and how many minutes, which no other reason's sentence can.
              // The corridor alone: whose minutes and how many. Any other clash that shares no minute is the pupils' ombyte or dusch.
              ...(hit.corridorMinutes
                ? { resource: hit.kind, minutes: hit.corridorMinutes }
                : !overlaps(slot.startMinutes, slot.endMinutes, other.start, other.end)
                  ? { pupilTime: 1, note: shortened(hit.message, 200), ...(hit.pupilMinutes ? { minutes: hit.pupilMinutes, withMinutes: 1 } : {}) }
                  : {}),
            }
          : {};
  return { reason, params };
}

/** The other schools whose hold on a lesson's teachers or room it stands in, by name. */
function holdSchools(holds: readonly OtherSchoolHold[], candidate: JudgedCandidate): string[] {
  const teachers = new Set([candidate.teacherId, candidate.coTeacherId ?? null].filter((id): id is string => id !== null));
  const schools = new Set<string>();
  for (const hold of holds) {
    if (hold.dayOfWeek !== candidate.dayOfWeek) continue;
    // A lesson with no room stands in no room, so no hold on a room is its own.
    const mine = hold.resourceKind === 'TEACHER' ? teachers.has(hold.resourceId) : candidate.roomId !== null && hold.resourceId === candidate.roomId;
    if (!mine) continue;
    if (!overlaps(candidate.startMinutes, candidate.endMinutes, holdMinutes(hold.startTime), holdMinutes(hold.endTime))) continue;
    for (const school of hold.schools) schools.add(school);
  }
  return [...schools].sort((a, b) => a.localeCompare(b, 'sv'));
}

/**
 * Judges every item, in their order. Reads; writes nothing. See the file's first
 * paragraphs for what a candidate is held to.
 */
/** The batch's key for the groups of a year: the groups the facts of a weekday are read for. */
const yearGroupsKey = (academicYearId: string): string => `yearGroupIds|${academicYearId}`;

/**
 * Tells a batch the groups of the year, for a caller that has read them already (the swap snapshot holds every group of the year: `readSwapData`), so that the judge does not read them again: one
 * statement a question or a proposal, which would be one more than before for a proposal of a single brick. A group the batch was not told of is read as without a batch (below), so a list that is
 * short costs statements and never a different answer; `(fp-o)` pins what the proposal sends, and `scripts/test/probe-judgelaid-orakel.ts` holds the answers.
 */
export function knowYearGroups(batch: WriteBatch, academicYearId: string, groupIds: readonly string[]): Promise<string[]> {
  return batch.once(yearGroupsKey(academicYearId), async () => [...groupIds]);
}

export async function judgeLessons(
  tx: PrismaClient,
  masters: Pick<MasterLessonsService, 'findConflicts'>,
  world: JudgeWorld,
  items: readonly JudgeItem[],
  options: {
    reads?: ConflictReads;
    /**
     * The caller writes what it asks about, under the year's SHARED lock (a hand edit: PATCH, POST, a card's move): a landing in the lunch window or on a meal the school placed takes the
     * weekday's lunch lock before the locks are read, in ascending weekday order, so that two edits do not take a class's one break together (g557 L-3). A caller that only asks, or that
     * writes under the exclusive year lock, leaves it out.
     */
    forWrite?: boolean;
    /**
     * The candidates are the machine's (the fill and Ta in, Gör plats and Byt plats, Möjliga tider): a class's break is refused under both of the rule's questions, and nothing is told.
     * Left out, they are a person's own edit: refused when Generera would be, told when only the week as it stands loses it (lunch-break.ts).
     */
    proposal?: boolean;
    /** The caller counts "Max lektioner per dag" itself, and the judge reads no day for it: a change of many lessons over the finished week, a proposal from the board's week (board-fill.service.ts). */
    capByCaller?: boolean;
    /**
     * Gives the event loop back between items (common/breather.ts), for a caller that asks about many at once from memory: the awaits below are answered without a turn of the loop. A
     * caller that writes leaves it out, so that its transaction is not stretched.
     */
    breathe?: Breathe;
  } = {},
): Promise<LessonVerdict[]> {
  // 0. The school day, a question about the day alone and the heaviest there is, as the förläggning asks it first. The engine reads
  // SCHEDULE_DAYS, Monday to Friday, so a lesson on a Saturday or a Sunday is one a file brought in: it may stand (låt stå) and be changed
  // on anything but its day, and no edit puts one there.
  const refusals: LessonRefusal[][] = items.map((item) => (outsideSchoolDay(item) ? [{ reason: 'SCHOOL_DAY', params: {} }] : []));

  // The transaction of a Ta in keeps what no lesson it writes can change (write-batch.ts); a hand edit has none, and reads as it always did. The lunch reads below have their own
  // memory (lunch-break-reads.ts) and take the options' reads only, since the weekday's locks are read again after every write.
  const batch = batchOf(tx);
  const factReads = options.reads ?? batch ?? undefined;

  // The corridor between two lessons (changeover.ts, F1) is asked only when the clash rule has a lesson within an hour to hold it against: corridorOfYear, read once for the transaction.
  // Where it has read the ramtider, the board's facts take the same rows (no write that judges a lesson writes a ramtid), so that a block's card or Flera på en gång reads them once and not
  // once a lesson (probe-mangd (mg-ao) holds the statements with a school that writes minutes). Where it has not, the board reads them itself, as before.
  const corridorFacts = factReads ?? readsOfTransaction(tx);
  const corridor = corridorOfYear(tx, world, corridorFacts);
  const framesAlreadyRead = async (): Promise<{ frames?: Awaited<ReturnType<typeof frameRowsOf>> }> => {
    const rows = corridorFacts.peek<Awaited<ReturnType<typeof frameRowsOf>>>(framesKey(world.schoolId));
    return rows ? { frames: await rows } : {};
  };

  // 1. The clash rule, the förläggningar beside the lessons (L2e).
  const placed = world.placed && items.some((item) => item.lockOnly !== true) ? await world.placed() : undefined;
  const hits: MasterLessonConflict[][] = [];
  for (const item of items) {
    await options.breathe?.();
    if (item.lockOnly === true) {
      hits.push([]);
      continue;
    }
    hits.push(
      await masters.findConflicts(
        tx,
        world.basis,
        { id: item.lesson.id, academicYearId: world.academicYearId, studentGroupId: item.lesson.studentGroupId, subjectId: item.lesson.subjectId },
        item.candidate,
        {
          ...(item.excludeIds ? { excludeIds: item.excludeIds } : {}),
          ...(item.alongside ? { alongside: item.alongside } : {}),
          ...(factReads ? { reads: factReads } : {}),
          corridor,
          ...(placed ? { placed } : {}),
        },
      ),
    );
  }
  const rowsById = new Map((placed?.placements ?? []).map((row) => [row.id, row]));
  const onRow = (hit: MasterLessonConflict): boolean => hit.masterLessonId !== undefined && isRowId(hit.masterLessonId);
  const named = await namesOf(tx, hits.flat().filter((hit) => !onRow(hit)), items);
  const placedWarnings: DayRuleWarning[][] = items.map(() => []);
  items.forEach((item, index) => {
    const groups = new Set([item.lesson.studentGroupId, ...(item.candidate.extraGroupIds ?? [])]);
    const said = (hits[index] ?? []).filter((hit) => !onRow(hit) && (!hit.corridorMinutes || !item.stands || corridorChanged(hit.kind, item.candidate, item.stands)));
    const found = said.map((hit) => clashRefusalOf(hit, hit.masterLessonId === undefined ? undefined : named.get(hit.masterLessonId), groups, item.candidate));
    // Stable: among hits of one rank the first the rule gave stays first.
    found.sort((a, b) => (CLASH_RANK[a.reason] ?? 9) - (CLASH_RANK[b.reason] ?? 9));
    const seen = new Set<string>();
    for (const refusal of found) {
      const key = `${refusal.reason}|${JSON.stringify(refusal.params)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refusals[index]!.push(refusal);
    }
    // The förläggningar: a proposal is refused each row it lands on and a person's change is told of each, once a row and with the heaviest thing it shares. Asked of what the change touches, as
    // the corridor is: a lesson that stands against a row already may be given a room or a lock.
    // A person's change is not told of a changeover Generera does not ask (changeoverAlone): it would take the lesson. A proposal of the machine's leaves it.
    const onRows = (hits[index] ?? []).filter(
      (hit) => onRow(hit) && (!item.stands || meetsRowAnew(hit.kind, item.candidate, item.stands)) && (options.proposal === true || !changeoverAlone(hit, rowsById.get(hit.masterLessonId!)!)),
    );
    for (const params of rowParamsOf(onRows, rowsById, groups, item.candidate, world.academicYearId)) {
      if (options.proposal === true) refusals[index]!.push({ reason: 'PLACEMENT', params });
      else placedWarnings[index]!.push({ code: LESSON_ON_PLACEMENT, params });
    }
  });

  // 2. The board's rules, from facts read once per weekday, for the items that moved where they stand and for the ones asked which rules
  // they stand against (an exemption named). EVERY rule a time breaks is answered, in the order FRAME, LUNCH, GRADE_RULE: an exemption for
  // the ramtid must not hide the lunch, and the refusal that is left says which of the two is still to be answered.
  const exempted: ExemptableRule[][] = items.map(() => []);
  const lunchTaken = new Map<number, LessonRefusalParams>();
  const lunchAlsoTaken = new Map<number, LessonRefusalParams[]>();
  const moved = items.map((item) => !item.stands || placementChanged(item.candidate, item.stands));
  const boardItems = items.flatMap((item, index) => (moved[index] || item.locks === true || (item.exempt?.length ?? 0) > 0 ? [index] : []));
  const boardsOfDays = new Map<number, BoardFacts>();
  if (boardItems.length > 0) {
    const gradeNumbering = world.gradeNumbering ?? (await gradeNumberingOf(tx, world.academicYearId));
    const days = [...new Set(boardItems.map((index) => items[index]!.candidate.dayOfWeek))];
    const boards = boardsOfDays;
    for (const day of days) {
      const groupIds = [
        ...new Set(
          boardItems
            .filter((index) => items[index]!.candidate.dayOfWeek === day)
            .flatMap((index) => [items[index]!.lesson.studentGroupId, ...(items[index]!.candidate.extraGroupIds ?? [])]),
        ),
      ];
      const read = async (ofGroups: readonly string[]) =>
        readBoardFacts(tx, {
          academicYearId: world.academicYearId,
          schoolId: world.schoolId,
          gradeNumbering,
          basis: world.basis,
          groupIds: ofGroups,
          weekday: day,
          ...(await framesAlreadyRead()),
        });
      if (batch) {
        // The facts of a weekday are asked of every group of the year once (a group's meal, its years and the frame it stands in are its own: boardCodeOf asks for the groups of the lesson
        // and no other), so every lesson of the Ta in finds the weekday read, and not one read for each class it is for. A group the year does not have is read as it always was.
        const yearGroups = await batch.once(yearGroupsKey(world.academicYearId), async () => (await tx.studentGroup.findMany({ where: { academicYearId: world.academicYearId }, select: { id: true } })).map((row) => row.id));
        const known = new Set(yearGroups);
        // The board's facts are read ONCE for every weekday, in one reading of the school at one moment (readBoardRaw, as the klasslärare's list reads it for many lessons), and each weekday takes its own out
        // (boardFactsFrom): a colleague who changes a ramtid (a row that every weekday's reading holds) while the question is judged is then seen by every brick or by none, and never by the bricks of one
        // weekday and not by those of another (RPRPRPRPR for a question about two weekdays, scripts/test/g611/inject611.ts).
        boards.set(
          day,
          groupIds.every((id) => known.has(id))
            ? await batch.once(`board|${world.academicYearId}|${day}|${gradeNumbering}`, async () =>
                boardFactsFrom(
                  await batch.once(`boardWeek|${world.academicYearId}`, async () =>
                    readBoardRaw(tx, { academicYearId: world.academicYearId, schoolId: world.schoolId, basis: world.basis, groupIds: yearGroups, weekdays: [1, 2, 3, 4, 5, 6, 7], days: [], ...(await framesAlreadyRead()) }),
                  ),
                  { academicYearId: world.academicYearId, schoolId: world.schoolId, gradeNumbering, basis: world.basis, groupIds: yearGroups, weekday: day },
                ),
              )
            : await read(groupIds),
        );
      } else {
        boards.set(day, await read(groupIds));
      }
    }
    // The engine's refusal of a class with no break (swaps/lunch-break.ts), for the lessons that moved: asked of the locked lessons of the weekday, the lesson itself gone from
    // where it stood. The same reason as the meal's, LUNCH, so a caller that says LUNCH says it, and a sentence that tells which class and why.
    const lunchReads = options.reads ?? readsOfTransaction(tx);
    const lunchRefusals = new Map<number, LessonRefusal>();
    // Ascending weekday, so that the weekday locks of a request with several are taken in the one order whoever asks (g557 L-3).
    const byWeekday = [...boardItems].sort((a, b) => items[a]!.candidate.dayOfWeek - items[b]!.candidate.dayOfWeek || a - b);
    // The lessons the edit moves: their rows are held before the first weekday lock, whatever weekday it is (regeneration-lock.ts lockLunchDays, g568).
    const rowsOfTheEdit = idsOfTheEdit(items);
    for (const index of byWeekday) {
      await options.breathe?.();
      const item = items[index]!;
      // A lesson that is no lock once written (`loose`) is nothing to Generera and on the board all the same, so it is asked when it moves and not when it only stands.
      if (!moved[index] && (item.locks !== true || item.loose === true)) continue;
      const answer = await lunchRefusalOf(tx, world, item, { reads: options.reads, lunchReads, forWrite: options.forWrite === true, lockRows: rowsOfTheEdit, proposal: options.proposal === true });
      if (answer.refusal) lunchRefusals.set(index, answer.refusal);
      if (answer.taken) lunchTaken.set(index, answer.taken);
      if (answer.also) lunchAlsoTaken.set(index, answer.also);
    }
    for (const index of boardItems) {
      await options.breathe?.();
      const item = items[index]!;
      const broken = brokenBoardRules(
        boards.get(item.candidate.dayOfWeek)!,
        [item.lesson.studentGroupId, ...(item.candidate.extraGroupIds ?? [])],
        { dayOfWeek: item.candidate.dayOfWeek, startMinutes: item.candidate.startMinutes, endMinutes: item.candidate.endMinutes },
        // The lesson's weeks: a meal of another part of the läsår is not its meal.
        windowOf(item.candidate),
      );
      // The meal arm may say LUNCH, and the break arm may: one LUNCH, in the board's order, with the break's sentence when the meal has none to say.
      const mealSaidLunch = broken.includes('LUNCH');
      const lunchBreak = lunchRefusals.get(index);
      if (lunchBreak && !mealSaidLunch) broken.push('LUNCH');
      broken.sort((a, b) => BOARD_ORDER.indexOf(a) - BOARD_ORDER.indexOf(b));
      // In the order a row is written in (the names once each), whatever order the request named them.
      exempted[index] = exemptionsOf(item.exempt).filter((rule) => broken.includes(rule));
      // A lesson that stands is asked nothing of the board: what it stands against is for the exemption alone. One that becomes a lock where it stands is asked the class's break alone.
      if (!moved[index]) {
        if (item.locks === true && lunchBreak && !exempted[index]!.includes('LUNCH')) refusals[index]!.push(lunchBreak);
        continue;
      }
      for (const code of broken) {
        if (exempted[index]!.includes(code as ExemptableRule)) continue;
        refusals[index]!.push(code === 'LUNCH' && lunchBreak && !mealSaidLunch ? lunchBreak : { reason: code, params: {} });
      }
    }
  }

  // 2b. The rasts and the day cap, after the board's three: a proposal of the machine's is refused them and a person's own change is told (day-rules-judge.ts).
  const dayRules = new Map<number, DayRuleWarning[]>();
  if (boardItems.length > 0) {
    const found = await dayRulesOfItems({
      tx,
      world,
      items,
      // A change of the weeks alone moves nothing and still brings the lesson to weeks it was not in: the day maximum of those weeks is asked (`placementChanged` reads the dates, not odd or even weeks).
      indexes: boardItems.filter((index) => moved[index] || items[index]!.candidate.recurrence !== items[index]!.stands!.recurrence),
      spansOf: (item) => boardsOfDays.get(item.candidate.dayOfWeek)!.spans,
      reads: options.reads ?? readsOfTransaction(tx),
      held: options.reads,
      ...(options.capByCaller === true ? { capByCaller: true } : {}),
      ...(options.proposal === true ? { proposal: true } : {}),
    });
    for (const [index, { rasts, dayCap }] of found) {
      if (options.proposal === true) {
        for (const params of rasts ?? []) refusals[index]!.push({ reason: 'RAST', params });
        for (const params of dayCap ?? []) refusals[index]!.push({ reason: 'DAY_CAP', params });
      } else {
        dayRules.set(index, [...(rasts ?? []).map((params) => ({ code: LESSON_ON_RAST, params }) as const), ...(dayCap ?? []).map((params) => ({ code: DAY_CAP_PASSED, params }) as const)]);
      }
    }
  }

  // 3. The other schools' hold on the teachers and the room. A hold has no weeks: the generator keeps
  // a shared teacher out of every week of the plan for a lesson elsewhere in odd weeks only, so a lesson
  // of any weeks meets it, and the judge is no looser than the engine.
  const holdItems = items.flatMap((item, index) => (item.stands && !holdsChanged(item.candidate, item.stands) ? [] : [index]));
  if (holdItems.length > 0) {
    const holds = (await holdsOfOtherSchools(tx, world, batch)).holds;
    if (holds.length > 0) {
      for (const index of holdItems) {
        const schools = holdSchools(holds, heldOf(items[index]!));
        if (schools.length > 0) refusals[index]!.push({ reason: 'OTHER_SCHOOL', params: { schools: shortened(schools.join(', '), 200) } });
      }
    }
  }

  return refusals.map((found, index) => ({
    ok: found.length === 0,
    refusals: found,
    exempted: exempted[index]!,
    exemptable: found.length > 0 && found.every((refusal) => isExemptable(refusal.reason)),
    // Told of a write that goes through, and not of one the answer yes is given for: the person has said that about the lunch already.
    ...(found.length === 0 && !exempted[index]!.includes('LUNCH') && lunchTaken.has(index) ? { lunchTaken: lunchTaken.get(index)!, ...(lunchAlsoTaken.has(index) ? { lunchAlsoTaken: lunchAlsoTaken.get(index)! } : {}) } : {}),
    ...(found.length === 0 && (dayRules.has(index) || placedWarnings[index]!.length > 0) ? { dayRules: [...placedWarnings[index]!, ...(dayRules.get(index) ?? [])] } : {}),
  }));
}

/**
 * The engine's refusal of a class with no break, asked of one lesson that lands (swaps/lunch-break.ts): the lesson locked where it lands, in the weeks it runs in, and the lessons that
 * leave (itself, and `excludeIds`) gone from where they stood. The first class that has none, as the refusal LUNCH with the class, the weekday, the school's figures and the period of
 * the läsår it holds in; null when the school has no lunch rule, or every class keeps its break, or had none already ("låt stå"). The judge asks it of every lesson that moves or becomes
 * a lock; the merge of two halves of a lesson asks it alone (lesson-split.service.ts), since it moves nothing the rest of the judge would be asked.
 */
export async function lunchRefusalOf(
  tx: PrismaClient,
  world: JudgeWorld,
  item: JudgeItem,
  options: { reads?: ConflictReads | undefined; lunchReads: ConflictReads; forWrite: boolean; lockRows: readonly string[]; proposal?: boolean },
): Promise<LunchAnswer> {
  const groupIds = [item.lesson.studentGroupId, ...(item.candidate.extraGroupIds ?? [])];
  const alongside = (item.alongside ?? []).map((other) => ({
    id: other.id,
    groupIds: [other.studentGroupId, ...other.extraGroups.map((extra) => extra.studentGroupId)],
    slot: { dayOfWeek: item.candidate.dayOfWeek, startMinutes: minutesOfTime(other.startTime), endMinutes: minutesOfTime(other.endTime) },
    ...(lunchWindowOf(other) ? { window: lunchWindowOf(other)! } : {}),
  }));
  const landing = {
    id: item.lesson.id,
    groupIds,
    slot: { dayOfWeek: item.candidate.dayOfWeek, startMinutes: item.candidate.startMinutes, endMinutes: item.candidate.endMinutes },
    ...(lunchWindowOf(item.candidate) ? { window: lunchWindowOf(item.candidate)! } : {}),
  };
  const leaving = new Set<string>([...(item.lesson.id === null ? [] : [item.lesson.id]), ...(item.excludeIds ?? [])]);
  // The weeks move where the periods begin when the lesson is given other weeks than it has (a new lesson with weeks of its own counts), and a lesson that keeps its weeks and only moves in the day moves
  // nothing there: it is asked of its own weekday and the lunch window, as an undated one is.
  const was = item.stands ? lunchWindowOf(item.stands) : undefined;
  const cutMoves = JSON.stringify(lunchWindowOf(item.candidate) ?? null) !== JSON.stringify(was ?? null) || alongside.some((other) => other.window !== undefined);
  return lunchRefusalOfLandings(tx, world, { weekday: item.candidate.dayOfWeek, groupIds, landings: [landing, ...alongside], leaving, cutMoves, ...(item.loose === true ? { loose: true } : {}) }, options);
}

/**
 * The same question asked of landings said outright: lessons as they will stand, locked where they land and in the weeks they run in, and the lessons that leave. For a change that has no
 * single lesson to name: the two halves of a lesson put together, a lesson cut in two or three (lesson-split.service.ts), where the lesson that stands is replaced by several, all of them
 * at the one hour and for the one class.
 */
export async function lunchRefusalOfLandings(
  tx: PrismaClient,
  world: JudgeWorld,
  input: {
    weekday: number;
    groupIds: readonly string[];
    landings: readonly LunchLanding[];
    leaving: ReadonlySet<string>;
    /** The change moves where the periods begin (the weeks of a lesson are cut, put together or changed): it is asked wherever it lies. Left out: whenever a landing has weeks of its own (a lesson cut in two or put together). */
    cutMoves?: boolean;
    /** A lesson cut in two or three, or two halves put together: the refusal says so. */
    change?: 'CUT' | 'MERGED';
    /** The lesson that lands is no lock once written (JudgeItem.loose): Generera is not asked of it. */
    loose?: boolean;
  },
  options: { reads?: ConflictReads | undefined; lunchReads: ConflictReads; forWrite: boolean; lockRows: readonly string[]; proposal?: boolean },
): Promise<LunchAnswer> {
  const datedLanding = input.landings.some((landing) => landing.window !== undefined);
  const rule = await readLunchBreakRule(
    tx,
    {
      academicYearId: world.academicYearId,
      schoolId: world.schoolId,
      basis: world.basis,
      weekday: input.weekday,
      groupIds: input.groupIds,
      landings: input.landings.map((landing) => ({ startMinutes: landing.slot.startMinutes, endMinutes: landing.slot.endMinutes })),
      ...(datedLanding ? { datedLanding: true } : {}),
      ...((input.cutMoves ?? datedLanding) ? { cutMoves: true } : {}),
      ...(options.forWrite ? { lockDay: true, lockRows: options.lockRows } : {}),
    },
    options.lunchReads,
    options.reads !== undefined,
  );
  if (rule === null) return { refusal: null, taken: null };
  // The school's own hours are part of the rule (class-lunch.ts): a class closed the whole window on that weekday is owed no meal and is refused nothing, and one with a reservation or a frame in part of it
  // is asked with what is left. They are read with the rule, since they change the answer in both directions.
  // The class that lacks the break is named once: the first, by class and day.
  const paramsOf = (found: readonly LunchBreakVerdict[]): LessonRefusalParams | null => (found[0] ? lunchParamsOf(found[0], rule.rule, input.change) : null);
  const refused = (params: LessonRefusalParams | null): LunchAnswer => ({ refusal: params ? { reason: 'LUNCH', params } : null, taken: null });
  if (options.proposal === true) {
    // A proposal is refused under either question. `board` tells its sentence which: a break that only the week as it stands loses is no refusal of Generera's.
    const kept = paramsOf(rule.introducedBy(input.landings, input.leaving));
    if (kept) return refused(kept);
    const onBoard = paramsOf(rule.introducedOnBoard(input.landings, input.leaving));
    return refused(onBoard && onBoard['noBreak'] !== undefined ? { ...onBoard, board: 1 } : onBoard);
  }
  if (input.loose !== true) {
    const kept = paramsOf(rule.introducedBy(input.landings, input.leaving));
    if (kept) return refused(kept);
  }
  // Every class the landing takes the break from: the rule has found them all, and the sentence is one a class.
  const onBoard = rule.introducedOnBoard(input.landings, input.leaving);
  return { refusal: null, taken: paramsOf(onBoard), ...(onBoard.length > 1 ? { also: onBoard.slice(1).map((found) => lunchParamsOf(found, rule.rule, input.change)) } : {}) };
}

const NO_MEALS: BoardFacts['sittings'] = new Map();
/** The order the board's rules are told in: the ramtid first (brokenBoardRules). */
const BOARD_ORDER: readonly BoardCode[] = ['FRAME', 'LUNCH', 'GRADE_RULE'];

/**
 * EVERY rule among FRAME, LUNCH and GRADE_RULE a landing breaks, in that order. boardCodeOf (swaps/board-rules.ts, the one reading of the three)
 * answers the first only, so each is asked of the facts with the other two taken away: one reading of a ramtid, a meal and a rule on årskurser,
 * and no second.
 */
function brokenBoardRules(facts: BoardFacts, groups: readonly string[], to: SwapSlot, window: ReturnType<typeof windowOf>): BoardCode[] {
  const only = (rule: BoardCode): BoardFacts => ({
    ...facts,
    frames: rule === 'FRAME' ? facts.frames : [],
    sittings: rule === 'LUNCH' ? facts.sittings : NO_MEALS,
    gradeRules: rule === 'GRADE_RULE' ? facts.gradeRules : [],
  });
  return (['FRAME', 'LUNCH', 'GRADE_RULE'] as const).filter((rule) => boardCodeOf(only(rule), groups, to, window) === rule);
}

/** The lessons the clash rule named, called by class and subject, and where they stand (a card's own movers: where they will). */
async function namesOf(tx: PrismaClient, hits: readonly MasterLessonConflict[], items: readonly JudgeItem[]): Promise<Map<string, NamedLesson>> {
  const ids = [...new Set(hits.flatMap((hit) => (hit.masterLessonId === undefined ? [] : [hit.masterLessonId])))];
  const out = new Map<string, NamedLesson>();
  if (ids.length === 0) return out;
  const rows = await tx.masterLesson.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      dayOfWeek: true,
      startTime: true,
      endTime: true,
      studentGroupId: true,
      subject: { select: { name: true } },
      studentGroup: { select: { name: true } },
      extraGroups: { select: { studentGroupId: true } },
    },
  });
  // A mover of a card stands, for the judge, where the card lands: its own `alongside` row says so.
  const moving = new Map<string, { item: JudgeItem; row: DayLesson }>();
  for (const item of items) for (const row of item.alongside ?? []) moving.set(row.id, { item, row });
  for (const row of rows) {
    const mover = moving.get(row.id);
    out.set(row.id, {
      groupIds: new Set([row.studentGroupId, ...row.extraGroups.map((entry) => entry.studentGroupId)]),
      className: shortened(row.studentGroup.name, NAME_LIMIT),
      subjectName: shortened(row.subject.name, NAME_LIMIT),
      day: mover ? mover.item.candidate.dayOfWeek : row.dayOfWeek,
      start: minutesOfTime(mover ? mover.row.startTime : row.startTime),
      end: minutesOfTime(mover ? mover.row.endTime : row.endTime),
    });
  }
  // A lesson the judge was told of beside the candidate and the database does not hold: the lessons of a version a restore would write (schedule-version-check.service.ts), which are
  // written nowhere yet. It is named from the row it came in, where it would stand.
  for (const id of ids) {
    const mover = moving.get(id);
    if (!mover || out.has(id) || mover.row.studentGroup === undefined) continue;
    out.set(id, {
      groupIds: new Set([mover.row.studentGroupId, ...mover.row.extraGroups.map((entry) => entry.studentGroupId)]),
      className: shortened(mover.row.studentGroup.name, NAME_LIMIT),
      subjectName: shortened(mover.row.subject.name, NAME_LIMIT),
      day: mover.item.candidate.dayOfWeek,
      start: minutesOfTime(mover.row.startTime),
      end: minutesOfTime(mover.row.endTime),
    });
  }
  return out;
}

export async function gradeNumberingOf(tx: PrismaClient, academicYearId: string): Promise<GradeNumbering> {
  // The year's numbering of its grades is what no lesson a Ta in writes changes: read once for the transaction of a Ta in (write-batch.ts), as a hand edit reads it.
  const read = async (): Promise<GradeNumbering> => {
    const year = await tx.academicYear.findUnique({ where: { id: academicYearId }, select: { gradeNumbering: true } });
    return (year?.gradeNumbering as GradeNumbering | undefined) ?? 'NIOARIG';
  };
  const batch = batchOf(tx);
  return batch ? batch.once(`gradeNumbering|${academicYearId}`, read) : read();
}
