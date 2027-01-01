import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { LESSON_IS_PLACED, type MasterLessonsService } from '../calendar/master-lessons.service';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { readBoardFacts } from '../swaps/board-rules';
import { enterGrundschemaWrite, publishModeOf } from '../publication/publish-mode';
import { NEVER_STARTED } from '../database/pool-wait';
import { CHANGE_KINDS, type PublishOutcome } from './class-teacher.types';
import { PUBLISH_LIMITS, PUBLISH_STATEMENTS, stoppedByOf } from './class-teacher-publish';
import { substituteNotedLessons } from '../lesson-log/substitute-noted';
import { datedConflicts } from './dated-conflicts';
import {
  askFrame,
  ClassTeacherEngine,
  diffSnapshots,
  frameInputOf,
  lessonState,
  toChangeView,
  type ChangeRow,
} from './class-teacher-engine';

jest.mock('./dated-conflicts', () => ({ ...jest.requireActual('./dated-conflicts'), datedConflicts: jest.fn().mockResolvedValue([]) }));
jest.mock('../year-rollover/projected-rosters', () => ({ rostersOfYear: jest.fn().mockResolvedValue({ kind: 'CURRENT' }) }));
jest.mock('../publication/publish-mode', () => ({
  ...jest.requireActual('../publication/publish-mode'),
  enterGrundschemaWrite: jest.fn().mockResolvedValue('DIRECT'),
  publishModeOf: jest.fn().mockResolvedValue('DIRECT'),
}));
jest.mock('../swaps/board-rules', () => ({ ...jest.requireActual('../swaps/board-rules'), readBoardFacts: jest.fn() }));
jest.mock('../lesson-log/substitute-noted', () => ({ substituteNotedLessons: jest.fn().mockResolvedValue(new Set()) }));
jest.mock('../cover/cover-decisions', () => ({ ...jest.requireActual('../cover/cover-decisions'), lockLessons: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../cover/cover-context', () => ({ ...jest.requireActual('../cover/cover-context'), schoolTimezone: jest.fn().mockResolvedValue('Europe/Stockholm') }));

const actor = testUser({ schoolId: 'school-1', userId: 'admin-1' });
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

const row = (over: Partial<ChangeRow> = {}): ChangeRow => ({
  id: 'change-1',
  schoolId: 'school-1',
  academicYearId: 'year-1',
  studentGroupId: 'class-1',
  authorId: 'teacher-1',
  kind: 'OCCASION_CANCEL',
  status: 'DRAFT',
  masterLessonId: null,
  calendarLessonId: 'lesson-1',
  date: day('2027-03-22'),
  targetDate: null,
  targetDayOfWeek: null,
  targetStart: null,
  targetEnd: null,
  targetRoomId: null,
  keepEnd: null,
  note: null,
  baseVersion: 'v1',
  baseSnapshot: { status: 'SCHEDULED', roomId: 'room-1' },
  rev: 1,
  publishedAt: null,
  publishedByUserId: null,
  createdAt: new Date('2027-03-15T08:00:00.000Z'),
  updatedAt: new Date('2027-03-15T08:00:00.000Z'),
  ...over,
});

type Statement = { strings: string[]; values: unknown[] };
const sql = (statement: unknown): string => (statement as Statement).strings.join('?');
/** The last value bound into a raw statement: for the frame, the flag that says a draft is new. */
const lastValue = (call: unknown[]): unknown => (call[0] as Statement).values.at(-1);

/** A school with no ramtid, no meal and no rule on årskurser: the board holds nothing. */
const noBoard = { frames: [], sittings: new Map(), gradeRules: [], spans: new Map() };

beforeEach(() => {
  (datedConflicts as jest.Mock).mockReset().mockResolvedValue([]);
  (readBoardFacts as jest.Mock).mockReset().mockResolvedValue(noBoard);
  (publishModeOf as jest.Mock).mockReset().mockResolvedValue('DIRECT');
  (substituteNotedLessons as jest.Mock).mockReset().mockResolvedValue(new Set());
});

/** The draft a publication holds: its row is locked at the revision it was read at, and the mark finds it. */
const heldDrafts = new WeakMap<object, { rev: number; status: string } | null>();
function claims(tx: TxMock, change: ChangeRow) {
  heldDrafts.set(tx, { rev: change.rev, status: 'DRAFT' });
  tx['classTeacherChange']!['updateMany']!.mockResolvedValue({ count: 1 });
}

interface World {
  /** What app.class_teacher_frame answers; null is "inside the frame". */
  frame?: string | null;
  version?: string | null;
  snapshot?: Record<string, unknown>;
}

function setup(world: World = {}) {
  const tx: TxMock = createTxMock();
  const prisma = createPrismaMock(tx) as unknown as PrismaService;
  // The day a move goes to is published unless a test says otherwise (published-day.ts).
  tx['calendarLesson']!['findFirst']!.mockResolvedValue({ id: 'published-row' });
  const masters = {
    findConflicts: jest.fn().mockResolvedValue([]),
    update: jest.fn().mockResolvedValue({}),
    create: jest.fn().mockResolvedValue({}),
  };
  const dated = {
    cancelIn: jest.fn().mockResolvedValue({ updated: {}, announce: jest.fn() }),
    changeRoomIn: jest.fn().mockResolvedValue({ updated: {}, announce: jest.fn() }),
    // The service's own write, so that the specs see what goes onto the row (it asks nothing of the service).
    moveIn: jest.fn((...args: Parameters<CalendarLessonsService['moveIn']>) => CalendarLessonsService.prototype.moveIn.apply(null as never, args)),
  };
  const notifications = { recipientsForLessons: jest.fn().mockResolvedValue(['pupil-1', 'guardian-1']), notifyUsers: jest.fn().mockResolvedValue(2), childrenToName: jest.fn().mockResolvedValue(new Map()) };
  const realtime = { notifyLessonChanged: jest.fn().mockResolvedValue(undefined), notifyCoverBoardChanged: jest.fn() };
  const state = { frame: world.frame ?? null, version: world.version === undefined ? 'v1' : world.version, snapshot: world.snapshot ?? { status: 'SCHEDULED', roomId: 'room-1' } };
  tx['$queryRaw']!.mockImplementation(async (statement: unknown) => {
    const text = sql(statement);
    // The draft as the publisher reads it behind its lock: a plain read of the row (the lock itself is advisory, see publishOne).
    if (text.includes('FROM "ClassTeacherChanges"')) return [heldDrafts.get(tx) ?? { rev: 1, status: 'DRAFT' }];
    if (text.includes('class_teacher_frame')) return [{ reason: state.frame }];
    if (text.includes('_version')) return state.version === null ? [] : [{ version: state.version, snapshot: state.snapshot }];
    return [];
  });
  const engine = new ClassTeacherEngine(
    prisma,
    masters as unknown as MasterLessonsService,
    dated as unknown as CalendarLessonsService,
    notifications as unknown as NotificationsService,
    realtime as unknown as RealtimeService,
  );
  return { tx, prisma, engine, masters, dated, notifications, realtime, state };
}

describe('diffSnapshots', () => {
  it('names what is not what it was, and only that', () => {
    expect(diffSnapshots({ a: 1, b: 'x', c: [1, 2] }, { a: 1, b: 'y', c: [1, 2] })).toEqual([{ field: 'b', was: 'x', now: 'y' }]);
  });

  it('reads a field one side lacks as null, in the order of the names', () => {
    expect(diffSnapshots({ roomId: 'r1' }, { teachers: ['t:LEAD'] })).toEqual([
      { field: 'roomId', was: 'r1', now: null },
      { field: 'teachers', was: null, now: ['t:LEAD'] },
    ]);
  });

  it('compares lists by value and survives a snapshot that is not an object', () => {
    expect(diffSnapshots({ students: ['a', 'b'] }, { students: ['a', 'b'] })).toEqual([]);
    expect(diffSnapshots(null, { a: 1 })).toEqual([{ field: 'a', was: null, now: 1 }]);
    expect(diffSnapshots('x', undefined)).toEqual([]);
  });
});

describe('toChangeView', () => {
  it('writes dates as days and times as clocks, and the instants as ISO', () => {
    const view = toChangeView(
      row({ kind: 'TEMPLATE_SPLIT', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 2, targetStart: time('09:00'), targetEnd: time('09:30'), keepEnd: time('09:00') }),
    );
    expect(view).toMatchObject({
      id: 'change-1',
      kind: 'TEMPLATE_SPLIT',
      date: null,
      targetDayOfWeek: 2,
      targetStart: '09:00',
      targetEnd: '09:30',
      keepEnd: '09:00',
      createdAt: '2027-03-15T08:00:00.000Z',
      publishedAt: null,
    });
    expect(toChangeView(row({ targetDate: day('2027-03-23'), publishedAt: new Date('2027-03-16T10:00:00.000Z'), status: 'PUBLISHED' }))).toMatchObject({
      date: '2027-03-22',
      targetDate: '2027-03-23',
      status: 'PUBLISHED',
      publishedAt: '2027-03-16T10:00:00.000Z',
    });
  });

  it('is what the frame is asked about', () => {
    expect(frameInputOf(row({ targetRoomId: 'room-2' }))).toEqual({
      teacherId: 'teacher-1',
      studentGroupId: 'class-1',
      kind: 'OCCASION_CANCEL',
      masterLessonId: null,
      calendarLessonId: 'lesson-1',
      targetDate: null,
      targetDayOfWeek: null,
      targetStart: null,
      targetEnd: null,
      targetRoomId: 'room-2',
      keepEnd: null,
    });
  });
});

describe('askFrame and lessonState', () => {
  it('asks the database for the frame, with the creating flag, and answers its reason or null', async () => {
    const { tx } = setup({ frame: 'BLOCK' });
    const input = frameInputOf(row());
    expect(await askFrame(tx as never, input, true)).toBe('BLOCK');
    const text = sql(tx['$queryRaw']!.mock.calls[0]![0]);
    expect(text).toContain('app.class_teacher_frame');
    expect(lastValue(tx['$queryRaw']!.mock.calls[0]!)).toBe(true);
    const free = setup({ frame: null });
    expect(await askFrame(free.tx as never, input, false)).toBeNull();
  });

  it('reads a dated lesson through the calendar functions and a template lesson through the master ones', async () => {
    const { tx } = setup({ version: 'abc', snapshot: { status: 'SCHEDULED' } });
    expect(await lessonState(tx as never, 'calendar', 'lesson-1')).toEqual({ version: 'abc', snapshot: { status: 'SCHEDULED' } });
    expect(sql(tx['$queryRaw']!.mock.calls[0]![0])).toContain('class_teacher_calendar_version');
    await lessonState(tx as never, 'master', 'master-1');
    expect(sql(tx['$queryRaw']!.mock.calls[1]![0])).toContain('class_teacher_master_version');
  });

  it('says a lesson that is not there is not there', async () => {
    const { tx } = setup({ version: null });
    expect(await lessonState(tx as never, 'calendar', 'lesson-1')).toBeNull();
    tx['$queryRaw']!.mockResolvedValueOnce([{ version: 'x', snapshot: null }]);
    expect(await lessonState(tx as never, 'master', 'master-1')).toBeNull();
  });
});

describe('ClassTeacherEngine.evaluate', () => {
  beforeEach(() => jest.clearAllMocks());

  it('is GONE when the draft names no lesson any more', async () => {
    const { engine, tx } = setup();
    expect(await engine.evaluate(tx as never, row({ calendarLessonId: null }))).toEqual({ state: 'GONE' });
    expect(await engine.evaluate(tx as never, row({ kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: null }))).toEqual({ state: 'GONE' });
  });

  it('is REFUSED with the frame’s reason, asked as a written draft unless it is a new one', async () => {
    const { engine, tx } = setup({ frame: 'TIME_CLOSED' });
    expect(await engine.evaluate(tx as never, row())).toEqual({ state: 'REFUSED', reason: 'TIME_CLOSED' });
    expect(lastValue(tx['$queryRaw']!.mock.calls[0]!)).toBe(false);
    await engine.evaluate(tx as never, row(), { creating: true });
    expect(lastValue(tx['$queryRaw']!.mock.calls[1]!)).toBe(true);
  });

  it('is GONE when the frame says the lesson is gone', async () => {
    const { engine, tx } = setup({ frame: 'LESSON_GONE' });
    expect(await engine.evaluate(tx as never, row())).toEqual({ state: 'GONE' });
  });

  it('is GONE when the lesson cannot be read after the frame passed', async () => {
    const { engine, tx } = setup({ version: null });
    expect(await engine.evaluate(tx as never, row())).toEqual({ state: 'GONE' });
  });

  it('is STALE when the lesson is not what the draft was written against, and says what changed', async () => {
    const { engine, tx } = setup({ version: 'v2', snapshot: { status: 'SCHEDULED', roomId: 'room-9' } });
    expect(await engine.evaluate(tx as never, row())).toEqual({
      state: 'STALE',
      changed: [{ field: 'roomId', was: 'room-1', now: 'room-9' }],
    });
  });

  it('is OK for a cancellation that nothing stands in the way of', async () => {
    const { engine, tx } = setup();
    expect(await engine.evaluate(tx as never, row())).toEqual({ state: 'OK' });
    expect(datedConflicts).not.toHaveBeenCalled();
  });

  it('does not judge a cancellation against the day, however crowded it is: a lesson that is taken away clashes with nothing', async () => {
    const { engine, tx } = setup();
    tx['calendarLesson']!['findUnique']!.mockResolvedValue({
      id: 'lesson-1', date: day('2027-03-22'), startsAt: new Date('2027-03-22T08:30:00.000Z'), endsAt: new Date('2027-03-22T09:30:00.000Z'), roomId: 'room-1', subjectId: 'subject-1',
      studentGroupId: 'class-1', studentGroup: { academicYearId: 'year-1' }, teachers: [], extraGroups: [], participants: [],
    });
    (datedConflicts as jest.Mock).mockResolvedValue([{ kind: 'ROOM' }]);
    expect(await engine.evaluate(tx as never, row())).toEqual({ state: 'OK' });
    expect(datedConflicts).not.toHaveBeenCalled();
  });

  it('asks the dated check about a move, on the date and the hours it asks for, and is a CONFLICT with what it names', async () => {
    const { engine, tx } = setup();
    tx['calendarLesson']!['findUnique']!.mockResolvedValue({
      id: 'lesson-1',
      date: day('2027-03-22'),
      startsAt: new Date('2027-03-22T08:30:00.000Z'),
      endsAt: new Date('2027-03-22T09:30:00.000Z'),
      roomId: 'room-1',
      subjectId: 'subject-1',
      studentGroupId: 'class-1',
      studentGroup: { academicYearId: 'year-1' },
      teachers: [{ teacherId: 'teacher-1' }],
      extraGroups: [],
      participants: [],
    });
    (datedConflicts as jest.Mock).mockResolvedValueOnce([{ kind: 'ROOM', other: { className: '4B', subjectName: 'Matte', start: '10:00', end: '11:00' } }]);
    const verdict = await engine.evaluate(
      tx as never,
      row({ kind: 'OCCASION_MOVE', targetDate: day('2027-03-23'), targetStart: time('10:00'), targetEnd: time('11:00'), targetRoomId: 'room-2' }),
    );
    expect(verdict).toEqual({ state: 'CONFLICT', conflicts: [{ kind: 'ROOM', other: { className: '4B', subjectName: 'Matte', start: '10:00', end: '11:00' } }] });
    const placement = (datedConflicts as jest.Mock).mock.calls[0]![2];
    expect(placement).toMatchObject({ lessonId: 'lesson-1', date: '2027-03-23', roomId: 'room-2', teacherIds: ['teacher-1'], academicYearId: 'year-1', schoolId: 'school-1', subjectId: 'subject-1', participantIds: [] });
    // 10:00 and 11:00 on the school's clock, which is an hour after UTC in March.
    expect(placement.startsAt.toISOString()).toBe('2027-03-23T09:00:00.000Z');
    expect(placement.endsAt.toISOString()).toBe('2027-03-23T10:00:00.000Z');
  });

  it('refuses a move to a day that is not published, before the dated check is asked, and only that', async () => {
    const { engine, tx } = setup();
    tx['calendarLesson']!['findUnique']!.mockResolvedValue({
      id: 'lesson-1', date: day('2027-03-22'), movedFromDate: null, startsAt: new Date('2027-03-22T08:30:00.000Z'), endsAt: new Date('2027-03-22T09:30:00.000Z'), roomId: 'room-1', subjectId: 'subject-1',
      studentGroupId: 'class-1', studentGroup: { academicYearId: 'year-1' }, teachers: [], extraGroups: [], participants: [],
    });
    tx['calendarLesson']!['findFirst']!.mockResolvedValue(null);
    const moved = row({ kind: 'OCCASION_MOVE', targetDate: day('2027-03-30'), targetStart: time('10:00'), targetEnd: time('11:00') });
    expect(await engine.evaluate(tx as never, moved)).toEqual({ state: 'REFUSED', reason: 'NOT_PUBLISHED' });
    expect(datedConflicts).not.toHaveBeenCalled();
    // The same hours on the lesson's own day ask nothing about it.
    expect(await engine.evaluate(tx as never, { ...moved, targetDate: day('2027-03-22') })).toEqual({ state: 'OK' });
  });

  it('keeps the lesson’s own hours for a room change, and finds nothing when the lesson is gone', async () => {
    const { engine, tx } = setup();
    tx['calendarLesson']!['findUnique']!.mockResolvedValueOnce(null);
    expect(await engine.evaluate(tx as never, row({ kind: 'OCCASION_ROOM', targetRoomId: 'room-2' }))).toEqual({ state: 'OK' });
    tx['calendarLesson']!['findUnique']!.mockResolvedValueOnce({
      id: 'lesson-1',
      date: day('2027-03-22'),
      startsAt: new Date('2027-03-22T08:30:00.000Z'),
      endsAt: new Date('2027-03-22T09:30:00.000Z'),
      roomId: 'room-1',
      subjectId: 'subject-1',
      studentGroupId: 'class-1',
      studentGroup: { academicYearId: 'year-1' },
      teachers: [],
      extraGroups: [],
      participants: [],
    });
    await engine.evaluate(tx as never, row({ kind: 'OCCASION_ROOM', targetRoomId: 'room-2' }));
    const placement = (datedConflicts as jest.Mock).mock.calls.at(-1)![2];
    expect(placement).toMatchObject({ date: '2027-03-22', roomId: 'room-2' });
    expect(placement.startsAt.toISOString()).toBe('2027-03-22T08:30:00.000Z');
  });

  const master = {
    id: 'master-1',
    academicYearId: 'year-1',
    studentGroupId: 'class-1',
    subjectId: 'subject-1',
    teacherId: 'teacher-1',
    coTeacherId: null,
    roomId: 'room-1',
    dayOfWeek: 1,
    startTime: time('08:30'),
    endTime: time('09:30'),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    extraGroups: [],
    participants: [],
    subject: { name: 'Matte' },
  };
  const template = (over: Partial<ChangeRow> = {}) =>
    row({ kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 2, targetStart: time('10:00'), targetEnd: time('11:00'), ...over });

  it('asks the editor’s own check about a move in the grundschema and names a clash by the other lesson, not by a person', async () => {
    const { engine, tx, masters } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(master);
    masters.findConflicts.mockResolvedValue([
      { kind: 'TEACHER', message: 'Teacher already teaches Matte in this slot.', masterLessonId: 'master-2' },
      { kind: 'AVAILABILITY', message: 'The room is unavailable in this slot.' },
    ]);
    tx['masterLesson']!['findMany']!.mockResolvedValue([
      { id: 'master-2', dayOfWeek: 2, startTime: time('10:00'), endTime: time('11:00'), subject: { name: 'Svenska' }, studentGroup: { name: '4B' } },
    ]);
    const verdict = await engine.evaluate(tx as never, template());
    expect(verdict).toEqual({
      state: 'CONFLICT',
      conflicts: [{ kind: 'TEACHER', other: { className: '4B', subjectName: 'Svenska', day: 2, start: '10:00', end: '11:00' } }, { kind: 'AVAILABILITY' }],
    });
    const [, , identity, candidate, options] = masters.findConflicts.mock.calls[0]!;
    expect(identity).toEqual({ id: 'master-1', academicYearId: 'year-1', studentGroupId: 'class-1', subjectId: 'subject-1' });
    expect(candidate).toMatchObject({ dayOfWeek: 2, startMinutes: 600, endMinutes: 660, teacherId: 'teacher-1', roomId: 'room-1' });
    // The corridor between two lessons (F1) is the rule's to ask for, and the editor's judge holds it when the change is carried out.
    expect(options).toEqual({ corridor: expect.any(Function) });
  });

  it('names a move that only stands closer than the ramtid’s minutes as CHANGEOVER, as carrying it out would refuse it (F1)', async () => {
    const { engine, tx, masters } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(master);
    masters.findConflicts.mockResolvedValue([{ kind: 'TEACHER', corridorMinutes: 5, message: 'Läraren behöver 5 minuter mellan lektionerna, och Svenska står för nära.', masterLessonId: 'master-2' }]);
    tx['masterLesson']!['findMany']!.mockResolvedValue([
      { id: 'master-2', dayOfWeek: 2, startTime: time('11:00'), endTime: time('12:00'), subject: { name: 'Svenska' }, studentGroup: { name: '4B' } },
    ]);
    expect(await engine.evaluate(tx as never, template())).toEqual({
      state: 'CONFLICT',
      conflicts: [{ kind: 'CHANGEOVER', other: { className: '4B', subjectName: 'Svenska', day: 2, start: '11:00', end: '12:00' } }],
    });
  });

  it('names a move that stands against a teacher’s day rule as DAY, also when the hit carries a corridor, and not as CHANGEOVER (g695 D19)', async () => {
    const { engine, tx, masters } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(master);
    masters.findConflicts.mockResolvedValue([{ kind: 'DAY', corridorMinutes: 10, message: 'Läraren har en regel för dagen.', masterLessonId: 'master-2' }]);
    tx['masterLesson']!['findMany']!.mockResolvedValue([
      { id: 'master-2', dayOfWeek: 2, startTime: time('11:00'), endTime: time('12:00'), subject: { name: 'Svenska' }, studentGroup: { name: '4B' } },
    ]);
    expect(await engine.evaluate(tx as never, template())).toEqual({
      state: 'CONFLICT',
      conflicts: [{ kind: 'DAY', other: { className: '4B', subjectName: 'Svenska', day: 2, start: '11:00', end: '12:00' } }],
    });
  });

  describe('a lesson Generera wrote from a förläggning (review of #293: a CONFLICT with nothing to name)', () => {
    it('is REFUSED with its own reason before any clash is looked for, for a move and for a split', async () => {
      for (const kind of ['TEMPLATE_MOVE', 'TEMPLATE_SPLIT'] as const) {
        const { engine, tx, masters } = setup();
        tx['masterLesson']!['findUnique']!.mockResolvedValue(master);
        tx['masterLesson']!['findMany']!.mockResolvedValue([{ id: 'master-1' }]);
        const change = template({ kind, ...(kind === 'TEMPLATE_SPLIT' ? { keepEnd: time('09:00') } : {}) });
        expect(await engine.evaluate(tx as never, change)).toEqual({ state: 'REFUSED', reason: 'LESSON_IS_PLACED' });
        expect(tx['masterLesson']!['findMany']).toHaveBeenCalledWith({ where: { id: { in: ['master-1'] }, fromPlacement: true }, select: { id: true } });
        expect(masters.findConflicts).not.toHaveBeenCalled();
      }
    });

    it('is no concern of a change of one date: that lesson is the date’s own, and nothing is asked of the template', async () => {
      const { engine, tx } = setup();
      await engine.evaluate(tx as never, row({ kind: 'OCCASION_CANCEL' }));
      expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
    });

    it('lets a lesson that no förläggning wrote through to the clash search as before', async () => {
      const { engine, tx, masters } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(master);
      tx['masterLesson']!['findMany']!.mockResolvedValue([]);
      expect(await engine.evaluate(tx as never, template())).toEqual({ state: 'OK' });
      expect(masters.findConflicts).toHaveBeenCalledTimes(1);
    });
  });

  it('is OK when the editor’s check finds nothing, with the room the draft asks for', async () => {
    const { engine, tx, masters } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(master);
    expect(await engine.evaluate(tx as never, template({ targetRoomId: 'room-2' }))).toEqual({ state: 'OK' });
    expect(masters.findConflicts.mock.calls[0]![3]).toMatchObject({ roomId: 'room-2' });
  });

  it('judges a split’s second part as a new lesson, beside the first part shortened when it lands on the same day', async () => {
    const { engine, tx, masters } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(master);
    await engine.evaluate(tx as never, template({ kind: 'TEMPLATE_SPLIT', targetDayOfWeek: 1, targetStart: time('09:00'), targetEnd: time('09:30'), keepEnd: time('09:00') }));
    const [, , identity, candidate, options] = masters.findConflicts.mock.calls[0]!;
    expect(identity.id).toBeNull();
    expect(candidate).toMatchObject({ dayOfWeek: 1, startMinutes: 540, endMinutes: 570 });
    expect(options.excludeIds).toEqual(['master-1']);
    expect(options.alongside).toHaveLength(1);
    expect(options.alongside[0]).toMatchObject({ id: 'master-1', endTime: time('09:00') });
    // On another day the first part is nobody’s neighbour.
    await engine.evaluate(tx as never, template({ kind: 'TEMPLATE_SPLIT', targetDayOfWeek: 2, targetStart: time('09:00'), targetEnd: time('09:30'), keepEnd: time('09:00') }));
    expect(masters.findConflicts.mock.calls[1]![4].alongside).toEqual([]);
  });

  it('finds nothing to check when the template lesson is gone or the target is missing', async () => {
    const { engine, tx, masters } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValueOnce(null);
    expect(await engine.evaluate(tx as never, template())).toEqual({ state: 'OK' });
    expect(await engine.evaluate(tx as never, template({ targetDayOfWeek: null }))).toEqual({ state: 'OK' });
    expect(masters.findConflicts).not.toHaveBeenCalled();
  });
});

describe('ClassTeacherEngine.publishOne', () => {
  beforeEach(() => jest.clearAllMocks());

  it('answers what the check found and writes nothing', async () => {
    for (const [world, expected] of [
      [{ frame: 'PAST' }, { id: 'change-1', outcome: 'REFUSED', reason: 'PAST' }],
      [{ frame: 'LESSON_GONE' }, { id: 'change-1', outcome: 'GONE' }],
      [{ version: 'v2', snapshot: { status: 'CANCELLED' } }, { id: 'change-1', outcome: 'STALE', changed: [{ field: 'roomId', was: 'room-1', now: null }, { field: 'status', was: 'SCHEDULED', now: 'CANCELLED' }] }],
    ] as const) {
      const { engine, dated, tx } = setup(world);
      expect(await engine.publishOne(actor, row())).toEqual(expected);
      expect(dated.cancelIn).not.toHaveBeenCalled();
      expect(tx['classTeacherChange']!['updateMany']).not.toHaveBeenCalled();
    }
  });

  it('answers CONFLICT with the clashes the check named', async () => {
    const { engine, tx } = setup();
    tx['calendarLesson']!['findUnique']!.mockResolvedValue({
      id: 'lesson-1', date: day('2027-03-22'), startsAt: new Date('2027-03-22T08:30:00.000Z'), endsAt: new Date('2027-03-22T09:30:00.000Z'),
      roomId: 'room-1', subjectId: 'subject-1', studentGroupId: 'class-1', studentGroup: { academicYearId: 'year-1' }, teachers: [], extraGroups: [], participants: [],
    });
    (datedConflicts as jest.Mock).mockResolvedValueOnce([{ kind: 'BREAK' }]);
    expect(await engine.publishOne(actor, row({ kind: 'OCCASION_ROOM', targetRoomId: 'room-2' }))).toEqual({
      id: 'change-1',
      outcome: 'CONFLICT',
      conflicts: [{ kind: 'BREAK' }],
    });
  });

  it('cancels through the day operations, in the draft’s transaction, as the actor, with the draft’s note as the reason, and marks the draft published there', async () => {
    const { engine, dated, tx } = setup();
    const draft = row({ note: 'Studiebesök', rev: 3 });
    claims(tx, draft);
    expect(await engine.publishOne(actor, draft)).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
    expect(dated.cancelIn).toHaveBeenCalledWith(tx, 'lesson-1', { reason: 'Studiebesök', cause: 'MANUAL' }, actor, { broadcastLesson: false });
    // No claim: the only write of the draft is the mark, at the revision the publisher read, after the lesson is written, and in the same transaction.
    expect(tx['classTeacherChange']!['updateMany']).toHaveBeenCalledTimes(1);
    expect(tx['classTeacherChange']!['updateMany']).toHaveBeenCalledWith({ where: { id: 'change-1', rev: 3, status: 'DRAFT' }, data: { status: 'PUBLISHED' } });
    expect(dated.cancelIn.mock.invocationCallOrder[0]).toBeLessThan(tx['classTeacherChange']!['updateMany']!.mock.invocationCallOrder[0]!);
  });

  it('takes the locks in the editor’s order, with the draft’s lock among them: the publication lock, the year (a change of the template only), the draft’s lock (advisory: its row is held only at the mark), and only then judges and writes', async () => {
    const order: string[] = [];
    (enterGrundschemaWrite as jest.Mock).mockImplementation(async () => void order.push('publication'));
    for (const [draft, expected] of [
      [row(), ['publication', 'draft', 'judge', 'write', 'row', 'mark']],
      [row({ kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 3, targetStart: time('10:00'), targetEnd: time('11:00') }), ['publication', 'year', 'draft', 'judge', 'write', 'row', 'mark']],
    ] as const) {
      order.length = 0;
      const { engine, dated, masters, tx } = setup();
      claims(tx, draft);
      tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
      tx['$executeRaw']!.mockImplementation(async (statement: unknown) => {
        const text = (statement as string[]).join('?');
        if (text.includes('lock_years_for_grundschema_edit')) order.push('year');
        if (text.includes('class-teacher-draft')) order.push('draft');
      });
      const raw = tx['$queryRaw']!.getMockImplementation()!;
      tx['$queryRaw']!.mockImplementation(async (statement: unknown) => {
        const text = sql(statement);
        if (text.includes('class_teacher_frame')) order.push('judge');
        if (text.includes('SKIP LOCKED')) order.push('row');
        return raw(statement);
      });
      dated.cancelIn.mockImplementation(async () => {
        order.push('write');
        return { updated: {}, announce: jest.fn() };
      });
      masters.update.mockImplementation(async () => {
        order.push('write');
        return {};
      });
      tx['classTeacherChange']!['updateMany']!.mockImplementation(async () => {
        order.push('mark');
        return { count: 1 };
      });
      await engine.publishOne(actor, draft);
      expect([...new Set(order)]).toEqual(expected);
    }
    (enterGrundschemaWrite as jest.Mock).mockReset().mockResolvedValue('DIRECT');
  });

  it('carries out nothing for a draft that is not a draft any more, or has another revision than the one read, and says it is gone', async () => {
    for (const held of [null, { rev: 2, status: 'PUBLISHED' }, { rev: 2, status: 'DRAFT' }]) {
      const { engine, dated, masters, tx } = setup();
      // Everything but the draft's read is answered as in any other test, so that a draft that is let through is judged OK and written: only that read's answer says it is gone.
      const standard = tx['$queryRaw']!.getMockImplementation()!;
      tx['$queryRaw']!.mockImplementation(async (statement: unknown) => (sql(statement).includes('FROM "ClassTeacherChanges"') ? (held === null ? [] : [held]) : standard(statement)));
      expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'GONE' });
      expect(await engine.publishOne(actor, row({ kind: 'TEMPLATE_SPLIT', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 2, targetStart: time('09:00'), targetEnd: time('09:30'), keepEnd: time('09:00') }))).toEqual({ id: 'change-1', outcome: 'GONE' });
      expect(dated.cancelIn).not.toHaveBeenCalled();
      expect(masters.update).not.toHaveBeenCalled();
      expect(masters.create).not.toHaveBeenCalled();
      expect(tx['classTeacherChange']!['updateMany']).not.toHaveBeenCalled();
    }
  });

  it('two that publish the same draft at once carry it out once: the second waits at the draft’s lock for the first’s commit and finds it published (GONE), whenever it started', async () => {
    const { engine, masters, tx } = setup();
    const draft = row({ kind: 'TEMPLATE_SPLIT', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 2, targetStart: time('09:00'), targetEnd: time('09:30'), keepEnd: time('09:00') });
    tx['masterLesson']!['findUnique']!.mockResolvedValue({ id: 'master-1', academicYearId: 'year-1', subjectId: 'subject-1', studentGroupId: 'class-1', teacherId: 'teacher-1', coTeacherId: null, roomId: 'room-1', dayOfWeek: 1, startTime: time('08:30'), endTime: time('09:30'), isLocked: true, recurrence: 'ALL_WEEKS', startDate: day('2027-01-11'), endDate: null, extraGroups: [], participants: [], subject: { name: 'Matte' } });
    // What the draft's lock does: whoever gets it first sees a draft; whoever gets it after the first's commit reads the row published.
    let published = false;
    tx['$queryRaw']!.mockImplementation(async (statement: unknown) => (sql(statement).includes('FROM "ClassTeacherChanges"') ? [{ rev: 1, status: published ? 'PUBLISHED' : 'DRAFT' }] : sql(statement).includes('_version') ? [{ version: 'v1', snapshot: {} }] : sql(statement).includes('class_teacher_frame') ? [{ reason: null }] : []));
    tx['classTeacherChange']!['updateMany']!.mockImplementation(async () => {
      published = true;
      return { count: 1 };
    });
    const outcomes = [await engine.publishOne(actor, draft), await engine.publishOne(actor, draft)];
    expect(outcomes.map((one) => one.outcome)).toEqual(['PUBLISHED', 'GONE']);
    expect(masters.create).toHaveBeenCalledTimes(1);
    expect(masters.update).toHaveBeenCalledTimes(1);
  });

  it('changes a room through the day operations, in the draft’s transaction', async () => {
    const { engine, dated, tx } = setup();
    const draft = row({ kind: 'OCCASION_ROOM', targetRoomId: 'room-2' });
    claims(tx, draft);
    tx['calendarLesson']!['findUnique']!.mockResolvedValue(null);
    await engine.publishOne(actor, draft);
    expect(dated.changeRoomIn).toHaveBeenCalledWith(tx, 'lesson-1', { roomId: 'room-2' }, { broadcastLesson: false, actorId: actor.userId });
  });

  it('says the cover board changed after the commit, not in the transaction: what a service leaves for after its commit is said when the transaction is over', async () => {
    const { engine, dated, tx } = setup();
    const announce = jest.fn();
    let announcedInside = false;
    dated.cancelIn.mockResolvedValue({ updated: {}, announce });
    const draft = row();
    claims(tx, draft);
    tx['classTeacherChange']!['updateMany']!.mockImplementation(async () => {
      announcedInside = announce.mock.calls.length > 0;
      return { count: 1 };
    });
    await engine.publishOne(actor, draft);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announcedInside).toBe(false);
  });

  it('says nothing to the board of a draft whose transaction rolled back, and answers GONE for a draft the klasslärare saved or discarded while it was carried out (the mark finds another revision)', async () => {
    const { engine, dated, tx } = setup();
    const announce = jest.fn();
    dated.cancelIn.mockResolvedValue({ updated: {}, announce });
    claims(tx, row());
    tx['classTeacherChange']!['updateMany']!.mockResolvedValue({ count: 0 });
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'GONE' });
    expect(announce).not.toHaveBeenCalled();
  });

  it('holds the draft by an advisory lock keyed on its id, and its row only at the mark and without waiting for it (a deleter of the lesson, room or class that waits for the row, and a publisher that waits for the lesson, were a deadlock)', async () => {
    const { engine, tx } = setup();
    const draft = row();
    claims(tx, draft);
    const locked: string[] = [];
    tx['$executeRaw']!.mockImplementation(async (statement: unknown) => void locked.push((statement as string[]).join('?')));
    expect(await engine.publishOne(actor, draft)).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
    expect(locked.filter((text) => text.includes('class-teacher-draft'))).toHaveLength(1);
    const reads = tx['$queryRaw']!.mock.calls.map((call) => sql(call[0]));
    const ofTheRow = reads.filter((text) => text.includes('FROM "ClassTeacherChanges"'));
    expect(ofTheRow).toHaveLength(2);
    expect(ofTheRow[0]).not.toContain(' FOR ');
    expect(ofTheRow[1]).toMatch(/ FOR NO KEY UPDATE SKIP LOCKED$/);
    expect(reads.filter((text) => text.includes('FOR UPDATE') || text.includes('FOR SHARE'))).toEqual([]);
    // The row is written once, at the mark, and the mark is held to the revision that was read.
    expect(tx['classTeacherChange']!['updateMany']).toHaveBeenCalledTimes(1);
  });

  it('rolls back and answers GONE when the row cannot be held at the mark (somebody is writing it, or it is not as it was judged): nothing is marked, and nobody is told', async () => {
    const { engine, tx, dated, realtime } = setup();
    const draft = row();
    claims(tx, draft);
    const announce = jest.fn();
    dated.cancelIn.mockResolvedValue({ updated: {}, announce });
    const standard = tx['$queryRaw']!.getMockImplementation()!;
    const asked: unknown[][] = [];
    tx['$queryRaw']!.mockImplementation(async (statement: unknown) => {
      if (!sql(statement).includes('SKIP LOCKED')) return standard(statement);
      asked.push((statement as { values: unknown[] }).values);
      return [];
    });
    expect(await engine.publishOne(actor, draft)).toEqual({ id: 'change-1', outcome: 'GONE' });
    // The row of this draft, at the revision that was judged.
    expect(asked).toEqual([[draft.id, draft.rev]]);
    expect(dated.cancelIn).toHaveBeenCalledTimes(1);
    expect(tx['classTeacherChange']!['updateMany']).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
    expect(realtime.notifyLessonChanged).not.toHaveBeenCalled();
  });

  it('moves a template lesson through the editor’s own update, in the draft’s transaction, keeping the room unless one is asked for', async () => {
    const { engine, masters, tx } = setup();
    const move = row({ kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 3, targetStart: time('10:00'), targetEnd: time('11:00') });
    claims(tx, move);
    tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
    await engine.publishOne(actor, move);
    expect(masters.update).toHaveBeenCalledWith('master-1', { dayOfWeek: 3, startTime: '10:00', endTime: '11:00' }, actor, tx);
    claims(tx, { ...move, targetRoomId: 'room-2' });
    await engine.publishOne(actor, { ...move, targetRoomId: 'room-2' });
    expect(masters.update).toHaveBeenLastCalledWith('master-1', { dayOfWeek: 3, startTime: '10:00', endTime: '11:00', roomId: 'room-2' }, actor, tx);
  });

  describe('what the editor took out of the calendar is in the outcome (g646)', () => {
    const move = row({ kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 3, targetStart: time('10:00'), targetEnd: time('11:00') });

    it('says how many dated lessons the move took and how many of them carried anything the school did on their day, as the editor answered it', async () => {
      const { engine, masters, tx } = setup();
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
      masters.update.mockResolvedValue({ removedCalendarLessons: 4, removedWithDayWork: 2 });
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'PUBLISHED', removed: { lessons: 4, withDayWork: 2 } });
    });

    it('says nothing of it when nothing was taken, and nothing of a draft that is not a move of the template', async () => {
      const { engine, masters, tx } = setup();
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
      masters.update.mockResolvedValue({ removedCalendarLessons: 0, removedWithDayWork: 0 });
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
      masters.update.mockResolvedValue({});
      claims(tx, move);
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
      const draft = row();
      claims(tx, draft);
      expect(await engine.publishOne(actor, draft)).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
    });

    it('says a single lesson taken, with and without anything on its day (the boundary of one)', async () => {
      const { engine, masters, tx } = setup();
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
      masters.update.mockResolvedValue({ removedCalendarLessons: 1, removedWithDayWork: 1 });
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'PUBLISHED', removed: { lessons: 1, withDayWork: 1 } });
      claims(tx, move);
      masters.update.mockResolvedValue({ removedCalendarLessons: 1, removedWithDayWork: 0 });
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'PUBLISHED', removed: { lessons: 1, withDayWork: 0 } });
    });

    it('judges the draft without asking beforehand what the move takes: the editor answers it, and the preview’s reads would be made inside the publication’s locks and thrown away', async () => {
      const { engine, masters, tx } = setup();
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
      masters.update.mockResolvedValue({ removedCalendarLessons: 1, removedWithDayWork: 1 });
      const judge = jest.spyOn(engine, 'evaluate');
      await engine.publishOne(actor, move);
      expect(judge).toHaveBeenCalledWith(expect.anything(), move, { withoutRemoval: true });
      judge.mockClear();
      claims(tx, move);
      await engine.publishOne(actor, move, { forTeacher: true });
      expect(judge).toHaveBeenCalledWith(expect.anything(), move, { forTeacher: true, withoutRemoval: true });
    });

    it('says lessons taken that carried nothing as a count of lessons with no day work', async () => {
      const { engine, masters, tx } = setup();
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
      masters.update.mockResolvedValue({ removedCalendarLessons: 3, removedWithDayWork: 0 });
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'PUBLISHED', removed: { lessons: 3, withDayWork: 0 } });
    });
  });

  const lesson = {
    id: 'master-1', academicYearId: 'year-1', subjectId: 'subject-1', studentGroupId: 'class-1', teacherId: 'teacher-1', coTeacherId: null, roomId: 'room-1',
    dayOfWeek: 1, startTime: time('08:30'), endTime: time('09:30'), isLocked: true, recurrence: 'ALL_WEEKS', startDate: day('2027-01-11'), endDate: null,
    extraGroups: [], participants: [], subject: { name: 'Matte' },
  };
  const split = row({ kind: 'TEMPLATE_SPLIT', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 2, targetStart: time('09:00'), targetEnd: time('09:30'), keepEnd: time('09:00') });

  it('splits by shortening the lesson first and then making the second part of the same class, subject and teacher, both in the draft’s transaction', async () => {
    const { engine, masters, tx } = setup();
    claims(tx, { ...split, targetRoomId: 'room-2' });
    tx['masterLesson']!['findUnique']!.mockResolvedValue(lesson);
    expect(await engine.publishOne(actor, { ...split, targetRoomId: 'room-2' })).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
    expect(masters.update).toHaveBeenCalledWith('master-1', { endTime: '09:00' }, actor, tx);
    expect(masters.create).toHaveBeenCalledWith(
      {
        academicYearId: 'year-1', subjectId: 'subject-1', studentGroupId: 'class-1', teacherId: 'teacher-1', coTeacherId: null, roomId: 'room-2',
        dayOfWeek: 2, startTime: '09:00', endTime: '09:30', isLocked: true, recurrence: 'ALL_WEEKS', startDate: '2027-01-11', endDate: undefined,
      },
      actor,
      tx,
    );
    expect(masters.update.mock.invocationCallOrder[0]).toBeLessThan(masters.create.mock.invocationCallOrder[0]!);
  });

  it('a second part that cannot be made leaves nothing to put back: the transaction rolls back with the first part in it, and the answer is the clash', async () => {
    const { engine, masters, tx } = setup();
    claims(tx, split);
    tx['masterLesson']!['findUnique']!.mockResolvedValue(lesson);
    masters.create.mockRejectedValueOnce(new ConflictException('taken'));
    const outcome = await engine.publishOne(actor, split);
    expect(outcome).toMatchObject({ id: 'change-1', outcome: 'CONFLICT' });
    // The shortening is written in the same transaction that fails, and is not written again to put it back; the draft is not marked and stays a draft, untouched.
    expect(masters.update).toHaveBeenCalledTimes(1);
    expect(tx['classTeacherChange']!['updateMany']).not.toHaveBeenCalled();
  });

  it('names the clash the editor found after the claim by its kind alone to a klasslärare in a school that publishes through a draft, and in full to an administrator', async () => {
    (publishModeOf as jest.Mock).mockResolvedValue('DRAFT');
    const neighbour = { id: 'master-2', dayOfWeek: 2, startTime: time('10:00'), endTime: time('11:00'), subject: { name: 'Svenska' }, studentGroup: { name: '4B' } };
    for (const [options, expected] of [
      [{ forTeacher: true }, [{ kind: 'ROOM' }]],
      [{}, [{ kind: 'ROOM', other: { className: '4B', subjectName: 'Svenska', day: 2, start: '10:00', end: '11:00' } }]],
    ] as const) {
      const { engine, masters, tx } = setup();
      const move = row({ kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 2, targetStart: time('10:00'), targetEnd: time('11:00') });
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue(lesson);
      tx['masterLesson']!['findMany']!.mockResolvedValue([neighbour]);
      // The first look finds nothing in the way; a write later the editor's own does, and the second look names it.
      masters.findConflicts.mockResolvedValueOnce([]).mockResolvedValue([{ kind: 'ROOM', message: 'x', masterLessonId: 'master-2' }]);
      masters.update.mockRejectedValueOnce(new ConflictException('taken'));
      expect({ options, outcome: await engine.publishOne(actor, move, options) }).toEqual({ options, outcome: { id: 'change-1', outcome: 'CONFLICT', conflicts: expected } });
      expect(masters.findConflicts).toHaveBeenCalledTimes(2);
    }
  });

  it('a split of a lesson that is gone is a conflict, not a half-made change', async () => {
    const { engine, masters, tx } = setup();
    claims(tx, split);
    tx['masterLesson']!['findUnique']!.mockResolvedValue(null);
    expect((await engine.publishOne(actor, split)).outcome).toBe('CONFLICT');
    expect(masters.update).not.toHaveBeenCalled();
  });

  describe('a lesson Generera wrote from a förläggning', () => {
    const move = row({ kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 3, targetStart: time('10:00'), targetEnd: time('11:00') });

    it('is refused before the draft is written, with the reason, and the editor is never asked', async () => {
      const { engine, tx, masters } = setup();
      claims(tx, move);
      tx['masterLesson']!['findMany']!.mockResolvedValue([{ id: 'master-1' }]);
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'REFUSED', reason: 'LESSON_IS_PLACED' });
      expect(tx['classTeacherChange']!['updateMany']).not.toHaveBeenCalled();
      expect(masters.update).not.toHaveBeenCalled();
    });

    it('is a REFUSED with the reason, and not a CONFLICT with no clash in it, when the lesson was written from a förläggning between the judging and the writing', async () => {
      const { engine, tx, masters } = setup();
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ id: 'master-1', academicYearId: 'year-1', schoolId: 'school-1', studentGroupId: 'class-1', subjectId: 'subject-1', teacherId: 'teacher-1', coTeacherId: null, roomId: 'room-1', dayOfWeek: 1, startTime: time('08:30'), endTime: time('09:30'), recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroups: [], participants: [], subject: { name: 'Matte' } });
      tx['masterLesson']!['findMany']!.mockResolvedValue([]);
      masters.update.mockRejectedValueOnce(new ConflictException({ message: 'Lektionen är förlagd på timplanen.', code: LESSON_IS_PLACED }));
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'REFUSED', reason: 'LESSON_IS_PLACED' });
      // Asked once, before the claim: the answer is not looked up again for a clash that is not there.
      expect(tx['$queryRaw']!.mock.calls.filter((call) => sql(call[0]).includes('class_teacher_frame'))).toHaveLength(1);
    });

    it('is a REFUSED with its own reason, and not a CONFLICT with no clash in it, when the school has not answered the question before a change in Direkt (P5)', async () => {
      const { engine, tx, masters } = setup();
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ id: 'master-1', academicYearId: 'year-1', schoolId: 'school-1', studentGroupId: 'class-1', subjectId: 'subject-1', teacherId: 'teacher-1', coTeacherId: null, roomId: 'room-1', dayOfWeek: 1, startTime: time('08:30'), endTime: time('09:30'), recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroups: [], participants: [], subject: { name: 'Matte' } });
      tx['masterLesson']!['findMany']!.mockResolvedValue([]);
      // The editor's own guard (src/publication/direct-reach.ts) rolled the move back: a klasslärare cannot answer the question, an administrator does.
      masters.update.mockRejectedValueOnce(new ConflictException({ message: 'Ändringen når elever och vårdnadshavare i en publicerad period.', code: 'DIRECT_REACH_UNANSWERED', params: { validFrom: '2027-01-11', validTo: '2027-06-11' } }));
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'REFUSED', reason: 'DIRECT_REACH_UNANSWERED' });
      // Nothing is judged again for a clash that is not there.
      expect(tx['$queryRaw']!.mock.calls.filter((call) => sql(call[0]).includes('class_teacher_frame'))).toHaveLength(1);
    });

    it('still asks again about a clash the editor found that carries no code of its own', async () => {
      const { engine, tx, masters } = setup();
      claims(tx, move);
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ id: 'master-1', academicYearId: 'year-1', schoolId: 'school-1', studentGroupId: 'class-1', subjectId: 'subject-1', teacherId: 'teacher-1', coTeacherId: null, roomId: 'room-1', dayOfWeek: 1, startTime: time('08:30'), endTime: time('09:30'), recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroups: [], participants: [], subject: { name: 'Matte' } });
      tx['masterLesson']!['findMany']!.mockResolvedValue([]);
      masters.update.mockRejectedValueOnce(new ConflictException('The teacher is busy.'));
      expect(await engine.publishOne(actor, move)).toEqual({ id: 'change-1', outcome: 'CONFLICT', conflicts: [] });
      expect(tx['$queryRaw']!.mock.calls.filter((call) => sql(call[0]).includes('class_teacher_frame'))).toHaveLength(2);
    });
  });

  it('answers FAILED for an editor refusal that is not a clash, and for what is not a refusal when the draft is still a draft', async () => {
    const { engine, dated, tx } = setup();
    claims(tx, row());
    dated.cancelIn.mockRejectedValueOnce(new BadRequestException('Only scheduled lessons can be cancelled.'));
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'FAILED' });
    // What is not a refusal is read from the draft's row (see 'what a failure that is no refusal came to'): a draft that is still a draft is FAILED.
    tx['classTeacherChange']!['findUnique']!.mockResolvedValue({ status: 'DRAFT' });
    dated.cancelIn.mockRejectedValueOnce(new Error('boom'));
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'FAILED' });
    // Never marked, and nothing else of the draft written: the draft is as it was.
    expect(tx['classTeacherChange']!['updateMany']).not.toHaveBeenCalled();
  });

  describe('a date’s lesson moved', () => {
    const moved = row({ kind: 'OCCASION_MOVE', targetDate: day('2027-03-23'), targetStart: time('10:00'), targetEnd: time('11:00'), note: 'Flyttad' });
    const lessonRow = {
      id: 'lesson-1',
      status: 'SCHEDULED',
      date: day('2027-03-22'),
      startsAt: new Date('2027-03-22T08:30:00.000Z'),
      endsAt: new Date('2027-03-22T09:30:00.000Z'),
      subjectId: 'subject-1',
      studentGroupId: 'class-1',
      studentGroup: { academicYearId: 'year-1' },
      subject: { name: 'Matte' },
      note: null as string | null,
      roomId: 'room-1' as string | null,
      teachers: [{ teacherId: 'teacher-1' }],
      extraGroups: [],
      participants: [],
      movesFrom: [] as Array<{ studentId: string }>,
    };

    it('locks the lesson, judges it once more, writes its new hours and tells the class, the guardians and the teacher', async () => {
      const { engine, tx, notifications, realtime } = setup();
      claims(tx, moved);
      tx['calendarLesson']!['findUnique']!.mockImplementation(async (args: { select: Record<string, unknown> }) =>
        args.select['status'] ? lessonRow : { ...lessonRow, roomId: 'room-1', endsAt: new Date('2027-03-22T09:30:00.000Z') },
      );
      // A guardian of two is told which child (N3): read for everybody the notice goes to, and put on the notice.
      const children = new Map([['guardian-1', [{ id: 'pupil-1', name: 'Ada' }]]]);
      notifications.childrenToName.mockResolvedValueOnce(children);
      expect(await engine.publishOne(actor, moved)).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
      const write = tx['calendarLesson']!['update']!.mock.calls[0]![0];
      expect(write.where).toEqual({ id: 'lesson-1' });
      expect(write.data.date).toEqual(day('2027-03-23'));
      expect(write.data.startsAt.toISOString()).toBe('2027-03-23T09:00:00.000Z');
      expect(write.data.endsAt.toISOString()).toBe('2027-03-23T10:00:00.000Z');
      expect(write.data.roomId).toBe('room-1');
      // Where it stood is written beside it, and the read asks for what an earlier move left there, so that a second move does not take it for the origin.
      expect(write.data).toMatchObject({
        movedFromDate: day('2027-03-22'),
        movedFromStartsAt: new Date('2027-03-22T08:30:00.000Z'),
        movedFromEndsAt: new Date('2027-03-22T09:30:00.000Z'),
        movedFromRoomId: 'room-1',
      });
      expect(tx['calendarLesson']!['findUnique']!.mock.calls.map(([args]: [{ select: Record<string, unknown> }]) => args.select)).toContainEqual(
        expect.objectContaining({ movedFromDate: true, movedFromStartsAt: true, movedFromEndsAt: true, movedFromRoomId: true, endsAt: true }),
      );
      expect(write.data.note).toBe('Flyttad');
      // The apps are told of the lesson once the transaction has committed, never inside it.
      await new Promise((resolve) => setImmediate(resolve));
      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, 'lesson-1');
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ schoolId: 'school-1', userIds: ['pupil-1', 'guardian-1', 'teacher-1'], type: 'SCHEDULE_CHANGED' }),
      );
      expect(notifications.childrenToName).toHaveBeenCalledWith(tx, ['pupil-1', 'guardian-1']);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ children, meta: expect.objectContaining({ fromStartsAt: '2027-03-22T08:30:00.000Z', startsAt: '2027-03-23T09:00:00.000Z' }) }),
      );
      expect(realtime.notifyCoverBoardChanged).toHaveBeenCalledWith('school-1', '2027-03-22', '2027-03-23');
    });

    it('does not tell the one who publishes the move when they are the lesson’s teacher', async () => {
      const { engine, tx, notifications } = setup();
      claims(tx, moved);
      tx['calendarLesson']!['findUnique']!.mockImplementation(async (args: { select: Record<string, unknown> }) =>
        args.select['status'] ? lessonRow : { ...lessonRow, roomId: 'room-1', endsAt: new Date('2027-03-22T09:30:00.000Z') },
      );
      await engine.publishOne({ ...actor, userId: 'teacher-1' }, moved);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ userIds: ['pupil-1', 'guardian-1'], type: 'SCHEDULE_CHANGED' }));
    });

    it('does not tell a pupil moved off the lesson for the day that it has moved, as the day operations do not', async () => {
      const { engine, tx, notifications } = setup();
      claims(tx, moved);
      tx['calendarLesson']!['findUnique']!.mockImplementation(async (args: { select: Record<string, unknown> }) =>
        args.select['status'] ? { ...lessonRow, movesFrom: [{ studentId: 'pupil-9' }] } : { ...lessonRow, roomId: 'room-1', endsAt: new Date('2027-03-22T09:30:00.000Z') },
      );
      await engine.publishOne(actor, moved);
      expect(tx['calendarLesson']!['findUnique']!.mock.calls.some(([args]: [{ select: Record<string, unknown> }]) => args.select['movesFrom'] !== undefined)).toBe(true);
      expect(notifications.recipientsForLessons).toHaveBeenCalledWith(tx, [expect.objectContaining({ movedOffIds: ['pupil-9'] })]);
    });

    it('is refused by the second look when the lesson is no longer scheduled, has changed or the hour is taken', async () => {
      for (const [lessonOver, version, clashes] of [
        [{ status: 'CANCELLED' }, 'v1', []],
        [{}, 'v2', []],
        [{}, 'v1', [{ kind: 'TEACHER' }]],
      ] as const) {
        const { engine, tx } = setup({ version });
        tx['calendarLesson']!['findUnique']!.mockImplementation(async (args: { select: Record<string, unknown> }) =>
          args.select['status'] ? { ...lessonRow, ...lessonOver } : { ...lessonRow, roomId: null, endsAt: new Date('2027-03-22T09:30:00.000Z') },
        );
        claims(tx, moved);
        (datedConflicts as jest.Mock).mockReset().mockResolvedValueOnce([]).mockResolvedValue(clashes);
        const outcome = await engine.publishOne(actor, moved);
        expect(['CONFLICT', 'STALE', 'REFUSED']).toContain(outcome.outcome);
        expect(tx['calendarLesson']!['update']).not.toHaveBeenCalled();
      }
    });

    it('says the board changed over both days, earlier first, also when a lesson moves back', async () => {
      const { engine, tx, realtime } = setup();
      claims(tx, moved);
      tx['calendarLesson']!['findUnique']!.mockImplementation(async (args: { select: Record<string, unknown> }) =>
        args.select['status'] ? { ...lessonRow, date: day('2027-03-25'), roomId: null } : { ...lessonRow, roomId: null, endsAt: new Date('2027-03-22T09:30:00.000Z') },
      );
      await engine.publishOne(actor, moved);
      expect(realtime.notifyCoverBoardChanged).toHaveBeenCalledWith('school-1', '2027-03-23', '2027-03-25');
    });
  });
});

