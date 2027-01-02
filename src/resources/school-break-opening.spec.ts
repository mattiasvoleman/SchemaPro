import { AdminProfile, type PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { profileWrites } from '../auth/admin-areas';
import { reapplyActiveBatches } from '../publication/cancellation-batches.service';
import { readPublishedMasters, readPublishedSittings, snapshotRanges } from '../publication/published-grundschema';
import { yearHasRunningHandover } from '../teacher-handover/teacher-handover.running';
import { asRanges, fillOpenedDays, openedDays } from './school-break-opening';

jest.mock('../publication/cancellation-batches.service', () => ({ reapplyActiveBatches: jest.fn() }));
jest.mock('../publication/published-grundschema', () => ({
  snapshotRanges: jest.fn(),
  readPublishedMasters: jest.fn(),
  readPublishedSittings: jest.fn(),
}));
jest.mock('../teacher-handover/teacher-handover.running', () => ({ yearHasRunningHandover: jest.fn() }));

const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const YEAR_ID = '99999999-9999-4999-8999-999999999999';
const USER_ID = '11111111-1111-4111-8111-111111111111';
/** Wednesday 10 February 2027, 10:00 in Stockholm: tomorrow is the 11th. */
const NOW = new Date('2027-02-10T09:00:00.000Z');

const date = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const row = (id: string, from: string, to: string, span: [number, number] | null = null) => ({
  id,
  academicYearId: YEAR_ID,
  startDate: date(from),
  endDate: date(to),
  minGradeLevel: span?.[0] ?? null,
  maxGradeLevel: span?.[1] ?? null,
});

const GROUPS = [
  { id: 'g-7', academicYearId: YEAR_ID, gradeLevel: 7 },
  { id: 'g-8', academicYearId: YEAR_ID, gradeLevel: 8 },
];

describe('openedDays', () => {
  let tx: TxMock;

  beforeEach(() => {
    tx = createTxMock();
    tx.studentGroup.findMany.mockResolvedValue(GROUPS);
  });

  const days = async (before: ReturnType<typeof row>[], after: ReturnType<typeof row>[]) => {
    const opened = await openedDays(tx as unknown as PrismaClient, before, after);
    return Object.fromEntries([...(opened.get(YEAR_ID) ?? new Map<string, string[]>())]);
  };

  it('opens every day of a lov that was removed, for the groups it closed them for', async () => {
    await expect(days([row('a', '2027-02-22', '2027-02-23', [7, 7])], [])).resolves.toEqual({ '2027-02-22': ['g-7'], '2027-02-23': ['g-7'] });
  });

  it('opens only the days a move or a shortening lets go', async () => {
    await expect(days([row('a', '2027-02-22', '2027-02-24')], [row('a', '2027-02-23', '2027-02-25')])).resolves.toEqual({
      '2027-02-22': ['g-7', 'g-8'],
    });
  });

  it('opens a day only for the årskurs a narrowing leaves out', async () => {
    await expect(days([row('a', '2027-02-22', '2027-02-22')], [row('a', '2027-02-22', '2027-02-22', [8, 8])])).resolves.toEqual({
      '2027-02-22': ['g-7'],
    });
  });

  it('opens the days a shortened end lets go of', async () => {
    await expect(days([row('a', '2027-02-22', '2027-02-24')], [row('a', '2027-02-22', '2027-02-22')])).resolves.toEqual({
      '2027-02-23': ['g-7', 'g-8'],
      '2027-02-24': ['g-7', 'g-8'],
    });
  });

  it('opens nothing another lov still closes', async () => {
    const other = row('b', '2027-02-22', '2027-02-22');
    await expect(days([row('a', '2027-02-22', '2027-02-23'), other], [other])).resolves.toEqual({ '2027-02-23': ['g-7', 'g-8'] });
  });

  it('opens nothing for a new name, and reads no groups', async () => {
    await expect(days([row('a', '2027-02-22', '2027-02-23')], [row('a', '2027-02-22', '2027-02-23')])).resolves.toEqual({});
    expect(tx.studentGroup.findMany).not.toHaveBeenCalled();
  });
});

describe('asRanges', () => {
  it('joins days that follow one another, over a month end, in any order', () => {
    expect(asRanges(['2027-03-02', '2027-02-27', '2027-03-01', '2027-02-28'])).toEqual([{ from: '2027-02-27', to: '2027-03-02' }]);
    expect(asRanges(['2027-02-22', '2027-02-24'])).toEqual([
      { from: '2027-02-22', to: '2027-02-22' },
      { from: '2027-02-24', to: '2027-02-24' },
    ]);
  });
});

describe('fillOpenedDays', () => {
  let tx: TxMock;
  let materialise: jest.Mock;
  /** The calendar: what the second read of the opened days finds beyond the first. */
  let laid: Array<Record<string, unknown>>;

  const calendarRow = (id: string, day: string, groupId = 'g-7') => ({
    id,
    date: date(day),
    subjectId: 'sub-1',
    studentGroupId: groupId,
    studentGroup: { gradeLevel: 7 },
    status: 'SCHEDULED',
    extraGroups: [],
    participants: [],
    teachers: [{ teacherId: 't-1', role: 'LEAD' }],
  });
  const opened = (entries: Array<[string, string[]]>) => new Map([[YEAR_ID, new Map(entries)]]);
  const run = (mode: 'DRAFT' | 'DIRECT', entries: Array<[string, string[]]>) =>
    fillOpenedDays(tx as unknown as PrismaClient, { materialise }, { schoolId: SCHOOL_ID, mode, opened: opened(entries), userId: USER_ID, now: NOW });

  beforeEach(() => {
    jest.clearAllMocks();
    tx = createTxMock();
    tx.academicYear.findUnique.mockResolvedValue({ school: { timezone: 'Europe/Stockholm' } });
    tx.timetablePublication.findMany.mockResolvedValue([{ validFrom: date('2027-01-01'), validTo: date('2027-03-31') }]);
    tx.timetablePublication.create.mockResolvedValue({ id: 'p-1' });
    tx.masterLesson.count.mockResolvedValue(3);
    laid = [];
    materialise = jest.fn(async () => {
      tx.calendarLesson.findMany.mockResolvedValue(laid);
      return { created: laid.length, cancelled: 0, skipped: 0, sample: [] };
    });
    tx.calendarLesson.findMany.mockResolvedValue([]);
    (yearHasRunningHandover as jest.Mock).mockResolvedValue(false);
    (reapplyActiveBatches as jest.Mock).mockResolvedValue([]);
    (snapshotRanges as jest.Mock).mockResolvedValue([]);
    (readPublishedSittings as jest.Mock).mockResolvedValue([]);
  });

  it('Direkt: lays each run of days from the grundschema, for the opened groups alone, and logs one fill', async () => {
    laid = [calendarRow('c-1', '2027-02-22'), calendarRow('c-2', '2027-02-23')];
    const result = await run('DIRECT', [
      ['2027-02-22', ['g-7']],
      ['2027-02-23', ['g-7']],
      ['2027-02-25', ['g-7', 'g-8']],
    ]);

    expect(materialise.mock.calls.map((call) => [call[2].fromDate, call[2].toDate, [...call[3].onlyGroups], call[3].notBefore])).toEqual([
      ['2027-02-22', '2027-02-23', ['g-7'], NOW],
      ['2027-02-25', '2027-02-25', ['g-7', 'g-8'], NOW],
    ]);
    expect(materialise.mock.calls[0]![3]).not.toHaveProperty('templates');
    expect(result.notRestored).toEqual([]);
    expect(result.lessons.map((lesson) => lesson.date)).toEqual(['2027-02-22', '2027-02-23']);
    expect(tx.timetablePublication.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: 'REFILL', outcome: 'PUBLISHED', publishMode: 'DIRECT', validFrom: date('2027-02-22'), validTo: date('2027-02-25') }),
      }),
    );
  });

  it('asks the avbokningar in force of each run of opened days, not of what lies between', async () => {
    laid = [calendarRow('c-1', '2027-02-22'), calendarRow('c-2', '2027-02-23'), calendarRow('c-3', '2027-02-26')];
    (reapplyActiveBatches as jest.Mock).mockResolvedValueOnce(['c-1']).mockResolvedValueOnce(['c-3']);
    await run('DIRECT', [
      ['2027-02-22', ['g-7']],
      ['2027-02-23', ['g-7', 'g-8']],
      ['2027-02-26', ['g-7']],
    ]);

    expect((reapplyActiveBatches as jest.Mock).mock.calls.map((call) => [call[3], call[4]])).toEqual([
      ['2027-02-22', '2027-02-23'],
      ['2027-02-26', '2027-02-26'],
    ]);
    expect(tx.timetablePublication.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ validFrom: date('2027-02-22'), validTo: date('2027-02-26'), cancelled: 2 }) }),
    );
  });

  it('leaves a day that has begun, today among them', async () => {
    const result = await run('DIRECT', [
      ['2027-02-09', ['g-7']],
      ['2027-02-10', ['g-7']],
      ['2027-02-11', ['g-7']],
    ]);
    expect(result.notRestored).toEqual([{ reason: 'BEGUN', from: '2027-02-09', to: '2027-02-10' }]);
    expect(materialise.mock.calls.map((call) => call[2].fromDate)).toEqual(['2027-02-11']);
  });

  it('leaves a day no publication reaches, rather than publishing it', async () => {
    const result = await run('DIRECT', [
      ['2027-03-31', ['g-7']],
      ['2027-04-01', ['g-7']],
    ]);
    expect(result.notRestored).toEqual([{ reason: 'NOT_PUBLISHED', from: '2027-04-01', to: '2027-04-01' }]);
    expect(materialise.mock.calls.map((call) => call[2].toDate)).toEqual(['2027-03-31']);
  });

  it.each([
    ['DRAFT' as const, 'HANDOVER'],
    ['DIRECT' as const, 'HANDOVER_DIRECT'],
  ])('leaves a läsår where a handover runs, in %s with its own reason', async (mode, reason) => {
    (yearHasRunningHandover as jest.Mock).mockResolvedValue(true);
    const result = await run(mode, [['2027-02-22', ['g-7']]]);
    expect(result.notRestored).toEqual([{ reason, from: '2027-02-22', to: '2027-02-22' }]);
    expect(materialise).not.toHaveBeenCalled();
  });

  it('Utkast: lays the published snapshot of each day, not the draft, and drops parked lessons', async () => {
    (snapshotRanges as jest.Mock).mockResolvedValue([{ id: 'p-a', publishedAt: date('2027-01-01'), validFrom: '2027-02-01', validTo: '2027-02-28' }]);
    (readPublishedMasters as jest.Mock).mockResolvedValue([
      { id: 'm-1', isParked: false },
      { id: 'm-2', isParked: true },
    ]);
    const result = await run('DRAFT', [
      ['2027-02-22', ['g-7']],
      ['2027-03-01', ['g-7']],
    ]);

    expect(materialise).toHaveBeenCalledTimes(1);
    expect(materialise.mock.calls[0]![3].templates).toEqual([{ id: 'm-1', isParked: false }]);
    expect(result.notRestored).toEqual([{ reason: 'NOT_PUBLISHED', from: '2027-03-01', to: '2027-03-01' }]);
    expect(tx.masterLesson.count).not.toHaveBeenCalled();
  });

  it('lays nothing and logs nothing in Direkt with no grundschema', async () => {
    tx.masterLesson.count.mockResolvedValue(0);
    const result = await run('DIRECT', [['2027-02-22', ['g-7']]]);
    expect(materialise).not.toHaveBeenCalled();
    expect(result.lessons).toEqual([]);
    expect(tx.timetablePublication.create).not.toHaveBeenCalled();
  });

  it('answers with what was laid, not with what stood there before, and logs nothing when nothing was laid', async () => {
    tx.calendarLesson.findMany.mockResolvedValue([calendarRow('was-there', '2027-02-22')]);
    materialise.mockImplementation(async () => ({ created: 0, cancelled: 0, skipped: 1, sample: [] }));
    const result = await run('DIRECT', [['2027-02-22', ['g-7']]]);
    expect(result.lessons).toEqual([]);
    expect(tx.timetablePublication.create).not.toHaveBeenCalled();
  });
});

describe('who can save a lov', () => {
  // The save writes the calendar (drift's) and, when it fills, the publication log (publicering's). A profile that can
  // write the lov itself (planering's) without those two would have its days left empty in silence.
  it('can write what the save writes besides the lov', () => {
    const writers = Object.values(AdminProfile).filter((profile) => profileWrites(profile, 'PLANERING'));
    expect(writers.length).toBeGreaterThan(0);
    expect(writers.filter((profile) => !profileWrites(profile, 'DRIFT') || !profileWrites(profile, 'PUBLICERING'))).toEqual([]);
  });
});
