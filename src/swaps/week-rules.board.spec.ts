import { fillByMoving } from '../board-fill/fill-move';
import { planFill, type FillBrick, type FillWorld } from '../board-fill/fill-plan';
import { broken, madeWorse, random, ruled } from './__fixtures__/ruled-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson, SwapMove } from './swap-types';

/*
 * ÄMNESFÖRDELNINGEN AND LÄRARENS DAG ON THE BOARD (common/week-rules.ts): a proposal makes no week worse than it was.
 *
 * THE ORACLE IS ITS OWN COUNT (__fixtures__/ruled-world.ts). The board is held against it both ways: what it refuses is worse, and what is worse it refuses.
 */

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

  it('lays no brick of a fill that makes a week worse, with the bricks laid before it standing, and moves no lesson that does', async () => {
    // Little room and every rule at its tightest: where the fill has a free place at all, it is often one only a rule keeps it from.
    const window = { days: [1, 2, 3, 4, 5], fromMinutes: 480, toMinutes: 840 };
    let placed = 0;
    let shut = 0;
    let movedToMakeRoom = 0;
    for (let seed = 1; seed <= 25; seed += 1) {
      const { world, rules } = ruled(seed, true);
      // A third of the school's lessons are taken off the board and laid again by the fill.
      const taken = world.data.lessons.filter((_, index) => index % 3 === 0);
      const standing = world.data.lessons.filter((_, index) => index % 3 !== 0);
      const bricks: FillBrick[] = taken.map((lesson, index) => ({ key: `k${String(index).padStart(3, '0')}`, lesson: { ...lesson, id: `fill:k${String(index).padStart(3, '0')}`, isGenerated: false } }));
      const data: SwapData = { ...world.data, lessons: standing };
      const fill: FillWorld = { data, rooms: [], wishes: [], needsOf: () => null, closedWeeks: null, sharedRooms: new Set() };
      const plan = await planFill(fill, bricks, window, { order: 'FEWEST', choice: 'COST', judge: async () => true, stepMinutes: 60 });
      const laid = plan.placed.map((entry) => ({ ...entry.brick.lesson, dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes }));
      expect({ seed, worse: madeWorse(rules, standing, [...standing, ...laid]) }).toEqual({ seed, worse: [] });
      placed += plan.placed.length;
      shut += plan.left.length;

      // "Får flytta": the bricks the plan left, laid by moving lessons that stand. The judge lets everything through: what holds the rules is the round's own.
      const round = await fillByMoving(fill, window, plan.placed, plan.left, { maxMoved: 8, deadline: Number.POSITIVE_INFINITY, stepMinutes: 60, judge: async (sets) => sets.map(() => true) });
      const places = new Map(round.moved.map((entry) => [entry.lessonId, entry.to]));
      const after = [
        ...standing.map((lesson) => ({ ...lesson, ...places.get(lesson.id) })),
        ...[...plan.placed, ...round.placed].map((entry) => ({ ...entry.brick.lesson, ...places.get(entry.brick.lesson.id), ...(places.has(entry.brick.lesson.id) ? {} : { dayOfWeek: entry.dayOfWeek, startMinutes: entry.startMinutes, endMinutes: entry.endMinutes }) })),
      ];
      expect({ seed, worse: madeWorse(rules, standing, after) }).toEqual({ seed, worse: [] });
      movedToMakeRoom += round.moved.length;
    }
    expect(movedToMakeRoom).toBeGreaterThan(5);
    expect(placed).toBeGreaterThan(50);
    expect(shut).toBeGreaterThan(10);
  });
});
