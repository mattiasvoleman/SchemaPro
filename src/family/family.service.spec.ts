import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import { Role } from '../auth/enums/role.enum';
import type { PrismaService } from '../database/prisma.service';
import { FamilyService } from './family.service';

/**
 * A row as Prisma returns it: only the fields the query selected. The shared
 * mock resolves whatever a spec stubs, whole, so a field the service stopped
 * selecting would still reach its output here and be undefined in production.
 */
const asSelected = (row: unknown, select?: Record<string, unknown>): unknown => {
  if (!select || row === null || typeof row !== 'object') return row;
  if (Array.isArray(row)) return row.map((item) => asSelected(item, select));
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, wanted]) => Boolean(wanted))
      .map(([field, wanted]) => [
        field,
        asSelected(
          (row as Record<string, unknown>)[field],
          (wanted as { select?: Record<string, unknown> }).select,
        ),
      ]),
  );
};

const NOW = new Date('2026-08-07T08:00:00.000Z');
const GUARDIAN_ID = '44444444-4444-4444-8444-444444444444';
const STUDENT_ID = '55555555-5555-4555-8555-555555555555';
const LINK_ID = '66666666-6666-4666-8666-666666666666';
const REPORT_ID = '77777777-7777-4777-8777-777777777777';
const SCHOOL_ID = '99999999-9999-4999-8999-999999999999';
/** `testUser()`'s default userId — the acting admin in most tests. */
const ADMIN_ID = '22222222-2222-4222-8222-222222222222';

