import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { withManyNotices } from '../../test/utils/notice-mocks';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CoverService, emptyEffects, errorTag, NOTICE_LOCK_WAIT, NOTICES_BUDGET_MS, NOTICES_IN_THE_DECISION_BEFORE_MS, type CoverEffects } from './cover.service';

/**
 * g579, the review of "Beskeden vid vikariat försvinner aldrig tyst": the time the notices may take. A decision that has used most of its transaction's time leaves its notices to the
 * pieces after the commit (it must not time out for them), `afterCommit` starts no try after NOTICES_BUDGET_MS (200 lessons are 8 pieces of 3 tries of 15 s, and the person waits for all of
 * them), and the log says what failed (the code of the error, never its message).
 */
const SCHOOL_LESSON = (index: number) => `46464646-4646-4646-8646-${String(index).padStart(12, '0')}`;
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('CoverService: the time of the notices', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let notifications: { notifyUsers: jest.Mock; recipientsForLessons: jest.Mock; outboxMark: jest.Mock; outboxTruncate: jest.Mock; childrenToName: jest.Mock };
  let cover: CoverService;
  let pause: jest.SpyInstance;
  let logger: { warn: jest.SpyInstance; error: jest.SpyInstance };
  let clock: number;

  const effectsOf = (count: number): CoverEffects => ({
    ...emptyEffects(),
    lessonIds: Array.from({ length: count }, (_, index) => SCHOOL_LESSON(index)),
    classNotices: Array.from({ length: count }, (_, index) => ({ lessonId: SCHOOL_LESSON(index), type: 'LESSON_CANCELLED' as const, teacherIds: [A] })),
  });

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    const realtime = { notifyLessonChanged: jest.fn(), notifyLessonsChanged: jest.fn().mockResolvedValue(undefined), notifyCoverBoardChanged: jest.fn() };
    notifications = withManyNotices({ notifyUsers: jest.fn().mockResolvedValue(1), recipientsForLessons: jest.fn().mockResolvedValue(['pupil']), outboxMark: jest.fn().mockReturnValue(0), outboxTruncate: jest.fn(), childrenToName: jest.fn().mockResolvedValue(new Map()) });
    const calendar = new CalendarLessonsService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService);
    cover = new CoverService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService, calendar);
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    const lessonOf = (id: string) => ({ id, schoolId: 'school', status: 'SCHEDULED', startsAt: new Date(), subject: { name: 'Matematik' }, subjectId: 's', studentGroupId: 'g', extraGroups: [], participants: [], teachers: [], movesFrom: [] });
    tx.calendarLesson.findUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(lessonOf(where.id)));
    tx.calendarLesson.findMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve(where.id.in.map(lessonOf)));
    clock = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    pause = jest.spyOn(cover as unknown as { pause: (ms: number) => Promise<void> }, 'pause').mockImplementation(async () => {
      clock += 100_000; // a pause that takes longer than the whole budget, as the tries before it did
    });
    const inner = (cover as unknown as { logger: { warn: (m: string) => void; error: (m: string) => void } }).logger;
    logger = { warn: jest.spyOn(inner, 'warn').mockImplementation(() => undefined), error: jest.spyOn(inner, 'error').mockImplementation(() => undefined) };
  });
  afterEach(() => jest.restoreAllMocks());

  it('a decision that has spent more than its share of the transaction leaves its notices to the pieces after the commit, and one that has not writes them with it', async () => {
    const effects = effectsOf(3);
    tx.$queryRaw = jest.fn().mockResolvedValue([{ seconds: NOTICES_IN_THE_DECISION_BEFORE_MS / 1000 + 5 }]);
    await cover.tellWithin(tx as never, testUser(), effects);
    expect(effects.told).toBeUndefined();
    expect(notifications.notifyUsers).not.toHaveBeenCalled();

    tx.$queryRaw = jest.fn().mockResolvedValue([{ seconds: 5 }]);
    await cover.tellWithin(tx as never, testUser(), effects);
    expect(effects.told).toBe(true);
    expect(notifications.notifyUsers).toHaveBeenCalled();
  });

  it('the notices join the decision up to eighteen seconds into its transaction, and not a millisecond later', async () => {
    expect(NOTICES_IN_THE_DECISION_BEFORE_MS).toBe(18_000);
    const late = effectsOf(3);
    tx.$queryRaw = jest.fn().mockResolvedValue([{ seconds: 18.001 }]);
    await cover.tellWithin(tx as never, testUser(), late);
    expect(late.told).toBeUndefined();
    const inTime = effectsOf(3);
    tx.$queryRaw = jest.fn().mockResolvedValue([{ seconds: 18 }]);
    await cover.tellWithin(tx as never, testUser(), inTime);
    expect(inTime.told).toBe(true);
  });

  it('waits for a person’s row no longer than NOTICE_LOCK_WAIT: set inside the savepoint, and the transaction’s own setting put back before it is released', async () => {
    tx.$queryRaw = jest.fn().mockImplementation((strings: TemplateStringsArray) => Promise.resolve(strings.join('?').includes('lock_timeout') ? [{ previous: '30s' }] : [{ seconds: 1 }]));
    await cover.tellWithin(tx as never, testUser(), effectsOf(3));
    expect(NOTICE_LOCK_WAIT).toBe('5s');
    const raw = tx.$executeRaw as unknown as jest.Mock;
    const settings = raw.mock.calls
      .map((call, at) => ({ sql: (call[0] as TemplateStringsArray).join('?'), value: call[1] as string, at: raw.mock.invocationCallOrder[at]! }))
      .filter((statement) => statement.sql === "SELECT set_config('lock_timeout', ?, true)");
    expect(settings.map((statement) => statement.value)).toEqual(['5s', '30s']);
    const unsafe = tx.$executeRawUnsafe as unknown as jest.Mock;
    const orderOf = (prefix: string) => unsafe.mock.invocationCallOrder[unsafe.mock.calls.findIndex(([sql]) => String(sql).startsWith(prefix))]!;
    const notice = notifications.notifyUsers.mock.invocationCallOrder;
    expect(orderOf('SAVEPOINT cover_notices_')).toBeLessThan(settings[0]!.at);
    expect(settings[0]!.at).toBeLessThan(notice[0]!);
    expect(notice[notice.length - 1]!).toBeLessThan(settings[1]!.at);
    expect(settings[1]!.at).toBeLessThan(orderOf('RELEASE SAVEPOINT cover_notices_'));
  });

  it('afterCommit starts no try after the budget: the pieces that are left are not tried and are said as not written', async () => {
    notifications.notifyUsers.mockRejectedValue(new Error('down'));
    const answer = await cover.afterCommit(testUser(), effectsOf(60));
    // One try of the first piece, whose pause ran out the time: nothing more is tried.
    expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(answer.unnotified).toHaveLength(60);
    expect(NOTICES_BUDGET_MS).toBeLessThanOrEqual(120_000);
  });

  it('inside the budget every piece gets its three tries as before', async () => {
    pause.mockImplementation(async () => undefined);
    notifications.notifyUsers.mockRejectedValue(new Error('down'));
    const answer = await cover.afterCommit(testUser(), effectsOf(60));
    expect(notifications.notifyUsers).toHaveBeenCalledTimes(9);
    expect(answer.unnotified).toHaveLength(60);
  });

  it('the log says which error it was (the code, never the message) for a try inside the decision, for a try after it and for a piece that is lost', async () => {
    pause.mockImplementation(async () => undefined);
    const refusal = Object.assign(new Error('Unable to start a transaction for Anna Andersson'), { code: 'P2028' });
    notifications.notifyUsers.mockRejectedValue(refusal);
    await cover.tellWithin(tx as never, testUser(), effectsOf(2));
    await cover.afterCommit(testUser(), effectsOf(2));
    const lines = [...logger.warn.mock.calls, ...logger.error.mock.calls].map(([message]) => String(message));
    expect(lines.some((line) => line.startsWith('Cover notices could not be written with the decision') && line.includes('P2028'))).toBe(true);
    expect(lines.some((line) => line.startsWith('Cover notices: try 1 of 3 failed') && line.includes('P2028'))).toBe(true);
    expect(lines.some((line) => line.startsWith('Cover notices were not written') && line.includes('last=P2028'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/Anna|Andersson/);
  });

  it('names a raw refusal by the SQLSTATE the database gave (Prisma hands it back as P2010), then by Prisma\'s code, then by the class', () => {
    expect(errorTag({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: 'RL404' } } } })).toBe('RL404');
    expect(errorTag({ code: 'P2034' })).toBe('P2034');
    expect(errorTag(new TypeError('x'))).toBe('TypeError');
    expect(errorTag(undefined)).toBe('unknown');
  });
});
