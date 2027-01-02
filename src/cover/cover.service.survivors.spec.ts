import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { withManyNotices } from '../../test/utils/notice-mocks';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import { noticeId } from '../notifications/notifications.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CoverService, emptyEffects, type CoverEffects } from './cover.service';

/**
 * What the hand mutants of the review of "Beskeden vid vikariat försvinner aldrig tyst" (g579) found that no spec of #579 asked: the key of a notice names its lesson (two lessons of one piece
 * must not be one id for one person), the key of a piece is the same in every try (the whole string, not its first part), a pause is taken between tries, the question that was closed is told
 * under a key that names the question, a bulk and an undo say `unnotified`, and a small bulk writes its notices BEFORE the commit (a piece that is never written does not take them with it).
 */
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const LESSON = '44444444-4444-4444-8444-444444444444';
const LESSON_B = '45454545-4545-4545-8545-454545454545';
const ABSENCE = '55555555-5555-4555-8555-555555555555';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const S = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const T = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const NOW = new Date('2026-10-14T06:00:00.000Z');
const START = new Date('2026-10-14T08:00:00.000Z');
const END = new Date('2026-10-14T09:00:00.000Z');

describe('CoverService: what the mutants of the review asked for', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let realtime: { notifyLessonChanged: jest.Mock; notifyLessonsChanged: jest.Mock; notifyCoverBoardChanged: jest.Mock };
  let notifications: { notifyUsers: jest.Mock; recipientsForLessons: jest.Mock; outboxMark: jest.Mock; outboxTruncate: jest.Mock; childrenToName: jest.Mock };
  let cover: CoverService;
  let pause: jest.SpyInstance;

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    realtime = { notifyLessonChanged: jest.fn(), notifyLessonsChanged: jest.fn().mockResolvedValue(undefined), notifyCoverBoardChanged: jest.fn() };
    notifications = withManyNotices({ notifyUsers: jest.fn().mockResolvedValue(1), recipientsForLessons: jest.fn().mockResolvedValue(['pupil', 'parent']), outboxMark: jest.fn().mockReturnValue(0), outboxTruncate: jest.fn(), childrenToName: jest.fn().mockResolvedValue(new Map()) });
    const calendar = new CalendarLessonsService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService);
    cover = new CoverService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService, calendar);
    jest.spyOn(cover, 'now').mockReturnValue(NOW);
    pause = jest.spyOn(cover as unknown as { pause: (ms: number) => Promise<void> }, 'pause').mockResolvedValue(undefined);
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    // What the notices read of the lessons.
    tx.calendarLesson.findUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve(lessonRow({ id: where.id })));
    tx.calendarLesson.findMany.mockImplementation(({ where }: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve((where?.id?.in ?? [LESSON, LESSON_B]).map((id) => lessonRow({ id }))),
    );
  });

  const lessonRow = (overrides: Record<string, unknown> = {}) => ({
    id: LESSON,
    schoolId: SCHOOL,
    status: 'SCHEDULED',
    cancelCause: null,
    note: null,
    date: new Date('2026-10-14T00:00:00.000Z'),
    startsAt: START,
    endsAt: END,
    roomId: null,
    subjectId: 'subj',
    studentGroupId: 'grp',
    subject: { name: 'Matematik' },
    teachers: [{ teacherId: A, role: 'LEAD' }],
    extraGroups: [],
    participants: [],
    ...overrides,
  });

  const classNotice = (lessonId: string) => ({ lessonId, type: 'LESSON_CANCELLED' as const, teacherIds: [A] });
  const effectsOf = (...lessonIds: string[]): CoverEffects => ({ ...emptyEffects(), lessonIds, classNotices: lessonIds.map(classNotice) });
  const keyOf = (call: unknown[]) => (call[1] as { idempotencyKey?: string }).idempotencyKey as string;

  it('two lessons of one piece never give one person one id: the key of a lesson\'s notice names the lesson', async () => {
    await cover.afterCommit(testUser(), effectsOf(LESSON, LESSON_B));
    const ids = notifications.notifyUsers.mock.calls.flatMap((call) => ['pupil', 'parent', A].map((person) => noticeId(keyOf(call), person, (call[1] as { type: string }).type)));
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it('a piece is told under the very same key in every try (the whole of it), and a pause of 200 and then 400 ms comes between the tries', async () => {
    notifications.notifyUsers.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
    await expect(cover.afterCommit(testUser(), effectsOf(LESSON))).resolves.toEqual({ unnotified: [] });
    const keys = notifications.notifyUsers.mock.calls.map(keyOf);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(pause.mock.calls).toEqual([[200], [400]]);
  });

  it('there is no pause after the last try', async () => {
    notifications.notifyUsers.mockRejectedValue(new Error('down'));
    await cover.afterCommit(testUser(), effectsOf(LESSON));
    expect(pause.mock.calls).toEqual([[200], [400]]);
  });

  it('the end of two questions that one decision settles is two notices to a colleague who was asked both: the key names the question, and it is the same in every try', async () => {
    const effects: CoverEffects = {
      ...effectsOf(LESSON),
      closedRequests: [
        { requestId: 'req-1', lessonIds: [LESSON], recipientIds: [B, T] },
        { requestId: 'req-2', lessonIds: [LESSON], recipientIds: [B] },
      ],
    };
    notifications.notifyUsers.mockImplementation(async (_tx: unknown, options: { type: string }) => {
      if (options.type === 'COVER_REQUEST_CLOSED' && notifications.notifyUsers.mock.calls.length === 2) throw new Error('down');
      return 1;
    });
    await cover.afterCommit(testUser(), effects);
    const closed = notifications.notifyUsers.mock.calls.filter(([, options]) => options.type === 'COVER_REQUEST_CLOSED');
    // First try: the first question failed (the piece is rolled back as a whole); second try: both.
    const lastTry = closed.slice(-2);
    expect(lastTry.map(keyOf).every((key) => typeof key === 'string')).toBe(true);
    expect(new Set(lastTry.map(keyOf)).size).toBe(2);
    const idsOfB = lastTry.map((call) => noticeId(keyOf(call), B, 'COVER_REQUEST_CLOSED'));
    expect(new Set(idsOfB).size).toBe(2);
    const firstTry = closed.slice(0, closed.length - 2);
    for (const call of firstTry) expect(lastTry.map(keyOf)).toContain(keyOf(call));
  });

  describe('a bulk and an undo of lessons', () => {
    const world = () => {
      tx.teacherAbsence.findUnique.mockResolvedValue({ id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z'), status: 'ACTIVE' });
      // A bulk reads the absences of its rows as a set; nobody else is away.
      tx.teacherAbsence.findMany.mockImplementation(({ where }: { where?: { id?: unknown } }) =>
        Promise.resolve(where?.id ? [{ id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z'), status: 'ACTIVE' }] : []),
      );
      tx.teacherAbsenceCover.findMany.mockResolvedValue([]);
      tx.user.findUnique.mockResolvedValue({ id: S, role: 'TEACHER', isActive: true });
      tx.calendarLesson.findFirst.mockResolvedValue(null);
      tx.calendarLesson.update.mockResolvedValue({ id: LESSON, status: 'SCHEDULED', note: null });
      tx.calendarLesson.updateMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve({ count: where.id.in.length }));
    };
    const item = { lessonId: LESSON, absenceId: ABSENCE, expected: 'OPEN' as const };

    it('writes its notices BEFORE the commit when they fit: a piece that is never written takes nothing of them with it', async () => {
      world();
      let committed = false;
      const real = prisma.withRls.getMockImplementation();
      prisma.withRls.mockImplementation(async (...args: unknown[]) => {
        const result = await (real as (...a: unknown[]) => Promise<unknown>)(...args);
        committed = true;
        return result;
      });
      const seen: boolean[] = [];
      notifications.notifyUsers.mockImplementation(async () => {
        seen.push(committed);
        return 1;
      });
      const answer = await cover.bulk({ action: 'CANCELLED', items: [item] }, testUser());
      expect(answer).toEqual({ done: 1 });
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((wasCommitted) => !wasCommitted)).toBe(true);
    });

    it('says `unnotified` in the answer of a bulk whose notices can be written neither with it nor after it', async () => {
      world();
      const many = Array.from({ length: 31 }, (_, index) => ({ ...item, lessonId: index === 0 ? LESSON : `46464646-4646-4646-8646-${String(index).padStart(12, '0')}` }));
      notifications.notifyUsers.mockRejectedValue(new Error('down'));
      const answer = await cover.bulk({ action: 'CANCELLED', items: many }, testUser());
      expect(answer.done).toBe(31);
      expect(answer.unnotified).toHaveLength(31);
    });

    it('says `unnotified` in the answer of an undo when the notice cannot be written', async () => {
      world();
      tx.calendarLesson.findUnique.mockResolvedValue(lessonRow({ teachers: [{ teacherId: B, role: 'ASSISTANT' }, { teacherId: S, role: 'SUBSTITUTE' }] }));
      tx.teacherAbsenceCover.findMany.mockResolvedValue([
        { id: 'dec-1', absenceId: ABSENCE, calendarLessonId: LESSON, absentTeacherId: A, removedTeachers: [{ teacherId: A, role: 'LEAD' }], decision: 'SUBSTITUTE', substituteId: S, previousNote: null, decidedAt: new Date('2026-10-13T12:00:00.000Z') },
      ]);
      notifications.notifyUsers.mockRejectedValue(new Error('down'));
      await expect(cover.undo(LESSON, ABSENCE, testUser())).resolves.toEqual({ lessonId: LESSON, absenceId: ABSENCE, unnotified: [LESSON] });
    });
  });
});
