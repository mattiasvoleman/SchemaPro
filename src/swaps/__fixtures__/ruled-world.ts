import type { TeacherDayRule } from '../../common/teacher-day';
import type { SwapLesson } from '../swap-types';
import { makeWorld, type World } from './swap-world';

/*
 * A school with ämnesfördelning and teachers' day rules drawn over makeWorld, and a count of its own of what breaks them, for the specs that hold what the board proposes to
 * common/week-rules.ts. Weeks are the odd and the even one (no dates), a post's lessons are counted per weekday by hand, a teacher's minutes as the set of the minutes they teach
 * and their days as the set of days; nothing of subject-distribution.ts, teacher-day.ts or week-rules.ts is asked.
 */

export const random = (seed: number) => {
  let state = seed >>> 0 || 1;
  return (below: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * below);
  };
};

export interface Rules {
  maxPerDay: number | null;
  minDaysBetween: number | null;
  cap: number | null;
  days: number | null;
}

export interface Ruled {
  world: World;
  rules: Map<string, Rules>;
  teacherRules: Map<string, TeacherDayRule>;
}

/** A school of makeWorld with rules drawn over it: posts and teachers with a rule, some lessons on the odd or the even weeks only, some with a medlärare. `tight`: every post and teacher. */
export function ruled(seed: number, tight = false): Ruled {
  const draw = random(seed * 97 + 3);
  const world = makeWorld({ seed, classes: 3, teachers: 5, rooms: 4, subjects: 4, perClass: 9 });
  const lessons = world.data.lessons.map((lesson): SwapLesson => {
    const weeks = draw(6);
    const co = draw(8) === 0 ? `t${1 + draw(5)}` : null;
    return { ...lesson, roomId: null, recurrence: weeks === 0 ? 'ODD_WEEKS' : weeks === 1 ? 'EVEN_WEEKS' : 'ALL_WEEKS', coTeacherId: co === lesson.teacherId ? null : co };
  });
  const rules = new Map<string, Rules>();
  const posts = [...new Set(lessons.map((lesson) => `${lesson.studentGroupId}:${lesson.subjectId}`))].map((key) => {
    const [studentGroupId, subjectId] = key.split(':') as [string, string];
    const distribution = tight ? { maxLessonsPerDay: 1, minDaysBetween: null } : { maxLessonsPerDay: draw(3) === 0 ? 1 + draw(2) : null, minDaysBetween: draw(5) === 0 ? 2 : null };
    rules.set(key, { maxPerDay: distribution.maxLessonsPerDay, minDaysBetween: distribution.minDaysBetween, cap: null, days: null });
    return { studentGroupId, subjectId, blockId: null, minutesBefore: 0, minutesAfter: 0, distribution };
  });
  const teacherRules = new Map<string, TeacherDayRule>();
  for (let index = 1; index <= 5; index += 1) {
    const cap = tight ? 120 : draw(2) === 0 ? 60 * (2 + draw(3)) : null;
    const days = tight ? 4 : draw(3) === 0 ? 3 + draw(2) : null;
    if (cap === null && days === null) continue;
    teacherRules.set(`t${index}`, { maxTeachingMinutesPerDay: cap, maxTeachingDaysPerWeek: days, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 60 });
    rules.set(`t${index}`, { maxPerDay: null, minDaysBetween: null, cap, days });
  }
  return { world: { ...world, data: { ...world.data, lessons, posts, teacherRules } }, rules, teacherRules };
}

const WEEKS = ['ODD_WEEKS', 'EVEN_WEEKS'] as const;
const heldIn = (week: (typeof WEEKS)[number], lesson: SwapLesson): boolean => lesson.recurrence === 'ALL_WEEKS' || lesson.recurrence === week;

/** Every way a rule is broken in a week, as `what|where` with a measure: a way that is new, or whose measure grew, is worse. */
export function broken(rules: Map<string, Rules>, lessons: readonly SwapLesson[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const week of WEEKS) {
    const held = lessons.filter((lesson) => heldIn(week, lesson));
    for (const [key, rule] of rules) {
      const teacher = !key.includes(':');
      const own = held.filter((lesson) => (teacher ? lesson.teacherId === key || lesson.coTeacherId === key : `${lesson.studentGroupId}:${lesson.subjectId}` === key));
      const days = [...new Set(own.map((lesson) => lesson.dayOfWeek))];
      for (const day of days) {
        const onDay = own.filter((lesson) => lesson.dayOfWeek === day);
        if (rule.maxPerDay !== null && onDay.length > rule.maxPerDay) found.set(`${week}|${key}|count|${day}`, onDay.length);
        if (rule.cap !== null) {
          const minutes = new Set(onDay.flatMap((lesson) => Array.from({ length: lesson.endMinutes - lesson.startMinutes }, (_, at) => lesson.startMinutes + at))).size;
          if (minutes > rule.cap) found.set(`${week}|${key}|minutes|${day}`, minutes);
        }
      }
      if (rule.minDaysBetween !== null) {
        for (const a of days) for (const b of days) if (a < b && b - a < rule.minDaysBetween) found.set(`${week}|${key}|pair|${a}-${b}`, 1);
      }
      if (rule.days !== null && days.length > rule.days) found.set(`${week}|${key}|days`, days.length);
    }
  }
  return found;
}

export function madeWorse(rules: Map<string, Rules>, before: readonly SwapLesson[], after: readonly SwapLesson[]): string[] {
  const had = broken(rules, before);
  return [...broken(rules, after)].filter(([where, measure]) => measure > (had.get(where) ?? 0)).map(([where]) => where);
}
