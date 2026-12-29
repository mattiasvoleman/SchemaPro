import { BadRequestException, NotFoundException } from '@nestjs/common';
import { testUser } from '../../test/utils/prisma-mock';
import { Role } from '../auth/enums/role.enum';
import { rostersOfYear } from '../year-rollover/projected-rosters';
import { judgeLessons, type JudgeItem, type LessonVerdict } from './lesson-judge';
import { RESTORE_CHECK_LISTED, RESTORE_CHECK_MAX_LESSONS, RESTORE_CHECK_TOO_MANY, ScheduleVersionCheckService } from './schedule-version-check.service';
import { restoreTakesCalendarRows, type VersionLesson } from './schedule-versions.service';

jest.mock('../year-rollover/projected-rosters', () => ({ ...jest.requireActual('../year-rollover/projected-rosters'), rostersOfYear: jest.fn(async () => ({ kind: 'CURRENT' })) }));
jest.mock('./lesson-judge', () => ({ ...jest.requireActual('./lesson-judge'), judgeLessons: jest.fn() }));
jest.mock('./schedule-versions.service', () => ({ ...jest.requireActual('./schedule-versions.service'), restoreTakesCalendarRows: jest.fn(async () => false) }));

/*
 * WHAT A RESTORE WOULD BREAK, SAID BEFORE IT IS ASKED FOR (R1, g480 L-3): the version's lessons asked of the one judge as the week a restore would leave, and
 * the answer cut to what the database does not refuse by itself. The judge is replaced here (it has its own specs and its own probe); what is held is what the
 * service puts round it: what it asks, of which lessons, beside which, and what it keeps of the answer.
 */

const YEAR = '44444444-4444-4444-8444-444444444444';
const SCHOOL = '33333333-3333-4333-8333-333333333333';
const VERSION = '55555555-5555-4555-8555-555555555555';
const SUBJECT = '77777777-7777-4777-8777-777777777777';
const GROUP = '88888888-8888-4888-8888-888888888888';
const TEACHER = '99999999-9999-4999-8999-999999999999';
const user = testUser({ schoolId: SCHOOL, role: Role.SCHOOL_ADMIN });

const lesson = (over: Partial<VersionLesson> = {}): VersionLesson => ({
  subjectId: SUBJECT,
  studentGroupId: GROUP,
  teacherId: TEACHER,
  roomId: null,
  dayOfWeek: 1,
  startTime: '08:00',
  endTime: '08:50',
  isLocked: false,
  ...over,
});

const ok = (): LessonVerdict => ({ ok: true, refusals: [], exempted: [], exemptable: false });
const refused = (...reasons: string[]): LessonVerdict => ({
  ok: false,
  refusals: reasons.map((reason) => ({ reason: reason as never, params: (reason === 'FRAME' ? { from: '08:00', to: '16:00' } : {}) as Record<string, string | number> })),
  exempted: [],
  exemptable: false,
});

const SAVED = new Date('2026-08-20T10:00:00.000Z');

function service(lessons: unknown, current: string[] = ['c1', 'c2'], shared: { mode: string; rooms: Array<{ id: string; canBeShared: boolean; capacity: number | null }> } = { mode: 'OFF', rooms: [] }, publishMode: 'DIRECT' | 'DRAFT' = 'DRAFT') {
  const tx = {
    scheduleVersion: { findUnique: jest.fn(async () => (lessons === null ? null : { id: VERSION, schoolId: SCHOOL, academicYearId: YEAR, name: 'Före vårjusteringar', lessons, createdAt: SAVED })) },
    // The school's publish mode (publishModeOf).
    $queryRaw: jest.fn(async () => [{ mode: publishMode }]),
    subject: { findMany: jest.fn(async () => [{ id: SUBJECT, name: 'Matematik' }]) },
    studentGroup: { findMany: jest.fn(async () => [{ id: GROUP, name: '7A' }, { id: 'g-7b', name: '7B' }]) },
    lunchSetting: { findUnique: jest.fn(async () => ({ placementSharedMode: shared.mode })) },
    room: { findMany: jest.fn(async () => shared.rooms) },
    masterLesson: { findMany: jest.fn(async () => current.map((id) => ({ id }))) },
  };
  const prisma = { withRls: (_user: unknown, run: (tx: unknown) => unknown) => run(tx) };
  return { check: new ScheduleVersionCheckService(prisma as never, { findConflicts: jest.fn() } as never), tx };
}

