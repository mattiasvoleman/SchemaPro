import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { lockLunchDays, lockYearForRegeneration } from '../optimization/regeneration-lock';
import { CURRENT } from '../year-rollover/projected-rosters';
import { judgeLessons, type JudgeItem } from './lesson-judge';
import { markAsQuestion } from './lunch-break-reads';

/*
 * KLASSENS LUNCHRAST OCH SAMTIDIGA ÄNDRINGAR (g557 L-3): the weekday's lunch lock.
 *
 * Two hand edits run side by side under the year's shared lock, so two lessons that each leave a class its one break could take it together. A landing in the lunch window (or on a meal
 * the school placed) asked by a caller that writes takes the weekday's advisory lock before the locks are read, in ascending weekday order. This holds when it is taken and when it is not,
 * over a fake database; scripts/test/probe-lunchdagen.ts holds the race itself against Postgres.
 */

jest.mock('../optimization/regeneration-lock', () => ({ ...jest.requireActual('../optimization/regeneration-lock'), lockLunchDays: jest.fn(async () => undefined) }));

const YEAR = '00000000-0000-4000-8000-000000000001';
const SCHOOL = '00000000-0000-4000-8000-0000000000aa';
const WORLD = { academicYearId: YEAR, schoolId: SCHOOL, basis: CURRENT, gradeNumbering: 'NIOARIG' as const };
const nothing = { findConflicts: async () => [] };
const time = (hours: number, minutes = 0): Date => new Date(Date.UTC(1970, 0, 1, hours, minutes));
const group = (id: string, kind: 'CLASS' | 'TEACHING_GROUP') => ({ id, name: id, halfOfId: null, replacesSubjectId: null, academicYearId: YEAR, kind });

function world() {
  const tx = createTxMock();
  tx['lunchSetting']!['findUnique']!.mockResolvedValue({ lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(12, 30), lunchMinutes: 30 });
  const groups = [group('7A', 'CLASS')];
  tx['studentGroup']!['findMany']!.mockImplementation(async (args: { where?: { kind?: string } }) => (args.where?.kind === 'CLASS' ? groups.map(({ id, name }) => ({ id, name })) : groups));
  tx['user']!['findMany']!.mockResolvedValue([{ id: 'p1', studentGroupId: '7A' }]);
  tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);
  tx['masterLesson']!['findMany']!.mockResolvedValue([{ id: 'l-7a', studentGroupId: '7A', startTime: time(11), endTime: time(11, 30), extraGroups: [] }]);
  tx['lunchSitting']!['findMany']!.mockResolvedValue([]);
  return tx;
}
const move = (day: number, start: number, end: number): JudgeItem => ({
  lesson: { id: `moving-${day}`, studentGroupId: '7A', subjectId: 's' },
  candidate: { dayOfWeek: day, startMinutes: start, endMinutes: end, teacherId: null, roomId: null },
});
const judge = (tx: ReturnType<typeof createTxMock>, items: JudgeItem[], options: { forWrite?: boolean } = {}) => judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, items, options);

