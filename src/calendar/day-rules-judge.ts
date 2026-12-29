import type { PrismaClient } from '@prisma/client';
import { pairsOf, ruledWeeksOf, type Pair, type RuledWeek } from '../common/placement-locks';
import { capWeeksFor, capWeeksOfYear, dayCapPassed, isDatedLesson, type CapLesson, type CapWeek } from './board-day-cap';
import { askedTimesOf } from './board-rast-before';
import { rastBlocksOf, rastHit, rastTaken, type RastBlock } from './board-rasts';
import type { ConflictReads } from './conflict-reads';
import type { JudgeItem, JudgeWorld, LessonRefusalParams } from './lesson-judge';
import { LUNCH_SETTING_SELECT, readDayEntries, readRowsOfYear, type DayEntry } from './lunch-break-reads';
import { noteAskingRast } from './ruled-writes';
import { readYearSchoolDays } from './school-weeks';

/*
 * RASTERNA OCH DAGSTAKET, FOR THE JUDGE: what a lesson laid or moved by one item of the judge breaks of the two, read from the database.
 *
 * The board's proposals are refused both and a person's own change is told (lesson-judge.ts makes the difference; this file only finds). The rules themselves are board-rasts.ts and
 * board-day-cap.ts, which the board held in memory asks too (swaps/swap-context.ts).
 *
 * A rast that asks for a lesson BEFORE it is not asked here: it is a matter of a whole day and of the finished week (swaps/week-rules-of-a-write.ts). This file only notes that one does.
 *
 * WHAT IS READ. The school's rasts (one statement, once for the reads in hand). The setting, which is the lunch rule's row and costs no statement of its own where the lunch is asked. Only a
 * school with a cap reads more: the weekday's lessons and förläggningar (readDayEntries, shared with the lunch rule where the reads are kept), the läsår's days only for a dated lesson,
 * and a group's name only when something is found.
 */

export const LESSON_ON_RAST = 'LESSON_ON_RAST';
export const DAY_CAP_PASSED = 'DAY_CAP_PASSED';
export const NO_LESSON_BEFORE_RAST = 'NO_LESSON_BEFORE_RAST';
/** A person's own change that lands on a förläggning (lesson-judge.ts): Generera refuses the week until one of the two is moved. A proposal of the machine's is refused PLACEMENT instead. */
export const LESSON_ON_PLACEMENT = 'LESSON_ON_PLACEMENT';

/** What a person's own edit is told beside the write: it lays a lesson on a rast or a förläggning, brings a day past "Max lektioner per dag", or leaves a day with no lesson before a rast that asks for one. */
export interface DayRuleWarning {
  code: typeof LESSON_ON_RAST | typeof DAY_CAP_PASSED | typeof NO_LESSON_BEFORE_RAST | typeof LESSON_ON_PLACEMENT;
  params: LessonRefusalParams;
}

export interface DayRuleFinding {
  /** The rasts the lesson lies on: className, day, rast, start, end (the school's own clock). The first only for a proposal, which is refused for it; every class the change brings on one for a person. */
  rasts?: LessonRefusalParams[];
  /** Every group the change brings past the cap: className, day, count, cap. */
  dayCap?: LessonRefusalParams[];
}

export interface DayRuleInput {
  tx: PrismaClient;
  world: JudgeWorld;
  items: readonly JudgeItem[];
  /** The items the lesson moved or became new for, by index. */
  indexes: readonly number[];
  /** group -> its years in NIOARIG, for the weekday of an item (the board facts'). */
  spansOf: (item: JudgeItem) => ReadonlyMap<string, readonly [number, number]>;
  /** Where what the transaction does not write is kept: the rasts, the setting, the förläggningar, the läsår. */
  reads: ConflictReads;
  /** Where the weekday's lessons are kept when the caller's laid lessons are not in the database (the fill); absent for a caller that writes between judgements, which reads them again each time. */
  held?: ConflictReads | undefined;
  /** The caller counts "Max lektioner per dag" itself (mass-edit.service.ts, board-fill.service.ts), so no day is read for it here. */
  capByCaller?: boolean;
  /** The place is the machine's: it is refused the first rast it lies on, whether or not the lesson lay there before. A person's change is told only what it brings in. */
  proposal?: boolean;
}

