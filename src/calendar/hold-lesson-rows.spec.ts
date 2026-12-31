import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { keptOffRows } from '../cover/cover-decisions';
import { holdRowsForCarry, holdRowsOfLessons, readRowsAhead } from './hold-lesson-rows';
import { OWN_DAY } from './moved-from';

/** A raw statement as the mock keeps it: a tagged template's parts and its values. */
const statements = (tx: TxMock, method: '$executeRaw' | '$queryRaw' = '$executeRaw') =>
  (tx[method].mock.calls as unknown[][]).map(([strings, ...values]) => ({ text: (strings as string[]).join('?').replace(/\s+/g, ' ').trim(), values }));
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
    const [sent, ...more] = statements(tx, '$queryRaw');
    expect(more).toEqual([]);
    expect(statements(tx)).toEqual([]);
    expect(sent!.text).toBe('SELECT c."id" FROM "CalendarLessons" c WHERE c."masterLessonId" = ANY(?::uuid[]) AND c."startsAt" > ?::timestamptz ORDER BY c."id" FOR NO KEY UPDATE');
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
    expect(statements(tx, '$queryRaw')).toEqual([]);
  });

  // The rows held are the ones the decisions are asked about once for all the lessons (keptOffRows): a lesson that asks for rows not held asks by itself.
  it('lets the decisions of the rows it held be read once, and of any other row by itself', async () => {
    tx.$queryRaw.mockResolvedValueOnce([{ id: 'r1' }, { id: 'r2' }]).mockResolvedValue([{ lessonId: 'r2', teacherId: 't', decision: 'SUBSTITUTE', staffed: true }]);
    await hold('DIRECT', ['a', 'b']);
    const asked = async (ids: string[]) => [...(await keptOffRows(tx as unknown as PrismaClient, ids))].map(([id, kept]) => [id, [...kept.keys()]]);
    expect(await asked(['r1'])).toEqual([]);
    expect(await asked(['r2'])).toEqual([['r2', ['t']]]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    await asked(['r2', 'another']);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
  });
});

describe('holdRowsForCarry', () => {
  const NOW = new Date('2026-10-12T06:00:00.000Z');
  const carried = { academicYearId: 'year', masterLessonIds: ['a', 'b'], from: '2026-10-12', to: '2027-06-11', now: NOW };
  const raw = (query: unknown) => (query as string[]).join('?').replace(/\s+/g, ' ').trim();
  /** The reads answered by what they read: the carried lessons' rows (some begun or outside the range) and the pending removals. */
  const world = (own: Array<{ id: string; date: string; ownDay?: string; ahead: boolean }>, pending: string[]) => {
    const tx = createTxMock();
    tx.$queryRaw.mockImplementation(async (strings: unknown) => (/PublicationPendingRemovals/.test(raw(strings)) ? pending.map((id) => ({ id })) : own));
    return tx;
  };

  // The record of the pending removals has no statistics in the transaction that wrote it, and joined to the calendar it was read once for each of its rows: it is read by
  // itself, and the rows are locked by their key alone.
  it('reads the ids by themselves, never joined, and holds them by key in ascending order: the carried lessons\' rows ahead and in the range, and the pending removals', async () => {
    const tx = world(
      [
        { id: 'd', date: '2026-10-13', ahead: true },
        { id: 'begun', date: '2026-10-13', ahead: false },
        { id: 'before', date: '2026-10-01', ahead: true },
        { id: 'after', date: '2027-08-01', ahead: true },
        { id: 'b', date: '2027-06-11', ahead: true },
      ],
      ['c', 'a', 'd'],
    );
    await holdRowsForCarry(tx as unknown as PrismaClient, carried);
    const reads = (tx.$queryRaw.mock.calls as unknown[][]).map(([strings]) => raw(strings));
    expect(reads).toHaveLength(2);
    expect(reads.filter((text) => /PublicationPendingRemovals/.test(text) && /CalendarLessons/.test(text))).toEqual([]);
    const [sent, ...more] = statements(tx);
    expect(more).toEqual([]);
    expect(sent!.text).toBe('SELECT 1 FROM "CalendarLessons" WHERE "id" = ANY(?::uuid[]) ORDER BY "id" FOR NO KEY UPDATE');
    expect(sent!.values).toEqual([['a', 'b', 'c', 'd']]);
  });

  it('holds a row moved into the range and one moved out of it: the carry writes by the rows’ own days, and the audience reaches both', async () => {
    const tx = world(
      [
        { id: 'moved-in', date: '2026-10-13', ownDay: '2026-10-06', ahead: true },
        { id: 'moved-out', date: '2027-08-03', ownDay: '2027-06-08', ahead: true },
        { id: 'elsewhere', date: '2027-08-03', ownDay: '2027-08-10', ahead: true },
      ],
      [],
    );
    await holdRowsForCarry(tx as unknown as PrismaClient, carried);
    expect(statements(tx)[0]!.values).toEqual([['moved-in', 'moved-out']]);
  });

  it('holds many rows ten thousand at a time, ids ascending across the statements', async () => {
    const own = Array.from({ length: 25_000 }, (_, index) => ({ id: `r${String(24_999 - index).padStart(5, '0')}`, date: '2026-10-13', ahead: true }));
    const tx = world(own, []);
    await holdRowsForCarry(tx as unknown as PrismaClient, carried);
    const chunks = statements(tx).map((statement) => statement.values[0] as string[]);
    expect(chunks.map((chunk) => chunk.length)).toEqual([10_000, 10_000, 5_000]);
    expect(chunks.flat()).toEqual([...own.map((row) => row.id)].sort());
  });

  it('holds nothing for a publication that carries no lesson: settle holds the pending rows in one order of its own', async () => {
    const tx = world([], ['a']);
    await holdRowsForCarry(tx as unknown as PrismaClient, { ...carried, masterLessonIds: [] });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(statements(tx)).toEqual([]);
  });
});

