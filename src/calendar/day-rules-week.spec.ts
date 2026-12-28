import { ConflictException } from '@nestjs/common';
import * as boardRules from '../swaps/board-rules';
import * as rosters from '../year-rollover/projected-rosters';
import * as lessonJudge from './lesson-judge';
import * as schoolWeeks from './school-weeks';
import { dayRulesBrought, weekRulesOf, type Week, type WeekRules } from './day-rules-week';
import type { DayEntry } from './lunch-break-reads';

const at = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const clock = (hhmm: string): Date => new Date(`1970-01-01T${hhmm}:00.000Z`);

/** Förmiddagsrast 09:40–10:00 for years 7–9, every day. */
const RAST = { name: 'Förmiddagsrast', minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: null, startTime: clock('09:40'), endTime: clock('10:00') };
const rules = (over: Partial<WeekRules> = {}): WeekRules => ({ academicYearId: 'year', schoolId: 'school', rasts: [RAST], cap: null, ...over });

const entry = (id: string, start: string, end: string, groupIds: string[] = ['7A']): DayEntry => ({
  id,
  groupIds,
  startMinutes: at(start),
  endMinutes: at(end),
  startDate: null,
  endDate: null,
  recurrence: null,
});
const week = (day: number, ...entries: DayEntry[]): Week => new Map([[day, entries]]);

const tx = {
  studentGroup: { findMany: jest.fn(async () => [{ id: '7A', name: '7A' }, { id: '8B', name: '8B' }]) },
};
const user = {} as never;
const brought = (before: Week, after: Week, over: Partial<WeekRules> = {}) => dayRulesBrought(tx as never, user, rules(over), before, after);
const onRast = (className: string, day: number) => ({ code: 'LESSON_ON_RAST', params: { className, day, rast: 'Förmiddagsrast', start: '09:40', end: '10:00' } });

beforeEach(() => {
  jest.spyOn(rosters, 'rostersOfYear').mockResolvedValue(rosters.CURRENT);
  jest.spyOn(lessonJudge, 'gradeNumberingOf').mockResolvedValue('NIOARIG' as never);
  jest.spyOn(boardRules, 'readBoardFacts').mockResolvedValue({ spans: new Map([['7A', [7, 7]], ['8B', [8, 8]]]) } as never);
});
afterEach(() => jest.restoreAllMocks());

describe('weekRulesOf: a school with neither rule has no week read', () => {
  const school = (rasts: unknown[], cap: number | null) =>
    ({
      rast: { findMany: jest.fn(async () => rasts) },
      lunchSetting: { findUnique: jest.fn(async () => ({ maxLessonsPerDayPerGroup: cap })) },
    }) as never;

  it('is null without a rast and without a maximum', async () => {
    expect(await weekRulesOf(school([], null), 'year', 'school')).toBeNull();
  });

  it.each<[string, unknown[], number | null]>([
    ['a rast', [RAST], null],
    ['a maximum', [], 6],
  ])('holds the rules of a school with %s', async (_label, rasts, cap) => {
    expect(await weekRulesOf(school(rasts, cap), 'year', 'school')).toMatchObject({ rasts, cap });
  });
});

