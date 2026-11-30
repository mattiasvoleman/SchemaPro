import { ClassLunch, type ClassLunchWorld } from './class-lunch';

/*
 * TWO THINGS class-lunch.ts SAYS THAT NO TEST HELD (g557, mutants c09 and c15):
 *   - a meal that holds only some weeks of the year rescues its class's day but is no fact a lock can lie on ("no lesson is refused for lying on it");
 *   - a set of landings on several weekdays is asked weekday by weekday: a landing on Tuesday takes nothing from Monday (a swap of two lessons of two days is such a set).
 */

const rule = { startMinutes: 660, endMinutes: 750, minutes: 30 };
const base = (over: Partial<ClassLunchWorld>): ClassLunchWorld => ({ rule, eating: new Set(['7A']), sharing: new Map([['N', ['7A']]]), locks: [], meals: [], ...over });
const lock = (id: string, dayOfWeek: number, startMinutes: number, endMinutes: number, groupIds = ['7A']) => ({ id, dayOfWeek, startMinutes, endMinutes, groupIds });

describe('class-lunch: a meal that holds only some weeks', () => {
  it('rescues the class\'s day from the arithmetic and is not laid on by a lock', () => {
    // 7A's locks 11:00-12:00 and 12:00-12:30 leave it no break at all, and the meal 12:00 lies on the second one.
    const locks = [lock('a', 1, 660, 720), lock('b', 1, 720, 750)];
    const undated = new ClassLunch(base({ locks, meals: [{ groupId: '7A', dayOfWeek: 1, startMinutes: 720 }] }));
    expect(undated.withoutBreak()).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'MEAL_ON_LOCK' }]);
    const dated = new ClassLunch(base({ locks, meals: [{ groupId: '7A', dayOfWeek: 1, startMinutes: 720, dated: true }] }));
    expect(dated.withoutBreak()).toEqual([]);
    // ... and a landing on it is no one's refusal either.
    expect(dated.introducedBy([lock('n', 1, 720, 780, ['N'])])).toEqual([]);
  });
});

describe('class-lunch: landings on several weekdays', () => {
  it('asks each weekday of its own landings: a landing on Tuesday takes no break from Monday', () => {
    // 7A has a lock 11:00-11:30 on both days. Monday's landing 11:30-12:00 leaves the start 12:00, Tuesday's 12:00-12:30 leaves 11:30: each is fine, and a world that
    // lets Tuesday's landing count on Monday (or Monday's on Tuesday) has no start left on either.
    const world = new ClassLunch(base({ locks: [lock('a', 1, 660, 690), lock('b', 2, 660, 690)] }));
    const monday = lock('m', 1, 690, 720, ['N']);
    const tuesday = lock('t', 2, 720, 750, ['N']);
    expect(world.introducedBy([monday])).toEqual([]);
    expect(world.introducedBy([tuesday])).toEqual([]);
    expect(world.introducedBy([monday, tuesday])).toEqual([]);
  });
});
