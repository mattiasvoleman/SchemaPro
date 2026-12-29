import { DAY_END_MINUTES, DAY_START_MINUTES, SLOT_MINUTES } from '../common/solver-grid';
import type { TeachingLesson, YearSpan } from '../common/teacher-day';
import { firstWeek } from '../common/week-rules';
import { rastsForSpan, type RastRow } from './rasts-for-span';

/*
 * RASTEN SOM KRÄVER EN LEKTION FÖRE SIG, as the board's rule: what the generator asks of a group's day (scheduler_solver.py `_asked_stretches`, `_locks_in_stretch`, `_locked_after`).
 *
 * A rast with `requiresLessonBefore` asks one thing of each group, on each weekday its frames leave open: if the group, or one that shares a pupil with it, has a lesson that starts at or after
 * the rast's end, one of theirs also lies wholly in the stretch before the rast. The stretch starts where the break before it ends or where the frame opens. When the school's whole lunch window
 * lies inside it, it starts no sooner than the group can have eaten: the earliest end of its meal, the school's window and the stage's servings read.
 *
 * Rows are merged as the engine merges them (rasts.py blocks_with_demand): rows that overlap or touch are one break, which asks if any of its rows asks. Times are cut to the engine's five
 * minutes, outward for a rast and inward for a frame or a serving.
 *
 * PURE. The group's years and its frame's window are the caller's.
 */

export type AskingRast = RastRow & { requiresLessonBefore?: boolean };

/** Whether any rast of the school asks for a lesson before it. A school with none is asked nothing. */
export const asksALessonBefore = (rasts: readonly AskingRast[] | undefined): boolean => rasts !== undefined && rasts.some((rast) => rast.requiresLessonBefore === true);

export interface AskedStretch {
  /** A lesson before the rast starts at `from` or later and ends by `to`: minutes since midnight. */
  from: number;
  to: number;
  /** The rast's end: a lesson that starts here or later means the group is still at school. */
  after: number;
  /** What the school calls the rast. */
  rast: string;
}

export interface StretchInput {
  rasts: readonly AskingRast[];
  /** The group's years, in NIOARIG. */
  years: { min: number; max: number };
  dayOfWeek: number;
  /** The hours the frames leave the group that day, or null when they close it (swap-gaps.ts frameWindow). */
  frame: readonly [number, number] | null;
  /** The school's lunch window and the meal's length, or null without a lunch rule. */
  lunch: { start: number; end: number; minutes: number } | null;
  servings: ReadonlyArray<{ min: number; max: number; day: number | null; start: number; end: number }>;
}

const minutesOf = (time: Date): number => time.getUTCHours() * 60 + time.getUTCMinutes();
const down = (minutes: number): number => Math.floor(minutes / SLOT_MINUTES) * SLOT_MINUTES;
const up = (minutes: number): number => Math.ceil(minutes / SLOT_MINUTES) * SLOT_MINUTES;

interface Break {
  start: number;
  end: number;
  /** The name of the first row in it that asks, or null when none does. */
  asks: string | null;
}