describe('FamilyService', () => {
  let service: FamilyService;
  let tx: TxMock;
  let prisma: PrismaMock;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new FamilyService(prisma as unknown as PrismaService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const guardianUser = () =>
    testUser({ role: Role.GUARDIAN, userId: GUARDIAN_ID, schoolId: SCHOOL_ID });

  /**
   * The student as the school lookup finds them: by id, with only the columns
   * the query selected. Any other id is a row RLS does not show.
   */
  const arrangeStudentRow = () =>
    tx.user.findUnique.mockImplementation(
      ({ where, select }: { where?: { id?: string }; select?: Record<string, unknown> }) =>
        Promise.resolve(
          where?.id === STUDENT_ID
            ? asSelected({ id: STUDENT_ID, role: 'STUDENT', schoolId: SCHOOL_ID, isActive: true }, select)
            : null,
        ),
    );

  // -----------------------------------------------------------------------
  // createLink
  // -----------------------------------------------------------------------

  describe('createLink', () => {
    const linkDto = { guardianId: GUARDIAN_ID, studentId: STUDENT_ID };
    const guardianRow = { id: GUARDIAN_ID, role: 'GUARDIAN', schoolId: SCHOOL_ID };
    const studentRow = { id: STUDENT_ID, role: 'STUDENT', schoolId: SCHOOL_ID };

    /** Both users are looked up in one Promise.all — dispatch on the id. */
    const arrangeUsers = (guardian: unknown, student: unknown) => {
      tx.user.findUnique.mockImplementation(({ where, select }: any) =>
        Promise.resolve(
          asSelected(
            where?.id === GUARDIAN_ID
              ? guardian
              : where?.id === STUDENT_ID
                ? student
                : null,
            select,
          ),
        ),
      );
    };

    it('ensures the link idempotently under the admin’s RLS context', async () => {
      arrangeUsers(guardianRow, studentRow);
      tx.guardianStudent.upsert.mockResolvedValue({
        id: LINK_ID,
        guardianId: GUARDIAN_ID,
        studentId: STUDENT_ID,
      });
      const user = testUser();

      await expect(service.createLink(linkDto, user)).resolves.toEqual({
        id: LINK_ID,
        guardianId: GUARDIAN_ID,
        studentId: STUDENT_ID,
      });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      // `update: {}` — re-linking an existing pair is a no-op, not an error.
      // The tenant on the row comes from the STUDENT record (SCHOOL_ID), not
      // from the principal (whose schoolId is testUser's default).
      expect(tx.guardianStudent.upsert).toHaveBeenCalledWith({
        where: {
          guardianId_studentId: {
            guardianId: GUARDIAN_ID,
            studentId: STUDENT_ID,
          },
        },
        create: {
          schoolId: SCHOOL_ID,
          guardianId: GUARDIAN_ID,
          studentId: STUDENT_ID,
        },
        update: {},
        select: { id: true, guardianId: true, studentId: true },
      });
    });

    it('holds the guardian’s row before reading the role, so that a change of role waits for the link or is seen by it', async () => {
      arrangeUsers(guardianRow, studentRow);
      tx.guardianStudent.upsert.mockResolvedValue({ id: LINK_ID });

      await service.createLink(linkDto, testUser());

      const [strings, ...values] = tx.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
      expect(strings.join('?')).toBe('SELECT 1 FROM "Users" WHERE "id" = ?::uuid FOR SHARE');
      expect(values).toEqual([GUARDIAN_ID]);
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.user.findUnique.mock.invocationCallOrder[0]!);
    });

    it('rejects an unknown guardian', async () => {
      arrangeUsers(null, studentRow);

      await expect(service.createLink(linkDto, testUser())).rejects.toThrow(
        'guardianId must reference a GUARDIAN user.',
      );
      expect(tx.guardianStudent.upsert).not.toHaveBeenCalled();
    });

    it('rejects a guardianId pointing at a non-guardian', async () => {
      arrangeUsers({ ...guardianRow, role: 'TEACHER' }, studentRow);

      await expect(service.createLink(linkDto, testUser())).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects an unknown student', async () => {
      arrangeUsers(guardianRow, null);

      await expect(service.createLink(linkDto, testUser())).rejects.toThrow(
        'studentId must reference a STUDENT user.',
      );
    });

    it('rejects a studentId pointing at a non-student', async () => {
      arrangeUsers(guardianRow, { ...studentRow, role: 'GUARDIAN' });

      await expect(service.createLink(linkDto, testUser())).rejects.toThrow(
        'studentId must reference a STUDENT user.',
      );
    });

    it('rejects a cross-school pairing', async () => {
      arrangeUsers(guardianRow, {
        ...studentRow,
        schoolId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      });

      await expect(service.createLink(linkDto, testUser())).rejects.toThrow(
        'Guardian and student belong to different schools.',
      );
      expect(tx.guardianStudent.upsert).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // removeLink
  // -----------------------------------------------------------------------

  describe('removeLink', () => {
    it('deletes an existing link under the admin’s RLS context', async () => {
      tx.guardianStudent.findUnique.mockResolvedValue({ id: LINK_ID });
      tx.guardianStudent.delete.mockResolvedValue({ id: LINK_ID });
      const user = testUser();

      await expect(service.removeLink(LINK_ID, user)).resolves.toEqual({
        id: LINK_ID,
      });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.guardianStudent.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: LINK_ID } }),
      );
      expect(tx.guardianStudent.delete).toHaveBeenCalledWith({
        where: { id: LINK_ID },
      });
    });

    it('404s on an unknown link and deletes nothing', async () => {
      tx.guardianStudent.findUnique.mockResolvedValue(null);

      await expect(service.removeLink(LINK_ID, testUser())).rejects.toThrow(
        new NotFoundException('Guardian link not found.'),
      );
      expect(tx.guardianStudent.delete).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // createAbsenceReport
  // -----------------------------------------------------------------------

  describe('createAbsenceReport', () => {
    const reportDto = (overrides: Partial<Record<string, string>> = {}) => ({
      studentId: STUDENT_ID,
      date: '2026-08-07',
      type: 'SICK',
      ...overrides,
    });

    const arrangeStudent = () => {
      arrangeStudentRow();
      tx.absenceReport.create.mockResolvedValue({
        id: REPORT_ID,
        studentId: STUDENT_ID,
        date: new Date('2026-08-07T00:00:00.000Z'),
      });
    };

    it('rejects startTime without endTime before opening a transaction', async () => {
      await expect(
        service.createAbsenceReport(
          reportDto({ startTime: '08:00' }) as any,
          testUser(),
        ),
      ).rejects.toThrow(
        'startTime and endTime must be provided together (omit both for full day).',
      );
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it('rejects endTime without startTime', async () => {
      await expect(
        service.createAbsenceReport(
          reportDto({ endTime: '10:00' }) as any,
          testUser(),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a span that does not end after it starts', async () => {
      for (const [startTime, endTime] of [['10:00', '08:00'], ['08:00', '08:00']]) {
        await expect(
          service.createAbsenceReport(reportDto({ startTime, endTime }) as any, testUser()),
        ).rejects.toThrow('endTime must be after startTime.');
      }
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it('lets a linked guardian file a full-day report', async () => {
      arrangeStudent();
      tx.guardianStudent.findFirst.mockResolvedValue({ id: LINK_ID });
      const user = guardianUser();

      await expect(
        service.createAbsenceReport(reportDto() as any, user),
      ).resolves.toEqual({
        id: REPORT_ID,
        studentId: STUDENT_ID,
        date: new Date('2026-08-07T00:00:00.000Z'),
      });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.guardianStudent.findFirst).toHaveBeenCalledWith({
        where: { guardianId: GUARDIAN_ID, studentId: STUDENT_ID },
        select: { id: true },
      });
      expect(tx.absenceReport.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          studentId: STUDENT_ID,
          reportedById: GUARDIAN_ID,
          date: new Date('2026-08-07T00:00:00.000Z'),
          startTime: null,
          endTime: null,
          type: 'SICK',
          note: null,
        },
        select: { id: true, studentId: true, date: true },
      });
    });

    it('stores a timed absence as epoch-day Time values', async () => {
      arrangeStudent();
      tx.guardianStudent.findFirst.mockResolvedValue({ id: LINK_ID });

      await service.createAbsenceReport(
        reportDto({ startTime: '08:15', endTime: '10:00', note: 'Dentist' }) as any,
        guardianUser(),
      );

      expect(tx.absenceReport.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            startTime: new Date('1970-01-01T08:15:00.000Z'),
            endTime: new Date('1970-01-01T10:00:00.000Z'),
            note: 'Dentist',
          }),
        }),
      );
    });

    it('forbids a guardian without a link to the student', async () => {
      arrangeStudent();
      tx.guardianStudent.findFirst.mockResolvedValue(null);

      await expect(
        service.createAbsenceReport(reportDto() as any, guardianUser()),
      ).rejects.toMatchObject({ message: 'Not a guardian of this student.', response: { code: 'FAMILY_NOT_GUARDIAN' } });
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
    });

    it('lets a pupil of age report for themselves without a guardianship lookup', async () => {
      arrangeStudent();
      tx.$queryRaw.mockResolvedValue([{ ofAge: true }]);
      const user = testUser({
        role: Role.STUDENT,
        userId: STUDENT_ID,
        schoolId: SCHOOL_ID,
      });

      await service.createAbsenceReport(reportDto() as any, user);

      expect(tx.guardianStudent.findFirst).not.toHaveBeenCalled();
      expect(tx.absenceReport.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ reportedById: STUDENT_ID }),
        }),
      );
    });

    it('refuses a report about a pupil who has left, whoever sends it, and writes nothing', async () => {
      tx.user.findUnique.mockResolvedValue({ schoolId: SCHOOL_ID, isActive: false });
      tx.guardianStudent.findFirst.mockResolvedValue({ id: LINK_ID });
      // Of age as well: who has left is answered so, whatever their age.
      tx.$queryRaw.mockResolvedValue([{ ofAge: true }]);
      for (const user of [guardianUser(), testUser({ role: Role.SCHOOL_ADMIN, schoolId: SCHOOL_ID })]) {
        for (const dto of [reportDto(), { ...reportDto(), date: '2027-03-04', endDate: '2027-03-08' }]) {
          await expect(service.createAbsenceReport(dto as any, user)).rejects.toMatchObject({ status: 409, response: { code: 'FAMILY_PUPIL_INACTIVE' } });
        }
      }
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
      expect(tx.absenceReport.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('refuses a pupil who is not of age, by the database’s answer, and writes nothing', async () => {
      // The day itself is PupilAdultDates', which the pupil does not read: the database answers yes or no, and no for a
      // pupil with no day on record (rls-policies.sql section 35 holds where the line goes).
      arrangeStudent();
      for (const answer of [[{ ofAge: false }], []]) {
        tx.$queryRaw.mockResolvedValue(answer);
        for (const dto of [reportDto(), { ...reportDto(), date: '2027-03-04', endDate: '2027-03-08' }]) {
          await expect(
            service.createAbsenceReport(dto as any, testUser({ role: Role.STUDENT, userId: STUDENT_ID, schoolId: SCHOOL_ID })),
          ).rejects.toMatchObject({ status: 403, response: { code: 'FAMILY_PUPIL_NOT_OF_AGE' } });
        }
      }
      const [strings, ...values] = tx.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
      expect(strings.join('?')).toContain('app.leave_pupil_of_age(?::uuid)');
      expect(values).toEqual([STUDENT_ID]);
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
    });

    it('asks no age of an administrator', async () => {
      arrangeStudent();

      await service.createAbsenceReport(reportDto() as any, testUser());

      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.absenceReport.create).toHaveBeenCalledTimes(1);
    });

    it('refuses a guardian of a pupil of age, one day or several, and writes nothing', async () => {
      arrangeStudent();
      tx.guardianStudent.findFirst.mockResolvedValue({ id: LINK_ID });
      tx.$queryRaw.mockResolvedValue([{ ofAge: true }]);
      for (const dto of [reportDto(), { ...reportDto(), date: '2027-03-04', endDate: '2027-03-08' }]) {
        await expect(service.createAbsenceReport(dto as any, guardianUser())).rejects.toMatchObject({
          status: 403,
          response: { code: 'ABSENCE_PUPIL_IS_OF_AGE' },
        });
      }
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
    });

    it('forbids a student reporting for another student', async () => {
      const user = testUser({ role: Role.STUDENT, userId: GUARDIAN_ID });

      await expect(
        service.createAbsenceReport(reportDto() as any, user),
      ).rejects.toMatchObject({ message: 'Students may only report for themselves.', response: { code: 'FAMILY_STUDENT_ONLY_SELF' } });
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
    });

    it('lets an admin report for any student, via withRls only', async () => {
      arrangeStudent();
      const user = testUser();

      await service.createAbsenceReport(reportDto() as any, user);

      expect(tx.guardianStudent.findFirst).not.toHaveBeenCalled();
      // Tenancy: a per-user request must never run under a service or
      // system transaction.
      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(prisma.withServicePrincipal).not.toHaveBeenCalled();
      expect(prisma.withSystemTransaction).not.toHaveBeenCalled();
      expect(prisma.withVerifiedSubject).not.toHaveBeenCalled();
    });

    it('forbids roles outside guardian/student/admin', async () => {
      // The database says the same since 20261015140000:
      // absence_reports_student_insert asks for a STUDENT, so a teacher
      // writing through PostgREST cannot report about themselves either.
      await expect(
        service.createAbsenceReport(
          reportDto() as any,
          testUser({ role: Role.TEACHER }),
        ),
      ).rejects.toMatchObject({ message: 'This role cannot report absences.', response: { code: 'FAMILY_ROLE_CANNOT_REPORT' } });
    });

    it('404s when the student row does not exist', async () => {
      tx.user.findUnique.mockResolvedValue(null);

      await expect(
        service.createAbsenceReport(reportDto() as any, testUser()),
      ).rejects.toThrow('Student not found.');
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
    });

    it('403s an admin principal without userId before touching the database', async () => {
      // AuthenticatedUser.userId is optional in the type, but reportedById is
      // a required column. No such principal reaches this route today:
      // JwtStrategy reads userId from the Users row for every tenant role, and
      // SYSTEM_ADMIN, the one principal without a row, is not in its @Roles.
      // The service checks anyway, so the invariant does not rest on that list
      // staying as it is, and it fails before the transaction, not at the
      // insert.
      arrangeStudent();

      await expect(
        service.createAbsenceReport(
          reportDto() as any,
          testUser({ userId: undefined }),
        ),
      ).rejects.toThrow(
        new ForbiddenException('No user identity is associated with this account.'),
      );
      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
    });
  });

  describe('createAbsenceReport: lessons the register already holds as absent', () => {
    const lesson = (start: string, end: string) => ({
      calendarLesson: {
        date: new Date('2026-08-07T00:00:00.000Z'),
        startsAt: new Date(`2026-08-07T${start}:00.000Z`),
        endsAt: new Date(`2026-08-07T${end}:00.000Z`),
        school: { timezone: 'Europe/Stockholm' },
      },
    });
    const dto = (overrides: Record<string, string> = {}) => ({ studentId: STUDENT_ID, date: '2026-08-07', type: 'SICK', ...overrides });

    beforeEach(() => {
      arrangeStudentRow();
      tx.absenceReport.create.mockResolvedValue({ id: REPORT_ID, studentId: STUDENT_ID, date: new Date('2026-08-07T00:00:00.000Z') });
      // 08:00-09:00 and 13:00-14:00 in the school's clock (UTC+2 in August).
      tx.attendanceRecord.findMany.mockResolvedValue([lesson('06:00', '07:00'), lesson('11:00', '12:00')]);
    });

    it('tells the school how many, of the reported days, not cancelled, and logs the read of the pupil’s register', async () => {
      await expect(service.createAbsenceReport(dto() as any, testUser({ channel: 'WEB' }))).resolves.toMatchObject({ id: REPORT_ID, registeredAbsent: 2 });
      expect(tx.attendanceRecord.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { studentId: STUDENT_ID, status: 'ABSENT', calendarLesson: { schoolId: SCHOOL_ID, date: { in: [new Date('2026-08-07T00:00:00.000Z')] }, status: { not: 'CANCELLED' } } },
        }),
      );
      expect(recordedReads(tx)).toEqual([{ kind: 'ATTENDANCE', channel: 'WEB', ids: [STUDENT_ID] }]);
    });

    it('counts only the lessons within the report’s time, by the school’s clock', async () => {
      await expect(service.createAbsenceReport(dto({ startTime: '12:00', endTime: '15:00' }) as any, testUser())).resolves.toMatchObject({ registeredAbsent: 1 });
    });

    it('says none, and logs no read, where the register holds none', async () => {
      tx.attendanceRecord.findMany.mockResolvedValue([]);
      await expect(service.createAbsenceReport(dto() as any, testUser({ channel: 'WEB' }))).resolves.toMatchObject({ registeredAbsent: 0 });
      expect(recordedReads(tx)).toEqual([]);
    });

    it('logs the read where the register holds marks, though none is within the report’s time', async () => {
      await expect(service.createAbsenceReport(dto({ startTime: '18:00', endTime: '19:00' }) as any, testUser({ channel: 'WEB' }))).resolves.toMatchObject({ registeredAbsent: 0 });
      expect(recordedReads(tx)).toEqual([{ kind: 'ATTENDANCE', channel: 'WEB', ids: [STUDENT_ID] }]);
    });

    it('says nothing of the register to a pupil of age, and reads none of it', async () => {
      tx.$queryRaw.mockResolvedValue([{ ofAge: true }]);
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      jest.useFakeTimers({ now: new Date('2026-08-07T08:00:00.000Z') });
      const answer = await service.createAbsenceReport(dto() as any, testUser({ role: Role.STUDENT, userId: STUDENT_ID, schoolId: SCHOOL_ID }));
      expect(answer).not.toHaveProperty('registeredAbsent');
      expect(tx.attendanceRecord.findMany).not.toHaveBeenCalled();
    });

    it('says nothing of the register to a guardian, and reads none of it', async () => {
      tx.guardianStudent.findFirst.mockResolvedValue({ id: LINK_ID });
      const answer = await service.createAbsenceReport(dto() as any, guardianUser());
      expect(answer).not.toHaveProperty('registeredAbsent');
      expect(tx.attendanceRecord.findMany).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // removeAbsenceReport
  // -----------------------------------------------------------------------

  describe('removeAbsenceReport', () => {
    const arrangeReport = (overrides: Record<string, unknown> = {}) => {
      const row = {
        id: REPORT_ID,
        schoolId: SCHOOL_ID,
        studentId: STUDENT_ID,
        reportedById: GUARDIAN_ID,
        // NOW is 2026-08-07T08:00Z, 10:00 in Stockholm, so this is the school's today.
        date: new Date('2026-08-07T00:00:00.000Z'),
        type: 'SICK',
        grantedLeave: false,
        ...overrides,
      };
      // Found by its id only; any other id is a report RLS does not show.
      tx.absenceReport.findUnique.mockImplementation(({ where, select }: any) =>
        Promise.resolve(where?.id === REPORT_ID ? asSelected(row, select) : null),
      );
      tx.absenceReport.delete.mockResolvedValue({ id: REPORT_ID });
    };

    /** The report's school, found by its id, in the given zone. */
    const arrangeSchool = (timezone = 'Europe/Stockholm') =>
      tx.school.findUnique.mockImplementation(({ where, select }: any) =>
        Promise.resolve(
          where?.id === SCHOOL_ID ? asSelected({ id: SCHOOL_ID, timezone }, select) : null,
        ),
      );

    it('lets the reporter remove a report dated today (boundary: not past)', async () => {
      arrangeReport();
      const user = guardianUser();

      await expect(service.removeAbsenceReport(REPORT_ID, user)).resolves.toEqual(
        { id: REPORT_ID },
      );
      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.absenceReport.delete).toHaveBeenCalledWith({
        where: { id: REPORT_ID },
      });
    });

    it('lets an admin remove someone else’s report', async () => {
      arrangeReport({ date: new Date('2026-08-09T00:00:00.000Z') });

      await expect(
        service.removeAbsenceReport(REPORT_ID, testUser()),
      ).resolves.toEqual({ id: REPORT_ID });
    });

    it('lets the school, and no guardian, remove a report that names no reporter', async () => {
      arrangeReport({ reportedById: null });

      await expect(service.removeAbsenceReport(REPORT_ID, guardianUser())).rejects.toThrow('Only the reporter may remove this report.');
      expect(tx.absenceReport.delete).not.toHaveBeenCalled();
      await expect(service.removeAbsenceReport(REPORT_ID, testUser())).resolves.toEqual({ id: REPORT_ID });
    });

    it('forbids a non-admin who is not the reporter', async () => {
      arrangeReport();

      await expect(
        service.removeAbsenceReport(
          REPORT_ID,
          testUser({ role: Role.GUARDIAN, userId: 'someone-else' }),
        ),
      ).rejects.toThrow('Only the reporter may remove this report.');
      expect(tx.absenceReport.delete).not.toHaveBeenCalled();
    });

    /*
     * A pupil of age takes back what a guardian reported about them. The database says who is of age and whose the
     * reports are (app.leave_pupil_of_age, then app.current_pupil_guardian_reporter_ids), in that order.
     */
    const pupil = () => testUser({ role: Role.STUDENT, userId: STUDENT_ID, schoolId: SCHOOL_ID });
    const answersAs = (ofAge: boolean, guardians: string[]) =>
      tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) =>
        Promise.resolve(strings.join('?').includes('current_pupil_guardian_reporter_ids') ? [{ ids: guardians }] : [{ ofAge }]),
      );

    it.each([
      ['a guardian’s', GUARDIAN_ID],
      ['one whose reporter is removed', null],
    ])('lets a pupil of age remove %s report', async (_label, reportedById) => {
      arrangeReport({ reportedById });
      answersAs(true, [GUARDIAN_ID]);

      await expect(service.removeAbsenceReport(REPORT_ID, pupil())).resolves.toEqual({ id: REPORT_ID });
    });

    it.each([
      ['the school’s own', { reportedById: 'the-teacher' }, true],
      ['a granted leave, also one a guardian is named on', { grantedLeave: true }, true],
      ['a granted leave whose reporter is removed', { reportedById: null, grantedLeave: true }, true],
      ['a guardian’s, before the pupil is of age', {}, false],
      ['one with no reporter, before the pupil is of age', { reportedById: null }, false],
    ])('keeps a pupil from removing %s', async (_label, row, ofAge) => {
      arrangeReport(row);
      answersAs(ofAge, [GUARDIAN_ID]);

      await expect(service.removeAbsenceReport(REPORT_ID, pupil())).rejects.toMatchObject({ response: { code: 'ABSENCE_ONLY_REPORTER' } });
      expect(tx.absenceReport.delete).not.toHaveBeenCalled();
    });

    it('refuses to remove a past report even for an admin', async () => {
      arrangeReport({ date: new Date('2026-08-06T00:00:00.000Z') });

      await expect(
        service.removeAbsenceReport(REPORT_ID, testUser()),
      ).rejects.toThrow('Past absence reports cannot be removed.');
      expect(tx.absenceReport.delete).not.toHaveBeenCalled();
    });

    /*
     * The school's day, not UTC's. A report's date is a school-local day; at
     * 00:30 in Stockholm UTC is still on yesterday (22:30Z in summer time,
     * 23:30Z in winter time), and a cut-off taken from UTC let yesterday's
     * report be removed until 01:00 or 02:00. At 23:30 the two agree, and the
     * report dated today stays removable until the school's midnight.
     */
    describe.each([
      { at: '00:30 in summer time', now: '2026-08-06T22:30:00.000Z', today: '2026-08-07', yesterday: '2026-08-06' },
      { at: '00:30 in winter time', now: '2026-12-07T23:30:00.000Z', today: '2026-12-08', yesterday: '2026-12-07' },
      { at: '23:30 in summer time', now: '2026-08-07T21:30:00.000Z', today: '2026-08-07', yesterday: '2026-08-06' },
      { at: '23:30 in winter time', now: '2026-12-08T22:30:00.000Z', today: '2026-12-08', yesterday: '2026-12-07' },
    ])('at $at in Stockholm', ({ now, today, yesterday }) => {
      beforeEach(() => {
        jest.setSystemTime(new Date(now));
        arrangeSchool();
      });

      it('refuses yesterday’s report, whatever day UTC is on', async () => {
        arrangeReport({ date: new Date(`${yesterday}T00:00:00.000Z`) });

        await expect(
          service.removeAbsenceReport(REPORT_ID, guardianUser()),
        ).rejects.toThrow(new BadRequestException('Past absence reports cannot be removed.'));
        expect(tx.absenceReport.delete).not.toHaveBeenCalled();
      });

      it('lets the reporter remove today’s report', async () => {
        arrangeReport({ date: new Date(`${today}T00:00:00.000Z`) });

        await expect(
          service.removeAbsenceReport(REPORT_ID, guardianUser()),
        ).resolves.toEqual({ id: REPORT_ID });
        expect(tx.school.findUnique).toHaveBeenCalledWith({
          where: { id: SCHOOL_ID },
          select: { timezone: true },
        });
      });
    });

    it('takes the day from the report’s school, not from Stockholm', async () => {
      // 00:30 in Stockholm is still 22:30 the day before in Reykjavík, so a
      // school there removes the report Stockholm already calls yesterday.
      jest.setSystemTime(new Date('2026-08-06T22:30:00.000Z'));
      arrangeSchool('Atlantic/Reykjavik');
      arrangeReport({ date: new Date('2026-08-06T00:00:00.000Z') });

      await expect(
        service.removeAbsenceReport(REPORT_ID, guardianUser()),
      ).resolves.toEqual({ id: REPORT_ID });
    });

    it('404s on an unknown report', async () => {
      tx.absenceReport.findUnique.mockResolvedValue(null);

      await expect(
        service.removeAbsenceReport(REPORT_ID, testUser()),
      ).rejects.toThrow(new NotFoundException('Absence report not found.'));
    });
  });

  // -----------------------------------------------------------------------
  // createAbsenceReport for a day that has passed (A1b)
  // -----------------------------------------------------------------------

  describe('createAbsenceReport for a day that has passed', () => {
    const OTHER_SCHOOL_ID = '88888888-8888-4888-8888-888888888888';
    const on = (date: string, extra: Record<string, string> = {}) => ({ studentId: STUDENT_ID, date, type: 'SICK', ...extra });
    const pupil = () => testUser({ role: Role.STUDENT, userId: STUDENT_ID, schoolId: SCHOOL_ID });
    const passed = { status: 400, response: { code: 'ABSENCE_REPORT_PAST' } };
    /** The pupil's school's zone, and another one for any other school. */
    const arrangeZones = (pupils = 'Europe/Stockholm', others = 'Europe/Stockholm') =>
      tx.school.findUnique.mockImplementation(({ where }: any) => Promise.resolve({ timezone: where?.id === SCHOOL_ID ? pupils : others }));

    beforeEach(() => {
      arrangeStudentRow();
      arrangeZones();
      tx.guardianStudent.findFirst.mockResolvedValue({ id: LINK_ID });
      tx.absenceReport.create.mockResolvedValue({ id: REPORT_ID });
    });

    it('refuses a guardian and a pupil yesterday, writing nothing, and takes today', async () => {
      // The pupil of age reports for themselves; the guardian's pupil is not of age.
      const reports = (date: string, user: ReturnType<typeof testUser>) => {
        tx.$queryRaw.mockResolvedValue([{ ofAge: user.role === Role.STUDENT }]);
        return service.createAbsenceReport(on(date) as any, user);
      };
      for (const user of [guardianUser(), pupil()]) {
        await expect(reports('2026-08-06', user)).rejects.toMatchObject(passed);
      }
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
      for (const user of [guardianUser(), pupil()]) await reports('2026-08-07', user);
      expect(tx.absenceReport.create).toHaveBeenCalledTimes(2);
    });

    it('takes a day that has passed from the administrator', async () => {
      await service.createAbsenceReport(on('2026-02-02') as any, testUser());
      expect(tx.absenceReport.create).toHaveBeenCalledTimes(1);
      expect(tx.school.findUnique).not.toHaveBeenCalled();
    });

    it.each([
      { at: '00:30 in summer time', now: '2026-08-06T22:30:00.000Z', today: '2026-08-07', yesterday: '2026-08-06' },
      { at: '00:30 in winter time', now: '2026-12-07T23:30:00.000Z', today: '2026-12-08', yesterday: '2026-12-07' },
      { at: '23:30 in summer time', now: '2026-08-07T21:30:00.000Z', today: '2026-08-07', yesterday: '2026-08-06' },
      { at: '23:30 in winter time', now: '2026-12-08T22:30:00.000Z', today: '2026-12-08', yesterday: '2026-12-07' },
    ])('draws the line at the school’s midnight, at $at in Stockholm', async ({ now, today, yesterday }) => {
      jest.setSystemTime(new Date(now));
      await expect(service.createAbsenceReport(on(yesterday) as any, guardianUser())).rejects.toMatchObject(passed);
      await service.createAbsenceReport(on(today) as any, guardianUser());
      expect(tx.absenceReport.create).toHaveBeenCalledTimes(1);
    });

    it('takes the day of the pupil’s school, not of the school the guardian’s account is in', async () => {
      // 00:30 in Stockholm is still the day before in Reykjavík, where this pupil goes.
      jest.setSystemTime(new Date('2026-08-06T22:30:00.000Z'));
      arrangeZones('Atlantic/Reykjavik', 'Europe/Stockholm');
      await service.createAbsenceReport(on('2026-08-06') as any, testUser({ role: Role.GUARDIAN, userId: GUARDIAN_ID, schoolId: OTHER_SCHOOL_ID }));
      expect(tx.school.findUnique).toHaveBeenCalledWith({ where: { id: SCHOOL_ID }, select: { timezone: true } });
      expect(tx.absenceReport.create).toHaveBeenCalledTimes(1);
    });

    it('refuses the whole of a report of several days that begins before today: the year is not read and no row is written', async () => {
      await expect(service.createAbsenceReport(on('2026-08-06', { endDate: '2026-08-11' }) as any, guardianUser())).rejects.toMatchObject(passed);
      expect(tx.academicYear.findMany).not.toHaveBeenCalled();
      expect(tx.absenceReport.createManyAndReturn).not.toHaveBeenCalled();
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // createAbsenceReport for several days (A1)
  // -----------------------------------------------------------------------

  describe('createAbsenceReport for several days', () => {
    // Thursday 20 to Tuesday 25 August 2026: the 22nd and 23rd are a weekend.
    const several = (overrides: Partial<Record<string, string>> = {}) => ({ studentId: STUDENT_ID, date: '2026-08-20', endDate: '2026-08-25', type: 'SICK', ...overrides });
    const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
    const lov = (from: string, to: string, grades: [number | null, number | null] = [null, null]) => ({ startDate: at(from), endDate: at(to), minGradeLevel: grades[0], maxGradeLevel: grades[1] });

    beforeEach(() => {
      arrangeStudentRow();
      tx.guardianStudent.findFirst.mockResolvedValue({ id: LINK_ID });
      tx.academicYear.findMany.mockResolvedValue([{ startDate: at('2026-08-18'), endDate: at('2027-06-11') }]);
      tx.schoolBreak.findMany.mockResolvedValue([]);
      tx.studentEnrollment.findMany.mockResolvedValue([{ validFrom: at('2026-08-18'), validTo: null, gradeLevel: 4 }]);
      tx.absenceReport.findMany.mockResolvedValue([]);
      // In the other order than asked, as RETURNING promises none.
      tx.absenceReport.createManyAndReturn.mockImplementation(({ data }: { data: Array<{ studentId: string; date: Date }> }) =>
        Promise.resolve(data.map((row, index) => ({ id: `report-${index}`, studentId: row.studentId, date: row.date })).reverse()),
      );
    });

    const written = (): string[] => tx.absenceReport.createManyAndReturn.mock.calls[0]![0].data.map((row: { date: Date }) => row.date.toISOString().slice(0, 10));
    const code = (value: string) => ({ response: expect.objectContaining({ code: value }) });

    it('writes a whole day for each school day, and answers the first with the days', async () => {
      const answer = await service.createAbsenceReport(several({ note: 'Influensa' }) as any, guardianUser());

      expect(written()).toEqual(['2026-08-20', '2026-08-21', '2026-08-24', '2026-08-25']);
      expect(tx.absenceReport.createManyAndReturn.mock.calls[0]![0].data[0]).toEqual({
        schoolId: SCHOOL_ID, studentId: STUDENT_ID, reportedById: GUARDIAN_ID, date: at('2026-08-20'), type: 'SICK', note: 'Influensa',
      });
      expect(answer).toEqual({ id: 'report-0', studentId: STUDENT_ID, date: at('2026-08-20'), dates: ['2026-08-20', '2026-08-21', '2026-08-24', '2026-08-25'], alreadyReported: [] });
      expect(tx.absenceReport.create).not.toHaveBeenCalled();
    });

    it('leaves out a lov that covers the pupil’s årskurs, and not one for other årskurser', async () => {
      tx.schoolBreak.findMany.mockResolvedValue([lov('2026-08-20', '2026-08-20'), lov('2026-08-21', '2026-08-21', [7, 9]), lov('2026-08-24', '2026-08-24', [4, 6])]);

      await service.createAbsenceReport(several() as any, guardianUser());

      expect(written()).toEqual(['2026-08-21', '2026-08-25']);
    });

    it('takes five school days and refuses a sixth', async () => {
      await service.createAbsenceReport(several({ date: '2026-08-24', endDate: '2026-08-30' }) as any, guardianUser());
      expect(written()).toHaveLength(5);

      await expect(service.createAbsenceReport(several({ date: '2026-08-24', endDate: '2026-08-31' }) as any, guardianUser())).rejects.toMatchObject({
        response: { code: 'ABSENCE_REPORT_TOO_LONG', params: { max: 5 } },
      });
      expect(tx.absenceReport.createManyAndReturn).toHaveBeenCalledTimes(1);
    });

    it('counts the period’s school days against the limit, also those reported already', async () => {
      tx.absenceReport.findMany.mockResolvedValue([{ date: at('2026-08-24') }]);
      await expect(service.createAbsenceReport(several({ date: '2026-08-24', endDate: '2026-08-31' }) as any, guardianUser())).rejects.toMatchObject(code('ABSENCE_REPORT_TOO_LONG'));
      expect(tx.absenceReport.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('looks at 31 calendar days at most, and refuses a longer period before reading anything', async () => {
      tx.schoolBreak.findMany.mockResolvedValue([lov('2026-10-01', '2026-10-28')]);
      await service.createAbsenceReport(several({ date: '2026-09-30', endDate: '2026-10-30' }) as any, guardianUser());
      expect(written()).toEqual(['2026-09-30', '2026-10-29', '2026-10-30']);

      prisma.withRls.mockClear();
      await expect(service.createAbsenceReport(several({ date: '2026-09-30', endDate: '2026-10-31' }) as any, guardianUser())).rejects.toMatchObject(code('ABSENCE_REPORT_TOO_LONG'));
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it('refuses a period without a school day', async () => {
      await expect(service.createAbsenceReport(several({ date: '2026-08-22', endDate: '2026-08-23' }) as any, guardianUser())).rejects.toMatchObject(code('ABSENCE_REPORT_NO_SCHOOL_DAY'));
      expect(tx.absenceReport.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('leaves a day that already has a whole-day report, and names it', async () => {
      tx.absenceReport.findMany.mockResolvedValue([{ date: at('2026-08-21') }]);

      const answer = await service.createAbsenceReport(several() as any, guardianUser());

      expect(tx.absenceReport.findMany).toHaveBeenCalledWith({
        where: { studentId: STUDENT_ID, date: { in: ['2026-08-20', '2026-08-21', '2026-08-24', '2026-08-25'].map(at) }, startTime: null },
        select: { date: true },
      });
      expect(written()).toEqual(['2026-08-20', '2026-08-24', '2026-08-25']);
      expect(answer).toMatchObject({ alreadyReported: ['2026-08-21'] });
    });

    it('asks the register about every school day of the period for the school, those reported already among them', async () => {
      tx.absenceReport.findMany.mockResolvedValue([{ date: at('2026-08-21') }]);
      tx.attendanceRecord.findMany.mockResolvedValue([]);

      await service.createAbsenceReport(several() as any, testUser({ schoolId: SCHOOL_ID }));

      const [query] = tx.attendanceRecord.findMany.mock.calls[0] as [{ where: { calendarLesson: { date: { in: Date[] } } } }];
      expect(query.where.calendarLesson.date.in.map((date) => date.toISOString().slice(0, 10)).sort()).toEqual(['2026-08-20', '2026-08-21', '2026-08-24', '2026-08-25']);
    });

    it('refuses when every school day is reported already', async () => {
      tx.absenceReport.findMany.mockResolvedValue(['2026-08-20', '2026-08-21', '2026-08-24', '2026-08-25'].map((day) => ({ date: at(day) })));

      await expect(service.createAbsenceReport(several() as any, guardianUser())).rejects.toMatchObject(code('ABSENCE_ALREADY_REPORTED'));
      expect(tx.absenceReport.createManyAndReturn).not.toHaveBeenCalled();
    });

    it('refuses a part of a day over several, and an end before the start, without opening a transaction', async () => {
      await expect(service.createAbsenceReport(several({ startTime: '08:00', endTime: '10:00' }) as any, guardianUser())).rejects.toMatchObject({
        response: { code: 'REQUEST_NOT_VALID', params: { reason: 'PART_OF_DAY_IS_ONE_DATE' } },
      });
      await expect(service.createAbsenceReport(several({ endDate: '2026-08-19' }) as any, guardianUser())).rejects.toMatchObject({
        response: { code: 'REQUEST_NOT_VALID', params: { reason: 'ENDDATE_MUST_NOT_BE_BEFORE_DATE' } },
      });
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it('writes one row as before when the end is the date itself, lov or not', async () => {
      tx.absenceReport.create.mockResolvedValue({ id: REPORT_ID, studentId: STUDENT_ID, date: at('2026-08-22') });

      await service.createAbsenceReport(several({ date: '2026-08-22', endDate: '2026-08-22', startTime: '08:00', endTime: '10:00' }) as any, guardianUser());

      expect(tx.absenceReport.create).toHaveBeenCalledTimes(1);
      expect(tx.academicYear.findMany).not.toHaveBeenCalled();
    });

    it('is still refused to a guardian without a link', async () => {
      tx.guardianStudent.findFirst.mockResolvedValue(null);

      await expect(service.createAbsenceReport(several() as any, guardianUser())).rejects.toMatchObject(code('FAMILY_NOT_GUARDIAN'));
      expect(tx.academicYear.findMany).not.toHaveBeenCalled();
    });
  });
});
