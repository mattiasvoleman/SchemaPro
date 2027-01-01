import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import { StudentAttendanceService } from './student-attendance.service';

const PUPIL = '55555555-5555-4555-8555-555555555555';
const SCHOOL = '33333333-3333-4333-8333-333333333333';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

/** The statement text of one $queryRaw call, made with a tagged template or with a Prisma.sql object. */
const textOf = (first: unknown): string => {
  const statement = first as TemplateStringsArray | { sql: string };
  return 'sql' in statement ? statement.sql : statement.join('?');
};

describe('StudentAttendanceService', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: StudentAttendanceService;
  let marks: unknown[];
  let purged: unknown[];
  const pupil = testUser({ role: 'STUDENT' as never, userId: PUPIL, schoolId: SCHOOL, channel: 'WEB' as never });

  /** The calls of the function that answers the marks. */
  const markCalls = () => tx.$queryRaw.mock.calls.filter((call) => textOf(call[0]).includes('pupil_own_attendance'));

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new StudentAttendanceService(prisma as unknown as PrismaService);
    marks = [
      // What a row carries beyond what is mapped must never come out. 06:00 UTC is 08:00 at the school in October.
      {
        status: 'LATE',
        day: day('2026-10-13'),
        startsAt: new Date('2026-10-13T06:00:00.000Z'),
        endsAt: new Date('2026-10-13T06:45:00.000Z'),
        subject: 'Matematik',
        note: 'Kom efter tio minuter',
      },
      {
        status: 'PRESENT',
        day: day('2026-10-12'),
        startsAt: new Date('2026-10-12T07:00:00.000Z'),
        endsAt: new Date('2026-10-12T07:40:00.000Z'),
        subject: 'Slöjd',
        recordedById: 'teacher',
      },
    ];
    purged = [{ purged_before: day('2025-10-12') }];
    tx.$queryRaw = jest.fn((first: unknown) => Promise.resolve(textOf(first).includes('pupil_own_attendance') ? marks : purged));
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  });

  it('answers the lesson’s day, time and subject with the mark, in the database’s order, and nothing else', async () => {
    await expect(service.own(pupil)).resolves.toStrictEqual({
      purgedBefore: '2025-10-12',
      records: [
        { status: 'LATE', lesson: { date: '2026-10-13', start: '08:00', end: '08:45', subject: 'Matematik' } },
        { status: 'PRESENT', lesson: { date: '2026-10-12', start: '09:00', end: '09:40', subject: 'Slöjd' } },
      ],
    });
  });

  it('says the times on the clock of the pupil’s own school', async () => {
    tx.school.findUnique.mockResolvedValue({ timezone: 'America/New_York' });
    const answer = await service.own(pupil);
    expect(answer.records[0]!.lesson).toMatchObject({ start: '02:00', end: '02:45' });
    expect(tx.school.findUnique).toHaveBeenCalledWith({ where: { id: SCHOOL }, select: { timezone: true } });
  });

  it('asks the database’s function under the pupil’s own principal, with no argument, and no table for the marks', async () => {
    await service.own(pupil);
    expect(prisma.withRls).toHaveBeenCalledTimes(1);
    expect(prisma.withRls.mock.calls[0][0]).toBe(pupil);
    const calls = markCalls();
    expect(calls).toHaveLength(1);
    // The call is the template alone: nothing is bound into it.
    expect(calls[0]).toHaveLength(1);
    expect(textOf(calls[0]![0]).trim()).toBe(
      'SELECT status, day, starts_at AS "startsAt", ends_at AS "endsAt", subject FROM app.pupil_own_attendance()',
    );
    expect(tx.attendanceRecord.findMany).not.toHaveBeenCalled();
    expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
  });

  it('says null where nothing has been purged', async () => {
    purged = [];
    await expect(service.own(pupil)).resolves.toMatchObject({ purgedBefore: null });
  });

  it('answers an empty list for a pupil without a mark', async () => {
    marks = [];
    await expect(service.own(pupil)).resolves.toStrictEqual({ purgedBefore: '2025-10-12', records: [] });
  });

  it('asks the read log as every read of attendance does: the database records nobody reading their own', async () => {
    await service.own(pupil);
    expect(recordedReads(tx)).toEqual([{ kind: 'ATTENDANCE', channel: 'WEB', ids: [PUPIL] }]);
  });

  it('asks for the purge cutoff of attendance and of no other kind', async () => {
    await service.own(pupil);
    const cutoff = tx.$queryRaw.mock.calls.map((call) => textOf(call[0])).filter((sql) => sql.includes('retention_purged_before'));
    expect(cutoff).toHaveLength(1);
    expect(cutoff[0]).toContain("data_type = 'ATTENDANCE'");
  });
});