const asked = (): JudgeItem[] => (judgeLessons as jest.Mock).mock.calls.at(-1)![3] as JudgeItem[];

beforeEach(() => {
  (restoreTakesCalendarRows as jest.Mock).mockClear();
  (judgeLessons as jest.Mock).mockReset();
  (judgeLessons as jest.Mock).mockImplementation(async (_tx: unknown, _masters: unknown, _world: unknown, items: readonly JudgeItem[]) => items.map(() => ok()));
  (rostersOfYear as jest.Mock).mockClear();
});

describe('ScheduleVersionCheckService.restoreCheck: what it asks the judge', () => {
  it('asks each lesson of the version that is on the grid, with the whole year out of the way and the day’s other lessons beside it', async () => {
    const lessons = [
      lesson({ startTime: '08:00', endTime: '08:50' }),
      lesson({ startTime: '09:00', endTime: '09:50' }),
      lesson({ dayOfWeek: 2, startTime: '08:00', endTime: '08:50' }),
      lesson({ isParked: true, startTime: '10:00', endTime: '10:50' }),
    ];
    const { check } = service(lessons, ['c1', 'c2', 'c3']);
    const answer = await check.restoreCheck(VERSION, user);

    // A lesson on the tray occupies nothing and is not asked, nor is it anyone's neighbour.
    expect(answer).toMatchObject({ versionId: VERSION, versionName: 'Före vårjusteringar', asked: 3, breaking: 0, listed: [], truncated: false, byReason: {} });
    const items = asked();
    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(item.lesson.id).toBeNull();
      expect(item.stands).toBeNull();
      // Every lesson the year holds now is replaced by the restore: none of them is where these are asked.
      expect(item.excludeIds).toEqual(['c1', 'c2', 'c3']);
    }
    expect(items.map((item) => item.alongside!.length)).toEqual([1, 1, 0]);
    expect(items[0]!.alongside![0]).toMatchObject({ startTime: new Date(Date.UTC(1970, 0, 1, 9, 0)), subject: { name: 'Matematik' } });
    expect(items[1]!.alongside![0]).toMatchObject({ startTime: new Date(Date.UTC(1970, 0, 1, 8, 0)) });
  });

  it('asks as the snapshot says: its weeks, its other classes and pupils, and the rules it was let stand against on purpose', async () => {
    const { check } = service([
      lesson({ recurrence: 'ODD_WEEKS', startDate: '2026-09-01', endDate: '2026-12-18T00:00:00.000Z', extraGroupIds: ['g2', GROUP], studentIds: ['p1'], coTeacherId: 't2', roomId: 'r1', exemptFrom: ['FRAME', 'NOT_A_RULE'] }),
      lesson({}),
    ]);
    await check.restoreCheck(VERSION, user);
    const [first, second] = asked();
    expect(first!.candidate).toMatchObject({
      dayOfWeek: 1,
      startMinutes: 480,
      endMinutes: 530,
      teacherId: TEACHER,
      coTeacherId: 't2',
      roomId: 'r1',
      extraGroupIds: ['g2'],
      studentIds: ['p1'],
      recurrence: 'ODD_WEEKS',
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      endDate: new Date('2026-12-18T00:00:00.000Z'),
    });
    expect(first!.exempt).toEqual(['FRAME']);
    // A snapshot from before the fields were carried reads as it restores: every week, nobody else, no exemption.
    expect(second!.candidate).toMatchObject({ recurrence: 'ALL_WEEKS', startDate: null, endDate: null, extraGroupIds: [], studentIds: [], coTeacherId: null });
    expect(second!.exempt).toEqual([]);
  });

  it('reads the year’s roster basis once and asks the judge once, with the school and the year', async () => {
    const { check } = service([lesson()]);
    await check.restoreCheck(VERSION, user);
    expect(rostersOfYear).toHaveBeenCalledTimes(1);
    expect(judgeLessons).toHaveBeenCalledTimes(1);
    expect((judgeLessons as jest.Mock).mock.calls[0]![2]).toMatchObject({ academicYearId: YEAR, schoolId: SCHOOL });
  });

  it('asks the judge to give the event loop back between the lessons: it answers from memory, and a version is a whole week of them', async () => {
    const { check } = service([lesson()]);
    await check.restoreCheck(VERSION, user);
    expect((judgeLessons as jest.Mock).mock.calls[0]![4]).toMatchObject({ breathe: expect.any(Function) });
  });
});

