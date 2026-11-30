import { ClassLunch, type ClassLunchWorld } from './class-lunch';

/*
 * A LOCK THAT STANDS OVER ITS CLASS'S MEAL ON PURPOSE (g557, Undantag med flit, LUNCH). The engine leaves such a lock out when it asks whether a meal the school placed lies on a lock
 * (`_verify_lunch_placements`: `fixed_lessons` without `exempt_from_lunch`), and counts it for everything else. It was read here as any other lock, so a class whose placed meal lies
 * on an exempt lock was said to have no meal (a notice that Generera refuses the week, which it does not), and the next lesson that lands on the same meal was blamed for nothing new.
 */

const rule = { startMinutes: 660, endMinutes: 750, minutes: 30 };
const base = (over: Partial<ClassLunchWorld>): ClassLunchWorld => ({ rule, eating: new Set(['7A']), sharing: new Map([['N', ['7A']]]), locks: [], meals: [{ groupId: '7A', dayOfWeek: 1, startMinutes: 720 }], ...over });
const lock = (id: string, startMinutes: number, endMinutes: number, groupIds = ['7A'], exempt = false) => ({ id, dayOfWeek: 1, startMinutes, endMinutes, groupIds, ...(exempt ? { exempt: true } : {}) });

describe('class-lunch: a lock that stands over the meal on purpose', () => {
  it('is no lock a placed meal may not lie on, and an ordinary lock on the same meal is', () => {
    expect(new ClassLunch(base({ locks: [lock('a', 720, 780)] })).withoutBreak()).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'MEAL_ON_LOCK' }]);
    expect(new ClassLunch(base({ locks: [lock('a', 720, 780, ['7A'], true)] })).withoutBreak()).toEqual([]);
  });

  it('blames the next lesson that lands on the meal: the engine refuses it, and it is no one\'s "låt stå"', () => {
    const world = new ClassLunch(base({ locks: [lock('a', 720, 780, ['7A'], true)] }));
    expect(world.introducedBy([lock('n', 720, 750, ['N'])])).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'MEAL_ON_LOCK' }]);
    // A landing that does not touch the meal is not refused for a meal the exempt lock lies on.
    expect(world.introducedBy([lock('m', 480, 540, ['N'])])).toEqual([]);
  });

  it('still takes the class\'s break where no meal is placed: the exemption is for the meal and for nothing else', () => {
    const world = new ClassLunch(base({ meals: [], locks: [lock('a', 660, 750, ['7A'], true)] }));
    expect(world.withoutBreak()).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK' }]);
  });
});