describe('StudentAttendanceService.year', () => {
  const THIS = { id: '77777777-7777-4777-8777-777777777771', name: '2026/2027', startDate: day('2026-08-01'), endDate: day('2027-07-31') };
  const LAST = { id: '77777777-7777-4777-8777-777777777770', name: '2025/2026', startDate: day('2025-08-01'), endDate: day('2026-07-31') };
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: StudentAttendanceService;
  let today: string;
  let rows: unknown[];
  let yearsWithMark: unknown[];
  const pupil = testUser({ role: 'STUDENT' as never, userId: PUPIL, schoolId: SCHOOL, channel: 'WEB' as never });
  const markCalls = () => tx.$queryRaw.mock.calls.filter((call) => textOf(call[0]).includes('pupil_own_attendance') && !asksForYears(textOf(call[0])));
  const asksForYears = (sql: string) => sql.includes('"AcademicYears"');
  const row = (status: string, date: string, hour = '07') => ({
    status,
    day: day(date),
    startsAt: new Date(`${date}T${hour}:00:00.000Z`),
    endsAt: new Date(`${date}T${hour}:40:00.000Z`),
    subject: 'Slöjd',
    note: 'never answered',
  });

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new StudentAttendanceService(prisma as unknown as PrismaService);
    today = '2026-11-03';
    yearsWithMark = [];
    rows = [row('PRESENT', '2026-10-12'), row('ABSENT', '2026-10-13'), row('LATE', '2026-11-02', '08')];
    tx.$queryRaw = jest.fn((first: unknown) => {
      const sql = textOf(first);
      if (sql.includes('school_today')) return Promise.resolve([{ today }]);
      if (asksForYears(sql)) return Promise.resolve(yearsWithMark);
      return Promise.resolve(sql.includes('pupil_own_attendance_between') ? rows : [{ purged_before: day('2025-10-12') }]);
    });
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    tx.academicYear.findMany.mockResolvedValue([LAST, THIS]);
    tx.academicYear.findFirst.mockResolvedValue(THIS);
  });

  it('answers today’s läsår by months with what it sums to, and nothing else of a mark', async () => {
    await expect(service.year(pupil)).resolves.toStrictEqual({
      year: { id: THIS.id, name: '2026/2027', from: '2026-08-01', to: '2026-11-03' },
      years: [
        { id: THIS.id, name: '2026/2027' },
        { id: LAST.id, name: '2025/2026' },
      ],
      purgedBefore: '2025-10-12',
      marked: 3,
      attended: 2,
      months: [
        {
          month: '2026-11',
          lessons: 1,
          unreported: 0,
          sums: { excusedMinutes: 0, unexcusedMinutes: 0, lateCount: 1 },
          days: [
            {
              date: '2026-11-02',
              sums: { excusedMinutes: 0, unexcusedMinutes: 0, lateCount: 1 },
              lessons: [{ start: '09:00', end: '09:40', subject: 'Slöjd', mark: 'LATE', cover: null }],
            },
          ],
        },
        {
          month: '2026-10',
          lessons: 2,
          unreported: 0,
          sums: { excusedMinutes: 0, unexcusedMinutes: 40, lateCount: 0 },
          days: [
            {
              date: '2026-10-13',
              sums: { excusedMinutes: 0, unexcusedMinutes: 40, lateCount: 0 },
              lessons: [{ start: '09:00', end: '09:40', subject: 'Slöjd', mark: 'ABSENT', cover: null }],
            },
          ],
        },
      ],
    });
  });

  it('asks the database for the days of the läsår that have been, under the pupil’s own principal, and names nobody', async () => {
    await service.year(pupil);
    expect(prisma.withRls.mock.calls.map((call: unknown[]) => call[0])).toEqual([pupil]);
    expect(markCalls().map((call) => call.slice(1))).toEqual([['2026-08-01', '2026-11-03']]);
    expect(tx.attendanceRecord.findMany).not.toHaveBeenCalled();
  });

  it('answers an earlier läsår of the pupil’s to its last day', async () => {
    const answer = await service.year(pupil, LAST.id);
    expect(answer.year).toEqual({ id: LAST.id, name: '2025/2026', from: '2025-08-01', to: '2026-07-31' });
    expect(markCalls().map((call) => call.slice(1))).toEqual([['2025-08-01', '2026-07-31']]);
  });

  it('offers the läsår the pupil has been in a class in, of those that have begun', async () => {
    await service.year(pupil);
    expect(tx.academicYear.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { schoolId: SCHOOL, startDate: { lte: day('2026-11-03') }, studentEnrollments: { some: { studentId: PUPIL } } } }),
    );
  });

  it('shows the running läsår also to a pupil with no class in it, beside their own', async () => {
    tx.academicYear.findMany.mockResolvedValue([LAST]);
    const answer = await service.year(pupil);
    expect(answer.year?.id).toBe(THIS.id);
    expect(answer.years.map((year) => year.id)).toEqual([THIS.id, LAST.id]);
  });

  it('offers a läsår the pupil has a mark in and no class, asked for among the others the school has begun', async () => {
    tx.academicYear.findMany.mockResolvedValue([THIS]);
    yearsWithMark = [LAST];
    expect((await service.year(pupil)).years.map((year) => year.id)).toEqual([THIS.id, LAST.id]);
    const asked = tx.$queryRaw.mock.calls.filter((call) => asksForYears(textOf(call[0])));
    expect(asked.map((call) => call.slice(1))).toEqual([[SCHOOL, '2026-11-03', [THIS.id], '2026-11-03']]);
    expect((await service.year(pupil, LAST.id)).year?.id).toBe(LAST.id);
  });

  it('refuses a läsår that is not among them, before reading a mark or writing in the read log', async () => {
    await expect(service.year(pupil, '77777777-7777-4777-8777-777777777779')).rejects.toMatchObject({
      status: 404,
      response: { code: 'ACADEMIC_YEAR_NOT_FOUND' },
    });
    expect(markCalls()).toHaveLength(0);
    expect(recordedReads(tx)).toEqual([]);
  });

  it('says that there is no läsår yet, and asks for no marks', async () => {
    tx.academicYear.findMany.mockResolvedValue([]);
    tx.academicYear.findFirst.mockResolvedValue(null);
    await expect(service.year(pupil)).resolves.toStrictEqual({ year: null, years: [], purgedBefore: '2025-10-12', marked: 0, attended: 0, months: [] });
    expect(markCalls()).toHaveLength(0);
  });

  it('asks the read log as every read of attendance does', async () => {
    await service.year(pupil);
    expect(recordedReads(tx)).toEqual([{ kind: 'ATTENDANCE', channel: 'WEB', ids: [PUPIL] }]);
  });
});
