import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';

/*
 * TWO PATHS INTO THE SWAP WORLD'S ASK THAT NO TEST HELD (g557, mutants s01 and s05): `mayStand` (Möjliga tider, Gör plats and the fill ask it) takes the unit's own lessons out of where
 * they stood, and `boardVerdict` (a swap) takes every lesson of the set out of where it stood, each landing asked as if the others were gone.
 *
 * KLASSENS LUNCHRAST, THE SWAP WORLD'S ASK (class-lunch.ts, lunch-break.ts).
 *
 * Möjliga tider, the swaps, Gör plats and the fill all ask SwapContext.boardRefusal whether a lesson may stand at a time. It held the lesson to the meals of its own groups; it
 * now also asks what the engine asks of the locked lessons: does a class that eats keep a break of the school's length inside the lunch window. 7A and 7B each have a locked
 * lesson 11:00-12:00 on Monday, the window is 11:00-12:30 and the break 30 minutes, so 12:00-12:30 is each class's one break; N is a nivågrupp of a pupil of each.
 */

const base = makeWorld({ seed: 3, classes: 0, perClass: 0, teachers: 1, rooms: 1, subjects: 1 });

const lesson = (id: string, group: string, start: number, end: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: 'Matematik',
  studentGroupId: group,
  groupName: group,
  teacherId: `t-${id}`,
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startMinutes: start,
  endMinutes: end,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: true,
  isGenerated: false,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

function worldOf(lessons: SwapLesson[], over: Partial<SwapData> = {}): SwapContext {
  const group = (id: string, kind: 'CLASS' | 'TEACHING_GROUP') => ({ id, name: id, kind, halfOfId: null, replacesSubjectId: null, gradeLevel: 7 });
  return new SwapContext({
    ...base.data,
    lessons,
    posts: [],
    blocks: [],
    frames: [],
    sittings: [],
    constraints: [],
    holds: [],
    groups: [group('7A', 'CLASS'), group('7B', 'CLASS'), group('N', 'TEACHING_GROUP')],
    rosters: {
      membersByGroup: new Map([
        ['7A', new Set(['p1'])],
        ['7B', new Set(['p2'])],
        ['N', new Set(['p1', 'p2'])],
      ]),
      groupsByStudent: new Map([
        ['p1', new Set(['7A', 'N'])],
        ['p2', new Set(['7B', 'N'])],
      ]),
      homeMembers: [
        { id: 'p1', studentGroupId: '7A' },
        { id: 'p2', studentGroupId: '7B' },
      ],
      homeClassOf: new Map([
        ['p1', '7A'],
        ['p2', '7B'],
      ]),
      gradeOfGroup: new Map([
        ['7A', 7],
        ['7B', 7],
        ['N', null],
      ]),
      halfPairs: [],
      unplacedShare: new Map(),
    },
    lunch: { start: 660, end: 750, minutes: 30 },
    ...over,
  });
}

const slot = (start: number, end: number, dayOfWeek = 1) => ({ dayOfWeek, startMinutes: start, endMinutes: end });
const locks = (): SwapLesson[] => [lesson('a', '7A', 660, 720), lesson('b', '7B', 660, 720)];
const moving = (id = 'n', over: Partial<SwapLesson> = {}): SwapLesson => lesson(id, 'N', 600, 660, over);

describe('SwapContext: the lessons that move are gone from where they stood', () => {
  it('mayStand: a lesson that moves within its own day gives back the place it leaves', () => {
    // 7A has a lock 11:00-11:30 and N stands 12:00-12:30: the break is 11:30-12:00. N moves to 11:30-12:00 and leaves 12:00-12:30: still a break for 7A.
    const n = lesson('n', 'N', 720, 750);
    const context = worldOf([lesson('o', '7A', 660, 690), n]);
    const unit = { id: 'n', members: [n], links: [], slot: slot(720, 750), locked: false };
    expect(context.mayStand(unit, slot(690, 720), new Set())).toBe(true);
    // Another lesson of N landing there is refused: the lock at 12:00 stands.
    const other = lesson('other', 'N', 480, 510);
    const otherUnit = { id: 'other', members: [other], links: [], slot: slot(480, 510), locked: false };
    const loose = worldOf([lesson('o', '7A', 660, 690), n, other]);
    expect(loose.mayStand(otherUnit, slot(690, 720), new Set())).toBe(false);
  });

  it('boardVerdict: each lesson of a swap is asked with every lesson of the set gone from where it stood', () => {
    // 7B has a lock 11:00-11:30 and n2 stands 11:30-12:00; n2 moves to 12:00-12:30 and leaves 11:30-12:00, so 7B keeps the start 11:30. n1 (7A) moves elsewhere.
    const n1 = lesson('n1', '7A', 480, 510);
    const n2 = lesson('n2', '7B', 690, 720);
    const context = worldOf([lesson('o', '7B', 660, 690), n1, n2]);
    const first = { lessonId: 'n1', from: slot(480, 510), to: slot(540, 570) };
    const second = { lessonId: 'n2', from: slot(690, 720), to: slot(720, 750) };
    expect(context.boardVerdict([first, second])).toBeNull();
    expect(context.boardVerdict([second])).toBeNull();
  });
});