function breaksOf(rasts: readonly AskingRast[], years: StretchInput['years'], dayOfWeek: number): Break[] {
  const rows = (rastsForSpan([...rasts], years, dayOfWeek) as AskingRast[])
    .map((rast): Break => ({
      start: Math.max(down(minutesOf(rast.startTime)), DAY_START_MINUTES),
      end: Math.min(up(minutesOf(rast.endTime)), DAY_END_MINUTES),
      asks: rast.requiresLessonBefore === true ? rast.name : null,
    }))
    .filter((block) => block.end > block.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Break[] = [];
  for (const block of rows) {
    const last = merged[merged.length - 1];
    if (last && block.start <= last.end) {
      last.end = Math.max(last.end, block.end);
      last.asks ??= block.asks;
    } else merged.push({ ...block });
  }
  return merged;
}

/** The first minute the group's meal can be over (`_earliest_meal_end`): the school's window, or the first start its servings leave when that is later, and the meal's length. */
function earliestMealEnd({ lunch, servings, years, dayOfWeek }: StretchInput): number {
  if (lunch === null) return 0;
  const matching = servings.filter((serving) => !(years.max < serving.min || years.min > serving.max));
  const today = matching.filter((serving) => serving.day === dayOfWeek);
  const starts = (today.length > 0 ? today : matching.filter((serving) => serving.day === null))
    .filter((serving) => down(serving.end) - up(serving.start) >= lunch.minutes)
    .map((serving) => up(serving.start));
  return Math.max(lunch.start, starts.length > 0 ? Math.min(...starts) : lunch.start) + lunch.minutes;
}

/** The earliest minute a rast that asks ends: no stretch wants a lesson of a day whose lessons all start before it. Infinity when none asks. */
export const firstAskedEnd = (rasts: readonly AskingRast[] | undefined): number =>
  Math.min(...(rasts ?? []).filter((rast) => rast.requiresLessonBefore === true).map((rast) => Math.min(up(minutesOf(rast.endTime)), DAY_END_MINUTES)));

/**
 * The times that decide whether a write can bring a day to miss its lesson before a rast: a lesson can only be one AFTER a rast that asks from `firstEnd`, can only have been one BEFORE such a
 * rast while it started earlier than `lastStart`, and from `lastEnd` (the latest end of ANY rast, which the merged breaks do not pass) it is after every one that asks and before none. Each
 * lies outside what the merged breaks and the engine's five minutes can make of the rows, never inside. Null when none asks.
 */
export interface AskedTimes {
  firstEnd: number;
  lastStart: number;
  lastEnd: number;
}

export function askedTimesOf(rasts: readonly AskingRast[] | undefined): AskedTimes | null {
  if (!asksALessonBefore(rasts)) return null;
  const starts = rasts!.filter((rast) => rast.requiresLessonBefore === true).map((rast) => minutesOf(rast.startTime));
  return { firstEnd: firstAskedEnd(rasts), lastStart: Math.max(...starts), lastEnd: Math.max(...rasts!.map((rast) => up(minutesOf(rast.endTime)))) };
}

/** The stretches the rasts ask a lesson of, that weekday: none on a day the frames close. */
export function askedStretchesOf(input: StretchInput): AskedStretch[] {
  const { frame, lunch } = input;
  if (frame === null) return [];
  const opening = Math.max(up(frame[0]), DAY_START_MINUTES);
  if (Math.min(down(frame[1]), DAY_END_MINUTES) <= opening) return [];
  const breaks = breaksOf(input.rasts, input.years, input.dayOfWeek);
  return breaks.flatMap((block) => {
    if (block.asks === null) return [];
    const opens = Math.max(opening, ...breaks.filter((other) => other.end <= block.start).map((other) => other.end));
    const holdsTheLunch = lunch !== null && opens <= lunch.start && lunch.end <= block.start;
    return [{ from: holdsTheLunch ? Math.max(opens, earliestMealEnd(input)) : opens, to: block.start, after: block.end, rast: block.asks }];
  });
}

interface Hours {
  startMinutes: number;
  endMinutes: number;
}

/** Whether the lesson lies before the stretch's rast, so that it is the lesson the rast asks for. */
export const liesBefore = (stretch: AskedStretch, lesson: Hours): boolean => down(lesson.startMinutes) >= stretch.from && up(lesson.endMinutes) <= stretch.to;

/** A lesson of every week of the year: what holds with it holds in each, and no week need be read for it. */
export const runsEveryWeek = (lesson: Pick<TeachingLesson, 'recurrence' | 'startDate' | 'endDate'>): boolean => (lesson.recurrence ?? 'ALL_WEEKS') === 'ALL_WEEKS' && !lesson.startDate && !lesson.endDate;

/** Whether a day's lessons, one real week of them, leave the rast without the lesson it asks for: one starts after it and none lies before it. */
export function missesLessonBefore(stretch: AskedStretch, lessons: readonly Hours[]): boolean {
  return lessons.some((lesson) => down(lesson.startMinutes) >= stretch.after) && !lessons.some((lesson) => liesBefore(stretch, lesson));
}

/**
 * The first of the stretches a group's day comes to miss and did not, in some real week, or null: the lessons of the group and of those that share its pupils, as they stand `before` and `after`.
 * A week that misses one already is not locked by it, and a day whose lessons after the rast are gone misses nothing.
 */
export function lessonBeforeLost(stretches: readonly AskedStretch[], before: readonly TeachingLesson[], after: readonly TeachingLesson[], year?: YearSpan): AskedStretch | null {
  // With no lesson left after a rast, or one every week before it, no week can miss it, and no week need be read.
  const asked = stretches.filter((stretch) => after.some((lesson) => down(lesson.startMinutes) >= stretch.after) && !after.some((lesson) => runsEveryWeek(lesson) && liesBefore(stretch, lesson)));
  if (asked.length === 0) return null;
  const lost = (was: readonly TeachingLesson[], now: readonly TeachingLesson[]) => asked.find((stretch) => missesLessonBefore(stretch, now) && !missesLessonBefore(stretch, was)) ?? null;
  // Where every lesson of the day runs every week, one reading is all of them. The fill's planner asks this of every start of every brick (L2c): read week by week it took nine tenths of its time.
  if (before.every(runsEveryWeek) && after.every(runsEveryWeek)) return lost(before, after);
  return firstWeek(before, after, year, lost);
}