describe('the weekday\'s lunch lock', () => {
  beforeEach(() => (lockLunchDays as jest.Mock).mockClear());

  it('is taken for a landing in the lunch window by a caller that writes, before the locked lessons are read', async () => {
    const tx = world();
    await judge(tx, [move(1, 11 * 60 + 30, 12 * 60)], { forWrite: true });
    expect(lockLunchDays).toHaveBeenCalledTimes(1);
    expect(lockLunchDays).toHaveBeenCalledWith(tx, YEAR, [1], ['moving-1']);
    expect((lockLunchDays as jest.Mock).mock.invocationCallOrder[0]!).toBeLessThan(tx['masterLesson']!['findMany']!.mock.invocationCallOrder[0]!);
  });

  it('is not taken by a caller that only asks (a proposal, a search, a dry run), nor for a landing outside the window', async () => {
    await judge(world(), [move(1, 11 * 60 + 30, 12 * 60)]);
    await judge(world(), [move(1, 8 * 60, 9 * 60)], { forWrite: true });
    expect(lockLunchDays).not.toHaveBeenCalled();
  });

  it('is taken for a landing on a meal the school placed even when it is outside the window', async () => {
    const tx = world();
    tx['lunchSitting']!['findMany']!.mockResolvedValue([{ studentGroupId: '7A', dayOfWeek: 1, startTime: time(14), endTime: time(14, 30), startDate: null, endDate: null }]);
    await judge(tx, [move(1, 14 * 60, 15 * 60)], { forWrite: true });
    expect(lockLunchDays).toHaveBeenCalledTimes(1);
  });

  it('is taken once for a weekday however many lessons of the request land on it', async () => {
    await judge(world(), [move(2, 11 * 60 + 30, 12 * 60), move(2, 12 * 60, 12 * 60 + 30)], { forWrite: true });
    expect(lockLunchDays).toHaveBeenCalledTimes(1);
  });

  it('is taken in ascending weekday order whatever order the request names the lessons in: no two requests wait on each other', async () => {
    const tx = world();
    await judge(tx, [move(4, 11 * 60 + 30, 12 * 60), move(1, 11 * 60 + 30, 12 * 60), move(3, 12 * 60, 12 * 60 + 30)], { forWrite: true });
    expect((lockLunchDays as jest.Mock).mock.calls.map((call) => call[2])).toEqual([[1], [3], [4]]);
  });

  it('is not taken by a transaction that holds the year\'s lock exclusively (Ta in, a change of many lessons): nobody writes beside it, and a round trip is a statement of the 20 ms every limit is to hold at (g568)', async () => {
    const tx = world();
    await lockYearForRegeneration(tx as unknown as PrismaClient, YEAR);
    await judge(tx, [move(1, 11 * 60 + 30, 12 * 60)], { forWrite: true });
    expect(lockLunchDays).not.toHaveBeenCalled();
  });

  it('is not taken by a question (a change of many lessons with dryRun writes and rolls back): it would hold the weekday for the length of the question and deadlock with another that names the days the other way round (g568)', async () => {
    const tx = world();
    markAsQuestion(tx);
    await judge(tx, [move(1, 11 * 60 + 30, 12 * 60), move(2, 11 * 60 + 30, 12 * 60)], { forWrite: true });
    expect(lockLunchDays).not.toHaveBeenCalled();
  });

  it('is taken as before by a transaction that is neither (the control of the two above)', async () => {
    const tx = world();
    await judge(tx, [move(1, 11 * 60 + 30, 12 * 60)], { forWrite: true });
    expect(lockLunchDays).toHaveBeenCalledTimes(1);
  });

  it('holds the rows of the lessons the edit moves with the weekday\'s lock, sorted once, the excluded ones (a card\'s other lessons) among them: the year, the rows, the weekday in every road (g568)', async () => {
    const tx = world();
    await judge(tx, [{ ...move(1, 11 * 60 + 30, 12 * 60), lesson: { id: 'b-second', studentGroupId: '7A', subjectId: 's' }, excludeIds: ['a-first', 'b-second'] }], { forWrite: true });
    expect(lockLunchDays).toHaveBeenCalledWith(tx, YEAR, [1], ['a-first', 'b-second']);
  });

  it('holds the weekday of each year apart: the same weekday of a second year in one transaction is another lock (g568)', async () => {
    const tx = world();
    await judgeLessons(tx as unknown as PrismaClient, nothing, WORLD, [move(1, 11 * 60 + 30, 12 * 60)], { forWrite: true });
    await judgeLessons(tx as unknown as PrismaClient, nothing, { ...WORLD, academicYearId: '00000000-0000-4000-8000-000000000002' }, [move(1, 11 * 60 + 30, 12 * 60)], { forWrite: true });
    expect((lockLunchDays as jest.Mock).mock.calls.map((call) => call[1])).toEqual([YEAR, '00000000-0000-4000-8000-000000000002']);
  });
});
