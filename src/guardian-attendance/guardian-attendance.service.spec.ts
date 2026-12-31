import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { Role } from '../auth/enums/role.enum';
import { GuardianAttendanceService } from './guardian-attendance.service';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const CHILD = '11111111-1111-4111-8111-111111111111';

describe('GuardianAttendanceService', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: GuardianAttendanceService;
  const guardian = testUser({ role: Role.GUARDIAN });
  const admin = testUser({ role: Role.SCHOOL_ADMIN });

  /** What the database answers, by what the statement asks. */
  let answers: { shares: boolean; keptFrom: string | null; ofAge: boolean; today: string; unreported: number };
  const asked: Array<{ sql: string; values: unknown[] }> = [];

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new GuardianAttendanceService(prisma as never);
    answers = { shares: true, keptFrom: null, ofAge: false, today: '2027-01-15', unreported: 0 };
    asked.length = 0;
    tx.$queryRaw = jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = [...strings].join('?');
      asked.push({ sql, values });
      if (sql.includes('guardian_attendance_window')) return Promise.resolve([{ shares: answers.shares, keptFrom: answers.keptFrom }]);
      if (sql.includes('leave_pupil_of_age')) return Promise.resolve([{ ofAge: answers.ofAge }]);
      if (sql.includes('school_today')) return Promise.resolve([{ today: answers.today }]);
      if (sql.includes('lessons_without_attendance')) return Promise.resolve([{ lessons: answers.unreported }]);
      if (sql.includes('guardian_child_attendance')) {
        return Promise.resolve([
          {
            day: day('2027-01-11'),
            startsAt: new Date('2027-01-11T07:00:00.000Z'),
            endsAt: new Date('2027-01-11T08:00:00.000Z'),
            subject: 'Svenska',
            status: 'ABSENT',
            cover: null,
          },
        ]);
      }
      return Promise.resolve([]);
    });
    tx.user.findFirst.mockResolvedValue({ id: CHILD });
    tx.academicYear.findFirst.mockResolvedValue({ name: '2026/27', startDate: day('2026-08-17'), endDate: day('2027-06-11') });
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  });

  const rowsAsked = () => asked.find((one) => one.sql.includes('guardian_child_attendance'));
  const recorded = () => tx.$executeRaw.mock.calls.length;

  describe('the guardian’s read', () => {
    it('asks the läsår up to today, gathers the rows and records the read', async () => {
      const view = await service.child(CHILD, guardian);
      expect(tx.user.findFirst).toHaveBeenCalledWith({ where: { id: CHILD, role: 'STUDENT', isActive: true }, select: { id: true } });
      expect(rowsAsked()!.values).toEqual([CHILD, '2026-08-17', '2027-01-15']);
      expect(view).toMatchObject({ state: 'SHARED', from: '2026-08-17', to: '2027-01-15', yearName: '2026/27', cutByRetention: false });
      expect(view.state === 'SHARED' && view.months[0]!.days[0]!.lessons).toEqual([
        { start: '08:00', end: '09:00', subject: 'Svenska', mark: 'ABSENT', cover: null },
      ]);
      expect(recorded()).toBe(1);
    });

    it('is one 404 for a child the caller does not see, before anything else is asked', async () => {
      tx.user.findFirst.mockResolvedValue(null);
      await expect(service.child(CHILD, guardian)).rejects.toMatchObject({ status: 404 });
      expect(asked).toEqual([]);
      expect(recorded()).toBe(0);
    });

    it('says the school has not turned it on, and reads and records nothing', async () => {
      answers.shares = false;
      await expect(service.child(CHILD, guardian)).resolves.toEqual({ state: 'NOT_SHARED' });
      expect(rowsAsked()).toBeUndefined();
      expect(recorded()).toBe(0);
    });

    it('says the child is of age, and reads and records nothing', async () => {
      answers.ofAge = true;
      await expect(service.child(CHILD, guardian)).resolves.toEqual({ state: 'OF_AGE' });
      expect(rowsAsked()).toBeUndefined();
      expect(recorded()).toBe(0);
    });

    it('starts where the marks are kept from, and says so', async () => {
      answers.keptFrom = '2026-10-15';
      const view = await service.child(CHILD, guardian);
      expect(rowsAsked()!.values[1]).toBe('2026-10-15');
      expect(view).toMatchObject({ from: '2026-10-15', cutByRetention: true });
    });

    it('shows the läsår that ended last between two, to its last day', async () => {
      answers.today = '2027-07-01';
      tx.academicYear.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ name: '2026/27', startDate: day('2026-08-17'), endDate: day('2027-06-11') });
      const view = await service.child(CHILD, guardian);
      // Of the läsår that have ended, the one that ended last.
      expect(tx.academicYear.findFirst.mock.calls[1]![0]).toMatchObject({ where: { endDate: { lt: day('2027-07-01') } }, orderBy: [{ endDate: 'desc' }, { id: 'asc' }] });
      expect(view).toMatchObject({ from: '2026-08-17', to: '2027-06-11' });
    });

    it('answers an empty list for a school with no läsår yet', async () => {
      tx.academicYear.findFirst.mockResolvedValue(null);
      await expect(service.child(CHILD, guardian)).resolves.toMatchObject({ state: 'SHARED', from: null, to: null, months: [] });
      expect(rowsAsked()).toBeUndefined();
    });
  });

  describe('the school’s switch', () => {
    it('is off while there is no row, and counts the last seven days before today', async () => {
      answers.unreported = 12;
      tx.guardianAttendanceSettings.findUnique.mockResolvedValue(null);
      await expect(service.settings(admin)).resolves.toEqual({
        shares: false,
        updatedAt: null,
        lastWeek: { from: '2027-01-08', to: '2027-01-14', unreportedLessons: 12 },
      });
      expect(asked.find((one) => one.sql.includes('lessons_without_attendance'))!.values).toEqual(['2027-01-08', '2027-01-14']);
    });

    it('writes the school’s one row and answers what is then stored', async () => {
      tx.guardianAttendanceSettings.findUnique.mockResolvedValue({ shares: true, updatedAt: new Date('2027-01-15T09:00:00.000Z') });
      await expect(service.saveSettings(true, admin)).resolves.toMatchObject({ shares: true, updatedAt: '2027-01-15T09:00:00.000Z' });
      expect(tx.guardianAttendanceSettings.upsert).toHaveBeenCalledWith({
        where: { schoolId: admin.schoolId },
        create: { schoolId: admin.schoolId, shares: true },
        update: { shares: true },
      });
    });
  });
});