describe('ScheduleVersionCheckService.restoreCheck: what it keeps of the answer', () => {
  it('names the lessons that break a rule, by subject, class, day and time, with the judge’s sentence, and counts them under each rule', async () => {
    (judgeLessons as jest.Mock).mockImplementation(async () => [ok(), refused('FRAME', 'LUNCH'), refused('CHANGEOVER'), refused('FRAME')]);
    const { check } = service([lesson({ startTime: '08:00' }), lesson({ dayOfWeek: 3, startTime: '15:30', endTime: '16:20' }), lesson({ dayOfWeek: 2, startTime: '10:00', endTime: '10:50' }), lesson({ dayOfWeek: 2, startTime: '07:00', endTime: '07:50' })]);
    const answer = await check.restoreCheck(VERSION, user);
    expect(answer.asked).toBe(4);
    expect(answer.breaking).toBe(3);
    expect(answer.byReason).toEqual({ FRAME: 2, LUNCH: 1, CHANGEOVER: 1 });
    // By weekday and start, whatever order the version holds them in.
    expect(answer.listed.map((entry) => [entry.dayOfWeek, entry.startTime])).toEqual([[2, '07:00'], [2, '10:00'], [3, '15:30']]);
    expect(answer.listed[2]).toMatchObject({ subjectName: 'Matematik', groupName: '7A', endTime: '16:20' });
    expect(answer.listed[2]!.reasons.map((entry) => entry.reason)).toEqual(['FRAME', 'LUNCH']);
    for (const entry of answer.listed.flatMap((one) => one.reasons)) expect(entry.text.length).toBeGreaterThan(0);
    // The params go with the reason, as the judge gave them, so that the web words the reason in the reader's language.
    expect(answer.listed[2]!.reasons[0]).toMatchObject({ reason: 'FRAME', params: { from: '08:00', to: '16:00' } });
    // A person is named nowhere in the answer.
    expect(JSON.stringify(answer)).not.toContain(TEACHER);
  });

  it('leaves out what the database refuses by itself: a teacher, a room or a class twice at once is the restore’s own 409, with the other lesson named', async () => {
    (judgeLessons as jest.Mock).mockImplementation(async () => [refused('TEACHER', 'ROOM', 'GROUP'), refused('GROUP', 'AVAILABILITY'), refused('PUPILS')]);
    const { check } = service([lesson(), lesson({ startTime: '09:00' }), lesson({ startTime: '10:00' })]);
    const answer = await check.restoreCheck(VERSION, user);
    expect(answer.breaking).toBe(2);
    expect(answer.byReason).toEqual({ AVAILABILITY: 1, PUPILS: 1 });
    expect(answer.listed.map((entry) => entry.reasons.map((one) => one.reason))).toEqual([['AVAILABILITY'], ['PUPILS']]);
  });

  it('counts every lesson that breaks, and names the first of them only', async () => {
    const many = RESTORE_CHECK_LISTED + 7;
    (judgeLessons as jest.Mock).mockImplementation(async (_tx: unknown, _masters: unknown, _world: unknown, items: readonly JudgeItem[]) => items.map(() => refused('FRAME')));
    const { check } = service(Array.from({ length: many }, (_, index) => lesson({ startTime: `${String(8 + Math.floor(index / 10)).padStart(2, '0')}:${String((index % 10) * 5).padStart(2, '0')}`, endTime: '23:00' })));
    const answer = await check.restoreCheck(VERSION, user);
    expect(answer.asked).toBe(many);
    expect(answer.breaking).toBe(many);
    expect(answer.byReason).toEqual({ FRAME: many });
    expect(answer.listed).toHaveLength(RESTORE_CHECK_LISTED);
    expect(answer.truncated).toBe(true);
  });
});

