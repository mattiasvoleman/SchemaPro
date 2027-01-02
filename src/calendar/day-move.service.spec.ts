import { BadRequestException, ConflictException, Logger, NotFoundException, type HttpException } from '@nestjs/common';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { lessonState } from '../class-teacher/class-teacher-engine';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { notActivated, rostersOfYear } from '../year-rollover/projected-rosters';
import type { CalendarLessonsService } from './calendar-lessons.service';
import { judgeDayMove, readMovingLesson, type DayMoveVerdict, type MovingLesson } from './day-move-rules';
import { DayMoveService } from './day-move.service';
import type { DayMoveDto } from './dto/day-move.dto';
import type { MasterLessonsService } from './master-lessons.service';

jest.mock('../class-teacher/class-teacher-engine', () => ({ lessonState: jest.fn() }));
jest.mock('../year-rollover/projected-rosters', () => ({ ...jest.requireActual<object>('../year-rollover/projected-rosters'), rostersOfYear: jest.fn().mockResolvedValue({ kind: 'CURRENT' }) }));
jest.mock('./day-move-rules', () => ({ ...jest.requireActual<object>('./day-move-rules'), judgeDayMove: jest.fn(), readMovingLesson: jest.fn() }));

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const at = (date: string, utc: string): Date => new Date(`${date}T${utc}:00.000Z`);

// Tuesday 24 March 2099, 10:00 to 11:00 on the school's clock (CET); the move is to Thursday 26 at 14:00.
const standing = (over: Partial<MovingLesson> = {}): MovingLesson => ({
  id: 'lesson-1',
  schoolId: SCHOOL,
  academicYearId: 'year-1',
  subjectId: 'subject-1',
  studentGroupId: 'class-1',
  status: 'SCHEDULED',
  date: '2099-03-24',
  startsAt: at('2099-03-24', '09:00'),
  endsAt: at('2099-03-24', '10:00'),
  roomId: 'room-1',
  movedFrom: null,
  timezone: 'Europe/Stockholm',
  year: { startDate: '2098-08-18', endDate: '2099-06-10' },
  teachers: [{ teacherId: 'teacher-1', role: 'LEAD' }, { teacherId: 'teacher-2', role: 'SUBSTITUTE' }],
  extraGroupIds: [],
  participantIds: [],
  pupilMoves: 0,
  openCoverRequests: 0,
  activityLesson: false,
  ...over,
});

const to = { date: '2099-03-26', startTime: '14:00', endTime: '15:00', roomId: 'room-2' };
const clear: DayMoveVerdict = { stops: [], rules: [], notices: [] };

/** The row as the write reads it, behind its locks. */
const row = {
  id: 'lesson-1',
  status: 'SCHEDULED',
  note: null,
  date: at('2099-03-24', '00:00'),
  startsAt: at('2099-03-24', '09:00'),
  endsAt: at('2099-03-24', '10:00'),
  roomId: 'room-1',
  movedFromDate: null,
  movedFromStartsAt: null,
  movedFromEndsAt: null,
  movedFromRoomId: null,
  subjectId: 'subject-1',
  studentGroupId: 'class-1',
  subject: { name: 'Matematik' },
  teachers: [{ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }],
  extraGroups: [],
  participants: [],
};

