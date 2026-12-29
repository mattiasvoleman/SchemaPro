import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';
import { missesLessonBefore } from '../calendar/board-rast-before';

/* Tre ord i regeln (g813): rundningen av en lektion, en annan grupps dag och en lektion för två klasser. */
const base = makeWorld({ seed: 5, classes: 3, perClass: 0 });
const time = (m: number) => new Date(Date.UTC(1970, 0, 1, Math.floor(m / 60), m % 60));
const RAST = { name: 'Rasten', minGradeLevel: 7, maxGradeLevel: 7, dayOfWeek: null, startTime: time(580), endTime: time(600), requiresLessonBefore: true };
const lesson = (id: string, group: string, day: number, start: number, extraGroupIds: string[] = []): SwapLesson => ({
  id, subjectId: 's1', subjectName: 'x', studentGroupId: group, groupName: group, teacherId: `t-${id}`, coTeacherId: null, roomId: null,
  dayOfWeek: day, startMinutes: start, endMinutes: start + 60, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false, isGenerated: true, extraGroupIds, studentIds: [],
});

describe('a lesson before the rast, held on three points', () => {
  it('rounds a lesson outward, as the engine does a lock: one that ends at 09:42 does not lie before a rast at 09:40', () => {
    const stretch = { from: 480, to: 580, after: 600, rast: 'Rasten' };
    expect(missesLessonBefore(stretch, [{ startMinutes: 522, endMinutes: 582 }, { startMinutes: 600, endMinutes: 660 }])).toBe(true);
    expect(missesLessonBefore(stretch, [{ startMinutes: 520, endMinutes: 580 }, { startMinutes: 600, endMinutes: 660 }])).toBe(false);
  });

  it('asks the class that loses its lesson when the lesson of a group it shares pupils with leaves, though that group keeps one of its own', () => {
    // g1 holds a pupil of c1 and one of c2. c2 has a lesson of its own before the rast; c1 has only g1's.
    const group = lesson('g', 'g1', 1, 480);
    const data: SwapData = {
      ...base.data,
      rasts: [RAST],
      lessons: [group, lesson('a', 'c1', 1, 660), lesson('b', 'c2', 1, 480)],
      groups: [...base.data.groups, { id: 'g1', name: 'g1', kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 }],
      rosters: {
        ...base.data.rosters,
        membersByGroup: new Map([...base.data.rosters.membersByGroup, ['g1', new Set(['p-c1-1', 'p-c2-1'])]]),
        groupsByStudent: new Map([...base.data.rosters.groupsByStudent, ['p-c1-1', new Set(['c1', 'g1'])], ['p-c2-1', new Set(['c2', 'g1'])]]),
        gradeOfGroup: new Map([...base.data.rosters.gradeOfGroup, ['g1', 7]]),
      },
    };
    const lost = new SwapContext(data).rastLosses([{ lesson: group, to: { dayOfWeek: 2, startMinutes: 480, endMinutes: 540 } }], new Set(['g']));
    expect(lost.map((loss) => [loss.groupId, loss.dayOfWeek])).toEqual([['c1', 1]]);
  });

  it('counts a lesson of two classes for the class it names second', () => {
    const joint = lesson('j', 'c2', 1, 480, ['c1']);
    const brick = lesson('fill:k', 'c1', 1, 660);
    const context = new SwapContext({ ...base.data, rasts: [RAST], lessons: [joint] }, { unplaced: [brick], closedWeeks: null, sharedRooms: new Set() });
    expect(context.boardRefusal({ lesson: brick, to: { dayOfWeek: 1, startMinutes: 660, endMinutes: 720 } })).toBeNull();
    expect(context.boardRefusal({ lesson: brick, to: { dayOfWeek: 2, startMinutes: 660, endMinutes: 720 } })).toBe('RAST_BEFORE');
  });
});
