import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import {
  directDayReads,
  draftMovesToUnpublishedDay,
  movesToUnpublishedDay,
  publishedRowsWhere,
  type DayMoveAsked,
  type PublishedDayReads,
} from './published-day';

jest.mock('../cover/cover-context', () => ({ ...jest.requireActual('../cover/cover-context'), schoolTimezone: jest.fn().mockResolvedValue('Europe/Stockholm') }));

const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

/** A Monday's lesson of class-1 moved to the Tuesday of the week after. */
const move = (over: Partial<DayMoveAsked> = {}): DayMoveAsked => ({
  schoolId: 'school-1',
  academicYearId: 'year-1',
  studentGroupId: 'class-1',
  date: day('2027-03-22'),
  movedFromDate: null,
  targetDate: day('2027-03-30'),
  targetStart: time('10:00'),
  targetEnd: time('11:00'),
  ...over,
});

const noLov = { breakDays: new Map(), closuresByDate: new Map(), gradeOfGroup: new Map([['class-1', 4]]), timezone: 'Europe/Stockholm' };

const reads = (published: boolean, landing: Record<string, unknown> = noLov) =>
  ({
    dayIsPublished: jest.fn().mockResolvedValue(published),
    landing: jest.fn().mockResolvedValue(landing),
  }) satisfies PublishedDayReads;

describe('movesToUnpublishedDay', () => {
  it('is a move to a day with no published lesson and no lov', async () => {
    const asked = reads(false);
    await expect(movesToUnpublishedDay(move(), asked)).resolves.toBe(true);
    expect(asked.dayIsPublished).toHaveBeenCalledWith('school-1', 'year-1', '2027-03-30');
    expect(asked.landing).toHaveBeenCalledWith('year-1', '2027-03-30');
  });

  it('is not one to a published day, and then the lov is not asked for', async () => {
    const asked = reads(true);
    await expect(movesToUnpublishedDay(move(), asked)).resolves.toBe(false);
    expect(asked.landing).not.toHaveBeenCalled();
  });

  it('is not one on the lesson’s own day, or back to the day it was moved from: neither is asked about', async () => {
    const asked = reads(false);
    await expect(movesToUnpublishedDay(move({ targetDate: day('2027-03-22') }), asked)).resolves.toBe(false);
    await expect(movesToUnpublishedDay(move({ movedFromDate: day('2027-03-30') }), asked)).resolves.toBe(false);
    expect(asked.dayIsPublished).not.toHaveBeenCalled();
  });

  it('asks nothing about the day the lesson stands on, also for a lesson that has been moved there', async () => {
    const asked = reads(false);
    await expect(movesToUnpublishedDay(move({ date: day('2027-03-23'), movedFromDate: day('2027-03-22'), targetDate: day('2027-03-23') }), asked)).resolves.toBe(false);
    expect(asked.dayIsPublished).not.toHaveBeenCalled();
  });

  it('leaves a closure of the class for the later hours of the move to the clash rule', async () => {
    const later = {
      ...noLov,
      closuresByDate: new Map([
        ['2027-03-30', [{ resourceType: 'STUDENT_GROUP', userId: null, roomId: null, studentGroupId: 'class-1', minGradeLevel: null, maxGradeLevel: null, date: day('2027-03-30'), startTime: time('10:30'), endTime: time('11:30') }]],
      ]),
    };
    await expect(movesToUnpublishedDay(move(), reads(false, later))).resolves.toBe(false);
  });

  it('leaves a lov to the clash rule, which says it is a lov', async () => {
    const lov = { ...noLov, breakDays: new Map([['2027-03-30', [{ startDate: day('2027-03-29'), endDate: day('2027-04-02'), minGradeLevel: null, maxGradeLevel: null }]]]) };
    await expect(movesToUnpublishedDay(move(), reads(false, lov))).resolves.toBe(false);
  });

  it('leaves a closed class to the clash rule too, but not a closure of another class', async () => {
    const closed = (studentGroupId: string) => ({
      ...noLov,
      closuresByDate: new Map([
        ['2027-03-30', [{ resourceType: 'STUDENT_GROUP', userId: null, roomId: null, studentGroupId, minGradeLevel: null, maxGradeLevel: null, date: day('2027-03-30'), startTime: time('08:00'), endTime: time('16:00') }]],
      ]),
    });
    await expect(movesToUnpublishedDay(move(), reads(false, closed('class-1')))).resolves.toBe(false);
    await expect(movesToUnpublishedDay(move(), reads(false, closed('class-2')))).resolves.toBe(true);
  });
});

