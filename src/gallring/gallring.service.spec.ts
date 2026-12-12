import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../database/prisma.service';
import { FIXED_CLEANINGS_PAUSED_FROM, GallringService, NIGHTS_ON_THE_PAGE, nightsOf, RETENTION_INVALID, RETENTION_MONTHS_ONLY_FOR_A_PERIOD, RETENTION_PREVIEW_IS_THE_ADMINS } from './gallring.service';
import { LEDGER_INTERVAL } from '../school-export/school-export';
import { firstNightFor, RETENTION_DATA_TYPES } from './retention';

type Statement = { strings: string[]; values: unknown[] };
const sql = (statement: unknown) => (statement as Statement).strings.join('?');
const SCHOOL = '11111111-1111-4111-8111-111111111111';
const admin = { userId: 'admin-1', schoolId: SCHOOL, role: 'SCHOOL_ADMIN' } as unknown as AuthenticatedUser;

const refusal = (state: string) =>
  new Prisma.PrismaClientKnownRequestError('Raw query failed.', {
    code: 'P2010',
    clientVersion: '7.10.0',
    meta: { driverAdapterError: { cause: { originalCode: state, originalMessage: 'refused' } } },
  });

function decision(dataType: string, decision: string, months: number | null, decidedAt: Date, decidedById: string | null = 'admin-1') {
  return { id: `${dataType}-${decidedAt.toISOString()}`, schoolId: SCHOOL, dataType, decision, months, reference: null, decidedById, decidedAt };
}

