import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import type { DatedContext, DatedReads } from '../class-teacher/dated-conflicts';
import type { BoardFacts } from '../swaps/board-rules';
import { dayMoveRefusal, everyBoardCode, judgeDayMove, readMovingLesson, unacceptedRules, type DayMoveTarget, type MovingLesson } from './day-move-rules';

// Monday 22 March 2027 to Friday 26, CET (UTC+1): 10:00 on the school's clock is 09:00 UTC.
const at = (date: string, utc: string): Date => new Date(`${date}T${utc}:00.000Z`);
const NOW = at('2027-03-22', '05:00');

const lesson = (over: Partial<MovingLesson> = {}): MovingLesson => ({
  id: 'lesson-1',
  schoolId: 'school-1',
  academicYearId: 'year-1',
  subjectId: 'subject-1',
  studentGroupId: 'class-1',
  status: 'SCHEDULED',
  date: '2027-03-23',
  startsAt: at('2027-03-23', '09:00'),
  endsAt: at('2027-03-23', '10:00'),
  roomId: 'room-1',
  movedFrom: null,
  timezone: 'Europe/Stockholm',
  year: { startDate: '2026-08-18', endDate: '2027-06-10' },
  teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }],
  extraGroupIds: [],
  participantIds: [],
  pupilMoves: 0,
  openCoverRequests: 0,
  activityLesson: false,
  ...over,
});

/** Thursday 25 March 13:00–14:00. */
const target = (over: Partial<DayMoveTarget> = {}): DayMoveTarget => ({ date: '2027-03-25', startTime: '13:00', endTime: '14:00', roomId: 'room-1', ...over });

const noBoard: BoardFacts = { frames: [], sittings: new Map(), gradeRules: [], spans: new Map() };
/** A board where Thursday 13:00–14:00 breaks all three rules for class-1: outside the frame (to 13:30), on the meal and on a rule for year 4. */
const allThree: BoardFacts = {
  frames: [{ min: 4, max: 6, day: null, start: 8 * 60, end: 13 * 60 + 30 }],
  sittings: new Map([['class-1|4', [{ studentGroupId: 'class-1', dayOfWeek: 4, startMinutes: 13 * 60, endMinutes: 13 * 60 + 20 }]]]),
  gradeRules: [{ resourceType: 'GRADE_LEVEL', dayOfWeek: 4, startMinutes: 13 * 60, endMinutes: 14 * 60, minGradeLevel: 4, maxGradeLevel: 4 } as never],
  spans: new Map([['class-1', [4, 4]]]),
};

/** A dated lesson of the target day, 14:05–15:00 on the school's clock. */
const neighbour = {
  id: 'cl-2',
  roomId: null,
  startsAt: at('2027-03-25', '13:05'),
  endsAt: at('2027-03-25', '14:00'),
  subjectId: 'subject-9',
  studentGroupId: 'class-9',
  studentGroup: { name: '5B' },
  subject: { name: 'Svenska' },
  teachers: [],
  extraGroups: [],
  participants: [],
};

function setup(over: { board?: BoardFacts; rows?: unknown[] } = {}) {
  const tx: TxMock = createTxMock();
  tx.$queryRaw.mockResolvedValue([]);
  const reads: DatedReads = {
    lessonsOfDate: jest.fn().mockResolvedValue(over.rows ?? []),
    roomIsBooked: jest.fn().mockResolvedValue(false),
    datedClosures: jest.fn().mockResolvedValue([]),
    landing: jest.fn().mockResolvedValue({ breakDays: new Map(), closuresByDate: new Map(), gradeOfGroup: new Map([['class-1', 4]]), timezone: 'Europe/Stockholm' }),
    boardFacts: jest.fn().mockResolvedValue(over.board ?? noBoard),
    conflictReads: undefined,
  };
  const masters = { findConflicts: jest.fn().mockResolvedValue([]) };
  const context = { masters, basis: { kind: 'CURRENT' }, gradeNumbering: 'NIOARIG' } as unknown as DatedContext;
  const judge = (moving: MovingLesson = lesson(), to: DayMoveTarget = target()) => judgeDayMove(tx as never, context, moving, to, reads);
  return { tx, reads, masters, context, judge };
}

