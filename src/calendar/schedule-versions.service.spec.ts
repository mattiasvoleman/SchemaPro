import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type LessonRecurrence, type PrismaClient } from '@prisma/client';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import * as restoreHalves from './restore-halves';
import * as lunchReads from './lunch-break-reads';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import {
  restoreTakesCalendarRows,
  ScheduleVersionsService,
  type VersionLesson,
} from './schedule-versions.service';
import * as teacherNotices from './teacher-notices';

const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const VERSION_ID = '55555555-5555-4555-8555-555555555555';
const SAFETY_ID = '66666666-6666-4666-8666-666666666666';
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '77777777-7777-4777-8777-777777777777';
const GROUP_ID = '88888888-8888-4888-8888-888888888888';
const TEACHER_ID = '99999999-9999-4999-8999-999999999999';
const CO_TEACHER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROOM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EXTRA_GROUP_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STUDENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const CREATED_AT = new Date('2026-08-06T12:00:00.000Z');

/** parseHHMM builds times on the epoch day, UTC. */
const utcTime = (h: number, m: number) => new Date(Date.UTC(1970, 0, 1, h, m));
/** `@db.Date` columns come back from Prisma at midnight UTC. */
const utcDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

/*
 * The database as Prisma answers it.
 *
 * A stub that resolves a whole row hands the service every column whether its
 * query asked for it or not, so a `select` that forgot a column the service
 * goes on to read passes here and fails in production as `undefined`. These
 * answer the way Prisma 5 does: only the selected columns come back, a select
 * with nothing truthy in it is refused before anything is read, a relation
 * named as `{}` comes back whole, and a findUnique without its key is refused.
 */
type Row = Record<string, any>;
type Query = { where?: Row; select?: Row; data?: Row };

function refuseEmptySelect(select: Row | undefined): void {
  if (select === undefined) return;
  const chosen = Object.values(select).filter(Boolean);
  if (chosen.length === 0) {
    throw new Error('Prisma refuses a `select` with no truthy value.');
  }
  for (const spec of chosen) {
    if (typeof spec === 'object') refuseEmptySelect((spec as Query).select);
  }
}

function project(row: Row, select: Row | undefined): Row {
  if (select === undefined) return row;
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, spec]) => Boolean(spec))
      .map(([column, spec]) => {
        const value = row[column];
        const nested = typeof spec === 'object' ? (spec as Query).select : undefined;
        if (nested === undefined || value === null || value === undefined) {
          return [column, value];
        }
        return [
          column,
          Array.isArray(value)
            ? value.map((item: Row) => project(item, nested))
            : project(value, nested),
        ];
      }),
  );
}

/** findMany over a table: every row, as the query selects it. */
const answerRows =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    return Promise.resolve(rows.map((row) => project(row, query.select)));
  };

/** findUnique by id over a table. */
const answerById =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    if (query.where?.id === undefined) {
      throw new Error('Prisma refuses a findUnique without its unique key.');
    }
    const row = rows.find((candidate) => candidate.id === query.where?.id);
    return Promise.resolve(row ? project(row, query.select) : null);
  };

/** create: the written row, with the database's own columns, as selected. */
const answerCreate =
  (generated: Row) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    return Promise.resolve(project({ ...generated, ...query.data }, query.select));
  };

/** One master lesson as `snapshot()` reads it back from Prisma. */
type MasterLessonRow = {
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  isLocked: boolean;
  isGenerated: boolean;
  fromPlacement?: boolean;
  isParked: boolean;
  exemptFrom: string[];
  recurrence: LessonRecurrence;
  startDate: Date | null;
  endDate: Date | null;
  extraGroups: { studentGroupId: string }[];
  participants: { studentId: string }[];
};

const masterLessonRow = (
  overrides: Partial<MasterLessonRow> = {},
): MasterLessonRow => ({
  subjectId: SUBJECT_ID,
  studentGroupId: GROUP_ID,
  teacherId: TEACHER_ID,
  coTeacherId: null,
  roomId: ROOM_ID,
  dayOfWeek: 2,
  startTime: utcTime(8, 5),
  endTime: utcTime(9, 30),
  isLocked: true,
  isGenerated: false,
  fromPlacement: false,
  isParked: false,
  exemptFrom: [],
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }],
  participants: [{ studentId: STUDENT_ID }],
  ...overrides,
});

/** The two private methods a restore writes its lessons with. */
interface SetWrites {
  writeOver(tx: PrismaClient, changed: ReadonlyArray<{ id: string; data: Record<string, unknown> }>): Promise<void>;
  makeLessons(tx: PrismaClient, made: ReadonlyArray<Record<string, unknown>>): Promise<string[]>;
  writeVersionLessons(
    tx: PrismaClient,
    version: { id: string; schoolId: string; academicYearId: string },
    rows: ReadonlyArray<Record<string, unknown>>,
    pairing: { from: Array<{ id: string; exact: boolean } | null>; replaced: string[] },
    held: { ownershipOf: ReadonlyMap<string, unknown>; currentOf: ReadonlyMap<string, unknown> },
  ): Promise<{ kept: number; moved: number; made: number }>;
}

