import { countedByRowOf } from '../common/placement-locks';
import { makeWorld } from './__fixtures__/swap-world';
import { SwapContext, weekRuleParams } from './swap-context';
import type { SwapData } from './swap-snapshot';
import type { SwapLesson, SwapMove, SwapSlot } from './swap-types';

/*
 * THE BOARD'S OWN READING OF THE RASTS AND "Max lektioner per dag" (swap-context.ts), which the proposals are refused by and a person's own change is told by.
 *
 * The classes are year 7 and the rast is 10:00-10:20 every day.
 */

const base = makeWorld({ seed: 5, classes: 2, perClass: 0 });
const RAST = { name: 'Rasten', minGradeLevel: 7, maxGradeLevel: 7, dayOfWeek: null, startTime: new Date(Date.UTC(1970, 0, 1, 10, 0)), endTime: new Date(Date.UTC(1970, 0, 1, 10, 20)) };

const lessonOf = (id: string, classId: string, day: number, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: 'Matematik',
  studentGroupId: classId,
  groupName: classId.toUpperCase(),
  teacherId: `t-${id}`,
  coTeacherId: null,
  roomId: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: start + 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: false,
  isGenerated: true,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

const slot = (dayOfWeek: number, startMinutes: number, length = 60): SwapSlot => ({ dayOfWeek, startMinutes, endMinutes: startMinutes + length });
const contextOf = (lessons: SwapLesson[], over: Partial<SwapData> = {}, unplaced: SwapLesson[] = []): SwapContext =>
  new SwapContext({ ...base.data, lessons, posts: [], constraints: [], rasts: [RAST], ...over }, { unplaced, closedWeeks: null, sharedRooms: new Set() });
const move = (lesson: SwapLesson, to: SwapSlot): SwapMove => ({ lessonId: lesson.id, from: slot(lesson.dayOfWeek, lesson.startMinutes), to });

describe('the rasts, on the board', () => {
  const standing = lessonOf('A', 'c1', 1, 585);

  it('refuses a proposal that lays a lesson on a rast, and not one that leaves it where it stands', () => {
    const context = contextOf([standing]);
    expect(context.boardRefusal({ lesson: standing, to: slot(1, 570) })).toBe('RAST');
    expect(context.boardRefusal({ lesson: standing, to: slot(1, 585) })).toBeNull();
    // A person's own change is told instead.
    expect(context.boardRefusal({ lesson: standing, to: slot(1, 570) }, undefined, true)).toBeNull();
  });

  it('tells an own change the rast it brings the class onto: a new day, or more of it, and nothing when the class takes no more', () => {
    const context = contextOf([standing]);
    const classes = (to: SwapSlot) => context.rastsTakenBy(standing, to).map((taken) => taken.groupId);
    expect(classes(slot(2, 585))).toEqual(['c1']);
    expect(classes(slot(1, 585, 60))).toEqual([]);
    // Starting earlier takes the same 20 minutes of the rast; ending inside it takes fewer.
    expect(classes(slot(1, 540, 120))).toEqual([]);
    expect(classes(slot(1, 585, 20))).toEqual([]);
    expect(classes(slot(1, 480))).toEqual([]);
  });

  it('tells each class of a lesson of two, and tells a lesson that stands nowhere yet wherever it lands', () => {
    const both = lessonOf('B', 'c1', 1, 480, { extraGroupIds: ['c2'] });
    expect(contextOf([both]).rastsTakenBy(both, slot(1, 570)).map((taken) => taken.groupId)).toEqual(['c1', 'c2']);
    const brick = lessonOf('fill:k', 'c1', 1, 585);
    expect(contextOf([], {}, [brick]).rastsTakenBy(brick, slot(1, 585)).map((taken) => taken.groupId)).toEqual(['c1']);
  });

  it('knows no rast when the school has none', () => {
    const context = contextOf([standing], { rasts: [] });
    expect(context.rastAt(['c1'], slot(1, 585))).toBeNull();
    expect(context.rastsTakenBy(standing, slot(2, 585))).toEqual([]);
  });
});

describe('"Max lektioner per dag", on the board', () => {
  const a = lessonOf('A', 'c1', 1, 480);
  const brick = lessonOf('fill:k', 'c1', 1, 0, { isGenerated: false });

  it('counts a förläggning that is on no board as a lesson of the day', () => {
    const placement = { id: 'p', dayOfWeek: 1, startMinutes: 540, endMinutes: 600, groupIds: ['c1'] };
    const without = contextOf([a], { maxLessonsPerDay: 2, rasts: [], placementLocks: [] }, [brick]);
    const withRow = contextOf([a], { maxLessonsPerDay: 2, rasts: [], placementLocks: [placement] }, [brick]);
    expect(without.boardRefusal({ lesson: brick, to: slot(1, 660) })).toBeNull();
    expect(withRow.boardRefusal({ lesson: brick, to: slot(1, 660) })).toBe('DAY_CAP');
  });

  it('counts a lesson written from a förläggning once with its row, and a row of another subject for itself', () => {
    const autumn = { startDate: '2026-08-17', endDate: '2026-12-18' };
    const written = lessonOf('W', 'c1', 1, 540, { placedOnly: true, ...autumn });
    const rowOf = (subjectId: string, window: { startDate: string; endDate: string }) => ({ id: 'row:p', dayOfWeek: 1, startMinutes: 540, endMinutes: 600, groupIds: ['c1'], subjectId, window: { ...window, recurrence: 'ALL_WEEKS' as const } });
    const year = { startDate: '2026-08-17', endDate: '2027-06-11' };
    const pairedWith = (row: ReturnType<typeof rowOf>) => ({
      placementLocks: [row],
      countedByRow: countedByRowOf([row], [{ id: 'W', dayOfWeek: 1, groupId: 'c1', subjectId: written.subjectId, startMinutes: 540, endMinutes: 600, recurrence: 'ALL_WEEKS', ...autumn, teacherId: written.teacherId, coTeacherId: null, parked: false }]),
    });
    const refusal = (row: ReturnType<typeof rowOf>) => contextOf([written], { maxLessonsPerDay: 2, rasts: [], ...pairedWith(row), year }, [brick]).boardRefusal({ lesson: brick, to: slot(1, 660) });
    expect(refusal(rowOf('s1', autumn))).toBeNull();
    expect(refusal(rowOf('s2', autumn))).toBe('DAY_CAP');
  });

  it('counts a lesson left behind by a förläggning that was moved on the row’s day, and not on the day it stands', () => {
    // Written on Monday 09.00, and the förläggning moved to Tuesday 09.00 since.
    const written = lessonOf('W', 'c1', 1, 540, { placedOnly: true });
    const row = { id: 'row:p', dayOfWeek: 2, startMinutes: 540, endMinutes: 600, groupIds: ['c1'], subjectId: written.subjectId };
    const held = contextOf([a, written], { maxLessonsPerDay: 2, rasts: [], placementLocks: [row], countedByRow: new Map([['W', 'row:p']]) }, [brick]);
    expect(held.boardRefusal({ lesson: brick, to: slot(1, 660) })).toBeNull();
    const two = contextOf([a, written, lessonOf('B', 'c1', 2, 480)], { maxLessonsPerDay: 2, rasts: [], placementLocks: [row], countedByRow: new Map([['W', 'row:p']]) }, [brick]);
    expect(two.boardRefusal({ lesson: brick, to: slot(2, 660) })).toBe('DAY_CAP');
  });

  it('refuses a set of two that together fill a day past it, though neither does alone, and not an own change', () => {
    const c = lessonOf('C', 'c1', 2, 480);
    const context = contextOf([a, c], { maxLessonsPerDay: 2, rasts: [] }, [brick]);
    const lay = move(brick, slot(1, 540));
    const shift = move(c, slot(1, 660));
    expect(context.boardVerdict([lay])).toBeNull();
    expect(context.boardVerdict([shift])).toBeNull();
    expect(context.boardVerdict([lay, shift])).toBe('DAY_CAP');
    expect(context.boardVerdict([lay, shift], true)).toBeNull();
  });
});

describe('a rast that asks for a lesson before it, on the board', () => {
  const ASKS = { ...RAST, requiresLessonBefore: true };
  const morning = lessonOf('M', 'c1', 1, 480);
  const after = lessonOf('E', 'c1', 1, 630);
  const tuesday = lessonOf('T', 'c1', 2, 480);
  const brick = lessonOf('fill:k', 'c1', 1, 0, { isGenerated: false });
  const asking = (lessons: SwapLesson[], over: Partial<SwapData> = {}) => contextOf(lessons, { rasts: [ASKS], lunch: null, ...over }, [brick]);

  it('refuses a proposal that lays a lesson after the rast on a day with none before it, and not on a day that has one', () => {
    const context = asking([morning]);
    expect(context.boardRefusal({ lesson: brick, to: slot(1, 630) })).toBeNull();
    expect(context.boardRefusal({ lesson: brick, to: slot(2, 630) })).toBe('RAST_BEFORE');
    // A lesson before the rast is the one it asks for.
    expect(context.boardRefusal({ lesson: brick, to: slot(2, 480) })).toBeNull();
    // A person's own change is told instead, and the prune of one landing of a longer move leaves it to the whole move.
    expect(context.boardRefusal({ lesson: brick, to: slot(2, 630) }, undefined, true)).toBeNull();
    expect(context.boardRefusal({ lesson: brick, to: slot(2, 630) }, undefined, false, false)).toBeNull();
    // Without the tick there is nothing to ask.
    expect(contextOf([morning], { lunch: null }, [brick]).boardRefusal({ lesson: brick, to: slot(2, 630) })).toBeNull();
  });

  it('refuses a move that takes the only lesson before the rast while one stays after it, and not one that brings another', () => {
    const context = asking([morning, after, tuesday]);
    expect(context.boardVerdict([move(morning, slot(3, 480))])).toBe('RAST_BEFORE');
    expect(context.boardVerdict([move(morning, slot(1, 720))])).toBe('RAST_BEFORE');
    // The move as a whole: Tuesday's takes its place.
    expect(context.boardVerdict([move(morning, slot(2, 480)), move(tuesday, slot(1, 480))])).toBeNull();
    // With the lesson after the rast gone too the day asks nothing.
    expect(context.boardVerdict([move(morning, slot(3, 480)), move(after, slot(3, 630))])).toBeNull();
    expect(context.boardVerdict([move(morning, slot(3, 480))], true)).toBeNull();
  });

  it('lets a day that lacks the lesson already be changed, and brings the lack to no other day', () => {
    const context = asking([after]);
    expect(context.boardVerdict([move(after, slot(1, 720))])).toBeNull();
    expect(context.boardVerdict([move(after, slot(2, 630))])).toBe('RAST_BEFORE');
    expect(context.rastBeforeLost([{ lesson: after, to: slot(2, 630) }], new Set([after.id]))).toEqual({ groupId: 'c1', dayOfWeek: 2, rast: 'Rasten' });
  });

  it('counts a lesson of a group that shares a pupil with the class, and a förläggning that is on no board', () => {
    const half = lessonOf('H', 'g1', 1, 480);
    const sharing = { ...base.data.rosters, groupsByStudent: new Map([['p1', new Set(['c1', 'g1'])]]) };
    expect(asking([half]).boardRefusal({ lesson: brick, to: slot(1, 630) })).toBe('RAST_BEFORE');
    expect(asking([half], { rosters: sharing }).boardRefusal({ lesson: brick, to: slot(1, 630) })).toBeNull();
    const placement = { id: 'p', dayOfWeek: 1, startMinutes: 480, endMinutes: 540, groupIds: ['c1'] };
    expect(asking([], { placementLocks: [placement] }).boardRefusal({ lesson: brick, to: slot(1, 630) })).toBeNull();
  });

  it('asks from the minute the rast ends, and tells every day and every rast a move leaves without its lesson', () => {
    const LATER = { ...ASKS, name: 'Eftermiddagsrasten', startTime: new Date(Date.UTC(1970, 0, 1, 13, 0)), endTime: new Date(Date.UTC(1970, 0, 1, 13, 20)) };
    expect(asking([]).boardRefusal({ lesson: brick, to: slot(2, 620) })).toBe('RAST_BEFORE');
    const second = lessonOf('fill:l', 'c1', 1, 0, { isGenerated: false });
    const context = contextOf([], { rasts: [ASKS, LATER], lunch: null }, [brick, second]);
    const landings = [
      { lesson: brick, to: slot(2, 800) },
      { lesson: second, to: slot(3, 620) },
    ];
    expect(context.rastLosses(landings, new Set()).map((loss) => [loss.groupId, loss.dayOfWeek, loss.rast, loss.stretch.from, loss.stretch.to, loss.stretch.after])).toEqual([
      ['c1', 2, 'Rasten', 480, 600, 620],
      ['c1', 2, 'Eftermiddagsrasten', 620, 780, 800],
      ['c1', 3, 'Rasten', 480, 600, 620],
    ]);
    // The first of them is what a single question is told.
    expect(context.rastBeforeLost(landings, new Set())).toEqual({ groupId: 'c1', dayOfWeek: 2, rast: 'Rasten' });
  });
});

describe('a förläggning that is on no board, in a teacher’s week', () => {
  const oneDay = new Map([['t9', { maxTeachingMinutesPerDay: null, maxTeachingDaysPerWeek: 1, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }]]);
  const brick = lessonOf('fill:k', 'c1', 1, 0, { teacherId: 't9', recurrence: 'EVEN_WEEKS', isGenerated: false });
  const row = (over: Partial<NonNullable<SwapData['placementLocks']>[number]> = {}) => ({ id: 'row:p', dayOfWeek: 1, startMinutes: 540, endMinutes: 600, groupIds: ['c2'], subjectId: 's1', teacherId: 't9', ...over });
  /** What laying t9's brick on Tuesday makes worse, with that row on Monday. */
  const worse = (placement: ReturnType<typeof row>) =>
    contextOf([], { rasts: [], teacherRules: oneDay, placementLocks: [placement] }, [brick]).weekRulesPassedBy([{ lesson: brick, to: slot(2, 660) }], new Set())?.code ?? null;

  it('counts the row for its teacher and for its co-teacher', () => {
    expect(worse(row())).toBe('TEACHER_DAYS');
    expect(worse(row({ teacherId: 't-other', coTeacherId: 't9' }))).toBe('TEACHER_DAYS');
    expect(worse(row({ teacherId: 't-other' }))).toBeNull();
  });

  it('counts it in its own weeks alone: a row of the odd weeks holds no day of a brick of the even ones', () => {
    const inWeeks = (recurrence: 'ODD_WEEKS' | 'EVEN_WEEKS' | 'ALL_WEEKS') => worse(row({ window: { recurrence, startDate: null, endDate: null } }));
    expect(inWeeks('ODD_WEEKS')).toBeNull();
    expect(inWeeks('EVEN_WEEKS')).toBe('TEACHER_DAYS');
    expect(inWeeks('ALL_WEEKS')).toBe('TEACHER_DAYS');
  });
});

describe('lärarens lunch and vila, on the board', () => {
  const owed = (lunch: boolean, restMinutes: number | null = null) =>
    new Map([['t9', { lunch: lunch ? { startMinutes: 660, endMinutes: 780, minutes: 30 } : null, restMinutes }]]);
  const morning = lessonOf('A', 'c1', 1, 630, { teacherId: 't9' });
  const brick = lessonOf('fill:k', 'c1', 1, 0, { teacherId: 't9', isGenerated: false });
  const asked = (over: Partial<SwapData>, lessons = [morning]) => contextOf(lessons, { rasts: [], ...over }, [brick]);

  it('refuses a proposal that leaves the teacher no lunch in the window, and not a person’s own change', () => {
    const context = asked({ teacherTimes: owed(true) });
    // 11:30 to 12:00 is left of the window, then 11:30 to 11:55.
    expect(context.boardRefusal({ lesson: brick, to: slot(1, 720) })).toBeNull();
    expect(context.boardRefusal({ lesson: brick, to: slot(1, 715) })).toBe('TEACHER_LUNCH');
    expect(context.boardRefusal({ lesson: brick, to: slot(1, 715) }, undefined, true)).toBeNull();
    expect(context.weekRulesPassedBy([{ lesson: brick, to: slot(1, 715) }], new Set())).toEqual({
      code: 'TEACHER_LUNCH',
      teacherId: 't9',
      worse: { kind: 'LUNCH', dayOfWeek: 1, minutes: 30 },
    });
  });

  it('owes no lunch where the teacher’s weekly reservation or another school’s hold covers the window', () => {
    const reserved = { resourceType: 'TEACHER', userId: 't9', roomId: null, studentGroupId: null, dayOfWeek: 1, startMinutes: 600, endMinutes: 840 };
    expect(asked({ teacherTimes: owed(true), constraints: [reserved] as never }).weekRulesPassedBy([{ lesson: brick, to: slot(1, 715) }], new Set())).toBeNull();
    const hold = { holdId: 'h', resourceKind: 'TEACHER' as const, resourceId: 't9', dayOfWeek: 1, startTime: '10:00', endTime: '14:00', schools: ['Östra'] };
    expect(asked({ teacherTimes: owed(true), holds: [hold] as never }).weekRulesPassedBy([{ lesson: brick, to: slot(1, 715) }], new Set())).toBeNull();
  });

  it('takes the minutes the class’s corridor needs after a lesson from the lunch', () => {
    const corridor = { min: 7, max: 7, day: null, start: 480, end: 1080, changeover: 5 };
    const context = asked({ teacherTimes: owed(true), frames: [corridor] });
    expect(context.boardRefusal({ lesson: brick, to: slot(1, 720) })).toBe('TEACHER_LUNCH');
  });

  it('takes the arriving lesson’s own corridor from the lunch, with no other lesson that day', () => {
    const corridor = { min: 7, max: 7, day: null, start: 480, end: 1080, changeover: 5 };
    const context = asked({ teacherTimes: owed(true), frames: [corridor] }, []);
    // 11:25 to 12:30: 25 minutes before it, 30 after it, of which the corridor takes 5.
    expect(context.boardRefusal({ lesson: brick, to: slot(1, 685, 65) })).toBe('TEACHER_LUNCH');
  });

  it('refuses a proposal that cuts the night to the next school day, and says the rest the rule asks', () => {
    const context = asked({ teacherTimes: owed(false, 960) }, [lessonOf('E', 'c1', 1, 960, { teacherId: 't9' })]);
    expect(context.boardRefusal({ lesson: brick, to: slot(2, 540) })).toBeNull();
    expect(context.boardRefusal({ lesson: brick, to: slot(2, 530) })).toBe('TEACHER_DAILY_REST');
    expect(weekRuleParams(context.weekRulesPassedBy([{ lesson: brick, to: slot(2, 530) }], new Set())!)).toEqual({ minutes: 960 });
  });
});

describe('g823: a lesson written from a förläggning, in a teacher’s week and a class’s day', () => {
  const minutesADay = (maxTeachingMinutesPerDay: number) => new Map([['t9', { maxTeachingMinutesPerDay, maxTeachingDaysPerWeek: null, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }]]);
  const written = lessonOf('W', 'c1', 1, 480, { teacherId: 't9' });
  const brick = lessonOf('fill:k', 'c1', 1, 0, { teacherId: 't9', isGenerated: false });
  // The förläggning moved to 10.00 since the lesson was written at 08.00: the row counts, the lesson does not.
  const row = { id: 'row:p', dayOfWeek: 1, startMinutes: 600, endMinutes: 660, groupIds: ['c1'], subjectId: 's1', teacherId: 't9' };
  const rows = { rasts: [], placementLocks: [row], countedByRow: new Map([['W', 'row:p']]) };

  it('does not count the lesson beside its row when another arrives', () => {
    const context = contextOf([written], { ...rows, teacherRules: minutesADay(120) }, [brick]);
    expect(context.weekRulesPassedBy([{ lesson: brick, to: slot(1, 780) }], new Set())).toBeNull();
  });

  it('does not count the lesson where it is moved to', () => {
    const context = contextOf([written], { ...rows, teacherRules: minutesADay(60) }, [brick]);
    expect(context.weekRulesPassedBy([{ lesson: written, to: slot(1, 780) }], new Set(['W']))).toBeNull();
    const day = contextOf([written, lessonOf('A', 'c1', 1, 720)], { ...rows, maxLessonsPerDay: 2 }, []);
    expect(day.boardRefusal({ lesson: written, to: slot(1, 840) })).toBeNull();
  });
});

describe('g823: a pinned förläggning and the corridor in the teacher’s lunch', () => {
  const times = new Map([['t9', { lunch: { startMinutes: 660, endMinutes: 780, minutes: 30 }, restMinutes: null }]]);
  const corridor = { min: 7, max: 7, day: null, start: 480, end: 1080, changeover: 5 };
  const brick = lessonOf('fill:k', 'c1', 1, 0, { teacherId: 't9', isGenerated: false });
  const row = { id: 'row:p', dayOfWeek: 1, startMinutes: 630, endMinutes: 690, groupIds: ['c1'], subjectId: 's1', teacherId: 't9' };

  it('takes the corridor after a row the engine pins (no room, or a block’s), and none after a locked one', () => {
    const answer = (pinned: boolean) => contextOf([], { rasts: [], teacherTimes: times, frames: [corridor], placementLocks: [{ ...row, ...(pinned ? { pinned: true } : {}) }] }, [brick]).boardRefusal({ lesson: brick, to: slot(1, 720) });
    expect(answer(true)).toBe('TEACHER_LUNCH');
    expect(answer(false)).toBeNull();
  });
});

describe('a förläggning and the lesson written from it: the week on the board, and the week the next Generera lays', () => {
  const ASKS = { ...RAST, requiresLessonBefore: true };
  const rowAt = (day: number, start: number, over: Record<string, unknown> = {}) => ({ id: 'row:p', dayOfWeek: day, startMinutes: start, endMinutes: start + 60, groupIds: ['c1'], subjectId: 's1', teacherId: 't9', ...over });
  const paired = (lessons: SwapLesson[], row: ReturnType<typeof rowAt>, over: Partial<SwapData> = {}, unplaced: SwapLesson[] = []) =>
    contextOf(lessons, { rasts: [], lunch: null, placementLocks: [row], countedByRow: new Map([['W', 'row:p']]), apart: new Set(['W']), ...over }, unplaced);
  const brick = (teacherId: string) => lessonOf('fill:k', 'c1', 1, 0, { teacherId, isGenerated: false });
  const LOST = { groupId: 'c1', dayOfWeek: 2, rast: 'Rasten' };

  it('asks the rast of the week Generera lays without the written lesson beside its row', () => {
    // The row stands after the rast and the lesson written from it still before: moving the other lesson before the rast leaves Generera's day without one.
    const [w, u] = [lessonOf('W', 'c1', 2, 480), lessonOf('U', 'c1', 2, 540)];
    const context = paired([w, u], rowAt(2, 780), { rasts: [ASKS] });
    expect(context.rastBeforeLost([{ lesson: u, to: slot(2, 840) }], new Set(['U']))).toEqual(LOST);
  });

  it('asks it without the written lesson where it is moved to: Generera lays the förläggning where its row says', () => {
    const [w, u] = [lessonOf('W', 'c1', 2, 780), lessonOf('U', 'c1', 2, 480)];
    const context = paired([w, u], rowAt(2, 840), { rasts: [ASKS] });
    expect(context.rastBeforeLost([{ lesson: w, to: slot(2, 480) }, { lesson: u, to: slot(2, 900) }], new Set(['W', 'U']))).toEqual(LOST);
  });

  it('asks it of the week on the board too: moving the written lesson past the rast is told though its row stays before', () => {
    const [w, e] = [lessonOf('W', 'c1', 2, 480), lessonOf('E', 'c1', 2, 630)];
    const context = paired([w, e], rowAt(2, 480), { rasts: [ASKS], apart: new Set() });
    expect(context.rastBeforeLost([{ lesson: w, to: slot(2, 720) }], new Set(['W']))).toEqual(LOST);
  });

  it('counts a lesson left behind on its own day, and its förläggning on the row’s', () => {
    // Written on Monday, the förläggning moved to Tuesday since.
    const context = paired([lessonOf('W', 'c1', 1, 480), lessonOf('A', 'c1', 1, 720), lessonOf('T', 'c1', 2, 720)], rowAt(2, 480), { maxLessonsPerDay: 2 }, [brick('t1')]);
    expect(context.boardRefusal({ lesson: brick('t1'), to: slot(1, 840) })).toBe('DAY_CAP');
    expect(context.boardRefusal({ lesson: brick('t1'), to: slot(2, 840) })).toBe('DAY_CAP');
    expect(context.boardRefusal({ lesson: brick('t1'), to: slot(3, 840) })).toBeNull();
  });

  it('counts the lesson for the teacher who has it on the board and the förläggning for the one its row says', () => {
    const rule = { maxTeachingMinutesPerDay: 60, maxTeachingDaysPerWeek: null, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null };
    const w = lessonOf('W', 'c1', 1, 480, { teacherId: 't8' });
    const ask = (teacherId: string) => paired([w], rowAt(1, 480), { teacherRules: new Map([[teacherId, rule]]) }, [brick(teacherId)]).weekRulesPassedBy([{ lesson: brick(teacherId), to: slot(1, 780) }], new Set());
    for (const teacherId of ['t8', 't9']) expect([teacherId, ask(teacherId)?.code]).toEqual([teacherId, 'TEACHER_DAY_MINUTES']);
  });

  it('answers about a teacher’s lunch alike whether or not another pair has come apart: a pair that says the same is its förläggning on the board too', () => {
    const corridor = { min: 7, max: 7, day: null, start: 480, end: 1080, changeover: 10 };
    const teacherTimes = new Map([['t9', { lunch: { startMinutes: 660, endMinutes: 720, minutes: 30 }, restMinutes: null }]]);
    // The förläggning has a room, so the engine lays no corridor after it; the board lays one after the lesson written from it. 10.20 to 11.20, and a brick at 11.50 leaves the lunch its 30 minutes.
    const lessons = [lessonOf('W', 'c1', 1, 620, { teacherId: 't9' }), lessonOf('V', 'c2', 2, 540, { teacherId: 't8' })];
    const rows = [rowAt(1, 620), { ...rowAt(3, 540), id: 'row:v', groupIds: ['c2'], teacherId: 't8' }];
    const ask = (apart: string[]) =>
      contextOf(lessons, { rasts: [], lunch: null, teacherTimes, frames: [corridor], placementLocks: rows, countedByRow: new Map([['W', 'row:p'], ['V', 'row:v']]), apart: new Set(apart) }, [brick('t9')]).boardRefusal({
        lesson: brick('t9'),
        to: slot(1, 710, 40),
      });
    expect([ask([]), ask(['V'])]).toEqual([null, null]);
  });

  it('counts a lesson and a förläggning of another length once in each week', () => {
    const lessons = [lessonOf('W', 'c1', 1, 480), lessonOf('A', 'c1', 1, 720)];
    const context = paired(lessons, rowAt(1, 480, { endMinutes: 520 }), { maxLessonsPerDay: 3 }, [brick('t1')]);
    expect(context.boardRefusal({ lesson: brick('t1'), to: slot(1, 840) })).toBeNull();
  });
});

describe('a lesson two classes sit, in the post of the class it is read with (samläsning)', () => {
  const postOf = (maxLessonsPerDay: number) => [{ studentGroupId: 'c2', subjectId: 's1', distribution: { maxLessonsPerDay, minDaysBetween: null } }] as never;
  const shared = (day: number) => lessonOf('S', 'c1', day, 480, { extraGroupIds: ['c2'] });
  const own = (id: string, day: number) => lessonOf(id, 'c2', day, 540);
  const breach = (context: SwapContext, lesson: SwapLesson, to: SwapSlot) => context.weekRulesPassedBy([{ lesson, to }], new Set([lesson.id]));
  const tooMany = (count: number, max: number) => ({ code: 'DISTRIBUTION', groupId: 'c2', subjectId: 's1', worse: { kind: 'PER_DAY', dayOfWeek: 2, count, max } });

  it('counts it when it is the lesson that moves', () => {
    const [s, x] = [shared(1), own('X', 2)];
    expect(breach(contextOf([s, x], { rasts: [], posts: postOf(1) }), s, slot(2, 660))).toEqual(tooMany(2, 1));
  });

  it('counts it when it is the lesson that stands there', () => {
    const [s, x] = [shared(2), own('X', 1)];
    expect(breach(contextOf([s, x], { rasts: [], posts: postOf(1) }), x, slot(2, 660))).toEqual(tooMany(2, 1));
  });

  it.each([
    ['the week the next Generera lays', 3, 2],
    ['the week on the board', 2, 3],
  ])('counts it in %s, where only that week is too full', (_week, writtenDay, rowDay) => {
    const [s, x, w] = [shared(2), own('X', 4), own('W', writtenDay)];
    const row = { id: 'row:p', dayOfWeek: rowDay, startMinutes: 780, endMinutes: 840, groupIds: ['c2'], subjectId: 's1', teacherId: 't9' };
    const context = contextOf([s, x, w], { rasts: [], lunch: null, posts: postOf(2), placementLocks: [row], countedByRow: new Map([['W', 'row:p']]), apart: new Set(['W']) });
    expect(breach(context, x, slot(2, 660))).toEqual(tooMany(3, 2));
  });
});
