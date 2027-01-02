import { Role } from '../auth/enums/role.enum';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { withManyNotices } from '../../test/utils/notice-mocks';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import { CoverService, emptyEffects } from './cover.service';
import { ABSENCE_REPORTED_MAIL_BODY, ABSENCE_REPORTED_MAIL_SUBJECT, fieldsOf, periodOf, TeacherAbsencesService } from './teacher-absences.service';

const TZ = 'Europe/Stockholm';
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const ME = '66666666-6666-4666-8666-666666666666';
const OTHER = '77777777-7777-4777-8777-777777777777';
const REASON = '88888888-8888-4888-8888-888888888888';
const ABSENCE = '99999999-9999-4999-8999-999999999999';
const NOW = new Date('2026-10-14T05:00:00.000Z'); // 07:00 in Stockholm

const teacher = testUser({ role: Role.TEACHER, userId: ME });
const admin = testUser({ userId: ADMIN });

describe('absence periods', () => {
  it('whole days run from the school-local midnight of the first day to the one after the last', () => {
    expect(periodOf({ from: '2026-10-14', to: '2026-10-15', startTime: null, endTime: null }, TZ)).toEqual({
      startsAt: new Date('2026-10-13T22:00:00.000Z'),
      endsAt: new Date('2026-10-15T22:00:00.000Z'),
      wholeDays: true,
    });
  });

  it('part of a day: one date with both times, or a start on the first day and an end on the last', () => {
    expect(periodOf({ from: '2026-10-14', to: '2026-10-14', startTime: '10:00', endTime: '12:30' }, TZ)).toEqual({
      startsAt: new Date('2026-10-14T08:00:00.000Z'),
      endsAt: new Date('2026-10-14T10:30:00.000Z'),
      wholeDays: false,
    });
    expect(periodOf({ from: '2026-10-14', to: '2026-10-16', startTime: '13:00', endTime: null }, TZ).endsAt).toEqual(
      new Date('2026-10-16T22:00:00.000Z'),
    );
  });

  it('186 school-local days across the October change to winter time are accepted (186 days and an hour)', () => {
    const period = periodOf({ from: '2026-08-17', to: '2027-02-18', startTime: null, endTime: null }, TZ);
    const hours = (period.endsAt.getTime() - period.startsAt.getTime()) / 3_600_000;
    expect(hours).toBe(186 * 24 + 1);
  });

  it('refuses 187 days, a range backwards and an end before its start, naming the code', () => {
    const code = (input: Parameters<typeof periodOf>[0]) => {
      try {
        periodOf(input, TZ);
        return null;
      } catch (error) {
        return (error as { getResponse: () => { code: string } }).getResponse().code;
      }
    };
    expect(code({ from: '2026-08-17', to: '2027-02-19', startTime: null, endTime: null })).toBe('ABSENCE_RANGE');
    expect(code({ from: '2026-10-15', to: '2026-10-14', startTime: null, endTime: null })).toBe('ABSENCE_RANGE');
    expect(code({ from: '2026-10-14', to: '2026-10-14', startTime: '12:00', endTime: '11:00' })).toBe('ABSENCE_RANGE');
  });

  it('fieldsOf gives the form back from a stored period', () => {
    for (const input of [
      { from: '2026-10-14', to: '2026-10-15', startTime: null, endTime: null },
      { from: '2026-10-14', to: '2026-10-14', startTime: '10:00', endTime: '12:30' },
      { from: '2026-10-24', to: '2026-10-27', startTime: '13:00', endTime: '09:15' },
    ]) {
      expect(fieldsOf(periodOf(input, TZ), TZ)).toEqual(input);
    }
  });
});

