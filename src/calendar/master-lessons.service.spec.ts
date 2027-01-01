import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import * as lessonAudience from './lesson-audience';
import { Prisma } from '@prisma/client';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import { leadsWritten, rowsWritten, statementsLike, textOf } from '../../test/utils/set-writes';
import type { PrismaService } from '../database/prisma.service';
import type { RealtimeService } from '../realtime/realtime.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { CreateMasterLessonDto } from './dto/create-master-lesson.dto';
import type { UpdateMasterLessonDto } from './dto/update-master-lesson.dto';
import * as judgeModule from './lesson-judge';
import * as weekRulesOfAWrite from '../swaps/week-rules-of-a-write';
import * as parkedClashes from '../publication/parked-clashes';
import { wroteUnderWeekRules } from './ruled-writes';
import * as layRoom from '../board-tray/lay-room';
import type { RoomRefusal } from '../board-tray/lay-room';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { MasterLessonsService, teacherDayWarning, LESSON_IS_PLACED } from './master-lessons.service';
import * as teacherNotices from './teacher-notices';

/** Monday. `remove`/`propagate` floor "today" to 2026-08-03T00:00:00Z. */
const NOW = new Date('2026-08-03T08:00:00.000Z');
const TODAY = new Date('2026-08-03T00:00:00.000Z');

const SCHOOL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const YEAR_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUBJECT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
/** The other lesson's subject — the other half of its own buffer's key. */
const OTHER_SUBJECT_ID = '00000000-aaaa-4aaa-8aaa-000000000004';
const GROUP_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const EXTRA_GROUP_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER_EXTRA_GROUP_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const TEACHER_ID = '99999999-9999-4999-8999-999999999999';
const CO_TEACHER_ID = '88888888-8888-4888-8888-888888888888';
const NEW_TEACHER_ID = '77777777-7777-4777-8777-777777777777';
const ROOM_ID = '66666666-6666-4666-8666-666666666666';
const LESSON_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_LESSON_ID = '44444444-4444-4444-8444-444444444444';
const STUDENT_ID = '33333333-3333-4333-8333-333333333331';
const OTHER_STUDENT_ID = '33333333-3333-4333-8333-333333333332';
/** A teaching group: a different id from the class, holding the same pupils. */
const TEACHING_GROUP_ID = '33333333-3333-4333-8333-333333333333';
const CAL_LESSON_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_CAL_LESSON_ID = '11111111-2222-4333-8444-666666666666';
/** testUser()'s default userId — the audit-trail actor. */
const USER_ID = '22222222-2222-4222-8222-222222222222';

/** "HH:MM" → the Date shape Prisma returns for a `@db.Time` column. */
const t = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
/** A `@db.Date` value: midnight UTC. */
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const NEW_ROOM_ID = '00000000-aaaa-4aaa-8aaa-000000000009';

/*
 * The database as Prisma answers it.
 *
 * A stub that resolves a whole row hands the service every column whether its
 * query asked for it or not, so a `select` that forgot a column the service
 * goes on to read passes here and fails in production as `undefined`. These
 * answer the way Prisma 5 does: only the selected columns come back, a select
 * with nothing truthy in it is refused before anything is read, a relation
 * named as `{}` comes back whole, and a findUnique without its key is refused.
 * A `where` is applied to the columns a fixture row spells out; a column the
 * row leaves out does not constrain it, so fixtures name only what a test is
 * about.
 */
type Row = Record<string, any>;
type Query = { where?: Row; select?: Row };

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

const same = (a: unknown, b: unknown): boolean =>
  a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([column, condition]) => {
    const value = row[column];
    if (value === undefined) return true;
    if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
      return Object.entries(condition as Row).every(([operator, operand]) => {
        if (operator === 'in') {
          return (operand as unknown[]).some((candidate) => same(value, candidate));
        }
        if (operator === 'not') return !same(value, operand);
        if (operator === 'notIn') {
          return !(operand as unknown[]).some((candidate) => same(value, candidate));
        }
        return matches(value, { [operator]: operand });
      });
    }
    return same(value, condition);
  });
}

/** findMany over a table: the rows the `where` admits, as selected. */
const answerRows =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    return Promise.resolve(
      rows.filter((row) => matches(row, query.where)).map((row) => project(row, query.select)),
    );
  };

/** findUnique over a table. */
const answerUnique =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    if (!query.where || Object.keys(query.where).length === 0) {
      throw new Error('Prisma refuses a findUnique without its unique key.');
    }
    const row = rows.find((candidate) => matches(candidate, query.where));
    return Promise.resolve(row ? project(row, query.select) : null);
  };

describe('MasterLessonsService', () => {
  let service: MasterLessonsService;
  let tx: TxMock;
  let prisma: PrismaMock;
  let realtime: { notifyMasterTimetableChanged: jest.Mock };
  let notifications: { recipientsForLessons: jest.Mock; recipientsPerLesson: jest.Mock; notifyUsers: jest.Mock; childrenToName: jest.Mock };
  /** The turn after a write's commit, on which what is said of it is said. */
  const afterCommit = async () => {
    for (let turn = 0; turn < 3; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  };

  beforeEach(() => {
    // setImmediate is the mock's later turn: the after-commit hooks (the others hear of a write once it has committed) run on it.
    jest.useFakeTimers({ doNotFake: ['setImmediate'] }).setSystemTime(NOW);
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    realtime = { notifyMasterTimetableChanged: jest.fn() };
    notifications = {
      recipientsForLessons: jest.fn().mockResolvedValue([]),
      recipientsPerLesson: jest.fn().mockResolvedValue([[], []]),
      notifyUsers: jest.fn().mockResolvedValue(0),
      childrenToName: jest.fn().mockResolvedValue(new Map()),
    };
    service = new MasterLessonsService(
      prisma as unknown as PrismaService,
      realtime as unknown as RealtimeService,
      notifications as unknown as NotificationsService,
    );

    // Quiet defaults; individual tests override what they assert on.
    sameDay([]);
    tx.availabilityConstraint.findMany.mockResolvedValue([]);
    tx.user.findMany.mockResolvedValue([]);
    tx.user.count.mockResolvedValue(0);
    tx.calendarLesson.findMany.mockResolvedValue([]);
    tx.calendarLesson.deleteMany.mockResolvedValue({ count: 0 });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /*
   * Schemaförslag (20261125090000): every hand edit takes its share of the
   * year's regeneration lock, after the plain read that names the year and
   * before its first row lock or write, so an edit beside an apply answers 409
   * within 5 s and the two cannot deadlock.
   */
  const editLockCalls = () =>
    (tx as unknown as { $executeRaw: jest.Mock }).$executeRaw.mock.calls.filter((call) =>
      (call[0] as readonly string[]).join('?').includes('app.lock_years_for_grundschema_edit'),
    );
  const editLockOrder = () => {
    const raw = (tx as unknown as { $executeRaw: jest.Mock }).$executeRaw;
    const at = raw.mock.calls.findIndex((call) =>
      (call[0] as readonly string[]).join('?').includes('app.lock_years_for_grundschema_edit'),
    );
    return raw.mock.invocationCallOrder[at]!;
  };
  /** 55P03 as @prisma/adapter-pg hands a lock_timeout over. */
  const lockTimeout = () =>
    new Prisma.PrismaClientKnownRequestError('canceling statement due to lock timeout', {
      code: 'P2010',
      clientVersion: '7',
      meta: { driverAdapterError: { cause: { originalCode: '55P03' } } },
    });
  const failEditLock = () => {
    const raw = (tx as unknown as { $executeRaw: jest.Mock }).$executeRaw;
    const original = raw.getMockImplementation();
    raw.mockImplementation(async (strings: readonly string[], ...values: unknown[]) => {
      if (strings.join('?').includes('app.lock_years_for_grundschema_edit')) throw lockTimeout();
      return original ? original(strings, ...values) : 0;
    });
  };

  /** The row shape LESSON_SELECT produces. Slot: Monday 10:00–11:00. */
  const lessonRecord = (overrides: Record<string, unknown> = {}) => ({
    id: LESSON_ID,
    academicYearId: YEAR_ID,
    subjectId: SUBJECT_ID,
    studentGroupId: GROUP_ID,
    teacherId: TEACHER_ID,
    coTeacherId: null,
    roomId: ROOM_ID,
    dayOfWeek: 1,
    startTime: t('10:00'),
    endTime: t('11:00'),
    isLocked: false,
    isParked: false,
    recurrence: 'ALL_WEEKS' as const,
    startDate: null as Date | null,
    endDate: null as Date | null,
    extraGroups: [] as Array<{ studentGroupId: string }>,
    participants: [] as Array<{ studentId: string }>,
    ...overrides,
  });

  /** An overlapping same-day lesson that collides with nothing by default. */
  const otherLesson = (overrides: Record<string, unknown> = {}) => ({
    id: OTHER_LESSON_ID,
    teacherId: '00000000-aaaa-4aaa-8aaa-000000000001',
    coTeacherId: null,
    roomId: '00000000-aaaa-4aaa-8aaa-000000000002',
    studentGroupId: '00000000-aaaa-4aaa-8aaa-000000000003',
    subjectId: OTHER_SUBJECT_ID,
    startTime: t('10:30'),
    endTime: t('11:30'),
    subject: { name: 'Math' },
    // What the judge calls the other lesson by when a clash names it (lesson-judge.ts).
    studentGroup: { name: '8B' },
    extraGroups: [] as Array<{ studentGroupId: string }>,
    participants: [] as Array<{ studentId: string }>,
    ...overrides,
  });

  /**
   * A refusal of the one judge (lesson-judge.ts): the problem's code, and the reason in its flat params. The
   * sentence a clash used to be told in ('Teacher already teaches Math in this slot.') is now the refusal's `detail`,
   * said in Swedish and pinned in master-lessons.judge.spec.ts.
   */
  const refusedAs = (reason: string, params: Record<string, unknown> = {}) => ({
    response: expect.objectContaining({
      code: 'MASTER_LESSON_REFUSED',
      params: expect.objectContaining({ reason, ...params }),
    }),
  });

  /** The year's lessons on the candidate's weekday, as the clash scan reads them. */
  const sameDay = (rows: Row[]) =>
    tx.masterLesson.findMany.mockImplementation(answerRows(rows));

  /**
   * Who sits where: each pupil's home class, and the teaching groups that hold
   * them. One table answers every roster read — the participants' home classes,
   * both halves of rosterOf, and the reverse count — the way the database does.
   */
  const arrangePupils = (
    pupils: Array<{ id: string; studentGroupId: string | null }>,
    members: Array<{ studentId: string; studentGroupId: string }> = [],
  ) => {
    tx.user.findMany.mockImplementation(answerRows(pupils));
    tx.studentGroupMember.findMany.mockImplementation(answerRows(members));
    tx.user.count.mockImplementation((query: Query) =>
      Promise.resolve(pupils.filter((pupil) => matches(pupil, query.where)).length),
    );
  };

  /**
   * The pupil buffers the year carries, as pupilBuffersOf reads them: the
   * requirements somebody wrote a number on, keyed by (class, subject) because
   * a MasterLesson cannot name its requirement any other way.
   *
   * Unstubbed the table answers `[]` — no school has written a number — which is
   * why every test above this one still measures the exact half-open window.
   */
  const arrangeBuffers = (
    rows: Array<{
      studentGroupId: string;
      subjectId: string;
      minutesBefore?: number;
      minutesAfter?: number;
    }>,
  ) =>
    tx.teachingRequirement.findMany.mockImplementation(
      answerRows(rows.map((row) => ({ minutesBefore: 0, minutesAfter: 0, ...row }))),
    );

  /**
   * The timplanspost behind a lesson and the rest of its week, as
   * distributionWarnings reads them: the post, its subject's default and both
   * names in ONE joined raw read keyed on the post's own (läsår, class,
   * subject), and the post's lessons by the same key — told apart from the
   * clash scan's read of the candidate's DAY, which `sameDay` keeps answering.
   * Every other raw statement (the publication mode's) answers as the mock's
   * default does: no row.
   */
  /** Whether a $queryRaw call is distributionWarnings' read of the post. A
   *  tagged template arrives as its strings; publish-mode's Prisma.sql does not. */
  const isPostRead = (first: unknown): boolean =>
    Array.isArray(first) && first.join('?').includes('FROM "TeachingRequirements" r');

  const arrangeDistribution = (
    post: {
      subject: { maxLessonsPerDay?: number | null; minDaysBetween?: number | null };
      ownDistribution?: boolean;
      maxLessonsPerDay?: number | null;
      minDaysBetween?: number | null;
    } | null,
    week: Row[],
    /** The rest of the post's row (postOf): its figures, and `shared`. */
    figures: Record<string, unknown> = {},
  ) => {
    const postRaw = jest.fn((strings: unknown, ...values: unknown[]) => {
      if (!isPostRead(strings)) return Promise.resolve([]);
      const keyed =
        values[0] === YEAR_ID && values[1] === GROUP_ID && values[2] === SUBJECT_ID;
      return Promise.resolve(
        post === null || !keyed
          ? []
          : [
              {
                ownDistribution: post.ownDistribution ?? false,
                maxLessonsPerDay: post.maxLessonsPerDay ?? null,
                minDaysBetween: post.minDaysBetween ?? null,
                subjectMaxLessonsPerDay: post.subject.maxLessonsPerDay ?? null,
                subjectMinDaysBetween: post.subject.minDaysBetween ?? null,
                subjectName: 'Idrott',
                groupName: '7A',
                ...figures,
              },
            ],
      );
    });
    Object.assign(tx, { $queryRaw: postRaw });
    const clashScan = tx.masterLesson.findMany.getMockImplementation()!;
    tx.masterLesson.findMany.mockImplementation((query: Query = {}) =>
      query.where && 'subjectId' in query.where
        ? answerRows(
            week.map((lesson) => ({
              academicYearId: YEAR_ID,
              studentGroupId: GROUP_ID,
              subjectId: SUBJECT_ID,
              isParked: false,
              recurrence: 'ALL_WEEKS',
              startDate: null,
              endDate: null,
              ...lesson,
            })),
          )(query)
        : clashScan(query),
    );
    return postRaw;
  };

  /** A förläggning with a room as the lunch read's statement gives it: 7A's idrott, Monday 13.00, an hour, unless said otherwise. */
  const placementRow = (over: Row = {}): Row => ({
    kind: 'P',
    id: '00000000-bbbb-4bbb-8bbb-0000000000c1',
    dayOfWeek: 1,
    startTime: t('13:00'),
    endTime: null,
    minutes: 60,
    recurrence: 'ALL_WEEKS',
    studentGroupId: GROUP_ID,
    startDate: null,
    endDate: null,
    low: null,
    high: null,
    numbering: null,
    subjectId: SUBJECT_ID,
    teacherId: TEACHER_ID,
    coTeacherId: null,
    ...over,
  });
  /** A lesson Generera wrote from that förläggning and nothing else keeps, as the same statement gives it (which of them are is the statement's to say). */
  const writtenRow = (over: Row = {}): Row => placementRow({ kind: 'W', id: OTHER_LESSON_ID, endTime: t('14:00'), minutes: null, low: 0, ...over });
  /** Answers the read of the year's förläggningar and says how often it was asked (week-placements.ts). */
  const arrangePlacements = (rows: Row[]) => {
    const otherRaw = tx.$queryRaw;
    let asked = 0;
    Object.assign(tx, {
      $queryRaw: jest.fn((first: unknown, ...values: unknown[]) => {
        if (!(first as { strings?: string[] }).strings?.join('?').includes('FROM "TeachingRequirementPlacements" p')) return otherRaw(first, ...values);
        asked += 1;
        return Promise.resolve(rows);
      }),
    });
    return () => asked;
  };

  /**
   * Delade lektioner: 7A's idrott as a shared post — three lessons, Bo
   * (SHARE_TEACHER) takes one and the lesson's own teacher (TEACHER_ID) the
   * rest — with no distribution rule, and its placed week, each lesson with
   * the teacher who leads it. The shares come back as storedSharesOf reads
   * them.
   */
  const SHARE_TEACHER = '00000000-bbbb-4bbb-8bbb-0000000000b0';
  const arrangeShared = (week: Row[]) => {
    tx.teachingRequirementShare.findMany.mockResolvedValue([{ teacherId: SHARE_TEACHER, lessons: 1, minutes: 60 }]);
    return arrangeDistribution({ subject: {} }, week, {
      id: '00000000-bbbb-4bbb-8bbb-0000000000a0',
      teacherId: TEACHER_ID,
      coTeacherId: null,
      lessonsPerWeek: 3,
      minutesPerLesson: 60,
      lessonLengths: [],
      shared: true,
    });
  };

  /**
   * The rows a hand edit's warnings can come from, and the columns it reads of
   * them. The work rule limits a day by its cap, its lunch or its rest
   * (LIMITS_A_DAY); the post holds two more limits, the days and the limit for
   * teaching in a row (POST_LIMITED), HR data both. The gate counts the same
   * filters inside the school's statement.
   */
  const WORK_RULE_FILTER = {
    OR: [{ maxTeachingMinutesPerDay: { not: null } }, { lunchMinutes: { not: null } }, { minDailyRestMinutes: { not: null } }],
  };
  const WORK_RULE_SELECT = { userId: true, maxTeachingMinutesPerDay: true, lunchMinutes: true, lunchStartTime: true, lunchEndTime: true, minDailyRestMinutes: true };
  const POST_FILTER = {
    OR: [{ maxTeachingDaysPerWeek: { not: null } }, { maxConsecutiveTeachingMinutes: { not: null } }],
  };
  const POST_SELECT = {
    userId: true,
    maxTeachingDaysPerWeek: true,
    maxConsecutiveTeachingMinutes: true,
    consecutiveBreakMinutes: true,
  };

  /**
   * Lärarens dag as teacherDayWarnings reads it: the teachers' caps, the day
   * limits and the limits for teaching in a row of their posts, and every lesson of the year they are on — told
   * apart from the clash scan of the candidate's DAY and the ämnesfördelning's
   * week of one post by its OR over the two teacher columns, and answered as
   * that OR asks. Every other masterLesson.findMany answers as before. Rows
   * carry `isParked`, so a parked one comes back only to a read that forgot to
   * leave it out. And what the edited lessons are called, in the one raw
   * statement that asks it (by the lessons' ids) — LESSON_ID is Idrott för 7A,
   * as the ämnesfördelning's post calls it; every other raw statement
   * answers as it did before.
   */
  const arrangeTeacherDay = ({
    caps = [],
    limits = [],
    week = [],
    names = [{ id: LESSON_ID, subjectName: 'Idrott', groupName: '7A' }],
  }: {
    /** Work-rule rows; any column beyond the cap is a stray the service must not read. */
    caps?: Array<{ userId: string; maxTeachingMinutesPerDay?: number | null } & Record<string, unknown>>;
    limits?: Array<{
      userId: string;
      maxTeachingDaysPerWeek?: number | null;
      maxConsecutiveTeachingMinutes?: number | null;
      consecutiveBreakMinutes?: number | null;
    }>;
    week?: Row[];
    names?: Array<{ id: string; subjectName: string; groupName: string }>;
  }) => {
    const otherRaw = tx.$queryRaw;
    Object.assign(tx, {
      $queryRaw: jest.fn((strings: unknown, ...values: unknown[]) =>
        isNameRead(strings)
          ? Promise.resolve(names.filter((row) => (values[0] as string[]).includes(row.id)))
          : otherRaw(strings, ...values),
      ),
    });
    tx.teacherWorkRule.findMany.mockImplementation(answerRows(caps));
    tx.teacherEmployment.findMany.mockImplementation(
      answerRows(limits.map((limit) => ({ academicYearId: YEAR_ID, ...limit }))),
    );
    const otherReads = tx.masterLesson.findMany.getMockImplementation()!;
    tx.masterLesson.findMany.mockImplementation((query: Query = {}) => {
      // The teacher's week is the read by either teacher column; a post's week is by either class column.
      if (!query.where || !('OR' in query.where) || !('teacherId' in (query.where.OR as Row[])[0]!)) return otherReads(query);
      const [lead, co] = query.where.OR as [{ teacherId: { in: string[] } }, { coTeacherId: { in: string[] } }];
      const rest = Object.fromEntries(Object.entries(query.where).filter(([column]) => column !== 'OR'));
      return answerRows(
        week.filter(
          (row) => lead.teacherId.in.includes(row.teacherId) || co.coTeacherId.in.includes(row.coTeacherId),
        ),
      )({ ...query, where: rest });
    });
  };

  /** A lesson of a teacher's week: TEACHER_ID's, every week, placed. */
  const taught = (id: string, dayOfWeek: number, start: string, end: string, extra: Row = {}): Row => ({
    id,
    academicYearId: YEAR_ID,
    teacherId: TEACHER_ID,
    coTeacherId: null,
    dayOfWeek,
    startTime: t(start),
    endTime: t(end),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isParked: false,
    ...extra,
  });

  /** The teacher-day reads that went out, by their own where. */
  const weekReads = () =>
    (tx.masterLesson.findMany.mock.calls as Array<[Query]>).filter(([query]) => query.where && 'OR' in query.where);

  /** Whether a $queryRaw call is teacherDayWarnings' read of the lessons' names. */
  const isNameRead = (first: unknown): boolean =>
    Array.isArray(first) && first.join('?').includes('FROM "MasterLessons" m');
  /** The lesson ids each read of the names asked about. */
  const nameReads = () =>
    (tx.$queryRaw.mock.calls as Array<[unknown, ...unknown[]]>)
      .filter(([strings]) => isNameRead(strings))
      .map(([, ids]) => ids);

  /** A schemaläggare without HR-läs: reads the timetable, not the post's figures. */
  const scheduler = () => testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false, channel: 'WEB' });

  // -------------------------------------------------------------------
  // create
  // -------------------------------------------------------------------

  /** The params of the warning the judge gives a change that takes a class's lunch break of the week as it stands (L1). */
  const BREAK_TAKEN = { noBreak: 1, className: '7A', day: 2, minutes: 30, windowStart: '11:00', windowEnd: '13:00' };
  /** The judge as it is, with that warning on every verdict: what each write path does with it is what is asked here. */
  const judgeThatWarns = () => {
    const real = judgeModule.judgeLessons;
    return jest.spyOn(judgeModule, 'judgeLessons').mockImplementation(async (...args) => (await real(...args)).map((verdict) => ({ ...verdict, lunchTaken: BREAK_TAKEN })));
  };

  describe('create', () => {
    const createDto = (
      overrides: Partial<CreateMasterLessonDto> = {},
    ): CreateMasterLessonDto => ({
      academicYearId: YEAR_ID,
      subjectId: SUBJECT_ID,
      studentGroupId: GROUP_ID,
      teacherId: TEACHER_ID,
      roomId: ROOM_ID,
      dayOfWeek: 1,
      startTime: '10:00',
      endTime: '11:00',
      ...overrides,
    });

    const arrangeCreate = () => {
      tx.academicYear.findUnique.mockImplementation(
        answerUnique([{ id: YEAR_ID, schoolId: SCHOOL_ID }]),
      );
      tx.masterLesson.create.mockResolvedValue(
        lessonRecord({
          extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }],
          participants: [{ studentId: STUDENT_ID }],
        }),
      );
    };

    it('locks no year row-level security has not shown: a year it does not see is 404 without the edit lock', async () => {
      tx.academicYear.findUnique.mockResolvedValue(null);
      await expect(service.create(createDto(), testUser())).rejects.toThrow(NotFoundException);
      expect(editLockCalls()).toEqual([]);
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
    });

    it('runs under withRls for the calling principal and maps the created row', async () => {
      arrangeCreate();
      const user = testUser();

      await expect(service.create(createDto(), user)).resolves.toEqual({
        id: LESSON_ID,
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        dayOfWeek: 1,
        startTime: '10:00',
        endTime: '11:00',
        roomId: ROOM_ID,
        teacherId: TEACHER_ID,
        coTeacherId: null,
        isLocked: false,
        isParked: false,
        // Defaults: every week, and the academic year's own boundaries.
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        extraGroupIds: [EXTRA_GROUP_ID],
        studentIds: [STUDENT_ID],
        // No timplanspost with an ämnesfördelning, so nothing to warn about.
        warnings: [],
      });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(prisma.withSystemTransaction).not.toHaveBeenCalled();
      expect(prisma.withServicePrincipal).not.toHaveBeenCalled();
    });

    it('asks of a person’s own lesson whether it leaves a class with no lesson before a rast that asks for one, and not of a proposal (L2c)', async () => {
      arrangeCreate();
      const warning = { code: 'NO_LESSON_BEFORE_RAST' as const, params: { className: '7A', day: 1, rast: 'Rasten' } };
      const asked = jest.spyOn(weekRulesOfAWrite, 'rastBeforeWarnings').mockResolvedValue([warning]);
      try {
        const saved = await service.create(createDto(), testUser());
        expect(saved.warnings).toContainEqual(warning);
        // The written lesson, which stood nowhere.
        expect(asked.mock.calls.map((call) => call.slice(2))).toEqual([[YEAR_ID, [expect.objectContaining({ id: LESSON_ID })], new Map()]]);
        asked.mockClear();
        const proposed = await service.create(createDto(), testUser(), undefined, { proposal: true });
        expect(proposed.warnings).not.toContainEqual(warning);
        expect(asked).not.toHaveBeenCalled();
      } finally {
        asked.mockRestore();
      }
    });

    it('says the judge’s lunch warning with the lesson it wrote, and asks the judge as of a proposal only when it is told to (L1)', async () => {
      arrangeCreate();
      const judged = judgeThatWarns();
      try {
        const saved = await service.create(createDto(), testUser());
        expect(saved.warnings).toEqual([{ code: 'LUNCH_BREAK_TAKEN', params: BREAK_TAKEN }]);
        expect(judged.mock.calls.map((call) => call[4])).toEqual([{ forWrite: true }]);
        judged.mockClear();
        await service.create(createDto(), testUser(), undefined, { proposal: true });
        expect(judged.mock.calls.map((call) => call[4])).toEqual([{ forWrite: true, proposal: true }]);
      } finally {
        judged.mockRestore();
      }
    });

    it('tells the others which lesson it made once the transaction has committed, and not inside it', async () => {
      // A collaborator reads the lesson on hearing of it: it must be there to read (use-timetable-realtime.ts).
      arrangeCreate();
      const withRls = prisma.withRls.getMockImplementation()!;
      let heardInside: boolean | null = null;
      prisma.withRls.mockImplementation((user: unknown, fn: (client: unknown) => Promise<unknown>) =>
        withRls(user, async (client: unknown) => {
          const result = await fn(client);
          heardInside = realtime.notifyMasterTimetableChanged.mock.calls.length > 0;
          return result;
        }),
      );

      await service.create(createDto(), testUser());

      expect(heardInside).toBe(false);
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [LESSON_ID] });
    });

    // Lägg det som går's Ta in writes up to 600 lessons in one transaction through createIn, and each used to be told of for itself: 130 lessons taken in were 130
    // events, and every open timetable answered each with a read and a refresh of its lists. A transaction is told of once.
    it('tells of the lessons one transaction wrote once, naming them all, when it has committed', async () => {
      arrangeCreate();
      tx.masterLesson.create.mockResolvedValueOnce(lessonRecord({ id: LESSON_ID })).mockResolvedValueOnce(lessonRecord({ id: OTHER_LESSON_ID }));
      const user = testUser();

      await prisma.withRls(user, async (client: unknown) => {
        await service.createIn(client as never, createDto(), user);
        await service.createIn(client as never, createDto({ dayOfWeek: 2 }), user);
        expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
      });

      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [LESSON_ID, OTHER_LESSON_ID] });
    });

    it('tells at once when there is no transaction to wait for: a lesson made outside one is not held back for a commit that never comes (g465 L-5)', async () => {
      arrangeCreate();
      const user = testUser();

      // Not through withRls: the tx is no registered transaction, so commitLocal has no scope and the telling is not held.
      await service.createIn(tx as never, createDto(), user);

      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [LESSON_ID] });
    });

    it('names a lesson once when a transaction writes it twice', async () => {
      arrangeCreate();
      const user = testUser();
      await prisma.withRls(user, async (client: unknown) => {
        await service.createIn(client as never, createDto(), user);
        await service.createIn(client as never, createDto(), user);
      });
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [LESSON_ID] });
    });

    it('says nothing of a write that did not commit', async () => {
      arrangeCreate();
      tx.masterLesson.create.mockRejectedValue(new Error('deadlock detected'));

      await expect(service.create(createDto(), testUser())).rejects.toThrow('deadlock detected');

      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
    });

    // The composite (id, schoolId) keys added in 20260822130000 are what stop a
    // lesson naming another school's subject, group, teacher or room, and they
    // report it as P2003. Nothing here catches it on purpose: the exception
    // filter renders a bare P2003 as 400 "references a resource that does not
    // exist", which is what a foreign id is from inside the caller's tenant.
    // Wrapping this in `rethrowPrismaError` would quietly turn that into a 409.
    it('lets a reference the database refuses reach the filter as P2003', async () => {
      arrangeCreate();
      tx.masterLesson.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Foreign key constraint failed', {
          code: 'P2003',
          clientVersion: Prisma.prismaVersion.client,
        }),
      );

      await expect(
        service.create(createDto(), testUser()),
      ).rejects.toMatchObject({ code: 'P2003' });
    });

    it('warns of a room the generator would not use for a lesson created in it, and saves it (E18c, g771)', async () => {
      arrangeCreate();
      const asked = jest.spyOn(layRoom, 'roomRefusalOf').mockResolvedValue({
        reason: 'SEATS',
        room: { id: ROOM_ID, name: 'Sal 12', capacity: 24, roomTypeId: null, minGradeLevel: null, maxGradeLevel: null },
        subjectName: 'Idrott',
        groupName: '7A',
        requiredRoomTypeId: null,
        size: 30,
        minGradeLevel: null,
        maxGradeLevel: null,
      });
      const saved = await service.create(createDto(), testUser());
      expect(tx.masterLesson.create).toHaveBeenCalled();
      expect(saved.warnings).toEqual(expect.arrayContaining([{ code: 'ROOM_TOO_SMALL', params: { requirement: 'Idrott för 7A', room: 'Sal 12', seats: 24, size: 30 } }]));
      const [, , brick, known] = asked.mock.calls[0]!;
      expect(brick).toMatchObject({ academicYearId: YEAR_ID, roomId: ROOM_ID, subjectId: SUBJECT_ID, studentGroupId: GROUP_ID, extraGroupIds: [EXTRA_GROUP_ID], studentIds: [STUDENT_ID] });
      expect(known).toMatchObject({ year: { id: YEAR_ID, schoolId: SCHOOL_ID } });
      // A lesson without a room reads nothing for it.
      asked.mockClear();
      tx.masterLesson.create.mockResolvedValue(lessonRecord({ roomId: null }));
      const parked = await service.create(createDto({ roomId: undefined }), testUser());
      expect(parked.warnings.filter((warning) => warning.code.startsWith('ROOM_'))).toEqual([]);
      expect(asked).not.toHaveBeenCalled();
      jest.restoreAllMocks();
    });

    it('persists the tenant from the academic-year row, not from the payload', async () => {
      arrangeCreate();

      await service.create(
        createDto({
          extraGroupIds: [EXTRA_GROUP_ID],
          studentIds: [STUDENT_ID],
        }),
        testUser(),
      );

      expect(tx.masterLesson.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          subjectId: SUBJECT_ID,
          studentGroupId: GROUP_ID,
          teacherId: TEACHER_ID,
          coTeacherId: null,
          roomId: ROOM_ID,
          dayOfWeek: 1,
          startTime: new Date('1970-01-01T10:00:00.000Z'),
          endTime: new Date('1970-01-01T11:00:00.000Z'),
          isLocked: false,
          isGenerated: false,
          recurrence: 'ALL_WEEKS',
          startDate: null,
          endDate: null,
          extraGroups: {
            create: [{ studentGroupId: EXTRA_GROUP_ID }],
          },
          participants: {
            create: [{ studentId: STUDENT_ID }],
          },
        },
        select: expect.any(Object),
      });
    });

    it('persists a co-teacher, which no request could carry until now', async () => {
      /*
       * The column existed and the solver wrote it, but no request could: the
       * create and update DTOs had no field for it. So a co-taught lesson lost
       * its second teacher the moment a delete was undone — the undo recreates
       * through this very route.
       */
      arrangeCreate();

      await service.create({ ...createDto(), coTeacherId: CO_TEACHER_ID }, testUser());

      expect(tx.masterLesson.create.mock.calls[0][0].data.coTeacherId).toBe(
        CO_TEACHER_ID,
      );
    });

    it('sends the co-teacher into the clash check, not only the primary', async () => {
      // _detectConflicts reads candidate.coTeacherId. Leaving it off the
      // candidate meant a create naming a co-teacher was checked against half
      // the room — the teacher who is also in it went unexamined.
      arrangeCreate();
      // Already teaching 10:30-11:30, which the 10:00-11:00 candidate overlaps.
      sameDay([
        otherLesson({ teacherId: CO_TEACHER_ID }),
      ]);

      await expect(
        service.create({ ...createDto(), coTeacherId: CO_TEACHER_ID }, testUser()),
      ).rejects.toThrow();
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
    });

    // -----------------------------------------------------------------
    // Shared pupils across DIFFERENT groups.
    //
    // The group check above asks whether two groups are THE SAME. 4.1 and 4ma1
    // are not, and they hold Alva both — so the API accepted a double-booking
    // the web client's own engine (web/lib/conflicts.ts, groupsShareStudents)
    // has always refused. Every writer that is not that client — the solver, an
    // import, the mobile app, curl — went straight past it.
    // -----------------------------------------------------------------

    /** Route the two user.findMany call shapes to their own answers. */
    const arrangeRoster = (opts: {
      homeClass?: Array<{ id: string; studentGroupId: string }>;
      teachingGroups?: Array<{ studentId: string; studentGroupId: string }>;
    }) => {
      tx.user.findMany.mockImplementation((args: Record<string, any>) =>
        Promise.resolve(
          args?.where?.studentGroupId ? (opts.homeClass ?? []) : [],
        ),
      );
      tx.studentGroupMember.findMany.mockResolvedValue(opts.teachingGroups ?? []);
    };

    it('refuses a lesson whose pupils already sit in another group at that hour', async () => {
      arrangeCreate();
      sameDay([
        otherLesson({ studentGroupId: TEACHING_GROUP_ID }),
      ]);
      // Alva's home class is the candidate's group, and she is enrolled in the
      // teaching group the other lesson is filed under. Two different ids, one
      // pupil, one hour.
      arrangeRoster({
        homeClass: [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
        teachingGroups: [
          { studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID },
        ],
      });

      await expect(service.create(createDto(), testUser())).rejects.toMatchObject(refusedAs('PUPILS'));
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
    });

    it('refuses it the other way round too', async () => {
      arrangeCreate();
      // Now the CANDIDATE is the teaching group and the other lesson is the
      // home class. Reading one side of the roster only would answer "no shared
      // pupils" here, since the interesting pair is always one of each.
      sameDay([
        otherLesson({ studentGroupId: GROUP_ID }),
      ]);
      arrangeRoster({
        homeClass: [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
        teachingGroups: [
          { studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID },
        ],
      });

      await expect(
        service.create(
          createDto({ studentGroupId: TEACHING_GROUP_ID }),
          testUser(),
        ),
      ).rejects.toMatchObject(refusedAs('PUPILS'));
    });

    it('allows two groups that merely sit at the same hour', async () => {
      arrangeCreate();
      sameDay([
        otherLesson({ studentGroupId: TEACHING_GROUP_ID }),
      ]);
      // Different pupils. Two halves of a year taught in parallel is the point
      // of splitting them, not a clash.
      arrangeRoster({
        homeClass: [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
        teachingGroups: [
          { studentId: OTHER_STUDENT_ID, studentGroupId: TEACHING_GROUP_ID },
        ],
      });

      await service.create(createDto(), testUser());
      expect(tx.masterLesson.create).toHaveBeenCalled();
    });

    it('says it once when the group clashes with itself', async () => {
      arrangeCreate();
      // The commonest clash of all: 4.1 booked twice. Its pupils are shared
      // with itself by definition, so an unconditional pupil check would append
      // a second sentence saying the same thing in other words.
      sameDay([
        otherLesson({ studentGroupId: GROUP_ID }),
      ]);
      arrangeRoster({
        homeClass: [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
      });

      await expect(
        service.create(createDto(), testUser()),
      ).rejects.toMatchObject(refusedAs('GROUP'));
    });

    it('asks the database nothing about pupils when no lesson overlaps', async () => {
      arrangeCreate();
      // Same day, an hour later. The common save lands on a day that is busy
      // but not at this hour, and paying for a roster there would be a tax on
      // every write.
      sameDay([
        otherLesson({ startTime: t('13:00'), endTime: t('14:00') }),
      ]);

      await service.create(createDto(), testUser());
      // The clash rule asked nothing of the pupils. The one read left is the judge's own, of the candidate's class,
      // for the years its ramtid and the rules on årskurser are asked in (lesson-judge.ts).
      expect(tx.studentGroupMember.findMany).toHaveBeenCalledTimes(1);
      expect(tx.studentGroupMember.findMany.mock.calls[0]![0].where.studentGroupId.in).toEqual([GROUP_ID]);
    });

    // Regeneration deletes what it owns. If this path ever left the column to
    // its default and the default moved, every lesson an admin placed by hand
    // would be deleted on the next optimizer run — so the write is asserted
    // here rather than trusted to the schema.
    // The roster below is read the way the database reads it — by the groups
    // in play — so a group left out of the question has no pupils to share.

    it('finds pupils shared with a group the other lesson only brings along', async () => {
      // 4ma1 attends the other lesson as an extra group rather than as its own.
      // It is in the room all the same, and Alva with it.
      arrangeCreate();
      sameDay([otherLesson({ extraGroups: [{ studentGroupId: TEACHING_GROUP_ID }] })]);
      arrangePupils(
        [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
        [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
      );

      await expect(service.create(createDto(), testUser())).rejects.toMatchObject(refusedAs('PUPILS'));
    });

    it('finds the shared pupil wherever she sits in the class list', async () => {
      arrangeCreate();
      sameDay([otherLesson({ studentGroupId: TEACHING_GROUP_ID })]);
      // Alva is listed first, and a classmate who takes no part in 4ma1 after.
      arrangePupils(
        [
          { id: STUDENT_ID, studentGroupId: GROUP_ID },
          { id: OTHER_STUDENT_ID, studentGroupId: GROUP_ID },
        ],
        [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
      );

      await expect(service.create(createDto(), testUser())).rejects.toMatchObject(refusedAs('PUPILS'));
    });

    describe('Ersättande grupper: a replacing group’s members are not on its subject’s other lessons', () => {
      // The candidate is 7A's svenska (SUBJECT_ID); the other lesson is the
      // teaching group's, which holds Alva of 7A.
      const replacing = (replacesSubjectId: string, academicYearId = YEAR_ID) =>
        tx.studentGroup.findMany.mockResolvedValue([
          { id: TEACHING_GROUP_ID, halfOfId: null, replacesSubjectId, academicYearId },
        ]);

      it('lets SvA7 sit beside 7A’s svenska, which it replaces', async () => {
        arrangeCreate();
        replacing(SUBJECT_ID);
        sameDay([otherLesson({ studentGroupId: TEACHING_GROUP_ID })]);
        arrangePupils(
          [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
          [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
        );

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        // The replacing groups came with the halves, in the one group read.
        expect(tx.studentGroup.findMany).toHaveBeenCalledWith({
          where: {
            OR: [
              { id: { in: expect.arrayContaining([GROUP_ID, TEACHING_GROUP_ID]) } },
              { halfOfId: { in: expect.arrayContaining([GROUP_ID, TEACHING_GROUP_ID]) } },
              { replacesSubjectId: { in: [SUBJECT_ID, OTHER_SUBJECT_ID] }, academicYearId: YEAR_ID },
            ],
          },
          select: { id: true, halfOfId: true, replacesSubjectId: true, academicYearId: true, kind: true },
        });
      });

      it('lets last year’s replacing group take nobody off this year’s svenska', async () => {
        arrangeCreate();
        replacing(SUBJECT_ID, 'last-year');
        sameDay([otherLesson({ studentGroupId: TEACHING_GROUP_ID })]);
        arrangePupils(
          [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
          [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
        );

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(refusedAs('PUPILS'));
      });

      it('refuses what the board refuses: a group whose shared pupils are all in SvA7 still keeps off 7A’s svenska', async () => {
        // Ma7 holds only Alva, who is in SvA7: the exact pupils share nobody,
        // but 7A's svenska answers for "7A without SvA7", which pairs with
        // every partner of 7A's but SvA7 — the board's and the engine's rule.
        arrangeCreate();
        replacing(SUBJECT_ID);
        sameDay([otherLesson({ studentGroupId: OTHER_EXTRA_GROUP_ID })]);
        arrangePupils(
          [
            { id: STUDENT_ID, studentGroupId: GROUP_ID },
            { id: OTHER_STUDENT_ID, studentGroupId: GROUP_ID },
          ],
          [
            { studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID },
            { studentId: STUDENT_ID, studentGroupId: OTHER_EXTRA_GROUP_ID },
          ],
        );

        await expect(service.create(createDto(), testUser())).rejects.toThrow(ConflictException);
      });

      it('does not hold a SvA pupil named on another lesson against 7A’s svenska', async () => {
        // Alva (7A, in SvA7) is named on the other lesson; she is not on 7A's
        // svenska, so the class is free at that hour.
        arrangeCreate();
        replacing(SUBJECT_ID);
        sameDay([otherLesson({ studentGroupId: OTHER_EXTRA_GROUP_ID, participants: [{ studentId: STUDENT_ID }] })]);
        arrangePupils(
          [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
          [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
        );

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
      });

      it('still keeps it off every other lesson of 7A', async () => {
        arrangeCreate();
        replacing(OTHER_EXTRA_GROUP_ID);
        sameDay([otherLesson({ studentGroupId: TEACHING_GROUP_ID })]);
        arrangePupils(
          [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
          [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
        );

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(refusedAs('PUPILS'));
      });

      it('keeps a teaching group’s own svenska apart from SvA7 when they share a pupil: placed in it, she goes there', async () => {
        // The candidate is Ma7's svenska (a fördjupning, a teaching group and
        // not a half); Alva is in it and in SvA7, whose lesson is the other.
        arrangeCreate();
        tx.studentGroup.findMany.mockResolvedValue([
          { id: TEACHING_GROUP_ID, halfOfId: null, replacesSubjectId: SUBJECT_ID, academicYearId: YEAR_ID, kind: 'TEACHING_GROUP' },
          { id: OTHER_EXTRA_GROUP_ID, halfOfId: null, replacesSubjectId: null, academicYearId: YEAR_ID, kind: 'TEACHING_GROUP' },
        ]);
        sameDay([otherLesson({ studentGroupId: TEACHING_GROUP_ID, subjectId: SUBJECT_ID })]);
        arrangePupils(
          [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
          [
            { studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID },
            { studentId: STUDENT_ID, studentGroupId: OTHER_EXTRA_GROUP_ID },
          ],
        );

        await expect(service.create(createDto({ studentGroupId: OTHER_EXTRA_GROUP_ID }), testUser())).rejects.toThrow(
          ConflictException,
        );
      });

      it('keeps the lessons of two groups replacing svenska apart when a pupil is in both', async () => {
        // SvA7 and SvA7 stöd both replace svenska, and Alva is in both: she
        // keeps the lessons of either, so they may not sit side by side.
        arrangeCreate();
        tx.studentGroup.findMany.mockResolvedValue([
          { id: TEACHING_GROUP_ID, halfOfId: null, replacesSubjectId: SUBJECT_ID, academicYearId: YEAR_ID, kind: 'TEACHING_GROUP' },
          { id: OTHER_EXTRA_GROUP_ID, halfOfId: null, replacesSubjectId: SUBJECT_ID, academicYearId: YEAR_ID, kind: 'TEACHING_GROUP' },
        ]);
        sameDay([otherLesson({ studentGroupId: TEACHING_GROUP_ID, subjectId: SUBJECT_ID })]);
        arrangePupils(
          [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
          [
            { studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID },
            { studentId: STUDENT_ID, studentGroupId: OTHER_EXTRA_GROUP_ID },
          ],
        );

        await expect(service.create(createDto({ studentGroupId: OTHER_EXTRA_GROUP_ID }), testUser())).rejects.toThrow(
          ConflictException,
        );
      });

      it('keeps a pupil named on 7A’s svenska on it, so SvA7 may not sit beside it', async () => {
        arrangeCreate();
        replacing(SUBJECT_ID);
        sameDay([otherLesson({ studentGroupId: TEACHING_GROUP_ID })]);
        arrangePupils(
          [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
          [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
        );

        await expect(service.create(createDto({ studentIds: [STUDENT_ID] }), testUser())).rejects.toThrow(
          ConflictException,
        );
      });
    });

    describe('Delade salar: a room the school lets several groups use at once', () => {
      // 7A (the candidate's class), 7B and 7C hold two pupils each; the room
      // is ROOM_ID, where every other lesson below already stands at 10:30.
      const CLASS_B = '00000000-aaaa-4aaa-8aaa-0000000000b1';
      const CLASS_C = '00000000-aaaa-4aaa-8aaa-0000000000c1';
      const roster = () =>
        arrangePupils([
          { id: 'a1', studentGroupId: GROUP_ID },
          { id: 'a2', studentGroupId: GROUP_ID },
          { id: 'b1', studentGroupId: CLASS_B },
          { id: 'b2', studentGroupId: CLASS_B },
          { id: 'c1', studentGroupId: CLASS_C },
          { id: 'c2', studentGroupId: CLASS_C },
        ]);
      /** The school's rule and its marked rooms, as readSharedMode and readSharedSeats read them. */
      const arrangeShared = (
        mode: 'OFF' | 'SOFT' | 'HARD' | null,
        room: { canBeShared: boolean; capacity: number | null } | null = { canBeShared: true, capacity: 4 },
      ) => {
        tx.lunchSetting.findFirst.mockResolvedValue(mode === null ? null : { placementSharedMode: mode });
        tx.room.findMany.mockImplementation((query: Query = {}) =>
          Promise.resolve(room !== null && query.where?.canBeShared ? [{ id: ROOM_ID, ...room }] : []),
        );
      };
      const inRoom = (id: string, studentGroupId: string, overrides: Record<string, unknown> = {}) =>
        otherLesson({ id, studentGroupId, roomId: ROOM_ID, ...overrides });
      const ROOM_REFUSED = refusedAs('ROOM');

      it('lets two classes share the room when their pupils fit its capacity', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD');
        sameDay([inRoom('b', CLASS_B)]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        // The rule was read for the school of the läsår, and the room by its id.
        expect(tx.lunchSetting.findFirst).toHaveBeenCalledWith({
          where: { school: { academicYears: { some: { id: YEAR_ID } } } },
          select: { placementSharedMode: true },
        });
        expect(tx.room.findMany).toHaveBeenCalledWith({
          where: { id: { in: [ROOM_ID] }, canBeShared: true, capacity: { not: null } },
          select: { id: true, canBeShared: true, capacity: true },
        });
      });

      it('holds a soft rule to the same capacity', async () => {
        arrangeCreate();
        roster();
        arrangeShared('SOFT');
        sameDay([inRoom('b', CLASS_B)]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
      });

      it('refuses them when the pupils together do not fit', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD', { canBeShared: true, capacity: 3 });
        sameDay([inRoom('b', CLASS_B)]);

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(ROOM_REFUSED);
        expect(tx.masterLesson.create).not.toHaveBeenCalled();
      });

      it('counts a pupil named on the lesson beside the class', async () => {
        arrangeCreate();
        roster();
        sameDay([inRoom('b', CLASS_B)]);
        // 7A's two, 7B's two and c1, named on the candidate: five pupils.
        arrangeShared('HARD', { canBeShared: true, capacity: 5 });
        await expect(service.create(createDto({ studentIds: ['c1'] }), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        arrangeShared('HARD', { canBeShared: true, capacity: 4 });
        await expect(service.create(createDto({ studentIds: ['c1'] }), testUser())).rejects.toMatchObject(ROOM_REFUSED);
      });

      it('refuses a room that is not marked shared, as before', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD', null);
        sameDay([inRoom('b', CLASS_B)]);

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(ROOM_REFUSED);
      });

      it('refuses a marked room without a capacity: there is no limit to share under', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD', { canBeShared: true, capacity: null });
        sameDay([inRoom('b', CLASS_B)]);

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(ROOM_REFUSED);
      });

      it('refuses with the rule off or never written, and then reads no room at all', async () => {
        for (const mode of ['OFF', null] as const) {
          tx.room.findMany.mockClear();
          arrangeCreate();
          roster();
          arrangeShared(mode);
          sameDay([inRoom('b', CLASS_B)]);

          await expect(service.create(createDto(), testUser())).rejects.toMatchObject(ROOM_REFUSED);
          expect(tx.room.findMany).not.toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ canBeShared: true }) }),
          );
        }
      });

      it('asks the database nothing about the rule when no lesson stands in the room at that hour', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD');
        // Another room at the same hour, and this room at another hour.
        sameDay([
          otherLesson({ id: 'elsewhere', studentGroupId: CLASS_B }),
          inRoom('later', CLASS_C, { startTime: t('11:00'), endTime: t('12:00') }),
        ]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        expect(tx.lunchSetting.findFirst).not.toHaveBeenCalled();
      });

      it('holds three lessons together, not in pairs: two fit the room and a third does not', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD', { canBeShared: true, capacity: 4 });
        // Each pair of the three is four pupils, which fits; the three are six.
        sameDay([inRoom('b', CLASS_B)]);
        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        sameDay([inRoom('c', CLASS_C)]);
        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        sameDay([inRoom('b', CLASS_B), inRoom('c', CLASS_C)]);
        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(ROOM_REFUSED);
      });

      it('does not count lessons that follow each other as being in the room together', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD', { canBeShared: true, capacity: 4 });
        // The candidate runs 10:00-11:00; 7B 10:00-10:30 and 7C 10:30-11:00 are never three at once.
        sameDay([
          inRoom('b', CLASS_B, { startTime: t('10:00'), endTime: t('10:30') }),
          inRoom('c', CLASS_C, { startTime: t('10:30'), endTime: t('11:00') }),
        ]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
      });

      it('leaves odd and even weeks sharing a room as they always did, and counts them apart', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD', { canBeShared: true, capacity: 2 });
        // An even-week lesson never meets the candidate's odd weeks, rule or no rule.
        sameDay([inRoom('b', CLASS_B, { recurrence: 'EVEN_WEEKS' })]);
        await expect(service.create(createDto({ recurrence: 'ODD_WEEKS' }), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        arrangeShared('OFF');
        await expect(service.create(createDto({ recurrence: 'ODD_WEEKS' }), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        // Four seats: an every-week lesson, an odd-week one and an even-week one are never three at once.
        arrangeShared('HARD', { canBeShared: true, capacity: 4 });
        sameDay([inRoom('b', CLASS_B, { recurrence: 'ODD_WEEKS' }), inRoom('c', CLASS_C, { recurrence: 'EVEN_WEEKS' })]);
        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ id: LESSON_ID });
      });

      it('keeps the teacher, the class and shared pupils clashing in a shared room', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD', { canBeShared: true, capacity: 1000 });
        sameDay([inRoom('t', CLASS_B, { teacherId: TEACHER_ID })]);
        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(refusedAs('TEACHER'));
        sameDay([inRoom('g', GROUP_ID)]);
        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(refusedAs('GROUP'));
      });

      it('keeps a lesson whose class has no known pupils exclusive in the room', async () => {
        arrangeCreate();
        roster();
        arrangeShared('HARD', { canBeShared: true, capacity: 1000 });
        sameDay([inRoom('x', '00000000-aaaa-4aaa-8aaa-0000000000d1')]);

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject(ROOM_REFUSED);
      });
    });

    it('does not hold a participant busy for a class that is elsewhere at that hour', async () => {
      // The pupil's home class has no lesson in this slot, so the pupil is
      // free, whatever the other lesson is.
      arrangeCreate();
      sameDay([otherLesson()]);
      arrangePupils([{ id: STUDENT_ID, studentGroupId: OTHER_EXTRA_GROUP_ID }]);

      await expect(
        service.create(createDto({ studentIds: [STUDENT_ID] }), testUser()),
      ).resolves.toMatchObject({ id: LESSON_ID });
    });

    it('says a participant is busy once, not again as a classmate of the other lesson', async () => {
      // Alva belongs to this class and takes part in the other lesson by name.
      // One pupil, one clash, one sentence.
      arrangeCreate();
      sameDay([otherLesson({ participants: [{ studentId: STUDENT_ID }] })]);
      arrangePupils([{ id: STUDENT_ID, studentGroupId: GROUP_ID }]);

      await expect(
        service.create(createDto({ studentIds: [STUDENT_ID] }), testUser()),
      ).rejects.toMatchObject(refusedAs('PUPILS'));
    });

    it('lets the other lesson keep participants from another class', async () => {
      arrangeCreate();
      sameDay([otherLesson({ participants: [{ studentId: OTHER_STUDENT_ID }] })]);
      arrangePupils([{ id: OTHER_STUDENT_ID, studentGroupId: OTHER_EXTRA_GROUP_ID }]);

      await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
        id: LESSON_ID,
      });
    });

    it('claims a hand-placed lesson for the humans, whatever the column default', async () => {
      arrangeCreate();

      await service.create(
        createDto({
          // The shape a generated lesson now inherits from its requirement, to
          // make the point that the flag is what decides ownership: a window
          // no longer implies a human, and a plain lesson no longer implies
          // the machine.
          recurrence: 'ODD_WEEKS',
          startDate: '2026-08-31',
          endDate: '2026-12-18',
          isLocked: true,
        }),
        testUser(),
      );

      expect(tx.masterLesson.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ isGenerated: false }),
        }),
      );
    });

    it('honours an explicit isLocked flag', async () => {
      arrangeCreate();

      await service.create(createDto({ isLocked: true }), testUser());

      expect(tx.masterLesson.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ isLocked: true }),
        }),
      );
    });

    it('404s on an unknown academic year without creating anything', async () => {
      tx.academicYear.findUnique.mockResolvedValue(null);

      await expect(
        service.create(createDto(), testUser()),
      ).rejects.toThrow(new NotFoundException('Academic year not found.'));
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
    });

    it('refuses a first date after the last one, which no publication could write, and takes one day as both', async () => {
      arrangeCreate();

      await expect(service.create(createDto({ startDate: '2026-10-01', endDate: '2026-09-30' }), testUser())).rejects.toMatchObject({
        response: { message: 'endDate must not be before startDate.', code: 'DATE_RANGE_ORDER' },
      });
      expect(tx.masterLesson.create).not.toHaveBeenCalled();

      await service.create(createDto({ startDate: '2026-10-01', endDate: '2026-10-01' }), testUser());
      expect(tx.masterLesson.create).toHaveBeenCalledTimes(1);
    });

    it('rejects an inverted time range before scanning for conflicts', async () => {
      arrangeCreate();

      await expect(
        service.create(
          createDto({ startTime: '11:00', endTime: '10:00' }),
          testUser(),
        ),
      ).rejects.toThrow('startTime must be before endTime.');
      expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
    });

    it('rejects a zero-length time range', async () => {
      arrangeCreate();

      await expect(
        service.create(
          createDto({ startTime: '10:00', endTime: '10:00' }),
          testUser(),
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('drops the primary group from extraGroupIds', async () => {
      arrangeCreate();

      await service.create(
        createDto({ extraGroupIds: [GROUP_ID, EXTRA_GROUP_ID] }),
        testUser(),
      );

      expect(tx.masterLesson.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            extraGroups: {
              create: [{ studentGroupId: EXTRA_GROUP_ID }],
            },
          }),
        }),
      );
    });

    it('dedupes studentIds before creating participants', async () => {
      arrangeCreate();

      await service.create(
        createDto({ studentIds: [STUDENT_ID, STUDENT_ID] }),
        testUser(),
      );

      expect(tx.masterLesson.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            participants: {
              create: [{ studentId: STUDENT_ID }],
            },
          }),
        }),
      );
    });

    // MasterLessonGroups has @@unique([masterLessonId, studentGroupId]), so a
    // payload naming the same group twice has to be deduped before the nested
    // create — otherwise the constraint answers with a P2002, which the global
    // filter turns into a 409 for a payload that conflicts with nothing. The
    // DTO's @IsUUID each-check lets duplicates through.
    it('dedupes duplicate extraGroupIds before the nested create', async () => {
      arrangeCreate();

      await service.create(
        createDto({ extraGroupIds: [EXTRA_GROUP_ID, EXTRA_GROUP_ID] }),
        testUser(),
      );

      expect(tx.masterLesson.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            extraGroups: {
              create: [{ studentGroupId: EXTRA_GROUP_ID }],
            },
          }),
        }),
      );
    });

    it('scans conflicts across the whole year without excluding any lesson', async () => {
      arrangeCreate();

      await service.create(createDto(), testUser());

      expect(tx.masterLesson.findMany).toHaveBeenCalledWith({
        where: { academicYearId: YEAR_ID, dayOfWeek: 1, isParked: false },
        select: expect.any(Object),
      });
      expect(tx.availabilityConstraint.findMany).toHaveBeenCalledWith({
        where: {
          type: 'UNAVAILABLE',
          dayOfWeek: 1,
          date: null,
          OR: [
            { resourceType: 'TEACHER', userId: TEACHER_ID },
            { resourceType: 'ROOM', roomId: ROOM_ID },
            { resourceType: 'STUDENT_GROUP', studentGroupId: { in: [GROUP_ID] } },
          ],
          // An uppdrag's slot blocks only its own läsår, through its link.
          AND: [
            {
              OR: [
                { teacherDutySlot: { is: null } },
                { teacherDutySlot: { is: { teacherDuty: { is: { academicYearId: YEAR_ID } } } } },
              ],
            },
          ],
        },
        select: { resourceType: true, startTime: true, endTime: true },
      });
    });

    it('only queries availability for the resources the lesson actually uses', async () => {
      arrangeCreate();

      await service.create(
        createDto({ teacherId: null, roomId: null }),
        testUser(),
      );

      expect(tx.availabilityConstraint.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              {
                resourceType: 'STUDENT_GROUP',
                studentGroupId: { in: [GROUP_ID] },
              },
            ],
          }),
        }),
      );
    });

    describe('lessons that meet only in the weeks of a lov (school-weeks.ts)', () => {
      // The läsår 2026-08-17 to 2027-06-11 and its jullov, 22 December to 9 January: the weeks of 28 December and
      // 4 January have no school day. The candidate is a spring lesson from 4 January; the other is an autumn one
      // to 10 January in the same hour with the same teacher.
      const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
      const arrangeYearWithJullov = () => {
        tx.academicYear.findUnique.mockImplementation(
          answerUnique([
            { id: YEAR_ID, schoolId: SCHOOL_ID, startDate: day('2026-08-17'), endDate: day('2027-06-11') },
          ]),
        );
        tx.masterLesson.create.mockResolvedValue(lessonRecord({ startDate: day('2027-01-04') }));
        tx.schoolBreak.findMany.mockResolvedValue([
          { startDate: day('2026-12-22'), endDate: day('2027-01-09'), minGradeLevel: null, maxGradeLevel: null },
        ]);
        tx.studentGroup.findMany.mockResolvedValue([{ gradeLevel: 9 }]);
      };
      const autumnLesson = (endDate: string) => otherLesson({ teacherId: TEACHER_ID, endDate: day(endDate), startDate: null });

      it('does not refuse a lesson that shares an hour, a teacher and a room with one only through the lov', async () => {
        arrangeYearWithJullov();
        sameDay([autumnLesson('2027-01-10')]);
        await expect(service.create(createDto({ startDate: '2027-01-04' }), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        expect(tx.masterLesson.create).toHaveBeenCalledTimes(1);
      });

      it('still refuses one that meets in a week with school', async () => {
        arrangeYearWithJullov();
        sameDay([autumnLesson('2027-01-17')]);
        await expect(service.create(createDto({ startDate: '2027-01-04' }), testUser())).rejects.toMatchObject(refusedAs('TEACHER'));
        expect(tx.masterLesson.create).not.toHaveBeenCalled();
      });

      it('refuses the pair where the school has no lov, and asks nothing more of a year with none', async () => {
        arrangeCreate();
        sameDay([autumnLesson('2027-01-10')]);
        await expect(service.create(createDto({ startDate: '2027-01-04' }), testUser())).rejects.toMatchObject(refusedAs('TEACHER'));
        // The year has no break: one query, and the läsår's days are never read for it.
        expect(tx.schoolBreak.findMany).toHaveBeenCalledTimes(1);
        const yearReads = tx.academicYear.findUnique.mock.calls as Array<[{ select?: Record<string, unknown> }]>;
        expect(yearReads.filter(([read]) => read.select && 'endDate' in read.select)).toEqual([]);
      });

      it('still refuses two lessons of a Saturday that meet only in a lov of Monday to Friday: the weekend is written', async () => {
        arrangeYearWithJullov();
        // A höstlov, the 26th to the 30th of October, closes the week of the 26th and leaves its Saturday.
        tx.schoolBreak.findMany.mockResolvedValue([
          { startDate: day('2026-10-26'), endDate: day('2026-10-30'), minGradeLevel: null, maxGradeLevel: null },
        ]);
        sameDay([autumnLesson('2026-11-01')]);
        // The Saturday is no school day (SCHOOL_DAY, the first reason), and the teacher's clash is found all the same: the weekend is written.
        await expect(service.create(createDto({ dayOfWeek: 6, startDate: '2026-10-26' }), testUser())).rejects.toMatchObject(refusedAs('SCHOOL_DAY', { reasons: 'SCHOOL_DAY,TEACHER' }));
        // The same pair on a Wednesday is no clash: nobody sits that week.
        sameDay([autumnLesson('2026-11-01')]);
        await expect(service.create(createDto({ dayOfWeek: 3, startDate: '2026-10-26' }), testUser())).resolves.toMatchObject({
          id: LESSON_ID,
        });
      });

      it('reads the lov of a day with no overlap at all as nothing', async () => {
        arrangeYearWithJullov();
        sameDay([otherLesson({ startTime: t('13:00'), endTime: t('14:00'), teacherId: TEACHER_ID })]);
        await expect(service.create(createDto({ startDate: '2027-01-04' }), testUser())).resolves.toMatchObject({ id: LESSON_ID });
        expect(tx.schoolBreak.findMany).not.toHaveBeenCalled();
      });
    });

    it('409s when the teacher already teaches in the slot and creates nothing', async () => {
      arrangeCreate();
      sameDay([
        otherLesson({ teacherId: TEACHER_ID }),
      ]);

      const promise = service.create(createDto(), testUser());
      await expect(promise).rejects.toBeInstanceOf(ConflictException);
      await expect(promise).rejects.toMatchObject(refusedAs('TEACHER'));
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
    });

    it('folds distinct conflicts into one 409 message', async () => {
      arrangeCreate();
      sameDay([
        otherLesson({ teacherId: TEACHER_ID, roomId: ROOM_ID }),
      ]);

      await expect(
        service.create(createDto(), testUser()),
      ).rejects.toMatchObject({
        ...refusedAs('TEACHER', { reasons: 'TEACHER,ROOM' }),
        message: expect.stringMatching(/^Läraren har redan Math 8B.*Salen är redan upptagen av Math 8B/),
      });
    });

    it('reports identical conflicts only once', async () => {
      arrangeCreate();
      sameDay([
        otherLesson({ teacherId: TEACHER_ID }),
        otherLesson({
          id: '00000000-bbbb-4bbb-8bbb-000000000001',
          teacherId: TEACHER_ID,
        }),
      ]);

      await expect(
        service.create(createDto(), testUser()),
      ).rejects.toMatchObject(refusedAs('TEACHER'));
    });

    it('409s when the primary group already has a lesson in the slot', async () => {
      arrangeCreate();
      sameDay([
        otherLesson({ studentGroupId: GROUP_ID }),
      ]);

      await expect(
        service.create(createDto(), testUser()),
      ).rejects.toMatchObject(refusedAs('GROUP'));
    });

    it('409s when a candidate extra group clashes with the other lesson', async () => {
      arrangeCreate();
      sameDay([
        otherLesson({ studentGroupId: EXTRA_GROUP_ID }),
      ]);

      await expect(
        service.create(
          createDto({ extraGroupIds: [EXTRA_GROUP_ID] }),
          testUser(),
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('reads no parked lesson as an occupant', async () => {
      // A parked lesson keeps its old day and time only as a memory. Reading
      // that as a placement would refuse B the very slot A was lifted out of.
      arrangeCreate();

      await service.create(createDto(), testUser());

      expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isParked: false }),
        }),
      );
    });

    it("409s when the primary group is among the other lesson's extra groups", async () => {
      arrangeCreate();
      sameDay([
        otherLesson({ extraGroups: [{ studentGroupId: GROUP_ID }] }),
      ]);

      await expect(
        service.create(createDto(), testUser()),
      ).rejects.toMatchObject(refusedAs('GROUP'));
    });

    it('treats back-to-back lessons as non-overlapping', async () => {
      arrangeCreate();
      // Same teacher, same room, same group — but 09:00–10:00 abuts 10:00.
      sameDay([
        otherLesson({
          teacherId: TEACHER_ID,
          roomId: ROOM_ID,
          studentGroupId: GROUP_ID,
          startTime: t('09:00'),
          endTime: t('10:00'),
        }),
      ]);

      await expect(
        service.create(createDto(), testUser()),
      ).resolves.toMatchObject({ id: LESSON_ID });
    });

    // -----------------------------------------------------------------
    // Ombyte före och dusch efter: the pupil buffer
    // -----------------------------------------------------------------

    describe('ämnesfördelning', () => {
      const MONDAY_AFTERNOON = { id: OTHER_LESSON_ID, dayOfWeek: 1 };

      it('saves a second idrott on a Monday under one a day, and warns', async () => {
        // A warning, never a 409: the school placing two on one Monday by hand
        // has decided to, and the generator keeps the rule for what it places.
        arrangeCreate();
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          MONDAY_AFTERNOON,
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);

        const created = await service.create(createDto(), testUser());

        expect(tx.masterLesson.create).toHaveBeenCalled();
        expect(created.warnings).toEqual([
          {
            code: 'DISTRIBUTION_TOO_MANY_ON_DAY',
            params: { requirement: 'Idrott för 7A', day: 1, count: 2, maxPerDay: 1 },
          },
        ]);
      });

      it('warns about consecutive days with the two weekdays named', async () => {
        arrangeCreate();
        arrangeDistribution({ subject: { minDaysBetween: 2 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 2 },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);

        const created = await service.create(createDto(), testUser());

        expect(created.warnings).toEqual([
          {
            code: 'DISTRIBUTION_DAYS_TOO_CLOSE',
            params: { requirement: 'Idrott för 7A', firstDay: 1, secondDay: 2, minDaysBetween: 2 },
          },
        ]);
      });

      it('reads the post and the week by the post’s own key, parked lessons left out', async () => {
        arrangeCreate();
        tx.masterLesson.create.mockResolvedValue(lessonRecord({}));
        const postRead = arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);

        await service.create(createDto(), testUser());

        const reads = postRead.mock.calls.filter(([strings]) => isPostRead(strings));
        expect(reads).toHaveLength(1);
        expect(reads[0]!.slice(1)).toEqual([YEAR_ID, GROUP_ID, SUBJECT_ID]);
        expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              academicYearId: YEAR_ID,
              subjectId: SUBJECT_ID,
              isParked: false,
              OR: [{ studentGroupId: GROUP_ID }, { extraGroups: { some: { studentGroupId: GROUP_ID } } }],
            },
          }),
        );
      });

      it('counts the förläggning of the class the lesson is read with in that class’s post (samläsning)', async () => {
        arrangeCreate();
        const postRead = arrangeDistribution({ subject: {} }, [{ id: LESSON_ID, dayOfWeek: 1 }]);
        postRead.mockImplementation((strings: unknown, ...values: unknown[]) =>
          Promise.resolve(
            isPostRead(strings) && values[1] === EXTRA_GROUP_ID
              ? [{ ownDistribution: false, maxLessonsPerDay: null, minDaysBetween: null, subjectMaxLessonsPerDay: 1, subjectMinDaysBetween: null, subjectName: 'Idrott', groupName: '7B' }]
              : [],
          ),
        );
        arrangePlacements([placementRow({ studentGroupId: EXTRA_GROUP_ID })]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
          warnings: [{ code: 'DISTRIBUTION_TOO_MANY_ON_DAY', params: { requirement: 'Idrott för 7B', day: 1, count: 2, maxPerDay: 1 } }],
        });
      });

      it('asks the post of each class that sits a lesson read with another class, over the lessons that class sits (samläsning)', async () => {
        arrangeCreate();
        const postRead = arrangeDistribution({ subject: {} }, []);
        const rows = [{ id: LESSON_ID, dayOfWeek: 1 }, { id: 'own-7b', dayOfWeek: 1 }];
        // The extra class has a rule and the other none; the read of its week answers that class's lessons with the shared one.
        postRead.mockImplementation((strings: unknown, ...values: unknown[]) =>
          Promise.resolve(
            isPostRead(strings) && values[1] === EXTRA_GROUP_ID
              ? [{ ownDistribution: false, maxLessonsPerDay: null, minDaysBetween: null, subjectMaxLessonsPerDay: 1, subjectMinDaysBetween: null, subjectName: 'Idrott', groupName: '7B' }]
              : [],
          ),
        );
        const clashScan = tx.masterLesson.findMany.getMockImplementation()!;
        tx.masterLesson.findMany.mockImplementation((query: Query = {}) =>
          query.where && 'subjectId' in query.where
            ? Promise.resolve(rows.map((row) => ({ recurrence: 'ALL_WEEKS', startDate: null, endDate: null, ...row })))
            : clashScan(query),
        );

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
          warnings: [{ code: 'DISTRIBUTION_TOO_MANY_ON_DAY', params: { requirement: 'Idrott för 7B', day: 1, count: 2, maxPerDay: 1 } }],
        });
        expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              academicYearId: YEAR_ID,
              subjectId: SUBJECT_ID,
              isParked: false,
              OR: [{ studentGroupId: EXTRA_GROUP_ID }, { extraGroups: { some: { studentGroupId: EXTRA_GROUP_ID } } }],
            },
          }),
        );
      });

      it('says nothing about a breach the new lesson is no part of', async () => {
        // Two the school already put on Tuesday; the new one is on Monday. The
        // Tuesday is the subject dialog's to list, not this save's.
        arrangeCreate();
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: 'tue-1', dayOfWeek: 2 },
          { id: 'tue-2', dayOfWeek: 2 },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
          warnings: [],
        });
      });

      // The weeks the new lesson runs in, not every week the post has: the
      // breach and its figure are asked of those (distributionBreaches' about).
      const AUTUMN = { endDate: new Date('2026-12-20T00:00:00.000Z') };
      const SPRING = { startDate: new Date('2027-01-08T00:00:00.000Z') };

      it('an autumn-only Monday is told the autumn’s two, not the spring’s three', async () => {
        arrangeCreate();
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: LESSON_ID, dayOfWeek: 1, ...AUTUMN },
          MONDAY_AFTERNOON,
          { id: 'spring-1', dayOfWeek: 1, ...SPRING },
          { id: 'spring-2', dayOfWeek: 1, ...SPRING },
        ]);

        const created = await service.create(createDto({ endDate: '2026-12-20' }), testUser());

        expect(created.warnings).toEqual([
          {
            code: 'DISTRIBUTION_TOO_MANY_ON_DAY',
            params: { requirement: 'Idrott för 7A', day: 1, count: 2, maxPerDay: 1 },
          },
        ]);
      });

      it('an autumn-only Monday says nothing under two a day, which only the spring breaks', async () => {
        arrangeCreate();
        arrangeDistribution({ subject: { maxLessonsPerDay: 2 } }, [
          { id: LESSON_ID, dayOfWeek: 1, ...AUTUMN },
          MONDAY_AFTERNOON,
          { id: 'spring-1', dayOfWeek: 1, ...SPRING },
          { id: 'spring-2', dayOfWeek: 1, ...SPRING },
        ]);

        await expect(
          service.create(createDto({ endDate: '2026-12-20' }), testUser()),
        ).resolves.toMatchObject({ warnings: [] });
      });

      it('an odd-week Monday says nothing about the even weeks’ two', async () => {
        arrangeCreate();
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: LESSON_ID, dayOfWeek: 1, recurrence: 'ODD_WEEKS' },
          { id: 'even-1', dayOfWeek: 1, recurrence: 'EVEN_WEEKS' },
          { id: 'even-2', dayOfWeek: 1, recurrence: 'EVEN_WEEKS' },
        ]);

        await expect(
          service.create(createDto({ recurrence: 'ODD_WEEKS' }), testUser()),
        ).resolves.toMatchObject({ warnings: [] });
      });

      it('an even-week Monday beside them is told the even weeks’ three', async () => {
        arrangeCreate();
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: LESSON_ID, dayOfWeek: 1, recurrence: 'EVEN_WEEKS' },
          { id: 'odd-1', dayOfWeek: 1, recurrence: 'ODD_WEEKS' },
          { id: 'even-1', dayOfWeek: 1, recurrence: 'EVEN_WEEKS' },
          { id: 'even-2', dayOfWeek: 1, recurrence: 'EVEN_WEEKS' },
        ]);

        const created = await service.create(createDto({ recurrence: 'EVEN_WEEKS' }), testUser());

        expect(created.warnings).toEqual([
          {
            code: 'DISTRIBUTION_TOO_MANY_ON_DAY',
            params: { requirement: 'Idrott för 7A', day: 1, count: 3, maxPerDay: 1 },
          },
        ]);
      });

      it('holds the post to its own rule rather than its subject’s', async () => {
        arrangeCreate();
        arrangeDistribution(
          { subject: { maxLessonsPerDay: 1 }, ownDistribution: true, maxLessonsPerDay: 2 },
          [MONDAY_AFTERNOON, { id: LESSON_ID, dayOfWeek: 1 }],
        );

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
          warnings: [],
        });
      });

      it.each([
        ['a post with a rule that the lesson keeps', { maxLessonsPerDay: 5 }, true],
        ['a post without one', {}, false],
      ])('notes the transaction as one the board asks the finished week of, for %s', async (_what, subject, noted) => {
        arrangeCreate();
        arrangeDistribution({ subject }, [{ id: LESSON_ID, dayOfWeek: 1 }]);

        await expect(service.create(createDto({ teacherId: null }), testUser())).resolves.toMatchObject({ warnings: [] });

        expect(wroteUnderWeekRules(tx)).toBe(noted);
      });

      it('reads no week at all for a post without a rule', async () => {
        arrangeCreate();
        arrangeDistribution({ subject: {} }, [MONDAY_AFTERNOON, { id: LESSON_ID, dayOfWeek: 1 }]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
          warnings: [],
        });
        expect(tx.masterLesson.findMany).not.toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ subjectId: SUBJECT_ID }) }),
        );
      });
    });

    describe('delade lektioner', () => {
      it('a lesson created by hand on a shared post is one more of its teacher’s than their share, and says so', async () => {
        // A warning, never a 409, as the ämnesfördelning's: the next
        // generation lays the shares again.
        arrangeCreate();
        arrangeShared([
          { id: LESSON_ID, teacherId: TEACHER_ID },
          { id: 'a2', teacherId: TEACHER_ID, dayOfWeek: 2 },
          { id: 'a3', teacherId: TEACHER_ID, dayOfWeek: 3 },
          { id: 'b1', teacherId: SHARE_TEACHER, dayOfWeek: 4 },
        ]);

        const created = await service.create(createDto(), testUser());

        expect(tx.masterLesson.create).toHaveBeenCalled();
        expect(created.warnings).toEqual([
          {
            code: 'SHARE_LESSONS_DIFFER',
            params: { requirement: 'Idrott för 7A', role: 'LESSON', lessons: 3, share: 2 },
          },
        ]);
        // The shares by the post the one joined read named.
        expect(tx.teachingRequirementShare.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { requirementId: '00000000-bbbb-4bbb-8bbb-0000000000a0' } }),
        );
      });

      it('asks the shared post of a class the lesson is read with, over the lessons that class sits (samläsning)', async () => {
        arrangeCreate();
        const rows = [
          { id: LESSON_ID, teacherId: TEACHER_ID, dayOfWeek: 1 },
          { id: 'b7-2', teacherId: TEACHER_ID, dayOfWeek: 2 },
          { id: 'b7-3', teacherId: TEACHER_ID, dayOfWeek: 3 },
        ];
        const postRead = arrangeShared(rows);
        // 7A's own post is unshared; the shared one is 7B's, which the new lesson is read with.
        const answer = postRead.getMockImplementation()!;
        postRead.mockImplementation(((strings: unknown, ...values: unknown[]) =>
          isPostRead(strings) && values[1] === EXTRA_GROUP_ID
            ? answer(strings, YEAR_ID, GROUP_ID, SUBJECT_ID).then((found) => (found as Row[]).map((row) => ({ ...row, groupName: '7B' })))
            : Promise.resolve([])) as never);
        const clashScan = tx.masterLesson.findMany.getMockImplementation()!;
        tx.masterLesson.findMany.mockImplementation((query: Query = {}) =>
          query.where && 'subjectId' in query.where
            ? Promise.resolve(rows.map((row) => ({ recurrence: 'ALL_WEEKS', startDate: null, endDate: null, ...row })))
            : clashScan(query),
        );

        const created = await service.create(createDto(), testUser());

        expect(created.warnings).toEqual([{ code: 'SHARE_LESSONS_DIFFER', params: { requirement: 'Idrott för 7B', role: 'LESSON', lessons: 3, share: 2 } }]);
      });

      it('a post without a share sends nothing beyond the ämnesfördelning’s one read a class', async () => {
        arrangeCreate();
        const postRead = arrangeDistribution({ subject: {} }, [{ id: LESSON_ID, teacherId: TEACHER_ID }], {
          shared: false,
        });

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ warnings: [] });
        // The created lesson is read with one more class, whose post is asked too.
        expect(postRead.mock.calls.filter(([strings]) => isPostRead(strings))).toHaveLength(2);
        expect(tx.teachingRequirementShare.findMany).not.toHaveBeenCalled();
      });
    });

    describe('Lärarens dag', () => {
      /** The year's read, counting a day limit on the new lesson's teachers' posts as `days`. */
      const arrangeYear = (days: number | undefined) =>
        tx.academicYear.findUnique.mockImplementation(
          answerUnique([
            {
              id: YEAR_ID,
              schoolId: SCHOOL_ID,
              ...(days === undefined ? {} : { _count: { teacherEmployments: days } }),
            },
          ]),
        );

      it('a lesson created onto a teacher’s full Monday saves and warns, after the ämnesfördelning', async () => {
        arrangeCreate();
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 1 },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 90 }],
          week: [taught(OTHER_LESSON_ID, 1, '08:00', '09:00'), taught(LESSON_ID, 1, '10:00', '11:00')],
        });

        const created = await service.create(createDto(), testUser());

        expect(tx.masterLesson.create).toHaveBeenCalled();
        expect(created.warnings).toEqual([
          {
            code: 'DISTRIBUTION_TOO_MANY_ON_DAY',
            params: { requirement: 'Idrott för 7A', day: 1, count: 2, maxPerDay: 1 },
          },
          {
            code: 'TEACHER_DAY_TOO_LONG',
            params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 1, minutes: 120, cap: 90 },
          },
        ]);
        // The create's reads select no name, so the warning asks the new
        // lesson's, once.
        expect(nameReads()).toEqual([[LESSON_ID]]);
        // A create has no read its caps could be counted in: the teacher's own
        // is the gate. The day limits are counted in the year's read, and
        // this year's posts hold none, so no post is read.
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledWith({
          where: { userId: { in: [TEACHER_ID] }, ...WORK_RULE_FILTER },
          select: WORK_RULE_SELECT,
        });
        expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
        expect(tx.academicYear.findUnique).toHaveBeenCalledWith(
          expect.objectContaining({
            select: expect.objectContaining({
              _count: {
                select: {
                  teacherEmployments: {
                    where: { userId: { in: [TEACHER_ID] }, ...POST_FILTER },
                  },
                  // Förläggningarna, räknade i samma sats (L2e).
                  teachingRequirements: { where: { placements: { some: {} } } },
                  teachingBlocks: { where: { placements: { some: {} } } },
                },
              },
            }),
          }),
        );
        expect(recordedReads(tx)).toEqual([]);
      });

      it('names the medlärare too, and counts their posts as well', async () => {
        arrangeCreate();
        tx.masterLesson.create.mockResolvedValue(lessonRecord({ teacherId: null, coTeacherId: CO_TEACHER_ID }));
        arrangeTeacherDay({
          caps: [{ userId: CO_TEACHER_ID, maxTeachingMinutesPerDay: 60 }],
          week: [
            taught(OTHER_LESSON_ID, 1, '08:00', '09:00', { teacherId: CO_TEACHER_ID }),
            taught(LESSON_ID, 1, '10:00', '11:00', { teacherId: null, coTeacherId: CO_TEACHER_ID }),
          ],
        });

        const created = await service.create(createDto({ teacherId: null, coTeacherId: CO_TEACHER_ID }), testUser());

        expect(created.warnings).toEqual([
          {
            code: 'TEACHER_DAY_TOO_LONG',
            params: { role: 'CO_TEACHER', requirement: 'Idrott för 7A', day: 1, minutes: 120, cap: 60 },
          },
        ]);
        expect(tx.academicYear.findUnique).toHaveBeenCalledWith(
          expect.objectContaining({
            select: expect.objectContaining({
              _count: {
                select: {
                  teacherEmployments: {
                    where: { userId: { in: [CO_TEACHER_ID] }, ...POST_FILTER },
                  },
                  // Förläggningarna, räknade i samma sats (L2e).
                  teachingRequirements: { where: { placements: { some: {} } } },
                  teachingBlocks: { where: { placements: { some: {} } } },
                },
              },
            }),
          }),
        );
      });

      it('a lesson created onto a teacher’s long stretch saves and warns, the limit read from the post beside the cap’s own read', async () => {
        arrangeCreate();
        arrangeYear(1);
        arrangeTeacherDay({
          limits: [{ userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 120, consecutiveBreakMinutes: 30 }],
          week: [taught(OTHER_LESSON_ID, 1, '08:00', '09:30'), taught(LESSON_ID, 1, '09:45', '11:15')],
        });

        const created = await service.create(createDto(), testUser({ channel: 'WEB' }));

        expect(tx.masterLesson.create).toHaveBeenCalled();
        expect(created.warnings).toEqual([
          {
            code: 'TEACHER_CONSECUTIVE_TOO_LONG',
            params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 1, minutes: 195, max: 120, breakMinutes: 30 },
          },
        ]);
        // The cap's one statement (a create's gate), without the stretch's columns; the post's one with them.
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledTimes(1);
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledWith({
          where: { userId: { in: [TEACHER_ID] }, ...WORK_RULE_FILTER },
          select: WORK_RULE_SELECT,
        });
        expect(tx.teacherEmployment.findMany).toHaveBeenCalledTimes(1);
        expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({
          where: { academicYearId: YEAR_ID, userId: { in: [TEACHER_ID] }, ...POST_FILTER },
          select: POST_SELECT,
        });
        // The limit is the post's: told, so read, so recorded.
        expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID] }]);
      });

      it('the same stretch to a reader without HR-läs is the verdict alone, not one figure in the response, and the read is recorded all the same', async () => {
        arrangeCreate();
        arrangeYear(1);
        arrangeTeacherDay({
          limits: [{ userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 137, consecutiveBreakMinutes: 43 }],
          week: [taught(OTHER_LESSON_ID, 1, '08:00', '09:30'), taught(LESSON_ID, 1, '09:45', '11:15')],
        });

        const created = await service.create(createDto(), scheduler());

        expect(created.warnings).toEqual([
          { code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN', params: { role: 'LEAD', requirement: 'Idrott för 7A' } },
        ]);
        expect(JSON.stringify(created)).not.toMatch(/137|\b43\b|\b195\b|breakMinutes|"max"/);
        expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID] }]);
      });

      it('a limit for teaching in a row left on the work rule is no limit: only the post’s counts', async () => {
        arrangeCreate();
        arrangeYear(0);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30 }],
          week: [taught(OTHER_LESSON_ID, 1, '08:00', '09:30'), taught(LESSON_ID, 1, '09:45', '11:15')],
        });

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ warnings: [] });
        expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
      });

      it.each([
        ['a cap of the day', { caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 600 }] }, 0, true],
        ['a limit of days', { limits: [{ userId: TEACHER_ID, maxTeachingDaysPerWeek: 5 }] }, 1, true],
        ['the wish for teaching in a row alone, which no proposal holds', { limits: [{ userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 600, consecutiveBreakMinutes: 30 }] }, 1, false],
      ])('notes the transaction as one the board asks the finished week of, for a teacher with %s', async (_what, rules, posts, noted) => {
        arrangeCreate();
        arrangeYear(posts);
        arrangeTeacherDay({ ...rules, week: [taught(LESSON_ID, 1, '08:00', '09:00')] });

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ warnings: [] });

        expect(wroteUnderWeekRules(tx)).toBe(noted);
      });

      it('a lesson created without a teacher asks nothing about a teacher’s day', async () => {
        arrangeCreate();
        arrangeTeacherDay({ caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 30 }] });

        await expect(
          service.create(createDto({ teacherId: null }), testUser()),
        ).resolves.toMatchObject({ warnings: [] });
        expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
        expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
        expect(weekReads()).toHaveLength(0);
      });

      it('a teacher without a cap or a day limit is read once and no week is', async () => {
        arrangeCreate();
        arrangeTeacherDay({ week: [taught(LESSON_ID, 1, '07:00', '19:00')] });

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ warnings: [] });
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledTimes(1);
        expect(weekReads()).toHaveLength(0);
        expect(nameReads()).toEqual([]);
      });

      it('a teacher with a cap the new lesson keeps: the week is read, and no name, since no warning names one', async () => {
        arrangeCreate();
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 }],
          week: [taught(OTHER_LESSON_ID, 1, '08:00', '09:00'), taught(LESSON_ID, 1, '10:00', '11:00')],
        });

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({ warnings: [] });
        expect(weekReads()).toHaveLength(1);
        expect(nameReads()).toEqual([]);
      });

      it('a lesson whose names the reader is not shown is still warned about, under no name', async () => {
        arrangeCreate();
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 90 }],
          week: [taught(OTHER_LESSON_ID, 1, '08:00', '09:00'), taught(LESSON_ID, 1, '10:00', '11:00')],
          names: [],
        });

        const created = await service.create(createDto(), testUser());

        expect(created.warnings).toEqual([
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: '', day: 1, minutes: 120, cap: 90 } },
        ]);
      });

      it('a day limit on the post of the lesson’s year: the post is read, and the reader with HR-läs gets the figures', async () => {
        arrangeCreate();
        arrangeYear(1);
        arrangeTeacherDay({
          limits: [{ userId: TEACHER_ID, maxTeachingDaysPerWeek: 1 }],
          week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:00'), taught(LESSON_ID, 1, '10:00', '11:00')],
        });

        const created = await service.create(createDto(), testUser({ channel: 'WEB' }));

        expect(created.warnings).toEqual([
          {
            code: 'TEACHER_WEEK_TOO_MANY_DAYS',
            params: { role: 'LEAD', requirement: 'Idrott för 7A', days: 2, max: 1 },
          },
        ]);
        expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({
          where: { academicYearId: YEAR_ID, userId: { in: [TEACHER_ID] }, ...POST_FILTER },
          select: POST_SELECT,
        });
        expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID] }]);
      });

      it('a year whose posts hold no limit for them reads no post', async () => {
        arrangeCreate();
        arrangeYear(0);
        arrangeTeacherDay({
          limits: [{ userId: TEACHER_ID, maxTeachingDaysPerWeek: 1, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30 }],
        });

        await service.create(createDto(), testUser());

        expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
      });
    });

    describe('ombyte och dusch kring lektionen', () => {
      /** Idrott 10:00–11:00 for GROUP_ID, with 20 minutes of shower after it. */
      const arrangeShower = (
        buffer: { minutesBefore?: number; minutesAfter?: number } = { minutesAfter: 20 },
      ) => {
        arrangeCreate();
        arrangeBuffers([{ studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, ...buffer }]);
      };

      it('refuses a lesson only the shower reaches', async () => {
        // 10:00–11:00 idrott and 11:00–12:00 matematik do not overlap by one
        // minute, and the check has always allowed exactly this. It stops being
        // allowed the moment the class needs twenty minutes to shower first: the
        // children are in the omklädningsrummet until 11:20 and cannot be in
        // matematik at 11:00.
        arrangeShower();
        sameDay([
          otherLesson({
            studentGroupId: GROUP_ID,
            startTime: t('11:00'),
            endTime: t('12:00'),
          }),
        ]);

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject({
          message:
            'Klassen är upptagen med ombyte eller dusch i den här tiden: ' +
            'den här lektionen kräver 20 min dusch och ombyte efter.',
          // And the 20 minutes reach the 409's params, flat, for the sentence "eleverna behöver 20 minuter mellan lektionerna" (g462 L-7).
          ...refusedAs('GROUP', { pupilTime: 1, minutes: 20, withMinutes: 1 }),
        });
      });

      it('refuses the class ahead of the lesson too, for the ombyte before it', async () => {
        arrangeShower({ minutesBefore: 10 });
        sameDay([
          otherLesson({
            studentGroupId: GROUP_ID,
            startTime: t('09:00'),
            endTime: t('10:00'),
          }),
        ]);

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject({
          message:
            'Klassen är upptagen med ombyte eller dusch i den här tiden: ' +
            'den här lektionen kräver 10 min ombyte före.',
        });
      });

      it('counts both lessons’ buffers, neither of which is enough alone', async () => {
        // 09:00–09:45 slöjd, then idrott at 10:00. Fifteen minutes apart, and the
        // gap survives either buffer on its own: the idrott's 10 minutes of
        // ombyte reach back only to 09:50, and the slöjd's own 10 minutes reach
        // forward only to 09:55. Together they meet, and the class is in two
        // places at 09:52.
        arrangeCreate();
        arrangeBuffers([
          { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, minutesBefore: 10 },
          { studentGroupId: GROUP_ID, subjectId: OTHER_SUBJECT_ID, minutesAfter: 10 },
        ]);
        sameDay([
          otherLesson({
            studentGroupId: GROUP_ID,
            startTime: t('09:00'),
            endTime: t('09:45'),
          }),
        ]);

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject({
          message:
            'Klassen är upptagen med ombyte eller dusch i den här tiden: ' +
            'den här lektionen kräver 10 min ombyte före, och ' +
            'Math kräver 10 min dusch och ombyte efter.',
        });
      });

      it('leaves the gap alone when each buffer only reaches half of it', async () => {
        // The same 09:45/10:00 gap, with only the idrott's own 10 minutes: the
        // class is free from 09:45 and changing from 09:50. Nothing to refuse,
        // and a padding that fired here would be padding a corridor rather than
        // naming what the children do.
        arrangeShower({ minutesBefore: 10 });
        sameDay([
          otherLesson({
            studentGroupId: GROUP_ID,
            startTime: t('09:00'),
            endTime: t('09:45'),
          }),
        ]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
          id: LESSON_ID,
        });
      });

      it('does NOT hold the teacher or the room through the shower', async () => {
        // The user's decision, and the one this whole feature turns on. Same
        // teacher and same room, 11:00–12:00, against an idrott that keeps its
        // class until 11:20: the idrottslärare does not shower with them and the
        // gymnastiksal is empty while they do, so both placements are true.
        // Refusing here would cost the teacher a third of their week and make a
        // scarce hall unbookable around every lesson.
        arrangeShower();
        sameDay([
          otherLesson({
            teacherId: TEACHER_ID,
            roomId: ROOM_ID,
            startTime: t('11:00'),
            endTime: t('12:00'),
          }),
        ]);

        await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
          id: LESSON_ID,
        });
      });

      it('still refuses the teacher and the room on a real overlap', async () => {
        // The other half of the same decision: the exact half-open test survives
        // the widening rather than being replaced by it.
        arrangeShower();
        sameDay([
          otherLesson({
            teacherId: TEACHER_ID,
            roomId: ROOM_ID,
            startTime: t('10:30'),
            endTime: t('11:30'),
          }),
        ]);

        const promise = service.create(createDto(), testUser());
        await expect(promise).rejects.toBeInstanceOf(ConflictException);
        await expect(promise).rejects.toMatchObject({
          ...refusedAs('TEACHER', { reasons: 'TEACHER,ROOM' }),
          message: expect.stringMatching(/^Läraren har redan Math 8B.*Salen är redan upptagen av Math 8B/),
        });
      });

      it('reaches a pupil the two groups merely share', async () => {
        // 4.1 and 4ma1 are different groups holding the same child, and the
        // buffer follows the child rather than the group name.
        arrangeShower();
        arrangePupils(
          [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
          [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
        );
        sameDay([
          otherLesson({
            studentGroupId: TEACHING_GROUP_ID,
            startTime: t('11:00'),
            endTime: t('12:00'),
          }),
        ]);

        await expect(service.create(createDto(), testUser())).rejects.toMatchObject({
          message:
            'Elever i gruppen är upptagna med ombyte eller dusch i den här tiden: ' +
            'den här lektionen kräver 20 min dusch och ombyte efter.',
          // The minutes are sent from this arm too, not only from the class's own (g462 L-7).
          ...refusedAs('PUPILS', { pupilTime: 1, minutes: 20, withMinutes: 1 }),
        });
      });

      it('asks the year only for the requirements that carry a number', async () => {
        // The thrift the mechanism has to pay for itself with: a school that has
        // never written an ombyte gets one query that finds nothing, and every
        // window below then collapses to the exact test.
        arrangeShower();
        sameDay([otherLesson()]);

        await service.create(createDto(), testUser());

        expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith({
          where: {
            academicYearId: YEAR_ID,
            OR: [{ minutesBefore: { gt: 0 } }, { minutesAfter: { gt: 0 } }],
          },
          select: {
            studentGroupId: true,
            subjectId: true,
            minutesBefore: true,
            minutesAfter: true,
          },
        });
      });

      it('asks nothing about buffers on a day with no other lesson', async () => {
        arrangeShower();

        await service.create(createDto(), testUser());

        expect(tx.teachingRequirement.findMany).not.toHaveBeenCalled();
      });

      /*
       * A lesson two classes attend takes the WIDEST buffer among them.
       *
       * The pupils of a visiting class change and shower too, and the lesson
       * holds all of them, so the only number that covers everybody on it is the
       * largest. The cost is stated as plainly in the tests as in the code: a
       * guest with a longer rule lengthens the block for the HOST class as well,
       * which no single row asked for — and that is the direction to err in,
       * because the other error puts a class in matematiken while it is still in
       * duschen.
       */
      describe('gästklassen räknas med', () => {
        it("takes the guest's longer dusch, although the host class's own row is shorter", async () => {
          // 7A reads idrott with five minutes of dusch; 7B, joining, has twenty.
          // 11:15 clears 7A's own rule by ten minutes and is still refused —
          // exactly the cost, and 7B's children are in omklädningsrummet until
          // 11:20 whoever the lesson belongs to.
          arrangeCreate();
          arrangeBuffers([
            { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, minutesAfter: 5 },
            { studentGroupId: EXTRA_GROUP_ID, subjectId: SUBJECT_ID, minutesAfter: 20 },
          ]);
          sameDay([
            otherLesson({
              studentGroupId: GROUP_ID,
              startTime: t('11:15'),
              endTime: t('12:15'),
            }),
          ]);

          await expect(
            service.create(createDto({ extraGroupIds: [EXTRA_GROUP_ID] }), testUser()),
          ).rejects.toMatchObject({
            message:
              'Klassen är upptagen med ombyte eller dusch i den här tiden: ' +
              'den här lektionen kräver 20 min dusch och ombyte efter.',
          });
        });

        it('a guest with no rule of its own does not shrink the host class’s', async () => {
          // The widening is a maximum, not an average: `buffers` holds only the
          // requirements somebody wrote a number on, so a guest without one
          // contributes nothing rather than a zero. Averaging — or letting the
          // last group read win — would quietly halve a dusch by adding a class.
          arrangeCreate();
          arrangeBuffers([
            { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, minutesAfter: 20 },
          ]);
          sameDay([
            otherLesson({
              studentGroupId: GROUP_ID,
              startTime: t('11:15'),
              endTime: t('12:15'),
            }),
          ]);

          await expect(
            service.create(createDto({ extraGroupIds: [EXTRA_GROUP_ID] }), testUser()),
          ).rejects.toMatchObject({
            message:
              'Klassen är upptagen med ombyte eller dusch i den här tiden: ' +
              'den här lektionen kräver 20 min dusch och ombyte efter.',
          });
        });

        it("reads the OTHER lesson's guest class by the same rule", async () => {
          // Both sides or neither. The candidate has no buffer at all here; what
          // reaches back into it is the ombyte of a class that merely joins the
          // lesson it is being placed against, and forgetting that half would
          // make the check depend on which lesson somebody happened to move.
          arrangeCreate();
          arrangeBuffers([
            {
              studentGroupId: EXTRA_GROUP_ID,
              subjectId: OTHER_SUBJECT_ID,
              minutesBefore: 20,
            },
          ]);
          sameDay([
            otherLesson({
              studentGroupId: GROUP_ID,
              extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }],
              startTime: t('11:15'),
              endTime: t('12:15'),
            }),
          ]);

          await expect(service.create(createDto(), testUser())).rejects.toMatchObject({
            message:
              'Klassen är upptagen med ombyte eller dusch i den här tiden: ' +
              'Math kräver 20 min ombyte före.',
          });
        });

        it('still holds neither the teacher nor the room through a guest’s dusch', async () => {
          // The decision the whole feature turns on, now that a guest class can
          // be what widens the window: the idrottslärare does not shower with
          // 7B either, and the gymnastiksal is just as empty. Same teacher, same
          // room, 11:15 — and nothing on the clock overlaps.
          arrangeCreate();
          arrangeBuffers([
            { studentGroupId: EXTRA_GROUP_ID, subjectId: SUBJECT_ID, minutesAfter: 20 },
          ]);
          sameDay([
            otherLesson({
              teacherId: TEACHER_ID,
              roomId: ROOM_ID,
              startTime: t('11:15'),
              endTime: t('12:15'),
            }),
          ]);

          await expect(
            service.create(createDto({ extraGroupIds: [EXTRA_GROUP_ID] }), testUser()),
          ).resolves.toMatchObject({ id: LESSON_ID });
        });

        it('asks the year for the buffers once, not once per class on the lesson', async () => {
          // The map is keyed on (group, subject) and read per group, so adding a
          // guest class costs a lookup and not a query.
          arrangeCreate();
          arrangeBuffers([
            { studentGroupId: EXTRA_GROUP_ID, subjectId: SUBJECT_ID, minutesAfter: 20 },
          ]);
          sameDay([otherLesson()]);

          await service.create(
            createDto({ extraGroupIds: [EXTRA_GROUP_ID] }),
            testUser(),
          );

          expect(tx.teachingRequirement.findMany).toHaveBeenCalledTimes(1);
        });
      });
    });

    const RESOURCE_OF: Record<string, string> = { TEACHER: 'TEACHER', ROOM: 'ROOM', STUDENT_GROUP: 'GROUP' };
    it.each([
      ['TEACHER', 'The teacher is unavailable in this slot.'],
      ['ROOM', 'The room is unavailable in this slot.'],
      ['STUDENT_GROUP', 'The student group is unavailable in this slot.'],
    ])(
      '409s on a weekly UNAVAILABLE %s constraint covering the slot',
      async (resourceType, label) => {
        arrangeCreate();
        tx.availabilityConstraint.findMany.mockResolvedValue([
          { resourceType, startTime: t('10:30'), endTime: t('12:00') },
        ]);

        const promise = service.create(createDto(), testUser());
        await expect(promise).rejects.toBeInstanceOf(ConflictException);
        await expect(promise).rejects.toMatchObject(refusedAs('AVAILABILITY', { resource: RESOURCE_OF[resourceType] }));
      },
    );

    it('ignores an UNAVAILABLE constraint that ends when the lesson starts', async () => {
      arrangeCreate();
      tx.availabilityConstraint.findMany.mockResolvedValue([
        { resourceType: 'TEACHER', startTime: t('08:00'), endTime: t('10:00') },
      ]);

      await expect(
        service.create(createDto(), testUser()),
      ).resolves.toMatchObject({ id: LESSON_ID });
    });

    it("409s when a participating student's home class attends the other lesson", async () => {
      arrangeCreate();
      const homeGroup = '00000000-cccc-4ccc-8ccc-000000000001';
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, studentGroupId: homeGroup },
      ]);
      sameDay([
        otherLesson({ studentGroupId: homeGroup }),
      ]);

      await expect(
        service.create(createDto({ studentIds: [STUDENT_ID] }), testUser()),
      ).rejects.toMatchObject(refusedAs('PUPILS'));
      // Home groups were resolved for exactly the candidate students.
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { id: { in: [STUDENT_ID] } },
        select: { id: true, studentGroupId: true },
      });
    });

    it('409s when a participating student individually attends the other lesson', async () => {
      arrangeCreate();
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, studentGroupId: null },
      ]);
      sameDay([
        otherLesson({ participants: [{ studentId: STUDENT_ID }] }),
      ]);

      await expect(
        service.create(createDto({ studentIds: [STUDENT_ID] }), testUser()),
      ).rejects.toMatchObject(refusedAs('PUPILS'));
    });

    it("409s when the other lesson's individual participants belong to this class", async () => {
      arrangeCreate();
      const foreignStudent = '00000000-dddd-4ddd-8ddd-000000000001';
      sameDay([
        otherLesson({ participants: [{ studentId: foreignStudent }] }),
      ]);
      tx.user.count.mockResolvedValue(1);

      await expect(
        service.create(createDto(), testUser()),
      ).rejects.toMatchObject(refusedAs('PUPILS'));
      expect(tx.user.count).toHaveBeenCalledWith({
        where: {
          id: { in: [foreignStudent] },
          studentGroupId: { in: [GROUP_ID] },
        },
      });
    });

    it('does not flag a class-less student who is otherwise free', async () => {
      arrangeCreate();
      tx.user.findMany.mockResolvedValue([
        { id: STUDENT_ID, studentGroupId: null },
      ]);
      sameDay([otherLesson()]);

      await expect(
        service.create(createDto({ studentIds: [STUDENT_ID] }), testUser()),
      ).resolves.toMatchObject({ id: LESSON_ID });
    });

    it('writes no participants for a lesson that names none', async () => {
      arrangeCreate();

      await service.create(createDto(), testUser());

      expect(tx.masterLesson.create.mock.calls[0][0].data.participants).toEqual({
        create: [],
      });
    });

    it('refuses a teacher who co-teaches the other lesson', async () => {
      arrangeCreate();
      sameDay([otherLesson({ coTeacherId: TEACHER_ID })]);

      await expect(service.create(createDto(), testUser())).rejects.toMatchObject(refusedAs('TEACHER'));
    });

    it('lets an odd-week lesson share its slot with an even-week one', async () => {
      // Slöjd on odd weeks and hemkunskap on even weeks: the same hour and the
      // same teacher, never the same week.
      arrangeCreate();
      sameDay([otherLesson({ teacherId: TEACHER_ID, recurrence: 'EVEN_WEEKS' })]);

      await expect(
        service.create(createDto({ recurrence: 'ODD_WEEKS' }), testUser()),
      ).resolves.toMatchObject({ id: LESSON_ID });
    });

    it.each([
      ['spring', { startDate: '2027-01-11' }, { endDate: day('2026-12-18') }],
      ['autumn', { endDate: '2026-12-18' }, { startDate: day('2027-01-11') }],
    ])(
      'lets a %s-term lesson share its slot with one in the other term',
      async (_label, window, otherWindow) => {
        arrangeCreate();
        sameDay([otherLesson({ teacherId: TEACHER_ID, ...otherWindow })]);

        await expect(
          service.create(createDto(window), testUser()),
        ).resolves.toMatchObject({ id: LESSON_ID });
      },
    );

    it('lets the other lesson start as this one ends', async () => {
      // The mirror of back-to-back above: 10:00–11:00 against 11:00–12:00.
      arrangeCreate();
      sameDay([
        otherLesson({
          teacherId: TEACHER_ID,
          roomId: ROOM_ID,
          studentGroupId: GROUP_ID,
          startTime: t('11:00'),
          endTime: t('12:00'),
        }),
      ]);

      await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
        id: LESSON_ID,
      });
    });

    it('reads the minutes of a slot, not only its hour', async () => {
      // 10:45–11:30 against 10:00–10:30: a quarter of an hour apart, and the
      // same hour on the clock.
      arrangeCreate();
      sameDay([
        otherLesson({ teacherId: TEACHER_ID, startTime: t('10:00'), endTime: t('10:30') }),
      ]);

      await expect(
        service.create(createDto({ startTime: '10:45', endTime: '11:30' }), testUser()),
      ).resolves.toMatchObject({ id: LESSON_ID });
    });

    it.each([
      ['starts when the lesson ends', '11:00', '12:00'],
      ['lies later the same day', '12:00', '13:00'],
    ])('ignores an UNAVAILABLE constraint that %s', async (_label, start, end) => {
      arrangeCreate();
      tx.availabilityConstraint.findMany.mockResolvedValue([
        { resourceType: 'TEACHER', startTime: t(start), endTime: t(end) },
      ]);

      await expect(service.create(createDto(), testUser())).resolves.toMatchObject({
        id: LESSON_ID,
      });
    });

    it('writes a CREATE entry to the audit trail', async () => {
      arrangeCreate();

      await service.create(createDto(), testUser());

      expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          masterLessonId: LESSON_ID,
          actorId: USER_ID,
          action: 'CREATE',
          before: undefined,
          after: expect.objectContaining({
            id: LESSON_ID,
            startTime: '10:00',
            endTime: '11:00',
          }),
        },
      });
    });

    it('records a null actor when the principal carries no userId', async () => {
      arrangeCreate();

      await service.create(createDto(), testUser({ userId: undefined }));

      expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ action: 'CREATE', actorId: null }),
        }),
      );
    });

    it("broadcasts the change to the academic year's school", async () => {
      arrangeCreate();

      await service.create(createDto(), testUser());

      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(
        SCHOOL_ID,
        { lessonIds: [expect.any(String)] },
      );
    });

    it('warns of the walk from the teacher’s lesson at the other site, and asks nothing for a lesson without a room', async () => {
      const NORRA = '10000000-0000-4000-8000-0000000000a1';
      const SODRA = '20000000-0000-4000-8000-0000000000a2';
      const NORRA_ROOM = '00000000-aaaa-4aaa-8aaa-0000000000a3';
      arrangeCreate();
      tx.siteTravelTime.findMany.mockImplementation(
        answerRows([{ schoolId: SCHOOL_ID, siteAId: NORRA, siteBId: SODRA, minutes: 15 }]),
      );
      tx.site.findMany.mockImplementation(
        answerRows([
          { id: NORRA, name: 'Norra', schoolId: SCHOOL_ID },
          { id: SODRA, name: 'Södra', schoolId: SCHOOL_ID },
        ]),
      );
      tx.room.findMany.mockImplementation(
        answerRows([
          { id: ROOM_ID, siteId: SODRA, schoolId: SCHOOL_ID },
          { id: NORRA_ROOM, siteId: NORRA, schoolId: SCHOOL_ID },
        ]),
      );
      tx.studentGroup.findMany.mockResolvedValue([]);
      tx.user.findMany.mockImplementation(
        answerRows([{ id: TEACHER_ID, role: 'TEACHER', firstName: 'Anna', lastName: 'Ek' }]),
      );
      const before = otherLesson({ teacherId: TEACHER_ID, roomId: NORRA_ROOM, startTime: t('09:00'), endTime: t('10:00') });
      const created = lessonRecord({ startTime: t('10:05'), endTime: t('11:05') });
      tx.masterLesson.create.mockResolvedValue(created);
      // The clash scan before the write, then the day read after it, with the new lesson in it.
      tx.masterLesson.findMany
        .mockImplementationOnce(answerRows([before]))
        .mockImplementation(answerRows([before, { ...created, subject: { name: 'Svenska' } }]));

      const result = await service.create(createDto({ startTime: '10:05', endTime: '11:05' }), testUser());

      expect(result.warnings).toEqual([
        {
          code: 'TRAVEL_TIME_SHORT',
          params: { party: 'TEACHER', name: 'Anna Ek', from: 'Norra', to: 'Södra', minutes: 15, gap: 5, other: 'Math', time: '09:00–10:00' },
        },
      ]);

      // Without a room the lesson walks nowhere: the figures are not asked for.
      tx.siteTravelTime.findMany.mockClear();
      tx.masterLesson.create.mockResolvedValue({ ...created, roomId: null });
      tx.masterLesson.findMany.mockImplementation(answerRows([before]));
      await expect(
        service.create(createDto({ roomId: undefined, startTime: '10:05', endTime: '11:05' }), testUser()),
      ).resolves.toMatchObject({ warnings: [] });
      expect(tx.siteTravelTime.findMany).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------
  // update
  // -------------------------------------------------------------------

  /*
   * `against`: the candidate is held against the lessons it is given and not
   * against the template's lessons of its weekday. A klasslärare's exception
   * for one date (class-teacher/dated-conflicts.ts) is judged by the whole
   * clash rule this way, with the date's lessons: one that was cancelled or
   * moved for the date is not there, though its template says it is.
   */
  describe('findConflicts, held against the lessons of one date', () => {
    const basis = { kind: 'CURRENT' } as never;
    const identity = { id: null, academicYearId: YEAR_ID, studentGroupId: GROUP_ID, subjectId: SUBJECT_ID };
    const candidate = (over: Record<string, unknown> = {}) => ({
      dayOfWeek: 2,
      startMinutes: 600,
      endMinutes: 660,
      teacherId: TEACHER_ID,
      roomId: ROOM_ID,
      ...over,
    });
    const given = (over: Record<string, unknown> = {}) => ({
      ...otherLesson(),
      recurrence: 'ALL_WEEKS' as const,
      startDate: null as Date | null,
      endDate: null as Date | null,
      ...over,
    });
    const kinds = (found: Array<{ kind: string }>) => found.map((one) => one.kind).sort();

    it('reads no template lesson of the weekday, and finds nothing where it is given nothing', async () => {
      sameDay([otherLesson({ studentGroupId: GROUP_ID, startTime: t('10:00'), endTime: t('11:00') })]);
      expect(await service.findConflicts(tx as never, basis, identity, candidate(), { against: [] })).toEqual([]);
      expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
    });

    it('is the template’s own rule without it: the weekday’s lessons are read and held against', async () => {
      sameDay([otherLesson({ studentGroupId: GROUP_ID, startTime: t('10:00'), endTime: t('11:00') })]);
      expect(kinds(await service.findConflicts(tx as never, basis, identity, candidate(), {}))).toEqual(['GROUP']);
      expect(tx.masterLesson.findMany).toHaveBeenCalled();
    });

    it('finds the teacher, the room and the class of a lesson it is given, and names that lesson', async () => {
      const found = await service.findConflicts(tx as never, basis, identity, candidate(), {
        against: [given({ id: 'cl-1', teacherId: TEACHER_ID, roomId: ROOM_ID, studentGroupId: GROUP_ID })],
      });
      expect(kinds(found)).toEqual(['GROUP', 'ROOM', 'TEACHER']);
      expect(found.every((one) => (one as { masterLessonId?: string }).masterLessonId === 'cl-1')).toBe(true);
    });

    it('finds a lesson of a teaching group that holds the class’s pupils, which no comparison of ids does', async () => {
      arrangePupils(
        [{ id: STUDENT_ID, studentGroupId: GROUP_ID }],
        [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }],
      );
      const found = await service.findConflicts(tx as never, basis, identity, candidate({ teacherId: null, roomId: null }), {
        against: [given({ studentGroupId: TEACHING_GROUP_ID })],
      });
      expect(kinds(found)).toEqual(['GROUP']);
    });

    it('finds a lesson whose pupils are still changing for the lesson before it, by the buffer', async () => {
      arrangeBuffers([{ studentGroupId: GROUP_ID, subjectId: OTHER_SUBJECT_ID, minutesAfter: 20 }]);
      // 09:00-10:00 with twenty minutes of shower after it, against a candidate at 10:00.
      const touching = given({ studentGroupId: GROUP_ID, startTime: t('09:00'), endTime: t('10:00') });
      const found = await service.findConflicts(tx as never, basis, identity, candidate({ teacherId: null, roomId: null }), { against: [touching] });
      expect(kinds(found)).toEqual(['GROUP']);
      expect(found[0]!.message).toContain('ombyte eller dusch');
      // The 20 minutes the pupils need between the two, as a number the judge can send flat and the sentence can say (g462 L-7).
      expect(found[0]!.pupilMinutes).toBe(20);
    });

    it('says the sum of the earlier lesson’s shower and the later one’s ombyte as the minutes the pupils need between them, and not for a clash by the clock (g462 L-7)', async () => {
      arrangeBuffers([
        { studentGroupId: GROUP_ID, subjectId: OTHER_SUBJECT_ID, minutesAfter: 20 },
        { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, minutesBefore: 10 },
      ]);
      const before = given({ studentGroupId: GROUP_ID, startTime: t('09:00'), endTime: t('10:00') });
      const found = await service.findConflicts(tx as never, basis, identity, candidate({ teacherId: null, roomId: null }), { against: [before] });
      expect(found.map((one) => one.pupilMinutes)).toEqual([30]);
      // Lessons that share the clock are the plain rule's, and have no gap to say.
      const sharing = given({ studentGroupId: GROUP_ID, startTime: t('10:00'), endTime: t('11:00') });
      const same = await service.findConflicts(tx as never, basis, identity, candidate({ teacherId: null, roomId: null }), { against: [sharing] });
      expect(same.map((one) => one.pupilMinutes)).toEqual([undefined]);
    });

    it('says the sum of the candidate’s shower and the later lesson’s ombyte when the other lesson stands AFTER the candidate (g462 L-7, the other branch of the sum)', async () => {
      // The candidate is 10:00-11:00 (its subject: 15 minutes of dusch after it); the other is 11:00-12:00 (10 minutes of ombyte before it). The pupils need 25 between them.
      arrangeBuffers([
        { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, minutesAfter: 15 },
        { studentGroupId: GROUP_ID, subjectId: OTHER_SUBJECT_ID, minutesBefore: 10 },
      ]);
      const after = given({ studentGroupId: GROUP_ID, startTime: t('11:00'), endTime: t('12:00') });
      const found = await service.findConflicts(tx as never, basis, identity, candidate({ teacherId: null, roomId: null }), { against: [after] });
      expect(kinds(found)).toEqual(['GROUP']);
      expect(found.map((one) => one.pupilMinutes)).toEqual([25]);
    });

    // The minutes the pupils need between two lessons are said on every arm that finds a pupil's clash, not only on the class's own (g711 L1: G17b, G17c, G17d).
    describe('says the minutes the pupils need between the lessons on every arm that finds a pupil clash (g711 L1)', () => {
      const early = '09:00';
      const asked = () => candidate({ teacherId: null, roomId: null, studentGroupId: undefined });

      it('for a lesson of a teaching group that holds the class’s pupils (the pupils are shared, not the class)', async () => {
        arrangePupils([{ id: STUDENT_ID, studentGroupId: GROUP_ID }], [{ studentId: STUDENT_ID, studentGroupId: TEACHING_GROUP_ID }]);
        arrangeBuffers([{ studentGroupId: TEACHING_GROUP_ID, subjectId: OTHER_SUBJECT_ID, minutesAfter: 20 }]);
        const touching = given({ studentGroupId: TEACHING_GROUP_ID, startTime: t(early), endTime: t('10:00') });
        const found = await service.findConflicts(tx as never, basis, identity, asked(), { against: [touching] });
        expect(kinds(found)).toEqual(['GROUP']);
        expect(found[0]!.message).toContain('Elever i gruppen');
        expect(found.map((one) => one.pupilMinutes)).toEqual([20]);
      });

      it('for a pupil the candidate names whose class has the other lesson', async () => {
        arrangePupils([{ id: STUDENT_ID, studentGroupId: GROUP_ID }]);
        arrangeBuffers([{ studentGroupId: GROUP_ID, subjectId: OTHER_SUBJECT_ID, minutesAfter: 20 }]);
        const touching = given({ studentGroupId: GROUP_ID, startTime: t(early), endTime: t('10:00') });
        const found = await service.findConflicts(
          tx as never,
          basis,
          { ...identity, studentGroupId: TEACHING_GROUP_ID },
          { ...asked(), studentIds: [STUDENT_ID] },
          { against: [touching] },
        );
        expect(found.map((one) => one.kind)).toEqual(['GROUP']);
        expect(found[0]!.message).toContain('En deltagande elev');
        expect(found.map((one) => one.pupilMinutes)).toEqual([20]);
      });

      it('for a pupil the other lesson names whose class is the candidate’s', async () => {
        arrangePupils([{ id: STUDENT_ID, studentGroupId: GROUP_ID }]);
        arrangeBuffers([{ studentGroupId: TEACHING_GROUP_ID, subjectId: OTHER_SUBJECT_ID, minutesAfter: 20 }]);
        const touching = given({ studentGroupId: TEACHING_GROUP_ID, participants: [{ studentId: STUDENT_ID }], startTime: t(early), endTime: t('10:00') });
        const found = await service.findConflicts(tx as never, basis, identity, asked(), { against: [touching] });
        expect(found.map((one) => one.kind)).toEqual(['GROUP']);
        expect(found[0]!.message).toContain('En elev i klassen');
        expect(found.map((one) => one.pupilMinutes)).toEqual([20]);
      });
    });

    it('does not hold a lesson of the template to the date when the date’s lessons do not include it', async () => {
      // The template has a lesson at this hour with this class; on this date it was cancelled, so it is not given.
      sameDay([otherLesson({ studentGroupId: GROUP_ID, startTime: t('10:00'), endTime: t('11:00') })]);
      expect(await service.findConflicts(tx as never, basis, identity, candidate(), { against: [] })).toEqual([]);
    });

    // L2e: a förläggning is a lesson the rule meets beside the weekday's lessons; its id is no lesson's ("row:…").
    const laid = (over: Record<string, unknown> = {}) => ({ id: 'row:post:0', dayOfWeek: 2, startMinutes: 600, endMinutes: 660, groupIds: [GROUP_ID], subjectId: OTHER_SUBJECT_ID, subjectName: 'Idrott', groupName: '7A', postId: 'post', ...over });
    const placed = (rows: unknown[], counted: Array<[string, string]> = []) => ({ placements: rows, countedByRow: new Map(counted) }) as never;
    const alone = () => candidate({ teacherId: null, roomId: null });

    it('meets a förläggning of the class as it meets a lesson, and nothing where the year has none', async () => {
      expect(await service.findConflicts(tx as never, basis, identity, alone(), {})).toEqual([]);
      expect(await service.findConflicts(tx as never, basis, identity, alone(), { placed: placed([]) })).toEqual([]);
      const found = await service.findConflicts(tx as never, basis, identity, alone(), { placed: placed([laid()]) });
      expect(found.map((one) => [one.kind, (one as { masterLessonId?: string }).masterLessonId])).toEqual([['GROUP', 'row:post:0']]);
    });

    // Samläsning: the lesson is of every class that sits it, and so it meets a förläggning of any of them.
    it('meets a förläggning of an extra class the lesson is read with, and not without it', async () => {
      const theirs = placed([laid({ groupIds: [TEACHING_GROUP_ID] })]);
      expect(await service.findConflicts(tx as never, basis, identity, alone(), { placed: theirs })).toEqual([]);
      const found = await service.findConflicts(tx as never, basis, identity, { ...alone(), extraGroupIds: [TEACHING_GROUP_ID] }, { placed: theirs });
      expect(found.map((one) => [one.kind, (one as { masterLessonId?: string }).masterLessonId])).toEqual([['GROUP', 'row:post:0']]);
    });

    it('meets the teacher and the room a förläggning holds, whatever class it is of', async () => {
      const found = await service.findConflicts(tx as never, basis, identity, candidate(), { placed: placed([laid({ groupIds: [TEACHING_GROUP_ID], teacherId: TEACHER_ID, roomId: ROOM_ID })]) });
      expect(kinds(found)).toEqual(['ROOM', 'TEACHER']);
    });

    it('does not meet the förläggning the lesson itself was written from, nor one of the other weeks', async () => {
      const own = { ...identity, id: 'l-1' };
      expect(await service.findConflicts(tx as never, basis, own, alone(), { placed: placed([laid()], [['l-1', 'row:post:0']]) })).toEqual([]);
      const odd = laid({ window: { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' } });
      expect(await service.findConflicts(tx as never, basis, identity, { ...alone(), recurrence: 'EVEN_WEEKS' }, { placed: placed([odd]) })).toEqual([]);
      expect(kinds(await service.findConflicts(tx as never, basis, identity, { ...alone(), recurrence: 'ODD_WEEKS' }, { placed: placed([odd]) }))).toEqual(['GROUP']);
    });

    it('still asks the weekly unavailability of the teacher, the room and the class', async () => {
      tx.availabilityConstraint.findMany.mockResolvedValue([{ resourceType: 'ROOM', startTime: t('10:30'), endTime: t('12:00') }]);
      const found = await service.findConflicts(tx as never, basis, identity, candidate(), { against: [] });
      expect(kinds(found)).toEqual(['AVAILABILITY']);
    });
  });

  describe('update', () => {
    /**
     * LESSON_SELECT + the school join the update path selects, with its
     * count of the lesson's year when R1 or R2 settles it: 1, the active year.
     */
    const storedLesson = (overrides: Record<string, unknown> = {}) => ({
      ...lessonRecord(),
      school: { id: SCHOOL_ID, timezone: 'Europe/Stockholm', _count: { academicYears: 1 } },
      ...overrides,
    });

    const arrangeUpdate = (
      lessonOverrides: Record<string, unknown> = {},
      updatedOverrides: Record<string, unknown> = {},
    ) => {
      const stored = storedLesson(lessonOverrides) as {
        extraGroups?: Array<{ studentGroupId: string }>;
        participants?: Array<{ studentId: string }>;
      };
      tx.masterLesson.findUnique.mockImplementation(answerUnique([stored]));
      tx.masterLesson.update.mockResolvedValue(lessonRecord(updatedOverrides));
      // The lists read again under the lesson's row lock (E9): first the lock, then the lists in a statement of their own; by default what the page read.
      // Anything else goes to what a test had arranged before.
      const earlier = tx.$queryRaw.getMockImplementation();
      tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
        const text = ((args[0] as { strings?: readonly string[] }).strings ?? []).join('?');
        if (/FOR NO KEY UPDATE OF m/.test(text)) return [{ id: LESSON_ID }];
        if (/"MasterLessonGroups" g WHERE g\."masterLessonId"/.test(text)) {
          return [{ groupIds: (stored.extraGroups ?? []).map((entry) => entry.studentGroupId), studentIds: (stored.participants ?? []).map((entry) => entry.studentId) }];
        }
        return earlier ? earlier(...args) : [];
      });
    };

    describe('the rows of a lesson parked by hand (PARKED_ROWS_MET)', () => {
      const warning = { code: 'PARKED_ROWS_MET' as const, params: { kind: 'GROUP' as const, lesson: 'Idrott · 7A', count: 3, date: '2026-08-17', explain: 'yes' as const } };
      let asked: jest.SpyInstance;
      beforeEach(() => {
        asked = jest.spyOn(parkedClashes, 'parkedRowsWarnings').mockResolvedValue([warning]);
      });
      afterEach(() => asked.mockRestore());
      const school = (parked: number) => ({ school: { id: SCHOOL_ID, timezone: 'Europe/Stockholm', _count: { academicYears: 1, masterLessons: parked } } });
      /** A move to Tuesday with one published lesson to carry along. */
      const arrangeMove = (stored: Record<string, unknown>, updated: Record<string, unknown> = {}) => {
        arrangeUpdate(stored, { dayOfWeek: 2, ...updated });
        tx.calendarLesson.findMany.mockResolvedValue([{ id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') }]);
      };

      it('says a move in Direkt whose rows now stand on a parked lesson’s, asked for the lesson that moved', async () => {
        arrangeMove(school(1));
        const saved = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());
        expect(saved.propagatedLessons).toBe(1);
        expect(saved.warnings).toContainEqual(warning);
        expect(asked.mock.calls.map((call: unknown[]) => call[2])).toEqual([{ academicYearId: YEAR_ID, movedLessonIds: [LESSON_ID] }]);
      });

      it('says it of a parked lesson put back on another’s time', async () => {
        arrangeMove({ ...school(2), isParked: true });
        const saved = await service.update(LESSON_ID, { dayOfWeek: 2, isParked: false }, testUser());
        expect(saved.warnings).toContainEqual(warning);
      });

      it.each([
        ['a school with no lesson parked', school(0), {}],
        ['the only parked lesson, put back', { ...school(1), isParked: true }, { isParked: false }],
      ])('asks nothing in %s', async (_case, stored, change) => {
        arrangeMove(stored);
        const saved = await service.update(LESSON_ID, { dayOfWeek: 2, ...change }, testUser());
        expect(saved.warnings).not.toContainEqual(warning);
        expect(asked).not.toHaveBeenCalled();
      });

      it('asks of a change of who attends that moves nothing, after the rows have followed the lesson', async () => {
        const rewritten = jest.spyOn(lessonAudience, 'rewriteAudience').mockResolvedValue({ rows: 2 });
        try {
          arrangeUpdate(school(1), { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] });
          tx.calendarLesson.findMany.mockResolvedValue([]);
          const saved = await service.update(LESSON_ID, { extraGroupIds: [EXTRA_GROUP_ID] }, testUser());
          expect(saved.propagatedLessons).toBe(0);
          expect(saved.warnings).toContainEqual(warning);
          expect(asked.mock.invocationCallOrder[0]!).toBeGreaterThan(rewritten.mock.invocationCallOrder[0]!);
        } finally {
          rewritten.mockRestore();
        }
      });

      it('asks nothing of a change that writes no published row, of a lift to the tray, of a proposal or of a caller that asks for all its lessons at once', async () => {
        arrangeMove(school(1));
        await service.update(LESSON_ID, { dayOfWeek: 2, propagate: false }, testUser());
        arrangeMove(school(1), { isParked: true });
        await service.update(LESSON_ID, { isParked: true }, testUser());
        for (const options of [{ proposal: true }, { parkedByCaller: true }]) {
          arrangeMove(school(1));
          await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser(), undefined, undefined, options);
        }
        expect(asked).not.toHaveBeenCalled();
      });
    });

    describe('the lesson a rast asks before it (L2c)', () => {
      const warning = { code: 'NO_LESSON_BEFORE_RAST' as const, params: { className: '7A', day: 2, rast: 'Rasten' } };
      let asked: jest.SpyInstance;
      beforeEach(() => {
        asked = jest.spyOn(weekRulesOfAWrite, 'rastBeforeWarnings').mockResolvedValue([warning]);
      });
      afterEach(() => asked.mockRestore());
      const askedOf = () => asked.mock.calls.map((call: unknown[]) => call.slice(2));

      it('asks a change with the lesson as it now stands and where it stood', async () => {
        arrangeUpdate({}, { dayOfWeek: 2 });
        const saved = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());
        expect(saved.warnings).toContainEqual(warning);
        // Its weeks and classes as they were, so that a change of them where the lesson stands is seen.
        const stood = { dayOfWeek: 1, startMinutes: 600, endMinutes: 660, recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroupIds: [] };
        expect(askedOf()).toEqual([[YEAR_ID, [expect.objectContaining({ id: LESSON_ID, dayOfWeek: 2 })], new Map([[LESSON_ID, stood]])]]);
      });

      it('asks a lift to the tray, with the lesson as it is there and where it stood', async () => {
        arrangeUpdate({}, { isParked: true });
        const saved = await service.update(LESSON_ID, { isParked: true }, testUser());
        expect(saved.warnings).toContainEqual(warning);
        expect(askedOf()).toEqual([[YEAR_ID, [expect.objectContaining({ id: LESSON_ID, isParked: true })], new Map([[LESSON_ID, expect.objectContaining({ dayOfWeek: 1, startMinutes: 600 })]])]]);
      });

      it('says a lesson taken out of the tray stood nowhere', async () => {
        arrangeUpdate({ isParked: true }, { dayOfWeek: 2 });
        await service.update(LESSON_ID, { dayOfWeek: 2, isParked: false }, testUser());
        expect(askedOf()).toEqual([[YEAR_ID, [expect.objectContaining({ id: LESSON_ID })], new Map()]]);
      });

      it('asks nothing of a proposal, of a caller that asks the finished week itself, or of an edit of a lesson that stays in the tray', async () => {
        arrangeUpdate({}, { dayOfWeek: 2 });
        for (const options of [{ proposal: true }, { rastByCaller: true }]) {
          const saved = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser(), undefined, undefined, options);
          expect(saved.warnings).not.toContainEqual(warning);
        }
        arrangeUpdate({ isParked: true }, { isParked: true });
        await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());
        expect(asked).not.toHaveBeenCalled();
      });
    });

    describe('a room the generator would not use is told, never refused (E18c, g771)', () => {
      // What is a room's to say (seats, kind, years, the school's LOCK rules) is lay-room.spec's and the database probe's: here, what the service asks it, when, and how it says what it answers.
      const refusal = (reason: RoomRefusal['reason']): RoomRefusal => ({
        reason,
        room: { id: NEW_ROOM_ID, name: 'Sal 12', capacity: 24, roomTypeId: 'klass', minGradeLevel: 7, maxGradeLevel: 9 },
        subjectName: 'Idrott',
        groupName: '7A',
        requiredRoomTypeId: 'gym',
        size: 30,
        minGradeLevel: 4,
        maxGradeLevel: 6,
      });
      const refusedWith = (reason: RoomRefusal['reason'] | null) => jest.spyOn(layRoom, 'roomRefusalOf').mockResolvedValue(reason === null ? null : refusal(reason));
      const told = (r: { warnings?: Array<{ code: string }> }) => (r.warnings ?? []).filter((warning) => /^ROOM_(KIND|TOO|YEARS|LOCKED)/.test(warning.code));
      afterEach(() => jest.restoreAllMocks());

      it('saves the room and warns, naming the post, the room and the kind', async () => {
        arrangeUpdate({}, { roomId: NEW_ROOM_ID });
        const asked = refusedWith('TYPE');
        tx.roomType.findUnique.mockResolvedValue({ name: 'Gymnastiksal' });
        const saved = await service.update(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser());
        expect(tx.masterLesson.update).toHaveBeenCalled();
        expect(told(saved)).toEqual([{ code: 'ROOM_KIND_MISMATCH', params: { requirement: 'Idrott för 7A', room: 'Sal 12', kind: 'Gymnastiksal' } }]);
        // Asked of the lesson as it was saved (its room, its classes, its named pupils), with the year and the rosters the judge read: not read again.
        expect(asked).toHaveBeenCalledTimes(1);
        const [, , brick, known] = asked.mock.calls[0]!;
        expect(brick).toMatchObject({ academicYearId: YEAR_ID, roomId: NEW_ROOM_ID, studentGroupId: GROUP_ID });
        expect(known).toMatchObject({ year: { id: YEAR_ID, schoolId: SCHOOL_ID } });
        expect(known?.basis).toBeDefined();
      });

      it('says one sentence for each reason: the seats, the years and the school’s rules, each by its own code', async () => {
        arrangeUpdate({}, { roomId: NEW_ROOM_ID });
        refusedWith('SEATS');
        expect(told(await service.update(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()))).toEqual([{ code: 'ROOM_TOO_SMALL', params: { requirement: 'Idrott för 7A', room: 'Sal 12', seats: 24, size: 30 } }]);
        refusedWith('YEARS');
        expect(told(await service.update(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()))).toEqual([{ code: 'ROOM_YEARS_NOT_ALLOWED', params: { requirement: 'Idrott för 7A', room: 'Sal 12', roomYears: '7–9', lessonYears: '4–6' } }]);
        refusedWith('LOCK');
        expect(told(await service.update(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()))).toEqual([{ code: 'ROOM_LOCKED_BY_RULE', params: { requirement: 'Idrott för 7A', room: 'Sal 12' } }]);
      });

      it('says nothing for a room the generator would use, and asks nothing for an edit that left the room as it was or took it off', async () => {
        arrangeUpdate({}, { roomId: NEW_ROOM_ID });
        const asked = refusedWith(null);
        expect(told(await service.update(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()))).toEqual([]);
        expect(asked).toHaveBeenCalledTimes(1);
        // An edit of the clock leaves the room: nothing is read for it, though the room it stands in is a wrong one.
        asked.mockClear().mockResolvedValue(refusal('TYPE'));
        arrangeUpdate({}, { roomId: ROOM_ID });
        expect(told(await service.update(LESSON_ID, { startTime: '09:00', endTime: '10:00' }, testUser()))).toEqual([]);
        expect(asked).not.toHaveBeenCalled();
        // A room taken off is no room to ask of.
        arrangeUpdate({}, { roomId: null });
        expect(told(await service.update(LESSON_ID, { roomId: null }, testUser()))).toEqual([]);
        expect(asked).not.toHaveBeenCalled();
      });
    });

    it('takes the year’s edit lock after reading the lesson and before writing it', async () => {
      arrangeUpdate();
      await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());
      expect(editLockCalls().map((call) => call.slice(1))).toEqual([[[YEAR_ID]]]);
      expect(editLockOrder()).toBeGreaterThan(tx.masterLesson.findUnique.mock.invocationCallOrder[0]!);
      expect(editLockOrder()).toBeLessThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
    });

    it('answers 409 SCHEDULE_BUSY, writing nothing, while a rewrite of the year holds it past 5 s', async () => {
      arrangeUpdate();
      failEditLock();
      const attempt = service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());
      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SCHEDULE_BUSY' }) });
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
    });

    describe('who else attends: the rows carry a copy of it (E9, lesson-audience.ts)', () => {
      const audienceStatements = () =>
        [...tx.$queryRaw.mock.calls, ...tx.$executeRaw.mock.calls].filter((call) =>
          JSON.stringify((call[0] as { strings?: readonly string[] }).strings ?? call[0]).includes('CalendarLessonGroups'),
        );

      it('sends nothing about the rows\' copy for an edit that does not name the classes or the pupils: the statements of every other edit are as they were', async () => {
        arrangeUpdate();

        await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());

        expect(audienceStatements()).toEqual([]);
      });

      it('sends nothing about it for an edit that names the classes as they are, and writes no list of the lesson either: an unchanged list costs nothing and clobbers nothing', async () => {
        arrangeUpdate({ extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] }, { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] });

        await service.update(LESSON_ID, { extraGroupIds: [EXTRA_GROUP_ID], studentIds: [] }, testUser());

        expect(audienceStatements()).toEqual([]);
        const data = (tx.masterLesson.update.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
        expect(data).not.toHaveProperty('extraGroups');
        expect(data).not.toHaveProperty('participants');
        // No row lock on the lesson for a list nobody changes: the statements of such a save are as they were.
        expect(tx.$queryRaw.mock.calls.some((call) => /FOR NO KEY UPDATE OF m/.test(((call[0] as { strings?: readonly string[] }).strings ?? []).join('?')))).toBe(false);
      });

      it('writes only the list that changed', async () => {
        arrangeUpdate({ participants: [{ studentId: STUDENT_ID }] }, { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }], participants: [{ studentId: STUDENT_ID }] });

        await service.update(LESSON_ID, { extraGroupIds: [EXTRA_GROUP_ID], studentIds: [STUDENT_ID] }, testUser());

        const data = (tx.masterLesson.update.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
        expect(data).toHaveProperty('extraGroups');
        expect(data).not.toHaveProperty('participants');
      });

      it('reads the lists again under the lesson\'s row lock before it writes them, and chooses the rows by that read and not by the one the page made', async () => {
        const HELD_GROUP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        arrangeUpdate({}, { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] });
        tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => {
          const text = (query.strings ?? []).join('?');
          if (/FOR NO KEY UPDATE OF m/.test(text)) return [{ id: LESSON_ID }];
          if (/"MasterLessonGroups" g WHERE g\."masterLessonId"/.test(text)) return [{ groupIds: [HELD_GROUP], studentIds: [] }];
          return [];
        });

        await service.update(LESSON_ID, { extraGroupIds: [EXTRA_GROUP_ID] }, testUser());

        const textOf = (call: unknown[]) => ((call[0] as { strings?: readonly string[] }).strings ?? []).join('?');
        const held = tx.$queryRaw.mock.calls.findIndex((call) => /FOR NO KEY UPDATE OF m/.test(textOf(call)));
        const lists = tx.$queryRaw.mock.calls.findIndex((call) => /"MasterLessonGroups" g WHERE g\."masterLessonId"/.test(textOf(call)));
        expect(held).toBeGreaterThanOrEqual(0);
        // The lock in a statement of its own and the lists in the next: a statement that waited for the lock sees the lists as they were when it began.
        expect(lists).toBeGreaterThan(held);
        expect(tx.$queryRaw.mock.invocationCallOrder[lists]!).toBeLessThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
        // The rows are chosen by what the lesson held under the lock, the colleague's class, and not by the empty list the page had read.
        const choose = tx.$queryRaw.mock.calls.find((call) => /FROM "CalendarLessons" c/.test(textOf(call)) && !/FOR UPDATE/.test(textOf(call)));
        expect(choose).toBeDefined();
        expect(JSON.stringify((choose![0] as { values: unknown[] }).values)).toContain(HELD_GROUP);
      });

      // Monday 10:00-11:00 in Stockholm in August: 08:00Z-09:00Z.
      const agreeing = { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z'), startsAt: new Date('2026-08-10T08:00:00.000Z'), endsAt: new Date('2026-08-10T09:00:00.000Z') };

      it('writes nothing, asks nothing and tells nobody for an edit that moved the lesson nowhere (a lock) when the rows agree with the lesson: a room somebody gave a row for a day stays', async () => {
        arrangeUpdate({}, { isLocked: true });
        tx.calendarLesson.findMany.mockResolvedValue([agreeing]);

        await expect(service.update(LESSON_ID, { isLocked: true }, testUser())).resolves.toMatchObject({ propagatedLessons: 0, removedCalendarLessons: 0 });

        // The rows are looked at (once), by their clock, and not written: before, every row was written and counted, and its room reset.
        expect(tx.calendarLesson.findMany).toHaveBeenCalledTimes(1);
        expect((tx.calendarLesson.findMany.mock.calls[0]![0] as { select: Record<string, boolean> }).select).toMatchObject({ startsAt: true, endsAt: true });
        expect(statementsLike(tx, /UPDATE "CalendarLessons" c/)).toEqual([]);
        expect(notifications.notifyUsers).not.toHaveBeenCalled();
      });

      it('carries a row that no longer agrees with the lesson, as every edit used to, and counts only it; it leaves the room alone', async () => {
        arrangeUpdate({}, { isLocked: true });
        // One row an hour late (an earlier edit with propagate: false), one that agrees.
        tx.calendarLesson.findMany.mockResolvedValue([
          { ...agreeing, startsAt: new Date('2026-08-10T09:00:00.000Z'), endsAt: new Date('2026-08-10T10:00:00.000Z') },
          { ...agreeing, id: OTHER_CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z'), startsAt: new Date('2026-08-17T08:00:00.000Z'), endsAt: new Date('2026-08-17T09:00:00.000Z') },
        ]);

        await expect(service.update(LESSON_ID, { isLocked: true }, testUser())).resolves.toMatchObject({ propagatedLessons: 1 });

        // The row that came apart is written, with the others in one statement, and the room is not in it.
        const { rows, roomId } = rowsWritten(tx);
        expect(rows).toEqual([{ id: CAL_LESSON_ID, date: '2026-08-10', startsAt: '2026-08-10T08:00:00.000Z', endsAt: '2026-08-10T09:00:00.000Z' }]);
        expect(roomId).toBeUndefined();
        expect(textOf(statementsLike(tx, /UPDATE "CalendarLessons" c/)[0]!)).toContain('"roomId" = c."roomId"');
        expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      });

      it('asks the school before it carries a row that no longer agrees, as before: the question is about what was reached', async () => {
        arrangeUpdate({}, { isLocked: true });
        tx.calendarLesson.findMany.mockResolvedValue([{ ...agreeing, startsAt: new Date('2026-08-10T09:00:00.000Z'), endsAt: new Date('2026-08-10T10:00:00.000Z') }]);
        tx.$queryRaw.mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) => {
          const text = query.sql ?? query.strings?.join('?') ?? '';
          if (/direct_reach_facts/.test(text)) {
            return [{ publishedAt: new Date('2026-08-01T10:00:00Z'), validFrom: new Date('2026-08-01T00:00:00Z'), validTo: new Date('2027-06-11T00:00:00Z'), acknowledgedAt: null, answered: false }];
          }
          return [{ mode: 'DIRECT' }];
        });

        await expect(service.update(LESSON_ID, { isLocked: true }, testUser())).rejects.toMatchObject({ response: expect.objectContaining({ code: 'DIRECT_REACH_UNANSWERED' }) });
      });

      it('carries a change of the classes to the rows after the lesson is written, and counts them to the question', async () => {
        arrangeUpdate({}, { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] });
        tx.$queryRaw.mockImplementation(async (query: { strings?: readonly string[] }) => {
          const text = (query.strings ?? []).join('?');
          if (/FOR NO KEY UPDATE OF m/.test(text)) return [{ id: LESSON_ID }];
          if (/"MasterLessonGroups" g WHERE g\."masterLessonId"/.test(text)) return [{ groupIds: [], studentIds: [] }];
          if (/FOR UPDATE OF c/.test(text)) return [];
          if (/FROM "CalendarLessons" c/.test(text)) return [{ id: 'row-1' }, { id: 'row-2' }];
          return [];
        });

        notifications.recipientsPerLesson.mockResolvedValue([[STUDENT_ID, 'leaves'], [STUDENT_ID, 'new-pupil']]);

        const answer = await service.update(LESSON_ID, { extraGroupIds: [EXTRA_GROUP_ID] }, testUser());

        // The answer says how many published lessons were given the new participants (additive): the two rows the rewrite chose.
        expect(answer.audienceLessons).toBe(2);
        // Told: the sum of the roster before and the roster after, once each (E9, beslutet ~17:40): the one who stays, the one who leaves and the one who comes.
        expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ userIds: [STUDENT_ID, 'leaves', 'new-pupil'], type: 'SCHEDULE_CHANGED' }));
        const touched = audienceStatements();
        expect(touched.length).toBeGreaterThanOrEqual(2);
        const first = tx.$queryRaw.mock.calls.findIndex((call) => /FOR UPDATE OF c/.test(((call[0] as { strings?: readonly string[] }).strings ?? []).join('?')));
        expect(first).toBeGreaterThanOrEqual(0);
        expect(tx.$queryRaw.mock.invocationCallOrder[first]!).toBeGreaterThan(tx.masterLesson.update.mock.invocationCallOrder[0]!);
      });

      it('does not touch the rows when the caller says the calendar is not to be touched', async () => {
        arrangeUpdate({}, { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] });

        const answer = await service.update(LESSON_ID, { extraGroupIds: [EXTRA_GROUP_ID], propagate: false }, testUser());

        expect(audienceStatements()).toEqual([]);
        expect(answer.audienceLessons).toBe(0);
      });
    });

    it('finds the buffer through the subject the stored lesson already has', async () => {
      // A PATCH never names a subject, so the buffer has to be found from the
      // row. Moving this idrott to 11:00–12:00 puts its own class's 09:00–10:00
      // matematik 60 minutes away and its shower reaches back… nowhere — but the
      // matematik keeps the class until 10:20, and the idrott now starts inside
      // that. Nothing in the patch says "idrott"; only lesson.subjectId does.
      arrangeUpdate();
      arrangeBuffers([
        { studentGroupId: GROUP_ID, subjectId: OTHER_SUBJECT_ID, minutesAfter: 20 },
      ]);
      sameDay([
        otherLesson({
          studentGroupId: GROUP_ID,
          startTime: t('09:00'),
          endTime: t('10:00'),
        }),
      ]);

      await expect(
        service.update(LESSON_ID, { startTime: '10:10', endTime: '11:10' }, testUser()),
      ).rejects.toMatchObject({
        message:
          'Klassen är upptagen med ombyte eller dusch i den här tiden: ' +
          'Math kräver 20 min dusch och ombyte efter.',
      });
    });

    describe('restid (Skolområden och restid)', () => {
      const NORRA = '10000000-0000-4000-8000-0000000000a1';
      const SODRA = '20000000-0000-4000-8000-0000000000a2';
      const NORRA_ROOM = '00000000-aaaa-4aaa-8aaa-0000000000a3';

      /** Norra and Södra 15 minutes apart; the lesson's room on Södra, another on Norra. */
      const arrangeSites = (pairs = [{ siteAId: NORRA, siteBId: SODRA, minutes: 15 }]) => {
        tx.siteTravelTime.findMany.mockImplementation(answerRows(pairs.map((pair) => ({ schoolId: SCHOOL_ID, ...pair }))));
        tx.site.findMany.mockImplementation(
          answerRows([
            { id: NORRA, name: 'Norra', schoolId: SCHOOL_ID },
            { id: SODRA, name: 'Södra', schoolId: SCHOOL_ID },
          ]),
        );
        tx.room.findMany.mockImplementation(
          answerRows([
            { id: ROOM_ID, siteId: SODRA, schoolId: SCHOOL_ID },
            { id: NORRA_ROOM, siteId: NORRA, schoolId: SCHOOL_ID },
          ]),
        );
        tx.subject.findUnique.mockResolvedValue({ name: 'Svenska' });
        tx.studentGroup.findMany.mockResolvedValue([]);
        tx.user.findMany.mockImplementation(
          answerRows([{ id: TEACHER_ID, role: 'TEACHER', firstName: 'Anna', lastName: 'Ek' }]),
        );
      };
      const before = () =>
        otherLesson({ teacherId: TEACHER_ID, roomId: NORRA_ROOM, startTime: t('09:00'), endTime: t('10:00') });
      /** The edited lesson as the day read after the write finds it. */
      const edited = (from: string, to: string) => ({
        ...lessonRecord({ startTime: t(from), endTime: t(to) }),
        subject: { name: 'Svenska' },
      });

      /** The school's statement counts its travel figures (one here); the walks ask nothing without one. */
      const WITH_TRAVEL = { school: { id: SCHOOL_ID, timezone: 'Europe/Stockholm', _count: { academicYears: 1, siteTravelTimes: 1 } } };

      it('saves a lesson moved to five minutes after the teacher’s lesson at the other site, and warns', async () => {
        arrangeUpdate(WITH_TRAVEL, { startTime: t('10:05'), endTime: t('11:05') });
        arrangeSites();
        sameDay([before(), edited('10:05', '11:05')]);

        const updated = await service.update(LESSON_ID, { startTime: '10:05', endTime: '11:05' }, testUser());

        expect(tx.masterLesson.update).toHaveBeenCalled();
        expect(updated.warnings).toEqual([
          {
            code: 'TRAVEL_TIME_SHORT',
            params: {
              party: 'TEACHER',
              name: 'Anna Ek',
              from: 'Norra',
              to: 'Södra',
              minutes: 15,
              gap: 5,
              other: 'Math',
              time: '09:00–10:00',
            },
          },
        ]);
      });

      it('says the walk a new teacher of the lesson would have, before anything is written, and only the teacher’s', async () => {
        arrangeSites();
        // The day as stored: the lesson is somebody else's; as it would stand it is the teacher's, five minutes after their own at the other site.
        const moving = { ...edited('10:05', '11:05'), teacherId: '00000000-aaaa-4aaa-8aaa-000000000009' };
        sameDay([before(), moving]);
        const stands = { id: LESSON_ID, academicYearId: moving.academicYearId, dayOfWeek: moving.dayOfWeek, roomId: ROOM_ID, isParked: false, teacherId: TEACHER_ID, coTeacherId: null, startDate: null };
        const basis = await rostersOfYear(tx as never, testUser(), moving.academicYearId, { settledCurrent: true });

        await expect(service.walksAfterTeacherChange(tx as never, basis, SCHOOL_ID, TEACHER_ID, [stands])).resolves.toEqual([
          { code: 'TRAVEL_TIME_SHORT', params: { party: 'TEACHER', name: 'Anna Ek', from: 'Norra', to: 'Södra', minutes: 15, gap: 5, other: 'Math', time: '09:00–10:00', dayOfWeek: 1 } },
        ]);
        // Somebody else's change asks nothing of this teacher's walks, and no lessons ask nothing at all.
        await expect(service.walksAfterTeacherChange(tx as never, basis, SCHOOL_ID, moving.teacherId, [stands])).resolves.toEqual([]);
        tx.siteTravelTime.findMany.mockClear();
        await expect(service.walksAfterTeacherChange(tx as never, basis, SCHOOL_ID, TEACHER_ID, [])).resolves.toEqual([]);
        expect(tx.siteTravelTime.findMany).not.toHaveBeenCalled();
      });

      /** A lesson of the day as a change of teacher would leave it on the teacher. */
      const standing = (row: { id: string; dayOfWeek: number; roomId: string }) => ({ id: row.id, academicYearId: YEAR_ID, dayOfWeek: row.dayOfWeek, roomId: row.roomId, isParked: false, teacherId: TEACHER_ID, coTeacherId: null, startDate: null });

      it('says one walk once and with its day, also when both of its lessons change teacher', async () => {
        arrangeSites();
        const first = { ...before(), academicYearId: YEAR_ID, dayOfWeek: 1, isParked: false };
        const second = { ...edited('10:05', '11:05'), dayOfWeek: 1, isParked: false };
        // The same two subjects at the same times on Tuesday: another walk, told apart by its day.
        const third = { ...first, id: '00000000-aaaa-4aaa-8aaa-0000000000b1', dayOfWeek: 2 };
        const fourth = { ...second, id: '00000000-aaaa-4aaa-8aaa-0000000000b2', dayOfWeek: 2 };
        sameDay([first, second, third, fourth]);
        const basis = await rostersOfYear(tx as never, testUser(), YEAR_ID, { settledCurrent: true });

        const walks = await service.walksAfterTeacherChange(tx as never, basis, SCHOOL_ID, TEACHER_ID, [first, second, third, fourth].map(standing));

        const walk = { party: 'TEACHER', name: 'Anna Ek', from: 'Norra', to: 'Södra', minutes: 15, gap: 5, other: 'Svenska', time: '10:05–11:05' };
        expect(walks.map((found) => found.params)).toEqual([
          { ...walk, dayOfWeek: 1 },
          { ...walk, dayOfWeek: 2 },
        ]);
      });

      it('says nothing of the pupils’ walks, which stood before the change', async () => {
        arrangeSites();
        // Both lessons are the same class's, so its pupils walk the same way: that walk is not the new teacher's.
        const theirs = { ...before(), studentGroupId: GROUP_ID };
        const moving = { ...edited('10:05', '11:05'), teacherId: '00000000-aaaa-4aaa-8aaa-000000000009' };
        sameDay([theirs, moving]);
        const basis = await rostersOfYear(tx as never, testUser(), YEAR_ID, { settledCurrent: true });

        const walks = await service.walksAfterTeacherChange(tx as never, basis, SCHOOL_ID, TEACHER_ID, [standing(moving)]);

        expect(walks.map((found) => found.params.party)).toEqual(['TEACHER']);
      });

      it('says nothing when the gap holds the walk, the pair has no figure, or the edit moves no walk', async () => {
        arrangeUpdate(WITH_TRAVEL, { startTime: t('10:15'), endTime: t('11:15') });
        arrangeSites();
        sameDay([before(), edited('10:15', '11:15')]);
        await expect(
          service.update(LESSON_ID, { startTime: '10:15', endTime: '11:15' }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });

        arrangeUpdate(WITH_TRAVEL, { startTime: t('10:05'), endTime: t('11:05') });
        arrangeSites([]);
        await expect(
          service.update(LESSON_ID, { startTime: '10:05', endTime: '11:05' }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });

        // A school whose statement counts no figure asks nothing of the walks at all.
        arrangeUpdate({}, { startTime: t('10:05'), endTime: t('11:05') });
        arrangeSites();
        tx.siteTravelTime.findMany.mockClear();
        await expect(
          service.update(LESSON_ID, { startTime: '10:05', endTime: '11:05' }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
        expect(tx.siteTravelTime.findMany).not.toHaveBeenCalled();

        // A lock asks nothing of the walks: the day is not even read for them.
        arrangeUpdate({ ...WITH_TRAVEL, startTime: t('10:05'), endTime: t('11:05') }, { startTime: t('10:05'), endTime: t('11:05'), isLocked: true });
        arrangeSites();
        tx.siteTravelTime.findMany.mockClear();
        await expect(service.update(LESSON_ID, { isLocked: true }, testUser())).resolves.toMatchObject({ warnings: [] });
        expect(tx.siteTravelTime.findMany).not.toHaveBeenCalled();
      });
    });

    it('404s on an unknown lesson', async () => {
      tx.masterLesson.findUnique.mockResolvedValue(null);

      await expect(
        service.update(LESSON_ID, { dayOfWeek: 2 }, testUser()),
      ).rejects.toThrow(new NotFoundException('Master lesson not found.'));
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
    });

    it('moves the slot, propagates to future lessons in school wall-clock time, and reports the count', async () => {
      // Monday 10:00–11:00 → Wednesday 09:00–10:30. One materialized lesson
      // next Monday (2026-08-10) moves to Wednesday 2026-08-12; Stockholm is
      // UTC+2 in August, so 09:00 wall clock = 07:00Z.
      arrangeUpdate(
        {},
        { dayOfWeek: 3, startTime: t('09:00'), endTime: t('10:30') },
      );
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
      ]);
      const user = testUser();

      const dto: UpdateMasterLessonDto = {
        dayOfWeek: 3,
        startTime: '09:00',
        endTime: '10:30',
      };
      await expect(service.update(LESSON_ID, dto, user)).resolves.toEqual({
        id: LESSON_ID,
        academicYearId: YEAR_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        dayOfWeek: 3,
        startTime: '09:00',
        endTime: '10:30',
        roomId: ROOM_ID,
        teacherId: TEACHER_ID,
        coTeacherId: null,
        isLocked: false,
        isParked: false,
        // Untouched by a move: the lesson keeps the weeks it ran before.
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        extraGroupIds: [],
        studentIds: [],
        propagatedLessons: 1,
        // The lesson still runs every week, so nothing is stranded.
        removedCalendarLessons: 0,
        // Nothing was taken, so nothing was taken that carried a day's work.
        removedWithDayWork: 0,
        // The participants were not changed: no published lesson was given new ones.
        audienceLessons: 0,
        // Nobody new on the lesson, so nothing for the staffing policy to say.
        warnings: [],
        // Moved by hand, so the server locked it and says so (E4, beslut 2).
        lockedByMove: true,
      });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      // Only still-SCHEDULED, attendance-free lessons not yet begun are touched.
      expect(tx.calendarLesson.findMany).toHaveBeenCalledWith({
        where: {
          masterLessonId: LESSON_ID,
          status: 'SCHEDULED',
          startsAt: { gt: NOW },
          attendanceRecords: { none: {} },
        },
        select: { id: true, date: true, roomId: true, movedFromDate: true, movedFromStartsAt: true, movedFromEndsAt: true, movedFromRoomId: true },
      });
      expect(rowsWritten(tx)).toEqual({
        roomId: ROOM_ID,
        rows: [{ id: CAL_LESSON_ID, date: '2026-08-12', startsAt: '2026-08-12T07:00:00.000Z', endsAt: '2026-08-12T08:30:00.000Z' }],
      });
      // A plain move of an every-week lesson strands nothing.
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(
        SCHOOL_ID,
        { lessonIds: [LESSON_ID] },
      );
    });

    it('merges the patch onto the current slot and excludes itself from the scan', async () => {
      // Stored participants stay part of the conflict scan even when the
      // patch does not touch them.
      arrangeUpdate(
        { participants: [{ studentId: STUDENT_ID }] },
        { dayOfWeek: 4 },
      );

      await service.update(LESSON_ID, { dayOfWeek: 4 }, testUser());

      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { id: { in: [STUDENT_ID] } },
        select: { id: true, studentGroupId: true },
      });
      expect(tx.masterLesson.findMany).toHaveBeenCalledWith({
        where: {
          academicYearId: YEAR_ID,
          dayOfWeek: 4,
          isParked: false,
          id: { not: LESSON_ID },
        },
        select: expect.any(Object),
      });
      // Untouched fields are absent from the update payload.
      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        // Moved by hand, so locked (E4, beslut 2).
        data: { dayOfWeek: 4, isLocked: true },
        select: expect.any(Object),
      });
    });

    it('rejects a patch whose merged time range is inverted', async () => {
      arrangeUpdate();

      await expect(
        // Existing end is 11:00; the new start of 12:00 inverts the range.
        service.update(LESSON_ID, { startTime: '12:00' }, testUser()),
      ).rejects.toThrow(new BadRequestException('startTime must be before endTime.'));
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
    });

    // -----------------------------------------------------------------
    // The tray. A parked lesson occupies nothing; a lesson put back is a
    // placement like any other.
    // -----------------------------------------------------------------

    it('parks a lesson without asking whether its old slot is free', async () => {
      // The whole point of the tray: A leaves slot X while B is still there.
      // A conflict scan here would refuse the very move that makes a swap
      // possible, so none is run — not "run and ignored", none.
      arrangeUpdate();
      sameDay([otherLesson({ teacherId: TEACHER_ID })]);

      await service.update(LESSON_ID, { isParked: true }, testUser());

      expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
      expect(tx.masterLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ isParked: true }) }),
      );
    });

    it('checks a lesson being put back like any other placement', async () => {
      // Un-parking names a day and a time, and that slot may since have been
      // taken — by the lesson it was lifted out to make room for.
      arrangeUpdate({ isParked: true });
      sameDay([otherLesson({ teacherId: TEACHER_ID })]);

      await expect(
        service.update(LESSON_ID, { isParked: false, dayOfWeek: 1 }, testUser()),
      ).rejects.toThrow(ConflictException);
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
    });

    // The board's Lås upp, on a notice that is still up when the lesson has been set aside: the web sends `isParked: true` with it (W3). Without it the lesson
    // is judged at the place it remembers, and the clash rule is not eased (lesson-judge.ts).
    it('refuses an unlock of a lesson on the tray whose old time is taken, unless the request says it stays there', async () => {
      arrangeUpdate({ isParked: true, isLocked: true }, { isParked: true, isLocked: false });
      sameDay([otherLesson({ teacherId: TEACHER_ID })]);

      await expect(service.update(LESSON_ID, { isLocked: false }, testUser())).rejects.toThrow(ConflictException);
      expect(tx.masterLesson.update).not.toHaveBeenCalled();

      await service.update(LESSON_ID, { isLocked: false, isParked: true }, testUser());
      expect(tx.masterLesson.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isLocked: false, isParked: true }) }));
    });

    it("409s when the stored co-teacher clashes, without updating", async () => {
      arrangeUpdate({ coTeacherId: CO_TEACHER_ID });
      sameDay([
        otherLesson({ teacherId: CO_TEACHER_ID }),
      ]);

      await expect(
        service.update(LESSON_ID, { dayOfWeek: 2 }, testUser()),
      ).rejects.toThrow(ConflictException);
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
    });

    it('clears the room with an explicit null', async () => {
      arrangeUpdate({}, { roomId: null });

      await service.update(LESSON_ID, { roomId: null }, testUser());

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: { dayOfWeek: 1, roomId: null },
        select: expect.any(Object),
      });
    });

    describe('a lesson Generera wrote from a förläggning (Förlagda poster, MEDEL-2 of #293)', () => {
      const placed = { fromPlacement: true, isLocked: true, isGenerated: true };

      it.each([
        ['moved to another day', { dayOfWeek: 2 }],
        ['given another room', { roomId: '88888888-8888-4888-8888-888888888888' }],
        ['given another teacher', { teacherId: '77777777-7777-4777-8777-777777777777' }],
        ['narrowed to odd weeks', { recurrence: 'ODD_WEEKS' as const }],
        ['opened to another class', { extraGroupIds: ['66666666-6666-4666-8666-666666666666'] }],
      ])('is refused when %s, saying where it is changed, and nothing is written', async (_label, patch) => {
        arrangeUpdate(placed);

        const attempt = service.update(LESSON_ID, patch as never, testUser());

        await expect(attempt).rejects.toBeInstanceOf(ConflictException);
        await expect(attempt).rejects.toMatchObject({ response: expect.objectContaining({ code: LESSON_IS_PLACED }) });
        expect(tx.masterLesson.update).not.toHaveBeenCalled();
      });

      it('is unlocked, and a save that restates its window, without being handed to the school', async () => {
        arrangeUpdate(placed, { isLocked: false });

        // The dialog sends every field; nothing of it differs from the lesson.
        await service.update(LESSON_ID, { isLocked: false, recurrence: 'ALL_WEEKS', startDate: null, endDate: null } as never, testUser());

        const data = tx.masterLesson.update.mock.calls[0]![0].data as Record<string, unknown>;
        expect(data).toMatchObject({ isLocked: false });
        expect(data).not.toHaveProperty('isGenerated');
      });

      it('is a lesson like any other when it is not placed: the same window write hands it over', async () => {
        arrangeUpdate({ isGenerated: true }, {});

        await service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' } as never, testUser());

        expect(tx.masterLesson.update.mock.calls[0]![0].data).toMatchObject({ isGenerated: false });
      });
    });

    it('locks the lesson in place when isLocked is patched', async () => {
      arrangeUpdate({}, { isLocked: true });

      await service.update(LESSON_ID, { isLocked: true }, testUser());

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: { dayOfWeek: 1, isLocked: true },
        select: expect.any(Object),
      });
    });

    /*
     * The three below guard the seam between a generated lesson and the person
     * editing it. Regeneration keeps what the optimizer made and nobody has
     * touched; a generated lesson carries its requirement's window, so the
     * window alone cannot say who wrote it. Get this wrong in one direction and
     * an administrator's "kemi bara på våren" is deleted at the next
     * regeneration; get it wrong in the other and every nudge becomes an
     * invisible lock.
     */
    it.each([
      ['odd weeks', { recurrence: 'ODD_WEEKS' as const }, { recurrence: 'ODD_WEEKS' }],
      ['a period start', { startDate: '2027-01-11' }, { startDate: new Date('2027-01-11') }],
      ['a period end', { endDate: '2027-06-11' }, { endDate: new Date('2027-06-11') }],
    ])(
      'takes the lesson away from the machine when a human writes %s',
      async (_label, patch, written) => {
        arrangeUpdate({ isGenerated: true });

        await service.update(LESSON_ID, patch, testUser());

        expect(tx.masterLesson.update).toHaveBeenCalledWith({
          where: { id: LESSON_ID },
          data: { dayOfWeek: 1, ...written, isLocked: true, isGenerated: false },
          select: expect.any(Object),
        });
      },
    );

    it('clears a window without leaving the lesson to be regenerated over', async () => {
      arrangeUpdate({ isGenerated: true, recurrence: 'ODD_WEEKS' });

      await service.update(LESSON_ID, { recurrence: 'ALL_WEEKS' }, testUser());

      // Writing ALL_WEEKS is still writing the window, so the handover stands.
      // The lesson stops alternating and stays the administrator's — the
      // alternative is that undoing an edit quietly re-arms the delete.
      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: { dayOfWeek: 1, recurrence: 'ALL_WEEKS', isLocked: true, isGenerated: false },
        select: expect.any(Object),
      });
    });

    it('asks the class\u2019s break of a change of the weeks alone, as of a lock where it stands, and of nothing for a lesson on the tray (g568b L-7, E7a lunchdomaren och datum)', async () => {
      const judged = jest.spyOn(judgeModule, 'judgeLessons');
      try {
        arrangeUpdate({ isGenerated: true });
        await service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser());
        expect(judged).toHaveBeenCalledTimes(1);
        expect((judged.mock.calls[0]![3] as readonly { locks?: boolean }[])[0]!.locks).toBe(true);
        judged.mockClear();
        arrangeUpdate({ isGenerated: true, isParked: true });
        await service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser());
        for (const call of judged.mock.calls) expect((call[3] as readonly { locks?: boolean }[])[0]!.locks).toBeUndefined();
      } finally {
        judged.mockRestore();
      }
    });

    it('says the judge’s lunch warning with the lesson it moved, and asks the judge as of a proposal only when it is told to (L1)', async () => {
      const judged = judgeThatWarns();
      try {
        arrangeUpdate({ isGenerated: true });
        const saved = await service.update(LESSON_ID, { dayOfWeek: 3 }, testUser());
        expect(saved.warnings).toContainEqual({ code: 'LUNCH_BREAK_TAKEN', params: BREAK_TAKEN });
        expect(judged.mock.calls.map((call) => call[4])).toEqual([{ forWrite: true }]);
        judged.mockClear();
        arrangeUpdate({ isGenerated: true });
        await service.update(LESSON_ID, { dayOfWeek: 3 }, testUser(), undefined, undefined, { proposal: true });
        expect(judged.mock.calls.map((call) => call[4])).toEqual([{ forWrite: true, proposal: true }]);
      } finally {
        judged.mockRestore();
      }
    });

    it('leaves ownership where it is when the patch only moves the lesson', async () => {
      arrangeUpdate({ isGenerated: true });

      await service.update(LESSON_ID, { dayOfWeek: 3 }, testUser());

      // A moved time is something the solver can express and simply decided
      // otherwise about, so pinning it stays the lock's job — visible on the
      // lesson, rather than a side effect of having touched it.
      const { data } = tx.masterLesson.update.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(data).not.toHaveProperty('isGenerated');
    });

    it('replaces the extra groups, dropping the primary group and scoping rows to the school', async () => {
      arrangeUpdate(
        {},
        { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] },
      );

      await service.update(
        LESSON_ID,
        { extraGroupIds: [GROUP_ID, EXTRA_GROUP_ID] },
        testUser(),
      );

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: {
          dayOfWeek: 1,
          extraGroups: {
            deleteMany: {},
            create: [{ studentGroupId: EXTRA_GROUP_ID }],
          },
        },
        select: expect.any(Object),
      });
    });

    it('replaces the extra groups, deduplicated', async () => {
      // Same unique constraint as on create: a duplicate would fail the
      // nested create with the same 409, and only after deleteMany had run in
      // the same transaction.
      arrangeUpdate(
        {},
        { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] },
      );

      await service.update(
        LESSON_ID,
        { extraGroupIds: [EXTRA_GROUP_ID, EXTRA_GROUP_ID] },
        testUser(),
      );

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: {
          dayOfWeek: 1,
          extraGroups: {
            deleteMany: {},
            create: [{ studentGroupId: EXTRA_GROUP_ID }],
          },
        },
        select: expect.any(Object),
      });
    });

    it('replaces the participants, deduplicated', async () => {
      arrangeUpdate({}, { participants: [{ studentId: STUDENT_ID }] });

      await service.update(
        LESSON_ID,
        { studentIds: [STUDENT_ID, STUDENT_ID] },
        testUser(),
      );

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: {
          dayOfWeek: 1,
          participants: {
            deleteMany: {},
            create: [{ studentId: STUDENT_ID }],
          },
        },
        select: expect.any(Object),
      });
    });

    // ISO weeks for the dates below: 2026-08-10 is week 33 (odd),
    // 2026-08-17 week 34 (even), 2026-08-24 week 35 (odd).
    it('says how many of the rows it dropped carried what the school had put on the day (Direkt): the answer\'s removedWithDayWork', async () => {
      arrangeUpdate({}, { recurrence: 'ODD_WEEKS' });
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
        { id: OTHER_CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z') },
      ]);
      const earlier = tx.$queryRaw.getMockImplementation();
      tx.$queryRaw.mockImplementation(async (...args: unknown[]) => {
        const text = (((args[0] as { strings?: readonly string[] }).strings) ?? []).join('?');
        // The even week's row carries a vikarie and a note: it goes, and the edit says it carried them.
        if (/AS "roomChanged"/.test(text)) {
          return [{ id: OTHER_CAL_LESSON_ID, date: '2026-08-17', substitute: true, roomChanged: false, note: true, lessonLog: false }];
        }
        return earlier ? earlier(...args) : [];
      });

      await expect(service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser())).resolves.toMatchObject({
        propagatedLessons: 1,
        removedCalendarLessons: 1,
        removedWithDayWork: 1,
      });
    });

    it('drops the calendar lessons the narrowed recurrence no longer covers', async () => {
      arrangeUpdate({}, { recurrence: 'ODD_WEEKS' });
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
        { id: OTHER_CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z') },
      ]);

      await expect(
        service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser()),
      ).resolves.toMatchObject({
        propagatedLessons: 1,
        removedCalendarLessons: 1,
        removedWithDayWork: 0,
      });

      // The odd week survives untouched; the even week is unreachable by any
      // later publish, so it is deleted rather than left behind.
      expect(rowsWritten(tx)).toEqual({
        roomId: ROOM_ID,
        rows: [{ id: CAL_LESSON_ID, date: '2026-08-10', startsAt: '2026-08-10T08:00:00.000Z', endsAt: '2026-08-10T09:00:00.000Z' }],
      });
      expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [OTHER_CAL_LESSON_ID] } },
      });
    });

    it('never moves a row into the past: a Thursday lesson moved to Monday on a Thursday drops this week’s row', async () => {
      // Thursday 2026-08-06 09:00 in Stockholm. This week's row is today's
      // 10:00, not begun, so it is reconcilable — and the shift of −3 days
      // would land it on Monday the 3rd, a day already lived, as a SCHEDULED
      // lesson with its teacher that nobody held. It is removed instead;
      // next week's row moves as before.
      jest.setSystemTime(new Date('2026-08-06T07:00:00.000Z'));
      arrangeUpdate({ dayOfWeek: 4 }, { dayOfWeek: 1 });
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-06T00:00:00.000Z') },
        { id: OTHER_CAL_LESSON_ID, date: new Date('2026-08-13T00:00:00.000Z') },
      ]);

      await expect(
        service.update(LESSON_ID, { dayOfWeek: 1 }, testUser()),
      ).resolves.toMatchObject({
        dayOfWeek: 1,
        propagatedLessons: 1,
        removedCalendarLessons: 1,
      });

      expect(rowsWritten(tx)).toEqual({
        roomId: ROOM_ID,
        rows: [{ id: OTHER_CAL_LESSON_ID, date: '2026-08-10', startsAt: '2026-08-10T08:00:00.000Z', endsAt: '2026-08-10T09:00:00.000Z' }],
      });
      expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [CAL_LESSON_ID] } },
      });
    });

    it('never moves a row into the past within the day: a 13:00 lesson moved to 08:00 at ten drops today’s row', async () => {
      // Thursday 2026-08-06 10:00 in Stockholm. Today's 13:00 row has not
      // begun, so it is reconcilable; moved to 08:00 it would stand on the
      // same date — a day check lets it through — but end at 09:00, an hour
      // before now, SCHEDULED with its teacher: held by nobody, counted as
      // genomförd by the timplan. It is removed; next week's row moves.
      jest.setSystemTime(new Date('2026-08-06T08:00:00.000Z'));
      arrangeUpdate(
        { dayOfWeek: 4, startTime: t('13:00'), endTime: t('14:00') },
        { dayOfWeek: 4, startTime: t('08:00'), endTime: t('09:00') },
      );
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-06T00:00:00.000Z') },
        { id: OTHER_CAL_LESSON_ID, date: new Date('2026-08-13T00:00:00.000Z') },
      ]);

      await expect(
        service.update(LESSON_ID, { startTime: '08:00', endTime: '09:00' }, testUser()),
      ).resolves.toMatchObject({
        propagatedLessons: 1,
        removedCalendarLessons: 1,
      });

      expect(rowsWritten(tx)).toEqual({
        roomId: ROOM_ID,
        rows: [{ id: OTHER_CAL_LESSON_ID, date: '2026-08-13', startsAt: '2026-08-13T06:00:00.000Z', endsAt: '2026-08-13T07:00:00.000Z' }],
      });
      expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [CAL_LESSON_ID] } },
      });
    });

    it('asks for the rows by the instant they begin, so a lesson held this morning or the school’s yesterday is never reached', async () => {
      // 00:30 on Friday 2026-08-07 in Stockholm is still Thursday in UTC. A
      // day-grained read asked from Thursday the 6th and returned Thursday's
      // held lessons; a read by the instant asks for lessons beginning after
      // now, whatever the clock's day.
      jest.setSystemTime(new Date('2026-08-06T22:30:00.000Z'));
      arrangeUpdate({ dayOfWeek: 4 }, { dayOfWeek: 5 });
      tx.calendarLesson.findMany.mockResolvedValue([]);

      await service.update(LESSON_ID, { dayOfWeek: 5 }, testUser());

      expect(tx.calendarLesson.findMany).toHaveBeenCalledWith({
        where: {
          masterLessonId: LESSON_ID,
          status: 'SCHEDULED',
          startsAt: { gt: new Date('2026-08-06T22:30:00.000Z') },
          attendanceRecords: { none: {} },
        },
        select: { id: true, date: true, roomId: true, movedFromDate: true, movedFromStartsAt: true, movedFromEndsAt: true, movedFromRoomId: true },
      });
    });

    it('drops calendar lessons left outside a term end pulled forward', async () => {
      // The window itself is narrowed, without the slot moving at all:
      // 2026-08-10 stays inside, 2026-09-14 falls past the new end date.
      arrangeUpdate({}, { endDate: new Date('2026-09-07T00:00:00.000Z') });
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
        { id: OTHER_CAL_LESSON_ID, date: new Date('2026-09-14T00:00:00.000Z') },
      ]);

      await expect(
        service.update(LESSON_ID, { endDate: '2026-09-07' }, testUser()),
      ).resolves.toMatchObject({
        endDate: '2026-09-07',
        propagatedLessons: 1,
        removedCalendarLessons: 1,
      });

      // The DATE column holds midnight UTC, so the day is never shifted by a
      // timezone on the way in. `isGenerated` rides along because writing a
      // window hands the lesson to whoever wrote it.
      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: {
          dayOfWeek: 1,
          endDate: new Date('2026-09-07T00:00:00.000Z'),
          isLocked: true,
          isGenerated: false,
        },
        select: expect.any(Object),
      });
      expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [OTHER_CAL_LESSON_ID] } },
      });
    });

    it("drops calendar lessons a weekday move carries past the template's end date", async () => {
      // A half-term lesson, Mondays 2026-08-31 to 2026-09-16, moved to
      // Fridays: 08-31 lands on 09-04 and stays, 09-14 lands on 09-18 and
      // falls outside the template's own window.
      const startDate = new Date('2026-08-31T00:00:00.000Z');
      const endDate = new Date('2026-09-16T00:00:00.000Z');
      arrangeUpdate(
        { startDate, endDate },
        { dayOfWeek: 5, startDate, endDate },
      );
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-31T00:00:00.000Z') },
        { id: OTHER_CAL_LESSON_ID, date: new Date('2026-09-14T00:00:00.000Z') },
      ]);

      await expect(
        service.update(LESSON_ID, { dayOfWeek: 5 }, testUser()),
      ).resolves.toMatchObject({
        propagatedLessons: 1,
        removedCalendarLessons: 1,
      });

      expect(rowsWritten(tx).rows).toEqual([expect.objectContaining({ id: CAL_LESSON_ID, date: '2026-09-04' })]);
      expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [OTHER_CAL_LESSON_ID] } },
      });
    });

    it('notifies the affected classes when the change only removed lessons', async () => {
      // 2026-08-17 is week 34, so an ODD_WEEKS lesson loses it and moves
      // nothing at all — the class still has to hear that it is gone.
      arrangeUpdate({}, { recurrence: 'ODD_WEEKS' });
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z') },
      ]);
      tx.subject.findUnique.mockResolvedValue({ name: 'Mathematics' });
      notifications.recipientsForLessons.mockResolvedValue([STUDENT_ID]);

      await expect(
        service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser()),
      ).resolves.toMatchObject({
        propagatedLessons: 0,
        removedCalendarLessons: 1,
      });

      expect(statementsLike(tx, /UPDATE "CalendarLessons" c/)).toEqual([]);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          userIds: [STUDENT_ID],
          type: 'SCHEDULE_CHANGED',
        }),
      );
    });

    it('tells the lesson’s teachers too, and says who made the change', async () => {
      const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
      arrangeUpdate({}, { recurrence: 'ODD_WEEKS' });
      tx.calendarLesson.findMany.mockResolvedValue([{ id: CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z') }]);
      tx.subject.findUnique.mockResolvedValue({ name: 'Mathematics' });

      await service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser());

      expect(teachers).toHaveBeenCalledWith(tx, notifications, {
        schoolId: SCHOOL_ID,
        actorId: testUser().userId,
        changes: [expect.objectContaining({ lessonId: LESSON_ID, subjectId: SUBJECT_ID })],
      });
      teachers.mockRestore();
    });

    it('hands the teachers to a caller that tells them with its own lessons, and tells the families as ever', async () => {
      const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
      arrangeUpdate({}, { recurrence: 'ODD_WEEKS' });
      tx.calendarLesson.findMany.mockResolvedValue([{ id: CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z') }]);
      tx.subject.findUnique.mockResolvedValue({ name: 'Mathematics' });
      notifications.recipientsForLessons.mockResolvedValue([STUDENT_ID]);
      const taughtByCaller: teacherNotices.TaughtChange[] = [];

      await service.updateIn(tx as never, LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser(), undefined, { taughtByCaller });

      expect(teachers).not.toHaveBeenCalled();
      expect(taughtByCaller).toEqual([expect.objectContaining({ lessonId: LESSON_ID, subjectId: SUBJECT_ID })]);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ userIds: [STUDENT_ID] }));
      teachers.mockRestore();
    });

    it('tellOnce tells the families and then the teachers before and after, once for all the lessons it is handed', async () => {
      const teachers = jest.spyOn(teacherNotices, 'tellTeachers').mockResolvedValue(undefined);
      notifications.recipientsPerLesson.mockResolvedValue([[]]);
      tx.subject.findMany.mockResolvedValue([]);
      const after = { id: 'm1', subjectId: 'sub', studentGroupId: 'grp', extraGroupIds: [], studentIds: [], teacherId: 'new', coTeacherId: null, dayOfWeek: 2, startTime: '08:00', endTime: '09:00' };

      await service.tellOnce(tx as never, SCHOOL_ID, [{ ...after, taughtBefore: ['old', null] } as never], 'me');

      expect(teachers).toHaveBeenCalledWith(tx, notifications, {
        schoolId: SCHOOL_ID,
        actorId: 'me',
        changes: [{ lessonId: 'm1', teacherIds: ['old', null, 'new', null], subjectId: 'sub', dayOfWeek: 2, startTime: '08:00', endTime: '09:00' }],
      });
      teachers.mockRestore();
    });

    it('leaves the LEAD teacher of a dropped lesson alone', async () => {
      // The row is about to be deleted; rewriting its teacher first would be
      // work on a lesson that no longer exists.
      arrangeUpdate(
        {},
        { recurrence: 'ODD_WEEKS', teacherId: NEW_TEACHER_ID },
      );
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z') },
      ]);

      await service.update(
        LESSON_ID,
        { recurrence: 'ODD_WEEKS', teacherId: NEW_TEACHER_ID },
        testUser(),
      );

      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
      expect(tx.calendarLessonTeacher.create).not.toHaveBeenCalled();
    });

    describe('P5: frågan före en ändring i Direkt som når familjer', () => {
      /**
       * What the two raw statements of a grundschema write answer: the school's mode (the writer's first statement) and, for the question,
       * app.direct_reach_facts: nothing when no publication of the year still holds, else the one that does and whether the school has answered.
       */
      const school = (mode: 'DIRECT' | 'DRAFT', facts: { answered: boolean } | null) => {
        tx.$queryRaw.mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) => {
          const text = query.sql ?? query.strings?.join('?') ?? '';
          if (/direct_reach_facts/.test(text)) {
            return facts
              ? [
                  {
                    publishedAt: new Date('2026-08-01T10:00:00Z'),
                    validFrom: new Date('2026-08-01T00:00:00Z'),
                    validTo: new Date('2027-06-11T00:00:00Z'),
                    acknowledgedAt: facts.answered ? new Date('2026-08-02T10:00:00Z') : null,
                    answered: facts.answered,
                  },
                ]
              : [];
          }
          return [{ mode }];
        });
      };
      const moveWithOneCalendarLesson = () => {
        arrangeUpdate({}, { dayOfWeek: 3, startTime: t('09:00'), endTime: t('10:30') });
        tx.calendarLesson.findMany.mockResolvedValue([{ id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') }]);
        return service.update(LESSON_ID, { dayOfWeek: 3, startTime: '09:00', endTime: '10:30' }, testUser());
      };

      it('refuses with DIRECT_REACH_UNANSWERED a move that reached published lessons before the school has answered, and the whole edit goes with it', async () => {
        school('DIRECT', { answered: false });
        const attempt = moveWithOneCalendarLesson();
        await expect(attempt).rejects.toBeInstanceOf(ConflictException);
        await expect(attempt).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'DIRECT_REACH_UNANSWERED',
            params: { validFrom: '2026-08-01', validTo: '2027-06-11' },
          }),
        });
        // It is a throw inside the transaction: the rows the move wrote are rolled back with it. Nothing is announced or sent either.
        expect(notifications.notifyUsers).not.toHaveBeenCalled();
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
      });

      it('lets the same move through once the school has answered, and tells the class as it always did', async () => {
        school('DIRECT', { answered: true });
        await expect(moveWithOneCalendarLesson()).resolves.toMatchObject({ propagatedLessons: 1 });
        expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      });

      it('asks nothing of a move that reached no published lesson: no publication holds, or the move left the calendar alone', async () => {
        // No publication of the year that still holds: no family to reach.
        school('DIRECT', null);
        await expect(moveWithOneCalendarLesson()).resolves.toMatchObject({ propagatedLessons: 1 });
        // The question is about what was reached: a move that moved no calendar lesson asks nothing, answered or not.
        school('DIRECT', { answered: false });
        arrangeUpdate({}, { dayOfWeek: 3 });
        tx.calendarLesson.findMany.mockResolvedValue([]);
        await expect(service.update(LESSON_ID, { dayOfWeek: 3 }, testUser())).resolves.toMatchObject({ propagatedLessons: 0 });
        // propagate: false keeps the calendar where it was, and so asks nothing.
        arrangeUpdate({}, { dayOfWeek: 3 });
        tx.calendarLesson.findMany.mockResolvedValue([{ id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') }]);
        await expect(service.update(LESSON_ID, { dayOfWeek: 3, propagate: false }, testUser())).resolves.toMatchObject({ propagatedLessons: 0 });
      });

      it('asks of an edit that only took published lessons out of the calendar: what was removed is reached too, and the notice goes for it', async () => {
        // A narrowed recurrence: the only published lesson is in an even week, which the odd weeks no longer cover. Nothing moved, one lesson went.
        arrangeUpdate({}, { recurrence: 'ODD_WEEKS' });
        tx.calendarLesson.findMany.mockResolvedValue([{ id: OTHER_CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z') }]);
        school('DIRECT', { answered: false });
        const attempt = service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser());
        await expect(attempt).rejects.toMatchObject({ response: expect.objectContaining({ code: 'DIRECT_REACH_UNANSWERED' }) });
        expect(notifications.notifyUsers).not.toHaveBeenCalled();

        arrangeUpdate({}, { recurrence: 'ODD_WEEKS' });
        tx.calendarLesson.findMany.mockResolvedValue([{ id: OTHER_CAL_LESSON_ID, date: new Date('2026-08-17T00:00:00.000Z') }]);
        school('DIRECT', { answered: true });
        await expect(service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser())).resolves.toMatchObject({
          propagatedLessons: 0,
          removedCalendarLessons: 1,
        });
        expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      });

      it('asks nothing in DRAFT: an edit there is a draft and reaches nobody', async () => {
        school('DRAFT', { answered: false });
        await expect(moveWithOneCalendarLesson()).resolves.toMatchObject({ propagatedLessons: 0 });
        expect(tx.$queryRaw.mock.calls.some((call) => /direct_reach_facts/.test((call[0] as { sql?: string }).sql ?? ''))).toBe(false);
      });
    });

    it('skips propagation entirely when propagate is false', async () => {
      arrangeUpdate({}, { dayOfWeek: 5 });

      await expect(
        service.update(
          LESSON_ID,
          { dayOfWeek: 5, propagate: false },
          testUser(),
        ),
      ).resolves.toMatchObject({
        propagatedLessons: 0,
        removedCalendarLessons: 0,
      });
      expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('re-assigns the LEAD teacher on propagated lessons when the teacher changes', async () => {
      arrangeUpdate({}, { teacherId: NEW_TEACHER_ID });
      (tx as unknown as { $executeRaw: jest.Mock }).$executeRaw = jest.fn().mockResolvedValue(1);
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
      ]);

      await service.update(
        LESSON_ID,
        { teacherId: NEW_TEACHER_ID },
        testUser(),
      );

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: { dayOfWeek: 1, teacherId: NEW_TEACHER_ID },
        select: expect.any(Object),
      });
      // The old LEAD goes in one statement for all the rows, and the new LEAD is written for them in one guarded INSERT: unless the lesson has a vikarie or the new
      // teacher is already on it (staffing Fas 3, C5b).
      expect(leadsWritten(tx)).toEqual({ deleted: [CAL_LESSON_ID], written: [CAL_LESSON_ID] });
      const [removal, insert] = statementsLike(tx, /CalendarLessonTeachers/);
      expect(textOf(removal!)).toContain(`"role" = 'LEAD'`);
      expect(textOf(insert!)).toContain('INSERT INTO "CalendarLessonTeachers"');
      expect(textOf(insert!)).toContain(`x."role" = 'SUBSTITUTE' OR x."teacherId" =`);
      expect(insert!.values).toEqual([SCHOOL_ID, NEW_TEACHER_ID, [CAL_LESSON_ID], NEW_TEACHER_ID]);
      expect(tx.calendarLessonTeacher.create).not.toHaveBeenCalled();
    });

    /*
     * Re-teachering a lesson asks the staffing policy's behörighet question —
     * only that one: the load report is computed from the timplan, so a lesson
     * has no load to be over — of the lesson's own attendance over the läsår.
     */
    describe('ämnesfördelning', () => {
      it('moving a lesson next to another under "not on consecutive days" saves and warns', async () => {
        arrangeUpdate({}, { dayOfWeek: 2 });
        arrangeDistribution({ subject: { minDaysBetween: 2 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 3 },
          { id: LESSON_ID, dayOfWeek: 2 },
        ]);

        const updated = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());

        expect(tx.masterLesson.update).toHaveBeenCalled();
        expect(updated.warnings).toEqual([
          {
            code: 'DISTRIBUTION_DAYS_TOO_CLOSE',
            params: { requirement: 'Idrott för 7A', firstDay: 2, secondDay: 3, minDaysBetween: 2 },
          },
        ]);
      });

      it('a class the edit gives the lesson is asked its post, and no other class is when the week did not move (samläsning)', async () => {
        arrangeUpdate({}, { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] });
        const postRead = arrangeDistribution({ subject: {} }, []);
        postRead.mockImplementation(((strings: unknown, ...values: unknown[]) => {
          // The lists are read again under the lesson's row lock before they are written (audienceUnderLock).
          const text = ((strings as { strings?: readonly string[] }).strings ?? []).join('?');
          if (/FOR NO KEY UPDATE OF m/.test(text)) return Promise.resolve([{ id: LESSON_ID }]);
          if (/"MasterLessonGroups" g WHERE g\."masterLessonId"/.test(text)) return Promise.resolve([{ groupIds: [], studentIds: [] }]);
          return Promise.resolve(
            isPostRead(strings) && values[1] === EXTRA_GROUP_ID
              ? [{ ownDistribution: false, maxLessonsPerDay: null, minDaysBetween: null, subjectMaxLessonsPerDay: 1, subjectMinDaysBetween: null, subjectName: 'Idrott', groupName: '7B' }]
              : [],
          );
        }) as never);
        const clashScan = tx.masterLesson.findMany.getMockImplementation()!;
        tx.masterLesson.findMany.mockImplementation((query: Query = {}) =>
          query.where && 'subjectId' in query.where
            ? Promise.resolve([LESSON_ID, 'own-7b'].map((id) => ({ id, dayOfWeek: 1, recurrence: 'ALL_WEEKS', startDate: null, endDate: null })))
            : clashScan(query),
        );

        const updated = await service.update(LESSON_ID, { extraGroupIds: [EXTRA_GROUP_ID] }, testUser());

        expect(updated.warnings).toEqual([{ code: 'DISTRIBUTION_TOO_MANY_ON_DAY', params: { requirement: 'Idrott för 7B', day: 1, count: 2, maxPerDay: 1 } }]);
        expect(postRead.mock.calls.filter(([strings]) => isPostRead(strings)).map((call) => call[2])).toEqual([EXTRA_GROUP_ID]);
      });

      it('an odd-week lesson moved to Monday is not told the even weeks’ Monday and Tuesday', async () => {
        // Under "not on consecutive days" the even weeks were over before the
        // edit; the lesson runs only in odd weeks, which hold no Tuesday.
        arrangeUpdate({ dayOfWeek: 4, recurrence: 'ODD_WEEKS' }, { dayOfWeek: 1, recurrence: 'ODD_WEEKS' });
        const postRead = arrangeDistribution({ subject: { minDaysBetween: 2 } }, [
          { id: LESSON_ID, dayOfWeek: 1, recurrence: 'ODD_WEEKS' },
          { id: 'monday', dayOfWeek: 1 },
          { id: 'even-tuesday', dayOfWeek: 2, recurrence: 'EVEN_WEEKS' },
        ]);

        await expect(service.update(LESSON_ID, { dayOfWeek: 1 }, testUser())).resolves.toMatchObject({
          warnings: [],
        });
        // Asked, and answered from the odd weeks.
        expect(postRead.mock.calls.filter(([strings]) => isPostRead(strings))).toHaveLength(1);
      });

      it('moved to an even week, it is', async () => {
        arrangeUpdate({ recurrence: 'ODD_WEEKS' }, { dayOfWeek: 1, recurrence: 'EVEN_WEEKS' });
        arrangeDistribution({ subject: { minDaysBetween: 2 } }, [
          { id: LESSON_ID, dayOfWeek: 1, recurrence: 'EVEN_WEEKS' },
          { id: 'monday', dayOfWeek: 1 },
          { id: 'even-tuesday', dayOfWeek: 2, recurrence: 'EVEN_WEEKS' },
        ]);

        const updated = await service.update(LESSON_ID, { recurrence: 'EVEN_WEEKS' }, testUser());

        expect(updated.warnings).toEqual([
          {
            code: 'DISTRIBUTION_DAYS_TOO_CLOSE',
            params: { requirement: 'Idrott för 7A', firstDay: 1, secondDay: 2, minDaysBetween: 2 },
          },
        ]);
      });

      it('a lesson set aside on the tray breaks nothing, and nothing is read for it', async () => {
        arrangeUpdate({}, { isParked: true });
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 1 },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);

        await expect(
          service.update(LESSON_ID, { isParked: true }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
        expect(tx.masterLesson.findMany).not.toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ subjectId: SUBJECT_ID }) }),
        );
      });

      it('a lesson set aside while moved to another day breaks nothing either', async () => {
        // The day changed, so the week is asked about — and a lesson on the
        // tray occupies nothing, so it is no part of any breach.
        arrangeUpdate({}, { dayOfWeek: 2, isParked: true });
        const postRead = arrangeDistribution({ subject: { minDaysBetween: 2 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 3 },
          { id: LESSON_ID, dayOfWeek: 2, isParked: true },
        ]);

        await expect(
          service.update(LESSON_ID, { dayOfWeek: 2, isParked: true }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
        // Answered before any read: the tray is no place in the week.
        expect(postRead.mock.calls.filter(([strings]) => isPostRead(strings))).toHaveLength(0);
      });

      it('a lesson nudged within its own day is not asked about the week', async () => {
        // Monday stays Monday, so no day can have gained a lesson: the edit
        // cannot break a rule the week did not already break.
        arrangeUpdate({}, { startTime: t('13:00'), endTime: t('14:00') });
        const postRead = arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 1 },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);

        await expect(
          service.update(LESSON_ID, { startTime: '13:00', endTime: '14:00' }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
        expect(postRead.mock.calls.filter(([strings]) => isPostRead(strings))).toHaveLength(0);
      });

      it('a save that only restates the weeks the lesson has is not asked about the week either: the dialog sends them on every save (g511 L-7)', async () => {
        arrangeUpdate({}, { roomId: ROOM_ID });
        const postRead = arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 1 },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);

        await expect(
          service.update(LESSON_ID, { roomId: ROOM_ID, recurrence: 'ALL_WEEKS', startDate: null, endDate: null }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
        expect(postRead.mock.calls.filter(([strings]) => isPostRead(strings))).toHaveLength(0);
      });

      it('counts a förläggning that no lesson stands for, as the board does', async () => {
        arrangeUpdate({ isParked: true }, { isParked: false });
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [{ id: LESSON_ID, dayOfWeek: 1 }]);
        arrangePlacements([placementRow()]);

        const updated = await service.update(LESSON_ID, { isParked: false }, testUser());

        expect(updated.warnings).toEqual([
          { code: 'DISTRIBUTION_TOO_MANY_ON_DAY', params: { requirement: 'Idrott för 7A', day: 1, count: 2, maxPerDay: 1 } },
        ]);
      });

      it.each([
        ['written from it, the row is that lesson and no second one', [writtenRow()], []],
        ['handed over, it is a lesson of its own beside the row', [], [{ code: 'DISTRIBUTION_TOO_MANY_ON_DAY', params: { requirement: 'Idrott för 7A', day: 1, count: 3, maxPerDay: 2 } }]],
      ])('a lesson at the förläggning’s own hours: %s', async (_, written, warnings) => {
        arrangeUpdate({ isParked: true }, { isParked: false });
        arrangeDistribution({ subject: { maxLessonsPerDay: 2 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 1, startTime: t('13:00'), endTime: t('14:00') },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);
        arrangePlacements([placementRow(), ...written]);

        await expect(service.update(LESSON_ID, { isParked: false }, testUser())).resolves.toMatchObject({ warnings });
      });

      it('a lesson left behind by a förläggning that was moved after it was written is not counted beside it', async () => {
        arrangeUpdate({ isParked: true }, { isParked: false });
        arrangeDistribution({ subject: { maxLessonsPerDay: 2 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 1, startTime: t('08:00'), endTime: t('09:00') },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);
        // Written at 08.00, and the förläggning moved to 13.00 since: Monday holds the row and the lesson put back, two.
        arrangePlacements([placementRow(), writtenRow({ startTime: t('08:00'), endTime: t('09:00') })]);

        await expect(service.update(LESSON_ID, { isParked: false }, testUser())).resolves.toMatchObject({ warnings: [] });
      });

      it('a lesson of the even weeks does not stand for a förläggning of the odd ones', async () => {
        arrangeUpdate({ isParked: true }, { isParked: false });
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 1, startTime: t('13:00'), endTime: t('14:00'), recurrence: 'EVEN_WEEKS' },
          { id: LESSON_ID, dayOfWeek: 1, recurrence: 'ODD_WEEKS' },
        ]);
        arrangePlacements([placementRow({ recurrence: 'ODD_WEEKS' })]);

        await expect(service.update(LESSON_ID, { isParked: false }, testUser())).resolves.toMatchObject({
          warnings: [{ code: 'DISTRIBUTION_TOO_MANY_ON_DAY', params: { count: 2 } }],
        });
      });

      it('counts no förläggning of another class or another subject', async () => {
        arrangeUpdate({ isParked: true }, { isParked: false });
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [{ id: LESSON_ID, dayOfWeek: 1 }]);
        arrangePlacements([placementRow({ studentGroupId: EXTRA_GROUP_ID }), placementRow({ id: 'p2', subjectId: OTHER_SUBJECT_ID })]);

        await expect(service.update(LESSON_ID, { isParked: false }, testUser())).resolves.toMatchObject({ warnings: [] });
      });

      it('a lesson put back from the tray onto a full Monday warns', async () => {
        arrangeUpdate({ isParked: true }, { isParked: false });
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [
          { id: OTHER_LESSON_ID, dayOfWeek: 1 },
          { id: LESSON_ID, dayOfWeek: 1 },
        ]);

        const updated = await service.update(LESSON_ID, { isParked: false }, testUser());

        expect(updated.warnings).toEqual([
          {
            code: 'DISTRIBUTION_TOO_MANY_ON_DAY',
            params: { requirement: 'Idrott för 7A', day: 1, count: 2, maxPerDay: 1 },
          },
        ]);
      });
    });

    describe('delade lektioner', () => {
      const SHARING = {
        school: {
          id: SCHOOL_ID,
          timezone: 'Europe/Stockholm',
          _count: { academicYears: 1, teachingRequirementShares: 1 },
        },
      };
      const shareWarnings = (warnings: Array<{ code: string }>) =>
        warnings.filter((warning) => warning.code === 'SHARE_LESSONS_DIFFER');

      it('a lesson given to Bo tells both: his two of one, and the lesson’s previous teacher’s one of two', async () => {
        arrangeUpdate(SHARING, { teacherId: SHARE_TEACHER });
        arrangeShared([
          { id: LESSON_ID, teacherId: SHARE_TEACHER },
          { id: 'a2', teacherId: TEACHER_ID, dayOfWeek: 3 },
          { id: 'b1', teacherId: SHARE_TEACHER, dayOfWeek: 5 },
        ]);

        const updated = await service.update(LESSON_ID, { teacherId: SHARE_TEACHER }, testUser());

        expect(tx.masterLesson.update).toHaveBeenCalled();
        expect(shareWarnings(updated.warnings)).toEqual([
          {
            code: 'SHARE_LESSONS_DIFFER',
            params: { requirement: 'Idrott för 7A', role: 'LESSON', lessons: 2, share: 1 },
          },
          {
            code: 'SHARE_LESSONS_DIFFER',
            params: { requirement: 'Idrott för 7A', role: 'PREVIOUS', lessons: 1, share: 2 },
          },
        ]);
      });

      it('a lesson moved to another day keeps its teacher and its weeks, and says nothing', async () => {
        arrangeUpdate(SHARING, { dayOfWeek: 2 });
        arrangeShared([
          { id: LESSON_ID, teacherId: TEACHER_ID, dayOfWeek: 2 },
          { id: 'a2', teacherId: TEACHER_ID, dayOfWeek: 3 },
          { id: 'b1', teacherId: SHARE_TEACHER, dayOfWeek: 5 },
        ]);

        const updated = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());

        expect(shareWarnings(updated.warnings)).toEqual([]);
        expect(tx.teachingRequirementShare.findMany).toHaveBeenCalledTimes(1);
      });

      it('counts the half before a handover as the successor’s lesson, and without the row as somebody else’s (V2b1)', async () => {
        // The share was Cilla's until the date and is Bo's from it, so her lesson on Fridays was cut in two. A lead's lesson that ends before the date is given to Bo.
        const CILLA = '00000000-bbbb-4bbb-8bbb-0000000000c0';
        const POST_ID = '00000000-bbbb-4bbb-8bbb-0000000000a0';
        const UNTIL = new Date('2026-11-01T00:00:00.000Z');
        const lessonsAsked = async (handedOver: boolean) => {
          arrangeUpdate({ ...SHARING, endDate: UNTIL }, { teacherId: SHARE_TEACHER, endDate: UNTIL });
          tx.teachingRequirementShare.findMany.mockResolvedValue([{ teacherId: SHARE_TEACHER, lessons: 1, minutes: 60 }]);
          tx.teacherHandoverPost.findMany.mockResolvedValue([
            {
              requirementId: POST_ID,
              fromDate: new Date('2026-11-02T00:00:00.000Z'),
              fromTeacherId: CILLA,
              toTeacherId: SHARE_TEACHER,
              beforeTeacherId: TEACHER_ID,
              beforeCoTeacherId: null,
              shares: [{ teacherId: CILLA, lessons: 1, minutes: 60 }],
            },
          ]);
          arrangeDistribution(
            { subject: {} },
            [
              { id: LESSON_ID, teacherId: SHARE_TEACHER, dayOfWeek: 1, endDate: UNTIL },
              { id: 'a2', teacherId: TEACHER_ID, dayOfWeek: 3 },
              { id: 'b0', teacherId: CILLA, dayOfWeek: 5, endDate: UNTIL },
              { id: 'b1', teacherId: SHARE_TEACHER, dayOfWeek: 5, startDate: new Date('2026-11-02T00:00:00.000Z') },
            ],
            { id: POST_ID, teacherId: TEACHER_ID, coTeacherId: null, lessonsPerWeek: 3, minutesPerLesson: 60, lessonLengths: [], shared: true, handedOver },
          );
          const updated = await service.update(LESSON_ID, { teacherId: SHARE_TEACHER }, testUser());
          return shareWarnings(updated.warnings).map((warning) => (warning as { params?: { role?: string } }).params?.role);
        };

        // Without the row Bo has one of the post before the date, which is the share; the lead has one of two.
        expect(await lessonsAsked(false)).toEqual(['PREVIOUS']);
        expect(tx.teacherHandoverPost.findMany).not.toHaveBeenCalled();
        // With it the earlier half is Bo's too: two, where the share is one.
        expect(await lessonsAsked(true)).toEqual(['LESSON', 'PREVIOUS']);
      });

      it('a school without a share reads no post for a teacher change that moves nothing', async () => {
        // The gate rides in the school's statement (teachingRequirementShares:
        // 0 here), so the PATCH sends what it sent before delade lektioner.
        arrangeUpdate({}, { teacherId: SHARE_TEACHER });
        const postRead = arrangeShared([{ id: LESSON_ID, teacherId: SHARE_TEACHER }]);

        await service.update(LESSON_ID, { teacherId: SHARE_TEACHER }, testUser());

        expect(postRead.mock.calls.filter(([strings]) => isPostRead(strings))).toHaveLength(0);
        expect(tx.teachingRequirementShare.findMany).not.toHaveBeenCalled();
      });

      it('a lesson set aside on the tray asks nothing', async () => {
        arrangeUpdate(SHARING, { teacherId: SHARE_TEACHER, isParked: true });
        arrangeShared([{ id: 'a2', teacherId: TEACHER_ID }]);

        const updated = await service.update(LESSON_ID, { teacherId: SHARE_TEACHER, isParked: true }, testUser());

        expect(shareWarnings(updated.warnings)).toEqual([]);
        expect(tx.teachingRequirementShare.findMany).not.toHaveBeenCalled();
      });
    });

    describe('Lärarens dag', () => {
      /**
       * The stored lesson, its school counting the caps and the year's day
       * limits as Lärarens dag's gate does, and the row the write gives back.
       */
      const arrangeEdit = (
        counts: { caps?: number; days?: number },
        stored: Record<string, unknown> = {},
        updated: Record<string, unknown> = {},
      ) => {
        tx.masterLesson.findUnique.mockImplementation(
          answerUnique([
            storedLesson({
              ...stored,
              school: {
                id: SCHOOL_ID,
                timezone: 'Europe/Stockholm',
                _count: { academicYears: 1, teacherWorkRules: counts.caps ?? 0, teacherEmployments: counts.days ?? 0 },
              },
            }),
          ]),
        );
        tx.masterLesson.update.mockResolvedValue(lessonRecord({ ...stored, ...updated }));
      };
      const TUESDAY = { dayOfWeek: 2 };
      const TWO_DAY_LIMIT = { userId: TEACHER_ID, maxTeachingDaysPerWeek: 2 };
      /** Monday and Tuesday already taught; the lesson dragged to Wednesday is the third day. */
      const THREE_DAYS = [
        taught('00000000-aaaa-4aaa-8aaa-0000000000a1', 1, '08:00', '09:00'),
        taught('00000000-aaaa-4aaa-8aaa-0000000000a2', 2, '08:00', '09:00'),
        taught(LESSON_ID, 3, '10:00', '11:00'),
      ];

      it('a school without a cap or a post limit sends not one statement more, however long the day', async () => {
        arrangeEdit({}, {}, TUESDAY);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 30 }],
          limits: [
            { userId: TEACHER_ID, maxTeachingDaysPerWeek: 1, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30 },
          ],
          week: [taught(LESSON_ID, 2, '07:00', '19:00'), taught(OTHER_LESSON_ID, 4, '08:00', '09:00')],
        });

        await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
        expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
        expect(weekReads()).toHaveLength(0);
        expect(recordedReads(tx)).toEqual([]);
        // The gate rides in the school's statement the PATCH already makes:
        // any cap of the school's work rules, any day limit or limit for
        // teaching in a row of the posts of the lesson's own year.
        const [read] = tx.masterLesson.findUnique.mock.calls[0] as [Query];
        expect(read.select!.school.select._count.select).toEqual({
          academicYears: expect.anything(),
          // Skolområden och restid's gate, counted in the same statement.
          siteTravelTimes: true,
          // So is whether the school has a rast that asks for a lesson before it (L2c).
          rasts: { where: { requiresLessonBefore: true } },
          // And whether it has a lesson parked by hand, whose rows a move in Direkt can land on.
          masterLessons: { where: { isParked: true } },
          // Delade lektioner's, likewise.
          teachingRequirementShares: true,
          teacherWorkRules: { where: WORK_RULE_FILTER },
          teacherEmployments: {
            where: {
              ...POST_FILTER,
              academicYear: { is: { masterLessons: { some: { id: LESSON_ID } } } },
            },
          },
          // Förläggningarna av lektionens år, för krockregeln (L2e).
          requirementPlacements: { where: { requirement: { academicYear: { is: { masterLessons: { some: { id: LESSON_ID } } } } } } },
          blockPlacements: { where: { block: { academicYear: { is: { masterLessons: { some: { id: LESSON_ID } } } } } } },
        });
      });

      it('a drag onto a teacher’s long Tuesday saves and warns with the cap’s figures, to any reader', async () => {
        arrangeEdit({ caps: 1 }, {}, TUESDAY);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 }],
          week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '10:00', '11:00')],
        });

        const updated = await service.update(LESSON_ID, TUESDAY, scheduler());

        expect(tx.masterLesson.update).toHaveBeenCalled();
        expect(updated.warnings).toEqual([
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 150, cap: 120 } },
        ]);
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledWith({
          where: { userId: { in: [TEACHER_ID] }, ...WORK_RULE_FILTER },
          select: WORK_RULE_SELECT,
        });
        // The school counts no day limit: no post is read for one.
        expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
        expect(weekReads().map(([query]) => query)).toEqual([
          {
            where: {
              academicYearId: YEAR_ID,
              isParked: false,
              OR: [{ teacherId: { in: [TEACHER_ID] } }, { coTeacherId: { in: [TEACHER_ID] } }],
            },
            select: {
              id: true,
              teacherId: true,
              coTeacherId: true,
              dayOfWeek: true,
              startTime: true,
              endTime: true,
              recurrence: true,
              startDate: true,
              endDate: true,
            },
          },
        ]);
        // The cap is the work rule's, which all staff read: nothing to record.
        expect(recordedReads(tx)).toEqual([]);
      });

      it('a drag that leaves the teacher no lunch, or a night too short, saves and warns of each, from the work rule and no post', async () => {
        arrangeEdit({ caps: 1 }, {}, TUESDAY);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, lunchMinutes: 30, lunchStartTime: t('11:00'), lunchEndTime: t('13:00'), minDailyRestMinutes: 960 }],
          week: [
            taught(OTHER_LESSON_ID, 1, '16:00', '17:00'),
            taught(LESSON_ID, 2, '08:00', '12:40'),
          ],
        });

        const updated = await service.update(LESSON_ID, TUESDAY, scheduler());

        expect(updated.warnings).toEqual([
          { code: 'TEACHER_LUNCH_TAKEN', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 30 } },
          { code: 'TEACHER_REST_TOO_SHORT', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 1, minutes: 960 } },
        ]);
        // The reservations of the teacher whose lunch the lesson stands in: one statement, and nothing recorded.
        expect(tx.availabilityConstraint.findMany).toHaveBeenCalledWith({
          where: { type: 'UNAVAILABLE', date: null, userId: { in: [TEACHER_ID] }, AND: [expect.anything()] },
          select: { userId: true, dayOfWeek: true, startTime: true, endTime: true },
        });
        expect(recordedReads(tx)).toEqual([]);
      });

      it('a lesson outside every lunch asks no reservation, and a day the teacher is reserved across owes none', async () => {
        arrangeEdit({ caps: 1 }, {}, TUESDAY);
        const rule = { userId: TEACHER_ID, lunchMinutes: 30, lunchStartTime: t('11:00'), lunchEndTime: t('13:00') };
        arrangeTeacherDay({ caps: [rule], week: [taught(LESSON_ID, 2, '14:00', '15:00')] });
        await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        const asked = () => (tx.availabilityConstraint.findMany.mock.calls as Array<[Query]>).filter(([query]) => query.select?.userId === true && query.where?.userId !== undefined);
        expect(asked()).toHaveLength(0);

        arrangeTeacherDay({ caps: [rule], week: [taught(LESSON_ID, 2, '08:00', '12:40')] });
        // The reservations answer the warnings' question alone: the judge's own reads of them are none of this test.
        tx.availabilityConstraint.findMany.mockImplementation(((query: Query = {}) =>
          Promise.resolve(query.where?.userId !== undefined ? [{ userId: TEACHER_ID, dayOfWeek: 2, startTime: t('10:00'), endTime: t('14:00') }] : [])) as never);
        await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        expect(asked()).toHaveLength(1);
      });

      it('counts the teacher’s förläggning that no lesson stands for, and reads the rows once for both rules', async () => {
        arrangeEdit({ caps: 1 }, {}, TUESDAY);
        arrangeDistribution({ subject: { maxLessonsPerDay: 1 } }, [{ id: LESSON_ID, dayOfWeek: 2 }]);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 }],
          week: [taught(LESSON_ID, 2, '10:00', '11:00')],
        });
        // The second row is another teacher's, and another class's: it is nobody's here.
        const asked = arrangePlacements([
          placementRow({ dayOfWeek: 2, minutes: 90 }),
          placementRow({ id: 'p2', dayOfWeek: 2, minutes: 90, teacherId: NEW_TEACHER_ID, studentGroupId: EXTRA_GROUP_ID }),
        ]);

        const updated = await service.update(LESSON_ID, TUESDAY, scheduler());

        expect(updated.warnings).toEqual([
          { code: 'DISTRIBUTION_TOO_MANY_ON_DAY', params: { requirement: 'Idrott för 7A', day: 2, count: 2, maxPerDay: 1 } },
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 150, cap: 120 } },
        ]);
        expect(asked()).toBe(1);
      });

      it('counts the förläggning the teacher is only medlärare on', async () => {
        arrangeEdit({ caps: 1 }, {}, TUESDAY);
        arrangeTeacherDay({ caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 }], week: [taught(LESSON_ID, 2, '10:00', '11:00')] });
        arrangePlacements([placementRow({ dayOfWeek: 2, minutes: 90, teacherId: NEW_TEACHER_ID, coTeacherId: TEACHER_ID, studentGroupId: EXTRA_GROUP_ID })]);

        const updated = await service.update(LESSON_ID, TUESDAY, scheduler());

        expect(updated.warnings).toEqual([
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 150, cap: 120 } },
        ]);
      });

      it('a long day the edit is no part of is not this save’s to repeat', async () => {
        // Wednesday was over the cap before the edit; the lesson goes to Thursday.
        arrangeEdit({ caps: 1 }, {}, { dayOfWeek: 4 });
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 60 }],
          week: [taught(OTHER_LESSON_ID, 3, '08:00', '10:00'), taught(LESSON_ID, 4, '10:00', '11:00')],
        });

        await expect(service.update(LESSON_ID, { dayOfWeek: 4 }, testUser())).resolves.toMatchObject({
          warnings: [],
        });
        expect(weekReads()).toHaveLength(1);
        expect(nameReads()).toEqual([]);
      });

      it('the minutes told are the weeks the edit is in: the even Mondays it made 100, not the odd ones already at 120', async () => {
        // The odd Mondays were over the cap before the edit; the lesson, every
        // even week, joins a 40-minute one on the even Mondays.
        arrangeEdit({ caps: 1 }, { dayOfWeek: 2, recurrence: 'EVEN_WEEKS' }, { dayOfWeek: 1 });
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 90 }],
          week: [
            taught(OTHER_LESSON_ID, 1, '08:00', '10:00', { recurrence: 'ODD_WEEKS' }),
            taught('00000000-aaaa-4aaa-8aaa-0000000000a5', 1, '08:00', '08:40', { recurrence: 'EVEN_WEEKS' }),
            taught(LESSON_ID, 1, '10:00', '11:00', { recurrence: 'EVEN_WEEKS' }),
          ],
        });

        const updated = await service.update(LESSON_ID, { dayOfWeek: 1 }, testUser());

        expect(updated.warnings).toEqual([
          {
            code: 'TEACHER_DAY_TOO_LONG',
            params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 1, minutes: 100, cap: 90 },
          },
        ]);
      });

      it('the medlärare’s day too, named as CO_TEACHER', async () => {
        arrangeEdit({ caps: 1 }, { coTeacherId: CO_TEACHER_ID }, TUESDAY);
        arrangeTeacherDay({
          caps: [{ userId: CO_TEACHER_ID, maxTeachingMinutesPerDay: 60 }],
          week: [
            taught(OTHER_LESSON_ID, 2, '08:00', '09:00', { teacherId: CO_TEACHER_ID }),
            taught(LESSON_ID, 2, '10:00', '11:00', { coTeacherId: CO_TEACHER_ID }),
          ],
        });

        const updated = await service.update(LESSON_ID, TUESDAY, testUser());

        expect(updated.warnings).toEqual([
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'CO_TEACHER', requirement: 'Idrott för 7A', day: 2, minutes: 120, cap: 60 } },
        ]);
        // Both teachers' rules are asked; only the one with a rule has a week read.
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ userId: { in: [TEACHER_ID, CO_TEACHER_ID] } }) }),
        );
        expect(weekReads()[0]![0].where!.OR).toEqual([
          { teacherId: { in: [CO_TEACHER_ID] } },
          { coTeacherId: { in: [CO_TEACHER_ID] } },
        ]);
      });

      it('a lead and medlärare who are one person, as an old row has it, is one teacher told once as LEAD', async () => {
        arrangeEdit({ caps: 1 }, { coTeacherId: TEACHER_ID }, TUESDAY);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 60 }],
          week: [
            taught(OTHER_LESSON_ID, 2, '08:00', '09:00'),
            taught(LESSON_ID, 2, '10:00', '11:00', { coTeacherId: TEACHER_ID }),
          ],
        });

        const updated = await service.update(LESSON_ID, TUESDAY, testUser());

        expect(updated.warnings).toEqual([
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 120, cap: 60 } },
        ]);
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ userId: { in: [TEACHER_ID] } }) }),
        );
      });

      it('a parked lesson of the teacher’s occupies nothing on their day', async () => {
        arrangeEdit({ caps: 1 }, {}, TUESDAY);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 }],
          week: [
            taught(OTHER_LESSON_ID, 2, '08:00', '10:00', { isParked: true }),
            taught(LESSON_ID, 2, '10:00', '11:00'),
          ],
        });

        await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
      });

      it('an odd-week and an even-week lesson on one Tuesday never meet, as the week has them', async () => {
        arrangeEdit({ caps: 1 }, { recurrence: 'EVEN_WEEKS' }, TUESDAY);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 90 }],
          week: [
            taught(OTHER_LESSON_ID, 2, '08:00', '09:00', { recurrence: 'ODD_WEEKS' }),
            taught(LESSON_ID, 2, '10:00', '11:00', { recurrence: 'EVEN_WEEKS' }),
          ],
        });

        await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        expect(weekReads()).toHaveLength(1);
      });

      it('a term the lesson does not share with another is a week they never meet in', async () => {
        arrangeEdit({ caps: 1 }, { startDate: day('2027-01-11') }, TUESDAY);
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 90 }],
          week: [
            taught(OTHER_LESSON_ID, 2, '08:00', '09:00', { endDate: day('2026-12-18') }),
            taught(LESSON_ID, 2, '10:00', '11:00', { startDate: day('2027-01-11') }),
          ],
        });

        await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
      });

      it('a lesson set aside asks nothing, however its teacher’s day stands', async () => {
        arrangeEdit({ caps: 1, days: 1 }, {}, { isParked: true });
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 30 }],
          limits: [{ userId: TEACHER_ID, maxTeachingDaysPerWeek: 1 }],
          week: [taught(LESSON_ID, 1, '07:00', '19:00'), taught(OTHER_LESSON_ID, 2, '08:00', '09:00')],
        });

        await expect(service.update(LESSON_ID, { isParked: true }, testUser())).resolves.toMatchObject({
          warnings: [],
        });
        expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
        expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
      });

      it('a lesson edited while it stays on the tray asks nothing, even with a new teacher', async () => {
        arrangeEdit({ caps: 1 }, { isParked: true }, { coTeacherId: CO_TEACHER_ID });
        arrangeTeacherDay({ caps: [{ userId: CO_TEACHER_ID, maxTeachingMinutesPerDay: 30 }] });

        await service.update(LESSON_ID, { coTeacherId: CO_TEACHER_ID }, testUser());

        expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
      });

      it('a lesson put back from the tray onto a long day warns', async () => {
        arrangeEdit({ caps: 1 }, { isParked: true }, { isParked: false });
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 60 }],
          week: [taught(OTHER_LESSON_ID, 1, '08:00', '09:00'), taught(LESSON_ID, 1, '10:00', '11:00')],
        });

        const updated = await service.update(LESSON_ID, { isParked: false }, testUser());

        expect(updated.warnings).toEqual([
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 1, minutes: 120, cap: 60 } },
        ]);
      });

      it('a lesson made longer within its own day is asked about: the day is what changed', async () => {
        arrangeEdit({ caps: 1 }, {}, { endTime: t('12:00') });
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 150 }],
          week: [taught(OTHER_LESSON_ID, 1, '08:00', '09:00'), taught(LESSON_ID, 1, '10:00', '12:00')],
        });

        const updated = await service.update(LESSON_ID, { endTime: '12:00' }, testUser());

        expect(updated.warnings).toEqual([
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 1, minutes: 180, cap: 150 } },
        ]);
      });

      it('an edit that leaves the slot and the teachers as they were asks nothing: a room, or the dialog restating them', async () => {
        arrangeEdit({ caps: 1, days: 1 });
        arrangeTeacherDay({
          caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 30 }],
          limits: [{ userId: TEACHER_ID, maxTeachingDaysPerWeek: 1 }],
          week: [taught(LESSON_ID, 1, '10:00', '11:00'), taught(OTHER_LESSON_ID, 2, '08:00', '09:00')],
        });

        await service.update(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser());
        await service.update(
          LESSON_ID,
          {
            dayOfWeek: 1,
            startTime: '10:00',
            endTime: '11:00',
            teacherId: TEACHER_ID,
            coTeacherId: null,
            recurrence: 'ALL_WEEKS',
            startDate: null,
            endDate: null,
            isLocked: true,
          },
          testUser(),
        );

        expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
        expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
      });

      it('a teacher this PATCH puts on a lesson that stays is asked about; the one who kept it is not', async () => {
        // The lead's Monday was over the cap before; the edit did not change
        // it. The new medlärare's Monday is the edit's.
        arrangeEdit({ caps: 1 }, {}, { coTeacherId: CO_TEACHER_ID });
        arrangeTeacherDay({
          caps: [
            { userId: TEACHER_ID, maxTeachingMinutesPerDay: 60 },
            { userId: CO_TEACHER_ID, maxTeachingMinutesPerDay: 60 },
          ],
          week: [
            taught(OTHER_LESSON_ID, 1, '08:00', '09:00'),
            taught('00000000-aaaa-4aaa-8aaa-0000000000a3', 1, '08:00', '09:00', { teacherId: CO_TEACHER_ID }),
            taught(LESSON_ID, 1, '10:00', '11:00', { coTeacherId: CO_TEACHER_ID }),
          ],
        });

        const updated = await service.update(LESSON_ID, { coTeacherId: CO_TEACHER_ID }, testUser());

        expect(updated.warnings).toEqual([
          { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'CO_TEACHER', requirement: 'Idrott för 7A', day: 1, minutes: 120, cap: 60 } },
        ]);
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: expect.objectContaining({ userId: { in: [CO_TEACHER_ID] } }) }),
        );
      });

      it('a school with a cap, on none of this lesson’s teachers, reads the rules and no week', async () => {
        arrangeEdit({ caps: 1 }, {}, TUESDAY);
        arrangeTeacherDay({ caps: [{ userId: NEW_TEACHER_ID, maxTeachingMinutesPerDay: 30 }] });

        await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledTimes(1);
        expect(weekReads()).toHaveLength(0);
      });

      describe('Sammanhängande undervisning, a limit of the post like the days', () => {
        /** At most two hours in a row, then half an hour free: the teacher's post. */
        const IN_A_ROW = { userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 120, consecutiveBreakMinutes: 30 };
        const TOO_LONG = (minutes: number, extra: Record<string, unknown> = {}) => ({
          code: 'TEACHER_CONSECUTIVE_TOO_LONG',
          params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes, max: 120, breakMinutes: 30, ...extra },
        });

        it('a drag onto a teacher’s long stretch saves and warns with the stretch’s figures to a reader with HR-läs, and records the post', async () => {
          // 08:00–09:30 and 09:45–11:15: fifteen minutes between them is no break.
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '09:45', '11:15')],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, testUser({ channel: 'WEB' }));

          expect(tx.masterLesson.update).toHaveBeenCalled();
          expect(updated.warnings).toEqual([TOO_LONG(195)]);
          // The post of the lesson's own läsår, the one read that also holds the days; the school counts no cap.
          expect(tx.teacherEmployment.findMany).toHaveBeenCalledTimes(1);
          expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({
            where: { academicYearId: YEAR_ID, userId: { in: [TEACHER_ID] }, ...POST_FILTER },
            select: POST_SELECT,
          });
          expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
          expect(weekReads()).toHaveLength(1);
          // The limit is the post's, HR data: told, so read, so recorded.
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID] }]);
          // The school's switch for the generator (Skolregler) is not read. The judge reads the school's lunch rule, the one LunchSetting, for the class's break
          // (lunch-break-reads.ts) and the meal's own table, LunchSitting, for the class's lunch; nothing else of a lunch is read.
          expect(Object.keys(tx).filter((model) => /lunchSetting/i.test(model))).toEqual(['lunchSetting']);
        });

        it('a schemaläggare without HR-läs is told the verdict and not one figure, in no part of the response, and the read is recorded all the same', async () => {
          // 137 and 43 are in nothing else the response carries.
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [{ userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 137, consecutiveBreakMinutes: 43 }],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '09:45', '11:15')],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, scheduler());

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN', params: { role: 'LEAD', requirement: 'Idrott för 7A' } },
          ]);
          // Not the longest stretch (195), not the limit, not its free time, not the weekday.
          expect(JSON.stringify(updated)).not.toMatch(/137|\b43\b|\b195\b|breakMinutes|"max"|"minutes"|"day"/);
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID] }]);
        });

        it('a schemaläggare with HR-läs gets the figures', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '09:45', '11:15')],
          });

          const updated = await service.update(
            LESSON_ID,
            TUESDAY,
            testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: true }),
          );

          expect(updated.warnings).toEqual([TOO_LONG(195)]);
        });

        it('the days and the stretch of one post, both broken: the stretch first, then the days, and the post is recorded once', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [{ ...IN_A_ROW, maxTeachingDaysPerWeek: 1 }],
            week: [
              taught(OTHER_LESSON_ID, 2, '08:00', '09:30'),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a1', 1, '08:00', '09:00'),
              taught(LESSON_ID, 2, '09:45', '11:15'),
            ],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, scheduler());

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN', params: { role: 'LEAD', requirement: 'Idrott för 7A' } },
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', params: { role: 'LEAD', requirement: 'Idrott för 7A' } },
          ]);
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID] }]);
        });

        it('a post with a limit kept records nothing, and says nothing', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:00'), taught(LESSON_ID, 2, '09:00', '10:00')],
          });

          await expect(service.update(LESSON_ID, TUESDAY, scheduler())).resolves.toMatchObject({ warnings: [] });
          expect(recordedReads(tx)).toEqual([]);
        });

        it('exactly the limit is fine, and one minute more is not', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:00'), taught(LESSON_ID, 2, '09:00', '10:00')],
          });
          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });

          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:00'), taught(LESSON_ID, 2, '09:00', '10:01')],
          });
          const updated = await service.update(LESSON_ID, TUESDAY, testUser());
          expect(updated.warnings).toEqual([TOO_LONG(121)]);
        });

        it('a gap of exactly the free time is a break: two stretches of an hour and a half, each within the limit', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '10:00', '11:30')],
          });

          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        });

        it('a gap five minutes short of it is no break: the stretch counts the gap in', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '09:55', '11:25')],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, testUser());

          expect(updated.warnings).toEqual([TOO_LONG(205)]);
        });

        it('a stretch the edit is no part of is not this save’s to repeat', async () => {
          // Wednesday held three hours in a row before the edit; the lesson goes to Thursday.
          arrangeEdit({ days: 1 }, {}, { dayOfWeek: 4 });
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 3, '08:00', '11:00'), taught(LESSON_ID, 4, '10:00', '11:00')],
          });

          await expect(service.update(LESSON_ID, { dayOfWeek: 4 }, testUser())).resolves.toMatchObject({ warnings: [] });
          expect(weekReads()).toHaveLength(1);
          expect(nameReads()).toEqual([]);
        });

        it('nor one on the same day the edit does not reach: the long morning beside a short afternoon it made', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [
              taught(OTHER_LESSON_ID, 2, '08:00', '11:00'),
              taught(LESSON_ID, 2, '13:00', '14:00'),
            ],
          });

          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        });

        it('an odd-week and an even-week lesson on one Tuesday never meet, as the week has them', async () => {
          arrangeEdit({ days: 1 }, { recurrence: 'EVEN_WEEKS' }, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [
              taught(OTHER_LESSON_ID, 2, '08:00', '09:30', { recurrence: 'ODD_WEEKS' }),
              taught(LESSON_ID, 2, '09:30', '11:00', { recurrence: 'EVEN_WEEKS' }),
            ],
          });

          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        });

        it('the minutes told are the weeks the edit is in: the even Tuesdays’ two hours, not the odd ones already at three', async () => {
          arrangeEdit({ days: 1 }, { dayOfWeek: 1, recurrence: 'EVEN_WEEKS' }, TUESDAY);
          arrangeTeacherDay({
            limits: [{ ...IN_A_ROW, maxConsecutiveTeachingMinutes: 90 }],
            week: [
              taught(OTHER_LESSON_ID, 2, '08:00', '11:00', { recurrence: 'ODD_WEEKS' }),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a5', 2, '08:00', '08:40', { recurrence: 'EVEN_WEEKS' }),
              taught(LESSON_ID, 2, '09:00', '10:00', { recurrence: 'EVEN_WEEKS' }),
            ],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, testUser());

          expect(updated.warnings).toEqual([TOO_LONG(120, { max: 90 })]);
        });

        it('a term the lesson does not share with another is a week they never meet in', async () => {
          arrangeEdit({ days: 1 }, { startDate: day('2027-01-11') }, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [
              taught(OTHER_LESSON_ID, 2, '08:00', '09:30', { endDate: day('2026-12-18') }),
              taught(LESSON_ID, 2, '09:30', '11:00', { startDate: day('2027-01-11') }),
            ],
          });

          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        });

        it('the medlärare’s stretch too, named as CO_TEACHER', async () => {
          arrangeEdit({ days: 1 }, { coTeacherId: CO_TEACHER_ID }, TUESDAY);
          arrangeTeacherDay({
            limits: [{ ...IN_A_ROW, userId: CO_TEACHER_ID }],
            week: [
              taught(OTHER_LESSON_ID, 2, '08:00', '09:30', { teacherId: CO_TEACHER_ID }),
              taught(LESSON_ID, 2, '09:45', '11:15', { coTeacherId: CO_TEACHER_ID }),
            ],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, testUser());

          expect(updated.warnings).toEqual([TOO_LONG(195, { role: 'CO_TEACHER' })]);
          expect(weekReads()[0]![0].where!.OR).toEqual([
            { teacherId: { in: [CO_TEACHER_ID] } },
            { coTeacherId: { in: [CO_TEACHER_ID] } },
          ]);
        });

        it('a parked lesson of the teacher’s is no part of a stretch', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [
              taught(OTHER_LESSON_ID, 2, '08:00', '10:00', { isParked: true }),
              taught(LESSON_ID, 2, '10:00', '11:00'),
            ],
          });

          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        });

        it('a cap and a limit on one teacher, both broken: the cap first, then the stretch, each from its own row', async () => {
          arrangeEdit({ caps: 1, days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 150 }],
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '09:45', '11:15')],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, testUser());

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 180, cap: 150 } },
            TOO_LONG(195),
          ]);
          // Two warnings about one lesson: its name asked once.
          expect(nameReads()).toEqual([[LESSON_ID]]);
          // The cap still comes from the work rule, whose one statement selects the cap alone;
          // the limit comes from the post's one, which selects the days and the limit.
          expect(tx.teacherWorkRule.findMany).toHaveBeenCalledTimes(1);
          expect(tx.teacherWorkRule.findMany).toHaveBeenCalledWith({
            where: { userId: { in: [TEACHER_ID] }, ...WORK_RULE_FILTER },
            select: WORK_RULE_SELECT,
          });
          expect(tx.teacherEmployment.findMany).toHaveBeenCalledTimes(1);
          expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({
            where: { academicYearId: YEAR_ID, userId: { in: [TEACHER_ID] }, ...POST_FILTER },
            select: POST_SELECT,
          });
        });

        it('a cap alone is the work rule’s: no post is read, and the cap warns a reader without HR-läs with its figures', async () => {
          arrangeEdit({ caps: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 150 }],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '09:45', '11:15')],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, scheduler());

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 180, cap: 150 } },
          ]);
          expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
          expect(recordedReads(tx)).toEqual([]);
        });

        it('a post that holds a half-set limit says nothing of a stretch (the table’s CHECK forbids one)', async () => {
          arrangeEdit({ days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [{ userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 30, consecutiveBreakMinutes: null }],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '09:45', '11:15')],
          });

          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
          expect(recordedReads(tx)).toEqual([]);
        });

        it('a limit left on the work rule (a stray column) is no limit: only the post’s counts', async () => {
          arrangeEdit({ caps: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 600, maxConsecutiveTeachingMinutes: 30, consecutiveBreakMinutes: 30 }],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '09:45', '11:15')],
          });

          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
        });

        it('a school that counts no post with a limit sends not one statement more, whatever a teacher’s stretch', async () => {
          arrangeEdit({}, {}, TUESDAY);
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '11:00'), taught(LESSON_ID, 2, '11:00', '13:00')],
          });

          await expect(service.update(LESSON_ID, TUESDAY, testUser())).resolves.toMatchObject({ warnings: [] });
          expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
          expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
          expect(weekReads()).toHaveLength(0);
          expect(recordedReads(tx)).toEqual([]);
        });

        it('a drag that moves no day asks nothing about a stretch either', async () => {
          arrangeEdit({ days: 1 });
          arrangeTeacherDay({
            limits: [IN_A_ROW],
            week: [taught(LESSON_ID, 1, '10:00', '13:00')],
          });

          await service.update(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser());

          expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
          expect(recordedReads(tx)).toEqual([]);
        });
      });

      describe('the days, which are the post’s', () => {
        it('a reader with HR-läs gets the count and the limit, and the read is in the läslogg', async () => {
          arrangeEdit({ days: 1 }, {}, { dayOfWeek: 3 });
          arrangeTeacherDay({ limits: [TWO_DAY_LIMIT], week: THREE_DAYS });

          const updated = await service.update(LESSON_ID, { dayOfWeek: 3 }, testUser({ channel: 'WEB' }));

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS', params: { role: 'LEAD', requirement: 'Idrott för 7A', days: 3, max: 2 } },
          ]);
          // The post of the lesson's own läsår; the school counts no cap, so
          // no work rule is read.
          expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({
            where: { academicYearId: YEAR_ID, userId: { in: [TEACHER_ID] }, ...POST_FILTER },
            select: POST_SELECT,
          });
          expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID] }]);
        });

        it('a schemaläggare without HR-läs is told the verdict and not one figure, and the read is recorded all the same', async () => {
          arrangeEdit({ days: 1 }, {}, { dayOfWeek: 3 });
          arrangeTeacherDay({ limits: [TWO_DAY_LIMIT], week: THREE_DAYS });

          const updated = await service.update(LESSON_ID, { dayOfWeek: 3 }, scheduler());

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', params: { role: 'LEAD', requirement: 'Idrott för 7A' } },
          ]);
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID] }]);
        });

        it('a schemaläggare with HR-läs gets the figures', async () => {
          arrangeEdit({ days: 1 }, {}, { dayOfWeek: 3 });
          arrangeTeacherDay({ limits: [TWO_DAY_LIMIT], week: THREE_DAYS });

          const updated = await service.update(
            LESSON_ID,
            { dayOfWeek: 3 },
            testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: true }),
          );

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS', params: { role: 'LEAD', requirement: 'Idrott för 7A', days: 3, max: 2 } },
          ]);
        });

        it('both rules broken: the cap first, then the days, and the post is recorded once', async () => {
          arrangeEdit({ caps: 1, days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 }],
            limits: [{ userId: TEACHER_ID, maxTeachingDaysPerWeek: 1 }],
            week: [
              taught(OTHER_LESSON_ID, 2, '08:00', '09:30'),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a1', 1, '08:00', '09:00'),
              taught(LESSON_ID, 2, '10:00', '11:00'),
            ],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, testUser({ channel: 'APP' }));

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 150, cap: 120 } },
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS', params: { role: 'LEAD', requirement: 'Idrott för 7A', days: 2, max: 1 } },
          ]);
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'APP', ids: [TEACHER_ID] }]);
          // Two warnings about one lesson: its names asked once, for it once.
          expect(nameReads()).toEqual([[LESSON_ID]]);
        });

        it('the count told is the weeks the edit is in, not the odd weeks already over the limit', async () => {
          // Odd weeks were four days before the edit; the lesson, every even
          // week, makes the even weeks three.
          arrangeEdit({ days: 1 }, { recurrence: 'EVEN_WEEKS' }, { dayOfWeek: 3 });
          arrangeTeacherDay({
            limits: [TWO_DAY_LIMIT],
            week: [
              ...[1, 2, 4, 5].map((day) =>
                taught(`00000000-aaaa-4aaa-8aaa-0000000000b${day}`, day, '08:00', '09:00', { recurrence: 'ODD_WEEKS' }),
              ),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a1', 1, '08:00', '09:00', { recurrence: 'EVEN_WEEKS' }),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a2', 2, '08:00', '09:00', { recurrence: 'EVEN_WEEKS' }),
              taught(LESSON_ID, 3, '10:00', '11:00', { recurrence: 'EVEN_WEEKS' }),
            ],
          });

          const updated = await service.update(LESSON_ID, { dayOfWeek: 3 }, testUser());

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS', params: { role: 'LEAD', requirement: 'Idrott för 7A', days: 3, max: 2 } },
          ]);
        });

        it('a day limit kept records nothing, though a cap beside it was broken', async () => {
          arrangeEdit({ caps: 1, days: 1 }, {}, TUESDAY);
          arrangeTeacherDay({
            caps: [{ userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 }],
            limits: [{ userId: TEACHER_ID, maxTeachingDaysPerWeek: 5 }],
            week: [taught(OTHER_LESSON_ID, 2, '08:00', '09:30'), taught(LESSON_ID, 2, '10:00', '11:00')],
          });

          const updated = await service.update(LESSON_ID, TUESDAY, testUser());

          expect(updated.warnings).toEqual([
            { code: 'TEACHER_DAY_TOO_LONG', params: { role: 'LEAD', requirement: 'Idrott för 7A', day: 2, minutes: 150, cap: 120 } },
          ]);
          expect(recordedReads(tx)).toEqual([]);
        });
      });
    });

    describe('the staffing policy', () => {
      const arrangePolicy = (mode: 'OFF' | 'WARN' | 'REFUSE', held: Record<string, unknown>[]) => {
        tx.staffingPolicy.findUnique.mockResolvedValue({
          qualificationMode: mode,
          overAllocationMode: 'REFUSE',
          overAllocationTolerancePercent: 10,
          fullTimeTeachingMinutesPerWeek: 1,
          unstaffedGeneration: 'ALLOW',
        });
        tx.teacherSubjectQualification.findMany.mockResolvedValue(held);
        tx.subject.findUnique.mockResolvedValue({ name: 'Matematik' });
        tx.academicYear.findUnique.mockResolvedValue({ startDate: day('2026-08-17'), endDate: day('2027-06-11') });
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: 8 }]);
      };
      const someoneElses = [
        { userId: TEACHER_ID, subjectId: SUBJECT_ID, minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION', validFrom: null, validTo: null },
      ];

      it('WARN: re-teachers to a teacher without behörighet, and says so', async () => {
        arrangeUpdate({}, { teacherId: NEW_TEACHER_ID });
        arrangePolicy('WARN', someoneElses);

        const updated = await service.update(LESSON_ID, { teacherId: NEW_TEACHER_ID }, testUser());

        expect(updated.warnings).toEqual([
          { code: 'STAFF_TEACHER_NOT_QUALIFIED', params: { role: 'TEACHER', subject: 'Matematik', grades: '8' } },
        ]);
        expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
      });

      it('REFUSE: 409 with the code and params, and the lesson is not touched', async () => {
        arrangeUpdate({}, { teacherId: NEW_TEACHER_ID });
        arrangePolicy('REFUSE', someoneElses);

        await expect(
          service.update(LESSON_ID, { coTeacherId: NEW_TEACHER_ID }, testUser()),
        ).rejects.toMatchObject({
          response: {
            code: 'STAFF_TEACHER_NOT_QUALIFIED',
            params: { role: 'CO_TEACHER', subject: 'Matematik', grades: '8' },
          },
        });
        expect(tx.masterLesson.update).not.toHaveBeenCalled();
      });

      it('a qualified teacher passes, under REFUSE too', async () => {
        arrangeUpdate({}, { teacherId: NEW_TEACHER_ID });
        arrangePolicy('REFUSE', [{ ...someoneElses[0], userId: NEW_TEACHER_ID }]);

        await expect(
          service.update(LESSON_ID, { teacherId: NEW_TEACHER_ID }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
      });

      it('asks nothing when the PATCH keeps the teacher, or the policy is OFF', async () => {
        arrangeUpdate();
        arrangePolicy('REFUSE', someoneElses);
        await expect(
          service.update(LESSON_ID, { teacherId: TEACHER_ID, dayOfWeek: 1 }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });

        arrangePolicy('OFF', someoneElses);
        await expect(
          service.update(LESSON_ID, { teacherId: NEW_TEACHER_ID }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
        expect(tx.teacherSubjectQualification.findMany).not.toHaveBeenCalled();
      });

      /*
       * A tioårig läsår (SFS 2025:729). The PATCH hands the check neither a
       * window nor a numbering, so the läsår is read once for both, and the
       * class's årskurs is read in NIOARIG through it: a 7–9 teacher on a 10A
       * is the 9 she holds; on an 11 the refusal names åk 11, as the läsår
       * numbers it. A nioårig läsår is judged as it always was.
       */
      describe('in a tioårig läsår', () => {
        const yearNumbered = (gradeNumbering: 'NIOARIG' | 'TIOARIG', grade: number) => {
          const row: Record<string, unknown> =
            gradeNumbering === 'TIOARIG'
              ? { startDate: day('2028-08-21'), endDate: day('2029-06-15'), gradeNumbering }
              : { startDate: day('2026-08-17'), endDate: day('2027-06-11'), gradeNumbering };
          // Answered by its select: a select without the numbering reads nioårig.
          tx.academicYear.findUnique.mockImplementation((query: { select: Record<string, boolean> }) =>
            Promise.resolve(Object.fromEntries(Object.keys(query.select).map((key) => [key, row[key]]))),
          );
          tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: grade }]);
        };
        const holdsSevenToNine = () => [{ ...someoneElses[0], userId: NEW_TEACHER_ID }];

        it('REFUSE: re-teachers a 10A to a teacher holding 7–9, warning of nothing, the numbering read with the year', async () => {
          arrangeUpdate({}, { teacherId: NEW_TEACHER_ID });
          arrangePolicy('REFUSE', holdsSevenToNine());
          yearNumbered('TIOARIG', 10);

          await expect(
            service.update(LESSON_ID, { teacherId: NEW_TEACHER_ID }, testUser()),
          ).resolves.toMatchObject({ warnings: [] });
          expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
          expect(tx.academicYear.findUnique).toHaveBeenCalledTimes(1);
          expect(tx.academicYear.findUnique).toHaveBeenCalledWith({
            where: { id: YEAR_ID },
            select: { startDate: true, endDate: true, gradeNumbering: true },
          });
        });

        it('REFUSE: 409 for the same teacher on an 11, naming åk 11, and the lesson is not touched', async () => {
          arrangeUpdate({}, { teacherId: NEW_TEACHER_ID });
          arrangePolicy('REFUSE', holdsSevenToNine());
          yearNumbered('TIOARIG', 11);

          await expect(
            service.update(LESSON_ID, { teacherId: NEW_TEACHER_ID }, testUser()),
          ).rejects.toMatchObject({
            response: {
              code: 'STAFF_TEACHER_NOT_QUALIFIED',
              params: { role: 'TEACHER', subject: 'Matematik', grades: '11' },
            },
          });
          expect(tx.masterLesson.update).not.toHaveBeenCalled();
        });

        it('a nioårig läsår as it always did: the 7–9 teacher on a 10 is warned of, as åk 10', async () => {
          arrangeUpdate({}, { teacherId: NEW_TEACHER_ID });
          arrangePolicy('WARN', holdsSevenToNine());
          yearNumbered('NIOARIG', 10);

          const updated = await service.update(LESSON_ID, { teacherId: NEW_TEACHER_ID }, testUser());

          expect(updated.warnings).toEqual([
            { code: 'STAFF_TEACHER_NOT_QUALIFIED', params: { role: 'TEACHER', subject: 'Matematik', grades: '10' } },
          ]);
        });
      });
    });

    it('removes the LEAD assignment when the teacher is cleared', async () => {
      arrangeUpdate({}, { teacherId: null });
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
      ]);

      await service.update(LESSON_ID, { teacherId: null }, testUser());

      // The old LEAD goes, and nothing is written in its place.
      expect(leadsWritten(tx)).toEqual({ deleted: [CAL_LESSON_ID], written: [] });
      expect(statementsLike(tx, /INSERT INTO "CalendarLessonTeachers"/)).toEqual([]);
    });

    it('leaves lesson-teacher assignments alone when the teacher is unchanged', async () => {
      arrangeUpdate({}, { dayOfWeek: 2 });
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
      ]);

      await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());

      expect(statementsLike(tx, /CalendarLessonTeachers/)).toEqual([]);
    });

    it('notifies affected classes with the new slot once lessons actually moved', async () => {
      arrangeUpdate(
        { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] },
        {
          dayOfWeek: 3,
          startTime: t('09:00'),
          endTime: t('10:30'),
          extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }],
        },
      );
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
      ]);
      tx.subject.findUnique.mockResolvedValue({ name: 'Mathematics' });
      const recipients = [STUDENT_ID, '00000000-eeee-4eee-8eee-000000000001'];
      notifications.recipientsForLessons.mockResolvedValue(recipients);

      await service.update(
        LESSON_ID,
        { dayOfWeek: 3, startTime: '09:00', endTime: '10:30' },
        testUser(),
      );

      // The one roster reader's scope: the classes, and the pupils named on
      // the lesson (none here).
      expect(notifications.recipientsForLessons).toHaveBeenCalledWith(tx, [
        { subjectId: SUBJECT_ID, groupIds: [GROUP_ID, EXTRA_GROUP_ID], participantIds: [] },
      ]);
      expect(tx.subject.findUnique).toHaveBeenCalledWith({
        where: { id: SUBJECT_ID },
        select: { name: true },
      });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, {
        schoolId: SCHOOL_ID,
        userIds: recipients,
        children: new Map(),
        type: 'SCHEDULE_CHANGED',
        meta: {
          subjectName: 'Mathematics',
          dayOfWeek: 3,
          startTime: '09:00',
          endTime: '10:30',
        },
      });
    });

    // The notice announces the slot the lesson lands in, so it goes to the
    // classes that attend it afterwards. Read off the pre-update lesson, a
    // class added by this very update never heard about the moved lessons it
    // now attends — while the class it replaced was told about a slot that is
    // no longer its own.
    it('notifies the post-update group list, including a group added by the update', async () => {
      arrangeUpdate(
        { extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] },
        {
          dayOfWeek: 3,
          extraGroups: [{ studentGroupId: OTHER_EXTRA_GROUP_ID }],
        },
      );
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
      ]);
      tx.subject.findUnique.mockResolvedValue({ name: 'Mathematics' });

      await service.update(
        LESSON_ID,
        { dayOfWeek: 3, extraGroupIds: [OTHER_EXTRA_GROUP_ID] },
        testUser(),
      );

      expect(notifications.recipientsForLessons).toHaveBeenCalledWith(tx, [
        // the attached group — not the one it replaced
        { subjectId: SUBJECT_ID, groupIds: [GROUP_ID, OTHER_EXTRA_GROUP_ID], participantIds: [] },
      ]);
    });

    // A pupil named on the lesson itself (MasterLessonStudents) attends it
    // as much as the class does: the notice used to read the classes alone.
    it('tells the pupils named on the lesson after the update too', async () => {
      arrangeUpdate(
        { participants: [{ studentId: STUDENT_ID }] },
        { dayOfWeek: 3, participants: [{ studentId: STUDENT_ID }] },
      );
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
      ]);
      tx.subject.findUnique.mockResolvedValue({ name: 'Mathematics' });

      await service.update(LESSON_ID, { dayOfWeek: 3 }, testUser());

      expect(notifications.recipientsForLessons).toHaveBeenCalledWith(tx, [
        { subjectId: SUBJECT_ID, groupIds: [GROUP_ID], participantIds: [STUDENT_ID] },
      ]);
    });

    it('falls back to an empty subject name when the subject row is gone', async () => {
      arrangeUpdate({}, { dayOfWeek: 3 });
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') },
      ]);
      tx.subject.findUnique.mockResolvedValue(null);

      await service.update(LESSON_ID, { dayOfWeek: 3 }, testUser());

      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          meta: expect.objectContaining({ subjectName: '' }),
        }),
      );
    });

    it('stays silent when no calendar lesson actually moved', async () => {
      arrangeUpdate({}, { dayOfWeek: 3 });
      tx.calendarLesson.findMany.mockResolvedValue([]);

      await expect(
        service.update(LESSON_ID, { dayOfWeek: 3 }, testUser()),
      ).resolves.toMatchObject({
        propagatedLessons: 0,
        removedCalendarLessons: 0,
      });
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
      expect(notifications.recipientsForLessons).not.toHaveBeenCalled();
    });

    it('moves both ends of the slot when both are patched', async () => {
      arrangeUpdate({}, { startTime: t('12:00'), endTime: t('13:00') });

      await expect(
        service.update(LESSON_ID, { startTime: '12:00', endTime: '13:00' }, testUser()),
      ).resolves.toMatchObject({ startTime: '12:00', endTime: '13:00' });

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: { dayOfWeek: 1, startTime: t('12:00'), endTime: t('13:00'), isLocked: true },
        select: expect.any(Object),
      });
    });

    it.each([
      ['both dates', {}, { startDate: '2026-10-01', endDate: '2026-09-30' }],
      ['a first date past the last one the lesson has', { endDate: new Date('2026-09-30T00:00:00.000Z') }, { startDate: '2026-10-01' }],
      ['a last date before the first one the lesson has', { startDate: new Date('2026-10-01T00:00:00.000Z') }, { endDate: '2026-09-30' }],
    ])('refuses a patch that leaves the first date after the last one: %s', async (_, stored, patch) => {
      arrangeUpdate(stored);

      await expect(service.update(LESSON_ID, patch, testUser())).rejects.toMatchObject({
        response: { message: 'endDate must not be before startDate.', code: 'DATE_RANGE_ORDER' },
      });
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
    });

    it('still moves a lesson that was stored with the pair the wrong way round: only a change of a date is asked', async () => {
      const wrong = { startDate: new Date('2026-10-01T00:00:00.000Z'), endDate: new Date('2026-09-01T00:00:00.000Z') };
      arrangeUpdate(wrong, { ...wrong, startTime: t('12:00'), endTime: t('13:00') });

      await expect(
        // The dates as they stand, sent back with the move: nothing about them changes.
        service.update(LESSON_ID, { startTime: '12:00', endTime: '13:00', startDate: '2026-10-01', endDate: '2026-09-01' }, testUser()),
      ).resolves.toMatchObject({ startTime: '12:00', endTime: '13:00' });
      expect(tx.masterLesson.update).toHaveBeenCalledTimes(1);
    });

    it('rejects a patch that leaves the lesson no time at all', async () => {
      arrangeUpdate();

      await expect(
        // Existing end is 11:00; a start of 11:00 leaves nothing between them.
        service.update(LESSON_ID, { startTime: '11:00' }, testUser()),
      ).rejects.toThrow(new BadRequestException('startTime must be before endTime.'));
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
    });

    it('folds every clash a patch makes into one 409 message', async () => {
      arrangeUpdate();
      sameDay([otherLesson({ teacherId: TEACHER_ID, roomId: ROOM_ID })]);

      await expect(service.update(LESSON_ID, { dayOfWeek: 2 }, testUser())).rejects.toMatchObject({
        ...refusedAs('TEACHER', { reasons: 'TEACHER,ROOM' }),
        message: expect.stringMatching(/^Läraren har redan Math 8B.*Salen är redan upptagen av Math 8B/),
      });
    });

    /*
     * The clash scan checks the lesson as it will be, which is the patch laid
     * over the stored row: what the patch names, and what it leaves alone. Each
     * pair below differs in which of the two a busy resource sits in.
     */
    it.each([
      ['the teacher', { teacherId: NEW_TEACHER_ID }, NEW_TEACHER_ID],
      ['the co-teacher', { coTeacherId: CO_TEACHER_ID }, CO_TEACHER_ID],
    ])('checks %s a patch assigns, not the one it replaces', async (_label, patch, busy) => {
      arrangeUpdate();
      sameDay([otherLesson({ teacherId: busy })]);

      await expect(service.update(LESSON_ID, patch, testUser())).rejects.toMatchObject(refusedAs('TEACHER'));
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
    });

    it.each([
      ['a room the patch names', { roomId: NEW_ROOM_ID }, NEW_ROOM_ID],
      ['the room a lesson already has', { dayOfWeek: 2 }, ROOM_ID],
    ])('checks %s', async (_label, patch, bookedRoom) => {
      arrangeUpdate();
      sameDay([otherLesson({ roomId: bookedRoom })]);

      await expect(service.update(LESSON_ID, patch, testUser())).rejects.toMatchObject(refusedAs('ROOM'));
    });

    it('checks the extra groups a lesson already brings along', async () => {
      arrangeUpdate({ extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }] });
      sameDay([otherLesson({ studentGroupId: EXTRA_GROUP_ID })]);

      await expect(service.update(LESSON_ID, { dayOfWeek: 2 }, testUser())).rejects.toMatchObject(refusedAs('GROUP'));
    });

    it.each([
      ['odd weeks', { recurrence: 'ODD_WEEKS' }, { recurrence: 'EVEN_WEEKS' }],
      ['its spring term', { startDate: day('2027-01-11') }, { endDate: day('2026-12-18') }],
      ['its autumn term', { endDate: day('2026-12-18') }, { startDate: day('2027-01-11') }],
    ])('goes on checking a moved lesson by %s', async (_label, stored, otherWindow) => {
      // A patch that does not name the weeks keeps the ones the lesson had —
      // in the clash scan, not only in the row.
      arrangeUpdate(stored);
      sameDay([otherLesson({ teacherId: TEACHER_ID, ...otherWindow })]);

      await expect(
        service.update(LESSON_ID, { dayOfWeek: 1 }, testUser()),
      ).resolves.toMatchObject({ id: LESSON_ID });
    });

    it.each([
      ['a spring term', { startDate: '2027-01-11' }, { endDate: day('2026-12-18') }],
      ['an autumn term', { endDate: '2026-12-18' }, { startDate: day('2027-01-11') }],
    ])('checks the lesson by the %s a patch gives it', async (_label, patch, otherWindow) => {
      arrangeUpdate();
      sameDay([otherLesson({ teacherId: TEACHER_ID, ...otherWindow })]);

      await expect(service.update(LESSON_ID, patch, testUser())).resolves.toMatchObject({
        id: LESSON_ID,
      });
    });

    it.each([
      ['an explicit null', null],
      ['an empty string', ''],
    ])('clears a period start given as %s', async (_label, startDate) => {
      arrangeUpdate({ startDate: day('2027-01-11') });

      await service.update(LESSON_ID, { startDate }, testUser());

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: { dayOfWeek: 1, startDate: null, isLocked: true, isGenerated: false },
        select: expect.any(Object),
      });
    });

    it('keeps only the calendar day of a date sent as a full timestamp', async () => {
      arrangeUpdate();

      await service.update(LESSON_ID, { endDate: '2026-09-07T00:00:00.000Z' }, testUser());

      expect(tx.masterLesson.update).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
        data: { dayOfWeek: 1, endDate: day('2026-09-07'), isLocked: true, isGenerated: false },
        select: expect.any(Object),
      });
    });

    it('writes an UPDATE entry with before/after snapshots', async () => {
      arrangeUpdate({}, { dayOfWeek: 3 });

      await service.update(LESSON_ID, { dayOfWeek: 3 }, testUser());

      expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          masterLessonId: LESSON_ID,
          actorId: USER_ID,
          action: 'UPDATE',
          before: expect.objectContaining({ dayOfWeek: 1, startTime: '10:00' }),
          after: expect.objectContaining({ dayOfWeek: 3 }),
        },
      });
    });
    it('changes the co-teacher, and clears it when asked', async () => {
      // The field reached the DTO but not the write, so a PATCH naming it was
      // accepted and did nothing — the quietest kind of failure.
      arrangeUpdate({ coTeacherId: CO_TEACHER_ID });

      await service.update(LESSON_ID, { coTeacherId: null }, testUser());

      // toMatchObject, not toEqual: `dayOfWeek` is written unconditionally on
      // this path (it falls back to the stored value), which the neighbouring
      // "untouched fields" test already pins.
      expect(tx.masterLesson.update.mock.calls[0][0].data).toMatchObject({
        coTeacherId: null,
      });
    });

    it('leaves the stored co-teacher alone when the payload omits it', async () => {
      arrangeUpdate({ coTeacherId: CO_TEACHER_ID });

      await service.update(LESSON_ID, { dayOfWeek: 4 }, testUser());

      expect('coTeacherId' in tx.masterLesson.update.mock.calls[0][0].data).toBe(false);
    });

  });

  // -------------------------------------------------------------------
  // remove
  // -------------------------------------------------------------------

  describe('remove', () => {
    const arrangeRemove = () => {
      tx.masterLesson.findUnique.mockImplementation(
        answerUnique([{ ...lessonRecord(), schoolId: SCHOOL_ID }]),
      );
      tx.calendarLesson.deleteMany.mockResolvedValue({ count: 3 });
      // The lesson's own row, held before its calendar rows (as update() holds it): the answer is the row; every other raw read answers as it did.
      const raw = tx.$queryRaw as unknown as jest.Mock;
      const original = raw.getMockImplementation();
      raw.mockImplementation(async (query: unknown, ...values: unknown[]) =>
        sqlTextOf(query).includes('FOR NO KEY UPDATE') ? [{ id: LESSON_ID }] : original ? original(query, ...values) : [],
      );
    };
    /** The text of a raw call: a tagged template's strings, or the strings of a Prisma.sql. */
    const sqlTextOf = (query: unknown): string => (Array.isArray(query) ? query : ((query as { strings?: readonly string[] })?.strings ?? [])).join('?');

    it('takes the lesson\'s own row before its calendar rows, as an edit does, so that the two cannot wait for each other (g551)', async () => {
      arrangeRemove();
      await service.remove(LESSON_ID, testUser());
      const raw = tx.$queryRaw as unknown as jest.Mock;
      const held = raw.mock.calls.findIndex((call) => /FROM "MasterLessons" WHERE "id" = .*FOR NO KEY UPDATE/s.test(sqlTextOf(call[0])));
      expect(held).toBeGreaterThanOrEqual(0);
      expect(raw.mock.invocationCallOrder[held]!).toBeGreaterThan(editLockOrder());
      expect(raw.mock.invocationCallOrder[held]!).toBeLessThan(tx.calendarLesson.deleteMany.mock.invocationCallOrder[0]!);
      // A lesson that went between the read and the lock is a 404, and nothing is deleted.
      raw.mockImplementation(async () => []);
      tx.calendarLesson.deleteMany.mockClear();
      await expect(service.remove(LESSON_ID, testUser())).rejects.toThrow(new NotFoundException('Master lesson not found.'));
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
    });

    it('takes the year’s edit lock before it deletes anything, and answers 409 when a rewrite holds it', async () => {
      arrangeRemove();
      await service.remove(LESSON_ID, testUser());
      expect(editLockCalls().map((call) => call.slice(1))).toEqual([[[YEAR_ID]]]);
      expect(editLockOrder()).toBeLessThan(tx.calendarLesson.deleteMany.mock.invocationCallOrder[0]!);
      expect(editLockOrder()).toBeLessThan(tx.masterLesson.delete.mock.invocationCallOrder[0]!);

      tx.masterLesson.delete.mockClear();
      failEditLock();
      await expect(service.remove(LESSON_ID, testUser())).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SCHEDULE_BUSY' }),
      });
      expect(tx.masterLesson.delete).not.toHaveBeenCalled();
    });

    it('404s on an unknown lesson and deletes nothing', async () => {
      tx.masterLesson.findUnique.mockResolvedValue(null);

      await expect(service.remove(LESSON_ID, testUser())).rejects.toThrow(
        new NotFoundException('Master lesson not found.'),
      );
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
      expect(tx.masterLesson.delete).not.toHaveBeenCalled();
    });

    it('removes only attendance-free SCHEDULED calendar lessons not yet begun with the template', async () => {
      arrangeRemove();
      const user = testUser();

      await expect(service.remove(LESSON_ID, user)).resolves.toEqual({
        id: LESSON_ID,
        removedCalendarLessons: 3,
      });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({
        where: {
          masterLessonId: LESSON_ID,
          status: 'SCHEDULED',
          startsAt: { gt: NOW },
          attendanceRecords: { none: {} },
        },
      });
      expect(tx.masterLesson.delete).toHaveBeenCalledWith({
        where: { id: LESSON_ID },
      });
    });

    it('writes a DELETE audit entry and broadcasts to the school', async () => {
      arrangeRemove();

      await service.remove(LESSON_ID, testUser());

      expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          masterLessonId: LESSON_ID,
          actorId: USER_ID,
          action: 'DELETE',
          before: expect.objectContaining({
            id: LESSON_ID,
            startTime: '10:00',
            endTime: '11:00',
          }),
          after: undefined,
        },
      });
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(
        SCHOOL_ID,
        { lessonIds: [LESSON_ID] },
      );
    });

    it('P5: refuses a deletion that took published lessons out of the calendar before the school has answered, and puts them back', async () => {
      arrangeRemove();
      const facts = (answered: boolean) => [
        {
          publishedAt: new Date('2026-08-01T10:00:00Z'),
          validFrom: new Date('2026-08-01T00:00:00Z'),
          validTo: new Date('2027-06-11T00:00:00Z'),
          acknowledgedAt: answered ? new Date('2026-08-02T10:00:00Z') : null,
          answered,
        },
      ];
      const answerWith = (rows: unknown[]) =>
        tx.$queryRaw.mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) =>
          /direct_reach_facts/.test(query.sql ?? query.strings?.join('?') ?? '') ? rows : [{ mode: 'DIRECT' }],
        );
      answerWith(facts(false));
      await expect(service.remove(LESSON_ID, testUser())).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'DIRECT_REACH_UNANSWERED' }),
      });
      // The master lesson stays: the throw is inside the transaction that deleted the calendar rows.
      expect(tx.masterLesson.delete).not.toHaveBeenCalled();
      expect(tx.scheduleChangeLog.create).not.toHaveBeenCalled();

      answerWith(facts(true));
      await expect(service.remove(LESSON_ID, testUser())).resolves.toEqual({ id: LESSON_ID, removedCalendarLessons: 3 });
      expect(tx.masterLesson.delete).toHaveBeenCalledTimes(1);
    });

    it('says a removal in DRAFT mode to the admins only: a draft is not the staff room\'s to hear of, ids and all', async () => {
      arrangeRemove();
      // The school's mode, as the first statement of every grundschema writer answers it (publish-mode.ts).
      tx.$queryRaw.mockResolvedValue([{ mode: 'DRAFT' }]);

      await service.remove(LESSON_ID, testUser());

      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { draft: true, lessonIds: [LESSON_ID] });
    });
  });

  describe('handedOverIn (Lås upp of the machine’s placed lessons)', () => {
    it('writes a whole school’s change log in pieces of 250 (docs/DEPLOYMENT.md §5.5), one row for each lesson', async () => {
      const lessons = Array.from({ length: 260 }, (_, n) => ({ id: `lesson-${n}`, isLocked: true, isGenerated: false }));

      await service.handedOverIn(tx as never, 'school-1', 'year-1', lessons, testUser(), 'DIRECT');

      const pieces = tx.scheduleChangeLog.createMany.mock.calls.map((call) => (call[0] as { data: { masterLessonId: string }[] }).data);
      expect(pieces.map((piece) => piece.length)).toEqual([250, 10]);
      expect(pieces.flat().map((entry) => entry.masterLessonId)).toEqual(lessons.map((entry) => entry.id));
    });
  });

  describe('recreatedIn (the Ångra of Ta bort i mängd puts lessons back under their own ids, g683c)', () => {
    it('writes a CREATE entry for each lesson put back, read as it stands, and tells the school once, as the draft it is in Utkast', async () => {
      tx.masterLesson.findMany.mockResolvedValue([lessonRecord()]);
      await prisma.withRls(testUser(), (held: Parameters<typeof service.recreatedIn>[0]) => service.recreatedIn(held, SCHOOL_ID, [LESSON_ID], testUser(), 'DRAFT'));
      expect(tx.masterLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [LESSON_ID] } } }));
      expect(tx.scheduleChangeLog.create).toHaveBeenCalledTimes(1);
      expect(tx.scheduleChangeLog.create).toHaveBeenCalledWith({
        data: { schoolId: SCHOOL_ID, academicYearId: YEAR_ID, masterLessonId: LESSON_ID, actorId: USER_ID, action: 'CREATE', before: undefined, after: expect.objectContaining({ id: LESSON_ID }) },
      });
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { draft: true, lessonIds: [LESSON_ID] });
    });

    it('tells the staff room as any new lesson is told in Direkt', async () => {
      tx.masterLesson.findMany.mockResolvedValue([lessonRecord()]);
      await prisma.withRls(testUser(), (held: Parameters<typeof service.recreatedIn>[0]) => service.recreatedIn(held, SCHOOL_ID, [LESSON_ID], testUser(), 'DIRECT'));
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [LESSON_ID] });
    });
  });

  // -------------------------------------------------------------------
  // Block i schemat: a parallel block's card, and a member moved alone
  // -------------------------------------------------------------------

  describe('Block i schemat', () => {
    const BLOCK_ID = '12121212-1212-4212-8212-121212121212';
    const FR_LESSON = '13131313-1313-4313-8313-131313131313';
    const FR_GROUP = '14141414-1414-4414-8414-141414141414';
    const FR_SUBJECT = '15151515-1515-4515-8515-151515151515';
    const FR_TEACHER = '16161616-1616-4616-8616-161616161616';
    const FR_ROOM = '17171717-1717-4717-8717-171717171717';

    /** block-lessons.ts' read: told apart from the other raw statements by its alias. */
    const isBlockRead = (first: unknown): boolean =>
      Array.isArray(first) && first.join('?').includes('FROM "TeachingRequirements" own');
    /** Franska för Fr7, the other member of Språkval åk 7, on Monday 10:00–11:00. */
    const franska = (overrides: Record<string, unknown> = {}) => ({
      blockId: BLOCK_ID,
      name: 'Språkval åk 7',
      id: FR_LESSON,
      studentGroupId: FR_GROUP,
      subjectId: FR_SUBJECT,
      dayOfWeek: 1,
      startTime: '10:00',
      endTime: '11:00',
      recurrence: 'ALL_WEEKS',
      startDate: null,
      endDate: null,
      isGenerated: true,
      isLocked: false,
      ...overrides,
    });
    const arrangeBlock = (rows: Row[]) => {
      const raw = jest.fn((strings: unknown) => Promise.resolve(isBlockRead(strings) ? rows : []));
      Object.assign(tx, { $queryRaw: raw });
      return raw;
    };
    const blockReads = (raw: jest.Mock) => raw.mock.calls.filter(([strings]) => isBlockRead(strings)).length;

    describe('a member moved by hand (update)', () => {
      const arrangeStored = (overrides: Record<string, unknown> = {}) => {
        tx.masterLesson.findUnique.mockImplementation(
          answerUnique([
            {
              ...lessonRecord(overrides),
              school: { id: SCHOOL_ID, timezone: 'Europe/Stockholm', _count: { academicYears: 1 } },
            },
          ]),
        );
        tx.masterLesson.update.mockResolvedValue(lessonRecord());
      };
      const written = () => (tx.masterLesson.update.mock.calls[0]![0] as { data: Row }).data;

      it('splits the block when it leaves the others: the lesson is the school’s, and the save says so', async () => {
        arrangeStored();
        arrangeBlock([franska()]);

        const result = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());

        expect(written()).toMatchObject({ dayOfWeek: 2, isGenerated: false });
        expect(written()).not.toHaveProperty('isLocked');
        expect(result.warnings).toContainEqual({ code: 'BLOCK_SPLIT', params: { block: 'Språkval åk 7' } });
      });

      it('changes no owner and says nothing when a lesson already apart moves on: it left no card', async () => {
        // A block made over a timetable that never placed its lessons together
        // is this case for every lesson: a nudge must not refuse the block.
        arrangeStored({ dayOfWeek: 3 });
        arrangeBlock([franska()]);

        const result = await service.update(LESSON_ID, { dayOfWeek: 4 }, testUser());

        expect(written()).not.toHaveProperty('isGenerated');
        expect(result.warnings).toEqual([]);
      });

      it('splits the block when a member leaves its card for another card of the block', async () => {
        // Tyska left Franska at Monday 10:00 and lands beside Spanska's other
        // lesson on Tuesday: Franska stands alone, so the block is split.
        arrangeStored();
        arrangeBlock([franska(), franska({ id: '18181818-1818-4818-8818-181818181818', dayOfWeek: 2 })]);

        const result = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());

        expect(written()).toMatchObject({ isGenerated: false });
        expect(result.warnings.map((warning) => warning.code)).toEqual(['BLOCK_SPLIT']);
      });

      it('joins the card it lands on, taking the card’s owner and lock, and says nothing', async () => {
        arrangeStored({ dayOfWeek: 2 });
        arrangeBlock([franska({ isLocked: true })]);

        const result = await service.update(LESSON_ID, { dayOfWeek: 1 }, testUser());

        expect(written()).toMatchObject({ dayOfWeek: 1, isGenerated: true, isLocked: true });
        expect(result.warnings).toEqual([]);
      });

      it('rejoins on an undo’s whole snapshot: the window does not make it the school’s, the card’s lock stands', async () => {
        // The undo of a split sends the whole snapshot: the window, which
        // alone would make the lesson the school's, and the lock it had —
        // the lesson's own lock as it is, which is no change of it.
        arrangeStored({ dayOfWeek: 2 });
        arrangeBlock([franska({ isLocked: true })]);

        await service.update(
          LESSON_ID,
          { dayOfWeek: 1, startTime: '10:00', endTime: '11:00', recurrence: 'ALL_WEEKS', startDate: null, endDate: null, isLocked: false },
          testUser(),
        );

        expect(written()).toMatchObject({ isGenerated: true, isLocked: true });
      });

      it('lets a lock the PATCH changes stand on a rejoin', async () => {
        arrangeStored({ dayOfWeek: 2 });
        arrangeBlock([franska({ isLocked: false })]);

        await service.update(LESSON_ID, { dayOfWeek: 1, isLocked: true }, testUser());

        expect(written()).toMatchObject({ isGenerated: true, isLocked: true });
      });

      it('joins only in the card’s weeks: the same clock on odd weeks is no card', async () => {
        arrangeStored({ dayOfWeek: 2 });
        arrangeBlock([franska({ recurrence: 'ODD_WEEKS' })]);

        const result = await service.update(LESSON_ID, { dayOfWeek: 1 }, testUser());

        expect(written()).not.toHaveProperty('isGenerated');
        expect(result.warnings).toEqual([]);
      });

      it('splits when a member’s weeks are narrowed in its card: it no longer runs beside the others', async () => {
        arrangeStored();
        arrangeBlock([franska()]);

        const result = await service.update(LESSON_ID, { recurrence: 'ODD_WEEKS' }, testUser());

        expect(written()).toMatchObject({ recurrence: 'ODD_WEEKS', isGenerated: false });
        expect(result.warnings.map((warning) => warning.code)).toEqual(['BLOCK_SPLIT']);
      });

      it('keeps a block lesson the engine’s when its dialog writes its weeks as they stood', async () => {
        // The dialog sends the window on every save. A room changed in a
        // card member's dialog must not leave the whole block refused.
        arrangeStored();
        arrangeBlock([franska()]);
        const dialog = { dayOfWeek: 1, startTime: '10:00', endTime: '11:00', roomId: FR_ROOM, recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null };

        const result = await service.update(LESSON_ID, dialog, testUser());
        expect(written()).not.toHaveProperty('isGenerated');
        expect(result.warnings).toEqual([]);

        // A lesson in no block is no different: the weeks as they stood are no change of them, so the save of a room leaves it the engine's
        // (granskaren g509, M-3: the dialog says "Fri för motorn" and used to hand the lesson over at Spara all the same).
        tx.masterLesson.update.mockClear();
        arrangeBlock([]);
        await service.update(LESSON_ID, dialog, testUser());
        expect(written()).not.toHaveProperty('isGenerated');
      });

      describe('the weeks the dialog writes, in no block', () => {
        const dialog = { dayOfWeek: 1, startTime: '10:00', endTime: '11:00', roomId: FR_ROOM, recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null };

        it.each([
          ['odd weeks', {}, { recurrence: 'ODD_WEEKS' as const }],
          ['a first day', {}, { startDate: '2026-09-01' }],
          ['a last day', {}, { endDate: '2026-12-18' }],
          ['no first day, where the lesson had one', { startDate: new Date('2026-08-17T00:00:00.000Z') }, { startDate: null }],
          ['no last day, where the lesson had one', { endDate: new Date('2026-12-18T00:00:00.000Z') }, { endDate: null }],
          ['another first day', { startDate: new Date('2026-08-17T00:00:00.000Z') }, { startDate: '2026-08-24' }],
        ])('hands the lesson to the school when the save writes %s: a window the engine cannot reproduce', async (_what, stored, windowWritten) => {
          arrangeStored(stored);
          arrangeBlock([]);

          await service.update(LESSON_ID, { ...dialog, ...windowWritten }, testUser());

          expect(written()).toMatchObject({ isGenerated: false });
        });

        it('leaves the lesson the engine’s when the save writes the dates it already has', async () => {
          arrangeStored({
            recurrence: 'EVEN_WEEKS',
            startDate: new Date('2026-08-17T00:00:00.000Z'),
            endDate: new Date('2026-12-18T00:00:00.000Z'),
          });
          arrangeBlock([]);

          await service.update(
            LESSON_ID,
            { ...dialog, recurrence: 'EVEN_WEEKS', startDate: '2026-08-17', endDate: '2026-12-18' },
            testUser(),
          );

          expect(written()).not.toHaveProperty('isGenerated');
        });

        it('locks a lesson the dialog moves and leaves it the engine’s: the lock is what keeps it, not the window it restated', async () => {
          arrangeStored();
          arrangeBlock([]);

          const result = await service.update(LESSON_ID, { ...dialog, dayOfWeek: 2 }, testUser());

          expect(written()).toMatchObject({ dayOfWeek: 2, isLocked: true });
          expect(written()).not.toHaveProperty('isGenerated');
          expect(result.lockedByMove).toBe(true);
        });

        it('gives the lesson back as Generera laid it on the undo of a move: the lock off, the weeks as they stood, no hand-over', async () => {
          // The undo sends the whole snapshot of the lesson as it stood before the move: its place, its weeks and its lock (off).
          arrangeStored({ dayOfWeek: 3, isLocked: true });
          arrangeBlock([]);

          const result = await service.update(LESSON_ID, { ...dialog, dayOfWeek: 1, isLocked: false }, testUser());

          expect(written()).toMatchObject({ dayOfWeek: 1, isLocked: false });
          expect(written()).not.toHaveProperty('isGenerated');
          expect(result.lockedByMove).toBeUndefined();
        });

        it('leaves the lesson the engine’s when only the room changes and the save carries every field', async () => {
          arrangeStored();
          const raw = arrangeBlock([]);

          await service.update(LESSON_ID, dialog, testUser());

          expect(written()).not.toHaveProperty('isGenerated');
          // Nothing moved and no window changed: no block is asked about.
          expect(blockReads(raw)).toBe(0);
        });

        it.each([
          ['a timestamp at midnight UTC', '2026-08-17T00:00:00.000Z', '2026-12-18T00:00:00.000Z'],
          ['a late evening with an offset', '2026-08-17T23:59:59+02:00', '2026-12-18T23:59:59+02:00'],
        ])('leaves the lesson the engine’s when the dates it already has are sent as %s: the day is the window, whatever the clock after it says', async (_form, startDate, endDate) => {
          arrangeStored({
            recurrence: 'EVEN_WEEKS',
            startDate: new Date('2026-08-17T00:00:00.000Z'),
            endDate: new Date('2026-12-18T00:00:00.000Z'),
          });
          arrangeBlock([]);

          await service.update(LESSON_ID, { ...dialog, recurrence: 'EVEN_WEEKS', startDate, endDate }, testUser());

          expect(written()).not.toHaveProperty('isGenerated');
          expect(written()).not.toHaveProperty('isLocked');
        });

        it('hands a lesson that stays on the tray to the school when the save writes other weeks for it', async () => {
          // A window written on a lesson nobody stands in is as much a window the engine cannot reproduce as on a placed one.
          arrangeStored({ isParked: true });
          arrangeBlock([]);

          await service.update(LESSON_ID, { ...dialog, recurrence: 'ODD_WEEKS' }, testUser());

          expect(written()).toMatchObject({ recurrence: 'ODD_WEEKS', isGenerated: false });
        });

        it('locks a lesson the dialog gives another length, and leaves it the engine’s: a longer lesson is a move like any other', async () => {
          arrangeStored();
          arrangeBlock([]);

          const result = await service.update(LESSON_ID, { ...dialog, endTime: '11:30' }, testUser());

          expect(written()).toMatchObject({ endTime: expect.anything(), isLocked: true });
          expect(written()).not.toHaveProperty('isGenerated');
          expect(result.lockedByMove).toBe(true);
        });
      });

      it('changes no owner and sets no lock when the dialog moves a lesson that is already apart: it left no card, as for any PATCH', async () => {
        // The dialog's every save carries the weeks. A lesson of a block that stands in no card, moved on, is held by nothing the dialog can say:
        // the next Generera places the block again, as it does after a drag (the PATCH above). Written here so that the day this changes, it changes on purpose.
        arrangeStored({ dayOfWeek: 3 });
        arrangeBlock([franska()]);
        const dialog = { dayOfWeek: 4, startTime: '10:00', endTime: '11:00', recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null };

        const result = await service.update(LESSON_ID, dialog, testUser());

        expect(written()).not.toHaveProperty('isGenerated');
        expect(written()).not.toHaveProperty('isLocked');
        expect(result.lockedByMove).toBeUndefined();
        expect(result.warnings).toEqual([]);
      });

      it('puts a member back from the tray beside its card as the card’s', async () => {
        arrangeStored({ isParked: true });
        arrangeBlock([franska()]);

        await service.update(LESSON_ID, { isParked: false }, testUser());

        expect(written()).toMatchObject({ isParked: false, isGenerated: true });
      });

      it('splits the block when a member set aside from its card comes back from the tray somewhere else', async () => {
        // Tyska was parked from Monday 10:00, where Franska still stands, and
        // is dragged from Parkering to Wednesday: it left the card as a drag
        // would have taken it, so the next generation must refuse the block
        // rather than put Tyska back beside Franska unasked.
        arrangeStored({ isParked: true });
        arrangeBlock([franska()]);

        const result = await service.update(LESSON_ID, { isParked: false, dayOfWeek: 3 }, testUser());

        expect(written()).toMatchObject({ isParked: false, dayOfWeek: 3, isGenerated: false });
        expect(result.warnings).toContainEqual({ code: 'BLOCK_SPLIT', params: { block: 'Språkval åk 7' } });
      });

      it('changes no owner for a lesson back from the tray whose remembered slot holds none of its block', async () => {
        // The card moved on while Tyska was parked: there is no card it left.
        arrangeStored({ isParked: true });
        arrangeBlock([franska({ dayOfWeek: 2 })]);

        const result = await service.update(LESSON_ID, { isParked: false, dayOfWeek: 3 }, testUser());

        expect(written()).not.toHaveProperty('isGenerated');
        expect(result.warnings).toEqual([]);
      });

      it('asks nothing of an edit that moves no lesson, sets one aside, or edits one on the tray', async () => {
        arrangeStored();
        const raw = arrangeBlock([franska()]);

        await service.update(LESSON_ID, { roomId: FR_ROOM }, testUser());
        await service.update(LESSON_ID, { isParked: true, dayOfWeek: 2 }, testUser());
        arrangeStored({ isParked: true });
        await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());

        expect(blockReads(raw)).toBe(0);
        for (const [call] of tx.masterLesson.update.mock.calls as Array<[{ data: Row }]>) {
          expect(call.data).not.toHaveProperty('isGenerated');
        }
      });

      it('leaves a lesson in no block, or alone in its block, as any lesson', async () => {
        arrangeStored();
        const raw = arrangeBlock([]);
        const alone = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());
        // A block whose other members have no placed lesson: one row of nulls.
        arrangeBlock([{ blockId: BLOCK_ID, name: 'Språkval åk 7', ...Object.fromEntries(
          ['id', 'studentGroupId', 'subjectId', 'dayOfWeek', 'startTime', 'endTime', 'recurrence', 'startDate', 'endDate', 'isGenerated', 'isLocked'].map((key) => [key, null]),
        ) }]);
        const lone = await service.update(LESSON_ID, { dayOfWeek: 2 }, testUser());

        expect(blockReads(raw)).toBe(1);
        for (const [call] of tx.masterLesson.update.mock.calls as Array<[{ data: Row }]>) {
          expect(call.data).not.toHaveProperty('isGenerated');
        }
        expect([...alone.warnings, ...lone.warnings]).toEqual([]);
      });
    });

    describe('moveBlockCard', () => {
      /** Tyska för Ty7 and Franska för Fr7, one card on Monday 10:00–11:00. */
      const tyska = (overrides: Record<string, unknown> = {}) => ({
        ...lessonRecord(),
        isGenerated: true,
        subject: { name: 'Tyska' },
        studentGroup: { name: 'Ty7' },
        school: { id: SCHOOL_ID, timezone: 'Europe/Stockholm', _count: { academicYears: 1 } },
        ...overrides,
      });
      const franskaLesson = (overrides: Record<string, unknown> = {}) =>
        tyska({
          id: FR_LESSON,
          studentGroupId: FR_GROUP,
          subjectId: FR_SUBJECT,
          teacherId: FR_TEACHER,
          roomId: FR_ROOM,
          subject: { name: 'Franska' },
          studentGroup: { name: 'Fr7' },
          ...overrides,
        });
      const posts = [
        { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID, blockId: BLOCK_ID },
        { studentGroupId: FR_GROUP, subjectId: FR_SUBJECT, blockId: BLOCK_ID },
      ];
      /** The card's lessons for the read by id, `day` for the clash scan; the block's other lessons. */
      const arrangeCard = (card: Row[], day: Row[] = [], blockPosts: Row[] = posts, siblings: Row[] = [franska()]) => {
        arrangeBlock(siblings);
        tx.masterLesson.findMany.mockImplementation((query: Query = {}) =>
          query.where && 'id' in query.where && (query.where.id as Row).in
            ? answerRows(card)(query)
            : answerRows(day)(query),
        );
        tx.teachingRequirement.findMany.mockImplementation((query: Query = {}) =>
          Promise.resolve(query.select && 'blockId' in query.select ? blockPosts : []),
        );
        tx.masterLesson.updateMany.mockResolvedValue({ count: card.length });
      };
      const move = (dto: Record<string, unknown> = {}) =>
        service.moveBlockCard(
          { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00', ...dto } as never,
          testUser(),
        );

      /**
       * The two reads of a block a moved card makes. The card's own: whether the block stands on another's times (sameTimesAsBlockId, sameTimes). And
       * the one it ends with (låset vid en flytt: lockBlock's own write): the block's members, whose lessons are the block's to lock.
       */
      const blockRead = (linked: Row | null, members: Row = {}) =>
        tx.teachingBlock.findUnique.mockImplementation((query: Query = {}) =>
          Promise.resolve(
            query.select && 'requirements' in query.select
              ? { id: BLOCK_ID, schoolId: SCHOOL_ID, academicYearId: YEAR_ID, requirements: [], sameTimesAs: null, sameTimes: [], ...members }
              : linked,
          ),
        );
      beforeEach(() => blockRead(null));

      it('refuses a card whose lessons a run wrote from a block\u2019s förläggning (LESSON_IS_PLACED), before anything is written', async () => {
        // One member's lesson is enough: the card is the block's, which the next Generera writes again at its day and start.
        arrangeCard([tyska(), franskaLesson({ fromPlacement: true })]);

        await expect(move()).rejects.toMatchObject({ response: expect.objectContaining({ code: 'LESSON_IS_PLACED' }) });
        expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
        expect(tx.scheduleChangeLog.create).not.toHaveBeenCalled();
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
        // The same card not written from a förläggning moves as it always did.
        tx.masterLesson.findMany.mockReset();
        arrangeCard([tyska({ fromPlacement: false }), franskaLesson({ fromPlacement: false })]);
        await expect(move()).resolves.toBeDefined();
        expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
      });

      it('asks of the whole card as one move whether a class is left with no lesson before a rast that asks for one, and not of a card that stays or a caller that asks itself (L2c)', async () => {
        const warning = { code: 'NO_LESSON_BEFORE_RAST' as const, params: { className: 'Ty7', day: 2, rast: 'Rasten' } };
        const asked = jest.spyOn(weekRulesOfAWrite, 'rastBeforeWarnings').mockResolvedValue([warning]);
        try {
          arrangeCard([tyska({ fromPlacement: false }), franskaLesson({ fromPlacement: false })]);
          const moved = await move();
          expect(moved.warnings).toContainEqual(warning);
          // Once for the card, with both its lessons as they now stand, and the time both stood on.
          const stood = { dayOfWeek: 1, startMinutes: 600, endMinutes: 660 };
          expect(asked.mock.calls.map((call) => call.slice(2))).toEqual([
            [
              YEAR_ID,
              [expect.objectContaining({ id: LESSON_ID, dayOfWeek: 2, startTime: '09:00' }), expect.objectContaining({ id: FR_LESSON, dayOfWeek: 2, startTime: '09:00' })],
              new Map([
                [LESSON_ID, stood],
                [FR_LESSON, stood],
              ]),
            ],
          ]);
          asked.mockClear();
          await move({ dayOfWeek: 1, startTime: '10:00', endTime: '11:00' });
          await service.moveBlockCardIn(tx as never, { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never, testUser(), undefined, undefined, { rastByCaller: true });
          expect(asked).not.toHaveBeenCalled();
        } finally {
          asked.mockRestore();
        }
      });

      it('asks once for the card, of both its lessons, whether their rows now stand on a parked lesson’s; not without one, nor for a caller that asks itself (PARKED_ROWS_MET)', async () => {
        const warning = { code: 'PARKED_ROWS_MET' as const, params: { kind: 'ROOM' as const, lesson: 'Idrott · 7A', count: 1, date: '2026-08-10', explain: 'yes' as const } };
        const asked = jest.spyOn(parkedClashes, 'parkedRowsWarnings').mockResolvedValue([warning]);
        try {
          tx.calendarLesson.findMany.mockResolvedValue([{ id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') }]);
          const school = (parked: number) => ({ school: { id: SCHOOL_ID, timezone: 'Europe/Stockholm', _count: { academicYears: 1, masterLessons: parked } } });
          /** The card in a school in Direkt that has answered for it, so that each member's published lesson is carried along (the reads are set after the card, whose arranging sets its own). */
          const card = (parked: number) => {
            arrangeCard([tyska(school(parked)), franskaLesson(school(parked))]);
            tx.$queryRaw.mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) =>
              /direct_reach_facts/.test(query.sql ?? query.strings?.join('?') ?? '')
                ? [{ publishedAt: new Date('2026-08-01T10:00:00Z'), validFrom: new Date('2026-08-01T00:00:00Z'), validTo: new Date('2027-06-11T00:00:00Z'), acknowledgedAt: new Date('2026-08-02T10:00:00Z'), answered: true }]
                : [{ mode: 'DIRECT' }],
            );
          };
          const moveIn = (options?: { parkedByCaller: true }) =>
            service.moveBlockCardIn(tx as never, { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never, testUser(), undefined, undefined, options);
          card(1);
          const moved = await move();
          expect(moved.propagatedLessons).toBeGreaterThan(0);
          expect(moved.warnings).toContainEqual(warning);
          expect(asked.mock.calls.map((call: unknown[]) => call[2])).toEqual([{ academicYearId: YEAR_ID, movedLessonIds: [LESSON_ID, FR_LESSON] }]);
          asked.mockClear();
          card(1);
          expect((await moveIn({ parkedByCaller: true })).propagatedLessons).toBeGreaterThan(0);
          card(0);
          expect((await moveIn()).propagatedLessons).toBeGreaterThan(0);
          expect(asked).not.toHaveBeenCalled();
        } finally {
          asked.mockRestore();
        }
      });

      it('goes through with the judge’s lunch warning, said once for the card’s lessons (L1)', async () => {
        const judged = judgeThatWarns();
        try {
          arrangeCard([tyska({ fromPlacement: false }), franskaLesson({ fromPlacement: false })]);
          const moved = await move();
          expect(moved.warnings).toContainEqual({ code: 'LUNCH_BREAK_TAKEN', params: BREAK_TAKEN });
          expect(moved.warnings.filter((warning) => warning.code === 'LUNCH_BREAK_TAKEN')).toHaveLength(1);
        } finally {
          judged.mockRestore();
        }
      });

      it('asks the judge as a caller that writes, so that a card moved into the lunch window takes the weekday\'s lunch lock beside a hand edit (g557 L-3, g568)', async () => {
        const judged = jest.spyOn(judgeModule, 'judgeLessons');
        try {
          arrangeCard([tyska({ fromPlacement: false }), franskaLesson({ fromPlacement: false })]);
          await expect(move()).resolves.toBeDefined();
          expect(judged).toHaveBeenCalled();
          expect(judged.mock.calls[0]![4]).toEqual({ forWrite: true });
        } finally {
          judged.mockRestore();
        }
      });

      it('holds the block’s other lessons with the card’s, in ONE statement in id order and before the card is judged: the weekday’s lunch lock it takes is followed by writes to them (the block is locked whole, a lesson that lands beside it joins), and a hand edit of one of them holds its row before it asks for that lock (g568b)', async () => {
        const judged = jest.spyOn(judgeModule, 'judgeLessons');
        try {
          arrangeCard([tyska({ fromPlacement: false }), franskaLesson({ fromPlacement: false })]);
          await expect(move()).resolves.toBeDefined();
          const text = (call: unknown[]) => (Array.isArray(call[0]) ? (call[0] as readonly string[]).join('?') : String((call[0] as { sql?: string; strings?: readonly string[] })?.sql ?? (call[0] as { strings?: readonly string[] })?.strings?.join('?') ?? ''));
          const holds = (tx.$queryRaw as jest.Mock).mock.calls.filter((call) => text(call).includes('FOR NO KEY UPDATE') && text(call).includes('"TeachingBlocks"'));
          expect(holds).toHaveLength(1);
          expect(text(holds[0]!)).toMatch(/ORDER BY held\."id" FOR NO KEY UPDATE/);
          expect(holds[0]!.slice(1)).toEqual([[LESSON_ID, FR_LESSON], LESSON_ID]);
          const heldAt = (tx.$queryRaw as jest.Mock).mock.invocationCallOrder[(tx.$queryRaw as jest.Mock).mock.calls.indexOf(holds[0]!)]!;
          expect(heldAt).toBeLessThan(judged.mock.invocationCallOrder[0]!);
          expect(heldAt).toBeLessThan(tx.masterLesson.updateMany.mock.invocationCallOrder[0]!);
        } finally {
          judged.mockRestore();
        }
      });

      it('P5: refuses a card whose move reached published lessons before the school has answered, and the whole card goes back', async () => {
        const facts = (answered: boolean) => [
          {
            publishedAt: new Date('2026-08-01T10:00:00Z'),
            validFrom: new Date('2026-08-01T00:00:00Z'),
            validTo: new Date('2027-06-11T00:00:00Z'),
            acknowledgedAt: answered ? new Date('2026-08-02T10:00:00Z') : null,
            answered,
          },
        ];
        const answerWith = (rows: unknown[]) =>
          tx.$queryRaw.mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) =>
            /direct_reach_facts/.test(query.sql ?? query.strings?.join('?') ?? '') ? rows : [{ mode: 'DIRECT' }],
          );
        // Each member has one published lesson that the card's move carries to the new day.
        tx.calendarLesson.findMany.mockResolvedValue([{ id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') }]);
        arrangeCard([tyska(), franskaLesson()]);
        answerWith(facts(false));
        await expect(move()).rejects.toMatchObject({ response: expect.objectContaining({ code: 'DIRECT_REACH_UNANSWERED' }) });
        // Nobody is told: the notices are sent after the guard, and the guard threw.
        expect(notifications.notifyUsers).not.toHaveBeenCalled();
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
        // A caller that writes more than one card adds up what they reach and asks once itself (the card split, E6-5): the card move says the count and asks nothing.
        const reach = { total: 1 };
        await service.moveBlockCardIn(tx as never, { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never, testUser(), undefined, reach);
        expect(reach.total).toBe(3);

        arrangeCard([tyska(), franskaLesson()]);
        answerWith(facts(true));
        await expect(move()).resolves.toMatchObject({ propagatedLessons: expect.any(Number) });
        expect(notifications.notifyUsers).toHaveBeenCalled();
      });

      it('puts the members whose published lessons moved on the list it is given, and tells nobody itself: a request that moves many lessons tells every person once (Flera på en gång, g535 L-7)', async () => {
        tx.calendarLesson.findMany.mockResolvedValue([{ id: CAL_LESSON_ID, date: new Date('2026-08-10T00:00:00.000Z') }]);
        arrangeCard([tyska(), franskaLesson()]);
        tx.$queryRaw.mockImplementation(async (query: { sql?: string; strings?: readonly string[] }) =>
          /direct_reach_facts/.test(query.sql ?? query.strings?.join('?') ?? '')
            ? [{ publishedAt: new Date('2026-08-01T10:00:00Z'), validFrom: new Date('2026-08-01T00:00:00Z'), validTo: new Date('2027-06-11T00:00:00Z'), acknowledgedAt: new Date('2026-08-02T10:00:00Z'), answered: true }]
            : [{ mode: 'DIRECT' }],
        );
        const told: Array<{ id: string }> = [];
        await service.moveBlockCardIn(tx as never, { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never, testUser(), told as never);
        expect(notifications.notifyUsers).not.toHaveBeenCalled();
        expect(told.map((lesson) => lesson.id)).toEqual([LESSON_ID, FR_LESSON]);
      });

      it('moveBlockCardIn holds a card to its start being before its end as moveBlockCard does, before it reads a lesson (g545)', async () => {
        arrangeCard([tyska(), franskaLesson()]);
        await expect(
          service.moveBlockCardIn(tx as never, { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '10:00', endTime: '09:00' } as never, testUser()),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
      });

      it('says the exemption a moved member loses, and nothing of the kind for a card that stays (Undantag med flit)', async () => {
        arrangeCard([tyska({ isLocked: true, exemptFrom: ['FRAME'] }), franskaLesson()]);
        const moved = await move();
        expect(moved.warnings).toEqual(expect.arrayContaining([{ code: 'EXEMPTION_ENDED', params: { rules: 'FRAME' } }]));
        // The same card put where it stands is no move, and loses nothing.
        tx.masterLesson.findMany.mockReset();
        arrangeCard([tyska({ isLocked: true, exemptFrom: ['FRAME'] }), franskaLesson()]);
        const stayed = await move({ dayOfWeek: 1, startTime: '10:00', endTime: '11:00' });
        expect(stayed.warnings.filter((warning) => warning.code === 'EXEMPTION_ENDED')).toEqual([]);
      });

      it('moves every member in one statement held to the slot it was read in, and leaves the owner be', async () => {
        arrangeCard([tyska(), franskaLesson()]);

        const result = await move();

        expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({
          where: {
            id: { in: [LESSON_ID, FR_LESSON] },
            dayOfWeek: 1,
            startTime: t('10:00'),
            endTime: t('11:00'),
            recurrence: 'ALL_WEEKS',
            startDate: null,
            endDate: null,
            isParked: false,
          },
          data: { dayOfWeek: 2, startTime: t('09:00'), endTime: t('10:00') },
        });
        expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
        expect(result.lessons.map((lesson) => [lesson.id, lesson.dayOfWeek, lesson.startTime])).toEqual([
          [LESSON_ID, 2, '09:00'],
          [FR_LESSON, 2, '09:00'],
        ]);
        expect(tx.scheduleChangeLog.create).toHaveBeenCalledTimes(2);
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
        // Every lesson the card moved, the lessons that followed it included, and nothing else.
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [LESSON_ID, FR_LESSON] });
      });

      describe('låset vid en flytt (E4): a card moved by hand locks its block whole', () => {
        // The generation refuses a block with some lessons locked and the rest still to place (BLOCK_PARTLY_LOCKED), so the lock a moved card gets
        // is the block's: every placed lesson of every member, as lockBlock does it, and the next Generera keeps the block where the hand put it.
        const OTHER_CARD = () => lessonRecord({ id: OTHER_LESSON_ID, dayOfWeek: 3, startTime: t('13:00'), endTime: t('14:00') });
        const arrangeBlockRead = (over: Record<string, unknown> = {}) =>
          blockRead(
            { sameTimesAsBlockId: null, sameTimes: [] },
            { requirements: posts.map(({ studentGroupId, subjectId }) => ({ studentGroupId, subjectId })), ...over },
          );

        it('locks every placed lesson of the block that is not locked, the card\'s and the block\'s other cards, and says so', async () => {
          arrangeCard([tyska(), franskaLesson()], [tyska(), franskaLesson(), OTHER_CARD(), lessonRecord({ id: CAL_LESSON_ID, isParked: true })]);
          arrangeBlockRead();

          const result = await move();

          expect(tx.masterLesson.updateMany).toHaveBeenLastCalledWith({
            where: { id: { in: [LESSON_ID, FR_LESSON, OTHER_LESSON_ID] } },
            data: { isLocked: true },
          });
          expect(result.lockedByMove).toBe(true);
          expect(result.lockedLessonIds).toEqual([LESSON_ID, FR_LESSON, OTHER_LESSON_ID]);
          // The answer's lessons are the card's, as they stand now: locked.
          expect(result.lessons.map((lesson) => [lesson.id, lesson.isLocked])).toEqual([
            [LESSON_ID, true],
            [FR_LESSON, true],
          ]);
          // One row for the move of each member and one for each lock, so the undo has what it needs; and one notice, naming every lesson that changed.
          expect(tx.scheduleChangeLog.create).toHaveBeenCalledTimes(5);
          await afterCommit();
          expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledTimes(1);
          expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: expect.arrayContaining([LESSON_ID, FR_LESSON, OTHER_LESSON_ID]) });
        });

        it('says nothing of a lock when the whole block was locked already', async () => {
          arrangeCard([tyska({ isLocked: true }), franskaLesson({ isLocked: true })], [tyska({ isLocked: true }), franskaLesson({ isLocked: true }), { ...OTHER_CARD(), isLocked: true }]);
          arrangeBlockRead();

          const result = await move();

          expect(result.lockedLessonIds).toEqual([]);
          expect(result).not.toHaveProperty('lockedByMove');
          expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
        });

        it('locks nothing for a card dropped where it stood: that is no move', async () => {
          arrangeCard([tyska(), franskaLesson()], [tyska(), franskaLesson(), OTHER_CARD()]);
          arrangeBlockRead();

          const result = await move({ dayOfWeek: 1, startTime: '10:00', endTime: '11:00' });

          expect(result.lockedLessonIds).toEqual([]);
          expect(result).not.toHaveProperty('lockedByMove');
          expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
        });

        it('takes the block on the same times with it, as lockBlock does: the generation takes the two as one', async () => {
          const SPRING_GROUP = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
          const SPRING_SUBJECT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
          arrangeCard([tyska(), franskaLesson()], [tyska(), franskaLesson(), OTHER_CARD()]);
          arrangeBlockRead({ sameTimes: [{ requirements: [{ studentGroupId: SPRING_GROUP, subjectId: SPRING_SUBJECT }] }] });

          await move();

          const read = tx.masterLesson.findMany.mock.calls.map((call) => (call as [Query])[0]).find((query) => query.where && 'OR' in query.where && 'academicYearId' in query.where);
          expect(read!.where!.OR).toEqual([
            { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID },
            { studentGroupId: FR_GROUP, subjectId: FR_SUBJECT },
            { studentGroupId: SPRING_GROUP, subjectId: SPRING_SUBJECT },
          ]);
        });
      });

      describe('the board’s rules (En domare med ord)', () => {
        const ramtid = [{ minGradeLevel: 7, maxGradeLevel: 9, dayOfWeek: null, startTime: t('08:00'), endTime: t('10:30') }];
        const classes = () => [
          { id: GROUP_ID, gradeLevel: 7, halfOfId: null },
          { id: FR_GROUP, gradeLevel: 7, halfOfId: null },
        ];

        it('holds a card to the stage’s ramtid at the day and clock it lands on, and writes nothing', async () => {
          tx.frameTime.findMany.mockResolvedValue(ramtid);
          tx.studentGroup.findMany.mockResolvedValue(classes());
          arrangeCard([tyska(), franskaLesson()]);

          // Inside the day: moved.
          await expect(move({ dayOfWeek: 2, startTime: '09:00', endTime: '10:00' })).resolves.toBeDefined();
          tx.masterLesson.updateMany.mockClear();
          // Past 10:30: every member is outside the frame, and the card is refused as one.
          await expect(move({ dayOfWeek: 2, startTime: '10:00', endTime: '11:00' })).rejects.toMatchObject(refusedAs('FRAME'));
          expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
        });

        it('holds a card dropped on the same clock of another day to the rules of that day', async () => {
          // The week's rows on whole årskurser: Tuesday 10:00-11:00 is closed to the seventh.
          tx.studentGroup.findMany.mockResolvedValue(classes());
          tx.availabilityConstraint.findMany.mockImplementation((query: Query = {}) =>
            Promise.resolve(
              query.where?.resourceType === 'GRADE_LEVEL'
                ? [{ resourceType: 'GRADE_LEVEL', userId: null, roomId: null, studentGroupId: null, minGradeLevel: 7, maxGradeLevel: 7, dayOfWeek: 2, date: null, startTime: t('10:00'), endTime: t('11:00') }]
                : [],
            ),
          );
          arrangeCard([tyska(), franskaLesson()]);

          await expect(move({ dayOfWeek: 2, startTime: '10:00', endTime: '11:00' })).rejects.toMatchObject(refusedAs('GRADE_RULE'));
          expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
        });

        it('asks nothing of the board for a card dropped where it stood (låt stå)', async () => {
          // The card stands at Monday 10:00-11:00, past the ramtid, and is dropped there: it moves nothing.
          tx.frameTime.findMany.mockResolvedValue(ramtid);
          tx.studentGroup.findMany.mockResolvedValue(classes());
          arrangeCard([tyska(), franskaLesson()]);

          await expect(move({ dayOfWeek: 1, startTime: '10:00', endTime: '11:00' })).resolves.toBeDefined();
        });
      });

      it('holds the card against the rest of the day with its own lessons left out of where they stood', async () => {
        // Franska's teacher already teaches matematik on Tuesday at 09:00; the
        // card's own lessons, still on Monday, are not in the way.
        arrangeCard(
          [tyska(), franskaLesson()],
          [
            franskaLesson({ dayOfWeek: 2, startTime: t('09:00'), endTime: t('10:00') }),
            otherLesson({ teacherId: FR_TEACHER, startTime: t('09:00'), endTime: t('10:00') }),
          ],
        );

        await expect(move()).rejects.toMatchObject(refusedAs('TEACHER'));
        const scan = (tx.masterLesson.findMany.mock.calls as Array<[Query]>).find(
          ([query]) => query.where && 'dayOfWeek' in query.where,
        )![0];
        expect(scan.where!.id).toEqual({ notIn: [LESSON_ID, FR_LESSON] });
        expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
      });

      it('holds the members against each other at the new slot, naming the clash once', async () => {
        arrangeCard([tyska(), franskaLesson({ roomId: ROOM_ID })]);

        const refusal = await move().catch((error: unknown) => error);

        expect(refusal).toBeInstanceOf(ConflictException);
        expect((refusal as ConflictException).message).toBe(
          'Tyska för Ty7: Salen är redan upptagen av Franska Fr7 tisdag 09:00–10:00.',
        );
      });

      it('refuses lessons that are not one block’s card', async () => {
        arrangeCard([tyska(), franskaLesson()], [], [posts[0]!, { ...posts[1]!, blockId: null }]);
        await expect(move()).rejects.toMatchObject({ response: { code: 'NOT_A_BLOCK_CARD' } });

        arrangeCard([tyska(), franskaLesson()], [], [posts[0]!, { ...posts[1]!, blockId: '18181818-1818-4818-8818-181818181818' }]);
        await expect(move()).rejects.toMatchObject({ response: { code: 'NOT_A_BLOCK_CARD' } });

        // Two lessons of one member are not two members.
        arrangeCard([tyska(), tyska({ id: FR_LESSON })]);
        await expect(move()).rejects.toMatchObject({ response: { code: 'NOT_A_BLOCK_CARD' } });
        expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
      });

      it('refuses lessons of two läsår as no card', async () => {
        arrangeCard([tyska(), franskaLesson({ academicYearId: '19191919-1919-4919-8919-191919191919' })]);

        await expect(move()).rejects.toMatchObject({ response: { code: 'NOT_A_BLOCK_CARD' } });
      });

      it('refuses a card with a lesson more than the page named, or one gone since, as stale', async () => {
        // Spanska joined the card after the page read it.
        arrangeCard([tyska(), franskaLesson()], [], posts, [
          franska(),
          franska({ id: '18181818-1818-4818-8818-181818181818', studentGroupId: '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a' }),
        ]);
        await expect(move()).rejects.toMatchObject({ response: { code: 'BLOCK_CARD_STALE' } });

        arrangeCard([tyska()]);
        await expect(move()).rejects.toMatchObject({ response: { code: 'BLOCK_CARD_STALE' } });
        expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
      });

      it('gives a member the card lands beside the card’s owner, as a lesson moved onto a card takes it', async () => {
        const SPANSKA = '18181818-1818-4818-8818-181818181818';
        // Spanska was moved alone to Tuesday 09:00 before: the school's.
        arrangeCard([tyska(), franskaLesson()], [], posts, [
          franska(),
          franska({ id: SPANSKA, studentGroupId: '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a', dayOfWeek: 2, startTime: '09:00', endTime: '10:00', isGenerated: false }),
        ]);

        const result = await move();

        expect(tx.masterLesson.updateMany).toHaveBeenLastCalledWith({
          where: { id: { in: [SPANSKA] } },
          data: { isGenerated: true },
        });
        // What the undo must leave behind, with the owner it had.
        expect(result.joined).toEqual([{ id: SPANSKA, isGenerated: false }]);
        // The lesson the card took in did not move, but its owner changed, and the others' boards hear of it (g465 L-2).
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: expect.arrayContaining([SPANSKA]) });
      });

      it('answers a lesson it lands beside as taken in even when its owner stays, for the undo to leave', async () => {
        const SPANSKA = '18181818-1818-4818-8818-181818181818';
        arrangeCard([tyska(), franskaLesson()], [], posts, [
          franska(),
          franska({ id: SPANSKA, studentGroupId: '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a', dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }),
        ]);

        const result = await move();

        expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
        expect(result.joined).toEqual([{ id: SPANSKA, isGenerated: true }]);
      });

      it('lets an undo leave behind what the move took in, with its owner back, and the card is not stale', async () => {
        const SPANSKA = '18181818-1818-4818-8818-181818181818';
        // The card stands on Tuesday 09:00 with Spanska, which it took in: the
        // undo moves Tyska and Franska back to Monday and leaves Spanska.
        const here = { dayOfWeek: 2, startTime: t('09:00'), endTime: t('10:00') };
        arrangeCard([tyska(here), franskaLesson(here)], [], posts, [
          franska({ dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }),
          franska({ id: SPANSKA, studentGroupId: '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a', dayOfWeek: 2, startTime: '09:00', endTime: '10:00' }),
        ]);

        // Without it named, Spanska is a lesson more than the page named.
        await expect(move({ dayOfWeek: 1, startTime: '10:00', endTime: '11:00' })).rejects.toMatchObject({
          response: { code: 'BLOCK_CARD_STALE' },
        });
        tx.masterLesson.updateMany.mockClear();

        const result = await move({
          dayOfWeek: 1,
          startTime: '10:00',
          endTime: '11:00',
          leave: [{ id: SPANSKA, isGenerated: false }],
        });

        expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({
          where: { id: { in: [SPANSKA] } },
          data: { isGenerated: false },
        });
        expect(result.joined).toEqual([]);
        // The lesson the undo leaves with its owner back is told of too (g465 L-2).
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: expect.arrayContaining([SPANSKA]) });
      });

      it('gives no owner back to a lesson named to leave that has since moved away from the card', async () => {
        const SPANSKA = '18181818-1818-4818-8818-181818181818';
        // Spanska was moved to Wednesday by hand after the move the undo reverses.
        arrangeCard([tyska(), franskaLesson()], [], posts, [
          franska(),
          franska({ id: SPANSKA, studentGroupId: '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a', dayOfWeek: 3 }),
        ]);

        await move({ leave: [{ id: SPANSKA, isGenerated: false }] });

        expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
      });

      it('refuses a lesson both moved and left behind as no card', async () => {
        arrangeCard([tyska(), franskaLesson()]);

        await expect(move({ leave: [{ id: FR_LESSON, isGenerated: true }] })).rejects.toMatchObject({
          response: { code: 'NOT_A_BLOCK_CARD' },
        });
      });

      it('refuses a card whose lessons no longer stand together, before and at the write', async () => {
        arrangeCard([tyska(), franskaLesson({ startTime: t('10:05'), endTime: t('11:05') })]);
        await expect(move()).rejects.toMatchObject({ response: { code: 'BLOCK_CARD_STALE' } });

        arrangeCard([tyska(), franskaLesson({ isParked: true })]);
        await expect(move()).rejects.toMatchObject({ response: { code: 'BLOCK_CARD_STALE' } });

        // Moved by someone else between the read and the write.
        arrangeCard([tyska(), franskaLesson()]);
        tx.masterLesson.updateMany.mockResolvedValue({ count: 1 });
        await expect(move()).rejects.toMatchObject({ response: { code: 'BLOCK_CARD_STALE' } });
        expect(tx.scheduleChangeLog.create).not.toHaveBeenCalled();
      });

      describe("a post alone in its block on another's times (Dela i halvklass, ett ämne)", () => {
        // Tyska read in turn, say: Ty7 in the autumn (Språkval åk 7, one post),
        // Fr7 in the spring (a block of one post on its times).
        const SPRING_BLOCK = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
        const VT = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
        const autumn = { endDate: new Date('2027-01-10T00:00:00Z') };
        const springWeeks = { startDate: new Date('2027-01-11T00:00:00Z') };
        const spring = tyska({ id: VT, studentGroupId: FR_GROUP, studentGroup: { name: 'Fr7' }, ...springWeeks });
        /** block-lessons.ts' read of a block with no other post, or one whose other post has no placed lesson. */
        const noSiblings = (otherPostId: string | null) => [
          franska({ otherPostId, id: null, studentGroupId: null, subjectId: null, dayOfWeek: null, startTime: null, endTime: null, recurrence: null, isGenerated: null, isLocked: null }),
        ];
        const arrangeHalves = (block: Row[], linked: Row | null) => {
          arrangeCard([tyska(autumn), spring], [spring], [posts[0]!], block);
          blockRead(linked);
          tx.teachingRequirement.findMany.mockImplementation((query: Query = {}) =>
            Promise.resolve(
              query.select && 'blockId' in query.select
                ? [posts[0]]
                : query.where?.blockId === SPRING_BLOCK
                  ? [{ studentGroupId: FR_GROUP, subjectId: SUBJECT_ID }]
                  : [],
            ),
          );
          tx.masterLesson.updateMany.mockImplementation((query: Query) =>
            Promise.resolve({ count: ((query.where?.id as Row | undefined)?.in as unknown[] | undefined)?.length ?? 0 }),
          );
        };
        const moveOne = () =>
          service.moveBlockCard(
            { lessonIds: [LESSON_ID], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never,
            testUser(),
          );

        it("moves a card of its one lesson with the other half's lesson at the same day and clock", async () => {
          arrangeHalves(noSiblings(null), { sameTimesAsBlockId: null, sameTimes: [{ id: SPRING_BLOCK }] });

          const result = await moveOne();

          expect(result.lessons.map((lesson) => [lesson.id, lesson.dayOfWeek, lesson.startTime])).toEqual([
            [LESSON_ID, 2, '09:00'],
            [VT, 2, '09:00'],
          ]);
          expect(result.followed).toEqual([VT]);
          expect(tx.masterLesson.updateMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: expect.objectContaining({ id: { in: [VT] }, startDate: springWeeks.startDate }) }),
          );
          // The lesson that followed the card is a lesson the card moved: the others read it, too.
          await afterCommit();
          expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [LESSON_ID, VT] });
        });

        it('refuses one lesson of a block that has another post, placed or not, as no card', async () => {
          arrangeHalves(noSiblings(FR_LESSON), { sameTimesAsBlockId: null, sameTimes: [{ id: SPRING_BLOCK }] });

          await expect(moveOne()).rejects.toMatchObject({ response: { code: 'NOT_A_BLOCK_CARD' } });
          expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
        });

        it("refuses one lesson of a post alone in a block on nobody's times as no card", async () => {
          arrangeHalves(noSiblings(null), { sameTimesAsBlockId: null, sameTimes: [] });

          await expect(moveOne()).rejects.toMatchObject({ response: { code: 'NOT_A_BLOCK_CARD' } });
          expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
        });
      });

      describe('a block on the same times (a term split: the spring on the autumn)', () => {
        const SPRING_BLOCK = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
        const VT_A = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
        const VT_B = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
        const autumn = { endDate: new Date('2027-01-10T00:00:00Z') };
        const springWeeks = { startDate: new Date('2027-01-11T00:00:00Z') };
        // The spring swaps the subjects on the same groups, at the autumn card's day and clock.
        const springPosts = [
          { studentGroupId: GROUP_ID, subjectId: FR_SUBJECT },
          { studentGroupId: FR_GROUP, subjectId: SUBJECT_ID },
        ];
        const springCard = [
          franskaLesson({ id: VT_A, studentGroupId: GROUP_ID, studentGroup: { name: 'Ty7' }, ...springWeeks }),
          tyska({ id: VT_B, studentGroupId: FR_GROUP, studentGroup: { name: 'Fr7' }, ...springWeeks }),
        ];
        const arrangeTerms = (spring: Row[], locked: Row[] = spring) => {
          arrangeCard([tyska(autumn), franskaLesson(autumn), ...locked], spring);
          blockRead({ sameTimesAsBlockId: null, sameTimes: [{ id: SPRING_BLOCK }] });
          tx.teachingRequirement.findMany.mockImplementation((query: Query = {}) =>
            Promise.resolve(
              query.select && 'blockId' in query.select
                ? posts
                : query.where?.blockId === SPRING_BLOCK
                  ? springPosts
                  : [],
            ),
          );
          tx.masterLesson.updateMany.mockImplementation((query: Query) =>
            Promise.resolve({ count: ((query.where?.id as Row | undefined)?.in as unknown[] | undefined)?.length ?? 0 }),
          );
        };

        it('moves the spring card at the same day and clock with it, in its own weeks, judged as one move', async () => {
          arrangeTerms(springCard);

          const result = await move();

          expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({
            where: {
              id: { in: [VT_A, VT_B] },
              dayOfWeek: 1,
              startTime: t('10:00'),
              endTime: t('11:00'),
              recurrence: 'ALL_WEEKS',
              startDate: springWeeks.startDate,
              endDate: null,
              isParked: false,
            },
            data: { dayOfWeek: 2, startTime: t('09:00'), endTime: t('10:00') },
          });
          expect(result.lessons.map((lesson) => [lesson.id, lesson.dayOfWeek, lesson.startTime])).toEqual([
            [LESSON_ID, 2, '09:00'],
            [FR_LESSON, 2, '09:00'],
            [VT_A, 2, '09:00'],
            [VT_B, 2, '09:00'],
          ]);
          expect(result.followed).toEqual([VT_A, VT_B]);
          expect(tx.scheduleChangeLog.create).toHaveBeenCalledTimes(4);
          // The clash scan leaves all four out of where they stood.
          const scan = (tx.masterLesson.findMany.mock.calls as Array<[Query]>).find(
            ([query]) => query.where && 'id' in query.where && 'notIn' in (query.where.id as Row),
          )![0];
          expect(scan.where!.id).toEqual({ notIn: [LESSON_ID, FR_LESSON, VT_A, VT_B] });
        });

        it('refuses the whole move when a spring lesson would clash at the new slot', async () => {
          arrangeTerms(springCard);
          // Another class's lesson in Tyska's room on Tuesday 09:00, in the spring only.
          const day = (tx.masterLesson.findMany.getMockImplementation() as (query: Query) => Promise<Row[]>);
          tx.masterLesson.findMany.mockImplementation((query: Query = {}) =>
            query.where && 'dayOfWeek' in query.where && query.where.dayOfWeek === 2
              ? answerRows([otherLesson({ dayOfWeek: 2, roomId: ROOM_ID, startTime: t('09:00'), endTime: t('10:00'), ...springWeeks })])(query)
              : day(query),
          );

          await expect(move()).rejects.toMatchObject(refusedAs('ROOM'));
          expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
        });

        it('leaves a spring card that does not stand there whole', async () => {
          arrangeTerms([springCard[0]!]);

          const result = await move();

          expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
          expect(result.lessons.map((lesson) => lesson.id)).toEqual([LESSON_ID, FR_LESSON]);
          expect(result.followed).toEqual([]);
        });

        it('answers a deadlock with the spring card’s other mover as the 409 a write conflict is, writing nothing', async () => {
          arrangeTerms(springCard);
          // Somebody dragging the spring card holds its lessons and waits on
          // this card's: Postgres aborts this transaction when it asks for the
          // spring card's lock.
          const raw = tx.$queryRaw as jest.Mock;
          const answer = raw.getMockImplementation()!;
          raw.mockImplementation((strings: unknown, ...values: unknown[]) =>
            Array.isArray(strings) && strings.join('?').includes('FOR NO KEY UPDATE') && (values[0] as string[]).includes(VT_A)
              ? Promise.reject(
                  new Prisma.PrismaClientKnownRequestError('Transaction failed due to a write conflict or a deadlock', {
                    code: 'P2034',
                    clientVersion: Prisma.prismaVersion.client,
                  }),
                )
              : answer(strings, ...values),
          );

          await expect(move()).rejects.toMatchObject({ status: 409, response: { code: 'WRITE_CONFLICT' } });
          expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
        });

        it('lets an undo take back exactly what its move took: none, when the spring card was not taken', async () => {
          // The autumn card landed beside the spring card, which stayed; its
          // undo moves the autumn card back and leaves the spring card be.
          arrangeTerms(springCard);

          const result = await move({ follow: [] });

          expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);
          expect(result.followed).toEqual([]);
        });

        it('lets an undo take back the spring card its move took, and refuses one that no longer stands there whole', async () => {
          arrangeTerms(springCard);
          expect((await move({ follow: [VT_A, VT_B] })).followed).toEqual([VT_A, VT_B]);

          arrangeTerms([springCard[0]!]);
          await expect(move({ follow: [VT_A, VT_B] })).rejects.toMatchObject({ response: { code: 'BLOCK_CARD_STALE' } });
          arrangeTerms(springCard);
          await expect(move({ follow: [VT_A] })).rejects.toMatchObject({ response: { code: 'BLOCK_CARD_STALE' } });
        });

        it('takes no spring card that moved between its read and its lock, and an undo naming it is stale', async () => {
          // Read at Monday 10:00, then found on Thursday once locked.
          const movedSince = springCard.map((lesson) => ({ ...lesson, dayOfWeek: 4 }));
          arrangeTerms(springCard, movedSince);

          const result = await move();
          expect(result.followed).toEqual([]);
          expect(tx.masterLesson.updateMany).toHaveBeenCalledTimes(1);

          arrangeTerms(springCard, movedSince);
          await expect(move({ follow: [VT_A, VT_B] })).rejects.toMatchObject({ response: { code: 'BLOCK_CARD_STALE' } });
        });
      });

      describe('Lärarens dag', () => {
        /** The school as the card's read counts it: caps, and day limits of the year. */
        const school = (caps: number, days = 0) => ({
          school: {
            id: SCHOOL_ID,
            timezone: 'Europe/Stockholm',
            _count: { academicYears: 1, teacherWorkRules: caps, teacherEmployments: days },
          },
        });
        /** Tuesday after the move: Tyska led by TEACHER_ID, Franska with CO_TEACHER_ID beside its teacher. */
        const tuesday = [
          taught(OTHER_LESSON_ID, 2, '10:00', '11:30'),
          taught(LESSON_ID, 2, '09:00', '10:00'),
          taught(FR_LESSON, 2, '09:00', '10:00', { teacherId: FR_TEACHER, coTeacherId: CO_TEACHER_ID }),
          taught('00000000-aaaa-4aaa-8aaa-0000000000a4', 2, '13:00', '14:00', { teacherId: CO_TEACHER_ID }),
        ];
        const caps = [
          { userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 },
          { userId: CO_TEACHER_ID, maxTeachingMinutesPerDay: 60 },
        ];

        it('a card moved onto long days warns once per teacher, in each one’s role, from one read for the card', async () => {
          arrangeCard([tyska(school(1)), franskaLesson({ coTeacherId: CO_TEACHER_ID, ...school(1) })]);
          arrangeTeacherDay({ caps, week: tuesday });

          const result = await move();

          expect(result.warnings).toEqual([
            {
              code: 'TEACHER_DAY_TOO_LONG',
              params: { role: 'LEAD', requirement: 'Tyska för Ty7', day: 2, minutes: 150, cap: 120 },
            },
            {
              code: 'TEACHER_DAY_TOO_LONG',
              params: { role: 'CO_TEACHER', requirement: 'Franska för Fr7', day: 2, minutes: 120, cap: 60 },
            },
          ]);
          expect(tx.teacherWorkRule.findMany).toHaveBeenCalledTimes(1);
          expect(tx.teacherWorkRule.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
              where: expect.objectContaining({ userId: { in: [TEACHER_ID, FR_TEACHER, CO_TEACHER_ID] } }),
            }),
          );
          expect(weekReads()).toHaveLength(1);
          // The members' names came with the card: none is read again.
          expect(nameReads()).toEqual([]);
        });

        it('two leads over their caps are told apart by the member each leads', async () => {
          arrangeCard([tyska(school(1)), franskaLesson(school(1))]);
          arrangeTeacherDay({
            caps: [
              { userId: TEACHER_ID, maxTeachingMinutesPerDay: 120 },
              { userId: FR_TEACHER, maxTeachingMinutesPerDay: 60 },
            ],
            week: [
              taught(OTHER_LESSON_ID, 2, '10:00', '11:30'),
              taught(LESSON_ID, 2, '09:00', '10:00'),
              taught(FR_LESSON, 2, '09:00', '10:00', { teacherId: FR_TEACHER }),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a4', 2, '13:00', '14:00', { teacherId: FR_TEACHER }),
            ],
          });

          const result = await move();

          expect(result.warnings).toEqual([
            {
              code: 'TEACHER_DAY_TOO_LONG',
              params: { role: 'LEAD', requirement: 'Tyska för Ty7', day: 2, minutes: 150, cap: 120 },
            },
            {
              code: 'TEACHER_DAY_TOO_LONG',
              params: { role: 'LEAD', requirement: 'Franska för Fr7', day: 2, minutes: 120, cap: 60 },
            },
          ]);
        });

        it('two leads over their days, to a reader without HR-läs: two verdicts, one per member', async () => {
          arrangeCard([tyska(school(0, 1)), franskaLesson(school(0, 1))]);
          arrangeTeacherDay({
            limits: [
              { userId: TEACHER_ID, maxTeachingDaysPerWeek: 1 },
              { userId: FR_TEACHER, maxTeachingDaysPerWeek: 1 },
            ],
            week: [
              taught(LESSON_ID, 2, '09:00', '10:00'),
              taught(OTHER_LESSON_ID, 4, '08:00', '09:00'),
              taught(FR_LESSON, 2, '09:00', '10:00', { teacherId: FR_TEACHER }),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a4', 5, '08:00', '09:00', { teacherId: FR_TEACHER }),
            ],
          });

          const result = await service.moveBlockCard(
            { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never,
            scheduler(),
          );

          expect(result.warnings).toEqual([
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', params: { role: 'LEAD', requirement: 'Tyska för Ty7' } },
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', params: { role: 'LEAD', requirement: 'Franska för Fr7' } },
          ]);
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID, FR_TEACHER] }]);
        });

        it('two warnings that say the same thing are one: members a toast cannot tell apart', async () => {
          // Two posts of one class whose subjects share a name: both members
          // are Tyska för Ty7, and both leads are over their day of one.
          arrangeCard([
            tyska(school(0, 1)),
            franskaLesson({ subject: { name: 'Tyska' }, studentGroup: { name: 'Ty7' }, ...school(0, 1) }),
          ]);
          arrangeTeacherDay({
            limits: [
              { userId: TEACHER_ID, maxTeachingDaysPerWeek: 1 },
              { userId: FR_TEACHER, maxTeachingDaysPerWeek: 1 },
            ],
            week: [
              taught(LESSON_ID, 2, '09:00', '10:00'),
              taught(OTHER_LESSON_ID, 4, '08:00', '09:00'),
              taught(FR_LESSON, 2, '09:00', '10:00', { teacherId: FR_TEACHER }),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a4', 5, '08:00', '09:00', { teacherId: FR_TEACHER }),
            ],
          });

          const result = await service.moveBlockCard(
            { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never,
            scheduler(),
          );

          expect(result.warnings).toEqual([
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', params: { role: 'LEAD', requirement: 'Tyska för Ty7' } },
          ]);
          // Both posts told their verdict, and both reads are recorded.
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID, FR_TEACHER] }]);
        });

        it('a card moved onto long stretches warns once per teacher, in each one’s role, from the posts’ one read', async () => {
          arrangeCard([tyska(school(0, 1)), franskaLesson({ coTeacherId: CO_TEACHER_ID, ...school(0, 1) })]);
          arrangeTeacherDay({
            limits: [
              { userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 120, consecutiveBreakMinutes: 30 },
              { userId: CO_TEACHER_ID, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 15 },
            ],
            week: tuesday,
          });

          const result = await move();

          // Tyska 09:00–10:00 and the 10:00–11:30 beside it: 150 minutes in a row.
          // Franska 09:00–10:00 is the medlärare's too; her 13:00 lesson is four hours on.
          expect(result.warnings).toEqual([
            {
              code: 'TEACHER_CONSECUTIVE_TOO_LONG',
              params: { role: 'LEAD', requirement: 'Tyska för Ty7', day: 2, minutes: 150, max: 120, breakMinutes: 30 },
            },
          ]);
          expect(tx.teacherEmployment.findMany).toHaveBeenCalledTimes(1);
          expect(tx.teacherEmployment.findMany).toHaveBeenCalledWith({
            where: { academicYearId: YEAR_ID, userId: { in: [TEACHER_ID, FR_TEACHER, CO_TEACHER_ID] }, ...POST_FILTER },
            select: POST_SELECT,
          });
          expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
          expect(weekReads()).toHaveLength(1);
          // The limits are the posts': told, so read, so recorded for the teacher it was told about.
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: null, ids: [TEACHER_ID] }]);
        });

        it('two leads with a stretch too long are told apart by the member each leads, and the medlärare as such', async () => {
          arrangeCard([tyska(school(0, 1)), franskaLesson({ coTeacherId: CO_TEACHER_ID, ...school(0, 1) })]);
          arrangeTeacherDay({
            limits: [
              { userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 120, consecutiveBreakMinutes: 30 },
              { userId: FR_TEACHER, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30 },
              { userId: CO_TEACHER_ID, maxConsecutiveTeachingMinutes: 30, consecutiveBreakMinutes: 30 },
            ],
            week: [
              ...tuesday,
              taught('00000000-aaaa-4aaa-8aaa-0000000000a5', 2, '10:00', '11:00', { teacherId: FR_TEACHER }),
            ],
          });

          const result = await move();

          expect(result.warnings).toEqual([
            {
              code: 'TEACHER_CONSECUTIVE_TOO_LONG',
              params: { role: 'LEAD', requirement: 'Tyska för Ty7', day: 2, minutes: 150, max: 120, breakMinutes: 30 },
            },
            {
              code: 'TEACHER_CONSECUTIVE_TOO_LONG',
              params: { role: 'LEAD', requirement: 'Franska för Fr7', day: 2, minutes: 120, max: 60, breakMinutes: 30 },
            },
            {
              code: 'TEACHER_CONSECUTIVE_TOO_LONG',
              params: { role: 'CO_TEACHER', requirement: 'Franska för Fr7', day: 2, minutes: 60, max: 30, breakMinutes: 30 },
            },
          ]);
        });

        it('two stretch warnings that say the same thing are one: members a toast cannot tell apart', async () => {
          arrangeCard([
            tyska(school(0, 1)),
            franskaLesson({ subject: { name: 'Tyska' }, studentGroup: { name: 'Ty7' }, ...school(0, 1) }),
          ]);
          arrangeTeacherDay({
            limits: [
              { userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30 },
              { userId: FR_TEACHER, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30 },
            ],
            week: [
              taught(LESSON_ID, 2, '09:00', '10:00'),
              taught(OTHER_LESSON_ID, 2, '10:00', '11:30'),
              taught(FR_LESSON, 2, '09:00', '10:00', { teacherId: FR_TEACHER }),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a4', 2, '10:00', '11:30', { teacherId: FR_TEACHER }),
            ],
          });

          const result = await move();

          expect(result.warnings).toEqual([
            {
              code: 'TEACHER_CONSECUTIVE_TOO_LONG',
              params: { role: 'LEAD', requirement: 'Tyska för Ty7', day: 2, minutes: 150, max: 60, breakMinutes: 30 },
            },
          ]);
        });

        it('two stretch verdicts to a reader without HR-läs: one per member, no figure, and both posts recorded', async () => {
          arrangeCard([tyska(school(0, 1)), franskaLesson({ coTeacherId: CO_TEACHER_ID, ...school(0, 1) })]);
          arrangeTeacherDay({
            limits: [
              { userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 120, consecutiveBreakMinutes: 30 },
              { userId: FR_TEACHER, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30 },
            ],
            week: [
              ...tuesday,
              taught('00000000-aaaa-4aaa-8aaa-0000000000a5', 2, '10:00', '11:00', { teacherId: FR_TEACHER }),
            ],
          });

          const result = await service.moveBlockCard(
            { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never,
            scheduler(),
          );

          expect(result.warnings).toEqual([
            { code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN', params: { role: 'LEAD', requirement: 'Tyska för Ty7' } },
            { code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN', params: { role: 'LEAD', requirement: 'Franska för Fr7' } },
          ]);
          expect(JSON.stringify(result.warnings)).not.toMatch(/"(minutes|max|breakMinutes|day)"/);
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID, FR_TEACHER] }]);
        });

        it('two hidden stretch verdicts that say the same thing are one, and both posts are still recorded', async () => {
          arrangeCard([
            tyska(school(0, 1)),
            franskaLesson({ subject: { name: 'Tyska' }, studentGroup: { name: 'Ty7' }, ...school(0, 1) }),
          ]);
          arrangeTeacherDay({
            limits: [
              { userId: TEACHER_ID, maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 30 },
              { userId: FR_TEACHER, maxConsecutiveTeachingMinutes: 45, consecutiveBreakMinutes: 20 },
            ],
            week: [
              taught(LESSON_ID, 2, '09:00', '10:00'),
              taught(OTHER_LESSON_ID, 2, '10:00', '11:30'),
              taught(FR_LESSON, 2, '09:00', '10:00', { teacherId: FR_TEACHER }),
              taught('00000000-aaaa-4aaa-8aaa-0000000000a4', 2, '10:00', '11:30', { teacherId: FR_TEACHER }),
            ],
          });

          const result = await service.moveBlockCard(
            { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never,
            scheduler(),
          );

          expect(result.warnings).toEqual([
            { code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN', params: { role: 'LEAD', requirement: 'Tyska för Ty7' } },
          ]);
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [TEACHER_ID, FR_TEACHER] }]);
        });

        it('a card put back where it stood moves nobody’s day and asks nothing', async () => {
          arrangeCard([tyska(school(1)), franskaLesson({ coTeacherId: CO_TEACHER_ID, ...school(1) })]);
          arrangeTeacherDay({ caps, week: tuesday });

          const result = await move({ dayOfWeek: 1, startTime: '10:00', endTime: '11:00' });

          expect(result.warnings).toEqual([]);
          expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
        });

        it('a school without a rule: not one statement more, the gate counted in the card’s own read', async () => {
          arrangeCard([tyska(school(0)), franskaLesson({ coTeacherId: CO_TEACHER_ID, ...school(0) })]);
          arrangeTeacherDay({ caps, week: tuesday });

          await expect(move()).resolves.toMatchObject({ warnings: [] });
          expect(tx.teacherWorkRule.findMany).not.toHaveBeenCalled();
          expect(tx.teacherEmployment.findMany).not.toHaveBeenCalled();
          expect(weekReads()).toHaveLength(0);
          const cardRead = (tx.masterLesson.findMany.mock.calls as Array<[Query]>).find(
            ([query]) => query.where && 'id' in query.where && (query.where.id as Row).in,
          )![0];
          expect(cardRead.select!.school.select._count.select).toMatchObject({
            teacherWorkRules: { where: WORK_RULE_FILTER },
            teacherEmployments: {
              where: {
                ...POST_FILTER,
                academicYear: { is: { masterLessons: { some: { id: LESSON_ID } } } },
              },
            },
          });
        });

        it('the days of a card’s teacher, hidden from a schemaläggare without HR-läs and recorded', async () => {
          arrangeCard([tyska(school(0, 1)), franskaLesson(school(0, 1))]);
          arrangeTeacherDay({
            limits: [{ userId: FR_TEACHER, maxTeachingDaysPerWeek: 1 }],
            week: [
              taught(FR_LESSON, 2, '09:00', '10:00', { teacherId: FR_TEACHER }),
              taught(OTHER_LESSON_ID, 4, '08:00', '09:00', { teacherId: FR_TEACHER }),
            ],
          });

          const result = await service.moveBlockCard(
            { lessonIds: [LESSON_ID, FR_LESSON], dayOfWeek: 2, startTime: '09:00', endTime: '10:00' } as never,
            scheduler(),
          );

          expect(result.warnings).toEqual([
            { code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN', params: { role: 'LEAD', requirement: 'Franska för Fr7' } },
          ]);
          expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [FR_TEACHER] }]);
        });
      });
    });

    describe('lockBlock', () => {
      const lessons = [
        lessonRecord(),
        lessonRecord({ id: FR_LESSON, studentGroupId: FR_GROUP, subjectId: FR_SUBJECT, isLocked: true }),
        lessonRecord({ id: OTHER_LESSON_ID, dayOfWeek: 3 }),
        // On the tray: no placement to keep, and counted.
        lessonRecord({ id: CAL_LESSON_ID, isParked: true }),
      ];
      const arrangeLock = (linked: Row = {}) => {
        tx.teachingBlock.findUnique.mockResolvedValue({
          id: BLOCK_ID,
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          requirements: [
            { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID },
            { studentGroupId: FR_GROUP, subjectId: FR_SUBJECT },
          ],
          sameTimesAs: null,
          sameTimes: [],
          ...linked,
        });
        tx.masterLesson.findMany.mockImplementation(answerRows(lessons));
      };

      it('locks a block on the same times with it, either way round: the generation takes the two as one', async () => {
        const SPRING_GROUP = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
        const SPRING_SUBJECT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
        const spring = { requirements: [{ studentGroupId: SPRING_GROUP, subjectId: SPRING_SUBJECT }] };
        for (const linked of [{ sameTimes: [spring] }, { sameTimesAs: spring }]) {
          arrangeLock(linked);
          tx.masterLesson.findMany.mockClear();

          await service.lockBlock({ blockId: BLOCK_ID, isLocked: true }, testUser());

          expect((tx.masterLesson.findMany.mock.calls[0] as [Query])[0].where!.OR).toEqual([
            { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID },
            { studentGroupId: FR_GROUP, subjectId: FR_SUBJECT },
            { studentGroupId: SPRING_GROUP, subjectId: SPRING_SUBJECT },
          ]);
        }
      });

      it('locks every lesson of the block not already locked, in one statement, and answers those', async () => {
        arrangeLock();

        const result = await service.lockBlock({ blockId: BLOCK_ID, isLocked: true }, testUser());

        expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({
          where: { id: { in: [LESSON_ID, OTHER_LESSON_ID] } },
          data: { isLocked: true },
        });
        expect(result).toEqual({ blockId: BLOCK_ID, isLocked: true, lessonIds: [LESSON_ID, OTHER_LESSON_ID], parked: 1 });
        expect(tx.scheduleChangeLog.create).toHaveBeenCalledTimes(2);
        // The lessons whose lock changed are the ones the others read again.
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [LESSON_ID, OTHER_LESSON_ID] });
      });

      it('locks and unlocks the lessons a run wrote from a block’s förläggning, as it does a single placed lesson (a lock moves nothing)', async () => {
        // Förlagda block: the card is not moved by hand (moveBlockCard), but a lock changes no slot and the next Generera writes the
        // lesson again either way, so the block's lock is allowed.
        const placed = (overrides: Row = {}) => ({ fromPlacement: true, isGenerated: true, ...overrides });
        tx.teachingBlock.findUnique.mockResolvedValue({
          id: BLOCK_ID,
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          requirements: [
            { studentGroupId: GROUP_ID, subjectId: SUBJECT_ID },
            { studentGroupId: FR_GROUP, subjectId: FR_SUBJECT },
          ],
          sameTimesAs: null,
          sameTimes: [],
        });
        tx.masterLesson.findMany.mockImplementation(
          answerRows([
            lessonRecord(placed({ isLocked: false })),
            lessonRecord(placed({ id: FR_LESSON, studentGroupId: FR_GROUP, subjectId: FR_SUBJECT, isLocked: false })),
          ]),
        );

        const locked = await service.lockBlock({ blockId: BLOCK_ID, isLocked: true }, testUser());

        expect(locked.lessonIds).toEqual([LESSON_ID, FR_LESSON]);
        expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({
          where: { id: { in: [LESSON_ID, FR_LESSON] } },
          data: { isLocked: true },
        });
      });

      it('unlocks only the lessons an undo names, and refuses one that is not the block’s', async () => {
        arrangeLock();

        const result = await service.lockBlock(
          { blockId: BLOCK_ID, isLocked: false, lessonIds: [FR_LESSON] },
          testUser(),
        );
        expect(result.lessonIds).toEqual([FR_LESSON]);

        await expect(
          service.lockBlock({ blockId: BLOCK_ID, isLocked: true, lessonIds: [CAL_LESSON_ID] }, testUser()),
        ).rejects.toBeInstanceOf(BadRequestException);
      });

      it('lockBlockIn is lockBlock inside the transaction its caller holds (Flera på en gång, the undo of a card): it opens none, writes the same and says what changed once that transaction commits (g545)', async () => {
        arrangeLock();

        const result = await prisma.withRls(testUser(), (held: unknown) => service.lockBlockIn(held as never, { blockId: BLOCK_ID, isLocked: false, lessonIds: [FR_LESSON] }, testUser()));

        expect(prisma.withRls).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ blockId: BLOCK_ID, isLocked: false, lessonIds: [FR_LESSON], parked: 1 });
        expect(tx.masterLesson.updateMany).toHaveBeenCalledWith({ where: { id: { in: [FR_LESSON] } }, data: { isLocked: false } });
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL_ID, { lessonIds: [FR_LESSON] });
      });

      it('writes nothing when every lesson is already as asked, and answers 404 for no block', async () => {
        arrangeLock();
        await service.lockBlock({ blockId: BLOCK_ID, isLocked: false, lessonIds: [LESSON_ID] }, testUser());
        expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
        await afterCommit();
        expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();

        tx.teachingBlock.findUnique.mockResolvedValue(null);
        await expect(service.lockBlock({ blockId: BLOCK_ID, isLocked: true }, testUser())).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });
  });
});

describe('teacherDayWarning', () => {
  const cap = { kind: 'DAILY_CAP' as const, dayOfWeek: 3, minutes: 330, cap: 300, lessonIds: ['a'] };
  const days = { kind: 'WORK_DAYS' as const, days: 4, max: 3, lessonIds: ['a', 'b'] };

  const SLOJD = ['Slöjd för 7A'];

  it('the cap’s figures go to every reader: the work rule is staff-readable', () => {
    const told = {
      code: 'TEACHER_DAY_TOO_LONG',
      params: { role: 'CO_TEACHER', requirement: 'Slöjd för 7A', day: 3, minutes: 330, cap: 300 },
    };
    expect(teacherDayWarning(cap, 'CO_TEACHER', SLOJD, true)).toEqual(told);
    expect(teacherDayWarning(cap, 'CO_TEACHER', SLOJD, false)).toEqual(told);
  });

  it('the stretch’s figures go to a reader with HR-läs, and the verdict alone to anybody else: the post’s, like the days’', () => {
    const stretch = {
      kind: 'CONSECUTIVE' as const,
      dayOfWeek: 2,
      minutes: 195,
      max: 120,
      breakMinutes: 30,
      lessonIds: ['a', 'b'],
    };
    const told = {
      code: 'TEACHER_CONSECUTIVE_TOO_LONG',
      params: { role: 'LEAD', requirement: 'Slöjd för 7A', day: 2, minutes: 195, max: 120, breakMinutes: 30 },
    };
    expect(teacherDayWarning(stretch, 'LEAD', SLOJD, true)).toEqual(told);
    const hidden = teacherDayWarning(stretch, 'LEAD', SLOJD, false);
    expect(hidden).toEqual({ code: 'TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN', params: { role: 'LEAD', requirement: 'Slöjd för 7A' } });
    // Not the day, the stretch, the limit nor the free time.
    expect(JSON.stringify(hidden)).not.toMatch(/195|120|"day"|breakMinutes|"minutes"|"max"/);
    expect(teacherDayWarning(stretch, 'CO_TEACHER', SLOJD, false).params).toEqual({ role: 'CO_TEACHER', requirement: 'Slöjd för 7A' });
    // Two members the hidden wording cannot tell apart are the same sentence.
    expect(teacherDayWarning({ ...stretch, minutes: 300, max: 90, dayOfWeek: 4 }, 'LEAD', SLOJD, false)).toEqual(hidden);
  });

  it('the days’ figures go to a reader with HR-läs, and the verdict alone to anybody else', () => {
    expect(teacherDayWarning(days, 'LEAD', SLOJD, true)).toEqual({
      code: 'TEACHER_WEEK_TOO_MANY_DAYS',
      params: { role: 'LEAD', requirement: 'Slöjd för 7A', days: 4, max: 3 },
    });
    expect(teacherDayWarning(days, 'LEAD', SLOJD, false)).toEqual({
      code: 'TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN',
      params: { role: 'LEAD', requirement: 'Slöjd för 7A' },
    });
  });

  it('of several lessons, names the first as Swedish sorts them, whatever order they came in', () => {
    // Å before Ä in Swedish; a sort by code unit would put Ä first.
    const several = ['Ämnesval för 9A', 'Åttans tema för 8A', 'Tyska för Ty7'];
    expect(teacherDayWarning(days, 'LEAD', several, false).params.requirement).toBe('Tyska för Ty7');
    expect(teacherDayWarning(cap, 'LEAD', several.slice(0, 2), false).params.requirement).toBe('Åttans tema för 8A');
    expect(teacherDayWarning(cap, 'LEAD', [...several.slice(0, 2)].reverse(), false).params.requirement).toBe(
      'Åttans tema för 8A',
    );
  });
});
