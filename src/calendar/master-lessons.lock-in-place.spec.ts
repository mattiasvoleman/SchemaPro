import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { readOtherSchoolHolds } from '../optimization/other-school-holds';
import type { RealtimeService } from '../realtime/realtime.service';
import * as judge from './lesson-judge';
import { MasterLessonsService } from './master-lessons.service';

jest.mock('../optimization/other-school-holds', () => ({
  ...jest.requireActual('../optimization/other-school-holds'),
  readOtherSchoolHolds: jest.fn(),
}));

const SCHOOL = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const YEAR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUBJECT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const G7A = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const LESSON = '55555555-5555-4555-8555-555555555555';
const t = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
type Row = Record<string, any>;

/*
 * A PATCH of nothing but the lock of a lesson Generera laid asks the class's break (judgeLessons, `locks` and `lockOnly`) and nothing else; a lock on a lesson that is the
 * school's already, or that is locked already, asks nothing (granskaren g461, L-5).
 */
describe('MasterLessonsService: a lock in place', () => {
  let service: MasterLessonsService;
  let tx: TxMock;
  let stored: Row;
  let judged: jest.SpyInstance;

  beforeEach(() => {
    tx = createTxMock();
    const prisma: PrismaMock = createPrismaMock(tx);
    service = new MasterLessonsService(
      prisma as unknown as PrismaService,
      { notifyMasterTimetableChanged: jest.fn() } as unknown as RealtimeService,
      { recipientsForLessons: jest.fn().mockResolvedValue([]), notifyUsers: jest.fn().mockResolvedValue(0) } as unknown as NotificationsService,
    );
    stored = {
      id: LESSON, academicYearId: YEAR, subjectId: SUBJECT, studentGroupId: G7A, teacherId: null, coTeacherId: null, roomId: null, dayOfWeek: 1, startTime: t('11:30'), endTime: t('12:00'),
      isLocked: false, isParked: false, isGenerated: true, fromPlacement: false, exemptFrom: [], recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroups: [], participants: [],
      school: { id: SCHOOL, timezone: 'Europe/Stockholm', _count: { academicYears: 1 } },
    };
    (readOtherSchoolHolds as jest.Mock).mockReset().mockResolvedValue({ holds: [] });
    tx['masterLesson']!['findUnique']!.mockImplementation(async () => stored);
    tx['masterLesson']!['update']!.mockImplementation(async (args: { data: Row }) => ({ ...stored, ...args.data }));
    tx['masterLesson']!['findMany']!.mockResolvedValue([]);
    tx['academicYear']!['findUnique']!.mockResolvedValue({ gradeNumbering: 'NIOARIG', id: YEAR, schoolId: SCHOOL, isActive: true, predecessorId: null, _count: { teacherEmployments: 0 } });
    tx['studentGroup']!['findMany']!.mockResolvedValue([{ id: G7A, name: '7A', gradeLevel: 7, halfOfId: null }]);
    tx['subject']!['findMany']!.mockResolvedValue([]);
    tx['frameTime']!['findMany']!.mockResolvedValue([]);
    tx['lunchSitting']!['findMany']!.mockResolvedValue([]);
    judged = jest.spyOn(judge, 'judgeLessons');
  });
  afterEach(() => judged.mockRestore());

  const asked = (): Row[] => judged.mock.calls.flatMap((call) => call[3] as Row[]);

  it('asks the judge for the lock of a lesson Generera laid, with the lock as all it is', async () => {
    await service.update(LESSON, { isLocked: true }, testUser());
    expect(asked()).toHaveLength(1);
    expect(asked()[0]).toMatchObject({ locks: true, lockOnly: true });
  });

  it('asks as a caller that writes, which takes the weekday\'s lunch lock for a landing in the window (g557 L-3): a hand edit runs under the year\'s shared lock', async () => {
    await service.update(LESSON, { isLocked: true }, testUser());
    expect(judged.mock.calls[0]![4]).toEqual({ forWrite: true });
  });

  it('asks nothing for the lock of a lesson that is the school\'s already, one that is locked, one with a second class, and an unlock', async () => {
    for (const over of [{ isGenerated: false }, { isLocked: true }, { extraGroups: [{ studentGroupId: 'other' }] }, { participants: [{ studentId: 'p' }] }]) {
      stored = { ...stored, ...over };
      judged.mockClear();
      await service.update(LESSON, { isLocked: true }, testUser());
      expect(asked()).toHaveLength(0);
    }
    stored = { ...stored, isGenerated: true, isLocked: true, extraGroups: [], participants: [] };
    judged.mockClear();
    await service.update(LESSON, { isLocked: false }, testUser());
    expect(asked()).toHaveLength(0);
  });

  describe('an unlock in the edit that moves the lesson (g557 L-4)', () => {
    const move = { dayOfWeek: 1, startTime: '12:00', endTime: '12:30', isLocked: false };

    it('leaves a lesson Generera lays again, so the class\'s break is not asked of where it lands: the judge is told it is loose', async () => {
      stored = { ...stored, isLocked: true, participants: [] };
      await service.update(LESSON, move, testUser());
      expect(asked()).toHaveLength(1);
      expect(asked()[0]).toMatchObject({ loose: true });
      expect(asked()[0]).not.toHaveProperty('locks');
    });

    it.each([
      ['a lesson that is the school\'s already', { isGenerated: false }],
      ['a lesson with a second class', { extraGroups: [{ studentGroupId: 'other' }] }],
      ['a lesson with pupils named', { participants: [{ studentId: 'p' }] }],
    ])('is no looser for %s: it stays a lock the break is asked of', async (_name, over) => {
      stored = { ...stored, isLocked: true, participants: [], ...over };
      judged.mockClear();
      await service.update(LESSON, move, testUser()).catch(() => undefined);
      // It was asked (an edit that moves is judged), and what was asked is no loose lesson.
      expect(asked().length).toBeGreaterThan(0);
      for (const item of asked()) expect(item).not.toHaveProperty('loose');
    });

    it('is no looser for a lesson of a block, which the block\'s rules may hand to the school', async () => {
      stored = { ...stored, isLocked: true, participants: [] };
      tx['$queryRaw']!.mockResolvedValue([{ blockId: 'b1', name: 'Språkval', otherPostId: null, id: null }]);
      judged.mockClear();
      await service.update(LESSON, move, testUser()).catch(() => undefined);
      // It was asked (an edit that moves is judged), and what was asked is no loose lesson.
      expect(asked().length).toBeGreaterThan(0);
      for (const item of asked()) expect(item).not.toHaveProperty('loose');
    });

    it('is no looser when the lesson stays locked or when the edit does not unlock it', async () => {
      stored = { ...stored, isLocked: true, participants: [] };
      judged.mockClear();
      await service.update(LESSON, { ...move, isLocked: undefined }, testUser());
      await service.update(LESSON, { ...move, isLocked: true }, testUser());
      expect(asked()).toHaveLength(2);
      for (const item of asked()) expect(item).not.toHaveProperty('loose');
    });
  });
});