describe('the rows that make a day published', () => {
  it('are the year’s lessons from the template that were published on that day, of whatever status: not moved, or moved from it', () => {
    expect(publishedRowsWhere('school-1', 'year-1', ['2027-03-30'])).toEqual({
      schoolId: 'school-1',
      masterLessonId: { not: null },
      studentGroup: { academicYearId: 'year-1' },
      OR: [{ movedFromDate: null, date: { in: [day('2027-03-30')] } }, { movedFromDate: { in: [day('2027-03-30')] } }],
    });
  });

  it('are looked for with one statement for one draft', async () => {
    const tx: TxMock = createTxMock();
    tx['calendarLesson']!['findFirst']!.mockResolvedValueOnce({ id: 'lesson-9' }).mockResolvedValueOnce(null);
    const direct = directDayReads(tx as never, 'Europe/Stockholm');
    await expect(direct.dayIsPublished('school-1', 'year-1', '2027-03-30')).resolves.toBe(true);
    await expect(direct.dayIsPublished('school-1', 'year-1', '2027-03-31')).resolves.toBe(false);
    expect(tx['calendarLesson']!['findFirst']).toHaveBeenNthCalledWith(1, { where: publishedRowsWhere('school-1', 'year-1', ['2027-03-30']), select: { id: true } });
  });
});

describe('draftMovesToUnpublishedDay', () => {
  const draft = { kind: 'OCCASION_MOVE' as const, calendarLessonId: 'lesson-1', targetDate: day('2027-03-30'), targetStart: time('10:00'), targetEnd: time('11:00') };
  const lesson = { date: day('2027-03-22'), movedFromDate: null, studentGroupId: 'class-1', studentGroup: { academicYearId: 'year-1' } };

  it('reads the lesson and asks the database about its year’s day', async () => {
    const tx: TxMock = createTxMock();
    tx['calendarLesson']!['findUnique']!.mockResolvedValue(lesson);
    tx['calendarLesson']!['findFirst']!.mockResolvedValue(null);
    await expect(draftMovesToUnpublishedDay(tx as never, 'school-1', draft)).resolves.toBe(true);
    tx['calendarLesson']!['findFirst']!.mockResolvedValue({ id: 'lesson-9' });
    await expect(draftMovesToUnpublishedDay(tx as never, 'school-1', draft)).resolves.toBe(false);
  });

  it('does not ask about the day the lesson was moved from', async () => {
    const tx: TxMock = createTxMock();
    tx['calendarLesson']!['findUnique']!.mockResolvedValue({ ...lesson, date: day('2027-03-23'), movedFromDate: draft.targetDate });
    tx['calendarLesson']!['findFirst']!.mockResolvedValue(null);
    await expect(draftMovesToUnpublishedDay(tx as never, 'school-1', draft)).resolves.toBe(false);
    expect(tx['calendarLesson']!['findFirst']).not.toHaveBeenCalled();
  });

  it('asks nothing for a change that is not a move of one date, and finds nothing for a lesson that is gone', async () => {
    const tx: TxMock = createTxMock();
    await expect(draftMovesToUnpublishedDay(tx as never, 'school-1', { ...draft, kind: 'OCCASION_ROOM' })).resolves.toBe(false);
    await expect(draftMovesToUnpublishedDay(tx as never, 'school-1', { ...draft, targetDate: null })).resolves.toBe(false);
    expect(tx['calendarLesson']!['findUnique']).not.toHaveBeenCalled();
    tx['calendarLesson']!['findUnique']!.mockResolvedValue(null);
    await expect(draftMovesToUnpublishedDay(tx as never, 'school-1', draft)).resolves.toBe(false);
    expect(tx['calendarLesson']!['findFirst']).not.toHaveBeenCalled();
  });
});
