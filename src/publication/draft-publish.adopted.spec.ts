import type { PrismaClient } from '@prisma/client';
import { rowsToBeAdopted } from './draft-publish';
import { readDraftMasters } from './published-grundschema';

jest.mock('./published-grundschema', () => ({ ...jest.requireActual('./published-grundschema'), readDraftMasters: jest.fn() }));

const school = { schoolId: 'school', academicYearId: 'year' };
const NOW = new Date('2027-01-01T00:00:00.000Z');
const day = new Date('2027-01-12T00:00:00.000Z'); // a Tuesday
const clock = (hour: number) => new Date(Date.UTC(1970, 0, 1, hour));
const master = (id: string, hour: number, over: Record<string, unknown> = {}) => ({
  id, subjectId: 's', studentGroupId: 'g', dayOfWeek: 2, startTime: clock(hour), endTime: clock(hour + 1), recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isParked: false, extraGroups: [], participants: [], ...over,
});
/** A recorded, cancelled row at `hour` (the school's clock is UTC here), as the read of the publication answers it. */
const recorded = (id: string, hour: number) => ({
  id, date: '2027-01-12', startsAt: new Date(`2027-01-12T${String(hour).padStart(2, '0')}:00:00.000Z`), endsAt: new Date(`2027-01-12T${String(hour + 1).padStart(2, '0')}:00:00.000Z`),
  subjectId: 's', studentGroupId: 'g', status: 'CANCELLED', roomId: null, noted: false, extraGroupIds: [], pupilIds: [], substitute: false, attended: false, logged: false, movedFromDate: null, movedFromStart: null, movedFromEnd: null,
});

function fake(details: ReturnType<typeof recorded>[], taken: Array<{ masterLessonId: string; date: Date }> = []) {
  const lessons = jest.fn().mockResolvedValueOnce(details.map(() => ({ date: day, subjectId: 's', studentGroupId: 'g' }))).mockResolvedValueOnce(taken);
  const pending = jest.fn().mockResolvedValue(details.map((row) => ({ calendarLessonId: row.id, masterLessonId: `old-${row.id}` })));
  const tx = {
    calendarLesson: { findMany: lessons },
    publicationPendingRemoval: { findMany: pending },
    school: { findUniqueOrThrow: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
    $queryRaw: jest.fn().mockResolvedValue(details),
  } as unknown as PrismaClient;
  return { tx, lessons, pending };
}

describe('the recorded rows the next publication would adopt', () => {
  it('are those with one lesson of the draft on their day and time that no parked lesson and no row already there stands for', async () => {
    jest.mocked(readDraftMasters).mockResolvedValue([master('again', 8), master('parked', 10, { isParked: true }), master('there', 12)] as never);
    const { tx, pending } = fake([recorded('made-again', 8), recorded('onto-parked', 10), recorded('there-already', 12), recorded('gone', 14)], [{ masterLessonId: 'there', date: day }]);
    expect([...(await rowsToBeAdopted(tx, school, ['made-again', 'onto-parked', 'there-already', 'gone'], NOW))]).toEqual(['made-again']);
    expect(pending.mock.calls[0]![0].where).toMatchObject({ schoolId: 'school', academicYearId: 'year', calendarLesson: { schoolId: 'school', date: { in: [day] }, subjectId: { in: ['s'] }, studentGroupId: { in: ['g'] } } });
  });

  it('are none of two that claim one lesson, though only one is asked about', async () => {
    jest.mocked(readDraftMasters).mockResolvedValue([master('again', 8)] as never);
    const { tx } = fake([recorded('mine', 8), recorded('the-others', 8)]);
    expect((await rowsToBeAdopted(tx, school, ['mine'], NOW)).size).toBe(0);
  });

  it('are none, and nothing is read, when none is asked about', async () => {
    const { tx, lessons } = fake([]);
    expect((await rowsToBeAdopted(tx, school, [], NOW)).size).toBe(0);
    expect(lessons).not.toHaveBeenCalled();
  });
});
