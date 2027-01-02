import { Role } from '../auth/enums/role.enum';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { withManyNotices } from '../../test/utils/notice-mocks';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CoverService } from './cover.service';
import { TeacherAbsencesService } from './teacher-absences.service';

/**
 * g579, the review of "Beskeden vid vikariat försvinner aldrig tyst" (mutant m35): the three changes of an absence (update, end, withdraw) each tell the notices of the decisions they undo IN their own
 * transaction before the commit, and say `unnotified` when a piece after it could not be written. The PR's own spec checked it for `withdraw` only: an `update` or an `end` that left it out passed.
 */
const SCHOOL_TZ = 'Europe/Stockholm';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const ME = '66666666-6666-4666-8666-666666666666';
const REASON = '88888888-8888-4888-8888-888888888888';
const ABSENCE = '99999999-9999-4999-8999-999999999999';
const NOW = new Date('2026-10-14T05:00:00.000Z');
const admin = testUser({ userId: ADMIN });
const teacher = testUser({ role: Role.TEACHER, userId: ME });

describe('TeacherAbsencesService: the notices of the decisions an absence undoes', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let service: TeacherAbsencesService;
  let cover: CoverService;

  const current = () => ({
    id: ABSENCE,
    userId: ME,
    startsAt: new Date('2026-10-13T22:00:00.000Z'),
    endsAt: new Date('2026-10-16T22:00:00.000Z'),
    wholeDays: true,
    reasonId: REASON,
    status: 'ACTIVE',
    createdByUserId: ME,
    createdAt: new Date('2026-10-14T04:30:00.000Z'),
  });

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    // A variable of its own: written straight into the call, the mocks the helper does not ask for are refused by the typecheck.
    const told = { notifyUsers: jest.fn().mockResolvedValue(1), recipientsForLessons: jest.fn().mockResolvedValue([]), outboxMark: jest.fn().mockReturnValue(0), outboxTruncate: jest.fn() };
    const notifications = withManyNotices(told);
    const realtime = { notifyCoverBoardChanged: jest.fn(), notifyLessonsChanged: jest.fn(), notifyLessonChanged: jest.fn() };
    const calendar = new CalendarLessonsService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService);
    cover = new CoverService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService, calendar);
    jest.spyOn(cover, 'now').mockReturnValue(NOW);
    service = new TeacherAbsencesService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService, cover);
    tx.school.findUnique.mockResolvedValue({ timezone: SCHOOL_TZ });
    tx.teacherAbsence.findUnique.mockResolvedValue(current());
    tx.teacherAbsenceCover.findMany.mockResolvedValue([]);
    tx.coverSettings.findUnique.mockResolvedValue({ teacherSelfReport: true });
    tx.teacherAbsence.update.mockImplementation(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...current(), ...data }));
  });

  const calls = [
    ['update', () => service.update(ABSENCE, { to: '2026-10-20' }, admin)],
    ['end', () => service.end(ABSENCE, { at: '2026-10-15T00:00:00Z' }, admin)],
    ['withdraw', () => service.withdraw(ABSENCE, false, teacher)],
  ] as const;

  it.each(calls)('%s tells the notices in its own transaction before the commit, and after the commit says what could not be written', async (_name, run) => {
    const within = jest.spyOn(cover, 'tellWithin');
    const after = jest.spyOn(cover, 'afterCommit').mockResolvedValue({ unnotified: ['l-1'] });
    await expect(run()).resolves.toMatchObject({ unnotified: ['l-1'] });
    expect(within).toHaveBeenCalledTimes(1);
    expect(within.mock.invocationCallOrder[0]!).toBeLessThan(after.mock.invocationCallOrder[0]!);
    // The transaction the notices are told in is the one the absence was written in.
    expect(within.mock.calls[0]![0]).toBe(tx);
  });
});
