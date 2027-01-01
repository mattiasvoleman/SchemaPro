import type { PrismaClient } from '@prisma/client';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationDeliveryService } from '../notifications/notification-delivery.service';
import { NotificationsService } from '../notifications/notifications.service';
import { tellTeachers, taughtChange, type TaughtChange } from './teacher-notices';

const SCHOOL = '11111111-1111-4111-8111-111111111111';

describe('tellTeachers', () => {
  let notifyUsers: jest.Mock;
  let queryRaw: jest.Mock;
  /** The first day each lesson still shows, as the calendar answers it. */
  let days: Record<string, string>;
  const notifications = () => ({ notifyUsers });
  /** Who was told what: the people of each notice that says one thing, in the order they were told. */
  const told = () =>
    notifyUsers.mock.calls.flatMap(([, options]) => {
      const said = new Map<unknown, string[]>();
      for (const id of options.userIds as string[]) said.set(options.metaFor.get(id), [...(said.get(options.metaFor.get(id)) ?? []), id]);
      return [...said].map(([meta, ids]) => [ids, meta]);
    });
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

  it('names the lesson that shows before one no row shows, and of the rest the earliest day of the week and then the earliest hour', async () => {
    days = { late: '2027-03-19' };
    const at = (id: string, dayOfWeek: number, startTime: string): TaughtChange => ({ ...change(id, dayOfWeek, 'a'), startTime });
    await run([at('unshown', 1, '08:10'), at('late', 5, '13:00')]);
    expect(told()).toEqual([[['a'], expect.objectContaining({ dayOfWeek: 5, date: '2027-03-19' })]]);
    days = {};
    notifyUsers.mockClear();
    await run([at('wednesday', 3, '08:10'), at('monday', 1, '13:00')]);
    await run([at('a-later', 1, '13:00'), at('b-earlier', 1, '08:10')]);
    expect(told()).toEqual([
      [['a'], expect.objectContaining({ dayOfWeek: 1, startTime: '13:00' })],
      [['a'], expect.objectContaining({ dayOfWeek: 1, startTime: '08:10' })],
    ]);
  });

  it('writes the notices of ten lessons with ten teachers in one go', async () => {
    const createMany = jest.fn().mockResolvedValue({ count: 10 });
    const service = new NotificationsService({} as unknown as PrismaService, { wants: () => false, emailConfigured: () => false } as unknown as NotificationDeliveryService);
    const teachers = Array.from({ length: 10 }, (_, i) => `t${i}`);
    const changes = teachers.map((teacher, i) => change(`l${i}`, (i % 5) + 1, teacher, [], i % 2 === 0 ? 'sv' : 'ma'));
    await tellTeachers({ $queryRaw: queryRaw, notification: { createMany } } as unknown as PrismaClient, service, { schoolId: SCHOOL, actorId: undefined, changes });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledTimes(1);
    const rows = createMany.mock.calls[0]![0].data as Array<{ userId: string; meta: { subjectName: string; dayOfWeek: number } }>;
    expect(rows.map((row) => row.userId).sort()).toEqual(teachers);
    // And each row says what its own lesson is.
    for (const row of rows) {
      const i = Number(row.userId.slice(1));
      expect(row.meta).toMatchObject({ subjectName: i % 2 === 0 ? 'Svenska' : 'Matematik', dayOfWeek: (i % 5) + 1 });
    }
  });

  it('asks for the school’s lessons, and none before the first day a publication covers', async () => {
    await run([change('l1', 2, 'a')], undefined, '2027-08-16');
    await run([change('l1', 2, 'a')]);
    expect(asked(0)).toEqual([['a'], ['sv'], SCHOOL, ['l1'], '2027-08-16']);
    expect(asked(1)[4]).toBe('-infinity');
  });
});
