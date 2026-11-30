import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { sharedRoomsTake, type SharedRoomAsk } from './shared-room-day';

type Query = { where?: Record<string, any> };

const SCHOOL = 'school-1';
const STARTS = new Date('2026-08-12T08:00:00.000Z');
const ENDS = new Date('2026-08-12T09:00:00.000Z');

/**
 * sharedRoomsTake answers for many lessons what sharedRoomTakes answers for one: may the room hold this lesson beside the ones that
 * stand in it? Two halls here: HALL (4 seats) holds the pupils of 7A and 7B together (two each), SMALL (3 seats) does not.
 */
describe('sharedRoomsTake', () => {
  let tx: TxMock;
  const client = () => tx as unknown as PrismaClient;
  const ask = (lessonId: string, roomId: string): SharedRoomAsk => ({ lessonId, roomId, startsAt: STARTS, endsAt: ENDS });
  const row = (id: string, studentGroupId: string) => ({ id, startsAt: STARTS, endsAt: ENDS, subjectId: 'subject-1', studentGroupId, extraGroups: [] });

  const arrange = (mode: 'OFF' | 'SOFT' | 'HARD', pairs: Array<{ i: number; id: string }>) => {
    tx = createTxMock();
    tx.lunchSetting.findUnique.mockResolvedValue({ placementSharedMode: mode });
    tx.room.findMany.mockImplementation((query: Query = {}) =>
      Promise.resolve(
        query.where?.['canBeShared']
          ? [
              { id: 'HALL', canBeShared: true, capacity: 4 },
              { id: 'SMALL', canBeShared: true, capacity: 3 },
            ]
          : [],
      ),
    );
    tx.$queryRaw.mockResolvedValue(pairs);
    tx.calendarLesson.findMany.mockResolvedValue([row('own-hall', '7A'), row('beside-hall', '7B'), row('own-small', '7A'), row('beside-small', '7B')]);
    tx.user.findMany.mockImplementation((query: Query = {}) =>
      Promise.resolve(
        [
          { id: 'a1', studentGroupId: '7A' },
          { id: 'a2', studentGroupId: '7A' },
          { id: 'b1', studentGroupId: '7B' },
          { id: 'b2', studentGroupId: '7B' },
        ].filter((pupil) => query.where?.['studentGroupId']?.in?.includes(pupil.studentGroupId)),
      ),
    );
  };
  const both = [ask('own-hall', 'HALL'), ask('own-small', 'SMALL')];
  const standing = [
    { i: 0, id: 'beside-hall' },
    { i: 1, id: 'beside-small' },
  ];

  it('answers each lesson as it would be asked alone: the hall that holds both classes takes it, the small one does not', async () => {
    arrange('HARD', standing);
    expect(await sharedRoomsTake(client(), SCHOOL, both)).toEqual(new Set(['own-hall']));
  });

  it('reads the rule, the seats, who stands in the rooms and their pupils once for all the lessons asked', async () => {
    arrange('SOFT', standing);
    await sharedRoomsTake(client(), SCHOOL, both);
    expect(tx.lunchSetting.findUnique).toHaveBeenCalledTimes(1);
    expect(tx.room.findMany).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.calendarLesson.findMany).toHaveBeenCalledTimes(1);
    expect(tx.user.findMany.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('asks who else stands in each room: SCHEDULED lessons but the lesson itself, whose hours meet its own (abutting ones do not)', async () => {
    arrange('HARD', standing);
    await sharedRoomsTake(client(), SCHOOL, both);
    const sql = (tx.$queryRaw.mock.calls[0]![0] as { strings: string[] }).strings.join('?');
    expect(sql).toContain(`l."status" = 'SCHEDULED'`);
    expect(sql).toContain(`l."id" <> v."lessonId"`);
    expect(sql).toContain(`l."roomId" = v."roomId"`);
    expect(sql).toContain(`l."startsAt" < v."endsAt"`);
    expect(sql).toContain(`l."endsAt" > v."startsAt"`);
  });

  it('reads the seats of every room asked about, not of the first one only', async () => {
    arrange('SOFT', standing);
    await sharedRoomsTake(client(), SCHOOL, both);
    const rooms = (tx.room.findMany.mock.calls[0]![0] as Query).where?.['id']?.in as string[];
    expect([...rooms].sort()).toEqual(['HALL', 'SMALL']);
  });

  it('counts the pupils who are still pupils: one who has left takes no seat (the hall has 4 seats, 7A has three pupils of whom one has left, 7B two)', async () => {
    arrange('HARD', [{ i: 0, id: 'beside-hall' }]);
    tx.user.findMany.mockImplementation((query: Query = {}) =>
      Promise.resolve(
        [
          { id: 'a1', studentGroupId: '7A', isActive: true },
          { id: 'a2', studentGroupId: '7A', isActive: true },
          { id: 'a3', studentGroupId: '7A', isActive: false },
          { id: 'b1', studentGroupId: '7B', isActive: true },
          { id: 'b2', studentGroupId: '7B', isActive: true },
        ].filter((pupil) => query.where?.['studentGroupId']?.in?.includes(pupil.studentGroupId) && (query.where?.['isActive'] === undefined || pupil.isActive === query.where['isActive'])),
      ),
    );
    expect(await sharedRoomsTake(client(), SCHOOL, [ask('own-hall', 'HALL')])).toEqual(new Set(['own-hall']));
  });

  it('takes a lesson with nobody beside it as taken (true), and asks the pupils of nobody', async () => {
    arrange('HARD', []);
    expect(await sharedRoomsTake(client(), SCHOOL, [ask('own-hall', 'HALL')])).toEqual(new Set(['own-hall']));
    expect(tx.user.findMany).not.toHaveBeenCalled();
  });

  it('takes none when the rule is off, and reads nothing more', async () => {
    arrange('OFF', standing);
    expect(await sharedRoomsTake(client(), SCHOOL, both)).toEqual(new Set());
    expect(tx.room.findMany).not.toHaveBeenCalled();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('takes none in a room that is not marked or has no seats, and reads nothing more about it', async () => {
    arrange('HARD', standing);
    tx.room.findMany.mockResolvedValue([]);
    expect(await sharedRoomsTake(client(), SCHOOL, both)).toEqual(new Set());
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('takes a lesson that is no longer there as not taken', async () => {
    arrange('HARD', standing);
    tx.calendarLesson.findMany.mockResolvedValue([row('beside-hall', '7B')]);
    expect(await sharedRoomsTake(client(), SCHOOL, [ask('own-hall', 'HALL')])).toEqual(new Set());
  });

  it('asks nothing for no lessons', async () => {
    arrange('HARD', standing);
    expect(await sharedRoomsTake(client(), SCHOOL, [])).toEqual(new Set());
    expect(tx.lunchSetting.findUnique).not.toHaveBeenCalled();
  });
});
