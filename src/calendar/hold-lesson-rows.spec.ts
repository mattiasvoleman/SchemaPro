import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { holdRowsForCarry, holdRowsOfLessons, readRowsAhead } from './hold-lesson-rows';

/** A raw statement as the mock keeps it: a tagged template's parts and its values. */
const statements = (tx: TxMock) => (tx.$executeRaw.mock.calls as unknown[][]).map(([strings, ...values]) => ({ text: (strings as string[]).join('?').replace(/\s+/g, ' ').trim(), values }));
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('holdRowsOfLessons', () => {
  const NOW = new Date('2026-10-12T06:00:00.000Z');
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
  });
  const hold = (mode: 'DIRECT' | 'DRAFT', ids: string[]) => holdRowsOfLessons(tx as unknown as PrismaClient, mode, ids, NOW);

  it('holds the rows of the lessons that have not begun, in ascending id order, in one statement', async () => {
    await hold('DIRECT', ['b', 'a', 'b']);
    const [sent, ...more] = statements(tx);
    expect(more).toEqual([]);
    expect(sent!.text).toBe('SELECT 1 FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(?::uuid[]) AND c."startsAt" > ?::timestamptz ORDER BY c."id" FOR NO KEY UPDATE');
    expect(sent!.values).toEqual([['b', 'a'], NOW]);
  });

  // A hand edit of one lesson is held by its own write, and in Utkast the grundschema's writes leave the calendar alone.
  it.each([
    ['one lesson', 'DIRECT' as const, ['a', 'a']],
    ['none', 'DIRECT' as const, []],
    ['Utkast', 'DRAFT' as const, ['a', 'b']],
  ])('sends nothing for %s', async (_label, mode, ids) => {
    await hold(mode, ids);
    expect(statements(tx)).toEqual([]);
  });
});

describe('holdRowsForCarry', () => {
  it('holds the carried lessons\' rows and the pending removals of the range, in one statement in id order', async () => {
    const tx = createTxMock();
    const now = new Date('2026-10-12T06:00:00.000Z');
    await holdRowsForCarry(tx as unknown as PrismaClient, { academicYearId: 'year', masterLessonIds: ['a', 'b'], from: '2026-10-12', to: '2027-06-11', now });
    const [sent, ...more] = statements(tx);
    expect(more).toEqual([]);
    expect(sent!.text).toContain('FROM "PublicationPendingRemovals" p WHERE p."academicYearId" = ?::uuid');
    expect(sent!.text).toMatch(/ORDER BY c\."id" FOR NO KEY UPDATE$/);
    expect(sent!.values).toEqual([['a', 'b'], 'year', '2026-10-12', '2027-06-11', now]);
  });
});

describe('readRowsAhead', () => {
  const stored = (id: string, masterLessonId: string, over: Record<string, unknown> = {}) => ({
    id,
    masterLessonId,
    date: day('2026-10-13'),
    startsAt: new Date('2026-10-13T06:00:00.000Z'),
    status: 'SCHEDULED',
    roomId: null,
    note: null,
    teachers: [{ teacherId: 't', role: 'LEAD' }],
    _count: { lessonLogs: 0, attendanceRecords: 0 },
    ...over,
  });

  it('reads every status of the rows in the range, and says which can be carried: scheduled and without attendance', async () => {
    const tx = createTxMock();
    tx['calendarLesson']!['findMany']!.mockResolvedValue([
      stored('plain', 'a'),
      stored('cancelled', 'a', { status: 'CANCELLED' }),
      stored('held', 'a', { _count: { lessonLogs: 2, attendanceRecords: 1 } }),
    ]);
    const rows = await readRowsAhead(tx as unknown as PrismaClient, ['a', 'empty'], { from: '2026-10-12', to: '2026-10-31' });
    expect(rows.get('a')!.map((row) => [row.id, row.reconcilable, row._count.lessonLogs])).toEqual([
      ['plain', true, 0],
      ['cancelled', false, 0],
      ['held', false, 2],
    ]);
    expect(rows.get('empty')).toEqual([]);
    expect(tx['calendarLesson']!['findMany']!.mock.calls[0]![0].where).toEqual({ masterLessonId: { in: ['a', 'empty'] }, date: { gte: day('2026-10-12'), lte: day('2026-10-31') } });
  });

  // Prisma binds one id for each row of a relation it selects, and Postgres takes 32 767: the lessons are read 200 at a time, whatever their number.
  it('reads the lessons two hundred at a time, and nothing for none', async () => {
    const tx = createTxMock();
    tx['calendarLesson']!['findMany']!.mockResolvedValue([]);
    const ids = Array.from({ length: 450 }, (_, index) => `m${index}`);
    await readRowsAhead(tx as unknown as PrismaClient, ids, { from: '2026-10-12', to: '2026-10-31' });
    const asked = tx['calendarLesson']!['findMany']!.mock.calls.map((call) => call[0].where.masterLessonId.in as string[]);
    expect(asked.map((chunk) => chunk.length)).toEqual([200, 200, 50]);
    expect(asked.flat()).toEqual(ids);
    tx['calendarLesson']!['findMany']!.mockClear();
    await readRowsAhead(tx as unknown as PrismaClient, [], { from: '2026-10-12', to: '2026-10-31' });
    expect(tx['calendarLesson']!['findMany']).not.toHaveBeenCalled();
  });
});
