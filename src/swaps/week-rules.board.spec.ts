import { planFill, type FillBrick, type FillWorld } from '../board-fill/fill-plan';
import type { TeacherDayRule } from '../common/teacher-day';
import { makeWorld, type World } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson, SwapMove } from './swap-types';

/*
 * ÄMNESFÖRDELNINGEN AND LÄRARENS DAG ON THE BOARD (common/week-rules.ts): a proposal makes no week worse than it was.
 *
 * THE ORACLE IS ITS OWN COUNT. Weeks are the odd and the even one (the worlds here have no dates), a post's lessons are counted per weekday by hand, a teacher's minutes as the set of
 * the minutes they teach and their days as the set of days; nothing of subject-distribution.ts, teacher-day.ts or week-rules.ts is asked. The board is held against it both ways: what it
 * refuses is worse, and what is worse it refuses.
 */

const random = (seed: number) => {
  let state = seed >>> 0 || 1;
  return (below: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * below);
  };
};

interface Rules {
  maxPerDay: number | null;
  minDaysBetween: number | null;
  cap: number | null;
  days: number | null;
}

interface Ruled {
  world: World;
  rules: Map<string, Rules>;
  teacherRules: Map<string, TeacherDayRule>;
}

/** A school of makeWorld with rules drawn over it: posts and teachers with a rule, some lessons on the odd or the even weeks only, some with a medlärare. `tight`: every post and teacher. */
function ruled(seed: number, tight = false): Ruled {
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
function broken(rules: Map<string, Rules>, lessons: readonly SwapLesson[]): Map<string, number> {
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

function madeWorse(rules: Map<string, Rules>, before: readonly SwapLesson[], after: readonly SwapLesson[]): string[] {
  const had = broken(rules, before);
  return [...broken(rules, after)].filter(([where, measure]) => measure > (had.get(where) ?? 0)).map(([where]) => where);
}

const moved = (lessons: readonly SwapLesson[], moves: readonly SwapMove[]): SwapLesson[] =>
  lessons.map((lesson) => {
    const move = moves.find((entry) => entry.lessonId === lesson.id);
    return move ? { ...lesson, ...move.to } : lesson;
  });

describe('the board and the week’s rules, against a count of its own', () => {
  it('refuses a set of moves as one move exactly when some week is worse for it', () => {
    let refused = 0;
    let allowed = 0;
    let mended = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const { world, rules } = ruled(seed);
      const context = new SwapContext(world.data);
      const draw = random(seed * 131 + 7);
      for (let round = 0; round < 80; round += 1) {
        const chosen = [...new Map(Array.from({ length: 1 + draw(3) }, () => world.data.lessons[draw(world.data.lessons.length)]!).map((lesson) => [lesson.id, lesson])).values()];
        const moves = chosen.map((lesson): SwapMove => {
          const start = 480 + 30 * draw(11);
          return { lessonId: lesson.id, from: { dayOfWeek: lesson.dayOfWeek, startMinutes: lesson.startMinutes, endMinutes: lesson.endMinutes }, to: { dayOfWeek: 1 + draw(5), startMinutes: start, endMinutes: start + 60 } };
        });
        const worse = madeWorse(rules, world.data.lessons, moved(world.data.lessons, moves));
        const verdict = context.boardVerdict(moves, false);
        expect({ seed, round, worse, refused: verdict !== null }).toEqual({ seed, round, worse, refused: worse.length > 0 });
        expect(context.wholeMoveHolds(moves)).toBe(worse.length === 0);
        // A person's own change is told of the rules, never refused them.
        expect(context.boardVerdict(moves, true)).toBeNull();
        if (worse.length > 0) refused += 1;
        else {
          allowed += 1;
          if (broken(rules, world.data.lessons).size > broken(rules, moved(world.data.lessons, moves)).size) mended += 1;
        }
      }
    }
    // The draws reach all three: without them the equality above would hold of a board that never refuses.
    expect(refused).toBeGreaterThan(300);
    expect(allowed).toBeGreaterThan(300);
    expect(mended).toBeGreaterThan(20);
  });

  it('lays no brick of a fill that makes a week worse, with the bricks laid before it standing', async () => {
    // Little room and every rule at its tightest: where the fill has a free place at all, it is often one only a rule keeps it from.
    const window = { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 840 };
    let placed = 0;
    let shut = 0;
    for (let seed = 1; seed <= 25; seed += 1) {
      const { world, rules } = ruled(seed, true);
      // A third of the school's lessons are taken off the board and laid again by the fill.
      const taken = world.data.lessons.filter((_, index) => index % 3 === 0);
      const standing = world.data.lessons.filter((_, index) => index % 3 !== 0);
      const bricks: FillBrick[] = taken.map((lesson, index) => ({ key: `k${String(index).padStart(3, '0')}`, lesson: { ...lesson, id: `fill:k${String(index).padStart(3, '0')}`, isGenerated: false } }));
      const data: SwapData = { ...world.data, lessons: standing };
      const fill: FillWorld = { data, rooms: [], wishes: [], needsOf: () => null, closedWeeks: null, sharedRooms: new Set() };
      const plan = await planFill(fill, bricks, window, { order: 'FEWEST', judge: async () => true, deadline: Number.POSITIVE_INFINITY, stepMinutes: 60 });
      const laid = plan.placed.map((entry) => ({ ...entry.brick.lesson, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes }));
      expect({ seed, worse: madeWorse(rules, standing, [...standing, ...laid]) }).toEqual({ seed, worse: [] });
      placed += plan.placed.length;
      shut += plan.left.length;
    }
    expect(placed).toBeGreaterThan(50);
    expect(shut).toBeGreaterThan(10);
  });
});