describe('ClassTeacherEngine.publishClass', () => {
  beforeEach(() => jest.clearAllMocks());

  it('publishes what is waiting, oldest first, and answers an outcome for each', async () => {
    const { engine, tx } = setup();
    const first = row({ id: 'a', createdAt: new Date('2027-03-15T08:00:00.000Z') });
    const second = row({ id: 'b', calendarLessonId: 'lesson-2', createdAt: new Date('2027-03-15T09:00:00.000Z') });
    tx['classTeacherChange']!['findMany']!.mockResolvedValue([first, second]);
    tx['classTeacherChange']!['findUnique']!.mockImplementation(async (args: { where: { id: string } }) => (args.where.id === 'a' ? first : second));
    tx['classTeacherChange']!['updateMany']!.mockResolvedValue({ count: 1 });
    const outcomes = await engine.publishClass(actor, 'class-1');
    expect(outcomes).toEqual([
      { id: 'a', outcome: 'PUBLISHED' },
      { id: 'b', outcome: 'PUBLISHED' },
    ]);
    expect(tx['classTeacherChange']!['findMany']).toHaveBeenCalledWith({
      where: { studentGroupId: 'class-1', status: 'DRAFT' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });

  it('asks only for the drafts named', async () => {
    const { engine, tx } = setup();
    tx['classTeacherChange']!['findMany']!.mockResolvedValue([]);
    await engine.publishClass(actor, 'class-1', ['x']);
    expect(tx['classTeacherChange']!['findMany']!.mock.calls[0]![0].where).toEqual({ studentGroupId: 'class-1', status: 'DRAFT', id: { in: ['x'] } });
  });

  describe('the drafts named that are not waiting', () => {
    it('answers GONE for a draft that was published or withdrawn before the call: the answer is not left empty', async () => {
      const { engine, tx } = setup();
      tx['classTeacherChange']!['findMany']!.mockResolvedValue([]);
      expect(await engine.publishClass(actor, 'class-1', ['x'])).toEqual([{ id: 'x', outcome: 'GONE' }]);
    });

    it('answers for each draft named, in the order named: the ones that went and the ones that are published now', async () => {
      const { engine, tx } = setup();
      const a = row({ id: 'a', createdAt: new Date('2027-03-15T08:00:00.000Z') });
      const c = row({ id: 'c', calendarLessonId: 'lesson-3', createdAt: new Date('2027-03-15T07:00:00.000Z') });
      tx['classTeacherChange']!['findMany']!.mockResolvedValue([c, a]);
      tx['classTeacherChange']!['findUnique']!.mockImplementation(async (args: { where: { id: string } }) => (args.where.id === 'a' ? a : c));
      tx['classTeacherChange']!['updateMany']!.mockResolvedValue({ count: 1 });
      expect(await engine.publishClass(actor, 'class-1', ['a', 'gone', 'c'])).toEqual([
        { id: 'a', outcome: 'PUBLISHED' },
        { id: 'gone', outcome: 'GONE' },
        { id: 'c', outcome: 'PUBLISHED' },
      ]);
    });

    it('answers once for a draft named twice', async () => {
      const { engine, tx } = setup();
      tx['classTeacherChange']!['findMany']!.mockResolvedValue([]);
      expect(await engine.publishClass(actor, 'class-1', ['x', 'x'])).toEqual([{ id: 'x', outcome: 'GONE' }]);
    });

    it('names no draft that was not named: with none named the answer is for what was waiting, and with none waiting it is empty', async () => {
      const { engine, tx } = setup();
      tx['classTeacherChange']!['findMany']!.mockResolvedValue([]);
      expect(await engine.publishClass(actor, 'class-1')).toEqual([]);
      expect(await engine.publishClass(actor, 'class-1', [])).toEqual([]);
    });
  });

  it('asks again after a pass that published something, so a lesson moved into the hour another leaves goes after it', async () => {
    const { engine, tx } = setup();
    const a = row({ id: 'a' });
    const b = row({ id: 'b', calendarLessonId: 'lesson-2' });
    tx['classTeacherChange']!['findMany']!.mockResolvedValue([a, b]);
    tx['classTeacherChange']!['findUnique']!.mockImplementation(async (args: { where: { id: string } }) => (args.where.id === 'a' ? a : b));
    tx['classTeacherChange']!['updateMany']!.mockResolvedValue({ count: 1 });
    // a meets a clash until b has gone: the first pass publishes b alone, the second a.
    let bDone = false;
    const publishOne = jest.spyOn(engine, 'publishOne').mockImplementation(async (_actor, change) => {
      if (change.id === 'b') {
        bDone = true;
        return { id: 'b', outcome: 'PUBLISHED' };
      }
      return bDone ? { id: 'a', outcome: 'PUBLISHED' } : { id: 'a', outcome: 'CONFLICT', conflicts: [{ kind: 'ROOM' }] };
    });
    expect(await engine.publishClass(actor, 'class-1')).toEqual([
      { id: 'a', outcome: 'PUBLISHED' },
      { id: 'b', outcome: 'PUBLISHED' },
    ]);
    expect(publishOne).toHaveBeenCalledTimes(3);
  });

  it('stops when a pass publishes nothing, and does not retry a draft that is refused', async () => {
    const { engine, tx } = setup();
    const a = row({ id: 'a' });
    const b = row({ id: 'b', calendarLessonId: 'lesson-2' });
    tx['classTeacherChange']!['findMany']!.mockResolvedValue([a, b]);
    tx['classTeacherChange']!['findUnique']!.mockImplementation(async (args: { where: { id: string } }) => (args.where.id === 'a' ? a : b));
    const publishOne = jest.spyOn(engine, 'publishOne').mockImplementation(async (_actor, change) =>
      change.id === 'a' ? { id: 'a', outcome: 'CONFLICT', conflicts: [] } : { id: 'b', outcome: 'REFUSED', reason: 'PAST' },
    );
    expect(await engine.publishClass(actor, 'class-1')).toEqual([
      { id: 'a', outcome: 'CONFLICT', conflicts: [] },
      { id: 'b', outcome: 'REFUSED', reason: 'PAST' },
    ]);
    expect(publishOne).toHaveBeenCalledTimes(2);
  });

  it('reads each draft again before publishing it, and calls one that has gone meanwhile GONE', async () => {
    const { engine, tx } = setup();
    tx['classTeacherChange']!['findMany']!.mockResolvedValue([row({ id: 'a' }), row({ id: 'b' })]);
    tx['classTeacherChange']!['findUnique']!.mockResolvedValueOnce(null).mockResolvedValueOnce(row({ id: 'b', status: 'PUBLISHED' }));
    expect(await engine.publishClass(actor, 'class-1')).toEqual([
      { id: 'a', outcome: 'GONE' },
      { id: 'b', outcome: 'GONE' },
    ]);
  });
});

// ---------------------------------------------------------------------------
// The board's rules, what a change of the template does to the calendar, and
// what a klasslärare may read of a school that publishes through a draft.
// ---------------------------------------------------------------------------

describe('ClassTeacherEngine.evaluate: the rest of what the editor holds a placement to', () => {
  const grundschema = {
    id: 'master-1',
    schoolId: 'school-1',
    academicYearId: 'year-1',
    studentGroupId: 'class-1',
    subjectId: 'subject-1',
    teacherId: 'teacher-1',
    coTeacherId: null,
    roomId: 'room-1',
    dayOfWeek: 1,
    startTime: time('08:30'),
    endTime: time('09:30'),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    extraGroups: [],
    participants: [],
    subject: { name: 'Matte' },
  };
  const move = (over: Partial<ChangeRow> = {}) =>
    row({ kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', date: null, targetDayOfWeek: 2, targetStart: time('10:00'), targetEnd: time('11:00'), ...over });
  /** A dated lesson of the template, as reconcilableLessons selects it. */
  const dated = (date: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({
    id: `cl-${date}`,
    date: day(date),
    startsAt: new Date(`${date}T${from}:00.000Z`),
    endsAt: new Date(`${date}T${to}:00.000Z`),
    roomId: 'room-1',
    studentGroup: { name: '4A' },
    _count: { lessonLogs: 0 },
    ...extra,
  });

  it('holds a lesson of the template to the board: the ramtid, the class’s meal and a closure on årskurser, by kind and with no lesson named', async () => {
    const facts = (over: Record<string, unknown>) => ({ ...noBoard, spans: new Map([['class-1', [4, 4]]]), ...over });
    const tue = (start: number, end: number) => ({ dayOfWeek: 2, startMinutes: start, endMinutes: end });
    for (const [expected, board] of [
      ['FRAME', facts({ frames: [{ min: 1, max: 6, day: null, start: 480, end: 900 }] })],
      ['LUNCH', facts({ sittings: new Map([['class-1|2', [{ studentGroupId: 'class-1', ...tue(630, 660) }]]]) })],
      ['GRADE_RULE', facts({ gradeRules: [{ resourceType: 'GRADE_LEVEL', minGradeLevel: 1, maxGradeLevel: 6, dayOfWeek: 2, startMinutes: 600, endMinutes: 720 }] })],
    ] as const) {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      (readBoardFacts as jest.Mock).mockResolvedValue(board);
      // 10:00-11:00 on a Tuesday: inside the frame 08:00-15:00 is fine, so the frame case moves the lesson to 15:30.
      const change = expected === 'FRAME' ? move({ targetStart: time('15:30'), targetEnd: time('16:30') }) : move();
      expect(await engine.evaluate(tx as never, change)).toEqual({ state: 'CONFLICT', conflicts: [{ kind: expected }] });
    }
  });

  it('holds a lesson to the meals of its own weeks when the class eats at another time in another part of the läsår (20270209090000)', async () => {
    // Tuesday: 11:00–11:30 in the autumn (to Sunday 2026-12-20), 11:30–12:00 from Monday 2027-01-11. The change moves the lesson to 11:30–12:00.
    const board = {
      ...noBoard,
      spans: new Map([['class-1', [4, 4]]]),
      sittings: new Map([[
        'class-1|2',
        [
          { studentGroupId: 'class-1', dayOfWeek: 2, startMinutes: 660, endMinutes: 690, startDate: null, endDate: '2026-12-20' },
          { studentGroupId: 'class-1', dayOfWeek: 2, startMinutes: 690, endMinutes: 720, startDate: '2027-01-11', endDate: null },
        ],
      ]]),
    };
    const onSpringsMeal = async (weeks: { startDate: Date | null; endDate: Date | null }) => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, ...weeks });
      (readBoardFacts as jest.Mock).mockResolvedValue(board);
      return engine.evaluate(tx as never, move({ targetStart: time('11:30'), targetEnd: time('12:00') }));
    };
    // A lesson of the autumn is clear of the spring's meal; one of the spring, and one of every week, are not.
    expect(await onSpringsMeal({ startDate: day('2026-08-17'), endDate: day('2026-12-18') })).toEqual({ state: 'OK' });
    expect(await onSpringsMeal({ startDate: day('2027-01-11'), endDate: day('2027-06-11') })).toEqual({ state: 'CONFLICT', conflicts: [{ kind: 'LUNCH' }] });
    expect(await onSpringsMeal({ startDate: null, endDate: null })).toEqual({ state: 'CONFLICT', conflicts: [{ kind: 'LUNCH' }] });
    // A lesson that starts in the autumn and has no end meets both meals.
    expect(await onSpringsMeal({ startDate: day('2026-12-18'), endDate: null })).toEqual({ state: 'CONFLICT', conflicts: [{ kind: 'LUNCH' }] });
  });

  it('reads the board with the year’s own numbering of its årskurser', async () => {
    const { engine, tx } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
    tx['academicYear']!['findUnique']!.mockResolvedValue({ gradeNumbering: 'TIOARIG' });
    await engine.evaluate(tx as never, move());
    expect(readBoardFacts).toHaveBeenCalledWith(tx, expect.objectContaining({ gradeNumbering: 'TIOARIG' }));
    expect(tx['academicYear']!['findUnique']).toHaveBeenCalledWith({ where: { id: 'year-1' }, select: { gradeNumbering: true } });
  });

  it('reads the board for the groups of the lesson on the day it moves to, and a school that holds nothing finds nothing', async () => {
    const { engine, tx } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
    expect(await engine.evaluate(tx as never, move())).toEqual({ state: 'OK' });
    expect(readBoardFacts).toHaveBeenCalledWith(tx, expect.objectContaining({ academicYearId: 'year-1', schoolId: 'school-1', groupIds: ['class-1'], weekday: 2, gradeNumbering: 'NIOARIG' }));
  });

  it('is a CONFLICT with a lesson moved for its date, since a change of the template would carry it to a third day, and names the date', async () => {
    const { engine, tx } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
    // Monday 2027-03-22 08:30 is the template's own (CET: 07:30Z), and so is Monday 2027-04-05 (CEST: 06:30Z);
    // Tuesday 2027-03-23 13:00 is the Monday lesson moved for that date (12:00Z).
    tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-22', '07:30', '08:30'), dated('2027-03-23', '12:00', '13:00'), dated('2027-04-05', '06:30', '07:30')]);
    for (const change of [move(), move({ kind: 'TEMPLATE_SPLIT', targetDayOfWeek: 1, targetStart: time('09:00'), targetEnd: time('09:30'), keepEnd: time('09:00') })]) {
      expect(await engine.evaluate(tx as never, change)).toEqual({
        state: 'CONFLICT',
        conflicts: [{ kind: 'EXCEPTION', other: { className: '4A', subjectName: 'Matte', date: '2027-03-23', start: '13:00', end: '14:00' } }],
      });
    }
  });

  it('asks for the lessons the change would rewrite and no others: the template’s own, still to be held, with no register', async () => {
    const { engine, tx } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
    await engine.evaluate(tx as never, move());
    expect(tx['calendarLesson']!['findMany']!.mock.calls[0]![0].where).toEqual({
      masterLessonId: 'master-1',
      status: 'SCHEDULED',
      startsAt: { gt: expect.any(Date) },
      attendanceRecords: { none: {} },
    });
  });

  it('meets a lesson that differs from the template in one respect alone: its day, its start or its end', async () => {
    // Template: Monday 08:30-09:30. Monday 2027-04-05 is CEST, so 08:30 is 06:30Z.
    for (const [what, row, shown] of [
      ['the day', dated('2027-04-06', '06:30', '07:30'), { date: '2027-04-06', start: '08:30', end: '09:30' }],
      ['the start', dated('2027-04-05', '07:00', '07:30'), { date: '2027-04-05', start: '09:00', end: '09:30' }],
      ['the end', dated('2027-04-05', '06:30', '08:00'), { date: '2027-04-05', start: '08:30', end: '10:00' }],
    ] as const) {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      tx['calendarLesson']!['findMany']!.mockResolvedValue([row]);
      const verdict = await engine.evaluate(tx as never, move());
      expect({ what, verdict }).toEqual({
        what,
        verdict: { state: 'CONFLICT', conflicts: [{ kind: 'EXCEPTION', other: { className: '4A', subjectName: 'Matte', ...shown } }] },
      });
    }
  });

  it('meets a lesson whose room was changed for its date, since a change of the template writes the template’s room on every future lesson', async () => {
    // Monday 2027-04-05 08:30-09:30 (CEST: 06:30Z) is the template's own day and hour, in room-2 for that date; the template is in room-1.
    for (const [what, template, row] of [
      ['another room for the date', grundschema, dated('2027-04-05', '06:30', '07:30', { roomId: 'room-2' })],
      ['a room for a date the template has none for', { ...grundschema, roomId: null }, dated('2027-04-05', '06:30', '07:30', { roomId: 'room-2' })],
      ['no room for a date the template has one for', grundschema, dated('2027-04-05', '06:30', '07:30', { roomId: null })],
    ] as const) {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(template);
      tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-22', '07:30', '08:30', { roomId: template.roomId }), row]);
      const verdict = await engine.evaluate(tx as never, move({ targetDayOfWeek: 1, targetStart: time('09:00'), targetEnd: time('10:00') }));
      expect({ what, verdict }).toEqual({
        what,
        verdict: { state: 'CONFLICT', conflicts: [{ kind: 'EXCEPTION', other: { className: '4A', subjectName: 'Matte', date: '2027-04-05', start: '08:30', end: '09:30' } }] },
      });
    }
  });

  it('does not count the template’s own room as an exception, with or without one', async () => {
    for (const roomId of ['room-1', null] as const) {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, roomId });
      tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-22', '07:30', '08:30', { roomId }), dated('2027-04-05', '06:30', '07:30', { roomId })]);
      const verdict = await engine.evaluate(tx as never, move({ targetDayOfWeek: 1, targetStart: time('09:00'), targetEnd: time('10:00') }));
      expect({ roomId, state: verdict.state }).toEqual({ roomId, state: 'OK' });
    }
  });

  it('reads the room of the dated lessons it compares with the template’s', async () => {
    const { engine, tx } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
    await engine.evaluate(tx as never, move());
    expect(tx['calendarLesson']!['findMany']!.mock.calls[0]![0].select).toEqual(expect.objectContaining({ roomId: true }));
  });

  it('counts a lesson moved to another hour of its own day as moved, and the template’s own lessons as not', async () => {
    const { engine, tx } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
    // Monday 2027-04-05 at 09:30 (CEST: 07:30Z) is an hour late: its day is the template's, its hour is not.
    tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-22', '07:30', '08:30'), dated('2027-04-05', '07:30', '08:30')]);
    const verdict = await engine.evaluate(tx as never, move());
    expect(verdict.state).toBe('CONFLICT');
    expect((verdict as { conflicts: unknown[] }).conflicts).toEqual([
      { kind: 'EXCEPTION', other: expect.objectContaining({ date: '2027-04-05', start: '09:30', end: '10:30' }) },
    ]);
  });

  it('names at most five lessons moved for their dates', async () => {
    const { engine, tx } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
    tx['calendarLesson']!['findMany']!.mockResolvedValue(Array.from({ length: 9 }, (_, n) => dated(`2027-04-${String(5 + n).padStart(2, '0')}`, '12:00', '13:00')));
    const verdict = await engine.evaluate(tx as never, move());
    expect((verdict as { conflicts: unknown[] }).conflicts).toHaveLength(5);
  });

  it('leaves the calendar alone in a school that publishes through a draft: the template is a draft there, and a publication carries it over by its own rules', async () => {
    (publishModeOf as jest.Mock).mockResolvedValue('DRAFT');
    const { engine, tx } = setup();
    tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
    tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-23', '12:00', '13:00')]);
    expect(await engine.evaluate(tx as never, move())).toEqual({ state: 'OK' });
    expect(tx['calendarLesson']!['findMany']).not.toHaveBeenCalled();
  });

  describe('what a move of the template takes out of the calendar', () => {
    // Today is Wednesday 2027-03-24 10:00 on the school's clock; the template's Monday lesson moves to Tuesday (a day LATER, so only the end of its period can take a lesson).
    beforeEach(() => jest.useFakeTimers({ now: new Date('2027-03-24T09:00:00.000Z') }));
    afterEach(() => jest.useRealTimers());

    it('is OK with the count of what it removes when no lesson has been moved for its date', async () => {
      const { engine, tx } = setup();
      // A template that ends on Monday 2027-04-05. Its Mondays are 08:30 CEST (06:30Z); a day later is Tuesday the 30th (inside), the 6th and the 13th (after the end).
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, endDate: day('2027-04-05') });
      tx['calendarLesson']!['findMany']!.mockResolvedValue([
        dated('2027-03-29', '06:30', '07:30', { id: 'cl-a' }),
        dated('2027-04-05', '06:30', '07:30', { id: 'cl-b', _count: { lessonLogs: 2 } }),
        dated('2027-04-12', '06:30', '07:30', { id: 'cl-c' }),
      ]);
      (substituteNotedLessons as jest.Mock).mockResolvedValue(new Set(['cl-c']));
      expect(await engine.evaluate(tx as never, move())).toEqual({ state: 'OK', removes: { lessons: 2, withLog: 2, withDayWork: 0 } });
      expect(substituteNotedLessons).toHaveBeenCalledWith(tx, ['cl-b', 'cl-c']);
    });

    it('counts the removed lessons that carry anything the school did on their day, of every kind and not only a log: a vikarie, a room of its own, a note, a pupil moved (g646)', async () => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, endDate: day('2027-04-05'), roomId: 'room-1' });
      tx['calendarLesson']!['findMany']!.mockResolvedValue([
        dated('2027-03-29', '06:30', '07:30', { id: 'cl-a' }),
        dated('2027-04-05', '06:30', '07:30', { id: 'cl-b' }),
        dated('2027-04-12', '06:30', '07:30', { id: 'cl-c' }),
        dated('2027-04-19', '06:30', '07:30', { id: 'cl-d' }),
      ]);
      // The statement of rowsCarry: what each removed row carries itself. cl-b a vikarie, cl-c a room of its own, cl-d nothing (a row that is taken and carries nothing is no loss).
      const flags = (id: string, over: Record<string, boolean>) => ({ id, substitute: false, roomChanged: false, note: false, lessonLog: false, ...over });
      const standard = tx['$queryRaw']!.getMockImplementation()!;
      tx['$queryRaw']!.mockImplementation(async (statement: unknown) =>
        sql(statement).includes('AS "substitute"') ? [flags('cl-b', { substitute: true }), flags('cl-c', { roomChanged: true }), flags('cl-d', {})] : standard(statement),
      );
      const verdict = await engine.evaluate(tx as never, move());
      expect(verdict).toEqual({ state: 'OK', removes: { lessons: 3, withLog: 0, withDayWork: 2 } });
    });

    it('asks what the rows carry of the lessons it removes and of no other: a lesson that stays, moved a day, with a vikarie on it is no loss and is not counted (g656)', async () => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, endDate: day('2027-04-05'), roomId: 'room-1' });
      tx['calendarLesson']!['findMany']!.mockResolvedValue([
        dated('2027-03-29', '06:30', '07:30', { id: 'cl-a' }),
        dated('2027-04-05', '06:30', '07:30', { id: 'cl-b' }),
        dated('2027-04-12', '06:30', '07:30', { id: 'cl-c' }),
      ]);
      // cl-a lands inside the template's period (Tuesday the 30th) and goes on with its vikarie; cl-b and cl-c are the ones that go. The statement answers for the rows it is asked about, as the database does.
      const carries: Record<string, Record<string, boolean>> = { 'cl-a': { substitute: true }, 'cl-b': { substitute: true }, 'cl-c': {} };
      const asked: string[][] = [];
      const standard = tx['$queryRaw']!.getMockImplementation()!;
      tx['$queryRaw']!.mockImplementation(async (statement: unknown) => {
        if (!sql(statement).includes('AS "substitute"')) return standard(statement);
        const ids = (statement as { values: unknown[] }).values.find((value): value is string[] => Array.isArray(value))!;
        asked.push(ids);
        return ids.map((id) => ({ id, substitute: false, roomChanged: false, note: false, lessonLog: false, ...carries[id] }));
      });
      expect(await engine.evaluate(tx as never, move())).toEqual({ state: 'OK', removes: { lessons: 2, withLog: 0, withDayWork: 1 } });
      expect(asked).toEqual([['cl-b', 'cl-c']]);
    });

    it('says the row the edit keeps when two rows of the lesson would land on one day: the one that carries a vikarie, though the other stood first (g645 F5, g656 #2)', async () => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, roomId: 'room-1' });
      // A week that held two: Monday the 29th twice, both landing on Tuesday the 30th. The lower id would keep the day without weights, and the vikarie would go with the other.
      tx['calendarLesson']!['findMany']!.mockResolvedValue([
        dated('2027-03-29', '06:30', '07:30', { id: 'cl-plain' }),
        dated('2027-03-29', '06:30', '07:30', { id: 'cl-vikarie' }),
      ]);
      const asked: string[][] = [];
      const parameters: unknown[][] = [];
      const standard = tx['$queryRaw']!.getMockImplementation()!;
      tx['$queryRaw']!.mockImplementation(async (statement: unknown) => {
        if (!sql(statement).includes('AS "substitute"')) return standard(statement);
        parameters.push((statement as { values: unknown[] }).values);
        const ids = (statement as { values: unknown[] }).values.find((value): value is string[] => Array.isArray(value))!;
        asked.push(ids);
        return ids.map((id) => ({ id, substitute: id === 'cl-vikarie', roomChanged: false, note: false, lessonLog: false }));
      });
      expect(await engine.evaluate(tx as never, move())).toEqual({ state: 'OK', removes: { lessons: 1, withLog: 0, withDayWork: 0 } });
      // The two rows that compete are weighed, and then the row that goes is asked of what it carried.
      expect(asked).toEqual([['cl-plain', 'cl-vikarie'], ['cl-plain']]);
      // A row's room is weighed against the lesson's own (g701).
      expect(parameters.every((values) => values.includes('room-1'))).toBe(true);
    });

    it('takes, of a change that moves nothing, only the rows that no longer stand, and leaves a row moved for its date (onlyDrift, g656 #3)', async () => {
      const { engine, tx } = setup();
      // The template ends on Monday 2027-04-05; its lesson stays on Monday at 08:30. The Mondays after the end no longer stand; one of them was moved for its date.
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, endDate: day('2027-04-05') });
      // The row's own mark says it was moved (from 11:00 that day).
      const mark = { movedFromDate: day('2027-04-19'), movedFromStartsAt: new Date('2027-04-19T09:00:00.000Z'), movedFromEndsAt: new Date('2027-04-19T10:00:00.000Z') };
      const rows = [dated('2027-04-12', '06:30', '07:30', { id: 'cl-gone' }), { ...dated('2027-04-19', '06:30', '07:30', { id: 'cl-moved' }), ...mark }];
      tx['calendarLesson']!['findMany']!.mockResolvedValue(rows);
      const same = move({ targetDayOfWeek: 1, targetStart: time('08:30'), targetEnd: time('09:30') });
      expect(await engine.evaluate(tx as never, same)).toEqual({ state: 'OK', removes: { lessons: 1, withLog: 0, withDayWork: 0 } });
      // The same hour on the same day with another room is none either: the editor carries every row then (slotMoved), and takes the moved row that no longer stands as well (g701).
      expect(await engine.evaluate(tx as never, move({ ...same, targetRoomId: 'room-9' }))).toEqual({ state: 'OK', removes: { lessons: 2, withLog: 0, withDayWork: 0 } });
      // Each of the three on its own is a move: another weekday, another start, another end (g701).
      for (const alone of [{ targetDayOfWeek: 2 }, { targetStart: time('08:00') }, { targetEnd: time('09:45') }]) {
        expect(await engine.evaluate(tx as never, move({ ...same, ...alone }))).toEqual({ state: 'OK', removes: { lessons: 2, withLog: 0, withDayWork: 0 } });
      }
      // A move to another hour is no such change: both rows are the move's to take.
      expect(await engine.evaluate(tx as never, move({ targetDayOfWeek: 1, targetStart: time('09:30'), targetEnd: time('10:30') }))).toEqual({ state: 'OK', removes: { lessons: 2, withLog: 0, withDayWork: 0 } });
    });

    it('asks nothing of the template’s rows when it is the publication that judges (withoutRemoval)', async () => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, endDate: day('2027-04-05') });
      tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-29', '06:30', '07:30', { id: 'cl-a' }), dated('2027-04-12', '06:30', '07:30', { id: 'cl-c' })]);
      expect(await engine.evaluate(tx as never, move(), { withoutRemoval: true })).toEqual({ state: 'OK' });
      expect(tx['$queryRaw']!.mock.calls.filter((call) => sql(call[0]).includes('AS "substitute"'))).toEqual([]);
    });

    it('reads what the removed lessons carry in no statement when none is removed, and asks for the room of the template to tell a room of its own', async () => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-29', '06:30', '07:30'), dated('2027-04-05', '06:30', '07:30')]);
      expect(await engine.evaluate(tx as never, move())).toEqual({ state: 'OK' });
      expect(tx['$queryRaw']!.mock.calls.filter((call) => sql(call[0]).includes('AS "substitute"'))).toEqual([]);
      expect(tx['masterLesson']!['findUnique']!.mock.calls.some((call) => call[0].select?.recurrence === true && call[0].select?.roomId === true)).toBe(true);
    });

    it('says nothing when it removes nothing, and nothing of a split, which leaves the first part where it is', async () => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-29', '06:30', '07:30'), dated('2027-04-05', '06:30', '07:30')]);
      expect(await engine.evaluate(tx as never, move())).toEqual({ state: 'OK' });
      const split = move({ kind: 'TEMPLATE_SPLIT', targetDayOfWeek: 1, targetStart: time('09:00'), targetEnd: time('09:30'), keepEnd: time('09:00') });
      tx['calendarLesson']!['findMany']!.mockClear();
      expect(await engine.evaluate(tx as never, split)).toEqual({ state: 'OK' });
      // Once for the lessons moved for their dates, never for the removal of a split.
      expect(tx['calendarLesson']!['findMany']).toHaveBeenCalledTimes(1);
    });

    it('counts a lesson that the change would carry back to a time that has begun', async () => {
      const { engine, tx } = setup();
      // Moving the Monday lesson to Monday 06:00 (before the day's first hour) on the template of today's week: a row of this
      // Thursday 2027-03-25 07:30Z moved back to Wednesday 24th is over already.
      tx['masterLesson']!['findUnique']!.mockResolvedValue({ ...grundschema, dayOfWeek: 4, startTime: time('08:30'), endTime: time('09:30') });
      tx['calendarLesson']!['findMany']!.mockResolvedValue([dated('2027-03-25', '07:30', '08:30', { id: 'cl-now' })]);
      const back = move({ targetDayOfWeek: 3, targetStart: time('08:00'), targetEnd: time('09:00') });
      expect(await engine.evaluate(tx as never, back)).toEqual({ state: 'OK', removes: { lessons: 1, withLog: 0, withDayWork: 0 } });
    });
  });

  describe('what a klasslärare reads of a school that publishes through a draft', () => {
    it('is told by a publication for a teacher, too: the outcome names the clash by its kind alone, and publishClass hands the flag to each draft', async () => {
      (publishModeOf as jest.Mock).mockResolvedValue('DRAFT');
      const { engine, tx, masters } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      tx['masterLesson']!['findMany']!.mockResolvedValue([{ id: 'master-2', dayOfWeek: 2, startTime: time('10:00'), endTime: time('11:00'), subject: { name: 'Svenska' }, studentGroup: { name: '4B' } }]);
      masters.findConflicts.mockResolvedValue([{ kind: 'ROOM', message: 'x', masterLessonId: 'master-2' }]);
      expect(await engine.publishOne(actor, move(), { forTeacher: true })).toEqual({ id: 'change-1', outcome: 'CONFLICT', conflicts: [{ kind: 'ROOM' }] });
      expect(((await engine.publishOne(actor, move())) as { conflicts: Array<{ other?: unknown }> }).conflicts[0]!.other).toBeDefined();
      tx['classTeacherChange']!['findMany']!.mockResolvedValue([move()]);
      tx['classTeacherChange']!['findUnique']!.mockResolvedValue(move());
      const publishOne = jest.spyOn(engine, 'publishOne');
      await engine.publishClass(actor, 'class-1', undefined, { forTeacher: true });
      expect(publishOne).toHaveBeenCalledWith(actor, expect.objectContaining({ id: 'change-1' }), { forTeacher: true });
    });

    it('judges a draft that is being created without a scope, though it is handed one: the draft is not in the list the scope read', async () => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      const scope = { frame: jest.fn(), state: jest.fn(), mode: jest.fn(), isPlaced: jest.fn() };
      await engine.evaluate(tx as never, move(), { creating: true, scope } as never);
      expect(scope.frame).not.toHaveBeenCalled();
      expect(scope.state).not.toHaveBeenCalled();
      expect(scope.mode).not.toHaveBeenCalled();
      expect(scope.isPlaced).not.toHaveBeenCalled();
    });

    it('judges a publication with the flag and nothing else of what it is handed: never a scope a list read earlier, never `creating`', async () => {
      const { engine, tx } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      const judged = jest.spyOn(engine, 'evaluate');
      const scope = { frame: jest.fn(), state: jest.fn() };
      await engine.publishOne(actor, move(), { forTeacher: true, scope, creating: true } as never);
      await engine.publishOne(actor, move(), { scope } as never);
      expect(judged.mock.calls.map((call) => call[2])).toEqual([{ forTeacher: true, withoutRemoval: true }, { withoutRemoval: true }]);
      expect(scope.frame).not.toHaveBeenCalled();
      expect(scope.state).not.toHaveBeenCalled();
    });

    const clash = [{ kind: 'TEACHER', message: 'x', masterLessonId: 'master-2' }, { kind: 'AVAILABILITY', message: 'y' }];
    const other = { id: 'master-2', dayOfWeek: 2, startTime: time('10:00'), endTime: time('11:00'), subject: { name: 'Svenska' }, studentGroup: { name: '4B' } };

    it('names a clash with the draft grundschema by its kind alone to a teacher, and in full to an administrator', async () => {
      (publishModeOf as jest.Mock).mockResolvedValue('DRAFT');
      const { engine, tx, masters } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      tx['masterLesson']!['findMany']!.mockResolvedValue([other]);
      masters.findConflicts.mockResolvedValue(clash);
      expect(await engine.evaluate(tx as never, move(), { forTeacher: true })).toEqual({ state: 'CONFLICT', conflicts: [{ kind: 'TEACHER' }, { kind: 'AVAILABILITY' }] });
      const full = await engine.evaluate(tx as never, move());
      expect(full).toEqual({
        state: 'CONFLICT',
        conflicts: [{ kind: 'TEACHER', other: { className: '4B', subjectName: 'Svenska', day: 2, start: '10:00', end: '11:00' } }, { kind: 'AVAILABILITY' }],
      });
    });

    it('does not hide it where the grundschema is not a draft, nor a clash with the published calendar', async () => {
      const { engine, tx, masters } = setup();
      tx['masterLesson']!['findUnique']!.mockResolvedValue(grundschema);
      tx['masterLesson']!['findMany']!.mockResolvedValue([other]);
      masters.findConflicts.mockResolvedValue(clash);
      const direct = await engine.evaluate(tx as never, move(), { forTeacher: true });
      expect((direct as { conflicts: Array<{ other?: unknown }> }).conflicts[0]!.other).toBeDefined();
      // A draft school's calendar is the published one, which a teacher reads: a dated clash keeps the lesson it is with.
      (publishModeOf as jest.Mock).mockResolvedValue('DRAFT');
      tx['calendarLesson']!['findUnique']!.mockResolvedValue({
        id: 'lesson-1', date: day('2027-03-22'), startsAt: new Date('2027-03-22T08:30:00.000Z'), endsAt: new Date('2027-03-22T09:30:00.000Z'), roomId: 'room-1', subjectId: 'subject-1',
        studentGroupId: 'class-1', studentGroup: { academicYearId: 'year-1' }, teachers: [], extraGroups: [], participants: [],
      });
      const shown = { kind: 'ROOM', other: { className: '4B', subjectName: 'Matte', date: '2027-03-22', start: '09:00', end: '10:00' } };
      (datedConflicts as jest.Mock).mockResolvedValue([shown]);
      expect(await engine.evaluate(tx as never, row({ kind: 'OCCASION_ROOM', targetRoomId: 'room-2' }), { forTeacher: true })).toEqual({ state: 'CONFLICT', conflicts: [shown] });
    });
  });
});

