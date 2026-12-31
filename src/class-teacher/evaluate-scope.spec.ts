import { ConflictException } from '@nestjs/common';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { rawSql } from '../../test/utils/locking-read';
import type { MasterLessonsService } from '../calendar/master-lessons.service';
import { landingContextOf } from '../publication/landing-context';
import { publishModeOf } from '../publication/publish-mode';
import { readBoardRaw, type BoardRaw } from '../swaps/board-rules';
import { schoolTimezone } from '../cover/cover-context';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import type { ChangeRow } from './class-teacher-engine';
import { EvaluateScope, placementOf, type ScopeDeps } from './evaluate-scope';
import { publishedRowsWhere } from './published-day';

jest.mock('../publication/publish-mode', () => ({ ...jest.requireActual('../publication/publish-mode'), publishModeOf: jest.fn() }));
jest.mock('../cover/cover-context', () => ({ ...jest.requireActual('../cover/cover-context'), schoolTimezone: jest.fn() }));
jest.mock('../publication/landing-context', () => ({ landingContextOf: jest.fn() }));
jest.mock('../year-rollover/projected-rosters', () => ({ ...jest.requireActual('../year-rollover/projected-rosters'), rostersOfYear: jest.fn().mockResolvedValue({ kind: 'CURRENT' }) }));
jest.mock('../swaps/board-rules', () => ({ ...jest.requireActual('../swaps/board-rules'), readBoardRaw: jest.fn() }));

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);

const draft = (over: Partial<ChangeRow> = {}): ChangeRow => ({
  id: 'change-1',
  schoolId: 'school-1',
  academicYearId: 'year-1',
  studentGroupId: 'class-1',
  authorId: 'teacher-1',
  kind: 'OCCASION_ROOM',
  status: 'DRAFT',
  masterLessonId: null,
  calendarLessonId: 'lesson-1',
  date: day('2027-03-23'),
  targetDate: null,
  targetDayOfWeek: null,
  targetStart: null,
  targetEnd: null,
  targetRoomId: 'room-2',
  keepEnd: null,
  note: null,
  baseVersion: 'v1',
  baseSnapshot: {},
  rev: 1,
  publishedAt: null,
  publishedByUserId: null,
  createdAt: new Date('2027-03-15T08:00:00.000Z'),
  updatedAt: new Date('2027-03-15T08:00:00.000Z'),
  ...over,
});

/** A dated lesson as the scope reads it: Tuesday 23 March 2027, 10:00-11:00 on the school's clock (09:00-10:00 UTC). */
const lesson = (over: Record<string, unknown> = {}) => ({
  id: 'lesson-1',
  date: day('2027-03-23'),
  startsAt: new Date('2027-03-23T09:00:00.000Z'),
  endsAt: new Date('2027-03-23T10:00:00.000Z'),
  roomId: 'room-1',
  subjectId: 'subject-1',
  studentGroupId: 'class-1',
  studentGroup: { academicYearId: 'year-1' },
  teachers: [{ teacherId: 'teacher-1' }],
  extraGroups: [],
  participants: [],
  ...over,
});

const noBoard = (): BoardRaw => ({ groupRows: [], frames: [], weeklySittings: [], rules: [], lunches: [], rosters: {} as BoardRaw['rosters'] });