function setup(over: { lesson?: MovingLesson | null; verdict?: DayMoveVerdict; version?: string } = {}) {
  const tx: TxMock = createTxMock();
  const prisma = createPrismaMock(tx);
  const order: string[] = [];
  tx.$queryRaw.mockImplementation(async () => {
    order.push('publication');
    return [{ mode: 'DIRECT' }];
  });
  tx.$executeRaw.mockImplementation(async (query: { strings: string[] }) => {
    const text = query.strings.join('?');
    order.push(text.includes('FOR UPDATE') ? 'lesson' : text.includes('cover-teacher') ? 'teachers' : 'day');
    return 0;
  });
  jest.mocked(readMovingLesson).mockImplementation(async () => {
    order.push('read');
    return over.lesson === undefined ? standing() : over.lesson;
  });
  jest.mocked(lessonState).mockResolvedValue({ version: over.version ?? 'v1', snapshot: {} });
  jest.mocked(judgeDayMove).mockImplementation(async () => {
    order.push('judge');
    return over.verdict ?? clear;
  });
  tx.room!.findUnique!.mockResolvedValue({ id: 'room-2' });
  tx.academicYear!.findUnique!.mockResolvedValue({ gradeNumbering: 'NIOARIG' });
  tx.calendarLesson!.findUniqueOrThrow!.mockResolvedValue(row);
  const dated = {
    moveIn: jest.fn().mockResolvedValue(undefined),
    // The write's own is the day operations'; the judge is asked after it has answered.
    reinstate: jest.fn(async (id: string, _user: unknown) => ({ id, status: 'SCHEDULED', note: null })),
  };
  const notifications = { recipientsForLessons: jest.fn().mockResolvedValue(['pupil-1', 'guardian-1']), notifyUsers: jest.fn().mockResolvedValue(3), childrenToName: jest.fn().mockResolvedValue(new Map()) };
  const realtime = { notifyCoverBoardChanged: jest.fn(), notifyLessonChanged: jest.fn().mockResolvedValue(undefined) };
  const service = new DayMoveService(
    prisma as unknown as PrismaService,
    {} as MasterLessonsService,
    dated as unknown as CalendarLessonsService,
    notifications as unknown as NotificationsService,
    realtime as unknown as RealtimeService,
  );
  const user = testUser({ schoolId: SCHOOL });
  const preview = (dto: Partial<typeof to> = {}) => service.preview('lesson-1', { ...to, ...dto }, user);
  const move = (dto: Partial<DayMoveDto> = {}) => service.move('lesson-1', { ...to, version: 'v1', ...dto }, user);
  const standingOf = (date: string) => service.standing(date, user);
  return { tx, order, dated, notifications, realtime, preview, move, standing: standingOf, service, user };
}

const codeOf = async (promise: Promise<unknown>): Promise<{ status: number; code?: string; params?: unknown }> => {
  const error = (await promise.then(
    () => {
      throw new Error('was not refused');
    },
    (refusal: unknown) => refusal,
  )) as HttpException;
  const body = error.getResponse() as { code?: string; params?: unknown };
  return { status: error.getStatus(), code: body.code, ...(body.params === undefined ? {} : { params: body.params }) };
};

beforeEach(() => jest.clearAllMocks());