describe('ScheduleVersionsService', () => {
  let service: ScheduleVersionsService;
  let tx: TxMock;
  let prisma: PrismaMock;
  let notifications: { recipientsPerLesson: jest.Mock; notifyUsers: jest.Mock; childrenToName: jest.Mock };

  /** The after-commit hooks run on a later turn, as production's do (test/utils/prisma-mock.ts). */
  const afterCommit = async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    notifications = { recipientsPerLesson: jest.fn().mockResolvedValue([]), notifyUsers: jest.fn().mockResolvedValue(0), childrenToName: jest.fn().mockResolvedValue(new Map()) };
    service = new ScheduleVersionsService(prisma as unknown as PrismaService, notifications as unknown as NotificationsService);
    // The restore writes its lessons with set statements (writeOver, makeLessons). What it writes to which lesson is asked of it here as the one call for each lesson that Prisma
    // would make of it; the statements themselves are held by 'the set statements a restore writes its lessons with' below, and their effect by
    // scripts/test/probe-aterstall-skrivningar.ts against the old way and a database.
    jest.spyOn(service as unknown as SetWrites, 'writeOver').mockImplementation(async (client, changed) => {
      for (const { id, data } of changed) await client.masterLesson.update({ where: { id }, data: data as Prisma.MasterLessonUncheckedUpdateInput });
    });
    jest.spyOn(service as unknown as SetWrites, 'makeLessons').mockImplementation(async (client, made) => {
      for (const data of made) await client.masterLesson.create({ data: data as unknown as Prisma.MasterLessonUncheckedCreateInput });
      return made.map((data, index) => String(data.id ?? `made-${index}`));
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The master lessons the year holds right now, as a snapshot reads them. */
  const timetable = (rows: MasterLessonRow[]) =>
    tx.masterLesson.findMany.mockImplementation(answerRows(rows));

  describe('list', () => {
    it('lists the year’s versions under the caller’s RLS context', async () => {
      const user = testUser();
      tx.scheduleVersion.findMany.mockImplementation(
        answerRows([
          {
            id: VERSION_ID,
            schoolId: SCHOOL_ID,
            academicYearId: YEAR_ID,
            name: 'Draft v1',
            lessonCount: 3,
            createdAt: CREATED_AT,
            lessons: [],
          },
        ]),
      );

      await expect(service.list(YEAR_ID, user)).resolves.toEqual([
        {
          id: VERSION_ID,
          academicYearId: YEAR_ID,
          name: 'Draft v1',
          lessonCount: 3,
          createdAt: '2026-08-06T12:00:00.000Z',
        },
      ]);

      expect(prisma.queryWithRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(tx.scheduleVersion.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { academicYearId: YEAR_ID },
          orderBy: { createdAt: 'desc' },
        }),
      );
    });

    it('returns an empty list for a year with no snapshots', async () => {
      tx.scheduleVersion.findMany.mockResolvedValue([]);

      await expect(service.list(YEAR_ID, testUser())).resolves.toEqual([]);
    });
  });

  describe('create', () => {
    const arrangeYear = () => {
      tx.academicYear.findUnique.mockImplementation(
        answerById([{ id: YEAR_ID, schoolId: SCHOOL_ID }]),
      );
      tx.scheduleVersion.create.mockImplementation(
        answerCreate({ id: VERSION_ID, createdAt: CREATED_AT }),
      );
    };

    it('404s when the academic year does not exist', async () => {
      tx.academicYear.findUnique.mockResolvedValue(null);

      await expect(
        service.create(YEAR_ID, 'Draft v1', testUser()),
      ).rejects.toThrow(new NotFoundException('Academic year not found.'));
      expect(tx.scheduleVersion.create).not.toHaveBeenCalled();
    });

    it('says a version was saved when the transaction has committed, and says nothing of a save the commit refused (g525 Obs 2, g701)', async () => {
      arrangeYear();
      timetable([masterLessonRow()]);
      const log = jest.spyOn(Logger.prototype, 'log');
      // The hooks of the tests before this one are due on a later turn too: let them say what they have, and count from here.
      await afterCommit();
      log.mockClear();
      const said = () => log.mock.calls.filter(([line]) => String(line).startsWith('Schedule version saved'));

      const committed = prisma.withRls.getMockImplementation()!;
      await service.create(YEAR_ID, 'Draft v1', testUser({ userId: USER_ID }));
      expect(said()).toHaveLength(0);
      await afterCommit();
      expect(said()).toHaveLength(1);

      log.mockClear();
      prisma.withRls.mockImplementation(async (user: unknown, fn: (client: unknown) => Promise<unknown>) =>
        committed(user, async (client: unknown) => {
          await fn(client);
          throw new Error('commit refused');
        }),
      );
      await expect(service.create(YEAR_ID, 'Draft v2', testUser({ userId: USER_ID }))).rejects.toThrow('commit refused');
      await afterCommit();
      expect(said()).toHaveLength(0);
    });

    it('snapshots every master lesson with HH:MM times and flattened relations', async () => {
      arrangeYear();
      timetable([masterLessonRow()]);

      await service.create(YEAR_ID, 'Draft v1', testUser({ userId: USER_ID }));

      expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { academicYearId: YEAR_ID } }),
      );
      expect(tx.scheduleVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            // Tenant comes from the year row the caller can see under RLS.
            schoolId: SCHOOL_ID,
            academicYearId: YEAR_ID,
            name: 'Draft v1',
            createdById: USER_ID,
            lessonCount: 1,
            lessons: [
              {
                subjectId: SUBJECT_ID,
                studentGroupId: GROUP_ID,
                teacherId: TEACHER_ID,
                coTeacherId: null,
                roomId: ROOM_ID,
                dayOfWeek: 2,
                startTime: '08:05',
                endTime: '09:30',
                isLocked: true,
                isGenerated: false,
                isParked: false,
                recurrence: 'ALL_WEEKS',
                startDate: null,
                endDate: null,
                extraGroupIds: [EXTRA_GROUP_ID],
                studentIds: [STUDENT_ID],
              },
            ],
          }),
        }),
      );
    });

    it('snapshots the recurrence and the date window of a term-long lesson', async () => {
      arrangeYear();
      timetable([
        masterLessonRow({
          recurrence: 'ODD_WEEKS',
          startDate: utcDate('2026-08-31'),
          endDate: utcDate('2026-12-18'),
        }),
      ]);

      await service.create(YEAR_ID, 'Draft v1', testUser());

      expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            recurrence: true,
            startDate: true,
            endDate: true,
          }),
        }),
      );
      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons[0]).toMatchObject({
        recurrence: 'ODD_WEEKS',
        // Stored the way a `@db.Date` reads, not as a full timestamp — the
        // restore parses these back.
        startDate: '2026-08-31',
        endDate: '2026-12-18',
      });
    });

    it('snapshots who owns each lesson, not just what it looks like', async () => {
      arrangeYear();
      // Two lessons that are identical in every field the old inference could
      // see — both plain, both unlocked — and differ only in the column. A
      // snapshot that dropped it could not tell them apart on the way back,
      // and a restore would have to guess for both.
      timetable([
        masterLessonRow({ isLocked: false, isGenerated: true }),
        masterLessonRow({ isLocked: false, isGenerated: false }),
      ]);

      await service.create(YEAR_ID, 'Draft v1', testUser());

      expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ isGenerated: true }),
        }),
      );
      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons.map((lesson: VersionLesson) => lesson.isGenerated)).toEqual([
        true,
        false,
      ]);
    });

    it('snapshots a lesson Generera wrote from a förläggning as one, and no key for any other', async () => {
      arrangeYear();
      timetable([
        masterLessonRow({ isLocked: true, isGenerated: true, fromPlacement: true }),
        masterLessonRow({ isLocked: true, isGenerated: true, fromPlacement: false }),
      ]);

      await service.create(YEAR_ID, 'Draft v1', testUser());

      expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ select: expect.objectContaining({ fromPlacement: true }) }),
      );
      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons[0]).toMatchObject({ fromPlacement: true });
      // A school without förläggningar stores the blob it always stored.
      expect(lessons[1]).not.toHaveProperty('fromPlacement');
    });

    it('snapshots an exemption by name, and no key for a lesson without one (Undantag med flit)', async () => {
      arrangeYear();
      timetable([masterLessonRow({ exemptFrom: ['FRAME', 'LUNCH'] }), masterLessonRow({ exemptFrom: [] })]);

      await service.create(YEAR_ID, 'Draft v1', testUser());

      expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ select: expect.objectContaining({ exemptFrom: true }) }),
      );
      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons[0]).toMatchObject({ exemptFrom: ['FRAME', 'LUNCH'] });
      // A school without an exemption stores the blob it always stored.
      expect(lessons[1]).not.toHaveProperty('exemptFrom');
    });

    it('snapshots the tray along with the grid', async () => {
      arrangeYear();
      // One lesson lifted out of its slot and one moved into it — the swap the
      // tray exists for. Both rows name the same day and time; only the flag
      // says that one of them is a placement and the other a memory.
      timetable([
        masterLessonRow({ isParked: true }),
        masterLessonRow({ isParked: false }),
      ]);

      await service.create(YEAR_ID, 'Draft v1', testUser());

      expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          // The tray is part of the timetable: a snapshot that skipped parked
          // lessons would restore without them, which is a deletion.
          where: { academicYearId: YEAR_ID },
          select: expect.objectContaining({ isParked: true }),
        }),
      );
      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons.map((lesson: VersionLesson) => lesson.isParked)).toEqual([
        true,
        false,
      ]);
    });

    it('records, on a lesson on the tray and on no other, the weeks the calendar has rows of it in (S2)', async () => {
      arrangeYear();
      timetable([
        Object.assign(masterLessonRow({ isParked: true }), { id: 'parked-with' }),
        Object.assign(masterLessonRow({ isParked: true }), { id: 'parked-without' }),
        Object.assign(masterLessonRow({ isParked: false }), { id: 'placed' }),
      ]);
      // Two weeks that follow each other and one on its own, as the statement answers them: the Monday of each week the lesson has a row in.
      const read: unknown[][] = [];
      tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[]; values?: unknown[] }) => {
        if (!/date_trunc\('week'/.test((query.strings ?? []).join('?'))) return [];
        read.push(query.values ?? []);
        return ['2096-12-17', '2096-08-13', '2096-08-20'].map((monday) => ({ lesson: 'parked-with', monday }));
      });

      await service.create(YEAR_ID, 'Draft v1', testUser());

      expect(read).toEqual([[['parked-with', 'parked-without']]]);
      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons.map((lesson: VersionLesson) => lesson.calendarWeeks)).toEqual([
        { lesson: 'parked-with', weeks: [{ from: '2096-08-13', to: '2096-08-20' }, { from: '2096-12-17', to: '2096-12-17' }] },
        { lesson: 'parked-without', weeks: [] },
        undefined,
      ]);
      expect(Object.keys(lessons[2])).not.toContain('calendarWeeks');
    });

    it('asks the calendar nothing when no lesson is on the tray', async () => {
      arrangeYear();
      timetable([masterLessonRow()]);

      await service.create(YEAR_ID, 'Draft v1', testUser());

      expect(tx.$queryRaw.mock.calls.some((call: unknown[]) => /date_trunc\('week'/.test(((call[0] as { strings?: readonly string[] }).strings ?? []).join('?')))).toBe(false);
    });

    it('returns the stored summary with an ISO timestamp', async () => {
      arrangeYear();
      timetable([masterLessonRow()]);
      const user = testUser();

      await expect(service.create(YEAR_ID, 'Draft v1', user)).resolves.toEqual({
        id: VERSION_ID,
        academicYearId: YEAR_ID,
        name: 'Draft v1',
        lessonCount: 1,
        createdAt: '2026-08-06T12:00:00.000Z',
      });
      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
    });

    it('stores a null author for a principal with no userId', async () => {
      arrangeYear();
      timetable([]);

      await service.create(YEAR_ID, 'Draft v1', testUser({ userId: undefined }));

      expect(tx.scheduleVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ createdById: null, lessonCount: 0 }),
        }),
      );
    });
  });

  describe('get', () => {
    it('returns the version with its lesson snapshot', async () => {
      const lessons = [{ subjectId: SUBJECT_ID }];
      tx.scheduleVersion.findUnique.mockImplementation(
        answerById([
          {
            id: VERSION_ID,
            schoolId: SCHOOL_ID,
            academicYearId: YEAR_ID,
            name: 'Draft v1',
            lessonCount: 1,
            createdAt: CREATED_AT,
            lessons,
          },
        ]),
      );

      await expect(service.get(VERSION_ID, testUser())).resolves.toEqual({
        id: VERSION_ID,
        academicYearId: YEAR_ID,
        name: 'Draft v1',
        lessonCount: 1,
        createdAt: '2026-08-06T12:00:00.000Z',
        lessons,
      });

      expect(tx.scheduleVersion.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: VERSION_ID } }),
      );
    });

    it('404s on an unknown version', async () => {
      tx.scheduleVersion.findUnique.mockResolvedValue(null);

      await expect(service.get(VERSION_ID, testUser())).rejects.toThrow(
        new NotFoundException('Schedule version not found.'),
      );
    });
  });

  describe('restore', () => {
    const fullLesson = (): VersionLesson => ({
      subjectId: SUBJECT_ID,
      studentGroupId: GROUP_ID,
      teacherId: TEACHER_ID,
      coTeacherId: CO_TEACHER_ID,
      roomId: ROOM_ID,
      dayOfWeek: 1,
      startTime: '08:15',
      endTime: '09:00',
      isLocked: true,
      // The optimizer's own work, locked afterwards by an admin who liked
      // where it landed. Ownership and lock are independent flags.
      isGenerated: true,
      isParked: false,
      recurrence: 'ODD_WEEKS',
      startDate: '2026-08-31',
      endDate: '2026-12-18',
      extraGroupIds: [EXTRA_GROUP_ID],
      studentIds: [STUDENT_ID],
    });

    /**
     * Optional fields absent — the restore must default them. This is also
     * the shape of every snapshot stored before recurrence was carried.
     */
    const minimalLesson = (): VersionLesson => ({
      subjectId: SUBJECT_ID,
      studentGroupId: GROUP_ID,
      teacherId: null,
      roomId: null,
      dayOfWeek: 5,
      startTime: '13:00',
      endTime: '14:40',
      isLocked: false,
    });

    const arrangeRestore = (
      lessons: unknown = [fullLesson(), minimalLesson()],
    ) => {
      tx.scheduleVersion.findUnique.mockImplementation(
        answerById([
          {
            id: VERSION_ID,
            schoolId: SCHOOL_ID,
            academicYearId: YEAR_ID,
            name: 'Golden master',
            lessonCount: Array.isArray(lessons) ? lessons.length : 0,
            createdAt: CREATED_AT,
            lessons,
          },
        ]),
      );
      // The safety snapshot taken before the wipe reads the year and the
      // current timetable, then writes its own version row.
      tx.academicYear.findUnique.mockImplementation(
        answerById([{ id: YEAR_ID, schoolId: SCHOOL_ID }]),
      );
      timetable([]);
      tx.scheduleVersion.create.mockImplementation(
        answerCreate({ id: SAFETY_ID, createdAt: CREATED_AT }),
      );
      tx.masterLesson.deleteMany.mockResolvedValue({ count: 0 });
      tx.masterLesson.create.mockResolvedValue({});
      tx.scheduleChangeLog.create.mockResolvedValue({});
      // The tests outside the Direkt block are of the replace itself, in Utkast: the year here is empty, so every lesson of the version is made and none is
      // deleted (the whole year never goes, E9 g534: a lesson the version holds keeps its id, the block 'in Utkast' below). The Direkt block states its own
      // mode (`given`).
      tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) =>
        /enter_grundschema_write/.test((query.strings ?? []).join('?')) ? [{ mode: 'DRAFT' }] : [],
      );
    };

    it('says which class-days the restored week took the break of, by the week after against the week it replaced, and none that lacked it already (L1b)', async () => {
      arrangeRestore();
      tx.lunchSetting.findUnique.mockResolvedValue({ lunchEnabled: true, lunchStartTime: utcTime(11, 0), lunchEndTime: utcTime(13, 0), lunchMinutes: 30 });
      const lacking = (day: number, className: string) => ({ classId: className, className, dayOfWeek: day, kind: 'NO_BREAK' as const });
      let reads = 0;
      // 7B lacked its Tuesday break before; after the restore 7A lacks Thursday's. The first five reads are of the week as it was, one for each weekday.
      const read = jest.spyOn(lunchReads, 'readLunchBreakRule').mockImplementation(async (_tx, input) => {
        const after = ++reads > 5;
        return { rule: { startMinutes: 660, endMinutes: 780, minutes: 30 }, standingOnBoard: () => (input.weekday === 2 ? [lacking(2, '7B')] : input.weekday === 4 && after ? [lacking(4, '7A')] : []) } as never;
      });
      try {
        const result = await service.restore(VERSION_ID, testUser());

        expect(result.warnings).toEqual([{ code: 'LUNCH_BREAK_TAKEN', params: expect.objectContaining({ className: '7A', day: 4 }) }]);
        expect(read.mock.calls.map((call) => call[1].weekday)).toEqual([1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
      } finally {
        read.mockRestore();
      }
    });

    it('404s on an unknown version without touching the timetable', async () => {
      tx.scheduleVersion.findUnique.mockResolvedValue(null);

      await expect(service.restore(VERSION_ID, testUser())).rejects.toThrow(
        new NotFoundException('Schedule version not found.'),
      );
      expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
    });

    it('takes an automatic safety snapshot before the first write to the timetable', async () => {
      arrangeRestore();

      const result = await service.restore(VERSION_ID, testUser());

      expect(tx.scheduleVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'Före återställning av "Golden master"',
            academicYearId: YEAR_ID,
            schoolId: SCHOOL_ID,
          }),
        }),
      );
      expect(result.safetyVersionId).toBe(SAFETY_ID);
      // The snapshot must exist before the first write, or a failed restore has
      // nothing to revert to.
      const snapshotOrder =
        tx.scheduleVersion.create.mock.invocationCallOrder[0];
      const firstWrite = tx.masterLesson.create.mock.invocationCallOrder[0];
      expect(snapshotOrder).toBeLessThan(firstWrite);
    });

    it('rejects a malformed snapshot before deleting anything', async () => {
      arrangeRestore({ corrupted: true });

      await expect(service.restore(VERSION_ID, testUser())).rejects.toThrow(
        new BadRequestException('Version snapshot is malformed.'),
      );
      expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
    });

    it.each([
      ['a non-clock string', '8:15am'],
      ['an hour past the day', '24:00'],
      ['a missing key', undefined],
      // Both ends of the pattern are anchored: each of these holds a valid
      // clock inside it, and toHHMM never writes either.
      ['an extra leading digit', '108:15'],
      ['seconds the snapshot never writes', '08:15:00'],
    ])(
      'rejects a snapshot with %s as a time before deleting anything',
      async (_label, startTime) => {
        // The old split(':') parser met these only after the wipe, and none
        // of them with a 400 that named the value: a missing key threw a
        // TypeError (a 500), '8:15am' became an Invalid Date that Prisma's
        // validation rejected mid-insert (the filter's anonymous 400), and
        // '24:00' rolled over into a silent 00:00 that restored the lesson at
        // midnight.
        arrangeRestore([
          minimalLesson(),
          { ...fullLesson(), startTime: startTime as string },
        ]);

        await expect(service.restore(VERSION_ID, testUser())).rejects.toThrow(
          new BadRequestException(
            `Version snapshot contains an invalid time: "${startTime}".`,
          ),
        );
        expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
        expect(tx.masterLesson.create).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a weekday of 0', { dayOfWeek: 0 }, 'weekday', '0'],
      ['a weekday of 8', { dayOfWeek: 8 }, 'weekday', '8'],
      ['a weekday that is text', { dayOfWeek: '3' as unknown as number }, 'weekday', '3'],
      ['a recurrence the column does not know', { recurrence: 'WEEKLY' as never }, 'recurrence', 'WEEKLY'],
      ['a lock that is text', { isLocked: 'yes' as unknown as boolean }, 'lock', 'yes'],
      ['a lock that is missing', { isLocked: undefined as unknown as boolean }, 'lock', 'undefined'],
    ])('rejects a snapshot with %s before deleting anything (g630 L-3)', async (_label, damage, what, shown) => {
      arrangeRestore([minimalLesson(), { ...fullLesson(), ...damage }]);

      await expect(service.restore(VERSION_ID, testUser())).rejects.toThrow(new BadRequestException(`Version snapshot contains an invalid ${what}: "${shown}".`));
      expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
    });

    it('makes the snapshot’s lessons that the year lacks, remapping every field, and does not wipe the year', async () => {
      arrangeRestore();

      await service.restore(VERSION_ID, testUser());

      // The year has no lesson here, so none is replaced (a lesson the version holds is kept under its id, and one it leaves out is deleted by id: 'in Utkast').
      expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
      expect(tx.masterLesson.create).toHaveBeenCalledTimes(2);
      expect(tx.masterLesson.create).toHaveBeenNthCalledWith(1, {
        data: {
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          teacherId: TEACHER_ID,
          coTeacherId: CO_TEACHER_ID,
          roomId: ROOM_ID,
          dayOfWeek: 1,
          startTime: utcTime(8, 15),
          endTime: utcTime(9, 0),
          isLocked: true,
          isGenerated: true,
          fromPlacement: false,
          isParked: false,
          recurrence: 'ODD_WEEKS',
          startDate: utcDate('2026-08-31'),
          endDate: utcDate('2026-12-18'),
          extraGroups: {
            create: [{ studentGroupId: EXTRA_GROUP_ID }],
          },
          participants: {
            create: [{ studentId: STUDENT_ID }],
          },
        },
      });
      // Absent optionals default: null co-teacher, no extra groups/students.
      expect(tx.masterLesson.create).toHaveBeenNthCalledWith(2, {
        data: expect.objectContaining({
          teacherId: null,
          coTeacherId: null,
          roomId: null,
          startTime: utcTime(13, 0),
          endTime: utcTime(14, 40),
          isLocked: false,
          extraGroups: { create: [] },
          participants: { create: [] },
        }),
      });
    });

    it('puts a lesson Generera wrote from a förläggning back as one (Förlagda poster, MEDEL-2 of #293)', async () => {
      arrangeRestore([{ ...fullLesson(), fromPlacement: true }, minimalLesson()]);

      await service.restore(VERSION_ID, testUser());

      // Placed, it is the next Generera's to write again; as an ordinary lock
      // it would stand beside its förläggning and refuse every Generera.
      expect(tx.masterLesson.create).toHaveBeenNthCalledWith(1, { data: expect.objectContaining({ fromPlacement: true, isLocked: true }) });
      // A snapshot from before the field is false: no förläggning existed.
      expect(tx.masterLesson.create).toHaveBeenNthCalledWith(2, { data: expect.objectContaining({ fromPlacement: false }) });
    });

    it('reads a snapshot stored before recurrence existed as every week', async () => {
      arrangeRestore([minimalLesson()]);

      await service.restore(VERSION_ID, testUser());

      // No key at all in the blob. Writing the column explicitly rather than
      // leaning on its default keeps the reading visible at the boundary.
      expect(tx.masterLesson.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          recurrence: 'ALL_WEEKS',
          startDate: null,
          endDate: null,
        }),
      });
    });

    it('reads a window whose dates were spelled as full timestamps', async () => {
      // The blob is the only copy of a snapshot, so a restore must not turn on
      // how a date was spelled when it was stored: the calendar day is what a
      // DATE column holds, and it is the first ten characters either way.
      arrangeRestore([
        {
          ...minimalLesson(),
          startDate: '2026-08-31T00:00:00.000Z',
          endDate: '2026-12-18T00:00:00.000Z',
        },
      ]);

      await service.restore(VERSION_ID, testUser());

      expect(tx.masterLesson.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          startDate: utcDate('2026-08-31'),
          endDate: utcDate('2026-12-18'),
        }),
      });
    });

    it('gives each restored lesson back the owner it was snapshotted with', async () => {
      // One of the machine's, one of a human's, restored in the same call. A
      // restore that stamped a constant would pass whichever half it guessed
      // and hand the other half to the wrong owner — after which the next
      // regeneration either deletes work nobody can get back, or preserves its
      // own output and leaves the requirement unmet for good.
      arrangeRestore([
        fullLesson(),
        { ...fullLesson(), isGenerated: false, isLocked: false },
      ]);

      await service.restore(VERSION_ID, testUser());

      expect(tx.masterLesson.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          data: expect.objectContaining({ isGenerated: true }),
        }),
      );
      expect(tx.masterLesson.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          data: expect.objectContaining({ isGenerated: false }),
        }),
      );
    });

    it('reads a snapshot stored before ownership was carried as handmade', async () => {
      arrangeRestore([minimalLesson()]);

      await service.restore(VERSION_ID, testUser());

      // No key in the blob, and no way to add one: the snapshot is the only
      // copy. False is the recoverable direction — the lesson survives the
      // next regeneration and sits on the timetable where an administrator can
      // delete it. True would let regeneration delete it instead, and
      // restoring the same version again would only stage the same deletion.
      expect(tx.masterLesson.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ isGenerated: false }),
      });
    });

    it('puts a parked lesson back on the tray, not into the slot it remembers', async () => {
      // A was lifted out of Monday 08:15 so that B could move in, and both are
      // in the snapshot at that slot. Restore A as placed and it lands on top
      // of B — teacher, room and class all booked twice — and nothing here
      // checks for a clash. B restored as parked would lose its place instead.
      arrangeRestore([
        { ...fullLesson(), isParked: true },
        { ...fullLesson(), isParked: false },
      ]);

      await service.restore(VERSION_ID, testUser());

      expect(tx.masterLesson.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          data: expect.objectContaining({ isParked: true }),
        }),
      );
      expect(tx.masterLesson.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          data: expect.objectContaining({ isParked: false }),
        }),
      );
    });

    it('puts an exemption back on the lesson it was taken from, and none on a lesson of a snapshot that has no key', async () => {
      arrangeRestore([{ ...fullLesson(), exemptFrom: ['LUNCH'] }, fullLesson(), minimalLesson()]);

      await service.restore(VERSION_ID, testUser());

      const written = tx.masterLesson.create.mock.calls.map((call: [{ data: Record<string, unknown> }]) => call[0].data);
      expect(written[0]).toMatchObject({ exemptFrom: ['LUNCH'], isLocked: true });
      expect(written[1]).not.toHaveProperty('exemptFrom');
      expect(written[2]).not.toHaveProperty('exemptFrom');
    });

    it('reads a snapshot stored before parking was carried as placed', async () => {
      arrangeRestore([minimalLesson()]);

      await service.restore(VERSION_ID, testUser());

      // No key in the blob. For a snapshot older than the tray that is exact:
      // nothing could be parked yet. For one taken since, whichever lessons
      // were on the tray are lost, and placed is the side a mistake shows on —
      // a clash on the grid, not a whole year restored onto the tray. Written
      // explicitly rather than left to the column default.
      expect(tx.masterLesson.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ isParked: false }),
      });
    });

    it('survives a round trip: what snapshot() writes, restore() reads back', async () => {
      const row = masterLessonRow({
        recurrence: 'EVEN_WEEKS',
        startDate: utcDate('2027-01-11'),
        endDate: utcDate('2027-06-11'),
        isGenerated: true,
        isParked: true,
      });
      // Snapshot the row, then feed that exact blob back into a restore. The
      // two halves have to agree on the wire format or the window is lost.
      arrangeRestore();
      timetable([row]);
      await service.create(YEAR_ID, 'Draft v1', testUser());
      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;

      arrangeRestore(lessons);
      await service.restore(VERSION_ID, testUser());

      expect(tx.masterLesson.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          recurrence: row.recurrence,
          startDate: row.startDate,
          endDate: row.endDate,
          // A generated lesson that came home as a handmade one would be the
          // regeneration's problem, one restore later.
          isGenerated: row.isGenerated,
          // And a parked one that came home placed would sit in a slot it
          // gave up, over whatever took it.
          isParked: row.isParked,
        }),
      });
    });

    it('carries recurrence into the automatic safety snapshot', async () => {
      arrangeRestore([minimalLesson()]);
      // The live timetable being replaced runs on odd weeks. If the safety
      // snapshot flattens that, undoing this restore silently doubles the
      // lesson — so the "a restore can always be reverted" promise fails.
      timetable([
        masterLessonRow({
          recurrence: 'ODD_WEEKS',
          startDate: utcDate('2026-08-31'),
          endDate: null,
        }),
      ]);

      await service.restore(VERSION_ID, testUser());

      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons[0]).toMatchObject({
        recurrence: 'ODD_WEEKS',
        startDate: '2026-08-31',
        endDate: null,
      });
    });

    it('carries ownership into the automatic safety snapshot', async () => {
      arrangeRestore([minimalLesson()]);
      // Same promise as above, for the other column: the safety snapshot is
      // what a regretted restore is undone from, and a handmade lesson that
      // came back from it as the machine's would be deleted by the first
      // regeneration after the undo — with the original already overwritten.
      timetable([
        masterLessonRow({ isGenerated: false }),
        masterLessonRow({ isGenerated: true }),
      ]);

      await service.restore(VERSION_ID, testUser());

      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons.map((lesson: VersionLesson) => lesson.isGenerated)).toEqual([
        false,
        true,
      ]);
    });

    it('carries the tray into the automatic safety snapshot', async () => {
      arrangeRestore([minimalLesson()]);
      // Undoing a restore is restoring this snapshot. If it forgot the tray,
      // the undo would put every lesson that was set aside when the restore ran
      // back into a slot that may since have been given to another lesson.
      timetable([
        masterLessonRow({ isParked: true }),
        masterLessonRow({ isParked: false }),
      ]);

      await service.restore(VERSION_ID, testUser());

      const { lessons } = tx.scheduleVersion.create.mock.calls[0][0].data;
      expect(lessons.map((lesson: VersionLesson) => lesson.isParked)).toEqual([
        true,
        false,
      ]);
    });

    it('records the restore in the change log with the actor and safety id', async () => {
      arrangeRestore();

      await service.restore(VERSION_ID, testUser({ userId: USER_ID }));

      expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          actorId: USER_ID,
          action: 'RESTORE',
          after: {
            versionId: VERSION_ID,
            versionName: 'Golden master',
            restoredLessons: 2,
            safetyVersionId: SAFETY_ID,
          },
        },
      });
    });

    it('logs a null actor when the principal has no userId', async () => {
      arrangeRestore();

      await service.restore(VERSION_ID, testUser({ userId: undefined }));

      expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ actorId: null }),
        }),
      );
    });

    it('returns the restored count and runs under the caller’s RLS context', async () => {
      arrangeRestore();
      const user = testUser();

      await expect(service.restore(VERSION_ID, user)).resolves.toEqual({
        restoredLessons: 2,
        safetyVersionId: SAFETY_ID,
      });
      // With a time limit of its own: a restore of a year with tens of thousands of published rows is not a hand edit's 15 s.
      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function), { timeoutMs: 60_000 });
      expect(prisma.withSystemTransaction).not.toHaveBeenCalled();
    });

    it('restores an empty snapshot to an empty timetable', async () => {
      arrangeRestore([]);

      await expect(service.restore(VERSION_ID, testUser())).resolves.toEqual({
        restoredLessons: 0,
        safetyVersionId: SAFETY_ID,
      });
      expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
    });

    /*
     * DIRECT, and the year has published rows (E9, g520 M-3, g522 M-4 and M-5). The calendar rows hang on the masters by an ON DELETE SET NULL
     * key, so a restore that deletes and recreates the masters strands them. The database probe (probe-aterstallning-direkt.ts) shows what the
     * calendar looks like after; here is the order of the writes and what is asked of whom, which a faked client can hold.
     */
    describe('in Direkt, with published rows', () => {
      const OLD_A = '10000000-0000-4000-8000-00000000000a';
      const OLD_B = '10000000-0000-4000-8000-00000000000b';
      const OLD_C = '10000000-0000-4000-8000-00000000000c';
      const NEW_A = '20000000-0000-4000-8000-00000000000a';
      const NEW_B = '20000000-0000-4000-8000-00000000000b';
      const OTHER_SUBJECT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      /** The lesson that stays as it is: Monday. */
      const mondayRow = () => ({ id: OLD_A, ...masterLessonRow({ dayOfWeek: 1, extraGroups: [], participants: [] }) });
      /** The lesson the version has on another day: Friday now, Thursday in the version. */
      const fridayRow = () => ({ id: OLD_B, ...masterLessonRow({ dayOfWeek: 5, extraGroups: [], participants: [] }) });
      /** The lesson the version leaves out: another subject, so nothing in the version is it moved. */
      const leavingRow = () => ({ id: OLD_C, ...masterLessonRow({ dayOfWeek: 2, subjectId: OTHER_SUBJECT, extraGroups: [], participants: [] }) });
      /** A row of the table as a version holds it. */
      const asVersionLesson = (row: ReturnType<typeof mondayRow>, over: Partial<VersionLesson> = {}): VersionLesson => ({
        subjectId: row.subjectId,
        studentGroupId: row.studentGroupId,
        teacherId: row.teacherId,
        coTeacherId: row.coTeacherId,
        roomId: row.roomId,
        dayOfWeek: row.dayOfWeek,
        startTime: '08:05',
        endTime: '09:30',
        isLocked: row.isLocked,
        isGenerated: row.isGenerated,
        isParked: row.isParked,
        recurrence: row.recurrence,
        startDate: null,
        endDate: null,
        extraGroupIds: [],
        studentIds: [],
        ...over,
      });
      /**
       * The Friday lesson's rows as the move reads them: the Friday of 2096-11-09 and the next, at 08:05 Stockholm time, in the room, with the lead. They hang on
       * the lesson that is moved, which keeps its id (C of g534).
       */
      const fridayRows = () =>
        ['2096-11-09', '2096-11-16'].map((day, index) => ({
          id: `row-${index}`,
          masterLessonId: OLD_B,
          date: utcDate(day),
          startsAt: new Date(`${day}T06:05:00.000Z`),
          endsAt: new Date(`${day}T07:30:00.000Z`),
          roomId: ROOM_ID,
          teachers: [{ teacherId: TEACHER_ID, role: 'LEAD' }],
        }));
      let rawSeen: string[];
      const given = (input: {
        mode?: 'DIRECT' | 'DRAFT';
        calendarRows?: boolean;
        answered?: boolean;
        /** The rows of the moved lesson the move finds. */
        rows?: ReturnType<typeof fridayRows>;
        /** The rows a lesson on the tray did not have when the version was saved. */
        tray?: number;
        /** What the count of lessons the restore laid with no row ahead answers. */
        unlaid?: number;
        /** The rows a lesson that is left out loses. */
        swept?: number;
        /** The lesson those rows hung on (the one that is left out, by default). */
        sweptFrom?: string;
        /** The rows that stand under the lessons that are kept. */
        kept?: number;
        /** The rows somebody had worked on among those the restore can take or move, and how many of them are still there after. */
        handWorked?: string[];
        /** How many pupils' moves for the day hang on each of those rows. */
        pupilMoves?: Record<string, number>;
        handWorkedLeft?: number;
        /** Of the hand-worked rows, how many are still in the calendar but have let go of a pupil's move (they are not in `handWorkedLeft`). */
        lapsedRows?: number;
        published?: boolean;
      }) => {
        rawSeen = [];
        tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => {
          const text = (query.strings ?? []).join('?');
          rawSeen.push(text);
          if (/enter_grundschema_write/.test(text)) return [{ mode: input.mode ?? 'DIRECT' }];
          if (/direct_reach_facts/.test(text)) {
            return input.published === false
              ? []
              : [
                  {
                    publishedAt: new Date('2026-08-01T10:00:00Z'),
                    validFrom: new Date('2026-08-01T00:00:00Z'),
                    validTo: new Date('2027-06-11T00:00:00Z'),
                    acknowledgedAt: null,
                    answered: input.answered ?? false,
                  },
                ];
          }
          if (/AS "count" FROM "MasterLessons"/.test(text)) return [{ count: input.unlaid ?? 0 }];
          if (/h\("id", "keeps"\)/.test(text)) return Array.from({ length: input.tray ?? 0 }, () => ({ masterLessonId: OLD_A }));
          if (/DELETE FROM "CalendarLessons" c/.test(text)) return Array.from({ length: input.swept ?? 0 }, () => ({ masterLessonId: input.sweptFrom ?? OLD_C }));
          if (/WITH reconcilable AS/.test(text)) return (input.handWorked ?? []).map((id) => ({ id, pupilMoves: input.pupilMoves?.[id] ?? 0 }));
          if (/json_agg/.test(text)) return input.rows ?? [];
          if (/AS "present"/.test(text)) return [{ present: (input.handWorkedLeft ?? 0) + (input.lapsedRows ?? 0), intact: input.handWorkedLeft ?? 0 }];
          return [];
        });
        tx.$executeRaw.mockResolvedValue(0);
        tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
        tx.calendarLesson.findFirst.mockResolvedValue(input.calendarRows === false ? null : { id: 'row-1' });
        // A lesson the version holds unchanged is not made again: what is made is the lesson that moved, here the Friday lesson (NEW_B).
        tx.calendarLesson.count.mockResolvedValue(input.kept ?? 0);
        tx.masterLesson.create.mockResolvedValue({ id: NEW_B });
      };
      const sqlOf = (call: unknown[]): string => ((call[0] as { strings?: readonly string[] }).strings ?? []).join('?');
      const executed = (fragment: string) => tx.$executeRaw.mock.calls.find((call) => sqlOf(call).includes(fragment));

      describe('a lesson the version has on the tray keeps the rows it had when the version was saved, and no others (S2)', () => {
        const trayDelete = () => tx.$queryRaw.mock.calls.filter((call) => /h\("id", "keeps"\)/.test(sqlOf(call)));
        const valuesOf = (call: unknown[]) => (call[0] as { values: unknown[] }).values;
        /** The held lessons and what each may keep, as the statement has them. */
        const held = () => [valuesOf(trayDelete()[0]!)[0], (valuesOf(trayDelete()[0]!)[1] as string[]).map((keeps) => JSON.parse(keeps))];
        const none = { lesson: OLD_A, weeks: [] };

        it('asks for the rows outside the recorded weeks, of the lesson that has the rows now, and reads their hand work also when the lesson is not moved', async () => {
          // Monday stands on the tray now and in the version, at the same day and hour: nothing about the lesson is written, and its rows are still held to the version.
          arrangeRestore([asVersionLesson({ ...mondayRow(), isParked: true }, { calendarWeeks: { lesson: OLD_A, weeks: [{ from: '2096-11-05', to: '2096-11-12' }] } })]);
          timetable([{ ...mondayRow(), isParked: true }]);
          given({ answered: true });

          await service.restore(VERSION_ID, testUser());

          expect(trayDelete()).toHaveLength(1);
          expect(held()).toEqual([[OLD_A], [{ weeks: [{ from: '2096-11-05', to: '2096-11-12' }] }]]);
          const read = tx.$queryRaw.mock.calls.find((call) => /WITH reconcilable AS/.test(sqlOf(call)))!;
          expect(valuesOf(read)[0]).toEqual([OLD_A]);
          expect(tx.masterLesson.update).not.toHaveBeenCalled();
        });

        it('says how many of the lessons it made or lifted from the tray have no row ahead, and asks of those only (g799b)', async () => {
          const extra = asVersionLesson(mondayRow(), { dayOfWeek: 3, subjectId: OTHER_SUBJECT });
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow()), extra]);
          timetable([mondayRow(), { ...fridayRow(), isParked: true }]);
          given({ answered: true, unlaid: 2 });

          const result = await service.restore(VERSION_ID, testUser());

          expect(result.calendar).toMatchObject({ unlaid: 2 });
          const asked = tx.$queryRaw.mock.calls.find((call) => /AS "count" FROM "MasterLessons"/.test(sqlOf(call)))!;
          expect(valuesOf(asked)[0]).toEqual(['made-0', OLD_B]);
          expect(sqlOf(asked)).toContain('"outcome" = \'PUBLISHED\'');
        });

        it('asks nothing and says nothing of it when the restore made and lifted nothing', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow()]);
          given({ answered: true, unlaid: 7 });

          const result = await service.restore(VERSION_ID, testUser());

          expect(result.calendar).not.toHaveProperty('unlaid');
          expect(tx.$queryRaw.mock.calls.some((call) => /AS "count" FROM "MasterLessons"/.test(sqlOf(call)))).toBe(false);
        });

        it('leaves a lesson that had no row with none: the recorded weeks are empty', async () => {
          arrangeRestore([asVersionLesson(mondayRow(), { isParked: true, calendarWeeks: none })]);
          timetable([mondayRow()]);
          given({ answered: true });

          await service.restore(VERSION_ID, testUser());

          expect(held()).toEqual([[OLD_A], [{ weeks: [] }]]);
        });

        it('takes the rows made since the save where the version was saved before the weeks were recorded', async () => {
          arrangeRestore([asVersionLesson(mondayRow(), { isParked: true })]);
          timetable([mondayRow()]);
          given({ answered: true });

          await service.restore(VERSION_ID, testUser());

          expect(sqlOf(trayDelete()[0]!)).toContain('c."createdAt" <=');
          expect(held()).toEqual([[OLD_A], [{ until: CREATED_AT.toISOString() }]]);
        });

        it('counts the rows that go with the removed ones, and asks nothing of the calendar for a version with nothing on the tray', async () => {
          arrangeRestore([asVersionLesson(mondayRow(), { isParked: true, calendarWeeks: none })]);
          timetable([mondayRow()]);
          given({ answered: true, tray: 3 });

          const result = await service.restore(VERSION_ID, testUser());

          expect(result.calendar).toMatchObject({ removed: 3 });

          tx.$queryRaw.mockClear();
          arrangeRestore([asVersionLesson(mondayRow())]);
          given({ answered: true });
          await service.restore(VERSION_ID, testUser());
          expect(trayDelete()).toHaveLength(0);
        });
      });

      it('reads the hand work first, takes the rows of a lesson that is left out and deletes the lesson, then writes the lesson that moved over in place and moves its rows', async () => {
        arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
        timetable([mondayRow(), fridayRow(), leavingRow()]);
        given({ rows: fridayRows(), swept: 6, handWorked: ['row-0', 'x', 'y'], handWorkedLeft: 1, answered: true });

        const result = await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 2 });

        // Two rows moved (each Friday row to the Thursday before it), six taken with the lesson that is left out, and of the three somebody had
        // worked on two are gone.
        expect(result).toEqual({
          restoredLessons: 2,
          safetyVersionId: SAFETY_ID,
          calendar: { kept: 0, moved: 2, removed: 6, handChanged: 2, lapsed: 0, told: 0 },
        });
        // Nothing is made: the unchanged lesson is the lesson it was, and the lesson that moved is written over under its id, the one column that differs. Its
        // rows never leave it, so there is nothing to relink (C of g534: before, a new lesson was made and every row put under it).
        expect(tx.masterLesson.create).not.toHaveBeenCalled();
        expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
        expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: OLD_B }, data: { dayOfWeek: 4 } });
        expect(tx.$executeRaw.mock.calls.some((call) => sqlOf(call).includes('SET "masterLessonId"'))).toBe(false);
        // The moved lesson's rows are found under its id, as the rows a hand edit may still move (one statement, with their teachers: a
        // relation read binds a parameter per row), and written by one statement.
        const found = tx.$queryRaw.mock.calls.find((call) => /json_agg/.test(sqlOf(call)))!;
        expect((found[0] as { values: unknown[] }).values[0]).toEqual([OLD_B]);
        expect(sqlOf(found)).toContain(`"status" = 'SCHEDULED'`);
        expect(sqlOf(found)).toContain('NOT EXISTS (SELECT 1 FROM "AttendanceRecords"');
        const write = executed('SET "date" = u."date"')!;
        // The first value is the stamp (updatedAt, the API's clock: E9, g558 L-6); the arrays follow it.
        expect((write[0] as { values: unknown[][] }).values[1]).toEqual(['row-0', 'row-1']);
        expect((write[0] as { values: unknown[][] }).values[2]).toEqual(['2096-11-08', '2096-11-15']);
        // The Friday lesson is NOT swept (its rows moved): only the lesson that is left out is, and by the same rule as a hand deletion.
        const sweep = tx.$queryRaw.mock.calls.find((call) => /DELETE FROM "CalendarLessons" c/.test(sqlOf(call)))!;
        expect((sweep[0] as { values: unknown[] }).values[0]).toEqual([OLD_C]);
        expect(sqlOf(sweep)).toContain(`"status" = 'SCHEDULED'`);
        expect(sqlOf(sweep)).toContain('NOT EXISTS (SELECT 1 FROM "AttendanceRecords"');
        expect(sqlOf(sweep)).toContain('RETURNING');
        // Only the lesson the version has no counterpart for goes, by id.
        expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { academicYearId: YEAR_ID, id: { in: [OLD_C] } } });

        const handWork = tx.$queryRaw.mock.invocationCallOrder[tx.$queryRaw.mock.calls.findIndex((call) => /WITH reconcilable AS/.test(sqlOf(call)))]!;
        const order = {
          handWork,
          write: tx.masterLesson.update.mock.invocationCallOrder[0]!,
          move: tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.indexOf(write)]!,
          sweep: tx.$queryRaw.mock.invocationCallOrder[tx.$queryRaw.mock.calls.indexOf(sweep)]!,
          wipe: tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!,
        };
        // The hand work is read first, while the rows hang on the lessons they were made from and before a lesson is written over (a row's room is compared with
        // its lesson's, which the write changes). The rows of the lesson that goes are taken, then the lesson goes, both before a lesson is written over or a row
        // moved (g543 L-2): the rows are found by their lesson, so the lesson cannot go first.
        expect(order.handWork).toBeLessThan(order.sweep);
        expect(order.sweep).toBeLessThan(order.wipe);
        expect(order.wipe).toBeLessThan(order.write);
        expect(order.write).toBeLessThan(order.move);
      });

      describe('the plans of the keys (E9, L-1, g580): a restore that only moves lessons throws them away too, once', () => {
        /** `n` lessons of `n` classes on Friday, each of which the version holds on Thursday: moved, none taken and none made. */
        const fridays = (n: number) =>
          Array.from({ length: n }, (_, index) => ({
            id: `10000000-0000-4000-8000-00000000010${index}`,
            ...masterLessonRow({ dayOfWeek: 5, studentGroupId: `40000000-0000-4000-8000-00000000010${index}`, extraGroups: [], participants: [] }),
          }));
        // A tagged template (the helper's DISCARD PLANS) arrives as an array of strings, a Prisma.sql as an object with them.
        const discards = () => tx.$executeRaw.mock.calls.filter((call) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : sqlOf(call)).trim() === 'DISCARD PLANS');

        it('sends DISCARD PLANS before the rows of five moved lessons are written (215 rows), and nothing for four (172)', async () => {
          const five = fridays(5);
          arrangeRestore(five.map((row) => asVersionLesson(row, { dayOfWeek: 4 })));
          timetable(five);
          given({ rows: [], answered: true });
          await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });
          expect(discards()).toHaveLength(1);
          expect(tx.masterLesson.update).toHaveBeenCalledTimes(5);
          // Before the rows are found to be moved (moveRows reads them first), and after the lessons are written over: the rows are what the plans are for.
          const discardAt = tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.indexOf(discards()[0]!)]!;
          const rowsRead = tx.$queryRaw.mock.invocationCallOrder[tx.$queryRaw.mock.calls.findIndex((call) => /json_agg/.test(sqlOf(call)))]!;
          expect(discardAt).toBeLessThan(rowsRead);
          expect(discardAt).toBeGreaterThan(tx.masterLesson.update.mock.invocationCallOrder[4]!);

          jest.clearAllMocks();
          const four = fridays(4);
          arrangeRestore(four.map((row) => asVersionLesson(row, { dayOfWeek: 4 })));
          timetable(four);
          given({ rows: [], answered: true });
          await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });
          expect(discards()).toHaveLength(0);
        });

        it('analyses the parents before the read of the hand work, which joins the rows with their lessons (g626): from 200 rows of what moves and goes together, and not for 172', async () => {
          const analyses = () => tx.$executeRaw.mock.calls.filter((call) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : sqlOf(call)).trim() === 'SELECT app.analyze_lesson_parents()');
          const five = fridays(5);
          arrangeRestore(five.map((row) => asVersionLesson(row, { dayOfWeek: 4 })));
          timetable(five);
          given({ rows: [], answered: true });
          await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });
          const first = tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.indexOf(analyses()[0]!)]!;
          const handWork = tx.$queryRaw.mock.invocationCallOrder[tx.$queryRaw.mock.calls.findIndex((call) => /WITH reconcilable AS/.test(sqlOf(call)))]!;
          expect(first).toBeLessThan(handWork);

          jest.clearAllMocks();
          const four = fridays(4);
          arrangeRestore(four.map((row) => asVersionLesson(row, { dayOfWeek: 4 })));
          timetable(four);
          given({ rows: [], answered: true });
          await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });
          expect(analyses()).toHaveLength(0);
        });

        /** `n` lessons the version leaves out (another subject than any it holds): taken with their rows, and the lessons deleted. */
        const leaving = (n: number) =>
          Array.from({ length: n }, (_, index) => ({
            id: `10000000-0000-4000-8000-00000000020${index}`,
            ...masterLessonRow({ dayOfWeek: 2, subjectId: `5000000${index}-0000-4000-8000-000000000000`, studentGroupId: `40000000-0000-4000-8000-00000000020${index}`, extraGroups: [], participants: [] }),
          }));

        it('sends DISCARD PLANS once, before the rows of five lessons that are left out (215 rows) are taken, and it is the only one when five others also moved', async () => {
          const out = leaving(5);
          const moved = fridays(5);
          arrangeRestore(moved.map((row) => asVersionLesson(row, { dayOfWeek: 4 })));
          timetable([...out, ...moved]);
          given({ rows: [], swept: 0, answered: true });
          await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });
          const texts = tx.$executeRaw.mock.calls.map((call) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : sqlOf(call)).trim());
          expect(texts.filter((text) => text === 'DISCARD PLANS')).toHaveLength(1);
          const discardAt = tx.$executeRaw.mock.invocationCallOrder[texts.indexOf('DISCARD PLANS')]!;
          expect(discardAt).toBeLessThan(tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!);

          jest.clearAllMocks();
          const four = leaving(4);
          arrangeRestore([]);
          timetable(four);
          given({ rows: [], swept: 0, answered: true });
          await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });
          expect(discards()).toHaveLength(0);
        });

        it('analyses the parents before the read of the hand work also when nothing moves and the lessons only go: that read joins the rows of the lessons that go with their lessons too (g629)', async () => {
          const analyses = () => tx.$executeRaw.mock.calls.filter((call) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : sqlOf(call)).trim() === 'SELECT app.analyze_lesson_parents()');
          const handWork = () => tx.$queryRaw.mock.invocationCallOrder[tx.$queryRaw.mock.calls.findIndex((call) => /WITH reconcilable AS/.test(sqlOf(call)))]!;
          const five = leaving(5);
          arrangeRestore([]);
          timetable(five);
          given({ rows: [], swept: 0, answered: true });
          await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });
          // The restore's own analysis before the removals comes after the read, so the first of them is the one this is about.
          expect(analyses().length).toBeGreaterThan(0);
          expect(tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.indexOf(analyses()[0]!)]!).toBeLessThan(handWork());

          jest.clearAllMocks();
          const four = leaving(4);
          arrangeRestore([]);
          timetable(four);
          given({ rows: [], swept: 0, answered: true });
          await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });
          expect(analyses()).toHaveLength(0);
        });
      });

      describe('a lesson the version holds unchanged or in another place is the lesson the year has (SS12000: its id is its activity\'s id)', () => {
        it('is not made again, and it is not deleted: a restore of what the school has makes, moves and deletes nothing', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
          timetable([mondayRow(), fridayRow()]);
          given({ answered: true, kept: 87 });

          const result = await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.$executeRaw.mock.calls.some((call) => sqlOf(call).includes('SET "masterLessonId"'))).toBe(false);
          expect(tx.masterLesson.update).not.toHaveBeenCalled();
          // Nothing of the year goes: every lesson of it is kept, so there is nothing to delete.
          expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
          // The rows that stand under the kept lessons are counted, not moved.
          expect(tx.calendarLesson.count).toHaveBeenCalledWith({ where: { masterLessonId: { in: [OLD_A, OLD_B] } } });
          expect(result.calendar).toMatchObject({ kept: 87, moved: 0, removed: 0, told: 0 });
        });

        it('makes only the lessons that are new, writes the lesson that moved over under its id, and deletes only the lessons that went', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 }), asVersionLesson(mondayRow(), { dayOfWeek: 3, subjectId: OTHER_SUBJECT })]);
          timetable([mondayRow(), fridayRow()]);
          given({ rows: fridayRows(), answered: true });

          await service.restore(VERSION_ID, testUser());

          // One made: the lesson that is new; Monday's lesson is the lesson it was and the Friday lesson is a Thursday one under its own id (C of g534: it was
          // made anew, and its rows relinked, before). Nothing goes: the version has a counterpart for every lesson of the year.
          expect(tx.masterLesson.create).toHaveBeenCalledTimes(1);
          expect(tx.masterLesson.create).toHaveBeenCalledWith({ data: expect.objectContaining({ subjectId: OTHER_SUBJECT, dayOfWeek: 3 }) });
          expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: OLD_B }, data: { dayOfWeek: 4 } });
          expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
        });

        it('sets the lock, the owner, the förläggning and the exemptions of the version on a lesson it keeps, where they differ, and writes nothing where they do not', async () => {
          // The year's Monday lesson is locked, and handmade; the version has it unlocked, generated, from a förläggning and with an exemption.
          arrangeRestore([{ ...asVersionLesson(mondayRow()), isLocked: false, isGenerated: true, fromPlacement: true, exemptFrom: ['FRAME'] } as VersionLesson]);
          // Another lesson of the year first, one that already looks like the version's: the lesson is found by its id, not by its place in the list.
          timetable([{ ...leavingRow(), isLocked: false, isGenerated: true, fromPlacement: true, exemptFrom: ['FRAME'] }, { ...mondayRow(), isLocked: true, isGenerated: false, fromPlacement: false, exemptFrom: [] }]);
          given({ answered: true });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
          expect(tx.masterLesson.update).toHaveBeenCalledWith({
            where: { id: OLD_A },
            data: { isLocked: false, isGenerated: true, fromPlacement: true, exemptFrom: ['FRAME'] },
          });
        });

        it('writes the lesson that moved over with the lock, the owner, the förläggning and the exemptions of the version too, and says before the first write that it decides the exemptions (C of g534)', async () => {
          arrangeRestore([{ ...asVersionLesson(fridayRow(), { dayOfWeek: 4 }), isLocked: true, isGenerated: true, fromPlacement: true, exemptFrom: ['LUNCH'] } as VersionLesson]);
          timetable([{ ...fridayRow(), isLocked: false, isGenerated: false, fromPlacement: false, exemptFrom: ['FRAME'] }]);
          given({ rows: fridayRows(), answered: true });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.masterLesson.update).toHaveBeenCalledWith({
            where: { id: OLD_B },
            data: { dayOfWeek: 4, isLocked: true, isGenerated: true, fromPlacement: true, exemptFrom: ['LUNCH'] },
          });
          // The trigger that ends an exemption when a lesson changes day must not decide: it is said in the transaction before the lesson is written.
          const says = tx.$executeRaw.mock.calls.findIndex((call) => (call[0] as readonly string[]).join('?').includes('app.keep_exemptions'));
          expect(says).toBeGreaterThanOrEqual(0);
          expect(tx.$executeRaw.mock.invocationCallOrder[says]!).toBeLessThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
        });

        it('says nothing about the exemptions and writes nothing for a restore that changes nothing', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
          timetable([mondayRow(), fridayRow()]);
          given({ answered: true });

          await service.restore(VERSION_ID, testUser());

          const tagged = (call: unknown[]) => (Array.isArray(call[0]) ? (call[0] as string[]).join('?') : '');
          expect(tx.$executeRaw.mock.calls.some((call) => tagged(call).includes('app.keep_exemptions'))).toBe(false);
          expect(tx.masterLesson.update).not.toHaveBeenCalled();
        });

        it('writes the version\'s exemption where it is another one of as many names (FRAME in the year, LUNCH in the version): a set is not the same set for having the same size (g531)', async () => {
          arrangeRestore([{ ...asVersionLesson(mondayRow()), exemptFrom: ['LUNCH'] } as VersionLesson]);
          timetable([{ ...mondayRow(), exemptFrom: ['FRAME'] }]);
          given({ answered: true });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: OLD_A }, data: { exemptFrom: ['LUNCH'] } });
        });

        it('keeps a lesson whose exemptions are the same set in another order, without a write', async () => {
          // The row holds them in the order somebody wrote them in; the version's are read in the order of the rules.
          arrangeRestore([{ ...asVersionLesson(mondayRow()), exemptFrom: ['LUNCH', 'FRAME'] } as VersionLesson]);
          timetable([{ ...mondayRow(), exemptFrom: ['LUNCH', 'FRAME'] }]);
          given({ answered: true });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.update).not.toHaveBeenCalled();
        });
      });

      /**
       * g518 L-9: a lesson is the same lesson only if EVERY field a version carries is the same. One entry for each key of VersionLesson (a key added to the
       * interface is a type error here until it has its entry), and for each the year's Monday lesson against a version that has just that field different:
       * the restore must write the version's value, by writing the lesson again (a field `templateKey` leaves out, set where it differs) or by making it
       * anew. A lesson that kept its old value without a word would write nothing at all.
       *
       * Except the band, `id` and `splitOfId` (E6-2b, del 3): they say how the lessons of the version are joined and are no part of what a lesson is, so they decide no
       * lesson's sameness. They are read through the pairing, and have their own tests ("the band of a version"). `removed` is what Ta bort i mängd noted for its Ångra,
       * and a restore reads none of it. `calendarWeeks` is about the lesson's rows and not the lesson: it decides which of them stay ("a lesson on the tray").
       */
      describe.each(['DIRECT', 'DRAFT'] as const)('every field a version carries decides whether a lesson is the same (g518 L-9), in %s', (mode) => {
        type Written = Record<string, any>;
        const FIELDS: Record<Exclude<keyof VersionLesson, 'id' | 'splitOfId' | 'removed' | 'calendarWeeks'>, { change: Partial<VersionLesson>; wrote: (data: Written) => unknown; expected: unknown }> = {
          subjectId: { change: { subjectId: OTHER_SUBJECT }, wrote: (d) => d.subjectId, expected: OTHER_SUBJECT },
          studentGroupId: { change: { studentGroupId: EXTRA_GROUP_ID }, wrote: (d) => d.studentGroupId, expected: EXTRA_GROUP_ID },
          teacherId: { change: { teacherId: CO_TEACHER_ID }, wrote: (d) => d.teacherId, expected: CO_TEACHER_ID },
          coTeacherId: { change: { coTeacherId: CO_TEACHER_ID }, wrote: (d) => d.coTeacherId, expected: CO_TEACHER_ID },
          roomId: { change: { roomId: null }, wrote: (d) => d.roomId, expected: null },
          dayOfWeek: { change: { dayOfWeek: 3 }, wrote: (d) => d.dayOfWeek, expected: 3 },
          startTime: { change: { startTime: '08:10' }, wrote: (d) => d.startTime.toISOString(), expected: '1970-01-01T08:10:00.000Z' },
          endTime: { change: { endTime: '09:35' }, wrote: (d) => d.endTime.toISOString(), expected: '1970-01-01T09:35:00.000Z' },
          isLocked: { change: { isLocked: false }, wrote: (d) => d.isLocked, expected: false },
          recurrence: { change: { recurrence: 'ODD_WEEKS' }, wrote: (d) => d.recurrence, expected: 'ODD_WEEKS' },
          isGenerated: { change: { isGenerated: true }, wrote: (d) => d.isGenerated, expected: true },
          fromPlacement: { change: { fromPlacement: true }, wrote: (d) => d.fromPlacement, expected: true },
          isParked: { change: { isParked: true }, wrote: (d) => d.isParked, expected: true },
          exemptFrom: { change: { exemptFrom: ['FRAME'] }, wrote: (d) => d.exemptFrom, expected: ['FRAME'] },
          startDate: { change: { startDate: '2096-09-01' }, wrote: (d) => d.startDate.toISOString().slice(0, 10), expected: '2096-09-01' },
          endDate: { change: { endDate: '2097-01-01' }, wrote: (d) => d.endDate.toISOString().slice(0, 10), expected: '2097-01-01' },
          extraGroupIds: { change: { extraGroupIds: [EXTRA_GROUP_ID] }, wrote: (d) => d.extraGroups.create.map((group: { studentGroupId: string }) => group.studentGroupId), expected: [EXTRA_GROUP_ID] },
          studentIds: { change: { studentIds: [STUDENT_ID] }, wrote: (d) => d.participants.create.map((pupil: { studentId: string }) => pupil.studentId), expected: [STUDENT_ID] },
        };

        it.each(Object.keys(FIELDS) as Array<keyof typeof FIELDS>)('%s: a lesson that differs in it only is written again or made anew with the version\'s value', async (field) => {
          const { change, wrote, expected } = FIELDS[field];
          arrangeRestore([{ ...asVersionLesson(mondayRow()), ...change }]);
          timetable([mondayRow()]);
          given({ answered: true, mode });

          await service.restore(VERSION_ID, testUser());

          const created = tx.masterLesson.create.mock.calls[0]?.[0]?.data as Written | undefined;
          const updated = tx.masterLesson.update.mock.calls[0]?.[0]?.data as Written | undefined;
          const data = created ?? updated;
          expect(data).toBeDefined();
          expect(wrote(data!)).toEqual(expected);
        });

        it('keeps the lesson as it is, with no write, when no field differs: the same lesson, not made again', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow()]);
          given({ answered: true, mode });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.masterLesson.update).not.toHaveBeenCalled();
        });
      });

      it('asks the hand work of the lessons that can be taken or moved, and none of a lesson that stays as it is', async () => {
        arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
        timetable([mondayRow(), fridayRow(), leavingRow()]);
        given({ rows: fridayRows(), answered: true });

        await service.restore(VERSION_ID, testUser());

        const read = tx.$queryRaw.mock.calls.find((call) => /WITH reconcilable AS/.test(sqlOf(call)))!;
        // The Friday lesson (moved) and the left-out lesson, not the Monday lesson; and the same instant the rest of the restore asks "has it begun" at.
        expect((read[0] as { values: unknown[] }).values.slice(0, 1)).toEqual([[OLD_B, OLD_C]]);
        const found = tx.$queryRaw.mock.calls.find((call) => /json_agg/.test(sqlOf(call)))!;
        const moves = (found[0] as { values: unknown[] }).values[1] as Date;
        expect(moves).toBeInstanceOf(Date);
        expect((read[0] as { values: unknown[] }).values[1]).toBe(moves);
        const sweep = tx.$queryRaw.mock.calls.find((call) => /DELETE FROM "CalendarLessons" c/.test(sqlOf(call)))!;
        expect((sweep[0] as { values: unknown[] }).values[1]).toBe(moves);
      });

      it('holds the rows it counts hand work on FOR UPDATE, as a statement of its own before the count: a vikarie put on a row after the count would be swept unseen (g527)', async () => {
        arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
        timetable([mondayRow(), fridayRow(), leavingRow()]);
        given({ rows: fridayRows(), answered: true });

        await service.restore(VERSION_ID, testUser());

        const calls = tx.$queryRaw.mock.calls;
        const held = calls.findIndex((call) => sqlOf(call).includes('FOR UPDATE OF c'));
        const counted = calls.findIndex((call) => /WITH reconcilable AS/.test(sqlOf(call)));
        expect(held).toBeGreaterThanOrEqual(0);
        // A statement of its own and before the read: the read is then a snapshot that sees what committed while the hold waited.
        expect(held).not.toBe(counted);
        expect(tx.$queryRaw.mock.invocationCallOrder[held]!).toBeLessThan(tx.$queryRaw.mock.invocationCallOrder[counted]!);
        expect(sqlOf(calls[held]!)).toContain('ORDER BY c."id" FOR UPDATE OF c');
        // The same rows as are counted: the lessons that can lose rows, and the same instant.
        const heldValues = (calls[held]![0] as { values: unknown[] }).values;
        const countedValues = (calls[counted]![0] as { values: unknown[] }).values;
        expect(heldValues.slice(0, 2)).toEqual(countedValues.slice(0, 2));
        expect(heldValues[0]).toEqual([OLD_B, OLD_C]);
        // Before the first lesson is written over: the window is the whole of the restore.
        expect(tx.$queryRaw.mock.invocationCallOrder[held]!).toBeLessThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
      });

      it('holds the year\'s lessons FOR UPDATE before it writes one or moves a row: a publication that has rows in flight under them is waited for, not stranded (g522)', async () => {
        arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
        timetable([mondayRow(), fridayRow()]);
        given({ answered: true });

        await service.restore(VERSION_ID, testUser());

        const locked = tx.$queryRaw.mock.calls.findIndex((call) => sqlOf(call).includes('FOR UPDATE'));
        expect(locked).toBeGreaterThanOrEqual(0);
        const lockOrder = tx.$queryRaw.mock.invocationCallOrder[locked]!;
        expect(lockOrder).toBeLessThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
        // And before the safety version reads them, so that a hand edit that commits while the restore waits for its row is in the version the restore leaves (g543).
        expect(lockOrder).toBeLessThan(tx.scheduleVersion.create.mock.invocationCallOrder[0]!);
        expect((tx.$queryRaw.mock.calls[locked]![0] as { values: unknown[] }).values).toEqual([YEAR_ID]);
      });

      it('writes what the calendar did into the log of the restore', async () => {
        arrangeRestore([asVersionLesson(mondayRow())]);
        timetable([mondayRow(), leavingRow()]);
        given({ swept: 40, handWorked: ['a', 'b', 'c'], handWorkedLeft: 0, answered: true });

        await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 3 });

        expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ after: expect.objectContaining({ calendar: { kept: 0, moved: 0, removed: 40, handChanged: 3, lapsed: 0, told: 0 } }) }),
        });
      });

      describe('the families are told of what the restore moved or took (g527)', () => {
        /** The two lessons that reach people: the one the version leaves out (Tuesday, svenska) and the Friday lesson it moves to Thursday (matte). */
        const reaching = () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
          timetable([mondayRow(), fridayRow(), leavingRow()]);
          tx.subject.findMany.mockResolvedValue([
            { id: SUBJECT_ID, name: 'Matematik' },
            { id: OTHER_SUBJECT, name: 'Svenska' },
          ]);
        };

        it('tells each person once, by the first lesson of the week that reaches them: a lesson that went by the place it had, a moved lesson by its place now', async () => {
          const teachers = jest.spyOn(teacherNotices, 'tellTeachers');
          reaching();
          given({ rows: fridayRows(), swept: 6, answered: true });
          // In the order the lessons are asked: Tuesday's (the one that went), then Thursday's (the one that moved). p1 is on both.
          notifications.recipientsPerLesson.mockResolvedValue([
            ['p1', 'g1'],
            ['p1', 'p2'],
          ]);

          const result = await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 0 });

          expect(notifications.recipientsPerLesson).toHaveBeenCalledWith(tx, [
            { subjectId: OTHER_SUBJECT, groupIds: [GROUP_ID], participantIds: [] },
            { subjectId: SUBJECT_ID, groupIds: [GROUP_ID], participantIds: [] },
          ]);
          expect(notifications.notifyUsers.mock.calls.map((call) => call[1])).toEqual([
            {
              schoolId: SCHOOL_ID,
              userIds: ['p1', 'g1'],
              type: 'SCHEDULE_CHANGED',
              children: new Map(),
              meta: { subjectName: 'Svenska', dayOfWeek: 2, startTime: '08:05', endTime: '09:30' },
            },
            {
              schoolId: SCHOOL_ID,
              userIds: ['p2'],
              type: 'SCHEDULE_CHANGED',
              children: new Map(),
              meta: { subjectName: 'Matematik', dayOfWeek: 4, startTime: '08:05', endTime: '09:30' },
            },
          ]);
          expect(result.calendar).toMatchObject({ moved: 2, removed: 6, told: 3 });
          // The teachers of the lessons that moved or went are told by one call, and not the one who restores (teacher-notices.ts).
          expect(teachers).toHaveBeenCalledTimes(1);
          expect(teachers).toHaveBeenCalledWith(tx, notifications, expect.objectContaining({ schoolId: SCHOOL_ID, actorId: testUser().userId }));
          const changes = teachers.mock.calls[0]![2].changes;
          expect(changes.map((change) => change.subjectId)).toEqual(expect.arrayContaining([SUBJECT_ID, OTHER_SUBJECT]));
          expect(changes.every((change) => change.teacherIds.includes(TEACHER_ID))).toBe(true);
          teachers.mockRestore();
        });

        it('is written in the restore\'s own transaction, after the lessons are written and the rows moved and taken, and is what the log of the restore says', async () => {
          reaching();
          given({ rows: fridayRows(), swept: 6, answered: true });
          notifications.recipientsPerLesson.mockResolvedValue([['p1'], ['p2']]);

          await service.restore(VERSION_ID, testUser());

          expect(notifications.notifyUsers.mock.calls.every((call) => call[0] === tx)).toBe(true);
          // After both questions and the writes, so that a refused restore writes no notice (the throw would roll it back as well).
          expect(notifications.notifyUsers.mock.invocationCallOrder[0]!).toBeGreaterThan(tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!);
          expect(notifications.notifyUsers.mock.invocationCallOrder[0]!).toBeGreaterThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
          expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ after: expect.objectContaining({ calendar: expect.objectContaining({ told: 2 }) }) }),
          });
        });

        it('tells nobody of a lesson the restore leaves as it is, and asks for nobody when none is reached', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
          timetable([mondayRow(), fridayRow()]);
          given({ answered: true });

          await expect(service.restore(VERSION_ID, testUser())).resolves.toMatchObject({ calendar: { moved: 0, removed: 0, told: 0 } });
          expect(notifications.recipientsPerLesson).not.toHaveBeenCalled();
          expect(notifications.notifyUsers).not.toHaveBeenCalled();
        });

        it('tells of a moved lesson whose rows could not stand where the version puts it and were taken: the families lose those lessons too', async () => {
          // The version ends the Thursday lesson before the rows the move finds: every one of them is stale and goes.
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4, endDate: '2096-11-01' })]);
          timetable([mondayRow(), fridayRow()]);
          tx.subject.findMany.mockResolvedValue([{ id: SUBJECT_ID, name: 'Matematik' }]);
          given({ rows: fridayRows(), answered: true });
          notifications.recipientsPerLesson.mockResolvedValue([['p1']]);

          const result = await service.restore(VERSION_ID, testUser());

          expect(result.calendar).toMatchObject({ moved: 0, removed: 2, told: 1 });
          expect(notifications.notifyUsers.mock.calls.map((call) => call[1].meta)).toEqual([
            { subjectName: 'Matematik', dayOfWeek: 4, startTime: '08:05', endTime: '09:30' },
          ]);
        });

        it('tells nobody of a moved lesson none of whose rows moved: it has none in the future, or they stand where the version puts them', async () => {
          reaching();
          given({ rows: [], answered: true });

          await service.restore(VERSION_ID, testUser());

          // Only the lesson that is left out has rows to lose; none, here.
          expect(notifications.recipientsPerLesson).not.toHaveBeenCalled();
        });

        it('tells nobody when the school is refused: the first question or the second', async () => {
          reaching();
          // There are people to tell, so that a notice written before the questions would show.
          notifications.recipientsPerLesson.mockResolvedValue([['p1'], ['p2']]);
          given({ rows: fridayRows(), swept: 6, answered: false });
          await expect(service.restore(VERSION_ID, testUser())).rejects.toBeInstanceOf(ConflictException);

          given({ rows: fridayRows(), swept: 6, handWorked: ['row-0'], handWorkedLeft: 0, answered: true });
          await expect(service.restore(VERSION_ID, testUser())).rejects.toBeInstanceOf(ConflictException);

          expect(notifications.notifyUsers).not.toHaveBeenCalled();
        });

        it('tells nobody in utkast: the published rows are not touched there, and the publication that settles them tells (tellClasses)', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow(), leavingRow()]);
          given({ mode: 'DRAFT' });

          await service.restore(VERSION_ID, testUser());

          expect(notifications.notifyUsers).not.toHaveBeenCalled();
        });
      });

      describe('a pupil moved for the day (Elevens lektion för dagen) is hand work too (g527)', () => {
        it('counts a row that stays but no longer holds the moves it held: the database lets a move go when the two lessons no longer overlap', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
          timetable([mondayRow(), fridayRow()]);
          // Both rows are still in the calendar, one of them with its two moves let go: the statement counts the rows that hold at least what they held.
          given({ rows: fridayRows(), handWorked: ['row-0', 'row-1'], pupilMoves: { 'row-0': 2, 'row-1': 0 }, handWorkedLeft: 1, lapsedRows: 1, answered: true });

          const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

          // One of the two rows is intact, and the other is still in the calendar and has let go of its moves: it has LAPSED (it is not gone).
          expect((error as ConflictException).getResponse()).toMatchObject({ code: 'RESTORE_LOSES_HAND_WORK', params: { moved: 2, removed: 0, handChanged: 1, lapsed: 1 } });
          const count = tx.$queryRaw.mock.calls.find((call) => /AS "present"/.test(sqlOf(call)))!;
          expect((count[0] as { values: unknown[] }).values).toEqual([['row-0', 'row-1'], [2, 0]]);
          expect(sqlOf(count)).toContain('"LessonPupilMoves"');
          expect(sqlOf(count)).toContain('>= w."pupilMoves"');
          // `present` is every row of them that is still in the calendar, and only `intact` is held to its moves: the two are one statement, and the statement is a text
          // here, so what it counts is pinned as the text says it (g534: `present` counting only the intact rows, or a LEFT JOIN that counts the rows that are gone,
          // passed every unit test and fell only to the probe, which says `lapsed` and `handChanged` against a real database).
          expect(sqlOf(count)).toMatch(/count\(\*\)::int AS "present",\s+\(count\(\*\) FILTER \(WHERE .*\)\)::int AS "intact"/);
          expect(sqlOf(count)).toMatch(/^\s+JOIN "CalendarLessons" c ON c\."id" = w\."id"/m);
          // A move hangs on BOTH its rows, the one it leaves and the one it arrives at, and is let go when either lesson moves out of the hour: counted by both keys
          // when the rows are read and when they are counted again (g531: a count by one key alone passed every test, and a row that only a move arrives at was
          // then counted as hand work gone, or its lost move not at all).
          const read = tx.$queryRaw.mock.calls.find((call) => /WITH reconcilable AS/.test(sqlOf(call)))!;
          expect(sqlOf(read)).toContain('WHERE mv."fromLessonId" = c."id" OR mv."toLessonId" = c."id") AS "pupilMoves"');
          expect(sqlOf(count)).toContain('WHERE mv."fromLessonId" = c."id" OR mv."toLessonId" = c."id") >= w."pupilMoves"');
        });
      });

      describe('the first question: the school has not answered that a change in Direkt reaches families', () => {
        it('is asked before the old lessons go, with what the restore moved and took, and a refusal leaves them: the throw rolls the whole restore back', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
          timetable([mondayRow(), fridayRow(), leavingRow()]);
          given({ rows: fridayRows(), swept: 40, handWorked: ['a', 'b', 'c'], handWorkedLeft: 0, answered: false });

          const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

          expect(error).toBeInstanceOf(ConflictException);
          expect((error as ConflictException).getResponse()).toMatchObject({
            code: 'DIRECT_REACH_UNANSWERED',
            params: { validFrom: '2026-08-01', validTo: '2027-06-11', removed: 40, moved: 2, handChanged: 3 },
          });
          // The writes have been made when the school is asked (what it is asked is what they did), and the throw rolls them back with the safety version: the
          // database probe (re) holds that a refusal leaves the lessons, the calendar, the versions and the log as they were. Nothing after the question is done.
          expect(tx.scheduleChangeLog.create).not.toHaveBeenCalled();
          expect(notifications.notifyUsers).not.toHaveBeenCalled();
        });

        it('is asked of a restore that only moves lessons: moved lessons reach families as removed ones do', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
          timetable([mondayRow(), fridayRow()]);
          given({ rows: fridayRows(), answered: false });

          const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

          expect((error as ConflictException).getResponse()).toMatchObject({ code: 'DIRECT_REACH_UNANSWERED', params: { removed: 0, moved: 2, handChanged: 0 } });
        });

        it('is not asked when the restore moves and takes nothing, whatever the school has answered', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
          timetable([mondayRow(), fridayRow()]);
          given({ answered: false });

          await expect(service.restore(VERSION_ID, testUser())).resolves.toMatchObject({ calendar: { moved: 0, removed: 0, handChanged: 0 } });
          expect(rawSeen.some((text) => /direct_reach_facts/.test(text))).toBe(false);
          expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
        });
      });

      describe('the second question: lessons somebody had worked on go (g522 M-4)', () => {
        it('is asked every time, also of a school that has answered the first, and a refusal rolls the whole restore back', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow(), leavingRow()]);
          given({ swept: 28, handWorked: ['a', 'b', 'c'], handWorkedLeft: 0, answered: true });

          const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

          expect(error).toBeInstanceOf(ConflictException);
          expect((error as ConflictException).getResponse()).toMatchObject({
            code: 'RESTORE_LOSES_HAND_WORK',
            params: { removed: 28, moved: 0, handChanged: 3 },
          });
          // As for the first question: rolled back by the throw (probe (re)), and nothing after it is done.
          expect(tx.scheduleChangeLog.create).not.toHaveBeenCalled();
          expect(notifications.notifyUsers).not.toHaveBeenCalled();
        });

        it('is refused again when the school said fewer than the restore now takes', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow(), leavingRow()]);
          given({ swept: 28, handWorked: ['a', 'b', 'c'], handWorkedLeft: 0, answered: true });

          const error = await service.restore(VERSION_ID, testUser(), { confirmHandChanged: 2 }).catch((thrown: unknown) => thrown);

          expect((error as ConflictException).getResponse()).toMatchObject({ code: 'RESTORE_LOSES_HAND_WORK', params: { handChanged: 3 } });
        });

        it('goes through when the school said how many it takes, or more', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow(), leavingRow()]);
          given({ swept: 28, handWorked: ['a', 'b', 'c'], handWorkedLeft: 0, answered: true });

          await expect(service.restore(VERSION_ID, testUser(), { confirmHandChanged: 3 })).resolves.toMatchObject({ calendar: { removed: 28, handChanged: 3 } });
        });

        it('counts only the rows that are gone: a row somebody worked on that moved with its lesson is still there', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
          timetable([mondayRow(), fridayRow()]);
          given({ rows: fridayRows(), handWorked: ['row-0', 'row-1'], handWorkedLeft: 2, answered: true });

          await expect(service.restore(VERSION_ID, testUser())).resolves.toMatchObject({ calendar: { moved: 2, removed: 0, handChanged: 0 } });
        });

        it('says how many of them are only let go of a pupil\'s move (`lapsed`), as a flat number beside the whole (`handChanged`): the rest are gone (g531 L-5)', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow(), leavingRow()]);
          // Four rows somebody worked on: one is intact, one is still in the calendar but has let go of a pupil's move, two are gone with their lesson.
          given({ swept: 28, handWorked: ['a', 'b', 'c', 'd'], handWorkedLeft: 1, lapsedRows: 1, answered: true });

          const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

          expect((error as ConflictException).getResponse()).toMatchObject({
            code: 'RESTORE_LOSES_HAND_WORK',
            params: { removed: 28, moved: 0, handChanged: 3, lapsed: 1 },
          });
          // Accepting the whole number (the school is shown it) goes through, and the answer carries both.
          given({ swept: 28, handWorked: ['a', 'b', 'c', 'd'], handWorkedLeft: 1, lapsedRows: 1, answered: true });
          await expect(service.restore(VERSION_ID, testUser(), { confirmHandChanged: 3 })).resolves.toMatchObject({ calendar: { removed: 28, handChanged: 3, lapsed: 1 } });
        });

        it('says it in the first question too: the numbers the school is shown there are the same', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow(), leavingRow()]);
          given({ swept: 28, handWorked: ['a', 'b', 'c', 'd'], handWorkedLeft: 1, lapsedRows: 1, answered: false });

          const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

          expect((error as ConflictException).getResponse()).toMatchObject({ code: 'DIRECT_REACH_UNANSWERED', params: { handChanged: 3, lapsed: 1 } });
        });

        it('comes after the first: a school that has not answered that is asked it, with the count the second would say', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow(), leavingRow()]);
          given({ swept: 28, handWorked: ['a'], handWorkedLeft: 0, answered: false });

          const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

          expect((error as ConflictException).getResponse()).toMatchObject({ code: 'DIRECT_REACH_UNANSWERED', params: { handChanged: 1 } });
        });
      });

      /**
       * Utkast (E9, g534): the draft is made the version's lesson by lesson, and a lesson the version still holds keeps its id. The calendar is left to the
       * publication that settles it (draft-publish.ts), which is what knows a lesson by its id: a lesson made anew had every published row recorded, adopted
       * or taken, a moved one lost its vikarie, and SS12000 filed each activity as gone and born again. The database probe (probe-aterstallning-utkast.ts)
       * shows what the publication does after; here is what the restore writes.
       */
      describe('in Utkast: a lesson the version still holds keeps its id (g534)', () => {
        /** The statements that say the restore decides the exemptions itself (keepExemptions is a tagged template: the strings are the first argument). */
        const setConfigs = () => tx.$executeRaw.mock.calls.filter((call) => (call[0] as readonly string[]).join('?').includes('app.keep_exemptions'));
        /** A subject that no lesson of the year has: a lesson of it is new, and is no lesson moved. */
        const THIRD_SUBJECT = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

        it('asks the omsnitt for the Utkast boundary (keepPlace) in Utkast and in Direkt for none (g659): the publication that carries a draft adopts rows by weekday and hour, Direkt moves them itself', async () => {
          const joined = jest.spyOn(restoreHalves, 'runsToJoin');
          for (const mode of ['DRAFT', 'DIRECT'] as const) {
            joined.mockClear();
            arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
            timetable([mondayRow(), fridayRow()]);
            given({ mode });

            await service.restore(VERSION_ID, testUser());

            expect(joined).toHaveBeenCalledTimes(1);
            expect(joined.mock.calls[0]![2]).toEqual(mode === 'DRAFT' ? { keepPlace: true } : undefined);
          }
        });

        it.each(['DRAFT', 'DIRECT'] as const)('says how many halves it put together, in the answer and in the log, and says nothing of it when it joined none (g566b L-4), in %s', async (mode) => {
          const shape = { moves: { moved: 0, removed: 0, reached: [] as string[] }, reachedBy: [] as never[] };
          jest.spyOn(restoreHalves, 'joinHalvesTheVersionHolds').mockImplementation(async (_tx, current) => ({ current: [...current], joined: 2 }));
          jest.spyOn(restoreHalves, 'joinBandedHalves').mockImplementation((async (_tx: unknown, current: unknown[]) => ({ current: [...current], joined: 1, ...shape })) as never);
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
          timetable([mondayRow(), fridayRow()]);
          given({ mode });

          const result = await service.restore(VERSION_ID, testUser());

          // Direkt joins the halves that are equal (2) and the banded ones (1); Utkast joins the banded ones alone.
          const joined = mode === 'DIRECT' ? 3 : 1;
          expect(result.joinedHalves).toBe(joined);
          expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'RESTORE', after: expect.objectContaining({ joinedHalves: joined }) }) });
        });

        it('says the passes the banded halves left with nobody, a single one too', async () => {
          const moves = { moved: 0, removed: 0, reached: [] as string[], leftOpen: 1 };
          jest.spyOn(restoreHalves, 'joinBandedHalves').mockImplementation((async (_tx: unknown, current: unknown[]) => ({ current: [...current], joined: 1, moves, reachedBy: [] })) as never);
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
          timetable([mondayRow(), fridayRow()]);
          given({ mode: 'DIRECT' });

          const result = await service.restore(VERSION_ID, testUser());

          expect(result.warnings).toEqual([{ code: 'TEACHER_AWAY_PASSES_OPEN', params: { count: 1 } }]);
        });

        it.each(['DRAFT', 'DIRECT'] as const)('says a version was restored when the transaction has committed, and says nothing of a restore the commit refused (g525 Obs 2), in %s', async (mode) => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
          timetable([mondayRow(), fridayRow()]);
          given({ mode });
          const log = jest.spyOn(Logger.prototype, 'log');
          // The hooks of the tests before this one are due on a later turn too: let them say what they have, and count from here.
          await afterCommit();
          log.mockClear();
          const said = () => log.mock.calls.filter(([line]) => String(line).startsWith('Schedule version restored'));

          const committed = prisma.withRls.getMockImplementation()!;
          await service.restore(VERSION_ID, testUser());
          expect(said()).toHaveLength(0);
          await afterCommit();
          expect(said()).toHaveLength(1);

          log.mockClear();
          // The database refuses the restore when the transaction commits (the rule against a double booking): the callback has run, the commit throws.
          prisma.withRls.mockImplementation(async (user: unknown, fn: (client: unknown) => Promise<unknown>) =>
            committed(user, async (client: unknown) => {
              await fn(client);
              throw new Error('commit refused');
            }),
          );
          await expect(service.restore(VERSION_ID, testUser())).rejects.toThrow('commit refused');
          await afterCommit();
          expect(said()).toHaveLength(0);
        });

        it('writes nothing for a restore of what the draft has: no lesson is made, written over or deleted, the calendar is not read and nobody is asked', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow())]);
          timetable([mondayRow(), fridayRow()]);
          given({ mode: 'DRAFT', handWorked: ['a'] });

          const result = await service.restore(VERSION_ID, testUser());

          expect(result).toEqual({ restoredLessons: 2, safetyVersionId: SAFETY_ID });
          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.masterLesson.update).not.toHaveBeenCalled();
          expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
          expect(setConfigs()).toEqual([]);
          expect(tx.calendarLesson.findFirst).not.toHaveBeenCalled();
          expect(rawSeen.some((text) => /DELETE FROM "CalendarLessons"|direct_reach_facts|WITH reconcilable AS|SET "masterLessonId"/.test(text))).toBe(false);
        });

        it('writes a lesson the version holds in another place over in place, under its own id: the publication moves its rows and the vikarie goes with them', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4, startTime: '08:10', roomId: null })]);
          timetable([mondayRow(), fridayRow()]);
          given({ mode: 'DRAFT' });

          const result = await service.restore(VERSION_ID, testUser());

          expect(result).toEqual({ restoredLessons: 2, safetyVersionId: SAFETY_ID });
          // Only the columns that differ, on the lesson that has them: no new id, nothing made, nothing deleted.
          expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
          expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: OLD_B }, data: { roomId: null, dayOfWeek: 4, startTime: utcTime(8, 10) } });
          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
          expect(tx.calendarLesson.findFirst).not.toHaveBeenCalled();
        });

        it('says before the first write that the restore decides the exemptions itself, as a discard of a draft does: a lesson put back across a changed time keeps the one the version gave it', async () => {
          arrangeRestore([{ ...asVersionLesson(fridayRow(), { dayOfWeek: 4 }), exemptFrom: ['FRAME'] } as VersionLesson]);
          timetable([{ ...fridayRow(), exemptFrom: ['FRAME'] }]);
          given({ mode: 'DRAFT' });

          await service.restore(VERSION_ID, testUser());

          // The version has the exemption the lesson already has, so the statement does not write it: the trigger would end it for the new weekday
          // (MasterLessons_exemption_ends) unless the transaction says it is the restore's to decide.
          expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: OLD_B }, data: { dayOfWeek: 4 } });
          expect(setConfigs()).toHaveLength(1);
          expect(tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.indexOf(setConfigs()[0]!)]!).toBeLessThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
        });

        it('makes the lessons only the version has, and deletes by id the lessons it leaves out: never the whole year', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(mondayRow(), { dayOfWeek: 3, subjectId: THIRD_SUBJECT })]);
          timetable([mondayRow(), leavingRow()]);
          given({ mode: 'DRAFT' });
          tx.masterLesson.create.mockResolvedValue({ id: NEW_A });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.create).toHaveBeenCalledTimes(1);
          expect(tx.masterLesson.create).toHaveBeenCalledWith({ data: expect.objectContaining({ subjectId: THIRD_SUBJECT, dayOfWeek: 3 }) });
          expect(tx.masterLesson.deleteMany).toHaveBeenCalledTimes(1);
          expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { academicYearId: YEAR_ID, id: { in: [OLD_C] } } });
        });

        it('deletes the lessons it leaves out before it writes a lesson over or makes one: a lesson put in the place of one that goes never stands beside it', async () => {
          arrangeRestore([asVersionLesson(mondayRow(), { dayOfWeek: 3 }), asVersionLesson(mondayRow(), { dayOfWeek: 4, subjectId: THIRD_SUBJECT })]);
          timetable([mondayRow(), leavingRow()]);
          given({ mode: 'DRAFT' });
          tx.masterLesson.create.mockResolvedValue({ id: NEW_A });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
          expect(tx.masterLesson.create).toHaveBeenCalledTimes(1);
          const wipe = tx.masterLesson.deleteMany.mock.invocationCallOrder[0]!;
          expect(wipe).toBeLessThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
          expect(wipe).toBeLessThan(tx.masterLesson.create.mock.invocationCallOrder[0]!);
        });

        it('sets the lock, the owner, the förläggning and the exemptions of the version on a lesson it keeps, where they differ, and writes nothing where they do not', async () => {
          arrangeRestore([{ ...asVersionLesson(mondayRow()), isLocked: false, isGenerated: true, fromPlacement: true, exemptFrom: ['FRAME'] } as VersionLesson]);
          timetable([{ ...mondayRow(), isLocked: true, isGenerated: false, fromPlacement: false, exemptFrom: [] }]);
          given({ mode: 'DRAFT' });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
          expect(tx.masterLesson.update).toHaveBeenCalledWith({
            where: { id: OLD_A },
            data: { isLocked: false, isGenerated: true, fromPlacement: true, exemptFrom: ['FRAME'] },
          });
          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
        });

        it('takes the lock, the owner, the förläggning and the exemptions of the version on a lesson it writes over in place too, with its place', async () => {
          arrangeRestore([{ ...asVersionLesson(fridayRow(), { dayOfWeek: 4 }), isLocked: true, isGenerated: true, fromPlacement: true, exemptFrom: ['LUNCH'] } as VersionLesson]);
          timetable([{ ...fridayRow(), isLocked: false, isGenerated: false, fromPlacement: false, exemptFrom: ['FRAME'] }]);
          given({ mode: 'DRAFT' });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
          expect(tx.masterLesson.update).toHaveBeenCalledWith({
            where: { id: OLD_B },
            data: { dayOfWeek: 4, isLocked: true, isGenerated: true, fromPlacement: true, exemptFrom: ['LUNCH'] },
          });
        });

        it('pairs as Direkt does: the lessons of a class and subject that were swapped between two days are each the lesson most like it, and keep their ids', async () => {
          // Monday 08:05 with the teacher, Wednesday 08:05 with the other: the version has them with the teachers swapped. The place comes first
          // (restore-calendar.ts, likeness), so each lesson keeps its day and takes the other's teacher.
          const monday = mondayRow();
          const wednesday = { ...mondayRow(), id: OLD_B, dayOfWeek: 3, teacherId: CO_TEACHER_ID };
          arrangeRestore([
            asVersionLesson(monday, { teacherId: CO_TEACHER_ID }),
            asVersionLesson(wednesday, { teacherId: TEACHER_ID }),
          ]);
          timetable([monday, wednesday]);
          given({ mode: 'DRAFT' });

          await service.restore(VERSION_ID, testUser());

          expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: OLD_A }, data: { teacherId: CO_TEACHER_ID } });
          expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: OLD_B }, data: { teacherId: TEACHER_ID } });
          expect(tx.masterLesson.create).not.toHaveBeenCalled();
          expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
        });

        it('holds the year\'s lessons FOR UPDATE before the safety version reads them, before it reads them for the pairing and before it writes one', async () => {
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
          timetable([mondayRow(), fridayRow()]);
          given({ mode: 'DRAFT' });

          await service.restore(VERSION_ID, testUser());

          const locked = tx.$queryRaw.mock.calls.findIndex((call) => sqlOf(call).includes('FOR UPDATE'));
          expect(locked).toBeGreaterThanOrEqual(0);
          expect((tx.$queryRaw.mock.calls[locked]![0] as { values: unknown[] }).values).toEqual([YEAR_ID]);
          const lockOrder = tx.$queryRaw.mock.invocationCallOrder[locked]!;
          // The safety version reads the year too (findMany of its own): a hand edit that commits while the restore waits for its row is in it (g543).
          expect(lockOrder).toBeLessThan(tx.scheduleVersion.create.mock.invocationCallOrder[0]!);
          expect(lockOrder).toBeLessThan(tx.masterLesson.findMany.mock.invocationCallOrder[0]!);
          expect(lockOrder).toBeLessThan(tx.masterLesson.findMany.mock.invocationCallOrder.at(-1)!);
          expect(lockOrder).toBeLessThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
        });

        it('asks no question and tells nobody: the publication that settles the published rows does both', async () => {
          arrangeRestore([asVersionLesson(mondayRow())]);
          timetable([mondayRow(), leavingRow()]);
          given({ mode: 'DRAFT', handWorked: ['a'] });

          await expect(service.restore(VERSION_ID, testUser())).resolves.toEqual({ restoredLessons: 1, safetyVersionId: SAFETY_ID });
          expect(notifications.notifyUsers).not.toHaveBeenCalled();
          expect(notifications.recipientsPerLesson).not.toHaveBeenCalled();
        });

        it('says what it did to the lessons in the log line, and nothing new in the log of the restore', async () => {
          // Two lessons kept (Monday and Wednesday), one written over (Friday to Thursday), one made, one deleted: no two numbers are equal.
          const wednesdayRow = () => ({ ...mondayRow(), id: OLD_A.replace('a', 'd'), dayOfWeek: 3 });
          arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(wednesdayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 }), asVersionLesson(mondayRow(), { dayOfWeek: 3, subjectId: THIRD_SUBJECT })]);
          timetable([mondayRow(), wednesdayRow(), fridayRow(), leavingRow()]);
          given({ mode: 'DRAFT' });
          const log = jest.spyOn(Logger.prototype, 'log');

          await service.restore(VERSION_ID, testUser());
          await afterCommit();

          expect(log).toHaveBeenCalledWith(expect.stringContaining('mastersKept=2, mastersMoved=1, mastersMade=1, mastersRemoved=1'));
          expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ after: { versionId: VERSION_ID, versionName: 'Golden master', restoredLessons: 4, safetyVersionId: SAFETY_ID } }),
          });
        });
      });

      it('carries the restore in Direkt also when the year has no published rows (g531 L-1): the lessons held unchanged are kept, nothing is moved or taken, nobody is asked or told', async () => {
        arrangeRestore([asVersionLesson(mondayRow())]);
        timetable([mondayRow()]);
        given({ calendarRows: false });

        const result = await service.restore(VERSION_ID, testUser());

        // `calendar` is in every answer in Direkt, with nothing in it; the lesson is the lesson the year has, and not a lesson made anew.
        expect(result).toEqual({ restoredLessons: 1, safetyVersionId: SAFETY_ID, calendar: { kept: 0, moved: 0, removed: 0, handChanged: 0, lapsed: 0, told: 0 } });
        expect(tx.masterLesson.create).not.toHaveBeenCalled();
        expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
        expect(rawSeen.some((text) => /direct_reach_facts|WITH reconcilable AS/.test(text))).toBe(false);
        expect(notifications.notifyUsers).not.toHaveBeenCalled();
      });

      it('writes the lessons that changed over in place and deletes the ones that went in a Direkt year with no published rows, as a year with rows does', async () => {
        arrangeRestore([asVersionLesson(mondayRow()), asVersionLesson(fridayRow(), { dayOfWeek: 4 })]);
        timetable([mondayRow(), fridayRow(), leavingRow()]);
        given({ calendarRows: false });

        const result = await service.restore(VERSION_ID, testUser());

        expect(tx.masterLesson.create).not.toHaveBeenCalled();
        expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: OLD_B }, data: { dayOfWeek: 4 } });
        expect(tx.masterLesson.deleteMany).toHaveBeenCalledWith({ where: { academicYearId: YEAR_ID, id: { in: [OLD_C] } } });
        expect(result.calendar).toMatchObject({ moved: 0, removed: 0, told: 0 });
      });
    });

    /*
     * A restore replaces the whole year, so it queues with Generera's persist
     * and a schemaförslag apply on the year's regeneration lock — second,
     * after the publication lock, the order every grundschema writer keeps.
     */
    describe('the year’s regeneration lock', () => {
      const rawSql = (call: unknown[]): string => (call[0] as readonly string[]).join('?');
      const lockTimeout = () =>
        new Prisma.PrismaClientKnownRequestError('canceling statement due to lock timeout', {
          code: 'P2010',
          clientVersion: '7',
          meta: { driverAdapterError: { cause: { originalCode: '55P03' } } },
        });

      it('takes it after the publication lock and before the safety snapshot and the first write', async () => {
        arrangeRestore();

        await service.restore(VERSION_ID, testUser());

        expect(tx.$executeRaw.mock.calls.map(rawSql)).toEqual([
          "SET LOCAL lock_timeout = '5s'",
          "SELECT pg_advisory_xact_lock(hashtext('grundschema-regenerate'), hashtext(?::uuid::text))",
        ]);
        expect(tx.$executeRaw.mock.calls[1]!.slice(1)).toEqual([YEAR_ID]);
        const lockedAt = tx.$executeRaw.mock.invocationCallOrder[1]!;
        expect(tx.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(lockedAt);
        expect(lockedAt).toBeLessThan(tx.scheduleVersion.create.mock.invocationCallOrder[0]!);
        expect(lockedAt).toBeLessThan(tx.masterLesson.create.mock.invocationCallOrder[0]!);
      });

      it('answers 409 FIRST_SCHEDULE_RUNNING while Lägg ett första schema holds the year, and writes nothing', async () => {
        arrangeRestore();
        tx.firstScheduleRun.count.mockResolvedValue(1);

        const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'FIRST_SCHEDULE_RUNNING' });
        expect(tx.firstScheduleRun.count).toHaveBeenCalledWith({
          where: { academicYearId: YEAR_ID, status: { in: ['PENDING', 'RUNNING', 'STOPPING'] }, leaseUntil: { gt: expect.any(Date) } },
        });
        expect(tx.scheduleVersion.create).not.toHaveBeenCalled();
        expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
      });

      it('answers 409 SCHEDULE_BUSY when an apply or a generate holds the year, and writes nothing', async () => {
        arrangeRestore();
        tx.$executeRaw = jest.fn().mockResolvedValueOnce(0).mockRejectedValueOnce(lockTimeout());

        const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'SCHEDULE_BUSY' });
        expect(tx.scheduleVersion.create).not.toHaveBeenCalled();
        expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
      });

      it('answers a row held past the same 5 s the same way', async () => {
        arrangeRestore();
        // The year's lessons are held FOR UPDATE before one is read or written (lockYearLessons): a row a hand edit holds past 5 s ends the restore there.
        const answered = tx.$queryRaw.getMockImplementation()!;
        tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => {
          if ((query.strings ?? []).join('?').includes('FOR UPDATE')) throw lockTimeout();
          return answered(query);
        });

        const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'SCHEDULE_BUSY' });
      });

      it('answers the same for a 55P03 that comes from the COMMIT, after the body has finished (g675 I-3)', async () => {
        arrangeRestore();
        // The 5 s lock_timeout holds to the COMMIT, where the constraint against a double booking waits for the year's lock for the lessons (ML409): the error is the
        // transaction's, thrown by withRls after the body returned, and no catch inside the body sees it.
        const body = prisma.withRls.getMockImplementation()!;
        prisma.withRls.mockImplementation(async (user: unknown, fn: (client: unknown) => Promise<unknown>, options?: unknown) => {
          await body(user, fn, options);
          throw lockTimeout();
        });

        const error = await service.restore(VERSION_ID, testUser()).catch((thrown: unknown) => thrown);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'SCHEDULE_BUSY' });
      });

      it('lets an error that is not a lock timeout through as it was', async () => {
        arrangeRestore();
        const broken = new Error('connection terminated');
        prisma.withRls.mockImplementation(async () => {
          throw broken;
        });

        await expect(service.restore(VERSION_ID, testUser())).rejects.toBe(broken);
      });

      it('takes no lock for a version that does not exist', async () => {
        tx.scheduleVersion.findUnique.mockResolvedValue(null);

        await expect(service.restore(VERSION_ID, testUser())).rejects.toThrow(NotFoundException);
        expect(tx.$executeRaw).not.toHaveBeenCalled();
      });
    });

    describe('the Ångra of a Ta in (g689 F1): only while the year holds what the Ta in left', () => {
      const LEFT = 'a'.repeat(32);
      const sqlOf = (query: unknown) => ((query as { strings?: readonly string[] }).strings ?? []).join('?');
      /** The year answers `state` when it is asked what it holds. */
      const holds = (state: string) => {
        arrangeRestore();
        const answered = tx.$queryRaw.getMockImplementation()!;
        tx.$queryRaw.mockImplementation(async (query: unknown) => (/md5\(/.test(sqlOf(query)) ? [{ state }] : answered(query)));
      };

      it('restores when it is the same, and asks under the year’s lock and the lessons’ own', async () => {
        holds(LEFT);

        await service.restore(VERSION_ID, testUser(), { expectedState: LEFT });

        expect(tx.scheduleVersion.create).toHaveBeenCalled();
        const order = tx.$queryRaw.mock.calls.map((call: unknown[]) => sqlOf(call[0]));
        const looked = order.findIndex((sql: string) => /md5\(/.test(sql));
        const locked = order.findIndex((sql: string) => sql.includes('FOR UPDATE'));
        expect(locked).toBeGreaterThanOrEqual(0);
        expect(looked).toBeGreaterThan(locked);
      });

      it('refuses with 409 RESTORE_CHANGED_SINCE when a lesson has been written since, and writes nothing', async () => {
        holds('b'.repeat(32));

        const error = await service.restore(VERSION_ID, testUser(), { expectedState: LEFT }).catch((thrown: unknown) => thrown);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ code: 'RESTORE_CHANGED_SINCE' });
        expect(tx.scheduleVersion.create).not.toHaveBeenCalled();
        expect(tx.masterLesson.create).not.toHaveBeenCalled();
        expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
      });

      it('does not ask what the year holds for a restore from Versioner, which replaces it whatever it is', async () => {
        holds('b'.repeat(32));

        await service.restore(VERSION_ID, testUser());

        expect(tx.$queryRaw.mock.calls.some((call: unknown[]) => /md5\(/.test(sqlOf(call[0])))).toBe(false);
        expect(tx.scheduleVersion.create).toHaveBeenCalled();
      });
    });

    it('404s when the academic year behind the version has vanished', async () => {
      arrangeRestore();
      tx.academicYear.findUnique.mockResolvedValue(null);

      await expect(service.restore(VERSION_ID, testUser())).rejects.toThrow(
        new NotFoundException('Academic year not found.'),
      );
      expect(tx.masterLesson.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('snapshotInTransaction', () => {
    it('snapshots inside the caller’s transaction without opening one of its own', async () => {
      /*
       * The room optimisation's apply takes its safety copy this way, so that a
       * refused apply rolls the copy back with it. A snapshot that opened its
       * own transaction would survive the rollback and list, as "Före
       * salsoptimering", a timetable nothing was ever done to.
       */
      tx.academicYear.findUnique.mockResolvedValue({ id: YEAR_ID, schoolId: SCHOOL_ID });
      timetable([masterLessonRow()]);
      tx.scheduleVersion.create.mockResolvedValue({
        id: VERSION_ID,
        academicYearId: YEAR_ID,
        name: 'Före salsoptimering',
        lessonCount: 1,
        createdAt: CREATED_AT,
      });

      const summary = await service.snapshotInTransaction(
        tx as never,
        YEAR_ID,
        'Före salsoptimering',
        testUser(),
      );

      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(tx.scheduleVersion.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: 'Före salsoptimering', lessonCount: 1 }),
        }),
      );
      expect(summary.id).toBe(VERSION_ID);
    });
  });

  describe('the band of a version (E6-2b, del 3)', () => {
    const band = (id: string, splitOfId: string | null, over: Record<string, unknown> = {}) => ({ ...masterLessonRow(), id, splitOfId, ...over });
    const saved = async (rows: Array<ReturnType<typeof band>>): Promise<VersionLesson[]> => {
      tx.academicYear.findUnique.mockResolvedValue({ id: YEAR_ID, schoolId: SCHOOL_ID });
      timetable(rows as never);
      tx.scheduleVersion.create.mockResolvedValue({ id: VERSION_ID, academicYearId: YEAR_ID, name: 'v', lessonCount: rows.length, createdAt: CREATED_AT });
      await service.snapshotInTransaction(tx as never, YEAR_ID, 'v', testUser());
      return (tx.scheduleVersion.create.mock.calls[0]![0] as { data: { lessons: VersionLesson[] } }).data.lessons;
    };

    it('says the id of a lesson that is in a band and the lesson a lesson was cut from, and nothing on the others', async () => {
      const lessons = await saved([band('a', null), band('b', 'a'), band('c', 'b'), band('alone', null), band('x', null)]);
      expect(lessons.map((lesson) => [lesson.id ?? null, lesson.splitOfId ?? null])).toEqual([
        ['a', null],
        ['b', 'a'],
        ['c', 'b'],
        [null, null],
        [null, null],
      ]);
      // Keys, not undefined values: a school with no cut lesson has the blob it always had.
      expect(Object.keys(lessons[3]!)).not.toContain('id');
      expect(Object.keys(lessons[3]!)).not.toContain('splitOfId');
    });

    it('says no band to a lesson the version does not hold (the key sets it null when the lesson goes, so it is a lesson of another year at most)', async () => {
      const lessons = await saved([band('b', 'gone')]);
      expect(lessons.map((lesson) => [lesson.id ?? null, lesson.splitOfId ?? null])).toEqual([[null, null]]);
    });
  });

  describe('remove', () => {
    it('deletes an existing version', async () => {
      tx.scheduleVersion.findUnique.mockImplementation(
        answerById([{ id: VERSION_ID, schoolId: SCHOOL_ID, name: 'Draft v1' }]),
      );
      tx.scheduleVersion.delete.mockResolvedValue({ id: VERSION_ID });
      const user = testUser();

      await expect(service.remove(VERSION_ID, user)).resolves.toEqual({
        id: VERSION_ID,
      });
      expect(tx.scheduleVersion.delete).toHaveBeenCalledWith({
        where: { id: VERSION_ID },
      });
      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
    });

    it('404s on an unknown version without deleting', async () => {
      tx.scheduleVersion.findUnique.mockResolvedValue(null);

      await expect(service.remove(VERSION_ID, testUser())).rejects.toThrow(
        new NotFoundException('Schedule version not found.'),
      );
      expect(tx.scheduleVersion.delete).not.toHaveBeenCalled();
    });

    const lockTaken = () => tx.$executeRaw.mock.calls.some((call) => JSON.stringify(call[0]).includes('pg_advisory_xact_lock'));

    it('refuses the version a run of Lägg ett första schema is going on, at once', async () => {
      tx.scheduleVersion.findUnique.mockResolvedValue({ id: VERSION_ID, academicYearId: 'year' });
      tx.firstScheduleRun.count.mockResolvedValue(1);

      await expect(service.remove(VERSION_ID, testUser())).rejects.toMatchObject({ response: { code: 'FIRST_SCHEDULE_RUNNING' } });
      expect(tx.firstScheduleRun.count.mock.calls[0]![0].where).toEqual({
        versionId: VERSION_ID,
        status: { in: ['PENDING', 'RUNNING', 'STOPPING'] },
        leaseUntil: { gt: expect.any(Date) },
      });
      expect(lockTaken()).toBe(false);
      expect(tx.scheduleVersion.delete).not.toHaveBeenCalled();
    });

    it('asks again under the year’s lock when a run stands on the version: one that was continued meanwhile refuses it', async () => {
      tx.scheduleVersion.findUnique.mockResolvedValue({ id: VERSION_ID, academicYearId: 'year' });
      // Not going at first, the version is a run’s, and going once the lock is taken.
      tx.firstScheduleRun.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(1);

      await expect(service.remove(VERSION_ID, testUser())).rejects.toMatchObject({ response: { code: 'FIRST_SCHEDULE_RUNNING' } });
      expect(tx.firstScheduleRun.count.mock.calls[1]![0].where).toEqual({ versionId: VERSION_ID });
      expect(lockTaken()).toBe(true);
      expect(tx.scheduleVersion.delete).not.toHaveBeenCalled();
    });

    it('deletes the version of a run that has ended, under the year’s lock', async () => {
      tx.scheduleVersion.findUnique.mockResolvedValue({ id: VERSION_ID, academicYearId: 'year' });
      tx.firstScheduleRun.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(0);

      await expect(service.remove(VERSION_ID, testUser())).resolves.toEqual({ id: VERSION_ID });
      expect(lockTaken()).toBe(true);
      expect(tx.scheduleVersion.delete).toHaveBeenCalled();
    });
  });
});

