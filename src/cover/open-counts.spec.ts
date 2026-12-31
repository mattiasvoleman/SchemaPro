import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CoverService } from './cover.service';
import { readPassBoard } from './supervision-cover-reads';

jest.mock('./supervision-cover-reads', () => ({ ...jest.requireActual<object>('./supervision-cover-reads'), readPassBoard: jest.fn() }));

/*
 * What the start page says waits on the board (I dag): counted from the board's own read of one date, today and the next date with a lesson.
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-10-16T06:00:00.000Z');

/** One lesson of an absent teacher on `date`, as the board's pair statement answers it. */
const pair = (date: string, lessonId: string, overrides: Record<string, unknown> = {}) => ({
  absenceId: 'abs-1',
  absentTeacherId: 'teacher-a',
  lessonId,
  isLive: true,
  decisionId: null,
  decision: null,
  decidedAt: null,
  removedTeachers: null,
  date,
  startsAt: new Date(`${date}T08:00:00.000Z`),
  endsAt: new Date(`${date}T09:00:00.000Z`),
  subjectId: 'subj',
  studentGroupId: 'grp',
  roomId: null,
  lessonStatus: 'SCHEDULED',
  cancelCause: null,
  absenceStartsAt: new Date('2026-10-15T22:00:00.000Z'),
  absenceEndsAt: new Date('2026-10-19T22:00:00.000Z'),
  absenceStatus: 'ACTIVE',
  teachers: [{ teacherId: 'teacher-a', role: 'LEAD' }],
  extraGroupIds: [],
  coveringSubstituteIds: [],
  ...overrides,
});

// Today: two waiting, one cancelled, and one that has already ended. Monday: one waiting.
const TODAY = [
  pair('2026-10-16', 'l1'),
  pair('2026-10-16', 'l2'),
  pair('2026-10-16', 'l3', { lessonStatus: 'CANCELLED' }),
  pair('2026-10-16', 'l4', { startsAt: new Date('2026-10-16T04:00:00.000Z'), endsAt: new Date('2026-10-16T05:00:00.000Z') }),
];
const MONDAY = [pair('2026-10-19', 'l5')];

let tx: TxMock;
let prisma: PrismaMock;
let cover: CoverService;

beforeEach(() => {
  tx = createTxMock();
  prisma = createPrismaMock(tx);
  cover = new CoverService(
    prisma as unknown as PrismaService,
    {} as RealtimeService,
    {} as NotificationsService,
    {} as CalendarLessonsService,
  );
  jest.spyOn(cover, 'now').mockReturnValue(NOW);
  tx.school.findUnique!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  tx.calendarLesson.findFirst!.mockResolvedValue({ date: new Date('2026-10-19T00:00:00.000Z') });
  jest.mocked(readPassBoard).mockReset();
  jest
    .mocked(readPassBoard)
    .mockResolvedValueOnce([
      { status: 'OPEN', passed: false },
      { status: 'OPEN', passed: true },
      { status: 'COVERED', passed: false },
    ] as never)
    .mockResolvedValue([] as never);
});

describe('CoverService.openCounts', () => {
  it('counts what has no decision and has not passed, today and on the next date with a lesson', async () => {
    tx.$queryRaw.mockResolvedValueOnce(TODAY).mockResolvedValueOnce(MONDAY);

    await expect(cover.openCounts('2026-10-16', testUser())).resolves.toEqual({
      today: { lessons: 2, passes: 1 },
      next: { date: '2026-10-19', lessons: 1, passes: 0 },
    });
    // Over the weekend: the first later date with a lesson that is not cancelled.
    expect(tx.calendarLesson.findFirst).toHaveBeenCalledWith({
      where: { schoolId: SCHOOL, date: { gt: new Date('2026-10-16T00:00:00.000Z') }, status: { not: 'CANCELLED' } },
      orderBy: { date: 'asc' },
      select: { date: true },
    });
  });

  it('answers no next date when the school has no later lesson laid', async () => {
    tx.calendarLesson.findFirst!.mockResolvedValue(null);
    tx.$queryRaw.mockResolvedValueOnce(TODAY);

    await expect(cover.openCounts('2026-10-16', testUser())).resolves.toEqual({ today: { lessons: 2, passes: 1 }, next: null });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('counts a date as the board does, and records nothing: a count names nobody', async () => {
    tx.calendarLesson.findFirst!.mockResolvedValue(null);
    tx.$queryRaw.mockResolvedValueOnce(TODAY);
    const counted = await cover.openCounts('2026-10-16', testUser({ channel: 'WEB' }));
    expect(recordedReads(tx)).toEqual([]);

    jest.mocked(readPassBoard).mockReset().mockResolvedValue([] as never);
    tx.$queryRaw.mockReset().mockResolvedValue([]);
    tx.$queryRaw.mockResolvedValueOnce(TODAY);
    const board = await cover.board('2026-10-16', '2026-10-16', testUser());
    expect(counted.today.lessons).toBe(board.summary.open);
  });

  it('reads today and then the next date, each over that day of the school’s own clock', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await cover.openCounts('2026-10-16', testUser());

    const bound = tx.$queryRaw.mock.calls.map(([statement]) =>
      (statement as { values: unknown[] }).values.map((value) => (value instanceof Date ? value.toISOString() : value)),
    );
    expect(bound).toHaveLength(2);
    // Stockholm midnight to Stockholm midnight, and the date itself for the lessons.
    expect(bound[0]).toEqual(expect.arrayContaining(['2026-10-16', '2026-10-15T22:00:00.000Z', '2026-10-16T22:00:00.000Z']));
    expect(bound[1]).toEqual(expect.arrayContaining(['2026-10-19', '2026-10-18T22:00:00.000Z', '2026-10-19T22:00:00.000Z']));
    expect(bound[1]).not.toContain('2026-10-16');
  });
});