function setup() {
  const tx: TxMock = createTxMock();
  const deps: ScopeDeps = {
    masters: { readWholeDay: jest.fn().mockResolvedValue([]) } as unknown as MasterLessonsService,
    frameInputOf: (row) => ({
      teacherId: row.authorId,
      studentGroupId: row.studentGroupId,
      kind: row.kind,
      masterLessonId: row.masterLessonId,
      calendarLessonId: row.calendarLessonId,
      targetDate: null,
      targetDayOfWeek: row.targetDayOfWeek,
      targetStart: null,
      targetEnd: null,
      targetRoomId: row.targetRoomId,
      keepEnd: null,
    }),
    askFrame: jest.fn().mockResolvedValue('OTHER_CLASS'),
    lessonState: jest.fn().mockResolvedValue({ version: 'direct', snapshot: {} }),
    placedMasters: jest.fn().mockResolvedValue(new Set()),
  };
  (publishModeOf as jest.Mock).mockReset().mockResolvedValue('DIRECT');
  (schoolTimezone as jest.Mock).mockReset().mockResolvedValue('Europe/Stockholm');
  (landingContextOf as jest.Mock).mockReset().mockResolvedValue({ breakDays: new Map(), closuresByDate: new Map(), gradeOfGroup: new Map(), timezone: 'Europe/Stockholm' });
  (readBoardRaw as jest.Mock).mockReset().mockResolvedValue(noBoard());
  // The frame function and the lessons' versions answer for the ids a statement was given.
  tx.$queryRaw.mockImplementation(async (query: unknown) => {
    const text = rawSql([query]);
    if (text.includes('class_teacher_frame')) return [{ id: 'change-refused', reason: 'NOT_MINE' }, { id: 'change-1', reason: null }, { id: 'change-2', reason: null }];
    // A lesson that is not there answers with no version; lesson-8 is one the statement says nothing about.
    if (text.includes('class_teacher_calendar_version')) return [{ id: 'lesson-1', version: 'v1', snapshot: { roomId: 'room-1' } }, { id: 'lesson-9', version: null, snapshot: null }];
    if (text.includes('class_teacher_master_version')) return [{ id: 'master-1', version: 'm1', snapshot: { day: 2 } }];
    return [];
  });
  return { tx, deps, scope: new EvaluateScope(deps) };
}

describe('placementOf', () => {
  it('is the lesson itself for a change of room, with the room it is given', () => {
    const placed = placementOf(draft(), lesson(), 'Europe/Stockholm');
    expect(placed).toEqual({ date: '2027-03-23', startsAt: new Date('2027-03-23T09:00:00.000Z'), endsAt: new Date('2027-03-23T10:00:00.000Z'), roomId: 'room-2' });
  });

  it('keeps the lesson’s room when the change names none', () => {
    expect(placementOf(draft({ targetRoomId: null }), lesson(), 'Europe/Stockholm').roomId).toBe('room-1');
  });

  it('is the date and the hours it is moved to, on the school’s clock', () => {
    const placed = placementOf(draft({ kind: 'OCCASION_MOVE', targetDate: day('2027-03-25'), targetStart: time('13:00'), targetEnd: time('14:00'), targetRoomId: null }), lesson(), 'Europe/Stockholm');
    // Thursday 25 March 2027, CET: 13:00 on the clock is 12:00 UTC.
    expect(placed).toEqual({ date: '2027-03-25', startsAt: new Date('2027-03-25T12:00:00.000Z'), endsAt: new Date('2027-03-25T13:00:00.000Z'), roomId: 'room-1' });
  });

  it('is the lesson’s own date and hours for a move that names no hours', () => {
    expect(placementOf(draft({ kind: 'OCCASION_MOVE', targetDate: day('2027-03-25'), targetStart: null, targetEnd: null, targetRoomId: null }), lesson(), 'Europe/Stockholm').date).toBe('2027-03-23');
  });
});

