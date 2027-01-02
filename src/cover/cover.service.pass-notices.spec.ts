import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { withManyNotices } from '../../test/utils/notice-mocks';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CoverService, emptyEffects, piecesOf } from './cover.service';

/**
 * The vikarier of a rastvaktspass are told by the same machinery as a lesson's notices (g579, the review of "Beskeden vid vikariat försvinner aldrig tyst"): tried three times under one key,
 * written in the decision's own transaction when the effects go there, and said in the answer when they could not be written. Before, they went in a transaction of their own after the
 * commit, tried once and with no key, and a failure was a line in the log (the PR body says they went through the pieces; they did not).
 */
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const LESSON = '44444444-4444-4444-8444-444444444444';
const SUBSTITUTE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const START = new Date('2026-10-14T08:00:00.000Z');
const END = new Date('2026-10-14T09:00:00.000Z');

describe('CoverService: the notices of a rastvaktspass', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let notifications: { notifyUsers: jest.Mock; recipientsForLessons: jest.Mock; outboxMark: jest.Mock; outboxTruncate: jest.Mock };
  let cover: CoverService;
  const pass = (kind: 'COVER' | 'WITHDRAWN', shiftId: string) => ({ kind, userId: SUBSTITUTE, shiftId, date: '2026-10-14', areaId: 'area-1', startsAt: START, endsAt: END });

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    const realtime = { notifyLessonChanged: jest.fn(), notifyLessonsChanged: jest.fn().mockResolvedValue(undefined), notifyCoverBoardChanged: jest.fn() };
    notifications = withManyNotices({ notifyUsers: jest.fn().mockResolvedValue(1), recipientsForLessons: jest.fn().mockResolvedValue([]), outboxMark: jest.fn().mockReturnValue(0), outboxTruncate: jest.fn() });
    const calendar = new CalendarLessonsService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService);
    cover = new CoverService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService, calendar);
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    tx.supervisionArea.findMany.mockResolvedValue([{ id: 'area-1', name: 'Gården' }]);
    jest.spyOn(cover as unknown as { pause: (ms: number) => Promise<void> }, 'pause').mockResolvedValue(undefined);
  });

  it('are tried three times under one key, and a pass that is never written is said in the answer by its shift', async () => {
    notifications.notifyUsers.mockRejectedValue(new Error('down'));
    const report = await cover.afterCommit(testUser(), { ...emptyEffects(), passNotices: [pass('COVER', 'shift-1')] });
    expect(notifications.notifyUsers).toHaveBeenCalledTimes(3);
    expect(report).toEqual({ unnotified: ['shift-1'] });
    const keys = notifications.notifyUsers.mock.calls.map(([, options]) => options.idempotencyKey as string | undefined);
    expect(keys[0]).toEqual(expect.any(String));
    expect(new Set(keys).size).toBe(1);
  });

  it('a try that fails once is tried again and nothing is said as lost', async () => {
    notifications.notifyUsers.mockRejectedValueOnce(new Error('down'));
    await expect(cover.afterCommit(testUser(), { ...emptyEffects(), passNotices: [pass('COVER', 'shift-1')] })).resolves.toEqual({ unnotified: [] });
    expect(notifications.notifyUsers).toHaveBeenCalledTimes(2);
    expect(notifications.notifyUsers).toHaveBeenLastCalledWith(tx, expect.objectContaining({ type: 'SUPERVISION_COVER', userIds: [SUBSTITUTE] }));
  });

  it('two passes of one person are two notices: the key names the shift, the day and the kind, so that they are not one id', async () => {
    await cover.afterCommit(testUser(), { ...emptyEffects(), passNotices: [pass('COVER', 'shift-1'), pass('COVER', 'shift-2'), pass('WITHDRAWN', 'shift-3')] });
    const keys = notifications.notifyUsers.mock.calls.map(([, options]) => options.idempotencyKey as string);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });

  it('go with the first piece only, so that a decision of many lessons tells a pass once', () => {
    const lessons = Array.from({ length: 60 }, (_, index) => `L${index}`);
    const pieces = piecesOf({ ...emptyEffects(), lessonIds: lessons, passNotices: [pass('COVER', 'shift-1')] });
    expect(pieces.map((piece) => piece.passNotices.length)).toEqual([1, 0, 0]);
  });

  it('are written in the decision\'s own transaction when the effects go there, and not again after the commit', async () => {
    const effects = { ...emptyEffects(), lessonIds: [LESSON], passNotices: [pass('WITHDRAWN', 'shift-1')] };
    await cover.tellWithin(tx as never, testUser(), effects);
    expect(effects.told).toBe(true);
    expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ type: 'SUPERVISION_COVER_WITHDRAWN' }));
    notifications.notifyUsers.mockClear();
    await expect(cover.afterCommit(testUser(), effects)).resolves.toEqual({ unnotified: [] });
    expect(notifications.notifyUsers).not.toHaveBeenCalled();
  });
});