describe('dayMoveRefusal', () => {
  const refusal = (moving: Partial<MovingLesson> = {}, to: Partial<DayMoveTarget> = {}, now: Date = NOW) => dayMoveRefusal(lesson(moving), target(to), now);

  it('lets a lesson ahead go to another day of its week', () => {
    expect(refusal()).toBeNull();
  });

  it('refuses a lesson that is not to be held', () => {
    expect(refusal({ status: 'CANCELLED' })).toBe('NOT_SCHEDULED');
    expect(refusal({ status: 'COMPLETED' })).toBe('NOT_SCHEDULED');
  });

  it('refuses an end that is not after the start', () => {
    expect(refusal({}, { endTime: '13:00' })).toBe('END_BEFORE_START');
  });

  it('refuses a lesson that has begun, from the minute it starts, and a time that has passed', () => {
    expect(refusal({}, {}, at('2027-03-23', '09:00'))).toBe('STARTED');
    expect(refusal({}, {}, at('2027-03-23', '08:59'))).toBeNull();
    expect(refusal({}, { date: '2027-03-22', startTime: '05:00', endTime: '06:00' })).toBe('STARTED');
  });

  it('refuses a weekend and another week', () => {
    expect(refusal({}, { date: '2027-03-27' })).toBe('NOT_A_SCHOOL_DAY');
    expect(refusal({}, { date: '2027-03-30' })).toBe('OTHER_WEEK');
  });

  it('refuses a day outside the läsår, both its ends counted, and lets a lesson go back to where it stood', () => {
    expect(refusal({ year: { startDate: '2027-03-23', endDate: '2027-03-25' } })).toBeNull();
    expect(refusal({ year: { startDate: '2027-03-23', endDate: '2027-03-24' } })).toBe('OUTSIDE_YEAR');
    expect(refusal({ year: { startDate: '2027-03-26', endDate: '2027-06-10' } })).toBe('OUTSIDE_YEAR');
    const movedFrom = { startsAt: at('2027-03-25', '12:00'), endsAt: at('2027-03-25', '13:00') };
    expect(refusal({ movedFrom, year: { startDate: '2027-03-23', endDate: '2027-03-24' } })).toBeNull();
  });

  it('lets a lesson go back to where it stood, whatever week that was', () => {
    const movedFrom = { startsAt: at('2027-03-30', '12:00'), endsAt: at('2027-03-30', '13:00') };
    expect(refusal({ movedFrom }, { date: '2027-03-30', startTime: '14:00', endTime: '15:00' })).toBeNull();
    expect(refusal({ movedFrom }, { date: '2027-03-30', startTime: '14:00', endTime: '14:50' })).toBe('OTHER_WEEK');
  });

  it('is no move when only the room changes', () => {
    expect(refusal({}, { date: '2027-03-23', startTime: '10:00', endTime: '11:00', roomId: 'room-2' })).toBe('NOTHING_CHANGES');
    expect(refusal({}, { date: '2027-03-23', startTime: '10:00', endTime: '11:10' })).toBeNull();
  });

  it('says what has to be done first: a pupil moved for the day, a waiting vikarie request, an activity’s replacement lesson', () => {
    expect(refusal({ pupilMoves: 1 })).toBe('PUPIL_MOVED');
    expect(refusal({ openCoverRequests: 1 })).toBe('COVER_REQUEST');
    expect(refusal({ activityLesson: true })).toBe('ACTIVITY');
  });
});