describe('DayMoveService.preview', () => {
  it('answers what stands against the new time, with the version the write answers for, and writes and locks nothing', async () => {
    const verdict: DayMoveVerdict = { stops: [{ kind: 'ROOM' }], rules: ['LUNCH'], notices: ['BECOMES_OPEN'] };
    const world = setup({ verdict });
    await expect(world.preview()).resolves.toEqual({ version: 'v1', ...verdict });
    expect(world.tx.$executeRaw).not.toHaveBeenCalled();
    expect(world.dated.moveIn).not.toHaveBeenCalled();
    expect(world.notifications.notifyUsers).not.toHaveBeenCalled();
  });

  it('is 404 for a lesson that is not there, or not the school’s', async () => {
    const world = setup({ lesson: null });
    await expect(world.preview()).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a room the school does not have', async () => {
    const world = setup();
    world.tx.room!.findUnique!.mockResolvedValue(null);
    await expect(codeOf(world.preview())).resolves.toEqual({ status: 400, code: 'ROOM_NOT_FOUND' });
  });

  it('asks no room of the database for a move to no room', async () => {
    const world = setup();
    await world.preview({ roomId: null as unknown as string });
    expect(world.tx.room!.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['a cancelled lesson', { status: 'CANCELLED' }, {}, 409, 'DAY_MOVE_NOT_SCHEDULED', { status: 'CANCELLED' }],
    ['an end before the start', {}, { endTime: '13:00' }, 400, 'DAY_MOVE_END_BEFORE_START', undefined],
    ['a lesson that has begun', { date: '2020-03-24', startsAt: at('2020-03-24', '09:00'), endsAt: at('2020-03-24', '10:00') }, {}, 409, 'DAY_MOVE_STARTED', undefined],
    ['a Saturday', {}, { date: '2099-03-28' }, 400, 'DAY_MOVE_NOT_A_SCHOOL_DAY', undefined],
    ['another week', {}, { date: '2099-03-31' }, 400, 'DAY_MOVE_OTHER_WEEK', undefined],
    ['a day outside the läsår', { year: { startDate: '2098-08-18', endDate: '2099-03-25' } }, {}, 400, 'DAY_MOVE_OUTSIDE_YEAR', undefined],
    ['the day and time it has', {}, { date: '2099-03-24', startTime: '10:00', endTime: '11:00' }, 400, 'DAY_MOVE_NOTHING_CHANGES', undefined],
    ['a pupil moved for the day', { pupilMoves: 1 }, {}, 409, 'DAY_MOVE_PUPIL_MOVED', undefined],
    ['a waiting cover request', { openCoverRequests: 1 }, {}, 409, 'DAY_MOVE_COVER_REQUEST', undefined],
    ['the lesson of an activity', { activityLesson: true }, {}, 409, 'DAY_MOVE_ACTIVITY', undefined],
  ] as const)('refuses %s before any clash is looked for', async (_what, lesson, dto, status, code, params) => {
    const world = setup({ lesson: standing(lesson as Partial<MovingLesson>) });
    await expect(codeOf(world.preview(dto))).resolves.toEqual({ status, code, ...(params ? { params } : {}) });
    expect(judgeDayMove).not.toHaveBeenCalled();
  });
});

describe('Ångra says where its move put the lesson', () => {
  // Where the lesson of `standing()` stands, on the school's clock.
  const here = { date: '2099-03-24', startTime: '10:00', endTime: '11:00', roomId: 'room-1' };

  it('goes on when the lesson still stands there', async () => {
    const world = setup();
    await expect(world.preview({ from: here } as never)).resolves.toMatchObject({ version: 'v1' });
    await expect(world.move({ from: here })).resolves.toMatchObject({ id: 'lesson-1' });
  });

  it.each([
    ['day', { date: '2099-03-25' }],
    ['start', { startTime: '10:05' }],
    ['end', { endTime: '11:05' }],
    ['room', { roomId: 'room-2' }],
    ['room that is none', { roomId: null }],
  ])('writes nothing when the %s has changed since', async (_what, changed) => {
    const world = setup();
    const from = { ...here, ...changed } as typeof here;
    await expect(codeOf(world.preview({ from } as never))).resolves.toEqual({ status: 409, code: 'DAY_MOVE_MOVED_SINCE' });
    await expect(codeOf(world.move({ from }))).resolves.toEqual({ status: 409, code: 'DAY_MOVE_MOVED_SINCE' });
    expect(world.dated.moveIn).not.toHaveBeenCalled();
    expect(world.notifications.notifyUsers).not.toHaveBeenCalled();
  });
});

describe('DayMoveService.move', () => {
  it('takes the publication lock, the lesson, its teachers and the day it goes to, and judges only behind them', async () => {
    const world = setup();
    await world.move();
    expect(world.order).toEqual(['publication', 'read', 'teachers', 'lesson', 'day', 'read', 'judge']);
  });

  it('writes the move with the day operations’ own write, which keeps where the lesson stood', async () => {
    const world = setup();
    await expect(world.move()).resolves.toEqual({ id: 'lesson-1', status: 'SCHEDULED', note: null });
    expect(world.dated.moveIn).toHaveBeenCalledWith(world.tx, row, {
      date: '2099-03-26',
      startsAt: at('2099-03-26', '13:00'),
      endsAt: at('2099-03-26', '14:00'),
      roomId: 'room-2',
    });
  });

  it('tells the class, the guardians and every teacher on the lesson the new time, once each', async () => {
    const world = setup();
    world.notifications.recipientsForLessons.mockResolvedValue(['pupil-1', 'guardian-1', 'teacher-1']);
    await world.move();
    expect(world.notifications.notifyUsers).toHaveBeenCalledWith(world.tx, {
      schoolId: SCHOOL,
      userIds: ['pupil-1', 'guardian-1', 'teacher-1', 'teacher-2'],
      children: new Map(),
      type: 'SCHEDULE_CHANGED',
      meta: { subjectName: 'Matematik', startsAt: '2099-03-26T13:00:00.000Z', fromStartsAt: '2099-03-24T09:00:00.000Z' },
    });
  });

  it('does not tell the teacher who moves their own lesson', async () => {
    const world = setup();
    world.user.userId = 'teacher-1';
    await world.move();
    expect(world.notifications.notifyUsers).toHaveBeenCalledWith(world.tx, expect.objectContaining({ userIds: ['pupil-1', 'guardian-1', 'teacher-2'] }));
  });

  it('says the board changed for both days, earliest first, and sends the lesson to the apps', async () => {
    const world = setup({ lesson: standing({ date: '2099-03-27', startsAt: at('2099-03-27', '09:00'), endsAt: at('2099-03-27', '10:00') }) });
    await world.move();
    await new Promise((resolve) => setImmediate(resolve));
    expect(world.realtime.notifyCoverBoardChanged).toHaveBeenCalledWith(SCHOOL, '2099-03-26', '2099-03-27');
    expect(world.realtime.notifyLessonChanged).toHaveBeenCalledWith(world.tx, 'lesson-1');
  });

  it('is done although the broadcasts fail', async () => {
    const world = setup();
    world.realtime.notifyCoverBoardChanged.mockImplementation(() => {
      throw new Error('no channel');
    });
    world.realtime.notifyLessonChanged.mockRejectedValue(new Error('no channel'));
    await expect(world.move()).resolves.toMatchObject({ id: 'lesson-1' });
    await new Promise((resolve) => setImmediate(resolve));
  });

  const untouched = (world: ReturnType<typeof setup>) => {
    expect(world.dated.moveIn).not.toHaveBeenCalled();
    expect(world.notifications.notifyUsers).not.toHaveBeenCalled();
    expect(world.realtime.notifyCoverBoardChanged).not.toHaveBeenCalled();
    expect(world.realtime.notifyLessonChanged).not.toHaveBeenCalled();
  };

  it('refuses a lesson that has changed since the preview', async () => {
    const world = setup({ version: 'v2' });
    await expect(codeOf(world.move())).resolves.toEqual({ status: 409, code: 'DAY_MOVE_CHANGED' });
    untouched(world);
  });

  it('refuses what stops, also with every rule accepted', async () => {
    const world = setup({ verdict: { stops: [{ kind: 'TEACHER' }], rules: ['FRAME'], notices: [] } });
    await expect(codeOf(world.move({ accept: ['FRAME', 'LUNCH'] }))).resolves.toEqual({ status: 409, code: 'DAY_MOVE_TIME_TAKEN' });
    untouched(world);
  });

  it.each([
    [undefined, 'FRAME,LUNCH'],
    [['FRAME'] as const, 'LUNCH'],
    [['LUNCH'] as const, 'FRAME'],
  ])('refuses a broken rule that is not accepted (accepted: %s), naming what is missing', async (accept, missing) => {
    const world = setup({ verdict: { stops: [], rules: ['FRAME', 'LUNCH'], notices: [] } });
    await expect(codeOf(world.move(accept ? { accept: [...accept] } : {}))).resolves.toEqual({ status: 409, code: 'DAY_MOVE_RULES', params: { rules: missing } });
    untouched(world);
  });

  it('moves when every broken rule is accepted', async () => {
    const world = setup({ verdict: { stops: [], rules: ['FRAME', 'LUNCH'], notices: ['LEAVES_ABSENCE'] } });
    await world.move({ accept: ['LUNCH', 'FRAME'] });
    expect(world.dated.moveIn).toHaveBeenCalledTimes(1);
  });

  it('refuses again behind the locks what has become refused since the preview', async () => {
    const world = setup({ lesson: standing({ openCoverRequests: 1 }) });
    await expect(codeOf(world.move())).resolves.toEqual({ status: 409, code: 'DAY_MOVE_COVER_REQUEST' });
    untouched(world);
  });

  it('is 404 for a lesson that is not there, having locked nobody’s teachers', async () => {
    const world = setup({ lesson: null });
    await expect(world.move()).rejects.toBeInstanceOf(NotFoundException);
    expect(world.order).toEqual(['publication', 'read', 'lesson', 'read']);
  });

  it('refuses when the version cannot be read', async () => {
    const world = setup();
    jest.mocked(lessonState).mockResolvedValue(null);
    await expect(world.move()).rejects.toBeInstanceOf(ConflictException);
    untouched(world);
  });
});

describe('DayMoveService.standing', () => {
  const moved = (id: string) => ({ id });
  const dayRow = (id: string) => ({ id });
  const rows = (world: ReturnType<typeof setup>, ids: string[]) =>
    world.tx.calendarLesson!.findMany!.mockResolvedValueOnce(ids.map(moved)).mockResolvedValueOnce(['lesson-1', 'lesson-2', 'other'].map(dayRow));
  const read = () => jest.mocked(readMovingLesson).mockImplementation(async (_tx, id) => standing({ id, movedFrom: { startsAt: at('2099-03-23', '09:00'), endsAt: at('2099-03-23', '10:00') } }));

  it('does not list a moved lesson whose teacher is only absent: nothing stands against where it is', async () => {
    const world = setup();
    rows(world, ['lesson-1']);
    read();
    jest.mocked(judgeDayMove).mockResolvedValue({ stops: [], rules: [], notices: ['BECOMES_OPEN'] });

    await expect(world.standing('2099-03-24')).resolves.toEqual([]);
  });

  it('asks the judge of a move about the place each moved lesson has, on the school’s clock, and answers only what something stands against', async () => {
    const world = setup();
    rows(world, ['lesson-1', 'lesson-2']);
    read();
    jest.mocked(judgeDayMove).mockResolvedValueOnce(clear).mockResolvedValueOnce({ stops: [{ kind: 'ROOM' }], rules: ['LUNCH'], notices: ['BECOMES_OPEN'] });

    await expect(world.standing('2099-03-24')).resolves.toEqual([{ lessonId: 'lesson-2', stops: [{ kind: 'ROOM' }] }]);

    expect(world.tx.calendarLesson!.findMany!.mock.calls[0]![0]).toMatchObject({ where: { schoolId: SCHOOL, date: at('2099-03-24', '00:00'), status: 'SCHEDULED', OR: [{ movedFromDate: { not: null } }, { addedAt: { not: null } }] } });
    expect(world.tx.calendarLesson!.findMany!.mock.calls[0]![0].where.startsAt.gt).toBeInstanceOf(Date);
    expect(jest.mocked(judgeDayMove).mock.calls[0]![3]).toEqual({ date: '2099-03-24', startTime: '10:00', endTime: '11:00', roomId: 'room-1' });
    expect(world.tx.$executeRaw).not.toHaveBeenCalled();
    expect(world.dated.moveIn).not.toHaveBeenCalled();
  });

  it('holds every one of them against the date’s other lessons, read once, and reads each year’s pupils once', async () => {
    const world = setup();
    rows(world, ['lesson-1', 'lesson-2']);
    read();

    await world.standing('2099-03-24');

    const reads = jest.mocked(judgeDayMove).mock.calls.map((call) => call[4]!);
    await expect(reads[1]!.lessonsOfDate('2099-03-24', 'lesson-2')).resolves.toEqual([dayRow('lesson-1'), dayRow('other')]);
    expect(reads[0]).toBe(reads[1]);
    expect(world.tx.calendarLesson!.findMany).toHaveBeenCalledTimes(2);
    expect(world.tx.academicYear!.findUnique).toHaveBeenCalledTimes(1);
  });

  it('reads nothing more of a day that has no moved lesson', async () => {
    const world = setup();
    world.tx.calendarLesson!.findMany!.mockResolvedValue([]);

    await expect(world.standing('2099-03-24')).resolves.toEqual([]);

    expect(world.tx.calendarLesson!.findMany).toHaveBeenCalledTimes(1);
    expect(judgeDayMove).not.toHaveBeenCalled();
  });
});

// *Återinsätt* asks the same judge about a lesson where it stands: before the write, and after it has committed, in a transaction of the question's own.
describe('DayMoveService.standingStops and reinstate', () => {
  const now = Date.now();
  const lessons: Record<string, MovingLesson | null> = {
    'lesson-1': standing(),
    'lesson-2': standing({ id: 'lesson-2', academicYearId: 'year-2', status: 'CANCELLED', date: '2099-03-26' }),
    // Begun and not ended: it can still be reinstated, so it is still asked about.
    going: standing({ id: 'going', startsAt: new Date(now - 600_000), endsAt: new Date(now + 600_000) }),
    ended: standing({ id: 'ended', startsAt: new Date(now - 7_200_000), endsAt: new Date(now - 3_600_000) }),
    elsewhere: standing({ id: 'elsewhere', schoolId: '44444444-4444-4444-8444-444444444444' }),
    gone: null,
  };
  const asked = () => jest.mocked(readMovingLesson).mockImplementation(async (_tx, id) => lessons[id]!);
  const judged = () => jest.mocked(judgeDayMove).mock.calls.map((call) => call[2].id);

  it('answers the lessons something stands against, with their status, and asks about none that has ended, is another school’s or is gone', async () => {
    const world = setup();
    asked();
    jest.mocked(judgeDayMove).mockImplementation(async (_tx, _context, lesson) => (lesson.id === 'lesson-1' ? clear : { stops: [{ kind: 'ROOM' }], rules: ['FRAME'], notices: ['BECOMES_OPEN'] }));

    await expect(world.service.standingStops(['lesson-1', 'lesson-2', 'going', 'ended', 'elsewhere', 'gone'], world.user)).resolves.toEqual([
      { lessonId: 'lesson-2', status: 'CANCELLED', stops: [{ kind: 'ROOM' }], open: true },
      { lessonId: 'going', status: 'SCHEDULED', stops: [{ kind: 'ROOM' }], open: true },
    ]);

    expect(judged()).toEqual(['lesson-1', 'lesson-2', 'going']);
    expect(jest.mocked(judgeDayMove).mock.calls[0]![3]).toEqual({ date: '2099-03-24', startTime: '10:00', endTime: '11:00', roomId: 'room-1' });
    expect(world.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('reads each date’s lessons once and each year’s pupils once, and leaves the lesson asked about out of its own date', async () => {
    const world = setup();
    asked();
    world.tx.calendarLesson!.findMany!.mockResolvedValue([{ id: 'lesson-1' }, { id: 'other' }]);

    await world.service.standingStops(['lesson-1', 'lesson-2'], world.user);

    const reads = jest.mocked(judgeDayMove).mock.calls[0]![4]!;
    await expect(reads.lessonsOfDate('2099-03-24', 'lesson-1')).resolves.toEqual([{ id: 'other' }]);
    await expect(reads.lessonsOfDate('2099-03-24', 'lesson-2')).resolves.toEqual([{ id: 'lesson-1' }, { id: 'other' }]);
    await reads.lessonsOfDate('2099-03-26', 'lesson-2');
    expect(world.tx.calendarLesson!.findMany!.mock.calls.map((call) => call[0].where)).toEqual([
      { schoolId: SCHOOL, date: at('2099-03-24', '00:00'), status: { in: ['SCHEDULED', 'COMPLETED'] } },
      { schoolId: SCHOOL, date: at('2099-03-26', '00:00'), status: { in: ['SCHEDULED', 'COMPLETED'] } },
    ]);
    expect(world.tx.academicYear!.findUnique!.mock.calls.map((call) => call[0].where.id)).toEqual(['year-1', 'year-2']);
  });

  it('answers a lesson whose teacher is absent then as open, and one with nothing else against it only when asked for them', async () => {
    const world = setup();
    asked();
    jest.mocked(judgeDayMove).mockImplementation(async (_tx, _context, lesson) =>
      lesson.id === 'lesson-1' ? { stops: [], rules: [], notices: ['BECOMES_OPEN'] } : { stops: [{ kind: 'ROOM' }], rules: [], notices: ['LEAVES_ABSENCE', 'SUPERVISION'] },
    );
    const roomTaken = { lessonId: 'lesson-2', status: 'CANCELLED', stops: [{ kind: 'ROOM' }] };

    await expect(world.service.standingStops(['lesson-1', 'lesson-2'], world.user, true)).resolves.toStrictEqual([{ lessonId: 'lesson-1', status: 'SCHEDULED', stops: [], open: true }, roomTaken]);
    await expect(world.service.standingStops(['lesson-1', 'lesson-2'], world.user)).resolves.toStrictEqual([roomTaken]);
  });

  it('says no changeover and no rule for the year of a lesson that was never moved, and both of one that was', async () => {
    const world = setup();
    jest.mocked(readMovingLesson).mockImplementation(async (_tx, id) => standing({ id, movedFrom: id === 'moved' ? { startsAt: at('2099-03-23', '09:00'), endsAt: at('2099-03-23', '10:00') } : null }));
    jest.mocked(judgeDayMove).mockResolvedValue({ stops: [{ kind: 'CHANGEOVER' }, { kind: 'GRADE_RULE' }, { kind: 'AVAILABILITY' }], rules: [], notices: [] });

    await expect(world.service.standingStops(['still', 'moved'], world.user)).resolves.toEqual([
      { lessonId: 'still', status: 'SCHEDULED', stops: [{ kind: 'AVAILABILITY' }] },
      { lessonId: 'moved', status: 'SCHEDULED', stops: [{ kind: 'CHANGEOVER' }, { kind: 'GRADE_RULE' }, { kind: 'AVAILABILITY' }] },
    ]);
    jest.mocked(judgeDayMove).mockResolvedValue({ stops: [{ kind: 'CHANGEOVER' }, { kind: 'GRADE_RULE' }], rules: [], notices: [] });
    await expect(world.service.standingStops(['still'], world.user)).resolves.toEqual([]);
  });

  it('reinstates through the day operations’ write, and asks the judge of that one lesson after it', async () => {
    const world = setup();
    asked();
    jest.mocked(judgeDayMove).mockResolvedValueOnce({ stops: [{ kind: 'TEACHER' }], rules: [], notices: [] }).mockResolvedValueOnce(clear);

    await expect(world.service.reinstate('lesson-1', world.user)).resolves.toMatchObject({ id: 'lesson-1', stops: [{ kind: 'TEACHER' }] });
    expect(world.dated.reinstate).toHaveBeenCalledWith('lesson-1', world.user);
    expect(world.dated.reinstate.mock.invocationCallOrder[0]!).toBeLessThan(jest.mocked(judgeDayMove).mock.invocationCallOrder[0]!);
    await expect(world.service.reinstate('lesson-1', world.user)).resolves.toMatchObject({ stops: [] });
    expect(judged()).toEqual(['lesson-1', 'lesson-1']);
  });

  it.each([
    ['a year whose class lists cannot be counted yet', () => notActivated('2101/2102', '2100/2101'), 'ConflictException'],
    ['another refusal', () => new ConflictException({ message: 'Something else.', code: 'SOMETHING_ELSE' }), 'ConflictException'],
    ['a statement that fails', () => new Error('canceling statement due to statement timeout'), 'Error'],
    ['a database error that quotes the statement', () => Object.assign(new Error("Invalid value 'a value from the statement'"), { code: 'P2010' }), 'P2010'],
  ] as const)('reinstates and says nothing when the question fails: %s', async (_, failure, tag) => {
    const world = setup();
    asked();
    jest.mocked(rostersOfYear).mockRejectedValueOnce(failure());
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await expect(world.service.reinstate('lesson-1', world.user)).resolves.toEqual({ id: 'lesson-1', status: 'SCHEDULED', note: null });
    // The code or the name, never the text.
    expect(warn.mock.calls).toEqual([[`What a reinstated lesson meets could not be asked [lesson=lesson-1, error=${tag}]`]]);
    warn.mockRestore();
  });

  it('asks nothing when the reinstatement itself is refused', async () => {
    const world = setup();
    asked();
    world.dated.reinstate.mockRejectedValueOnce(new BadRequestException('Only cancelled lessons can be reinstated.'));

    await expect(world.service.reinstate('lesson-1', world.user)).rejects.toThrow(BadRequestException);
    expect(judged()).toEqual([]);
  });
});
