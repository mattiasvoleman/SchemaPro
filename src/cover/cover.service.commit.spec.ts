import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { withManyNotices } from '../../test/utils/notice-mocks';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CoverService, emptyEffects, type CoverEffects } from './cover.service';

/**
 * g579, the review of "Beskeden vid vikariat försvinner aldrig tyst": (1) the teacher apps are told a lesson changed AFTER the commit (RealtimeService.notifyLessonsChanged is documented so, and the
 * apps write what they are sent into their offline cache): a decision that tells in its own transaction must not broadcast there; (2) a database error that something in a piece's transaction
 * swallowed leaves the transaction aborted, and the COMMIT of an aborted transaction is a silent ROLLBACK: the piece must not be taken for written.
 */
const LESSON = '44444444-4444-4444-8444-444444444444';
const LESSON_B = '45454545-4545-4545-8545-454545454545';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('CoverService: what happens before and at the commit of the notices', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let realtime: { notifyLessonChanged: jest.Mock; notifyLessonsChanged: jest.Mock; notifyCoverBoardChanged: jest.Mock };
  let notifications: { notifyUsers: jest.Mock; recipientsForLessons: jest.Mock; outboxMark: jest.Mock; outboxTruncate: jest.Mock; childrenToName: jest.Mock };
  let cover: CoverService;
  const effects = (): CoverEffects => ({
    ...emptyEffects(),
    lessonIds: [LESSON, LESSON_B],
    dates: ['2026-10-14'],
    classNotices: [LESSON, LESSON_B].map((lessonId) => ({ lessonId, type: 'LESSON_CANCELLED' as const, teacherIds: [A] })),
  });

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    realtime = { notifyLessonChanged: jest.fn(), notifyLessonsChanged: jest.fn().mockResolvedValue(undefined), notifyCoverBoardChanged: jest.fn() };
    notifications = withManyNotices({ notifyUsers: jest.fn().mockResolvedValue(1), recipientsForLessons: jest.fn().mockResolvedValue(['pupil']), outboxMark: jest.fn().mockReturnValue(0), outboxTruncate: jest.fn(), childrenToName: jest.fn().mockResolvedValue(new Map()) });
    const calendar = new CalendarLessonsService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService);
    cover = new CoverService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService, calendar);
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    const lessonOf = (id: string) => ({ id, schoolId: 'school', status: 'CANCELLED', startsAt: new Date(), subject: { name: 'Matematik' }, subjectId: 's', studentGroupId: 'g', extraGroups: [], participants: [], teachers: [], movesFrom: [] });
    tx.calendarLesson.findUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(lessonOf(where.id)));
    tx.calendarLesson.findMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve(where.id.in.map(lessonOf)));
    jest.spyOn(cover as unknown as { pause: (ms: number) => Promise<void> }, 'pause').mockResolvedValue(undefined);
  });

  it('a decision that tells the class in its own transaction does not broadcast the lessons there, and does after the commit, once, for all of them', async () => {
    const decided = effects();
    await cover.tellWithin(tx as never, testUser(), decided);
    expect(decided.told).toBe(true);
    expect(notifications.notifyUsers).toHaveBeenCalled();
    expect(realtime.notifyLessonsChanged).not.toHaveBeenCalled();

    await cover.afterCommit(testUser(), decided);
    expect(realtime.notifyLessonsChanged).toHaveBeenCalledTimes(1);
    expect(realtime.notifyLessonsChanged).toHaveBeenCalledWith(tx, [LESSON, LESSON_B]);
  });

  it('the pieces after the commit broadcast their lessons as before', async () => {
    await cover.afterCommit(testUser(), effects());
    expect(realtime.notifyLessonsChanged).toHaveBeenCalledWith(tx, [LESSON, LESSON_B]);
  });

  it('a piece whose transaction was left aborted by a swallowed error is not written: the statement after the notices refuses it, the piece is tried again and said if it never goes', async () => {
    const aborted = Object.assign(new Error('current transaction is aborted, commands ignored until end of transaction block'), { code: '25P02' });
    tx.$queryRaw = jest.fn(async (strings: { join?: (s: string) => string } | undefined) => {
      if (String(strings?.join?.('') ?? '').includes('clock_timestamp')) return [{ seconds: 0 }];
      throw aborted;
    });
    const answer = await cover.afterCommit(testUser(), effects());
    expect(answer.unnotified).toEqual([LESSON, LESSON_B]);
    expect(notifications.notifyUsers.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('inside the decision the same refusal takes the notices back to the savepoint and they are tried after the commit', async () => {
    const aborted = Object.assign(new Error('current transaction is aborted'), { code: '25P02' });
    let refused = 0;
    tx.$queryRaw = jest.fn(async (strings: { join?: (s: string) => string } | undefined) => {
      if (String(strings?.join?.('') ?? '').includes('clock_timestamp')) return [{ seconds: 0 }];
      refused += 1;
      if (refused === 1) throw aborted;
      return [{ '?column?': 1 }];
    });
    const decided = effects();
    await cover.tellWithin(tx as never, testUser(), decided);
    expect(decided.told).toBeUndefined();
    expect(notifications.outboxTruncate).toHaveBeenCalledTimes(1);
    await expect(cover.afterCommit(testUser(), decided)).resolves.toEqual({ unnotified: [] });
  });
});
