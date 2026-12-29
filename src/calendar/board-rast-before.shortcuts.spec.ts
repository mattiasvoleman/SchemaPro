import type { TeachingLesson } from '../common/teacher-day';
import { firstWeek } from '../common/week-rules';
import { firstAskedEnd, lessonBeforeLost, missesLessonBefore, type AskedStretch } from './board-rast-before';

/*
 * `lessonBeforeLost` answers from one reading where it can (a lesson of every week before the rast; a day whose lessons all run every week): the board's planner asks it of every start of every
 * brick. Held here to the walk through the weeks it stands in for, on days with lessons of odd and even weeks and with dates.
 */

const YEAR = { startDate: '2026-08-17', endDate: '2027-06-11' };
const STRETCHES: AskedStretch[] = [
  { from: 480, to: 575, after: 595, rast: 'Förmiddagsrast' },
  { from: 595, to: 840, after: 855, rast: 'Eftermiddagsrast' },
];

function walked(before: readonly TeachingLesson[], after: readonly TeachingLesson[]): AskedStretch | null {
  const asked = STRETCHES.filter((stretch) => after.some((lesson) => lesson.startMinutes >= stretch.after));
  if (asked.length === 0) return null;
  return firstWeek(before, after, YEAR, (was, now) => asked.find((stretch) => missesLessonBefore(stretch, now) && !missesLessonBefore(stretch, was)) ?? null);
}

/** A small fixed generator, so that the days are the same on every run. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

describe('the short ways of the rast rule', () => {
  it('answer as the walk through the weeks does', () => {
    const pick = random(7);
    let lost = 0;
    let dated = 0;
    for (let world = 0; world < 3000; world += 1) {
      const plain = pick(2) === 0;
      const lesson = (id: number): TeachingLesson => {
        const startMinutes = 480 + pick(30) * 15;
        const window = plain
          ? {}
          : { recurrence: (['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const)[pick(3)], ...(pick(4) === 0 ? { startDate: '2027-01-11' } : {}), ...(pick(4) === 0 ? { endDate: '2026-12-18' } : {}) };
        return { id: `l${id}`, dayOfWeek: 1, startMinutes, endMinutes: startMinutes + 30 + pick(3) * 15, ...window };
      };
      const before = Array.from({ length: pick(4) }, (_, index) => lesson(index));
      // What a move leaves: some of the day's lessons, and up to two that arrive.
      const after = [...before.filter(() => pick(5) !== 0), ...Array.from({ length: pick(3) }, (_, index) => lesson(10 + index))];
      const expected = walked(before, after);
      expect({ world, found: lessonBeforeLost(STRETCHES, before, after, YEAR) }).toEqual({ world, found: expected });
      if (expected !== null) lost += 1;
      if (expected !== null && !plain) dated += 1;
    }
    // Enough of both kinds lose a lesson for the comparison to say something.
    expect(lost).toBeGreaterThan(300);
    expect(dated).toBeGreaterThan(100);
  });

  it('know from where a lesson can lose a rast its lesson: the earliest end of a rast that asks', () => {
    const at = (hour: number, minute: number) => new Date(Date.UTC(1970, 0, 1, hour, minute));
    const rast = (name: string, end: Date, requiresLessonBefore: boolean) => ({ name, minGradeLevel: 0, maxGradeLevel: 12, dayOfWeek: null, startTime: at(9, 0), endTime: end, requiresLessonBefore });
    expect(firstAskedEnd([rast('Frukost', at(9, 20), false), rast('Eftermiddag', at(14, 15), true), rast('Förmiddag', at(9, 57), true)])).toBe(600);
    expect(firstAskedEnd([rast('Frukost', at(9, 20), false)])).toBe(Infinity);
    expect(firstAskedEnd(undefined)).toBe(Infinity);
  });
});
