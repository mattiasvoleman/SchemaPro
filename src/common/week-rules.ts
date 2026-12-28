import { distributionBreaches, hasDistributionRule, type DistributionRule } from './subject-distribution';
import { teacherDayBreaches, unionMinutes, weeksOf, NO_TEACHER_DAY_RULE, type TeacherDayRule, type TeachingLesson, type YearSpan } from './teacher-day';

/*
 * ÄMNESFÖRDELNINGEN AND LÄRARENS DAG ON WHAT THE BOARD PROPOSES: A PROPOSAL MAY NOT MAKE THE WEEK WORSE THAN IT WAS.
 *
 * The generator holds both as hard rules and a hand edit is warned (subject-distribution.ts, teacher-day.ts). What the board proposes is the machine's, so it is held hard there too:
 * a proposal brings no post and no teacher further over its rule than the week had it. A week that breaks a rule already is not locked by it, and moving away from a breach is always free.
 *
 * WORSE IS ASKED WEEK BY WEEK, AND PER POST, PER TEACHER AND PER DAY. The breach functions answer with the worst week of each day, which does not say whether anything grew: the odd
 * weeks may be over already while the proposal is what takes the even weeks over. So each real week is asked twice, as it was and as the proposal leaves it, with the same two functions
 * (no third count). A move that mends one breach and makes another is a new breach: the days are never summed.
 *
 *   PER_DAY     more lessons over the cap on a weekday, in some week
 *   DAYS_APART  a pair of weekdays closer than the rule allows that the week did not hold
 *   DAILY_CAP   more of the teacher's minutes over the cap on a weekday (their union, as teacher-day.ts counts)
 *   WORK_DAYS   more teaching days over the limit
 *
 * The limit for teaching in a row (Sammanhängande undervisning) is a wish to the generator and stays one here.
 *
 * PER REAL WEEK, WHERE THE GENERATOR IS STRICTER. The engine counts a post's kept lessons on a weekday whatever their weeks (lockedDays has none), so a post whose lessons go different
 * weeks may get less room there than here. The board never allows less than the engine does.
 */

export type DistributionWorse =
  | { kind: 'PER_DAY'; dayOfWeek: number; count: number; max: number }
  | { kind: 'DAYS_APART'; firstDay: number; secondDay: number; min: number };

export type TeacherDayWorse = { kind: 'DAILY_CAP'; dayOfWeek: number; minutes: number; cap: number } | { kind: 'WORK_DAYS'; days: number; max: number };

/** The weekdays of the lessons of `after` that are not of `before` (the same object, or it has arrived). */
function arrivingDays(before: readonly TeachingLesson[], after: readonly TeachingLesson[]): Set<number> {
  const stood = new Set(before);
  return new Set(after.filter((lesson) => !stood.has(lesson)).map((lesson) => lesson.dayOfWeek));
}

/** The first week of `before` and `after` together in which `worse` finds something. The weeks are those the two read together (teacher-day.ts weeksOf), inside the year when it is known. */
export function firstWeek<T>(
  before: readonly TeachingLesson[],
  after: readonly TeachingLesson[],
  year: YearSpan | undefined,
  worse: (was: TeachingLesson[], now: TeachingLesson[]) => T | null,
): T | null {
  const sides = [...before.map((lesson) => ({ lesson, ...lesson, proposed: false })), ...after.map((lesson) => ({ lesson, ...lesson, proposed: true }))];
  for (const week of weeksOf(sides, year)) {
    const found = worse(
      week.filter((entry) => !entry.proposed).map((entry) => entry.lesson),
      week.filter((entry) => entry.proposed).map((entry) => entry.lesson),
    );
    if (found !== null) return found;
  }
  return null;
}

