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

  describe('the school\'s own hours, read from the snapshot (E7a PR 3): the world in memory hands the arithmetic the same reservations, frames and years as the judge does', () => {
    // 7A and 7B each hold a lock 11:00-11:30; the window is 11:00-12:30 and the break 30 minutes, so the starts 11:30-12:00 are left. A lesson 11:30-11:45 takes 11:05-11:44 and leaves 11:45-12:00.
    const locks = [lesson('a', '7A', 660, 690, { isLocked: true }), lesson('b', '7B', 660, 690, { isLocked: true })];
    const landing = [{ id: 'x', groupIds: ['7A'], slot: { dayOfWeek: 1, startMinutes: 690, endMinutes: 705 } }];
    const years = (grade: number): SwapData['rosters']['gradeOfGroup'] => new Map([['7A', grade], ['7B', grade]]);
    const hours = (over: Partial<SwapData> = {}, grade = 7): SwapData => {
      const data = world(locks, over);
      return { ...data, rosters: { ...data.rosters, gradeOfGroup: years(grade) } };
    };
    const said = (data: SwapData): string[] => lunchBreakRuleOfData(data)!.introducedBy(landing, new Set()).map((entry) => `${entry.className}|${entry.kind}|${entry.causes ?? ''}|${entry.also ?? ''}`);
    const frame = (min: number, max: number, over: Partial<SwapData['frames'][number]> = {}): SwapData['frames'][number] => ({ min, max, day: null, start: 480, end: 720, ...over });
    const reservation = (over: Partial<SwapData['constraints'][number]> = {}): SwapData['constraints'][number] => ({ resourceType: 'STUDENT_GROUP', userId: null, roomId: null, studentGroupId: '7A', minGradeLevel: null, maxGradeLevel: null, dayOfWeek: 1, startMinutes: 720, endMinutes: 750, ...over });

    it('reads the frames: a ramtid closing 12:00 for the years 7-9 takes the start the locks leave, for the classes it reaches', () => {
      expect(said(hours())).toEqual([]);
      expect(said(hours({ frames: [frame(7, 9)] }))).toEqual(['7A|NO_BREAK|locked_declared|declared']);
      expect(said(hours({ frames: [frame(1, 3)] }))).toEqual([]);
    });

    it("states a class's years in the numbering the frames are stated in: a class of åk 8 of a ten-year läsår is a year 7 to a frame", () => {
      const tenYear = (frames: SwapData['frames']): SwapData => hours({ gradeNumbering: 'TIOARIG', frames }, 8);
      expect(said(tenYear([frame(7, 7)]))).toEqual(['7A|NO_BREAK|locked_declared|declared']);
      expect(said(tenYear([frame(8, 9)]))).toEqual([]);
    });

    it("reads a class's years from its pupils' home classes, as the engine is sent them, and not from the class's own `gradeLevel` as the judge does (g662 L-4)", () => {
      // 7A is a class of year 7 (its own `gradeLevel`), but its one pupil's home class is 7B, which is year 8: the engine's request (gradeSpanOf) says 8, so a frame of the year 8 reaches 7A here
      // and one of the year 7 does not. The judge reads `StudentGroups.gradeLevel` (lunch-break-reads.ts, lesson-judge.closed-day.spec.ts) and says the opposite; the two agree for a class made
      // the ordinary way, whose pupils' home class is itself, and differ only for a class with pupils from another home class. This holds the world's side of it.
      const data = hours({ frames: [frame(8, 8)] });
      const mixed: SwapData = { ...data, rosters: { ...data.rosters, homeClassOf: new Map([['p1', '7B'], ['p2', '7B']]), gradeOfGroup: new Map([['7A', 7], ['7B', 8]]) } };
      // (7B is reached as well: its pupils are 7A's, the lesson of 7A is a lesson of theirs.)
      expect(said(mixed)).toEqual(['7A|NO_BREAK|locked_declared|declared', '7B|NO_BREAK|locked_declared|declared']);
      expect(said({ ...mixed, frames: [frame(7, 7)] })).toEqual([]);
    });

    it("tells a fill which classes have no break already with what took part beside the lessons (`also`, g662 L-2), and nothing of it for a class the lessons leave alone without one", () => {
      // The window is 11:00-12:30 and the break 30 minutes. The locks 11:00-11:30 leave the starts 11:30-12:00; a reservation of 7A 11:30-12:30 forbids 11:05-12:25 and leaves 11:00, which the locks take: together none.
      const data = hours({ constraints: [reservation({ startMinutes: 690, endMinutes: 750 })] });
      const reach = (name: string) => [{ studentGroupId: name, extraGroupIds: [] }];
      expect(classesWithoutBreakAmong(data, reach('7A'))).toEqual([{ className: '7A', dayOfWeek: 1, also: 'closed' }]);
      // 7B has no reservation: its locks leave starts, so there is nothing to say of it.
      expect(classesWithoutBreakAmong(data, reach('7B'))).toEqual([]);
      // A frame that closes at 11:45 leaves the starts 11:00-11:15, which the locks take, and the sentence names it.
      expect(classesWithoutBreakAmong(hours({ frames: [frame(7, 7, { end: 705 })] }), reach('7A'))).toEqual([{ className: '7A', dayOfWeek: 1, also: 'declared' }]);
    });

    it("reads a reservation of the class, with or without a weekday, and no other kind's", () => {
      expect(said(hours({ constraints: [reservation()] }))).toEqual(['7A|NO_BREAK|locked_closed|closed']);
      expect(said(hours({ constraints: [reservation({ dayOfWeek: null })] }))).toEqual(['7A|NO_BREAK|locked_closed|closed']);
      expect(said(hours({ constraints: [reservation({ dayOfWeek: 2 })] }))).toEqual([]);
      expect(said(hours({ constraints: [reservation({ resourceType: 'GRADE_LEVEL', studentGroupId: null, minGradeLevel: 7, maxGradeLevel: 7 })] }))).toEqual([]);
      expect(said(hours({ constraints: [reservation({ resourceType: 'TEACHER', studentGroupId: null, userId: 'u' })] }))).toEqual([]);
      // A reservation of a teaching group (N eats nothing) is read by no one.
      expect(said(hours({ constraints: [reservation({ studentGroupId: 'N' })] }))).toEqual([]);
    });

    it('reads the servings (E7a PR 4): a sitting of 11:00-12:00 for the years 7-9 takes the start the locks leave, for the classes it reaches, in the numbering the sittings are stated in', () => {
      const sitting = (min: number, max: number, over: Partial<SwapData['servings'][number]> = {}): SwapData['servings'][number] => ({ min, max, day: null, start: 660, end: 720, ...over });
      expect(said(hours({ servings: [sitting(7, 9)] }))).toEqual(['7A|NO_BREAK|locked_declared|served']);
      expect(said(hours({ servings: [sitting(1, 3)] }))).toEqual([]);
      // A class of åk 8 of a ten-year läsår is a year 7 to a sitting.
      expect(said(hours({ gradeNumbering: 'TIOARIG', servings: [sitting(7, 7)] }, 8))).toEqual(['7A|NO_BREAK|locked_declared|served']);
      expect(said(hours({ gradeNumbering: 'TIOARIG', servings: [sitting(8, 9)] }, 8))).toEqual([]);
      // A sitting of another weekday does not reach Monday, and the Monday one replaces the every-day one.
      expect(said(hours({ servings: [sitting(7, 9, { day: 2 })] }))).toEqual([]);
      expect(said(hours({ servings: [sitting(7, 9, { start: 720, end: 750 }), sitting(7, 9, { day: 1 })] }))).toEqual(['7A|NO_BREAK|locked_declared|served']);
    });

    it('owes a class nothing the day it is closed the whole window, with or without a weekday', () => {
      expect(said(hours({ constraints: [reservation({ startMinutes: 660, endMinutes: 750 })] }))).toEqual([]);
      expect(said(hours({ constraints: [reservation({ startMinutes: 660, endMinutes: 750, dayOfWeek: null })] }))).toEqual([]);
    });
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