describe('ScheduleVersionCheckService.restoreCheck: what the database does not refuse of the three it refuses (granskning 712)', () => {
  it('keeps the pupils’ ombyte between two lessons of one class that share no minute: the judge says GROUP with `pupilTime`, and no trigger reads times that do not overlap', async () => {
    const ombyte: LessonVerdict = {
      ok: false,
      refusals: [{ reason: 'GROUP', params: { pupilTime: 1, note: 'Klassen är upptagen med ombyte eller dusch i den här tiden: 20 min dusch och ombyte efter.' } }],
      exempted: [],
      exemptable: false,
    };
    (judgeLessons as jest.Mock).mockImplementation(async () => [ombyte, refused('GROUP')]);
    const { check } = service([lesson(), lesson({ startTime: '09:00' })]);
    const answer = await check.restoreCheck(VERSION, user);
    expect(answer.byReason).toEqual({ GROUP: 1 });
    expect(answer.listed).toHaveLength(1);
    expect(answer.listed[0]!.reasons[0]!.text).toContain('ombyte');
  });

  it('keeps a ROOM reason about a shared room (the application counts its seats and no trigger does) and leaves out one about a room that holds one lesson at a time', async () => {
    (judgeLessons as jest.Mock).mockImplementation(async () => [refused('ROOM'), refused('ROOM')]);
    const { check } = service([lesson({ roomId: 'hall' }), lesson({ roomId: 'plain', startTime: '09:00' })], ['c1'], { mode: 'HARD', rooms: [{ id: 'hall', canBeShared: true, capacity: 30 }] });
    const answer = await check.restoreCheck(VERSION, user);
    expect(answer.byReason).toEqual({ ROOM: 1 });
    expect(answer.listed.map((entry) => entry.startTime)).toEqual(['08:00']);
  });

  it('says one class’s missing break once, on a lesson of that class, and not on every lesson of the weekday', async () => {
    const noBreak = (): LessonVerdict => ({ ok: false, refusals: [{ reason: 'LUNCH', params: { noBreak: 1, className: '7A', day: 1, minutes: 30, windowStart: '11:00', windowEnd: '12:30' } }], exempted: [], exemptable: false });
    (judgeLessons as jest.Mock).mockImplementation(async () => [noBreak(), noBreak(), noBreak()]);
    const { check } = service([lesson({ studentGroupId: 'g-7b', startTime: '08:00' }), lesson({ startTime: '11:00', endTime: '12:00' }), lesson({ studentGroupId: 'g-7b', startTime: '13:00', endTime: '13:50' })]);
    const answer = await check.restoreCheck(VERSION, user);
    expect(answer.byReason).toEqual({ LUNCH: 1 });
    expect(answer.listed.map((entry) => [entry.groupName, entry.startTime])).toEqual([['7A', '11:00']]);
  });
});

describe('ScheduleVersionCheckService.restoreCheck: the edges of the count (granskning 712)', () => {
  it('names 40 lessons and no more: the number the manual says', () => {
    expect(RESTORE_CHECK_LISTED).toBe(40);
  });

  it('is not truncated when exactly as many lessons break as are named', async () => {
    (judgeLessons as jest.Mock).mockImplementation(async (_tx: unknown, _masters: unknown, _world: unknown, items: readonly JudgeItem[]) => items.map(() => refused('FRAME')));
    const { check } = service(Array.from({ length: RESTORE_CHECK_LISTED }, (_, index) => lesson({ startTime: `${String(8 + Math.floor(index / 10)).padStart(2, '0')}:${String((index % 10) * 5).padStart(2, '0')}`, endTime: '23:00' })));
    const answer = await check.restoreCheck(VERSION, user);
    expect(answer.breaking).toBe(RESTORE_CHECK_LISTED);
    expect(answer.listed).toHaveLength(RESTORE_CHECK_LISTED);
    expect(answer.truncated).toBe(false);
  });

  it('counts a lesson once under a rule that finds it twice (the lesson before and the one after), and names both', async () => {
    (judgeLessons as jest.Mock).mockImplementation(async () => [
      { ok: false, refusals: [{ reason: 'CHANGEOVER', params: { start: '07:00' } }, { reason: 'CHANGEOVER', params: { start: '09:00' } }], exempted: [], exemptable: false },
    ]);
    const { check } = service([lesson()]);
    const answer = await check.restoreCheck(VERSION, user);
    expect(answer.byReason).toEqual({ CHANGEOVER: 1 });
    expect(answer.listed[0]!.reasons).toHaveLength(2);
  });
});