describe('the set statements a restore writes its lessons with (E9, "Återställ en version")', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let tx: TxMock;
  const service = () => new ScheduleVersionsService(createPrismaMock(createTxMock()) as unknown as PrismaService, {} as unknown as NotificationsService) as unknown as SetWrites;
  beforeEach(() => {
    tx = createTxMock();
  });
  const db = () => tx as unknown as PrismaClient;
  const statement = () => {
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    const [query] = tx.$executeRaw.mock.calls[0] as [Prisma.Sql];
    return { text: query.strings.join('?').replace(/\s+/g, ' ').trim(), values: query.values };
  };
  /** The columns in the order the statement's unnest takes them, each a flag and a value after the ids. */
  const COLUMNS = ['teacherId', 'coTeacherId', 'roomId', 'dayOfWeek', 'startTime', 'endTime', 'isParked', 'recurrence', 'startDate', 'endDate', 'isLocked', 'isGenerated', 'fromPlacement', 'exemptFrom'];

  it('writes every lesson that differs in one statement: a column only where the lesson names it, and what it names, with the clocks, days and exemptions spelled as the columns hold them', async () => {
    tx.$executeRaw.mockResolvedValue(3);
    const before = Date.now();
    await service().writeOver(db(), [
      { id: uuid(1), data: { dayOfWeek: 4, startTime: new Date('1970-01-01T08:10:00.000Z'), teacherId: null } },
      { id: uuid(2), data: { exemptFrom: [], isParked: false, startDate: new Date('2096-09-03T00:00:00.000Z'), recurrence: 'ODD_WEEKS' } },
      { id: uuid(3), data: { exemptFrom: ['FRAME', 'LUNCH'], roomId: uuid(9), endDate: null, isLocked: true } },
    ]);
    const { text, values } = statement();
    expect(text.startsWith('UPDATE "MasterLessons" m SET "teacherId" = CASE WHEN v."hasTeacher" THEN v."teacherId" ELSE m."teacherId" END,')).toBe(true);
    expect(text).toContain('"exemptFrom" = CASE WHEN NOT v."hasExempt" THEN m."exemptFrom" WHEN v."exemptFrom" = \'\' THEN ARRAY[]::text[] ELSE string_to_array(v."exemptFrom", \',\') END');
    expect(text).toContain('WHERE m."id" = ANY(?::uuid[]) AND m."id" = v."id"');
    const ids = [uuid(1), uuid(2), uuid(3)];
    const stamp = values[0] as string;
    expect(Date.parse(stamp)).toBeGreaterThanOrEqual(before);
    expect(values[1]).toEqual(ids);
    expect(values[values.length - 1]).toEqual(ids);
    const columns = Object.fromEntries(COLUMNS.map((column, at) => [column, [values[2 + 2 * at], values[3 + 2 * at]]]));
    expect(values).toHaveLength(2 + 2 * COLUMNS.length + 1);
    expect(columns).toEqual({
      teacherId: [[true, false, false], [null, null, null]],
      coTeacherId: [[false, false, false], [null, null, null]],
      roomId: [[false, false, true], [null, null, uuid(9)]],
      dayOfWeek: [[true, false, false], [4, null, null]],
      startTime: [[true, false, false], ['08:10:00', null, null]],
      endTime: [[false, false, false], [null, null, null]],
      isParked: [[false, true, false], [null, false, null]],
      recurrence: [[false, true, false], [null, 'ODD_WEEKS', null]],
      startDate: [[false, true, false], [null, '2096-09-03', null]],
      endDate: [[false, false, true], [null, null, null]],
      isLocked: [[false, false, true], [null, null, true]],
      isGenerated: [[false, false, false], [null, null, null]],
      fromPlacement: [[false, false, false], [null, null, null]],
      exemptFrom: [[false, true, true], [null, '', 'FRAME,LUNCH']],
    });
  });

  it('refuses a statement that wrote fewer lessons than it was asked to: a restore is whole or not at all', async () => {
    tx.$executeRaw.mockResolvedValue(1);
    await expect(service().writeOver(db(), [{ id: uuid(1), data: { dayOfWeek: 2 } }, { id: uuid(2), data: { dayOfWeek: 2 } }])).rejects.toThrow('A restore wrote 1 of 2 lessons.');
  });

  it('makes the lessons only the version has in one statement, then their extra classes and named pupils in one each, tied to the ids given', async () => {
    const lesson = (n: number, groups: string[], pupils: string[]) => ({
      schoolId: uuid(100), academicYearId: uuid(101), subjectId: uuid(102), studentGroupId: uuid(103), dayOfWeek: n, startTime: new Date(0), endTime: new Date(3_600_000),
      extraGroups: { create: groups.map((studentGroupId) => ({ studentGroupId })) },
      participants: { create: pupils.map((studentId) => ({ studentId })) },
    });
    await service().makeLessons(db(), [lesson(1, [uuid(7)], [uuid(8), uuid(9)]), lesson(2, [], [uuid(8)])]);
    expect(tx.masterLesson.createMany).toHaveBeenCalledTimes(1);
    const made = (tx.masterLesson.createMany.mock.calls[0] as [{ data: Array<Record<string, unknown>> }])[0].data;
    expect(made.map((row) => row['dayOfWeek'])).toEqual([1, 2]);
    expect(made.some((row) => 'extraGroups' in row || 'participants' in row)).toBe(false);
    const [first, second] = made.map((row) => row['id'] as string);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
    expect(tx.masterLessonGroup.createMany).toHaveBeenCalledWith({ data: [{ schoolId: uuid(100), masterLessonId: first, studentGroupId: uuid(7) }] });
    expect(tx.masterLessonStudent.createMany).toHaveBeenCalledWith({
      data: [
        { schoolId: uuid(100), masterLessonId: first, studentId: uuid(8) },
        { schoolId: uuid(100), masterLessonId: first, studentId: uuid(9) },
        { schoolId: uuid(100), masterLessonId: second, studentId: uuid(8) },
      ],
    });
  });

  it('pairs each flag with its column in the statement: the alias list follows the order the arrays are given to unnest, each column is set from its own flag, and each array has the type of its column', async () => {
    tx.$executeRaw.mockResolvedValue(1);
    await service().writeOver(db(), [{ id: uuid(1), data: { dayOfWeek: 2 } }]);
    const { text } = statement();
    const FLAGS: Record<string, string> = {
      teacherId: 'hasTeacher', coTeacherId: 'hasCoTeacher', roomId: 'hasRoom', dayOfWeek: 'hasDay', startTime: 'hasStart', endTime: 'hasEnd', isParked: 'hasParked',
      recurrence: 'hasRecurrence', startDate: 'hasStartDate', endDate: 'hasEndDate', isLocked: 'hasLocked', isGenerated: 'hasGenerated', fromPlacement: 'hasPlacement', exemptFrom: 'hasExempt',
    };
    const TYPES: Record<string, string> = {
      teacherId: 'uuid', coTeacherId: 'uuid', roomId: 'uuid', dayOfWeek: 'int', startTime: 'time', endTime: 'time', isParked: 'boolean', recurrence: 'text', startDate: 'date', endDate: 'date',
      isLocked: 'boolean', isGenerated: 'boolean', fromPlacement: 'boolean', exemptFrom: 'text',
    };
    // The arrays reach the join in this order (the id first), and the alias names them in the same: a swapped pair would write one column from another column's value.
    expect(text).toContain(`AS v("id", ${COLUMNS.map((column) => `"${FLAGS[column]}", "${column}"`).join(', ')})`);
    const unnest = text.slice(text.indexOf('FROM unnest(') + 'FROM unnest('.length, text.indexOf(') AS v('));
    expect(unnest.split(',').map((part) => part.trim())).toEqual(['?::uuid[]', ...COLUMNS.flatMap((column) => ['?::boolean[]', `?::${TYPES[column]}[]`])]);
    // Each column is set from its own flag and its own value, and keeps what it holds where the flag is not set.
    for (const column of COLUMNS.filter((name) => name !== 'exemptFrom')) {
      const value = column === 'recurrence' ? 'v."recurrence"::"LessonRecurrence"' : `v."${column}"`;
      expect(text).toContain(`"${column}" = CASE WHEN v."${FLAGS[column]}" THEN ${value} ELSE m."${column}" END`);
    }
  });

  it('ties the extra classes and named pupils of each lesson to that lesson, not to another', async () => {
    const lesson = (n: number, groups: string[], pupils: string[]) => ({
      schoolId: uuid(100), academicYearId: uuid(101), subjectId: uuid(102), studentGroupId: uuid(103), dayOfWeek: n, startTime: new Date(0), endTime: new Date(3_600_000),
      extraGroups: { create: groups.map((studentGroupId) => ({ studentGroupId })) },
      participants: { create: pupils.map((studentId) => ({ studentId })) },
    });
    await service().makeLessons(db(), [lesson(1, [uuid(7)], []), lesson(2, [uuid(6)], [uuid(9)]), lesson(3, [], [uuid(8)])]);
    const [first, second, third] = (tx.masterLesson.createMany.mock.calls[0] as [{ data: Array<Record<string, unknown>> }])[0].data.map((row) => row['id'] as string);
    expect(new Set([first, second, third]).size).toBe(3);
    expect(tx.masterLessonGroup.createMany).toHaveBeenCalledWith({
      data: [
        { schoolId: uuid(100), masterLessonId: first, studentGroupId: uuid(7) },
        { schoolId: uuid(100), masterLessonId: second, studentGroupId: uuid(6) },
      ],
    });
    expect(tx.masterLessonStudent.createMany).toHaveBeenCalledWith({
      data: [
        { schoolId: uuid(100), masterLessonId: second, studentId: uuid(9) },
        { schoolId: uuid(100), masterLessonId: third, studentId: uuid(8) },
      ],
    });
  });

  it('sends no statement for extra classes or named pupils when no lesson has any', async () => {
    await service().makeLessons(db(), [{ schoolId: uuid(100), extraGroups: { create: [] }, participants: { create: [] } }]);
    expect(tx.masterLesson.createMany).toHaveBeenCalledTimes(1);
    expect(tx.masterLessonGroup.createMany).not.toHaveBeenCalled();
    expect(tx.masterLessonStudent.createMany).not.toHaveBeenCalled();
  });
});