describe('GallringService', () => {
  let tx: TxMock;
  let service: GallringService;
  let previews: Array<{ kind: unknown; months: unknown }>;
  let cleaningsRun: boolean;
  let waiting: { absence_months: bigint; export_orders: bigint; reminders: bigint };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-21T12:00:00Z'));
    tx = createTxMock();
    previews = [];
    cleaningsRun = true;
    waiting = { absence_months: BigInt(0), export_orders: BigInt(0), reminders: BigInt(0) };
    tx['fixedCleaningDecision']!['findMany']!.mockResolvedValue([]);
    tx['school']!['findUnique']!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    tx['user']!['findMany']!.mockResolvedValue([{ id: 'admin-1', firstName: 'Ada', lastName: 'Rektor' }]);
    tx.$queryRaw = jest.fn(async (statement: unknown) => {
      const text = sql(statement);
      if (text.includes('app.gallring_preview(')) {
        const [kind, months] = (statement as Statement).values;
        previews.push({ kind, months });
        return [{ cutoff: new Date('2025-10-21T00:00:00Z'), due: BigInt(12), held: BigInt(kind === 'DEPARTED_PEOPLE' ? 1 : 0) }];
      }
      if (text.includes('app.fixed_cleanings_run_today()')) return [{ runs: cleaningsRun }];
      if (text.includes('app.fixed_cleanings_waiting(')) return [waiting];
      if (text.includes('app.retention_purged_before()')) {
        return [
          { data_type: 'NOTIFICATIONS', purged_before: new Date('2026-04-21T00:00:00Z') },
          { data_type: 'ATTENDANCE', purged_before: new Date('2025-10-21T00:00:00Z') },
        ];
      }
      return [];
    }) as unknown as jest.Mock;
    service = new GallringService(createPrismaMock(tx) as unknown as PrismaService);
  });
  afterEach(() => jest.useRealTimers());

  it('reads runs enough for the nights it tells: twenty nights of a school whose night is taken again every second hour are twelve runs a day', async () => {
    tx['retentionDecision']!['findMany']!.mockResolvedValue([]);
    await service.overview(admin);
    const asked = tx['gallringRun']!['findMany']!.mock.calls[0]![0] as { take: number; orderBy: unknown };
    expect(asked.take).toBeGreaterThanOrEqual(NIGHTS_ON_THE_PAGE * 12);
    expect(asked.orderBy).toEqual({ startedAt: 'desc' });
  });

  it('lists every kind, ej beslutat when the school decided nothing, and previews only the periods', async () => {
    tx['retentionDecision']!['findMany']!.mockResolvedValue([
      decision('ATTENDANCE', 'PURGE_AFTER', 12, new Date('2026-10-01T10:00:00Z')),
      decision('LEAVE_REQUESTS', 'KEEP', null, new Date('2026-10-01T10:00:00Z')),
    ]);
    const overview = await service.overview(admin);
    expect(overview.kinds.map((k) => k.dataType)).toEqual([...RETENTION_DATA_TYPES]);
    const byKind = Object.fromEntries(overview.kinds.map((k) => [k.dataType, k]));
    expect(byKind['ATTENDANCE']).toMatchObject({
      current: { decision: 'PURGE_AFTER', months: 12, decidedBy: 'Ada Rektor' },
      waitsUntil: null,
      preview: { cutoff: '2025-10-21', due: 12, held: 0 },
      purgedBefore: '2025-10-21',
    });
    expect(byKind['LEAVE_REQUESTS']).toMatchObject({ current: { decision: 'KEEP' }, preview: null });
    expect(byKind['NOTIFICATIONS']).toMatchObject({ current: null, preview: null, purgedBefore: '2026-04-21' });
    expect(previews).toEqual([{ kind: 'ATTENDANCE', months: 12 }]);
    expect(overview).toMatchObject({ timezone: 'Europe/Stockholm', nightlyHour: 3 });
  });

  it('says when a period that takes more starts, and that one that takes less applies now', async () => {
    tx['retentionDecision']!['findMany']!.mockResolvedValue([
      // Newest first, as the query orders them.
      decision('ATTENDANCE', 'PURGE_AFTER', 6, new Date('2026-10-21T09:00:00Z')),
      decision('ATTENDANCE', 'PURGE_AFTER', 12, new Date('2026-09-01T09:00:00Z')),
      decision('ABSENCE_REPORTS', 'PURGE_AFTER', 24, new Date('2026-10-21T09:00:00Z')),
      decision('ABSENCE_REPORTS', 'PURGE_AFTER', 12, new Date('2026-09-01T09:00:00Z')),
      decision('NOTIFICATIONS', 'PURGE_AFTER', 3, new Date('2026-10-21T09:00:00Z')),
    ]);
    const byKind = Object.fromEntries((await service.overview(admin)).kinds.map((k) => [k.dataType, k]));
    // 11:00 Stockholm on the 21st: a day later is the 22nd at 11:00, so the night of the 23rd.
    expect(byKind['ATTENDANCE']!.waitsUntil).toBe('2026-10-23');
    expect(byKind['NOTIFICATIONS']!.waitsUntil).toBe('2026-10-23');
    expect(byKind['ABSENCE_REPORTS']!.waitsUntil).toBeNull();
  });

  it('records one decision for the caller\'s school, never the body\'s, and refuses months beside KEEP', async () => {
    tx['retentionDecision']!['create']!.mockResolvedValue({ id: 'd-1' });
    await service.decide({ dataType: 'ATTENDANCE', decision: 'PURGE_AFTER', months: 12, reference: 'DHP 4.1' }, admin);
    expect(tx['retentionDecision']!['create']).toHaveBeenCalledWith({
      data: { schoolId: SCHOOL, dataType: 'ATTENDANCE', decision: 'PURGE_AFTER', months: 12, reference: 'DHP 4.1' },
      select: { id: true },
    });
    await expect(service.decide({ dataType: 'ATTENDANCE', decision: 'KEEP', months: 12 }, admin)).rejects.toMatchObject({
      response: { code: RETENTION_MONTHS_ONLY_FOR_A_PERIOD },
    });
    await service.decide({ dataType: 'NOTIFICATIONS', decision: 'UNDECIDED' }, admin);
    expect(tx['retentionDecision']!['create']).toHaveBeenLastCalledWith({
      data: { schoolId: SCHOOL, dataType: 'NOTIFICATIONS', decision: 'UNDECIDED', months: null, reference: null },
      select: { id: true },
    });
  });

  it('answers the database\'s refusals as coded 403 and 400', async () => {
    tx.$queryRaw = jest.fn().mockRejectedValueOnce(refusal('GL403')).mockRejectedValueOnce(refusal('GL400')) as unknown as jest.Mock;
    const forbidden = service.preview({ dataType: 'ATTENDANCE', months: 12 }, admin);
    await expect(forbidden).rejects.toBeInstanceOf(ForbiddenException);
    await expect(forbidden).rejects.toMatchObject({ response: { code: RETENTION_PREVIEW_IS_THE_ADMINS } });
    const invalid = service.preview({ dataType: 'ATTENDANCE', months: 12 }, admin);
    await expect(invalid).rejects.toBeInstanceOf(BadRequestException);
    await expect(invalid).rejects.toMatchObject({ response: { code: RETENTION_INVALID } });
  });

  it('answers FC403, the refusal of what the first night would take to somebody who is not the school\'s administrator, as the coded 403 and not as a 500 (g720b F4)', async () => {
    tx['retentionDecision']!['findMany']!.mockResolvedValue([]);
    tx.$queryRaw = jest.fn(async (statement: unknown) => {
      if (sql(statement).includes('app.fixed_cleanings_waiting(')) throw refusal('FC403');
      return [];
    }) as unknown as jest.Mock;
    const refused = service.overview(admin);
    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refused).rejects.toMatchObject({ response: { code: RETENTION_PREVIEW_IS_THE_ADMINS } });
  });

  describe('the fixed cleanings that touch records about people (P3b)', () => {
    it('says what the database says they do today, and the school\'s decision, or none', async () => {
      tx['retentionDecision']!['findMany']!.mockResolvedValue([]);
      tx['fixedCleaningSetting']!['findUnique']!.mockResolvedValue(null);
      const undecided = await service.overview(admin);
      expect(undecided.fixedCleanings).toEqual({
        runsToday: true,
        decision: null,
        pausedFrom: FIXED_CLEANINGS_PAUSED_FROM,
        history: [],
        waiting: { absenceMonths: 0, exportOrders: 0, reminders: 0 },
      });
      expect(FIXED_CLEANINGS_PAUSED_FROM).toBe('2027-01-01');
      // The question is the database's, for the caller's own school (it takes no school): the page never works the rule of the day out itself.
      const asked = (tx.$queryRaw as jest.Mock).mock.calls.map((call) => call[0] as Statement).find((statement) => sql(statement).includes('app.fixed_cleanings_run_today()'))!;
      expect(asked.values).toEqual([]);

      cleaningsRun = false;
      tx['fixedCleaningSetting']!['findUnique']!.mockResolvedValue({ schoolId: SCHOOL, runs: false, reference: 'Dnr 12, punkt 4', decidedAt: new Date('2026-12-20T09:00:00Z') });
      const paused = await service.overview(admin);
      expect(paused.fixedCleanings).toEqual({
        runsToday: false,
        decision: { runs: false, reference: 'Dnr 12, punkt 4', decidedAt: '2026-12-20T09:00:00.000Z' },
        pausedFrom: '2027-01-01',
        history: [],
        waiting: { absenceMonths: 0, exportOrders: 0, reminders: 0 },
      });
    });

    it('tells the history of the decision newest first with who decided each (null once the person is gone), and what the first night would remove', async () => {
      tx['retentionDecision']!['findMany']!.mockResolvedValue([]);
      tx['fixedCleaningSetting']!['findUnique']!.mockResolvedValue(null);
      tx['fixedCleaningDecision']!['findMany']!.mockResolvedValue([
        { id: 'c', schoolId: SCHOOL, runs: false, reference: 'Dnr 12', decidedById: 'admin-1', decidedAt: new Date('2026-12-22T09:00:00Z') },
        { id: 'b', schoolId: SCHOOL, runs: true, reference: null, decidedById: null, decidedAt: new Date('2026-12-21T09:00:00Z') },
        { id: 'a', schoolId: SCHOOL, runs: false, reference: null, decidedById: 'admin-1', decidedAt: new Date('2026-12-20T09:00:00Z') },
      ]);
      waiting = { absence_months: BigInt(14), export_orders: BigInt(3), reminders: BigInt(120) };

      const overview = await service.overview(admin);

      expect(overview.fixedCleanings.history).toEqual([
        { runs: false, reference: 'Dnr 12', decidedAt: '2026-12-22T09:00:00.000Z', decidedBy: 'Ada Rektor' },
        { runs: true, reference: null, decidedAt: '2026-12-21T09:00:00.000Z', decidedBy: null },
        { runs: false, reference: null, decidedAt: '2026-12-20T09:00:00.000Z', decidedBy: 'Ada Rektor' },
      ]);
      expect(overview.fixedCleanings.waiting).toEqual({ absenceMonths: 14, exportOrders: 3, reminders: 120 });
      // Newest first, at most 100, and the export ledger's own age is what the database is asked with, so the count is the job's.
      expect(tx['fixedCleaningDecision']!['findMany']).toHaveBeenCalledWith({ orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }], take: 100 });
      const asked = (tx.$queryRaw as jest.Mock).mock.calls.map((call) => call[0] as Statement).find((statement) => sql(statement).includes('app.fixed_cleanings_waiting('))!;
      expect(asked.values).toEqual([LEDGER_INTERVAL]);
    });

    it('records the decision for the caller\'s school, never the body\'s, as one row that the next decision replaces', async () => {
      tx['retentionDecision']!['findMany']!.mockResolvedValue([]);
      tx['fixedCleaningSetting']!['upsert']!.mockResolvedValue({ schoolId: SCHOOL });
      tx['fixedCleaningSetting']!['findUnique']!.mockResolvedValue({ schoolId: SCHOOL, runs: true, reference: null, decidedAt: new Date('2026-12-20T09:00:00Z') });

      const overview = await service.decideFixedCleanings({ runs: true, schoolId: 'another-school' } as never, admin);

      expect(tx['fixedCleaningSetting']!['upsert']).toHaveBeenCalledWith({
        where: { schoolId: SCHOOL },
        create: { schoolId: SCHOOL, runs: true, reference: null },
        update: { runs: true, reference: null },
        select: { schoolId: true },
      });
      expect(overview.fixedCleanings.decision?.runs).toBe(true);
      await service.decideFixedCleanings({ runs: false, reference: 'Dnr 12' }, admin);
      expect(tx['fixedCleaningSetting']!['upsert']).toHaveBeenLastCalledWith(
        expect.objectContaining({ update: { runs: false, reference: 'Dnr 12' }, create: { schoolId: SCHOOL, runs: false, reference: 'Dnr 12' } }),
      );
    });

    it('answers the database\'s refusal of a caller who does not decide as the coded 403', async () => {
      tx['fixedCleaningSetting']!['upsert']!.mockRejectedValue(refusal('42501'));
      await expect(service.decideFixedCleanings({ runs: true }, admin)).rejects.toMatchObject({
        status: 403,
        response: { code: RETENTION_PREVIEW_IS_THE_ADMINS },
      });
    });
  });

  it('gives any role the "gallrat före" dates of its school, in the page\'s order', async () => {
    const pupil = { userId: 'p-1', schoolId: SCHOOL, role: 'STUDENT' } as unknown as AuthenticatedUser;
    await expect(service.purgedBefore(pupil)).resolves.toEqual([
      { dataType: 'ATTENDANCE', purgedBefore: '2025-10-21' },
      { dataType: 'NOTIFICATIONS', purgedBefore: '2026-04-21' },
    ]);
  });
});

