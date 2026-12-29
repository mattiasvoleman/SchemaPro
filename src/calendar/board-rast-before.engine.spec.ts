import cases from './__fixtures__/board-rast-before-cases.json';
import { frameWindow } from '../swaps/swap-gaps';
import { askedStretchesOf, missesLessonBefore, type AskingRast } from './board-rast-before';

/*
 * The gateway's reading of "a lesson before the rast" against the engine's: the fixture is written by optimization-engine/tests/test_board_rast_before_oracle.py from the engine's own readers,
 * on days with rasts that overlap, touch and shadow each other, frames, a lunch window with servings, and lessons of odd and even weeks.
 */

type Case = (typeof cases.cases)[number];

const time = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, Math.floor(minutes / 60), minutes % 60));

const rastsOf = (world: Case): AskingRast[] =>
  world.rasts.map((rast) => ({ name: rast.name, minGradeLevel: rast.min, maxGradeLevel: rast.max, dayOfWeek: rast.day, startTime: time(rast.start), endTime: time(rast.end), requiresLessonBefore: rast.asks }));

function answerOf(world: Case): { stretches: number[][]; unmet: Array<[number, number, string]> } {
  const years = { min: world.years[0]!, max: world.years[1]! };
  const stretches: number[][] = [];
  const unmet: Array<[number, number, string]> = [];
  for (const dayOfWeek of [1, 2, 3, 4, 5]) {
    const asked = askedStretchesOf({ rasts: rastsOf(world), years, dayOfWeek, frame: frameWindow(world.frames, [years.min, years.max], dayOfWeek), lunch: world.lunch, servings: world.servings });
    for (const stretch of asked) {
      stretches.push([dayOfWeek, stretch.from, stretch.to, stretch.after]);
      for (const parity of ['O', 'E']) {
        const held = world.lessons.filter((lesson) => lesson[0] === dayOfWeek && (lesson[3] === 'A' || lesson[3] === parity));
        if (missesLessonBefore(stretch, held.map((lesson) => ({ startMinutes: lesson[1] as number, endMinutes: lesson[2] as number })))) unmet.push([dayOfWeek, stretch.to, parity]);
      }
    }
  }
  return { stretches, unmet };
}

describe('a lesson before the rast, as the engine asks it', () => {
  it('asks the same stretches of every day, and finds the same weeks without one', () => {
    for (const [index, world] of cases.cases.entries()) {
      expect({ index, ...answerOf(world) }).toEqual({ index, ...world.engine });
    }
    expect(cases.cases).toHaveLength(400);
  });
});
