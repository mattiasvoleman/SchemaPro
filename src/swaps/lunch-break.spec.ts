import { lunchParamsOf } from '../calendar/lesson-judge';
import { makeWorld } from './__fixtures__/swap-world';
import { classesOfGroups, classesWithoutBreakAmong, isKept, lockOf, lunchBreakRuleOfData, type LockSource } from './lunch-break';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson } from './swap-types';

/*
 * The adapter between the gateway's facts and the engine's lunch arithmetic (class-lunch.ts is held to the engine by the oracle; this holds what the gateway hands it).
 */

const base = makeWorld({ seed: 3, classes: 0, perClass: 0, teachers: 1, rooms: 1, subjects: 1 });
const source = (over: Partial<LockSource> = {}): LockSource => ({
  id: 'l', studentGroupId: '7A', extraGroupIds: [], studentIds: [], dayOfWeek: 1, startMinutes: 660, endMinutes: 720, isLocked: false, isGenerated: true, startDate: null, endDate: null, ...over,
});
const lesson = (id: string, group: string, start: number, end: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's',
  subjectName: 'Matematik',
  studentGroupId: group,
  groupName: group,
  teacherId: null,
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 1,
  startMinutes: start,
  endMinutes: end,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: false,
  isGenerated: true,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

describe('which lessons are locks (preserved-lessons.ts: what Generera keeps where it stands)', () => {
  it('is a lock when it is locked, made by hand, of two classes or of named pupils, and not when Generera laid it and nobody has taken it over', () => {
    expect(isKept(source())).toBe(false);
    expect(isKept(source({ isLocked: true }))).toBe(true);
    expect(isKept(source({ isGenerated: false }))).toBe(true);
    expect(isKept(source({ extraGroupIds: ['7B'] }))).toBe(true);
    expect(isKept(source({ studentIds: ['p'] }))).toBe(true);
  });

  it('reads the groups it names as the lock\'s groups, and gives a lesson with dates its window (it is a lock in the periods it runs in)', () => {
    expect(lockOf(source({ isLocked: true, extraGroupIds: ['7B'] }))).toEqual({ id: 'l', dayOfWeek: 1, startMinutes: 660, endMinutes: 720, groupIds: ['7A', '7B'] });
    expect(lockOf(source({ isLocked: true, startDate: '2027-01-11' }))).toEqual({ id: 'l', dayOfWeek: 1, startMinutes: 660, endMinutes: 720, groupIds: ['7A'], window: { startDate: '2027-01-11', endDate: null, recurrence: null } });
    expect(lockOf(source({ isLocked: true, recurrence: 'ODD_WEEKS' }))).toEqual({ id: 'l', dayOfWeek: 1, startMinutes: 660, endMinutes: 720, groupIds: ['7A'], window: { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' } });
    expect(lockOf(source({ isLocked: true, recurrence: 'ALL_WEEKS' }))).toEqual({ id: 'l', dayOfWeek: 1, startMinutes: 660, endMinutes: 720, groupIds: ['7A'] });
    // A lesson kept by nothing but the förläggning it was written from is no lock to the engine, which is sent the row (placement-locks.ts), however it is flagged.
    expect(lockOf(source({ isLocked: true, placedOnly: true }))).toBeNull();
    expect(lockOf(source({ isLocked: true, placedOnly: false }))).not.toBeNull();
    expect(lockOf(source())).toBeNull();
  });
});

describe('which classes a group\'s pupils sit in', () => {
  const rosters = {
    membersByGroup: new Map([
      ['7A', new Set(['p1', 'p2'])],
      ['7B', new Set(['p3'])],
      ['N', new Set(['p1', 'p3'])],
      ['7A:1', new Set(['p1'])],
    ]),
    homeClassOf: new Map([
      ['p1', '7A'],
      ['p2', '7A'],
      ['p3', '7B'],
    ]),
    halfPairs: [['7A:1', '7A']] as [string, string][],
  };
  const eating = new Set(['7A', '7B']);

  it('says a class its own, a teaching group the classes of its pupils, and a half its class; and a class that does not eat to none', () => {
    const reach = classesOfGroups(rosters, ['7A', '7B', 'N', '7A:1'], eating);
    expect(reach.get('7A')).toEqual(['7A']);
    expect(reach.get('N')!.sort()).toEqual(['7A', '7B']);
    expect(reach.get('7A:1')).toEqual(['7A']);
    expect(classesOfGroups(rosters, ['N'], new Set(['7B'])).get('N')).toEqual(['7B']);
    expect(classesOfGroups(rosters, ['N'], new Set()).size).toBe(0);
  });
});

describe('the school\'s world as the rule', () => {
  const world = (lessons: SwapLesson[], over: Partial<SwapData> = {}): SwapData => ({
    ...base.data,
    lessons,
    posts: [],
    blocks: [],
    groups: [
      { id: '7A', name: '7A', kind: 'CLASS', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 },
      { id: '7B', name: '7B', kind: 'CLASS', halfOfId: null, replacesSubjectId: null, gradeLevel: 7 },
      { id: '7A:1', name: '7A:1', kind: 'CLASS', halfOfId: '7A', replacesSubjectId: null, gradeLevel: 7 },
      { id: 'N', name: 'N', kind: 'TEACHING_GROUP', halfOfId: null, replacesSubjectId: null, gradeLevel: null },
    ],
    rosters: {
      membersByGroup: new Map([
        ['7A', new Set(['p1'])],
        ['7B', new Set(['p2'])],
        ['N', new Set(['p1', 'p2'])],
      ]),
      groupsByStudent: new Map(),
      homeMembers: [],
      homeClassOf: new Map([
        ['p1', '7A'],
        ['p2', '7B'],
      ]),
      gradeOfGroup: new Map(),
      halfPairs: [],
      unplacedShare: new Map(),
    },
    lunch: { start: 660, end: 750, minutes: 30 },
    ...over,
  });

  it('has no rule at a school with no lunch, and treats a half as no class that eats', () => {
    expect(lunchBreakRuleOfData(world([], { lunch: null }))).toBeNull();
    expect(lunchBreakRuleOfData(world([], { groups: [{ id: '7A:1', name: '7A:1', kind: 'CLASS', halfOfId: '7A', replacesSubjectId: null, gradeLevel: 7 }] }))).toBeNull();
  });

  it('holds the förläggningar with a room as locks of their own beside the lessons, and not the lessons written from them (g568 M-5)', () => {
    // 7A's own lock 11:00-11:30 and a förläggning of 7A 12:00-12:30 leave 11:30-12:00 as the one break: a lesson that lands there takes it, with or without a lesson written from the row.
    const own = lesson('a', '7A', 660, 690, { isLocked: true });
    const row = { id: 'row:r', dayOfWeek: 1, startMinutes: 720, endMinutes: 750, groupIds: ['7A'] };
    const landing = [{ id: 'x', groupIds: ['7A'], slot: { dayOfWeek: 1, startMinutes: 690, endMinutes: 720 } }];
    const said = (data: SwapData): number => lunchBreakRuleOfData(data)!.introducedBy(landing, new Set(['x'])).length;
    expect(said(world([own], { placementLocks: [row] }))).toBe(1);
    expect(said(world([own]))).toBe(0);
    expect(said(world([own, lesson('w', '7A', 720, 750, { isLocked: true, placedOnly: true })]))).toBe(0);
    expect(said(world([own, lesson('w', '7A', 720, 750, { isLocked: true, placedOnly: true })], { placementLocks: [row] }))).toBe(1);
    // A lesson the school has taken over is a lock of its own beside its row.
    expect(said(world([own, lesson('w', '7A', 720, 750, { isGenerated: false })]))).toBe(1);
  });

  it('says, before a fill lays anything, which classes the bricks reach already have no break, by name and weekday, and none the bricks do not reach', () => {
    const locks = [lesson('a', '7A', 660, 720, { isLocked: true }), lesson('a2', '7A', 720, 780, { isLocked: true }), lesson('b', '7B', 660, 720, { isLocked: true }), lesson('b2', '7B', 720, 780, { isLocked: true })];
    const data = world(locks);
    expect(classesWithoutBreakAmong(data, [{ studentGroupId: 'N', extraGroupIds: [] }]).map((entry) => `${entry.className}|${entry.dayOfWeek}`).sort()).toEqual(['7A|1', '7B|1']);
    expect(classesWithoutBreakAmong(data, [{ studentGroupId: '7A', extraGroupIds: [] }])).toEqual([{ className: '7A', dayOfWeek: 1 }]);
    expect(classesWithoutBreakAmong(world([]), [{ studentGroupId: 'N', extraGroupIds: [] }])).toEqual([]);
  });
});

describe('the refusal\'s params', () => {
  it('are flat, and say the class, the weekday and the school\'s figures for a missing break, and the class for a meal', () => {
    const rule = { startMinutes: 660, endMinutes: 750, minutes: 30 };
    expect(lunchParamsOf({ classId: 'c', className: '7A', dayOfWeek: 1, kind: 'NO_BREAK' }, rule)).toEqual({ noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30' });
    expect(lunchParamsOf({ classId: 'c', className: '7A', dayOfWeek: 3, kind: 'MEAL_ON_LOCK' }, rule)).toEqual({ onMeal: 1, className: '7A', day: 3 });
  });
});