describe('everyBoardCode', () => {
  const slot = { dayOfWeek: 4, startMinutes: 13 * 60, endMinutes: 14 * 60 };

  it('names every rule broken, not only the first', () => {
    expect(everyBoardCode(allThree, ['class-1'], slot)).toEqual(['FRAME', 'LUNCH', 'GRADE_RULE']);
    expect(everyBoardCode({ ...allThree, frames: [] }, ['class-1'], slot)).toEqual(['LUNCH', 'GRADE_RULE']);
  });

  it('names none on a free board', () => {
    expect(everyBoardCode(noBoard, ['class-1'], slot)).toEqual([]);
  });
});

describe('unacceptedRules', () => {
  it('is what was broken and not answered Flytta ändå', () => {
    expect(unacceptedRules(['FRAME', 'LUNCH'], ['FRAME'])).toEqual(['LUNCH']);
    expect(unacceptedRules(['FRAME', 'LUNCH'], ['LUNCH', 'FRAME'])).toEqual([]);
    expect(unacceptedRules(['LUNCH'], undefined)).toEqual(['LUNCH']);
  });
});

describe('judgeDayMove', () => {
  it('finds nothing at a free time, and asks the clash rule about the new time', async () => {
    const { judge, masters } = setup();
    expect(await judge()).toEqual({ stops: [], rules: [], notices: [] });
    expect(masters.findConflicts).toHaveBeenCalledTimes(1);
    expect(masters.findConflicts.mock.calls[0]![3]).toMatchObject({ dayOfWeek: 4, startMinutes: 13 * 60, endMinutes: 14 * 60, teacherId: 'teacher-1', roomId: 'room-1' });
  });

  it('passes the ramtid and the meal to Flytta ändå and stops on a rule for whole årskurser', async () => {
    const { judge } = setup({ board: allThree });
    const verdict = await judge();
    expect(verdict.rules).toEqual(['FRAME', 'LUNCH']);
    expect(verdict.stops).toEqual([{ kind: 'GRADE_RULE' }]);
  });

  it('asks the clash rule with the corridor, and tells what the corridor alone makes apart from a clash by the clock', async () => {
    const { judge, masters } = setup({ rows: [neighbour] });
    masters.findConflicts.mockResolvedValue([
      { kind: 'TEACHER', masterLessonId: 'cl-2', corridorMinutes: 10, message: '' },
      { kind: 'ROOM', masterLessonId: 'cl-2', message: '' },
      { kind: 'DAY', corridorMinutes: 5, message: '' },
    ]);
    const verdict = await judge();
    expect(typeof masters.findConflicts.mock.calls[0]![4].corridor).toBe('function');
    expect(verdict.stops).toEqual([
      { kind: 'ROOM', other: { className: '5B', subjectName: 'Svenska', date: '2027-03-25', start: '14:05', end: '15:00' } },
      { kind: 'CHANGEOVER', other: { className: '5B', subjectName: 'Svenska', date: '2027-03-25', start: '14:05', end: '15:00' } },
      { kind: 'DAY' },
    ]);
  });

  it('asks for a third teacher of the lesson too, and takes only the teacher’s answer of the second round', async () => {
    const { judge, masters } = setup();
    masters.findConflicts.mockResolvedValueOnce([]).mockResolvedValueOnce([{ kind: 'TEACHER', message: '' }, { kind: 'GROUP', message: '' }]);
    const verdict = await judge(lesson({ teachers: ['a', 'b', 'c'].map((teacherId) => ({ teacherId, role: 'LEAD' as const })) }));
    expect(masters.findConflicts.mock.calls.map((call) => [call[3].teacherId, call[3].coTeacherId])).toEqual([['a', 'b'], ['c', null]]);
    expect(verdict.stops).toEqual([{ kind: 'TEACHER' }]);
  });

  it('stops a third teacher who is closed for the time, weekly or for the date', async () => {
    const { judge, masters } = setup();
    masters.findConflicts.mockResolvedValueOnce([]).mockResolvedValueOnce([{ kind: 'AVAILABILITY', message: '' }]);
    const verdict = await judge(lesson({ teachers: ['a', 'b', 'c'].map((teacherId) => ({ teacherId, role: 'LEAD' as const })) }));
    expect(verdict.stops).toEqual([{ kind: 'AVAILABILITY' }]);
  });

  it('asks the clash rule about the pupils the lesson names, and the rules of the board about its extra classes too', async () => {
    const meal: BoardFacts = { ...noBoard, sittings: new Map([['class-2|4', [{ studentGroupId: 'class-2', dayOfWeek: 4, startMinutes: 13 * 60, endMinutes: 13 * 60 + 20 }]]]) };
    const { judge, masters } = setup({ board: meal });
    const verdict = await judge(lesson({ extraGroupIds: ['class-2'], participantIds: ['pupil-1'] }));
    expect(masters.findConflicts.mock.calls[0]![3]).toMatchObject({ extraGroupIds: ['class-2'], studentIds: ['pupil-1'] });
    expect(verdict.rules).toEqual(['LUNCH']);
  });

  it('does not count an absence that only touches the new time', async () => {
    const teachers = [{ teacherId: 'sub-1', role: 'SUBSTITUTE' as const }, { teacherId: 'teacher-2', role: 'ASSISTANT' as const }];
    for (const span of [
      { startsAt: at('2027-03-25', '06:00'), endsAt: at('2027-03-25', '12:00') },
      { startsAt: at('2027-03-25', '13:00'), endsAt: at('2027-03-25', '22:00') },
    ]) {
      const world = setup();
      world.tx.teacherAbsence!.findMany!.mockResolvedValue([{ userId: 'sub-1', ...span }, { userId: 'teacher-2', ...span }]);
      expect(await world.judge(lesson({ teachers }))).toEqual({ stops: [], rules: [], notices: [] });
    }
  });

  it('says that a teacher a decision took off has another lesson then, which keeps the decision from being undone', async () => {
    const teachers = [{ teacherId: 'sub-1', role: 'SUBSTITUTE' as const }];
    const world = setup();
    world.tx.teacherAbsenceCover!.findMany!.mockResolvedValue([{ absenceId: 'absence-1', absentTeacherId: 'teacher-1' }]);
    world.tx.calendarLesson!.findFirst!.mockResolvedValue({ id: 'other' });
    expect((await world.judge(lesson({ teachers }))).notices).toEqual(['REGULAR_TEACHER_BUSY']);
    expect(world.tx.calendarLesson!.findFirst).toHaveBeenCalledWith({
      where: {
        schoolId: 'school-1',
        id: { not: 'lesson-1' },
        status: { in: ['SCHEDULED', 'COMPLETED'] },
        startsAt: { lt: at('2027-03-25', '13:00') },
        endsAt: { gt: at('2027-03-25', '12:00') },
        teachers: { some: { teacherId: { in: ['teacher-1'] } } },
      },
      select: { id: true },
    });
    world.tx.calendarLesson!.findFirst!.mockResolvedValue(null);
    expect((await world.judge(lesson({ teachers }))).notices).toEqual([]);

    // A decision that left the teacher on the lesson asks nothing of their other lessons.
    const still = setup();
    still.tx.teacherAbsenceCover!.findMany!.mockResolvedValue([{ absenceId: 'absence-1', absentTeacherId: 'teacher-1' }]);
    await still.judge();
    expect(still.tx.calendarLesson!.findFirst).not.toHaveBeenCalled();
  });

  describe('rastvakt', () => {
    // Thursday 13:30–13:50 on the school's clock, inside the new time.
    const pass = (over: Record<string, unknown> = {}) => ({
      id: 'shift-1',
      userId: 'teacher-1',
      academicYearId: 'year-1',
      dayOfWeek: 4,
      startTime: at('1970-01-01', '13:30'),
      endTime: at('1970-01-01', '13:50'),
      validFrom: null,
      validTo: null,
      ...over,
    });
    const notices = async (passes: unknown[], decisions: unknown[] = []) => {
      const world = setup();
      world.tx.supervisionShift!.findMany!.mockResolvedValue(passes);
      world.tx.supervisionCover!.findMany!.mockResolvedValue(decisions);
      return (await world.judge()).notices;
    };

    it('says a teacher of the lesson has rastvakt then, and stops nothing', async () => {
      expect(await notices([pass()])).toEqual(['SUPERVISION']);
      expect(await notices([pass({ validFrom: at('2027-03-25', '00:00'), validTo: at('2027-03-25', '00:00') })])).toEqual(['SUPERVISION']);
    });

    it('does not count a pass that does not run that date, only touches the time or has been taken from the teacher', async () => {
      expect(await notices([pass({ validFrom: at('2027-03-26', '00:00') })])).toEqual([]);
      expect(await notices([pass({ validTo: at('2027-03-24', '00:00') })])).toEqual([]);
      expect(await notices([pass({ startTime: at('1970-01-01', '14:00'), endTime: at('1970-01-01', '14:20') })])).toEqual([]);
      expect(await notices([pass({ startTime: at('1970-01-01', '12:40'), endTime: at('1970-01-01', '13:00') })])).toEqual([]);
      expect(await notices([pass()], [{ shiftId: 'shift-1', decision: 'UNCOVERED', substituteId: null, startsAt: at('2027-03-25', '12:30'), endsAt: at('2027-03-25', '12:50') }])).toEqual([]);
    });

    it('counts a pass a teacher of the lesson has taken as vikarie on the date', async () => {
      const taken = { shiftId: 'shift-2', decision: 'SUBSTITUTE', substituteId: 'teacher-1', startsAt: at('2027-03-25', '12:30'), endsAt: at('2027-03-25', '12:50') };
      expect(await notices([pass({ id: 'shift-2', userId: 'teacher-9' })], [taken])).toEqual(['SUPERVISION']);
      expect(await notices([pass({ id: 'shift-2', userId: 'teacher-9' })], [{ ...taken, substituteId: 'teacher-8' }])).toEqual([]);
    });
  });

  it('stops when the substitute is absent then, and says an absent teacher makes the lesson open', async () => {
    const absence = { userId: 'sub-1', startsAt: at('2027-03-25', '00:00'), endsAt: at('2027-03-25', '22:00') };
    const teachers = [{ teacherId: 'sub-1', role: 'SUBSTITUTE' as const }, { teacherId: 'teacher-2', role: 'ASSISTANT' as const }];
    const absentSubstitute = setup();
    absentSubstitute.tx.teacherAbsence!.findMany!.mockResolvedValue([absence]);
    expect(await absentSubstitute.judge(lesson({ teachers }))).toEqual({ stops: [{ kind: 'SUBSTITUTE_ABSENT' }], rules: [], notices: [] });

    const absentTeacher = setup();
    absentTeacher.tx.teacherAbsence!.findMany!.mockResolvedValue([{ ...absence, userId: 'teacher-2' }]);
    expect(await absentTeacher.judge(lesson({ teachers }))).toEqual({ stops: [], rules: [], notices: ['BECOMES_OPEN'] });
  });

  it('says a lesson that leaves an absence, or a decision taken for one, takes neither with it', async () => {
    const left = setup();
    left.tx.teacherAbsence!.findMany!.mockResolvedValue([{ userId: 'teacher-1', startsAt: at('2027-03-23', '00:00'), endsAt: at('2027-03-23', '22:00') }]);
    expect((await left.judge()).notices).toEqual(['LEAVES_ABSENCE']);

    const decided = setup();
    const absence = { userId: 'teacher-1', startsAt: at('2027-03-23', '00:00'), endsAt: at('2027-03-23', '22:00') };
    // The absence the decision was taken for is read by its id; the teacher is no longer on the lesson (a substitute took the row), so the first read finds nothing.
    let decidedFor: Array<typeof absence> = [absence];
    decided.tx.teacherAbsenceCover!.findMany!.mockResolvedValue([{ absenceId: 'absence-1', absentTeacherId: 'teacher-1' }]);
    decided.tx.teacherAbsence!.findMany!.mockImplementation(async ({ where }: { where: { id?: unknown } }) => (where.id ? decidedFor : []));
    expect((await decided.judge()).notices).toEqual(['LEAVES_ABSENCE']);
    expect(decided.tx.teacherAbsence!.findMany).toHaveBeenCalledWith({ where: { id: { in: ['absence-1'] }, status: 'ACTIVE' }, select: { startsAt: true, endsAt: true } });
    decidedFor = [];
    expect((await decided.judge()).notices).toEqual([]);
    decidedFor = [{ ...absence, endsAt: at('2027-03-26', '22:00') }];
    expect((await decided.judge()).notices).toEqual([]);
  });

  describe('the other school of the huvudman', () => {
    // app.shared_teacher_day's row with the school's name, as readElsewhere joins them: this school's clock. Which dated or pattern lesson it is, or why
    // the time is taken, is not in it, and which weeks a lesson runs is the database's (RLS section 640).
    const busy = (over: Record<string, unknown> = {}) => ({
      date: '2027-03-25',
      teacher_id: 'teacher-1',
      school: 'Norraskolan',
      start_time: at('1970-01-01', '14:10'),
      end_time: at('1970-01-01', '15:00'),
      travel_minutes: null,
      ...over,
    });
    const shared = (rows: unknown[]) => {
      const world = setup();
      world.tx.$queryRaw.mockResolvedValueOnce([{ school_id: 'school-2', name: 'Norraskolan' }]).mockResolvedValueOnce(rows);
      return world;
    };

    it('stops a shared teacher who is there then, and only with the walk counted when there is one', async () => {
      expect((await shared([busy()]).judge()).stops).toEqual([]);
      expect((await shared([busy({ travel_minutes: 15 })]).judge()).stops).toEqual([{ kind: 'OTHER_SCHOOL', resource: 'TEACHER', schools: ['Norraskolan'] }]);
    });

    it('lets a time there that ends as the lesson begins, or begins as it ends, pass', async () => {
      // The lesson goes to 13:00–14:00.
      const before = busy({ start_time: at('1970-01-01', '12:00'), end_time: at('1970-01-01', '13:00') });
      const after = busy({ start_time: at('1970-01-01', '14:00'), end_time: at('1970-01-01', '15:00') });
      expect((await shared([before, after]).judge()).stops).toEqual([]);
      expect((await shared([busy({ start_time: at('1970-01-01', '12:00'), end_time: at('1970-01-01', '13:01') })]).judge()).stops).toHaveLength(1);
      expect((await shared([busy({ start_time: at('1970-01-01', '13:59') })]).judge()).stops).toHaveLength(1);
    });

    it('names each school once, in order, and stops for no other teacher', async () => {
      const there = busy({ travel_minutes: 15 });
      expect((await shared([there, busy({ travel_minutes: 30 }), busy({ school: 'Älvskolan', travel_minutes: 15 })]).judge()).stops).toEqual([
        { kind: 'OTHER_SCHOOL', resource: 'TEACHER', schools: ['Norraskolan', 'Älvskolan'] },
      ]);
      expect((await shared([busy({ teacher_id: 'teacher-9', travel_minutes: 15 })]).judge()).stops).toEqual([]);
    });

    it('asks the other schools about the day the lesson goes to', async () => {
      const world = shared([]);
      await world.judge();
      expect(world.tx.$queryRaw.mock.calls[1]![0].values).toEqual([['2027-03-25']]);
    });

    const loan = (over: Record<string, unknown>) => ({
      id: 'loan-1',
      status: 'APPROVED',
      ownerSchoolId: 'school-1',
      borrowerSchoolId: 'school-2',
      roomId: 'room-1',
      localRoomId: null,
      dayOfWeek: 4,
      startTime: at('1970-01-01', '13:30'),
      endTime: at('1970-01-01', '15:00'),
      startDate: at('2027-01-01', '00:00'),
      endDate: at('2027-06-01', '00:00'),
      ...over,
    });

    it('stops a room that is lent out then', async () => {
      const world = shared([]);
      world.tx.roomLoan!.findMany!.mockResolvedValue([loan({})]);
      expect((await world.judge()).stops).toEqual([{ kind: 'OTHER_SCHOOL', resource: 'ROOM', schools: ['Norraskolan'] }]);
    });

    it('stops a borrowed room outside its window', async () => {
      const world = shared([]);
      world.tx.roomLoan!.findMany!.mockResolvedValue([loan({ ownerSchoolId: 'school-2', borrowerSchoolId: 'school-1', roomId: 'theirs', localRoomId: 'room-1' })]);
      expect((await world.judge()).stops).toEqual([{ kind: 'OTHER_SCHOOL', resource: 'ROOM', schools: [] }]);
    });

    it('reads no teacher’s times for a school alone with no loan', async () => {
      const { judge, tx } = setup();
      await judge();
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    });
  });
});