describe('ClassTeacherEngine: a date’s lesson moved, the protection against a second writer', () => {
  const moved = row({ kind: 'OCCASION_MOVE', targetDate: day('2027-03-23'), targetStart: time('10:00'), targetEnd: time('11:00'), note: 'Flyttad pga besök' });
  const lessonRow = {
    id: 'lesson-1', status: 'SCHEDULED', date: day('2027-03-22'), startsAt: new Date('2027-03-22T08:30:00.000Z'), endsAt: new Date('2027-03-22T09:30:00.000Z'), subjectId: 'subject-1', studentGroupId: 'class-1',
    studentGroup: { academicYearId: 'year-1' }, subject: { name: 'Matte' }, note: null as string | null, roomId: 'room-1' as string | null,
    teachers: [{ teacherId: 'teacher-1' }], extraGroups: [], participants: [{ studentId: 'pupil-1' }],
  };
  const world = (lesson: Record<string, unknown> = lessonRow) => {
    const made = setup();
    claims(made.tx, moved);
    made.tx['calendarLesson']!['findUnique']!.mockImplementation(async (args: { select: Record<string, unknown> }) =>
      args.select['status'] ? lesson : { ...lesson, endsAt: new Date('2027-03-22T09:30:00.000Z') },
    );
    return made;
  };
  const publication = jest.requireMock('../publication/publish-mode').enterGrundschemaWrite as jest.Mock;
  const lock = jest.requireMock('../cover/cover-decisions').lockLessons as jest.Mock;
  const versionReads = (tx: TxMock) =>
    tx['$queryRaw']!.mock.calls.map((call, n) => ({ n, order: tx['$queryRaw']!.mock.invocationCallOrder[n]!, text: sql(call[0]) })).filter((read) => read.text.includes('class_teacher_calendar_version'));

  beforeEach(() => {
    publication.mockClear();
    lock.mockClear();
  });

  it('takes the school’s publication lock first, then the lesson’s row lock, and only then reads the lesson to write it: the check’s own look is in the same transaction, under the draft’s row, before the lesson is locked', async () => {
    const { engine, tx } = world();
    expect(await engine.publishOne(actor, moved)).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
    expect(publication).toHaveBeenCalledWith(tx, 'school-1');
    expect(lock).toHaveBeenCalledWith(tx, ['lesson-1']);
    const reads = versionReads(tx);
    // The first look is the check's, the second is the writer's, after the lesson's row lock.
    expect(reads).toHaveLength(2);
    expect(publication.mock.invocationCallOrder[0]).toBeLessThan(reads[0]!.order);
    expect(reads[0]!.order).toBeLessThan(lock.mock.invocationCallOrder[0]!);
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(reads[1]!.order);
    expect(tx['calendarLesson']!['update']!.mock.invocationCallOrder[0]).toBeGreaterThan(reads[1]!.order);
  });

  it('takes the lock of the day the lesson goes to, after the row and before the check under it, as the day planner’s move does', async () => {
    const { engine, tx } = world();
    await engine.publishOne(actor, moved);
    const calls = tx['$executeRaw']!.mock.calls;
    const at = calls.findIndex(([statement]: [{ sql?: string }]) => (statement.sql ?? '').includes("'day-move:'"));
    expect(at).toBeGreaterThanOrEqual(0);
    expect((calls[at]![0] as { values: unknown[] }).values).toEqual(['school-1', '2027-03-23']);
    const day = tx['$executeRaw']!.mock.invocationCallOrder[at]!;
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan(day);
    expect(day).toBeLessThan(versionReads(tx)[1]!.order);
  });

  it('is refused when a schemaläggare changed the lesson after the check looked and before the lock was got', async () => {
    const { engine, tx } = world();
    let reads = 0;
    tx['$queryRaw']!.mockImplementation(async (statement: unknown) => {
      const text = sql(statement);
      if (text.includes('FROM "ClassTeacherChanges"')) return [{ rev: 1, status: 'DRAFT' }];
      if (text.includes('class_teacher_frame')) return [{ reason: null }];
      if (text.includes('_version')) return [{ version: ++reads === 1 ? 'v1' : 'v2', snapshot: { status: 'SCHEDULED', roomId: 'room-1' } }];
      return [];
    });
    const outcome = await engine.publishOne(actor, moved);
    expect(outcome.outcome).toBe('CONFLICT');
    // The check's look, the writer's look, and the look that names the clash for the answer.
    expect(reads).toBe(3);
    expect(tx['calendarLesson']!['update']).not.toHaveBeenCalled();
  });

  it('adds the klasslärare’s words to the lesson’s own note and keeps the note when there are none', async () => {
    const { engine, tx } = world({ ...lessonRow, note: 'Ta med gympakläder' });
    await engine.publishOne(actor, moved);
    expect(tx['calendarLesson']!['update']!.mock.calls[0]![0].data.note).toBe('Ta med gympakläder · Flyttad pga besök');
    const quiet = row({ kind: 'OCCASION_MOVE', targetDate: day('2027-03-23'), targetStart: time('10:00'), targetEnd: time('11:00'), note: null });
    const again = world({ ...lessonRow, note: 'Ta med gympakläder' });
    claims(again.tx, quiet);
    await again.engine.publishOne(actor, quiet);
    expect('note' in again.tx['calendarLesson']!['update']!.mock.calls[0]![0].data).toBe(false);
    const plain = world();
    await plain.engine.publishOne(actor, moved);
    expect(plain.tx['calendarLesson']!['update']!.mock.calls[0]![0].data.note).toBe('Flyttad pga besök');
  });

  it('judges the hour with the date’s lessons and the year’s pupils, in the writing transaction', async () => {
    const { engine, tx } = world();
    await engine.publishOne(actor, moved);
    const [, context, placement] = (datedConflicts as jest.Mock).mock.calls.at(-1)!;
    expect(context.basis).toEqual({ kind: 'CURRENT' });
    expect(placement).toMatchObject({ lessonId: 'lesson-1', date: '2027-03-23', subjectId: 'subject-1', schoolId: 'school-1', participantIds: ['pupil-1'], roomId: 'room-1' });
    expect((datedConflicts as jest.Mock).mock.calls.at(-1)![0]).toBe(tx);
  });
});