const dayText = (date: Date | null | undefined): string | null => (date == null ? null : date.toISOString().slice(0, 10));

/** Where the class had the lesson on the day the change lays it on, or null: it is new to the class's day. */
function heldBefore(item: JudgeItem, groupId: string): JudgeItem['stands'] | null {
  const { candidate, stands } = item;
  if (!stands || stands.dayOfWeek !== candidate.dayOfWeek) return null;
  return groupId === item.lesson.studentGroupId || (stands.extraGroupIds ?? []).includes(groupId) ? stands : null;
}

/** A change that lays the lesson somewhere a rast can be: new, or moved in the day, or given a group it did not have. */
function takesTheHour(item: JudgeItem): boolean {
  const { candidate, stands } = item;
  if (!stands) return true;
  if (candidate.dayOfWeek !== stands.dayOfWeek || candidate.startMinutes !== stands.startMinutes || candidate.endMinutes !== stands.endMinutes) return true;
  const had = new Set(stands.extraGroupIds ?? []);
  return (candidate.extraGroupIds ?? []).some((id) => !had.has(id));
}

interface Hit {
  index: number;
  groupId: string;
  rast?: RastBlock;
  count?: number;
}

export async function dayRulesOfItems(input: DayRuleInput): Promise<Map<number, DayRuleFinding>> {
  const { tx, world, items, indexes, reads } = input;
  const found = new Map<number, DayRuleFinding>();
  if (indexes.length === 0) return found;

  const rasts = await reads.rastsOfSchool(world.schoolId, async () =>
    tx.rast.findMany({ where: { schoolId: world.schoolId }, select: { name: true, minGradeLevel: true, maxGradeLevel: true, dayOfWeek: true, startTime: true, endTime: true, requiresLessonBefore: true } }),
  );
  const asked = askedTimesOf(rasts);
  if (asked !== null) noteAskingRast(tx, asked);
  const cap = input.capByCaller ? null : await dayCapOf(tx, world.schoolId, reads);

  const hits: Hit[] = [];
  const entriesOf = new Map<number, DayEntry[]>();
  let weeksOfTheYear: readonly CapWeek[] | null | undefined;
  for (const index of indexes) {
    const item = items[index]!;
    const { candidate } = item;
    const day = candidate.dayOfWeek;
    const groups = [...new Set([item.lesson.studentGroupId, ...(candidate.extraGroupIds ?? [])])];

    if (rasts.length > 0 && takesTheHour(item)) {
      const spans = input.spansOf(item);
      for (const groupId of groups) {
        const span = spans.get(groupId);
        if (!span) continue;
        const blocks = rastBlocksOf(rasts, { min: span[0], max: span[1] }, day);
        const hit = input.proposal === true ? rastHit(blocks, candidate.startMinutes, candidate.endMinutes) : rastTaken(blocks, candidate, heldBefore(item, groupId) ?? null);
        if (!hit) continue;
        hits.push({ index, groupId, rast: hit });
        if (input.proposal === true) break;
      }
    }

    if (cap === null) continue;
    let entries = entriesOf.get(day);
    if (!entries) {
      entries = await readDayEntries(tx, { academicYearId: world.academicYearId, schoolId: world.schoolId, weekday: day }, input.held ?? reads, input.held !== undefined);
      entriesOf.set(day, entries);
    }
    const leaving = new Set([...(item.lesson.id === null ? [] : [item.lesson.id]), ...(item.excludeIds ?? [])]);
    // The pairs of the year and not of the day: the lesson moved may have its row on another day.
    const { countedByRow, apart } = await readRowsOfYear(tx, { academicYearId: world.academicYearId, schoolId: world.schoolId }, input.held ?? reads);
    const weeks = ruledWeeksOf(pairsOf(countedByRow, apart))([item.lesson.id, ...leaving, ...(item.alongside ?? []).map((other) => other.id)]);
    const landing: CapLesson = { startDate: dayText(candidate.startDate), endDate: dayText(candidate.endDate), recurrence: candidate.recurrence ?? null };
    for (const groupId of groups) {
      let count: number | null = null;
      for (const week of weeks) {
        const standing = entries.filter((entry) => !week.skips(entry.id) && entry.groupIds.includes(groupId));
        const beside = (item.alongside ?? [])
          .filter((other) => !week.skips(other.id) && (other.studentGroupId === groupId || other.extraGroups.some((extra) => extra.studentGroupId === groupId)))
          .map((other): CapLesson => ({ startDate: dayText(other.startDate), endDate: dayText(other.endDate), recurrence: other.recurrence }));
        const lands = item.lesson.id === null || !week.skips(item.lesson.id);
        const after: CapLesson[] = [...standing.filter((entry) => !leaving.has(entry.id)), ...beside, ...(lands ? [landing] : [])];
        if (after.length <= cap) continue;
        const all = [...standing, ...after];
        if (weeksOfTheYear === undefined && all.some(isDatedLesson)) {
          const year = await reads.once(`lunchYear|${world.academicYearId}`, () => readYearSchoolDays(tx, world.academicYearId));
          weeksOfTheYear = year ? capWeeksOfYear(year) : null;
        }
        const held = dayCapPassed(standing, after, cap, day, capWeeksFor(all, () => weeksOfTheYear ?? null));
        if (held !== null && (count === null || held > count)) count = held;
      }
      if (count !== null) hits.push({ index, groupId, count });
    }
  }
  if (hits.length === 0) return found;

  // The year's names, once for the transaction: a mass edit asks lesson by lesson, and a statement for each lesson that is told of a rast would be over its budget.
  const named = await reads.once(`dayRuleNames|${world.academicYearId}`, async () => tx.studentGroup.findMany({ where: { academicYearId: world.academicYearId }, select: { id: true, name: true } }));
  const names = new Map(named.map((group) => [group.id, group.name]));
  for (const hit of hits) {
    const day = items[hit.index]!.candidate.dayOfWeek;
    const className = names.get(hit.groupId) ?? '';
    const finding = found.get(hit.index) ?? {};
    if (hit.rast) (finding.rasts ??= []).push({ className, day, rast: hit.rast.name, start: hit.rast.from, end: hit.rast.to });
    else (finding.dayCap ??= []).push({ className, day, count: hit.count!, cap: cap! });
    found.set(hit.index, finding);
  }
  return found;
}

