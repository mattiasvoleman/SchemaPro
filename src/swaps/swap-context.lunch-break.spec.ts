import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';

/*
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

describe('SwapContext and the class that has no lunch break', () => {
  it('refuses, as LUNCH, a nivågrupp lesson that takes the one break both classes have, which the groups\' own meals never said', () => {
    const context = worldOf([...locks(), moving()]);
    expect(context.boardRefusal({ lesson: moving(), to: slot(720, 780) })).toBe('LUNCH');
    expect(context.boardRefusal({ lesson: moving(), to: slot(660, 720) })).toBeNull();
    expect(context.boardRefusal({ lesson: moving(), to: slot(720, 780, 2) })).toBeNull();
  });

  it('asks a lesson that lands with dates in its own weeks, and says the part of the läsår, as the hand edit does (g602)', () => {
    // 7A and 7B have their one break at 12:00-12:30 every week; N lands 12:00-13:00 in the autumn only: the spring is untouched, and the refusal is the autumn's.
    const year = { startDate: '2026-08-17', endDate: '2026-10-11' };
    const autumn = { startDate: '2026-08-17', endDate: '2026-09-13' };
    const context = worldOf([...locks(), moving('n', autumn)], { year });
    const verdicts = context.lunchVerdicts([{ lesson: moving('n', autumn), to: slot(720, 780) }], new Set(['n']));
    expect(verdicts.map((entry) => [entry.classId, entry.periodFrom, entry.periodTo])).toEqual([
      ['7A', '2026-08-17', '2026-09-13'],
      ['7B', '2026-08-17', '2026-09-13'],
    ]);
    // The same lesson every week is asked as it always was, with no part of the läsår said.
    const everyWeek = worldOf([...locks(), moving()], { year });
    expect(everyWeek.lunchVerdicts([{ lesson: moving(), to: slot(720, 780) }], new Set(['n'])).map((entry) => entry.periodFrom)).toEqual([undefined, undefined]);
  });

  it('asks nothing of a school with no lunch rule (a lesson with dates is asked in its own periods: lunch-break.dated.spec.ts)', () => {
    const none = worldOf([...locks(), moving()], { lunch: null });
    expect(none.boardRefusal({ lesson: moving(), to: slot(720, 780) })).toBeNull();
  });

  it('counts every lesson on the board (L1): one the generation laid and nobody has taken over takes the break as a locked one does, and the person\'s own swap is held to what Generera keeps', () => {
    // 7A's lesson at 11:00-12:00 is a generated, unlocked lesson: the engine would lay it again around the locks, but it is the week the school has until then.
    const loose = [lesson('a', '7A', 660, 720, { isLocked: false, isGenerated: true }), lesson('b', '7B', 660, 720), moving()];
    const context = worldOf(loose);
    const landing = [{ lesson: moving(), to: slot(720, 780) }];
    // What the system proposes takes neither class's break.
    expect(context.lunchVerdicts(landing, new Set(['n'])).map((entry) => entry.classId)).toEqual(['7A', '7B']);
    expect(context.boardRefusal(landing[0]!)).toBe('LUNCH');
    // A Byt plats of two marked lessons (`own`) is refused what Generera would be refused for: 7B's lock. 7A, whose lesson is no lock, is not.
    expect(context.lunchVerdicts(landing, new Set(['n']), true).map((entry) => entry.classId)).toEqual(['7B']);
    expect(worldOf([lesson('a', '7A', 660, 720, { isLocked: false, isGenerated: true }), moving()]).boardRefusal(landing[0]!, undefined, true)).toBeNull();
  });

  it('judges a whole swap of two marked lessons as the person\'s own, lesson by lesson and as a set: a break only the week as it stands loses is no refusal of the apply', () => {
    const context = worldOf([lesson('a', '7A', 660, 720, { isLocked: false, isGenerated: true }), moving()]);
    const moves = [{ lessonId: 'n', from: slot(600, 660), to: slot(720, 780) }];
    expect(context.boardVerdict(moves)).toBe('LUNCH');
    expect(context.boardVerdict(moves, true)).toBeNull();
    // Two lessons that take the break only together: asked as a set too.
    const two = worldOf([lesson('o', '7A', 660, 690, { isLocked: false, isGenerated: true }), lesson('n1', 'N', 480, 510), lesson('n2', 'N', 540, 570)]);
    const both = [
      { lessonId: 'n1', from: slot(480, 510), to: slot(690, 720) },
      { lessonId: 'n2', from: slot(540, 570), to: slot(720, 750) },
    ];
    expect(two.boardVerdict(both)).toBe('LUNCH');
    expect(two.boardVerdict(both, true)).toBeNull();
  });

  it('takes the lessons that move out of where they stood: the unit and what vacates', () => {
    // 7A has a lock 11:00-11:30 and N stands 12:00-12:30: the break is 11:30-12:00. N moves to 11:30-12:00 and leaves 12:00-12:30: still a break for 7A.
    const context = worldOf([lesson('o', '7A', 660, 690), lesson('n', 'N', 720, 750)]);
    expect(context.boardRefusal({ lesson: lesson('n', 'N', 720, 750), to: slot(690, 720) })).toBeNull();
    // Another lesson of N (not the one standing at 12:00) landing there is refused: the lock at 12:00 stands.
    expect(context.boardRefusal({ lesson: lesson('other', 'N', 480, 510), to: slot(690, 720) })).toBe('LUNCH');
    // ... unless the one at 12:00 is among those that vacate.
    expect(context.boardRefusal({ lesson: lesson('other', 'N', 480, 510), to: slot(690, 720) }, new Set(['other', 'n']))).toBeNull();
  });

  it('reads a set of moves as one: two landings that take the break between them are refused though neither does alone', () => {
    // 7A has a lock 11:00-11:30. Two lessons of N land 11:30-12:00 and 12:00-12:30 together: each leaves a start for the break alone, both leave none.
    const context = worldOf([lesson('o', '7A', 660, 690), lesson('n1', 'N', 480, 510), lesson('n2', 'N', 540, 570)]);
    const first = { lessonId: 'n1', from: slot(480, 510), to: slot(690, 720) };
    const second = { lessonId: 'n2', from: slot(540, 570), to: slot(720, 750) };
    expect(context.boardVerdict([first])).toBeNull();
    expect(context.boardVerdict([second])).toBeNull();
    expect(context.boardVerdict([first, second])).toBe('LUNCH');
  });

  it('holds a lesson to a meal the school placed in the pupils\' space, and takes no notice of a meal a generation laid', () => {
    const sittings = [{ studentGroupId: '7A', dayOfWeek: 1, startMinutes: 720, endMinutes: 750, placed: true }];
    const placed = worldOf([lesson('a', '7A', 660, 720), moving()], { sittings });
    expect(placed.lunchVerdicts([{ lesson: moving(), to: slot(735, 795) }], new Set(['n']))).toEqual([{ classId: '7A', className: '7A', dayOfWeek: 1, kind: 'MEAL_ON_LOCK' }]);
    // A placed meal that has dates is read as the engine reads it, for the whole läsår (it is sent without periods): the lesson lies on it all the same (g602 M-1).
    const datedMeal = worldOf([lesson('a', '7A', 660, 720), moving()], { sittings: [{ studentGroupId: '7A', dayOfWeek: 1, startMinutes: 720, endMinutes: 750, placed: true, startDate: '2026-09-21', endDate: '2026-10-18' }] });
    expect(datedMeal.lunchVerdicts([{ lesson: moving(), to: slot(735, 795) }], new Set(['n']))).toEqual([{ classId: '7A', className: '7A', dayOfWeek: 1, kind: 'MEAL_ON_LOCK' }]);
    const loose = worldOf([lesson('a', '7A', 660, 720), moving()], { sittings: [{ studentGroupId: '7A', dayOfWeek: 1, startMinutes: 720, endMinutes: 750 }] });
    // The generated meal is loose: it is no fact the lesson lies on, and 7A's break is only what the locks leave it, which a lesson 12:15-13:00 takes.
    expect(loose.lunchVerdicts([{ lesson: moving(), to: slot(735, 795) }], new Set(['n'])).map((entry) => [entry.classId, entry.kind])).toEqual([['7A', 'NO_BREAK']]);
  });
});
