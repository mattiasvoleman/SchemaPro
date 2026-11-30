import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';

/*
 * A CLASS THE SCHOOL HAS CLOSED THE WHOLE LUNCH WINDOW ON A WEEKDAY (g557). The engine owes such a class no meal that day (its EXEMPT day, `_lunch_starts_blocked_by_constraints`) and
 * refuses nothing for it, whatever the locked lessons leave it; a reservation of the class that covers only a part of the window narrows where a break may start and exempts nothing.
 * Möjliga tider, the swaps, Gör plats and the fill (SwapContext) and the hand edit's judge (lesson-judge.closed-day.spec.ts) ask what the engine asks.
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

const closed = (group: string, start: number, end: number, dayOfWeek = 1) => ({ resourceType: 'STUDENT_GROUP', userId: null, roomId: null, studentGroupId: group, minGradeLevel: null, maxGradeLevel: null, dayOfWeek, startMinutes: start, endMinutes: end });

describe('SwapContext and a class closed the whole lunch window', () => {
  it('refuses nothing for a class the school has closed the whole window on that weekday, and still refuses for the class that is not', () => {
    const landing = { lesson: moving(), to: slot(720, 780) };
    expect(worldOf([...locks(), moving()]).boardRefusal(landing)).toBe('LUNCH');
    // Both classes closed 08:00-18:00 on Monday: no meal is owed either, and the engine refuses nothing.
    const both = worldOf([...locks(), moving()], { constraints: [closed('7A', 480, 1080), closed('7B', 480, 1080)] });
    expect(both.boardRefusal(landing)).toBeNull();
    // Only 7A is closed: 7B has no break, and is the one named.
    const one = worldOf([...locks(), moving()], { constraints: [closed('7A', 480, 1080)] });
    expect(one.lunchVerdicts([landing], new Set(['n'])).map((entry) => entry.classId)).toEqual(['7B']);
  });

  it('exempts only a reservation that covers the whole window, on its own weekday', () => {
    const landing = { lesson: moving(), to: slot(720, 780) };
    // 11:00-12:00 covers a part of the window 11:00-12:30: the class is in school, and its break is still the engine's to refuse.
    const part = worldOf([...locks(), moving()], { constraints: [closed('7A', 660, 720), closed('7B', 660, 720)] });
    expect(part.boardRefusal(landing)).toBe('LUNCH');
    // Closed on Tuesday is no closure of Monday.
    const other = worldOf([...locks(), moving()], { constraints: [closed('7A', 480, 1080, 2), closed('7B', 480, 1080, 2)] });
    expect(other.boardRefusal(landing)).toBe('LUNCH');
    // A reservation of the nivågrupp says nothing of a class's meal here (the engine reads the class's own rows).
    const group = worldOf([...locks(), moving()], { constraints: [closed('N', 480, 1080)] });
    expect(group.boardRefusal(landing)).toBe('LUNCH');
  });
});
