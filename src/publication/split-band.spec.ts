import { bandedHalves, daysOfBand, daysOfHalf, lessonsWithRowsOutsideTheirWeeks, mergedBackHalves, moveBandRows, takeBackHalfRows, type BandedHalf, type SnapshotHalf } from './split-band';
import type { PublishedMaster } from './published-grundschema';

/*
 * E6-2b: which halves of a cut take the rows of the lesson they were cut from, and which days. probe-dela-lektion-utkast.ts asks the same of a real database, through the
 * publication; here the pure half and the statement's shape.
 */

const day = (value: string | null): Date | null => (value ? new Date(`${value}T00:00:00.000Z`) : null);

const master = (id: string, over: Partial<PublishedMaster> & { start?: string | null; end?: string | null } = {}): PublishedMaster => {
  const { start = null, end = null, ...rest } = over;
  return {
    id,
    academicYearId: 'year',
    subjectId: 'subject',
    studentGroupId: 'class',
    teacherId: 'teacher',
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 3,
    startTime: new Date('1970-01-01T10:00:00.000Z'),
    endTime: new Date('1970-01-01T11:00:00.000Z'),
    recurrence: 'ALL_WEEKS',
    startDate: day(start),
    endDate: day(end),
    isParked: false,
    isLocked: false,
    isGenerated: false,
    extraGroups: [],
    participants: [],
    subject: { id: 'subject', name: 'Matte' },
    studentGroup: { id: 'class', name: '7A' },
    ...rest,
  };
};

const row = (id: string, over: Partial<{ subjectId: string; studentGroupId: string; isParked: boolean }> = {}) => ({
  masterLessonId: id,
  subjectId: 'subject',
  studentGroupId: 'class',
  isParked: false,
  ...over,
});

const summary = (bands: readonly BandedHalf[]) => bands.map((band) => [band.half.id, band.donorId, band.from, band.to]);

describe('bandedHalves', () => {
  it('gives a half the snapshot lacks the rows of the lesson it was cut from, from its first day, and the last half to the end', () => {
    const bands = bandedHalves([row('a')], [master('a', { end: '2026-11-01' }), master('b', { start: '2026-11-02', splitOfId: 'a' })]);
    expect(summary(bands)).toEqual([['b', 'a', '2026-11-02', null]]);
  });

  it('gives each of two halves its own weeks, and the one that begins last all that follow', () => {
    const bands = bandedHalves(
      [row('a')],
      [master('a', { end: '2026-11-01' }), master('c', { start: '2026-11-16', splitOfId: 'a' }), master('b', { start: '2026-11-02', end: '2026-11-15', splitOfId: 'a' })],
    );
    expect(summary(bands)).toEqual([
      ['b', 'a', '2026-11-02', '2026-11-15'],
      ['c', 'a', '2026-11-16', null],
    ]);
  });

  it('follows the band up through a half that is cut again before anything is published', () => {
    const bands = bandedHalves(
      [row('a')],
      [master('a', { end: '2026-11-01' }), master('b', { start: '2026-11-02', end: '2026-11-15', splitOfId: 'a' }), master('c', { start: '2026-11-16', splitOfId: 'b' })],
    );
    expect(summary(bands)).toEqual([
      ['b', 'a', '2026-11-02', '2026-11-15'],
      ['c', 'a', '2026-11-16', null],
    ]);
  });

  it('stops at the first lesson the snapshot has: a lesson published since is the donor of what was cut from it', () => {
    const bands = bandedHalves(
      [row('a'), row('b')],
      [master('a', { end: '2026-11-01' }), master('b', { start: '2026-11-02', end: '2026-11-15', splitOfId: 'a' }), master('c', { start: '2026-11-16', splitOfId: 'b' })],
    );
    expect(summary(bands)).toEqual([['c', 'b', '2026-11-16', null]]);
  });

  it('does not use the band for a half the snapshot has: its own id is its identity', () => {
    expect(bandedHalves([row('a'), row('b')], [master('a', { end: '2026-11-01' }), master('b', { start: '2026-11-02', splitOfId: 'a' })])).toEqual([]);
  });

  it('ignores a band to a lesson the snapshot does not reach, to a lesson that is gone, and a band that goes round', () => {
    expect(bandedHalves([row('a')], [master('x', { splitOfId: 'y' }), master('y', { splitOfId: 'x' })])).toEqual([]);
    expect(bandedHalves([row('a')], [master('b', { splitOfId: 'gone' })])).toEqual([]);
    expect(bandedHalves([], [master('b', { splitOfId: 'a' }), master('a')])).toEqual([]);
  });

  it.each([
    ['another subject', { subjectId: 'other' }],
    ['another class', { studentGroupId: 'other' }],
  ])('is no cut of the same lesson when the half has %s: it is a new lesson', (_name, over) => {
    expect(bandedHalves([row('a')], [master('a', { end: '2026-11-01' }), master('b', { start: '2026-11-02', splitOfId: 'a', ...over })])).toEqual([]);
  });

  it('has nothing to give to a half that is parked, and nothing to take from a lesson that is', () => {
    expect(bandedHalves([row('a')], [master('a'), master('b', { start: '2026-11-02', splitOfId: 'a', isParked: true })])).toEqual([]);
    expect(bandedHalves([row('a', { isParked: true })], [master('a'), master('b', { start: '2026-11-02', splitOfId: 'a' })])).toEqual([]);
  });
});