describe('the band of a version, through the pairing a restore writes its lessons with (E6-2b, del 3)', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let tx: TxMock;
  const service = () => new ScheduleVersionsService(createPrismaMock(createTxMock()) as unknown as PrismaService, {} as unknown as NotificationsService) as unknown as SetWrites;
  beforeEach(() => {
    tx = createTxMock();
    tx.$executeRaw.mockResolvedValue(0);
  });
  const db = () => tx as unknown as PrismaClient;
  const version = { id: uuid(1), schoolId: uuid(2), academicYearId: uuid(3) };
  const row = (over: Record<string, unknown> = {}) => ({
    subjectId: uuid(10),
    studentGroupId: uuid(11),
    teacherId: null,
    coTeacherId: null,
    roomId: null,
    dayOfWeek: 1,
    startTime: new Date('1970-01-01T08:00:00.000Z'),
    endTime: new Date('1970-01-01T08:45:00.000Z'),
    isLocked: false,
    recurrence: 'ALL_WEEKS',
    extraGroupIds: [],
    studentIds: [],
    ...over,
  });
  /** The lessons the year has for the paired ones: as the version says, whatever the pairing says of them, so that only the band is in question. */
  const write = (rows: Array<Record<string, unknown>>, from: Array<{ id: string; exact: boolean } | null>) => {
    const held = from.flatMap((match, index) => (match ? [[match.id, rows[index]!] as const] : []));
    const template = (lesson: Record<string, unknown>) => ({ ...lesson, startTime: '08:00', endTime: '08:45', startDate: null, endDate: null, isParked: false });
    return service().writeVersionLessons(db(), version, rows, { from, replaced: [] }, {
      ownershipOf: new Map(held.map(([id]) => [id, { id, isLocked: false, isGenerated: false, fromPlacement: false, exemptFrom: [] }])),
      currentOf: new Map(held.map(([id, lesson]) => [id, template(lesson)])),
    });
  };
  const madeRows = () => (tx.masterLesson.createMany.mock.calls[0] as [{ data: Array<Record<string, unknown>> }])[0].data;

  it('makes a half cut from a lesson the year has with the band to that lesson: the lesson the version\'s original is paired with', async () => {
    // The year has the first half (exact), the version's second half is made.
    const first = row({ id: 'va', endDate: '2026-10-04' });
    const second = row({ id: 'vb', splitOfId: 'va', startDate: '2026-10-05' });
    await write([first, second], [{ id: uuid(50), exact: true }, null]);
    const [made] = madeRows();
    expect(made!['splitOfId']).toBe(uuid(50));
    expect(made!['id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('joins halves that are all made to one another: each is cut from the half the version says, by the id the half is given', async () => {
    await write(
      [row({ id: 'va', endDate: '2026-10-04' }), row({ id: 'vb', splitOfId: 'va', startDate: '2026-10-05', endDate: '2026-12-20' }), row({ id: 'vc', splitOfId: 'vb', startDate: '2026-12-21' })],
      [null, null, null],
    );
    const [a, b, c] = madeRows();
    expect(a!['splitOfId']).toBeUndefined();
    expect(b!['splitOfId']).toBe(a!['id']);
    expect(c!['splitOfId']).toBe(b!['id']);
    expect(new Set([a!['id'], b!['id'], c!['id']]).size).toBe(3);
  });

  it('writes no band for a lesson with none, for a band to a lesson the version does not hold, or for a lesson the pairing wrote over', async () => {
    await write([row(), row({ id: 'vb', splitOfId: 'gone' }), row({ id: 'vc', splitOfId: 'vd' }), row({ id: 'vd' })], [null, null, { id: uuid(60), exact: false }, null]);
    const made = madeRows();
    expect(made.map((lesson) => lesson['splitOfId'])).toEqual([undefined, undefined, undefined]);
    // The lesson the pairing wrote over keeps the band it has: nothing of the band is written to it.
    expect(tx.$executeRaw).not.toHaveBeenCalledWith(expect.objectContaining({ strings: expect.arrayContaining([expect.stringContaining('splitOfId')]) }));
    // Lessons that are in no band are given the ids the table gives them: no id is named for them.
    expect(made[0]!['id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('putBackInTransaction: the Ångra of Ta bort i mängd puts back the lessons it is asked for, as the version holds them (g683c)', () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let tx: TxMock;
  const service = () => new ScheduleVersionsService(createPrismaMock(createTxMock()) as unknown as PrismaService, {} as unknown as NotificationsService);
  const db = () => tx as unknown as PrismaClient;
  const lesson = (n: number, over: Partial<VersionLesson> = {}): VersionLesson => ({
    id: uuid(n), subjectId: uuid(100), studentGroupId: uuid(101), teacherId: null, roomId: null, dayOfWeek: 2, startTime: '08:00', endTime: '09:00', isLocked: false, removed: { rows: [], createdAt: '2096-01-01T08:00:00.000Z' }, ...over,
  });
  const version = (lessons: VersionLesson[]) => ({ schoolId: uuid(200), academicYearId: uuid(201), lessons: lessons as unknown as Prisma.JsonValue });
  beforeEach(() => {
    tx = createTxMock();
    tx.$executeRaw.mockResolvedValue(1);
    tx.$queryRaw.mockResolvedValue([]);
    tx.masterLesson.updateMany.mockResolvedValue({ count: 1 });
  });
  /** The arrays the lessons' INSERT hands to unnest, in the order it names them (the ids first), and the school and year it writes them under. */
  const inserted = () => {
    // `keepExemptions` sends a tagged template of its own (no Prisma.Sql): the statements built with Prisma.sql are the ones with `strings`.
    const call = tx.$executeRaw.mock.calls.map(([query]) => query as Prisma.Sql).find((query) => Array.isArray(query.strings) && query.strings.join('?').includes('INSERT INTO "MasterLessons"'));
    expect(call).toBeDefined();
    return { school: call!.values[0], year: call!.values[1], arrays: call!.values.filter((value) => Array.isArray(value)) as unknown[][] };
  };

  it('writes the lessons it is asked for and no other of the version, under the version\'s school and year', async () => {
    await expect(service().putBackInTransaction(db(), version([lesson(1), lesson(2), lesson(3)]), [uuid(1), uuid(3)])).resolves.toBe(true);
    const { school, year, arrays } = inserted();
    expect([school, year]).toEqual([uuid(200), uuid(201)]);
    expect(arrays[0]).toEqual([uuid(1), uuid(3)]);
  });

  it('writes nothing, and says so, when the version does not hold one of the lessons by its id', async () => {
    await expect(service().putBackInTransaction(db(), version([lesson(1), { ...lesson(2), id: undefined }]), [uuid(1), uuid(2)])).resolves.toBe(false);
    await expect(service().putBackInTransaction(db(), version([lesson(1)]), [uuid(1), uuid(3)])).resolves.toBe(false);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
  });

  it('gives every column the version holds back: owner, förläggning, tray, lock, exemption, weeks, dates and the co-teacher', async () => {
    const full = lesson(1, { teacherId: uuid(10), coTeacherId: uuid(11), roomId: uuid(12), isLocked: true, isGenerated: true, fromPlacement: true, isParked: true, exemptFrom: ['FRAME'], recurrence: 'ODD_WEEKS', startDate: '2096-09-03', endDate: '2097-05-28', splitOfId: uuid(2), extraGroupIds: [uuid(13)], studentIds: [uuid(14)] });
    await service().putBackInTransaction(db(), version([full, lesson(2)]), [uuid(1)]);
    const { arrays } = inserted();
    // ids, subject, class, teacher, co-teacher, room, day, start, end, locked, generated, förläggning, exemptions, parked, recurrence, start date, end date.
    expect(arrays.map((array) => array[0])).toEqual([uuid(1), uuid(100), uuid(101), uuid(10), uuid(11), uuid(12), 2, '08:00:00', '09:00:00', true, true, true, 'FRAME', true, 'ODD_WEEKS', '2096-09-03', '2097-05-28']);
  });

  it('gives a half its band back only when its original is back and the half still has the band the removal gave it', async () => {
    // 1 is cut from 5 (so its halves were given 5 when it went); 2 and 3 are its halves, 4 is a half of a lesson that stays.
    const held = [lesson(1, { splitOfId: uuid(5) }), lesson(5), lesson(2, { splitOfId: uuid(1) }), lesson(3, { splitOfId: uuid(1) }), lesson(4, { splitOfId: uuid(6) }), lesson(6)];
    await service().putBackInTransaction(db(), version(held), [uuid(1), uuid(3)]);
    // 3 is back itself (its band is written with the lessons); 4's original stays; only 2 is given back, if it still has 1's own original.
    expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({ where: { id: uuid(2), splitOfId: uuid(5) }, data: { splitOfId: uuid(1) } });
  });

  it('asks a half of a lesson that was whole for the band null: the removal gave it the original\'s own, which is none', async () => {
    await service().putBackInTransaction(db(), version([lesson(1), lesson(2, { splitOfId: uuid(1) })]), [uuid(1)]);
    expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({ where: { id: uuid(2), splitOfId: null }, data: { splitOfId: uuid(1) } });
  });

  it('puts nothing back from a version whose lesson the removal did not mark, though it names it by id as a band does (g683c F4)', async () => {
    await expect(service().putBackInTransaction(db(), version([lesson(1, { removed: undefined }), lesson(2, { splitOfId: uuid(1) })]), [uuid(1)])).resolves.toBe(false);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('knits the calendar rows that stand without a lesson to the one put back, and gives it the day it was made (g683c F1, F3)', async () => {
    tx.calendarLesson.updateMany.mockResolvedValue({ count: 1 });
    await service().putBackInTransaction(db(), version([lesson(1, { removed: { rows: [uuid(50), uuid(51)], createdAt: '2096-03-04T05:06:07.000Z' } }), lesson(2)]), [uuid(1), uuid(2)]);
    expect(tx.calendarLesson.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.calendarLesson.updateMany).toHaveBeenCalledWith({ where: { id: { in: [uuid(50), uuid(51)] }, masterLessonId: null }, data: { masterLessonId: uuid(1) } });
    expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: uuid(1) }, data: { createdAt: new Date('2096-03-04T05:06:07.000Z') }, select: { id: true } });
  });
});

describe('restoreTakesCalendarRows: whether the question before a restore says that published lessons go (g799b)', () => {
  const CURRENT = '11111111-2222-4333-8444-555555555555';
  const now = new Date('2026-08-06T12:00:00.000Z');
  const current = (over: Partial<MasterLessonRow> = {}) => ({ id: CURRENT, ...masterLessonRow({ extraGroups: [], participants: [], ...over }) });
  const held = (over: Partial<VersionLesson> = {}): VersionLesson => ({
    subjectId: SUBJECT_ID,
    studentGroupId: GROUP_ID,
    teacherId: TEACHER_ID,
    coTeacherId: null,
    roomId: ROOM_ID,
    dayOfWeek: 2,
    startTime: '08:05',
    endTime: '09:30',
    isLocked: true,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    extraGroupIds: [],
    studentIds: [],
    ...over,
  });
  /** The year's one lesson, the version's lessons, and what the two questions of the calendar answer. */
  async function ask(year: Array<ReturnType<typeof current>>, lessons: VersionLesson[], found: { replaced?: boolean; tray?: boolean } = {}) {
    const tx = createTxMock();
    tx.masterLesson.findMany.mockImplementation(answerRows(year));
    const asked: Array<{ text: string; values: unknown[] }> = [];
    tx.$queryRaw.mockImplementation(async (query: { strings: readonly string[]; values: unknown[] }) => {
      const text = query.strings.join('?');
      asked.push({ text, values: query.values });
      return [{ found: /h\("id", "keeps"\)/.test(text) ? (found.tray ?? false) : (found.replaced ?? false) }];
    });
    const takes = await restoreTakesCalendarRows(tx as unknown as PrismaClient, { academicYearId: YEAR_ID, createdAt: CREATED_AT, lessons }, now);
    return { takes, asked };
  }

  it('asks about the lessons the version leaves out, and says so when they have rows ahead', async () => {
    const gone = await ask([current()], [], { replaced: true });
    expect(gone.takes).toBe(true);
    expect(gone.asked[0]!.values[0]).toEqual([CURRENT]);
    expect((await ask([current()], [], { replaced: false })).takes).toBe(false);
  });

  it('asks nothing of the calendar for a version that is what stands', async () => {
    const same = await ask([current()], [held()], { replaced: true, tray: true });
    expect(same).toEqual({ takes: false, asked: [] });
  });

  it.each([
    ['a later first day', {}, { startDate: '2026-09-01' }, true],
    ['an earlier first day', { startDate: utcDate('2026-09-01') }, { startDate: '2026-08-20' }, false],
    ['an earlier last day', {}, { endDate: '2026-12-20' }, true],
    ['a later last day', { endDate: utcDate('2026-12-20') }, {}, false],
    ['odd weeks where it ran every week', {}, { recurrence: 'ODD_WEEKS' as const }, true],
    ['every week where it ran odd ones', { recurrence: 'ODD_WEEKS' as const }, {}, false],
    ['another day', {}, { dayOfWeek: 4 }, false],
  ])('counts a lesson that moves as one that loses rows only when the version runs it in fewer weeks: %s', async (_what, year, version, takes) => {
    expect((await ask([current(year)], [held(version)], { replaced: true })).takes).toBe(takes);
  });

  it('asks about the rows of a lesson the version has on the tray, with the weeks it may keep', async () => {
    const parked = await ask([current()], [held({ isParked: true, calendarWeeks: { lesson: CURRENT, weeks: [] } })], { tray: true });
    expect(parked.takes).toBe(true);
    expect(parked.asked).toHaveLength(1);
    expect(parked.asked[0]!.values).toEqual([[CURRENT], ['{"weeks":[]}'], now]);
  });
});