/** What the days hold, for a change of many lessons that counts the cap before and after itself: the entries of each weekday, read with `reads` (readDayEntries). */
export async function readCapDays(tx: PrismaClient, world: Pick<JudgeWorld, 'academicYearId' | 'schoolId'>, weekdays: readonly number[], reads: ConflictReads): Promise<Map<number, DayEntry[]>> {
  const days = new Map<number, DayEntry[]>();
  for (const weekday of weekdays) days.set(weekday, await readDayEntries(tx, { academicYearId: world.academicYearId, schoolId: world.schoolId, weekday }, reads, true));
  return days;
}

/**
 * The weeks a rule is held in for a change that turned `before` into `after`, each state read by its own pairing. A lesson that does not stand in one as it stands in the other is moved.
 */
export function weeksOfChange(before: ReadonlyMap<number, DayEntry[]>, after: ReadonlyMap<number, DayEntry[]>): Array<{ before: RuledWeek; after: RuledWeek }> {
  const read = (state: ReadonlyMap<number, DayEntry[]>) => {
    const stands = new Map<string, string>();
    const pairs: Pair[] = [];
    for (const [day, entries] of state) {
      for (const entry of entries) {
        if (entry.pair) pairs.push(entry.pair);
        stands.set(`${entry.id}|${day}|${entry.startMinutes}|${entry.endMinutes}|${entry.startDate}|${entry.endDate}|${entry.recurrence}|${entry.groupIds.join()}`, entry.id);
      }
    }
    return { stands, pairs };
  };
  const had = read(before);
  const has = read(after);
  const moved = [[had, has], [has, had]].flatMap(([one, other]) => [...one!.stands].filter(([signature]) => !other!.stands.has(signature)).map(([, id]) => id));
  const was = ruledWeeksOf(had.pairs)(moved);
  const is = ruledWeeksOf(has.pairs)(moved);
  // A state with one week has pairs that all say the same: its one week is both.
  return Array.from({ length: Math.max(was.length, is.length) }, (_, at) => ({ before: was[at] ?? was[0]!, after: is[at] ?? is[0]! }));
}