describe('TeacherAbsencesService', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let notifications: { notifyUsers: jest.Mock; recipientsForLessons: jest.Mock; outboxMark: jest.Mock; outboxTruncate: jest.Mock };
  let realtime: { notifyCoverBoardChanged: jest.Mock; notifyLessonsChanged: jest.Mock; notifyLessonChanged: jest.Mock };
  let service: TeacherAbsencesService;
  let cover: CoverService;

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    notifications = withManyNotices({ notifyUsers: jest.fn().mockResolvedValue(1), recipientsForLessons: jest.fn().mockResolvedValue([]), outboxMark: jest.fn().mockReturnValue(0), outboxTruncate: jest.fn() });
    realtime = { notifyCoverBoardChanged: jest.fn(), notifyLessonsChanged: jest.fn(), notifyLessonChanged: jest.fn() };
    const calendar = new CalendarLessonsService(
      prisma as unknown as PrismaService,
      realtime as unknown as RealtimeService,
      notifications as unknown as NotificationsService,
    );
    cover = new CoverService(
      prisma as unknown as PrismaService,
      realtime as unknown as RealtimeService,
      notifications as unknown as NotificationsService,
      calendar,
    );
    jest.spyOn(cover, 'now').mockReturnValue(NOW);
    service = new TeacherAbsencesService(
      prisma as unknown as PrismaService,
      realtime as unknown as RealtimeService,
      notifications as unknown as NotificationsService,
      cover,
    );
    tx.school.findUnique.mockResolvedValue({ timezone: TZ });
    tx.user.findUnique.mockResolvedValue({ id: ME, role: 'TEACHER', isActive: true });
    tx.teacherAbsence.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve({ id: ABSENCE, status: 'ACTIVE', createdAt: NOW, ...data }),
    );
  });

  const code = async (promise: Promise<unknown>) => {
    const error = await promise.then(() => null, (e: unknown) => e);
    return (error as { getResponse?: () => { code?: string } } | null)?.getResponse?.().code ?? String(error);
  };

  describe('create', () => {
    it('an admin registers anybody’s, from up to 30 days back, the school’s categories ensured first', async () => {
      tx.teacherAbsenceReason.findUnique.mockResolvedValue({ archivedAt: null });
      const view = await service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14', reasonId: REASON }, admin);
      expect(view).toMatchObject({ userId: ME, wholeDays: true, reasonId: REASON, phase: 'ONGOING', selfReported: false });
      const ensure = (tx.$executeRaw.mock.calls[0]![0] as { sql: string }).sql;
      expect(ensure).toContain('ON CONFLICT ("schoolId", "builtin") WHERE "builtin" IS NOT NULL DO NOTHING');
      expect(await code(service.create({ userId: ME, from: '2026-09-13', to: '2026-09-14' }, admin))).toBe('ABSENCE_TOO_FAR_BACK');
      // A registration of somebody else's is no report of theirs: nobody is told.
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
      expect(realtime.notifyCoverBoardChanged).toHaveBeenCalledWith(SCHOOL, '2026-10-14', '2026-10-14');
    });

    it('an administrator who reports their own absence: the other administrators are told, never the one reporting', async () => {
      const OTHER_ADMIN = '77777777-7777-4777-8777-777777777777';
      tx.user.findUnique.mockImplementation((query: { select: Record<string, boolean> }) =>
        Promise.resolve(query.select.firstName ? { firstName: 'Rut', lastName: 'Berg' } : { id: ADMIN, role: 'SCHOOL_ADMIN', isActive: true }),
      );
      tx.user.findMany.mockResolvedValue([{ id: OTHER_ADMIN }]);
      await service.create({ userId: ADMIN, from: '2026-10-14', to: '2026-10-14' }, admin);
      expect(tx.user.findMany).toHaveBeenCalledWith({ where: { role: 'SCHOOL_ADMIN', isActive: true, id: { not: ADMIN } }, select: { id: true } });
      expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      expect(notifications.notifyUsers.mock.calls[0]![1]).toMatchObject({
        type: 'TEACHER_ABSENCE_REPORTED',
        userIds: [OTHER_ADMIN],
        meta: { userId: ADMIN, teacherName: 'Rut Berg' },
        email: { subject: ABSENCE_REPORTED_MAIL_SUBJECT, body: ABSENCE_REPORTED_MAIL_BODY },
      });
    });

    it('refuses an archived or unknown category', async () => {
      tx.teacherAbsenceReason.findUnique.mockResolvedValue({ archivedAt: NOW });
      expect(await code(service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14', reasonId: REASON }, admin))).toBe(
        'ABSENCE_REASON',
      );
    });

    it('refuses an inactive person, or somebody who is not staff', async () => {
      tx.user.findUnique.mockResolvedValue({ id: ME, role: 'STUDENT', isActive: true });
      expect(await code(service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14' }, admin))).toBe('ABSENCE_PERSON');
    });

    it('a teacher reports only their own, only when the school allows it, from today', async () => {
      expect(await code(service.create({ userId: OTHER, from: '2026-10-14', to: '2026-10-14' }, teacher))).toBe('ABSENCE_NOT_YOURS');
      tx.coverSettings.findUnique.mockResolvedValue({ teacherSelfReport: false });
      expect(await code(service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14' }, teacher))).toBe('ABSENCE_SELF_REPORT_OFF');
      tx.coverSettings.findUnique.mockResolvedValue({ teacherSelfReport: true });
      expect(await code(service.create({ userId: ME, from: '2026-10-13', to: '2026-10-14' }, teacher))).toBe('ABSENCE_TOO_FAR_BACK');
    });

    it('a whole day reported at 07:00 for today is accepted, and the admins are told the period, never the reason', async () => {
      tx.coverSettings.findUnique.mockResolvedValue({ teacherSelfReport: true });
      tx.teacherAbsenceReason.findUnique.mockResolvedValue({ archivedAt: null });
      tx.user.findMany.mockResolvedValue([{ id: ADMIN }]);
      const view = await service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14', reasonId: REASON }, teacher);
      expect(view.selfReported).toBe(true);
      tx.user.findUnique.mockImplementation((query: { select: Record<string, boolean> }) =>
        Promise.resolve(query.select.firstName ? { firstName: 'Karin', lastName: 'Ek' } : { id: ME, role: 'TEACHER', isActive: true }),
      );
      notifications.notifyUsers.mockClear();
      await service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14', reasonId: REASON }, teacher);
      // Who and when, so the admin need not open the register to know; never why.
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, {
        schoolId: SCHOOL,
        userIds: [ADMIN],
        type: 'TEACHER_ABSENCE_REPORTED',
        meta: {
          absenceId: ABSENCE,
          userId: ME,
          teacherName: 'Karin Ek',
          startsAt: '2026-10-13T22:00:00.000Z',
          endsAt: '2026-10-14T22:00:00.000Z',
          wholeDays: true,
        },
        // The mail (K6) says that a teacher reported an absence, never who, when or why.
        email: { subject: ABSENCE_REPORTED_MAIL_SUBJECT, body: ABSENCE_REPORTED_MAIL_BODY },
      });
      expect(JSON.stringify(notifications.notifyUsers.mock.calls)).not.toContain(REASON);
      const mail = `${ABSENCE_REPORTED_MAIL_SUBJECT} ${ABSENCE_REPORTED_MAIL_BODY}`;
      expect(mail).not.toMatch(/Karin|Ek\b|okt|2026/);
    });

    it('mails the administrators once for a teacher’s reports within ten minutes, withdrawn ones included, and writes every inbox notice', async () => {
      tx.coverSettings.findUnique.mockResolvedValue({ teacherSelfReport: true });
      tx.user.findMany.mockResolvedValue([{ id: ADMIN }]);
      tx.teacherAbsence.count.mockResolvedValue(0);
      await service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14' }, teacher);
      expect(notifications.notifyUsers.mock.calls[0]![1]).toHaveProperty('email');
      // The same teacher had reported (and may since have withdrawn) another within the ten minutes before: no second mail.
      notifications.notifyUsers.mockClear();
      tx.teacherAbsence.count.mockResolvedValue(1);
      await service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14' }, teacher);
      expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      expect(notifications.notifyUsers.mock.calls[0]![1]).toMatchObject({ type: 'TEACHER_ABSENCE_REPORTED', userIds: [ADMIN] });
      expect(notifications.notifyUsers.mock.calls[0]![1]).not.toHaveProperty('email');
      // The question asks about this teacher's other reports in the ten minutes before this one, and nobody else's.
      expect(tx.teacherAbsence.count).toHaveBeenLastCalledWith({
        where: { userId: ME, id: { not: ABSENCE }, createdAt: { gte: new Date(NOW.getTime() - 600_000), lte: NOW } },
      });
    });

    it('an overlap is a 409 naming the other period — never its reason — under the person’s lock', async () => {
      tx.teacherAbsence.findFirst.mockResolvedValue({
        id: 'other',
        startsAt: new Date('2026-10-13T22:00:00.000Z'),
        endsAt: new Date('2026-10-14T22:00:00.000Z'),
      });
      const error = await service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14' }, admin).catch((e: unknown) => e);
      const body = (error as { getResponse: () => Record<string, unknown> }).getResponse();
      expect(body).toMatchObject({ code: 'ABSENCE_OVERLAPS', params: { otherAbsenceId: 'other' } });
      expect(tx.teacherAbsence.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ select: { id: true, startsAt: true, endsAt: true } }),
      );
      const lock = tx.$executeRaw.mock.calls.map(([sql]) => (sql as { sql: string }).sql).find((sql) => sql.includes('cover-teacher'));
      expect(lock).toBeDefined();
      expect(tx.teacherAbsence.create).not.toHaveBeenCalled();
    });

    it('the EXCLUDE refusal (23P01), if the read raced it, is the same 409', async () => {
      const { Prisma } = jest.requireActual('@prisma/client');
      tx.teacherAbsence.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('x', { code: 'P2039', clientVersion: 'x', meta: { driverAdapterError: { cause: { originalCode: '23P01' } } } }),
      );
      expect(await code(service.create({ userId: ME, from: '2026-10-14', to: '2026-10-14' }, admin))).toBe('ABSENCE_OVERLAPS');
    });
  });

  describe('list', () => {
    it('current and coming by default, with each absence’s counts from the board’s own statement', async () => {
      tx.teacherAbsence.findMany.mockResolvedValue([
        {
          id: ABSENCE,
          userId: ME,
          startsAt: new Date('2026-10-13T22:00:00.000Z'),
          endsAt: new Date('2026-10-14T22:00:00.000Z'),
          wholeDays: true,
          reasonId: REASON,
          status: 'ACTIVE',
          createdByUserId: ADMIN,
          createdAt: NOW,
        },
      ]);
      tx.$queryRaw.mockResolvedValue([
        { absenceId: ABSENCE, absentTeacherId: ME, lessonId: 'l1', lessonStatus: 'SCHEDULED', decision: null, endsAt: new Date('2026-10-14T09:00:00Z'), startsAt: new Date('2026-10-14T08:00:00Z'), absenceStartsAt: new Date('2026-10-13T22:00:00Z'), absenceEndsAt: new Date('2026-10-14T22:00:00Z'), teachers: [], coveringSubstituteIds: [] },
        { absenceId: ABSENCE, absentTeacherId: ME, lessonId: 'l2', lessonStatus: 'CANCELLED', decision: null, endsAt: new Date('2026-10-14T11:00:00Z'), startsAt: new Date('2026-10-14T10:00:00Z'), absenceStartsAt: new Date('2026-10-13T22:00:00Z'), absenceEndsAt: new Date('2026-10-14T22:00:00Z'), teachers: [], coveringSubstituteIds: [] },
      ]);
      const [view] = await service.list({}, admin);
      expect(view).toMatchObject({ reasonId: REASON, phase: 'ONGOING', counts: { open: 1, cancelled: 1, covered: 0, handled: 0, passedOpen: 0 } });
      expect(tx.teacherAbsence.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { status: 'ACTIVE', endsAt: { gt: NOW } } }),
      );
      await service.list({ includeEnded: 'true', userId: ME, from: '2026-10-01', to: '2026-10-31' }, admin);
      expect(tx.teacherAbsence.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            userId: ME,
            endsAt: { gt: new Date('2026-09-30T22:00:00.000Z') },
            startsAt: { lt: new Date('2026-10-31T23:00:00.000Z') },
          },
        }),
      );
    });
  });

  describe('end, update and withdraw', () => {
    const current = (overrides: Record<string, unknown> = {}) => ({
      id: ABSENCE,
      userId: ME,
      startsAt: new Date('2026-10-13T22:00:00.000Z'),
      endsAt: new Date('2026-10-16T22:00:00.000Z'),
      wholeDays: true,
      reasonId: REASON,
      status: 'ACTIVE',
      createdByUserId: ME,
      createdAt: new Date('2026-10-14T04:30:00.000Z'),
      ...overrides,
    });
    beforeEach(() => {
      tx.teacherAbsence.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...current(), ...data }),
      );
      tx.coverSettings.findUnique.mockResolvedValue({ teacherSelfReport: true });
    });

    it('an admin may end it in the past but not before it started; never later than it was', async () => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      const ended = await service.end(ABSENCE, { at: '2026-10-14T03:00:00Z' }, admin);
      expect(ended.endsAt).toBe('2026-10-14T03:00:00.000Z');
      expect(await code(service.end(ABSENCE, { at: '2026-10-13T21:00:00Z' }, admin))).toBe('ABSENCE_END');
      expect(await code(service.end(ABSENCE, { at: '2026-10-20T00:00:00Z' }, admin))).toBe('ABSENCE_END');
    });

    it('a teacher’s end is never before now', async () => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      const ended = await service.end(ABSENCE, { at: '2026-10-14T00:00:00Z' }, teacher);
      expect(new Date(ended.endsAt).getTime()).toBeGreaterThan(NOW.getTime());
    });

    it('decisions on lessons still ahead outside the new period: 409 listing them, or undone when asked', async () => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      tx.teacherAbsenceCover.findMany.mockResolvedValue([{ calendarLessonId: 'l-ahead', decision: 'SUPERVISED_STUDY' }]);
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: 'l-ahead', startsAt: new Date('2026-10-16T08:00:00Z'), endsAt: new Date('2026-10-16T09:00:00Z') },
      ]);
      const error = await service.end(ABSENCE, { at: '2026-10-15T00:00:00Z' }, admin).catch((e: unknown) => e);
      expect((error as { getResponse: () => unknown }).getResponse()).toMatchObject({
        code: 'ABSENCE_HAS_DECISIONS',
        params: { count: 1, lessonId: 'l-ahead', decision: 'SUPERVISED_STUDY' },
      });
      expect(tx.teacherAbsence.update).not.toHaveBeenCalled();
    });

    it('a withdrawal with a decision on a held lesson is refused outright', async () => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      tx.teacherAbsenceCover.findMany.mockResolvedValue([{ calendarLessonId: 'l-held', decision: 'SUBSTITUTE' }]);
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: 'l-held', startsAt: new Date('2026-10-14T03:00:00Z'), endsAt: new Date('2026-10-14T04:00:00Z') },
      ]);
      expect(await code(service.withdraw(ABSENCE, true, admin))).toBe('ABSENCE_HAS_HELD_DECISIONS');
    });

    // restoringOf (the review of #743): an undo may put a co-teacher back, so their per-person lock is taken with the absent person's, in one id order, before the lesson locks, as the writers of
    // decisions take theirs (lockAbsent). Here the co-teacher's id sorts before the absent person's, the order in which taking them after the lessons deadlocked.
    it.each([
      ['withdraw', () => service.withdraw(ABSENCE, true, admin)],
      ['end', () => service.end(ABSENCE, { at: '2026-10-15T00:00:00Z', undoDecisions: true }, admin)],
      ['update', () => service.update(ABSENCE, { to: '2026-10-15', undoDecisionsOutside: true }, admin)],
    ] as const)('%s with undo takes the locks of the absent and of everyone it puts back, in id order, before the lessons', async (_name, run) => {
      const LOW = '11111111-1111-4111-8111-111111111111';
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      tx.teacherAbsenceCover.findMany.mockResolvedValue([
        { id: 'd-1', absenceId: ABSENCE, calendarLessonId: 'l-ahead', absentTeacherId: ME, removedTeachers: [{ teacherId: ME, role: 'LEAD' }, { teacherId: LOW, role: 'ASSISTANT' }], decision: 'SUBSTITUTE', substituteId: null, previousNote: null, decidedAt: NOW },
      ]);
      tx.calendarLesson.findMany.mockResolvedValue([{ id: 'l-ahead', startsAt: new Date('2026-10-16T08:00:00Z'), endsAt: new Date('2026-10-16T09:00:00Z') }]);
      tx.$executeRaw.mockClear();
      // What the undo writes is the cover service's; the mock has no lesson for it, and only the order of the locks is asked here.
      await run().catch(() => undefined);
      const sent = tx.$executeRaw.mock.calls.map(([statement]) => statement as { sql: string; values: unknown[] });
      const lesson = sent.findIndex((statement) => statement.sql.includes('FOR UPDATE'));
      expect(lesson).toBeGreaterThan(0);
      const before = sent.slice(0, lesson);
      expect(before.every((statement) => statement.sql.includes('cover-teacher'))).toBe(true);
      expect(before.map((statement) => statement.values[0])).toEqual([LOW, ME]);
      // After the lessons' rows, whoever an undo could put back as the rows now say, and only then the days it could reinstate on, all at once (day-lock.ts): no teacher's lock is first
      // taken after a day's.
      expect(sent.slice(lesson + 1, lesson + 3).map((statement) => statement.values[0])).toEqual([LOW, ME]);
      expect(sent[lesson + 3]!.sql).toContain("'day-move:'");
      expect(sent[lesson + 3]!.values).toEqual([['l-ahead']]);
    });

    it.each([
      ['withdraw', () => service.withdraw(ABSENCE, true, admin)],
      ['end', () => service.end(ABSENCE, { at: '2026-10-15T00:00:00Z', undoDecisions: true }, admin)],
      ['update', () => service.update(ABSENCE, { to: '2026-10-15', undoDecisionsOutside: true }, admin)],
    ] as const)('%s with undo says which days did not simply come back: another\'s, nobody\'s, and a teacher with two lessons', async (_name, run) => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      tx.teacherAbsenceCover.findMany.mockResolvedValue([
        { id: 'd-1', absenceId: ABSENCE, calendarLessonId: 'l-ahead', absentTeacherId: ME, removedTeachers: [{ teacherId: ME, role: 'LEAD' }], decision: 'SUBSTITUTE', substituteId: null, previousNote: null, decidedAt: NOW },
      ]);
      tx.calendarLesson.findMany.mockResolvedValue([{ id: 'l-ahead', startsAt: new Date('2026-10-16T08:00:00Z'), endsAt: new Date('2026-10-16T09:00:00Z') }]);
      const doubled = { lessonId: 'l-ahead', teacherId: REASON };
      jest.spyOn(cover, 'undoInTransaction').mockResolvedValue({
        ...emptyEffects(),
        reassigned: ['l-ahead', 'l-ahead'],
        untaught: ['l-nobody'],
        doubleBooked: [doubled, { ...doubled }],
      });
      await expect(run()).resolves.toMatchObject({ reassigned: ['l-ahead'], untaught: ['l-nobody'], doubleBooked: [doubled] });
    });

    it.each([
      ['withdraw', () => service.withdraw(ABSENCE, true, admin)],
      ['end', () => service.end(ABSENCE, { at: '2026-10-15T00:00:00Z', undoDecisions: true }, admin)],
      ['update', () => service.update(ABSENCE, { to: '2026-10-15', undoDecisionsOutside: true }, admin)],
    ] as const)('%s with undo says whom it put back who is at another school then', async (_name, run) => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      tx.teacherAbsenceCover.findMany.mockResolvedValue([{ calendarLessonId: 'l-ahead', decision: 'SUBSTITUTE' }]);
      tx.calendarLesson.findMany.mockResolvedValue([{ id: 'l-ahead', startsAt: new Date('2026-10-16T08:00:00Z'), endsAt: new Date('2026-10-16T09:00:00Z') }]);
      jest.spyOn(cover, 'undoInTransaction').mockResolvedValue({
        ...emptyEffects(),
        restored: [{ teacherId: ME, date: '2026-10-16', startsAt: new Date('2026-10-16T08:00:00Z'), endsAt: new Date('2026-10-16T09:00:00Z') }],
      });
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: ME }]);
      tx.$queryRaw.mockImplementation((statement: unknown) =>
        Promise.resolve(
          ((statement as { strings?: string[] }).strings ?? []).join('?').includes('app.shared_teacher_day(d)')
            ? [{ date: '2026-10-16', teacher_id: ME, school: 'Skola h', start_time: new Date('1970-01-01T10:00:00.000Z'), end_time: new Date('1970-01-01T11:00:00.000Z'), travel_minutes: null }]
            : [],
        ),
      );
      await expect(run()).resolves.toMatchObject({ restoredElsewhere: { schools: 'Skola h', times: 1, first: '2026-10-16T08:00:00.000Z', timezone: TZ } });
    });

    it('ended backwards: the lesson that has been is neither undone nor asked about at the other school', async () => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current({ startsAt: new Date('2026-09-30T22:00:00.000Z') }));
      tx.teacherAbsenceCover.findMany.mockResolvedValue([
        { calendarLessonId: 'l-passed', decision: 'SUBSTITUTE' },
        { calendarLessonId: 'l-ahead', decision: 'SUBSTITUTE' },
      ]);
      const times: Record<string, [string, string]> = { 'l-passed': ['2026-10-05T08:00:00Z', '2026-10-05T09:00:00Z'], 'l-ahead': ['2026-10-16T08:00:00Z', '2026-10-16T09:00:00Z'] };
      tx.calendarLesson.findMany.mockResolvedValue(Object.entries(times).map(([id, [from, to]]) => ({ id, startsAt: new Date(from), endsAt: new Date(to) })));
      const undo = jest.spyOn(cover, 'undoInTransaction').mockImplementation((_tx, { lessonId }) =>
        Promise.resolve({ ...emptyEffects(), restored: [{ teacherId: ME, date: times[lessonId]![0].slice(0, 10), startsAt: new Date(times[lessonId]![0]), endsAt: new Date(times[lessonId]![1]) }] }),
      );
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: ME }]);
      await service.end(ABSENCE, { at: '2026-10-02T00:00:00Z', undoDecisions: true }, admin);
      expect(undo.mock.calls.map(([, pair]) => pair.lessonId)).toEqual(['l-ahead']);
      const asked = tx.$queryRaw.mock.calls.map(([statement]) => statement as { strings?: string[]; values: unknown[] }).filter((statement) => statement.strings?.join('?').includes('app.shared_teacher_day(d)'));
      expect(asked.map((statement) => statement.values)).toEqual([[['2026-10-16']]]);
    });

    describe('a rastvaktspass decided on (Rastvakt i vardagen)', () => {
      const pass = (overrides: Record<string, unknown> = {}) => ({
        id: 'cov-1',
        shiftId: 'shift',
        date: new Date('2026-10-16T00:00:00Z'),
        areaId: 'area',
        startsAt: new Date('2026-10-16T08:00:00Z'),
        endsAt: new Date('2026-10-16T08:20:00Z'),
        absenceId: ABSENCE,
        absentTeacherId: ME,
        decision: 'SUBSTITUTE',
        substituteId: OTHER,
        decidedAt: NOW,
        ...overrides,
      });

      it('outside the new period and still ahead: counted in the 409, or undone when asked and its vikarie told', async () => {
        tx.teacherAbsence.findUnique.mockResolvedValue(current());
        tx.supervisionCover.findMany.mockResolvedValue([pass()]);
        const error = await service.end(ABSENCE, { at: '2026-10-15T00:00:00Z' }, admin).catch((e: unknown) => e);
        expect((error as { getResponse: () => unknown }).getResponse()).toMatchObject({
          code: 'ABSENCE_HAS_DECISIONS',
          params: { count: 1, lessons: 0, passes: 1, date: '2026-10-16', decision: 'SUBSTITUTE' },
        });
        // With a lesson beside it, the lesson is named and both are counted.
        tx.teacherAbsenceCover.findMany.mockResolvedValue([{ calendarLessonId: 'l-ahead', decision: 'SUPERVISED_STUDY' }]);
        tx.calendarLesson.findMany.mockResolvedValue([
          { id: 'l-ahead', startsAt: new Date('2026-10-16T09:00:00Z'), endsAt: new Date('2026-10-16T10:00:00Z') },
        ]);
        const both = await service.end(ABSENCE, { at: '2026-10-15T00:00:00Z' }, admin).catch((e: unknown) => e);
        expect((both as { getResponse: () => unknown }).getResponse()).toMatchObject({
          params: { count: 2, lessons: 1, passes: 1, lessonId: 'l-ahead' },
        });
        expect(tx.teacherAbsence.update).not.toHaveBeenCalled();

        tx.teacherAbsenceCover.findMany.mockResolvedValue([]);
        await service.end(ABSENCE, { at: '2026-10-15T00:00:00Z', undoDecisions: true }, admin);
        expect(tx.supervisionCover.delete).toHaveBeenCalledWith({ where: { id: 'cov-1' } });
        expect(notifications.notifyUsers).toHaveBeenCalledWith(
          tx,
          expect.objectContaining({ userIds: [OTHER], type: 'SUPERVISION_COVER_WITHDRAWN' }),
        );
      });

      it('inside the new period it stays; a pass already lived refuses a withdrawal outright', async () => {
        tx.teacherAbsence.findUnique.mockResolvedValue(current());
        tx.supervisionCover.findMany.mockResolvedValue([pass()]);
        await service.end(ABSENCE, { at: '2026-10-16T12:00:00Z' }, admin);
        expect(tx.supervisionCover.delete).not.toHaveBeenCalled();
        tx.supervisionCover.findMany.mockResolvedValue([
          pass({ date: new Date('2026-10-14T00:00:00Z'), startsAt: new Date('2026-10-14T03:00:00Z'), endsAt: new Date('2026-10-14T03:20:00Z') }),
        ]);
        expect(await code(service.withdraw(ABSENCE, true, admin))).toBe('ABSENCE_HAS_HELD_DECISIONS');
      });

      it('keeps a teacher from withdrawing within the hour once a pass is decided on', async () => {
        tx.teacherAbsence.findUnique.mockResolvedValue(current());
        tx.supervisionCover.count.mockResolvedValue(1);
        expect(await code(service.withdraw(ABSENCE, false, teacher))).toBe('ABSENCE_WITHDRAW_TOO_LATE');
      });
    });

    it('says in its answer which lessons it could not tell when the notices of the decisions it undid are not written, and tells them in its own transaction first (g1 of the time-limit review)', async () => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      tx.teacherAbsenceCover.findMany.mockResolvedValue([]);
      const within = jest.spyOn(cover, 'tellWithin');
      const after = jest.spyOn(cover, 'afterCommit').mockResolvedValue({ unnotified: [] });
      await expect(service.withdraw(ABSENCE, false, teacher)).resolves.not.toHaveProperty('unnotified');
      expect(within).toHaveBeenCalledTimes(1);
      expect(within.mock.invocationCallOrder[0]!).toBeLessThan(after.mock.invocationCallOrder[0]!);
      after.mockResolvedValue({ unnotified: ['l-1', 'l-2'] });
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      await expect(service.withdraw(ABSENCE, false, teacher)).resolves.toMatchObject({ status: 'WITHDRAWN', unnotified: ['l-1', 'l-2'] });
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      await expect(service.end(ABSENCE, { at: '2026-10-15T00:00:00Z' }, admin)).resolves.toMatchObject({ unnotified: ['l-1', 'l-2'] });
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      await expect(service.update(ABSENCE, { to: '2026-10-20' }, admin)).resolves.toMatchObject({ unnotified: ['l-1', 'l-2'] });
    });

    it('a teacher withdraws within the hour when nothing is decided, and not after it has started otherwise', async () => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      tx.teacherAbsenceCover.findMany.mockResolvedValue([]);
      const withdrawn = await service.withdraw(ABSENCE, false, teacher);
      expect(withdrawn.status).toBe('WITHDRAWN');
      expect(tx.teacherAbsence.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'WITHDRAWN', withdrawnAt: NOW, withdrawnByUserId: ME } }),
      );
      tx.teacherAbsence.findUnique.mockResolvedValue(current({ createdAt: new Date('2026-10-14T03:00:00.000Z') }));
      expect(await code(service.withdraw(ABSENCE, false, teacher))).toBe('ABSENCE_WITHDRAW_TOO_LATE');
    });

    it('an admin edit moves the period, keeps the reason unless told, and refuses a withdrawn absence', async () => {
      tx.teacherAbsence.findUnique.mockResolvedValue(current());
      tx.teacherAbsenceCover.findMany.mockResolvedValue([]);
      await service.update(ABSENCE, { to: '2026-10-15' }, admin);
      expect(tx.teacherAbsence.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-15T22:00:00.000Z'), wholeDays: true },
        }),
      );
      tx.teacherAbsence.findUnique.mockResolvedValue(current({ status: 'WITHDRAWN' }));
      expect(await code(service.update(ABSENCE, { to: '2026-10-15' }, admin))).toBe('ABSENCE_WITHDRAWN');
    });
  });
});