describe('ClassTeacherEngine.publishOne: what a failure that is no refusal came to (E5a)', () => {
  const p2028 = (message: string) => new Prisma.PrismaClientKnownRequestError(message, { code: 'P2028', clientVersion: 'test' });
  const ranOut = () => p2028('Transaction API error: Transaction already closed: A query cannot be executed on an expired transaction.');
  const neverStarted = () => p2028(`${NEVER_STARTED} (2000 ms)`);
  afterEach(() => jest.restoreAllMocks());
  /** What the draft's row is when the failure has happened: read again by the engine, in a transaction of its own. */
  const rowIs = (tx: TxMock, row: { status: string } | null | Error) =>
    row instanceof Error ? tx['classTeacherChange']!['findUnique']!.mockRejectedValue(row) : tx['classTeacherChange']!['findUnique']!.mockResolvedValue(row);

  it('a failure of the transaction is FAILED when the draft is still a draft: it rolled back, nothing is saved, and nothing is thrown', async () => {
    const { engine, dated, tx } = setup();
    claims(tx, row());
    rowIs(tx, { status: 'DRAFT' });
    dated.cancelIn.mockRejectedValueOnce(new Error('connection reset'));
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'FAILED' });
    // The mark was never written.
    expect(tx['classTeacherChange']!['updateMany']).not.toHaveBeenCalled();
  });

  it('is FAILED when the draft is still a draft after it rolled back (edited or not), and GONE when it was thrown away meanwhile: FAILED says the draft is still there, and it is not', async () => {
    for (const [after, expected] of [
      [{ status: 'DRAFT' }, 'FAILED'],
      [null, 'GONE'],
    ] as const) {
      const { engine, dated, tx } = setup();
      claims(tx, row());
      rowIs(tx, after);
      dated.cancelIn.mockRejectedValueOnce(new Error('boom'));
      expect((await engine.publishOne(actor, row())).outcome).toBe(expected);
    }
  });

  it('is PUBLISHED when the transaction COMMITTED and the answer was lost: the row is published, and what is left for after the commit is said', async () => {
    const { engine, dated, tx } = setup();
    const announce = jest.fn();
    dated.cancelIn.mockResolvedValue({ updated: {}, announce });
    claims(tx, row());
    rowIs(tx, { status: 'PUBLISHED' });
    // The mark went through and the caller's answer did not: the transaction throws after its body.
    const prisma = (engine as unknown as { prisma: { withRls: jest.Mock } }).prisma;
    const real = prisma.withRls.getMockImplementation()!;
    let calls = 0;
    prisma.withRls.mockImplementation(async (...args: unknown[]) => {
      const result = await real(...args);
      if ((calls += 1) === 1) throw new Error('the answer was lost');
      return result;
    });
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'PUBLISHED' });
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('reads the row behind the publishers’ lock: a transaction that has not ended holds it, and a row read past it could be a draft that is published a moment later', async () => {
    const { engine, dated, tx } = setup();
    claims(tx, row());
    dated.cancelIn.mockRejectedValueOnce(new Error('connection reset'));
    const order: string[] = [];
    tx['$executeRaw']!.mockImplementation(async (statement: unknown) => void ((statement as string[]).join('?').includes('class-teacher-draft') && order.push('lock')));
    tx['classTeacherChange']!['findUnique']!.mockImplementation(async () => {
      order.push('row');
      return { status: 'PUBLISHED' };
    });
    // The failure came before this call's mark, so a published row is another publisher's (g597 L-3): GONE.
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'GONE' });
    // The publication's own lock, and then the one the row is read behind.
    expect(order).toEqual(['lock', 'lock', 'row']);
  });

  it('is GONE, and says nothing, when the transaction failed before its mark and the draft was published by another publisher meanwhile (g597 L-3): the notices are the other\'s to send', async () => {
    const { engine, dated, tx } = setup();
    const announce = jest.fn();
    // The body carried the draft out, so that there is something to say after the commit, and failed at the mark (a connection that went): nothing of it is saved, and nothing is said.
    dated.cancelIn.mockResolvedValue({ updated: {}, announce });
    claims(tx, row());
    tx['classTeacherChange']!['updateMany']!.mockRejectedValueOnce(new Error('connection reset'));
    rowIs(tx, { status: 'PUBLISHED' });
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'GONE' });
    expect(announce).not.toHaveBeenCalled();
  });

  it('is GONE with the reason when the transaction ran out of time before its mark and another publisher had published the draft meanwhile (g597 L-3): the call stops, as it does for every draft that ran out of time', async () => {
    const { engine, dated, tx } = setup();
    claims(tx, row());
    dated.cancelIn.mockRejectedValueOnce(ranOut());
    rowIs(tx, { status: 'PUBLISHED' });
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'GONE', stoppedBy: 'TIME' });
  });

  it('is MAYBE_PUBLISHED when the lock the row is read behind is not given: whoever holds it can still commit', async () => {
    const { engine, dated, tx } = setup();
    claims(tx, row());
    rowIs(tx, { status: 'DRAFT' });
    dated.cancelIn.mockRejectedValueOnce(new Error('connection reset'));
    let locks = 0;
    tx['$executeRaw']!.mockImplementation(async (statement: unknown) => {
      if ((statement as string[]).join('?').includes('class-teacher-draft') && (locks += 1) === 2) throw new Error('canceling statement due to statement timeout');
    });
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'MAYBE_PUBLISHED' });
    expect(tx['classTeacherChange']!['findUnique']).not.toHaveBeenCalled();
  });

  it('is MAYBE_PUBLISHED with the reason when the wait for the lock, or the connection to read with, ran out: the call stops (TIME, BUSY) instead of waiting as long for the next draft', async () => {
    for (const [fault, reason] of [
      [ranOut(), 'TIME'],
      [neverStarted(), 'BUSY'],
    ] as const) {
      const { engine, dated, tx } = setup();
      claims(tx, row());
      rowIs(tx, { status: 'DRAFT' });
      dated.cancelIn.mockRejectedValueOnce(new Error('connection reset'));
      let locks = 0;
      tx['$executeRaw']!.mockImplementation(async (statement: unknown) => {
        if ((statement as string[]).join('?').includes('class-teacher-draft') && (locks += 1) === 2) throw fault;
      });
      expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'MAYBE_PUBLISHED', stoppedBy: reason });
    }
  });

  it('is MAYBE_PUBLISHED when the row cannot be read after the failure either: it is not known whether it committed', async () => {
    const { engine, dated, tx } = setup();
    claims(tx, row());
    rowIs(tx, new Error('no connection'));
    dated.cancelIn.mockRejectedValueOnce(new Error('boom'));
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'MAYBE_PUBLISHED' });
  });

  it('says in the log the draft’s id, its kind, what the row was and the kind of the error, and nothing of the lesson or the person', async () => {
    const { engine, dated, tx } = setup();
    claims(tx, row());
    rowIs(tx, { status: 'DRAFT' });
    const warned: string[] = [];
    jest.spyOn((engine as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn').mockImplementation((message: string) => void warned.push(message));
    dated.cancelIn.mockRejectedValueOnce(new Error('Karin Svensson cannot be reached'));
    await engine.publishOne(actor, row());
    expect(warned).toEqual(['A class teacher change failed [change=change-1, kind=OCCASION_CANCEL, row=DRAFT, error=Error]']);
  });

  it('a transaction that ran out carries the reason on the outcome, so that the call stops (TIME); one that never started (no connection) wrote nothing and is NOT_TRIED (BUSY), without a look at the row', async () => {
    const timed = setup();
    claims(timed.tx, row());
    rowIs(timed.tx, { status: 'DRAFT' });
    timed.dated.cancelIn.mockRejectedValueOnce(ranOut());
    expect(await timed.engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'FAILED', stoppedBy: 'TIME' });
    const busy = setup();
    claims(busy.tx, row());
    busy.dated.cancelIn.mockRejectedValueOnce(neverStarted());
    expect(await busy.engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'NOT_TRIED', stoppedBy: 'BUSY' });
    expect(busy.tx['classTeacherChange']!['findUnique']).not.toHaveBeenCalled();
  });

  it('a refusal by the editor is a transaction that rolled back and is FAILED as before, without a look at the row', async () => {
    const { engine, dated, tx } = setup();
    claims(tx, row());
    dated.cancelIn.mockRejectedValueOnce(new BadRequestException('Only scheduled lessons can be cancelled.'));
    expect(await engine.publishOne(actor, row())).toEqual({ id: 'change-1', outcome: 'FAILED' });
    expect(tx['classTeacherChange']!['findUnique']).not.toHaveBeenCalled();
  });
});

