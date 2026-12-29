import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import { weeksWithRows } from './week-placements';

const clock = (hours: number): Date => new Date(Date.UTC(1970, 0, 1, hours));
/** A förläggning of 7A's Monday (or the weekday given) and the lesson written from it, as readLunchYear's one statement answers them. */
const placement = (dayOfWeek: number) => ({ kind: 'P', id: 'p', dayOfWeek, startTime: clock(8), minutes: 60, recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId: 's', teacherId: 't', coTeacherId: null, startDate: null, endDate: null, low: 0 });
const written = { kind: 'W', id: 'w', dayOfWeek: 1, startTime: clock(8), endTime: clock(9), recurrence: 'ALL_WEEKS', studentGroupId: '7A', subjectId: 's', teacherId: 't', coTeacherId: null, startDate: null, endDate: null, low: 0 };
const lesson = (id: string) => ({ id, dayOfWeek: 1, startTime: clock(8), endTime: clock(9), recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null });

async function weeks(rowDay: number, changed: string[]) {
  const tx = createTxMock();
  tx.$queryRaw.mockResolvedValue([placement(rowDay), written]);
  const found = await weeksWithRows(tx as unknown as PrismaClient, { academicYearId: 'y', schoolId: 's' }, [lesson('w'), lesson('b')], () => true, changed);
  return found.map(({ week, placed }) => [week.map((row) => row.id), placed.map((row) => row.id)]);
}

describe('weeksWithRows: a week’s lessons and förläggningar, as a write’s warnings count them', () => {
  it('counts a förläggning under its written lesson’s id where the two say the same, and the lesson not beside it', async () => {
    expect(await weeks(1, ['b'])).toEqual([[['b'], ['w']]]);
  });

  it('counts a förläggning that was moved as itself, beside no lesson in one week and not at all in the other', async () => {
    // The week Generera lays holds the förläggning, under its own id: an edit of the lesson is told nothing of it. The week on the board holds the lessons.
    expect(await weeks(2, ['w'])).toEqual([
      [['b'], ['row:p']],
      [['w', 'b'], []],
    ]);
  });
});