describe('readMovingLesson', () => {
  it('reads the lesson with what decides whether it may be moved, counting only the requests still waiting', async () => {
    const tx = createTxMock();
    tx.calendarLesson!.findUnique!.mockResolvedValue({
      id: 'lesson-1',
      schoolId: 'school-1',
      status: 'SCHEDULED',
      date: at('2027-03-23', '00:00'),
      startsAt: at('2027-03-23', '09:00'),
      endsAt: at('2027-03-23', '10:00'),
      roomId: null,
      subjectId: 'subject-1',
      studentGroupId: 'class-1',
      movedFromStartsAt: at('2027-03-22', '09:00'),
      movedFromEndsAt: at('2027-03-22', '10:00'),
      school: { timezone: 'Europe/Stockholm' },
      studentGroup: { academicYearId: 'year-1', academicYear: { startDate: at('2026-08-18', '00:00'), endDate: at('2027-06-10', '00:00') } },
      teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }],
      extraGroups: [{ studentGroupId: 'class-2' }],
      participants: [{ studentId: 'pupil-1' }],
      movesFrom: [{ studentId: 'pupil-2' }],
      movesTo: [{ studentId: 'pupil-3' }],
      activityLinks: [],
    });
    tx.coverRequestLesson!.count!.mockResolvedValue(2);
    expect(await readMovingLesson(tx as never, 'lesson-1', NOW)).toEqual(
      lesson({
        roomId: null,
        movedFrom: { startsAt: at('2027-03-22', '09:00'), endsAt: at('2027-03-22', '10:00') },
        extraGroupIds: ['class-2'],
        participantIds: ['pupil-1'],
        pupilMoves: 2,
        openCoverRequests: 2,
        added: false,
      }),
    );
    expect(tx.coverRequestLesson!.count).toHaveBeenCalledWith({ where: { calendarLessonId: 'lesson-1', open: true, request: { status: 'OPEN', expiresAt: { gt: NOW } } } });

    // A lesson added for its date (G6) is read as added: it never stood in the published schedule.
    const stored = await tx.calendarLesson!.findUnique!.mock.results[0]!.value;
    tx.calendarLesson!.findUnique!.mockResolvedValue({ ...stored, addedAt: at('2027-03-01', '08:00') });
    expect(await readMovingLesson(tx as never, 'lesson-1', NOW)).toMatchObject({ added: true });
  });

  it('is null for a lesson that is not there', async () => {
    const tx = createTxMock();
    tx.calendarLesson!.findUnique!.mockResolvedValue(null);
    expect(await readMovingLesson(tx as never, 'gone', NOW)).toBeNull();
  });
});