/** Whether the post's lessons as they stand `after` break its rule further than `before`, in some week: the first way they do, or null. */
export function distributionWorsened(rule: DistributionRule, before: readonly TeachingLesson[], after: readonly TeachingLesson[], year?: YearSpan): DistributionWorse | null {
  if (!hasDistributionRule(rule)) return null;
  // All the lessons at once is more than any week holds: a rule that holds against them holds in every week, and no week need be read.
  const everyWeek = after.map((lesson) => ({ id: lesson.id, dayOfWeek: lesson.dayOfWeek }));
  // Only a day a lesson arrives on can grow, and only a pair with such a day can be new: a breach that holds none of them is as old as the week.
  const arriving = arrivingDays(before, after);
  if (!distributionBreaches(rule, everyWeek).some((breach) => (breach.kind === 'PER_DAY' ? arriving.has(breach.dayOfWeek) : arriving.has(breach.firstDay) || arriving.has(breach.secondDay)))) return null;
  return firstWeek(before, after, year, (was, now): DistributionWorse | null => {
    const had = distributionBreaches(rule, was);
    for (const breach of distributionBreaches(rule, now)) {
      if (breach.kind === 'PER_DAY') {
        const earlier = had.find((other) => other.kind === 'PER_DAY' && other.dayOfWeek === breach.dayOfWeek);
        if (earlier === undefined || (earlier.kind === 'PER_DAY' && earlier.count < breach.count)) {
          return { kind: 'PER_DAY', dayOfWeek: breach.dayOfWeek, count: breach.count, max: breach.maxLessonsPerDay };
        }
      } else if (!had.some((other) => other.kind === 'DAYS_APART' && other.firstDay === breach.firstDay && other.secondDay === breach.secondDay)) {
        return { kind: 'DAYS_APART', firstDay: breach.firstDay, secondDay: breach.secondDay, min: breach.minDaysBetween };
      }
    }
    return null;
  });
}

/** Whether a teacher's day has a limit a proposal holds: a teacher with only the stretch (a wish) has none. */
export const holdsTeacherDay = (rule: TeacherDayRule): boolean => rule.maxTeachingMinutesPerDay !== null || rule.maxTeachingDaysPerWeek !== null;

/** Whether anything has a rule a proposal holds: a post's ämnesfördelning, or a limit of a teacher's day. A school with neither is asked nothing more than before. */
export const hasWeekRules = (posts: ReadonlyArray<{ distribution: DistributionRule }>, teacherRules: ReadonlyMap<string, TeacherDayRule>): boolean =>
  posts.some((post) => hasDistributionRule(post.distribution)) || [...teacherRules.values()].some(holdsTeacherDay);

/** The two hard limits of a teacher's day: the stretch is left out, a wish. */
function hardLimits(rule: TeacherDayRule): TeacherDayRule {
  return { ...NO_TEACHER_DAY_RULE, maxTeachingMinutesPerDay: rule.maxTeachingMinutesPerDay, maxTeachingDaysPerWeek: rule.maxTeachingDaysPerWeek };
}

/** Whether all the lessons at once, which is more than any week holds, pass neither limit. */
function withinEveryWeek({ maxTeachingMinutesPerDay: cap, maxTeachingDaysPerWeek: max }: TeacherDayRule, lessons: readonly TeachingLesson[], arriving: ReadonlySet<number>): boolean {
  const taking = lessons.filter((lesson) => lesson.endMinutes > lesson.startMinutes);
  const days = new Set(taking.map((lesson) => lesson.dayOfWeek));
  if (max !== null && days.size > max) return false;
  // Minutes grow only on a day a lesson arrives on.
  return cap === null || [...days].every((day) => !arriving.has(day) || unionMinutes(taking.filter((lesson) => lesson.dayOfWeek === day)) <= cap);
}

/** Whether the teacher's lessons as they stand `after` break a hard limit of their day further than `before`, in some week: the first way they do, or null. */
export function teacherDayWorsened(rule: TeacherDayRule, before: readonly TeachingLesson[], after: readonly TeachingLesson[], year?: YearSpan): TeacherDayWorse | null {
  const limits = hardLimits(rule);
  if (!holdsTeacherDay(limits) || withinEveryWeek(limits, after, arrivingDays(before, after))) return null;
  return firstWeek(before, after, year, (was, now): TeacherDayWorse | null => {
    const had = teacherDayBreaches(limits, was);
    for (const breach of teacherDayBreaches(limits, now)) {
      if (breach.kind === 'DAILY_CAP') {
        const earlier = had.find((other) => other.kind === 'DAILY_CAP' && other.dayOfWeek === breach.dayOfWeek);
        if (earlier === undefined || (earlier.kind === 'DAILY_CAP' && earlier.minutes < breach.minutes)) {
          return { kind: 'DAILY_CAP', dayOfWeek: breach.dayOfWeek, minutes: breach.minutes, cap: breach.cap };
        }
      } else if (breach.kind === 'WORK_DAYS') {
        const earlier = had.find((other) => other.kind === 'WORK_DAYS');
        if (earlier === undefined || (earlier.kind === 'WORK_DAYS' && earlier.days < breach.days)) return { kind: 'WORK_DAYS', days: breach.days, max: breach.max };
      }
    }
    return null;
  });
}