describe('ClassTeacherEngine.publishClass: one draft never stops another, and the call has a limit (E5a)', () => {
  afterEach(() => jest.restoreAllMocks());
  const rowAt = (id: string, over: Partial<ChangeRow> = {}) => row({ id, calendarLessonId: `lesson-${id}`, createdAt: new Date(`2027-03-15T08:00:${id.padStart(2, '0').slice(-2)}.000Z`), ...over });
  /** The class's drafts, each read again at the revision it has, and publishOne answering for each by name. */
  function world(changes: ChangeRow[], answer: (change: ChangeRow) => PublishOutcome | Promise<PublishOutcome>) {
    const made = setup();
    made.tx['classTeacherChange']!['findMany']!.mockResolvedValue(changes);
    made.tx['classTeacherChange']!['findUnique']!.mockImplementation(async (args: { where: { id: string } }) => changes.find((change) => change.id === args.where.id) ?? null);
    const publishOne = jest.spyOn(made.engine, 'publishOne').mockImplementation(async (_actor, change) => answer(change));
    return { ...made, publishOne };
  }

  it('goes on after a draft that failed: the others are published and the failed one says so', async () => {
    const drafts = [rowAt('1'), rowAt('2'), rowAt('3')];
    const { engine } = world(drafts, (change) => ({ id: change.id, outcome: change.id === '2' ? 'FAILED' : 'PUBLISHED' }));
    expect((await engine.publishClass(actor, 'class-1')).map((one) => one.outcome)).toEqual(['PUBLISHED', 'FAILED', 'PUBLISHED']);
  });

  it('stops after a draft whose failure was the server running out of time, and says the rest was not tried and why', async () => {
    const drafts = [rowAt('1'), rowAt('2'), rowAt('3'), rowAt('4')];
    const { engine, publishOne } = world(drafts, (change) =>
      change.id === '2' ? { id: '2', outcome: 'MAYBE_PUBLISHED', stoppedBy: 'TIME' } : { id: change.id, outcome: 'PUBLISHED' },
    );
    expect(await engine.publishClass(actor, 'class-1')).toEqual([
      { id: '1', outcome: 'PUBLISHED' },
      { id: '2', outcome: 'MAYBE_PUBLISHED', stoppedBy: 'TIME' },
      { id: '3', outcome: 'NOT_TRIED', stoppedBy: 'TIME' },
      { id: '4', outcome: 'NOT_TRIED', stoppedBy: 'TIME' },
    ]);
    expect(publishOne).toHaveBeenCalledTimes(2);
  });

  it('a read of a draft that fails because there is no connection stops the call too (BUSY)', async () => {
    const drafts = [rowAt('1'), rowAt('2')];
    const { engine, tx } = world(drafts, (change) => ({ id: change.id, outcome: 'PUBLISHED' }));
    tx['classTeacherChange']!['findUnique']!.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError(`${NEVER_STARTED} (2000 ms)`, { code: 'P2028', clientVersion: 'test' }));
    expect(await engine.publishClass(actor, 'class-1')).toEqual([
      { id: '1', outcome: 'NOT_TRIED', stoppedBy: 'BUSY' },
      { id: '2', outcome: 'NOT_TRIED', stoppedBy: 'BUSY' },
    ]);
  });

  it('charges each draft by its kind before it is tried, and stops with the rest NOT_TRIED (BUDGET) when the next would take the call over the budget', async () => {
    const budget = PUBLISH_LIMITS.statements;
    const each = PUBLISH_STATEMENTS.OCCASION_CANCEL;
    const fits = Math.floor(budget / each);
    const drafts = Array.from({ length: fits + 5 }, (_, index) => rowAt(String(index + 1)));
    const { engine, publishOne } = world(drafts, (change) => ({ id: change.id, outcome: 'PUBLISHED' }));
    const answer = await engine.publishClass(actor, 'class-1');
    expect(publishOne).toHaveBeenCalledTimes(fits);
    expect(answer.filter((one) => one.outcome === 'PUBLISHED')).toHaveLength(fits);
    expect(answer.slice(fits)).toEqual(drafts.slice(fits).map((change) => ({ id: change.id, outcome: 'NOT_TRIED', stoppedBy: 'BUDGET' })));
    expect(answer.map((one) => one.id)).toEqual(drafts.map((change) => change.id));
  });

  it('weighs the kinds differently: a few moves of a day use the budget that many cancellations would', async () => {
    const drafts = [...Array.from({ length: 12 }, (_, index) => rowAt(String(index + 1), { kind: 'OCCASION_MOVE' }))];
    const { engine, publishOne } = world(drafts, (change) => ({ id: change.id, outcome: 'PUBLISHED' }));
    await engine.publishClass(actor, 'class-1');
    expect(publishOne).toHaveBeenCalledTimes(Math.floor(PUBLISH_LIMITS.statements / PUBLISH_STATEMENTS.OCCASION_MOVE));
  });

  it('always tries the first draft of a call, whatever it costs: a call is never empty', async () => {
    jest.replaceProperty(PUBLISH_LIMITS, 'statements', 10);
    const drafts = [rowAt('1'), rowAt('2')];
    const { engine, publishOne } = world(drafts, (change) => ({ id: change.id, outcome: 'PUBLISHED' }));
    expect(await engine.publishClass(actor, 'class-1')).toEqual([
      { id: '1', outcome: 'PUBLISHED' },
      { id: '2', outcome: 'NOT_TRIED', stoppedBy: 'BUDGET' },
    ]);
    expect(publishOne).toHaveBeenCalledTimes(1);
  });

  it('charges a draft that is tried again after a clash once more: a retry is not free', async () => {
    jest.replaceProperty(PUBLISH_LIMITS, 'statements', 2 * PUBLISH_STATEMENTS.OCCASION_CANCEL + 5);
    const drafts = [rowAt('1'), rowAt('2')];
    let first = 0;
    const { engine, publishOne } = world(drafts, (change) => {
      if (change.id === '1') return { id: '1', outcome: (first += 1) === 1 ? 'CONFLICT' : 'PUBLISHED' };
      return { id: '2', outcome: 'PUBLISHED' };
    });
    const answer = await engine.publishClass(actor, 'class-1');
    // Two drafts in the first pass use the budget; the retry of the first would take it over, so it is not made and the clash stays what it was.
    expect(publishOne).toHaveBeenCalledTimes(2);
    expect(answer.map((one) => one.outcome)).toEqual(['CONFLICT', 'PUBLISHED']);
  });

  it('a retry is charged as it is made: when the budget has room for one retry only, the second draft that clashed is not tried again', async () => {
    jest.replaceProperty(PUBLISH_LIMITS, 'statements', 4 * PUBLISH_STATEMENTS.OCCASION_CANCEL + 10);
    const drafts = [rowAt('1'), rowAt('2'), rowAt('3')];
    const tries = new Map<string, number>();
    const { engine, publishOne } = world(drafts, (change) => {
      const n = (tries.get(change.id) ?? 0) + 1;
      tries.set(change.id, n);
      return { id: change.id, outcome: change.id === '3' || n > 1 ? 'PUBLISHED' : 'CONFLICT' };
    });
    // Three drafts in the first pass (3 charges), one retry (the 4th) and no room for a fifth.
    expect((await engine.publishClass(actor, 'class-1')).map((one) => one.outcome)).toEqual(['PUBLISHED', 'CONFLICT', 'PUBLISHED']);
    expect(publishOne).toHaveBeenCalledTimes(4);
  });

  it('a retry that the budget allows is made, and the draft that was a clash is published', async () => {
    const drafts = [rowAt('1'), rowAt('2')];
    let first = 0;
    const { engine, publishOne } = world(drafts, (change) => {
      if (change.id === '1') return { id: '1', outcome: (first += 1) === 1 ? 'CONFLICT' : 'PUBLISHED' };
      return { id: '2', outcome: 'PUBLISHED' };
    });
    expect((await engine.publishClass(actor, 'class-1')).map((one) => one.outcome)).toEqual(['PUBLISHED', 'PUBLISHED']);
    expect(publishOne).toHaveBeenCalledTimes(3);
  });

  it('begins no draft after the call has been going for its time (TIME), and says so', async () => {
    jest.replaceProperty(PUBLISH_LIMITS, 'callMs', 1_000);
    const drafts = [rowAt('1'), rowAt('2'), rowAt('3')];
    const { engine, publishOne } = world(drafts, (change) => ({ id: change.id, outcome: 'PUBLISHED' }));
    const times = [0, 200, 1_500];
    jest.spyOn(engine as unknown as { clock: () => number }, 'clock').mockImplementation(() => times.shift() ?? 9_999);
    expect(await engine.publishClass(actor, 'class-1')).toEqual([
      { id: '1', outcome: 'PUBLISHED' },
      { id: '2', outcome: 'PUBLISHED' },
      { id: '3', outcome: 'NOT_TRIED', stoppedBy: 'TIME' },
    ]);
    expect(publishOne).toHaveBeenCalledTimes(2);
  });

  it('keeps the order the drafts were named in, and a draft that is not waiting is GONE, also when the call stopped', async () => {
    jest.replaceProperty(PUBLISH_LIMITS, 'statements', 10);
    const drafts = [rowAt('1'), rowAt('2')];
    const { engine, tx } = world(drafts, (change) => ({ id: change.id, outcome: 'PUBLISHED' }));
    tx['classTeacherChange']!['findMany']!.mockResolvedValue(drafts);
    // The drafts go in the order they were written (1 first), the answer is in the order they were named.
    expect(await engine.publishClass(actor, 'class-1', ['2', 'gone', '1'])).toEqual([
      { id: '2', outcome: 'NOT_TRIED', stoppedBy: 'BUDGET' },
      { id: 'gone', outcome: 'GONE' },
      { id: '1', outcome: 'PUBLISHED' },
    ]);
  });

  it('says in the log how many of each and never which: a budget that cut the call is a line of information, a failure a warning', async () => {
    jest.replaceProperty(PUBLISH_LIMITS, 'statements', 10);
    const logged: string[] = [];
    const drafts = [rowAt('1'), rowAt('2'), rowAt('3')];
    const { engine } = world(drafts, (change) => ({ id: change.id, outcome: 'PUBLISHED' }));
    const logger = (engine as unknown as { logger: { log: (m: string) => void; warn: (m: string) => void } }).logger;
    jest.spyOn(logger, 'log').mockImplementation((message: string) => void logged.push(`log: ${message}`));
    jest.spyOn(logger, 'warn').mockImplementation((message: string) => void logged.push(`warn: ${message}`));
    await engine.publishClass(actor, 'class-1');
    expect(logged).toEqual(["log: A class's publication did not publish everything [class=class-1, published=1, failed=0, maybePublished=0, notTried=2, stoppedBy=BUDGET]"]);
    logged.length = 0;
    const failing = world(drafts, (change) => ({ id: change.id, outcome: change.id === '2' ? 'FAILED' : 'PUBLISHED' }));
    const warnOf = (failing.engine as unknown as { logger: { warn: (m: string) => void } }).logger;
    jest.spyOn(warnOf, 'warn').mockImplementation((message: string) => void logged.push(`warn: ${message}`));
    jest.replaceProperty(PUBLISH_LIMITS, 'statements', 1_000);
    await failing.engine.publishClass(actor, 'class-1');
    expect(logged).toEqual(["warn: A class's publication did not publish everything [class=class-1, published=2, failed=1, maybePublished=0, notTried=0, stoppedBy=none]"]);
  });
});