describe('readRowsAhead', () => {
  const stored = (id: string, masterLessonId: string, over: Record<string, unknown> = {}) => ({
    id,
    masterLessonId,
    date: '2026-10-13',
    startsAt: new Date('2026-10-13T06:00:00.000Z'),
    status: 'SCHEDULED',
    roomId: null,
    note: null,
    logs: 0,
    attended: false,
    teacherIds: ['t'],
    roles: ['LEAD'],
    ...over,
  });
  const raw = (query: unknown) => (query as string[]).join('?').replace(/\s+/g, ' ').trim();

  it('reads every status of the rows in the range, and says which can be carried: scheduled and without attendance', async () => {
    const tx = createTxMock();
    tx.$queryRaw.mockResolvedValue([
      stored('plain', 'a'),
      stored('cancelled', 'a', { status: 'CANCELLED' }),
      stored('held', 'a', { logs: 2, attended: true, teacherIds: ['t', 'u'], roles: ['LEAD', 'SUBSTITUTE'] }),
    ]);
    const rows = await readRowsAhead(tx as unknown as PrismaClient, ['a', 'empty'], { from: '2026-10-12', to: '2026-10-31' });
    expect(rows.get('a')!.map((row) => [row.id, row.reconcilable, row._count.lessonLogs, row.date])).toEqual([
      ['plain', true, 0, day('2026-10-13')],
      ['cancelled', false, 0, day('2026-10-13')],
      ['held', false, 2, day('2026-10-13')],
    ]);
    expect(rows.get('a')![2]!.teachers).toEqual([{ teacherId: 't', role: 'LEAD' }, { teacherId: 'u', role: 'SUBSTITUTE' }]);
    expect(rows.get('empty')).toEqual([]);
    const [strings, ...values] = tx.$queryRaw.mock.calls[0] as unknown[];
    // By the day a row stands on or by its own: a row moved into the range stands in the way there, one moved out of it is still the range's.
    expect(values).toEqual([['a', 'empty'], OWN_DAY, '2026-10-12', '2026-10-31', '2026-10-12', '2026-10-31']);
    // Never an aggregate over a related table: what hangs on a row is asked of that row by its key (Prisma's _count grouped the school's whole attendance).
    expect(raw(strings)).not.toMatch(/GROUP BY/);
  });

  it('reads the lessons two hundred at a time, and nothing for none', async () => {
    const tx = createTxMock();
    tx.$queryRaw.mockResolvedValue([]);
    const ids = Array.from({ length: 450 }, (_, index) => `m${index}`);
    await readRowsAhead(tx as unknown as PrismaClient, ids, { from: '2026-10-12', to: '2026-10-31' });
    const asked = (tx.$queryRaw.mock.calls as unknown[][]).map((call) => call[1] as string[]);
    expect(asked.map((chunk) => chunk.length)).toEqual([200, 200, 50]);
    expect(asked.flat()).toEqual(ids);
    tx.$queryRaw.mockClear();
    await readRowsAhead(tx as unknown as PrismaClient, [], { from: '2026-10-12', to: '2026-10-31' });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
