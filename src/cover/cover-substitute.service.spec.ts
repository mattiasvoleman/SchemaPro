import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { notActivated } from '../year-rollover/projected-rosters';
import { readPersonDays, type DayRead } from './cover-context';
import type { PersonDay } from './cover-rules';
import { COVER_NEW_WARNING, CoverSubstituteService } from './cover-substitute.service';
import { CoverSuggestionsService } from './cover-suggestions.service';
import { CoverService } from './cover.service';
import type { SubstituteApplyDto, SubstitutePreviewDto } from './dto/cover.dto';

jest.mock('./cover-context', () => ({ ...jest.requireActual('./cover-context'), readPersonDays: jest.fn() }));
const personDays = readPersonDays as jest.MockedFunction<typeof readPersonDays>;

/**
 * Vikarie till markerade: the real decision (CoverService.decideInTransaction and assignInTransaction) on the day's store, over a mocked database and a mocked
 * read of people's days. What a row says is therefore what assigning the person would say.
 */
const MON = '2099-03-02';
const TUE = '2099-03-03';
const NEXT_MON = '2099-03-09';
const id = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const [A, B, S, P, V] = [id(101), id(102), id(103), id(104), id(105)];
const [ABS_A, ABS_B] = [id(201), id(202)];
const [L1, L2, L3, L4, L5, L6] = [id(1), id(2), id(3), id(4), id(5), id(6)];
const at = (date: string, hour: number) => new Date(`${date}T${String(hour).padStart(2, '0')}:00:00.000Z`);

interface Row {
  id: string;
  date: string;
  from: number;
  teachers: string[];
  status?: string;
  substitutes?: string[];
}

const lessonRow = (row: Row) => ({
  id: row.id,
  schoolId: testUser().schoolId,
  status: row.status ?? 'SCHEDULED',
  cancelCause: null,
  note: null,
  date: new Date(`${row.date}T00:00:00.000Z`),
  startsAt: at(row.date, row.from),
  endsAt: at(row.date, row.from + 1),
  roomId: null,
  subjectId: 'ma',
  studentGroupId: '7a',
  subject: { name: 'Matematik' },
  teachers: [
    ...row.teachers.map((teacherId) => ({ teacherId, role: 'LEAD' })),
    ...(row.substitutes ?? []).map((teacherId) => ({ teacherId, role: 'SUBSTITUTE' })),
  ],
  extraGroups: [],
  participants: [],
  movesFrom: [],
});

const emptyDay = (userId: string, over: Partial<PersonDay> = {}): PersonDay => ({
  userId,
  isActiveTeacher: true,
  lessons: [],
  closures: [],
  preferredFree: [],
  bookings: [],
  absences: [],
  lunch: null,
  minDailyRestMinutes: null,
  maxTeachingDaysPerWeek: null,
  weekTeachingDates: [],
  supervision: [],
  pool: { member: false, hasEmployment: true, windows: [] },
  ...over,
});

