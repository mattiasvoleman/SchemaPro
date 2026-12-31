import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { rostersOf } from '../calendar/lesson-roster';
import { comingWarning } from './coming-warning';

jest.mock('../calendar/lesson-roster', () => ({ rostersOf: jest.fn() }));

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const GROUP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUBJECT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TASK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** A Wednesday: its ISO week is 2026-10-19 to 2026-10-25, week 43. */
const ask = { schoolId: SCHOOL, groupId: GROUP, subjectId: SUBJECT, date: '2026-10-21' };

const task = (title: string, day: string) => ({
  kind: 'EXAM',
  title,
  dueDate: new Date(`${day}T00:00:00.000Z`),
  subjectId: SUBJECT,
  studentGroupId: GROUP,
  subject: { name: 'Matematik' },
  studentGroup: { name: '7A' },
});

describe('comingWarning', () => {
  let tx: TxMock;
  const rosters = rostersOf as jest.MockedFunction<typeof rostersOf>;
  const warn = (extra: { taskId?: string } = {}) => comingWarning(tx as unknown as PrismaClient, { ...ask, ...extra });

  beforeEach(() => {
    tx = createTxMock();
    rosters.mockReset();
  });

  it('says nothing and reads nothing where the school has turned the warning off', async () => {
    tx.comingTaskSettings.findUnique.mockResolvedValue({ weeklyLimit: null });
    await expect(warn()).resolves.toBeNull();
    expect(tx.comingTask.findMany).not.toHaveBeenCalled();
    expect(rosters).not.toHaveBeenCalled();
  });

  it('reads no roster when what the week holds cannot take a pupil over the limit', async () => {
    tx.comingTaskSettings.findUnique.mockResolvedValue(null);
    tx.comingTask.findMany.mockResolvedValue([task('Ett', '2026-10-19'), task('Två', '2026-10-20')]);
    await expect(warn()).resolves.toBeNull();
    expect(rosters).not.toHaveBeenCalled();
  });

  it('counts per pupil with the task in hand, and lists what reaches a pupil who goes over', async () => {
    tx.comingTaskSettings.findUnique.mockResolvedValue(null);
    tx.comingTask.findMany.mockResolvedValue([task('Ett', '2026-10-19'), task('Två', '2026-10-20'), task('Tre', '2026-10-22')]);
    rosters
      .mockResolvedValueOnce([new Set(['p1', 'p2'])])
      .mockResolvedValueOnce([new Set(['p1', 'p2']), new Set(['p1']), new Set(['p1'])]);
    await expect(warn()).resolves.toEqual({
      limit: 3,
      week: { from: '2026-10-19', to: '2026-10-25', isoWeek: expect.stringContaining('43') },
      pupils: 1,
      most: 4,
      items: [
        { date: '2026-10-19', kind: 'EXAM', subject: 'Matematik', group: '7A', title: 'Ett' },
        { date: '2026-10-20', kind: 'EXAM', subject: 'Matematik', group: '7A', title: 'Två' },
        { date: '2026-10-22', kind: 'EXAM', subject: 'Matematik', group: '7A', title: 'Tre' },
      ],
    });
  });

  it('says nothing where a pupil would have exactly the limit, and counts only active pupils', async () => {
    tx.comingTaskSettings.findUnique.mockResolvedValue(null);
    tx.comingTask.findMany.mockResolvedValue([task('Ett', '2026-10-19'), task('Två', '2026-10-20'), task('Tre', '2026-10-22')]);
    rosters.mockResolvedValueOnce([new Set(['p1'])]).mockResolvedValueOnce([new Set(['p1']), new Set(['p1']), new Set()]);
    await expect(warn()).resolves.toBeNull();
    expect(rosters.mock.calls.map((call) => call[2])).toEqual([{ pupils: 'ACTIVE' }, { pupils: 'ACTIVE', among: ['p1'] }]);
  });

  it('leaves out what is called off and the task in hand itself', async () => {
    tx.comingTaskSettings.findUnique.mockResolvedValue({ weeklyLimit: 1 });
    await warn({ taskId: TASK });
    expect(tx.comingTask.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ schoolId: SCHOOL, cancelledAt: null, id: { not: TASK } }) }),
    );
  });
});