describe('dayRulesBrought: what the week after a restore breaks and the week before did not', () => {
  it('says the rast a lesson is put on, by class and day', async () => {
    expect(await brought(week(1, entry('a', '08:00', '09:00')), week(1, entry('a', '09:00', '10:00')))).toEqual([onRast('7A', 1)]);
  });

  it('says nothing of a rast the week before took as much of, whichever lesson took it', async () => {
    const before = week(1, entry('a', '09:00', '10:00'));
    expect(await brought(before, week(1, entry('b', '09:00', '10:00')))).toEqual([]);
    // Two halves at the same hour take the minutes the one lesson took.
    expect(await brought(before, week(1, entry('a', '09:00', '10:00'), entry('a2', '09:00', '10:00')))).toEqual([]);
    // Moved earlier, it takes fewer of them.
    expect(await brought(before, week(1, entry('a', '08:50', '09:50')))).toEqual([]);
  });

  it('says a lesson that takes minutes of the rast that were free', async () => {
    expect(await brought(week(1, entry('a', '08:50', '09:45')), week(1, entry('a', '08:55', '09:50')))).toEqual([onRast('7A', 1)]);
  });

  it('says nothing of a lesson that ends where the rast begins, or of a class the rast is not for', async () => {
    expect(await brought(week(1), week(1, entry('a', '08:40', '09:40')))).toEqual([]);
    jest.spyOn(boardRules, 'readBoardFacts').mockResolvedValue({ spans: new Map([['7A', [4, 4]]]) } as never);
    expect(await brought(week(1), week(1, entry('a', '09:00', '10:00')))).toEqual([]);
  });

  it('says each class once for a rast and day, in the order of the days, the classes and the clock', async () => {
    const after: Week = new Map([
      [2, [entry('c', '09:00', '10:00')]],
      [1, [entry('a', '09:00', '10:00', ['8B', '7A']), entry('b', '09:30', '10:30')]],
    ]);
    expect(await brought(new Map(), after)).toEqual([onRast('7A', 1), onRast('8B', 1), onRast('7A', 2)]);
  });

  it('says a day brought past the maximum, and not one that was past it already', async () => {
    const two = [entry('a', '08:00', '09:00'), entry('b', '10:00', '11:00')];
    const three = [...two, entry('c', '11:00', '12:00')];
    const past = { code: 'DAY_CAP_PASSED', params: { className: '7A', day: 3, count: 3, cap: 2 } };
    expect(await brought(week(3, ...two), week(3, ...three), { rasts: [], cap: 2 })).toEqual([past]);
    expect(await brought(week(3, ...three), week(3, ...three), { rasts: [], cap: 2 })).toEqual([]);
  });

  it('asks for no roster and no name when there is nothing on the board', async () => {
    tx.studentGroup.findMany.mockClear();
    expect(await brought(new Map(), new Map())).toEqual([]);
    expect(boardRules.readBoardFacts).not.toHaveBeenCalled();
    expect(tx.studentGroup.findMany).not.toHaveBeenCalled();
  });

  it('reads the classes as they stand in a year with no roster basis (two steps ahead), and passes on any other failure', async () => {
    const onIt = week(1, entry('a', '09:00', '10:00'));
    jest.spyOn(rosters, 'rostersOfYear').mockRejectedValue(new ConflictException());
    expect(await brought(new Map(), onIt)).toEqual([onRast('7A', 1)]);
    expect(boardRules.readBoardFacts).toHaveBeenCalledWith(tx, expect.objectContaining({ basis: rosters.CURRENT }));
    jest.spyOn(rosters, 'rostersOfYear').mockRejectedValue(new Error('the database is gone'));
    await expect(brought(new Map(), onIt)).rejects.toThrow('the database is gone');
  });

  it('asks one week at a time: a lesson of the even weeks put on a rast that only the odd weeks took', async () => {
    const odd: DayEntry = { ...entry('a', '09:00', '10:00'), recurrence: 'ODD_WEEKS' };
    const even = (start: string, end: string): DayEntry => ({ ...entry('b', start, end), recurrence: 'EVEN_WEEKS' });
    expect(await brought(week(1, odd, even('12:00', '13:00')), week(1, odd, even('09:00', '10:00')))).toEqual([onRast('7A', 1)]);
    // Moved to the other weeks, it takes the rast of weeks where it was free.
    expect(await brought(week(1, odd), week(1, { ...odd, recurrence: 'EVEN_WEEKS' }))).toEqual([onRast('7A', 1)]);
  });

  it('asks one week at a time of dated lessons: the spring half put on a rast that only the autumn half took', async () => {
    jest.spyOn(schoolWeeks, 'readYearSchoolDays').mockResolvedValue({ span: { startDate: '2026-08-17', endDate: '2026-10-30' } });
    const autumn: DayEntry = { ...entry('a', '09:00', '10:00'), startDate: '2026-08-17', endDate: '2026-09-18' };
    const later = (start: string, end: string): DayEntry => ({ ...entry('b', start, end), startDate: '2026-09-21', endDate: '2026-10-30' });
    expect(await brought(week(1, autumn, later('12:00', '13:00')), week(1, autumn, later('09:00', '10:00')))).toEqual([onRast('7A', 1)]);
  });

  it('reads a rast of one weekday on that day alone, and every class of a co-read lesson', async () => {
    const monday = { ...RAST, dayOfWeek: 1 };
    expect(await brought(new Map(), week(2, entry('a', '09:00', '10:00')), { rasts: [monday] })).toEqual([]);
    expect(await brought(new Map(), week(1, entry('a', '09:00', '10:00', ['7A', '8B'])), { rasts: [monday] })).toEqual([onRast('7A', 1), onRast('8B', 1)]);
    expect(await brought(new Map(), week(3, entry('a', '09:00', '10:00')), { rasts: [{ ...RAST, dayOfWeek: 3 }] })).toEqual([onRast('7A', 3)]);
  });
});