describe('EvaluateScope', () => {
  describe('what every draft asks for itself, asked once for all of them', () => {
    it('reads the frames of all the drafts in ONE statement, and answers each from it', async () => {
      const { tx, deps, scope } = setup();
      await scope.prime(tx as never, [draft({ id: 'change-refused' }), draft({ id: 'change-2', calendarLessonId: 'lesson-1' })]);

      const frames = tx.$queryRaw.mock.calls.filter((call) => rawSql(call).includes('class_teacher_frame'));
      expect(frames).toHaveLength(1);
      await expect(scope.frame(tx as never, draft({ id: 'change-refused' }))).resolves.toBe('NOT_MINE');
      await expect(scope.frame(tx as never, draft({ id: 'change-2' }))).resolves.toBeNull();
      expect(deps.askFrame).not.toHaveBeenCalled();
    });

    it('asks the frame itself of a draft it was not given, once', async () => {
      const { tx, deps, scope } = setup();
      await scope.prime(tx as never, [draft()]);
      await expect(scope.frame(tx as never, draft({ id: 'change-9' }))).resolves.toBe('OTHER_CLASS');
      await scope.frame(tx as never, draft({ id: 'change-9' }));
      expect(deps.askFrame).toHaveBeenCalledTimes(1);
    });

    it('reads the version and snapshot of every dated lesson in one statement, and of every template lesson in one, and says a lesson that is not there is not', async () => {
      const { tx, scope } = setup();
      await scope.prime(tx as never, [draft(), draft({ id: 'change-3', kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', targetDayOfWeek: 2 }), draft({ id: 'change-4', calendarLessonId: 'lesson-9' })]);

      const versions = tx.$queryRaw.mock.calls.map((call) => rawSql(call)).filter((text) => text.includes('_version('));
      expect(versions).toHaveLength(2);
      await expect(scope.state(tx as never, 'calendar', 'lesson-1')).resolves.toEqual({ version: 'v1', snapshot: { roomId: 'room-1' } });
      await expect(scope.state(tx as never, 'master', 'master-1')).resolves.toEqual({ version: 'm1', snapshot: { day: 2 } });
      await expect(scope.state(tx as never, 'calendar', 'lesson-9')).resolves.toBeNull();
    });

    it('asks for itself about a lesson or a draft the statement said nothing about, and never takes it for one with no refusal', async () => {
      const { tx, deps, scope } = setup();
      tx.$queryRaw.mockResolvedValue([]);
      await scope.prime(tx as never, [draft(), draft({ id: 'change-5', calendarLessonId: 'lesson-8' })]);

      await expect(scope.frame(tx as never, draft())).resolves.toBe('OTHER_CLASS');
      await expect(scope.state(tx as never, 'calendar', 'lesson-8')).resolves.toEqual({ version: 'direct', snapshot: {} });
      expect(deps.askFrame).toHaveBeenCalledTimes(1);
      expect(deps.lessonState).toHaveBeenCalledTimes(1);
    });

    it('reads nothing of the school for drafts that evaluate settles first: the frame refuses, the lesson is gone or has changed, or Generera wrote it', async () => {
      const { tx, deps, scope } = setup();
      (deps.placedMasters as jest.Mock).mockResolvedValue(new Set(['master-placed']));
      tx.$queryRaw.mockImplementation(async (query: unknown) => {
        const text = rawSql([query]);
        if (text.includes('class_teacher_frame')) return [{ id: 'refused', reason: 'NOT_MINE' }, { id: 'old', reason: null }, { id: 'gone', reason: null }, { id: 'placed', reason: null }];
        if (text.includes('class_teacher_calendar_version')) return [{ id: 'lesson-1', version: 'v2', snapshot: {} }, { id: 'lesson-9', version: null, snapshot: null }];
        if (text.includes('class_teacher_master_version')) return [{ id: 'master-placed', version: 'm1', snapshot: {} }];
        return [];
      });
      await scope.prime(tx as never, [
        draft({ id: 'refused' }),
        draft({ id: 'old', baseVersion: 'v1' }),
        draft({ id: 'gone', calendarLessonId: 'lesson-9' }),
        draft({ id: 'placed', kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-placed', targetDayOfWeek: 2, baseVersion: 'm1' }),
        draft({ id: 'nolesson', calendarLessonId: null }),
      ]);
      // The frame and the versions: the statements the list always cost. Nothing else.
      expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
      expect(tx['calendarLesson']!['findMany']).not.toHaveBeenCalled();
      expect(tx['masterLesson']!['findMany']).not.toHaveBeenCalled();
      expect(tx['roomBooking']!['findMany']).not.toHaveBeenCalled();
      expect(tx['availabilityConstraint']!['findMany']).not.toHaveBeenCalled();
      expect(landingContextOf).not.toHaveBeenCalled();
      expect(readBoardRaw).not.toHaveBeenCalled();
      expect(publishModeOf).not.toHaveBeenCalled();
    });

    it('reads the publish mode and the clock of a school once, however many drafts it has', async () => {
      const { tx, scope } = setup();
      await scope.prime(tx as never, [draft(), draft({ id: 'change-2' }), draft({ id: 'change-3' })]);
      await scope.mode(tx as never, 'school-1');
      await scope.timezone(tx as never, 'school-1');
      expect(publishModeOf).toHaveBeenCalledTimes(1);
      expect(schoolTimezone).toHaveBeenCalledTimes(1);
    });
  });

  describe('the date of a change of one date', () => {
    const primed = async (over: { booked?: Array<{ roomId: string; startsAt: Date; endsAt: Date }>; closed?: Array<Record<string, unknown>>; lessons?: Array<Record<string, unknown>> } = {}) => {
      const world = setup();
      world.tx['calendarLesson']!['findMany']!.mockImplementation(async (args: { where: { id?: unknown; date?: unknown } }) => (args.where.id ? [lesson()] : (over.lessons ?? [])));
      world.tx['roomBooking']!['findMany']!.mockResolvedValue(over.booked ?? []);
      world.tx['availabilityConstraint']!['findMany']!.mockResolvedValue(over.closed ?? []);
      await world.scope.prime(world.tx as never, [draft()]);
      return world;
    };

    it('reads the lessons of every date once, and gives a placement the date’s lessons less its own', async () => {
      const { tx, scope } = await primed({ lessons: [lesson({ id: 'lesson-1', date: day('2027-03-23') }), { ...lesson({ id: 'lesson-2', date: day('2027-03-23') }), studentGroup: { name: '5B' }, subject: { name: 'Svenska' } }, lesson({ id: 'lesson-3', date: day('2027-03-24') })] });
      const reads = scope.dated(tx as never, 'school-1');
      expect((await reads.lessonsOfDate('2027-03-23', 'lesson-1')).map((row) => row.id)).toEqual(['lesson-2']);
      // The lessons of a date the scope was not given are read as the rule reads them.
      await reads.lessonsOfDate('2027-04-01', 'lesson-1');
      const asked = tx['calendarLesson']!['findMany']!.mock.calls.map((call) => call[0] as { where: { date?: unknown }; orderBy?: unknown }).filter((read) => read.where.date);
      expect(asked).toHaveLength(2);
      // Both in the same order, or a draft would be told another of two lessons that begin together in the list than alone.
      expect(asked[0]!.orderBy).toEqual([{ startsAt: 'asc' }, { endsAt: 'asc' }, { id: 'asc' }]);
      expect(asked[1]!.orderBy).toEqual(asked[0]!.orderBy);
    });

    it('answers a booking from the rows read, for the room and the span, and asks the database for any other', async () => {
      const { tx, scope } = await primed({ booked: [{ roomId: 'room-2', startsAt: new Date('2027-03-23T09:30:00.000Z'), endsAt: new Date('2027-03-23T10:30:00.000Z') }] });
      const reads = scope.dated(tx as never, 'school-1');
      // The span read is the drafts' own, 09:00-10:00 UTC. Overlaps the booking, and touches its start.
      await expect(reads.roomIsBooked('room-2', new Date('2027-03-23T09:00:00.000Z'), new Date('2027-03-23T10:00:00.000Z'))).resolves.toBe(true);
      await expect(reads.roomIsBooked('room-2', new Date('2027-03-23T09:00:00.000Z'), new Date('2027-03-23T09:30:00.000Z'))).resolves.toBe(false);
      expect(tx['roomBooking']!['findFirst']).not.toHaveBeenCalled();
      // A room the scope did not read, and a span it did not read: the database is asked.
      await reads.roomIsBooked('room-9', new Date('2027-03-23T09:00:00.000Z'), new Date('2027-03-23T10:00:00.000Z'));
      await reads.roomIsBooked('room-2', new Date('2027-03-23T10:30:00.000Z'), new Date('2027-03-23T11:30:00.000Z'));
      expect(tx['roomBooking']!['findFirst']).toHaveBeenCalledTimes(2);
    });

    it('asks which of the days of the moves are published with one statement for the year, and the database for a day it was not given', async () => {
      const { tx, scope } = setup();
      tx['calendarLesson']!['findMany']!.mockImplementation(async (args: { where: { id?: unknown } }) => (args.where.id ? [lesson(), lesson({ id: 'lesson-2' })] : []));
      tx['calendarLesson']!['groupBy']!.mockResolvedValue([{ date: day('2027-03-25') }]);
      tx['roomBooking']!['findMany']!.mockResolvedValue([]);
      tx['availabilityConstraint']!['findMany']!.mockResolvedValue([]);
      const moved = (over: Partial<ChangeRow>) => draft({ kind: 'OCCASION_MOVE', targetStart: time('13:00'), targetEnd: time('14:00'), ...over });
      await scope.prime(tx as never, [moved({ targetDate: day('2027-03-25') }), moved({ id: 'change-2', calendarLessonId: 'lesson-2', targetDate: day('2027-04-06') })]);
      expect(tx['calendarLesson']!['groupBy']).toHaveBeenCalledTimes(1);
      expect(tx['calendarLesson']!['groupBy']).toHaveBeenCalledWith({ by: ['date', 'movedFromDate'], where: publishedRowsWhere('school-1', 'year-1', ['2027-03-25', '2027-04-06']) });
      const days = scope.dayReads(tx as never, 'Europe/Stockholm');
      await expect(days.dayIsPublished('school-1', 'year-1', '2027-03-25')).resolves.toBe(true);
      await expect(days.dayIsPublished('school-1', 'year-1', '2027-04-06')).resolves.toBe(false);
      expect(tx['calendarLesson']!['findFirst']).not.toHaveBeenCalled();
      tx['calendarLesson']!['findFirst']!.mockResolvedValue({ id: 'lesson-9' });
      await expect(days.dayIsPublished('school-1', 'year-1', '2027-05-04')).resolves.toBe(true);
      expect(tx['calendarLesson']!['findFirst']).toHaveBeenCalledTimes(1);
    });

    it('takes the closures of the placement’s date that name its teacher, its room or its classes, and no other', async () => {
      const closure = (over: Record<string, unknown>) => ({ date: day('2027-03-23'), userId: null, roomId: null, studentGroupId: null, startTime: time('10:00'), endTime: time('11:00'), ...over });
      const { tx, scope } = await primed({
        closed: [closure({ userId: 'teacher-1' }), closure({ roomId: 'room-2' }), closure({ studentGroupId: 'class-1' }), closure({ userId: 'teacher-9' }), closure({ roomId: 'room-9' }), closure({ studentGroupId: 'class-9' }), closure({ userId: 'teacher-1', date: day('2027-03-24') })],
      });
      const placement = { academicYearId: 'year-1', date: '2027-03-23', teacherIds: ['teacher-1'], roomId: 'room-2' } as never;
      const found = await scope.dated(tx as never, 'school-1').datedClosures(placement, ['class-1']);
      expect(found).toHaveLength(3);
      // No room: a closure of a room is not this placement's.
      expect(await scope.dated(tx as never, 'school-1').datedClosures({ ...(placement as object), roomId: null } as never, ['class-1'])).toHaveLength(2);
    });

    it('does not fail for a year whose classes cannot be counted yet: priming leaves the year to the draft that asks for it, and that draft gets the 409 it always got', async () => {
      const { tx, scope } = setup();
      tx['calendarLesson']!['findMany']!.mockImplementation(async (args: { where: { id?: unknown } }) => (args.where.id ? [lesson({ studentGroup: { academicYearId: 'year-3' } })] : []));
      tx['roomBooking']!['findMany']!.mockResolvedValue([]);
      tx['availabilityConstraint']!['findMany']!.mockResolvedValue([]);
      (rostersOfYear as jest.Mock).mockClear().mockRejectedValue(new ConflictException({ code: 'ROLLOVER_NOT_ACTIVATED' }));
      try {
        await expect(scope.prime(tx as never, [draft()])).resolves.toBeUndefined();
        expect(readBoardRaw).not.toHaveBeenCalled();
        // The draft that does reach the clash rule asks for the year's classes itself, and is told.
        await expect(scope.datedContext(tx as never, 'year-3')).rejects.toBeInstanceOf(ConflictException);
        await expect(scope.datedContext(tx as never, 'year-3')).rejects.toBeInstanceOf(ConflictException);
        // Asked at priming for the board and for the groups, and again by each draft that reaches the rule (a failed read is not kept).
        expect(rostersOfYear).toHaveBeenCalledTimes(4);
      } finally {
        (rostersOfYear as jest.Mock).mockReset().mockResolvedValue({ kind: 'CURRENT' });
      }
    });

    it('does not take a database error for a year that cannot be counted yet: priming stops with it', async () => {
      const { tx, scope } = setup();
      tx['calendarLesson']!['findMany']!.mockImplementation(async (args: { where: { id?: unknown } }) => (args.where.id ? [lesson()] : []));
      tx['roomBooking']!['findMany']!.mockResolvedValue([]);
      tx['availabilityConstraint']!['findMany']!.mockResolvedValue([]);
      (rostersOfYear as jest.Mock).mockRejectedValue(new Error('terminating connection'));
      try {
        await expect(scope.prime(tx as never, [draft()])).rejects.toThrow('terminating connection');
      } finally {
        (rostersOfYear as jest.Mock).mockReset().mockResolvedValue({ kind: 'CURRENT' });
      }
    });

    it('reads the lov and the closures of the dates once for the year, and asks for a date outside them', async () => {
      const { tx, scope } = await primed();
      const reads = scope.dated(tx as never, 'school-1');
      await reads.landing('year-1', '2027-03-23', 'Europe/Stockholm');
      await reads.landing('year-1', '2027-03-23', 'Europe/Stockholm');
      expect(landingContextOf).toHaveBeenCalledTimes(1);
      expect(landingContextOf).toHaveBeenCalledWith(tx, 'year-1', '2027-03-23', '2027-03-23', 'Europe/Stockholm');
      await reads.landing('year-1', '2027-05-01', 'Europe/Stockholm');
      expect(landingContextOf).toHaveBeenCalledTimes(2);
    });

    it('waits for every read of the lov and closures it starts: a failure at the next year\u2019s closures leaves none running that nobody waits for', async () => {
      // A read left running when the transaction ends rejects with nobody to hear it, and an unheard rejection ends the Node process. A thenable stands for the read: `then` is called when somebody waits.
      const { tx, scope } = setup();
      tx['calendarLesson']!['findMany']!.mockImplementation(async (args: { where: { id?: unknown } }) =>
        args.where.id ? [lesson(), lesson({ id: 'lesson-2', studentGroupId: 'class-2', studentGroup: { academicYearId: 'year-2' } })] : [],
      );
      tx['roomBooking']!['findMany']!.mockResolvedValue([]);
      tx['availabilityConstraint']!['findMany']!.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('connection terminated'));
      let started = 0;
      let waited = 0;
      (landingContextOf as jest.Mock).mockImplementation(() => {
        started += 1;
        return {
          then: (_resolve: unknown, reject: (reason: unknown) => void) => {
            waited += 1;
            setTimeout(() => reject(new Error('transaction closed')), 5);
          },
        };
      });
      await expect(scope.prime(tx as never, [draft(), draft({ id: 'change-2', calendarLessonId: 'lesson-2', studentGroupId: 'class-2' })])).rejects.toThrow();
      expect(started).toBeGreaterThan(0);
      expect(waited).toBe(started);
    });

    it('reads the board of the year once for every group, weekday and date of the drafts, and reads for itself what it was not given', async () => {
      const { tx, scope } = await primed();
      expect(readBoardRaw).toHaveBeenCalledTimes(1);
      expect(readBoardRaw).toHaveBeenCalledWith(tx, expect.objectContaining({ academicYearId: 'year-1', groupIds: ['class-1'], weekdays: [2], days: ['2027-03-23'] }));
      const input = { academicYearId: 'year-1', schoolId: 'school-1', gradeNumbering: 'NIOARIG' as const, basis: { kind: 'CURRENT' } as never, groupIds: ['class-1'], weekday: 2, date: { day: '2027-03-23', localMinutes: () => 0 } };
      await scope.boardFacts(tx as never, input);
      expect(readBoardRaw).toHaveBeenCalledTimes(1);
      // Another class, another weekday, another date: each is a read of its own.
      await scope.boardFacts(tx as never, { ...input, groupIds: ['class-2'] });
      await scope.boardFacts(tx as never, { ...input, weekday: 3 });
      await scope.boardFacts(tx as never, { ...input, date: { day: '2027-03-30', localMinutes: () => 0 } });
      expect(readBoardRaw).toHaveBeenCalledTimes(4);
    });

    it('reads the clash rule’s groups for the year once, the candidates’ and the date’s', async () => {
      const { tx } = await primed({ lessons: [lesson({ id: 'lesson-2', studentGroupId: 'class-2', extraGroups: [{ studentGroupId: 'group-1' }] })] });
      const groupReads = tx['studentGroup']!['findMany']!.mock.calls.map((call) => (call[0] as { where: { id?: { in: string[] }; halfOfId?: unknown } }).where).filter((where) => where.id);
      expect(groupReads).toHaveLength(1);
      expect(groupReads[0]!.id!.in.sort()).toEqual(['class-1', 'class-2', 'group-1']);
    });
  });

  describe('what a change of a template reconciles', () => {
    it('answers the exceptions and the removal of a template from one read, and a template it did not read from the database', async () => {
      const { tx, scope } = setup();
      const move = draft({ id: 'change-3', kind: 'TEMPLATE_MOVE', calendarLessonId: null, masterLessonId: 'master-1', targetDayOfWeek: 2, targetRoomId: null, baseVersion: 'm1' });
      tx['masterLesson']!['findMany']!.mockResolvedValue([{ id: 'master-1', academicYearId: 'year-1', studentGroupId: 'class-1', extraGroups: [], participants: [], subject: { name: 'Matte' } }]);
      tx['calendarLesson']!['findMany']!.mockResolvedValue([
        { id: 'row-1', masterLessonId: 'master-1', date: day('2027-03-30'), startsAt: new Date('2027-03-30T09:00:00.000Z'), endsAt: new Date('2027-03-30T10:00:00.000Z'), roomId: null, studentGroup: { name: '4A' }, _count: { lessonLogs: 1 } },
        { id: 'row-2', masterLessonId: 'master-2', date: day('2027-03-31'), startsAt: new Date('2027-03-31T09:00:00.000Z'), endsAt: new Date('2027-03-31T10:00:00.000Z'), roomId: null, studentGroup: { name: '4B' }, _count: { lessonLogs: 0 } },
      ]);
      await scope.prime(tx as never, [move]);

      expect((await scope.reconcilableOf(tx as never, 'master-1')).map((row) => row.id)).toEqual(['row-1']);
      const reads = tx['calendarLesson']!['findMany']!.mock.calls.length;
      // The ones it did not read are read as ever.
      await scope.reconcilableOf(tx as never, 'master-7');
      expect(tx['calendarLesson']!['findMany']!.mock.calls.length).toBe(reads + 1);
    });
  });
});
