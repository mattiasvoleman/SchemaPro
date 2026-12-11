import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';

/*
 * THE DAY'S EDGE IN THE SEARCH'S PRUNE (g681 F8, held here by g695): a lesson's own margins (the pupils' ombyte before it, their dusch after it and the ramtid's minutes after those) may not
 * cross the engine's day, 08:00 to 18:00 (changeover.ts marginPastTheDay). `mayStand` is what the swaps and the board's drag ask, and the planner of *Lägg det som går* does not.
 */

const base = makeWorld({ seed: 5, classes: 2, perClass: 0 });
const group = base.data.groups[0]!.id;

const lessonOf = (id: string): SwapLesson => ({
  id, subjectId: 's1', subjectName: 'Idrott', studentGroupId: group, groupName: 'A', teacherId: 't1', coTeacherId: null, roomId: null, dayOfWeek: 1, startMinutes: 600, endMinutes: 660,
  recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false, isGenerated: true, extraGroupIds: [], studentIds: [],
});

/** A school whose class has this ombyte and dusch on its post, and a ramtid with this changeover over every year. */
function standsAt(start: number, margins: { before?: number; after?: number; changeover?: number }, minutes = 60): boolean {
  const data: SwapData = {
    ...base.data,
    lessons: [],
    posts: [{ studentGroupId: group, subjectId: 's1', blockId: null, minutesBefore: margins.before ?? 0, minutesAfter: margins.after ?? 0, distribution: { maxLessonsPerDay: null, minDaysBetween: null } }],
    frames: [{ min: 1, max: 9, day: null, start: 0, end: 1440, ...(margins.changeover ? { changeover: margins.changeover } : {}) }],
    lunch: null,
    sittings: [],
    constraints: [],
  };
  const lesson = lessonOf('x');
  const to = { dayOfWeek: 1, startMinutes: start, endMinutes: start + minutes };
  return new SwapContext(data, { unplaced: [lesson] }).mayStand({ id: lesson.id, members: [lesson], links: [], slot: to, locked: false } as never, to, new Set<string>());
}

describe('the swap search does not lay a lesson where its own margins cross the day', () => {
  it('holds the pupils’ ombyte inside 08:00, rounded up to the grid: ten minutes of ombyte start the lesson at 08:10 at the earliest, and seven do too', () => {
    expect(standsAt(480, { before: 10 })).toBe(false);
    expect(standsAt(485, { before: 10 })).toBe(false);
    expect(standsAt(490, { before: 10 })).toBe(true);
    expect(standsAt(485, { before: 7 })).toBe(false);
    expect(standsAt(490, { before: 7 })).toBe(true);
    expect(standsAt(480, {})).toBe(true);
  });

  it('holds the dusch and the ramtid’s minutes after it inside 18:00, as a sum', () => {
    // 20 minutes of dusch and 5 of changeover: a lesson of an hour may end at 17:35 and no later.
    expect(standsAt(17 * 60 - 25, { after: 20, changeover: 5 })).toBe(true);
    expect(standsAt(17 * 60 - 20, { after: 20, changeover: 5 })).toBe(false);
    // The changeover alone, and the dusch alone: each is a margin of its own.
    expect(standsAt(17 * 60 - 5, { changeover: 5 })).toBe(true);
    expect(standsAt(17 * 60, { changeover: 5 })).toBe(false);
    expect(standsAt(17 * 60 - 20, { after: 20 })).toBe(true);
    expect(standsAt(17 * 60 - 15, { after: 20 })).toBe(false);
  });

  it('asks nothing of a lesson with no margin, wherever the day is: the lesson itself outside the day is another rule', () => {
    expect(standsAt(17 * 60, {})).toBe(true);
  });
});
