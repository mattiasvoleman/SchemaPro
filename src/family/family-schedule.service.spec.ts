import { BadRequestException, NotFoundException } from '@nestjs/common';
import { createPrismaMock, createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import {
  FamilyScheduleService,
  WEEK_OUT_OF_RANGE,
  isRealDay,
  isoWeekLabel,
  schoolClock,
} from './family-schedule.service';
import { STUDENT_NOT_FOUND } from '../common/problems';

const CHILD = '55555555-5555-4555-8555-555555555555';
const HOME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SIBLING_GROUP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
/** 08:00 Stockholm on a date in October 2026 before the 25th is 06:00Z. */
const at = (date: string, utc: string) => new Date(`${date}T${utc}:00.000Z`);

interface LessonRow {
  id: string;
  date: Date;
  startsAt: Date;
  endsAt: Date;
  status: string;
  subjectId: string;
  studentGroupId: string;
  subject: { name: string; color: string | null };
  room: { name: string } | null;
  extraGroups: { studentGroupId: string }[];
  participants: { studentId: string }[];
  note?: string;
  cancelCause?: string;
  teachers?: unknown;
}

const lesson = (id: string, date: string, overrides: Partial<LessonRow> = {}): LessonRow => ({
  id,
  date: day(date),
  startsAt: at(date, '06:00'),
  endsAt: at(date, '06:45'),
  status: 'SCHEDULED',
  subjectId: 'subject-ma',
  studentGroupId: HOME,
  subject: { name: 'Matematik', color: '#123456' },
  room: { name: 'B204' },
  extraGroups: [],
  participants: [],
  ...overrides,
});

describe('FamilyScheduleService', () => {
  let tx: TxMock;
  let prisma: ReturnType<typeof createPrismaMock>;
  let service: FamilyScheduleService;
  let staffRows: Array<{ lesson_id: string; substitute: boolean; labels: string[] | null }>;
  let staffCalls: unknown[][];
  let today: string | null;
  let plannedRows: Array<{ kind: 'START' | 'MOVE'; day: Date; class_name: string; current_class_name: string | null }>;
  const guardian = testUser({ role: 'GUARDIAN' as never });

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new FamilyScheduleService(prisma as unknown as PrismaService);
    staffRows = [];
    staffCalls = [];
    plannedRows = [];
    today = '2026-10-14';
    tx.user.findFirst.mockResolvedValue({ id: CHILD, firstName: 'Ella', studentGroupId: HOME });
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    tx.academicYear.findFirst.mockResolvedValue({ startDate: day('2026-08-17'), endDate: day('2027-06-11') });
    tx.studentGroupMember.findMany.mockResolvedValue([{ studentGroupId: TG }]);
    tx.studentEnrollment.findMany.mockResolvedValue([{ validFrom: day('2026-08-17'), validTo: null }]);
    tx.calendarLunch.findMany.mockResolvedValue([]);
    tx.calendarRast.findMany.mockResolvedValue([]);
    tx.$queryRaw = jest.fn((first: unknown, ...rest: unknown[]) => {
      if (Array.isArray(first)) return Promise.resolve(today === null ? [] : [{ today }]);
      if ((first as { strings?: string[] }).strings?.[0]?.includes('family_planned_class_changes')) return Promise.resolve(plannedRows);
      staffCalls.push([first, ...rest]);
      return Promise.resolve(staffRows);
    });
  });

  const run = (week?: string) => service.week({ studentId: CHILD, ...(week ? { week } : {}) }, guardian);

  it('answers the week of the school today by default, in one transaction under the caller', async () => {
    const result = await run();
    expect(result.week).toEqual({ from: '2026-10-12', to: '2026-10-18', isoWeek: '2026-W42' });
    expect(result.student).toEqual({ id: CHILD, firstName: 'Ella' });
    expect(result.timezone).toBe('Europe/Stockholm');
    expect(prisma.withRls).toHaveBeenCalledTimes(1);
    expect(prisma.withRls.mock.calls[0][0]).toBe(guardian);
    expect(tx.user.findFirst).toHaveBeenCalledWith({
      where: { id: CHILD, role: 'STUDENT', isActive: true },
      select: {
        id: true,
        firstName: true,
        studentGroupId: true,
        studentGroup: { select: { name: true, academicYear: { select: { isActive: true, startDate: true } } } },
      },
    });
  });

  it('names the class of next year’s intake with its first day, until that day has come or the läsår is active', async () => {
    const childOf = (isActive: boolean, startDate: string) =>
      tx.user.findFirst.mockResolvedValue({
        id: CHILD,
        firstName: 'Ella',
        studentGroupId: HOME,
        studentGroup: { name: '7A', academicYear: { isActive, startDate: day(startDate) } },
      });
    childOf(false, '2027-08-16');
    expect((await run()).upcomingClass).toEqual({ name: '7A', from: '2027-08-16' });
    childOf(true, '2026-08-17');
    expect((await run()).upcomingClass).toBeNull();
    // The first day has come and the läsår is not activated yet: nothing is to come.
    childOf(false, '2026-10-14');
    expect((await run()).upcomingClass).toBeNull();
  });

  it('falls back to the school clock when the database names no day', async () => {
    // The fallback reads the process clock, so the clock is pinned to the
    // day the other cases name: on the real clock the week asked for drifts
    // out of range a week after it was written.
    jest.useFakeTimers({ now: new Date('2026-10-14T10:00:00.000Z') });
    try {
      today = null;
      const result = await run('2026-10-13');
      expect(result.week.from).toBe('2026-10-12');
      expect(result.today).toBe('2026-10-14');
    } finally {
      jest.useRealTimers();
    }
  });

  it('answers one identical 404 for any pupil the caller cannot see', async () => {
    tx.user.findFirst.mockResolvedValue(null);
    const error = await run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toEqual({ message: 'Eleven finns inte.', code: STUDENT_NOT_FOUND });
    expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
  });

  it('answers last week on a Sunday, whose own Sunday is exactly seven days back', async () => {
    today = '2026-10-18';
    await expect(run('2026-10-05')).resolves.toMatchObject({ week: { to: '2026-10-11' } });
  });

  it('refuses a date that does not exist before reading anything', async () => {
    await expect(run('2026-02-30')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.withRls).not.toHaveBeenCalled();
  });

  it.each([
    ['a week that ended more than seven days ago', '2026-09-30'],
    ['a week after the active year', '2027-06-14'],
  ])('refuses %s with WEEK_OUT_OF_RANGE', async (_name, week) => {
    const error = await run(week).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toEqual({
      message: 'Veckan ligger utanför det som går att visa.',
      code: WEEK_OUT_OF_RANGE,
    });
    expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
  });

  it('names the school’s today and the first and last week that may be asked for', async () => {
    const result = await run('2026-10-13');
    expect(result.today).toBe('2026-10-14');
    expect(result.bounds).toEqual({ earliest: '2026-10-05', latest: '2027-06-07' });
    // A Monday today: today − 7 is itself a Monday, and its week is the first.
    today = '2026-10-12';
    expect((await run()).bounds.earliest).toBe('2026-10-05');
    // A Sunday today: today − 7 is the Sunday of the week before last.
    today = '2026-10-18';
    expect((await run()).bounds.earliest).toBe('2026-10-05');
    tx.academicYear.findFirst.mockResolvedValue(null);
    expect((await run()).bounds.latest).toBeNull();
  });

  it('answers today’s own week empty, not 400, when the school’s today is past the active year (the summer)', async () => {
    today = '2027-07-01';
    const result = await run();
    expect(result.week).toEqual({ from: '2027-06-28', to: '2027-07-04', isoWeek: '2027-W26' });
    expect(result.lessons).toEqual([]);
    expect(result.lunches).toEqual([]);
    expect(result.rasts).toEqual([]);
    // Nothing either side may be asked for: last week is past the year too.
    expect(result.bounds).toEqual({ earliest: '2027-06-28', latest: '2027-06-28' });
    // Nothing past the year is read: the viewer's rule, a week past the year has nothing published.
    expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
    expect(tx.calendarLunch.findMany).not.toHaveBeenCalled();
    // The same week asked by name answers the same; the week before or after does not.
    await expect(run('2027-06-30')).resolves.toMatchObject({ week: { from: '2027-06-28' }, lessons: [] });
    await expect(run('2027-06-21')).rejects.toBeInstanceOf(BadRequestException);
    await expect(run('2027-07-05')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('records the pupil’s week as SCHEDULE with the caller’s channel, once, after the week’s reads', async () => {
    const order: string[] = [];
    tx.calendarRast.findMany.mockImplementation(async () => {
      order.push('rasts');
      return [];
    });
    (tx.$executeRaw as jest.Mock).mockImplementation(async () => {
      order.push('log');
      return 1;
    });
    await service.week({ studentId: CHILD, week: '2026-10-13' }, { ...guardian, channel: 'APP' });
    expect(recordedReads(tx)).toEqual([{ kind: 'SCHEDULE', channel: 'APP', ids: [CHILD] }]);
    expect(order).toEqual(['rasts', 'log']);
  });

  it('records nothing for a pupil it cannot see, nor for the summer week past the year, which reads no lesson', async () => {
    tx.user.findFirst.mockResolvedValueOnce(null);
    await run().catch(() => undefined);
    today = '2027-07-01';
    await run();
    expect(recordedReads(tx)).toEqual([]);
  });

  it('lets the first week past the year step back to the year’s last week', async () => {
    today = '2027-06-14';
    const result = await run();
    expect(result.week.from).toBe('2027-06-14');
    expect(result.bounds).toEqual({ earliest: '2027-06-07', latest: '2027-06-14' });
    await expect(run('2027-06-07')).resolves.toMatchObject({ week: { from: '2027-06-07' } });
  });

  it('shows last week, and the year’s last week, and any week without an active year', async () => {
    await expect(run('2026-10-05')).resolves.toMatchObject({ week: { from: '2026-10-05' } });
    await expect(run('2027-06-07')).resolves.toMatchObject({ week: { from: '2027-06-07' } });
    tx.academicYear.findFirst.mockResolvedValue(null);
    await expect(run('2028-01-05')).resolves.toMatchObject({ week: { from: '2028-01-03' } });
  });

  it('asks for the union of the home class, the teaching groups and the child by name, never RESCHEDULED', async () => {
    await run('2026-10-13');
    const args = tx.calendarLesson.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      schoolId: guardian.schoolId,
      date: { gte: day('2026-10-12'), lte: day('2026-10-18') },
      status: { in: ['SCHEDULED', 'COMPLETED', 'CANCELLED'] },
      OR: [
        { studentGroupId: { in: [HOME, TG] } },
        { extraGroups: { some: { studentGroupId: { in: [HOME, TG] } } } },
        { participants: { some: { studentId: CHILD } } },
      ],
    });
    expect(args.select).not.toHaveProperty('note');
    expect(args.select).not.toHaveProperty('cancelCause');
    expect(args.select).not.toHaveProperty('teachers');
    // Only this child's own participant row is read.
    expect(args.select.participants).toEqual({ where: { studentId: CHILD }, select: { studentId: true } });
  });

  it('keeps this child’s lessons and drops a sibling’s that the guardian’s RLS also returns', async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      lesson('l-home', '2026-10-13'),
      lesson('l-tg', '2026-10-13', { studentGroupId: TG }),
      lesson('l-extra', '2026-10-13', { studentGroupId: OTHER, extraGroups: [{ studentGroupId: TG }] }),
      lesson('l-named', '2026-10-13', { studentGroupId: OTHER, participants: [{ studentId: CHILD }] }),
      lesson('l-sibling', '2026-10-13', { studentGroupId: SIBLING_GROUP }),
      lesson('l-sibling-extra', '2026-10-13', { studentGroupId: OTHER, extraGroups: [{ studentGroupId: SIBLING_GROUP }] }),
    ]);
    const result = await run('2026-10-13');
    expect(result.lessons.map((l) => l.id)).toEqual(['l-home', 'l-tg', 'l-extra', 'l-named']);
    expect(staffCalls).toHaveLength(1);
    expect(staffCalls[0][0]).toMatchObject({ values: [['l-home', 'l-tg', 'l-extra', 'l-named']] });
  });

  describe('a planned change of class', () => {
    const move = { kind: 'MOVE' as const, day: day('2026-11-02'), class_name: '7B', current_class_name: '7A' };

    it('is said to the family, the class and its first day, and is no key where there is none', async () => {
      expect(await run()).not.toHaveProperty('classChange');
      plannedRows = [move];
      await expect(run()).resolves.toMatchObject({ classChange: { kind: 'MOVE', date: '2026-11-02', className: '7B', currentClassName: '7A' } });
    });

    it('is said to the pupil about their own week, too', async () => {
      plannedRows = [move];
      const pupil = testUser({ role: 'STUDENT' as never, userId: CHILD });
      await expect(service.week({ studentId: CHILD }, pupil)).resolves.toMatchObject({ classChange: { className: '7B', currentClassName: '7A' } });
    });

    it('says nothing of a day that has come, which is the job’s', async () => {
      plannedRows = [{ ...move, day: day('2026-10-14') }];
      expect(await run()).not.toHaveProperty('classChange');
    });

    it('is not asked for by an administrator, who has the person’s row', async () => {
      plannedRows = [move];
      const result = await service.week({ studentId: CHILD }, testUser());
      expect(result).not.toHaveProperty('classChange');
      expect(tx.$queryRaw.mock.calls.filter((call) => JSON.stringify(call[0]).includes('family_planned_class_changes'))).toHaveLength(0);
    });
  });

  describe('a pupil asks about their own week', () => {
    const pupil = testUser({ role: 'STUDENT' as never, userId: CHILD });

    it('answers it, under the pupil’s own principal', async () => {
      tx.calendarLesson.findMany.mockResolvedValue([lesson('l-own', '2026-10-13')]);
      staffRows = [{ lesson_id: 'l-own', substitute: true, labels: [] }];

      const result = await service.week({ studentId: CHILD, week: '2026-10-13' }, pupil);

      expect(prisma.withRls.mock.calls[0]![0]).toBe(pupil);
      expect(result.lessons.map((l) => [l.id, l.substitute, l.teachers])).toEqual([['l-own', true, []]]);
    });

    it('answers any other id with the 404 of a stranger, and reads nothing', async () => {
      const error = await service.week({ studentId: OTHER }, pupil).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(NotFoundException);
      expect((error as NotFoundException).getResponse()).toEqual({ message: 'Eleven finns inte.', code: STUDENT_NOT_FOUND });
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });

  describe('Elevens lektion för dagen: the child was moved to a parallel lesson for a day', () => {
    // 7A's matematik is the child's own at 08:00; a parallel lesson of 8B at the same time is where they were moved
    // (a named row, the move's arrival). The guardian's arm on the lessons knows nothing of the move: it returns both.
    const own = () => lesson('l-own', '2026-10-13');
    const there = () => lesson('l-there', '2026-10-13', { studentGroupId: OTHER, participants: [{ studentId: CHILD }] });

    it('leaves out the lesson the child was moved off and shows the one they were moved to, marked', async () => {
      tx.calendarLesson.findMany.mockResolvedValue([own(), there(), lesson('l-after', '2026-10-13', { startsAt: at('2026-10-13', '08:00'), endsAt: at('2026-10-13', '08:45') })]);
      tx.lessonPupilMove.findMany.mockResolvedValue([{ fromLessonId: 'l-own', toLessonId: 'l-there' }]);

      const result = await run('2026-10-13');

      expect(result.lessons.map((l) => [l.id, l.movedHere])).toEqual([
        ['l-there', true],
        ['l-after', false],
      ]);
      // Asked once, of this child, for the week's lessons only, through the guardian's own arm.
      expect(tx.lessonPupilMove.findMany).toHaveBeenCalledTimes(1);
      expect(tx.lessonPupilMove.findMany.mock.calls[0]![0]).toEqual({
        where: { studentId: CHILD, OR: [{ fromLessonId: { in: ['l-own', 'l-there', 'l-after'] } }, { toLessonId: { in: ['l-own', 'l-there', 'l-after'] } }] },
        select: { fromLessonId: true, toLessonId: true },
      });
      // The teachers are asked about the lessons the child is on, not the one they left.
      expect(staffCalls[0]![0]).toMatchObject({ values: [['l-there', 'l-after']] });
    });

    it('answers as before for a week without a move, and reads no move for a week with no lesson', async () => {
      tx.calendarLesson.findMany.mockResolvedValue([own()]);
      const plain = await run('2026-10-13');
      expect(plain.lessons.map((l) => [l.id, l.movedHere])).toEqual([['l-own', false]]);

      tx.lessonPupilMove.findMany.mockClear();
      tx.calendarLesson.findMany.mockResolvedValue([]);
      await run('2026-10-13');
      expect(tx.lessonPupilMove.findMany).not.toHaveBeenCalled();
    });

    it('shows a lesson the child was moved to even where nothing else would reach them to it', async () => {
      // The moved-to lesson of a class the child is in no group of, and no participant row came with it (a stale read).
      tx.calendarLesson.findMany.mockResolvedValue([lesson('l-there', '2026-10-13', { studentGroupId: OTHER })]);
      tx.lessonPupilMove.findMany.mockResolvedValue([{ fromLessonId: 'l-own', toLessonId: 'l-there' }]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => l.id)).toEqual(['l-there']);
    });
  });

  describe('Ersättande grupper: a replacing group takes the child off the class’s lessons in its subject', () => {
    // TG replaces Svenska: the child goes to TG's lessons instead of the home
    // class's svenska.
    const SVENSKA = 'subject-sv';
    const FD = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const HALF = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const TG2 = '99999999-9999-4999-8999-999999999999';
    beforeEach(() => {
      tx.studentGroup.findMany.mockResolvedValue([
        { id: HOME, replacesSubjectId: null, academicYearId: 'y26', kind: 'CLASS', halfOfId: null },
        { id: TG, replacesSubjectId: SVENSKA, academicYearId: 'y26', kind: 'TEACHING_GROUP', halfOfId: null },
      ]);
      tx.academicYear.findMany.mockResolvedValue([{ id: 'y26', startDate: day('2026-08-17'), endDate: day('2027-06-11') }]);
    });

    it('drops the home class’s svenska and keeps every other lesson, the replacing group’s own included', async () => {
      tx.calendarLesson.findMany.mockResolvedValue([
        lesson('l-home-sv', '2026-10-13', { subjectId: SVENSKA }),
        lesson('l-home-ma', '2026-10-13'),
        lesson('l-tg', '2026-10-13', { studentGroupId: TG, subjectId: 'subject-sva' }),
        lesson('l-joint-sv', '2026-10-13', { studentGroupId: OTHER, subjectId: SVENSKA, extraGroups: [{ studentGroupId: HOME }] }),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => l.id)).toEqual(['l-home-ma', 'l-tg']);
      // The child's groups, asked once: which replace a subject, their läsår,
      // and which keep the child on their own lessons.
      expect(tx.studentGroup.findMany).toHaveBeenCalledWith({
        where: { id: { in: [HOME, TG] } },
        select: { id: true, replacesSubjectId: true, academicYearId: true, kind: true, halfOfId: true },
      });
      // l-joint-sv's own group is not the child's: its läsår is its date's.
      expect(tx.academicYear.findMany).toHaveBeenCalledWith({
        where: { startDate: { lte: day('2026-10-18') }, endDate: { gte: day('2026-10-12') } },
        select: { id: true, startDate: true, endDate: true },
        orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
      });
    });

    it('takes, where two läsår overlap on the date, the one of the child’s group on the lesson', async () => {
      // Last year's läsår runs into this autumn. The lesson's own group is not
      // the child's; the child's class on it is this year's, so is the lesson.
      tx.academicYear.findMany.mockResolvedValue([
        { id: 'y25', startDate: day('2025-08-18'), endDate: day('2026-12-31') },
        { id: 'y26', startDate: day('2026-08-17'), endDate: day('2027-06-11') },
      ]);
      tx.calendarLesson.findMany.mockResolvedValue([
        lesson('l-joint-sv', '2026-10-13', { studentGroupId: OTHER, subjectId: SVENSKA, extraGroups: [{ studentGroupId: HOME }] }),
      ]);
      const result = await run('2026-10-13');
      // y26, TG's läsår: the child is at TG, not at the joint svenska.
      expect(result.lessons.map((l) => l.id)).toEqual([]);
    });

    it('keeps the child on a teaching group’s own svenska they are placed in, and off their class half’s', async () => {
      tx.studentGroupMember.findMany.mockResolvedValue([{ studentGroupId: TG }, { studentGroupId: FD }, { studentGroupId: HALF }]);
      tx.studentGroup.findMany.mockResolvedValue([
        { id: HOME, replacesSubjectId: null, academicYearId: 'y26', kind: 'CLASS', halfOfId: null },
        { id: TG, replacesSubjectId: SVENSKA, academicYearId: 'y26', kind: 'TEACHING_GROUP', halfOfId: null },
        { id: FD, replacesSubjectId: null, academicYearId: 'y26', kind: 'TEACHING_GROUP', halfOfId: null },
        { id: HALF, replacesSubjectId: null, academicYearId: 'y26', kind: 'TEACHING_GROUP', halfOfId: HOME },
      ]);
      tx.calendarLesson.findMany.mockResolvedValue([
        lesson('l-fordjupning', '2026-10-13', { studentGroupId: FD, subjectId: SVENSKA }),
        lesson('l-half-sv', '2026-10-13', { studentGroupId: HALF, subjectId: SVENSKA }),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => l.id)).toEqual(['l-fordjupning']);
    });

    it('keeps a child in two groups replacing svenska on the lessons of either, and off the class’s', async () => {
      tx.studentGroupMember.findMany.mockResolvedValue([{ studentGroupId: TG }, { studentGroupId: TG2 }]);
      tx.studentGroup.findMany.mockResolvedValue([
        { id: HOME, replacesSubjectId: null, academicYearId: 'y26', kind: 'CLASS', halfOfId: null },
        { id: TG, replacesSubjectId: SVENSKA, academicYearId: 'y26', kind: 'TEACHING_GROUP', halfOfId: null },
        { id: TG2, replacesSubjectId: SVENSKA, academicYearId: 'y26', kind: 'TEACHING_GROUP', halfOfId: null },
      ]);
      tx.calendarLesson.findMany.mockResolvedValue([
        lesson('l-tg-sv', '2026-10-13', { studentGroupId: TG, subjectId: SVENSKA }),
        lesson('l-with-tg2', '2026-10-13', { studentGroupId: OTHER, subjectId: SVENSKA, extraGroups: [{ studentGroupId: TG2 }] }),
        lesson('l-home-sv', '2026-10-13', { subjectId: SVENSKA }),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => l.id)).toEqual(['l-tg-sv', 'l-with-tg2']);
    });

    it('takes the child off nothing whose läsår it cannot tell', async () => {
      tx.academicYear.findMany.mockResolvedValue([]);
      tx.calendarLesson.findMany.mockResolvedValue([
        lesson('l-joint-sv', '2026-10-13', { studentGroupId: OTHER, subjectId: SVENSKA, extraGroups: [{ studentGroupId: HOME }] }),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => l.id)).toEqual(['l-joint-sv']);
    });

    it('keeps a svenska lesson the replacing group is added to, and one naming the child', async () => {
      tx.calendarLesson.findMany.mockResolvedValue([
        lesson('l-with-tg', '2026-10-13', { subjectId: SVENSKA, extraGroups: [{ studentGroupId: TG }] }),
        lesson('l-named', '2026-10-13', { subjectId: SVENSKA, participants: [{ studentId: CHILD }] }),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => l.id)).toEqual(['l-with-tg', 'l-named']);
    });

    it('lets last year’s replacing group take the child off nothing of this year’s', async () => {
      // TG is last year's SvA6: the membership stays as history, and it
      // replaced Svenska then.
      tx.studentGroup.findMany.mockResolvedValue([
        { id: HOME, replacesSubjectId: null, academicYearId: 'y26', kind: 'CLASS', halfOfId: null },
        { id: TG, replacesSubjectId: SVENSKA, academicYearId: 'y25', kind: 'TEACHING_GROUP', halfOfId: null },
      ]);
      tx.calendarLesson.findMany.mockResolvedValue([lesson('l-home-sv', '2026-10-13', { subjectId: SVENSKA })]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => l.id)).toEqual(['l-home-sv']);
    });

    it('asks nothing about replacing groups for a child in no teaching group', async () => {
      tx.studentGroupMember.findMany.mockResolvedValue([]);
      tx.calendarLesson.findMany.mockResolvedValue([lesson('l-home-sv', '2026-10-13', { subjectId: SVENSKA })]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => l.id)).toEqual(['l-home-sv']);
      expect(tx.studentGroup.findMany).not.toHaveBeenCalled();
    });
  });

  it('whitelists every key, recursively: no note, cause, teacher id or roster', async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      lesson('l-1', '2026-10-13', { note: 'Inställd: Friluftsdag', cancelCause: 'EVENT', status: 'CANCELLED', teachers: [{ teacherId: 't' }] }),
    ]);
    tx.calendarLunch.findMany.mockResolvedValue([
      { id: 'm-1', date: day('2026-10-13'), startsAt: at('2026-10-13', '09:20'), endsAt: at('2026-10-13', '09:50'), studentGroupId: HOME },
    ]);
    tx.calendarRast.findMany.mockResolvedValue([
      { id: 'r-1', date: day('2026-10-13'), startsAt: at('2026-10-13', '07:40'), endsAt: at('2026-10-13', '08:00'), name: 'Förmiddagsrast' },
    ]);
    staffRows = [{ lesson_id: 'l-1', substitute: false, labels: [] }];
    const result = await run('2026-10-13');
    const keysOf = (value: unknown, path = ''): string[] =>
      value && typeof value === 'object'
        ? Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) =>
            Array.isArray(value) ? keysOf(inner, path) : [`${path}${key}`, ...keysOf(inner, `${path}${key}.`)],
          )
        : [];
    expect(new Set(keysOf(result))).toEqual(
      new Set([
        'student', 'student.id', 'student.firstName', 'upcomingClass',
        'week', 'week.from', 'week.to', 'week.isoWeek',
        'today', 'bounds', 'bounds.earliest', 'bounds.latest',
        'timezone',
        'lessons', 'lessons.id', 'lessons.date', 'lessons.start', 'lessons.end', 'lessons.startsAt', 'lessons.endsAt',
        'lessons.subjectId', 'lessons.subject', 'lessons.subjectColor', 'lessons.room', 'lessons.teachers', 'lessons.status',
        'lessons.substitute', 'lessons.topic', 'lessons.homework', 'lessons.movedHere', 'lessons.movedFrom', 'lessons.supervisedStudy', 'lessons.newRoom',
        'lunches', 'lunches.id', 'lunches.date', 'lunches.start', 'lunches.end',
        'rasts', 'rasts.id', 'rasts.date', 'rasts.start', 'rasts.end', 'rasts.name',
      ]),
    );
    expect(JSON.stringify(result)).not.toContain('Friluftsdag');
    expect(result.lessons[0]).toMatchObject({ status: 'CANCELLED', teachers: [], substitute: false });
    expect(result.lunches).toEqual([{ id: 'm-1', date: '2026-10-13', start: '11:20', end: '11:50' }]);
    expect(result.rasts).toEqual([{ id: 'r-1', date: '2026-10-13', start: '09:40', end: '10:00', name: 'Förmiddagsrast' }]);
  });

  describe('what a lesson is marked with', () => {
    const STUDY = 'Självstudier under tillsyn';
    type Wanted = Array<{ note: string | { startsWith: string } }>;
    /** The week's read, and the read of which lessons' notes say supervised study, answered as the database answers it. */
    const answer = (rows: Array<Record<string, unknown>>) => {
      tx.calendarLesson.findMany.mockImplementation((args: { where: { OR?: Wanted; id?: { in: string[] } }; select?: object }) => {
        const wanted = args.where.OR;
        if (wanted === undefined || args.where.id === undefined) return Promise.resolve(rows);
        const says = (note: unknown): boolean =>
          wanted.some((one) => (typeof one.note === 'string' ? note === one.note : typeof note === 'string' && note.startsWith(one.note.startsWith)));
        return Promise.resolve(rows.filter((row) => args.where.id!.in.includes(row.id as string) && says(row.note)).map((row) => ({ id: row.id })));
      });
    };
    const marked = (overrides: Record<string, unknown>, id = 'l-1') => ({ ...lesson(id, '2026-10-14'), ...overrides });

    it('says where a moved lesson stood, on the school’s clock, and nothing else of the move', async () => {
      answer([
        marked({ movedFromDate: day('2026-10-13'), movedFromStartsAt: at('2026-10-13', '08:15'), movedFromEndsAt: at('2026-10-13', '09:00') }),
        marked({ movedFromDate: null, movedFromStartsAt: null }, 'l-2'),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => [l.id, l.movedFrom])).toEqual([
        ['l-1', { date: '2026-10-13', start: '10:15' }],
        ['l-2', null],
      ]);
    });

    it('says a lesson has another room for the day, and nothing of the room it left', async () => {
      answer([
        marked({ roomId: 'r-2', roomChangedFromId: 'r-1' }),
        marked({ roomId: 'r-1', roomChangedFromId: 'r-1' }, 'l-2'),
        marked({ roomId: null, roomChangedFromId: 'r-1' }, 'l-3'),
        marked({ roomId: 'r-2', roomChangedFromId: null }, 'l-4'),
        marked({ roomId: 'r-2', roomChangedFromId: 'r-1', status: 'CANCELLED' }, 'l-5'),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => [l.id, l.newRoom])).toEqual([
        ['l-1', true],
        ['l-2', false],
        ['l-3', false],
        ['l-4', false],
        ['l-5', false],
      ]);
      expect(JSON.stringify(result)).not.toContain('r-1');
    });

    it('says a lesson is held as supervised study where its note says so, words added after it or not, and reads no note', async () => {
      answer([
        marked({ note: STUDY }),
        marked({ note: `${STUDY} · ta med boken` }, 'l-2'),
        marked({ note: `${STUDY} i B12` }, 'l-3'),
        marked({}, 'l-4'),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons.map((l) => [l.id, l.supervisedStudy])).toEqual([
        ['l-1', true],
        ['l-2', true],
        ['l-3', false],
        ['l-4', false],
      ]);
      expect(JSON.stringify(result)).not.toContain(STUDY);
      // The database is asked which of the week's own lessons say it, and hands back ids and nothing else.
      expect(tx.calendarLesson.findMany).toHaveBeenLastCalledWith({
        where: { id: { in: ['l-1', 'l-2', 'l-3', 'l-4'] }, OR: [{ note: STUDY }, { note: { startsWith: `${STUDY} · ` } }] },
        select: { id: true },
      });
    });

    it('marks a cancelled lesson with neither', async () => {
      answer([
        marked({ status: 'CANCELLED', note: STUDY, movedFromDate: day('2026-10-13'), movedFromStartsAt: at('2026-10-13', '08:15') }),
      ]);
      const result = await run('2026-10-13');
      expect(result.lessons[0]).toMatchObject({ status: 'CANCELLED', movedFrom: null, supervisedStudy: false });
      expect(tx.calendarLesson.findMany).toHaveBeenCalledTimes(1);
    });

    it('marks no supervised study on a lesson a vikarie holds since, whatever its note still says', async () => {
      staffRows = [{ lesson_id: 'l-1', substitute: true, labels: [] }];
      answer([marked({ note: STUDY })]);
      const result = await run('2026-10-13');
      expect(result.lessons[0]).toMatchObject({ substitute: true, supervisedStudy: false });
    });
  });

  it('carries each lesson’s topic and homework as its log says, null without one, and reads the log only for the shown lessons', async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      lesson('l-1', '2026-10-13'),
      lesson('l-2', '2026-10-14'),
      lesson('l-sibling', '2026-10-14', { studentGroupId: SIBLING_GROUP }),
    ]);
    tx.lessonLog.findMany.mockResolvedValue([
      { calendarLessonId: 'l-1', topic: 'Bråk, kapitel 4', homework: 'Uppgift 4.1–4.6' },
    ]);
    const result = await run('2026-10-13');
    expect(result.lessons.map((l) => [l.id, l.topic, l.homework])).toEqual([
      ['l-1', 'Bråk, kapitel 4', 'Uppgift 4.1–4.6'],
      ['l-2', null, null],
    ]);
    expect(tx.lessonLog.findMany).toHaveBeenCalledWith({
      where: { calendarLessonId: { in: ['l-1', 'l-2'] } },
      select: { calendarLessonId: true, topic: true, homework: true },
    });
    // The note to the substitute is another table, and the family's week never asks it.
    expect(tx.lessonSubstituteNote.findMany).not.toHaveBeenCalled();
    expect(tx.lessonSubstituteNote.findUnique).not.toHaveBeenCalled();
  });

  it('asks for no log when the week has no lessons', async () => {
    tx.calendarLesson.findMany.mockResolvedValue([]);
    await run('2026-10-13');
    expect(tx.lessonLog.findMany).not.toHaveBeenCalled();
  });

  it('names teachers and the substitute only as app.family_lesson_staff says', async () => {
    tx.calendarLesson.findMany.mockResolvedValue([lesson('l-1', '2026-10-13'), lesson('l-2', '2026-10-14'), lesson('l-3', '2026-10-15')]);
    staffRows = [
      { lesson_id: 'l-1', substitute: false, labels: ['ERJO'] },
      { lesson_id: 'l-2', substitute: true, labels: null },
    ];
    const result = await run('2026-10-13');
    expect(result.lessons.map((l) => [l.id, l.teachers, l.substitute])).toEqual([
      ['l-1', ['ERJO'], false],
      ['l-2', [], true],
      ['l-3', [], false],
    ]);
    const sql = staffCalls[0][0] as { strings: string[] };
    expect(sql.strings.join('?')).toContain('app.family_lesson_staff(');
  });

  it('does not ask for staff when the week has no lessons, and reads no meals for a child without a class', async () => {
    tx.user.findFirst.mockResolvedValue({ id: CHILD, firstName: 'Ella', studentGroupId: null });
    const result = await run('2026-10-13');
    expect(staffCalls).toHaveLength(0);
    expect(tx.calendarLunch.findMany).not.toHaveBeenCalled();
    expect(tx.studentEnrollment.findMany).not.toHaveBeenCalled();
    expect(tx.calendarLesson.findMany.mock.calls[0][0].where.OR).toEqual([
      { studentGroupId: { in: [TG] } },
      { extraGroups: { some: { studentGroupId: { in: [TG] } } } },
      { participants: { some: { studentId: CHILD } } },
    ]);
    expect(result).toMatchObject({ lessons: [], lunches: [], rasts: [] });
  });

  it('asks only by name for a child in no group at all', async () => {
    tx.user.findFirst.mockResolvedValue({ id: CHILD, firstName: 'Ella', studentGroupId: null });
    tx.studentGroupMember.findMany.mockResolvedValue([]);
    await run('2026-10-13');
    expect(tx.calendarLesson.findMany.mock.calls[0][0].where.OR).toEqual([{ participants: { some: { studentId: CHILD } } }]);
  });

  it('keeps a home-class lesson only on the days the class history names that class (a move on Wednesday)', async () => {
    tx.studentEnrollment.findMany.mockResolvedValue([{ validFrom: day('2026-10-14'), validTo: null }]);
    tx.calendarLesson.findMany.mockResolvedValue([
      lesson('mon-home', '2026-10-12'),
      lesson('tue-home-extra', '2026-10-13', { studentGroupId: OTHER, extraGroups: [{ studentGroupId: HOME }] }),
      lesson('tue-tg', '2026-10-13', { studentGroupId: TG }),
      lesson('tue-named', '2026-10-13', { studentGroupId: OTHER, participants: [{ studentId: CHILD }] }),
      lesson('wed-home', '2026-10-14'),
    ]);
    tx.calendarLunch.findMany.mockResolvedValue([
      { id: 'm-tue', date: day('2026-10-13'), startsAt: at('2026-10-13', '09:20'), endsAt: at('2026-10-13', '09:50') },
      { id: 'm-wed', date: day('2026-10-14'), startsAt: at('2026-10-14', '09:20'), endsAt: at('2026-10-14', '09:50') },
    ]);
    const result = await run('2026-10-13');
    expect(result.lessons.map((l) => l.id)).toEqual(['tue-tg', 'tue-named', 'wed-home']);
    expect(result.lunches.map((m) => m.id)).toEqual(['m-wed']);
    expect(tx.studentEnrollment.findMany).toHaveBeenCalledWith({
      where: {
        studentId: CHILD,
        studentGroupId: HOME,
        validFrom: { lte: day('2026-10-18') },
        OR: [{ validTo: null }, { validTo: { gt: day('2026-10-12') } }],
      },
      select: { validFrom: true, validTo: true },
    });
  });

  it('ends a segment the day before its validTo', async () => {
    tx.studentEnrollment.findMany.mockResolvedValue([{ validFrom: day('2026-08-17'), validTo: day('2026-10-14') }]);
    tx.calendarLesson.findMany.mockResolvedValue([lesson('tue', '2026-10-13'), lesson('wed', '2026-10-14')]);
    const result = await run('2026-10-13');
    expect(result.lessons.map((l) => l.id)).toEqual(['tue']);
  });

  describe('the pupil’s own weeks', () => {
    const pupil = testUser({ role: 'STUDENT' as never, userId: CHILD });
    const own = (week?: string) => service.week({ studentId: CHILD, ...(week ? { week } : {}) }, pupil);
    const outOfRange = { response: { code: WEEK_OUT_OF_RANGE } };

    beforeEach(() => {
      // A läsår that starts on a Saturday: its first week is 10–16 August.
      tx.academicYear.findFirst.mockResolvedValue({ startDate: day('2026-08-15'), endDate: day('2027-06-11') });
    });

    it('go back to the first week of the active läsår, and no further', async () => {
      await expect(own('2026-08-10')).resolves.toMatchObject({
        week: { from: '2026-08-10' },
        bounds: { earliest: '2026-08-10', latest: '2027-06-07' },
      });
      tx.calendarLesson.findMany.mockClear();
      await expect(own('2026-08-09')).rejects.toMatchObject(outOfRange);
      await expect(own('2026-08-03')).rejects.toMatchObject(outOfRange);
      expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
    });

    it('leave the guardian and the administrator at last week', async () => {
      for (const role of ['GUARDIAN', 'SCHOOL_ADMIN']) {
        const reader = testUser({ role: role as never });
        const week = (value?: string) => service.week({ studentId: CHILD, ...(value ? { week: value } : {}) }, reader);
        await expect(week()).resolves.toMatchObject({ bounds: { earliest: '2026-10-05', latest: '2027-06-07' } });
        await expect(week('2026-09-28')).rejects.toMatchObject(outOfRange);
        await expect(week('2026-08-10')).rejects.toMatchObject(outOfRange);
      }
    });

    it('keep the home class’s lessons to the days the class history names it, however far back', async () => {
      // In this class since 1 September: the week of 31 August is split.
      tx.studentEnrollment.findMany.mockResolvedValue([{ validFrom: day('2026-09-01'), validTo: null }]);
      tx.calendarLesson.findMany.mockResolvedValue([
        lesson('mon-home', '2026-08-31'),
        lesson('mon-tg', '2026-08-31', { studentGroupId: TG }),
        lesson('tue-home', '2026-09-01'),
      ]);
      tx.calendarLunch.findMany.mockResolvedValue([
        { id: 'm-mon', date: day('2026-08-31'), startsAt: at('2026-08-31', '09:20'), endsAt: at('2026-08-31', '09:50') },
        { id: 'm-tue', date: day('2026-09-01'), startsAt: at('2026-09-01', '09:20'), endsAt: at('2026-09-01', '09:50') },
      ]);
      const result = await own('2026-09-02');
      expect(result.lessons.map((l) => l.id)).toEqual(['mon-tg', 'tue-home']);
      expect(result.lunches.map((m) => m.id)).toEqual(['m-tue']);
    });

    it('can be stepped through from the summer back into the year', async () => {
      today = '2027-07-01';
      await expect(own()).resolves.toMatchObject({
        week: { from: '2027-06-28' },
        lessons: [],
        bounds: { earliest: '2026-08-10', latest: '2027-06-28' },
      });
      await expect(own('2027-06-21')).resolves.toMatchObject({ lessons: [] });
      await expect(own('2027-06-14')).resolves.toMatchObject({ lessons: [] });
      expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
      await own('2027-06-07');
      expect(tx.calendarLesson.findMany).toHaveBeenCalledTimes(1);
      await expect(own('2027-07-05')).rejects.toMatchObject(outOfRange);
      await expect(own('2026-08-03')).rejects.toMatchObject(outOfRange);
    });

    it('are the guardian’s where the läsår has not begun, or none is active', async () => {
      tx.academicYear.findFirst.mockResolvedValue({ startDate: day('2026-10-19'), endDate: day('2027-06-11') });
      await expect(own()).resolves.toMatchObject({ bounds: { earliest: '2026-10-05' } });
      await expect(own('2026-09-28')).rejects.toMatchObject(outOfRange);
      tx.academicYear.findFirst.mockResolvedValue(null);
      await expect(own()).resolves.toMatchObject({ bounds: { earliest: '2026-10-05', latest: null } });
      await expect(own('2026-09-28')).rejects.toMatchObject(outOfRange);
    });
  });

  it('gives times on the school clock across the change to winter time', async () => {
    tx.calendarLesson.findMany.mockResolvedValue([]);
    await run('2026-10-20');
    expect(schoolClock(at('2026-10-23', '06:00'), 'Europe/Stockholm')).toBe('08:00');
    expect(schoolClock(at('2026-10-26', '07:00'), 'Europe/Stockholm')).toBe('08:00');
    expect(schoolClock(at('2026-10-25', '00:30'), 'Europe/Stockholm')).toBe('02:30');
    expect(schoolClock(at('2026-10-25', '01:30'), 'Europe/Stockholm')).toBe('02:30');
    expect(schoolClock(at('2026-10-24', '22:05'), 'Europe/Stockholm')).toBe('00:05');
  });

  it('labels ISO weeks, including week 53 and a week that begins in December', () => {
    expect(isoWeekLabel('2026-10-12')).toBe('2026-W42');
    expect(isoWeekLabel('2026-12-28')).toBe('2026-W53');
    expect(isoWeekLabel('2027-01-04')).toBe('2027-W01');
    expect(isoWeekLabel('2024-12-30')).toBe('2025-W01');
    expect(isoWeekLabel('2021-01-04')).toBe('2021-W01');
  });

  it('knows a real day', () => {
    expect(isRealDay('2026-10-13')).toBe(true);
    expect(isRealDay('2028-02-29')).toBe(true);
    expect(isRealDay('2026-02-29')).toBe(false);
    expect(isRealDay('2026-13-01')).toBe(false);
    expect(isRealDay('20261013')).toBe(false);
  });
});
