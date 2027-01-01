import { createTxMock, testUser, type TxMock } from '../../test/utils/prisma-mock';
import type { PrismaClient } from '@prisma/client';
import { readPersonDays, type DayRead } from './cover-context';
import type { PersonDay, PersonLesson } from './cover-rules';
import { loadDayStore, type DayStore } from './day-apply-store';

jest.mock('./cover-context', () => ({ ...jest.requireActual('./cover-context'), readPersonDays: jest.fn() }));
const personDays = readPersonDays as jest.MockedFunction<typeof readPersonDays>;

const D = '2026-10-14';
const [L1, L2, L3] = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003'];
const [ABSENT, SUB, OTHER, VIK] = ['20000000-0000-4000-8000-00000000000a', '20000000-0000-4000-8000-00000000000b', '20000000-0000-4000-8000-00000000000c', '20000000-0000-4000-8000-00000000000d'];
const [ABS, ABS_VIK] = ['30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002'];
const at = (hour: number) => new Date(`${D}T${String(hour).padStart(2, '0')}:00:00.000Z`);

const lesson = (id: string, from: number, teachers: Array<[string, string]>, over: Record<string, unknown> = {}) => ({
  id,
  schoolId: 'school',
  status: 'SCHEDULED',
  cancelCause: null,
  note: null,
  date: new Date(`${D}T00:00:00.000Z`),
  startsAt: at(from),
  endsAt: at(from + 1),
  roomId: 'room',
  subjectId: 'ma',
  studentGroupId: '7a',
  subject: { name: 'Matematik' },
  teachers: teachers.map(([teacherId, role]) => ({ teacherId, role })),
  extraGroups: [],
  participants: [],
  movesFrom: [],
  ...over,
});

const emptyDay = (userId: string, over: Partial<PersonDay> = {}): PersonDay => ({
  userId,
  isActiveTeacher: true,
  lessons: [],
  closures: [],
  preferredFree: [],
  bookings: [],
  absences: [{ start: 0, end: 1 }],
  lunch: null,
  minDailyRestMinutes: null,
  maxTeachingDaysPerWeek: null,
  weekTeachingDates: [],
  pool: { member: false, hasEmployment: true, windows: [] },
  ...over,
});

const decision = (over: Record<string, unknown> = {}) => ({
  id: '40000000-0000-4000-8000-000000000001',
  absenceId: ABS,
  calendarLessonId: L2,
  absentTeacherId: ABSENT,
  removedTeachers: [{ teacherId: ABSENT, role: 'LEAD' }],
  decision: 'SUBSTITUTE',
  substituteId: VIK,
  previousNote: null,
  decidedAt: new Date('2026-10-13T10:00:00.000Z'),
  ...over,
});

