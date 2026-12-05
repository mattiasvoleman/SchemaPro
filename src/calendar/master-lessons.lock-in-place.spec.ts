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

    it.each([
      ['an edit that gives it a second class', { extraGroupIds: ['other'] }],
      ['an edit that names pupils on it', { studentIds: ['p'] }],
      ['an edit that writes its weeks', { recurrence: 'ODD_WEEKS' }],
      ['an edit that writes its dates', { startDate: '2095-10-02', endDate: '2096-01-31' }],
    ])('is no looser for %s: the lesson it leaves is one the engine keeps, and the break is asked of where it lands (g568)', async (_name, over) => {
      stored = { ...stored, isLocked: true, participants: [] };
      judged.mockClear();
      await service.update(LESSON, { ...move, ...over } as never, testUser()).catch(() => undefined);
      expect(asked().length).toBeGreaterThan(0);
      for (const item of asked()) expect(item).not.toHaveProperty('loose');
    });

    it('is no looser for a lesson that is not locked: a hand move locks it, so it is a lock where it lands and the break is asked (g568)', async () => {
      stored = { ...stored, isLocked: false, participants: [] };
      judged.mockClear();
      await service.update(LESSON, move, testUser()).catch(() => undefined);
      expect(asked().length).toBeGreaterThan(0);
      for (const item of asked()) expect(item).not.toHaveProperty('loose');
    });

    it.each([
      ['only its start date is written', { startDate: '2095-10-02' }],
      ['only its end date is written', { endDate: '2096-01-31' }],
    ])('is no looser when %s: a window of its own hands the lesson to the school (g568)', async (_name, over) => {
      stored = { ...stored, isLocked: true, participants: [] };
      judged.mockClear();
      await service.update(LESSON, { ...move, ...over } as never, testUser()).catch(() => undefined);
      expect(asked().length).toBeGreaterThan(0);
      for (const item of asked()) expect(item).not.toHaveProperty('loose');
    });

    it('is no looser when the edit takes the end date of a dated lesson away: the window changed (g568)', async () => {
      stored = { ...stored, isLocked: true, participants: [], endDate: new Date('2096-01-31T00:00:00.000Z') };
      judged.mockClear();
      await service.update(LESSON, { ...move, endDate: null } as never, testUser()).catch(() => undefined);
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

  describe('a lesson only its förläggning keeps, put back from the tray (g568 M-5)', () => {
    // The engine is sent the row and never this lesson (placement-locks.ts), so the place it is put back to is no lock: the break is the row's to take.
    const putBack = { isParked: false };

    it('is loose: the class\'s break is not asked of where it is put back', async () => {
      stored = { ...stored, fromPlacement: true, isLocked: true, isParked: true };
      await service.update(LESSON, putBack, testUser());
      expect(asked()).toHaveLength(1);
      expect(asked()[0]).toMatchObject({ loose: true });
    });

    it.each([
      ['handed over to the school', { isGenerated: false }],
      ['given a second class', { extraGroups: [{ studentGroupId: 'other' }] }],
      ['given named pupils', { participants: [{ studentId: 'p' }] }],
    ])('is no looser when the lesson is %s: the engine keeps it, and the break is asked of where it lands', async (_name, over) => {
      stored = { ...stored, fromPlacement: true, isLocked: true, isParked: true, ...over };
      await service.update(LESSON, putBack, testUser());
      expect(asked().length).toBeGreaterThan(0);
      for (const item of asked()) expect(item).not.toHaveProperty('loose');
    });

    // The question the dialog asks before the save (POST /master-lessons/judge) holds the same lessons loose as the save does: a question that is stricter than its save refuses a lesson the save lets through.
    describe('asked before the save (judgeMoves)', () => {
      it('is loose: the class\'s break is not asked of where it is put back, as the save does not ask it', async () => {
        stored = { ...stored, fromPlacement: true, isLocked: true, isParked: true };
        tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where?: { id?: { in?: string[] } } }) => (args.where?.id?.in !== undefined ? [stored] : []));
        await service.judgeMoves({ moves: [{ lessonId: LESSON, isParked: false }] } as never, testUser());
        expect(asked()).toHaveLength(1);
        expect(asked()[0]).toMatchObject({ loose: true });
      });

      it.each([
        ['handed over to the school', { isGenerated: false }],
        ['given a second class', { extraGroups: [{ studentGroupId: 'other' }] }],
        ['given named pupils', { participants: [{ studentId: 'p' }] }],
      ])('is no looser when the lesson is %s: the engine keeps it, and the break is asked of where it lands', async (_name, over) => {
        stored = { ...stored, fromPlacement: true, isLocked: true, isParked: true, ...over };
        tx['masterLesson']!['findMany']!.mockImplementation(async (args: { where?: { id?: { in?: string[] } } }) => (args.where?.id?.in !== undefined ? [stored] : []));
        await service.judgeMoves({ moves: [{ lessonId: LESSON, isParked: false }] } as never, testUser());
        expect(asked().length).toBeGreaterThan(0);
        for (const item of asked()) expect(item).not.toHaveProperty('loose');
      });
    });
  });

  it('asks as a caller that writes when a lesson is created too: the weekday\'s lunch lock is taken for a new lesson in the window (g568)', async () => {
    tx['masterLesson']!['create']!.mockImplementation(async () => ({ ...stored, id: 'new' }));
    await service.create({ academicYearId: YEAR, subjectId: SUBJECT, studentGroupId: G7A, dayOfWeek: 1, startTime: '12:00', endTime: '12:30' } as never, testUser()).catch(() => undefined);
    expect(judged).toHaveBeenCalled();
    expect(judged.mock.calls[0]![4]).toEqual({ forWrite: true });
  });

  describe('pupils named on a lesson Generera laid (g568)', () => {
    it('asks the class\'s break: the lesson the engine keeps by those pupils is a lock where it stands, and a PATCH that moves nothing used to ask nothing', async () => {
      // the write after the judge needs the audience rows the mock does not give; what is asked of the judge is what is held
      await service.update(LESSON, { studentIds: ['p1'] } as never, testUser()).catch(() => undefined);
      expect(asked()).toHaveLength(1);
      expect(asked()[0]).toMatchObject({ locks: true });
      expect(asked()[0]).not.toHaveProperty('lockOnly');
    });

    it('asks for no lock of an edit that is judged for something else (an exemption named) and names no pupil: the lesson is no more a lock than it was', async () => {
      judged.mockClear();
      await service.update(LESSON, { exempt: [] } as never, testUser()).catch(() => undefined);
      expect(asked().length).toBeGreaterThan(0);
      for (const item of asked()) expect(item).not.toHaveProperty('locks');
    });

    it.each([
      ['a lesson that is locked already', { isLocked: true }],
      ['a lesson that is the school\'s already', { isGenerated: false }],
      ['a lesson with pupils named already', { participants: [{ studentId: 'p0' }] }],
      ['a lesson with a second class', { extraGroups: [{ studentGroupId: 'other' }] }],
    ])('asks for no lock when the lesson is %s', async (_name, over) => {
      stored = { ...stored, ...over };
      judged.mockClear();
      await service.update(LESSON, { studentIds: ['p1'] } as never, testUser()).catch(() => undefined);
      for (const item of asked()) expect(item).not.toHaveProperty('locks');
    });

    it('asks for no lock when the pupils are taken away or no pupil is named', async () => {
      judged.mockClear();
      await service.update(LESSON, { studentIds: [] } as never, testUser()).catch(() => undefined);
      for (const item of asked()) expect(item).not.toHaveProperty('locks');
    });
  });
});