/**
 * The days a change of many lessons brought past "Max lektioner per dag" (DAY_CAP_PASSED), asked of the finished week against the week as it stood and not of each lesson as it was written: a
 * swap of two days is no day brought past the cap, though the first of the two writes holds one too many for a moment.
 */
export async function dayCapBrought(
  tx: PrismaClient,
  world: Pick<JudgeWorld, 'academicYearId' | 'schoolId'>,
  reads: ConflictReads,
  before: ReadonlyMap<number, DayEntry[]>,
  after: ReadonlyMap<number, DayEntry[]>,
  cap: number,
): Promise<DayRuleWarning[]> {
  let weeksOfTheYear: readonly CapWeek[] | null | undefined;
  const hits: Array<{ groupId: string; day: number; count: number }> = [];
  const weeks = weeksOfChange(before, after);
  for (const [day, entries] of after) {
    const had = before.get(day) ?? [];
    for (const groupId of new Set(entries.flatMap((entry) => entry.groupIds))) {
      let count: number | null = null;
      for (const week of weeks) {
        const now = entries.filter((entry) => !week.after.skips(entry.id) && entry.groupIds.includes(groupId));
        if (now.length <= cap) continue;
        const was = had.filter((entry) => !week.before.skips(entry.id) && entry.groupIds.includes(groupId));
        const all = [...was, ...now];
        if (weeksOfTheYear === undefined && all.some(isDatedLesson)) {
          const year = await reads.once(`lunchYear|${world.academicYearId}`, () => readYearSchoolDays(tx, world.academicYearId));
          weeksOfTheYear = year ? capWeeksOfYear(year) : null;
        }
        const held = dayCapPassed(was, now, cap, day, capWeeksFor(all, () => weeksOfTheYear ?? null));
        if (held !== null && (count === null || held > count)) count = held;
      }
      if (count !== null) hits.push({ groupId, day, count });
    }
  }
  if (hits.length === 0) return [];
  const named = await tx.studentGroup.findMany({ where: { id: { in: [...new Set(hits.map((hit) => hit.groupId))] } }, select: { id: true, name: true } });
  const names = new Map(named.map((group) => [group.id, group.name]));
  return hits.map(({ groupId, day, count }) => ({ code: DAY_CAP_PASSED, params: { className: names.get(groupId) ?? '', day, count, cap } }));
}

/** The school's "Max lektioner per dag", from the setting the reads in hand share with the lunch rule; null without one. */
export async function dayCapOf(tx: PrismaClient, schoolId: string, reads: ConflictReads): Promise<number | null> {
  const setting = await reads.once(`lunchSetting|${schoolId}`, async () => tx.lunchSetting.findUnique({ where: { schoolId }, select: LUNCH_SETTING_SELECT }));
  return setting?.maxLessonsPerDayPerGroup ?? null;
}

/** The warnings of the day rules for an edit's verdicts, each once: the members of a card fill the same day. A day is said once, with the fullest count. */
export function dayRuleWarningsOf(verdicts: ReadonlyArray<{ dayRules?: DayRuleWarning[] }>): DayRuleWarning[] {
  const seen = new Map<string, DayRuleWarning>();
  for (const { dayRules } of verdicts) {
    for (const warning of dayRules ?? []) {
      const { code, params } = warning;
      const key = code === DAY_CAP_PASSED ? `${code}|${params['className']}|${params['day']}` : `${code}|${JSON.stringify(params)}`;
      const had = seen.get(key);
      if (!had || Number(had.params['count'] ?? 0) < Number(params['count'] ?? 0)) seen.set(key, warning);
    }
  }
  return [...seen.values()];
}