describe('ScheduleVersionCheckService.restoreCheck: the class’s break is asked as for a lesson that is a lock (g712 L4)', () => {
  it('asks a lesson the machine laid and nobody locked as one that is no lock (loose), and every other lesson as a lock', async () => {
    const { check } = service([
      lesson({ isGenerated: true, isLocked: false }),
      lesson({ startTime: '09:00', isGenerated: true, isLocked: true }),
      lesson({ startTime: '10:00', isGenerated: false, isLocked: false }),
      lesson({ startTime: '11:00', isGenerated: true, isLocked: false, extraGroupIds: ['g2'] }),
      lesson({ startTime: '12:00', isGenerated: true, isLocked: false, studentIds: ['p1'] }),
      lesson({ startTime: '13:00', isGenerated: true, isLocked: false, recurrence: 'ODD_WEEKS' }),
      lesson({ startTime: '14:00', isGenerated: true, isLocked: false, startDate: '2026-09-01' }),
      lesson({ startTime: '15:00' }),
    ]);
    await check.restoreCheck(VERSION, user);
    expect(asked().map((item) => item.loose === true)).toEqual([true, false, false, false, false, false, false, false]);
  });
});

describe('ScheduleVersionCheckService.restoreCheck: a version too big for the check (g712 L7)', () => {
  it('is 400 RESTORE_CHECK_TOO_MANY with the two numbers flat, before anything is read for it, and the limit itself is let through', async () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => lesson({ dayOfWeek: 1 + (index % 5), startTime: '08:00' }));
    const over = service(many(RESTORE_CHECK_MAX_LESSONS + 1));
    const error = await over.check.restoreCheck(VERSION, user).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: RESTORE_CHECK_TOO_MANY, params: { lessons: RESTORE_CHECK_MAX_LESSONS + 1, max: RESTORE_CHECK_MAX_LESSONS } });
    expect(over.tx.subject.findMany).not.toHaveBeenCalled();
    expect(judgeLessons).not.toHaveBeenCalled();
    // A lesson on the tray is not asked and does not count: a version of the limit and some on the tray is asked.
    const exact = service([...many(RESTORE_CHECK_MAX_LESSONS), lesson({ isParked: true }), lesson({ isParked: true })]);
    await expect(exact.check.restoreCheck(VERSION, user)).resolves.toMatchObject({ asked: RESTORE_CHECK_MAX_LESSONS });
  });
});

describe('ScheduleVersionCheckService.restoreCheck: a version that cannot be read', () => {
  it('is 404 for a version the school does not have, and asks nothing', async () => {
    const { check } = service(null);
    await expect(check.restoreCheck(VERSION, user)).rejects.toBeInstanceOf(NotFoundException);
    expect(judgeLessons).not.toHaveBeenCalled();
  });

  it('is 400, before anything is asked, for a snapshot that is not a list, or whose weekday, recurrence or time is damaged: as the restore refuses them', async () => {
    for (const damaged of [{ not: 'a list' }, [lesson({ dayOfWeek: 9 })], [lesson({ dayOfWeek: 1.5 })], [lesson({ recurrence: 'SOMETIMES' as never })], [lesson({ startTime: 'soon' })]]) {
      const { check } = service(damaged);
      await expect(check.restoreCheck(VERSION, user)).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(judgeLessons).not.toHaveBeenCalled();
  });
});

describe('ScheduleVersionCheckService.restoreCheck: whether the restore takes published lessons', () => {
  it('asks it in Direkt of the version’s lessons and its day, and says what it was told', async () => {
    const lessons = [lesson({}), lesson({ isParked: true })];
    const { check, tx } = service(lessons, undefined, undefined, 'DIRECT');
    (restoreTakesCalendarRows as jest.Mock).mockResolvedValueOnce(true);
    await expect(check.restoreCheck(VERSION, user)).resolves.toMatchObject({ takesCalendarLessons: true });
    expect(restoreTakesCalendarRows).toHaveBeenCalledWith(tx, { academicYearId: YEAR, createdAt: SAVED, lessons }, expect.any(Date));
  });

  it('does not ask it in Utkast, where the calendar is left to the publication', async () => {
    const { check } = service([lesson({})]);
    await expect(check.restoreCheck(VERSION, user)).resolves.toMatchObject({ takesCalendarLessons: false });
    expect(restoreTakesCalendarRows).not.toHaveBeenCalled();
  });
});
