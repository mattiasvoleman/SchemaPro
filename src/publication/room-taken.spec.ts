import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { lessonsMeetingABooking, lessonsMeetingALesson, type RoomAsk } from './room-taken';

const SCHOOL = '11111111-1111-4111-8111-111111111111';
const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 7, 12, hour, minute));
const ask = (lessonId: string, roomId: string, from = at(8), to = at(9)): RoomAsk => ({ lessonId, roomId, startsAt: from, endsAt: to });
const textOf = (call: unknown[]) => (call[0] as { strings: string[] }).strings.join('?');
const valuesOf = (call: unknown[]) => (call[0] as { values: unknown[] }).values;

describe('the room test of a reversal, asked once for all the lessons', () => {
  let tx: TxMock;
  const client = () => tx as unknown as PrismaClient;
  beforeEach(() => {
    tx = createTxMock();
  });

  it('asks nothing for no lessons', async () => {
    expect(await lessonsMeetingALesson(client(), SCHOOL, [])).toEqual(new Set());
    expect(await lessonsMeetingABooking(client(), [])).toEqual(new Set());
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('sends one statement however many lessons, with each lesson, room and hour as a column of its own', async () => {
    const asks = Array.from({ length: 300 }, (_, index) => ask(`lesson-${index}`, `room-${index % 7}`, at(8, index % 60), at(9, index % 60)));
    tx.$queryRaw.mockResolvedValue([{ lessonId: 'lesson-3' }, { lessonId: 'lesson-250' }]);
    expect(await lessonsMeetingALesson(client(), SCHOOL, asks)).toEqual(new Set(['lesson-3', 'lesson-250']));
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const call = tx.$queryRaw.mock.calls[0]!;
    const values = valuesOf(call);
    expect(values).toHaveLength(6);
    expect(values[0]).toEqual(asks.map((_, index) => index));
    expect(values[1]).toEqual(asks.map((entry) => entry.lessonId));
    expect(values[2]).toEqual(asks.map((entry) => entry.roomId));
    expect(values[3]).toEqual(asks.map((entry) => entry.startsAt.toISOString()));
    expect(values[4]).toEqual(asks.map((entry) => entry.endsAt.toISOString()));
    expect(values[5]).toBe(SCHOOL);
  });

  it('asks for another SCHEDULED lesson, not the lesson itself, over the hours with the ends left open', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await lessonsMeetingALesson(client(), SCHOOL, [ask('l1', 'r1')]);
    const sql = textOf(tx.$queryRaw.mock.calls[0]!);
    expect(sql).toContain(`l."status" = 'SCHEDULED'`);
    expect(sql).toContain(`l."id" <> v."lessonId"`);
    expect(sql).toContain(`l."roomId" = v."roomId"`);
    // The school too: asked for forty rooms at once, the planner otherwise read the whole table (every school's rows).
    expect(sql).toContain(`l."schoolId" = ?::uuid`);
    // The hours meet when each begins before the other ends: lessons that abut do not.
    expect(sql).toContain(`l."startsAt" < v."endsAt"`);
    expect(sql).toContain(`l."endsAt" > v."startsAt"`);
  });

  it('asks for a booking the booking flow still holds: PENDING or APPROVED, in the room, over the hours', async () => {
    tx.$queryRaw.mockResolvedValue([{ lessonId: 'l2' }]);
    expect(await lessonsMeetingABooking(client(), [ask('l1', 'r1'), ask('l2', 'r2')])).toEqual(new Set(['l2']));
    const sql = textOf(tx.$queryRaw.mock.calls[0]!);
    expect(sql).toContain('FROM "RoomBookings"');
    expect(sql).toContain(`b."status" IN ('PENDING', 'APPROVED')`);
    expect(sql).toContain(`b."roomId" = v."roomId"`);
    expect(sql).toContain(`b."startsAt" < v."endsAt"`);
    expect(sql).toContain(`b."endsAt" > v."startsAt"`);
  });
});