describe('firstNightFor', () => {
  it('is the first 03:00 in the school\'s zone at least 24 hours after the decision', () => {
    // 14:00 on the 12th: a day later is 14:00 on the 13th, so 03:00 on the 14th.
    expect(firstNightFor(new Date('2026-10-12T12:00:00Z'), 'Europe/Stockholm')).toBe('2026-10-14');
    // 02:30 on the 12th: a day later is 02:30 on the 13th, so 03:00 that same morning.
    expect(firstNightFor(new Date('2026-10-12T00:30:00Z'), 'Europe/Stockholm')).toBe('2026-10-13');
    // Exactly 03:00 a day later counts.
    expect(firstNightFor(new Date('2026-10-12T01:00:00Z'), 'Europe/Stockholm')).toBe('2026-10-13');
    // Over the autumn shift (25 October 2026, 03:00 CEST -> 02:00 CET).
    expect(firstNightFor(new Date('2026-10-24T01:30:00Z'), 'Europe/Stockholm')).toBe('2026-10-25');
  });
});

/** g670-673 M1: the page lists nights, not runs. */
describe('nightsOf', () => {
  const run = (startedAt: string, over: Partial<Parameters<typeof nightsOf>[0][number]> = {}) => ({
    startedAt: new Date(startedAt),
    finishedAt: new Date(new Date(startedAt).getTime() + 60_000),
    status: 'DONE' as const,
    periods: { ATTENDANCE: 12 },
    cutoffs: { ATTENDANCE: '2025-12-01' },
    counts: {},
    complete: {},
    waiting: {},
    ...over,
  });

  it('is one night for the tries of a school day, and twenty nights are twenty days and not twenty runs', () => {
    // Newest first, as the table is read: a night taken again at 07:05, 05:05 and 03:05 local time on the 9th, one run on the 8th.
    const runs = [
      run('2026-12-09T06:05:00Z'),
      run('2026-12-09T04:05:00Z'),
      run('2026-12-09T02:05:00Z'),
      run('2026-12-08T02:05:00Z'),
    ];
    const nights = nightsOf(runs, 'Europe/Stockholm', 20);
    expect(nights).toHaveLength(2);
    expect(nights[0]!.startedAt).toBe('2026-12-09T02:05:00.000Z');
    expect(nights[1]!.startedAt).toBe('2026-12-08T02:05:00.000Z');
    // Only the newest nights are told.
    expect(nightsOf(runs, 'Europe/Stockholm', 1)).toHaveLength(1);
  });

  it('counts the days of the school, not UTC: a run at 23:30 UTC in winter is the next day in Stockholm', () => {
    const late = run('2026-12-08T23:30:00Z');
    const early = run('2026-12-09T02:05:00Z');
    expect(nightsOf([early, late], 'Europe/Stockholm', 20)).toHaveLength(1);
    expect(nightsOf([early, late], 'UTC', 20)).toHaveLength(2);
  });

  it('adds up what the tries took, and tells a kind as the last try that judged it left it', () => {
    const first = run('2026-12-09T02:05:00Z', { counts: { ATTENDANCE: 2000, CHANGE_LOGS: 5 }, complete: { ATTENDANCE: false, CHANGE_LOGS: false }, waiting: { CHANGE_LOGS_REFUSED: 1 } });
    const second = run('2026-12-09T04:05:00Z', { counts: { ATTENDANCE: 700 }, complete: { ATTENDANCE: true }, waiting: {} });
    const [night] = nightsOf([second, first], 'Europe/Stockholm', 20);
    expect(night!.counts).toEqual({ ATTENDANCE: 2700, CHANGE_LOGS: 5 });
    // ATTENDANCE was finished by the second try, and CHANGE_LOGS was only judged by the first.
    expect(night!.complete).toEqual({ ATTENDANCE: true, CHANGE_LOGS: false });
    // What waits is what the last try said waits: the refused row is not said once the last try did not meet it.
    expect(night!.waiting).toEqual({});
    expect(night!.startedAt).toBe('2026-12-09T02:05:00.000Z');
    expect(night!.finishedAt).toBe('2026-12-09T04:06:00.000Z');
  });

  it('is not finished while its last try runs, and says what that try says', () => {
    const [night] = nightsOf([run('2026-12-09T04:05:00Z', { finishedAt: null, status: 'RUNNING' }), run('2026-12-09T02:05:00Z')], 'Europe/Stockholm', 20);
    expect(night!.status).toBe('RUNNING');
    expect(night!.finishedAt).toBeNull();
  });

  it('is empty for no runs', () => {
    expect(nightsOf([], 'Europe/Stockholm', 20)).toEqual([]);
  });
});