describe('daysOfBand', () => {
  const band = (from: string | null, to: string | null): BandedHalf => ({ half: master('b'), donorId: 'a', from, to });

  it('clamps the half’s weeks to the days of the carry, and is nothing when they do not meet', () => {
    const carry = { from: '2026-11-09', to: '2026-12-06' };
    expect(daysOfBand(band('2026-11-02', null), carry)).toEqual(carry);
    expect(daysOfBand(band('2026-11-16', '2026-11-22'), carry)).toEqual({ from: '2026-11-16', to: '2026-11-22' });
    expect(daysOfBand(band('2026-12-07', null), carry)).toBeNull();
    expect(daysOfBand(band('2026-10-01', '2026-11-08'), carry)).toBeNull();
    expect(daysOfBand(band(null, null), carry)).toEqual(carry);
  });
});

describe('moveBandRows', () => {
  const textOf = (call: unknown[]): string => ((call[0] as { strings: readonly string[] }).strings ?? []).join('?').replace(/\s+/g, ' ').trim();

  it('holds the rows in id order, then moves them all in one statement that is stamped with the clock it is given', async () => {
    const tx = { $queryRaw: jest.fn().mockResolvedValue([]), $executeRaw: jest.fn().mockResolvedValue(7), $executeRawUnsafe: jest.fn().mockResolvedValue(0) };
    const now = new Date('2026-12-06T10:00:00.000Z');
    const moved = await moveBandRows(
      tx as never,
      [
        { half: master('b'), donorId: 'a', from: '2026-11-02', to: '2026-11-15' },
        { half: master('c'), donorId: 'a', from: '2026-11-16', to: null },
        { half: master('d'), donorId: 'x', from: '2027-06-01', to: null },
      ],
      { from: '2026-11-02', to: '2027-05-31' },
      now,
    );
    expect(moved).toBe(7);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(textOf(tx.$queryRaw.mock.calls[0]!)).toMatch(/ORDER BY c\."id" FOR NO KEY UPDATE OF c$/);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const statement = tx.$executeRaw.mock.calls[0]![0] as { values: unknown[] };
    // `d` begins after the days of the carry and takes nothing; the stamp is the clock the caller gave.
    expect(statement.values).toEqual([now, 'a', 'b', '2026-11-02', '2026-11-15', 'a', 'c', '2026-11-16', '2027-05-31']);
    expect(textOf(tx.$executeRaw.mock.calls[0]!)).toContain('"updatedAt" = ?::timestamptz');
  });

  it('plans the two statements without nested loops (a nested loop of the halves against the school\'s rows is 97 million comparisons at 1 500 cuts), and turns them on again after', async () => {
    const order: string[] = [];
    const tx = {
      $executeRawUnsafe: jest.fn(async (text: string) => void order.push(text)),
      $queryRaw: jest.fn(async () => void order.push('lock')),
      $executeRaw: jest.fn(async () => (order.push('update'), 3)),
    };
    await moveBandRows(tx as never, [{ half: master('b'), donorId: 'a', from: '2026-11-02', to: null }], { from: '2026-11-02', to: '2027-05-31' }, new Date());
    expect(order).toEqual(['SET LOCAL enable_nestloop = off', 'lock', 'update', 'SET LOCAL enable_nestloop = on']);
  });

  it('sends nothing when no half has a week in the days', async () => {
    const tx = { $queryRaw: jest.fn(), $executeRaw: jest.fn() };
    expect(await moveBandRows(tx as never, [{ half: master('b'), donorId: 'a', from: '2027-06-01', to: null }], { from: '2026-11-02', to: '2027-05-31' }, new Date())).toBe(0);
    expect(await moveBandRows(tx as never, [], { from: '2026-11-02', to: '2027-05-31' }, new Date())).toBe(0);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('lessonsWithRowsOutsideTheirWeeks', () => {
  it('asks once for all the lessons, with the weeks each has (null: the läsår\'s own bound) and the days of the carry, and answers those that have such a row', async () => {
    const tx = { $queryRaw: jest.fn().mockResolvedValue([{ id: 'b' }]) };
    const found = await lessonsWithRowsOutsideTheirWeeks(
      tx as never,
      [
        { id: 'a', startDate: null, endDate: day('2026-11-01') },
        { id: 'b', startDate: day('2026-11-02'), endDate: null },
      ],
      { from: '2026-10-01', to: '2027-05-31' },
    );
    expect([...found]).toEqual(['b']);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const statement = tx.$queryRaw.mock.calls[0]![0] as { values: unknown[]; strings: readonly string[] };
    expect(statement.values).toEqual(['a', '0001-01-01', '2026-11-01', 'b', '2026-11-02', '9999-12-31', '2026-10-01', '2027-05-31']);
    expect(statement.strings.join('?').replace(/\s+/g, ' ')).toContain('((CASE WHEN c."movedFromDate" >= (SELECT app.school_today()) THEN c."movedFromDate" ELSE c."date" END) < w."lo" OR (CASE WHEN c."movedFromDate" >= (SELECT app.school_today()) THEN c."movedFromDate" ELSE c."date" END) > w."hi")');
  });

  it('asks nothing of no lessons', async () => {
    const tx = { $queryRaw: jest.fn() };
    expect([...(await lessonsWithRowsOutsideTheirWeeks(tx as never, [], { from: '2026-10-01', to: '2027-05-31' }))]).toEqual([]);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('mergedBackHalves: a half that was published and has been taken away, and a lesson that has its weeks now (E6-2b)', () => {
  const half = (over: Partial<SnapshotHalf> = {}): SnapshotHalf => ({
    masterLessonId: 'b',
    splitOfId: 'a',
    subjectId: 'subject',
    studentGroupId: 'class',
    extraGroupIds: [],
    studentIds: [],
    teacherId: 'other',
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 3,
    startTime: new Date('1970-01-01T10:00:00.000Z'),
    endTime: new Date('1970-01-01T11:00:00.000Z'),
    recurrence: 'ALL_WEEKS',
    startDate: day('2026-11-02'),
    endDate: null,
    isParked: false,
    ...over,
  });
  const ids = (found: ReturnType<typeof mergedBackHalves>) => found.map((entry) => [entry.half.masterLessonId, entry.donor.id]);

  it('finds the lesson the half was cut from when it now has the half\'s weeks', () => {
    expect(ids(mergedBackHalves([half()], [master('a')]))).toEqual([['b', 'a']]);
    expect(ids(mergedBackHalves([half({ endDate: day('2026-12-20') })], [master('a', { start: '2026-09-01', end: '2027-01-31' })]))).toEqual([['b', 'a']]);
  });

  it('follows the band up through halves that are gone as well', () => {
    const middle = half({ masterLessonId: 'm', splitOfId: 'a', startDate: day('2026-10-05'), endDate: day('2026-11-01') });
    expect(ids(mergedBackHalves([half({ splitOfId: 'm' }), middle], [master('a')]))).toEqual([['b', 'a'], ['m', 'a']]);
  });

  it('finds nothing for a half the draft still has, for no band, a band that goes round, or a lesson that does not reach the half\'s weeks', () => {
    expect(mergedBackHalves([half()], [master('a'), master('b')])).toEqual([]);
    expect(mergedBackHalves([half({ splitOfId: null })], [master('a')])).toEqual([]);
    expect(mergedBackHalves([half({ splitOfId: 'b' })], [master('a')])).toEqual([]);
    expect(mergedBackHalves([half()], [master('a', { end: '2026-10-31' })])).toEqual([]);
    expect(mergedBackHalves([half({ startDate: day('2026-08-01') })], [master('a', { start: '2026-09-01' })])).toEqual([]);
    expect(mergedBackHalves([half({ endDate: null })], [master('a', { end: '2027-01-31' })])).toEqual([]);
  });

  it.each([
    ['class', { studentGroupId: 'x' }],
    ['subject', { subjectId: 'x' }],
    ['audience', { extraGroupIds: ['x'] }],
    ['pupils', { studentIds: ['x'] }],
    ['parity', { recurrence: 'ODD_WEEKS' as const }],
    ['parking', { isParked: true }],
  ])('is no lesson that took the half back when the %s differs', (_name, over) => {
    expect(mergedBackHalves([half(over)], [master('a')])).toEqual([]);
  });

  it('gives the rows of a half to no lesson that is parked: it occupies nothing and has no rows to receive (g634 m51)', () => {
    expect(mergedBackHalves([half()], [master('a', { isParked: true })])).toEqual([]);
    // The same lesson, set out on the board, takes them.
    expect(ids(mergedBackHalves([half()], [master('a', { isParked: false })]))).toEqual([['b', 'a']]);
  });

  it('days of a half: its weeks inside the days of the carry', () => {
    const carry = { from: '2026-11-09', to: '2026-12-06' };
    expect(daysOfHalf(half(), carry)).toEqual(carry);
    expect(daysOfHalf(half({ startDate: day('2026-11-16'), endDate: day('2026-11-22') }), carry)).toEqual({ from: '2026-11-16', to: '2026-11-22' });
    expect(daysOfHalf(half({ startDate: day('2026-12-07') }), carry)).toBeNull();
  });
});

describe('takeBackHalfRows', () => {
  const entry = (id: string, donor: string, start: string | null, end: string | null): Parameters<typeof takeBackHalfRows>[1][number] => ({
    half: { masterLessonId: id, splitOfId: donor, subjectId: 's', studentGroupId: 'c', extraGroupIds: [], studentIds: [], teacherId: null, coTeacherId: null, roomId: null, dayOfWeek: 3, startTime: new Date(0), endTime: new Date(0), recurrence: 'ALL_WEEKS', startDate: day(start), endDate: day(end), isParked: false },
    donor: master(donor),
  });

  it('reads the record alone, holds the rows by their ids, gives to the lesson the rows in the days and releases their records, with the clock it is given', async () => {
    const now = new Date('2026-12-06T10:00:00.000Z');
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: 'r1', masterLessonId: 'b' }, { id: 'r2', masterLessonId: 'b' }, { id: 'r3', masterLessonId: 'b' }])
        .mockResolvedValueOnce([{ id: 'r1', date: '2026-11-04' }, { id: 'r2', date: '2026-11-11' }, { id: 'r3', date: '2027-03-03' }]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const gave = await takeBackHalfRows(tx as never, [entry('b', 'a', '2026-11-02', null)], 'year', { from: '2026-11-02', to: '2026-12-31' }, now);
    expect([...gave]).toEqual([['b', 2]]);
    const text = (call: unknown[]) => ((call[0] as { strings: readonly string[] }).strings ?? []).join('?').replace(/\s+/g, ' ');
    expect(text(tx.$queryRaw.mock.calls[0]!)).toContain('FROM "PublicationPendingRemovals"');
    expect(text(tx.$queryRaw.mock.calls[0]!)).not.toContain('CalendarLessons');
    expect(text(tx.$queryRaw.mock.calls[1]!)).toMatch(/ORDER BY c\."id" FOR NO KEY UPDATE OF c\s*$/);
    const update = tx.$executeRaw.mock.calls[0]![0] as { values: unknown[] };
    expect(update.values).toEqual([now, ['r1', 'r2'], ['a', 'a'], ['r1', 'r2']]);
    expect(text(tx.$executeRaw.mock.calls[1]!)).toContain('DELETE FROM "PublicationPendingRemovals"');
  });

  it('sends nothing when no half is taken back or no row is recorded for one', async () => {
    const tx = { $queryRaw: jest.fn().mockResolvedValue([]), $executeRaw: jest.fn() };
    expect([...(await takeBackHalfRows(tx as never, [], 'year', { from: 'a', to: 'b' }, new Date()))]).toEqual([]);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect([...(await takeBackHalfRows(tx as never, [entry('b', 'a', null, null)], 'year', { from: '2026-11-02', to: '2026-12-31' }, new Date()))]).toEqual([]);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});