describe('stoppedByOf and the weights', () => {
  it('reads a transaction out of time as TIME, a pool with no connection as BUSY, and anything else as neither', () => {
    expect(stoppedByOf(new Prisma.PrismaClientKnownRequestError('Transaction already closed', { code: 'P2028', clientVersion: 't' }))).toBe('TIME');
    expect(stoppedByOf(new Prisma.PrismaClientKnownRequestError(`${NEVER_STARTED} (2000 ms)`, { code: 'P2028', clientVersion: 't' }))).toBe('BUSY');
    expect(stoppedByOf(new Error('timeout exceeded when trying to connect'))).toBe('BUSY');
    expect(stoppedByOf(new Error('boom'))).toBeNull();
    expect(stoppedByOf(new ConflictException('x'))).toBeNull();
  });

  it('has a weight for every kind of draft, and none of them is over the budget on its own', () => {
    for (const kind of CHANGE_KINDS) {
      expect(PUBLISH_STATEMENTS[kind]).toBeGreaterThan(0);
      expect(PUBLISH_STATEMENTS[kind]).toBeLessThan(PUBLISH_LIMITS.statements);
    }
  });
});

describe('ClassTeacherEngine: what the teachers’ apps are told of a lesson, and when', () => {
  beforeEach(() => jest.clearAllMocks());

  it('tells the teachers’ apps of a lesson after the COMMIT and never in the transaction: a draft rolled back at the mark has told no app that a lesson is cancelled, moved or in another room', async () => {
    for (const kind of ['OCCASION_CANCEL', 'OCCASION_ROOM', 'OCCASION_MOVE'] as const) {
      const lessonRow = {
        id: 'lesson-1', status: 'SCHEDULED', date: day('2027-03-22'), startsAt: new Date('2027-03-22T08:30:00.000Z'), endsAt: new Date('2027-03-22T09:30:00.000Z'), subjectId: 'subject-1', studentGroupId: 'class-1',
        studentGroup: { academicYearId: 'year-1' }, subject: { name: 'Matte' }, note: null, roomId: 'room-1', teachers: [{ teacherId: 'teacher-1' }], extraGroups: [], participants: [], movesFrom: [],
      };
      const draft = row({ kind, targetRoomId: kind === 'OCCASION_ROOM' ? 'room-2' : null, targetDate: kind === 'OCCASION_MOVE' ? day('2027-03-23') : null, targetStart: kind === 'OCCASION_MOVE' ? time('10:00') : null, targetEnd: kind === 'OCCASION_MOVE' ? time('11:00') : null });
      for (const marked of [0, 1]) {
        const { engine, tx, realtime } = setup();
        claims(tx, draft);
        tx['calendarLesson']!['findUnique']!.mockImplementation(async (args: { select: Record<string, unknown> }) => (args.select['status'] ? lessonRow : { ...lessonRow, endsAt: new Date('2027-03-22T09:30:00.000Z') }));
        tx['classTeacherChange']!['updateMany']!.mockResolvedValue({ count: marked });
        let toldInside = false;
        tx['classTeacherChange']!['updateMany']!.mockImplementation(async () => {
          toldInside = realtime.notifyLessonChanged.mock.calls.length > 0;
          return { count: marked };
        });
        // A mark that finds nothing is an error (or GONE, where the draft moved under the publication): either way the transaction rolls back.
        await engine.publishOne(actor, draft).catch(() => undefined);
        await new Promise((resolve) => setImmediate(resolve));
        expect(toldInside).toBe(false);
        expect(realtime.notifyLessonChanged).toHaveBeenCalledTimes(marked);
      }
    }
  });

  it('says the board when the transaction has handed back its answer and not before: not after the mark and inside the transaction (a COMMIT that fails, or a deadlock at the COMMIT, has then told nobody)', async () => {
    const { engine, dated, tx, prisma } = setup();
    const announce = jest.fn();
    dated.cancelIn.mockResolvedValue({ updated: {}, announce });
    const draft = row();
    claims(tx, draft);
    const inner = (prisma as unknown as { withRls: (...args: unknown[]) => Promise<unknown> }).withRls.bind(prisma);
    let saidWhenTheTransactionEnded = -1;
    (prisma as unknown as { withRls: unknown }).withRls = async (...args: unknown[]) => {
      const result = await inner(...args);
      // What had been said when the first transaction handed back its answer (the later ones are the after-commit work's own).
      if (saidWhenTheTransactionEnded === -1) saidWhenTheTransactionEnded = announce.mock.calls.length;
      return result;
    };
    await engine.publishOne(actor, draft);
    expect(saidWhenTheTransactionEnded).toBe(0);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('judges and writes in ONE transaction: no second transaction (a second connection) is opened for the verdict while the first holds the draft', async () => {
    const { engine, tx, prisma } = setup();
    const draft = row();
    claims(tx, draft);
    const inner = (prisma as unknown as { withRls: (...args: unknown[]) => Promise<unknown> }).withRls.bind(prisma);
    let started = 0;
    let startedBeforeTheFirstEnded = -1;
    (prisma as unknown as { withRls: unknown }).withRls = async (...args: unknown[]) => {
      started += 1;
      const result = await inner(...args);
      if (startedBeforeTheFirstEnded === -1) startedBeforeTheFirstEnded = started;
      return result;
    };
    await engine.publishOne(actor, draft);
    expect(startedBeforeTheFirstEnded).toBe(1);
  });
});
