import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { lockLunchDays } from '../optimization/regeneration-lock';
import { CURRENT } from '../year-rollover/projected-rosters';
import { judgeLessons, type JudgeItem } from './lesson-judge';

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
    expect(lockLunchDays).toHaveBeenCalledWith(tx, YEAR, [1]);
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
});