describe('loadDayStore (Fördela dagen: skriv)', () => {
  let tx: TxMock;
  let world: {
    lessons: ReturnType<typeof lesson>[];
    elsewhere: Array<{ id: string; startsAt: Date; endsAt: Date; teachers: Array<{ teacherId: string }> }>;
    active: Array<{ id: string; userId: string; startsAt: Date; endsAt: Date }>;
    decisions: ReturnType<typeof decision>[];
    lines: unknown[];
    days: Map<string, PersonDay>;
    /** The days of other dates of the week, for a store over several (Vikarie till markerade). */
    later: Array<[string, DayRead]>;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    tx = createTxMock();
    world = {
      // L1 and L2 lie at the same hour, L3 after them.
      lessons: [lesson(L1, 8, [[ABSENT, 'LEAD']]), lesson(L2, 8, [[VIK, 'SUBSTITUTE']]), lesson(L3, 10, [[ABSENT, 'LEAD'], [OTHER, 'ASSISTANT']])],
      elsewhere: [{ id: 'x', startsAt: at(13), endsAt: at(14), teachers: [{ teacherId: SUB }] }],
      active: [
        { id: ABS, userId: ABSENT, startsAt: at(0), endsAt: at(23) },
        { id: ABS_VIK, userId: VIK, startsAt: at(8), endsAt: at(9) },
      ],
      decisions: [decision()],
      lines: [
        { absenceId: ABS, calendarLessonId: L1, request: { id: 'req', lessons: [{ calendarLessonId: L1 }, { calendarLessonId: L3 }], recipients: [{ userId: SUB }, { userId: OTHER }] } },
        { absenceId: ABS, calendarLessonId: L3, request: { id: 'req', lessons: [{ calendarLessonId: L1 }, { calendarLessonId: L3 }], recipients: [{ userId: SUB }, { userId: OTHER }] } },
      ],
      days: new Map([
        [SUB, emptyDay(SUB)],
        [VIK, emptyDay(VIK)],
      ]),
      later: [],
    };
    tx.calendarLesson.findMany.mockImplementation(async (query: { where: { id: { in?: string[]; notIn?: string[] } } }) =>
      query.where.id.in ? world.lessons : world.elsewhere,
    );
    tx.teacherAbsence.findMany.mockImplementation(async (query: { where: { id?: unknown } }) =>
      query.where.id ? world.active.map((row) => ({ ...row, status: 'ACTIVE' })) : world.active,
    );
    tx.user.findMany.mockResolvedValue([
      { id: SUB, role: 'TEACHER', isActive: true },
      { id: VIK, role: 'TEACHER', isActive: true },
    ]);
    tx.teacherAbsenceCover.findMany.mockImplementation(async () => world.decisions.map((row) => ({ ...row })));
    tx.academicYear.findMany.mockResolvedValue([{ id: 'year', isActive: true, predecessorId: null, gradeNumbering: 'NIOARIG', studentGroups: [{ id: '7a' }] }]);
    tx.coverRequestLesson.findMany.mockImplementation(async () => world.lines);
    // The set statements are tagged templates; the läslogg's is a Prisma.sql object.
    tx.$executeRaw.mockImplementation(async (strings: TemplateStringsArray | { sql: string }, ...values: unknown[]) =>
      Array.isArray(strings) && strings.join('?').includes('UPDATE "TeacherAbsenceCovers"') ? (values[0] as string[]).length : 0,
    );
  });

  const open = async (): Promise<DayStore> =>
    loadDayStore(tx as unknown as PrismaClient, {
      schoolId: 'school',
      timezone: 'Europe/Stockholm',
      user: testUser(),
      items: [
        { lessonId: L1, absenceId: ABS, userId: SUB },
        { lessonId: L2, absenceId: ABS_VIK, userId: SUB },
        { lessonId: L3, absenceId: ABS, userId: VIK },
      ],
      days: new Map([[D, { days: world.days, employments: new Map(), poolMembers: new Set() } as DayRead], ...world.later]),
      yearId: 'year',
    });

  const rawSql = () => tx.$executeRaw.mock.calls.map(([strings]) => (Array.isArray(strings) ? strings.join('?') : (strings as { sql: string }).sql).replace(/\s+/g, ' ').trim());

  it('asks for the lessons, the periods, the substitutes, the other lessons and the years with exactly these filters', async () => {
    await open();
    const ask = expect.any(Object);
    // L1 and L2 at 8, L3 at 10: the span is 8 to 11, and everyone is the substitutes, the lessons' teachers, the decided vikarie and the absent, once each.
    expect(tx.calendarLesson.findMany.mock.calls).toEqual([
      [{ where: { id: { in: [L1, L2, L3] } }, select: ask }],
      [
        {
          where: {
            schoolId: 'school',
            id: { notIn: [L1, L2, L3] },
            status: { in: ['SCHEDULED', 'COMPLETED'] },
            startsAt: { lt: at(11) },
            endsAt: { gt: at(8) },
            teachers: { some: { teacherId: { in: [SUB, VIK] } } },
          },
          select: { id: true, startsAt: true, endsAt: true, teachers: { select: { teacherId: true } } },
        },
      ],
    ]);
    expect(tx.teacherAbsence.findMany.mock.calls).toEqual([
      [{ where: { id: { in: [ABS, ABS_VIK] } }, select: { id: true, userId: true, startsAt: true, endsAt: true, status: true } }],
      [
        {
          where: { status: 'ACTIVE', userId: { in: [SUB, VIK, ABSENT, OTHER] }, startsAt: { lt: at(11) }, endsAt: { gt: at(8) } },
          select: { id: true, userId: true, startsAt: true, endsAt: true },
          orderBy: { startsAt: 'asc' },
        },
      ],
    ]);
    expect(tx.user.findMany.mock.calls).toEqual([[{ where: { id: { in: [SUB, VIK] } }, select: { id: true, role: true, isActive: true } }]]);
    expect(tx.academicYear.findMany.mock.calls).toEqual([
      [
        {
          where: { studentGroups: { some: { id: { in: ['7a'] } } } },
          select: { id: true, isActive: true, predecessorId: true, gradeNumbering: true, studentGroups: { where: { id: { in: ['7a'] } }, select: { id: true } } },
        },
      ],
    ]);
  });

  it('asks for the periods of everyone the day touches: the vikarie of a decision and the absent teacher of a period too, not only the lessons’ teachers', async () => {
    const EXTRA = '20000000-0000-4000-8000-00000000000e';
    world.lessons = [lesson(L1, 8, [[OTHER, 'LEAD']])];
    world.decisions = [decision({ calendarLessonId: L1, substituteId: EXTRA })];
    await open();
    // Substitutes first (SUB, VIK), then the lessons' teachers (OTHER), the decided vikarie (EXTRA), and the absent of the periods (ABSENT; VIK already there).
    expect(tx.teacherAbsence.findMany.mock.calls[1]?.[0]).toMatchObject({ where: { userId: { in: [SUB, VIK, OTHER, EXTRA, ABSENT] } } });
  });

  it('answers a lesson’s subject from one read of the subjects of all the lessons', async () => {
    tx.subject.findMany.mockResolvedValue([{ id: 'ma', name: 'Matematik' }]);
    const { store } = await open();
    expect(await store.qualification?.subject('ma')).toEqual({ name: 'Matematik' });
    expect(tx.subject.findMany.mock.calls).toEqual([[{ where: { id: { in: ['ma'] } }, select: { id: true, name: true } }]]);
  });

  it('asks for the open questions of the lessons with the lessons of each request and the recipients who have not answered', async () => {
    await open();
    expect(tx.coverRequestLesson.findMany.mock.calls).toEqual([
      [
        {
          where: { open: true, calendarLessonId: { in: [L1, L2, L3] } },
          select: {
            absenceId: true,
            calendarLessonId: true,
            request: {
              select: { id: true, lessons: { select: { calendarLessonId: true } }, recipients: { where: { answer: 'PENDING' }, select: { userId: true } } },
            },
          },
        },
      ],
    ]);
  });

  it('gives the decisions of the lessons asked about in the order they were made, and by id for the same moment', async () => {
    const id = (n: number) => `40000000-0000-4000-8000-00000000000${n}`;
    world.decisions = [
      decision({ id: id(3), calendarLessonId: L2, decidedAt: at(9) }),
      decision({ id: id(2), calendarLessonId: L2, decidedAt: at(9) }),
      decision({ id: id(1), calendarLessonId: L1, decidedAt: at(10) }),
      decision({ id: id(4), calendarLessonId: L3, decidedAt: at(8) }),
    ];
    const { store } = await open();
    expect((await store.decisionsOn([L1, L2])).map((row) => row.id)).toEqual([id(2), id(3), id(1)]);
    expect((await store.decisionsOn([L3])).map((row) => row.id)).toEqual([id(4)]);
    expect(await store.decisionsOn([])).toEqual([]);
  });

  it('reads nothing about the day when the lessons are not found, and no year for no group', async () => {
    world.lessons = [];
    await open();
    expect(tx.calendarLesson.findMany).toHaveBeenCalledTimes(1);
    expect(tx.teacherAbsence.findMany).toHaveBeenCalledTimes(1);
    expect(tx.academicYear.findMany).not.toHaveBeenCalled();
  });

  it('answers the lesson as read, as a copy, and nothing for one it does not have', async () => {
    const { store } = await open();
    const first = await store.lesson(L1);
    first.teachers.push({ teacherId: 'mutated', role: 'LEAD' });
    expect((await store.lesson(L1)).teachers).toEqual([{ teacherId: ABSENT, role: 'LEAD' }]);
    await expect(store.lesson('nope')).rejects.toMatchObject({ status: 404 });
    expect(await store.substitute(SUB)).toEqual({ id: SUB, role: 'TEACHER', isActive: true });
    expect(await store.substitute('nobody')).toBeNull();
    expect(await store.year('7a')).toMatchObject({ id: 'year' });
    expect(await store.year('9z')).toBeNull();
    expect(await store.timezone('school')).toBe('Europe/Stockholm');
    expect((await store.absence(ABS))?.status).toBe('ACTIVE');
    expect(await store.absence('nope')).toBeNull();
    await expect(store.lockSubstitute(SUB)).resolves.toBeUndefined();
  });

  it('judges absences and clashes by the time of the lesson asked about, counting what it has given out', async () => {
    const { store } = await open();
    const l1 = await store.lesson(L1);
    const l3 = await store.lesson(L3);
    expect(await store.absentAmong([VIK], l1)).toEqual(new Set([VIK]));
    expect(await store.absentAmong([VIK], l3)).toEqual(new Set());
    expect(await store.absentAmong([], l1)).toEqual(new Set());
    expect(await store.absences([ABSENT, VIK], l3)).toEqual([expect.objectContaining({ id: ABS })]);
    await expect(store.absentAmong(['unread'], l1)).rejects.toThrow('had not read');

    // Elsewhere at 13: no clash at 8; then given L1, they clash with L2 at the same hour but not with L1 itself.
    expect(await store.hasClash(SUB, l1)).toBe(false);
    expect(await store.hasClash(SUB, { schoolId: 'school-1', id: 'new', startsAt: at(13), endsAt: at(14) })).toBe(true);
    await store.addSubstitute(l1, SUB);
    expect(await store.hasClash(SUB, await store.lesson(L2))).toBe(true);
    expect(await store.hasClash(SUB, l1)).toBe(false);
  });

  it('gives the substitute’s day with what was given and taken before, and the week’s teaching dates where the post limits days', async () => {
    const held = (id: string, from: number): PersonLesson => ({ id, date: D, start: at(from).getTime(), end: at(from + 1).getTime(), status: 'SCHEDULED', studentGroupId: '7a', subjectId: 'ma', roomId: null });
    world.days.set(VIK, emptyDay(VIK, { lessons: [held(L2, 8)], maxTeachingDaysPerWeek: 3, weekTeachingDates: ['2026-10-12', D] }));
    const { store } = await open();
    const args = { date: D, timezone: 'Europe/Stockholm', academicYearId: 'year', substitute: { id: VIK, role: 'TEACHER', isActive: true } };
    expect(await store.personDay(args)).toMatchObject({ absences: [], weekTeachingDates: ['2026-10-12', D] });

    // Their one lesson today taken off them: today is no longer a teaching day; one given again and it is.
    await store.removeTeachers(await store.lesson(L2), [VIK]);
    expect(await store.personDay(args)).toMatchObject({ lessons: [], weekTeachingDates: ['2026-10-12'] });
    await store.addSubstitute(await store.lesson(L3), VIK);
    expect(await store.personDay(args)).toMatchObject({
      lessons: [expect.objectContaining({ id: L3, status: 'SCHEDULED', studentGroupId: '7a', roomId: 'room' })],
      weekTeachingDates: ['2026-10-12', D],
    });
    expect(await store.personDay({ ...args, substitute: { id: 'nobody', role: 'TEACHER', isActive: true } })).toBeUndefined();
    await expect(store.personDay({ ...args, date: '2026-10-15' })).rejects.toThrow('own date');
  });

  it('counts today among the week’s teaching dates only where the post limits days, only after a change, and only for a lesson that holds the time', async () => {
    const held = (id: string, from: number, over: Partial<PersonLesson> = {}): PersonLesson => ({
      id,
      date: D,
      start: at(from).getTime(),
      end: at(from + 1).getTime(),
      status: 'SCHEDULED',
      studentGroupId: '7a',
      subjectId: 'ma',
      roomId: null,
      ...over,
    });
    const args = { date: D, timezone: 'Europe/Stockholm', academicYearId: 'year', substitute: { id: VIK, role: 'TEACHER', isActive: true } };
    const weekAfter = async (day: Partial<PersonDay>, change: (store: DayStore['store']) => Promise<unknown>) => {
      world.days.set(VIK, emptyDay(VIK, day));
      // The store changes the lessons it was handed: each case reads them afresh.
      world.lessons = [lesson(L1, 8, [[ABSENT, 'LEAD']]), lesson(L2, 8, [[VIK, 'SUBSTITUTE']]), lesson(L3, 10, [[ABSENT, 'LEAD'], [OTHER, 'ASSISTANT']])];
      const { store } = await open();
      await change(store);
      return (await store.personDay(args))?.weekTeachingDates;
    };
    const give = async (store: DayStore['store']) => store.addSubstitute(await store.lesson(L3), VIK);
    const take = async (store: DayStore['store']) => store.removeTeachers(await store.lesson(L2), [VIK]);

    // Nothing given or taken: the dates are as read, today or not.
    expect(await weekAfter({ maxTeachingDaysPerWeek: 3, weekTeachingDates: ['2026-10-12', D] }, async () => undefined)).toEqual(['2026-10-12', D]);
    expect(await weekAfter({ maxTeachingDaysPerWeek: 3, weekTeachingDates: ['2026-10-12'] }, async () => undefined)).toEqual(['2026-10-12']);
    // Given a lesson today: today joins the others, in date order.
    expect(await weekAfter({ maxTeachingDaysPerWeek: 3, weekTeachingDates: ['2026-10-15'] }, give)).toEqual([D, '2026-10-15']);
    expect(await weekAfter({ maxTeachingDaysPerWeek: 3 }, give)).toEqual([D]);
    // A post that does not limit days, or says nothing of it: the dates stay as read.
    expect(await weekAfter({ maxTeachingDaysPerWeek: null, weekTeachingDates: ['2026-10-12'] }, give)).toEqual(['2026-10-12']);
    expect(await weekAfter({ maxTeachingDaysPerWeek: undefined, weekTeachingDates: ['2026-10-12'] }, give)).toEqual(['2026-10-12']);
    // Taken the only lesson today while another stands on a day before it, or one that is cancelled today: today is no teaching day.
    const before = held('x1', 8, { date: '2026-10-13' });
    const cancelled = held('x2', 12, { status: 'CANCELLED' });
    expect(await weekAfter({ maxTeachingDaysPerWeek: 3, lessons: [held(L2, 8), before], weekTeachingDates: ['2026-10-13', D] }, take)).toEqual(['2026-10-13']);
    expect(await weekAfter({ maxTeachingDaysPerWeek: 3, lessons: [held(L2, 8), cancelled], weekTeachingDates: [D] }, take)).toEqual([]);
    // Taken one of two lessons today: still a teaching day.
    expect(await weekAfter({ maxTeachingDaysPerWeek: 3, lessons: [held(L2, 8), held('x3', 12)], weekTeachingDates: [D] }, take)).toEqual([D]);
  });

  it('closes only the question of the pair a decision is written for, and not another pair’s on the same lesson or the same absence’s on another', async () => {
    const asks = (id: string) => ({ request: { id, lessons: [{ calendarLessonId: L1 }], recipients: [{ userId: OTHER }] } });
    world.lines = [
      { absenceId: ABS, calendarLessonId: L1, ...asks('a-l1') },
      { absenceId: ABS_VIK, calendarLessonId: L1, ...asks('vik-l1') },
      { absenceId: ABS_VIK, calendarLessonId: L3, ...asks('vik-l3') },
    ];
    const { store } = await open();
    await store.writeDecision({ schoolId: 'school', absenceId: ABS_VIK, lessonId: L1, absentTeacherId: VIK, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin', existing: undefined });
    expect(await store.openQuestions(ABS_VIK, L1, SUB)).toEqual([]);
    expect(await store.openQuestions(ABS, L1, SUB)).toHaveLength(1);
    expect(await store.openQuestions(ABS_VIK, L3, SUB)).toHaveLength(1);
  });

  it('says what the lesson not read is, with the code the web answers by', async () => {
    const { store } = await open();
    await expect(store.lesson('nope')).rejects.toMatchObject({ response: { message: 'Lesson not found.', code: 'LESSON_NOT_FOUND' } });
  });

  it('gives decisions made at the same moment by id whichever order they were read in', async () => {
    const id = (n: number) => `40000000-0000-4000-8000-00000000000${n}`;
    for (const order of [[2, 3], [3, 2]]) {
      world.decisions = order.map((n) => decision({ id: id(n), calendarLessonId: L2, decidedAt: at(9) }));
      const { store } = await open();
      expect((await store.decisionsOn([L2])).map((row) => row.id)).toEqual([id(2), id(3)]);
    }
  });

  it('closes a question by any decision written on the lessons, the replaced vikarie’s own pair among them, and reads the questions of every pair of the lessons for it', async () => {
    const asks = { request: { id: 'req3', lessons: [{ calendarLessonId: L1 }, { calendarLessonId: L3 }], recipients: [{ userId: OTHER }] } };
    // One question with a line on L1 for VIK's own absence (a pair no item names) and one on L3 for the item's.
    world.lines = [{ absenceId: ABS_VIK, calendarLessonId: L1, ...asks }, { absenceId: ABS, calendarLessonId: L3, ...asks }];
    const { store } = await open();
    expect(tx.coverRequestLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { open: true, calendarLessonId: { in: [L1, L2, L3] } } }));
    expect(await store.openQuestions(ABS, L3, VIK)).toHaveLength(1);
    // The decision of VIK's own pair on L1, written by the assignment that replaces them there, ends the question for L3 too, as the trigger does.
    await store.writeDecision({ schoolId: 'school', absenceId: ABS_VIK, lessonId: L1, absentTeacherId: VIK, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin', existing: undefined });
    expect(await store.openQuestions(ABS, L3, VIK)).toEqual([]);
  });

  it('gives a later date of the week the lessons and the teaching dates of the earlier ones, and reads each date’s day', async () => {
    const TUESDAY = '2026-10-15';
    // A post that teaches three days: Monday (stored) and, with the lesson given on Wednesday D, a second.
    const read = (lessons: PersonLesson[], weekTeachingDates: string[]): DayRead => ({
      days: new Map([[VIK, emptyDay(VIK, { lessons, maxTeachingDaysPerWeek: 3, weekTeachingDates })]]),
      employments: new Map(),
      poolMembers: new Set(),
    });
    world.days.set(VIK, emptyDay(VIK, { maxTeachingDaysPerWeek: 3, weekTeachingDates: ['2026-10-12'] }));
    world.later = [[TUESDAY, read([], ['2026-10-12'])]];
    const { store } = await open();
    const args = { date: D, timezone: 'Europe/Stockholm', academicYearId: 'year', substitute: { id: VIK, role: 'TEACHER', isActive: true } };
    await store.addSubstitute(await store.lesson(L3), VIK);
    const thursday = await store.personDay({ ...args, date: TUESDAY });
    // The lesson given on D is part of the person's days from now on, and D one of the week's teaching dates.
    expect(thursday?.lessons.map((row) => row.id)).toEqual([L3]);
    expect(thursday?.weekTeachingDates).toEqual(['2026-10-12', D]);
    // A date nobody gave the store a day for is refused, as one date was.
    await expect(store.personDay({ ...args, date: '2026-10-16' })).rejects.toThrow('own date');
    // A lesson given on a date of ANOTHER week adds no teaching date to this one.
    world.later = [['2026-10-22', read([], [])]];
    const again = await open();
    await again.store.addSubstitute(await again.store.lesson(L3), VIK);
    expect((await again.store.personDay({ ...args, date: '2026-10-22' }))?.weekTeachingDates).toEqual([]);
  });

  it('reads another läsår’s day once for a lesson of that year', async () => {
    const { store } = await open();
    personDays.mockResolvedValue({ days: new Map([[SUB, emptyDay(SUB)]]), employments: new Map(), poolMembers: new Set() });
    const args = { date: D, timezone: 'Europe/Stockholm', academicYearId: 'next', substitute: { id: SUB, role: 'TEACHER', isActive: true } };
    await store.personDay(args);
    await store.personDay(args);
    expect(personDays).toHaveBeenCalledTimes(1);
    expect(personDays.mock.calls[0]![1]).toMatchObject({
      date: D,
      timezone: 'Europe/Stockholm',
      academicYearId: 'next',
      skipAbsences: true,
      userIds: [SUB, VIK],
      known: [expect.objectContaining({ id: SUB }), expect.objectContaining({ id: VIK })],
    });
  });

  it('keeps the decisions as one write after another would leave them, and closes a question once for its request', async () => {
    const { store, flush } = await open();
    const [before] = await store.decisionsOn([L2]);
    before!.substituteId = 'mutated';
    expect((await store.decisionsOn([L2]))[0]!.substituteId).toBe(VIK);

    expect((await store.openQuestions(ABS, L1, SUB)).map((q) => q.request.recipients)).toEqual([[{ userId: OTHER }]]);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L1, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [{ teacherId: ABSENT, role: 'LEAD' }], substituteId: SUB, decidedByUserId: 'admin', existing: undefined });
    // The request that asked for L1 is closed by that decision: L3's line of it is no longer open.
    expect(await store.openQuestions(ABS, L3, VIK)).toEqual([]);

    const [stale] = await store.decisionsOn([L2]);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L2, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin', existing: stale });
    const written = (await store.decisionsOn([L2]))[0]!;
    expect(written).toMatchObject({ substituteId: SUB, removedTeachers: [{ teacherId: ABSENT, role: 'LEAD' }] });
    // Each lesson's decisions are in the order they were made; there is no order between two lessons (their times may be the same millisecond, g614 L-5).
    expect((await store.decisionsOn([L1, L2])).map((row) => row.calendarLessonId).sort()).toEqual([L1, L2]);

    await expect(store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L1, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: null, existing: decision({ id: 'gone' }) as never })).rejects.toThrow('has read');
    await expect(store.retargetDecision('gone', SUB)).rejects.toThrow('has read');
    await expect(store.updateLesson(L1, 'note')).rejects.toThrow('no note');
    expect(await store.updateLesson(L1, undefined)).toEqual({ id: L1, status: 'SCHEDULED', note: null });
    await flush();
  });

  it('writes at the end as sets, in lesson and person order: the rows that changed, the new decisions in their order, the changed and the re-aimed ones, and the läslogg once', async () => {
    world.decisions = [decision(), decision({ id: '40000000-0000-4000-8000-000000000002', calendarLessonId: L3, substituteId: VIK })];
    const { store, flush } = await open();
    await store.removeTeachers(await store.lesson(L3), [ABSENT]);
    await store.addSubstitute(await store.lesson(L3), SUB);
    await store.addSubstitute(await store.lesson(L1), SUB);
    await store.removeTeachers(await store.lesson(L1), null);
    await store.addSubstitute(await store.lesson(L1), VIK);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L3, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin', existing: undefined }).catch(() => undefined);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS_VIK, lessonId: L1, absentTeacherId: VIK, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin', existing: undefined });
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L1, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: VIK, decidedByUserId: 'admin', existing: undefined });
    const [other] = await store.decisionsOn([L2]);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L2, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin', existing: other });
    await store.retargetDecision('40000000-0000-4000-8000-000000000002', SUB);
    await store.recordEmploymentRead([SUB], 'WEB');

    await flush();

    // Only what changed: L1 loses its teacher, gains VIK; L3 loses the absent one and gains SUB. The one given and taken away again is never written.
    const [off] = tx.$executeRaw.mock.calls;
    expect(rawSql()[0]).toContain('DELETE FROM "CalendarLessonTeachers" AS t USING unnest(');
    expect([off![1], off![2]]).toEqual([[L1, L3], [ABSENT, ABSENT]]);
    expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledWith({
      data: [
        { schoolId: 'school', calendarLessonId: L1, teacherId: VIK, role: 'SUBSTITUTE' },
        { schoolId: 'school', calendarLessonId: L3, teacherId: SUB, role: 'SUBSTITUTE' },
      ],
    });
    const made = tx.teacherAbsenceCover.createMany.mock.calls[0]![0].data as Array<{ calendarLessonId: string; absenceId: string; decidedAt: Date }>;
    expect(made.map((row) => [row.calendarLessonId, row.absenceId])).toEqual([[L1, ABS], [L1, ABS_VIK], [L3, ABS]]);
    // Made in another order than written: ABS_VIK's decision on L1 was made first, so it is the older one.
    expect(made[1]!.decidedAt.getTime()).toBeLessThan(made[0]!.decidedAt.getTime());
    expect(rawSql().filter((sql) => sql.startsWith('UPDATE "TeacherAbsenceCovers"'))).toEqual([
      expect.stringContaining('SET "decision" = v."decision"'),
      expect.stringContaining('SET "substituteId" = v."substituteId" FROM'),
    ]);
    expect(rawSql().some((sql) => sql.includes('app.personal_data_read'))).toBe(true);
  });

  it('lays the rows in id order whatever order they were read and changed in: the lessons, the people of each lesson, and the decisions (the key locks of the inserts are taken alike each time)', async () => {
    world.decisions = [];
    // Read in the order L3, L1, L2, with each lesson's people in an order that is neither their id order nor the reverse of it (c, d, a).
    world.lessons = [
      lesson(L3, 10, [[OTHER, 'ASSISTANT'], [VIK, 'ASSISTANT'], [ABSENT, 'LEAD']]),
      lesson(L1, 8, [[OTHER, 'LEAD'], [VIK, 'LEAD'], [ABSENT, 'LEAD']]),
      lesson(L2, 8, [[VIK, 'SUBSTITUTE']]),
    ];
    const { store, flush } = await open();
    for (const id of [L3, L1]) {
      await store.removeTeachers(await store.lesson(id), null);
      // Given in the order c, d, b.
      await store.addSubstitute(await store.lesson(id), OTHER);
      await store.addSubstitute(await store.lesson(id), VIK);
      await store.addSubstitute(await store.lesson(id), SUB);
    }
    const write = (lessonId: string, absenceId: string) =>
      store.writeDecision({ schoolId: 'school', absenceId, lessonId, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin', existing: undefined });
    for (const [lessonId, absenceId] of [[L3, ABS_VIK], [L2, ABS], [L1, ABS_VIK], [L3, ABS], [L1, ABS]] as const) await write(lessonId, absenceId);

    await flush();

    const [off] = tx.$executeRaw.mock.calls;
    // Taken off: the three of each lesson (the substitute role is a change of role for the two who were there before), in id order a, c, d.
    expect([off![1], off![2]]).toEqual([[L1, L1, L1, L3, L3, L3], [ABSENT, OTHER, VIK, ABSENT, OTHER, VIK]]);
    expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledWith({
      data: [L1, L3].flatMap((calendarLessonId) => [SUB, OTHER, VIK].map((teacherId) => ({ schoolId: 'school', calendarLessonId, teacherId, role: 'SUBSTITUTE' }))),
    });
    const made = tx.teacherAbsenceCover.createMany.mock.calls[0]![0].data as Array<{ calendarLessonId: string; absenceId: string }>;
    expect(made.map((row) => [row.calendarLessonId, row.absenceId])).toEqual([[L1, ABS], [L1, ABS_VIK], [L2, ABS], [L3, ABS], [L3, ABS_VIK]]);
  });

  it('stamps a lesson\'s decisions one after another and no other lesson\'s: a day of many lessons is not stamped far ahead of the clock (g614 L-5)', async () => {
    const T = new Date('2026-10-14T06:00:00.000Z').getTime();
    jest.spyOn(Date, 'now').mockReturnValue(T);
    try {
      const { store, flush } = await open();
      const write = (lessonId: string, absenceId: string, substituteId: string, absentTeacherId: string) =>
        store.writeDecision({ schoolId: 'school', absenceId, lessonId, absentTeacherId, decision: 'SUBSTITUTE', removed: [], substituteId, decidedByUserId: 'admin', existing: undefined });
      await write(L1, ABS, SUB, ABSENT);
      await write(L1, ABS_VIK, SUB, VIK);
      await write(L3, ABS, VIK, ABSENT);
      await flush();
      const made = tx.teacherAbsenceCover.createMany.mock.calls[0]![0].data as Array<{ calendarLessonId: string; absenceId: string; decidedAt: Date }>;
      const at = (lessonId: string, absenceId: string) => made.find((row) => row.calendarLessonId === lessonId && row.absenceId === absenceId)!.decidedAt.getTime();
      // The same lesson's second decision is the newer by a millisecond, so that Ångra takes it first; another lesson is not behind them.
      expect(at(L1, ABS_VIK) - at(L1, ABS)).toBe(1);
      expect(at(L1, ABS)).toBe(T);
      expect(at(L3, ABS)).toBe(T);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('judges touching times as free: a lesson that ends when another begins, and an absence that ends when a lesson begins, do not meet', async () => {
    const { store } = await open();
    // The substitute teaches 13-14 elsewhere: 12-13 and 14-15 touch it.
    expect(await store.hasClash(SUB, { schoolId: 'school-1', id: 'a', startsAt: at(12), endsAt: at(13) })).toBe(false);
    expect(await store.hasClash(SUB, { schoolId: 'school-1', id: 'b', startsAt: at(14), endsAt: at(15) })).toBe(false);
    expect(await store.hasClash(SUB, { schoolId: 'school-1', id: 'c', startsAt: at(13), endsAt: at(14) })).toBe(true);
    // VIK is away 8-9: the lessons before and after do not meet it.
    expect(await store.absentAmong([VIK], { startsAt: at(7), endsAt: at(8) })).toEqual(new Set());
    expect(await store.absentAmong([VIK], { startsAt: at(9), endsAt: at(10) })).toEqual(new Set());
    // Everybody a pick names has been read, the person put in among them (no absence is no answer, not an error).
    expect(await store.absences([SUB], { startsAt: at(8), endsAt: at(9) })).toEqual([]);
  });

  it('counts what has been held, completed lessons among them, and never a cancelled one, and asks for the open questions as open ones', async () => {
    world.lessons = [...world.lessons, lesson('10000000-0000-4000-8000-000000000004', 6, [[SUB, 'LEAD']], { status: 'COMPLETED' }), lesson('10000000-0000-4000-8000-000000000005', 4, [[SUB, 'LEAD']], { status: 'CANCELLED' })];
    const { store } = await open();
    expect(await store.hasClash(SUB, { schoolId: 'school-1', id: 'new', startsAt: at(6), endsAt: at(7) })).toBe(true);
    expect(await store.hasClash(SUB, { schoolId: 'school-1', id: 'new', startsAt: at(4), endsAt: at(5) })).toBe(false);
    expect(tx.coverRequestLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ open: true }) }));
  });

  it('closes the questions of a pair whose vikarie is changed too, as the trigger does for any write of its decision', async () => {
    world.lines = [{ absenceId: ABS, calendarLessonId: L2, request: { id: 'req2', lessons: [{ calendarLessonId: L2 }], recipients: [{ userId: SUB }, { userId: OTHER }] } }];
    const { store } = await open();
    expect(await store.openQuestions(ABS, L2, VIK)).toHaveLength(1);
    await store.retargetDecision('40000000-0000-4000-8000-000000000001', SUB);
    expect(await store.openQuestions(ABS, L2, VIK)).toEqual([]);
  });

  it('writes a teacher whose role changed as taken off and put on, lessons in id order whatever order they were read in, and each decision with its decider', async () => {
    world.lessons = [world.lessons[2]!, world.lessons[0]!, world.lessons[1]!];
    const { store, flush } = await open();
    // OTHER is an assistant on L3 and is put in as a vikarie there (a role changed); the absent one is taken off L1 and SUB put in.
    await store.removeTeachers(await store.lesson(L3), [OTHER]);
    await store.addSubstitute(await store.lesson(L3), OTHER);
    await store.removeTeachers(await store.lesson(L1), [ABSENT]);
    await store.addSubstitute(await store.lesson(L1), SUB);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L3, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: OTHER, decidedByUserId: 'admin-1', existing: undefined });
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L1, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin-1', existing: undefined });
    const [stale] = await store.decisionsOn([L2]);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L2, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin-2', existing: stale });
    await flush();

    const [off] = tx.$executeRaw.mock.calls;
    expect([off![1], off![2]]).toEqual([[L1, L3], [ABSENT, OTHER]]);
    expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledWith({
      data: [
        { schoolId: 'school', calendarLessonId: L1, teacherId: SUB, role: 'SUBSTITUTE' },
        { schoolId: 'school', calendarLessonId: L3, teacherId: OTHER, role: 'SUBSTITUTE' },
      ],
    });
    const made = tx.teacherAbsenceCover.createMany.mock.calls[0]![0].data as Array<{ calendarLessonId: string; decidedByUserId: string | null }>;
    expect(made.map((row) => [row.calendarLessonId, row.decidedByUserId])).toEqual([[L1, 'admin-1'], [L3, 'admin-1']]);
    const update = tx.$executeRaw.mock.calls.find(([strings]) => Array.isArray(strings) && strings.join('?').replace(/\s+/g, ' ').includes('UPDATE "TeacherAbsenceCovers" AS c SET "decision"'))!;
    expect(update[6]).toEqual(['admin-2']);
  });

  it('writes a decision that was made and then written again once, as made, and not as a change of a row that is not there', async () => {
    const { store, flush } = await open();
    const write = (existing: Awaited<ReturnType<typeof store.decisionsOn>>[number] | undefined, by: string) =>
      store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L1, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: by, existing });
    await write(undefined, 'first');
    const [made] = await store.decisionsOn([L1]);
    await write(made, 'second');
    await flush();
    expect(tx.teacherAbsenceCover.createMany.mock.calls[0]![0].data).toEqual([expect.objectContaining({ calendarLessonId: L1, decidedByUserId: 'second' })]);
    expect(rawSql().filter((sql) => sql.startsWith('UPDATE "TeacherAbsenceCovers"'))).toEqual([]);
  });

  it('writes nothing for a day where nothing was decided', async () => {
    const { flush } = await open();
    await flush();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.calendarLessonTeacher.createMany).not.toHaveBeenCalled();
    expect(tx.teacherAbsenceCover.createMany).not.toHaveBeenCalled();
  });

  it('writes the values of the changed decisions and of the re-aimed one, a note only for a supervised study, and logs the read of the people it was asked to', async () => {
    const id = (n: number) => `40000000-0000-4000-8000-00000000000${n}`;
    world.decisions = [decision({ id: id(1), calendarLessonId: L2 }), decision({ id: id(2), calendarLessonId: L3, substituteId: VIK }), decision({ id: id(3), calendarLessonId: L1, absenceId: ABS_VIK })];
    const { store, flush } = await open();
    const [first] = await store.decisionsOn([L2]);
    const [second] = await store.decisionsOn([L3]);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L2, absentTeacherId: ABSENT, decision: 'SUPERVISED_STUDY', removed: [], substituteId: null, decidedByUserId: 'admin', existing: first, previousNote: 'Gamla anteckningen' } as never);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L3, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'rektor', existing: second, previousNote: 'Hör inte hit' } as never);
    await store.retargetDecision(id(3), SUB);
    await store.recordEmploymentRead([SUB, SUB, VIK], 'WEB');
    await flush();

    const sql = rawSql();
    const valuesOf = (match: (text: string) => boolean): unknown[] => tx.$executeRaw.mock.calls[sql.findIndex(match)]!.slice(1) as unknown[];
    const stamp = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const removed = JSON.stringify([{ teacherId: ABSENT, role: 'LEAD' }]);
    expect(valuesOf((text) => text.startsWith('UPDATE "TeacherAbsenceCovers"') && text.includes('SET "decision"'))).toEqual([
      [id(1), id(2)],
      ['SUPERVISED_STUDY', 'SUBSTITUTE'],
      [removed, removed],
      [null, SUB],
      ['Gamla anteckningen', null],
      ['admin', 'rektor'],
      [stamp, stamp],
    ]);
    expect(valuesOf((text) => text.includes('SET "substituteId" = v."substituteId" FROM'))).toEqual([[id(3)], [SUB]]);
    const logged = tx.$executeRaw.mock.calls.map(([call]) => call as { sql?: string; values?: unknown[] }).find((call) => call.sql?.includes('app.personal_data_read'));
    // Each person once, and the channel the apply's own user came in by (this one has none), whatever the call says.
    expect(logged?.values).toEqual(['EMPLOYMENT', null, [SUB, VIK]]);
  });

  it('refuses when the re-aimed decision is gone at the write, as it does for a changed one', async () => {
    const { store, flush } = await open();
    tx.$executeRaw.mockImplementation(async (strings: TemplateStringsArray | { sql: string }) =>
      Array.isArray(strings) && /SET "substituteId" = v\."substituteId"\s+FROM/.test(strings.join('?')) ? 0 : 1,
    );
    await store.retargetDecision('40000000-0000-4000-8000-000000000001', SUB);
    await expect(flush()).rejects.toMatchObject({ code: 'P2025', message: 'An operation failed because it depends on one or more records that were required but not found.' });
  });

  it('keeps what each substitute was given and what each teacher lost across lessons, and only for the teachers who leave', async () => {
    const held = (id: string, from: number): PersonLesson => ({ id, date: D, start: at(from).getTime(), end: at(from + 1).getTime(), status: 'SCHEDULED', studentGroupId: '7a', subjectId: 'ma', roomId: null });
    const args = (userId: string) => ({ date: D, timezone: 'Europe/Stockholm', academicYearId: 'year', substitute: { id: userId, role: 'TEACHER', isActive: true } });
    // VIK stands on L2 and L3; OTHER on L3 with the absent one.
    world.lessons = [lesson(L1, 8, [[ABSENT, 'LEAD']], { cancelCause: 'SICK' }), lesson(L2, 8, [[VIK, 'SUBSTITUTE']]), lesson(L3, 10, [[ABSENT, 'LEAD'], [VIK, 'ASSISTANT'], [OTHER, 'ASSISTANT']])];
    world.days.set(VIK, emptyDay(VIK, { lessons: [held(L2, 8), held(L3, 10)] }));
    world.days.set(OTHER, emptyDay(OTHER, { lessons: [held(L3, 10)] }));
    const { store } = await open();

    // Only the teacher who leaves loses the lesson: OTHER stays on L3 when the absent one goes.
    await store.removeTeachers(await store.lesson(L3), [ABSENT]);
    expect((await store.personDay(args(OTHER)))?.lessons.map((lesson) => lesson.id)).toEqual([L3]);
    // A teacher who loses one lesson after another loses both.
    await store.removeTeachers(await store.lesson(L2), [VIK]);
    await store.removeTeachers(await store.lesson(L3), [VIK]);
    expect((await store.personDay(args(VIK)))?.lessons).toEqual([]);
    // A substitute given one lesson after another has both, and a lesson's cancellation goes with it.
    await store.addSubstitute(await store.lesson(L1), VIK);
    await store.addSubstitute(await store.lesson(L3), VIK);
    expect((await store.personDay(args(VIK)))?.lessons.map((one) => [one.id, one.cancelCause])).toEqual([[L1, 'SICK'], [L3, null]]);
  });

  it('reads the school’s sites once for all the lessons of the day', async () => {
    tx.siteTravelTime.findMany.mockResolvedValue([]);
    const { store } = await open();
    const first = await store.siteMap('school');
    expect(await store.siteMap('school')).toBe(first);
    expect(tx.siteTravelTime.findMany).toHaveBeenCalledTimes(1);
    expect(tx.siteTravelTime.findMany).toHaveBeenCalledWith({ where: { schoolId: 'school' }, select: { siteAId: true, siteBId: true, minutes: true } });
  });

  it('refuses as Prisma’s update does when a decision it read is gone at the write', async () => {
    const { store, flush } = await open();
    tx.$executeRaw.mockResolvedValue(0);
    const [stale] = await store.decisionsOn([L2]);
    await store.writeDecision({ schoolId: 'school', absenceId: ABS, lessonId: L2, absentTeacherId: ABSENT, decision: 'SUBSTITUTE', removed: [], substituteId: SUB, decidedByUserId: 'admin', existing: stale });
    await expect(flush()).rejects.toMatchObject({ code: 'P2025' });
  });
});