describe('CoverSubstituteService', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let service: CoverSubstituteService;
  let cover: CoverService;
  let world: {
    lessons: Row[];
    decisions: Record<string, unknown>[];
    requests: { absenceId: string; calendarLessonId: string; recipients: string[] }[];
    days: Map<string, Map<string, PersonDay>>;
    poolMembers: Set<string>;
  };

  const absences = () => [
    { id: ABS_A, userId: A, startsAt: at(MON, 0), endsAt: at(NEXT_MON, 0), status: 'ACTIVE' },
    { id: ABS_B, userId: B, startsAt: at(MON, 0), endsAt: at(NEXT_MON, 0), status: 'ACTIVE' },
  ];

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    const realtime = { notifyLessonChanged: jest.fn(), notifyLessonsChanged: jest.fn().mockResolvedValue(undefined), notifyCoverBoardChanged: jest.fn() };
    const notifications = { notifyUsers: jest.fn().mockResolvedValue(1), recipientsForLessons: jest.fn().mockResolvedValue([]), outboxMark: jest.fn().mockReturnValue(0), outboxTruncate: jest.fn() };
    const calendar = new CalendarLessonsService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService);
    cover = new CoverService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, notifications as unknown as NotificationsService, calendar);
    jest.spyOn(cover, 'tellWithin').mockResolvedValue(undefined);
    jest.spyOn(cover, 'afterCommit').mockResolvedValue({ unnotified: [] });
    const suggestions = new CoverSuggestionsService(prisma as unknown as PrismaService, cover);
    service = new CoverSubstituteService(prisma as unknown as PrismaService, cover, suggestions);

    world = {
      // L1 and L2 at one time, L3 on Tuesday, L4 when S holds a room booking, L5 with two absent teachers.
      lessons: [
        { id: L1, date: MON, from: 8, teachers: [A] },
        { id: L2, date: MON, from: 8, teachers: [B] },
        { id: L3, date: TUE, from: 9, teachers: [A] },
        { id: L4, date: MON, from: 10, teachers: [A] },
        { id: L5, date: MON, from: 12, teachers: [A, B] },
      ],
      decisions: [],
      requests: [],
      days: new Map(),
      poolMembers: new Set([P]),
    };
    tx.school.findUnique.mockResolvedValue({ timezone: 'UTC' });
    tx.calendarLesson.findMany.mockImplementation(async ({ where }: { where: { id?: { in?: string[]; notIn?: string[] }; date?: Date } }) => {
      if (where.id?.notIn) return [];
      if (where.date) return world.lessons.filter((row) => row.date === where.date!.toISOString().slice(0, 10)).map(lessonRow);
      return world.lessons.filter((row) => where.id!.in!.includes(row.id)).map(lessonRow);
    });
    tx.teacherAbsence.findMany.mockImplementation(async () => absences());
    tx.teacherAbsence.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => absences().find((row) => row.id === where.id) ?? null);
    tx.user.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((userId) => ({ id: userId, role: 'TEACHER', isActive: true })),
    );
    tx.teacherAbsenceCover.findMany.mockImplementation(async () => world.decisions.map((row) => ({ ...row })));
    tx.coverRequestLesson.findMany.mockImplementation(async () =>
      world.requests.map((row) => ({
        absenceId: row.absenceId,
        calendarLessonId: row.calendarLessonId,
        requestId: 'request',
        request: { id: 'request', lessons: [{ calendarLessonId: row.calendarLessonId }], recipients: row.recipients.map((userId) => ({ userId })) },
      })),
    );
    tx.$executeRaw.mockResolvedValue(1);
    tx.$queryRaw.mockResolvedValue([]);
    personDays.mockReset();
    personDays.mockImplementation(async (_tx, options) => {
      const wanted = options.userIds ?? [S, P];
      const read: DayRead = {
        days: new Map(
          wanted.map((userId) => [
            userId,
            world.days.get(options.date)?.get(userId) ??
              emptyDay(userId, userId === P ? { pool: { member: true, hasEmployment: false, windows: [] } } : userId === S && options.date === MON ? { bookings: [{ start: at(MON, 10).getTime(), end: at(MON, 11).getTime() }] } : {}),
          ]),
        ),
        employments: new Map(),
        poolMembers: world.poolMembers,
      };
      return read;
    });
  });

  const pairs: SubstitutePreviewDto['items'] = [
    { lessonId: L1, absenceId: ABS_A },
    { lessonId: L2, absenceId: ABS_B },
    { lessonId: L3, absenceId: ABS_A },
    { lessonId: L4, absenceId: ABS_A },
    { lessonId: L5, absenceId: ABS_A },
    { lessonId: L5, absenceId: ABS_B },
  ];
  const preview = (over: Partial<SubstitutePreviewDto> = {}) => service.preview({ items: pairs, ...over }, testUser());
  const rowOf = async (over: Partial<SubstitutePreviewDto> = {}) => {
    const answer = await preview({ substituteId: S, ...over });
    return answer.rows!.map((row) => [row.lessonId, row.absenceId, row.verdict, row.take, row.refusal?.code ?? row.warnings.map((warning) => warning.code).join(',')]);
  };
  const written = () => ({
    teachers: tx.calendarLessonTeacher.createMany.mock.calls.flatMap(([args]) => args.data as { calendarLessonId: string; teacherId: string }[]),
    decisions: tx.teacherAbsenceCover.createMany.mock.calls.flatMap(([args]) => args.data as { calendarLessonId: string; substituteId: string }[]),
  });

  it('ranks who can take how many of the rows: one of two lessons at one time, once on a lesson with two absent teachers, the pool member’s without declared hours warned', async () => {
    const answer = await preview();
    expect(answer.rows).toBeNull();
    // S: L1 (not L2, at the same time), L3, L4, one of L5's two pairs: 4 of 6; L4 is warned. P: the same 4, every one warned (no declared hours).
    expect(answer.candidates).toEqual([
      { userId: S, kind: 'STAFF', rows: 4, clean: 3, counter: { weekLessons: 0, termLessons: 0 } },
      { userId: P, kind: 'POOL', rows: 4, clean: 0, counter: { weekLessons: 0, termLessons: 0 } },
    ]);
    expect(answer.outOfReach).toBe(0);
    expect(answer.basis).toMatch(/^[0-9a-f]{64}$/);
    // Nothing is written.
    expect(written()).toEqual({ teachers: [], decisions: [] });
    expect(recordedReads(tx).map((read) => [read.kind, read.ids])).toEqual([['EMPLOYMENT', [S, P]]]);
  });

  it('counts a teacher who can take none, and records them as away when that is why', async () => {
    world.days.set(MON, new Map([[S, emptyDay(S, { absences: [{ start: at(MON, 0).getTime(), end: at(NEXT_MON, 0).getTime() }] })]]));
    world.days.set(TUE, new Map([[S, emptyDay(S, { absences: [{ start: at(MON, 0).getTime(), end: at(NEXT_MON, 0).getTime() }] })]]));
    const answer = await preview();
    expect(answer.candidates!.map((candidate) => candidate.userId)).toEqual([P]);
    expect(answer.outOfReach).toBe(1);
    expect(recordedReads(tx).map((read) => [read.kind, read.ids])).toEqual([
      ['EMPLOYMENT', [P]],
      ['STAFF_ABSENCES', [S]],
    ]);
  });

  it('says what each row would say to the chosen person after the ticked ones, ticking the ones with nothing to warn about', async () => {
    expect(await rowOf()).toEqual([
      [L1, ABS_A, 'OK', true, ''],
      [L2, ABS_B, 'REFUSED', false, 'SUBSTITUTE_HAS_LESSON'],
      [L4, ABS_A, 'WARNING', false, 'COVER_TEACHER_BOOKED'],
      [L5, ABS_A, 'OK', true, ''],
      [L5, ABS_B, 'REFUSED', false, 'SUBSTITUTE_ON_LESSON'],
      [L3, ABS_A, 'OK', true, ''],
    ]);
    // A preview writes nothing at all.
    expect(written()).toEqual({ teachers: [], decisions: [] });
    expect(recordedReads(tx).map((read) => [read.kind, read.ids])).toEqual([['EMPLOYMENT', [S]]]);
  });

  it('answers with the year’s refusal when its class lists cannot be counted yet, and does not call it each row’s (R6)', async () => {
    jest.spyOn(cover, 'decideInTransaction').mockRejectedValue(notActivated('2028/29', '2027/28'));
    await expect(preview({ substituteId: S })).rejects.toMatchObject({ response: { code: 'ROLLOVER_NOT_ACTIVATED' } });
  });

  it('judges a row by the ticks as the person sets them: a lesson not taken frees its time, a warned one ticked counts for the next', async () => {
    const items = pairs.map((item) => ({ ...item, take: item.lessonId !== L1 }));
    expect(await rowOf({ items })).toEqual([
      // Not ticked: evaluated all the same, and clean.
      [L1, ABS_A, 'OK', false, ''],
      [L2, ABS_B, 'OK', true, ''],
      [L4, ABS_A, 'WARNING', true, 'COVER_TEACHER_BOOKED'],
      [L5, ABS_A, 'OK', true, ''],
      [L5, ABS_B, 'REFUSED', false, 'SUBSTITUTE_ON_LESSON'],
      [L3, ABS_A, 'OK', true, ''],
    ]);
  });

  it('says what a row already has: a vikarie’s, which cannot be ticked, and an open question, which is not ticked to begin with', async () => {
    world.lessons[0] = { id: L1, date: MON, from: 8, teachers: [], substitutes: [V] };
    world.decisions = [
      {
        id: id(301),
        absenceId: ABS_A,
        calendarLessonId: L1,
        absentTeacherId: A,
        removedTeachers: [{ teacherId: A, role: 'LEAD' }],
        decision: 'SUBSTITUTE',
        substituteId: V,
        previousNote: null,
        decidedAt: at(MON, 1),
      },
    ];
    world.requests = [{ absenceId: ABS_A, calendarLessonId: L3, recipients: [P, V] }];
    const answer = await preview({ substituteId: S });
    const row = (lessonId: string) => answer.rows!.find((entry) => entry.lessonId === lessonId)!;
    expect(row(L1)).toMatchObject({ verdict: 'DECIDED', take: false, current: { status: 'COVERED', decision: 'SUBSTITUTE', substituteId: V, asked: 0 } });
    expect(row(L3)).toMatchObject({ verdict: 'OK', take: false, current: { status: 'OPEN', decision: null, asked: 2 } });
    // Ticked, it is taken.
    const ticked = await preview({ substituteId: S, items: pairs.map((item) => (item.lessonId === L3 ? { ...item, take: true } : item)) });
    expect(ticked.rows!.find((entry) => entry.lessonId === L3)).toMatchObject({ verdict: 'OK', take: true });
    // A row with a decision is not counted in the ranking.
    const ranked = await preview();
    expect(ranked.candidates!.find((candidate) => candidate.userId === S)!.rows).toBe(4);
  });

  it('refuses rows of more than one week', async () => {
    world.lessons.push({ id: L6, date: NEXT_MON, from: 8, teachers: [A] });
    await expect(preview({ items: [...pairs, { lessonId: L6, absenceId: ABS_A }] })).rejects.toMatchObject({ response: { code: 'COVER_RANGE' } });
  });

  describe('writing', () => {
    const body = async (approved: Record<string, string[]> = {}, take = (lessonId: string) => [L1, L3, L4, L5].includes(lessonId)): Promise<SubstituteApplyDto> => {
      const answer = await preview({ substituteId: S });
      return {
        basis: answer.basis,
        substituteId: S,
        items: pairs.map((item) => ({
          ...item,
          take: item.lessonId === L5 ? item.absenceId === ABS_A && take(L5) : take(item.lessonId),
          approved: approved[item.lessonId] ?? [],
        })),
      };
    };

    it('writes exactly the ticked rows with their decisions, in the order of the lessons, and locks their days', async () => {
      const dto = await body({ [L4]: ['COVER_TEACHER_BOOKED'] });
      tx.$executeRaw.mockClear();
      expect(await service.apply(dto, testUser())).toEqual({ applied: 4 });
      expect(written().teachers.map((row) => row.calendarLessonId).sort()).toEqual([L1, L3, L4, L5].sort());
      expect(written().teachers.every((row) => row.teacherId === S)).toBe(true);
      expect(written().decisions.map((row) => row.substituteId)).toEqual([S, S, S, S]);
      const dayLocks = tx.$executeRaw.mock.calls
        .map(([statement]) => statement as { sql?: string; values?: unknown[] })
        .filter((statement) => (statement.sql ?? '').includes("'cover:'"));
      expect(dayLocks.map((statement) => statement.values?.[1])).toEqual([MON, TUE]);
    });

    it('writes nothing when a ticked row has a warning nobody ticked through', async () => {
      const dto = await body();
      await expect(service.apply(dto, testUser())).rejects.toMatchObject({ response: { code: COVER_NEW_WARNING, params: { lessonId: L4 } } });
      expect(written()).toEqual({ teachers: [], decisions: [] });
    });

    it('writes nothing when what the preview was built on has moved', async () => {
      const dto = await body({ [L4]: ['COVER_TEACHER_BOOKED'] });
      // Somebody asks colleagues about a lesson while the dialog is open.
      world.requests = [{ absenceId: ABS_A, calendarLessonId: L3, recipients: [P] }];
      await expect(service.apply(dto, testUser())).rejects.toMatchObject({ response: { code: 'COVER_PROPOSAL_STALE' } });
      expect(written()).toEqual({ teachers: [], decisions: [] });
    });

    it('writes nothing when a row is refused, and names the lesson', async () => {
      const dto = await body({ [L4]: ['COVER_TEACHER_BOOKED'] }, (lessonId) => [L1, L2].includes(lessonId));
      await expect(service.apply(dto, testUser())).rejects.toMatchObject({ response: { code: 'SUBSTITUTE_HAS_LESSON', params: { lessonId: L2 } } });
      expect(written()).toEqual({ teachers: [], decisions: [] });
    });

    it('sends as many calls to the database for sixty rows of a week as for five, one per date of them', async () => {
      const dates = [MON, TUE, '2099-03-04', '2099-03-05', '2099-03-06'];
      const calls = () =>
        Object.entries(tx as unknown as Record<string, unknown>).reduce((sum, [name, member]) => {
          if (name.startsWith('$')) return sum + (member as jest.Mock).mock.calls.length;
          return sum + Object.values(member as Record<string, jest.Mock>).reduce((n, fn) => n + fn.mock.calls.length, 0);
        }, 0);
      const measure = async (perDay: number) => {
        world.lessons = dates.flatMap((date, day) => Array.from({ length: perDay }, (_, i) => ({ id: id(1000 + day * 100 + i), date, from: 6 + i, teachers: [A] })));
        const items = world.lessons.map((lesson) => ({ lessonId: lesson.id, absenceId: ABS_A }));
        const answer = await service.preview({ substituteId: S, items }, testUser());
        jest.clearAllMocks();
        const result = await service.apply({ basis: answer.basis, substituteId: S, items: items.map((item) => ({ ...item, take: true, approved: [] })) }, testUser());
        return { result, calls: calls(), personDays: personDays.mock.calls.length };
      };
      world.days = new Map(dates.map((date) => [date, new Map([[S, emptyDay(S)]])]));
      const one = await measure(1);
      const sixty = await measure(12);
      expect(one.result).toEqual({ applied: 5 });
      expect(sixty.result).toEqual({ applied: 60 });
      expect(sixty.calls).toBe(one.calls);
      expect(sixty.personDays).toBe(5);
      process.stdout.write(`calls at the cap: ${sixty.calls}\n`);
    });

    it('does nothing with no row ticked', async () => {
      const dto = await body({}, () => false);
      tx.$executeRaw.mockClear();
      expect(await service.apply(dto, testUser())).toEqual({ applied: 0 });
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });
  });
});
