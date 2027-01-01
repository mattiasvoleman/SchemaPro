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
