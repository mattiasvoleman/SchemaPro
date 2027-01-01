import type { PrismaClient } from '@prisma/client';
import { tellTeachers, taughtChange, type TaughtChange } from './teacher-notices';

const SCHOOL = '11111111-1111-4111-8111-111111111111';

describe('tellTeachers', () => {
  let notifyUsers: jest.Mock;
  let queryRaw: jest.Mock;
  /** The first day each lesson still shows, as the calendar answers it. */
  let days: Record<string, string>;
  const notifications = () => ({ notifyUsers });
  const told = () => notifyUsers.mock.calls.map(([, options]) => [options.userIds, options.meta]);
  /** What the one statement was asked with: the accounts, the subjects, the school, the lessons and the first day. */
  const asked = (call = 0) => queryRaw.mock.calls[call]!.slice(1);

  beforeEach(() => {
    notifyUsers = jest.fn(async () => 1);
    days = {};
    // Every account asked about is on, but for 'gone'.
    queryRaw = jest.fn(async (_sql: TemplateStringsArray, accounts: string[]) => [
      ...accounts.filter((id) => id !== 'gone').map((id) => ({ kind: 'ACCOUNT', id, value: null })),
      { kind: 'SUBJECT', id: 'sv', value: 'Svenska' },
      { kind: 'SUBJECT', id: 'ma', value: 'Matematik' },
      ...Object.entries(days).map(([id, value]) => ({ kind: 'DAY', id, value })),
    ]);
  });

  const lesson = (dayOfWeek: number, teacherId: string | null, coTeacherId: string | null = null, subjectId = 'sv') => ({
    subjectId,
    teacherId,
    coTeacherId,
    dayOfWeek,
    startTime: '08:10',
    endTime: '09:00',
  });
  const change = (id: string, dayOfWeek: number, teacherId: string | null, before: Array<string | null> = [], subjectId = 'sv'): TaughtChange =>
    taughtChange(id, lesson(dayOfWeek, teacherId, null, subjectId), before);

  const run = (changes: TaughtChange[], actorId?: string, from?: string) =>
    tellTeachers({ $queryRaw: queryRaw } as unknown as PrismaClient, notifications(), { schoolId: SCHOOL, actorId, changes, from });

  it('tells the teachers before and after, the second one too, with the place and no day where no row is left to show it', async () => {
    await run([taughtChange('l1', lesson(2, 'new', 'second'), ['old', null])]);
    expect(told()).toEqual([[['old', 'new', 'second'], { subjectName: 'Svenska', dayOfWeek: 2, startTime: '08:10', endTime: '09:00' }]]);
    expect(notifyUsers.mock.calls[0]![1]).toMatchObject({ schoolId: SCHOOL, type: 'SCHEDULE_CHANGED' });
  });

  it('never tells the one who made the change, nor an account that is off', async () => {
    await run([change('l1', 2, 'me', ['gone', 'other'])], 'me');
    expect(asked()[0]).toEqual(['gone', 'other']);
    expect(told()).toEqual([[['other'], expect.anything()]]);
  });

  it('reads nothing when there is nobody to tell', async () => {
    await run([change('l1', 2, 'me', [null])], 'me');
    await run([change('l1', 2, null)]);
    await run([]);
    expect(queryRaw).not.toHaveBeenCalled();
    expect(notifyUsers).not.toHaveBeenCalled();
  });

  it('tells each person once, of the lesson that shows first, with its day: the week their schedule opens on', async () => {
    days = { monday: '2027-03-15', friday: '2027-03-12' };
    await run([change('monday', 1, 'a', ['b']), change('friday', 5, 'a', [], 'ma')]);
    expect(told()).toEqual([
      [['a'], { subjectName: 'Matematik', dayOfWeek: 5, startTime: '08:10', endTime: '09:00', date: '2027-03-12' }],
      [['b'], { subjectName: 'Svenska', dayOfWeek: 1, startTime: '08:10', endTime: '09:00', date: '2027-03-15' }],
    ]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('asks for the school’s lessons, and none before the first day a publication covers', async () => {
    await run([change('l1', 2, 'a')], undefined, '2027-08-16');
    await run([change('l1', 2, 'a')]);
    expect(asked(0)).toEqual([['a'], ['sv'], SCHOOL, ['l1'], '2027-08-16']);
    expect(asked(1)[4]).toBe('-infinity');
  });
});
