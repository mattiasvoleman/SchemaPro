import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import { OWN_ATTENDANCE_LIMIT, StudentAttendanceService } from './student-attendance.service';

const PUPIL = '55555555-5555-4555-8555-555555555555';
const SCHOOL = '33333333-3333-4333-8333-333333333333';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe('StudentAttendanceService', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: StudentAttendanceService;
  const pupil = testUser({ role: 'STUDENT' as never, userId: PUPIL, schoolId: SCHOOL, channel: 'WEB' as never });

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new StudentAttendanceService(prisma as unknown as PrismaService);
    tx.attendanceRecord.findMany.mockResolvedValue([
      // What a row carries beyond the select must never come out.
      { id: 'r-2', calendarLessonId: 'l-2', status: 'LATE', note: 'Kom efter tio minuter', recordedById: 'teacher', recordedAt: new Date() },
      { id: 'r-1', calendarLessonId: 'l-hidden', status: 'PRESENT', note: null, recordedById: 'teacher', recordedAt: new Date() },
    ]);
    tx.calendarLesson.findMany.mockResolvedValue([
      {
        id: 'l-2',
        date: day('2026-10-13'),
        startsAt: new Date('2026-10-13T06:00:00.000Z'),
        endsAt: new Date('2026-10-13T06:45:00.000Z'),
        subject: { name: 'Matematik' },
        note: 'Inställd: Friluftsdag',
      },
    ]);
    tx.$queryRaw = jest.fn().mockResolvedValue([{ purged_before: day('2025-10-12') }]);
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  });

  it('answers the lesson’s day, time and subject with the mark, in the order the marks were saved, and nothing else', async () => {
    await expect(service.own(pupil)).resolves.toStrictEqual({
      purgedBefore: '2025-10-12',
      records: [
        {
          status: 'LATE',
          // 06:00 UTC is 08:00 at the school in October.
          lesson: { date: '2026-10-13', start: '08:00', end: '08:45', subject: 'Matematik' },
        },
        // A lesson the pupil no longer reads: the mark stands, the lesson is not said.
        { status: 'PRESENT', lesson: null },
      ],
    });
  });

  it('says the times on the clock of the pupil’s own school', async () => {
    tx.school.findUnique.mockResolvedValue({ timezone: 'America/New_York' });
    const answer = await service.own(pupil);
    expect(answer.records[0]!.lesson).toMatchObject({ start: '02:00', end: '02:45' });
    expect(tx.school.findUnique).toHaveBeenCalledWith({ where: { id: SCHOOL }, select: { timezone: true } });
  });

  it('asks for the signed-in pupil’s own marks, the latest 200, under their own principal', async () => {
    await service.own(pupil);
    expect(prisma.withRls).toHaveBeenCalledTimes(1);
    expect(prisma.withRls.mock.calls[0][0]).toBe(pupil);
    expect(OWN_ATTENDANCE_LIMIT).toBe(200);
    expect(tx.attendanceRecord.findMany).toHaveBeenCalledWith({
      where: { schoolId: SCHOOL, studentId: PUPIL },
      select: { calendarLessonId: true, status: true },
      orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    expect(tx.calendarLesson.findMany).toHaveBeenCalledWith({
      where: { schoolId: SCHOOL, id: { in: ['l-2', 'l-hidden'] } },
      select: { id: true, date: true, startsAt: true, endsAt: true, subject: { select: { name: true } } },
    });
  });

  it('says null where nothing has been purged', async () => {
    tx.$queryRaw = jest.fn().mockResolvedValue([]);
    await expect(service.own(pupil)).resolves.toMatchObject({ purgedBefore: null });
  });

  it('asks for no lesson for a pupil without a mark', async () => {
    tx.attendanceRecord.findMany.mockResolvedValue([]);
    await expect(service.own(pupil)).resolves.toStrictEqual({ purgedBefore: '2025-10-12', records: [] });
    expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
  });

  it('asks the read log as every read of attendance does: the database records nobody reading their own', async () => {
    await service.own(pupil);
    expect(recordedReads(tx)).toEqual([{ kind: 'ATTENDANCE', channel: 'WEB', ids: [PUPIL] }]);
  });

  it('asks for the purge cutoff of attendance and of no other kind', async () => {
    await service.own(pupil);
    const [query] = (tx.$queryRaw as jest.Mock).mock.calls[0] as [{ sql: string }];
    expect(query.sql).toContain("data_type = 'ATTENDANCE'");
  });

});
