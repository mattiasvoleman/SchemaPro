import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { lockLunchDays, lockYearForRegeneration } from '../optimization/regeneration-lock';
import { holdLunchDays, markAsQuestion } from './lunch-break-reads';

/*
 * BYT PLATS TAR VECKODAGENS LUNCHLÅS (g568): holdLunchDays, the swap's door to the weekday's lunch lock. The swap judges in memory and reads the world once, so it holds the weekdays its
 * lessons land on before the world is read. The swap's own spec mocks this function; the race itself is held by scripts/test/probe-lunchdagen.ts (ld-10). This holds what the function
 * decides over a fake database: whether the school has a lunch rule or a day maximum at all, which weekdays, how many statements, in what order, and for whom it takes none.
 */

jest.mock('../optimization/regeneration-lock', () => ({ ...jest.requireActual('../optimization/regeneration-lock'), lockLunchDays: jest.fn(async () => undefined) }));

const YEAR = '00000000-0000-4000-8000-000000000001';
const OTHER_YEAR = '00000000-0000-4000-8000-000000000002';
const SCHOOL = '00000000-0000-4000-8000-0000000000aa';
const time = (hours: number, minutes = 0): Date => new Date(Date.UTC(1970, 0, 1, hours, minutes));

function school(lunch: { lunchEnabled: boolean; lunchStartTime: Date; lunchEndTime: Date; lunchMinutes: number; maxLessonsPerDayPerGroup?: number | null } | null) {
  const tx = createTxMock();
  tx['lunchSetting']!['findUnique']!.mockResolvedValue(lunch);
  return tx;
}
const WITH_LUNCH = { lunchEnabled: true, lunchStartTime: time(11), lunchEndTime: time(12, 30), lunchMinutes: 30 };
const hold = (tx: ReturnType<typeof createTxMock>, weekdays: number[], year = YEAR) => holdLunchDays(tx as unknown as PrismaClient, { academicYearId: year, schoolId: SCHOOL }, weekdays);

describe('holdLunchDays', () => {
  beforeEach(() => (lockLunchDays as jest.Mock).mockClear());

  it('takes every weekday the lessons land on in ONE call, once each and in ascending order, window or not', async () => {
    const tx = school(WITH_LUNCH);
    await hold(tx, [4, 1, 4, 3]);
    expect(lockLunchDays).toHaveBeenCalledTimes(1);
    expect(lockLunchDays).toHaveBeenCalledWith(tx, YEAR, [1, 3, 4]);
  });

  it('takes them for a school with a day maximum and no lunch rule: two swaps that each take a day\'s last place would both be let through', async () => {
    await hold(school({ ...WITH_LUNCH, lunchEnabled: false, maxLessonsPerDayPerGroup: 2 }), [2]);
    expect(lockLunchDays).toHaveBeenCalledWith(expect.anything(), YEAR, [2]);
  });

  it('takes nothing for a school with no lunch rule (not enabled, or a window that ends before it starts) and no day maximum, and reads nothing but the setting', async () => {
    for (const lunch of [null, { ...WITH_LUNCH, lunchEnabled: false }, { ...WITH_LUNCH, lunchEnabled: false, maxLessonsPerDayPerGroup: null }, { ...WITH_LUNCH, lunchEndTime: time(11) }]) {
      const tx = school(lunch);
      await hold(tx, [1, 2]);
      expect(lockLunchDays).not.toHaveBeenCalled();
      expect(tx['lunchSitting']!['findMany']).not.toHaveBeenCalled();
      expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
    }
  });

  it('remembers the weekdays it holds: a second call takes only the ones that are new, and none when there are none (a second statement is a round trip of the 20 ms every limit is to hold at)', async () => {
    const tx = school(WITH_LUNCH);
    await hold(tx, [1, 2]);
    await hold(tx, [2, 1]);
    expect(lockLunchDays).toHaveBeenCalledTimes(1);
    await hold(tx, [2, 5]);
    expect(lockLunchDays).toHaveBeenCalledTimes(2);
    expect((lockLunchDays as jest.Mock).mock.calls[1]!.slice(1)).toEqual([YEAR, [5]]);
  });

  it('holds the same weekday of another year as another lock, and reads the setting once for the transaction', async () => {
    const tx = school(WITH_LUNCH);
    await hold(tx, [1]);
    await hold(tx, [1], OTHER_YEAR);
    expect((lockLunchDays as jest.Mock).mock.calls.map((call) => call[1])).toEqual([YEAR, OTHER_YEAR]);
    expect(tx['lunchSetting']!['findUnique']).toHaveBeenCalledTimes(1);
  });

  it('takes nothing in a transaction that only asks (markAsQuestion) or that holds the year exclusively: nobody writes beside it', async () => {
    const asking = school(WITH_LUNCH);
    markAsQuestion(asking);
    await hold(asking, [1]);
    const alone = school(WITH_LUNCH);
    await lockYearForRegeneration(alone as unknown as PrismaClient, YEAR);
    await hold(alone, [1]);
    expect(lockLunchDays).not.toHaveBeenCalled();
    // and the control: the same school and weekday in a transaction that is neither
    await hold(school(WITH_LUNCH), [1]);
    expect(lockLunchDays).toHaveBeenCalledTimes(1);
  });
});
