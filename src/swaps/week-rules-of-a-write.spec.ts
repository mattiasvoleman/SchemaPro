import type { PrismaClient } from '@prisma/client';
import { testUser } from '../../test/utils/prisma-mock';
import { noteRuledWrite } from '../calendar/ruled-writes';
import type { LessonWarning } from '../calendar/master-lessons.service';
import { makeWorld } from './__fixtures__/swap-world';
import { readSwapData, type SwapData } from './swap-snapshot';
import type { SwapLesson, SwapSlot } from './swap-types';
import { warnsOfWeekRules, weekRulesBroughtByWrite, type WrittenLesson } from './week-rules-of-a-write';

jest.mock('./swap-snapshot', () => ({ ...jest.requireActual('./swap-snapshot'), readSwapData: jest.fn() }));

const base = makeWorld({ seed: 3, classes: 2, perClass: 0 });
const user = testUser();

/** A transaction with that many förläggningar with a room in the year, and whether its writes stood under a rule. */
const transaction = (placements = 0, ruled = true) => {
  const tx = { teachingRequirementPlacement: { count: jest.fn(async () => placements) } };
  if (ruled) noteRuledWrite(tx);
  return tx as typeof tx & PrismaClient;
};

const lesson = (id: string, day: number, start: number, over: Partial<SwapLesson> = {}): SwapLesson => ({
  id,
  subjectId: 's1',
  subjectName: 'Matematik',
  studentGroupId: 'c1',
  groupName: 'C1',
  teacherId: 't1',
  coTeacherId: null,
  roomId: null,
  dayOfWeek: day,
  startMinutes: start,
  endMinutes: start + 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isLocked: true,
  isGenerated: false,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

const clock = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The lesson as a write answers it. */
const written = (of: SwapLesson, warnings: readonly string[] = []): WrittenLesson => ({
  id: of.id,
  academicYearId: base.data.academicYearId,
  subjectId: of.subjectId,
  studentGroupId: of.studentGroupId,
  dayOfWeek: of.dayOfWeek,
  startTime: clock(of.startMinutes),
  endTime: clock(of.endMinutes),
  roomId: of.roomId,
  teacherId: of.teacherId,
  coTeacherId: of.coTeacherId,
  isLocked: of.isLocked,
  isParked: false,
  recurrence: of.recurrence,
  startDate: of.startDate,
  endDate: of.endDate,
  extraGroupIds: [],
  studentIds: [],
  warnings: warnings.map((code) => ({ code, params: {} }) as unknown as LessonWarning),
});

/** One lesson of c1 in s1 a day at most, and t1 two teaching days a week at most. */
const school = (lessons: SwapLesson[]): SwapData => ({
  ...base.data,
  lessons,
  posts: [{ studentGroupId: 'c1', subjectId: 's1', blockId: null, minutesBefore: 0, minutesAfter: 0, distribution: { maxLessonsPerDay: 1, minDaysBetween: null } }],
  teacherRules: new Map([['t1', { maxTeachingMinutesPerDay: null, maxTeachingDaysPerWeek: 2, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null }]]),
});

const slot = (of: SwapLesson): SwapSlot => ({ dayOfWeek: of.dayOfWeek, startMinutes: of.startMinutes, endMinutes: of.endMinutes });

const ask = (lessons: SwapLesson[], writes: WrittenLesson[], from = new Map<string, SwapSlot>(), tx = transaction()) => {
  (readSwapData as jest.Mock).mockResolvedValue(school(lessons));
  return weekRulesBroughtByWrite(tx, user, base.data.academicYearId, writes, from);
};

beforeEach(() => jest.clearAllMocks());

describe('weekRulesBroughtByWrite', () => {
  const monday = lesson('a', 1, 480);
  const second = lesson('b', 1, 600);

  it('asks nothing at all when no written lesson stands under a rule a proposal holds, förläggningar or not', async () => {
    const tx = transaction(3, false);
    expect(await ask([monday, second], [written(second)], new Map(), tx)).toBeNull();
    expect(tx.teachingRequirementPlacement.count).not.toHaveBeenCalled();
    expect(readSwapData).not.toHaveBeenCalled();
  });

  it('counts the förläggningar and reads no week when no write warned and the year has none, whatever else they warned of', async () => {
    const tx = transaction();
    expect(await ask([monday, second], [written(second, ['LUNCH_BROKEN', 'TEACHER_CONSECUTIVE_TOO_LONG', 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN'])], new Map(), tx)).toBeNull();
    expect(await ask([monday, second], [written(second)], new Map(), tx)).toBeNull();
    expect(tx.teachingRequirementPlacement.count).toHaveBeenCalledWith({ where: { roomId: { not: null }, requirement: { academicYearId: base.data.academicYearId } } });
    expect(readSwapData).not.toHaveBeenCalled();
  });

  it('asks the week without a warning when the year has a förläggning with a room, which no warning sees', async () => {
    expect(await ask([monday, second], [written(second)], new Map(), transaction(1))).toMatchObject({ code: 'DISTRIBUTION' });
  });

  it.each(['DISTRIBUTION_TOO_MANY_ON_DAY', 'DISTRIBUTION_DAYS_TOO_CLOSE', 'TEACHER_DAY_TOO_LONG', 'TEACHER_WEEK_TOO_MANY_DAYS', 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN'])('asks the week when a write warned %s, without counting förläggningar', async (code) => {
    expect(warnsOfWeekRules([written(second), written(monday, [code])])).toBe(true);
    const tx = transaction();
    await ask([monday, second], [written(second, [code])], new Map(), tx);
    expect(readSwapData).toHaveBeenCalledTimes(1);
    expect(tx.teachingRequirementPlacement.count).not.toHaveBeenCalled();
  });

  it('takes a written lesson that stood nowhere out of the week before: a second lesson on the day is the write’s', async () => {
    expect(await ask([monday, second], [written(second, ['DISTRIBUTION_TOO_MANY_ON_DAY'])])).toMatchObject({ code: 'DISTRIBUTION', worse: { kind: 'PER_DAY', dayOfWeek: 1, count: 2 } });
    // The teachers of the written lessons are read, though none of their lessons stood.
    expect(readSwapData).toHaveBeenCalledWith(expect.anything(), user, base.data.academicYearId, { alsoTeacherIds: ['t1'] });
  });

  it('puts a moved lesson back where it stood: a day that was over before the write is not the write’s', async () => {
    // Both stood on Monday already, at other hours: the move left the count as it was, though the write warns of it.
    const moved = lesson('b', 1, 720);
    expect(await ask([monday, moved], [written(moved, ['DISTRIBUTION_TOO_MANY_ON_DAY'])], new Map([['b', slot(second)]]))).toBeNull();
    // Moved there from Tuesday, it is.
    expect(await ask([monday, moved], [written(moved, ['DISTRIBUTION_TOO_MANY_ON_DAY'])], new Map([['b', { dayOfWeek: 2, startMinutes: 720, endMinutes: 780 }]]))).toMatchObject({ code: 'DISTRIBUTION' });
  });

  it('asks the written lessons as one move: two days’ lessons changing places are no third day', async () => {
    const [mon, tue] = [lesson('x', 1, 480, { subjectId: 's2' }), lesson('y', 2, 480, { subjectId: 's3' })];
    const [nowTue, nowMon] = [{ ...mon, dayOfWeek: 2, startMinutes: 600, endMinutes: 660 }, { ...tue, dayOfWeek: 1, startMinutes: 600, endMinutes: 660 }];
    const from = new Map([['x', slot(mon)], ['y', slot(tue)]]);
    expect(await ask([nowTue, nowMon], [written(nowTue, ['TEACHER_WEEK_TOO_MANY_DAYS']), written(nowMon)], from)).toBeNull();
    const nowWed = { ...tue, dayOfWeek: 3 };
    expect(await ask([mon, nowWed, lesson('z', 2, 600, { subjectId: 's4' })], [written(nowWed, ['TEACHER_WEEK_TOO_MANY_DAYS'])], new Map([['y', slot(tue)]]))).toMatchObject({ code: 'TEACHER_DAYS' });
  });
});
