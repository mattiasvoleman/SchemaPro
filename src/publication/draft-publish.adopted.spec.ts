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

/** A cancelled pass moved for its date to Thursday the 14th, from Tuesday the 12th at `hour`: it claims the lesson on the Tuesday. */
const moved = (id: string, hour: number) => ({
  ...recorded(id, hour), date: '2027-01-14', startsAt: new Date('2027-01-14T13:00:00.000Z'), endsAt: new Date('2027-01-14T14:00:00.000Z'),
  movedFromDate: '2027-01-12', movedFromStart: recorded(id, hour).startsAt, movedFromEnd: recorded(id, hour).endsAt,
});

function fake(details: Array<Record<string, unknown> & { id: string; date: string; movedFromDate: string | null }>, taken: Array<{ masterLessonId: string; date: Date }> = []) {
  const date = (value: string | null) => (value ? new Date(`${value}T00:00:00.000Z`) : null);
  const asked = details.map((row) => ({ date: date(row.date), movedFromDate: date(row.movedFromDate), subjectId: 's', studentGroupId: 'g' }));
  // The rows already there, of the days the question is about.
  const lessons = jest.fn(async ({ where }: { where: { id?: unknown; date?: { in: Date[] } } }) =>
    where.id ? asked : taken.filter((row) => where.date!.in.some((wanted) => wanted.getTime() === row.date.getTime())),
  );
  const pending = jest.fn().mockResolvedValue(details.map((row) => ({ calendarLessonId: row.id, masterLessonId: `old-${row.id}`, calendarLesson: { date: date(row.date) } })));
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
    expect(pending.mock.calls[0]![0].where).toMatchObject({ schoolId: 'school', academicYearId: 'year', calendarLesson: { schoolId: 'school', subjectId: { in: ['s'] }, studentGroupId: { in: ['g'] }, OR: [{ date: { in: [day] } }, { movedFromDate: { in: [day] } }] } });
  });

  it('are none of two that claim one lesson, though only one is asked about', async () => {
    jest.mocked(readDraftMasters).mockResolvedValue([master('again', 8)] as never);
    const { tx } = fake([recorded('mine', 8), recorded('the-others', 8)]);
    expect((await rowsToBeAdopted(tx, school, ['mine'], NOW)).size).toBe(0);
  });

  it('claim the day a moved cancelled pass was moved from: a row already there on that day is in the way, and one on the pass’s own day is not', async () => {
    jest.mocked(readDraftMasters).mockResolvedValue([master('again', 8)] as never);
    const thursday = new Date('2027-01-14T00:00:00.000Z');
    const free = fake([moved('mine', 8)], [{ masterLessonId: 'again', date: thursday }]);
    expect([...(await rowsToBeAdopted(free.tx, school, ['mine'], NOW))]).toEqual(['mine']);
    const held = fake([moved('mine', 8)], [{ masterLessonId: 'again', date: day }]);
    expect((await rowsToBeAdopted(held.tx, school, ['mine'], NOW)).size).toBe(0);
    // The recorded rows are read for both the days a claim of it can meet: its own and the one it was moved from.
    expect(held.pending.mock.calls[0]![0].where.calendarLesson.OR).toEqual([{ date: { in: [thursday, day] } }, { movedFromDate: { in: [thursday, day] } }]);
  });

  it('are read by the day that governs each: a pass moved from a day ahead into another week is read on the day it was moved from', async () => {
    jest.mocked(readDraftMasters).mockResolvedValue([master('again', 8)] as never);
    const at = (date: string, hour: string) => new Date(`${date}T${hour}:00:00.000Z`);
    const row = {
      ...recorded('mine', 8), date: '2096-09-18', startsAt: at('2096-09-18', '13'), endsAt: at('2096-09-18', '14'),
      movedFromDate: '2096-09-11', movedFromStart: at('2096-09-11', '08'), movedFromEnd: at('2096-09-11', '09'),
    };
    const { tx, pending } = fake([row]);
    pending.mockResolvedValue([{ calendarLessonId: 'mine', masterLessonId: 'old-mine', calendarLesson: { date: new Date('2096-09-18T00:00:00.000Z'), movedFromDate: new Date('2096-09-11T00:00:00.000Z') } }]);
    const read = jest.fn(async (query: { strings: readonly string[] }) =>
      /SELECT app\.school_today\(\)::text AS "today"/.test(query.strings.join('?')) ? [{ today: '2096-09-01' }] : [row],
    );
    (tx as unknown as { $queryRaw: unknown }).$queryRaw = read;
    await rowsToBeAdopted(tx, school, ['mine'], NOW);
    const details = read.mock.calls.map(([query]) => query as unknown as { strings: readonly string[]; values: unknown[] }).find((query) => /FROM "CalendarLessons" c/.test(query.strings.join('?')))!;
    expect(details.values.slice(-2)).toEqual(['2096-09-11', '2096-09-11']);
  });

  it('ask what the calendar holds of a lesson standing over a moved pass, as the publication does: one whose own row of the week is elsewhere is not in the way', async () => {
    // A planned pass moved from Tuesday 08 to Thursday 13, where a lesson of another subject stands; that lesson's row of the week was moved to the Friday.
    jest.mocked(readDraftMasters).mockResolvedValue([master('again', 8), master('over', 13, { dayOfWeek: 4, subjectId: 'other' })] as never);
    const row = { ...moved('mine', 8), status: 'SCHEDULED' };
    const theirs = { id: 'theirs', masterLessonId: 'over', date: '2027-01-15', week: '2027-01-11', startsAt: new Date('2027-01-15T13:00:00.000Z'), endsAt: new Date('2027-01-15T14:00:00.000Z'), status: 'SCHEDULED' };
    const { tx } = fake([row]);
    (tx as unknown as { $queryRaw: unknown }).$queryRaw = jest.fn(async (query: { strings?: readonly string[] }) => {
      const sql = (query.strings ?? ['']).join('?');
      if (/SELECT app\.school_today\(\)::text AS "today"/.test(sql)) return [{ today: '2027-01-01' }];
      return /WHERE "masterLessonId" = ANY/.test(sql) ? [theirs] : [row];
    });
    expect([...(await rowsToBeAdopted(tx, school, ['mine'], NOW))]).toEqual(['mine']);
  });

  it('are none, and nothing is read, when none is asked about', async () => {
    const { tx, lessons } = fake([]);
    expect((await rowsToBeAdopted(tx, school, [], NOW)).size).toBe(0);
    expect(lessons).not.toHaveBeenCalled();
  });
});
